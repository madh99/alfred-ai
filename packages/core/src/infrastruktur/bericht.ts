/**
 * Spec Infrastruktur-Vorhaben, I1 — Bestandsbericht aus den Sammlern und der CMDB, mit festen Regeln für Auffälligkeiten
 * (ohne Modell): Container unhealthy/beendet, Platten voll, Sicherheitsupdates offen, Betriebssystem ohne Support, VMs ohne oder mit
 * alter Sicherung, nicht erreichbare Backup-Speicher, Proxy-Ziele ohne Dienst. Der Bericht ist die Grundlage für den Architektur-
 * Vorschlag (I2); er ändert nichts.
 */
import type { HostBestand } from './sammler.js';

export interface VmEintrag { name: string; typ: string; status: string; ip?: string; node?: string; vmid?: number }
export interface ProxyEintrag { domains: string[]; forwardHost: string; forwardPort: number; assetId?: string }
/** Öffentlicher DNS-Eintrag (Cloudflare) — Owner 22.10.: „öffentlich verfügbare Domains … Cloudflare eingebunden?“ */
export interface DnsEintrag { fqdn: string; typ: string; inhalt: string; proxied?: boolean; zone: string; assetId?: string }
export interface DomainStand { domain: string; proxy: ProxyEintrag; eintrag?: DnsEintrag; zone?: string }

/** Je Proxy-Domain: der passende Cloudflare-Eintrag (A/AAAA/CNAME, auch Wildcard) und ob die Domain in einer Cloudflare-Zone liegt. */
export function domainsMitDns(proxy: ProxyEintrag[], dns: DnsEintrag[]): DomainStand[] {
  const zonen = [...new Set(dns.map(d => d.zone.toLowerCase()))].sort((a, b) => b.length - a.length);
  const web = dns.filter(d => ['A', 'AAAA', 'CNAME'].includes(d.typ.toUpperCase()));
  const aus: DomainStand[] = [];
  for (const p of proxy) for (const d0 of p.domains) {
    const d = d0.toLowerCase();
    const zone = zonen.find(z => d === z || d.endsWith(`.${z}`));
    const eintrag = web.find(x => x.fqdn.toLowerCase() === d) ?? (zone ? web.find(x => x.fqdn.toLowerCase() === `*.${d.slice(d.indexOf('.') + 1)}`) : undefined);
    aus.push({ domain: d0, proxy: p, ...(eintrag ? { eintrag } : {}), ...(zone ? { zone } : {}) });
  }
  return aus;
}
export function dnsText(s: DomainStand): string {
  if (!s.zone) return 'nicht in Cloudflare';
  if (!s.eintrag) return `Cloudflare-Zone ${s.zone}, kein Eintrag`;
  return `Cloudflare ${s.eintrag.proxied ? 'Proxy' : 'nur DNS'}: ${s.eintrag.typ} ${s.eintrag.inhalt}${s.eintrag.fqdn.startsWith('*.') ? ' (Wildcard)' : ''}`;
}
export interface NetzEintrag { quelle: string; name: string; vlan?: string | number; subnet?: string }
export interface BackupStand {
  jeVm: Record<number, { name?: string; neueste?: string; anzahl: number; speicher: string[] }>;
  ohne: Array<{ vmid: number; name?: string }>;
  unerreichbar: Array<{ speicher: string; grund: string }>;
}
/** I4b Teil 3 — `schluessel` ist stabil über Läufe (für Problems ohne Doppelte), `kategorie` steuert die Übernahme ins ITSM */
export type BefundKategorie = 'container' | 'platte' | 'updates' | 'os' | 'paketverwaltung' | 'erfassung' | 'sicherung' | 'proxy' | 'lizenz' | 'grundlinie' | 'ueberwachung' | 'pki' | 'sicherheit';
/** I8 3b-4 — Zertifikatsablauf: ab so vielen Resttagen mittel, ab 7 hoch */
export const ZERTIFIKAT_WARN_TAGE = 30;
/** I8 3b-4 — so viele Fehler einer Quelle in 24 h sind ein Problem (darunter nur im Bericht) */
export const EREIGNIS_FEHLER_AB = 20;
/** I8 3b-4 — Dienste mit Start „Automatisch“, die sich planmäßig selbst beenden (live 07.11.: VM 100, 137, 9102) */
export const DIENST_SELBSTBEENDER = /^(spice-agent|GoogleUpdater(Internal)?Service[\d.]*|gupdate|edgeupdate|MicrosoftEdgeElevationService)$/i;
/** I8 3b-5 — ab so vielen Resttagen einer Windows-Testversion/Kulanzfrist ein Befund (hoch ab 7 Tagen) */
export const LIZENZ_WARN_TAGE = 30;
/** I8 3b-2a — Defender-Signaturen gelten ab diesem Alter als veraltet */
export const SIGNATUR_WARN_TAGE = 7;

