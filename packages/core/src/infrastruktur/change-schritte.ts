/**
 * Spec Infrastruktur-Vorhaben, I3 (Owner 22.10.2026 „I3 wie vorgeschlagen umsetzen“) — ITSM-Changes mit Schritten.
 *
 * Das Modell plant Changes als Struktur; Prüfung, Fingerabdruck und die lesbaren Pläne sind deterministisch. Ein Change ist nur
 * freigebbar, wenn die Prüfung ohne Fehler ist. Die Freigabe gilt genau für den Fingerabdruck (Schritte, Parameter, Rückwege,
 * Abhängigkeiten, betroffene Assets) — ändert sich etwas, verfällt sie. Ausgeführt wird erst in I4 (Ausführungsmotor).
 *
 * Schritt-Arten:
 *   aktion   — Skill-Aktion mit Parametern, eigener Prüfung danach und Rückweg (bei ändernden Aktionen Pflicht)
 *   pruefung — eigenständige Prüfung (http, port, dns, ping, container_healthy, datei, befehl, skill)
 *   warten   — feste Zeit oder bis eine Prüfung erfüllt ist
 *   owner    — Handgriff oder Entscheidung des Owners mitten im Change (z. B. solange eine Skill-Aktion fehlt)
 */
import { breitesFenster, festesDatumVergleich, uhrzeitVergleich } from './uhrzeit-pruefung.js'; // v2054
import { createHash } from 'node:crypto';
import { befehlsklasse, normalisiereBefehl, windowsBefehlsklasse, windowsKaefigGrund, WIN_KAEFIG_CMDLETS, bashEigenheit } from '../fernzugriff/regeln.js';
import { nurMetadaten, geheimnisGrund } from '../fernzugriff/kaefig.js';
import { pruefePfad } from '../fernzugriff/uebertragung.js';
import { PLATZ_SCHAFFEN_BEFEHL } from './speicher.js';
import { eingabeFehler, type PruefbarerSkill } from '../vorgaenge/vorschlag.js';

export type AktionsArt = 'lesen' | 'sicherung' | 'aendern' | 'loeschen';
export type PruefTyp = 'http' | 'port' | 'dns' | 'ping' | 'container_healthy' | 'datei' | 'befehl' | 'skill';
export interface Pruefung { typ: PruefTyp; ziel?: string; port?: number; erwartet?: string; /** Ausgabe darf das nicht enthalten (z. B. „Snapshot existiert schon“) */ nichtEnthalten?: string; /** v1718 — steht das in der Ausgabe, endet ein Warten sofort als Fehler (z. B. „VERIFY_FAILED“) */ abbruch?: string; zugang?: string; container?: string; pfad?: string; befehl?: string; skill?: string; aktion?: string; parameter?: Record<string, unknown> }
export interface Rueckweg { skill?: string; aktion?: string; parameter?: Record<string, unknown>; keiner?: string;
  /** v2025 — Nummer eines früheren Schritts, dessen Snapshot-Rückweg diesen Schritt mit zurücknimmt */ durch?: number }
export interface ChangeSchritt {
  nr: number; titel: string; art: 'aktion' | 'pruefung' | 'warten' | 'owner';
  skill?: string; aktion?: string; parameter?: Record<string, unknown>;
  pruefung?: Pruefung; rueckweg?: Rueckweg;
  sekunden?: number; frage?: string;
  zeitlimitS: number; beiFehler: 'anhalten' | 'rueckweg' | 'weiter';
  /** abgeleitet: Einordnung der Aktion */
  einordnung?: AktionsArt;
}
export interface ChangePlan {
  schluessel?: string; titel: string; begruendung: string;
  typ: 'normal' | 'notfall'; risiko: 'low' | 'medium' | 'high' | 'critical';
  ausfallMinuten?: number; geplantAb?: string; betroffen: string[]; abhaengigVon: string[];
  zweck?: 'stilllegung'; ohneSicherungGrund?: string;
  /** V3 — Fingerabdruck je Vorgänger-Change, auf dessen Schritte {{change:<id>…}} verweist (beim Planen festgehalten; Teil des Fingerabdrucks) */
  vorgaengerAbdruck?: Record<string, string>;
  schritte: ChangeSchritt[];
}

/** Verneinende Aussagen in `erwartet` (können als Textstück einer Ausgabe praktisch nie vorkommen) */
const VERNEINUNG = /(^|[^\p{L}])(nicht|kein|keine|keinen|keiner|not|no longer|fehlt|entfernt|gelöscht|geloescht|absent|missing|removed|deleted)([^\p{L}]|$)/iu;
/**
 * v1767 — Realfall 06.11. (Change 6f7b0b99): Status-Abfragen mit fester Wortwahl; erwartet „SSH“ bzw. „probe-win25b“ kam in der
 * Antwort nie vor und hielt den Change trotz Erfolg an. Für diese Aktionen muss erwartet ein Stück des festen Wortlauts, ein
 * Parameterwert oder eine IPv4-Adresse sein. Wortlaut bei Änderungen an den Skills nachziehen.
 */
export const FESTE_AUSGABEN: Readonly<Record<string, string>> = {
  // Owner 27.11. — Portainer-Skill (portainer-skill.ts): Wortlaut je Stack bzw. Ergebnis
  'portainer.list_stacks': '{zugang}: Stack {name} (ID {id}, Endpunkt {id}, aktiv | inaktiv): Dienste {liste}; Portainer-Variablen {liste}; Datei-SHA256 {hash}; Laufzeit = Datei | Laufzeit weicht ab: {dienst} fehlt im Image {liste}, neu aus dem Image {liste} | Laufzeit nicht prüfbar: {liste} (kein Container) | Laufzeit nicht lesbar',
  'portainer.image_setzen': 'PORTAINER_IMAGE_GESETZT {zugang} Stack {name} Dienst {dienst}: {alt} → {image}; Container läuft',
  'portainer.stack_zuruecksetzen': 'PORTAINER_ZURUECK {zugang} Stack {name}: Datei {hash} wiederhergestellt; Container laufen',
  'proxmox.agent_status': 'Gast-Agent auf VM {vmid} {name} ({node}) antwortet — IPv4: {ip} ({schnittstelle})',
  'fernzugriff.pruefen': 'Verbindung ok: {hostname} ({benutzer}@{host}, Windows/PowerShell). Lesen über die feste Windows-Leseliste, alles andere mit Bestätigung. '
    + '| Verbindung ok: {hostname} ({benutzer}@{host}). sudo ohne Passwort: ja | nein — Befehle laufen dann ohne root. Lese-Käfig: aktiv | nicht verfügbar '
    + '(eingeschränkt: schreibgeschützt, kein Kill/Docker/D-Bus/Netz, Geheimnis-Pfade unsichtbar, Lesen ok | braucht sudo ohne Passwort | vom Owner abgeschaltet | Selbsttest gescheitert).',
  // I8e — Wortlaut aus linuxSqlStatusText (linux-sql-skill.ts)
  // Fix 1: die drei Formen genau wie ausgegeben, dazu die festen Werte der Platzhalter (Dienst, eingehängt) als prüfbare Stücke;
  // verneinende Formen („nicht installiert“, „keine eigenen“, „keine Plattenziele“) sind als erwartet ohnehin unzulässig (VERNEINUNG) → nichtEnthalten
  // I8e Task 4: jede Form endet mit „; Sicherung: …“ (Zugangsdatei, Kopier-Timer, letzte Kopie bzw. „nicht eingerichtet“)
  // Ruling R11: danach „; Zeit …“ (zeitText) — positiv nur „Zeit synchron (DC)“
  'linux_sql.status': '{zugang}: SQL Server {version} {cu} {edition}; Dienst {dienst}, {aktiviert}; Speicherlimit {mb} MB; max server memory {mb} MB; tempdb {n} Datendateien; Datenbanken: {liste}; eingehängt: {ziele}; Sicherung: {sicherung}; Zeit {zeit}'
    + ' | {zugang}: SQL Server {paket} (Paket); Dienst {dienst}, {aktiviert}; Speicherlimit {mb} MB; SQL-Sicht: {hinweis}; eingehängt: {ziele}; Sicherung: {sicherung}; Zeit {zeit}'
    + ' | {zugang}: SQL Server nicht installiert; eingehängt: {ziele}; Sicherung: {sicherung}; Zeit {zeit}'
    + ' | Dienst aktiv, aktiviert | eingehängt: data, log, tempdb, backup | Zugangsdatei vorhanden (0600) | Kopie-Timer aktiv | Zeit synchron (DC)'
    // I8e Etappe 3 Task 6: nach „Zeit …“ AD/Keytab und TLS (adText/tlsText) — positiv nur diese Stücke; „veraltet“, „ungeprüft“,
    // „TLS nicht erzwungen“, „TLS nicht eingerichtet“, „ABGELAUFEN“ gehören in nichtEnthalten
    + ' | AD beigetreten | Kerberos-Keytab kvno {n} (6 SPNs, aktuell) | TLS gültig bis {datum} ({n} Tage, Thumbprint {tp}) | TLS erzwungen | Zertifikatsprüfung an'
    // I8e Folge-Etappe: am Ende „; sa …; Alfred-Logins …“ — positiv nur diese Stücke; „sa aktiv“, „sa aus (ohne Host-Marke)“, „Alfred-Logins keine“ für nichtEnthalten
    + ' | sa aus (gesperrt) | Alfred-Logins alfred_admin, alfred_status'
    // Überwachung 23.11.: „; Agent …“ (agentText) — positiv nur „Agent läuft“; „Agent GESTOPPT“/„Agent unbekannt“ für nichtEnthalten
    + ' | Agent läuft'
    // Owner 24.11. (v1943): Sicherungslage (sicherungsLageText) — positiv „letzte Sicherungen …“, „Agent-Jobs …“ und Alfreds Jobzeile
    // „— ALFRED|/var/opt/mssql/backup/…“ (PRINT der Prozedur); „Jobverlauf nicht lesbar“ und „FEHLER“ für nichtEnthalten
    + ' | letzte Sicherungen {liste} | Agent-Jobs alfred-sqllnx-full: {lauf} | ALFRED|/var/opt/mssql/backup/{pfad} | ALFRED-ERZWUNGEN|{db}|FULL statt LOG',
  // I8e Task 4 — Wortlaut aus linuxSqlSicherungenText (linux-sql-skill.ts)
  'linux_sql.sicherungen': '{zugang}: Sicherung nach {ziel} (belegt {gib} GiB von {gib} GiB); Kopie zuletzt {zeit} {ergebnis}; Zugangsdatei {zugangsdatei}; Kopie-Timer {timer}; {datenbanken}'
    // Fix-Runde 1: „Hash ok“ allein ist kein Beleg (kann neben unvollständigen Ketten stehen) — positiv nur „vollständig auf fs01“
    // Fix-Welle M-9: positives Stück nur je Datenbank („pruefdb01: vollständig auf fs01“); „~“ = nur als ganzes Muster, nie als Teilstück
    + ' | Zugangsdatei vorhanden (0600) | Kopie-Timer aktiv | ~{db}: vollständig auf fs01'
    // I8e Paket 2 Task 7: Rolle je Datenbank als ganzes Prüfstück („pruefdb01: Rolle PRIMARY“)
    + ' | ~{db}: Rolle PRIMARY | ~{db}: Rolle SECONDARY',
  // I8e Paket 2 — Wortlaut aus linuxHaStatusText (linux-ha-skill.ts); positive Stücke einzeln prüfbar
  // Task 3: „; Cluster …“ am Ende (clusterText) — positive Form als ganzes Stück (Teilstücke wie „Quorum ja“ zulässig)
  // Task 4: „; Fencing …“ am Ende (fencingText) — positiv nur „Fencing belegt“; „Reset ausstehend“ gehört in nichtEnthalten.
  // Fix-Runde 1: eine geladene Test-Sperre hängt „ — Corosync-Sperre alfred_fencetest AKTIV“ an den Fencing-Teil (Prüfung: nichtEnthalten „Sperre“)
  // Live-Fix (c2e4f56d): „; sbd wartet auf Watchdog“ nach RuntimeWatchdog
  // Ruling R22: abweichende 1433-Zusatzquellen → „Firewall alfred_ha veraltet (…)“ statt „aktiv“ — „Firewall alfred_ha aktiv“ belegt also auch die Menge
  // Owner 23./24.11. — Wortlaut aus LinuxSqlSkill.aktualisieren
  'linux_sql.hadr_fortsetzen': 'HADR_FORTGESETZT {zugang}: {n} fortgesetzt, 0 angehalten ({d} AG-Datenbanken) — nichts zu tun',
  'linux_sql.aktualisieren': 'SQL_AKTUALISIERT {zugang}: {von} → {version} (mssql-server-ha {ha}), Pakete gehalten, mssql.conf unverändert — nichts zu tun',
  // v2072 — Wortlaut aus linux-ha-pflege.ts (kernelStatusText, datenstandText) und LinuxHaSkill
  'linux_ha.kernel_status': 'WATCHDOG_MODUL_OK {zugang}: laufender Kernel {kernel} (i6300esb vorhanden), nächster Boot-Kernel {kernel} (i6300esb vorhanden); Neustart AUSSTEHEND; Watchdog-Gerät da; corosync active, sbd active, pacemaker active, mssql-server active; Cluster 3/3 online, Quorum ja, Primär {knoten}',
  'linux_ha.ag_datenstand': 'DATENSTAND_GLEICH | DATENSTAND_NEUER {knoten} | DATENSTAND_PRIMAER {knoten} | DATENSTAND_UNEINDEUTIG',
  'linux_ha.watchdog_modul': 'WATCHDOG_MODUL_OK {zugang}: laufender Kernel {kernel} (i6300esb vorhanden), nächster Boot-Kernel {kernel} (i6300esb vorhanden)',
  'linux_ha.cluster_dienste': 'CLUSTER_DIENSTE_AKTIV {zugang}: corosync, sbd und pacemaker aktiv | CLUSTER_DIENSTE_GESTOPPT {zugang}',
  'linux_ha.os_aktualisieren': 'OS_AKTUALISIERT {zugang}: {n} Pakete, SQL- und Cluster-Pakete unverändert, nächster Boot-Kernel {kernel} mit i6300esb',
  'linux_ha.knoten_neustart': 'KNOTEN_NEU_GESTARTET {zugang}: Kernel {kernel}',
  'linux_ha.status': '{zugang}: Watchdog {watchdog}; Pakete {pakete}; HADR {hadr}; Firewall alfred_ha {firewall}; hosts-Block {hosts}; RuntimeWatchdog {rw}; sbd {sbd}; pcsd {pcsd}; Cluster {cluster}; Fencing {fencing}'
    + ' | Watchdog i6300esb frei | Watchdog i6300esb bei sbd | Pakete fest | HADR an | Firewall alfred_ha aktiv | hosts-Block vorhanden | RuntimeWatchdog aus | sbd wartet auf Watchdog | pcsd aktiv'
    + ' | Cluster sqllnxcl01: 3/3 online, Quorum ja, STONITH an, SBD aktiv 3/3, stonith-watchdog-timeout 20s | Fencing belegt'
    // I8e Etappe 3 Task 8: „; Pacemaker …“ nach dem Cluster-Teil (pacemakerFehlerText) — positiv nur dieses Stück; „FEHLER“ gehört in nichtEnthalten
    + ' | Pacemaker ohne Fehlaktionen (30 min), Fehlerzähler ag_cluster 0 (30 min)'
    // Task 6: „; AG …“ am Ende (agText) — positive Stücke einzeln; Knotennamen fest (Global Constraints), Prüfung „offen“: nichtEnthalten „OFFEN“
    + ' | AG {ag}: Promoted {knoten}, VIP {knoten}, required_sync Ressource {n} / SQL {n}, Replikate {replikate}, {standort}'
    + ' | Standort-Bedingungen 0 | required_sync Ressource 0 / SQL 0 | Promoted sqllnx01 | Promoted sqllnx02 | VIP sqllnx01 | VIP sqllnx02'
    + ' | sqllnx01 PRIMARY | sqllnx02 PRIMARY | sqllnx01 SECONDARY SYNCHRONIZED | sqllnx02 SECONDARY SYNCHRONIZED'
    // 23.11. (Entwurf 2f31b31d): Knoten im Standby (clusterText) — als erwartet Standby-Nachweis, als nichtEnthalten „zurückgeholt“
    + ' | Standby sqllnx01 | Standby sqllnx02 | Standby sqllnxcfg'
    // v1949/v1950 — Verbindung des Konfig-Replikats (agText), vor jedem Datenknoten-Standby prüfbar
    + ' | sqllnxcfg CONFIGURATION_ONLY CONNECTED',
  // Fix-Welle (Final-Review I8e Etappe 3) — Wortlaut aus sqlAnmeldungAuswerten (windows-ad-linux.ts); die Fehlerformen
  // („NICHT KERBEROS“, „NICHT VERSCHLÜSSELT“, „ohne Ergebniszeile“) melden die Aktion selbst als Fehlschlag
  'windows_ad.sql_anmeldung_pruefen': 'SQL_KERBEROS_OK {server}: auth_scheme KERBEROS, encrypt_option TRUE, @@SERVERNAME {name}',
  // Wortlaut aus spnLesenText (windows-ad-linux.ts) — positiv nur „SPN_EINDEUTIG“ und „genau einmal“; „SPN_PROBLEM“, „MEHRFACH“,
  // „an einem anderen Konto“ gehören in nichtEnthalten (spn_lesen meldet auch einen Befund als Erfolg)
  'windows_ad.spn_lesen': 'SPN_EINDEUTIG — {spn}: genau einmal ({dn})',
  'tls_zertifikate.status': '- {name}: {domains} → {zugang}:{ordner}, gültig bis {datum} ({aussteller}) — ZERTIFIKAT_OK, ausgeliefert | ZERTIFIKAT_OK',
  // Wortlaut aus windows-pki-skill.ts (fremd_csr_ausstellen); „NICHT wie verlangt“/„BEFUNDE“ sind Fehlschläge der Aktion
  // Ruling R44 — Wortlaut aus bewerteLizenz (skills windows-fabrik.ts); „WINDOWS_NICHT_LIZENZIERT“ meldet die Aktion selbst als Fehlschlag
  'proxmox.windows_lizenz': 'WINDOWS_LIZENZIERT {name}: {edition} ({kanal}), gültig bis {datum} ({n} Tage) | WINDOWS_LIZENZIERT {name}: {edition} ({kanal}), unbefristet | (Testversion)',
  'windows_pki.fremd_csr_ausstellen': '✅ SQL_TLS_LINUX_ISSUED {cn} ({zustand}): Anforderung {id}, Thumbprint {tp}, Seriennummer {sn}, gültig bis {datum}, {subjekt}, SAN {sans}, EKU {eku}, Anforderer {konto}, Kette {n} Glieder; '
    + 'Zertifikat und Kette als DER-Base64 in data.zertBase64/issuingBase64/rootBase64 | Zertifikat und Kette als PEM in data.zertifikatPem/kettePem',
};
/**
 * Ruling R45 — Realfall 21.11. (2d2c5d5b und ab56d72f je Schritt 15, 3af9930c Schritt 4): unifi.list_firewall_policies zeigt eine
 * Policy als „[N. ][(aus) ]ALLOW „Name" — Quelle [..] → Ziel [..], Protokoll · ID“ (policyZeile, unifi-policies.ts). Policy-Namen sind
 * freier Text (auch mit Leerzeichen), ein fester Wortlaut passt deshalb nicht. Abgewiesen werden die Formen, die die Liste nie ausgibt:
 * Zustandswörter („deaktiviert“ kam zweimal nie vor — ausgeschaltet heißt „(aus) ALLOW“) und Positionsnummern (die Position hängt von
 * den übrigen Policies ab; „1. ALLOW …“ scheiterte an Position 6).
 */
const UNIFI_ZUSTANDSWORT = /(^|[^\p{L}])(de)?aktiviert|(^|[^\p{L}])(ein|aus)geschaltet|(^|[^\p{L}])(enabled|disabled|active|inactive)([^\p{L}]|$)/iu;
function unifiPolicyErwartetFehler(p: Pruefung): string | undefined {
  if (p.typ !== 'skill' || p.skill !== 'unifi' || p.aktion !== 'list_firewall_policies' || !p.erwartet || p.erwartet.startsWith('{{')) return undefined;
  const e = p.erwartet;
  if (UNIFI_ZUSTANDSWORT.test(e)) return `erwartet „${e.slice(0, 60)}“ kommt in der Antwort von unifi.list_firewall_policies nicht vor — eine ausgeschaltete Policy steht dort als „(aus) ALLOW „Name"“ (bzw. BLOCK/REJECT), eine eingeschaltete ohne „(aus)“; erwartet z. B. „(aus) ALLOW“ oder den Policy-Namen`;
  if (/^\s*\d+\.\s/.test(e)) return `erwartet „${e.slice(0, 60)}“ verlangt eine Positionsnummer — die Position in unifi.list_firewall_policies hängt von den übrigen Policies ab und kommt so nicht verlässlich vor; Nummer weglassen (z. B. „ALLOW „Name"“)`;
  return undefined;
}

function festeAusgabeFehler(p: Pruefung): string | undefined {
  const unifi = unifiPolicyErwartetFehler(p); if (unifi) return unifi;
  const vorlage = p.typ === 'skill' && p.erwartet && !p.erwartet.startsWith('{{') ? FESTE_AUSGABEN[`${p.skill}.${p.aktion}`] : undefined;
  if (!vorlage) return undefined;
  const e = p.erwartet!;
  const werte = Object.values(p.parameter ?? {}).map(v => String(v));
  // „~…“-Teile gelten nur als ganzes Muster ({x} = ein Name aus Buchstaben/Ziffern/_.-), nie als Teilstück
  const teile = vorlage.split(' | ');
  const muster = teile.filter(t => t.startsWith('~')).map(t => new RegExp(`^${t.slice(1).split(/\{[a-z]+\}/).map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[A-Za-z0-9_.-]+')}$`));
  if (muster.some(m => m.test(e))) return undefined;
  if (teile.filter(t => !t.startsWith('~')).join(' | ').replace(/\{[a-z]+\}/g, '\u0000').split('\u0000').some(t => t.includes(e)) || werte.some(w => w.includes(e) || e.includes(w) && w.length > 2) || /^\d{1,3}(\.\d{1,3}){3}$/.test(e)
    // Host-/VM-Namen ({name}, {hostname}) sind erst zur Laufzeit bekannt — namensartige Stücke mit Ziffer oder Bindestrich gelten
    || /^(?=.*[-\d])[a-z0-9][a-z0-9.-]*$/i.test(e)) return undefined;
  return `erwartet „${e.slice(0, 60)}“ kommt in der Antwort von ${p.skill}.${p.aktion} nicht vor — sie lautet „${vorlage.slice(0, 160)}…“; ein Fehlschlag meldet die Aktion selbst, erwartet also weglassen oder ein Stück davon wählen (z. B. „${vorlage.split(/[:—(]/)[0]!.replace(/\{[a-z]+\}/g, '').trim()}“)`;
}

