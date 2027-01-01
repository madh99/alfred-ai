/**
 * v2071 — Systemstatus-Sicherung der Domänencontroller: lesen, sichern, Katalog neu anlegen (Problem f02d4597).
 *
 * Realfall 01.01.2027: wbengine.exe stürzte auf beiden DCs beim Start jeder Sicherung ab (0xc0000005, wbadmin 0x80010105), wochenlang
 * unbemerkt. Häufigste beschriebene Ursache ist ein beschädigter lokaler Sicherungskatalog. `wbadmin delete catalog` entfernt nur das
 * Verzeichnis der Sicherungen, nicht die Sicherungen; Rückweg ist `wbadmin restore catalog` vom Sicherungslaufwerk.
 *
 * v2073 — dc02 stürzte auch in einem neuen Prozess und ohne Katalog ab. Verbleibt die Ablage auf dem Ziel: `zielNeu` benennt sie um (nie löschen),
 * sichert in eine leere Ablage und benennt bei Misserfolg zurück. Jede Abfrage der Versionsliste startet wbengine.exe und hinterließ einen
 * abgestürzten Dienst; deshalb fragt der Status sie nach einem ungelösten Absturz nicht ab, und jede Sicherung beginnt mit gestopptem Dienst.
 */
import { kopf } from './windows-ad.js';

export const SICHERUNG_AUFGABE = 'Alfred Systemstatus-Sicherung';

const VERSIONEN = "$ver = & wbadmin.exe get versions ('-backupTarget:' + $ziel) 2>&1 | Out-String; $verCode = $LASTEXITCODE";
const ABSTUERZE = (seit: string) => `@(Get-WinEvent -FilterHashtable @{LogName='Application';ProviderName='Application Error';Id=1000;StartTime=${seit}} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'wbengine\\.exe' })`;
/** Vorsatz umbenannter Ablagen */
export const ABGELEGT = 'WindowsImageBackup-alt-';
const UTC = "ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')";

/** Nur lesen: Versionen, Aufgabe, Ereignisse, VSS-Writer, Sicherungsdateien */
export function sicherungStatusSkript(p: { laufwerk: string }): string {
  return [
    ...kopf(p, false),
    "$ziel = $p.laufwerk + ':'",
    `$a = Get-ScheduledTask -TaskName '${SICHERUNG_AUFGABE}' -ErrorAction SilentlyContinue`,
    '$r = [ordered]@{ jetzt = (Get-Date).' + UTC + ' }',
    'if ($a) {',
    '  $i = $a | Get-ScheduledTaskInfo',
    "  $r.aufgabe = @{ zustand = [string]$a.State; ergebnis = [int64]$i.LastTaskResult; letzter = $(if ($i.LastRunTime) { $i.LastRunTime." + UTC + ' }); naechster = $(if ($i.NextRunTime) { $i.NextRunTime.' + UTC + ' }); befehl = [string]($a.Actions[0].Execute + " " + $a.Actions[0].Arguments) }',
    '}',
    "$e = @{ ProviderName = 'Microsoft-Windows-Backup' }",
    '$r.erfolg = @(Get-WinEvent -FilterHashtable ($e + @{ Id = 4 }) -MaxEvents 1 -ErrorAction SilentlyContinue | ForEach-Object { $_.TimeCreated.' + UTC + ' })[0]',
    '$r.fehler = @(Get-WinEvent -FilterHashtable ($e + @{ Level = 1, 2 }) -MaxEvents 1 -ErrorAction SilentlyContinue | ForEach-Object { @{ id = $_.Id; zeit = $_.TimeCreated.' + UTC + ' } })[0]',
    `$ab = ${ABSTUERZE('(Get-Date).AddDays(-30)')}`,
    '$r.abstuerze = @{ anzahl = $ab.Count; letzter = $(if ($ab.Count) { $ab[0].TimeCreated.' + UTC + ' }) }',
    // letzter Absturz nach dem letzten Erfolg: Abfrage würde den Dienst erneut abstürzen lassen
    '$offen = $ab.Count -and (-not $r.erfolg -or $ab[0].TimeCreated.' + UTC + ' -gt $r.erfolg)',
    'if ($offen) { $r.versionen = ""; $r.versionenCode = $null } else {',
    VERSIONEN,
    '$r.versionen = $ver; $r.versionenCode = $verCode',
    '}',
    '$r.writer = (& vssadmin.exe list writers 2>&1 | Out-String)',
    "$w = $ziel + '\\WindowsImageBackup'",
    '$d = @(Get-ChildItem -LiteralPath $w -Recurse -File -Force -ErrorAction SilentlyContinue)',
    '$r.dateien = @{ anzahl = $d.Count; gib = [math]::Round(($d | Measure-Object Length -Sum).Sum / 1GB, 1); neueste = $(if ($d.Count) { ($d | Sort-Object LastWriteTimeUtc | Select-Object -Last 1).LastWriteTimeUtc.' + UTC + ' }) }',
    `$r.abgelegt = @(Get-ChildItem -LiteralPath ($ziel + '\\') -Directory -Force -Filter 'WindowsImageBackup-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })`,
    '$v = Get-Volume -DriveLetter $p.laufwerk; $r.freiGb = [math]::Round($v.SizeRemaining / 1GB, 1)',
    'Ergebnis $r',
  ].join('\n');
}