/** Grundlinien-Stand wie in sammler-windows (hier strukturell, damit bericht.ts den Sammler nicht importiert) */
interface WinGrundlinie {
  smb1?: boolean; smbSignaturServer?: boolean; smbSignaturClient?: boolean; gastAnmeldung?: boolean;
  firewall?: Array<{ profil: string; an: boolean; eingehend: string }>;
  defender?: { an: boolean; echtzeit: boolean; signaturTage?: number };
  rdp?: { an: boolean; nla: boolean }; tls10Aus?: boolean; tls11Aus?: boolean; laps?: string;
  vss?: { provider: boolean; agent: boolean; dienst?: boolean };
}

/**
 * I8 3b-2a — Abweichungen von der Sicherheits-Grundlinie (Spec 3b-2). Nur was erfasst ist, wird bewertet (fehlender Teil = Lücke).
 * LAPS nur bei Domänenmitgliedern: Windows LAPS sichert nach AD oder Entra — ohne Domäne/Entra gibt es kein Ziel.
 */
export function grundlinienAbweichungen(g: WinGrundlinie | undefined, domaene?: string): Array<{ punkt: string; schwere: 'hoch' | 'mittel'; text: string }> {
  if (!g) return [];
  const a: Array<{ punkt: string; schwere: 'hoch' | 'mittel'; text: string }> = [];
  if (g.smb1) a.push({ punkt: 'smb1', schwere: 'hoch', text: 'SMBv1 ist eingeschaltet' });
  const sig = [g.smbSignaturServer === false ? 'Server' : '', g.smbSignaturClient === false ? 'Client' : ''].filter(Boolean);
  if (sig.length) a.push({ punkt: 'smb-signatur', schwere: 'mittel', text: `SMB-Signierung nicht erzwungen (${sig.join(', ')})` });
  if (g.gastAnmeldung) a.push({ punkt: 'smb-gast', schwere: 'hoch', text: 'unsichere SMB-Gastanmeldung erlaubt' });
  const fwAus = (g.firewall ?? []).filter(p => !p.an).map(p => p.profil);
  if (fwAus.length) a.push({ punkt: 'firewall', schwere: 'hoch', text: `Firewall-Profil aus: ${fwAus.join(', ')}` });
  const fwOffen = (g.firewall ?? []).filter(p => p.an && p.eingehend === 'zulassen').map(p => p.profil);
  if (fwOffen.length) a.push({ punkt: 'firewall-eingehend', schwere: 'hoch', text: `Firewall lässt eingehend standardmäßig alles zu: ${fwOffen.join(', ')}` });
  if (g.defender && (!g.defender.an || !g.defender.echtzeit)) a.push({ punkt: 'defender', schwere: 'hoch', text: `Defender ${!g.defender.an ? 'aus' : 'ohne Echtzeitschutz'}` });
  else if (g.defender?.signaturTage !== undefined && g.defender.signaturTage > SIGNATUR_WARN_TAGE) a.push({ punkt: 'defender-signaturen', schwere: 'mittel', text: `Defender-Signaturen ${g.defender.signaturTage} Tage alt` });
  if (g.rdp?.an && !g.rdp.nla) a.push({ punkt: 'rdp-nla', schwere: 'hoch', text: 'RDP an ohne Netzwerkebenen-Authentifizierung (NLA)' });
  const tls = [g.tls10Aus === false ? '1.0' : '', g.tls11Aus === false ? '1.1' : ''].filter(Boolean);
  if (tls.length) a.push({ punkt: 'tls', schwere: 'mittel', text: `TLS ${tls.join('/')} nicht abgeschaltet` });
  // I8 3b-3 — ohne Gast-Agent mit VSS-Provider (oder bei deaktiviertem VSS-Dienst) sind Proxmox-Sicherungen nur absturzkonsistent
  if (g.vss) {
    const grund = [!g.vss.agent ? 'QEMU-Gast-Agent fehlt' : '', !g.vss.provider ? 'QEMU-VSS-Provider fehlt' : '', g.vss.dienst === false ? 'VSS-Dienst deaktiviert' : ''].filter(Boolean);
    if (grund.length) a.push({ punkt: 'vss', schwere: 'mittel', text: `Sicherungen nicht anwendungskonsistent (${grund.join(', ')})` });
  }
  if (domaene && g.laps !== 'ad' && g.laps !== 'entra') a.push({ punkt: 'laps', schwere: 'mittel', text: `Windows LAPS nicht eingerichtet (Domäne ${domaene})` });
  return a;
}
export interface Auffaelligkeit { schwere: 'hoch' | 'mittel' | 'niedrig'; bereich: string; text: string; schluessel?: string; kategorie?: BefundKategorie; zugang?: string }