/**
 * v1772 — Realfall 07.11. (Change 6f8f54d1): der Bericht las die Restore-Dauer aus `/nodes/<n>/tasks/<upid>/status` und verlangte
 * `endtime` — das Feld liefert Proxmox dort nicht (nur in der Aufgabenliste `/nodes/<n>/tasks`). Der Schritt scheiterte nach
 * bestandenem Test und hielt den Change an. Gilt für den ganzen Schritt (Befehl, Prüfung, Rückweg).
 */
export function taskStatusEndtimeFehler(schritt: unknown): string | undefined {
  const t = JSON.stringify(schritt ?? '');
  if (!/tasks\/[^"\s]*\/status/.test(t) || !/endtime/.test(t)) return undefined;
  return 'liest endtime aus /nodes/<node>/tasks/<upid>/status — dort liefert Proxmox kein endtime (nur status, exitstatus, starttime); Ende und Dauer aus der Aufgabenliste /nodes/<node>/tasks (Eintrag mit dieser upid) lesen';
}

export const PRUEF_TYPEN: readonly PruefTyp[] =['http', 'port', 'dns', 'ping', 'container_healthy', 'datei', 'befehl', 'skill'];
export const ZEITLIMIT_STANDARD_S = 600;
/** v2029 — Frist eines Owner-Schritts: nur ein vom Standard abweichendes zeitlimitS gilt; der Standardwert heißt „wartet ohne Frist“ */
export function ownerFristS(s: Pick<ChangeSchritt, 'art' | 'zeitlimitS'>): number | undefined {
  return s.art === 'owner' && Number.isFinite(s.zeitlimitS) && s.zeitlimitS !== ZEITLIMIT_STANDARD_S ? s.zeitlimitS : undefined;
}
export const ZEITLIMIT_MAX_S = 4 * 3600;

const LESE_MUSTER = /^(list|get|show|status|info|search|logs?$|ps$|inspect|describe|check|ping|traceroute|torch|query|read|lesen|pruefen|discover|wait_ready|agent_status|backups_vm|cluster_status|node_stats|vm_status|task_status|interfaces|traffic|resources|dhcp_leases|arp|routes|dns_cache|connections|neighbors|wireless|firewall_rules|nat_rules|stats|containers|images|grundlage|bestand|vorhaben_liste|vorhaben_zeigen|impact|topology|dashboard|api_pruefen|trunk_path|windows_lizenz$)/;
const SICHERUNGS_AKTIONEN = new Set(['create_snapshot', 'backup_vm', 'backup_config', 'snapshot', 'backup', 'export_config']);
/** v1750 — im Stilllegungs-Change ohne Rückweg zulässige Entfernen-Befehle über Fernzugriff */
// v1757 — pvesm free (einzelne Sicherungen/Volumes auf einem Speicher; Realfall 02.11. backupshare 2024er Sicherungen)
// v1758 — Snapshots eines Gasts (Realfall 02.11.: CT-Snapshot aaa von 2024 hielt mp1 in der Replikation)
const STILLLEGUNG_ENTFERNEN = /^(rm|qm destroy|pct destroy|qm delsnapshot|pct delsnapshot|pvesm remove|pvesm free|lvremove|vgremove|pvremove)\s/;

/**
 * v1786 — Realfall 10.11. (pbs-pve2 voll, Change bc771a88): GC-Start und das Nachholen eines Sicherungslaufs hatten keinen Rückweg und
 * wurden deshalb als Owner-Handgriff geplant — der Owner hat keinen Zugang zu pve2. Beide wirken nur additiv bzw. räumen nur
 * Unreferenziertes nach PBS-eigenen Schutzfristen auf; ein erfundener Rückweg wäre schlechter als keiner. Zulässig nur genau diese
 * Formen, wahlweise über systemd-run (länger als das Fernzugriff-Zeitlimit von 900 s; Ergebnis per systemctl status nachlesen).
 * vzdump nur mit harmlosen Optionen — kein --remove, --stop, --script, --dumpdir.
 */
const EINWEG_KERN = String.raw`(proxmox-backup-manager garbage-collection start [\w.-]{1,64}|vzdump( \d{1,9})*( --(all|exclude|storage|mode|compress|zstd|pool|bwlimit|ionice|fleecing|notification-mode|quiet) [\w.,:=/-]{1,200})+)`;
const EINWEG_BEFEHL = new RegExp(String.raw`^(systemd-run --unit=alfred-[\w-]{1,60} (-r|--remain-after-exit) )?${EINWEG_KERN}$`);
export function einwegBefehl(befehl: string): boolean {
  return EINWEG_BEFEHL.test(normalisiereBefehl(befehl));
}

/**
 * v2013 — Realfall 23.12. (authProxy, Incident 9e87eb4f): das Entfernen alter Journal-Archive war nur im festen Befehl der Vorlage (k)
 * zulässig, einzeln geplant scheiterte es am fehlenden Rückweg. Abgelaufene Protokolle und Caches haben keinen; zulässig sind genau diese
 * Einzelbefehle ohne weitere Optionen oder Verkettung, Journal nur jenseits von 30 Tagen.
 */
export function cachePflegeBefehl(befehl: string): boolean {
  const b = befehl.trim().replace(/^sudo (-n )?/, '');
  const tage = /^journalctl --vacuum-time=(\d{1,4})d(?:ays)?$/.exec(b);
  return tage ? Number(tage[1]) >= 30 : /^(docker builder prune (-f|--force)|apt-get clean)$/.test(b);
}

/** Endgültiges Entfernen von Bestehendem — nur in einem eigenen Stilllegungs-Change (Owner 22.10.: Altes mindestens 7 Tage) */
const LOESCH_MUSTER = /^(delete_vm|delete_backup(?!_job)|destroy|destroy_vm|delete_lxc|delete_container|remove_container|purge|wipe|format|delete_volume|remove_volume|prune|decommission)/;
/** Ändernde Aktionen, für die es keinen Rückweg geben kann (Grund ist anzugeben) */
const OHNE_RUECKWEG_MOEGLICH = new Set([
  // v2046 — Vorlagenpflege: die Probe räumt ihre VM selbst weg; Aufräumen entfernt nur ersetzte eigene Vorlagen, die letzte Vorgängerin bleibt
  'probe_vorlage', 'vorlagen_aufraeumen', 'probe_sicherung',
  'delete_snapshot', 'kopieren', 'datenbank_kopieren', 'geheim_uebernehmen', 'isolate_vm', 'image_hochladen', 'image_holen',
  // I8c — Active Directory: Hochstufen, Beitritt, Papierkorb sind nicht sinnvoll zurückzunehmen (Herabstufen/Austritt = eigener Change); Sicherung und Beweis wirken nur additiv
  'wald_anlegen', 'dc_hinzufuegen', 'beitreten', 'grundstruktur', 'sicherung_einrichten', 'sicherung_jetzt', 'papierkorb_beweis',
  // I8d — windows_cluster: Platten einrichten und Features installieren wirken additiv (Entfernen = eigener Change), Validieren schreibt nur einen Bericht
  'platten_einrichten', 'features_installieren', 'cluster_validieren', 'systemplatte_erweitern', 'diagnose_entfernen', 'haengende_bausteine_beenden', 'issuer_zuruecksetzen', 'zertifikat_sperren',
  // I8d — sql_server: Medien/Installation/HADR additiv (Deinstallation = eigener Change); Prüfzeile, Sicherung und Wiederherstellungstest wirken nur additiv
  // v1812 — windows_pki: Root-Anlage ohne Rückweg (CA-Identität), Rolle wirkt additiv (Rückweg features_entfernen nur ohne CA)
  'root_initialisieren', 'crl_erzeugen', 'issuer_anfordern', 'subordinate_signieren', 'issuer_aktivieren', 'trust_aktualisieren', 'ca_sicherung', 'ca_sicherung_kopieren',
  // Etappe 3a — Sperren ist endgültig
  'codesignatur_sperren',
  // Etappe 3b — Anfordern/Genehmigen/Installieren wirken additiv (keine Bindung an SQL); Ausstellen ist nicht zurückzunehmen (Widerruf separat)
  'sql_tls_anfordern', 'sql_tls_genehmigen', 'sql_tls_installieren', 'erneuerung_anfordern',
  // I8e Etappe 3 — Ausstellen einer Linux-Anforderung ist nicht zurückzunehmen (Widerruf separat)
  'fremd_csr_ausstellen',
  // v1856 — Etappe 4: ein Dienstneustart ist nicht zurückzunehmen (bei Fehler Halt, Bindung separat zurück); das Wiederherstellen ist selbst
  // der Rückweg; ein entfernter ungesendeter Schlüssel ist nicht wiederherstellbar
  'engine_neustart', 'engine_wiederanlauf', 'zertifikat_bindung_wiederherstellen', 'anforderung_entfernen',
  // v1858 — Aufbewahrung löscht nur ältere geprüfte Sicherungssätze über der Grenze
  'ca_sicherung_aufraeumen',
  // v1859 — Restore-Test richtet eine CA in einer netzlosen Wegwerf-VM ein; Rückweg ist das Löschen der VM (eigener Schritt)
  'ca_wiederherstellung_testen',
  // v1866 — PKI-Lab: Bausteine nur auf Wegwerf-Lab-Rechnern; Rückweg ist der Abbau des Labs (VMs löschen, eigener Schritt/Change)
  'lab_namen_setzen', 'lab_ca_einrichten', 'lab_root_vertrauen', 'lab_sql_installieren', 'lab_zertifikat_ausstellen', 'lab_zertifikat_sperren', 'lab_crl_dienst', 'lab_zertifikat_binden', 'tls_negativtest',
  // v1871 — UniFi: entfernt nur Zonenverweise auf nicht mehr existierende Netze; ein Rückweg zeigte wieder auf nichts
  'remove_orphan_zone_networks',
  'sql_medien_laden', 'sql_installieren', 'hadr_aktivieren', 'pruefdaten_schreiben', 'sql_sicherung', 'wiederherstellung_testen']); // v1658 Registry: zusätzliches Image, kein laufender Dienst betroffen; // v1614 isolate_vm macht eine Rettungskopie nur sicherer
/** Aktionen, die ihr Ergebnis selbst prüfen (Prüfsumme, Zeilenzahl, Größe, Datei) — eigene Prüfung optional */
const SELBST_GEPRUEFT = new Set([
  // v2046 — Probe liest ihren Vermerk zurück, Aufräumen meldet jede nicht entfernte Vorlage als Fehler
  'probe_vorlage', 'vorlagen_aufraeumen', 'probe_sicherung',
  // v1865/v1866 — ISO hashgeprüft, CD-Laufwerk nachgelesen; PKI-Lab-Bausteine weisen ihr Ergebnis selbst nach (Marker LAB_…/EXPECTED_TLS_FAILURE)
  'iso_ablegen', 'attach_iso', 'detach_iso', 'remove_orphan_zone_networks', 'lab_namen_setzen', 'lab_ca_einrichten', 'lab_root_vertrauen', 'lab_sql_installieren', 'lab_zertifikat_ausstellen', 'lab_zertifikat_sperren', 'lab_crl_dienst', 'lab_zertifikat_binden', 'tls_negativtest',
  // v2003 — datei_ablegen liest Größe und SHA-256 am Ziel nach dem Umbenennen nach
  'datei_ablegen',
  'kopieren', 'datenbank_kopieren', 'geheim_uebernehmen', 'image_hochladen', 'image_holen', 'export_config', 'create_backup_job', 'delete_backup_job', 'set_fixed_ip', 'clear_fixed_ip', 'create_rule', 'delete_rule', 'create_static_route', 'delete_static_route', 'restore_backup', 'isolate_vm',
  // v1847 — PKI Etappe 3a: die Codesignatur-Bausteine prüfen ihr Ergebnis selbst (Vorlage auf der CA mit Flags; Zertifikat kryptografisch
  // gegen Schlüssel, Name, Verwendung, Aussteller; Sperrung in der CA-Datenbank; Schalter mit gültigem Material) und schlagen sonst fehl
  'codesignatur_vorlage_anlegen', 'codesignatur_vorlage_entfernen', 'codesignatur_einrichten', 'codesignatur_sperren', 'codesignatur_schalten',
  'sql_tls_vorlage_anlegen', 'sql_tls_vorlage_entfernen', 'sql_tls_anfordern', 'sql_tls_genehmigen', 'sql_tls_installieren', 'erneuerung_anfordern',
  // I8e Etappe 3 — Linux-Vorlage (Flags, Gruppe zurückgelesen) und Ausstellung (Schlüssel = Anforderung, Kette, SAN, EKU) prüfen sich selbst
  'sql_tls_linux_vorlage_anlegen', 'sql_tls_linux_vorlage_entfernen', 'fremd_csr_ausstellen',
  // v1856 — Etappe 4: Bindung lesen sie nach dem Schreiben zurück, der Neustart wartet auf SECONDARY/HEALTHY/SYNCHRONIZED, das Entfernen prüft Speicher und Schlüsseldatei
  'zertifikat_binden', 'zertifikat_bindung_wiederherstellen', 'engine_neustart', 'engine_wiederanlauf', 'anforderung_entfernen', 'ca_sicherung_aufraeumen', 'ca_wiederherstellung_testen']); // I6: schreiben nur am neuen Ziel bzw. in den Tresor, die Quelle bleibt unberührt // Übergangsjob/feste IP 22.10.: lesen selbst nach
/**
 * I8e — Selbstprüfung je Skill (Aktionsnamen wie installieren/konfigurieren sind zu allgemein für die globale Liste): die linux_sql-Bausteine
 * prüfen ihr Ergebnis selbst — Platten (Quelle + XFS am Ziel), Installation (sa-Anmeldung, Version, Edition, Dienst aktiviert),
 * Konfiguration (mssql.conf-Werte, tempdb-Dateien und -Lage, max server memory value_in_use), Login (Kennwort, aktiv, Serverrollen),
 * Prüfdaten (Zeilen, SHA-256, FULL).
 */
const SELBST_GEPRUEFT_JE_SKILL: Readonly<Record<string, ReadonlySet<string>>> = {
  // I8e Task 4: Sicherung (Jobs + Probe-Kopie mit fester Zugangsdatei), Sicherung jetzt (auf fs01 bestätigt), Restore-Beweis (RESTORE_VERIFIED)
  linux_sql: new Set(['platten_einrichten', 'installieren', 'konfigurieren', 'login_anlegen', 'pruefdaten_anlegen', 'sicherung_einrichten', 'sicherung_jetzt', 'wiederherstellen_pruefen', 'kettengrenzen_uebernehmen',
    // Owner 19.11.2026 — reste_entfernen: danach liegen genau die Dateien in Gebrauch noch (Selbstprüfung im Baustein)
    'reste_entfernen',
    // I8e Etappe 3 Task 4 — Beitritt (realm list, id, getent group, Keytab, testjoin) und Verlassen (sssd aus, Dateien weg, NSS ohne sss)
    'ad_beitreten', 'ad_verlassen',
    // Ruling R11 — Zeitquelle: synchronisiert mit einem DC (NTPSynchronized, Server, Offset < 1 s); Rückweg: Drop-in weg, timesyncd läuft
    'zeitquelle_einrichten', 'zeitquelle_entfernen',
    // Etappe 3 Task 5 — Keytab: klist -k -e (alle SPNs + Konto × AES in der AD-kvno), kinit -k, kvno -k, Rechte, mssql-conf zurückgelesen;
    // Rückweg: mssql-conf-Werte und Keytab weg (Fremdes bleibt)
    'kerberos_einrichten', 'kerberos_entfernen',
    // Etappe 3 Task 6 — TLS: Anforderung (Signatur, Modulus = Schlüssel, Subject, SANs), Einspielen (Kette, Modulus, SANs, Laufzeit,
    // Vertrauensspeicher, Rechte, mssql-conf und Manifest zurückgelesen); Rückweg: mssql-conf-Werte nicht mehr Alfreds, Manifest weg
    'tls_anfordern', 'tls_einspielen', 'tls_entfernen',
    // Etappe 3 Task 7 — Zertifikatsprüfung: an prüft Zertifikat (Manifest, mssql.conf, Ablauf, Kette + Name), Probe -N, danach sql_ziel + Verbindung
    // über den Schalter (sonst voriger Zustand zurück); aus prüft, dass kein Schalter mehr gelesen wird
    'tls_pruefung_schalten',
    // Etappe 3 Task 8 — Erzwingen: Vorbedingungen (TLS, Schalter, Probe, Pacemaker) und mssql.conf zurückgelesen; AD-Login: Kataloge
    // zurückgelesen (Typ G, aktiv, Server-/Datenbankrolle, SID); Entfernen: vermerkte Objekte weg
    'tls_erzwingen', 'ad_login', 'ad_login_entfernen',
    // #979 — Zertifikatspfad: mssql.conf, Manifest, Kopie und Rechte zurückgelesen
    'tls_pfad_umstellen',
    // I8e Folge-Etappe — Logins (Anmeldung als beide, Rechte-Nachweis), sa (is_disabled + Host-Marke zurückgelesen), Notfallweg (Anmeldung als sa)
    'alfred_logins_anlegen', 'alfred_logins_entfernen', 'sa_schalten', 'sa_kennwort_setzen',
    // Owner 24.11. — Jobverlauf-Recht: Rechte im msdb-Katalog zurückgelesen (2 bzw. 0)
    'jobverlauf_recht',
    // Owner 23./24.11. — CU-Update: ProductVersion, Paketversionen + hold, mssql.conf-Hash zurückgelesen; Fortsetzen: keine angehalten
    'aktualisieren', 'hadr_fortsetzen']),
  // I8e Task 4 — Dienstkonto: Anlage prüft LDAP-Anmeldung mit dem Tresor-Kennwort, aktiv, Flags, OU; Entfernen prüft die Abwesenheit
  // I8e Etappe 3 — SPNs (genau einmal im Wald, am Konto), Computerkonto (aktiv, OU, Kennwort in diesem Lauf gesetzt), PTR (Auflösung an
  // allen DCs), Gruppe (Mitglieder zurückgelesen); die Rückwege prüfen die Abwesenheit
  // Ruling R34 (I8e L6) — Admin-Anmeldung: RDP an, NLA an, Regel aktiv, Gruppe Mitglied (Skript + Skill); Rückweg: Gruppe weg, RDP wie vorher
  windows_ad: new Set(['dienstkonto_anlegen', 'dienstkonto_entfernen', 'spn_setzen', 'spn_entfernen', 'computerkonto_vorbereiten', 'computerkonto_entfernen', 'dns_ptr', 'dns_ptr_loeschen', 'gruppe_anlegen', 'gruppe_entfernen',
    'admin_anmeldung_einrichten', 'admin_anmeldung_entfernen']),
  // Ruling R33 (I8e L6) — SSMS: Erfolg nur mit belegten Versionen von SSMS, sqlcmd und ODBC 18; Rückweg prüft je Teil die Abwesenheit
  // Owner 25.11. — VssOption: Wert und Typ DWORD zurückgelesen
  sql_server: new Set(['ssms_installieren', 'ssms_entfernen', 'vss_kopie_schalten']),
  // I8e Paket 2 — HA-Grundlage prüft hosts-Auflösung, Paketversionen + hold, Watchdog-Kennung/-Besitzer, nft-Tabelle + Dienst, hacluster, HADR, pcsd
  // Task 3 — Cluster: alle Knoten online, Quorum n/n, sbd läuft/aktiviert, have-watchdog, Eigenschaften; Entfernen: keine corosync.conf
  // des Clusters mehr auf irgendeinem Knoten, Cluster-Dienste aus
  // Task 4 — Fencing: fencing_pruefen prüft die Vorbedingungen, schreibt die Test-Datei und weist die geplanten Timer nach (die Wirkung —
  // Reset — belegt fencing_belegen); fencing_belegen schreibt den Beleg nur mit Beweis und liest ihn gegen die Cluster-Identität zurück
  // Task 5 — AG: ag_anlegen prüft Primär, Sekundär SYNCHRONIZED, required_sync 0 in SQL und Ressource, VIP auf dem Primär; ag_entfernen
  // prüft, dass AG, Endpunkt, alfred_ag_*-Objekte, Pacemaker-Login und Zugangsdatei weg sind (Datenbanken bleiben, Zustand gemeldet)
  // Task 6 — ag_failover prüft Primär/Promoted/VIP auf dem Ziel, Gegenstelle SECONDARY und synchron, required_sync 0 in SQL und Ressource,
  // keine Standort-Bedingung mehr (pcs resource clear)
  linux_ha: new Set(['ha_vorbereiten', 'cluster_anlegen', 'cluster_entfernen', 'fencing_pruefen', 'fencing_belegen', 'ag_anlegen', 'ag_entfernen', 'ag_failover',
    // I8e Folge-Etappe — Standby: standby-Attribut in crm_mon zurückgelesen
    'knoten_standby',
    // v2072 — Modul und Gerät nachgelesen; Dienste, Knoten im Cluster; Paketstand und Modul; boot_id, Kernel, Dienste, Quorum
    'watchdog_modul', 'cluster_dienste', 'os_aktualisieren', 'knoten_neustart']),
  // Owner 27.11. — Portainer: image_setzen liest Datei und Container (Config.Image, running) zurück; zurücksetzen prüft Datei-Hash und Container
  portainer: new Set(['image_setzen', 'stack_zuruecksetzen']),
  // v2059 — Namen, Laufzeit, Kette und Schlüssel vor dem Ablegen geprüft, Hashes am Ziel nachgelesen; Entfernen bestätigt das Ziel
  tls_zertifikate: new Set(['probe', 'einrichten', 'erneuern', 'entfernen']),
};
/**
 * I8e Paket 2 Task 3 — Aktionen, die immer einen echten Rückweg brauchen, auch beim Neuaufbau: cluster_anlegen wirkt auf alle drei
 * Knoten (auch das bestehende sqllnx01) — Rückweg genau linux_ha.cluster_entfernen (Task 4, Carry-over 4: kein anderer Rückweg zählt).
 */
const RUECKWEG_PFLICHT_JE_SKILL: Readonly<Record<string, ReadonlyMap<string, { skill: string; aktion: string; text: string; parameter?: (hin: Record<string, unknown>, rueck: Record<string, unknown>) => string | undefined }>>> = {
  // Task 5 — ag_anlegen wirkt auf alle drei Knoten und den Cluster: Rückweg genau linux_ha.ag_entfernen
  // Task 6 — ag_failover: Rückweg genau ag_failover zurück zum bisherigen Primär (zugang und ziel vertauscht)
  // Owner 27.11. — Portainer: image_setzen sichert die bisherige Stack-Datei, Rückweg genau stack_zuruecksetzen auf demselben Zugang und Stack
  tls_zertifikate: new Map([
    ['einrichten', { skill: 'tls_zertifikate', aktion: 'entfernen', text: 'tls_zertifikate.entfernen (name wie einrichten)', parameter: (hin, rueck) => (hin.name === rueck.name ? undefined : `entfernen: name = ${String(hin.name)} wie einrichten`) }],
  ]),
  portainer: new Map([
    ['image_setzen', { skill: 'portainer', aktion: 'stack_zuruecksetzen', text: 'portainer.stack_zuruecksetzen (zugang, stack wie image_setzen)', parameter: gleicherStack }],
  ]),
  linux_ha: new Map([
    ['cluster_anlegen', { skill: 'linux_ha', aktion: 'cluster_entfernen', text: 'linux_ha.cluster_entfernen (zugang, cluster)' }],
    ['ag_anlegen', { skill: 'linux_ha', aktion: 'ag_entfernen', text: 'linux_ha.ag_entfernen (zugang, ag)' }],
    ['ag_failover', { skill: 'linux_ha', aktion: 'ag_failover', text: 'linux_ha.ag_failover (zugang = Ziel, ziel = bisheriger Primär)', parameter: failoverZurueck }],
    // I8e Folge-Etappe — Standby: Rückweg genau knoten_standby mit umgekehrtem an auf demselben Zugang
    ['knoten_standby', { skill: 'linux_ha', aktion: 'knoten_standby', text: 'linux_ha.knoten_standby (zugang, an umgekehrt)', parameter: schalterZurueck('knoten_standby') }],
    ['cluster_dienste', { skill: 'linux_ha', aktion: 'cluster_dienste', text: 'linux_ha.cluster_dienste (zugang, an umgekehrt)', parameter: schalterZurueck('cluster_dienste') }],
  ]),
  // I8e Etappe 3 Task 4 — Domänenbeitritt: Rückweg genau linux_sql.ad_verlassen auf demselben Zugang (auch beim Neuaufbau)
  linux_sql: new Map([
    ['ad_beitreten', { skill: 'linux_sql', aktion: 'ad_verlassen', text: 'linux_sql.ad_verlassen (zugang)', parameter: gleicherZugang('ad_verlassen') }],
    // Ruling R11 — Zeitquelle: Rückweg genau linux_sql.zeitquelle_entfernen auf demselben Zugang
    ['zeitquelle_einrichten', { skill: 'linux_sql', aktion: 'zeitquelle_entfernen', text: 'linux_sql.zeitquelle_entfernen (zugang)', parameter: gleicherZugang('zeitquelle_entfernen') }],
    // Etappe 3 Task 5 — Keytab: Rückweg genau linux_sql.kerberos_entfernen auf demselben Zugang
    ['kerberos_einrichten', { skill: 'linux_sql', aktion: 'kerberos_entfernen', text: 'linux_sql.kerberos_entfernen (zugang)', parameter: gleicherZugang('kerberos_entfernen') }],
    // Etappe 3 Task 6 — TLS: Rückweg genau linux_sql.tls_entfernen auf demselben Zugang
    ['tls_einspielen', { skill: 'linux_sql', aktion: 'tls_entfernen', text: 'linux_sql.tls_entfernen (zugang)', parameter: gleicherZugang('tls_entfernen') }],
    // Etappe 3 Task 7 — Zertifikatsprüfung: Rückweg genau tls_pruefung_schalten mit umgekehrtem an auf demselben Zugang
    ['tls_pruefung_schalten', { skill: 'linux_sql', aktion: 'tls_pruefung_schalten', text: 'linux_sql.tls_pruefung_schalten (zugang, an umgekehrt)', parameter: schalterZurueck('tls_pruefung_schalten') }],
    // Etappe 3 Task 8 — Erzwingen: Rückweg genau tls_erzwingen mit umgekehrtem an auf demselben Zugang
    ['tls_erzwingen', { skill: 'linux_sql', aktion: 'tls_erzwingen', text: 'linux_sql.tls_erzwingen (zugang, an umgekehrt)', parameter: schalterZurueck('tls_erzwingen') }],
    // Microsoft #979 — Zertifikatspfad: Rückweg genau tls_pfad_umstellen mit umgekehrtem an auf demselben Zugang
    ['tls_pfad_umstellen', { skill: 'linux_sql', aktion: 'tls_pfad_umstellen', text: 'linux_sql.tls_pfad_umstellen (zugang, an umgekehrt)', parameter: schalterZurueck('tls_pfad_umstellen') }],
    // Etappe 3 Task 8 — AD-Login: Rückweg genau ad_login_entfernen mit denselben Werten (zugang, gruppe, serverrolle, datenbank, datenbankrolle)
    ['ad_login', { skill: 'linux_sql', aktion: 'ad_login_entfernen', text: 'linux_sql.ad_login_entfernen (zugang, gruppe, serverrolle, datenbank, datenbankrolle wie ad_login)', parameter: adLoginZurueck }],
    // I8e Folge-Etappe — Alfred-Logins: Rückweg genau alfred_logins_entfernen; sa schalten: Rückweg genau sa_schalten mit umgekehrtem an
    ['alfred_logins_anlegen', { skill: 'linux_sql', aktion: 'alfred_logins_entfernen', text: 'linux_sql.alfred_logins_entfernen (zugang)', parameter: gleicherZugang('alfred_logins_entfernen') }],
    ['sa_schalten', { skill: 'linux_sql', aktion: 'sa_schalten', text: 'linux_sql.sa_schalten (zugang, an umgekehrt)', parameter: schalterZurueck('sa_schalten') }],
    // Owner 24.11. — Jobverlauf-Recht: Rückweg genau jobverlauf_recht mit umgekehrtem an (Logins bleiben)
    ['jobverlauf_recht', { skill: 'linux_sql', aktion: 'jobverlauf_recht', text: 'linux_sql.jobverlauf_recht (zugang, an umgekehrt)', parameter: schalterZurueck('jobverlauf_recht') }],
  ]),
  // Ruling R33 (I8e L6) — SSMS: Rückweg genau sql_server.ssms_entfernen auf demselben Zugang (nimmt nur zurück, was der Merker nennt)
  sql_server: new Map([
    ['ssms_installieren', { skill: 'sql_server', aktion: 'ssms_entfernen', text: 'sql_server.ssms_entfernen (zugang)', parameter: gleicherZugang('ssms_entfernen') }],
    // Owner 25.11. — VssOption: Rückweg genau vss_kopie_schalten mit umgekehrtem an auf demselben Zugang
    ['vss_kopie_schalten', { skill: 'sql_server', aktion: 'vss_kopie_schalten', text: 'sql_server.vss_kopie_schalten (zugang, an umgekehrt)', parameter: schalterZurueck('vss_kopie_schalten') }],
  ]),
  // Ruling R34 (I8e L6) — Admin-Anmeldung: Rückweg genau windows_ad.admin_anmeldung_entfernen, derselbe Zugang und dieselbe Gruppe
  windows_ad: new Map([
    ['admin_anmeldung_einrichten', { skill: 'windows_ad', aktion: 'admin_anmeldung_entfernen', text: 'windows_ad.admin_anmeldung_entfernen (zugang, gruppe wie admin_anmeldung_einrichten)', parameter: adminAnmeldungZurueck }],
  ]),
};
/** Ruling R34: admin_anmeldung_entfernen nimmt genau die Gruppe zurück, die admin_anmeldung_einrichten eingetragen hat (Verweise erst zur Laufzeit) */
function adminAnmeldungZurueck(hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined {
  const z = gleicherZugang('admin_anmeldung_entfernen')(hin, rueck); if (z) return z;
  const n = (v: unknown) => (typeof v === 'string' && !v.includes('{{') ? v.trim().toLowerCase() : undefined);
  const [h, r] = [n(hin.gruppe), n(rueck.gruppe)];
  return h && r && h !== r ? `admin_anmeldung_entfernen: rueckweg gruppe ${String(hin.gruppe)} wie admin_anmeldung_einrichten (nicht ${String(rueck.gruppe)})` : undefined;
}
/** Etappe 3 Task 4: der Rückweg wirkt auf denselben Host (Verweise erst zur Laufzeit); Task 4a: für jede Rückweg-Aktion */
/** Owner 27.11. — Portainer-Rückweg: derselbe Zugang und derselbe Stack (Verweise erst zur Laufzeit) */
function gleicherStack(hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined {
  const z = gleicherZugang('stack_zuruecksetzen')(hin, rueck);
  if (z) return z;
  const n = (v: unknown) => (typeof v === 'string' && !v.includes('{{') ? v.trim() : typeof v === 'number' ? String(v) : undefined);
  const [h, r] = [n(hin.stack), n(rueck.stack)];
  return !r ? 'stack_zuruecksetzen braucht stack wie image_setzen' : h && h !== r ? `stack_zuruecksetzen muss denselben Stack zurücksetzen — rueckweg stack ${h} (nicht ${r})` : undefined;
}
function gleicherZugang(aktion: string) {
  return (hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined => {
    const n = (v: unknown) => (typeof v === 'string' && !v.includes('{{') ? v.trim().toLowerCase() : undefined);
    const [h, r] = [n(hin.zugang), n(rueck.zugang)];
    return h && r && h !== r ? `${aktion} muss auf demselben Zugang laufen — rueckweg zugang ${h} (nicht ${r})` : undefined;
  };
}
/** Task 7/8: der Rückweg von tls_pruefung_schalten bzw. tls_erzwingen kehrt an um (true ↔ false) — derselbe Zugang (Verweise erst zur Laufzeit) */
function schalterZurueck(aktion: string) {
  return (hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined => {
    const z = gleicherZugang(aktion)(hin, rueck); if (z) return z;
    if (typeof hin.an === 'boolean' && rueck.an !== !hin.an) return `${aktion}: rueckweg an = ${String(!hin.an)} (Hinweg an = ${String(hin.an)})`;
    return undefined;
  };
}
/** Task 8: ad_login_entfernen nimmt genau das zurück, was ad_login angelegt hat — gleiche Gruppe, Rollen und Datenbank (Verweise erst zur Laufzeit) */
function adLoginZurueck(hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined {
  const z = gleicherZugang('ad_login_entfernen')(hin, rueck); if (z) return z;
  const n = (v: unknown) => (typeof v === 'string' && v.includes('{{') ? undefined : v === undefined ? '' : String(v));
  for (const k of ['gruppe', 'serverrolle', 'datenbank', 'datenbankrolle']) {
    const [h, r] = [n(hin[k]), n(rueck[k])];
    if (h !== undefined && r !== undefined && h !== r) return `ad_login_entfernen: rueckweg ${k} = ${h || '(leer)'} wie ad_login (nicht ${r || '(leer)'})`;
  }
  return undefined;
}
/** Task 6: der Rückweg eines Failovers führt zurück zum bisherigen Primär — zugang/ziel genau vertauscht (Verweise erst zur Laufzeit) */
function failoverZurueck(hin: Record<string, unknown>, rueck: Record<string, unknown>): string | undefined {
  const n = (v: unknown) => (typeof v === 'string' && !v.includes('{{') ? v.trim().toLowerCase() : undefined);
  const [hz, hziel, rz, rziel] = [n(hin.zugang), n(hin.ziel), n(rueck.zugang), n(rueck.ziel)];
  if ((hz && rziel && hz !== rziel) || (hziel && rz && hziel !== rz)) return `ag_failover führt zurück zum bisherigen Primär — rueckweg zugang ${hziel ?? '<ziel>'}, ziel ${hz ?? '<zugang>'} (nicht zugang ${rz ?? '?'}, ziel ${rziel ?? '?'})`;
  return undefined;
}
/**
 * I8e Paket 2 Task 4 — Aktionen ohne Rückweg, aber nur mit genau diesem Grund (ein angegebener Rückweg wird abgewiesen): fencing_pruefen
 * setzt den Testknoten zurück, es gibt nichts zurückzunehmen (die nft-Sperre ist ohne Persistenz und endet per Timer bzw. mit dem Reset).
 * Text gleich FENCING_OHNE_RUECKWEG_GRUND in linux-ha-skill.ts.
 */
const OHNE_RUECKWEG_NUR_MIT_GRUND: Readonly<Record<string, ReadonlyMap<string, string>>> = {
  linux_ha: new Map([['fencing_pruefen', 'Testknoten setzt sich selbst zurück; Beleg folgt mit fencing_belegen'],
    // v2072 — Texte gleich linux-ha-pflege.ts
    ['watchdog_modul', 'nur Kernel-Pakete ergänzt, nichts entfernt und kein Dienst neu gestartet — der laufende Kernel bleibt'],
    ['os_aktualisieren', 'Paketstand nicht zurücknehmbar, ein VM-Snapshot drehte das AG-Replikat zurück — Absicherung: Knoten im Standby, nie der Primär, SQL- und Cluster-Pakete unverändert, der andere Datenknoten bleibt unangetastet'],
    ['knoten_neustart', 'ein Neustart ist nicht zurücknehmbar — Absicherung: Knoten im Standby, nie der Primär, Watchdog-Modul für den Boot-Kernel belegt; kommt er nicht wieder, bleibt er im Standby']]),
  // I8e Etappe 3 Task 6 — tls_anfordern ändert keine Konfiguration (Text gleich TLS_ANFORDERN_GRUND in linux-sql-tls.ts). Ein Rückweg
  // tls_entfernen wäre falsch: bei einer Erneuerung nähme er das laufende Zertifikat weg
  // Owner 23./24.11. — aktualisieren (CU): ein Downgrade wird nicht unterstützt; ein VM-Snapshot als Rückweg drehte das AG-Replikat zurück
  // (Text gleich SQL_UPDATE_OHNE_RUECKWEG in linux-sql-update.ts)
  linux_sql: new Map([['tls_anfordern', 'nur Schlüssel tls.key.neu und Anforderung, keine Konfiguration — tls_entfernen räumt den unbenutzten Schlüssel ab'],
    ['aktualisieren', 'CU nicht zurücknehmbar (Downgrade nicht unterstützt) — Absicherung: Standby, Sekundär zuerst, Primär erst nach dem Failover, Synchronisierung je Knoten geprüft']]),
};
const selbstGeprueft = (skill: string | undefined, aktion: string | undefined) => !!aktion && (SELBST_GEPRUEFT.has(aktion) || !!(skill && SELBST_GEPRUEFT_JE_SKILL[skill]?.has(aktion)));
/**
 * I8e — linux_sql-Aufbau ohne Rückweg nur, wenn derselbe Change die VM vorher per proxmox.provision_vm bereitstellt (Rückweg des Changes
 * = VM löschen) oder ohneSicherungGrund gesetzt ist; sonst gilt wie überall: erst sichern, dann mit Rückweg ändern.
 */
const NEUAUFBAU_SKILLS = new Set(['linux_sql', 'linux_ha']);
/**
 * I8e Task 4 — innerhalb der Neuaufbau-Regel ohne Rückweg zulässig, auch auf bestehenden VMs: eine Sicherung wirkt nur additiv (neue
 * Datei in derselben Kette), der Restore-Beweis legt nur eine Wegwerf-Datenbank alfred_wh_… an und entfernt sie wieder.
 */
const OHNE_RUECKWEG_JE_SKILL: Readonly<Record<string, ReadonlySet<string>>> = {
  // Fix-Welle M-1: kettengrenzen_uebernehmen schreibt nur die lokale Aufzeichnung nach Owner-Prüfung (Unterschied steht im Ergebnis)
  // Microsoft Upgrade Schritt 7 — hadr_fortsetzen stellt nur den Normalzustand her (angehaltene Datenbewegung läuft wieder)
  linux_sql: new Set(['sicherung_jetzt', 'wiederherstellen_pruefen', 'kettengrenzen_uebernehmen', 'hadr_fortsetzen']),
  // I8e Paket 2 Task 4 — fencing_belegen schreibt nur die Beleg-Datei des Knotens (nichts am Cluster oder an Diensten)
  linux_ha: new Set(['fencing_belegen']),
  // v2059 — die Probe legt nichts ab, ein erneuertes Zertifikat ersetzt nur das alte derselben Namen
  tls_zertifikate: new Set(['probe', 'erneuern']),
};

/** Skills, die Changes nie als Schritt benutzen dürfen (Planung/Freigabe selbst, Gerätesteuerung, eigene Software) */
// Final-Welle M2 — bauplan: Vorlagen speichern/freigeben/anwenden nur der Owner im Hauptgespräch, nie ein Change-Schritt
const NIE_SKILLS = new Set(['infrastruktur', 'itsm', 'selbstupdate', 'geraet', 'code_agent', 'claude_code', 'bauplan']);
const VERWEIS = /\{\{\s*(schritt(\d+)\.([a-zA-Z_][\w.]*)|geheim:([a-z0-9][\w.-]{1,60})|geheimdatei:([a-z0-9][\w.-]{1,60})|change:([A-Za-z0-9_-]{1,64})\.schritt(\d+)\.([a-zA-Z_][\w.]*))\s*\}\}/g;
/** Felder, in die ein Verweis nie als ganzer Wert eingesetzt werden darf (wie BEFEHLS_FELDER in change-lauf.ts) */
const BEFEHLS_FELDER = new Set(['befehl', 'command', 'cmd', 'script', 'skript']);
/** I4c — {{geheim:x}} nur als ganzer Wert in Feldern, die die Skill-Sandbox im Log schwärzt (oberste Ebene, exakte Schreibweise) */
const GEHEIM_FELDER = /^(password|secret|token|git_token|apiKey|api_key|accessToken|refreshToken|clientSecret)$/;
/** Vergessene Platzhalter („<host-id>“, „{{host_id}}“) — nicht Verweise und nicht Go-Template-Felder von Docker („{{.Image}}“, „{{json .State}}“) */
// v1716 — Realfall 30.10. (Paket B, Überwachungstext „frei <20GiB oder … Backupdauer>“): ein Vergleich ist kein Platzhalter; „<…>“
// zählt nur, wenn es mit einem Buchstaben beginnt (<IP>, <host-id>, <Passwort>)
const PLATZHALTER = /<[A-Za-zÄÖÜäöüß_][^<>\n]{1,39}>|\{\{(?!\s*(schritt\d+\.[a-zA-Z_][\w.]*\s*\}\}|geheim:[a-z0-9][\w.-]{1,60}\s*\}\}|geheimdatei:[a-z0-9][\w.-]{1,60}\s*\}\}|change:[A-Za-z0-9_-]{1,64}\.schritt\d+\.[a-zA-Z_][\w.]*\s*\}\}|\.|json \.|\(|-\s|(range|with|if|index|println|printf|print|join|len|lower|upper|title|else|end)\b))[^}]*\}\}/; // V3 Fix 1: Verweise bis „}}“ verankert und ohne /i ({{Change:…}}, {{Schritt1.x}} sind Platzhalter); Go-Templates von docker --format (Pilot cf82f3f2: {{range .Config.Env}}…{{end}})