/**
 * Jetzt sichern. Mit `katalogNeu`: nur wenn die Sicherung scheitert UND wbengine.exe dabei abgestürzt ist, wird der Katalog entfernt und genau
 * einmal erneut gesichert. Die Sicherungsdateien müssen davor und danach gleich sein (Pfad, Größe, Änderungszeit).
 * Mit `zielNeu` stattdessen: Ablage auf dem Ziel umbenennen, Katalog entfernen, einmal in eine leere Ablage sichern; scheitert das, zurückbenennen.
 */
export function sicherungJetztSkript(p: { laufwerk: string; katalogNeu?: boolean; zielNeu?: boolean }): string {
  return [
    ...kopf({ laufwerk: p.laufwerk, katalogNeu: p.katalogNeu === true, zielNeu: p.zielNeu === true }, false),
    "$ziel = $p.laufwerk + ':'",
    "$w = $ziel + '\\WindowsImageBackup'",
    // ein abgestürzter Dienst bleibt minutenlang bestehen; jede Sicherung darin scheitert ohne neues Ereignis 1000 (Realfall dc02 21:20)
    "function EngineAus { if (Get-Process -Name wbadmin -ErrorAction SilentlyContinue) { throw 'eine andere Sicherung läuft gerade' }; $d = Get-Service -Name wbengine; if ($d.Status -ne 'Stopped') { Stop-Service -Name wbengine -Force -ErrorAction SilentlyContinue; $d.WaitForStatus('Stopped', [timespan]'00:00:30') } }",
    'EngineAus',
    '$start = Get-Date',
    "function Sichere { $aus = & wbadmin.exe start systemstatebackup ('-backupTarget:' + $ziel) -quiet 2>&1 | Out-String; @{ code = $LASTEXITCODE; aus = $aus.Substring([math]::Max(0, $aus.Length - 400)) } }",
    "function Dateien { @(Get-ChildItem -LiteralPath $w -Recurse -File -Force | Sort-Object FullName | ForEach-Object { $_.FullName + '|' + $_.Length + '|' + $_.LastWriteTimeUtc.Ticks }) }",
    '$katalog = $false; $unveraendert = 0; $abgelegt = $null',
    '$s = Sichere',
    'if ($s.code -ne 0) {',
    '  Start-Sleep -Seconds 20',
    `  $ab = ${ABSTUERZE('$start')}.Count`,
    "  if (-not (($p.katalogNeu -or $p.zielNeu) -and $ab -gt 0)) { throw ('wbadmin Exit ' + $s.code + ', Abstürze von wbengine.exe: ' + $ab + ': ' + $s.aus) }",
    '  EngineAus',
    '  $vorher = @(Dateien)',
    "  if (-not $vorher.Count) { throw 'keine Sicherungsdateien auf dem Ziel, der Katalog ließe sich nicht wiederherstellen' }",
    '  if ($p.zielNeu) {',
    "    if ((Get-Volume -DriveLetter $p.laufwerk).SizeRemaining -lt 15GB) { throw 'weniger als 15 GB frei, keine zweite Ablage möglich; nichts geändert' }",
    `    $abgelegt = '${ABGELEGT}' + (Get-Date -Format 'yyyyMMdd-HHmmss')`,
    '    Rename-Item -LiteralPath $w -NewName $abgelegt',
    '    try {',
    '      $k = & wbadmin.exe delete catalog -quiet 2>&1 | Out-String; $katalog = $LASTEXITCODE -eq 0',
    '      $start = Get-Date; EngineAus; $s = Sichere',
    "      if ($s.code -ne 0) { throw ('wbadmin Exit ' + $s.code + ': ' + $s.aus) }",
    '    } catch {',
    '      $grund = [string]$_',
    '      try {',
    '        Stop-Service -Name wbengine -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 3',
    "        if (Test-Path -LiteralPath $w) { Rename-Item -LiteralPath $w -NewName ('WindowsImageBackup-fehlversuch-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }",
    "        Rename-Item -LiteralPath ($ziel + '\\' + $abgelegt) -NewName 'WindowsImageBackup'",
    '        $nachher = @(Dateien)',
    "        $zurueck = $(if (($vorher -join '|') -ceq ($nachher -join '|')) { 'alte Ablage zurückbenannt, ' + $nachher.Count + ' Dateien unverändert' } else { 'ACHTUNG: alte Ablage zurückbenannt, Dateien weichen ab' })",
    "      } catch { $zurueck = 'ACHTUNG: alte Ablage liegt noch unter ' + $ziel + '\\' + $abgelegt + ' (' + [string]$_ + ')' }",
    // als Ergebnis statt throw: lange Fehlertexte werden vorne gekürzt, der Zustand der Ablage muss ankommen
    "      Ergebnis @{ fehler = 'auch mit leerer Ablage gescheitert; ' + $zurueck + $(if ($katalog) { '; lokaler Katalog entfernt' }) + '; ' + $grund }; exit 0",
    '    }',
    '    $unveraendert = $vorher.Count',
    '  } else {',
    '  $k = & wbadmin.exe delete catalog -quiet 2>&1 | Out-String',
    "  if ($LASTEXITCODE -ne 0) { throw ('Katalog nicht entfernt, wbadmin Exit ' + $LASTEXITCODE + ': ' + $k.Substring([math]::Max(0, $k.Length - 300))) }",
    '  $nachher = @(Dateien)',
    '  if (($vorher -join "`n") -cne ($nachher -join "`n")) { throw (\'Sicherungsdateien haben sich beim Entfernen des Katalogs geändert: \' + $vorher.Count + \' vorher, \' + $nachher.Count + \' nachher\') }',
    '  $katalog = $true; $unveraendert = $vorher.Count; $start = Get-Date',
    '  EngineAus; $s = Sichere',
    "  if ($s.code -ne 0) { throw ('auch mit neuem Katalog gescheitert, wbadmin Exit ' + $s.code + ': ' + $s.aus) }",
    '  }',
    '}',
    VERSIONEN,
    '$v = Get-Volume -DriveLetter $p.laufwerk',
    'Ergebnis @{ beginn = $start.' + UTC + '; katalogNeu = $katalog; unveraendert = $unveraendert; abgelegt = $abgelegt; versionen = $ver; versionenCode = $verCode; freiGb = [math]::Round($v.SizeRemaining / 1GB, 1) }',
  ].join('\n');
}