export const BACKUP_ALT_TAGE = 7;
export const PLATTE_VOLL_PROZENT = 85;

/** Support-Ende (Herausgeber-Angaben, Stand 10/2026): Debian ≤ 11 und Ubuntu < 22.04 ohne Support; Ubuntu ohne LTS kurzlebig. */
export function osSupport(os: HostBestand['os'], jetzt = new Date()): { ok: boolean; text?: string } {
  if (!os?.id) return { ok: true };
  const v = Number.parseFloat(os.version ?? '');
  if (os.id === 'debian' && Number.isFinite(v)) {
    const ende: Record<number, string> = { 10: '2024-06-30', 11: '2026-08-31', 12: '2028-06-30', 13: '2030-06-30' };
    const e = ende[Math.floor(v)];
    if (Math.floor(v) < 10 || (e && jetzt.toISOString().slice(0, 10) > e)) return { ok: false, text: `${os.name}: Support endete ${e ?? 'vor 2024'}` };
  }
  if (os.id === 'ubuntu' && /^\d{2}\.\d{2}$/.test(os.version ?? '')) {
    const [jj, mm] = os.version!.split('.').map(Number) as [number, number];
    const lts = mm === 4 && jj % 2 === 0;
    if (!lts) return { ok: false, text: `${os.name}: keine LTS-Version (kurzer Support)` };
    if (jetzt.getFullYear() > 2000 + jj + 5 || (jetzt.getFullYear() === 2000 + jj + 5 && jetzt.getMonth() >= 4)) return { ok: false, text: `${os.name}: Standard-Support (5 Jahre) beendet` };
  }
  // v1627 — Rocky/Alma folgen RHEL (Ende der Wartung je Hauptversion); Fedora: jede Version gut 13 Monate (Stand 10/2026: ≤ 42 beendet)
  if ((os.id === 'rocky' || os.id === 'almalinux' || os.id === 'rhel') && Number.isFinite(v)) {
    const ende: Record<number, string> = { 8: '2029-05-31', 9: '2032-05-31', 10: '2035-05-31' };
    const e = ende[Math.floor(v)];
    if (Math.floor(v) < 8 || (e && jetzt.toISOString().slice(0, 10) > e)) return { ok: false, text: `${os.name}: Support endete ${e ?? 'vor 2024'}` };
  }
  if (os.id === 'fedora' && Number.isFinite(v) && v <= 42) return { ok: false, text: `${os.name}: Support beendet (Fedora-Versionen werden nur gut 13 Monate gepflegt)` };
  return { ok: true };
}

/** I8 3b-4 — Überwachungsstand wie in sammler-windows (hier strukturell, damit bericht.ts den Sammler nicht importiert) */
export interface WinUeberwachung {
  dienste?: Array<{ name: string; anzeige: string; zustand: string; exitCode: number }>;
  ereignisse?: Array<{ quelle: string; anzahl: number; kritisch: number; id: number; zuletzt?: string }>;
  zertifikate?: Array<{ betreff: string; fingerabdruck: string; ablauf?: string }>;
  systemsicherung?: { erfolg?: string; fehler?: string };
  dc?: { dcdiagFehler: string[]; replikation: Array<{ quelle: string; kontext: string; fehler: number; letzterFehler?: string; status?: string }> };
}

/**
 * I8 3b-4 — Befunde der Windows-Überwachung. Dienst mit Exit-Code ≠ 0 (abgestürzt oder nie gestartet, z. B. 1077) → Problem; Exit-Code 0
 * (sauber beendet, evtl. von Hand) nur im Bericht. Ereignisse: kritische oder ab EREIGNIS_FEHLER_AB Fehler je Quelle in 24 h → Problem.
 */