/** v1664 — Befehle, die einen Dienst anhalten bzw. wieder starten (für die Regel „nach dem Stopp nur mit Rückweg“) */
export const DIENST_STOPP = /\b(docker(\s+compose)?(\s+-\S+(\s+\S+)?)*\s+(stop|kill|down|pause)|docker\s+container\s+(stop|kill)|systemctl\s+(stop|kill)|service\s+\S+\s+stop)\b/;
export const DIENST_START = /\b(docker(\s+compose)?(\s+-\S+(\s+\S+)?)*\s+(start|up|restart|unpause)|docker\s+container\s+(start|restart)|systemctl\s+(start|restart)|service\s+\S+\s+(start|restart))\b/;

/**
 * v1673 — Realfall 25.10. (pgsql-p01, peer-Zeile): der Validator wies `ls -l …`, `head -n 1 /etc/…/pg_hba.conf` und `ps -eo … | grep`
 * als „kein reiner Lesebefehl“ ab, obwohl der Motor Prüfbefehle über lesenIntern ausführt — dort läuft alles außerhalb der Leseliste im
 * Lese-Käfig (Dateisystem schreibgeschützt, kein Netz, keine Sockets; liest mit CAP_DAC_READ_SEARCH auch Root-Dateien). Gleiche Regel wie
 * zur Laufzeit: nie-Befehle, mehrzeilige Befehle und Geheimnis-Pfade (außer reinen Metadaten) bleiben abgewiesen.
 */
// Am Anfang eines Befehls (auch nach ;, &&, ||, |, sudo): Werkzeuge, die schreiben, löschen, Dienste steuern oder Pakete ändern; dazu Umleitungen
const VERAENDERND = /(^|[;&|]\s*|\bsudo\s+(-\S+\s+)*)(rm|rmdir|mv|cp|tee|touch|truncate|mkdir|ln|install|chmod|chown|chgrp|dd|kill|pkill|killall|reboot|shutdown|halt|poweroff|useradd|userdel|usermod|passwd|apt(?!-(config|cache)\b)|dnf|yum|pip|npm|systemctl\s+(?!(status|is-active|is-enabled|is-failed|show|cat|list-\S+)\b)\S+|service|docker\s+(?!(ps|logs|inspect|images|image\s+(ls|inspect)|network\s+(ls|inspect)|volume\s+(ls|inspect)|version|info|stats|top|port|compose\s+(ls|ps|version|images))\b)\S+|sed\s+(-\S+\s+)*-i|crontab|mount|umount|psql|mysql|redis-cli)\b/;
/**
 * v2012 — Realfall 23.12. (e22ddf28, Portainer): die Platzprüfung „python3 -c '… sys.exit(0 if frei >= bedarf else 1)'“ wurde dreimal als
 * „verändert etwas“ abgewiesen, weil jedes „>“ als Umleitung galt — auch der Vergleich in Anführungszeichen. Eine Umleitung ist nur ein
 * „>“ AUSSERHALB von Anführungszeichen, das weder auf /dev/null noch auf einen Dateideskriptor (2>&1) zeigt. Wo der Text in
 * Anführungszeichen selbst Shell ist (sh -c, eval, xargs, $(…) in "…") oder awk hineinschreibt (print > "datei"), zählt er mit;
 * unausgeglichene Anführungszeichen → jedes „>“ zählt (fail-closed). Zur Laufzeit ist das Dateisystem im Lese-Käfig ohnehin schreibgeschützt.
 */