/** Rückweg: Katalog vom Sicherungslaufwerk wiederherstellen */
export function katalogWiederherstellenSkript(p: { laufwerk: string }): string {
  return [
    ...kopf(p, false),
    "$ziel = $p.laufwerk + ':'",
    "$k = & wbadmin.exe restore catalog ('-backupTarget:' + $ziel) -quiet 2>&1 | Out-String",
    "if ($LASTEXITCODE -ne 0) { throw ('wbadmin Exit ' + $LASTEXITCODE + ': ' + $k.Substring([math]::Max(0, $k.Length - 400))) }",
    VERSIONEN,
    'Ergebnis @{ versionen = $ver; versionenCode = $verCode }',
  ].join('\n');
}

export interface SicherungsVersion { id: string; zeit: string; systemstatus: boolean }

/** `wbadmin get versions` (englisch und deutsch): Kennung MM/DD/YYYY-HH:MM in UTC, darunter die Zeile „Can recover“. Älteste zuerst. */
export function leseSicherungsVersionen(text: string): SicherungsVersion[] {
  const aus: SicherungsVersion[] = [];
  const teile = text.split(/(?=^.*(?:Version identifier|Versions-?ID|Versionsbezeichner)\s*:)/im);
  for (const t of teile) {
    const m = /(?:Version identifier|Versions-?ID|Versionsbezeichner)\s*:\s*((\d{2})\/(\d{2})\/(\d{4})-(\d{2}):(\d{2}))/i.exec(t);
    if (m) aus.push({ id: m[1]!, zeit: `${m[4]}-${m[2]}-${m[3]}T${m[5]}:${m[6]}:00Z`, systemstatus: /System ?State|Systemstatus/i.test(t) });
  }
  return aus.sort((a, b) => a.zeit.localeCompare(b.zeit));
}