/** Windows-Lizenz wie in sammler-windows (strukturell) */
interface WinLizenz { status: string; kanal: string; ablauf?: string; restTage?: number }

/**
 * I8 3b-5 — Windows-Lizenz: nicht aktiviert / Benachrichtigung → hoch; Testversion oder Kulanzfrist ≤ LIZENZ_WARN_TAGE → mittel, ≤ 7 hoch.
 * Owner 24.11. (sql01/sql02/pkiiss01 seit 21.11. aus — Kulanzfrist ohne Aktivierung, Windows fährt sich dann stündlich herunter): auch die
 * stündliche Windows-Überwachung meldet das, nicht nur der Bestandsbericht. Gleicher Schlüssel in beiden.
 */
export function lizenzBefunde(zugang: string, liz: WinLizenz): Auffaelligkeit[] {
  const k = { schluessel: `lizenz:${zugang}`, kategorie: 'lizenz' as const, zugang };
  if (liz.status === 'nicht_aktiviert' || liz.status === 'benachrichtigung') return [{ schwere: 'hoch', bereich: zugang, text: `Windows nicht aktiviert (${liz.kanal}) — Funktionen eingeschränkt, ohne Aktivierung fährt Windows sich stündlich herunter — per Change aktivieren (proxmox windows_aktivieren)`, ...k }];
  if (liz.restTage !== undefined && liz.restTage <= LIZENZ_WARN_TAGE) return [{ schwere: liz.restTage <= 7 ? 'hoch' : 'mittel', bereich: zugang, text: `Windows-${liz.status === 'testversion' ? 'Testversion' : 'Kulanzfrist'} läuft ${liz.restTage < 0 ? `seit ${-liz.restTage} Tagen nicht mehr` : `in ${liz.restTage} Tagen ab`} (${liz.ablauf}) — ${liz.status === 'testversion' ? 'Lizenz per Change einspielen (Schlüssel aus dem Tresor)' : 'per Change aktivieren (proxmox windows_aktivieren)'}`, ...k }];
  return [];
}

/**
 * Owner 24.11. — Windows-Host über den Fernzugang gar nicht lesbar (kein Teil der Überwachung kam an): bisher nur eine Logzeile, so
 * blieben sql01/sql02 drei Tage unbemerkt aus. Jetzt ein Befund (hoch). Ein Host, der bewusst aus ist, gehört nicht in die aktiven Zugänge.
 */
export function erreichbarkeitsBefund(zugang: string, r: { dateisysteme?: unknown; ueberwachung: object; fehler: string[] }): Auffaelligkeit[] {
  const nichts = !r.dateisysteme && !Object.keys(r.ueberwachung).length;
  if (!nichts || !r.fehler.length) return [];
  const grund = r.fehler[0]!.replace(/^[^:]+:\s*/, '').replace(/\s+/g, ' ').slice(0, 160);
  return [{ schwere: 'hoch', bereich: zugang, text: `Windows-Host nicht erreichbar — Überwachung nicht möglich (${grund}); läuft die VM? (Proxmox-Status prüfen)`, schluessel: `ueberwachung:${zugang}:erreichbar`, kategorie: 'ueberwachung', zugang }];
}