const SHELL_IM_TEXT = /\b(sh|bash|dash|zsh|ksh|ash)\b[^;&|]*\s-[a-zA-Z]*c\b|\beval\b|\bxargs\b/;
const HARMLOSES_ZIEL = /^>{1,2}\s*(&\s*(\d+|-)|\/dev\/null)(?=$|[\s;&|)<>"'`])/;
export function schreibUmleitung(befehl: string): string | undefined {
  const jede = (t: string): string | undefined => {
    for (let i = t.indexOf('>'); i >= 0; i = t.indexOf('>', i + 1)) {
      if (HARMLOSES_ZIEL.test(t.slice(i))) { if (t[i + 1] === '>') i++; continue; }
      return t.slice(i, i + 40);
    }
    return undefined;
  };
  if (SHELL_IM_TEXT.test(befehl)) return jede(befehl);
  const awk = /\b[gmn]?awk\b/.test(befehl);
  let offen = ''; // Text außerhalb von Anführungszeichen, quotierte Stücke durch Q ersetzt
  for (let i = 0; i < befehl.length; i++) {
    const c = befehl[i]!;
    if (c === '\\') { offen += 'Q'; i++; continue; }
    if (c !== "'" && c !== '"') { offen += c; continue; }
    let z = i + 1;
    while (z < befehl.length && befehl[z] !== c) z += c === '"' && befehl[z] === '\\' ? 2 : 1;
    if (z >= befehl.length) return jede(befehl);
    const inhalt = befehl.slice(i + 1, z);
    if (c === '"' && /\$\(|`/.test(inhalt)) { const u = jede(inhalt); if (u) return u; }
    if (awk && /\bprintf?\b[^;}]*>/.test(inhalt)) return inhalt.slice(inhalt.search(/\bprintf?\b[^;}]*>/)).slice(0, 40);
    // Ziel in Anführungszeichen (> "/tmp/x") bleibt eine Umleitung; "/dev/null" bleibt harmlos
    offen += inhalt === '/dev/null' ? '/dev/null' : 'Q'; i = z;
  }
  return jede(offen);
}
/**
 * v1782 — Realfall 09.11. (I8c C fec4e344 Schritt 5): „powershell -NoProfile -Command "if(@(Get-ADReplicationFailure …)…"“ bestand die
 * Planprüfung (sie kannte nur Linux-Regeln) und wartete 30 min im Windows-Lese-Käfig, der den Befehl nie annehmen kann. Prüfbefehle
 * für Windows prüft der Plan wie die Laufzeit: feste Leseliste oder genau eine Pipeline aus freigegebenen Cmdlets mit festen Werten.
 */
const WIN_PRUEF_HINWEIS = 'Windows-Prüfbefehle laufen im Lese-Käfig: kein powershell-Aufruf, keine Variablen, kein if, keine Skriptblöcke, kein AD-Modul — nur eine Pipeline aus Get-Cmdlets der Freigabeliste (z. B. „Get-Service -Name NTDS“). AD-Zustand (Domänencontroller, Replikation, DNS-Client) als pruefung {typ:"skill", skill:"windows_ad", aktion:"status", parameter:{zugang}, erwartet:"Replikation fehlerfrei" bzw. "DNS-Client 10.0.0.2,10.0.0.3"}; DNS-Auflösung als pruefung {typ:"skill", skill:"windows_ad", aktion:"dns_aufloesen", parameter:{zugang, fqdn, server}, erwartet:"<ip>"}';
export function istWindowsBefehl(befehl: string): boolean {
  return /^\s*(powershell|pwsh)(\.exe)?\b/i.test(befehl) || /(^|[\s(|;{@])(Get|Select|Where|Sort|Format|Measure|Group|ConvertTo|ConvertFrom|Out|Set|New|Remove|Invoke|Add|Enable|Disable|Install|Uninstall|Test|Start|Stop|Restart|Import|Resolve)-[A-Z][A-Za-z]+\b/.test(befehl);
}
function windowsPruefbefehlFehler(befehl: string): string | undefined {
  const k = windowsBefehlsklasse(befehl);
  if (k === 'nie') return 'ist nie erlaubt';
  if (k === 'lesen') return undefined;
  if (/^\s*(powershell|pwsh)(\.exe)?\b/i.test(befehl)) return `ist ein powershell-Aufruf — ${WIN_PRUEF_HINWEIS}`;
  const g = windowsKaefigGrund(befehl.trim());
  if (g) return `— ${g}. ${WIN_PRUEF_HINWEIS}`;
  if (/[$`{};@]|\bif\s*\(/.test(befehl)) return `enthält Variablen, Skriptblöcke oder mehrere Anweisungen — ${WIN_PRUEF_HINWEIS}`;
  const erlaubt = new Set<string>(WIN_KAEFIG_CMDLETS.map(c => c.toLowerCase()));
  const fremd = befehl.split('|').map(t => t.trim().split(/\s+/)[0] ?? '').filter(c => c && !erlaubt.has(c.toLowerCase()));
  if (fremd.length) return `nutzt ${fremd.join(', ')} — nicht im Lese-Käfig. ${WIN_PRUEF_HINWEIS}`;
  return undefined;
}

/**
 * v2001 — Realfall 03.12. 23:00 (LiveKit b0e66881): `grep -c "docker restart" /etc/…/hook` wurde als „Docker im Lese-Käfig“ abgewiesen —
 * der Suchtext ist Daten, kein Befehl. Ersetzt in Segmenten der grep-Familie (grep, egrep, fgrep, zgrep, rg; auch nach sudo/Pfad, in
 * Pipes, nach ;, &&, ||, in $(…)) das Suchmuster durch MUSTER: gequotet, ungequotet, -e/--regexp, -eMUSTER. Ein Muster mit $ oder `
 * (Ersetzung läuft trotzdem) bleibt stehen; Code in Anführungszeichen anderer Werkzeuge (python3 -c, sh -c) bleibt geprüft.
 * Unausgeglichene Anführungszeichen → Befehl unverändert (fail-closed).
 */
const GREP_FAMILIE = new Set(['grep', 'egrep', 'fgrep', 'zgrep', 'zegrep', 'zfgrep', 'rg']);
export function ohneSuchmuster(befehl: string): string {
  type T = { a: number; e: number; text: string; ersetzung: boolean };
  const segmente: T[][] = [[]];
  const n = befehl.length; let i = 0;
  while (i < n) {
    const c = befehl[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if ('|;&()<>'.includes(c)) { segmente.push([]); i++; continue; }
    const a = i; let text = ''; let ersetzung = false;
    while (i < n && !/\s/.test(befehl[i]!) && !'|;&()<>'.includes(befehl[i]!)) {
      const d = befehl[i]!;
      if (d === "'") { const z = befehl.indexOf("'", i + 1); if (z < 0) return befehl; text += befehl.slice(i + 1, z); i = z + 1; continue; }
      if (d === '"') {
        let z = i + 1; while (z < n && befehl[z] !== '"') z += befehl[z] === '\\' ? 2 : 1;
        if (z >= n) return befehl;
        const inhalt = befehl.slice(i + 1, z); if (/[$`]/.test(inhalt)) ersetzung = true;
        text += inhalt; i = z + 1; continue;
      }
      if (d === '\\') { text += befehl[i + 1] ?? ''; i += 2; continue; }
      if (d === '$' || d === '`') ersetzung = true;
      text += d; i++;
    }
    segmente[segmente.length - 1]!.push({ a, e: i, text, ersetzung });
  }
  const ersetzen: T[] = [];
  for (const s of segmente) {
    let k = 0;
    while (k < s.length && (s[k]!.text === 'sudo' || (k > 0 && s[k - 1]!.text === 'sudo' && s[k]!.text.startsWith('-')))) k++;
    if (k >= s.length || !GREP_FAMILIE.has(s[k]!.text.split('/').pop()!)) continue;
    let mitE = false; let frei: T | undefined; let nurDateien = false;
    for (let j = k + 1; j < s.length; j++) {
      const t = s[j]!.text;
      if (!nurDateien && t === '--') { nurDateien = true; continue; }
      if (!nurDateien && /^--regexp=/.test(t)) { ersetzen.push(s[j]!); mitE = true; continue; }
      if (!nurDateien && /^-[a-zA-Z]*e$/.test(t)) { if (s[j + 1]) ersetzen.push(s[j + 1]!); mitE = true; j++; continue; }
      if (!nurDateien && /^-[a-zA-Z]*e./.test(t) && !t.startsWith('--')) { ersetzen.push(s[j]!); mitE = true; continue; }
      if (!nurDateien && /^-[a-zA-Z]*[fmABCdDgtT]$/.test(t)) { j++; continue; }
      if (!nurDateien && t.startsWith('-') && t.length > 1) continue;
      if (!frei) frei = s[j]!; // erstes freies Argument = Muster (ohne -e/-f), danach Dateien
      if (nurDateien && frei) break;
    }
    if (!mitE && frei) ersetzen.push(frei);
  }
  let aus = befehl;
  for (const t of ersetzen.filter(t => !t.ersetzung).sort((x, y) => y.a - x.a)) aus = aus.slice(0, t.a) + 'MUSTER' + aus.slice(t.e);
  return aus;
}

/**
 * v2006 — Realfall 18.12. (cb941499 Schritt 13): pg_dump schrieb 182 GB Datenbank nach /var/backups auf die 29-GB-Systemplatte von
 * pgsql-p01, brach mit „No space left on device“ ab und ließ 20 GiB Teildatei zurück (/ 100 % bis 22.12.). Ein Dump in einem
 * ändernden Schritt braucht deshalb VOR dem Dump eine Platzprüfung im selben Befehl: df/findmnt/stat -f bzw. Python
 * shutil.disk_usage/os.statvfs. Erkannt in allen Schreibformen: Pfad (/usr/lib/postgresql/17/bin/pg_dump), nach runuser/sudo/
 * docker exec, in $(…), in Anführungszeichen (sh -c "…"). grep-Suchtexte zählen nicht (ohneSuchmuster).
 */
const DUMP_WERKZEUG = /(?:^|[\s;&|(`'"/=])(pg_dump|pg_dumpall|pg_basebackup|mysqldump|mariadb-dump|mariadb-backup|mariabackup|xtrabackup|mongodump)(?=$|[\s;&|)`'"])/;
const PLATZ_PRUEFUNG = /(?:^|[\s;&|(`'"/=])(df|findmnt)(?=$|[\s;&|)`'"])|(?:^|[\s;&|(`'"/=])stat\s+(?:-[a-zA-Z]*f|--file-system)\b|\bdisk_usage\s*\(|\bstatvfs\s*\(/;
/**
 * v2006 — Rückweg-Befehl, der nur liest: jedes Segment (getrennt durch ; & | Zeilenumbruch) beginnt (nach sudo) mit einem reinen
 * Lesewerkzeug, ohne Umleitung in eine Datei und ohne find -delete/-exec. Ergänzt die Leseliste des Fernzugriffs, die z. B.
 * „ls -ld /var/backups/…“ nicht führt (Realfall cb941499: genau dieser Rückweg).
 */
const NUR_LESEWERKZEUG = new Set(['ls', 'stat', 'test', '[', 'cat', 'echo', 'printf', 'find', 'du', 'df', 'head', 'tail', 'wc', 'true', 'file', 'readlink', 'realpath', 'getfacl', 'id', 'pwd', 'date', 'hostname', 'sha256sum', 'md5sum',
  ':', 'false', 'exit', 'sleep', 'logger', 'wait']); // v2029 — Scheinrückwege, die gar nichts tun
export function befehlNurLesend(befehl: string): boolean {
  // v2029 — harmlose Umleitungen und Shell-Hüllen verdecken den Inhalt nicht: „echo ok >/dev/null 2>&1“, „sh -c 'true'“
  let b = befehl.replace(/^\s*#.*$/gm, '').replace(/\s*(?:\d|&)?>{1,2}\s*\/dev\/(?:null|stdout|stderr)\b/g, '').replace(/\s*\d?>&\s*\d\b/g, '').replace(/^\s*set\s+[-+][\w -]*$/gm, '').trim();
  const huelle = /^(?:sudo\s+)?(?:\/(?:usr\/)?bin\/)?(?:ba|da)?sh\s+-[a-z]*c\s+(['"])([^'"]*)\1$/.exec(b); if (huelle) b = huelle[2]!.trim();
  if (!b || />/.test(b) || /\bfind\b[^;&|\n]*\s-(delete|exec|execdir|ok|okdir|fprint\S*|fls)\b/.test(b) || /[`]|\$\(/.test(b)) return false;
  return b.split(/[;&|\n]+/).map(s => s.trim()).filter(Boolean).every(seg => {
    const w = seg.split(/\s+/); let k = 0;
    while (w[k] === 'sudo' || (k > 0 && w[k - 1] === 'sudo' && w[k]?.startsWith('-'))) k++;
    return NUR_LESEWERKZEUG.has((w[k] ?? '').split('/').pop()!);
  });
}

/**
 * v2020 — Realfall 24.12. (fa1a92bb Schritt 11): der Rückweg war ein eigenes Skript aus „qm shutdown … ; qm status | grep stopped ; qm
 * rollback ; qm start“. Unter Proxmox-HA kehrt „qm shutdown“ sofort zurück, die Prüfung brach ab und authProxy blieb aus. Ein- und
 * Ausschalten und Zurücksetzen gibt es deshalb in Changes nur über die Bausteine des proxmox-Skills. Erkannt in allen Schreibformen:
 * Shell, Pfad (/usr/sbin/qm), Variable ($QM), Python-Liste ['qm','shutdown',…], pvesh, ha-manager, zfs rollback einer VM-Platte.
 */
export function vmSteuerungRoh(roh: string): string | undefined {
  const b = ohneSuchmuster(roh).replace(/\\\r?\n/g, ' ').replace(/["'`,[\]()]/g, ' ').replace(/[ \t]+/g, ' ');
  const m = /(?:^|[\s;&|/=])(?:(?:qm|pct)|\$\{?\w*(?:qm|pct)\w*\}?) (shutdown|stop|reboot|reset|suspend|rollback)(?=$|[\s;&|])/i.exec(b)
    ?? /\bha-manager (?:(?:set|crm-command)\b|add\b[^;&|\n]*\b(?:stopped|disabled|ignored)\b)/.exec(b) // remove schaltet die VM nicht aus (Rückweg von add)
    ?? /\bpvesh (?:create|set) \S*\/(?:status\/(?:shutdown|stop|reboot|reset|suspend)|rollback)\b/.exec(b)
    ?? /\bzfs rollback\b[^;&|\n]*\b(?:vm|subvol)-\d+-/.exec(b);
  return m ? `„${m[0].trim()}“ im eigenen Befehl — VMs und Container in Changes nur über die Bausteine proxmox.shutdown_vm / stop_vm / reboot_vm / rollback_snapshot steuern (warten auf den echten Zustand, auch unter Proxmox-HA; rollback_snapshot startet die VM danach wieder). Als Rückweg einer VM-Änderung genau proxmox.rollback_snapshot` : undefined;
}

/**
 * v2029 — Realfall 24.12. (09d0d993, erster Lauf): „ssh“ ohne -n in einem Skript, das die Shell von der Standardeingabe las, verschluckte den
 * Rest des Skripts; der Schritt endete still mit Exit 0. Die ForceCommand-Datei lag in /run, das noexec eingehängt ist, und startete nie.
 */
export const BEFEHL_MAX_ZEICHEN = 100_000;
export function skriptFallen(roh: string): string[] {
  if (roh.length > BEFEHL_MAX_ZEICHEN) return [`Befehl mit ${roh.length} Zeichen ist zu lang für die Prüfung (höchstens ${BEFEHL_MAX_ZEICHEN}) — als Datei ablegen (fernzugriff datei_ablegen) und von dort ausführen`];
  const aus: string[] = [];
  const s = sshSchlucktSkript(roh); if (s) aus.push(s);
  const r = startAusRun(roh); if (r) aus.push(r);
  return aus;
}

const HEREDOC = /<<-?\s*(["']?)([A-Za-z_]\w*)\1/;
/** Heredocs eines Texts: Zeile mit <<, Inhalt; rest = Text ohne die Inhalte */
function heredocs(text: string): { rest: string; teile: Array<{ kopf: string; nach: string; inhalt: string }> } {
  const z = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/); const rest: string[] = []; const teile: Array<{ kopf: string; nach: string; inhalt: string }> = [];
  for (let i = 0; i < z.length; i++) {
    const m = HEREDOC.exec(z[i]!.replace(/<<</g, '   '));
    rest.push(z[i]!);
    if (!m) continue;
    const inhalt: string[] = []; let j = i + 1;
    while (j < z.length && z[j]!.trim() !== m[2]) inhalt.push(z[j++]!);
    if (j >= z.length) continue; // kein Ende: kein Heredoc
    teile.push({ kopf: z[i]!.slice(0, m.index), nach: z[i]!.slice(m.index + m[0].length), inhalt: inhalt.join('\n') });
    i = j;
  }
  return { rest: rest.join('\n'), teile };
}
const SHELL_STDIN = /(?:^|[\s'"/(])(?:ba|da|k|z)?sh(?:\s+-[a-zA-Z]+|\s+-o\s+\w+|\s+--)*\s*['"]?\s*$/; // Shell nur mit Optionen: das Skript kommt von stdin
const SHELL_S = /(?:^|[\s'"/(])(?:ba|da|k|z)?sh\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*s\b/; // sh -s [Argumente]
/** Wörter einer Befehlszeile; Anführungszeichen halten zusammen (Alternativen schließen sich aus: lineare Laufzeit) */
const worte = (t: string): string[] => t.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? [];
/** Wörter nach den Optionen; mitWert = Optionen, deren Wert im nächsten Wort steht */
function nachOptionen(w: string[], mitWert: RegExp): string[] {
  let i = 0;
  while (i < w.length && w[i]!.startsWith('-')) { if (w[i] === '--') { i++; break; } i += mitWert.test(w[i]!) ? 2 : 1; }
  return w.slice(i);
}
/** ssh <host> ohne Befehl: die Anmelde-Shell liest stdin */
function sshNurZiel(a: string): boolean {
  const w = worte(a); const i = w.findIndex(x => /(?:^|\/)ssh$/.test(x));
  return i >= 0 && nachOptionen(w.slice(i + 1), /^-[a-zA-Z]*[bcDEeFIiJLlmOopQRSWw]$/).length === 1;
}
const SYSTEMD_MIT_WERT = /^(?:-[a-zA-Z]*[pEuHMC]|--(?:unit|property|setenv|uid|gid|slice|description|host|machine|service-type|working-directory|nice|on-[a-z-]+|timer-property|path-property|socket-property))$/;
function systemdRunAusRun(t: string): string | undefined {
  for (const zeile of t.split(/[\n;&|]/)) {
    const i = zeile.indexOf('systemd-run'); if (i < 0) continue;
    const ziel = nachOptionen(worte(zeile.slice(i + 11)), SYSTEMD_MIT_WERT)[0]?.replace(/["']/g, '');
    if (ziel && /^\/(?:var\/)?run\/./.test(ziel)) return ziel;
  }
  return undefined;
}
const liestSkript = (aufruf: string): boolean => { const a = aufruf.split(/&&|\|\||[;|]/).pop() ?? ''; return SHELL_STDIN.test(a) || SHELL_S.test(a) || sshNurZiel(a); };

/** Anführungszeichen-Inhalte ausblenden (Trennzeichen darin zählen nicht); "$(…)" bleibt sichtbar */
function ohneZitate(t: string): string {
  return t.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, q => (q[0] === '"' && /\$\(|`/.test(q) ? ` ${q.slice(1, -1)} ` : 'Q'));
}
/** erster ssh-Aufruf, der die Standardeingabe der umgebenden Shell mitliest */
function sshMitStdin(skript: string): string | undefined {
  const t = heredocs(skript).rest.replace(/^\s*#.*$/gm, '');
  const namen = ['ssh', ...[...t.matchAll(/(?:^|[\s;&])(\w+)=(["'])(?:\/usr\/bin\/)?(?:sshpass\s[^"']*\s)?ssh\s([^"']*)\2/g)].filter(m => !stdinZu(m[3]!)).map(m => `\\$\\{?${m[1]}\\}?`)];
  const aufruf = new RegExp(`(?:^|[\\s;&|(\`/!])(?:${namen.join('|')})(?=\\s)`);
  // Python/Perl-Liste im Einzeiler: subprocess.run(['ssh', …]) erbt die Standardeingabe ebenso
  for (const zeile of t.split('\n')) if (/\(\s*\[\s*(['"])(?:\/usr\/bin\/)?ssh\1\s*,/.test(zeile) && !/stdin\s*=|['"]-n['"]|\binput\s*=|<\s*\/dev\/null/.test(zeile)) return zeile.trim();
  for (const teil of ohneZitate(t).split(/&&|\|\||[;\n]/)) {
    const m = aufruf.exec(teil); if (!m) continue;
    const vor = teil.slice(0, m.index); const ab = teil.slice(m.index);
    if (/\|/.test(vor.replace(/^.*\$\(/s, '')) || m[0].startsWith('|')) continue; // stdin kommt aus einer Pipe
    if (/<(?!\()/.test(ab) || stdinZu(ab) || /^\W*ssh\s+-(V|G|O|Q)\b/.test(ab)) continue;
    return teil.trim();
  }
  return undefined;
}
const stdinZu = (t: string): boolean => /(?:^|\s)-[46AaCfgKkMNnqsTtVvXxYy]*[nf][46AaCfgKkMNnqsTtVvXxYy]*(?=\s|$)/.test(t) || /StdinNull[=\s]+yes/i.test(t);

export function sshSchlucktSkript(roh: string): string | undefined {
  const text = (z: string, wo: string) => `„${z.slice(0, 100)}“ liest ${wo} mit — alles danach läuft nie und der Schritt endet trotzdem mit Exit 0. ssh -n verwenden oder </dev/null anhängen`;
  const pruefe = (t: string, tiefe: number): string | undefined => {
    if (tiefe > 4) return undefined;
    const h = heredocs(t);
    for (const d of h.teile) {
      const rohr = /\|(?!\|)(.*)$/.exec(d.nach);
      if (liestSkript(d.kopf) || (rohr && liestSkript(rohr[1]!))) { const s = sshMitStdin(d.inhalt); if (s) return text(s, 'den Rest des Skripts'); }
      const innen = pruefe(d.inhalt, tiefe + 1); if (innen) return innen; // auch Skriptdateien, die ihrerseits so etwas enthalten
    }
    // while read …; do ssh …; done < liste: ssh verschluckt die übrigen Zeilen
    for (const m of h.rest.matchAll(/\bwhile\b([^\n;]*\bread\b[^\n;]*)[;\n]\s*do\b([\s\S]*?)\bdone\b/g)) {
      if (/-u\s*\d|<&\s*\d/.test(m[1]!)) continue;
      const s = sshMitStdin(m[2]!); if (s) return text(s, 'die übrigen Zeilen der Schleife');
    }
    return undefined;
  };
  return pruefe(roh, 0);
}

/** Direktstart einer Datei unter /run (noexec) — über einen Interpreter (bash /run/…) ist er erlaubt */
export function startAusRun(roh: string): string | undefined {
  let t = roh.replace(/\\\r?\n/g, ' ').replace(/^\s*#(?!!).*$/gm, '');
  // Variablen mit /run-Pfad einsetzen (Shell und Python), zwei Runden für D=/run/x; S=$D/y
  for (let n = 0; n < 2; n++) for (const m of [...t.matchAll(/(?:^|[\s;&])(?:export\s+)?([A-Za-z_]\w*)\s*=\s*f?(["']?)(\/(?:var\/)?run\/[^\s"';&|)]*)\2/g)]) {
    t = t.replace(new RegExp(`\\$\\{${m[1]}\\}|\\$${m[1]}(?!\\w)`, 'g'), () => m[3]!);
    t = t.replace(new RegExp(`((?:run|call|check_call|check_output|Popen)\\(\\s*\\[\\s*)${m[1]}(?=\\s*[,\\]])`, 'g'), (_x, v: string) => `${v}'${m[3]}'`);
  }
  t = t.replace(/"(\/(?:var\/)?run\/[^"\s]*)"(?=\/)/g, '$1'); // "$D"/a.sh
  const PFAD = '(\\/(?:var\\/)?run\\/[^\\s"\';&|)<>,\\]]+)';
  const P = `(["']?)${PFAD}\\1`;
  const VOR = '(?!-)(?:(?:if|then|else|elif|do|while|until|!(?![ \\t]+-)|\\{|sudo|nohup|setsid|exec|command|time|env|nice|ionice|-\\S+|(?!Exec|command=)[A-Za-z_]\\w*=[^\\s($`]*|timeout(?:[ \\t]+-\\S+)*[ \\t]+[\\d.]+[smhd]?)[ \\t]+)*';
  // Befehlsanfang: Zeilenanfang, Trennzeichen, $( oder eine Subshell-Klammer — nicht die Klammer von open('/run/…') oder einem Feld a=(…)
  const treffer = new RegExp('(?:^|[;&|\\n]|\\$\\(|(?<![\\w=$])\\(|(?<!\\w)`)[ \\t]*' + VOR + P + '(?=$|[\\s;&|)`])').exec(t)?.[2]
    ?? new RegExp(`(?:^|[\\s/])(?:ba|da)?sh[ \\t]+-[a-z]*c[ \\t]+["']${PFAD}`).exec(t)?.[1]
    ?? systemdRunAusRun(t)
    ?? new RegExp(`\\b(?:Exec(?:Start|StartPre|StartPost|Stop|StopPost|Reload|Condition)[ \\t]*=[ \\t]*[-+!@:]*|ForceCommand[ \\t]+|command=\\\\?)["']?${PFAD}`).exec(t)?.[1]
    ?? new RegExp(`(?:\\b(?:run|call|check_call|check_output|Popen)|\\bexec[lv]\\w*|\\bos\\.system)\\([ \\t]*\\[?[ \\t]*f?["']${PFAD}`).exec(t)?.[1];
  return treffer ? `„${treffer}“ wird direkt gestartet, /run ist aber noexec eingehängt („Permission denied“) — über den Interpreter starten (bash ${treffer} bzw. python3 …) oder die Datei nach /usr/local/sbin oder /srv/<vorhaben> legen` : undefined;
}

export function dumpOhnePlatzpruefung(roh: string): string | undefined {
  const befehl = ohneSuchmuster(roh);
  const d = DUMP_WERKZEUG.exec(befehl);
  if (!d) return undefined;
  const p = PLATZ_PRUEFUNG.exec(befehl);
  if (p && p.index < d.index) return undefined;
  return `${d[1]} ohne vorherige Platzprüfung — vor dem Dump im selben Befehl den freien Platz am Ziel prüfen und bei zu wenig abbrechen (z. B. frei=$(df -B1 --output=avail <zielverzeichnis> | tail -1); [ "$frei" -gt <Datenbankgröße + Reserve> ] || { echo PLATZ_FEHLT; exit 1; }) und das Ziel nicht auf die Systemplatte legen, wenn ein eigenes Datenvolumen da ist (Realfall 18.12.: pgsql-p01 / voll)`;
}

export function pruefbefehlFehler(befehl: string): string | undefined {
  if (istWindowsBefehl(befehl)) return windowsPruefbefehlFehler(befehl);
  const k = befehlsklasse(befehl);
  if (k === 'nie') return 'ist nie erlaubt';
  if (k === 'lesen' || nurMetadaten(befehl)) return undefined;
  if (/[\r\n]/.test(befehl.trim())) return 'ist mehrzeilig — Prüfbefehle einzeilig';
  const ohneMuster = ohneSuchmuster(befehl);
  const v = VERAENDERND.exec(ohneMuster);
  if (v) return `ist kein reiner Lesebefehl (verändert etwas): „${v[0].replace(/^[;&|\s]+/, '').trim()}“`;
  const u = schreibUmleitung(ohneMuster);
  if (u) return `ist kein reiner Lesebefehl (verändert etwas): Umleitung in eine Datei „${u}“ — erlaubt sind 2>/dev/null und 2>&1; Vergleiche mit > nur in Anführungszeichen (python3 -c '…') oder mit test -gt`;
  const g = geheimnisGrund(befehl);
  if (g) return `berührt ${g} — als Prüfung nicht zulässig`;
  return kaefigGrenze(befehl); // läuft im Lese-Käfig
}

/** befehl bzw. befehle=[…] eines fernzugriff.lesen */
const lesebefehle = (p: Record<string, unknown> | undefined): string[] => [p?.befehl, ...(Array.isArray(p?.befehle) ? p!.befehle as unknown[] : [])].filter((x): x is string => typeof x === 'string' && !!x.trim());

/**
 * v1753 — Realfall 02.11. (8f5375b0, PBS auf pve2): fünf Prüfschritte hielten an, weil der Befehl im Lese-Käfig lief und dort nie
 * bestehen kann — /dev/disk/by-id unsichtbar, zpool/zfs ohne /dev/zfs, proxmox-backup-manager/pvesm über den Dienst-Socket
 * („Address family not supported“). Gilt nur für Befehle, die NICHT auf der Leseliste stehen (die laufen als root).
 */
/** v2012 — Docker als Aufruf oder Socket, nicht als Verzeichnis (/var/lib/docker, /etc/docker/daemon.json): dessen Platz und Dateien sind im Käfig lesbar */
const DOCKER_AUFRUF = /(?<![\w/.-])docker\b(?!\/)|bin\/docker\b|docker\.sock\b/;
/**
 * v2062 — Realfall 30.12. (7f489a94 Schritt 6): Die Aktion schrieb ihre Merkdatei nach /var/tmp, die Prüfung „cat /var/tmp/…“ fand sie nie.
 * Der Käfig hat ein eigenes, leeres /tmp und /var/tmp (PrivateTmp). Schlimmer als der Halt ist die Gegenrichtung: „test ! -e /var/tmp/x“
 * (Rest weggeräumt?) ist dort IMMER erfüllt (29704f57). Nur ganze Pfadteile am Pfadanfang: /srv/tmp und /tmpfs bleiben erlaubt.
 */
const PRIVATES_TMP = /(?<![\w.}/-])\/+(?:var\/+)?tmp(?![\w-])/;
export function kaefigGrenze(roh: string): string | undefined {
  if (befehlsklasse(roh) === 'lesen' || nurMetadaten(roh)) return undefined;
  const befehl = ohneSuchmuster(roh); // v2001 — grep-Suchtexte sind Daten
  // v1755 — auch für lesende Schritte (Realfall 02.11. 89f3cc36 Schritt 2: systemctl in Python im Käfig). v1678 — Review 26.10. (Matrix F3/I13/J27, J8): im Lese-Käfig gibt es kein Netz, keine Unix-Sockets und kein D-Bus — Netzproben per
  // python-socket/curl/wget und systemctl außer status/is-active/is-failed scheitern dort immer
  if (/\b(socket|urllib|requests|http\.client|ssl\.|wget|openssl\s+s_client|telnet)\b|\bcurl\b|\bnc\b|\bsystemctl\b/.test(befehl) || DOCKER_AUFRUF.test(befehl)) return 'läuft im Lese-Käfig ohne Netz, Docker-Socket und D-Bus und kann so nie bestehen — Netzprobe mit „nc -z -w 5 <host> <port>“ oder „curl … http://localhost…“ (Leseliste), Dienste mit „systemctl is-active <dienst>“, Container mit „docker ps …“/„docker inspect --format …“; alles andere als eigenen ausfuehren-Schritt mit Marker-Ausgabe';
  // Realfall 28.11. (22b399c8 Schritt 6): „timedatectl show … | grep -x yes“ → „Failed to connect to bus“ — die *ctl-Werkzeuge von systemd
  // sprechen D-Bus; die Aktion war erfolgreich, die Prüfung scheiterte und der Rückweg nahm die funktionierende Lösung wieder zurück
  if (/\b(timedatectl|hostnamectl|loginctl|busctl|resolvectl|networkctl|localectl)\b/.test(befehl)) return 'braucht D-Bus — im Lese-Käfig gesperrt; stattdessen den Zustand aus Dateien lesen (Zeit synchron: „ls /run/systemd/timesync/synchronized“, Rechnername: „cat /etc/hostname“) oder die Abfrage in den ausfuehren-Schritt legen und dort mit Marker-Ausgabe prüfen';
  // ohne Anführungszeichen (/var/"tmp"/x) und Python-Vorsilben (f"/tmp/x"); "$D"/tmp bleibt als Unterordner erkennbar
  if (PRIVATES_TMP.test(befehl.replace(/\b[bfru]{1,2}(?=["'])/gi, '').replace(/["'\\]/g, ''))) return 'sieht das echte /tmp und /var/tmp nicht — der Lese-Käfig hat dort eigene, leere Ordner (Dateien fehlen immer, „nicht vorhanden“ ist immer erfüllt). Die Datei im ausfuehren-Schritt nach /run/… (weg nach Neustart) oder in den Arbeitsordner unter /srv, /opt bzw. /var/lib schreiben und dort prüfen; nur ob es dort etwas gibt: „test ! -e /var/tmp/x“ bzw. „test -f …“ allein, ohne echo und Pipe (läuft außerhalb des Käfigs)';
  if (/\/dev\/disk\/by-(id|uuid|path|label)\b/.test(befehl)) return 'sieht /dev/disk/by-… im Lese-Käfig nicht — Geräte über „lsblk -J -o NAME,TYPE,FSTYPE,WWN,SERIAL“ ohne Gerätepfad zuordnen (liest /sys) oder „ls -l /dev/disk/by-id“ als eigenen Befehl (Leseliste)';
  if (/\b(zpool|zfs)\b/.test(befehl)) return 'zpool/zfs finden im Lese-Käfig /dev/zfs nicht — nur als eigener Befehl der Leseliste (z. B. „zpool status <pool>“, „zfs list“), nicht in Python, Pipes zu anderen Werkzeugen oder mit anderen Optionen';
  if (/\b(proxmox-backup-manager|proxmox-backup-client|pvesh|pvesm|pveum|pvecm|pvenode|qm|pct|ha-manager)\b/.test(befehl)) return 'spricht den Proxmox-Dienst über einen Socket an — im Lese-Käfig gesperrt; stattdessen die Konfiguration lesen (cat /etc/pve/… bzw. /etc/proxmox-backup/…) oder einen Befehl der Leseliste (qm list, pct list, pvesm status, pvesm list <storage>)';
  return undefined;
}

export function aktionsArt(skill: string, aktion: string, parameter?: Record<string, unknown>): AktionsArt {
  // v1628 — pruefen (Verbindung, sudo, Käfig-Selbsttest) und liste ändern am Host nichts (Realfall 24.10.: Vorlagen-Beweis)
  if (skill === 'fernzugriff') return aktion === 'lesen' || aktion === 'pruefen' || aktion === 'liste' || aktion === 'datenbank_inventar' || (aktion === 'ausfuehren' && befehlsklasse(String(parameter?.befehl ?? '')) === 'lesen') ? 'lesen' : 'aendern';
  if (skill === 'tls_zertifikate') return aktion === 'status' ? 'lesen' : 'aendern';
  // v1676 — Realfall 26.10. (Matrix E): der GitLab-Skill liest nur (Projekte, Registry-Tags mit Digest) — „gitlab.registry ist nicht lesend“
  if (skill === 'gitlab') return 'lesen';
  // I8c — windows_ad: nur status liest; alle Bausteine ändern
  // I8e Etappe 3 — spn_lesen und die SQL-Anmeldeprobe (geplante Aufgabe wird wieder entfernt) lesen
  if (skill === 'windows_ad') return ['status', 'sicherung_status', 'dns_aufloesen', 'spn_lesen', 'sql_anmeldung_pruefen'].includes(aktion) ? 'lesen' : 'aendern';
  // I8d — windows_cluster: status und gmsa_pruefen lesen; alle Bausteine ändern
  if (skill === 'windows_cluster') return ['status', 'gmsa_pruefen', 'verbindung_pruefen', 'firewall_lesen', 'spn_lesen', 'verzeichnis_lesen', 'ereignisse_status', 'stabilitaet_pruefen', 'defender_status', 'defender_protokoll'].includes(aktion) ? 'lesen' : 'aendern';
  // v1810 — windows_pki: status liest; alle späteren Bausteine ändern
  if (skill === 'windows_pki') return ['status', 'artefakte_lesen', 'publication_pruefen', 'trust_pruefen', 'ca_sicherung_status', 'codesignatur_status', 'codesignatur_selbsttest', 'zertifikat_pruefen', 'erneuerung_status', 'anforderung_liste'].includes(aktion) ? 'lesen' : 'aendern';
  // v1866 — pki_lab: alle Bausteine ändern (nur auf Lab-Rechnern)
  if (skill === 'pki_lab') return 'aendern';
  // Bauplan V4 — unifi.subnet_pruefen liest nur die Netzliste (Vorab-Kontrolle „Netz frei“); LESE_MUSTER greift nur am Anfang
  if (skill === 'unifi' && aktion === 'subnet_pruefen') return 'lesen';
  // I8e — linux_sql: nur status liest; alle Aufbau-Bausteine ändern
  if (skill === 'linux_sql') return aktion === 'status' || aktion === 'sicherungen' ? 'lesen' : 'aendern';
  // I8e Paket 2 — linux_ha: nur status liest; alle Bausteine (HA-Grundlage, später Cluster, Fencing, AG, Failover) ändern
  if (skill === 'linux_ha') return ['status', 'kernel_status', 'ag_datenstand'].includes(aktion) ? 'lesen' : 'aendern';
  if (skill === 'sql_server') return ['status', 'pruefdaten_lesen', 'listener_testen', 'zertifikat_status', 'tls_testen'].includes(aktion) ? 'lesen' : 'aendern';
  if (SICHERUNGS_AKTIONEN.has(aktion)) return 'sicherung';
  if (LOESCH_MUSTER.test(aktion)) return 'loeschen';
  return LESE_MUSTER.test(aktion) ? 'lesen' : 'aendern';
}

export interface PruefKontext {
  /** Skill nach Namen (Schema + optionale eigene Eingabeprüfung) */
  skill: (name: string) => (PruefbarerSkill & { metadata: { name: string } }) | undefined;
  /** CMDB-Assets nach Name oder ID auflösen */
  asset: (nameOderId: string) => { id: string; name: string } | { mehrdeutig: string[] } | undefined;
  /** I4c — Namen im Tresor (fehlt die Angabe, wird nur die Form geprüft) */
  tresorNamen?: Set<string>;
  /** v1684 — Namen der Fernzugänge (klein geschrieben); fehlt die Angabe, wird nicht geprüft */
  zugaenge?: Set<string>;
  /** I8e — Betriebssystem je Fernzugang (Schlüssel klein geschrieben); fehlt die Angabe, wird das Zielsystem nicht geprüft */
  zugangSystem?: Map<string, 'linux' | 'windows'>;
  /** v1989 — Compose-Version und lange Optionen je Unterbefehl je Fernzugang (Schlüssel klein geschrieben; aus dem Host-Bestand) */
  compose?: Map<string, { version?: string; optionen: Record<string, string[]> }>;
  /** v2025 — VM-Nummer je Fernzugang (klein geschrieben), nur eindeutige Zuordnungen aus der CMDB */
  zugangVm?: Map<string, number>;
  /** vorhandene Changes (für Abhängigkeiten und Zyklen) */
  changes: Array<{ id: string; abhaengigVon: string[]; status: string; fingerabdruck?: string; schritte?: unknown[] }>;
  jetzt?: Date;
}

/** I8e — Betriebssystem, auf dem die Aktionen eines Skills laufen (Schlüssel = Skillname); fernzugriff gehört nicht dazu (läuft auf beiden) */
export const ZIELSYSTEM: Readonly<Record<string, 'linux' | 'windows'>> = {
  linux_sql: 'linux', linux_ha: 'linux', tls_zertifikate: 'linux', portainer: 'linux', // Owner 27.11. — Portainer läuft auf Linux-Docker-Hosts
  windows_ad: 'windows', windows_pki: 'windows', windows_cluster: 'windows',
  sql_server: 'windows', pki_lab: 'windows',
};

/** I8e — Skill-Aktion, Rückweg oder Prüfung auf einem Zugang mit dem falschen Betriebssystem → Fehler (Verweise {{…}} und unbekannte Zugänge bleiben anderen Prüfungen) */
function zielSystemFehler(skill: unknown, parameter: unknown, wo: string, f: string[], ctx: PruefKontext): void {
  const soll = typeof skill === 'string' ? ZIELSYSTEM[skill] : undefined;
  const z = (parameter && typeof parameter === 'object' ? (parameter as Record<string, unknown>).zugang : undefined);
  if (!soll || !ctx.zugangSystem || typeof z !== 'string' || !z.trim() || z.includes('{{')) return;
  const ist = ctx.zugangSystem.get(z.trim().toLowerCase());
  if (!ist) { if (ctx.zugaenge?.has(z.trim().toLowerCase())) f.push(`${wo}: Betriebssystem von ${z.trim()} ist nicht bekannt (vom Plan angelegt, System nicht ermittelbar) — ${skill} braucht ein ${soll === 'linux' ? 'Linux' : 'Windows'}-System; System des Zugangs angeben (fernzugriff anlegen mit system, proxmox provision_vm bzw. provision_windows_vm)`); return; }
  if (ist !== soll) f.push(`${wo}: ${z.trim()} ist ${ist === 'linux' ? 'Linux' : 'Windows'} — ${skill} gehört auf einen ${soll === 'linux' ? 'Linux' : 'Windows'}-Zugang`);
}

/** Realfall 28.11. (811c766d) — fernzugriff.ausfuehren als root läuft auf Linux in `sudo -n sh -c` (dash): bash-Syntax außerhalb von
 *  Heredocs schon beim Planen melden (Windows-Zugänge und als_root:false ausgenommen). */
/** v1989 — globale Compose-Optionen mit Wert (stehen vor dem Unterbefehl) */
const COMPOSE_GLOBAL_MIT_WERT = new Set(['-f', '--file', '-p', '--project-name', '--project-directory', '--env-file', '--profile', '--ansi', '--progress', '--parallel']);

/**
 * v1989 — Realfall 30.11. (95c09ad2): „docker compose up --pull never“ auf dockerhost mit Compose v2.5.0 → „unknown flag: --pull“, im
 * Wechsel UND im Rückweg; MySQL blieb gestoppt. Jeder „docker compose …“-Aufruf (auch in Heredoc-Skripten) wird gegen die langen
 * Optionen des Unterbefehls geprüft, die die Hilfe der installierten Version nennt. Unbekannter Unterbefehl → keine Aussage.
 */
export function composeOptionFehler(befehl: string, optionen: Record<string, string[]>): string[] {
  const aus = new Set<string>();
  const pruefeTokens = (tok: string[]) => {
    let i = 0;
    // Listen-Form: der Wert einer globalen Option kann eine Variable sein (nicht zitiert) — dann folgt direkt der Unterbefehl
    while (i < tok.length && tok[i]!.startsWith('-')) { const t = tok[i]!; i += COMPOSE_GLOBAL_MIT_WERT.has(t) && !optionen[tok[i + 1] ?? ''] ? 2 : 1; }
    // Listen-Form: Werte globaler Optionen (Projekt, Datei) stehen als Variablen da — bis zum ersten bekannten Unterbefehl springen
    while (i < tok.length && !optionen[tok[i]!] && !tok[i]!.startsWith('-')) i++;
    const sub = tok[i];
    const bekannt = sub ? optionen[sub] : undefined;
    if (!sub || !bekannt) return;
    for (const t of tok.slice(i + 1)) {
      const o = /^--([a-z0-9][a-z0-9-]*)(=|$)/.exec(t);
      if (o && o[1] !== 'help' && !bekannt.includes(o[1]!)) aus.add(`„docker compose ${sub} --${o[1]}“`);
    }
  };
  // v1994 — Realfall 02.12. (fc5d3a95, dockerhost Compose 2.5.0): der Aufruf stand in einem Python-Skript als Liste
  // (compose=['docker','compose','-p',p,'-f',f]; cmd(*compose,'up','-d','--pull','never',…)) — die Shell-Form oben sah ihn nicht.
  // Listen: jede Zeile mit dem Literal 'compose' bzw. einer Liste/Shell-Variable, die es enthält; geprüft werden die Literale danach.
  const zitiert = (z: string) => [...z.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(m => ({ wert: m[1] ?? m[2] ?? '', pos: m.index! }));
  const listenVars = [...befehl.matchAll(/\b([A-Za-z_]\w*)\s*=\s*[[(]([^\])\n]*)[\])]/g)]
    .filter(m => /(['"]?)compose\1/.test(m[2]!) && /(['"]?)docker\1/.test(m[2]!)).map(m => m[1]!);
  const shellVars = [...befehl.matchAll(/\b([A-Za-z_]\w*)=["']?docker\s+compose\b/g)].map(m => m[1]!);
  for (const zeile of befehl.split('\n')) {
    // Shell-Variable: $X / ${X} / "${X[@]}" up --pull … → wie „docker compose up --pull …“
    for (const v of [...new Set([...listenVars, ...shellVars])]) {
      for (const m of zeile.matchAll(new RegExp(`"?\\$\\{?${v}(?:\\[@\\])?\\}?"?([^\\n;|&)]*)`, 'g'))) pruefeTokens((m[1] ?? '').trim().split(/\s+/).filter(Boolean).map(t => t.replace(/^["']|["']$/g, '')));
    }
    const lit = zitiert(zeile);
    const ab = lit.findIndex(l => l.wert === 'compose');
    const splat = listenVars.map(v => new RegExp(`\\*${v}\\b`).exec(zeile)?.index).find(x => x !== undefined);
    if (ab >= 0) pruefeTokens(lit.slice(ab + 1).map(l => l.wert));
    else if (splat !== undefined) pruefeTokens(lit.filter(l => l.pos > splat).map(l => l.wert));
  }
  for (const m of befehl.matchAll(/\bdocker\s+compose\b([^\n;|&)]*)/g)) {
    const tok = (m[1] ?? '').trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < tok.length && tok[i]!.startsWith('-')) { const t = tok[i]!; i += COMPOSE_GLOBAL_MIT_WERT.has(t) ? 2 : 1; }
    const sub = tok[i];
    const bekannt = sub ? optionen[sub] : undefined;
    if (!sub || !bekannt) continue;
    for (const t of tok.slice(i + 1)) {
      const o = /^--([a-z0-9][a-z0-9-]*)(=|$)/.exec(t);
      if (o && o[1] !== 'help' && !bekannt.includes(o[1]!)) aus.add(`„docker compose ${sub} --${o[1]}“`);
    }
  }
  return [...aus];
}

function shFehler(parameter: Record<string, unknown>, wo: string, f: string[], ctx: PruefKontext): void {
  const name = txt(parameter.name).toLowerCase();
  const c = name ? ctx.compose?.get(name) : undefined;
  if (c) for (const x of composeOptionFehler(String(parameter.befehl ?? ''), c.optionen)) f.push(`${wo}: ${x} in docker compose ${c.version ?? '(Version unbekannt)'} auf ${txt(parameter.name)} — diese Option kennt die installierte Version nicht; ohne sie planen (z. B. vorher „docker compose pull“ bzw. Image per Digest holen) oder Compose zuerst in einem eigenen Schritt aktualisieren`);
  if (parameter.als_root === false) return;
  if (name && ctx.zugangSystem?.get(name) === 'windows') return;
  const e = bashEigenheit(String(parameter.befehl ?? ''));
  if (e) f.push(`${wo}: Befehl nutzt bash-Syntax (${e}), läuft als root aber in sh (dash) — POSIX schreiben oder das Skript in eine Datei legen und mit bash ausführen: f=$(mktemp); cat > "$f" <<'SKRIPT' … SKRIPT; bash "$f"; rc=$?; rm -f "$f"; exit $rc (nicht per Pipe/stdin an bash, sonst lesen docker exec -T/psql -f - das Skript)`);
}

const txt = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const zahl =(v: unknown): number | undefined => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : undefined; };
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

/** Aktionen eines Skills aus seinem Eingabeschema (action.enum). */
export function skillAktionen(s: PruefbarerSkill): string[] {
  const p = (s.metadata.inputSchema as { properties?: { action?: { enum?: unknown[] } } }).properties?.action?.enum;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * v1676 — Realfall 26.10. (Matrix E): „registry…/matrix-sydent@{{schritt1.digest}}“ wurde ganz zu „verweis“ — die Image-Prüfung (v1659)
 * sah den Digest nie. Nur den Verweis selbst ersetzen; ein Digest-Verweis wird zu einem gültigen Platzhalter-Digest.
 * v1679 — auch für Prüfbefehle: „docker image inspect … @{{schritt3.digest}}“ steht nach dem Auflösen auf der Leseliste.
 */
export function ersetzeVerweise(s: string): string {
  const r = s.replace(new RegExp(VERWEIS.source, 'g'), (m) => (/\.digest\s*\}\}$/.test(m) ? `sha256:${'0'.repeat(64)}` : 'verweis'));
  return r.trim() === 'verweis' ? 'verweis' : r;
}

/** Verweise in Parametern prüfen; liefert Fehler und eine Kopie mit Ersatzwerten für die Schemaprüfung. */
function verweise(parameter: Record<string, unknown>, nr: number, aktionsNummern: Set<number>, f: string[], wo: string, schema?: Record<string, { type?: string }>, geheim?: { befehlErlaubt: boolean; namen?: Set<string> }): Record<string, unknown> {
  const kopie: Record<string, unknown> = {};
  for (const [k, w] of Object.entries(parameter)) {
    const text = typeof w === 'string' ? w : JSON.stringify(w ?? null);
    // v1994 — Realfall 02.12. (A2 5ff1aef9): die Meldung nannte nur den Anfang des Befehls, die Planungsrunde fand die Stelle nicht
    // und gab nach zwei Versuchen auf — jetzt der gefundene Platzhalter selbst mit Zeile
    const ph = PLATZHALTER.exec(text);
    if (ph) f.push(`${wo}: Parameter „${k}“ enthält einen Platzhalter statt eines Werts: „${ph[0].slice(0, 80)}“ (Zeile ${text.slice(0, ph.index).split('\n').length})`);
    let ersetzt = false;
    for (const m of text.matchAll(VERWEIS)) {
      ersetzt = true;
      if (m[2]) { const n = Number(m[2]); if (n >= nr || !aktionsNummern.has(n)) f.push(`${wo}: Verweis {{${m[1]}}} zeigt nicht auf eine frühere Aktion`); }
      if (m[4]) {
        if (!GEHEIM_FELDER.test(k) || typeof w !== 'string' || w.trim() !== m[0]) f.push(`${wo}: {{geheim:${m[4]}}} nur als ganzer Wert in einem Feld wie password/secret/token — in Befehlen {{geheimdatei:${m[4]}}} verwenden`);
        if (geheim?.namen && !geheim.namen.has(m[4])) f.push(`${wo}: Tresor-Eintrag „${m[4]}“ gibt es nicht`);
      }
      if (m[5]) {
        if (!geheim?.befehlErlaubt || k !== 'befehl') f.push(`${wo}: {{geheimdatei:${m[5]}}} nur im Befehl eines Fernzugriff-Schritts`);
        if (geheim?.namen && !geheim.namen.has(m[5])) f.push(`${wo}: Tresor-Eintrag „${m[5]}“ gibt es nicht`);
      }
    }
    kopie[k] = ersetzt && typeof w === 'string' ? (schema?.[k]?.type === 'number' || schema?.[k]?.type === 'integer' ? 1 : ersetzeVerweise(w)) : w;
  }
  return kopie;
}

/**
 * V3 — Hülle der Abhängigkeiten eines Plans: Paket-Schlüssel (über `paket` weiter) und vorhandene Change-IDs (über ctx.changes weiter).
 * Liefert Schlüssel bzw. volle IDs; ein Verweis {{change:x…}} ist nur auf diese erlaubt.
 */
function abhaengigkeitsHuelle(start: string[], ctx: PruefKontext, paket?: Map<string, string[]>): Set<string> {
  const huelle = new Set<string>();
  const offen = [...start];
  while (offen.length) {
    const d = offen.pop()!;
    if (paket?.has(d)) { if (!huelle.has(d)) { huelle.add(d); offen.push(...paket.get(d)!); } continue; }
    const c = ctx.changes.find(x => x.id === d || (d.length >= 8 && x.id.startsWith(d)));
    if (c && !huelle.has(c.id)) { huelle.add(c.id); offen.push(...c.abhaengigVon); }
  }
  return huelle;
}

const CHANGE_VERWEIS_G = /\{\{\s*change:([A-Za-z0-9_-]{1,64})\.schritt(\d+)\.([a-zA-Z_][\w.]*)\s*\}\}/g;
/** Anfang eines Verweises in beliebiger Schreibweise — jeder muss genau einem gültigen Verweis entsprechen */
const VERWEIS_ANFANG = /\{\{\s*(?:change|schritt)/gi;
const VERWEIS_GENAU = /\{\{\s*(?:change:[A-Za-z0-9_-]{1,64}\.)?schritt\d+\.[a-zA-Z_][\w.]*\s*\}\}/y;
interface VerweisKontext {
  f: string[]; erlaubt: Set<string>;
  bekannt: (x: string) => boolean;
  /** Schritte eines Vorgängers (Paket: roh nach Position; gespeichert: mit nr), falls bekannt */
  schritte: (x: string) => unknown[] | undefined;
}
/** V3 — alle {{change:…}}-Verweise eines Schritts prüfen (Parameter, Prüfung, Rückweg — in jeder Tiefe). */
function changeVerweise(wert: unknown, wo: string, k: VerweisKontext, feld?: string): void {
  const { f } = k;
  if (typeof wert === 'string') {
    // V3 Fix 1 (I-2) — {{Change:…}}, {{Schritt1.x}}, {{change:a.schritt1.a b}}, {{change:…policy_id }x}} kämen sonst roh beim Skill an
    for (const m of wert.matchAll(VERWEIS_ANFANG)) {
      VERWEIS_GENAU.lastIndex = m.index!;
      if (!VERWEIS_GENAU.test(wert)) f.push(`${wo}: fehlerhafter Verweis „${wert.slice(m.index!, m.index! + 60)}“ — nur genau {{schrittN.feld}} bzw. {{change:<schluessel>.schrittN.feld}} (klein geschrieben)`);
    }
    for (const m of wert.matchAll(CHANGE_VERWEIS_G)) {
      const v = m[0].replace(/\s+/g, '');
      const id = m[1]!; const n = Number(m[2]);
      if (!k.bekannt(id)) f.push(`${wo}: Verweis ${v} — Change „${id}“ unbekannt (nur Schlüssel dieses Pakets oder volle Change-IDs)`);
      else if (!k.erlaubt.has(id)) f.push(`${wo}: Verweis ${v} — keine Abhängigkeit (Change ${id} muss in abhaengigVon stehen)`);
      else {
        // V3 Fix 1 (M-4) — der Schritt muss im Vorgänger existieren und eine Aktion sein (nur Aktionen liefern Daten)
        const st = k.schritte(id);
        if (st) {
          const s = st.map(obj).find((x, i) => (typeof x?.nr === 'number' ? x.nr === n : i + 1 === n));
          if (!s) f.push(`${wo}: Verweis ${v} — Change ${id} hat keinen Schritt ${n}`);
          else if (s.art !== 'aktion') f.push(`${wo}: Verweis ${v} — Schritt ${n} von Change ${id} ist keine Aktion (nur Aktionen liefern Werte)`);
        }
      }
      if (feld && BEFEHLS_FELDER.has(feld.toLowerCase()) && wert.trim() === m[0]) f.push(`${wo}: Verweis ${v} als ganzer Wert im Befehlsfeld „${feld}“ ist nicht erlaubt`);
    }
    return;
  }
  if (Array.isArray(wert)) { for (const x of wert) changeVerweise(x, wo, k, feld); return; }
  if (wert && typeof wert === 'object') for (const [key, x] of Object.entries(wert as Record<string, unknown>)) changeVerweise(x, wo, k, key);
}

function pruefePruefung(p0: unknown, wo: string, f: string[], ctx: PruefKontext): Pruefung | undefined {
  const p = obj(p0);
  if (!p) { f.push(`${wo}: pruefung fehlt`); return undefined; }
  const typ = txt(p.typ) as PruefTyp;
  if (!PRUEF_TYPEN.includes(typ)) { f.push(`${wo}: pruefung.typ muss ${PRUEF_TYPEN.join('/')} sein`); return undefined; }
  const aus: Pruefung = { typ };
  for (const k of ['ziel', 'erwartet', 'nichtEnthalten', 'abbruch', 'zugang', 'container', 'pfad', 'befehl', 'skill', 'aktion'] as const) if (txt(p[k])) aus[k] = txt(p[k]);
  if (aus.abbruch && !['befehl', 'skill'].includes(typ)) f.push(`${wo}: abbruch gibt es nur bei befehl- und skill-Prüfungen`);
  if (aus.abbruch && aus.erwartet && aus.erwartet.includes(aus.abbruch)) f.push(`${wo}: abbruch „${aus.abbruch.slice(0, 40)}“ steckt in erwartet — die Prüfung bräche bei Erfolg ab`);
  if (aus.nichtEnthalten && !['http', 'befehl', 'skill'].includes(typ)) f.push(`${wo}: nichtEnthalten gibt es nur bei http-, befehl- und skill-Prüfungen`);
  // v1675 — Realfall 26.10. (5b7dc0f9 Schritt 9): erwartet „lvmthin: data2-pve3“, nichtEnthalten „lvmthin: data2“ — steckt im erwarteten
  // Text, die Prüfung hätte nie bestanden und den Change nach dem letzten Umbau angehalten
  if (aus.nichtEnthalten && aus.erwartet && !aus.erwartet.startsWith('{{') && aus.erwartet.includes(aus.nichtEnthalten)) f.push(`${wo}: nichtEnthalten „${aus.nichtEnthalten.slice(0, 60)}“ steckt in erwartet „${aus.erwartet.slice(0, 60)}“ — die Prüfung kann nie bestehen (genauer formulieren, z. B. mit Zählung: grep -c '^… $' → erwartet 0)`);
  // I4 (Realfall 22.10.: erwartet „Snapshot i3probe ist nicht vorhanden“ — kein Textstück der Ausgabe, Prüfung unerfüllbar)
  if (aus.erwartet && VERNEINUNG.test(aus.erwartet)) f.push(`${wo}: erwartet „${aus.erwartet.slice(0, 60)}“ ist eine Aussage — erwartet ist ein Textstück, das in der Ausgabe vorkommen muss; für „ist nicht (mehr) da“ nichtEnthalten mit dem Namen verwenden`);
  const port = zahl(p.port); if (port !== undefined) aus.port = port;
  if (obj(p.parameter)) aus.parameter = obj(p.parameter)!;
  const fest = festeAusgabeFehler(aus); if (fest) f.push(`${wo}: ${fest}`);
  const fehlt = (felder: Array<keyof Pruefung>) => { for (const k of felder) if (aus[k] === undefined) f.push(`${wo}: pruefung ${typ} braucht ${String(k)}`); };
  if (typ === 'http') { fehlt(['ziel']); if (aus.ziel && !/^https?:\/\//.test(aus.ziel)) f.push(`${wo}: http-Prüfung braucht eine URL`); }
  if (typ === 'port') { fehlt(['ziel', 'port']); if (aus.port !== undefined && (aus.port < 1 || aus.port > 65535)) f.push(`${wo}: Port ungültig`); }
  if (typ === 'dns' || typ === 'ping') fehlt(['ziel']);
  // v1684 — Realfall 26.10. (Matrix J1 Schritt 1): Prüfung auf Zugang „udm“, den es nicht gibt — der Lauf wäre sicher angehalten
  if (aus.zugang && ctx.zugaenge && !ctx.zugaenge.has(aus.zugang.toLowerCase()) && ['befehl', 'container_healthy', 'datei'].includes(typ)) f.push(`${wo}: Fernzugang „${aus.zugang}“ gibt es nicht (vorhanden: ${[...ctx.zugaenge].sort().join(', ')})`);
  if (typ === 'container_healthy') fehlt(['zugang', 'container']);
  if (typ === 'datei') { fehlt(['zugang', 'pfad']); if (aus.pfad && !/^\/[\w./-]+$/.test(aus.pfad)) f.push(`${wo}: pfad muss ein einfacher absoluter Pfad sein`); }
  if (typ === 'befehl') { fehlt(['zugang', 'befehl']); const g = aus.befehl ? pruefbefehlFehler(ersetzeVerweise(aus.befehl)) : undefined; if (g) f.push(`${wo}: Prüfbefehl „${aus.befehl!.slice(0, 60)}“ ${g}`); }
  // v1851 — Realfall 4a876c4e: python3 -c 's = """{{schritt5.text}}"""; …' — Freitext eines Ergebnisses in einem Befehl scheitert zur
  // Laufzeit an SICHERER_WERT (und wäre ein Einschleusweg). Erwartungen gehören in die Prüfung des Bausteins (erwartet/nichtEnthalten,
  // Parameter wie erwartet_status) oder in eine skill-Prüfung.
  if (aus.befehl && /\{\{\s*(change:[A-Za-z0-9_-]{1,64}\.)?schritt\d+\.(text|display|ausgabe|fehler|stdout|stderr)\s*\}\}/.test(aus.befehl)) f.push(`${wo}: Prüfbefehl setzt den Freitext eines Ergebnisses ein ({{schrittN.text}} u. ä.) — das scheitert zur Laufzeit; Erwartung als erwartet/nichtEnthalten einer skill-Prüfung oder über Parameter des Bausteins ausdrücken`);
  if (typ === 'skill') {
    fehlt(['skill', 'aktion']);
    const s = aus.skill ? ctx.skill(aus.skill) : undefined;
    if (aus.skill && NIE_SKILLS.has(aus.skill)) f.push(`${wo}: Skill ${aus.skill} ist in Changes nicht erlaubt`);
    else if (aus.skill && !s) f.push(`${wo}: Prüf-Skill ${aus.skill} gibt es nicht`);
    else if (s && aus.aktion && aktionsArt(aus.skill!, aus.aktion, aus.parameter) !== 'lesen') f.push(`${wo}: Prüf-Aktion ${aus.skill}.${aus.aktion} ist nicht lesend`);
    zielSystemFehler(aus.skill, aus.parameter, wo, f, ctx);
    if (aus.skill === 'fernzugriff' && aus.aktion === 'lesen') for (const b of lesebefehle(aus.parameter)) { const g = kaefigGrenze(ersetzeVerweise(b)); if (g) f.push(`${wo}: Prüfbefehl „${b.slice(0, 60)}“ ${g}`); }
  }
  return aus;
}

/**
 * Prüft einen Plan (ein Change) — reine Regeln. `fehler` → nicht freigebbar; `hinweise` → stehen im Change.
 * `alleSchluessel` sind die Schlüssel der im selben Paket geplanten Changes (Abhängigkeiten innerhalb des Pakets).
 * `paket` (V3) — abhaengigVon und rohe Schritte je Paket-Schlüssel, für {{change:…}}-Verweise über mehrere Stufen und die Prüfung
 * des Ziel-Schritts (ohne: nur direkte Abhängigkeiten im Paket, Ziel-Schritt ungeprüft).
 * `vorgaengerAbdruck` (V3) — festgehaltener Stand der Vorgänger; nur vom Server übergeben, ein Feld gleichen Namens in `roh` zählt nicht.
 */
export function pruefeChangePlan(roh: unknown, ctx: PruefKontext, alleSchluessel: string[] = [], paket?: Map<string, { abhaengigVon: string[]; schritte: unknown[] }>, vorgaengerAbdruck?: Record<string, string>): { fehler: string[]; hinweise: string[]; plan: ChangePlan; betroffeneIds: string[] } {
  const f: string[] = []; const h: string[] = [];
  const r = obj(roh) ?? {};
  const typ = txt(r.typ) || 'normal';
  const plan: ChangePlan = {
    titel: txt(r.titel), begruendung: txt(r.begruendung), typ: typ === 'notfall' ? 'notfall' : 'normal',
    risiko: (['low', 'medium', 'high', 'critical'] as const).find(x => x === ({ niedrig: 'low', mittel: 'medium', hoch: 'high', kritisch: 'critical' } as Record<string, string>)[txt(r.risiko)] || x === txt(r.risiko)) ?? 'medium',
    betroffen: [], abhaengigVon: [], schritte: [],
  };
  if (txt(r.schluessel)) plan.schluessel = txt(r.schluessel);
  if (plan.titel.length < 5) f.push('titel fehlt');
  if (plan.begruendung.length < 10) f.push('begruendung fehlt (warum dieser Change)');
  if (typ === 'standard') f.push('Standard-Changes (vorab freigegebene Vorlagen) folgen in I4b — als normal planen');
  else if (!['normal', 'notfall'].includes(typ)) f.push('typ muss normal oder notfall sein');
  if (!txt(r.risiko)) f.push('risiko fehlt (niedrig/mittel/hoch/kritisch)');
  const ausfall = zahl(r.ausfallMinuten);
  if (ausfall === undefined || ausfall < 0) f.push('ausfallMinuten fehlt (erwartete Ausfallzeit, 0 wenn keine)'); else plan.ausfallMinuten = ausfall;
  if (txt(r.geplantAb)) { const t = Date.parse(txt(r.geplantAb)); if (Number.isNaN(t)) f.push('geplantAb ist kein Zeitpunkt'); else { plan.geplantAb = new Date(t).toISOString(); if (t < (ctx.jetzt ?? new Date()).getTime()) h.push('geplantAb liegt in der Vergangenheit'); } }
  if (txt(r.zweck) === 'stilllegung') plan.zweck = 'stilllegung';
  if (txt(r.ohneSicherungGrund)) plan.ohneSicherungGrund = txt(r.ohneSicherungGrund);
  // V3 Fix 2 (N-2) — nie aus der Roh-Eingabe (Modell), nur ausdrücklich von den Server-Pfaden (planen, aendern, freigabeBereit)
  if (vorgaengerAbdruck && Object.keys(vorgaengerAbdruck).length) plan.vorgaengerAbdruck = { ...vorgaengerAbdruck };

  // Betroffene Assets aus der CMDB
  const betroffeneIds: string[] = [];
  for (const b of Array.isArray(r.betroffen) ? r.betroffen : []) {
    const a = ctx.asset(txt(b));
    if (!a) f.push(`betroffen: „${txt(b)}“ ist kein CMDB-Asset`);
    else if ('mehrdeutig' in a) f.push(`betroffen: „${txt(b)}“ ist mehrdeutig: ${a.mehrdeutig.slice(0, 5).join('; ')} — die passende volle ID oder Quelle (z. B. pve3:142) angeben`);
    else if (!betroffeneIds.includes(a.id)) { betroffeneIds.push(a.id); plan.betroffen.push(a.name); }
  }
  if (!betroffeneIds.length) f.push('betroffen fehlt (CMDB-Assets, die der Change berührt oder neu anlegt — bei neuen VMs den Proxmox-Knoten)');

  // Abhängigkeiten: Schlüssel im Paket oder vorhandene Change-IDs
  for (const d0 of Array.isArray(r.abhaengigVon) ? r.abhaengigVon : []) {
    const d = txt(d0);
    if (alleSchluessel.includes(d)) { if (d === plan.schluessel) f.push('abhaengigVon: ein Change kann nicht von sich selbst abhängen'); else plan.abhaengigVon.push(d); continue; }
    const c = ctx.changes.find(x => x.id === d || (d.length >= 8 && x.id.startsWith(d)));
    if (!c) f.push(`abhaengigVon: Change „${d}“ unbekannt`);
    else if (['cancelled', 'failed', 'rolled_back'].includes(c.status)) f.push(`abhaengigVon: Change ${c.id.slice(0, 8)} ist ${c.status}`);
    else plan.abhaengigVon.push(c.id);
  }

  // Schritte
  const roheSchritte = Array.isArray(r.schritte) ? r.schritte : [];
  if (!roheSchritte.length) f.push('schritte fehlen');
  // V3 — {{change:x.schrittN.feld}} nur auf Changes in der Abhängigkeits-Hülle (Paket-Schlüssel oder volle ID, kein Präfix)
  {
    const kanten = new Map<string, string[]>(alleSchluessel.map(k => [k, paket?.get(k)?.abhaengigVon ?? []]));
    const erlaubt = abhaengigkeitsHuelle(plan.abhaengigVon, ctx, kanten);
    const vk: VerweisKontext = {
      f, erlaubt,
      bekannt: x => alleSchluessel.includes(x) || ctx.changes.some(c => c.id === x),
      schritte: x => (alleSchluessel.includes(x) ? paket?.get(x)?.schritte : ctx.changes.find(c => c.id === x)?.schritte),
    };
    for (const [i, s0] of roheSchritte.entries()) changeVerweise(s0, `Schritt ${i + 1}`, vk);
  }
  const aktionsNummern = new Set<number>();
  // v1684 — Zugänge, die dieser Plan selbst anlegt (VM-Fabrik legt den Fernzugang mit dem VM-Namen an, fernzugriff anlegen), gelten als vorhanden
  const neueZugaenge = new Set<string>();
  if (ctx.zugaenge) {
    for (const s0 of roheSchritte) {
      const p = obj(obj(s0)?.parameter) ?? {};
      for (const k of ['name', 'hostname', 'vm_name', 'vmname'] as const) { const v = p[k]; if (typeof v === 'string' && v.trim() && obj(s0)?.skill !== 'fernzugriff') neueZugaenge.add(v.trim().toLowerCase()); }
    }
    ctx = { ...ctx, zugaenge: new Set([...ctx.zugaenge, ...neueZugaenge]) };
  }
  // I8e — Betriebssystem der vom Plan angelegten Zugänge aus dem anlegenden Schritt (Fabrik: provision_windows_* → Windows, provision_vm → Linux;
  // fernzugriff anlegen: system-Parameter, sonst Linux wie im Fernzugriff). Bestehende Zugänge behalten ihr System. Bei sonstigen Namen bleibt es
  // unbekannt — OS-gebundene Skills darauf melden dann einen Fehler statt stillschweigend durchzugehen.
  if (ctx.zugangSystem) {
    const sys = new Map(ctx.zugangSystem);
    for (const s0 of roheSchritte) {
      const o = obj(s0); const p = obj(o?.parameter) ?? {};
      let system: 'linux' | 'windows' | undefined; const namen: string[] = [];
      if (o?.skill === 'proxmox' && (o.aktion === 'provision_windows_vm' || o.aktion === 'provision_windows_offline')) { system = 'windows'; for (const k of ['hostname', 'name', 'vm_name', 'vmname']) namen.push(txt(p[k])); }
      else if (o?.skill === 'proxmox' && o.aktion === 'provision_vm') { system = 'linux'; for (const k of ['hostname', 'name', 'vm_name', 'vmname']) namen.push(txt(p[k])); }
      else if (o?.skill === 'fernzugriff' && o.aktion === 'anlegen') { system = txt(p.system).toLowerCase() === 'windows' ? 'windows' : 'linux'; namen.push(txt(p.name)); }
      if (system) for (const n of namen) if (n && !n.includes('{{') && !sys.has(n.toLowerCase())) sys.set(n.toLowerCase(), system);
    }
    ctx = { ...ctx, zugangSystem: sys };
  }
  // I6 — Tresor-Einträge, die ein früherer Schritt dieses Plans per geheim_uebernehmen anlegt, gelten für spätere Schritte als vorhanden
  const tresorNamen = ctx.tresorNamen ? new Set(ctx.tresorNamen) : undefined;
  let ersteAenderung: number | undefined; let ersteSicherung: number | undefined;
  // I8e — Hostnamen, die ein früherer Schritt dieses Changes per proxmox.provision_vm neu bereitstellt (Fix 1: nur Namen, die die CMDB
  // noch nicht kennt — eine bestehende VM ist kein Neuaufbau, dort braucht linux_sql Sicherung und Rückweg)
  const bereitgestellt = new Set<string>();
  for (const [i, s0] of roheSchritte.entries()) {
    const s = obj(s0) ?? {};
    const nr = i + 1;
    const wo = `Schritt ${nr}`;
    const art = txt(s.art) as ChangeSchritt['art'];
    const zl = zahl(s.zeitlimitS);
    const schritt: ChangeSchritt = {
      nr, titel: txt(s.titel), art, zeitlimitS: zl ?? ZEITLIMIT_STANDARD_S,
      beiFehler: (['anhalten', 'rueckweg', 'weiter'] as const).find(x => x === txt(s.beiFehler)) ?? 'anhalten',
    };
    if (!schritt.titel) f.push(`${wo}: titel fehlt`);
    const endtime = taskStatusEndtimeFehler(s); if (endtime) f.push(`${wo}: ${endtime}`);
    if (zl !== undefined && (zl < 5 || zl > ZEITLIMIT_MAX_S)) f.push(`${wo}: zeitlimitS 5–${ZEITLIMIT_MAX_S}`);
    if (txt(s.beiFehler) && !['anhalten', 'rueckweg', 'weiter'].includes(txt(s.beiFehler))) f.push(`${wo}: beiFehler muss anhalten, rueckweg oder weiter sein`);
    if (art === 'aktion') {
      schritt.skill = txt(s.skill); schritt.aktion = txt(s.aktion); schritt.parameter = obj(s.parameter) ?? {};
      const sk = ctx.skill(schritt.skill);
      if (!sk) { f.push(`${wo}: Skill „${schritt.skill}“ gibt es nicht`); plan.schritte.push(schritt); continue; }
      if (NIE_SKILLS.has(schritt.skill)) { f.push(`${wo}: Skill ${schritt.skill} ist in Changes nicht erlaubt`); plan.schritte.push(schritt); continue; }
      const aktionen = skillAktionen(sk);
      if (!aktionen.includes(schritt.aktion)) { f.push(`${wo}: ${schritt.skill} kennt die Aktion „${schritt.aktion}“ nicht${aktionen.length ? ` (${aktionen.slice(0, 30).join(', ')})` : ''} — fehlt eine Fähigkeit, als owner-Schritt planen`); plan.schritte.push(schritt); continue; }
      const schema = (sk.metadata.inputSchema as { properties?: Record<string, { type?: string }> }).properties;
      const ersatz = verweise(schritt.parameter, nr, aktionsNummern, f, wo, schema, { befehlErlaubt: schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren', ...(tresorNamen ? { namen: tresorNamen } : {}) });
      const fe = eingabeFehler(sk, { ...ersatz, action: schritt.aktion });
      // Fix-Welle I-1: Skills mit fester Baustein-Laufzeit nennen ein Mindest-zeitlimitS je Aktion
      const minZl = (sk as { mindestZeitlimitS?: (a: string) => number | undefined }).mindestZeitlimitS?.(schritt.aktion);
      if (minZl !== undefined && schritt.zeitlimitS < minZl) f.push(`${wo}: zeitlimitS ${schritt.zeitlimitS} zu klein für ${schritt.skill}.${schritt.aktion} — mindestens ${minZl} s (Baustein-Zeitgrenze + 60 s)`);
      if (fe) f.push(`${wo}: ${fe}`);
      // v2059 — einmaliger Termin muss nach dem Beginn des Changes liegen, sonst scheitert der Schritt erst im Lauf
      if (!fe && schritt.skill === 'scheduled_task' && schritt.aktion === 'create' && schritt.parameter.schedule_type === 'once' && plan.geplantAb && Date.parse(String(schritt.parameter.schedule_value)) <= Date.parse(plan.geplantAb)) f.push(`${wo}: schedule_value ${String(schritt.parameter.schedule_value)} liegt nicht nach dem Beginn des Changes (${plan.geplantAb})`);
      zielSystemFehler(schritt.skill, schritt.parameter, wo, f, ctx);
      const einordnung = aktionsArt(schritt.skill, schritt.aktion, schritt.parameter);
      schritt.einordnung = einordnung;
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren' && befehlsklasse(String(schritt.parameter.befehl ?? '')) === 'nie') f.push(`${wo}: Befehl steht auf der Nie-Liste des Fernzugriffs`);
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren') shFehler(schritt.parameter, wo, f, ctx);
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren') { const d = dumpOhnePlatzpruefung(String(schritt.parameter.befehl ?? '')); if (d) f.push(`${wo}: ${d}`); const v = vmSteuerungRoh(String(schritt.parameter.befehl ?? '')); if (v) f.push(`${wo}: ${v}`); for (const x of skriptFallen(String(schritt.parameter.befehl ?? ''))) f.push(`${wo}: ${x}`); }
      // v1684 — Fernzugriff-Schritte nur mit vorhandenen Zugängen (Verweise {{…}} und neu angelegte Zugänge ausgenommen)
      if (schritt.skill === 'fernzugriff' && schritt.aktion !== 'anlegen' && ctx.zugaenge) {
        for (const k of ['name', 'quelle', 'ziel'] as const) {
          const v = schritt.parameter[k];
          if (typeof v === 'string' && v.trim() && !v.includes('{{') && !ctx.zugaenge.has(v.trim().toLowerCase()) && !(k === 'name' && neueZugaenge.has(v.trim().toLowerCase()))) f.push(`${wo}: Fernzugang „${v}“ gibt es nicht (vorhanden: ${[...ctx.zugaenge].sort().join(', ')})`);
        }
      }
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'anlegen' && typeof schritt.parameter.name === 'string') neueZugaenge.add(schritt.parameter.name.trim().toLowerCase());
      // v1610 — Realfall 23.10. (dea4b9cd, Schritt 5): quelle_pfad /root/… wurde erst im Lauf abgewiesen — dieselbe Pfadregel schon beim Planen
      // v1753 — lesende Fernzugriff-Schritte scheitern an denselben Käfig-Grenzen wie Prüfungen
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'lesen') for (const b of lesebefehle(schritt.parameter)) { const g = kaefigGrenze(ersetzeVerweise(b)); if (g) f.push(`${wo}: Lesebefehl „${b.slice(0, 60)}“ ${g}`); }
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'kopieren') {
        for (const [feld, art] of [['quelle_pfad', 'quelle'], ['ziel_pfad', 'ziel']] as const) {
          const w = schritt.parameter[feld];
          if (w !== undefined) { const fehler = pruefePfad(w, art); if (fehler) f.push(`${wo}: ${fehler} (für Hilfsdateien z. B. /srv/<vorhaben>-export verwenden)`); }
        }
      }
      if (einordnung === 'loeschen' && plan.zweck !== 'stilllegung') f.push(`${wo}: ${schritt.skill}.${schritt.aktion} entfernt Bestehendes endgültig — nur in einem eigenen Change mit zweck stilllegung`);
      if (einordnung === 'sicherung' && ersteSicherung === undefined) ersteSicherung = nr;
      if ((einordnung === 'aendern' || einordnung === 'loeschen') && ersteAenderung === undefined) ersteAenderung = nr;
      // Prüfung je Aktion (außer reinen Lese-Schritten)
      if (einordnung !== 'lesen' && !(selbstGeprueft(schritt.skill, schritt.aktion) && !s.pruefung)) { const p = pruefePruefung(s.pruefung, wo, f, ctx); if (p) schritt.pruefung = p; }
      else if (s.pruefung) { const p = pruefePruefung(s.pruefung, wo, f, ctx); if (p) schritt.pruefung = p; }
      // Rückweg für ändernde Aktionen
      if (einordnung === 'aendern' || einordnung === 'loeschen') {
        const rw = obj(s.rueckweg);
        const nurGrund = OHNE_RUECKWEG_NUR_MIT_GRUND[schritt.skill ?? '']?.get(schritt.aktion ?? '');
        if (!rw) f.push(`${wo}: rueckweg fehlt (ändernde Aktion)${nurGrund ? ` — ${schritt.skill}.${schritt.aktion}: rueckweg {keiner: „${nurGrund}“}` : ''}`);
        else if (nurGrund) {
          // Task 4: kein Rückweg möglich — genau dieser Grund, sonst nichts (auch kein erfundener Rückweg)
          if (txt(rw.keiner) !== nurGrund) f.push(`${wo}: ${schritt.skill}.${schritt.aktion} hat keinen Rückweg — rueckweg {keiner: „${nurGrund}“}`);
          schritt.rueckweg = { keiner: txt(rw.keiner) || nurGrund };
        } else if (rw.durch !== undefined && rw.durch !== null) {
          // v2025 — die Angabe selbst prüft durchFehler, sobald alle Schritte bekannt sind
          schritt.rueckweg = { durch: Number(rw.durch) };
          if (txt(rw.keiner) || txt(rw.skill) || txt(rw.aktion)) f.push(`${wo}: rueckweg {durch} nicht mit keiner oder skill/aktion mischen`);
        } else if (txt(rw.keiner)) {
          const neustart = schritt.skill === 'fernzugriff' && /^docker restart [\w.-]+$/.test(String(schritt.parameter.befehl ?? '').trim());
          // v1622 — Realfall 23.10. (Restwirkung b85e56af): im Stilllegungs-Change ist Entfernen per Fernzugriff (rm) gewollt endgültig —
          // ein erfundener Rückweg wäre schlechter als keiner
          // v1750 — Realfall 02.11. (pve2 als Backup-Host): ebenso Gäste, Storage-Einträge und LVM auf einem Host außerhalb des Clusters
          // (qm/pct destroy, pvesm remove, lvremove/vgremove/pvremove). --destroy-unreferenced-disks nie: es erfasst gleichnamige Disks
          // auf geteilten Speichern (Realfall: backupshare:116/vm-116-disk-0 gehört der Cluster-VM 116 „NAS01“, nicht VM 116 auf pve2)
          const bef = String(schritt.parameter.befehl ?? '').trim();
          const entfernen = plan.zweck === 'stilllegung' && schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren' && STILLLEGUNG_ENTFERNEN.test(bef);
          if (schritt.skill === 'fernzugriff' && /--destroy-unreferenced-disks/.test(bef)) f.push(`${wo}: --destroy-unreferenced-disks löscht auch gleichnamige Disks auf geteilten Speichern (andere Hosts/Cluster) — nur die Volumes der Gast-Konfiguration löschen (qm/pct destroy <id> --purge)`);
          // v2002 — Vorlage (k) „Platz schaffen“: genau der feste Befehl (nur Ungenutztes und Caches), kein Rückweg möglich
          const einweg = schritt.skill === 'fernzugriff' && schritt.aktion === 'ausfuehren' && (einwegBefehl(bef) || cachePflegeBefehl(bef) || bef === PLATZ_SCHAFFEN_BEFEHL);
          const pflicht = RUECKWEG_PFLICHT_JE_SKILL[schritt.skill ?? '']?.get(schritt.aktion ?? '');
          if (pflicht) {
            f.push(`${wo}: ${schritt.skill}.${schritt.aktion} braucht immer einen Rückweg — rueckweg ${pflicht.text}`);
          } else if (OHNE_RUECKWEG_JE_SKILL[schritt.skill]?.has(schritt.aktion)) {
            // additiv bzw. ohne bleibende Wirkung — kein Rückweg nötig
          } else if (NEUAUFBAU_SKILLS.has(schritt.skill)) {
            const z = txt(schritt.parameter.zugang).toLowerCase();
            if (!(z && bereitgestellt.has(z)) && !plan.ohneSicherungGrund) f.push(`${wo}: ${schritt.skill}.${schritt.aktion} ohne Rückweg nur beim Neuaufbau — derselbe Change stellt die VM „${z}“ vorher mit proxmox.provision_vm neu bereit (Name noch nicht in der CMDB; Rückweg = VM löschen) oder ohneSicherungGrund ist gesetzt; sonst vorher sichern (proxmox create_snapshot/backup_vm) und rueckweg angeben (z. B. proxmox rollback_snapshot)`);
          } else if (!OHNE_RUECKWEG_MOEGLICH.has(schritt.aktion) && einordnung !== 'loeschen' && !neustart && !entfernen && !einweg) f.push(`${wo}: ohne Rückweg nur bei ${[...OHNE_RUECKWEG_MOEGLICH].join(', ')} oder Stilllegung sowie bei den Einzelbefehlen „journalctl --vacuum-time=30d“ (oder länger), „docker builder prune -f“ und „apt-get clean“ — sonst rueckweg mit skill/aktion angeben, oder rueckweg {durch: N}, wenn der Snapshot-Rückweg eines früheren Schritts N diese Änderung in derselben VM zurücknimmt`);
          schritt.rueckweg = { keiner: txt(rw.keiner) };
        } else {
          const rs = ctx.skill(txt(rw.skill));
          const rueck: Rueckweg = { skill: txt(rw.skill), aktion: txt(rw.aktion), parameter: obj(rw.parameter) ?? {} };
          // Task 4 (Carry-over 4): Pflicht-Rückweg heißt genau diese Aktion — ein anderer Rückweg (z. B. ein Status) zählt nicht
          const pflicht = RUECKWEG_PFLICHT_JE_SKILL[schritt.skill ?? '']?.get(schritt.aktion ?? '');
          if (pflicht && (rueck.skill !== pflicht.skill || rueck.aktion !== pflicht.aktion)) f.push(`${wo}: ${schritt.skill}.${schritt.aktion} braucht als Rückweg genau ${pflicht.text}, nicht ${rueck.skill || '?'}.${rueck.aktion || '?'}`);
          else if (pflicht?.parameter) { const pf = pflicht.parameter(schritt.parameter, rueck.parameter!); if (pf) f.push(`${wo} (Rückweg): ${pf}`); }
          if (NIE_SKILLS.has(rueck.skill ?? '')) f.push(`${wo}: Skill ${rueck.skill} ist in Changes nicht erlaubt (Rückweg)`);
          // v2006 — Realfall 18.12. (cb941499 Schritt 13): Rückweg „fernzugriff.lesen ls -ld <Verzeichnis>“ lief als „ok“, die halbe
          // Dump-Datei (20 GiB) blieb liegen und füllte / von pgsql-p01 bis 22.12. Ein Rückweg, der nur liest, nimmt nichts zurück.
          else if (rs && (aktionsArt(rueck.skill!, rueck.aktion!, rueck.parameter) === 'lesen' || (rueck.skill === 'fernzugriff' && rueck.aktion === 'ausfuehren' && befehlNurLesend(String(rueck.parameter!.befehl ?? ''))))) f.push(`${wo}: Rückweg ${rueck.skill}.${rueck.aktion} liest nur und nimmt die Wirkung nicht zurück — als Rückweg die Änderung entfernen (z. B. angelegte Dateien gezielt mit rm -f -- <pfad> löschen) oder rueckweg {keiner: „…“}`);
          else if (!rs) f.push(`${wo}: Rückweg-Skill „${rueck.skill}“ gibt es nicht`);
          else if (!skillAktionen(rs).includes(rueck.aktion!)) f.push(`${wo}: Rückweg-Aktion ${rueck.skill}.${rueck.aktion} gibt es nicht`);
          else {
            const ersatzR = verweise(rueck.parameter!, nr + 1, new Set([...aktionsNummern, nr]), f, `${wo} (Rückweg)`, (rs.metadata.inputSchema as { properties?: Record<string, { type?: string }> }).properties, { befehlErlaubt: rueck.skill === 'fernzugriff' && rueck.aktion === 'ausfuehren', ...(tresorNamen ? { namen: tresorNamen } : {}) });
            const feR = eingabeFehler(rs, { ...ersatzR, action: rueck.aktion });
            if (feR) f.push(`${wo} (Rückweg): ${feR}`);
            zielSystemFehler(rueck.skill, rueck.parameter, `${wo} (Rückweg)`, f, ctx);
            // v1677 — Realfall 26.10. (Matrix I): Rückwege mit fernzugriff.kopieren haben keinen Befehl; der leere Befehl galt als „nie“
            if (rueck.skill === 'fernzugriff' && rueck.aktion === 'ausfuehren' && befehlsklasse(String(rueck.parameter!.befehl ?? '')) === 'nie') f.push(`${wo} (Rückweg): Befehl steht auf der Nie-Liste`);
            if (rueck.skill === 'fernzugriff' && rueck.aktion === 'ausfuehren') shFehler(rueck.parameter!, `${wo} (Rückweg)`, f, ctx);
            if (rueck.skill === 'fernzugriff' && rueck.aktion === 'ausfuehren') { const v = vmSteuerungRoh(String(rueck.parameter!.befehl ?? '')); if (v) f.push(`${wo} (Rückweg): ${v}`); for (const x of skriptFallen(String(rueck.parameter!.befehl ?? ''))) f.push(`${wo} (Rückweg): ${x}`); }
            // v1678 — Review 26.10. (Matrix I4–I7): Rückweg kopierte mit loeschen:true vom Ziel zurück auf den ORIGINALPFAD der Quelle. Bricht
            // die Hin-Kopie mittendrin ab, schneidet der Rückweg das Original auf den unvollständigen Zielstand zurück. Rückkopien gehören
            // in ein eigenes Verzeichnis (Staging) oder ohne loeschen.
            const rp = rueck.parameter!; const hp = schritt.parameter;
            if (rueck.skill === 'fernzugriff' && rueck.aktion === 'kopieren' && schritt.skill === 'fernzugriff' && schritt.aktion === 'kopieren' && rp.loeschen === true
              && txt(rp.ziel) === txt(hp.quelle) && txt(rp.ziel_pfad).replace(/\/+$/, '') === txt(hp.quelle_pfad).replace(/\/+$/, '')) {
              f.push(`${wo} (Rückweg): kopiert mit loeschen zurück auf den Originalpfad ${txt(hp.quelle)}:${txt(hp.quelle_pfad)} — bei abgebrochener Hin-Kopie ginge das Original verloren; in ein eigenes Verzeichnis zurückkopieren oder ohne loeschen`);
            }
          }
          schritt.rueckweg = rueck;
        }
      }
      if (schritt.skill === 'fernzugriff' && schritt.aktion === 'geheim_uebernehmen' && typeof schritt.parameter.tresor_name === 'string') tresorNamen?.add(schritt.parameter.tresor_name);
      if (schritt.skill === 'proxmox' && schritt.aktion === 'provision_vm') { const h = txt(schritt.parameter.hostname); if (h && !h.includes('{{') && !ctx.asset(h)) bereitgestellt.add(h.toLowerCase()); }
      aktionsNummern.add(nr);
    } else if (art === 'pruefung') {
      const p = pruefePruefung(s.pruefung, wo, f, ctx); if (p) schritt.pruefung = p;
    } else if (art === 'warten') {
      const sek = zahl(s.sekunden);
      if (sek !== undefined) { if (sek < 1 || sek > ZEITLIMIT_MAX_S) f.push(`${wo}: sekunden 1–${ZEITLIMIT_MAX_S}`); schritt.sekunden = sek; }
      if (s.pruefung) { const p = pruefePruefung(s.pruefung, wo, f, ctx); if (p) schritt.pruefung = p; }
      if (sek === undefined && !s.pruefung) f.push(`${wo}: warten braucht sekunden oder eine pruefung (warten bis …)`);
      // v1717 — Realfall 30.10. (8a26aed6 Schritte 49–54): Der Warte-Befehl gab „WARTEN“ bzw. „ZEIT_ERREICHT“ mit Exit 0 aus, ohne
      // erwartet galt schon „WARTEN“ als erfüllt — alle sechs Wartephasen liefen sofort durch. Wer Text ausgibt, muss sagen, welchen.
      const wp = schritt.pruefung;
      if (wp?.typ === 'befehl' && !wp.erwartet && !wp.nichtEnthalten && /\bprint\s*\(|\becho\b|\bprintf\b/.test(wp.befehl ?? ''))
        f.push(`${wo}: Warte-Prüfung gibt Text aus, hat aber kein erwartet — sie wäre bei jedem Exit 0 sofort erfüllt (erwartet z. B. „ZEIT_ERREICHT“ setzen oder den Befehl erst bei Erfolg mit Exit 0 enden lassen)`);
    } else if (art === 'owner') {
      schritt.frage = txt(s.frage);
      if (schritt.frage.length < 5) f.push(`${wo}: owner-Schritt braucht frage (was der Owner tun oder entscheiden soll)`);
      const fr = ownerFristS(schritt); // v2029
      if (fr !== undefined && fr < 120) f.push(`${wo}: Frist von ${fr} s für einen owner-Schritt ist zu kurz — mindestens 120, oder zeitlimitS weglassen (dann wartet der Change ohne Frist)`);
      else if (fr !== undefined) h.push(`Schritt ${nr} wartet höchstens ${fr} s auf deine Antwort, danach ${schritt.beiFehler === 'rueckweg' ? 'nimmt der Change seine Änderungen zurück' : 'hält er an'}`);
    } else f.push(`${wo}: art muss aktion, pruefung, warten oder owner sein`);
    plan.schritte.push(schritt);
  }
  f.push(...durchFehler(plan.schritte, ctx.zugangVm));
  // v2054 — Realfall 28.12. (a248eb51): Startfenster 00:35–00:39 als erster Schritt, der Lauf begann um 00:42 und hielt an
  for (const s of plan.schritte) {
    // v2066 — Realfall 31.12. (34783317): festes Datum im Ausführungsschritt, der Lauf begann nach Mitternacht und hielt an
    const texte = (o?: Record<string, unknown>) => (o ? [...BEFEHLS_FELDER].map(k => o[k]).concat(Array.isArray(o.befehle) ? o.befehle as unknown[] : []) : []);
    const datum = [s.pruefung?.befehl, ...texte(s.parameter), ...texte(s.rueckweg?.parameter)].map(b => (typeof b === 'string' ? festesDatumVergleich(b) : undefined)).find(Boolean);
    if (datum) { f.push(`Schritt ${s.nr} vergleicht die aktuelle Zeit mit einem festen Datum („${datum}“) — verschiebt sich der Beginn (Warten auf einen anderen Change, Korrektur), hält der Change dort an. Den Datumsvergleich ersatzlos entfernen: Beginn über geplantAb, zulässige Zeiten über den Wartungskalender. Dauer nur relativ begrenzen (zeitlimitS oder Sekunden ab Schrittbeginn)`); continue; }
    const uhr = [s.pruefung?.befehl, s.parameter?.befehl, ...(Array.isArray(s.parameter?.befehle) ? s.parameter!.befehle as unknown[] : [])].map(b => (typeof b === 'string' && !breitesFenster(b, plan.geplantAb) ? uhrzeitVergleich(b) : undefined)).find(Boolean);
    if (!uhr) continue;
    if (ersteAenderung === undefined || s.nr < ersteAenderung) f.push(`Schritt ${s.nr} vergleicht vor der ersten Änderung die Uhrzeit („${uhr}“) — Startfenster gehören nicht in einen Schritt: Beginn über geplantAb festlegen (der Motor startet pünktlich), zulässige Zeiten über den Wartungskalender. Den Uhrzeitvergleich aus dem Befehl entfernen`);
    else h.push(`Schritt ${s.nr} vergleicht die Uhrzeit („${uhr}“) — reicht das Fenster nicht, greift beiFehler „${s.beiFehler ?? 'anhalten'}“`);
  }
  for (const s of plan.schritte) if (s.rueckweg?.durch !== undefined) h.push(`Schritt ${s.nr} wird durch den Snapshot-Rückweg von Schritt ${s.rueckweg.durch} zurückgenommen — gilt nur für Änderungen in der VM selbst`);
  // Erst sichern, dann ändern (Spec Grundsatz 4) — außer der Change legt nur Neues an und sagt das
  if (ersteAenderung !== undefined && (ersteSicherung === undefined || ersteSicherung > ersteAenderung) && !plan.ohneSicherungGrund) {
    f.push(`Vor der ersten ändernden Aktion (Schritt ${ersteAenderung}) fehlt eine Sicherung (z. B. proxmox create_snapshot/backup_vm, mikrotik backup_config) — oder ohneSicherungGrund angeben, wenn nur Neues entsteht`);
  }
  if (plan.ohneSicherungGrund) h.push(`Ohne Sicherung geplant: ${plan.ohneSicherungGrund}`);
  // v1664 — Realfall 25.10. (cb3fd65c): nach „Backend stoppen“ hielt Schritt 5 bei einem Fehler nur an — der Dienst blieb aus (API 502), bis der
  // Owner den Rückweg drückte. Ab einem Dienst-Stopp bis zum Wiederstart muss jeder Schritt bei Fehler den Rückweg nehmen.
  {
    let gestopptIn: number | undefined;
    for (const s of plan.schritte) {
      const b = s.skill === 'fernzugriff' && s.aktion === 'ausfuehren' ? String(s.parameter?.befehl ?? '') : '';
      if (b && DIENST_STOPP.test(b)) gestopptIn ??= s.nr;
      if (gestopptIn !== undefined && s.beiFehler !== 'rueckweg') f.push(`Schritt ${s.nr}: nach dem Dienst-Stopp in Schritt ${gestopptIn} muss beiFehler „rueckweg“ sein — sonst bleibt der Dienst bei einem Fehler aus`);
      if (b && gestopptIn !== undefined && s.nr > gestopptIn && DIENST_START.test(b) && !DIENST_STOPP.test(b)) gestopptIn = undefined;
    }
  }
  // v1763 — Realfall 06.11. (fd861baa Schritt 10): nach dem Start der Windows-VM lief der Gastnachweis sofort — „QEMU guest agent is
  // not running“, der Change hielt an. Wer den Gast-Agenten einer gerade gestarteten VM nutzt, wartet vorher auf ihn.
  {
    const befehle = (s: ChangeSchritt): string[] => {
      const p = s.parameter ?? {}; const q = (s.pruefung ?? {}) as Record<string, unknown>; const qp = (q.parameter ?? {}) as Record<string, unknown>;
      // v1764 — Realfall 06.11. (91eb7ee9): der Aufruf stand als Python-Liste ['qm','guest','exec','130', …] — Anführungszeichen,
      // Kommas und Klammern wie Leerzeichen behandeln
      return [p.befehl, ...(Array.isArray(p.befehle) ? p.befehle : []), q.befehl, qp.befehl].filter((x): x is string => typeof x === 'string').map(b => b.replace(/["'`,[\]()]/g, ' '));
    };
    const gestartet = new Map<string, number>();
    for (const s of plan.schritte) {
      const bs = befehle(s);
      const wartetAuf = (vmid: string) => s.art === 'warten' && (
        (s.pruefung?.typ === 'skill' && s.pruefung.skill === 'proxmox' && s.pruefung.aktion === 'agent_status' && String((s.pruefung.parameter as Record<string, unknown> | undefined)?.vmid ?? '') === vmid)
        || bs.some(b => new RegExp(`\\bqm\\s+(agent\\s+${vmid}\\s+ping|guest\\s+cmd\\s+${vmid}\\s+ping)\\b`).test(b)));
      for (const vmid of [...gestartet.keys()]) if (wartetAuf(vmid)) gestartet.delete(vmid);
      for (const b of bs) {
        for (const m of b.matchAll(/\bqm\s+(?:guest\s+(?:exec|cmd)|agent)\s+(\d+)/g)) {
          const ab = gestartet.get(m[1]!);
          if (ab !== undefined && s.art !== 'warten') { f.push(`Schritt ${s.nr} nutzt den Gast-Agenten von VM ${m[1]} direkt nach dem Start in Schritt ${ab} — vorher einen Warteschritt einfügen, bis der Agent antwortet (proxmox agent_status oder qm agent ${m[1]} ping)`); gestartet.delete(m[1]!); }
        }
      }
      const start = s.skill === 'proxmox' && (s.aktion === 'start_vm' || s.aktion === 'reboot_vm') ? String(s.parameter?.vmid ?? '') : '';
      if (start) gestartet.set(start, s.nr);
      for (const b of bs) for (const m of b.matchAll(/\bqm\s+(?:start|reboot)\s+(\d+)/g)) gestartet.set(m[1]!, s.nr);
    }
  }
  if (plan.schritte.length && !plan.schritte.some(s => s.art === 'pruefung' || (s.art === 'warten' && s.pruefung))) h.push('Keine Abschlussprüfung als eigener Schritt — nur die Prüfungen der Aktionen');
  if (plan.schritte.some(s => s.art === 'owner' && ownerFristS(s) === undefined)) h.push('Enthält Owner-Schritte — der Ablauf wartet dort auf dich');
  if (/\{\{geheim(datei)?:/.test(JSON.stringify(roheSchritte))) h.push('Verwendet Tresor-Einträge — Werte setzt erst der Motor ein, das Modell sieht sie nie');
  if (plan.zweck === 'stilllegung') h.push('Stilllegung: frühestens 7 Tage nach erfolgreicher Migration (Owner 22.10.)');
  if (plan.typ === 'notfall') h.push('Notfall-Change: nachträgliche Prüfung (PIR) Pflicht');
  return { fehler: f, hinweise: h, plan, betroffeneIds };
}

/**
 * v2025 — rueckweg {durch: N}: Realfall 24.12. (a248eb51, authProxy). Hing rollback_snapshot am Startschritt selbst, fiel der Rückweg aus,
 * sobald dessen SSH-Verbindung abriss; ein zweiter Rückweg daneben hätte Gast-SSH gebraucht. Erlaubt nur, wenn Schritt N den in diesem
 * Plan angelegten Snapshot genau der VM zurücksetzt, in der dieser Schritt arbeitet. Unbekannte Zuordnung = nicht erlaubt.
 */
export function durchFehler(schritte: ChangeSchritt[], zugangVm?: Map<string, number>): string[] {
  const f: string[] = [];
  const vmid = (p?: Record<string, unknown>) => (/^\d+$/.test(String(p?.vmid ?? '').trim()) ? Number(p!.vmid) : undefined);
  for (const s of schritte) {
    const n = s.rueckweg?.durch;
    if (n === undefined) continue;
    const wo = `Schritt ${s.nr}: rueckweg durch ${n}`;
    const ziel = Number.isInteger(n) && n < s.nr ? schritte.find(x => x.nr === n) : undefined;
    if (!ziel) { f.push(`${wo} — einen früheren Schritt dieses Plans angeben`); continue; }
    if (s.skill !== 'fernzugriff' || s.aktion !== 'ausfuehren' || s.einordnung === 'loeschen') { f.push(`${wo} — nur für fernzugriff.ausfuehren ohne endgültiges Löschen`); continue; }
    const r = ziel.rueckweg; const vm = vmid(r?.parameter); const snap = String(r?.parameter?.name ?? '').trim();
    if (ziel.art !== 'aktion' || r?.skill !== 'proxmox' || r.aktion !== 'rollback_snapshot' || vm === undefined || !snap) { f.push(`${wo} — Schritt ${n} braucht als Rückweg proxmox.rollback_snapshot mit vmid (Zahl) und name`); continue; }
    if (ziel.beiFehler === 'weiter') f.push(`${wo} — Schritt ${n} darf nicht beiFehler „weiter“ haben, sonst ist sein Rückweg nicht sicher scharf`);
    const anlage = schritte.find(x => x.nr < n && x.skill === 'proxmox' && x.aktion === 'create_snapshot' && vmid(x.parameter) === vm && String(x.parameter?.name ?? '').trim() === snap && x.beiFehler !== 'weiter');
    if (!anlage) f.push(`${wo} — der Snapshot „${snap}“ von VM ${vm} muss vor Schritt ${n} in diesem Plan angelegt werden (create_snapshot, nicht beiFehler „weiter“)`);
    else if (schritte.some(x => x.nr > anlage.nr && x.nr <= s.nr && x.skill === 'proxmox' && /^(?:create|delete|rollback)_snapshot$/.test(x.aktion ?? '') && (vmid(x.parameter) === undefined || vmid(x.parameter) === vm))) f.push(`${wo} — zwischen Schritt ${anlage.nr} und ${s.nr} ändert ein weiterer Schritt die Snapshots von VM ${vm}`);
    const zugang = String(s.parameter?.name ?? '').trim(); const ist = zugangVm?.get(zugang.toLowerCase());
    if (ist !== vm) f.push(`${wo} — der Snapshot gehört zu VM ${vm}, Zugang „${zugang}“ ${ist === undefined ? 'ist laut CMDB keiner VM eindeutig zugeordnet' : `ist VM ${ist}`}`);
    if (s.beiFehler === 'weiter' && !schritte.some(x => x.nr > s.nr && x.beiFehler === 'rueckweg')) f.push(`${wo} — mit beiFehler „weiter“ muss danach ein Schritt mit beiFehler „rueckweg“ entscheiden`);
  }
  return f;
}

/** Zyklen über Abhängigkeiten (Paket-Schlüssel und vorhandene Changes). */
export function zyklus(kanten: Map<string, string[]>): string[] | undefined {
  const stand = new Map<string, 1 | 2>();
  const pfad: string[] = [];
  const besuche = (k: string): string[] | undefined => {
    if (stand.get(k) === 2) return undefined;
    if (stand.get(k) === 1) return [...pfad.slice(pfad.indexOf(k)), k];
    stand.set(k, 1); pfad.push(k);
    for (const n of kanten.get(k) ?? []) { const z = besuche(n); if (z) return z; }
    pfad.pop(); stand.set(k, 2);
    return undefined;
  };
  for (const k of kanten.keys()) { const z = besuche(k); if (z) return z; }
  return undefined;
}

/** Fingerabdruck über alles, was die Freigabe deckt (Reihenfolge der Objekt-Schlüssel egal). */
export function changeFingerabdruck(plan: ChangePlan, betroffeneIds: string[], abhaengigIds: string[]): string {
  const sortiert = (v: unknown): unknown => Array.isArray(v) ? v.map(sortiert) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, sortiert((v as Record<string, unknown>)[k])])) : v;
  const inhalt = { titel: plan.titel, typ: plan.typ, risiko: plan.risiko, zweck: plan.zweck ?? null, geplantAb: plan.geplantAb ?? null, betroffen: [...betroffeneIds].sort(), abhaengig: [...abhaengigIds].sort(), schritte: plan.schritte.map(({ einordnung: _e, ...s }) => s),
    // V3 Fix 1 (C-1) — nur wenn vorhanden (bestehende Fingerabdrücke bleiben gleich): die Freigabe des Abhängigen deckt genau diesen Vorgänger-Stand
    ...(plan.vorgaengerAbdruck && Object.keys(plan.vorgaengerAbdruck).length ? { vorgaenger: plan.vorgaengerAbdruck } : {}) };
  return createHash('sha256').update(JSON.stringify(sortiert(inhalt))).digest('hex');
}

const param = (p?: Record<string, unknown>) => (p && Object.keys(p).length ? ` (${Object.entries(p).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ')})` : '');
export function pruefText(p?: Pruefung): string {
  if (!p) return '—';
  switch (p.typ) {
    case 'http': return `HTTP ${p.ziel}${p.erwartet ? ` → ${p.erwartet}` : ''}${p.nichtEnthalten ? `, ohne „${p.nichtEnthalten}“` : ''}`;
    case 'port': return `Port ${p.ziel}:${p.port} offen`;
    case 'dns': return `DNS ${p.ziel}${p.erwartet ? ` → ${p.erwartet}` : ''}`;
    case 'ping': return `Ping ${p.ziel}`;
    case 'container_healthy': return `Container ${p.container} auf ${p.zugang} läuft/healthy`;
    case 'datei': return `Datei ${p.pfad} auf ${p.zugang}`;
    case 'befehl': return `Befehl auf ${p.zugang}: ${p.befehl}${p.erwartet ? ` → ${p.erwartet}` : ''}${p.nichtEnthalten ? `, ohne „${p.nichtEnthalten}“` : ''}${p.abbruch ? `, Abbruch bei „${p.abbruch}“` : ''}`;
    case 'skill': return `${p.skill}.${p.aktion}${param(p.parameter)}${p.erwartet ? ` → enthält „${p.erwartet}“` : ''}${p.nichtEnthalten ? ` → enthält nicht „${p.nichtEnthalten}“` : ''}${p.abbruch ? `, Abbruch bei „${p.abbruch}“` : ''}`;
  }
}
export function schrittText(s: ChangeSchritt): string {
  switch (s.art) {
    case 'aktion': return `${s.skill}.${s.aktion}${param(s.parameter)}`;
    case 'pruefung': return `Prüfung: ${pruefText(s.pruefung)}`;
    case 'warten': return `Warten${s.sekunden ? ` ${s.sekunden} s` : ''}${s.pruefung ? ` bis ${pruefText(s.pruefung)}` : ''}`;
    case 'owner': return `Owner: ${s.frage}`;
  }
}

/** Lesbare Pläne aus den Schritten (die Schritte bleiben die Quelle). */
export function plaeneAusSchritten(plan: ChangePlan): { umsetzung: string; rueckweg: string; test: string } {
  const umsetzung = plan.schritte.map(s => `${s.nr}. ${s.titel} — ${schrittText(s)}${s.einordnung && s.einordnung !== 'lesen' ? ` [${s.einordnung}]` : ''}${s.pruefung && s.art === 'aktion' ? `\n   Prüfung: ${pruefText(s.pruefung)}` : ''}${s.beiFehler !== 'anhalten' ? `\n   Bei Fehler: ${s.beiFehler}` : ''}`).join('\n');
  const rw = [...plan.schritte].reverse().filter(s => s.rueckweg).map(s => `- zu Schritt ${s.nr} (${s.titel}): ${s.rueckweg!.keiner ? `kein Rückweg — ${s.rueckweg!.keiner}` : s.rueckweg!.durch !== undefined ? `durch den Rückweg zu Schritt ${s.rueckweg!.durch}` : `${s.rueckweg!.skill}.${s.rueckweg!.aktion}${param(s.rueckweg!.parameter)}`}`);
  const test = plan.schritte.filter(s => s.pruefung).map(s => `- Schritt ${s.nr}: ${pruefText(s.pruefung)}`);
  return { umsetzung, rueckweg: rw.length ? `In umgekehrter Reihenfolge der erledigten Schritte:\n${rw.join('\n')}` : 'Keine ändernden Schritte.', test: test.join('\n') || '—' };
}

/** Kurzfassung für die Freigabe-Frage an den Owner. */
export function freigabeText(c: { id: string; titel: string; risiko: string; typ: string; ausfallMinuten?: number; geplantAb?: string; schritte: ChangeSchritt[]; auswirkung?: Auswirkung; hinweise: string[]; fingerabdruck: string }): string {
  const aend = c.schritte.filter(s => s.einordnung === 'aendern' || s.einordnung === 'loeschen' || s.art === 'owner');
  const z = [
    `**${c.titel}** (${c.id.slice(0, 8)}) — ${c.typ}, Risiko ${c.risiko}, Ausfall ${c.ausfallMinuten ?? '?'} min${c.geplantAb ? `, ab ${c.geplantAb.slice(0, 16).replace('T', ' ')} UTC` : ''}`,
    `${c.schritte.length} Schritte, davon ${aend.length} mit Wirkung:`,
    ...aend.slice(0, 8).map(s => `  ${s.nr}. ${s.titel}`), ...(aend.length > 8 ? [`  … ${aend.length - 8} weitere`] : []),
  ];
  if (c.auswirkung) z.push(`Betroffen: ${c.auswirkung.assets.slice(0, 6).join(', ')}${c.auswirkung.services.length ? `; Services: ${c.auswirkung.services.map(s => `${s.name} (${s.kritikalitaet})`).slice(0, 5).join(', ')}` : ''}`);
  if (c.hinweise.length) z.push(`Hinweise: ${c.hinweise.slice(0, 3).join('; ')}`);
  z.push(`Freigabe gilt genau für Plan ${c.fingerabdruck.slice(0, 12)} — jede Änderung braucht eine neue Freigabe.`);
  return z.join('\n');
}

export interface Auswirkung { assets: string[]; abhaengige: string[]; services: Array<{ name: string; kritikalitaet: string }>; kritisch: boolean; offeneIncidents: string[]; ueberschneidungen: string[] }