/** Neue Version mit Systemstatus seit `beginn` (2 min Spielraum: die Kennung hat nur Minuten) */
export function neueSicherung(text: string, beginn: string): SicherungsVersion | undefined {
  const ab = Date.parse(beginn) - 2 * 60_000;
  return leseSicherungsVersionen(text).filter(v => v.systemstatus && Date.parse(v.zeit) >= ab).pop();
}

/** VSS-Writer, die nicht „[1] Stable“ sind */
export function vssAuffaellig(text: string): { anzahl: number; auffaellig: string[] } {
  const w = [...text.matchAll(/(?:Writer name|Verfassername|Name des Verfassers)\s*:\s*['"](.+?)['"][\s\S]*?(?:State|Status)\s*:\s*\[(\d+)\]/gi)].map(m => ({ name: m[1]!, zustand: Number(m[2]) }));
  return { anzahl: w.length, auffaellig: w.filter(x => x.zustand !== 1).map(x => `${x.name} [${x.zustand}]`) };
}

export interface SicherungStatusRoh {
  jetzt: string; erfolg?: string | null; fehler?: { id: number; zeit: string } | null; abstuerze: { anzahl: number; letzter?: string | null };
  aufgabe?: { zustand: string; ergebnis: number; letzter?: string | null; naechster?: string | null; befehl: string };
  /** versionenCode null = nicht abgefragt (ungelöster Absturz) */ versionen: string; versionenCode: number | null; abgelegt?: string[]; writer: string; dateien: { anzahl: number; gib: number; neueste?: string | null }; freiGb: number;
}

const wien = (z?: string | null): string => (z ? new Date(z).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' }) : '–');

/** Erste Zeile ist das Urteil für Prüfungen: SICHERUNG_OK, SICHERUNG_GESCHEITERT oder SICHERUNG_ALT. */
export function sicherungStatusText(zugang: string, r: SicherungStatusRoh): { urteil: 'SICHERUNG_OK' | 'SICHERUNG_ALT' | 'SICHERUNG_GESCHEITERT'; text: string } {
  const v = leseSicherungsVersionen(r.versionen); const neu = v.filter(x => x.systemstatus).pop();
  const alter = neu ? (Date.parse(r.jetzt) - Date.parse(neu.zeit)) / 3_600_000 : Infinity;
  const fehlerDanach = !!r.fehler && (!r.erfolg || r.fehler.zeit > r.erfolg);
  const urteil = fehlerDanach || (alter > 48 && r.abstuerze.anzahl > 0) ? 'SICHERUNG_GESCHEITERT' : alter > 48 ? 'SICHERUNG_ALT' : 'SICHERUNG_OK';
  const w = vssAuffaellig(r.writer);
  return { urteil, text: [
    `${urteil} ${zugang}: ${neu ? `neueste Systemstatus-Sicherung ${neu.id} UTC` : r.versionenCode === null ? 'Versionen nicht abgefragt' : 'keine Systemstatus-Sicherung gelistet'}${r.versionenCode === null ? '' : ` (${v.length} Version(en))`}`,
    `Versionsliste: ${r.versionenCode === null ? 'nicht abgefragt (Sicherungsdienst seit dem letzten Erfolg abgestürzt, die Abfrage würde ihn erneut abstürzen lassen)' : r.versionenCode === 0 ? 'lesbar' : `wbadmin Exit ${r.versionenCode}`}; letzter Erfolg laut Protokoll ${wien(r.erfolg)}; letzter Fehler ${r.fehler ? `${wien(r.fehler.zeit)} (Ereignis ${r.fehler.id})` : '–'}`,
    `Abstürze von wbengine.exe in 30 Tagen: ${r.abstuerze.anzahl}${r.abstuerze.letzter ? `, zuletzt ${wien(r.abstuerze.letzter)}` : ''}`,
    r.aufgabe ? `Aufgabe: ${r.aufgabe.zustand}, letzter Lauf ${wien(r.aufgabe.letzter)} mit Ergebnis 0x${(r.aufgabe.ergebnis >>> 0).toString(16)}, nächster ${wien(r.aufgabe.naechster)}; ${r.aufgabe.befehl}` : `Aufgabe „${SICHERUNG_AUFGABE}“ fehlt`,
    `VSS-Writer: ${w.anzahl}, auffällig: ${w.auffaellig.join(', ') || 'keine'}`,
    `Sicherungsdateien: ${r.dateien.anzahl} (${r.dateien.gib} GiB), neueste ${wien(r.dateien.neueste)}; frei ${r.freiGb} GB${r.abgelegt?.length ? `; beiseitegelegt: ${r.abgelegt.join(', ')}` : ''}`,
  ].join('\n') };
}