export function ueberwachungsBefunde(zugang: string, u: WinUeberwachung, jetzt = new Date()): Auffaelligkeit[] {
  const a: Auffaelligkeit[] = [];
  const k = (teil: string) => ({ bereich: zugang, schluessel: `ueberwachung:${zugang}:${teil}`, kategorie: 'ueberwachung' as const, zugang });
  for (const d of u.dienste ?? []) {
    if (DIENST_SELBSTBEENDER.test(d.name)) continue;
    const name = d.anzeige && d.anzeige !== d.name ? `${d.anzeige} (${d.name})` : d.name;
    if (d.exitCode !== 0) a.push({ schwere: 'mittel', text: `Dienst ${name} läuft nicht (Start automatisch, Exit-Code ${d.exitCode}${d.exitCode === 1077 ? ' — seit dem Systemstart nie gestartet' : ''})`, ...k(`dienst:${d.name}`) });
    else a.push({ schwere: 'niedrig', text: `Dienst ${name} beendet (Start automatisch, Exit-Code 0 — sauber beendet oder von Hand gestoppt)`, ...k(`dienst:${d.name}`) });
  }
  for (const e of u.ereignisse ?? []) {
    const wann = e.zuletzt ? `, zuletzt ${new Date(e.zuletzt).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' })}` : '';
    if (e.kritisch > 0) a.push({ schwere: 'mittel', text: `Ereignisprotokoll: ${e.kritisch} kritische Ereignisse von ${e.quelle} in 24 h (${e.anzahl} gesamt, Ereignis-ID ${e.id}${wann})`, ...k(`ereignis:${e.quelle}`) });
    else if (e.anzahl >= EREIGNIS_FEHLER_AB) a.push({ schwere: 'mittel', text: `Ereignisprotokoll: ${e.anzahl} Fehler von ${e.quelle} in 24 h (Ereignis-ID ${e.id}${wann})`, ...k(`ereignis:${e.quelle}`) });
    else a.push({ schwere: 'niedrig', text: `Ereignisprotokoll: ${e.anzahl} Fehler von ${e.quelle} in 24 h (Ereignis-ID ${e.id}${wann})`, ...k(`ereignis:${e.quelle}`) });
  }
  for (const z of u.zertifikate ?? []) {
    if (!z.ablauf) continue;
    const tage = Math.floor((Date.parse(z.ablauf) - jetzt.getTime()) / 86_400_000);
    if (tage > ZERTIFIKAT_WARN_TAGE) continue;
    a.push({ schwere: tage <= 7 ? 'hoch' : 'mittel', text: `Zertifikat ${z.betreff || z.fingerabdruck.slice(0, 12)} ${tage < 0 ? `seit ${-tage} Tagen abgelaufen` : `läuft in ${tage} Tagen ab`} (${z.ablauf.slice(0, 10)}, Fingerabdruck ${z.fingerabdruck.slice(0, 12)}…)`, ...k(`zertifikat:${z.fingerabdruck}`) });
  }
  // v2071 — tägliche Systemstatus-Sicherung: zu alt, nie belegt oder zuletzt gescheitert
  if (u.systemsicherung) {
    const { erfolg, fehler } = u.systemsicherung; const wien = (z: string) => new Date(z).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' });
    const stunden = erfolg ? (jetzt.getTime() - Date.parse(erfolg)) / 3_600_000 : Infinity; const scheitert = !!fehler && (!erfolg || fehler > erfolg);
    const text = erfolg ? `letzte erfolgreiche am ${wien(erfolg)}` : 'keine erfolgreiche im Ereignisprotokoll';
    if (stunden > 48 || scheitert) a.push({ schwere: stunden > 48 && (scheitert || erfolg) ? 'hoch' : 'mittel', text: `Systemstatus-Sicherung: ${text}${scheitert ? `, zuletzt gescheitert ${wien(fehler!)}` : ''}`, ...k('systemsicherung') });
  }
  // I8c — Domänencontroller: fehlgeschlagene dcdiag-Tests (mittel), Replikationsfehler (hoch)
  for (const t of u.dc?.dcdiagFehler ?? []) a.push({ schwere: 'mittel', text: `Domänencontroller: dcdiag-Test ${t} fehlgeschlagen`, ...k(`ad-dcdiag:${t}`) });
  for (const r of u.dc?.replikation ?? []) if (r.fehler > 0) a.push({ schwere: 'hoch', text: `AD-Replikation von ${r.quelle} (${r.kontext}): ${r.fehler} Fehler in Folge${r.status ? `, Status ${r.status}` : ''}${r.letzterFehler ? `, zuletzt ${r.letzterFehler}` : ''}`, ...k(`ad-repl:${r.quelle}:${r.kontext}`) });
  return a;
}

export function auffaelligkeiten(e: { hosts: HostBestand[]; vms: VmEintrag[]; proxy: ProxyEintrag[]; backups?: BackupStand; dns?: DnsEintrag[] }, jetzt = new Date()): Auffaelligkeit[] {
  const a: Auffaelligkeit[] = [];
  for (const h of e.hosts) {
    for (const c of h.container) {
      const k = { kategorie: 'container' as const, zugang: h.zugang };
      if (c.gesundheit === 'unhealthy') a.push({ schwere: 'hoch', bereich: h.zugang, text: `Container ${c.name} ist unhealthy (${c.status})`, schluessel: `container-unhealthy:${h.zugang}:${c.name}`, ...k });
      else if (c.zustand === 'restarting') a.push({ schwere: 'hoch', bereich: h.zugang, text: `Container ${c.name} startet ständig neu (${c.status})`, schluessel: `container-neustart:${h.zugang}:${c.name}`, ...k });
      else if (c.zustand === 'exited' && !/Exited \(0\)/.test(c.status)) a.push({ schwere: 'niedrig', bereich: h.zugang, text: `Container ${c.name} beendet mit Fehler (${c.status}) — aufräumen oder reparieren`, schluessel: `container-beendet:${h.zugang}:${c.name}`, ...k });
    }
    for (const f of h.dateisysteme) if (f.prozent >= PLATTE_VOLL_PROZENT) a.push({ schwere: f.prozent >= 95 ? 'hoch' : 'mittel', bereich: h.zugang, text: `${f.mount} zu ${f.prozent} % belegt (${f.belegt} von ${f.groesse})`, schluessel: `platte:${h.zugang}:${f.mount}`, kategorie: 'platte', zugang: h.zugang });
    if (h.updates?.sicherheit) a.push({ schwere: 'mittel', bereich: h.zugang, text: `${h.updates.sicherheit} Sicherheitsupdates offen (${h.updates.anzahl} Updates gesamt)`, schluessel: `updates:${h.zugang}`, kategorie: 'updates', zugang: h.zugang });
    const os = osSupport(h.os, jetzt);
    if (!os.ok) a.push({ schwere: 'mittel', bereich: h.zugang, text: os.text!, schluessel: `os:${h.zugang}:${h.os?.id ?? ''}${h.os?.version ?? ''}`, kategorie: 'os', zugang: h.zugang });
    // I1 (Realfall 22.10. dockerhost: „Problem with MergeList …“) — gestörte Paketverwaltung ist ein Befund, kein bloßer Erfassungsfehler
    const apt = h.fehler.find(f => f.startsWith('updates:') && /MergeList|Hash Sum mismatch|Could not get lock|dpkg was interrupted|NO_PUBKEY|EXPKEYSIG/i.test(f));
    if (apt) a.push({ schwere: 'mittel', bereich: h.zugang, text: `Paketverwaltung gestört — Updates nicht prüfbar (${apt.replace(/^updates:\s*/, '').replace(/\s+/g, ' ').slice(0, 120)})`, schluessel: `paketverwaltung:${h.zugang}`, kategorie: 'paketverwaltung', zugang: h.zugang });
    // I8 3b-5 — Windows-Lizenz: nicht aktiviert oder Testversion/Kulanzfrist läuft bald ab
    const liz = (h as HostBestand & { windows?: { lizenz?: WinLizenz } }).windows?.lizenz;
    if (liz) a.push(...lizenzBefunde(h.zugang, liz));
    // I8 3b-2a — Sicherheits-Grundlinie (Spec 3b-2): je Abweichung ein eigener Befund, damit Problems einzeln erledigt werden
    const win = (h as HostBestand & { windows?: { domaene?: string; grundlinie?: WinGrundlinie } }).windows;
    for (const g of grundlinienAbweichungen(win?.grundlinie, win?.domaene)) a.push({ ...g, bereich: h.zugang, text: `Grundlinie: ${g.text}`, schluessel: `grundlinie:${h.zugang}:${g.punkt}`, kategorie: 'grundlinie', zugang: h.zugang });
    // I8 3b-4 — Überwachung (Dienste, Ereignisprotokoll, Zertifikate); auch der stündliche Lauf nutzt ueberwachungsBefunde
    const ue = (h as HostBestand & { windows?: { ueberwachung?: WinUeberwachung } }).windows?.ueberwachung;
    if (ue) a.push(...ueberwachungsBefunde(h.zugang, ue, jetzt));
    const rest = h.fehler.filter(f => f !== apt);
    if (rest.length) a.push({ schwere: 'niedrig', bereich: h.zugang, text: `Nicht erfasst: ${rest.map(f => f.split(':')[0]).join(', ')}`, schluessel: `erfassung:${h.zugang}`, kategorie: 'erfassung', zugang: h.zugang });
  }
  if (e.backups) {
    for (const u of e.backups.unerreichbar) a.push({ schwere: 'hoch', bereich: 'Sicherung', text: `Backup-Speicher ${u.speicher} ${u.grund}`, schluessel: `sicherung-speicher:${u.speicher}`, kategorie: 'sicherung' });
    const laufend = new Set(e.vms.filter(v => v.status === 'active' && v.vmid !== undefined).map(v => v.vmid!));
    for (const o of e.backups.ohne) if (laufend.has(o.vmid)) a.push({ schwere: 'hoch', bereich: 'Sicherung', text: `VM/CT ${o.vmid}${o.name ? ` (${o.name})` : ''} hat keine Sicherung`, schluessel: `sicherung-fehlt:${o.vmid}`, kategorie: 'sicherung' });
    for (const [id, s] of Object.entries(e.backups.jeVm)) {
      if (!laufend.has(Number(id)) || !s.neueste) continue;
      const tage = Math.floor((jetzt.getTime() - Date.parse(s.neueste)) / 86_400_000);
      if (tage > BACKUP_ALT_TAGE) a.push({ schwere: tage > 30 ? 'hoch' : 'mittel', bereich: 'Sicherung', text: `VM/CT ${id}${s.name ? ` (${s.name})` : ''}: neueste Sicherung vor ${tage} Tagen`, schluessel: `sicherung-alt:${id}`, kategorie: 'sicherung' });
    }
  }
  // Proxy-Ziele auf einem erfassten Host ohne lauschenden Port
  const hostNachIp = new Map(e.hosts.map(h => [h.host, h] as const));
  for (const p of e.proxy) {
    const h = hostNachIp.get(p.forwardHost);
    if (h && h.ports.length && !h.ports.some(x => x.port === p.forwardPort)) a.push({ schwere: 'mittel', bereich: 'Proxy', text: `${p.domains[0] ?? '?'} → ${p.forwardHost}:${p.forwardPort}: auf ${h.zugang} lauscht dort kein Dienst`, schluessel: `proxy:${p.domains[0] ?? ''}:${p.forwardHost}:${p.forwardPort}`, kategorie: 'proxy', zugang: h.zugang });
  }
  // Proxy-Domain in einer Cloudflare-Zone ohne öffentlichen Eintrag (die Domain ist im Internet nicht erreichbar)
  if (e.dns?.length) for (const s of domainsMitDns(e.proxy, e.dns)) if (s.zone && !s.eintrag) a.push({ schwere: 'mittel', bereich: 'DNS', text: `${s.domain}: NPM-Eintrag vorhanden, aber kein DNS-Eintrag in der Cloudflare-Zone ${s.zone}`, schluessel: `proxy-dns:${s.domain.toLowerCase()}`, kategorie: 'proxy' });
  const rang = { hoch: 0, mittel: 1, niedrig: 2 } as const;
  return a.sort((x, y) => rang[x.schwere] - rang[y.schwere]);
}

const gb = (b?: number) => (b ? `${(b / 1024 ** 3).toFixed(1)} GB` : '—');

export function bestandsbericht(e: { hosts: HostBestand[]; vms: VmEintrag[]; proxy: ProxyEintrag[]; netze: NetzEintrag[]; backups?: BackupStand; dns?: DnsEintrag[] }, jetzt = new Date()): { markdown: string; auffaelligkeiten: Auffaelligkeit[]; kurz: string } {
  const auff = auffaelligkeiten(e, jetzt);
  const datum = jetzt.toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'medium', timeStyle: 'short' });
  const z: string[] = [`# Bestandsbericht ${datum}`, '', '_Erstellt von Alfred (Bestandsaufnahme I1, nur lesend). Grundlage für den Architektur-Vorschlag._', ''];
  const laufend = e.vms.filter(v => v.status === 'active');
  z.push('## Überblick', '', `- Proxmox: ${e.vms.length} VMs/Container (${laufend.length} laufend)`, `- Hosts mit Fernzugang erfasst: ${e.hosts.length}`,
    `- Container auf erfassten Hosts: ${e.hosts.reduce((s, h) => s + h.container.length, 0)}`, `- Reverse-Proxy-Einträge: ${e.proxy.length}`, `- Netze/VLANs: ${e.netze.length}`,
    `- Auffälligkeiten: ${auff.filter(x => x.schwere === 'hoch').length} hoch, ${auff.filter(x => x.schwere === 'mittel').length} mittel, ${auff.filter(x => x.schwere === 'niedrig').length} niedrig`, '');
  z.push('## Auffälligkeiten', '');
  if (!auff.length) z.push('Keine.');
  for (const x of auff) z.push(`- **${x.schwere}** · ${x.bereich}: ${x.text}`);
  z.push('');
  for (const h of e.hosts) {
    z.push(`## Host ${h.zugang} (${h.host})`, '');
    z.push(`- System: ${h.os?.name ?? '—'}${h.kernel ? `, Kernel ${h.kernel}` : ''}${h.cpus ? `, ${h.cpus} CPUs` : ''}${h.ram ? `, RAM ${gb(h.ram.belegt)} von ${gb(h.ram.gesamt)}` : ''}`);
    if (h.updates) z.push(`- Updates: ${h.updates.anzahl} (davon Sicherheit ${h.updates.sicherheit})`);
    if (h.dateisysteme.length) z.push(`- Dateisysteme: ${h.dateisysteme.map(f => `${f.mount} ${f.prozent} % von ${f.groesse}`).join('; ')}`);
    if (h.dienste.length) z.push(`- Dienste (${h.dienste.length}): ${h.dienste.slice(0, 40).join(', ')}${h.dienste.length > 40 ? ' …' : ''}`);
    if (h.ports.length) z.push(`- Offene Ports: ${h.ports.map(p => `${p.port}${p.prozess ? ` (${p.prozess})` : ''}`).join(', ')}`);
    if (h.container.length) {
      z.push('', `| Container | Image | Zustand | Compose | Netze | Volumes/Mounts |`, '|---|---|---|---|---|---|');
      for (const c of [...h.container].sort((a, b) => (a.composeProjekt ?? '~').localeCompare(b.composeProjekt ?? '~') || a.name.localeCompare(b.name))) {
        z.push(`| ${c.name} | ${c.image} | ${c.zustand}${c.gesundheit ? ` (${c.gesundheit})` : ''} | ${c.composeProjekt ? `${c.composeProjekt}/${c.composeDienst ?? ''}` : '—'} | ${c.netze.join(', ')} | ${c.mounts.slice(0, 4).join(', ')}${c.mounts.length > 4 ? ' …' : ''} |`);
      }
    }
    if (h.compose.length) z.push('', `Compose-Projekte: ${h.compose.map(p => `${p.name} (${p.status}, ${p.dateien})`).join('; ')}`);
    if (h.volumes.length) z.push(`Volumes: ${h.volumes.map(v => `${v.name} ${v.groesse}`).join(', ')}`);
    z.push('');
  }
  if (e.vms.length) {
    z.push('## Proxmox VMs/Container', '', '| Name | Typ | Knoten | Status | IP | Neueste Sicherung |', '|---|---|---|---|---|---|');
    for (const v of [...e.vms].sort((a, b) => (a.vmid ?? 0) - (b.vmid ?? 0))) {
      const b = v.vmid !== undefined ? e.backups?.jeVm[v.vmid] : undefined;
      z.push(`| ${v.vmid ?? ''} ${v.name} | ${v.typ} | ${v.node ?? ''} | ${v.status} | ${v.ip ?? ''} | ${b?.neueste ? b.neueste.slice(0, 10) : '—'} |`);
    }
    z.push('');
  }
  if (e.netze.length) {
    z.push('## Netze und VLANs', '');
    for (const q of [...new Set(e.netze.map(n => n.quelle))]) z.push(`- **${q}:** ${e.netze.filter(n => n.quelle === q).map(n => `${n.name}${n.vlan !== undefined && n.vlan !== '' ? ` (VLAN ${n.vlan})` : ''}${n.subnet ? ` ${n.subnet}` : ''}`).join('; ')}`);
    z.push('');
  }
  if (e.proxy.length) {
    z.push('## Reverse-Proxy (NPM) und öffentliches DNS (Cloudflare)', '', '| Domain | NPM-Ziel | DNS |', '|---|---|---|');
    for (const s of domainsMitDns(e.proxy, e.dns ?? [])) z.push(`| ${s.domain} | ${s.proxy.forwardHost}:${s.proxy.forwardPort} | ${e.dns?.length ? dnsText(s) : '—'} |`);
    z.push('');
  }
  const kurz = `${e.vms.length} VMs/CT, ${e.hosts.length} Hosts, ${e.hosts.reduce((s, h) => s + h.container.length, 0)} Container, ${e.proxy.length} Proxy-Einträge; Auffälligkeiten: ${auff.filter(x => x.schwere === 'hoch').length} hoch, ${auff.filter(x => x.schwere === 'mittel').length} mittel`;
  return { markdown: z.join('\n'), auffaelligkeiten: auff, kurz };
}
