import type { SkillMetadata, SkillContext, SkillResult, ProxmoxConfig } from '@alfred/types';
import { readFileSync } from 'node:fs';
import { Skill } from '../skill.js';
import { randomBytes } from 'node:crypto';
import { evalLinks, serverSeiten, WIN11_SEITE, WIN_ISO_URL, VIRTIO_URL, CLOUDBASE_URL, VIRTIO_ARCHIV, buildAusUrl, neuesteVirtio, isoDateiname, ISO_DATEI, ISO_VOLUME, SPRACHE, istWinVariante, WIN_VARIANTEN, waehleAbbild, virtioOrdner, VIRTIO_TREIBER, autounattend, sysprepUnattend, setupSkript, CLOUDBASE_CONF, CLOUDBASE_UNATTEND_CONF, windowsBauKonfig, knotenJson, zufallsKennwort, windowsBenutzerDaten, WIN_EINRICHTUNG_NACHHOLEN, win11ProIso, lizenzHinweis, bewerteMedienpruefung, medienAusBeschreibung, varianteAusBeschreibung, medienPruefSkript, lizenzSkript, bewerteLizenz, MEDIEN_DATEI, MEDIEN_ABGEHOLT, MEDIEN_MARKE, SETUP_STATUS_DATEI, BOOT_TASTEN, type MedienErgebnis, type WimAbbild, type WinVariante } from './windows-fabrik.js';
import { tlsFetch } from './social/tls-fetch.js'; // v1385 — Zertifikatsprüfung request-lokal statt prozessweit
import { getrennteNetze, alleNetzeGetrennt, sicherungsJobPruefung, SICHERUNGSJOB_ID, type SicherungsJobVorhanden, vlanBridgePlan, sicherungsAusnahme, ALFRED_BRIDGE_KOMMENTAR, type NetzIface, DISTROS, istDistro, neuesterStand, imageAngabe, summenUrl, distroAusImage, pruefeDownload, vorlagenKonfig, cloudInitBenutzerDaten, snippetDatei, IMPORT_VOLUME, VM_NAME, type Distro, type ImageAngabe } from './proxmox-fabrik.js';
import { vorlageAus, mitProbeMarken, nachfolgerin, ueberzaehlige, verknuepfteVorlagen, freieVorlagenVmid, probeVmName, probeWinErgebnis, PROBE_VM_TEXT, PROBE_VMID, PROBE_CLOUD_INIT, PROBE_WIN_BEFEHL, type VmVorlage } from './vorlagen-pflege.js';
import { RESTORE_TEST_TEXT, restoreTestName, probeHindernis, probeSpeicher, probeRam, probeUmbau, probeStartbar, probeBeleg, plattenGb, type ProbeKandidat, type ZielSpeicher } from './sicherungs-probe.js';

/** I5 — was die Vorlagen-Fabrik vom Server braucht (SSH auf den Knoten, Fernzugang, CMDB); verdrahtet in alfred.ts */
export interface VmFabrikDeps {
  /** neuer ed25519-Host-Schlüssel für eine VM (OpenSSH-Format) */
  hostSchluessel(): Promise<{ privat: string; oeffentlich: string }>;
  /** öffentlicher Schlüssel, mit dem Alfred sich anmeldet */
  alfredSchluessel(): Promise<string>;
  /** Hindernisse vor dem Anlegen (Name als Fernzugang vergeben, IP antwortet schon …) — leer = frei */
  vorpruefung(v: { name: string; ip: string }): Promise<string[]>;
  /** Snippet am Knoten schreiben (über dessen Fernzugang, Rechte 600) bzw. entfernen */
  snippetSchreiben(node: string, pfad: string, inhalt: string): Promise<void>;
  snippetEntfernen(node: string, pfad: string): Promise<void>;
  /** Fernzugang mit dem bekannten Host-Schlüssel + CMDB-Eintrag anlegen und warten, bis SSH und Cloud-Init fertig sind */
  anmelden(v: { name: string; ip: string; node: string; vmid: number; hostSchluessel: string; vorlage: number; zeitlimitMs: number; system?: 'linux' | 'windows'; nachholen?: () => Promise<string> }): Promise<{ ok: boolean; meldung: string }>;
  /** Fernzugang entfernen, CMDB-Eintrag stilllegen; nurVmid: eine andere VM trägt den Namen noch → nur den Eintrag dieser VMID stilllegen */
  abmelden(v: { name: string; node: string; vmid: number; nurVmid?: boolean }): Promise<string>;
  /** Abgebrochene Bereitstellung fortsetzen: Fernzugang (mit dem Host-Schlüssel der VM) besteht schon — nur auf SSH/Cloud-Init warten */
  fortsetzen?(v: { name: string; ip: string; node: string; vmid: number; zeitlimitMs: number }): Promise<{ ok: boolean; meldung: string }>;
  /** I8a — festes Skript der Windows-Fabrik am Knoten (Auswahl über den Namen, nie Modelltext), Eingabe JSON über stdin; liefert stdout */
  knotenSkript?(node: string, art: 'win-inspektion' | 'win-antwort', eingabe: string, timeoutMs: number): Promise<string>;
  /** I8a — Kennwort einer neuen Windows-VM im Tresor ablegen; liefert den Namen des Eintrags */
  kennwortSichern?(vmName: string, wert: string, konto?: string): Promise<string>;
  /** v1745 — öffentlicher SSH-Schlüssel des Owners (Tresor owner-ssh-oeffentlich), für den eigenen Zugang */
  ownerSchluessel?(): Promise<string | undefined>;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface VmEntry {
  vmid: number;
  node: string;
  type: 'qemu' | 'lxc';
  name?: string;
  status?: string;
  maxmem?: number;
  mem?: number;
  maxdisk?: number;
  disk?: number;
  cpus?: number;
  cpu?: number;
  uptime?: number;
  netin?: number;
  netout?: number;
  /** v2021 — Zustand unter Proxmox-Hochverfügbarkeit (fehlt, wenn nicht verwaltet) */
  hastate?: string;
  /** v2046 — 1 bei Vorlagen */
  template?: number;
}

/**
 * v1537 (Owner 21.10. „A+B+C“) — VM über ihren Namen statt über die Nummer. Realfall 21.10.: Der Denk-Durchlauf schlug
 * `vm_status` mit `{"vm":"git-server"}` vor, der Skill kannte nur `vmid` → „Missing required vmid“ bei jedem Klick.
 * Genau gleichnamig (ohne Groß/Klein) gewinnt, sonst — nur bei lesenden Aktionen — ein eindeutiger Teiltreffer; mehrdeutig oder unbekannt → klare Meldung.
 */
/** v2011 — bei QEMU-VMs ist der RAM-Wert von Proxmox die Zuteilung des Hosts, nicht die Belegung im Gast (Realfall: docker-host 98,7 % / im Gast 22 %) */
export const RAM_HOST_SICHT = 'Hinweis RAM (qemu): Host-Sicht, der Dateicache des Gasts zählt mit. Kein Beleg für Speichermangel — die echte Belegung steht nur im Gast (free, Bestandsaufnahme).';

/** I8d — Zusatzplatten für provision_windows_vm: extra_disks [GB, …] oder (älter) extra_disk_size; höchstens 6, je 1–4096 GB, verschieden */
export function zusatzPlatten(input: Record<string, unknown>): number[] {
  const roh = Array.isArray(input.extra_disks) ? input.extra_disks : typeof input.extra_disk_size === 'number' && input.extra_disk_size > 0 ? [input.extra_disk_size] : [];
  const l = roh.map(x => Math.floor(Number(x)));
  if (Array.isArray(input.extra_disks) && typeof input.extra_disk_size === 'number' && input.extra_disk_size > 0) throw new Error('extra_disks oder extra_disk_size, nicht beides');
  if (l.length > 6 || l.some(x => !Number.isFinite(x) || x < 1 || x > 4096)) throw new Error('extra_disks: höchstens 6 Platten, je 1–4096 GB');
  if (new Set(l).size !== l.length) throw new Error('extra_disks: Größen müssen verschieden sein (Windows ordnet die rohen Platten über die Größe zu)');
  return l;
}

/** I8e — Zusatzplatten für provision_vm (Linux): nur extra_disks, gleiche Regeln wie Windows (scsi1…scsiN, höchstens 6, 1–4096 GB, verschieden) */
export function linuxZusatzPlatten(input: Record<string, unknown>): number[] {
  if (input.extra_disks === undefined) return [];
  if (!Array.isArray(input.extra_disks)) throw new Error('extra_disks: Liste von Größen in GB, z. B. [160, 80, 64, 128]');
  return zusatzPlatten({ extra_disks: input.extra_disks });
}

/** I8e — Größe eines Proxmox-Laufwerks in GB aus „…,size=160G“ (K/M/T umgerechnet), sonst undefined */
function laufwerkGb(wert: unknown): number | undefined {
  const m = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT])(?:,|$)/.exec(String(wert ?? ''));
  if (!m) return undefined;
  const f: Record<string, number> = { K: 1 / 1048576, M: 1 / 1024, G: 1, T: 1024 };
  return Number(m[1]) * f[m[2]!]!;
}

export function vmNameAufloesen(entries: { vmid: number; name?: string; node: string }[], name: string, opts: { nurGenau?: boolean } = {}): { vmid: number } | { fehler: string } {
  const n = name.trim().toLowerCase();
  if (!n) return { fehler: 'Leerer VM-Name' };
  const genau = entries.filter(e => (e.name ?? '').toLowerCase() === n);
  if (genau.length === 1) return { vmid: genau[0]!.vmid };
  // v1538 — verändernde Aktionen (stoppen, zurückspielen, migrieren …) nur bei genau gleichem Namen: ein Teiltreffer darf nie das Ziel bestimmen
  if (opts.nurGenau && genau.length === 0) return { fehler: `Keine VM heißt genau „${name}“ — für diese Aktion die vmid oder den vollständigen Namen angeben.` };
  const kandidaten = genau.length > 1 ? genau : entries.filter(e => (e.name ?? '').toLowerCase().includes(n));
  if (kandidaten.length === 1) return { vmid: kandidaten[0]!.vmid };
  if (kandidaten.length === 0) return { fehler: `Keine VM mit Namen „${name}“ gefunden. Mit "list_vms" die vorhandenen VMs ansehen.` };
  return { fehler: `Name „${name}“ ist mehrdeutig: ${kandidaten.slice(0, 6).map(e => `${e.vmid} ${e.name ?? '-'} (${e.node})`).join(', ')} — vmid angeben.` };
}

/** Aktionen, deren `vmid` eine vorhandene VM meint (bei clone_vm/create_lxc ist `name` der Name der NEUEN Maschine). */
/** v1538 — nur lesende VM-Aktionen dürfen einen eindeutigen Teiltreffer im Namen verwenden. */
/** v1860 — PVE begrenzt input-data von agent/exec auf 65 536 Zeichen; darüber geht die Eingabe als Dateiteile in den Gast */
export const GAST_EINGABE_MAX = 60_000;
const GAST_TEIL_BYTES = 45_000;
/** Sicherheitsprüfung (R35): ISO-Metadaten nur einzeilig und begrenzt in die VM-Beschreibung (dort steht auch das Prüfergebnis) */
/** Ruling R41 — Fehlertext aus dem Gast lesbar und ohne Ergebnis-Marken (eingeschleuste MEDIEN_SIGNIERT/MEDIENPRUEFUNG entschärft) */
export const gastGrund = (t: string): string => t.replace(/#< CLIXML/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/MEDIEN(PRUEFUNG|_SIGNIERT|_NICHT_BELEGT)/gi, 'Medien-Marke').trim().slice(0, 240) || '(keine Ausgabe)';
const einzeilig = (t: string): string => t.replace(/\s+/g, ' ').replace(/MEDIENPRUEFUNG/gi, 'Medienpruefung').slice(0, 80);
/** Owner-Regel: VM 100 und 137 bekommen keinen Fernzugang — auch keine lesende Gast-Ausführung */
const MEDIEN_GESPERRT: ReadonlySet<number> = new Set([100, 137]);
const VM_LESE_AKTIONEN = new Set(['vm_status', 'list_snapshots', 'wait_ready', 'backups_vm', 'agent_status', 'check_offline_isolation', 'check_windows_media', 'windows_lizenz']);
/** I5 — Vorlagen-Fabrik */
/** I8e Paket 2 — Watchdog-Gerät der VM (SBD ist einziger Besitzer im Gast); Proxmox-Wert fest, nur dieses Modell mit Aktion reset */
const WATCHDOG_MODELL = 'i6300esb';
const WATCHDOG_WERT = `model=${WATCHDOG_MODELL},action=reset`;

const FABRIK_AKTIONEN = ['list_vorlagen', 'probe_vorlage', 'probe_sicherung', 'vorlagen_aufraeumen', 'list_cloud_images', 'download_image', 'delete_image', 'create_template', 'provision_vm', 'delete_vm', 'delete_backup', 'list_backup_jobs', 'create_backup_job', 'delete_backup_job', 'restore_backup', 'isolate_vm', 'list_windows_images', 'download_iso', 'build_windows_template', 'windows_build_log', 'finish_windows_template', 'delete_iso', 'provision_windows_vm', 'create_vlan_bridge', 'delete_vlan_bridge', 'backup_job_exclude', 'set_vm_resources', 'set_vm_watchdog', 'provision_windows_offline', 'check_offline_isolation', 'attach_iso', 'detach_iso', 'check_windows_media', 'windows_lizenz', 'windows_aktivieren'] as const;
/** Owner 22.10. („die alten Sicherungen kann man löschen“): nur echte vzdump-Sicherungsdateien */
const SICHERUNG_VOLUME = /^[a-zA-Z][\w-]{0,40}:backup\/vzdump-(qemu|lxc)-\d{1,9}-\d{4}_\d{2}_\d{2}-\d{2}_\d{2}_\d{2}\.(vma|tar)(\.(zst|gz|lzo))?$/;
/** v1771 — PBS-Sicherung einer VM (Realfall 07.11. Change 6f8f54d1: Wiederherstellungstest von VM 100 aus pbs-pve2); nur zum Wiederherstellen */
const PBS_VM_SICHERUNG = /^[a-zA-Z][\w-]{0,40}:backup\/vm\/\d{1,9}\/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** v2077 — Wiederherstellungsprobe: höchstens 200 MiB/s, damit der Node daneben normal arbeitet */
const PROBE_KIB_S = 200 * 1024;
/** Spec I5: Anlegen und Entfernen laufen nur als Schritte freigegebener Changes (Freigabe, Rückweg, Protokoll) — nie direkt aus dem Chat */
const NUR_IM_CHANGE = new Set<string>(['probe_vorlage', 'probe_sicherung', 'vorlagen_aufraeumen', 'download_image', 'delete_image', 'create_template', 'provision_vm', 'delete_vm', 'delete_backup', 'create_backup_job', 'delete_backup_job', 'restore_backup', 'isolate_vm', 'download_iso', 'build_windows_template', 'finish_windows_template', 'delete_iso', 'provision_windows_vm', 'create_vlan_bridge', 'delete_vlan_bridge', 'backup_job_exclude', 'set_vm_resources', 'set_vm_watchdog', 'provision_windows_offline', 'attach_iso', 'detach_iso']);
/** v1626 — Wartezeit auf den Gast-Agent nach der Bereitstellung (Paketinstallation beim ersten Start braucht etwas) */
const AGENT_WARTEN_MS = 180_000;
const AGENT_ABSTAND_MS = 10_000;
/** Ruling R40 — Warten auf Alfreds Host-Schlüssel im Windows-Gast (Gast-Agent), bevor SSH den ersten Kontakt macht */
export const WIN_SCHLUESSEL_WARTEN_MS = 1_500_000;
export const WIN_SCHLUESSEL_ABSTAND_MS = 15_000;
const VM_ZIEL_AKTIONEN = new Set(['check_windows_media', 'windows_lizenz', 'windows_aktivieren', 'agent_status', 'backups_vm', 'vm_status', 'list_snapshots', 'start_vm', 'shutdown_vm', 'reboot_vm', 'suspend_vm', 'resume_vm', 'stop_vm', 'create_snapshot', 'backup_vm', 'migrate_vm', 'delete_snapshot', 'rollback_snapshot', 'wait_ready']);

type Action =
  // read
  | 'cluster_status'
  | 'list_nodes'
  | 'node_stats'
  | 'list_vms'
  | 'vm_status'
  | 'list_snapshots'
  | 'list_storage'
  | 'backups_vm'
  | 'list_tasks'
  | 'task_status'
  // write
  | 'start_vm'
  | 'shutdown_vm'
  | 'reboot_vm'
  | 'suspend_vm'
  | 'resume_vm'
  | 'create_snapshot'
  | 'backup_vm'
  | 'migrate_vm'
  // admin
  | 'stop_vm'
  | 'delete_snapshot'
  | 'rollback_snapshot'
  // infra
  | 'list_templates'
  | 'create_lxc'
  | 'clone_vm'
  | 'list_networks'
  | 'wait_ready'
  | 'agent_status'
  | 'api_raw'
  | typeof FABRIK_AKTIONEN[number];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function bytes(n: number | undefined): string {
  if (n == null) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}

function pct(v: number | undefined): string {
  if (v == null) return '-';
  return `${(v * 100).toFixed(1)}%`;
}

function uptimeStr(seconds: number | undefined): string {
  if (!seconds) return '-';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// ProxmoxSkill
// ---------------------------------------------------------------------------

export class ProxmoxSkill extends Skill {
  readonly metadata: SkillMetadata = {
    name: 'proxmox',
    category: 'infrastructure',
    description:
      'Manage Proxmox VE virtual machines, containers, and cluster. ' +
      '"clone_vm" klont VM aus Template mit Cloud-Init (hostname, template=VMID, ip, gateway). Mit runtime=docker/node/python wird nach Erstellung automatisch SSH abgewartet und die Runtime + qemu-guest-agent installiert. ' +
      '"create_lxc" erstellt LXC Container. ' +
      '"list_vms" zeigt VMs, "start_vm"/"shutdown_vm" steuert sie, "cluster_status" für Health, "create_snapshot" für Backups. ' +
      'Vorlagen-Fabrik (I5, nur als Schritte freigegebener Changes): "list_cloud_images" (distro → datierter Stand, url, checksum, filename) → "download_image" (node, storage mit Inhalt import, url, checksum, checksum_algorithm, filename) → "create_template" (node, storage, image=Volume, new_vmid, hostname=Name) → "provision_vm" (template, hostname, node, storage, ip CIDR, gateway; Benutzer alfred, Host-Schlüssel von Alfred, Fernzugang + CMDB automatisch). Rückwege: delete_image (volid), delete_vm (vmid + vm_name zur Bestätigung, force_stop). ' +
      'Rettungskopie (nur Change): "restore_backup" (node, volid der vzdump-Sicherung, new_vmid frei, storage, hostname) stellt als NEUE VM wieder her, ohne Start, mit neuen MACs — danach sofort "isolate_vm" (vmid, vm_name) trennt alle Netzwerkkarten, Autostart aus; Rückweg delete_vm. ' +
      'Windows-Vorlagen (I8a, nur als Schritte freigegebener Changes außer den Lese-Aktionen): "list_windows_images" (sprache, z. B. en-us) → aktuellste Server-Testversion und Windows 11 Enterprise (url, build, filename), VirtIO-ISO, Cloudbase-Init-MSI → "download_iso" (node, storage mit Inhalt iso — nicht backupshare, der ist fast voll —, url, filename) → "build_windows_template" (node, storage für die Platten, iso=Volume des Windows-ISO, virtio_iso=Volume, variante server-standard-core|server-standard-desktop|server-datacenter-core|server-datacenter-desktop|win11 (Enterprise-Testversion, Standard)|win11-pro (Windows 11 Pro: kein Testversions-Download — das Mehrfach-Edition-ISO Win11_<Version>_<Sprache>_x64.iso liegt schon im ISO-Speicher, Sprache aus dem Namen oder sprache angeben; Installation mit Microsofts KMS-Client-Schlüssel, Pro bleibt unaktiviert — Aktivierung braucht eine eigene Lizenz KMS/MAK/Retail), cloudbase_url aus list_windows_images, new_vmid, hostname) startet die unbeaufsichtigte Installation; die VM schaltet sich nach sysprep selbst aus (Warten bis vm_status „stopped“, 45–150 min — OpenSSH aus Windows Update braucht oft lange; bei Zeitüberschreitung "windows_build_log" (vmid) liest das Einrichtungsprotokoll über den Gast-Agenten) → "finish_windows_template" (vmid, vm_name) entfernt CDs und Antwort-ISO und macht die Vorlage; Rückweg delete_vm. Medienprüfung (Ruling R35) vor sysprep im Gast: Secure Boot aktiv, Kernsystemdateien Microsoft-signiert, VirtIO-Treiber signiert, Cloudbase-Init-MSI von Cloudbase Solutions signiert; vm_status holt das Ergebnis ab und hält es in der VM-Beschreibung fest, erst dann läuft sysprep; finish_windows_template macht nur mit bestandener Prüfung eine Vorlage (Zeile MEDIEN_SIGNIERT …), bei Fehlschlag bleibt die VM an. "check_windows_media" (vmid oder vm; lesend, auch außerhalb von Changes) prüft dasselbe auf jeder laufenden Windows-VM über den Gast-Agenten (Cloudbase-Init als installiertes Programm) → MEDIEN_SIGNIERT bzw. MEDIEN_NICHT_BELEGT. Lizenz (Ruling R44): Windows-Testversionen aktivieren sich nur online — ohne Aktivierung fährt ein Klon nach Ablauf der Frist stündlich herunter. "windows_lizenz" (vmid; lesend, auch außerhalb von Changes) → WINDOWS_LIZENZIERT … gültig bis … bzw. WINDOWS_NICHT_LIZENZIERT; "windows_aktivieren" (vmid; Change-Schritt nach provision_windows_vm, Rückweg keiner — Aktivierung ist nicht umkehrbar und harmlos) aktiviert online; dafür im Change VORHER eine TEMP-Firewall-Policy der neuen VM ins Internet (External) TCP 443 und 80 anlegen, 60 s warten, danach ausschalten (wie das SSMS-Webfenster) — Prüfung windows_lizenz erwartet „WINDOWS_LIZENZIERT“. "delete_iso" (volid) entfernt ein ISO. "provision_windows_vm" (template = Windows-Vorlage, hostname höchstens 15 Zeichen, node, storage, ip CIDR, gateway, nameserver, memory, cores, disk_size; zeitlimitS 2400; Rückweg delete_vm mit force_stop) — Konto alfred mit Alfreds Schlüssel, Host-Schlüssel von Alfred, Kennwort im Tresor (win-<name>-admin), Fernzugang (Windows, Leseliste) + CMDB; extra_disk_size = zweite Platte (scsi1); extra_disks = mehrere Zusatzplatten [GB, …] als scsi1…scsiN (verschiedene Größen; einrichten mit windows_cluster platten_einrichten). ' +
      'WIEDERHERSTELLUNGSPROBE (v2077, nur Change): "probe_sicherung" (vmid, vm_name) stellt die neueste Sicherung als Wegwerf-Kopie ohne Netz wieder her, startet sie, lässt den Gast antworten und löscht sie; ein Schritt genügt. Regelmäßig über die Standard-Vorlage „restore_test“. ' +
      'VORLAGENPFLEGE (v2046): "list_vorlagen" (lesend: alle VM-Vorlagen mit Stand, Alter, Probe). Eine Vorlage neu bauen läuft über die Standard-Vorlage „vorlage_neu_bauen“; nur dort als Schritte: "probe_vorlage" (vmid, vm_name, ersetzt = VMID der alten) startet eine Probe-VM ohne Netz und löscht sie wieder, "vorlagen_aufraeumen" (vmid, vm_name) entfernt überholte eigene Vorlagen, die letzte Vorgängerin bleibt. provision_* nimmt statt einer ersetzten Vorlage von selbst die erprobte neue; vorlage_genau: true erzwingt die genannte. ' +
      'NETZLOS (v1810, Offline-Root-CA): "provision_windows_offline" (template, hostname, node, storage, memory, cores, disk_size, extra_disks, new_vmid; KEINE ip/gateway/bridge; zeitlimitS 3000; Rückweg delete_vm mit force_stop) — entfernt net0 der Vorlage vor dem ersten Start, Autostart aus, Kennwort im Tresor, kein Fernzugang; Nachweis Rechnername über den Gastagenten. "check_offline_isolation" (vmid, vm_name; lesend) — Ergebnis „ROOT_ISOLATED“ nur ohne Netzwerkkarte und ohne Autostart, dazu Agent, Wechselmedien und erfassende Sicherungsjobs. ' +
      'v1865 (nur in Changes): "attach_iso" (vmid, volid = ISO im Speicher des Knotens der VM, laufwerk ide2|ide3) legt das ISO als CD ein — fehlt das Laufwerk an einer laufenden VM, wirksam erst nach "reboot_vm" (Ergebnis sagt es); Rückweg "detach_iso" (vmid, laufwerk) entfernt nur ein CD-Laufwerk. ' +
    'I8c (nur in Changes): "set_vm_resources" (vmid, memory MiB, cores) — alte Werte im Ergebnis (Rückweg), bei laufender VM wirksam nach "reboot_vm". "set_vm_watchdog" (vmid, model i6300esb oder null = entfernen) — Watchdog-Gerät i6300esb mit Aktion reset für SBD-Fencing, alter Wert im Ergebnis (Rückweg: gleicher Aufruf mit vorher), wirksam erst nach "stop_vm"/"start_vm" (neues QEMU-Gerät, reboot_vm genügt nicht); "provision_vm" setzt es mit watchdog i6300esb schon vor dem ersten Start. "create_vlan_bridge" (node, vlan, ueber = nicht VLAN-fähige Bridge wie vmbr0, bridge optional) legt eine Bridge mit Port <ueber>.<vlan> an und lädt das Netz neu — nur wenn auf dem Knoten nichts anderes aussteht; ist ueber VLAN-fähig, VM stattdessen mit vlan_tag anbinden; Rückweg "delete_vlan_bridge" (node, bridge; nur Alfreds Bridges ohne VMs). "backup_job_exclude" (job_id alfred-…, add_vmids / remove_vmids) ändert die Ausnahmeliste eines Jobs „alle VMs“; Rückweg mit vertauschten Listen. ' +
      'Sicherungsjobs: "list_backup_jobs" (lesen); "create_backup_job" (nur Change: job_id alfred-…, vmids, storage, schedule z. B. „sat 03:00“, keep_last, optional bwlimit KiB/s) mit Rückweg "delete_backup_job" (job_id).',
    riskLevel: 'write',
    version: '1.0.0',
    timeoutMs: 600_000, // 10 min — clone + SSH wait + runtime install can take 5+ min
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'cluster_status',
            'list_nodes',
            'node_stats',
            'list_vms',
            'vm_status',
            'list_snapshots',
            'list_storage',
            'backups_vm',
            'list_tasks',
            'task_status',
            'start_vm',
            'shutdown_vm',
            'reboot_vm',
            'suspend_vm',
            'resume_vm',
            'create_snapshot',
            'backup_vm',
            'migrate_vm',
            'stop_vm',
            'delete_snapshot',
            'rollback_snapshot',
            'list_templates',
            'create_lxc',
            'clone_vm',
            'list_networks',
            'wait_ready',
            'agent_status',
            ...FABRIK_AKTIONEN,
          ],
          description: 'The Proxmox action to perform',
        },
        vmid: {
          type: 'number',
          description: 'Virtual machine / container ID',
        },
        vm: {
          type: 'string',
          description: 'VM-/Container-Name statt vmid (wird über die VM-Liste aufgelöst)',
        },
        node: {
          type: 'string',
          description: 'Proxmox node name (optional — resolved automatically when omitted)',
        },
        type: {
          type: 'string',
          enum: ['qemu', 'lxc'],
          description: 'VM type filter for list_vms (default: both)',
        },
        name: {
          type: 'string',
          description: 'Snapshot name (for create/delete/rollback_snapshot)',
        },
        description: {
          type: 'string',
          description: 'Snapshot description (optional)',
        },
        target: {
          type: 'string',
          description: 'Target node for migration',
        },
        storage: {
          type: 'string',
          description: 'Storage target for backup_vm',
        },
        upid: {
          type: 'string',
          description: 'Task UPID for task_status',
        },
        // Infra
        template: {
          type: 'string',
          description: 'Template-Name oder VMID für clone_vm, oder OS-Template für create_lxc (z.B. ubuntu-22.04)',
        },
        hostname: {
          type: 'string',
          description: 'Hostname für neue VM/LXC',
        },
        memory: {
          type: 'number',
          description: 'RAM in MB (default: 2048)',
        },
        cores: {
          type: 'number',
          description: 'CPU Cores (default: 2)',
        },
        disk_size: {
          type: 'number',
          description: 'Disk-Größe in GB (default: 8)',
        },
        ip: {
          type: 'string',
          description: 'Statische IP mit CIDR (z.B. 192.168.1.95/24)',
        },
        gateway: {
          type: 'string',
          description: 'Gateway-IP',
        },
        bridge: {
          type: 'string',
          description: 'Netzwerk-Bridge (z.B. vmbr0, vmbr1)',
        },
        vlan_tag: {
          type: 'number',
          description: 'VLAN-Tag',
        },
        ssh_public_key: {
          type: 'string',
          description: 'SSH Public Key für Cloud-Init (default: aus infra.sshKeyPath)',
        },
        new_vmid: {
          type: 'number',
          description: 'VMID für neue VM (auto wenn nicht angegeben)',
        },
        runtime: {
          type: 'string',
          enum: ['docker', 'node', 'python'],
          description: 'Nach VM-Erstellung: Runtime installieren (docker, node, python). Installiert auch qemu-guest-agent. Wartet automatisch auf SSH.',
        },
        // I5 — Vorlagen-Fabrik
        distro: { type: 'string', enum: Object.keys(DISTROS), description: `list_cloud_images: ${Object.keys(DISTROS).join(', ')} (leer = alle)` },
        url: { type: 'string', description: 'download_image: Image-URL des Herausgebers mit datiertem Stand (aus list_cloud_images)' },
        checksum: { type: 'string', description: 'download_image: Prüfsumme des Herausgebers (aus list_cloud_images)' },
        checksum_algorithm: { type: 'string', enum: ['sha256', 'sha512'], description: 'download_image: sha512 (Debian), sonst sha256 — aus list_cloud_images übernehmen' },
        filename: { type: 'string', description: 'download_image: Dateiname im import-Speicher (…qcow2, aus list_cloud_images); download_iso: Dateiname …iso aus list_windows_images' },
        // I8a — Windows-Vorlagen
        sprache: { type: 'string', description: 'list_windows_images: Sprache des ISO, z. B. en-us (Standard) oder de-de; build_windows_template mit win11-pro: Sprache des Mehrfach-Edition-ISO, wenn der Name sie nicht eindeutig nennt' },
        variante: { type: 'string', enum: WIN_VARIANTEN, description: 'build_windows_template: Edition und Ausprägung' },
        iso: { type: 'string', description: 'build_windows_template: Volume des Windows-ISO (speicher:iso/…iso)' },
        virtio_iso: { type: 'string', description: 'build_windows_template: Volume des VirtIO-ISO' },
        cloudbase_url: { type: 'string', description: 'build_windows_template: Cloudbase-Init-MSI aus list_windows_images' },
        owner_konto: { type: 'string', description: 'provision_vm/provision_windows_vm: eigenes Konto des Owners (Standard madh, leer = keins). Linux: nur Schlüssel-Anmeldung mit dem Tresor-Schlüssel owner-ssh-oeffentlich, sudo. Windows: Administrator, Kennwort im Tresor win-<name>-<konto>' },
        rdp: { type: 'boolean', description: 'provision_windows_vm: Remotedesktop einschalten (nur auf Wunsch des Owners; mit NLA)' },
        image: { type: 'string', description: 'create_template: Volume des Images, z. B. backupshare:import/ubuntu-24.04-20261017.qcow2' },
        ersetzt: { type: 'number', description: 'probe_vorlage: VMID der Vorlage, die die neue ersetzt (gleiche Distribution bzw. Ausprägung und Sprache)' },
        vorlage_genau: { type: 'boolean', description: 'provision_vm/provision_windows_*: genau die angegebene Vorlage verwenden, auch wenn eine neuere sie ersetzt' },
        volid: { type: 'string', description: 'delete_image: Volume im import-Speicher; attach_iso: ISO-Volume (z. B. local:iso/x.iso)' },
        laufwerk: { type: 'string', description: 'attach_iso/detach_iso: ide2 (Standard) oder ide3' },
        nameserver: { type: 'string', description: 'provision_vm: DNS-Server (IP, mehrere mit Leerzeichen)' },
        vm_name: { type: 'string', description: 'delete_vm: Name der VM zur Bestätigung (muss zur vmid passen)' },
        force_stop: { type: 'boolean', description: 'delete_vm: laufende VM vorher hart stoppen (nur für Rückwege frisch angelegter VMs)' },
        job_id: { type: 'string', description: 'create_/delete_backup_job: Job-ID, immer alfred-… (z. B. alfred-uebergang)' },
        vmids: { type: 'array', items: { type: 'number' }, description: 'create_backup_job: zu sichernde VMIDs' },
        add_vmids: { type: 'array', items: { type: 'number' }, description: 'backup_job_exclude: VMIDs, die der Job (alle VMs) künftig auslässt' },
        remove_vmids: { type: 'array', items: { type: 'number' }, description: 'backup_job_exclude: VMIDs, die wieder gesichert werden (Rückweg)' },
        vlan: { type: 'number', description: 'create_vlan_bridge: VLAN-ID' },
        ueber: { type: 'string', description: 'create_vlan_bridge: nicht VLAN-fähige Bridge/Netzkarte des Knotens, über die das VLAN läuft (z. B. vmbr0)' },
        extra_disk_size: { type: 'number', description: 'provision_windows_vm: zweite Platte in GB (scsi1, gleicher Speicher wie storage), z. B. Sicherungsplatte' },
        watchdog: { type: 'string', description: "provision_vm: 'i6300esb' legt vor dem ersten Start einen Watchdog (model=i6300esb,action=reset) an die VM (SBD-Fencing)" },
        model: { type: 'string', description: "set_vm_watchdog: 'i6300esb' setzt den Watchdog (Aktion reset), null entfernt ihn" },
        extra_disks: { type: 'array', items: { type: 'number' }, description: 'provision_windows_vm/provision_vm: Zusatzplatten in GB als scsi1…scsiN (gleicher Speicher wie storage), z. B. [50, 20, 15, 30] für SQL D/L/T/B; Größen verschieden (Zuordnung in Windows über die Größe)' },
        schedule: { type: 'string', description: 'create_backup_job: Proxmox-Kalender, z. B. „sat 03:00“ oder „*-*-* 02:30“' },
        keep_last: { type: 'number', description: 'create_backup_job: so viele Sicherungen je VM behalten (1–30)' },
        bwlimit: { type: 'number', description: 'create_backup_job: Bandbreitengrenze in KiB/s (optional, schont den Zielspeicher)' },
        docker_bridge_ip: {
          type: 'string',
          description: 'Docker Bridge IP (z.B. 192.168.248.1/24). Setzt daemon.json bip. Nur bei runtime=docker.',
        },
      },
      required: ['action'],
    },
  };

  private readonly config: ProxmoxConfig;
  private vmCache: { entries: VmEntry[]; ts: number } | null = null;
  private static readonly VM_CACHE_TTL = 30_000; // 30 seconds
  private sshKeyPath?: string;
  private sshUser?: string;
  private postProvisionFn?: (host: string, user: string, runtime: string, isRhel: boolean, opts?: { dockerBridgeIp?: string }) => Promise<string[]>;

  constructor(config: ProxmoxConfig) {
    super();
    this.config = config;
  }

  /** Set SSH key path for Cloud-Init auto-injection on clone_vm/create_lxc. */
  setSshKeyPath(path: string): void { this.sshKeyPath = path; }
  /** v1537 — VM-Aktionen brauchen eine VM-Nummer oder einen Namen (vm / vm_name / name), sonst ist der Vorschlag unvollständig. */
  pruefeEingabe(input: Record<string, unknown>): string | undefined {
    const action = input.action as string | undefined;
    if (action === 'delete_vm') {
      const vmid = typeof input.vmid === 'number' ? input.vmid : typeof input.vmid === 'string' && /^\d+$/.test(input.vmid.trim()) ? Number(input.vmid) : NaN;
      if (!Number.isInteger(vmid) || vmid < 1) return 'delete_vm braucht die vmid (Zahl)'; // Schutz ist vm_name; ab 1, damit Verweise {{schrittN.vmid}} die Planprüfung bestehen
      if (typeof input.vm_name !== 'string' || !input.vm_name.trim()) return 'delete_vm braucht vm_name zur Bestätigung';
      return undefined;
    }
    // v1639 — Realfall 2bb39131: Proxmox erlaubt Snapshot-Namen nur bis 40 Zeichen (Buchstabe zuerst, dann Buchstaben/Ziffern/_/-)
    if (['create_snapshot', 'delete_snapshot', 'rollback_snapshot'].includes(String(action)) && typeof input.name === 'string' && !/^\{\{/.test(input.name) && !/^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(input.name)) return `${String(action)}: Snapshot-Name „${input.name.slice(0, 60)}“ ungültig — höchstens 40 Zeichen, mit einem Buchstaben beginnend, nur Buchstaben, Ziffern, _ und -`;
    if (action === 'download_image') return pruefeDownload(input) ?? (typeof input.storage === 'string' && input.storage ? undefined : 'download_image braucht storage (mit Inhalt import)');
    if (action === 'create_template') {
      if (typeof input.image !== 'string' || !IMPORT_VOLUME.test(input.image)) return 'create_template: image muss ein import-Volume sein (storage:import/datei.qcow2)';
      if (typeof input.hostname !== 'string' || !VM_NAME.test(input.hostname)) return 'create_template: hostname (Name der Vorlage) aus Kleinbuchstaben, Ziffern, -';
      if (typeof input.storage !== 'string' || !input.storage) return 'create_template braucht storage (Ziel der Platte)';
      return undefined;
    }
    if (action === 'provision_vm') {
      if (typeof input.hostname !== 'string' || !VM_NAME.test(input.hostname)) return 'provision_vm: hostname aus Kleinbuchstaben, Ziffern, -';
      if (typeof input.ip !== 'string' || !/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(input.ip)) return 'provision_vm: ip als CIDR (z. B. 192.168.1.140/24) — feste Adresse, damit Alfred den Host sicher erreicht';
      if (typeof input.gateway !== 'string' || !/^(\d{1,3}\.){3}\d{1,3}$/.test(input.gateway)) return 'provision_vm braucht gateway';
      if (input.template === undefined || !/^\d+$/.test(String(input.template))) return 'provision_vm: template als VMID';
      try { linuxZusatzPlatten(input); } catch (err) { return (err as Error).message; }
      if (input.watchdog !== undefined && input.watchdog !== WATCHDOG_MODELL) return `provision_vm: watchdog nur '${WATCHDOG_MODELL}' (Aktion reset)`;
      return undefined;
    }
    if (action === 'probe_sicherung') {
      if (!Number.isInteger(Number(input.vmid)) || Number(input.vmid) < 100) return 'probe_sicherung braucht die vmid der gesicherten VM';
      if (typeof input.vm_name !== 'string' || !input.vm_name.trim()) return 'probe_sicherung braucht vm_name zur Bestätigung';
      if (input.volid !== undefined && !PBS_VM_SICHERUNG.test(String(input.volid)) && !/:backup\/vzdump-qemu-/.test(String(input.volid))) return 'probe_sicherung: volid einer VM-Sicherung';
      return undefined;
    }
    if (action === 'probe_vorlage' || action === 'vorlagen_aufraeumen') {
      if (!Number.isInteger(Number(input.vmid)) || Number(input.vmid) < 1) return `${action} braucht die vmid der neuen Vorlage`;
      if (typeof input.vm_name !== 'string' || !input.vm_name.trim()) return `${action} braucht vm_name zur Bestätigung`;
      return undefined;
    }
    if (action === 'delete_image' && (typeof input.volid !== 'string' || !IMPORT_VOLUME.test(input.volid))) return 'delete_image: volid eines import-Volumes';
    if (!action || !VM_ZIEL_AKTIONEN.has(action)) return undefined;
    if (typeof input.vmid === 'number' || (typeof input.vmid === 'string' && input.vmid.trim())) return undefined;
    if ([input.vm, input.vm_name, input.vmname].some(x => typeof x === 'string' && x.trim())) return undefined; // v1538 — `name` ist bei Snapshots der Snapshot-Name
    return `${action} braucht vmid oder vm (Name)`;
  }

  /** I5 — Vorlagen-Fabrik: Server-Anteile (Knoten-SSH, Fernzugang, CMDB) */
  private fabrik?: VmFabrikDeps;
  setVmFabrik(deps: VmFabrikDeps): void { this.fabrik = deps; }

  /** Set default SSH user for post-provision. */
  setSshUser(user: string): void { this.sshUser = user; }

  /** Set callback for post-provision runtime installation (SSH wait + install). */
  setPostProvisionCallback(fn: (host: string, user: string, runtime: string, isRhel: boolean, opts?: { dockerBridgeIp?: string }) => Promise<string[]>): void {
    this.postProvisionFn = fn;
  }

  // -----------------------------------------------------------------------
  // execute — main dispatch
  // -----------------------------------------------------------------------

  async execute(
    input: Record<string, unknown>,
    _context: SkillContext,
  ): Promise<SkillResult> {
    const action = input.action as Action | undefined;
    if (!action) {
      return { success: false, error: 'Missing required field "action"' };
    }
    if (NUR_IM_CHANGE.has(action) && _context?.ausChange !== true) {
      return { success: false, error: `${action} läuft nur als Schritt eines freigegebenen Changes — mit infrastruktur changes_planen planen und die Freigabe anfragen` };
    }

    try {
      // v1537 — vmid als Text („105“) oder VM über den Namen (vm / vm_name bzw. nicht-numerische vmid); v1538 verändernd nur genau
      if (VM_ZIEL_AKTIONEN.has(action)) {
        if (typeof input.vmid === 'string' && /^\d+$/.test(input.vmid.trim())) input = { ...input, vmid: Number(input.vmid.trim()) };
        if (typeof input.vmid !== 'number') {
          const name = [input.vm, input.vm_name, input.vmname, typeof input.vmid === 'string' ? input.vmid : undefined].find(x => typeof x === 'string' && x.trim()) as string | undefined; // v1538 ohne `name` (Snapshot-Name)
          if (name) {
            const r = vmNameAufloesen(await this.getAllVms(), name, { nurGenau: !VM_LESE_AKTIONEN.has(action) });
            if ('fehler' in r) return { success: false, error: r.fehler };
            input = { ...input, vmid: r.vmid };
          }
        }
      }
      switch (action) {
        // read
        case 'cluster_status':
          return await this.clusterStatus();
        case 'list_nodes':
          return await this.listNodes();
        case 'node_stats':
          return await this.nodeStats(input.node as string | undefined);
        case 'list_vms':
          return await this.listVms(
            input.node as string | undefined,
            input.type as 'qemu' | 'lxc' | undefined,
          );
        case 'vm_status':
          return await this.vmStatus(
            input.vmid as number | undefined,
            input.node as string | undefined,
          );
        case 'list_snapshots':
          return await this.listSnapshots(
            input.vmid as number | undefined,
            input.node as string | undefined,
          );
        case 'list_storage':
          return await this.listStorage(input.node as string | undefined);
        case 'backups_vm':
          return await this.backupsVm(input.vmid as number | undefined);
        case 'list_tasks':
          return await this.listTasks(input.node as string | undefined);
        case 'task_status':
          return await this.taskStatus(input.upid as string | undefined);

        // write
        case 'start_vm':
          return await this.vmPowerAction('start', input);
        case 'shutdown_vm':
          return await this.vmPowerAction('shutdown', input);
        case 'reboot_vm':
          return await this.vmPowerAction('reboot', input);
        case 'suspend_vm':
          return await this.vmPowerAction('suspend', input);
        case 'resume_vm':
          return await this.vmPowerAction('resume', input);
        case 'stop_vm':
          return await this.vmPowerAction('stop', input);
        case 'create_snapshot':
          return await this.createSnapshot(input);
        case 'backup_vm':
          return await this.backupVm(input);
        case 'migrate_vm':
          return await this.migrateVm(input);
        case 'delete_snapshot':
          return await this.deleteSnapshot(input);
        case 'rollback_snapshot':
          return await this.rollbackSnapshot(input);

        // ── INFRA ─────────────────────────────────────────────
        case 'list_templates':
          return await this.listTemplates(input);
        case 'create_lxc':
          return await this.createLxc(input);
        case 'clone_vm':
          return await this.cloneVm(input);
        case 'list_networks':
          return await this.listNetworksAction(input);
        case 'wait_ready':
          return await this.waitReady(input);
        case 'agent_status':
          return await this.agentStatus(input.vmid as number | undefined, input.node as string | undefined);

        // ── I5 VORLAGEN-FABRIK ────────────────────────────────
        case 'list_vorlagen':
          return await this.listVorlagen();
        case 'probe_sicherung':
          return await this.probeSicherung(input);
        case 'probe_vorlage':
          return await this.probeVorlage(input);
        case 'vorlagen_aufraeumen':
          return await this.vorlagenAufraeumen(input);
        case 'list_cloud_images':
          return await this.listCloudImages(input);
        case 'download_image':
          return await this.downloadImage(input);
        case 'delete_image':
          return await this.deleteImage(input);
        case 'delete_backup':
          return await this.deleteBackup(input);
        case 'list_backup_jobs':
          return await this.listBackupJobs();
        case 'restore_backup':
          return await this.restoreBackup(input);
        case 'isolate_vm':
          return await this.isolateVm(input);
        case 'create_backup_job':
          return await this.createBackupJob(input);
        case 'delete_backup_job':
          return await this.deleteBackupJob(input);
        case 'create_template':
          return await this.createTemplate(input);
        case 'provision_vm':
          return await this.provisionVm(input);
        case 'delete_vm':
          return await this.deleteVm(input);
        case 'list_windows_images':
          return await this.listWindowsImages(input);
        case 'download_iso':
          return await this.downloadIso(input);
        case 'delete_iso':
          return await this.deleteIso(input);
        case 'build_windows_template':
          return await this.buildWindowsTemplate(input);
        case 'windows_build_log':
          return await this.windowsBuildLog(input);
        case 'finish_windows_template':
          return await this.finishWindowsTemplate(input);
        case 'check_windows_media':
          return await this.windowsMedienPruefen(input);
        case 'windows_lizenz':
          return await this.windowsLizenz(input, false);
        case 'windows_aktivieren':
          return await this.windowsLizenz(input, true);
        case 'provision_windows_vm':
          return await this.provisionWindowsVm(input);
        case 'provision_windows_offline':
          return await this.provisionWindowsOffline(input);
        case 'check_offline_isolation':
          return await this.offlineIsolationPruefen(input);
        case 'create_vlan_bridge':
          return await this.vlanBridgeAnlegen(input);
        case 'delete_vlan_bridge':
          return await this.vlanBridgeEntfernen(input);
        case 'backup_job_exclude':
          return await this.sicherungAusnehmen(input);
        case 'set_vm_resources':
          return await this.vmRessourcen(input);
        case 'set_vm_watchdog':
          return await this.vmWatchdog(input);
        case 'attach_iso':
          return await this.isoEinlegen(input);
        case 'detach_iso':
          return await this.isoAuswerfen(input);

        case 'api_raw': {
          const rawPath = input.path as string;
          if (!rawPath) return { success: false, error: 'path erforderlich' };
          const data = await this.get(rawPath);
          return { success: true, data };
        }

        default:
          return { success: false, error: `Unknown action "${action as string}"` };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        error: `Proxmox API error: ${msg}. Check baseUrl and connectivity.`,
      };
    }
  }

  // -----------------------------------------------------------------------
  // HTTP helpers
  // -----------------------------------------------------------------------

  private async api<T = unknown>(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url = `${this.config.baseUrl}/api2/json${path}`;
    const headers: Record<string, string> = {
      Authorization: `PVEAPIToken=${this.config.tokenId}=${this.config.tokenSecret}`,
    };

    const fetchOpts: RequestInit = { method, headers };

    if (body && method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(body);
    }

    const skipTls = this.config.verifyTls === false;

    const res = await tlsFetch(url, fetchOpts, skipTls);

    if (!res.ok) {
      let detail = '';
      try {
        const errBody = await res.text();
        detail = errBody.slice(0, 500);
      } catch { /* ignore */ }
      throw new Error(`HTTP ${res.status} ${res.statusText} — ${detail}`);
    }

    const json = (await res.json()) as { data: T };
    return json.data;
  }

  private async get<T = unknown>(path: string): Promise<T> {
    return this.api<T>('GET', path);
  }

  private async post<T = unknown>(path: string, body?: Record<string, unknown>): Promise<T> {
    return this.api<T>('POST', path, body);
  }

  private async del<T = unknown>(path: string): Promise<T> {
    return this.api<T>('DELETE', path);
  }

  // -----------------------------------------------------------------------
  // VM resolution (with 30-second cache)
  // -----------------------------------------------------------------------

  private async resolveVm(
    vmid: number,
    explicitNode?: string,
  ): Promise<{ node: string; type: 'qemu' | 'lxc'; name?: string }> {
    if (explicitNode) {
      // We still need the type — try qemu first, then lxc
      try {
        const s = await this.get<{ name?: string }>(`/nodes/${explicitNode}/qemu/${vmid}/status/current`);
        return { node: explicitNode, type: 'qemu', name: s?.name };
      } catch {
        try {
          const s = await this.get<{ name?: string }>(`/nodes/${explicitNode}/lxc/${vmid}/status/current`);
          return { node: explicitNode, type: 'lxc', name: s?.name };
        } catch {
          throw new Error(`VM ${vmid} not found on node "${explicitNode}"`);
        }
      }
    }

    const entries = await this.getAllVms();
    const match = entries.find((e) => e.vmid === vmid);
    if (!match) {
      throw new Error(
        `VM ${vmid} not found on any node. Use "list_vms" to see available VMs.`,
      );
    }
    return { node: match.node, type: match.type, name: match.name };
  }

  private async getAllVms(): Promise<VmEntry[]> {
    const now = Date.now();
    if (this.vmCache && now - this.vmCache.ts < ProxmoxSkill.VM_CACHE_TTL) {
      return this.vmCache.entries;
    }

    const nodes = await this.get<{ node: string }[]>('/nodes');
    const entries: VmEntry[] = [];

    for (const n of nodes) {
      const [qemuList, lxcList] = await Promise.all([
        this.get<VmEntry[]>(`/nodes/${n.node}/qemu`).catch(() => [] as VmEntry[]),
        this.get<VmEntry[]>(`/nodes/${n.node}/lxc`).catch(() => [] as VmEntry[]),
      ]);
      for (const vm of qemuList) entries.push({ ...vm, node: n.node, type: 'qemu' });
      for (const ct of lxcList) entries.push({ ...ct, node: n.node, type: 'lxc' });
    }

    // v2021 — HA-Zustand gibt es nur in der Cluster-Sicht; ohne sie fehlt nur dieses Feld
    // v2022 — sie kennt auch die VMs eines Knotens, der gerade nicht antwortet: sonst fehlten sie hier still
    const cluster = await this.get<Array<Partial<VmEntry>>>('/cluster/resources?type=vm').catch(() => []);
    if (Array.isArray(cluster)) for (const h of cluster) {
      if (!Number.isInteger(h.vmid) || (h.type !== 'qemu' && h.type !== 'lxc')) continue;
      const e = entries.find(x => x.vmid === h.vmid);
      if (!e) entries.push({ vmid: h.vmid!, node: String(h.node ?? ''), type: h.type, ...(h.name ? { name: h.name } : {}), ...(h.status ? { status: h.status } : {}), ...(h.hastate ? { hastate: h.hastate } : {}), ...(h.template ? { template: h.template } : {}) });
      else if (h.hastate) e.hastate = h.hastate;
    }

    this.vmCache = { entries, ts: now };
    return entries;
  }

  // -----------------------------------------------------------------------
  // READ actions
  // -----------------------------------------------------------------------

  private async clusterStatus(): Promise<SkillResult> {
    const data = await this.get<Record<string, unknown>[]>('/cluster/status');

    const lines = ['## Cluster Status', ''];
    const clusterInfo = data.find((e) => e.type === 'cluster') as Record<string, unknown> | undefined;
    if (clusterInfo) {
      lines.push(`**Cluster:** ${clusterInfo.name}`);
      lines.push(`**Quorum:** ${clusterInfo.quorate ? 'Yes' : 'No'}`);
      lines.push(`**Nodes:** ${clusterInfo.nodes ?? '-'}`);
      lines.push(`**Version:** ${clusterInfo.version ?? '-'}`);
      lines.push('');
    }

    const nodes = data.filter((e) => e.type === 'node');
    if (nodes.length) {
      lines.push('| Node | Online | Level | ID |');
      lines.push('|------|--------|-------|----|');
      for (const n of nodes) {
        lines.push(
          `| ${n.name} | ${n.online ? 'Yes' : '**No**'} | ${n.level ?? '-'} | ${n.nodeid ?? '-'} |`,
        );
      }
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async listNodes(): Promise<SkillResult> {
    const data = await this.get<Record<string, unknown>[]>('/nodes');

    const lines = ['## Nodes', '', '| Node | Status | CPU | RAM Used / Total | Uptime |'];
    lines.push('|------|--------|-----|------------------|--------|');

    for (const n of data) {
      const cpuVal = typeof n.cpu === 'number' ? pct(n.cpu) : '-';
      const memUsed = bytes(n.mem as number | undefined);
      const memTotal = bytes(n.maxmem as number | undefined);
      lines.push(
        `| ${n.node} | ${n.status} | ${cpuVal} | ${memUsed} / ${memTotal} | ${uptimeStr(n.uptime as number | undefined)} |`,
      );
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async nodeStats(node?: string): Promise<SkillResult> {
    const target = node ?? this.config.defaultNode;
    if (!target) {
      return { success: false, error: 'Missing "node" parameter and no defaultNode configured' };
    }

    const data = await this.get<Record<string, unknown>>(`/nodes/${target}/status`);

    const cpu = data.cpu as Record<string, unknown> | undefined;
    const mem = data.memory as Record<string, unknown> | undefined;
    const rootfs = data.rootfs as Record<string, unknown> | undefined;
    const swap = data.swap as Record<string, unknown> | undefined;

    const lines = [
      `## Node: ${target}`,
      '',
      `**Uptime:** ${uptimeStr(data.uptime as number | undefined)}`,
      `**Kernel:** ${(data.kversion as string) ?? '-'}`,
      `**PVE Version:** ${(data.pveversion as string) ?? '-'}`,
      '',
    ];

    if (cpu) {
      lines.push(`**CPU:** ${cpu.model ?? '-'} (${cpu.cpus ?? '-'} cores)`);
      lines.push(`**CPU Usage:** ${pct(cpu.cpu as number | undefined)}`);
      lines.push(`**Load:** ${Array.isArray(data.loadavg) ? (data.loadavg as number[]).join(', ') : '-'}`);
    }

    if (mem) {
      lines.push(`**RAM:** ${bytes(mem.used as number | undefined)} / ${bytes(mem.total as number | undefined)} (${pct((mem.used as number) / (mem.total as number))})`);
    }

    if (swap) {
      lines.push(`**Swap:** ${bytes(swap.used as number | undefined)} / ${bytes(swap.total as number | undefined)}`);
    }

    if (rootfs) {
      lines.push(`**Root FS:** ${bytes(rootfs.used as number | undefined)} / ${bytes(rootfs.total as number | undefined)}`);
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async listVms(
    node?: string,
    typeFilter?: 'qemu' | 'lxc',
  ): Promise<SkillResult> {
    let entries: VmEntry[];

    if (node) {
      entries = [];
      if (!typeFilter || typeFilter === 'qemu') {
        const qemu = await this.get<VmEntry[]>(`/nodes/${node}/qemu`).catch(() => []);
        for (const vm of qemu) entries.push({ ...vm, node, type: 'qemu' });
      }
      if (!typeFilter || typeFilter === 'lxc') {
        const lxc = await this.get<VmEntry[]>(`/nodes/${node}/lxc`).catch(() => []);
        for (const ct of lxc) entries.push({ ...ct, node, type: 'lxc' });
      }
    } else {
      entries = await this.getAllVms();
      if (typeFilter) {
        entries = entries.filter((e) => e.type === typeFilter);
      }
    }

    entries.sort((a, b) => a.vmid - b.vmid);

    const lines = [
      '## Virtual Machines & Containers',
      '',
      `| VMID | Name | Type | Node | Status | CPU | RAM Host View / Max | Uptime |`,
      '|------|------|------|------|--------|-----|----------------|--------|',
    ];

    for (const vm of entries) {
      lines.push(
        `| ${vm.vmid} | ${vm.name ?? '-'} | ${vm.type} | ${vm.node} | ${vm.status ?? '-'} | ${pct(vm.cpu)} | ${bytes(vm.mem)} / ${bytes(vm.maxmem)} | ${uptimeStr(vm.uptime)} |`,
      );
    }

    if (entries.length === 0) {
      lines.push('| - | No VMs found | - | - | - | - | - | - |');
    } else if (entries.some((e) => e.type === 'qemu')) {
      lines.push('', RAM_HOST_SICHT);
    }

    return { success: true, data: entries, display: lines.join('\n') };
  }

  /**
   * v1626 — Realfall 24.10.: docker-dev-01 lief ohne Gast-Agent (Installation beim ersten Start ohne Netz gescheitert), niemand merkte es.
   * Antwortet der Agent? Dann mit den IPv4-Adressen der Gast-Schnittstellen (ohne Loopback) — sonst Fehlschlag, damit eine Prüfung anhält.
   */
  private async agentStatus(vmid?: number, node?: string): Promise<SkillResult> {
    if (vmid == null) return { success: false, error: 'Missing required "vmid" parameter' };
    const resolved = await this.resolveVm(vmid, node);
    if (resolved.type !== 'qemu') return { success: false, error: `VM ${vmid} ist ein Container (${resolved.type}) — Gast-Agent gibt es nur bei qemu-VMs` };
    let netz: { result?: Array<{ name?: string; 'ip-addresses'?: Array<{ 'ip-address'?: string; 'ip-address-type'?: string }> }> };
    try {
      netz = await this.get(`/nodes/${resolved.node}/qemu/${vmid}/agent/network-get-interfaces`);
    } catch (err) {
      return { success: false, error: `Gast-Agent auf VM ${vmid} (${resolved.node}) antwortet nicht: ${(err as Error).message.slice(0, 200)} — qemu-guest-agent im Gast installieren und starten, in Proxmox agent=1` };
    }
    const ipv4 = (netz.result ?? []).filter(i => i.name !== 'lo').flatMap(i => (i['ip-addresses'] ?? []).filter(a => a['ip-address-type'] === 'ipv4' && a['ip-address'] && !a['ip-address'].startsWith('127.')).map(a => ({ schnittstelle: i.name ?? '?', ip: a['ip-address']! })));
    // v1766 (Realfall 06.11. Change 6f7b0b99): Warteschritte erwarten oft den VM-Namen — er steht deshalb in der Antwort
    const wer = resolved.name ? `VM ${vmid} ${resolved.name}` : `VM ${vmid}`;
    return { success: true, data: { vmid, name: resolved.name, node: resolved.node, agent: true, ipv4 }, display: `Gast-Agent auf ${wer} (${resolved.node}) antwortet — IPv4: ${ipv4.length ? ipv4.map(a => `${a.ip} (${a.schnittstelle})`).join(', ') : 'keine'}` };
  }

  private async vmStatus(
    vmid?: number,
    node?: string,
  ): Promise<SkillResult> {
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }

    const resolved = await this.resolveVm(vmid, node);
    const data = await this.get<Record<string, unknown>>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/status/current`,
    );

    // v2023 — „running“ sagt nichts über ein laufendes Herunterfahren: HA-Zustand (request_stop) und aktive Aufgabe der VM dazu
    if (data.status === 'running') {
      const ha = (data.ha as { managed?: number; state?: string } | undefined) ?? {};
      const aktiv = await this.get<Array<{ type?: string; id?: string; endtime?: number }>>(`/nodes/${resolved.node}/tasks?source=active&vmid=${vmid}`).catch(() => []);
      data.faehrt_herunter = (!!ha.managed && /^(?:request_stop|stopped)$/.test(ha.state ?? ''))
        || (Array.isArray(aktiv) && aktiv.some(t => !t.endtime && String(t.id ?? vmid) === String(vmid) && /^(?:qm|vz)(?:shutdown|stop)$|^hastop$/.test(t.type ?? '')));
    }

    const lines = [
      `## VM ${vmid} (${resolved.type}) on ${resolved.node}`,
      '',
      `**Name:** ${(data.name as string) ?? '-'}`,
      `**Status:** ${data.status}`,
      ...(data.faehrt_herunter ? ['**Achtung:** fährt gerade herunter'] : []),
      `**CPU:** ${pct(data.cpu as number | undefined)} (${data.cpus ?? '-'} cores)`,
      `**RAM:** ${bytes(data.mem as number | undefined)} / ${bytes(data.maxmem as number | undefined)}`,
      ...(resolved.type === 'qemu' ? [RAM_HOST_SICHT] : []),
      `**Disk:** ${bytes(data.disk as number | undefined)} / ${bytes(data.maxdisk as number | undefined)}`,
      `**Uptime:** ${uptimeStr(data.uptime as number | undefined)}`,
      `**PID:** ${data.pid ?? '-'}`,
      `**Net In / Out:** ${bytes(data.netin as number | undefined)} / ${bytes(data.netout as number | undefined)}`,
    ];

    if (data.lock) {
      lines.push(`**Lock:** ${data.lock}`);
    }

    // Ruling R35 (I8e L6): der Warteschritt nach build_windows_template fragt vm_status ab — er holt das Ergebnis der Medienprüfung
    // der Bau-VM ab, solange sie läuft (danach ist sie aus und nur noch die Beschreibung lesbar)
    if (resolved.type === 'qemu' && data.status === 'running') {
      const m = await this.medienAbholen(resolved.node, vmid, String(data.name ?? resolved.name ?? vmid)).catch(() => undefined);
      if (m) { lines.push(`**Medienprüfung (R35):** ${m.zeile}`); data.medienpruefung = m.zeile; }
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async listSnapshots(
    vmid?: number,
    node?: string,
  ): Promise<SkillResult> {
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }

    const resolved = await this.resolveVm(vmid, node);
    const data = await this.get<Record<string, unknown>[]>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/snapshot`,
    );

    const lines = [
      `## Snapshots for VM ${vmid}`,
      '',
      '| Name | Description | Date | Parent |',
      '|------|-------------|------|--------|',
    ];

    for (const snap of data) {
      const date = snap.snaptime
        ? new Date((snap.snaptime as number) * 1000).toISOString()
        : '-';
      lines.push(
        `| ${snap.name} | ${(snap.description as string) ?? '-'} | ${date} | ${(snap.parent as string) ?? '-'} |`,
      );
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async listStorage(node?: string): Promise<SkillResult> {
    const target = node ?? this.config.defaultNode;
    const path = target ? `/nodes/${target}/storage` : '/storage';
    const data = await this.get<Record<string, unknown>[]>(path);

    const lines = [
      `## Storage${target ? ` (Node: ${target})` : ''}`,
      '',
      '| Storage | Type | Content | Used / Total | Status |',
      '|---------|------|---------|--------------|--------|',
    ];

    for (const s of data) {
      const used = bytes(s.used as number | undefined);
      const total = bytes(s.total as number | undefined);
      lines.push(
        `| ${s.storage} | ${s.type} | ${s.content ?? '-'} | ${used} / ${total} | ${s.active ? 'active' : s.enabled ? 'enabled' : 'disabled'} |`,
      );
    }

    return { success: true, data, display: lines.join('\n') };
  }

  /**
   * v1543 (Owner 22.10. „F4“) — alle Sicherungen einer VM über alle Knoten und Speicher mit Inhalt „backup“ (lokal, NFS, PBS),
   * neueste zuerst; nicht erreichbare oder inaktive Backup-Speicher werden ausgewiesen (Realfall 21.10.: pbs-unas „No route to host“).
   */
  /**
   * I1 (Spec Infrastruktur-Vorhaben) — Sicherungen ALLER VMs/CTs in einem Durchgang (je Backup-Speicher einmal statt je VM):
   * vmid → neueste Sicherung, Anzahl, Speicher; dazu VMs ohne Sicherung und nicht erreichbare Speicher.
   */
  async alleBackupsDaten(): Promise<{ jeVm: Record<number, { name?: string; neueste?: string; anzahl: number; speicher: string[] }>; ohne: Array<{ vmid: number; name?: string }>; unerreichbar: Array<{ speicher: string; grund: string }>; speicher: string[] }> {
    const vms = await this.getAllVms();
    const jeVm: Record<number, { name?: string; neueste?: string; anzahl: number; speicher: string[] }> = {};
    for (const v of vms) jeVm[v.vmid] = { name: v.name, anzahl: 0, speicher: [] };
    const nodes = (await this.get<{ node: string; status?: string }[]>('/nodes')).filter(n => n.status !== 'offline');
    const gesehen = new Set<string>();
    const unerreichbar: Array<{ speicher: string; grund: string }> = [];
    const speicher: string[] = [];
    for (const n of nodes) {
      const liste = await this.get<Array<{ storage: string; content?: string; active?: number; enabled?: number; shared?: number }>>(`/nodes/${n.node}/storage`).catch(() => []);
      for (const st of liste) {
        if (!(st.content ?? '').split(',').includes('backup')) continue;
        const schluessel = st.shared ? st.storage : `${n.node}/${st.storage}`;
        if (gesehen.has(schluessel)) continue;
        gesehen.add(schluessel);
        speicher.push(schluessel);
        if (st.enabled === 0) { unerreichbar.push({ speicher: schluessel, grund: 'deaktiviert' }); continue; }
        if (!st.active) { unerreichbar.push({ speicher: schluessel, grund: 'nicht aktiv (nicht erreichbar)' }); continue; }
        try {
          const inhalt = await this.get<Array<{ vmid?: number; ctime?: number }>>(`/nodes/${n.node}/storage/${encodeURIComponent(st.storage)}/content?content=backup`);
          for (const b of inhalt) {
            const id = Number(b.vmid);
            if (!Number.isFinite(id)) continue;
            const e = (jeVm[id] ??= { anzahl: 0, speicher: [] });
            e.anzahl++;
            if (!e.speicher.includes(schluessel)) e.speicher.push(schluessel);
            const zeit = b.ctime ? new Date(b.ctime * 1000).toISOString() : undefined;
            if (zeit && (!e.neueste || zeit > e.neueste)) e.neueste = zeit;
          }
        } catch (err) { unerreichbar.push({ speicher: schluessel, grund: (err as Error).message.slice(0, 120) }); }
      }
    }
    const ohne = vms.filter(v => !jeVm[v.vmid]?.anzahl).map(v => ({ vmid: v.vmid, name: v.name }));
    return { jeVm, ohne, unerreichbar, speicher };
  }

  /**
   * v2076 — beantwortet der Sicherungsserver noch Anfragen? Jede HTTP-Antwort zählt, ohne Zugangsdaten. Zwei Versuche, damit ein einzelner
   * Aussetzer nicht zählt.
   */
  private async sicherungsserverAntwortet(host: string, port: number): Promise<boolean> {
    for (let i = 0; i < 2; i++) {
      if (i) await new Promise(r => setTimeout(r, 5_000));
      try { await tlsFetch(`https://${host}:${port}/`, { method: 'HEAD', signal: AbortSignal.timeout(15_000) }, true); return true; } catch { /* nächster Versuch */ }
    }
    return false;
  }

  /** v2076 — Logs beendeter Sicherungsläufe ändern sich nicht mehr */
  private readonly sicherungsLogs = new Map<string, string[]>();

  /**
   * v2076 — Rohdaten zu den Sicherungsläufen der letzten `stunden` für die Überwachung (core/infrastruktur/sicherungslauf.ts). Unvollständige
   * Stände eines abgebrochenen Laufs listet der Sicherungsserver mit Größe 1 — sie zählen nicht als Sicherung.
   */
  async sicherungsDaten(stunden = 30): Promise<{
    jobs: Array<Record<string, unknown>>; gaeste: Array<{ vmid: number; name?: string; node: string }>;
    tasks: Array<{ node: string; upid: string; start: number; ende?: number; status?: string; log: string[] }>;
    letzte: Record<string, Record<number, number>>; server: Record<string, { host: string; port: number; datastore?: string; fingerprint?: string }>; erreichbar: Record<string, boolean>; unlesbar: string[];
  }> {
    const jobs = (await this.get<Array<Record<string, unknown>>>('/cluster/backup')) ?? [];
    const ziele = new Set(jobs.filter(j => String(j.enabled ?? '1') !== '0').map(j => String(j.storage ?? '')).filter(Boolean));
    const server: Record<string, { host: string; port: number; datastore?: string; fingerprint?: string }> = {};
    for (const s of (await this.get<Array<{ storage: string; type?: string; server?: string; port?: number; datastore?: string; fingerprint?: string }>>('/storage')) ?? []) {
      if (ziele.has(s.storage) && s.type === 'pbs' && s.server) server[s.storage] = { host: s.server, port: Number(s.port ?? 8007), ...(s.datastore ? { datastore: s.datastore } : {}), ...(s.fingerprint ? { fingerprint: s.fingerprint } : {}) };
    }
    const nodes = (await this.get<Array<{ node: string; status?: string }>>('/nodes')) ?? [];
    const unlesbar = nodes.filter(n => n.status === 'offline').map(n => n.node);
    const gaeste: Array<{ vmid: number; name?: string; node: string }> = [];
    const tasks: Array<{ node: string; upid: string; start: number; ende?: number; status?: string; log: string[] }> = [];
    const letzte: Record<string, Record<number, number>> = {};
    const seit = Math.floor(Date.now() / 1000) - stunden * 3600;
    const gesehen = new Set<string>();
    for (const { node } of nodes.filter(n => n.status !== 'offline')) {
      try {
        const [vms, cts, liste] = await Promise.all([
          this.get<VmEntry[]>(`/nodes/${node}/qemu`), this.get<VmEntry[]>(`/nodes/${node}/lxc`),
          this.get<Array<{ upid: string; starttime: number; endtime?: number; status?: string }>>(`/nodes/${node}/tasks?typefilter=vzdump&source=all&since=${seit}&limit=200`),
        ]);
        for (const g of [...(vms ?? []), ...(cts ?? [])]) gaeste.push({ vmid: Number(g.vmid), ...(g.name ? { name: g.name } : {}), node });
        for (const t of liste ?? []) {
          gesehen.add(t.upid);
          let log = this.sicherungsLogs.get(t.upid);
          if (!log) {
            log = ((await this.get<Array<{ t?: string }>>(`/nodes/${node}/tasks/${encodeURIComponent(t.upid)}/log?start=0&limit=50000`)) ?? []).map(z => z.t ?? '');
            if (t.endtime) this.sicherungsLogs.set(t.upid, log);
          }
          tasks.push({ node, upid: t.upid, start: t.starttime, ...(t.endtime ? { ende: t.endtime } : {}), ...(t.status ? { status: t.status } : {}), log });
        }
      } catch { unlesbar.push(node); }
    }
    for (const k of [...this.sicherungsLogs.keys()]) if (!gesehen.has(k)) this.sicherungsLogs.delete(k);
    // Sicherungsspeicher der Jobs sind im Cluster gemeinsam: der erste Node, der ihn lesen kann, reicht
    for (const storage of ziele) {
      for (const { node } of nodes.filter(n => n.status !== 'offline')) {
        const inhalt = await this.get<Array<{ vmid?: number; ctime?: number; size?: number }>>(`/nodes/${node}/storage/${encodeURIComponent(storage)}/content?content=backup`).catch(() => undefined);
        if (!inhalt) continue;
        const je: Record<number, number> = {};
        for (const b of inhalt) {
          const id = Number(b.vmid);
          if (Number.isInteger(id) && b.ctime && Number(b.size ?? 0) > 1 && !(je[id]! >= b.ctime)) je[id] = b.ctime;
        }
        letzte[storage] = je;
        break;
      }
    }
    const erreichbar: Record<string, boolean> = {};
    for (const [storage, s] of Object.entries(server)) erreichbar[storage] = await this.sicherungsserverAntwortet(s.host, s.port);
    return { jobs, gaeste, tasks, letzte, server, erreichbar, unlesbar };
  }

  async backupsVmDaten(vmid: number): Promise<{ vmid: number; name?: string; backups: Array<{ speicher: string; volid: string; zeit: string; groesse?: number; format?: string; geprueft?: string }>; unerreichbar: Array<{ speicher: string; grund: string }>; speicher: string[] }> {
    const vm = (await this.getAllVms()).find(e => e.vmid === vmid);
    const nodes = (await this.get<{ node: string; status?: string }[]>('/nodes')).filter(n => n.status !== 'offline');
    const gesehen = new Set<string>();
    const backups: Array<{ speicher: string; volid: string; zeit: string; groesse?: number; format?: string; geprueft?: string }> = [];
    const unerreichbar: Array<{ speicher: string; grund: string }> = [];
    const speicher: string[] = [];
    for (const n of nodes) {
      const liste = await this.get<Array<{ storage: string; content?: string; active?: number; enabled?: number; shared?: number }>>(`/nodes/${n.node}/storage`).catch(() => []);
      for (const st of liste) {
        if (!(st.content ?? '').split(',').includes('backup')) continue;
        const schluessel = st.shared ? st.storage : `${n.node}/${st.storage}`;
        if (gesehen.has(schluessel)) continue;
        gesehen.add(schluessel);
        speicher.push(schluessel);
        if (st.enabled === 0) { unerreichbar.push({ speicher: schluessel, grund: 'deaktiviert' }); continue; }
        if (!st.active) { unerreichbar.push({ speicher: schluessel, grund: 'nicht aktiv (nicht erreichbar)' }); continue; }
        try {
          const inhalt = await this.get<Array<{ volid: string; ctime?: number; size?: number; format?: string; vmid?: number; verification?: { state?: string } }>>(`/nodes/${n.node}/storage/${encodeURIComponent(st.storage)}/content?content=backup&vmid=${vmid}`);
          for (const b of inhalt) {
            if (b.vmid !== undefined && Number(b.vmid) !== vmid) continue;
            backups.push({ speicher: schluessel, volid: b.volid, zeit: b.ctime ? new Date(b.ctime * 1000).toISOString() : '', groesse: b.size, format: b.format, geprueft: b.verification?.state });
          }
        } catch (err) {
          unerreichbar.push({ speicher: schluessel, grund: (err as Error).message.slice(0, 120) });
        }
      }
    }
    backups.sort((a, b) => b.zeit.localeCompare(a.zeit));
    return { vmid, name: vm?.name, backups, unerreichbar, speicher };
  }

  private async backupsVm(vmid?: number): Promise<SkillResult> {
    if (vmid == null) return { success: false, error: 'Missing required "vmid" parameter' };
    const d = await this.backupsVmDaten(vmid);
    const zeilen = [`## Sicherungen von VM ${vmid}${d.name ? ` (${d.name})` : ''}`, ''];
    if (!d.backups.length) zeilen.push(`⚠️ Keine Sicherung auf ${d.speicher.length} Backup-Speicher(n) gefunden.`);
    for (const b of d.backups.slice(0, 15)) {
      const tage = b.zeit ? Math.floor((Date.now() - Date.parse(b.zeit)) / 86_400_000) : undefined;
      zeilen.push(`- ${b.zeit.slice(0, 16).replace('T', ' ')} · ${b.speicher} · ${bytes(b.groesse)}${tage !== undefined ? ` · vor ${tage} Tagen` : ''}${b.geprueft ? ` · Prüfung: ${b.geprueft}` : ''}`);
    }
    if (d.unerreichbar.length) zeilen.push('', `Nicht geprüft: ${d.unerreichbar.map(u => `${u.speicher} (${u.grund})`).join(', ')}`);
    return { success: true, data: d, display: zeilen.join('\n') };
  }

  private async listTasks(node?: string): Promise<SkillResult> {
    const target = node ?? this.config.defaultNode;
    if (!target) {
      return { success: false, error: 'Missing "node" parameter and no defaultNode configured' };
    }

    const data = await this.get<Record<string, unknown>[]>(
      `/nodes/${target}/tasks?limit=20`,
    );

    const lines = [
      `## Recent Tasks (Node: ${target})`,
      '',
      '| UPID | Type | Status | Start | User |',
      '|------|------|--------|-------|------|',
    ];

    for (const t of data) {
      const start = t.starttime
        ? new Date((t.starttime as number) * 1000).toISOString()
        : '-';
      lines.push(
        `| \`${(t.upid as string)?.slice(-16) ?? '-'}\` | ${t.type ?? '-'} | ${t.status ?? 'running'} | ${start} | ${t.user ?? '-'} |`,
      );
    }

    return { success: true, data, display: lines.join('\n') };
  }

  private async taskStatus(upid?: string): Promise<SkillResult> {
    if (!upid) {
      return { success: false, error: 'Missing required "upid" parameter' };
    }

    // UPID format: UPID:{node}:{pid}:{pstart}:{starttime}:{type}:{id}:{user}:
    const nodePart = upid.split(':')[1];
    if (!nodePart) {
      return { success: false, error: 'Invalid UPID format — cannot extract node' };
    }

    const data = await this.get<Record<string, unknown>>(
      `/nodes/${nodePart}/tasks/${encodeURIComponent(upid)}/status`,
    );

    const lines = [
      '## Task Status',
      '',
      `**UPID:** \`${upid}\``,
      `**Status:** ${data.status}`,
      `**Type:** ${data.type ?? '-'}`,
      `**Exit Status:** ${data.exitstatus ?? 'running'}`,
      `**Node:** ${nodePart}`,
    ];

    return { success: true, data, display: lines.join('\n') };
  }

  // -----------------------------------------------------------------------
  // WRITE / ADMIN actions
  // -----------------------------------------------------------------------

  private async vmPowerAction(
    action: 'start' | 'shutdown' | 'reboot' | 'suspend' | 'resume' | 'stop',
    input: Record<string, unknown>,
  ): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }

    const resolved = await this.resolveVm(vmid, input.node as string | undefined);
    const upid = await this.post<string>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/status/${action}`,
    );

    return {
      success: true,
      data: { vmid, node: resolved.node, type: resolved.type, action, upid },
      display: [
        `**${action.charAt(0).toUpperCase() + action.slice(1)}** sent to VM ${vmid} (${resolved.type}) on **${resolved.node}**.`,
        '',
        `UPID: \`${upid}\``,
        '',
        'Use `task_status` with this UPID to check progress.',
      ].join('\n'),
    };
  }

  private async createSnapshot(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    const snapname = input.name as string | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }
    if (!snapname) {
      return { success: false, error: 'Missing required "name" parameter (snapshot name)' };
    }

    const resolved = await this.resolveVm(vmid, input.node as string | undefined);
    // v1784 — Realfall 10.11. (I8c D 12d82a15 Schritt 2): nach einem Neustart des Changes gab es den Snapshot aus dem ersten Lauf schon
    // („snapshot name already used“) — ein vorhandener Snapshot gleichen Namens ist der gewollte Sicherungspunkt; Zeitpunkt wird genannt
    const da = ((await this.get<Array<{ name: string; snaptime?: number }>>(`/nodes/${resolved.node}/${resolved.type}/${vmid}/snapshot`).catch(() => [])) ?? []).find(s => s.name === snapname);
    if (da) {
      const seit = da.snaptime ? new Date(da.snaptime * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'unbekannt';
      return { success: true, data: { vmid, node: resolved.node, type: resolved.type, snapname, vorhanden: true, snaptime: da.snaptime }, display: `Snapshot **"${snapname}"** für VM ${vmid} auf **${resolved.node}** ist schon vorhanden (angelegt ${seit}) — nichts zu tun.` };
    }
    const body: Record<string, unknown> = { snapname };
    if (input.description) body.description = input.description;

    const upid = await this.post<string>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/snapshot`,
      body,
    );

    return {
      success: true,
      data: { vmid, node: resolved.node, type: resolved.type, snapname, upid },
      display: [
        `Snapshot **"${snapname}"** creation started for VM ${vmid} on **${resolved.node}**.`,
        '',
        `UPID: \`${upid}\``,
      ].join('\n'),
    };
  }

  private async backupVm(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }

    const resolved = await this.resolveVm(vmid, input.node as string | undefined);
    const body: Record<string, unknown> = {
      vmid,
      mode: 'snapshot',
    };
    if (input.storage) body.storage = input.storage;

    const upid = await this.post<string>(
      `/nodes/${resolved.node}/vzdump`,
      body,
    );

    return {
      success: true,
      data: { vmid, node: resolved.node, storage: input.storage ?? 'default', upid },
      display: [
        `Backup (snapshot mode) started for VM ${vmid} on **${resolved.node}**.`,
        input.storage ? `Storage: **${input.storage}**` : '',
        '',
        `UPID: \`${upid}\``,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  private async migrateVm(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    const target = input.target as string | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }
    if (!target) {
      return { success: false, error: 'Missing required "target" parameter (target node)' };
    }

    const resolved = await this.resolveVm(vmid, input.node as string | undefined);
    const upid = await this.post<string>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/migrate`,
      { target, online: 1 },
    );

    return {
      success: true,
      data: { vmid, from: resolved.node, target, type: resolved.type, upid },
      display: [
        `Live migration of VM ${vmid} from **${resolved.node}** to **${target}** started.`,
        '',
        `UPID: \`${upid}\``,
      ].join('\n'),
    };
  }

  private async deleteSnapshot(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    const snapname = input.name as string | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }
    if (!snapname) {
      return { success: false, error: 'Missing required "name" parameter (snapshot name)' };
    }

    const resolved = await this.resolveVm(vmid, input.node as string | undefined);
    const upid = await this.del<string>(
      `/nodes/${resolved.node}/${resolved.type}/${vmid}/snapshot/${encodeURIComponent(snapname)}`,
    );

    return {
      success: true,
      data: { vmid, node: resolved.node, type: resolved.type, snapname, upid },
      display: [
        `Snapshot **"${snapname}"** deletion started for VM ${vmid} on **${resolved.node}**.`,
        '',
        `UPID: \`${upid}\``,
      ].join('\n'),
    };
  }

  /** Abstand der Zustandsabfragen beim Warten auf „gestoppt“/„läuft“ (für Tests verkürzbar) */
  private zustandAbstandMs = 2_000;

  /** Wartet, bis die VM den Zustand wirklich hat (unter Proxmox-HA endet die Aufgabe schon mit dem Auftrag, nicht mit der Wirkung). */
  private async warteZustand(node: string, type: string, vmid: number, soll: 'running' | 'stopped', ms: number): Promise<boolean> {
    const bis = Date.now() + ms;
    for (;;) {
      const s = await this.get<{ status?: string }>(`/nodes/${node}/${type}/${vmid}/status/current`).catch(() => undefined);
      if (s?.status === soll) return true;
      if (Date.now() >= bis) return false;
      await new Promise(r => setTimeout(r, this.zustandAbstandMs));
    }
  }

  /**
   * v2020 — Realfall 24.12. (fa1a92bb, authProxy): der Rückweg fuhr die HA-verwaltete VM herunter, prüfte „gestoppt“ zu früh und brach ab;
   * die VM blieb 1 h 45 min aus. Und: ein Zurücksetzen auf einen Snapshot ohne RAM lässt eine laufende VM immer ausgeschaltet zurück.
   * Ein Baustein für alles: herunterfahren → auf „gestoppt“ warten → zurücksetzen → wieder starten, wenn sie vorher lief — auch wenn
   * das Zurücksetzen selbst scheitert. Die Proxmox-API schaltet bei HA-Verwaltung den HA-Zustand passend mit.
   */
  private async rollbackSnapshot(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number | undefined;
    const snapname = input.name as string | undefined;
    if (vmid == null) {
      return { success: false, error: 'Missing required "vmid" parameter' };
    }
    if (!snapname) {
      return { success: false, error: 'Missing required "name" parameter (snapshot name)' };
    }

    const { node, type } = await this.resolveVm(vmid, input.node as string | undefined);
    const basis = `/nodes/${node}/${type}/${vmid}`;
    // Vor dem Herunterfahren: gibt es den Snapshot überhaupt? Sonst bliebe die VM grundlos stehen.
    const snaps = await this.get<Array<{ name: string }>>(`${basis}/snapshot`);
    if (!snaps.some(s => s.name === snapname)) return { success: false, error: `Snapshot „${snapname}“ gibt es für VM ${vmid} nicht — nichts geändert` };
    const vorher = await this.get<{ status?: string; lock?: string; ha?: { managed?: number } }>(`${basis}/status/current`);
    if (vorher.lock) return { success: false, error: `VM ${vmid} ist gesperrt (${vorher.lock}) — nichts geändert` };
    const lief = vorher.status === 'running';

    let fehler: string | undefined; let upid: string | undefined;
    try {
      if (lief) {
        await this.aufgabeOderFehler(await this.post<string>(`${basis}/status/shutdown`, { timeout: 90, forceStop: 1 }), 150_000, 'Herunterfahren', true);
        if (!(await this.warteZustand(node, type, vmid, 'stopped', 180_000))) {
          await this.aufgabeOderFehler(await this.post<string>(`${basis}/status/stop`), 60_000, 'Stoppen', true);
          if (!(await this.warteZustand(node, type, vmid, 'stopped', 60_000))) throw new Error('VM wurde nicht gestoppt');
        }
      }
      upid = await this.post<string>(`${basis}/snapshot/${encodeURIComponent(snapname)}/rollback`);
      await this.aufgabeOderFehler(upid, 600_000, 'Zurücksetzen', true);
    } catch (err) { fehler = (err as Error).message; }

    // Lief sie vorher, muss sie danach wieder laufen — unabhängig vom Ausgang oben
    let laeuft = !lief;
    if (lief) {
      try {
        // Snapshot mit RAM: Proxmox startet selbst; sonst hier
        const s = await this.get<{ status?: string }>(`${basis}/status/current`).catch(() => undefined);
        // v2023 — nach einem Fehler kann der Stopp-Auftrag im HA-Manager noch offen sein: Sollzustand „started“ immer neu setzen
        if (s?.status !== 'running' || (fehler && vorher.ha?.managed)) await this.aufgabeOderFehler(await this.post<string>(`${basis}/status/start`), 120_000, 'Starten', true);
        laeuft = await this.warteZustand(node, type, vmid, 'running', 180_000);
        if (!laeuft) fehler = `${fehler ? `${fehler}; ` : ''}VM läuft nach dem Start nicht`;
      } catch (err) { fehler = `${fehler ? `${fehler}; ` : ''}${(err as Error).message}`; }
    }
    const stand = lief ? (laeuft ? 'VM läuft wieder' : 'VM IST AUS') : 'VM war vorher aus und bleibt aus';
    if (fehler) return { success: false, error: `Zurücksetzen von VM ${vmid} auf „${snapname}“ gescheitert: ${fehler} — ${stand}`.slice(0, 480) };
    return {
      success: true,
      data: { vmid, node, type, snapname, upid, liefVorher: lief, laeuft: lief && laeuft, ha: !!vorher.ha?.managed },
      display: `VM ${vmid} auf **${node}** ist auf Snapshot **"${snapname}"** zurückgesetzt — ${stand}.`,
    };
  }

  // ── Infra Actions ──────────────────────────────────────────────

  private async listTemplates(input: Record<string, unknown>): Promise<SkillResult> {
    const node = (input.node as string) ?? this.config.defaultNode ?? "pve1";

    // QEMU templates
    const qemuVms = await this.get<Array<Record<string, unknown>>>(`/nodes/${node}/qemu`);
    const qemuTemplates = qemuVms.filter((v: any) => v.template === 1);

    // LXC available templates (appliances)
    let lxcTemplates: Array<Record<string, unknown>> = [];
    try {
      lxcTemplates = await this.get<Array<Record<string, unknown>>>(`/nodes/${node}/aplinfo`);
    } catch { /* aplinfo may not be available */ }

    const qLines = qemuTemplates.map((t: any) => `| QEMU | ${t.vmid} | ${t.name ?? '?'} | ${Math.round((t.maxmem ?? 0) / 1024 / 1024)} MB | ${t.cpus ?? '?'} |`);
    const lLines = lxcTemplates.slice(0, 20).map((t: any) => `| LXC | — | ${t.template ?? t.package ?? '?'} | — | — |`);

    const display = `## Proxmox Templates (${node})\n\n| Typ | VMID | Name | RAM | CPU |\n|-----|------|------|-----|-----|\n${qLines.join('\n')}${lLines.length > 0 ? '\n' + lLines.join('\n') : ''}`;
    return { success: true, data: { qemu: qemuTemplates, lxc: lxcTemplates.slice(0, 20) }, display };
  }

  private async createLxc(input: Record<string, unknown>): Promise<SkillResult> {
    const node = (input.node as string) ?? this.config.defaultNode ?? "pve1";
    const hostname = input.hostname as string;
    const template = input.template as string;
    if (!hostname || !template) return { success: false, error: 'hostname und template erforderlich' };

    const memory = (input.memory as number) ?? 2048;
    const cores = (input.cores as number) ?? 2;
    const diskSize = (input.disk_size as number) ?? 8;
    const ip = input.ip as string | undefined;
    const gateway = input.gateway as string | undefined;
    const bridge = (input.bridge as string) ?? 'vmbr0';
    const vlanTag = input.vlan_tag as number | undefined;
    let sshKey = input.ssh_public_key as string | undefined;
    if (!sshKey && this.sshKeyPath) {
      try { sshKey = readFileSync(`${this.sshKeyPath}.pub`, 'utf-8').trim(); } catch { /* no key */ }
    }
    const newVmid = input.new_vmid as number | undefined;

    // Find the template in available templates
    let ostemplate = template;
    if (!template.includes(':')) {
      // Try to find matching template
      try {
        const available = await this.get<Array<Record<string, unknown>>>(`/nodes/${node}/aplinfo`);
        const match = available.find((t: any) =>
          (t.template ?? t.package ?? '').toLowerCase().includes(template.toLowerCase()),
        );
        if (match) ostemplate = `local:vztmpl/${match.template ?? match.package}`;
      } catch { /* use raw template string */ }
    }

    // Build network config
    let netConfig = `name=eth0,bridge=${bridge}`;
    if (vlanTag) netConfig += `,tag=${vlanTag}`;
    if (ip) netConfig += `,ip=${ip}${gateway ? `,gw=${gateway}` : ''}`;

    const body: Record<string, unknown> = {
      ostemplate,
      hostname,
      memory,
      cores,
      rootfs: `local-lvm:${diskSize}`,
      net0: netConfig,
      start: 1,
      unprivileged: 1,
    };
    if (newVmid) body.vmid = newVmid;
    if (sshKey) body['ssh-public-keys'] = sshKey;

    const upid = await this.post<string>(`/nodes/${node}/lxc`, body);

    return {
      success: true,
      data: { node, hostname, upid, memory, cores, disk: diskSize, ip, bridge, vlanTag },
      display: `✅ LXC Container "${hostname}" wird erstellt auf ${node}\n- Template: ${ostemplate}\n- RAM: ${memory} MB, ${cores} Cores, ${diskSize} GB Disk\n- Netzwerk: ${bridge}${vlanTag ? ` VLAN ${vlanTag}` : ''}${ip ? ` IP ${ip}` : ''}\n- UPID: \`${upid}\``,
    };
  }

  private async cloneVm(input: Record<string, unknown>): Promise<SkillResult> {
    const node = (input.node as string) ?? this.config.defaultNode ?? "pve1";
    const template = input.template as string;
    const hostname = input.hostname as string;
    if (!template || !hostname) return { success: false, error: 'template (VMID) und hostname erforderlich' };

    const templateVmid = parseInt(template, 10);
    if (isNaN(templateVmid)) return { success: false, error: `template muss eine VMID sein (z.B. 9000), bekam: "${template}"` };

    const newVmid = input.new_vmid as number | undefined;
    const ip = input.ip as string | undefined;
    const gateway = input.gateway as string | undefined;
    // SSH key: explicit > auto-read from sshKeyPath
    let sshKey = input.ssh_public_key as string | undefined;
    if (!sshKey && this.sshKeyPath) {
      try { sshKey = readFileSync(`${this.sshKeyPath}.pub`, 'utf-8').trim(); } catch { /* no key */ }
    }
    const bridge = input.bridge as string | undefined;
    const vlanTag = input.vlan_tag as number | undefined;
    const memory = input.memory as number | undefined;
    const cores = input.cores as number | undefined;

    // Get next free VMID from Proxmox (reliable, not templateVmid+1)
    let assignedVmid = newVmid;
    if (!assignedVmid) {
      try {
        const cluster = await this.get<Record<string, unknown>>('/cluster/nextid');
        assignedVmid = typeof cluster === 'number' ? cluster : parseInt(String(cluster), 10);
      } catch {
        assignedVmid = templateVmid + 100; // fallback
      }
    }

    // Clone
    const cloneBody: Record<string, unknown> = {
      newid: assignedVmid,
      name: hostname,
      full: 1,
      target: node,
    };

    const upid = await this.post<string>(`/nodes/${node}/qemu/${templateVmid}/clone`, cloneBody);

    // Wait for clone task to complete before applying Cloud-Init config
    const pollStart = Date.now();
    while (Date.now() - pollStart < 120_000) {
      try {
        const taskData = await this.get<Record<string, unknown>>(`/nodes/${node}/tasks/${encodeURIComponent(upid)}/status`);
        if (taskData.status === 'stopped') break;
      } catch { /* task may not exist yet */ }
      await new Promise(r => setTimeout(r, 3_000));
    }

    // Apply Cloud-Init config to the cloned VM
    const configBody: Record<string, unknown> = {};
    if (ip) configBody.ipconfig0 = `ip=${ip}${gateway ? `,gw=${gateway}` : ''}`;
    if (sshKey) configBody.sshkeys = encodeURIComponent(sshKey);
    if (memory) configBody.memory = memory;
    if (cores) configBody.cores = cores;
    if (bridge || vlanTag) {
      let net = `virtio,bridge=${bridge ?? 'vmbr0'}`;
      if (vlanTag) net += `,tag=${vlanTag}`;
      configBody.net0 = net;
    }
    if (Object.keys(configBody).length > 0) {
      try {
        await this.post(`/nodes/${node}/qemu/${assignedVmid}/config`, configBody);
      } catch { /* config apply failed — VM still usable but may need manual config */ }
    }

    const steps: string[] = [
      `✅ VM "${hostname}" (VMID ${assignedVmid}) geklont aus Template ${templateVmid}`,
    ];
    if (ip) steps.push(`- Cloud-Init IP: ${ip}`);
    if (sshKey) steps.push('- SSH Key injiziert');

    // Auto-start + runtime install if runtime parameter is set
    const runtime = input.runtime as string | undefined;
    if (runtime && ip) {
      // Start the VM
      try {
        await this.post(`/nodes/${node}/qemu/${assignedVmid}/status/start`, {});
        steps.push('🚀 VM gestartet');
      } catch (err: any) {
        steps.push(`⚠️ VM-Start fehlgeschlagen: ${err.message?.slice(0, 80)}`);
      }

      // Detect Cloud-Init user from template name
      const tplLower = (hostname ?? template).toLowerCase();
      const ciUser = (tplLower.includes('rocky') || tplLower.includes('alma') || tplLower.includes('centos')) ? 'cloud-user'
        : tplLower.includes('debian') ? 'debian'
        : tplLower.includes('fedora') ? 'fedora'
        : 'ubuntu';
      const isRhel = ciUser === 'cloud-user' || tplLower.includes('fedora');
      steps.push(`👤 Cloud-Init User: ${ciUser}`);

      // Post-provision: SSH wait + runtime install via callback
      if (this.postProvisionFn) {
        const host = ip.replace(/\/\d+$/, ''); // strip CIDR prefix
        try {
          const dockerBridgeIp = input.docker_bridge_ip as string | undefined;
          const installSteps = await this.postProvisionFn(host, ciUser, runtime, isRhel, { dockerBridgeIp });
          steps.push(...installSteps);
        } catch (err: any) {
          steps.push(`⚠️ Post-Provision fehlgeschlagen: ${err.message?.slice(0, 100)}`);
        }
      } else {
        steps.push(`⚠️ Runtime "${runtime}" gewünscht, aber Post-Provision Callback nicht verfügbar`);
        steps.push(`Nächster Schritt: manuell SSH → ${runtime} installieren`);
      }
    } else if (!runtime) {
      steps.push(`\nNächster Schritt: "proxmox start_vm vmid=${assignedVmid}"`);
    }

    return {
      success: true,
      data: { node, templateVmid, hostname, upid, clonedVmid: assignedVmid, ip, steps },
      display: steps.join('\n'),
    };
  }

  // -----------------------------------------------------------------------
  // I5 — Vorlagen-Fabrik
  // -----------------------------------------------------------------------

  /** Auf eine Proxmox-Aufgabe warten; Fehler mit der Ausgabe des Tasks */
  private async warteAufgabe(upid: string, ms: number): Promise<{ fertig: boolean; ok: boolean; status: string }> {
    const node = upid.split(':')[1];
    const bis = Date.now() + ms;
    while (Date.now() < bis) {
      try {
        const t = await this.get<{ status?: string; exitstatus?: string }>(`/nodes/${node}/tasks/${encodeURIComponent(upid)}/status`);
        if (t.status === 'stopped') return { fertig: true, ok: t.exitstatus === 'OK', status: t.exitstatus ?? 'unbekannt' };
      } catch { /* Task noch nicht sichtbar */ }
      await new Promise(r => setTimeout(r, 2_000));
    }
    return { fertig: false, ok: false, status: 'läuft noch' };
  }

  /** warnungenOk: „WARNINGS: n“ gilt als gelungen (Realfall b0e35618: Netz neu laden auf pve1 warnt nur über die fehlende SDN-Zeile) */
  private async aufgabeOderFehler(upid: unknown, ms: number, was: string, warnungenOk = false): Promise<void> {
    if (typeof upid !== 'string' || !upid.startsWith('UPID:')) return;
    const w = await this.warteAufgabe(upid, ms);
    if (!w.ok && !(warnungenOk && w.fertig && /^WARNINGS: \d+$/.test(w.status))) throw new Error(`${was}: ${w.fertig ? w.status : `nach ${Math.round(ms / 1000)} s nicht fertig`} (${upid})`);
  }

  private async holeText(url: string): Promise<string> {
    const res = await tlsFetch(url, { method: 'GET' }, false);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.text();
  }

  /** Neuester Stand je Distribution mit URL und Prüfsumme des Herausgebers (über HTTPS mit Zertifikatsprüfung) */
  private async listCloudImages(input: Record<string, unknown>): Promise<SkillResult> {
    const gewuenscht = istDistro(input.distro) ? [input.distro] : Object.keys(DISTROS) as Distro[];
    const liste: ImageAngabe[] = [];
    const fehler: string[] = [];
    for (const d of gewuenscht) {
      const q = DISTROS[d];
      try {
        const stand = neuesterStand(await this.holeText(q.basis), q);
        if (!stand) { fehler.push(`${d}: kein datierter Stand gefunden`); continue; }
        const a = imageAngabe(d, stand, await this.holeText(summenUrl(d, stand)));
        if ('fehler' in a) fehler.push(a.fehler); else liste.push(a);
      } catch (err) { fehler.push(`${d}: ${(err as Error).message.slice(0, 120)}`); }
    }
    const zeilen = liste.map(a => `- **${a.distro}** Stand ${a.stand}: ${a.url}\n  ${a.checksum_algorithm} ${a.checksum.slice(0, 16)}… → filename ${a.filename}`);
    return { success: liste.length > 0, data: { images: liste, fehler }, display: [...zeilen, ...fehler.map(f => `⚠️ ${f}`)].join('\n'), ...(liste.length ? {} : { error: fehler.join('; ') || 'keine Images' }) };
  }

  /** Image beim Herausgeber laden; Proxmox prüft die Prüfsumme. Liefert die Aufgabe (UPID) — der Change-Motor verfolgt sie. */
  private async downloadImage(input: Record<string, unknown>): Promise<SkillResult> {
    const f = pruefeDownload(input);
    if (f) return { success: false, error: f };
    const node = (input.node as string) ?? this.config.defaultNode;
    const storage = input.storage as string;
    if (!node || !storage) return { success: false, error: 'download_image braucht node und storage' };
    const st = (await this.get<Array<{ storage: string; content?: string; active?: number }>>(`/nodes/${node}/storage`)).find(s => s.storage === storage);
    if (!st) return { success: false, error: `Speicher ${storage} gibt es auf ${node} nicht` };
    if (!String(st.content ?? '').split(',').includes('import')) return { success: false, error: `Speicher ${storage} hat keinen Inhalt „import“ (${st.content ?? '-'})` };
    const volid = `${storage}:import/${input.filename as string}`;
    const vorhanden = await this.get<Array<{ volid: string }>>(`/nodes/${node}/storage/${storage}/content?content=import`).catch(() => [] as Array<{ volid: string }>);
    // v2046 — gleicher Name = gleicher datierter Stand, beim Laden geprüft: übernehmen (wie download_iso)
    if (vorhanden.some(v => v.volid === volid)) return { success: true, data: { node, storage, volid, vorhanden: true }, display: `${volid} ist schon vorhanden` };
    const upid = await this.post<string>(`/nodes/${node}/storage/${storage}/download-url`, {
      content: 'import', filename: input.filename, url: input.url, checksum: input.checksum, 'checksum-algorithm': input.checksum_algorithm, 'verify-certificates': 1,
    });
    return { success: true, data: { upid, node, storage, volid }, display: `Image wird geladen und geprüft (${input.checksum_algorithm}): ${input.url} → ${volid}` };
  }

  /**
   * v1614 (Realfall 23.10.: MikroTik-Router gekapert, alle Zugänge entzogen) — Sicherung als NEUE VM wiederherstellen, ohne Start, mit
   * neuen MACs (unique). Gibt die Proxmox-Aufgabe zurück; der Change-Motor verfolgt sie bis zum Ende. Danach isolate_vm.
   */
  private async restoreBackup(input: Record<string, unknown>): Promise<SkillResult> {
    const volid = String(input.volid ?? '');
    const pbs = PBS_VM_SICHERUNG.test(volid);
    if (!pbs && !SICHERUNG_VOLUME.test(volid)) return { success: false, error: 'restore_backup: volid einer vzdump-Sicherung (speicher:backup/vzdump-qemu-<vmid>-<datum>.vma.zst) oder einer PBS-Sicherung (speicher:backup/vm/<vmid>/<JJJJ-MM-TTThh:mm:ssZ>)' };
    if (!pbs && !/^[a-zA-Z][\w-]{0,40}:backup\/vzdump-qemu-/.test(volid)) return { success: false, error: 'restore_backup: nur QEMU-Sicherungen' };
    const node = String(input.node ?? this.config.defaultNode ?? '');
    const vmid = Number(input.new_vmid);
    const storage = String(input.storage ?? '');
    const name = String(input.hostname ?? '').trim();
    if (!node) return { success: false, error: 'restore_backup braucht node' };
    if (!Number.isInteger(vmid) || vmid < 100) return { success: false, error: 'new_vmid: freie VMID ≥ 100' };
    if (!VM_NAME.test(name)) return { success: false, error: 'hostname: Name der Kopie (Kleinbuchstaben, Ziffern, -)' };
    this.vmCache = null;
    const vms = await this.getAllVms();
    const da = vms.find(v => v.vmid === vmid);
    if (da) {
      // wiederholbar: dieselbe Kopie gibt es schon (gleicher Name) → übernehmen
      if (da.name === name) return { success: true, data: { vmid, node: da.node, name, vorhanden: true }, display: `Kopie ${name} (VMID ${vmid}) gibt es bereits` };
      return { success: false, error: `VMID ${vmid} ist belegt (${da.name ?? '?'})` };
    }
    const speicher = (await this.get<Array<{ storage: string; content?: string }>>(`/nodes/${node}/storage`)) ?? [];
    if (!speicher.some(x => x.storage === storage && (x.content ?? '').split(',').includes('images'))) return { success: false, error: `storage „${storage}“ nimmt auf ${node} keine VM-Platten (images)` };
    const upid = await this.post<string>(`/nodes/${node}/qemu`, { vmid, archive: volid, storage, unique: 1, start: 0 });
    this.vmCache = null;
    return { success: true, data: { upid, vmid, node, name, volid }, display: `Wiederherstellung von ${volid} als VMID ${vmid} auf ${node} (${storage}) gestartet — ohne Start, neue MACs` };
  }

  /** v1614 — wiederhergestellte Kopie isolieren: jede Netzwerkkarte link_down=1, kein Autostart (kein Löschschutz — der Rückweg delete_vm muss gehen); nachlesen */
  private async isolateVm(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const name = String(input.vm_name ?? input.hostname ?? '').trim();
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm) return { success: false, error: `VMID ${vmid} nicht gefunden` };
    if (vm.type !== 'qemu') return { success: false, error: 'isolate_vm gilt nur für QEMU-VMs' };
    // Namensvergleich nach der Wiederherstellung: Proxmox übernimmt den Namen aus der Sicherung — dann zuerst umbenennen
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    if (cfg.lock) return { success: false, error: `VMID ${vmid} ist noch gesperrt (${String(cfg.lock)}) — Wiederherstellung läuft` };
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    if (st.status === 'running') return { success: false, error: `VMID ${vmid} läuft — eine Rettungskopie darf nie ungetrennt laufen; nicht verändert` };
    const netze = getrennteNetze(cfg);
    await this.api('PUT', `/nodes/${vm.node}/qemu/${vmid}/config`, { ...netze, onboot: 0, ...(name && VM_NAME.test(name) ? { name } : {}), description: `Rettungskopie (Alfred, isoliert) — Netzwerkkarten getrennt, nicht ins Netz schalten, solange das Original läuft.` });
    const nachher = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    if (!alleNetzeGetrennt(nachher) || Number(nachher.onboot ?? 0) !== 0) return { success: false, error: `VMID ${vmid}: Netzwerkkarten oder Autostart nach dem Setzen nicht wie verlangt` };
    this.vmCache = null;
    return { success: true, data: { vmid, node: vm.node, name: nachher.name, getrennt: Object.keys(netze), onboot: 0 }, display: `✅ VMID ${vmid} (${String(nachher.name ?? '')}) isoliert: ${Object.keys(netze).join(', ') || 'keine Karten'} getrennt, kein Autostart` };
  }

  /** Übergangsjob 22.10. — geplante vzdump-Jobs des Clusters */
  private async listBackupJobs(): Promise<SkillResult> {
    const jobs = (await this.get<Array<SicherungsJobVorhanden & { comment?: string; mode?: string; 'next-run'?: number }>>('/cluster/backup')) ?? [];
    const zeile = (j: typeof jobs[number]) => `${j.id}: ${String(j.enabled ?? '1') === '0' ? 'AUS' : 'an'}, ${j.schedule ?? '-'} → ${j.storage ?? '-'}, VMs ${j.vmid ?? ((j as { all?: number }).all ? 'alle' : '-')}${j['next-run'] ? `, nächster Lauf ${new Date(j['next-run'] * 1000).toISOString().slice(0, 16)}` : ''}${j.comment ? ` — ${j.comment}` : ''}`;
    return { success: true, data: jobs, display: jobs.length ? jobs.map(zeile).join('\n') : 'Keine Sicherungsjobs' };
  }

  /** Nur im Change: eigener vzdump-Job (alfred-…), wiederholbar; danach nachlesen */
  private async createBackupJob(input: Record<string, unknown>): Promise<SkillResult> {
    const vmids = (Array.isArray(input.vmids) ? input.vmids : String(input.vmids ?? '').split(',')).map(v => Number(String(v).trim())).filter(v => !Number.isNaN(v));
    const w = { id: String(input.job_id ?? '').trim(), vmids, storage: String(input.storage ?? '').trim(), schedule: String(input.schedule ?? '').trim(), keepLast: Number(input.keep_last ?? 3), ...(input.bwlimit !== undefined ? { bwlimit: Number(input.bwlimit) } : {}), ...(typeof input.description === 'string' ? { kommentar: input.description } : {}) };
    const [jobs, vms, speicher] = await Promise.all([
      this.get<SicherungsJobVorhanden[]>('/cluster/backup').then(r => r ?? []),
      this.getAllVms(),
      this.get<Array<{ storage: string; content?: string; disable?: number }>>('/storage').then(r => r ?? []),
    ]);
    const p = sicherungsJobPruefung(w, jobs, vms.map(v => v.vmid), speicher.filter(s => !s.disable && (s.content ?? '').split(',').includes('backup')).map(s => s.storage));
    if (p.fehler.length) return { success: false, error: `Sicherungsjob nicht angelegt: ${p.fehler.join('; ')}` };
    if (p.gleich) return { success: true, data: { id: w.id, vorhanden: true }, display: `Sicherungsjob ${w.id} ist bereits genau so vorhanden` };
    await this.post('/cluster/backup', p.body);
    const nachher = ((await this.get<SicherungsJobVorhanden[]>('/cluster/backup')) ?? []).find(j => j.id === w.id);
    if (!nachher) return { success: false, error: `Sicherungsjob ${w.id} nach dem Anlegen nicht nachlesbar` };
    return { success: true, data: { id: w.id, ...p.body }, display: `✅ Sicherungsjob ${w.id}: VMs ${String(p.body!.vmid)} → ${w.storage}, ${w.schedule}, je VM die letzten ${w.keepLast}${w.bwlimit ? `, höchstens ${Math.round(w.bwlimit / 1024)} MiB/s` : ''}` };
  }

  /** Rückweg: nur eigene Jobs (alfred-…) */
  private async deleteBackupJob(input: Record<string, unknown>): Promise<SkillResult> {
    const id = String(input.job_id ?? '').trim();
    if (!SICHERUNGSJOB_ID.test(id)) return { success: false, error: 'delete_backup_job: nur eigene Jobs (alfred-…)' };
    const da = ((await this.get<SicherungsJobVorhanden[]>('/cluster/backup')) ?? []).some(j => j.id === id);
    if (!da) return { success: true, data: { id, schonWeg: true }, display: `Sicherungsjob ${id} gibt es nicht (mehr)` };
    await this.del(`/cluster/backup/${encodeURIComponent(id)}`);
    if (((await this.get<SicherungsJobVorhanden[]>('/cluster/backup')) ?? []).some(j => j.id === id)) return { success: false, error: `Sicherungsjob ${id} ist nach dem Löschen noch vorhanden` };
    return { success: true, data: { id, entfernt: true }, display: `✅ Sicherungsjob ${id} entfernt (vorhandene Sicherungsdateien bleiben)` };
  }

  /** Eine vzdump-Sicherungsdatei entfernen (Stilllegung) — nur im Change; danach nachlesen */
  private async deleteBackup(input: Record<string, unknown>): Promise<SkillResult> {
    const volid = String(input.volid ?? '');
    if (!SICHERUNG_VOLUME.test(volid)) return { success: false, error: 'delete_backup: volid einer vzdump-Sicherung (speicher:backup/vzdump-qemu-<vmid>-<datum>.vma.zst)' };
    const node = (input.node as string) ?? this.config.defaultNode;
    if (!node) return { success: false, error: 'delete_backup braucht node' };
    const storage = volid.split(':')[0]!;
    const vorher = await this.get<Array<{ volid: string; size?: number; protected?: number }>>(`/nodes/${node}/storage/${storage}/content?content=backup`);
    const v = vorher.find(x => x.volid === volid);
    if (!v) return { success: true, data: { volid, schonWeg: true }, display: `${volid} gibt es nicht (mehr)` };
    if (v.protected) return { success: false, error: `${volid} ist geschützt (protected) — nicht gelöscht` };
    await this.aufgabeOderFehler(await this.del<string>(`/nodes/${node}/storage/${storage}/content/${encodeURIComponent(volid)}`), 600_000, 'Sicherung löschen');
    const nachher = await this.get<Array<{ volid: string }>>(`/nodes/${node}/storage/${storage}/content?content=backup`);
    if (nachher.some(x => x.volid === volid)) return { success: false, error: `${volid} ist nach dem Löschen noch vorhanden` };
    return { success: true, data: { volid, entfernt: true, gb: Math.round((v.size ?? 0) / 1e9) }, display: `Sicherung ${volid} entfernt (${Math.round((v.size ?? 0) / 1e9)} GB frei)` };
  }

  private async deleteImage(input: Record<string, unknown>): Promise<SkillResult> {
    const volid = input.volid as string;
    if (!IMPORT_VOLUME.test(volid ?? '')) return { success: false, error: 'delete_image: volid eines import-Volumes' };
    const node = (input.node as string) ?? this.config.defaultNode;
    const storage = volid.split(':')[0]!;
    const upid = await this.del<string>(`/nodes/${node}/storage/${storage}/content/${encodeURIComponent(volid)}`);
    await this.aufgabeOderFehler(upid, 120_000, 'Image entfernen');
    return { success: true, data: { volid, entfernt: true }, display: `Image ${volid} entfernt` };
  }

  // ── I8a Windows-Vorlagen ─────────────────────────────────────

  /** Ziel einer Weiterleitung (fwlink → aka.ms → Download-Server) ohne Herunterladen; nur über HTTPS mit Zertifikatsprüfung */
  private async zielUrl(url: string): Promise<{ url: string; groesse?: number }> {
    const res = await tlsFetch(url, { method: 'HEAD', redirect: 'follow' } as RequestInit, false);
    if (!res.ok) throw new Error(`${url.slice(0, 80)}: HTTP ${res.status}`);
    const g = Number(res.headers.get('content-length'));
    return { url: res.url, ...(Number.isFinite(g) && g > 0 ? { groesse: g } : {}) };
  }

  /** Aktuellste Server-Testversion und Windows 11 Enterprise je Sprache, VirtIO-ISO und Cloudbase-Init — alles mit fester Herkunft */
  private async listWindowsImages(input: Record<string, unknown>): Promise<SkillResult> {
    const sprache = typeof input.sprache === 'string' && SPRACHE.test(input.sprache.toLowerCase()) ? input.sprache.toLowerCase() : 'en-us';
    const isos: Array<{ produkt: string; version: string; build: string; sprache: string; url: string; filename: string; gb?: number }> = [];
    const fehler: string[] = [];
    let server: { version: string; fwlink: string } | undefined;
    for (const seite of serverSeiten(new Date())) {
      const html = await this.holeText(seite.url).catch(() => '');
      const l = evalLinks(html, 'server').find(x => x.sprache === sprache);
      if (l) { server = { version: l.version ?? seite.version, fwlink: l.fwlink }; break; }
    }
    if (!server) fehler.push(`Windows Server: keine Download-Seite mit ISO (${sprache}) gefunden`);
    const w11 = evalLinks(await this.holeText(WIN11_SEITE).catch(() => ''), 'win11').find(x => x.sprache === sprache);
    if (!w11) fehler.push(`Windows 11 Enterprise: kein ISO (${sprache}) gefunden`);
    for (const [produkt, version, fwlink] of [['server', server?.version, server?.fwlink], ['win11', '11', w11?.fwlink]] as const) {
      if (!fwlink || !version) continue;
      try {
        const z = await this.zielUrl(fwlink);
        const build = buildAusUrl(z.url);
        if (!WIN_ISO_URL.test(z.url) || !build) { fehler.push(`${produkt}: Weiterleitung auf unerwartete Adresse ${z.url.slice(0, 100)}`); continue; }
        isos.push({ produkt: produkt === 'server' ? `Windows Server ${version}` : 'Windows 11 Enterprise', version, build, sprache, url: z.url, filename: isoDateiname(produkt, version, build, sprache), ...(z.groesse ? { gb: Math.round(z.groesse / 1e8) / 10 } : {}) });
      } catch (err) { fehler.push(`${produkt}: ${(err as Error).message.slice(0, 120)}`); }
    }
    const virtio = neuesteVirtio(await this.holeText(VIRTIO_ARCHIV).catch(() => ''));
    if (!virtio) fehler.push('VirtIO: keine Version im Archiv gefunden');
    let cloudbase: { version: string; url: string } | undefined;
    try {
      const rel = JSON.parse(await this.holeText('https://api.github.com/repos/cloudbase/cloudbase-init/releases/latest')) as { tag_name?: string; assets?: Array<{ browser_download_url?: string }> };
      const url = (rel.assets ?? []).map(x => x.browser_download_url ?? '').find(u => CLOUDBASE_URL.test(u) && u.endsWith('_x64.msi'));
      if (url) cloudbase = { version: CLOUDBASE_URL.exec(url)![1]!, url }; else fehler.push('Cloudbase-Init: kein x64-MSI in der neuesten Version');
    } catch (err) { fehler.push(`Cloudbase-Init: ${(err as Error).message.slice(0, 120)}`); }
    const zeilen = [
      ...isos.map(i => `- **${i.produkt}** Build ${i.build} (${i.sprache}${i.gb ? `, ${i.gb} GB` : ''}): url ${i.url}\n  → filename ${i.filename}`),
      ...(virtio ? [`- **VirtIO** ${virtio.version}: url ${virtio.url}\n  → filename virtio-win-${virtio.version.replace(/-\d+$/, '')}.iso`] : []),
      ...(cloudbase ? [`- **Cloudbase-Init** ${cloudbase.version}: cloudbase_url ${cloudbase.url}`] : []),
      'Testversionen: Server 180 Tage, Windows 11 Enterprise 90 Tage ab Installation. Microsoft veröffentlicht keine Prüfsummen — Alfred berechnet die SHA-256 nach dem Laden am Knoten.',
      // Ruling R36 (I8e L6): kein automatischer Bezug für Pro (zeitlich begrenzte, sitzungsgebundene Links der Microsoft-Download-Seite)
      'Windows 11 Pro (variante win11-pro): keine Testversion und kein fester Download-Link — Mehrfach-Edition-ISO (Win11_<Version>_<Sprache>_x64.iso) von microsoft.com/software-download/windows11 selbst in den ISO-Speicher legen; Pro bleibt unaktiviert (eigene Lizenz nötig).',
      ...fehler.map(f => `⚠️ ${f}`),
    ];
    return { success: isos.length > 0, data: { isos, virtio: virtio ? { ...virtio, filename: `virtio-win-${virtio.version.replace(/-\d+$/, '')}.iso` } : undefined, cloudbase, fehler }, display: zeilen.join('\n'), ...(isos.length ? {} : { error: fehler.join('; ') || 'keine ISOs' }) };
  }

  /** ISO laden (Proxmox download-url, Zertifikatsprüfung an); nur feste Herkunft. Liefert die Aufgabe — der Change-Motor verfolgt sie. */
  private async downloadIso(input: Record<string, unknown>): Promise<SkillResult> {
    const url = String(input.url ?? ''); const filename = String(input.filename ?? '');
    if (!WIN_ISO_URL.test(url) && !VIRTIO_URL.test(url)) return { success: false, error: 'url: Microsoft-Testversion (software-static.download.prss.microsoft.com) oder VirtIO-ISO aus dem Archiv — aus list_windows_images' };
    if (!ISO_DATEI.test(filename)) return { success: false, error: 'filename: Kleinbuchstaben, Ziffern, . _ - und Endung .iso (aus list_windows_images)' };
    const node = (input.node as string) ?? this.config.defaultNode;
    const storage = String(input.storage ?? '');
    if (!node || !storage) return { success: false, error: 'download_iso braucht node und storage' };
    const st = (await this.get<Array<{ storage: string; content?: string; avail?: number }>>(`/nodes/${node}/storage`)).find(s => s.storage === storage);
    if (!st) return { success: false, error: `Speicher ${storage} gibt es auf ${node} nicht` };
    if (!String(st.content ?? '').split(',').includes('iso')) return { success: false, error: `Speicher ${storage} hat keinen Inhalt „iso“ (${st.content ?? '-'})` };
    const volid = `${storage}:iso/${filename}`;
    const vorhanden = await this.get<Array<{ volid: string; size?: number }>>(`/nodes/${node}/storage/${storage}/content?content=iso`).catch(() => [] as Array<{ volid: string; size?: number }>);
    const da = vorhanden.find(v => v.volid === volid);
    if (da) return { success: true, data: { node, storage, volid, vorhanden: true }, display: `${volid} ist schon vorhanden (${Math.round((da.size ?? 0) / 1e8) / 10} GB)` };
    if (st.avail !== undefined && st.avail < 12e9) return { success: false, error: `Speicher ${storage} auf ${node} hat nur ${Math.round(st.avail / 1e9)} GB frei — für ein Windows-ISO zu wenig` };
    const upid = await this.post<string>(`/nodes/${node}/storage/${storage}/download-url`, { content: 'iso', filename, url, 'verify-certificates': 1 });
    return { success: true, data: { upid, node, storage, volid }, display: `ISO wird geladen: ${url} → ${volid}` };
  }

  private async deleteIso(input: Record<string, unknown>): Promise<SkillResult> {
    const volid = String(input.volid ?? '');
    if (!ISO_VOLUME.test(volid)) return { success: false, error: 'delete_iso: volid eines ISO (speicher:iso/…iso)' };
    const node = (input.node as string) ?? this.config.defaultNode;
    const storage = volid.split(':')[0]!;
    const da = (await this.get<Array<{ volid: string }>>(`/nodes/${node}/storage/${storage}/content?content=iso`)).some(v => v.volid === volid);
    if (!da) return { success: true, data: { volid, schonWeg: true }, display: `${volid} gibt es nicht (mehr)` };
    await this.aufgabeOderFehler(await this.del<string>(`/nodes/${node}/storage/${storage}/content/${encodeURIComponent(volid)}`), 120_000, 'ISO entfernen');
    return { success: true, data: { volid, entfernt: true }, display: `ISO ${volid} entfernt` };
  }

  /** Höchste q35-Maschinenversion des Knotens (Windows bekommt eine feste) */
  private async q35Version(node: string): Promise<string | undefined> {
    const m = await this.get<Array<{ id: string; type?: string }>>(`/nodes/${node}/capabilities/qemu/machines`).catch(() => [] as Array<{ id: string; type?: string }>);
    const v = m.map(x => /^pc-q35-(\d+)\.(\d+)$/.exec(x.id)).filter((x): x is RegExpExecArray => !!x).sort((a, b) => Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2])).pop();
    return v?.[0];
  }

  /**
   * Bau einer Windows-Vorlage: Abbild aus dem ISO wählen, Antwort-ISO (Antwortdatei, Einrichtungsskript, Cloudbase-Init, Treiber)
   * am Knoten bauen, VM mit UEFI/TPM anlegen und starten. Die Installation läuft danach allein und endet mit sysprep + Ausschalten.
   */
  private async buildWindowsTemplate(input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.fabrik?.knotenSkript) return { success: false, error: 'Windows-Fabrik ist nicht eingerichtet (Fernzugriff auf den Knoten fehlt)' };
    const node = (input.node as string) ?? this.config.defaultNode;
    const storage = String(input.storage ?? '');
    const iso = String(input.iso ?? ''); const virtioIso = String(input.virtio_iso ?? '');
    const variante = input.variante; const name = String(input.hostname ?? '');
    const cloudbase = String(input.cloudbase_url ?? '');
    if (!node || !storage) return { success: false, error: 'build_windows_template braucht node und storage' };
    if (!istWinVariante(variante)) return { success: false, error: `variante: ${WIN_VARIANTEN.join(', ')}` };
    // Ruling R36 (I8e L6): win11-pro aus dem Mehrfach-Edition-ISO (liegt schon im Speicher, Microsoft-Dateiname erlaubt); Sprache aus
    // dem Namen oder ausdrücklich (sprache) — nichts geraten, Widerspruch ist ein Fehler
    const pro = variante === 'win11-pro' ? win11ProIso(iso, typeof input.sprache === 'string' && input.sprache.trim() ? input.sprache.trim().toLowerCase() : undefined) : undefined;
    if (pro && 'fehler' in pro) return { success: false, error: `${pro.fehler} — Windows 11 Pro gibt es nicht als Testversion: Mehrfach-Edition-ISO von Microsoft selbst in den ISO-Speicher legen` };
    if (!(pro ? true : ISO_VOLUME.test(iso)) || !ISO_VOLUME.test(virtioIso)) return { success: false, error: 'iso und virtio_iso: Volumes aus download_iso (speicher:iso/…iso)' };
    if (!CLOUDBASE_URL.test(cloudbase)) return { success: false, error: 'cloudbase_url: MSI aus list_windows_images' };
    if (!VM_NAME.test(name)) return { success: false, error: 'hostname: Name der Vorlage (Kleinbuchstaben, Ziffern, -)' };
    const sprache = pro ? pro.sprache : /-([a-z]{2}-[a-z]{2})\.iso$/.exec(iso)?.[1];
    if (!sprache) return { success: false, error: 'Sprache aus dem ISO-Namen nicht lesbar (…-en-us.iso)' };
    if (variante === 'win11' ? !/win11/.test(iso) || /win11-pro-/.test(iso) : variante !== 'win11-pro' && !/win-server/.test(iso)) return { success: false, error: `ISO ${iso} passt nicht zur Variante ${variante}` };
    const vmid = typeof input.new_vmid === 'number' ? input.new_vmid : parseInt(String(await this.get('/cluster/nextid')), 10);
    if (!(await this.vmidFrei(vmid))) return { success: false, error: `VMID ${vmid} ist vergeben` };
    if ((await this.getAllVms()).some(v => v.name === name)) return { success: false, error: `Name ${name} ist vergeben` };
    for (const v of [iso, virtioIso]) {
      const [sp] = v.split(':');
      const liste = await this.get<Array<{ volid: string }>>(`/nodes/${node}/storage/${sp}/content?content=iso`).catch(() => [] as Array<{ volid: string }>);
      if (!liste.some(x => x.volid === v)) return { success: false, error: `${v} gibt es auf ${node} nicht` };
    }
    const insp = knotenJson<{ abbilder: WimAbbild[]; virtio: string[]; gastWerkzeuge: boolean }>(await this.fabrik.knotenSkript(node, 'win-inspektion', JSON.stringify({ windows: iso, virtio: virtioIso }), 300_000));
    const abbild = waehleAbbild(insp.abbilder, variante as WinVariante);
    if (!abbild) return { success: false, error: `Im ISO gibt es kein Abbild für ${variante} (vorhanden: ${insp.abbilder.map(a => `${a.index} ${a.editionId}/${a.installationType}`).join(', ')})` };
    const ordner = virtioOrdner(variante as WinVariante).find(o => insp.virtio.includes(o));
    if (!ordner || !insp.gastWerkzeuge) return { success: false, error: `VirtIO-ISO ohne passende Treiber (${virtioOrdner(variante as WinVariante).join('/')}) oder ohne virtio-win-guest-tools.exe` };
    const kennwort = zufallsKennwort(n => randomBytes(n));
    const regional = { sprache };
    const b64 = (t: string) => Buffer.from(t, 'utf-8').toString('base64');
    const antwort = `local:iso/alfred-antwort-${vmid}.iso`;
    // Ruling R39 (I8e L6): die VMID ist nachweislich frei — ein Antwort-ISO unter ihrem Namen stammt von einem abgebrochenen Bau
    // (Realfall 049f6c32: „Antwort-ISO gibt es schon“) und gehört keiner VM; vor dem Neubau entfernen
    const verwaist = await this.deleteIso({ volid: antwort, node });
    if (!verwaist.success) return { success: false, error: `verwaistes ${antwort} nicht entfernbar: ${verwaist.error ?? '?'}` };
    const r = knotenJson<{ iso: string; cloudbaseSha256: string; treiber: string[] }>(await this.fabrik.knotenSkript(node, 'win-antwort', JSON.stringify({
      ziel: antwort, virtio: virtioIso, ordner, treiber: VIRTIO_TREIBER, cloudbase,
      dateien: {
        'autounattend.xml': b64(autounattend({ variante: variante as WinVariante, index: abbild.index, regional, computer: `WIN-${vmid}`, kennwort })),
        'alfred-setup.ps1': b64(setupSkript({ variante: variante as WinVariante })),
        'alfred-sysprep.xml': b64(sysprepUnattend({ variante: variante as WinVariante, regional, kennwort: zufallsKennwort(n => randomBytes(n)) })),
        'cloudbase-init.conf': b64(CLOUDBASE_CONF),
        'cloudbase-init-unattend.conf': b64(CLOUDBASE_UNATTEND_CONF),
      },
    }), 900_000));
    if (!r.treiber.includes('vioscsi')) return { success: false, error: `Antwort-ISO ohne Speichertreiber vioscsi (${r.treiber.join(', ') || 'keine'})` };
    const machine = await this.q35Version(node);
    const beschreibung = `Windows-Vorlage von Alfred (I8a): ${variante}, Abbild ${abbild.index} „${einzeilig(abbild.name)}“ Build ${einzeilig(abbild.build ?? '?')}, ISO ${iso}, VirtIO ${virtioIso} (${ordner}), Cloudbase-Init ${CLOUDBASE_URL.exec(cloudbase)![1]} (SHA-256 ${r.cloudbaseSha256.slice(0, 16)}…), gebaut ${new Date().toISOString().slice(0, 10)}${variante === 'win11-pro' ? `, ${lizenzHinweis(variante)}` : ''}`;
    const konfig = windowsBauKonfig({ vmid, name, storage, windowsIso: iso, virtioIso, antwortIso: antwort, beschreibung, ...(machine ? { machine } : {}), ...(typeof input.disk_size === 'number' ? { groesseGb: input.disk_size } : {}), ...(typeof input.memory === 'number' ? { memory: input.memory } : {}), ...(typeof input.cores === 'number' ? { cores: input.cores } : {}), ...(typeof input.bridge === 'string' ? { bridge: input.bridge } : {}), ...(typeof input.vlan_tag === 'number' ? { vlan: input.vlan_tag } : {}) });
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu`, konfig), 300_000, 'Bau-VM anlegen');
    this.vmCache = null;
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/status/start`, {}), 120_000, 'Starten');
    // „Press any key to boot from CD or DVD“: nur im kurzen Fenster der Boot-Abfrage Eingabe senden. Ruling R37 (I8e L6): vorher 30 s
    // lang — spätere Enter landeten im schon gestarteten Setup auf „Abbrechen“ (Realfall 9110/9111: Rückfrage „quit?“, Setup stand)
    for (let i = 0; i < BOOT_TASTEN.anzahl; i++) {
      await this.api('PUT', `/nodes/${node}/qemu/${vmid}/sendkey`, { key: 'ret' }).catch(() => undefined);
      await new Promise(res => setTimeout(res, BOOT_TASTEN.abstandMs));
    }
    return { success: true, data: { vmid, node, name, variante, abbild: { index: abbild.index, name: abbild.name, build: abbild.build }, antwortIso: antwort, machine, virtioOrdner: ordner, cloudbaseSha256: r.cloudbaseSha256 }, display: `Windows-Installation läuft: ${name} (VMID ${vmid}) auf ${node}, ${abbild.name} Build ${abbild.build ?? '?'}, Maschine ${machine ?? 'q35'} — die VM schaltet sich nach sysprep selbst aus (meist 45–150 min, OpenSSH aus Windows Update braucht oft lange)${variante === 'win11-pro' ? `; ${lizenzHinweis(variante)}` : ''}` };
  }

  /** Einrichtungsprotokoll der Bau-VM über den Gast-Agenten (gibt es erst nach den Gast-Werkzeugen) */
  private async windowsBuildLog(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm) return { success: false, error: `VMID ${vmid} nicht gefunden` };
    const lesen = (datei: string) => this.get<{ content?: string; truncated?: boolean }>(`/nodes/${vm.node}/qemu/${vmid}/agent/file-read?file=${encodeURIComponent(datei)}`).then(r => String(r.content ?? ''));
    try {
      // Ruling R37 (I8e L6): das Transkript ist während des Laufs gesperrt — die Marken kommen aus der Statusdatei (ältere Bauten: nur Transkript)
      const [status, transkript] = await Promise.allSettled([lesen(SETUP_STATUS_DATEI), lesen('C:\\Windows\\Temp\\alfred-setup.log')]);
      if (status.status === 'rejected' && transkript.status === 'rejected') throw transkript.reason;
      const t = transkript.status === 'fulfilled' ? transkript.value : '';
      const quelle = status.status === 'fulfilled' ? status.value : t;
      const marken = quelle.split(/\r?\n/).map(z => z.replace(/^\uFEFF/, '')).filter(z => /^(\S+ )?ALFRED:/.test(z)).join('\n');
      // Ruling R35 (I8e L6): auch hier abholen (Bau ohne Warteschritt)
      const m = await this.medienAbholen(vm.node, vmid, vm.name ?? String(vmid)).catch(() => undefined);
      return { success: true, data: { marken, ende: t.slice(-3000), ...(m ? { medienpruefung: m.zeile } : {}) }, display: `Einrichtungsprotokoll ${vm.name ?? vmid}:\n${marken || '(noch keine Schritte)'}${m ? `\n${m.zeile}` : ''}\n…\n${t ? t.slice(-1500) : '(Transkript während des Laufs gesperrt)'}` };
    } catch (err) {
      return { success: false, error: `Protokoll nicht lesbar (${(err as Error).message.slice(0, 120)}) — vor der Installation der Gast-Werkzeuge antwortet der Agent nicht; Konsole in Proxmox ansehen` };
    }
  }

  /** Bau abschließen: VM aus, CDs und Antwort-ISO weg, Konfigurationslaufwerk für Cloudbase-Init, dann Vorlage */
  private async finishWindowsTemplate(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid); const name = String(input.vm_name ?? '').trim();
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm) return { success: false, error: `VMID ${vmid} nicht gefunden` };
    if (vm.name !== name) return { success: false, error: `VMID ${vmid} heißt „${vm.name}“, nicht „${name}“` };
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    if (!String(cfg.description ?? '').startsWith('Windows-Vorlage von Alfred (I8a)')) return { success: false, error: `${name} ist keine Windows-Bau-VM von Alfred` };
    if (cfg.template) return { success: true, data: { vmid, name, node: vm.node, template: true, vorhanden: true }, display: `${name} ist schon eine Vorlage` };
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    if (st.status !== 'stopped') {
      // Ruling R35 (I8e L6): bei fehlgeschlagener Medienprüfung bleibt die VM an — hier das Prüfergebnis melden
      const m = st.status === 'running' ? await this.medienAbholen(vm.node, vmid, name).catch(() => undefined) : undefined;
      if (m && !m.ok) return { success: false, data: { vmid, name, medienpruefung: m.zeile, fehler: m.fehler }, error: `Medienprüfung fehlgeschlagen — kein sysprep, keine Vorlage, die VM bleibt an: ${m.zeile}` };
      return { success: false, error: `${name} läuft noch (${st.status}) — Installation/sysprep nicht fertig; windows_build_log zeigt den Stand${m ? ` (${m.zeile})` : ''}` };
    }
    // Ruling R35 (I8e L6): fail-closed — nur mit festgehaltener, bestandener Medienprüfung wird die Bau-VM zur Vorlage
    const medien = bewerteMedienpruefung(medienAusBeschreibung(String(cfg.description ?? '')), name, varianteAusBeschreibung(String(cfg.description ?? '')));
    if (!medien.ok) return { success: false, data: { vmid, name, medienpruefung: medien.zeile, fehler: medien.fehler }, error: `${medien.zeile} — keine Vorlage (Ruling R35: fail-closed; neu bauen)` };
    const antwort = Object.values(cfg).map(String).map(v => /^(local:iso\/alfred-antwort-\d+\.iso)/.exec(v)?.[1]).find(Boolean);
    const cds = Object.keys(cfg).filter(k => /^(ide|sata)\d+$/.test(k) && String(cfg[k]).includes('media=cdrom'));
    const storage = /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1];
    await this.post(`/nodes/${vm.node}/qemu/${vmid}/config`, { ...(cds.length ? { delete: cds.join(',') } : {}), boot: 'order=scsi0', ...(storage ? { ide0: `${storage}:cloudinit` } : {}) });
    if (antwort) await this.deleteIso({ volid: antwort, node: vm.node }).catch(() => undefined);
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/template`, {}), 300_000, 'zur Vorlage machen');
    this.vmCache = null;
    return { success: true, data: { vmid, name, node: vm.node, template: true, entfernteCds: cds, antwortIsoEntfernt: antwort ?? null, medienpruefung: medien.zeile }, display: `✅ Windows-Vorlage ${name} (VMID ${vmid}) fertig: CDs ${cds.join(', ') || '-'} entfernt, Antwort-ISO ${antwort ? 'gelöscht' : '-'}, Konfigurationslaufwerk für Cloudbase-Init angelegt\n${medien.zeile}` };
  }

  /**
   * Ruling R35 (I8e L6) — Ergebnis der Medienprüfung einer laufenden Bau-VM abholen: aus dem Gast lesen (Gast-Agent), in der
   * VM-Beschreibung festhalten (nach sysprep ist die VM aus, dann ist nur sie lesbar) und erst danach sysprep freigeben (Marke im Gast).
   * Nur Alfreds Bau-VMs (Beschreibung „Windows-Vorlage von Alfred (I8a)“, keine Vorlage); sonst undefined. Fehlschläge werden
   * festgehalten, aber nie freigegeben. Idempotent: ist das Ergebnis schon festgehalten, nur erneut bewerten (und bestanden freigeben).
   */
  private async medienAbholen(node: string, vmid: number, name: string): Promise<MedienErgebnis | undefined> {
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    const beschreibung = String(cfg?.description ?? '');
    if (!beschreibung.startsWith('Windows-Vorlage von Alfred (I8a)') || cfg.template) return undefined;
    const variante = varianteAusBeschreibung(beschreibung);
    const freigeben = () => this.post(`/nodes/${node}/qemu/${vmid}/agent/file-write`, { file: MEDIEN_ABGEHOLT, content: Buffer.from(`abgeholt ${new Date().toISOString()}\r\n`, 'utf8').toString('base64'), encode: 0 });
    const schon = medienAusBeschreibung(beschreibung);
    if (schon !== undefined) {
      const m = bewerteMedienpruefung(schon, name, variante);
      if (m.ok) await freigeben().catch(() => undefined);
      return m;
    }
    let roh: string;
    try { roh = String((await this.get<{ content?: string }>(`/nodes/${node}/qemu/${vmid}/agent/file-read?file=${encodeURIComponent(MEDIEN_DATEI)}`))?.content ?? ''); }
    catch { return undefined; } // noch kein Ergebnis oder der Gast-Agent läuft noch nicht
    const m = bewerteMedienpruefung(roh, name, variante);
    if (!m.json) return undefined; // unvollständig gelesen — beim nächsten Abfragen erneut
    if (m.json.length > 6000) return { ...m, ok: false, zeile: `MEDIEN_NICHT_BELEGT ${name}: Ergebnis zu groß für die VM-Beschreibung` };
    await this.api('PUT', `/nodes/${node}/qemu/${vmid}/config`, { description: `${beschreibung}\n${MEDIEN_MARKE}${m.json}` });
    if (m.ok) await freigeben();
    return m;
  }

  /**
   * Ruling R35 (I8e L6) — lesende Medienprüfung auf einer laufenden Windows-VM (z. B. Klone aus Vorlagen ohne Prüfung beim Bau):
   * dieselbe Prüflogik wie vor sysprep, Cloudbase-Init als installiertes Programm; nichts wird verändert. Fail-closed.
   */
  private async windowsMedienPruefen(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm || vm.type !== 'qemu') return { success: false, error: `QEMU-VM ${vmid} nicht gefunden` };
    const name = vm.name ?? String(vmid);
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    if (st.status !== 'running') return { success: false, error: `MEDIEN_NICHT_BELEGT ${name}: VM läuft nicht (${st.status ?? '?'}) — Prüfung braucht den Gast-Agenten` };
    const cfg = await this.get<{ description?: string }>(`/nodes/${vm.node}/qemu/${vmid}/config`).catch(() => ({} as { description?: string }));
    const variante = varianteAusBeschreibung(String(cfg.description ?? ''));
    // Sicherheitsprüfung: nur Windows-VMs aus Alfreds Vorlagen (Variante in der Beschreibung), nie VM 100/137 (Owner: kein Fernzugang)
    if (MEDIEN_GESPERRT.has(vmid)) return { success: false, error: `${name}: keine Gast-Ausführung auf VM ${vmid} (Owner-Regel)` };
    if (!variante) return { success: false, error: `MEDIEN_NICHT_BELEGT ${name}: keine Windows-VM aus Alfreds Vorlagen (Variante in der Beschreibung fehlt)` };
    let roh: string | undefined;
    try {
      const r = await this.gastPowershell(vmid, name, medienPruefSkript(), undefined, 180_000);
      roh = r.stdout.split(/\r?\n/).reverse().find(z => z.startsWith('ALFRED_MEDIEN '))?.slice('ALFRED_MEDIEN '.length);
      // Ruling R41 — ohne Ergebniszeile die Ursache aus dem Gast nennen (Realfall a85c5937: Meldung ohne Exit-Code und Fehlertext)
      if (roh === undefined) return { success: false, error: `MEDIEN_NICHT_BELEGT ${name}: kein Ergebnis der Medienprüfung (Ruling R35) — PowerShell Exit ${r.code}: ${gastGrund(r.stderr || r.stdout)}` };
    } catch (err) {
      return { success: false, error: `MEDIEN_NICHT_BELEGT ${name}: Gast-Agent (${(err as Error).message.slice(0, 160)})` };
    }
    const m = bewerteMedienpruefung(roh, name, variante);
    const data = { vmid, name, node: vm.node, variante: variante ?? null, ok: m.ok, fehler: m.fehler, medienpruefung: m.zeile, ergebnis: m.json ? JSON.parse(m.json) as unknown : null };
    return m.ok ? { success: true, data, display: m.zeile } : { success: false, data, error: m.zeile };
  }

  /**
   * Ruling R44 — Windows-Lizenz einer VM aus Alfreds Vorlagen lesen (windows_lizenz) bzw. online aktivieren (windows_aktivieren) über den
   * Gast-Agenten. Aktivieren braucht befristet Internet zu den Microsoft-Aktivierungszielen (443) — im Change vorher eine TEMP-Freigabe.
   * Ergebnis „WINDOWS_LIZENZIERT …, gültig bis …“ oder Fehlschlag „WINDOWS_NICHT_LIZENZIERT …“ (fail-closed).
   */
  private async windowsLizenz(input: Record<string, unknown>, aktivieren: boolean): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm || vm.type !== 'qemu') return { success: false, error: `QEMU-VM ${vmid} nicht gefunden` };
    const name = vm.name ?? String(vmid);
    if (MEDIEN_GESPERRT.has(vmid)) return { success: false, error: `${name}: keine Gast-Ausführung auf VM ${vmid} (Owner-Regel)` };
    const cfg = await this.get<{ description?: string }>(`/nodes/${vm.node}/qemu/${vmid}/config`).catch(() => ({} as { description?: string }));
    if (!varianteAusBeschreibung(String(cfg.description ?? ''))) return { success: false, error: `WINDOWS_NICHT_LIZENZIERT ${name}: keine Windows-VM aus Alfreds Vorlagen (Variante in der Beschreibung fehlt)` };
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    if (st.status !== 'running') return { success: false, error: `WINDOWS_NICHT_LIZENZIERT ${name}: VM läuft nicht (${st.status ?? '?'}) — Lizenz nur über den Gast-Agenten lesbar` };
    let roh: string | undefined;
    try {
      const r = await this.gastPowershell(vmid, name, lizenzSkript(aktivieren), undefined, aktivieren ? 240_000 : 90_000);
      roh = r.stdout.split(/\r?\n/).reverse().find(z => z.startsWith('ALFRED_LIZENZ '))?.slice('ALFRED_LIZENZ '.length);
      if (roh === undefined) return { success: false, error: `WINDOWS_NICHT_LIZENZIERT ${name}: kein Ergebnis der Lizenzabfrage — PowerShell Exit ${r.code}: ${gastGrund(r.stderr || r.stdout)}` };
    } catch (err) {
      return { success: false, error: `WINDOWS_NICHT_LIZENZIERT ${name}: Gast-Agent (${(err as Error).message.slice(0, 160)})` };
    }
    const l = bewerteLizenz(roh, name, aktivieren);
    const data = { vmid, name, node: vm.node, lizenziert: l.ok, status: l.status ?? null, bis: l.bis ?? null, aktiviertJetzt: l.aktiviertJetzt ?? false };
    return l.ok ? { success: true, data, display: l.text } : { success: false, data, error: l.text };
  }

  /**
   * I8a — neue Windows-VM aus einer Windows-Vorlage: Klon, Benutzerdaten (Host-Schlüssel von Alfred, Anmeldeschlüssel, Kennwort aus
   * dem Tresor) über das Konfigurationslaufwerk, feste IP; Fernzugang (Windows) + CMDB; danach Snippet und Laufwerk weg.
   */
  private async provisionWindowsVm(input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.fabrik?.kennwortSichern) return { success: false, error: 'Windows-Fabrik ist nicht eingerichtet (Tresor/Fernzugriff fehlt)' };
    const name = String(input.hostname ?? ''); const ip = String(input.ip ?? ''); const ersatz = await this.vorlageErsetzen(input); const tpl = ersatz.vmid;
    if (!VM_NAME.test(name) || name.length > 15) return { success: false, error: 'hostname: Kleinbuchstaben, Ziffern, -, höchstens 15 Zeichen (Windows-Computername)' };
    if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(ip) || typeof input.gateway !== 'string') return { success: false, error: 'ip als CIDR (z. B. 10.203.28.5/28) und gateway angeben' };
    try { zusatzPlatten(input); } catch (err) { return { success: false, error: (err as Error).message }; }
    const alle = await this.getAllVms();
    const vorlage = alle.find(v => v.vmid === tpl);
    if (!vorlage) return { success: false, error: `Vorlage ${tpl} gibt es nicht` };
    const tplCfg = await this.get<{ description?: string; template?: number }>(`/nodes/${vorlage.node}/qemu/${tpl}/config`);
    const variante = /Windows-Vorlage von Alfred \(I8a\): ([\w-]+),/.exec(String(tplCfg.description ?? ''))?.[1];
    if (!tplCfg.template || !istWinVariante(variante)) return { success: false, error: `${tpl} ist keine Windows-Vorlage von Alfred` };
    if (alle.some(v => v.name === name)) return { success: false, error: `Name ${name} ist in Proxmox vergeben` };
    const nackt = ip.replace(/\/\d+$/, '');
    const hindernisse = await this.fabrik.vorpruefung({ name, ip: nackt });
    if (hindernisse.length) return { success: false, error: hindernisse.join('; ') };
    const node = (input.node as string) ?? vorlage.node;
    const vmid = typeof input.new_vmid === 'number' ? input.new_vmid : parseInt(String(await this.get('/cluster/nextid')), 10);
    if (!(await this.vmidFrei(vmid))) return { success: false, error: `VMID ${vmid} ist vergeben` };
    const clone: Record<string, unknown> = { newid: vmid, name, full: 1, target: node };
    // Realfall 3103ec4c (09.11.): wie v1644 bei Linux — in einen lokalen Speicher eines anderen Nodes klont Proxmox nicht
    // („storage 'data2-pve1' is not available on node 'pve'“). Dann auf den gemeinsamen Speicher der Vorlage an den Ziel-Node
    // klonen und System-, EFI- und TPM-Platte danach verschieben.
    const wunsch = typeof input.storage === 'string' && input.storage ? input.storage : undefined;
    let verschiebenNach: string | undefined;
    if (wunsch) {
      const st = await this.get<{ type?: string; shared?: number }>(`/storage/${encodeURIComponent(wunsch)}`).catch(() => ({} as { type?: string; shared?: number }));
      const gemeinsam = !!st.shared || ['rbd', 'cephfs', 'nfs', 'cifs', 'glusterfs', 'iscsi', 'iscsidirect', 'pbs'].includes(String(st.type ?? ''));
      if (node !== vorlage.node && !gemeinsam) verschiebenNach = wunsch; else clone.storage = wunsch;
    }
    const schritte: string[] = [];
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vorlage.node}/qemu/${tpl}/clone`, clone), 1_800_000, 'Klonen');
    this.vmCache = null;
    schritte.push(`VM ${name} (VMID ${vmid}) aus Windows-Vorlage ${tpl} (${variante}) auf ${node} geklont${ersatz.hinweis}`);
    if (verschiebenNach) {
      const vorher = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
      const platten = ['scsi0', 'efidisk0', 'tpmstate0'].filter(k => typeof vorher[k] === 'string' && !String(vorher[k]).startsWith(`${verschiebenNach}:`));
      for (const disk of platten) await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/move_disk`, { disk, storage: verschiebenNach, delete: 1 }), 1_800_000, `Platte ${disk} verschieben`);
      const nachher = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
      const falsch = platten.filter(k => !String(nachher[k] ?? '').startsWith(`${verschiebenNach}:`));
      if (falsch.length) return { success: false, error: `${falsch.join(', ')} von ${name} liegt nach dem Verschieben nicht auf ${verschiebenNach}`, data: { vmid, name, node, ip } };
      schritte.push(`${platten.join(', ')} nach ${verschiebenNach} auf ${node} verschoben (über den gemeinsamen Speicher der Vorlage geklont)`);
    }
    const hs = await this.fabrik.hostSchluessel();
    const kennwort = zufallsKennwort(n => randomBytes(n));
    const tresorName = await this.fabrik.kennwortSichern(name, kennwort);
    schritte.push(`Kennwort für alfred${variante === 'win11' || variante === 'win11-pro' ? '' : ' und Administrator'} im Tresor (${tresorName})`);
    // v1745 (Owner 01.11.: eigener Zugang) — Konto des Owners (Standard „madh“, leer = keins) mit eigenem Kennwort, dazu sein SSH-Schlüssel
    const ownerName = typeof input.owner_konto === 'string' ? input.owner_konto.trim().toLowerCase() : 'madh';
    const ownerKonto = ownerName ? { name: ownerName, kennwort: zufallsKennwort(n => randomBytes(n)) } : undefined;
    if (ownerKonto) schritte.push(`Konto ${ownerKonto.name} (Administrator), Kennwort im Tresor (${await this.fabrik.kennwortSichern(name, ownerKonto.kennwort, ownerKonto.name)})`);
    const ownerSchluessel = await this.fabrik.ownerSchluessel?.().catch(() => undefined);
    const weitere = [...(typeof input.ssh_public_key === 'string' && input.ssh_public_key.trim() ? [input.ssh_public_key.trim()] : []), ...(ownerSchluessel ? [ownerSchluessel.trim()] : [])];
    if (ownerSchluessel) schritte.push('dein SSH-Schlüssel eingetragen');
    if (input.rdp === true) schritte.push('Remotedesktop eingeschaltet (nur mit Netzwerkebenen-Authentifizierung)');
    const daten = windowsBenutzerDaten({ variante, hostname: name, alfredSchluessel: await this.fabrik.alfredSchluessel(), weitereSchluessel: weitere, hostPrivat: hs.privat, hostOeffentlich: hs.oeffentlich, kennwort, ...(ownerKonto ? { ownerKonto } : {}), ...(input.rdp === true ? { rdp: true } : {}) });
    const sp = await this.get<{ path?: string }>('/storage/local');
    const pfad = `${sp.path ?? '/var/lib/vz'}/snippets/${snippetDatei(vmid)}`;
    await this.fabrik.snippetSchreiben(node, pfad, daten);
    try {
      const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
      const konfig: Record<string, unknown> = {
        cicustom: `user=local:snippets/${snippetDatei(vmid)}`, citype: 'configdrive2', ipconfig0: `ip=${ip},gw=${input.gateway}`, agent: 'enabled=1',
        description: `Angelegt von Alfred (I8a) aus Windows-Vorlage ${tpl} (${variante}) am ${new Date().toISOString().slice(0, 10)}. Host-Schlüssel ${hs.oeffentlich.split(' ')[1]?.slice(0, 16)}…, Kennwort im Tresor ${tresorName}`,
      };
      // Konfigurationslaufwerk (Cloudbase-Init) — Vorlagen aus finish_windows_template haben es, sonst anlegen
      if (!Object.values(cfg).some(v => String(v).includes('cloudinit'))) { const st = /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1]; if (st) konfig.ide0 = `${st}:cloudinit`; }
      if (typeof input.nameserver === 'string' && input.nameserver.trim()) konfig.nameserver = input.nameserver.trim();
      if (typeof input.memory === 'number') konfig.memory = input.memory;
      if (typeof input.cores === 'number') konfig.cores = input.cores;
      if (input.bridge || input.vlan_tag) konfig.net0 = `virtio,bridge=${(input.bridge as string) ?? 'vmbr0'}${input.vlan_tag ? `,tag=${input.vlan_tag as number}` : ''}`;
      await this.post(`/nodes/${node}/qemu/${vmid}/config`, konfig);
      if (typeof input.disk_size === 'number' && input.disk_size > 0) await this.aufgabeOderFehler(await this.api<string>('PUT', `/nodes/${node}/qemu/${vmid}/resize`, { disk: 'scsi0', size: `${Math.floor(input.disk_size)}G` }), 120_000, 'Platte vergrößern');
      // I8c — zweite Platte (z. B. Systemstatus-Sicherung eines DC); Windows sieht sie roh, Einrichten macht der AD-Baustein
      // I8d — mehrere Datenplatten (SQL: D/L/T/B, fs01: W/S) als scsi1…scsiN; Windows sieht sie roh, Einrichten macht windows_cluster platten_einrichten
      const zusatz = zusatzPlatten(input);
      if (zusatz.length) {
        const st = (typeof input.storage === 'string' && input.storage) || /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1];
        if (!st) throw new Error('Speicher für die Zusatzplatten unbekannt (storage angeben)');
        const neu: Record<string, string> = {};
        zusatz.forEach((gb, i) => { neu[`scsi${i + 1}`] = `${st}:${gb},discard=on,iothread=1,ssd=1`; });
        await this.post(`/nodes/${node}/qemu/${vmid}/config`, neu);
        schritte.push(`${zusatz.length === 1 ? 'zweite Platte' : `${zusatz.length} Zusatzplatten`} ${zusatz.map((gb, i) => `scsi${i + 1} ${gb} GB`).join(', ')} (${st})`);
      }
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/status/start`, {}), 120_000, 'Starten');
      schritte.push(`gestartet mit ${ip}; Windows richtet sich ein (Name, Netz, Schlüssel) — mit Neustart`);
      // Ruling R40 — erst SSH, wenn der Gast-Agent Alfreds Host-Schlüssel in der VM bestätigt (sonst sperrt der erste Kontakt den Zugang)
      const hk = await this.windowsHostSchluesselAbwarten(vmid, node, hs.oeffentlich, WIN_SCHLUESSEL_WARTEN_MS, () => this.windowsEinrichtungNachholen(vmid, node));
      schritte.push(hk.meldung);
      if (!hk.ok) return { success: false, error: schritte.join('\n'), data: { vmid, name, node, ip: nackt } };
      const a = await this.fabrik.anmelden({ name, ip: nackt, node, vmid, hostSchluessel: hs.oeffentlich, vorlage: tpl, zeitlimitMs: 1_800_000, system: 'windows', nachholen: () => this.windowsEinrichtungNachholen(vmid, node) });
      schritte.push(a.meldung);
      if (!a.ok) return { success: false, error: schritte.join('\n'), data: { vmid, name, node, ip: nackt } };
      const ga = await this.warteAufAgent(vmid, node, AGENT_WARTEN_MS);
      schritte.push(ga.meldung);
      if (!ga.ok) return { success: false, error: schritte.join('\n'), data: { vmid, name, node, ip: nackt } };
    } finally {
      await this.fabrik.snippetEntfernen(node, pfad).catch(() => undefined);
      await this.cloudInitLoesen(node, vmid);
    }
    schritte.push('Benutzerdaten-Snippet entfernt, Konfigurationslaufwerk vorgemerkt');
    return { success: true, data: { vmid, name, node, ip: nackt, vorlage: tpl, variante, tresor: tresorName, hostSchluessel: hs.oeffentlich }, display: schritte.map(x => `- ${x}`).join('\n') };
  }


  /**
   * v1810 — Offline-Root-CA (Vorhaben 3bb8c058): Windows-VM aus der Vorlage OHNE jede Netzwerkkarte. net0 der Vorlage wird vor dem
   * ersten Start entfernt (die VM hatte nie ein Netz), Autostart aus; Einrichtung (Name, Kennwort) über das Konfigurationslaufwerk,
   * Nachweis über den QEMU-Gastagenten (Rechnername). Kein Fernzugang — verwaltet wird nur über den Gastagenten. Rückweg delete_vm.
   */
  private async provisionWindowsOffline(input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.fabrik?.kennwortSichern) return { success: false, error: 'Windows-Fabrik ist nicht eingerichtet (Tresor fehlt)' };
    const name = String(input.hostname ?? ''); const ersatz = await this.vorlageErsetzen(input); const tpl = ersatz.vmid;
    if (!VM_NAME.test(name) || name.length > 15) return { success: false, error: 'hostname: Kleinbuchstaben, Ziffern, -, höchstens 15 Zeichen (Windows-Computername)' };
    if (input.ip || input.gateway || input.bridge || input.vlan_tag) return { success: false, error: 'provision_windows_offline legt eine VM OHNE Netz an — keine ip/gateway/bridge/vlan_tag angeben' };
    try { zusatzPlatten(input); } catch (err) { return { success: false, error: (err as Error).message }; }
    const alle = await this.getAllVms();
    const vorlage = alle.find(v => v.vmid === tpl);
    if (!vorlage) return { success: false, error: `Vorlage ${tpl} gibt es nicht` };
    const tplCfg = await this.get<{ description?: string; template?: number }>(`/nodes/${vorlage.node}/qemu/${tpl}/config`);
    const variante = /Windows-Vorlage von Alfred \(I8a\): ([\w-]+),/.exec(String(tplCfg.description ?? ''))?.[1];
    if (!tplCfg.template || !istWinVariante(variante)) return { success: false, error: `${tpl} ist keine Windows-Vorlage von Alfred` };
    if (alle.some(v => v.name === name)) return { success: false, error: `Name ${name} ist in Proxmox vergeben` };
    const node = (input.node as string) ?? vorlage.node;
    const vmid = typeof input.new_vmid === 'number' ? input.new_vmid : parseInt(String(await this.get('/cluster/nextid')), 10);
    if (!(await this.vmidFrei(vmid))) return { success: false, error: `VMID ${vmid} ist vergeben` };
    const clone: Record<string, unknown> = { newid: vmid, name, full: 1, target: node };
    const wunsch = typeof input.storage === 'string' && input.storage ? input.storage : undefined;
    let verschiebenNach: string | undefined;
    if (wunsch) {
      const st = await this.get<{ type?: string; shared?: number }>(`/storage/${encodeURIComponent(wunsch)}`).catch(() => ({} as { type?: string; shared?: number }));
      const gemeinsam = !!st.shared || ['rbd', 'cephfs', 'nfs', 'cifs', 'glusterfs', 'iscsi', 'iscsidirect', 'pbs'].includes(String(st.type ?? ''));
      if (node !== vorlage.node && !gemeinsam) verschiebenNach = wunsch; else clone.storage = wunsch;
    }
    const schritte: string[] = [];
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vorlage.node}/qemu/${tpl}/clone`, clone), 1_800_000, 'Klonen');
    this.vmCache = null;
    schritte.push(`VM ${name} (VMID ${vmid}) aus Windows-Vorlage ${tpl} (${variante}) auf ${node} geklont${ersatz.hinweis}`);
    // Netzwerkkarten SOFORT entfernen — vor jeder weiteren Einstellung und vor dem ersten Start
    const roh = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    const karten = Object.keys(roh).filter(k => /^net\d+$/.test(k));
    await this.post(`/nodes/${node}/qemu/${vmid}/config`, { ...(karten.length ? { delete: karten.join(',') } : {}), onboot: 0 });
    const ohne = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    if (Object.keys(ohne).some(k => /^net\d+$/.test(k))) return { success: false, error: `VMID ${vmid}: Netzwerkkarten ließen sich nicht entfernen — VM NICHT gestartet`, data: { vmid, name, node } };
    schritte.push(`Netzwerkkarten entfernt (${karten.join(', ') || 'keine vorhanden'}), Autostart aus — die VM hatte nie ein Netz`);
    if (verschiebenNach) {
      const platten = ['scsi0', 'efidisk0', 'tpmstate0'].filter(k => typeof ohne[k] === 'string' && !String(ohne[k]).startsWith(`${verschiebenNach}:`));
      for (const disk of platten) await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/move_disk`, { disk, storage: verschiebenNach, delete: 1 }), 1_800_000, `Platte ${disk} verschieben`);
      schritte.push(`${platten.join(', ')} nach ${verschiebenNach} verschoben`);
    }
    const hs = await this.fabrik.hostSchluessel();
    const kennwort = zufallsKennwort(n => randomBytes(n));
    const tresorName = await this.fabrik.kennwortSichern(name, kennwort);
    schritte.push(`Kennwort für alfred${variante === 'win11' || variante === 'win11-pro' ? '' : ' und Administrator'} im Tresor (${tresorName}) — Anmeldung nur an der Konsole`);
    const ownerName = typeof input.owner_konto === 'string' ? input.owner_konto.trim().toLowerCase() : 'madh';
    const ownerKonto = ownerName ? { name: ownerName, kennwort: zufallsKennwort(n => randomBytes(n)) } : undefined;
    if (ownerKonto) schritte.push(`Konto ${ownerKonto.name} (Administrator), Kennwort im Tresor (${await this.fabrik.kennwortSichern(name, ownerKonto.kennwort, ownerKonto.name)})`);
    const daten = windowsBenutzerDaten({ variante, hostname: name, alfredSchluessel: await this.fabrik.alfredSchluessel(), weitereSchluessel: [], hostPrivat: hs.privat, hostOeffentlich: hs.oeffentlich, kennwort, ...(ownerKonto ? { ownerKonto } : {}) });
    const sp = await this.get<{ path?: string }>('/storage/local');
    const pfad = `${sp.path ?? '/var/lib/vz'}/snippets/${snippetDatei(vmid)}`;
    await this.fabrik.snippetSchreiben(node, pfad, daten);
    try {
      const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
      const konfig: Record<string, unknown> = {
        cicustom: `user=local:snippets/${snippetDatei(vmid)}`, citype: 'configdrive2', agent: 'enabled=1', onboot: 0,
        description: `OFFLINE (netzlos) — angelegt von Alfred aus Windows-Vorlage ${tpl} (${variante}) am ${new Date().toISOString().slice(0, 10)}. Keine Netzwerkkarte hinzufügen; Verwaltung nur über den QEMU-Gastagenten. Kennwort im Tresor ${tresorName}`,
      };
      if (!Object.values(cfg).some(v => String(v).includes('cloudinit'))) { const st = /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1]; if (st) konfig.ide0 = `${st}:cloudinit`; }
      if (typeof input.memory === 'number') konfig.memory = input.memory;
      if (typeof input.cores === 'number') konfig.cores = input.cores;
      await this.post(`/nodes/${node}/qemu/${vmid}/config`, konfig);
      if (typeof input.disk_size === 'number' && input.disk_size > 0) await this.aufgabeOderFehler(await this.api<string>('PUT', `/nodes/${node}/qemu/${vmid}/resize`, { disk: 'scsi0', size: `${Math.floor(input.disk_size)}G` }), 120_000, 'Platte vergrößern');
      const zusatz = zusatzPlatten(input);
      if (zusatz.length) {
        const st = (typeof input.storage === 'string' && input.storage) || /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1];
        if (!st) throw new Error('Speicher für die Zusatzplatten unbekannt (storage angeben)');
        const neuPl: Record<string, string> = {};
        zusatz.forEach((gb, i) => { neuPl[`scsi${i + 1}`] = `${st}:${gb},discard=on,iothread=1,ssd=1`; });
        await this.post(`/nodes/${node}/qemu/${vmid}/config`, neuPl);
        schritte.push(`${zusatz.length} Zusatzplatte(n) ${zusatz.map((gb, i) => `scsi${i + 1} ${gb} GB`).join(', ')} (${st})`);
      }
      const vorStart = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
      if (Object.keys(vorStart).some(k => /^net\d+$/.test(k))) return { success: false, error: `VMID ${vmid}: vor dem Start ist doch eine Netzwerkkarte konfiguriert — NICHT gestartet`, data: { vmid, name, node } };
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/status/start`, {}), 120_000, 'Starten');
      schritte.push('gestartet ohne Netz; Windows richtet sich über das Konfigurationslaufwerk ein (Name, Konten) — mit Neustart');
      // Nachweis: Gastagent antwortet UND meldet den neuen Rechnernamen (Cloudbase-Init benennt um und startet neu)
      const ende = Date.now() + 2_400_000; let letzter = ''; let fertig = false;
      while (Date.now() < ende) {
        await new Promise(r => setTimeout(r, AGENT_ABSTAND_MS));
        try {
          const h = await this.get<{ result?: { 'host-name'?: string } }>(`/nodes/${node}/qemu/${vmid}/agent/get-host-name`);
          letzter = String(h.result?.['host-name'] ?? '');
          if (letzter.toLowerCase() === name.toLowerCase()) { fertig = true; break; }
        } catch (err) { letzter = `Agent: ${(err as Error).message.slice(0, 80)}`; }
      }
      if (!fertig) return { success: false, error: `${schritte.join('\n')}\nRechnername nach 40 min nicht „${name}“ (zuletzt: ${letzter || '—'})`, data: { vmid, name, node } };
      schritte.push(`Gastagent antwortet, Rechnername ${letzter}`);
    } finally {
      await this.fabrik.snippetEntfernen(node, pfad).catch(() => undefined);
      await this.cloudInitLoesen(node, vmid);
    }
    const nach = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    const netze = Object.keys(nach).filter(k => /^net\d+$/.test(k));
    if (netze.length) return { success: false, error: `VMID ${vmid}: nach der Einrichtung Netzwerkkarte(n) ${netze.join(', ')} vorhanden`, data: { vmid, name, node } };
    schritte.push('Benutzerdaten-Snippet entfernt; keine Netzwerkkarte, kein Autostart (nachgelesen)');
    return { success: true, data: { vmid, name, node, netzlos: true, onboot: Number(nach.onboot ?? 0), vorlage: tpl, variante, tresor: tresorName }, display: `✅ ${name} (VMID ${vmid}) netzlos auf ${node} — Rückweg delete_vm\n${schritte.map(x => `- ${x}`).join('\n')}` };
  }

  /** v1810 — lesend: hat die VM wirklich kein Netz, keinen Autostart, antwortet der Agent, und welche Sicherungsjobs erfassen sie? */
  private async offlineIsolationPruefen(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid); const erwartet = String(input.vm_name ?? '').trim();
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm || vm.type !== 'qemu') return { success: false, error: `QEMU-VM ${vmid} nicht gefunden` };
    if (erwartet && vm.name !== erwartet) return { success: false, error: `VMID ${vmid} heißt ${vm.name ?? '?'}, nicht ${erwartet}` };
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    const nics = Object.keys(cfg).filter(k => /^net\d+$/.test(k));
    const medien = Object.entries(cfg).filter(([k, v]) => /^(ide|sata|scsi)\d+$/.test(k) && /media=cdrom/.test(String(v)) && !/^none/.test(String(v))).map(([k, v]) => `${k}=${String(v).split(',')[0]}`);
    const jobs = ((await this.get<Array<{ id?: string; enabled?: number | string; all?: number; vmid?: string; exclude?: string }>>('/cluster/backup')) ?? [])
      .filter(j => String(j.enabled ?? '1') !== '0')
      .filter(j => j.all ? !String(j.exclude ?? '').split(',').includes(String(vmid)) : String(j.vmid ?? '').split(',').includes(String(vmid)))
      .map(j => String(j.id ?? '?'));
    let agent = false;
    if (st.status === 'running') { try { await this.post(`/nodes/${vm.node}/qemu/${vmid}/agent/ping`, {}); agent = true; } catch { agent = false; } } // v1811: Proxmox verlangt POST für agent/ping
    const ok = nics.length === 0 && Number(cfg.onboot ?? 0) === 0;
    const data = { vmid, name: vm.name, node: vm.node, nics, onboot: Number(cfg.onboot ?? 0), status: st.status, agent, wechselmedien: medien, sicherungsjobs: jobs, isoliert: ok };
    const text = `${ok ? 'ROOT_ISOLATED' : 'NICHT ISOLIERT'}: VM ${vmid} ${vm.name ?? ''} (${vm.node}) — Netzwerkkarten ${nics.length ? nics.join(', ') : 'keine'}, Autostart ${Number(cfg.onboot ?? 0) ? 'AN' : 'aus'}, ${st.status ?? '?'}${st.status === 'running' ? `, Agent ${agent ? 'antwortet' : 'antwortet nicht'}` : ''}, Wechselmedien ${medien.length ? medien.join(', ') : 'keine'}, Sicherungsjobs ${jobs.length ? jobs.join(', ') : 'keine'}`;
    return ok ? { success: true, data, display: text } : { success: false, data, error: text };
  }

  /**
   * v1810 — PowerShell über den QEMU-Gastagenten (netzlose VMs, z. B. Offline-Root-CA). Nur für feste Bausteine anderer Skills
   * (windows_pki); stdin über input-data (Geheimnisse nie in der Befehlszeile). Prüft den VM-Namen, damit keine falsche VM getroffen wird.
   */
  async gastPowershell(vmid: number, vmName: string, skript: string, eingabe: string | undefined, timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm || vm.type !== 'qemu') throw new Error(`QEMU-VM ${vmid} nicht gefunden`);
    if (vm.name !== vmName) throw new Error(`VMID ${vmid} heißt ${vm.name ?? '?'}, nicht ${vmName} — nichts ausgeführt`);
    // v1823 — als Skriptdatei statt -EncodedCommand (Defender-Fehlalarm „ClickFix“ auf der Befehlszeile, Owner-Entscheidung 12.11.):
    // zufälliger Name in C:\Windows\Temp, die Datei löscht sich als erste Zeile selbst; Defender prüft Datei und Inhalt (AMSI) weiter.
    const zufall = randomBytes(8).toString('hex');
    const pfad = `C:\\Windows\\Temp\\alfred-s-${zufall}.ps1`;
    await this.gastSkriptAblegen(vm.node, vmid, vmName, pfad, skript);
    // v1860 — Realfall 14.11. ba47581f Schritt 12: input-data ist bei PVE auf 65 536 Zeichen begrenzt (CA-Satz als Base64 ≈ 175 000).
    // Große Eingaben: in Teilen als Dateien ablegen (je ≤ 45 000 Bytes), ein ebenfalls signiertes Startskript setzt sie zusammen, löscht sie
    // und reicht den Inhalt als Standardeingabe an das Skript. Nicht-ASCII im JSON als \uXXXX (PS 5.1 leitet an native Programme ASCII weiter).
    if (eingabe !== undefined && eingabe.length > GAST_EINGABE_MAX) {
      const ascii = eingabe.replace(/[^\x00-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
      const roh = Buffer.from(ascii, 'utf8');
      const teile: string[] = [];
      for (let i = 0; i * GAST_TEIL_BYTES < roh.length; i++) {
        const t = `C:\\Windows\\Temp\\alfred-e-${zufall}-${i}.part`;
        await this.post(`/nodes/${vm.node}/qemu/${vmid}/agent/file-write`, { file: t, content: roh.subarray(i * GAST_TEIL_BYTES, (i + 1) * GAST_TEIL_BYTES).toString('base64'), encode: 0 });
        teile.push(t);
      }
      const start = `C:\\Windows\\Temp\\alfred-t-${zufall}.ps1`;
      await this.gastSkriptAblegen(vm.node, vmid, vmName, start, [
        "$ErrorActionPreference = 'Stop'",
        `$teile = @(${teile.map(t => `'${t}'`).join(', ')})`,
        '$ms = New-Object IO.MemoryStream; foreach ($t in $teile) { $b = [IO.File]::ReadAllBytes($t); $ms.Write($b, 0, $b.Length); Remove-Item -LiteralPath $t -Force }',
        '$text = [Text.Encoding]::ASCII.GetString($ms.ToArray())',
        '$OutputEncoding = [Text.Encoding]::ASCII',
        `$text | & powershell.exe -NoProfile -NonInteractive -File '${pfad}'`,
        'exit $LASTEXITCODE',
      ].join('\n'));
      return this.gastAusfuehren(vm.node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-File', start], undefined, timeoutMs);
    }
    return this.gastAusfuehren(vm.node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-File', pfad], eingabe, timeoutMs);
  }

  /** Skriptdatei im Gast ablegen (löscht sich beim Start selbst), signiert und von außen geprüft, falls die Codesignatur an ist */
  private async gastSkriptAblegen(node: string, vmid: number, vmName: string, pfad: string, skript: string): Promise<void> {
    const inhalt = `\uFEFFRemove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\n${skript}\n`;
    // PKI Etappe 3a — signieren (Schalter aus: unverändert wie bisher)
    const signiert = this.codesignatur ? await this.codesignatur.signiere(inhalt) : null;
    // selbst Base64 (encode 0): PVE würde Zeichen außerhalb Latin-1 (BOM, Umlaute) nicht kodieren können; PVE-Grenze 61 440 Zeichen
    const inhaltB64 = Buffer.from(signiert ?? inhalt, 'utf8').toString('base64');
    if (inhaltB64.length > 61_440) throw new Error('Skript zu groß für die Ablage über den Gastagenten (Base64 > 61 440 Zeichen)');
    await this.post(`/nodes/${node}/qemu/${vmid}/agent/file-write`, { file: pfad, content: inhaltB64, encode: 0 });
    if (signiert !== null && this.codesignatur) {
      // von außen prüfen, bevor das Skript startet
      const pr = await this.gastAusfuehren(node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(Get-AuthenticodeSignature -LiteralPath ${pfad}).Status.ToString()`], undefined, 60_000);
      try { this.codesignatur.bewerte(pr.stdout, `${vmName} (Gastagent)`); }
      catch (err) {
        await this.gastAusfuehren(node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `Remove-Item -LiteralPath ${pfad} -Force -ErrorAction SilentlyContinue`], undefined, 30_000).catch(() => undefined);
        throw err;
      }
    }
  }

  /** PKI Etappe 3a — Signatur der Gastagent-Skripte (vom Kern gesetzt; ohne: unsigniert wie bisher) */
  codesignatur?: { signiere: (inhalt: string) => Promise<string | null>; bewerte: (status: string, wo: string) => string };

  /** Befehl über den Gastagenten starten und auf das Ende warten */
  private async gastAusfuehren(node: string, vmid: number, command: string[], eingabe: string | undefined, timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
    const vm = { node };
    const { pid } = await this.post<{ pid: number }>(`/nodes/${vm.node}/qemu/${vmid}/agent/exec`, { command, ...(eingabe !== undefined ? { 'input-data': eingabe } : {}) });
    const ende = Date.now() + timeoutMs;
    while (Date.now() < ende) {
      await new Promise(r => setTimeout(r, 2_000));
      const st = await this.get<{ exited?: number | boolean; exitcode?: number; 'out-data'?: string; 'err-data'?: string; 'out-truncated'?: number | boolean }>(`/nodes/${vm.node}/qemu/${vmid}/agent/exec-status?pid=${pid}`);
      if (st.exited) {
        if (st['out-truncated']) throw new Error('Ausgabe des Gastagenten abgeschnitten');
        return { code: Number(st.exitcode ?? -1), stdout: String(st['out-data'] ?? ''), stderr: String(st['err-data'] ?? '') };
      }
    }
    throw new Error(`Gastagent: nach ${Math.round(timeoutMs / 1000)} s nicht fertig (PID ${pid})`);
  }

  /** Antwort mit allen Feldern (Proxmox meldet ausstehende Netzänderungen als `changes` neben `data`) */
  private async apiRoh(path: string): Promise<{ data?: unknown; changes?: string }> {
    const res = await tlsFetch(`${this.config.baseUrl}/api2/json${path}`, { method: 'GET', headers: { Authorization: `PVEAPIToken=${this.config.tokenId}=${this.config.tokenSecret}` } }, this.config.verifyTls === false);
    if (!res.ok) throw new Error(`HTTP ${res.status} — ${(await res.text().catch(() => '')).slice(0, 300)}`);
    return (await res.json()) as { data?: unknown; changes?: string };
  }

  /** I8c — VLAN-Bridge anlegen (nur im Change); Rückweg delete_vlan_bridge. Nur wenn sonst nichts aussteht (fremde Änderungen würden mit wirksam). */
  private async vlanBridgeAnlegen(input: Record<string, unknown>): Promise<SkillResult> {
    const node = String(input.node ?? '');
    if (!node) return { success: false, error: 'node angeben' };
    const roh = await this.apiRoh(`/nodes/${node}/network`);
    if (roh.changes) return { success: false, error: `Auf ${node} stehen schon Netzänderungen aus — nichts angelegt (erst klären, sonst würden sie mit wirksam):\n${String(roh.changes).slice(0, 600)}` };
    const netz = (roh.data as NetzIface[] | undefined) ?? [];
    const p = vlanBridgePlan(netz, { vlan: Number(input.vlan), ueber: String(input.ueber ?? ''), ...(typeof input.bridge === 'string' && input.bridge ? { bridge: input.bridge } : {}) });
    if (p.fehler) return { success: false, error: p.fehler };
    if (p.vorhanden) return { success: true, data: { node, bridge: p.vorhanden, port: p.port, vorhanden: true }, display: `Bridge ${p.vorhanden} mit ${p.port} gibt es auf ${node} schon` };
    await this.post(`/nodes/${node}/network`, { iface: p.bridge, type: 'bridge', bridge_ports: p.port, autostart: 1, comments: `${ALFRED_BRIDGE_KOMMENTAR} ${Number(input.vlan)} über ${String(input.ueber)}` });
    await this.aufgabeOderFehler(await this.api<string>('PUT', `/nodes/${node}/network`), 180_000, 'Netz neu laden', true);
    const aktiv = ((await this.get<NetzIface[]>(`/nodes/${node}/network`)) ?? []).find(n => n.iface === p.bridge);
    if (!aktiv || Number(aktiv.active) !== 1) return { success: false, error: `Bridge ${p.bridge} nach dem Neuladen nicht aktiv`, data: { node, bridge: p.bridge } };
    return { success: true, data: { node, bridge: p.bridge, port: p.port }, display: `✅ Bridge ${p.bridge} auf ${node} angelegt und aktiv (Port ${p.port}, VLAN ${Number(input.vlan)}) — VMs mit bridge=${p.bridge} ohne Tag anbinden` };
  }

  /** I8c — Rückweg: nur von Alfred angelegte Bridges, und nur wenn keine VM sie nutzt */
  private async vlanBridgeEntfernen(input: Record<string, unknown>): Promise<SkillResult> {
    const node = String(input.node ?? ''); const bridge = String(input.bridge ?? '');
    if (!node || !/^vmbr\d{1,4}$/.test(bridge)) return { success: false, error: 'node und bridge (vmbr<Zahl>) angeben' };
    const roh = await this.apiRoh(`/nodes/${node}/network`);
    if (roh.changes) return { success: false, error: `Auf ${node} stehen Netzänderungen aus — nichts entfernt` };
    const b = ((roh.data as NetzIface[] | undefined) ?? []).find(n => n.iface === bridge);
    if (!b) return { success: true, data: { node, bridge, schonWeg: true }, display: `Bridge ${bridge} gibt es auf ${node} nicht (mehr)` };
    if (!String(b.comments ?? '').startsWith(ALFRED_BRIDGE_KOMMENTAR)) return { success: false, error: `${bridge} wurde nicht von Alfred angelegt — nichts entfernt` };
    for (const v of (await this.getAllVms()).filter(x => x.node === node && x.type === 'qemu')) {
      const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${v.vmid}/config`).catch(() => ({} as Record<string, unknown>));
      if (Object.entries(cfg).some(([k, w]) => /^net\d+$/.test(k) && new RegExp(`bridge=${bridge}(,|$)`).test(String(w)))) return { success: false, error: `${bridge} wird noch von VM ${v.vmid} (${v.name}) genutzt — nichts entfernt` };
    }
    await this.del(`/nodes/${node}/network/${bridge}`);
    await this.aufgabeOderFehler(await this.api<string>('PUT', `/nodes/${node}/network`), 180_000, 'Netz neu laden', true);
    if (((await this.get<NetzIface[]>(`/nodes/${node}/network`)) ?? []).some(n => n.iface === bridge)) return { success: false, error: `Bridge ${bridge} nach dem Entfernen noch vorhanden` };
    return { success: true, data: { node, bridge, entfernt: true }, display: `✅ Bridge ${bridge} auf ${node} entfernt` };
  }

  /** I8c — VMs aus einem Job „alle VMs“ ausnehmen bzw. wieder aufnehmen (nur im Change, nur alfred-…); danach nachlesen */
  private async sicherungAusnehmen(input: Record<string, unknown>): Promise<SkillResult> {
    const id = String(input.job_id ?? '').trim();
    const liste = (x: unknown) => (Array.isArray(x) ? x : x === undefined || x === '' ? [] : String(x).split(',')).map(v => Number(String(v).trim()));
    const jobs = (await this.get<Array<{ id: string; all?: number | string; exclude?: string; node?: string }>>('/cluster/backup')) ?? [];
    // v2076 — derselbe Job kann je Node aufgeteilt sein („<id>-<node>“, Fleecing braucht je Node einen eigenen Speicher): die Ausnahme muss in
    // allen stehen, sonst wird ein ausgenommener Domänencontroller trotzdem gesichert
    const teile = jobs.filter(j => j.node && j.id === `${id}-${j.node}`);
    if (jobs.some(j => j.id === id) && teile.length) {
      const erg: Array<{ id: string; exclude: string; vorher: string }> = [];
      for (const j of [...teile, jobs.find(x => x.id === id)!]) {
        const e = await this.ausnahmeSetzen(j, liste(input.add_vmids), liste(input.remove_vmids));
        if (!e.success) return { success: false, error: `${e.error}${erg.length ? ` — bereits geändert: ${erg.map(x => x.id).join(', ')}` : ''}` };
        erg.push(e.data as { id: string; exclude: string; vorher: string });
      }
      const haupt = erg.at(-1)!;
      return { success: true, data: { ...haupt, jobs: erg }, display: `✅ ${erg.map(x => x.id).join(', ')} lassen jetzt aus: ${erg.map(x => x.exclude || '(keine)').filter((x, i, a) => a.indexOf(x) === i).join(' / ')}` };
    }
    return this.ausnahmeSetzen(jobs.find(j => j.id === id), liste(input.add_vmids), liste(input.remove_vmids));
  }

  private async ausnahmeSetzen(job: { id: string; all?: number | string; exclude?: string } | undefined, dazu: number[], weg: number[]): Promise<SkillResult> {
    const id = job?.id ?? '';
    const p = sicherungsAusnahme(job, dazu, weg);
    if (p.fehler) return { success: false, error: `backup_job_exclude: ${p.fehler}` };
    if (p.gleich) return { success: true, data: { id, exclude: p.exclude, vorher: p.vorher }, display: `Ausnahmeliste von ${id} ist schon so: ${p.exclude || '(leer)'}` };
    await this.api('PUT', `/cluster/backup/${encodeURIComponent(id)}`, p.exclude ? { exclude: p.exclude } : { delete: 'exclude' });
    const nach = ((await this.get<Array<{ id: string; exclude?: string }>>('/cluster/backup')) ?? []).find(j => j.id === id);
    const ist = (nach?.exclude ?? '').split(',').map(x => Number(x.trim())).filter(Number.isInteger).sort((a, b) => a - b).join(',');
    if (ist !== p.exclude) return { success: false, error: `Ausnahmeliste von ${id} nach dem Ändern: ${ist || '(leer)'} statt ${p.exclude || '(leer)'}` };
    return { success: true, data: { id, exclude: p.exclude, vorher: p.vorher }, display: `✅ ${id} lässt jetzt aus: ${p.exclude || '(keine)'} (vorher ${p.vorher || '(keine)'})` };
  }

  /** I8c — Arbeitsspeicher/Kerne einer VM (nur im Change); alte Werte für den Rückweg; bei laufender VM wirksam nach reboot_vm */
  private async vmRessourcen(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid && v.type === 'qemu');
    if (!vm) return { success: false, error: `VM ${input.vmid} gibt es nicht` };
    const mem = input.memory === undefined ? undefined : Number(input.memory); const cores = input.cores === undefined ? undefined : Number(input.cores);
    if (mem === undefined && cores === undefined) return { success: false, error: 'memory (MiB) und/oder cores angeben' };
    if (mem !== undefined && (!Number.isInteger(mem) || mem < 512 || mem > 524_288)) return { success: false, error: 'memory: MiB 512–524288' };
    if (cores !== undefined && (!Number.isInteger(cores) || cores < 1 || cores > 64)) return { success: false, error: 'cores: 1–64' };
    const cfg = await this.get<{ memory?: string | number; cores?: number; balloon?: number }>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    // v1785 — Realfall 10.11. (12d82a15 Schritt 3, Wiederholung): /config liefert ausstehende Werte schon eingerechnet („RAM 6144 → 6144“,
    // Rückweg 6144) — „vorher“ ist der wirksame Wert (Feld value aus /pending)
    type Pend = Array<{ key: string; value?: unknown; pending?: unknown }>;
    const pend0 = await this.get<Pend>(`/nodes/${vm.node}/qemu/${vmid}/pending`).catch(() => [] as Pend);
    const wirksam = (k: string, alt: unknown) => { const e = (pend0 ?? []).find(x => x.key === k); return Number(e?.value ?? alt); };
    const vorher = { memory: wirksam('memory', cfg.memory ?? 512), cores: wirksam('cores', cfg.cores ?? 1) };
    if (mem !== undefined && cfg.balloon && Number(cfg.balloon) > mem) return { success: false, error: `Ballon-Minimum ${cfg.balloon} MiB liegt über ${mem} MiB` };
    const neu: Record<string, unknown> = { ...(mem !== undefined ? { memory: mem } : {}), ...(cores !== undefined ? { cores } : {}) };
    // v1783 — Realfall 10.11. (I8c D 12d82a15 Schritt 3): POST …/config läuft als Aufgabe; sofort nachgelesen stand noch der alte Wert
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/config`, neu), 120_000, 'VM-Ressourcen ändern');
    const pend =await this.get<Array<{ key: string; value?: unknown; pending?: unknown }>>(`/nodes/${vm.node}/qemu/${vmid}/pending`).catch(() => [] as Array<{ key: string; value?: unknown; pending?: unknown }>);
    const wert = (k: string) => { const e = pend.find(x => x.key === k); return e ? Number(e.pending ?? e.value) : undefined; };
    if ((mem !== undefined && wert('memory') !== mem) || (cores !== undefined && wert('cores') !== cores)) return { success: false, error: `nach dem Ändern gelesen: memory ${wert('memory')}, cores ${wert('cores')}` };
    const ausstehend = pend.some(x => (x.key === 'memory' || x.key === 'cores') && x.pending !== undefined);
    return { success: true, data: { vmid, node: vm.node, vorher, nachher: { ...vorher, ...neu }, ausstehend }, display: `✅ VM ${vmid} (${vm.name}): ${mem !== undefined ? `RAM ${vorher.memory} → ${mem} MiB` : ''}${mem !== undefined && cores !== undefined ? ', ' : ''}${cores !== undefined ? `Kerne ${vorher.cores} → ${cores}` : ''}${ausstehend ? ' — wirksam nach reboot_vm (Proxmox wendet ausstehende Änderungen beim Neustart an)' : ''}. Rückweg: set_vm_resources mit memory ${vorher.memory}, cores ${vorher.cores}` };
  }

  /** I8e Paket 2 — Watchdog der VM setzen/entfernen (nur im Change); vorher für den Rückweg; wirksam erst nach Kaltstart (stop_vm/start_vm) */
  private async vmWatchdog(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid && v.type === 'qemu');
    if (!vm) return { success: false, error: `VM ${input.vmid} gibt es nicht` };
    if (input.model === undefined || (input.model !== null && input.model !== WATCHDOG_MODELL)) return { success: false, error: `model: '${WATCHDOG_MODELL}' (setzen) oder null (entfernen)` };
    const ziel = input.model === null ? null : WATCHDOG_MODELL;
    const modellVon = (w: unknown): string | null => { const t = typeof w === 'string' ? w : ''; return t ? (/model=([A-Za-z0-9]+)/.exec(t)?.[1] ?? t) : null; };
    const cfg = await this.get<{ watchdog?: string }>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    const aktuell = typeof cfg.watchdog === 'string' && cfg.watchdog ? cfg.watchdog : null;
    // „vorher“ = wirksamer Wert (Feld value aus /pending), wie bei set_vm_resources
    type Pend = Array<{ key: string; value?: unknown; pending?: unknown; delete?: unknown }>;
    let pend0: Pend | undefined;
    try { pend0 = await this.get<Pend>(`/nodes/${vm.node}/qemu/${vmid}/pending`); } catch { pend0 = undefined; }
    // fail closed: ohne lesbares /pending kein Ergebnis, keine Änderung
    if (!Array.isArray(pend0)) return { success: false, error: `VM ${vmid}: Watchdog nicht prüfbar — /pending nicht lesbar — nichts geändert` };
    const eintrag = pend0.find(x => x.key === 'watchdog');
    const vorherRoh = (eintrag ? eintrag.value : aktuell) as string | null | undefined;
    const roh = typeof vorherRoh === 'string' && vorherRoh ? vorherRoh : null;
    const vorher = modellVon(roh);
    const ausstehend = eintrag !== undefined && (eintrag.pending !== undefined || !!eintrag.delete);
    // Zielzustand inkl. Ausstehendem: ausstehendes Entfernen → keiner; ausstehendes Setzen → dessen Wert; sonst /config
    const zielStand = eintrag?.delete ? null : (typeof eintrag?.pending === 'string' ? eintrag.pending : aktuell);
    if (ziel === null ? zielStand === null : zielStand === WATCHDOG_WERT) {
      const wirksamErreicht = ziel === null ? roh === null : roh === WATCHDOG_WERT;
      const stand = ausstehend
        ? ` (${ziel === null ? 'entfernt' : 'gesetzt'}, noch ausstehend — wirksam nach stop_vm/start_vm)`
        : wirksamErreicht ? ' (wirksam)' : ` — ACHTUNG: Konfiguration zeigt das Ziel, wirksam ist aber ${roh ?? '(keiner)'}; stop_vm/start_vm nötig`;
      return { success: true, data: { vmid, node: vm.node, vorher, vorherRoh: roh, nachher: ziel, geaendert: false, ausstehend, wirksam: wirksamErreicht }, display: `✅ VM ${vmid} (${vm.name}): Watchdog ${ziel ?? 'aus'} schon so — nichts geändert${stand}` };
    }
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/config`, ziel === null ? { delete: 'watchdog' } : { watchdog: WATCHDOG_WERT }), 120_000, 'VM-Watchdog ändern');
    const danach = await this.get<{ watchdog?: string }>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    const ist = typeof danach.watchdog === 'string' && danach.watchdog ? danach.watchdog : null;
    if (ziel === null ? ist !== null : ist !== WATCHDOG_WERT) return { success: false, error: `nach dem Ändern gelesen: watchdog ${ist ?? '(keiner)'}`, data: { vmid, vorher } };
    return { success: true, data: { vmid, node: vm.node, vorher, vorherRoh: roh, nachher: ziel, geaendert: true }, display: `✅ VM ${vmid} (${vm.name}): Watchdog ${vorher ?? 'aus'} → ${ziel ?? 'aus'} — wirksam nach stop_vm/start_vm (ein neues QEMU-Gerät braucht einen Kaltstart, reboot_vm genügt nicht). Rückweg: set_vm_watchdog mit model ${vorher === null ? 'null' : vorher}${roh !== null && roh !== WATCHDOG_WERT ? ` — Achtung: vorher war „${roh}“, der Rückweg stellt das nicht exakt wieder her (setzt immer ${WATCHDOG_WERT})` : ''}` };
  }

  /** v1865 — PKI-Lab: SQL-ISO als CD einlegen (Laufwerk ide2/ide3); nur ISO-Volumes, die im Speicher des Knotens der VM liegen */
  private async isoEinlegen(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid && v.type === 'qemu');
    if (!vm) return { success: false, error: `VM ${input.vmid} gibt es nicht` };
    const lw = String(input.laufwerk ?? 'ide2');
    if (!/^ide[23]$/.test(lw)) return { success: false, error: 'laufwerk: ide2 oder ide3' };
    const volid = String(input.volid ?? '');
    const m = /^([a-z0-9][a-z0-9_-]*):iso\/([A-Za-z0-9][A-Za-z0-9._-]*\.iso)$/i.exec(volid);
    if (!m) return { success: false, error: 'volid: ISO-Volume <speicher>:iso/<name>.iso' };
    const inhalt = await this.get<Array<{ volid: string; size?: number }>>(`/nodes/${vm.node}/storage/${m[1]}/content?content=iso`).catch(() => [] as Array<{ volid: string }>);
    if (!inhalt.some(x => x.volid === volid)) return { success: false, error: `${volid} liegt nicht im Speicher ${m[1]} auf ${vm.node}` };
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    const alt = typeof cfg[lw] === 'string' ? cfg[lw] as string : '';
    if (alt && !/media=cdrom/.test(alt)) return { success: false, error: `${lw} ist an VM ${vmid} kein CD-Laufwerk (${alt}) — nicht angefasst` };
    const wert = `${volid},media=cdrom`;
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/config`, { [lw]: wert }), 120_000, 'ISO einlegen');
    type Pend = Array<{ key: string; value?: unknown; pending?: unknown }>;
    const pend = await this.get<Pend>(`/nodes/${vm.node}/qemu/${vmid}/pending`).catch(() => [] as Pend);
    const e = pend.find(x => x.key === lw);
    const wirksam = String(e?.value ?? ''), ausstehend = e?.pending !== undefined ? String(e.pending) : '';
    if (!wirksam.startsWith(volid) && !ausstehend.startsWith(volid)) return { success: false, error: `nach dem Einlegen gelesen: ${lw} = ${wirksam || '—'}${ausstehend ? ` (ausstehend ${ausstehend})` : ''}` };
    const nachNeustart = !wirksam.startsWith(volid);
    return { success: true, data: { vmid, node: vm.node, laufwerk: lw, volid, vorher: alt, nachNeustart }, display: `✅ ISO_ATTACHED ${volid} an VM ${vmid} (${vm.name}) als ${lw}${nachNeustart ? ' — wirksam erst nach reboot_vm (Laufwerk an laufender VM neu)' : ''}${alt ? `; vorher ${alt}` : ''}; Rückweg detach_iso` };
  }

  /** v1865 — CD-Laufwerk entfernen (nie eine Platte) */
  private async isoAuswerfen(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = Number(input.vmid);
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid && v.type === 'qemu');
    if (!vm) return { success: false, error: `VM ${input.vmid} gibt es nicht` };
    const lw = String(input.laufwerk ?? 'ide2');
    if (!/^ide[23]$/.test(lw)) return { success: false, error: 'laufwerk: ide2 oder ide3' };
    type Pend = Array<{ key: string; value?: unknown; pending?: unknown; delete?: number }>;
    const vor = await this.get<Pend>(`/nodes/${vm.node}/qemu/${vmid}/pending`).catch(() => [] as Pend);
    const e = vor.find(x => x.key === lw);
    if (!e) return { success: true, data: { vmid, laufwerk: lw, zustand: 'schon weg' }, display: `✅ ISO_DETACHED VM ${vmid} (${vm.name}): ${lw} gibt es nicht (schon weg)` };
    const werte = [e.value, e.pending].filter(x => x !== undefined).map(String);
    if (werte.some(w => !/media=cdrom/.test(w))) return { success: false, error: `${lw} ist an VM ${vmid} kein CD-Laufwerk (${werte.join(' / ')}) — nicht angefasst` };
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/config`, { delete: lw }), 120_000, 'ISO auswerfen');
    const nach = await this.get<Pend>(`/nodes/${vm.node}/qemu/${vmid}/pending`).catch(() => [] as Pend);
    const n = nach.find(x => x.key === lw);
    if (n && !n.delete) return { success: false, error: `${lw} nach dem Auswerfen noch da: ${String(n.value ?? n.pending)}` };
    return { success: true, data: { vmid, laufwerk: lw, vorher: werte[0], nachNeustart: !!n }, display: `✅ ISO_DETACHED VM ${vmid} (${vm.name}): ${lw} entfernt${n ? ' — wirksam nach reboot_vm' : ''}` };
  }

  private async vmidFrei(vmid: number): Promise<boolean> {
    return !(await this.getAllVms()).some(v => v.vmid === vmid);
  }

  /** Vorlage aus einem import-Volume: VM anlegen (Platte importieren, Cloud-Init-Laufwerk), dann zur Vorlage machen */
  private async createTemplate(input: Record<string, unknown>): Promise<SkillResult> {
    const node = (input.node as string) ?? this.config.defaultNode;
    const name = input.hostname as string;
    const image = input.image as string;
    const storage = input.storage as string;
    if (!node) return { success: false, error: 'create_template braucht node' };
    if (!IMPORT_VOLUME.test(image ?? '') || !VM_NAME.test(name ?? '') || !storage) return { success: false, error: this.pruefeEingabe({ ...input, action: 'create_template' }) ?? 'Eingaben unvollständig' };
    const vmid = typeof input.new_vmid === 'number' ? input.new_vmid : parseInt(String(await this.get('/cluster/nextid')), 10);
    if (!(await this.vmidFrei(vmid))) return { success: false, error: `VMID ${vmid} ist vergeben` };
    if ((await this.getAllVms()).some(v => v.name === name)) return { success: false, error: `Name ${name} ist vergeben` };
    const beschreibung = `Vorlage von Alfred (I5) aus ${image}, angelegt ${new Date().toISOString().slice(0, 10)}`;
    const upid = await this.post<string>(`/nodes/${node}/qemu`, vorlagenKonfig({ vmid, name, storage, image, bridge: input.bridge as string | undefined, memory: input.memory as number | undefined, cores: input.cores as number | undefined, beschreibung }));
    this.vmCache = null;
    await this.aufgabeOderFehler(upid, 540_000, 'VM für die Vorlage anlegen');
    const upid2 = await this.post<string>(`/nodes/${node}/qemu/${vmid}/template`, {});
    await this.aufgabeOderFehler(upid2, 300_000, 'zur Vorlage machen');
    this.vmCache = null;
    return { success: true, data: { vmid, name, node, storage, image, template: true }, display: `Vorlage ${name} (VMID ${vmid}) auf ${node}/${storage} aus ${image}` };
  }

  // ── v2046 Vorlagenpflege ─────────────────────────────────────

  /** Alle VM-Vorlagen des Clusters; eine nicht lesbare Konfiguration ist ein Fehler, keine fehlende Vorlage */
  private async vorlagenBestand(): Promise<VmVorlage[]> {
    const tpl = (await this.getAllVms()).filter(v => v.type === 'qemu' && v.template);
    return Promise.all(tpl.map(async v => vorlageAus(v, await this.get<Record<string, unknown>>(`/nodes/${v.node}/qemu/${v.vmid}/config`))));
  }

  private async listVorlagen(): Promise<SkillResult> {
    this.vmCache = null;
    const vorlagen = (await this.vorlagenBestand()).sort((a, b) => a.vmid - b.vmid);
    const belegt = (await this.getAllVms()).map(v => v.vmid);
    const zeile = (v: VmVorlage) => `- ${v.vmid} ${v.name} (${v.node}): ${v.art === 'fremd' ? 'nicht von Alfred gebaut' : `${v.familie ?? v.variante}, Stand ${v.stand ?? '?'}, gebaut ${v.gebaut ?? '?'}`}${v.probe ? `, erprobt ${v.probe}` : ''}${v.ersetzt.length ? `, ersetzt ${v.ersetzt.join(', ')}` : ''}`;
    return { success: true, data: { vorlagen, naechste: { linux: freieVorlagenVmid('linux', belegt, vorlagen), windows: freieVorlagenVmid('windows', belegt, vorlagen) } }, display: vorlagen.map(zeile).join('\n') || 'Keine VM-Vorlagen' };
  }

  /** Angefragte Vorlage oder ihre erprobte Nachfolgerin (Baupläne und alte Pläne nennen feste VMIDs) */
  private async vorlageErsetzen(input: Record<string, unknown>): Promise<{ vmid: number; hinweis: string }> {
    const vmid = Number(input.template);
    if (input.vorlage_genau === true) return { vmid, hinweis: '' };
    const neu = nachfolgerin(await this.vorlagenBestand().catch(() => [] as VmVorlage[]), vmid);
    return neu ? { vmid: neu.vmid, hinweis: ` (Vorlage ${vmid} ist durch ${neu.vmid} ${neu.name} ersetzt, Stand ${neu.stand ?? '?'})` } : { vmid, hinweis: '' };
  }

  private probeAbstandMs = 15_000;

  /**
   * Neue Vorlage erproben: Klon ohne Netzwerkkarte starten, bis die Einrichtung im Gast durch ist, dann löschen. Linux beweist es, indem
   * Cloud-Init am Ende ausschaltet; Windows meldet es über den Gast-Agenten. Erst danach gilt die Vorlage als Ersatz der alten.
   */
  private async probeVorlage(input: Record<string, unknown>): Promise<SkillResult> {
    const f = this.pruefeEingabe({ ...input, action: 'probe_vorlage' });
    if (f) return { success: false, error: f };
    if (!this.fabrik) return { success: false, error: 'Vorlagen-Fabrik ist nicht eingerichtet (Fernzugriff fehlt)' };
    const vmid = Number(input.vmid);
    this.vmCache = null;
    const bestand = await this.vorlagenBestand();
    const v = bestand.find(x => x.vmid === vmid);
    if (!v) return { success: false, error: `${vmid} ist keine Vorlage` };
    if (v.name !== String(input.vm_name).trim()) return { success: false, error: `VMID ${vmid} heißt „${v.name}“, nicht „${String(input.vm_name)}“` };
    if (v.art === 'fremd') return { success: false, error: `${v.name} ist keine Vorlage von Alfred` };
    let ersetzt: number[] = v.ersetzt;
    if (input.ersetzt !== undefined && input.ersetzt !== null) {
      const alt = bestand.find(x => x.vmid === Number(input.ersetzt));
      if (!alt) return { success: false, error: `ersetzt: ${String(input.ersetzt)} ist keine Vorlage` };
      if (alt.vmid === vmid || !v.familie || alt.familie !== v.familie) return { success: false, error: `${v.name} (${v.familie ?? '?'}) kann ${alt.name} (${alt.familie ?? 'fremd'}) nicht ersetzen — nur gleiche Distribution bzw. Ausprägung und Sprache` };
      ersetzt = [...new Set([...ersetzt, alt.vmid, ...alt.ersetzt])].filter(x => x !== vmid);
    }
    const node = v.node; const name = probeVmName(vmid);
    const rest = (await this.getAllVms()).find(x => x.name === name);
    if (rest) {
      const c = await this.get<Record<string, unknown>>(`/nodes/${rest.node}/qemu/${rest.vmid}/config`);
      if (!String(c.description ?? '').startsWith(PROBE_VM_TEXT)) return { success: false, error: `${name} (VMID ${rest.vmid}) gibt es schon und ist keine Probe-VM von Alfred — nichts verändert` };
      const w = await this.deleteVm({ vmid: rest.vmid, vm_name: name, force_stop: true });
      if (!w.success) return { success: false, error: `Rest einer früheren Probe nicht entfernbar: ${w.error ?? '?'}` };
    }
    const belegt = new Set((await this.getAllVms()).map(x => x.vmid));
    let probe = PROBE_VMID.von as number;
    while (belegt.has(probe)) probe++;
    if (probe > PROBE_VMID.bis) return { success: false, error: `keine freie VMID für die Probe (${PROBE_VMID.von}–${PROBE_VMID.bis})` };
    const text = `${PROBE_VM_TEXT}: aus Vorlage ${vmid} ${v.name}, ${new Date().toISOString().slice(0, 10)}. Ohne Netz, wird nach der Probe gelöscht.`;
    const klonen = async (full: 0 | 1) => this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/clone`, { newid: probe, name, full, description: text }), 1_800_000, 'Probe-VM klonen');
    let snippet: string | undefined; let ergebnis: { ok: boolean; text: string };
    try {
      // verknüpfter Klon ist in Sekunden da; kann der Speicher das nicht, vollständig klonen
      try { await klonen(0); } catch { this.vmCache = null; await klonen(1); }
      this.vmCache = null;
      const pfad = `/nodes/${node}/qemu/${probe}/config`;
      const roh = await this.get<Record<string, unknown>>(pfad);
      const karten = Object.keys(roh).filter(k => /^net\d+$/.test(k));
      await this.post(pfad, { description: text, onboot: 0, ...(karten.length ? { delete: karten.join(',') } : {}) });
      if (v.art === 'linux') {
        const sp = await this.get<{ path?: string }>('/storage/local');
        const datei = `${sp.path ?? '/var/lib/vz'}/snippets/${snippetDatei(probe)}`;
        await this.fabrik.snippetSchreiben(node, datei, PROBE_CLOUD_INIT);
        snippet = datei;
        await this.post(pfad, { cicustom: `user=local:snippets/${snippetDatei(probe)}` });
      }
      const vorStart = await this.get<Record<string, unknown>>(pfad);
      if (Object.keys(vorStart).some(k => /^net\d+$/.test(k))) throw new Error('Netzwerkkarte ließ sich nicht entfernen — nicht gestartet');
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${probe}/status/start`, {}), 120_000, 'Probe-VM starten');
      ergebnis = v.art === 'linux' ? await this.probeLinux(node, probe) : await this.probeWindows(node, probe);
    } catch (err) {
      ergebnis = { ok: false, text: (err as Error).message };
    } finally {
      if (snippet) await this.fabrik.snippetEntfernen(node, snippet).catch(() => undefined);
    }
    const weg = await this.deleteVm({ vmid: probe, vm_name: name, force_stop: true }).catch((err: Error) => ({ success: false, error: err.message } as SkillResult));
    const hinweis = weg.success ? 'Probe-VM gelöscht' : `⚠️ Probe-VM ${name} (VMID ${probe}) nicht gelöscht: ${weg.error ?? '?'}`;
    if (!ergebnis.ok) return { success: false, error: `Probe von ${v.name} nicht bestanden: ${ergebnis.text}. ${hinweis}. Die bisherige Vorlage gilt weiter.`, data: { vmid, name: v.name, node } };
    const cfgPfad = `/nodes/${node}/qemu/${vmid}/config`;
    const vorher = String((await this.get<Record<string, unknown>>(cfgPfad)).description ?? '');
    await this.api('PUT', cfgPfad, { description: mitProbeMarken(vorher, new Date().toISOString().slice(0, 10), ergebnis.text, ersetzt) });
    const nach = vorlageAus(v, await this.get<Record<string, unknown>>(cfgPfad));
    if (!nach.probe || ersetzt.some(x => !nach.ersetzt.includes(x))) return { success: false, error: `Probe bestanden, aber der Vermerk steht nicht in der Beschreibung von ${v.name}`, data: { vmid, name: v.name, node } };
    return { success: true, data: { vmid, name: v.name, node, probe: nach.probe, ersetzt, ergebnis: ergebnis.text, probeVmGeloescht: weg.success }, display: `✅ Vorlage ${v.name} (VMID ${vmid}) erprobt: ${ergebnis.text}. ${hinweis}.${ersetzt.length ? ` Neue VMs nehmen sie ab jetzt statt ${ersetzt.join(', ')}.` : ''}` };
  }

  /**
   * v2077 — VMs, deren neueste vollständige Sicherung sich erproben lässt (Größe, Gast-Agent, keine Host-Geräte). `jobs`: nur Gäste
   * aktiver Sicherungsjobs, damit stillgelegte VMs nicht gewählt werden.
   */
  async probeKandidaten(): Promise<{ geeignet: ProbeKandidat[]; ungeeignet: Array<{ vmid: number; name: string; grund: string }> }> {
    this.vmCache = null;
    const geeignet: ProbeKandidat[] = []; const ungeeignet: Array<{ vmid: number; name: string; grund: string }> = [];
    for (const v of (await this.getAllVms()).filter(x => x.type === 'qemu' && !x.template)) {
      const name = v.name ?? String(v.vmid);
      const cfg = await this.get<Record<string, unknown>>(`/nodes/${v.node}/qemu/${v.vmid}/config`).catch(() => undefined);
      const grund = cfg ? probeHindernis(cfg) : 'Konfiguration nicht lesbar';
      if (grund) { ungeeignet.push({ vmid: v.vmid, name, grund }); continue; }
      const neueste = await this.neuesteSicherung(v.vmid, v.node);
      if (!neueste) { ungeeignet.push({ vmid: v.vmid, name, grund: 'keine vollständige Sicherung' }); continue; }
      geeignet.push({ vmid: v.vmid, name, node: v.node, volid: neueste.volid, zeit: neueste.zeit, gb: Math.round(plattenGb(cfg!)!) });
    }
    return { geeignet, ungeeignet };
  }

  /** jüngste vollständige Sicherung einer VM, lesbar vom angegebenen Node; als defekt markierte Stände zählen nicht */
  private async neuesteSicherung(vmid: number, node: string): Promise<{ volid: string; zeit: number } | undefined> {
    const speicher = ((await this.get<ZielSpeicher[]>(`/nodes/${node}/storage?content=backup`)) ?? []).filter(s => s.active === 1);
    let neu: { volid: string; zeit: number } | undefined;
    for (const s of speicher) {
      const inhalt = await this.get<Array<{ volid: string; ctime?: number; size?: number; verification?: { state?: string } }>>(`/nodes/${node}/storage/${encodeURIComponent(s.storage)}/content?content=backup&vmid=${vmid}`).catch(() => []);
      for (const b of inhalt ?? []) {
        if (!b.ctime || Number(b.size ?? 0) <= 1 || b.verification?.state === 'failed') continue;
        if (!PBS_VM_SICHERUNG.test(b.volid) && !/:backup\/vzdump-qemu-/.test(b.volid)) continue;
        if (!neu || b.ctime > neu.zeit) neu = { volid: b.volid, zeit: b.ctime };
      }
    }
    return neu;
  }

  /** Rechnername aus dem Gast; Linux und Windows antworten beide auf get-host-name */
  private async gastName(node: string, vmid: number): Promise<string | undefined> {
    const r = await this.get<{ result?: { 'host-name'?: string } }>(`/nodes/${node}/qemu/${vmid}/agent/get-host-name`).catch(() => undefined);
    return r?.result?.['host-name'] || undefined;
  }

  /**
   * Neueste Sicherung einer VM beweisen: als Wegwerf-Kopie mit eigener Nummer wiederherstellen, Netzwerkkarten entfernen, starten, den Gast
   * antworten lassen und die Kopie in jedem Fall wieder löschen. Das Original wird nur gelesen.
   */
  private async probeSicherung(input: Record<string, unknown>): Promise<SkillResult> {
    const f = this.pruefeEingabe({ ...input, action: 'probe_sicherung' });
    if (f) return { success: false, error: f };
    const vmid = Number(input.vmid); const vmName = String(input.vm_name).trim();
    this.vmCache = null;
    const alle = await this.getAllVms();
    const orig = alle.find(v => v.vmid === vmid);
    if (!orig || orig.type !== 'qemu') return { success: false, error: `QEMU-VM ${vmid} nicht gefunden` };
    if (orig.name !== vmName) return { success: false, error: `VMID ${vmid} heißt „${orig.name ?? '?'}“, nicht „${vmName}“` };
    const node = orig.node; const name = restoreTestName(vmid);
    const origCfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    const hindernis = probeHindernis(origCfg);
    if (hindernis) return { success: false, error: `${vmName} lässt sich nicht erproben: ${hindernis}` };
    const stand = await this.neuesteSicherung(vmid, node);
    if (!stand) return { success: false, error: `${vmName}: keine vollständige Sicherung gefunden` };

    // Rest einer unterbrochenen Probe: Name UND Nummernbereich gehören uns
    for (const r of alle.filter(x => x.name === name)) {
      if (r.vmid < PROBE_VMID.von || r.vmid > PROBE_VMID.bis) return { success: false, error: `${name} (VMID ${r.vmid}) liegt außerhalb des Probenbereichs — nichts verändert` };
      const w = await this.deleteVm({ vmid: r.vmid, vm_name: name, force_stop: true });
      if (!w.success) return { success: false, error: `Rest einer früheren Probe nicht entfernbar: ${w.error ?? '?'}` };
    }
    this.vmCache = null;
    const belegt = new Set((await this.getAllVms()).map(x => x.vmid));
    let probe = PROBE_VMID.von as number;
    while (belegt.has(probe)) probe++;
    if (probe > PROBE_VMID.bis) return { success: false, error: `keine freie VMID für die Probe (${PROBE_VMID.von}–${PROBE_VMID.bis})` };
    const gb = plattenGb(origCfg)!;
    const ziel = probeSpeicher((await this.get<ZielSpeicher[]>(`/nodes/${node}/storage`)) ?? [], gb);
    if (!ziel) return { success: false, error: `kein lokaler Speicher auf ${node} mit Platz für ${Math.round(gb)} GiB und 15 % Reserve` };
    const ns = await this.get<{ memory?: { free?: number; available?: number } }>(`/nodes/${node}/status`);
    const ram = probeRam(origCfg, Number(ns.memory?.available ?? ns.memory?.free ?? 0));
    if ('fehler' in ram) return { success: false, error: ram.fehler };

    const standText = new Date(stand.zeit * 1000).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' });
    const text = `${RESTORE_TEST_TEXT}: ${vmName} (VMID ${vmid}), Stand ${standText}. Wird nach der Probe gelöscht.`;
    const beginn = Date.now(); let kopiert = 0; let angelegt = false;
    let ergebnis: { ok: boolean; text: string };
    try {
      angelegt = true;
      const auftrag = await this.post<string>(`/nodes/${node}/qemu`, { vmid: probe, archive: stand.volid, storage: ziel, unique: 1, start: 0, name, bwlimit: PROBE_KIB_S });
      await this.aufgabeOderFehler(auftrag, 5_400_000, 'Wiederherstellen', true);
      kopiert = Date.now();
      this.vmCache = null;
      const pfad = `/nodes/${node}/qemu/${probe}/config`;
      await this.api('PUT', pfad, probeUmbau(await this.get<Record<string, unknown>>(pfad), ram.mb, text));
      const sperre = probeStartbar(await this.get<Record<string, unknown>>(pfad));
      if (sperre) throw new Error(`${sperre} — nicht gestartet`);
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${probe}/status/start`, {}), 180_000, 'Kopie starten', true);
      ergebnis = await this.probeGast(node, probe, orig.status === 'running' ? await this.gastName(node, vmid) : undefined);
    } catch (err) {
      ergebnis = { ok: false, text: (err as Error).message };
    }
    const weg = angelegt ? await this.probeKopieWeg(probe, name) : '';
    const dauer = kopiert ? `${Math.round(gb)} GiB in ${Math.max(1, Math.round((kopiert - beginn) / 60_000))} min wiederhergestellt` : 'Wiederherstellen nicht abgeschlossen';
    const data = { vmid, name: vmName, node, volid: stand.volid, stand: new Date(stand.zeit * 1000).toISOString(), bestanden: ergebnis.ok, ergebnis: ergebnis.text, minuten: kopiert ? Math.round((kopiert - beginn) / 60_000) : undefined, kopieGeloescht: !weg };
    const schluss = weg ? `⚠️ ${weg}` : 'Kopie gelöscht';
    if (!ergebnis.ok || weg) return { success: false, data, error: `RESTORE_TEST ${ergebnis.ok ? 'bestanden, aber Rest geblieben' : 'nicht bestanden'} — ${vmName}, Stand ${standText}: ${dauer}; ${ergebnis.text}. ${schluss}.` };
    return { success: true, data, display: `✅ RESTORE_TEST_OK ${vmName} (VMID ${vmid}), Stand ${standText}: ${dauer}, ${ergebnis.text}. ${schluss}.` };
  }

  /** Bis 15 min auf den Gast warten (Windows braucht nach dem Wiederherstellen länger) */
  private async probeGast(node: string, vmid: number, original: string | undefined): Promise<{ ok: boolean; text: string }> {
    const ende = Date.now() + 900_000; let letzter = 'Gast-Agent antwortet nicht';
    while (Date.now() < ende) {
      const name = await this.gastName(node, vmid);
      if (name) {
        const fs = await this.get<{ result?: unknown[] }>(`/nodes/${node}/qemu/${vmid}/agent/get-fsinfo`).catch(() => undefined);
        const b = probeBeleg({ name, dateisysteme: fs?.result?.length ?? 0 }, original);
        if (b.ok) return b;
        letzter = b.text;
      }
      await new Promise(res => setTimeout(res, this.probeAbstandMs));
    }
    return { ok: false, text: `nach 15 min kein Beleg aus dem Gast (${letzter})` };
  }

  /** Kopie löschen und nachsehen, ob sie weg ist; '' = weg */
  private async probeKopieWeg(vmid: number, name: string): Promise<string> {
    this.vmCache = null;
    let fehler = '';
    for (let i = 0; i < 3; i++) {
      const da = (await this.getAllVms().catch(() => undefined))?.find(v => v.vmid === vmid);
      if (da && da.name !== name) return `VMID ${vmid} heißt „${da.name ?? '?'}“, nicht „${name}“ — nicht gelöscht, bitte ansehen`;
      const w = await this.deleteVm({ vmid, vm_name: name, force_stop: true }).catch((err: Error) => ({ success: false, error: err.message } as SkillResult));
      if (w.success) return '';
      fehler = w.error ?? '?';
      await new Promise(res => setTimeout(res, this.probeAbstandMs));
    }
    return `Kopie ${name} (VMID ${vmid}) nicht gelöscht: ${fehler}`;
  }

  /** v2077 — Replikationsjobs des Clusters mit Zustand; `unlesbar`: Nodes ohne Antwort (dann gilt nichts als erledigt) */
  async replikationsDaten(): Promise<{ zeilen: Array<Record<string, unknown>>; namen: Map<number, string>; unlesbar: string[] }> {
    const nodes = (await this.get<Array<{ node: string; status?: string }>>('/nodes')) ?? [];
    const zeilen: Array<Record<string, unknown>> = []; const unlesbar = nodes.filter(n => n.status === 'offline').map(n => n.node);
    for (const { node } of nodes.filter(n => n.status !== 'offline')) {
      try { zeilen.push(...((await this.get<Array<Record<string, unknown>>>(`/nodes/${node}/replication`)) ?? [])); } catch { unlesbar.push(node); }
    }
    return { zeilen, namen: new Map((await this.getAllVms()).filter(v => v.name).map(v => [v.vmid, v.name!])), unlesbar };
  }

  private async probeLinux(node: string, vmid: number): Promise<{ ok: boolean; text: string }> {
    if (!(await this.warteZustand(node, 'qemu', vmid, 'running', 60_000))) return { ok: false, text: 'Probe-VM läuft nach dem Start nicht' };
    const aus = await this.warteZustand(node, 'qemu', vmid, 'stopped', 900_000);
    return aus ? { ok: true, text: 'gestartet, Cloud-Init bis zum Ende durchgelaufen, selbst ausgeschaltet' } : { ok: false, text: 'nach 15 min ist Cloud-Init nicht durchgelaufen' };
  }

  private async probeWindows(node: string, vmid: number): Promise<{ ok: boolean; text: string }> {
    const ende = Date.now() + 2_400_000; let letzter = 'Gast-Agent antwortet nicht';
    while (Date.now() < ende) {
      await new Promise(res => setTimeout(res, this.probeAbstandMs));
      try {
        const e = probeWinErgebnis((await this.gastAusfuehren(node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', PROBE_WIN_BEFEHL], undefined, 60_000)).stdout);
        if (e.fertig) return { ok: true, text: e.text };
        letzter = e.text;
      } catch (err) { letzter = (err as Error).message.slice(0, 120); } // Agent noch nicht da oder Neustart während der Einrichtung
    }
    return { ok: false, text: `nach 40 min nicht fertig eingerichtet (zuletzt: ${letzter})` };
  }

  /** Überholte eigene Vorlagen entfernen (die letzte Vorgängerin bleibt) samt Images und ISOs, die niemand mehr braucht */
  private async vorlagenAufraeumen(input: Record<string, unknown>): Promise<SkillResult> {
    const f = this.pruefeEingabe({ ...input, action: 'vorlagen_aufraeumen' });
    if (f) return { success: false, error: f };
    this.vmCache = null;
    const bestand = await this.vorlagenBestand();
    const neu = bestand.find(x => x.vmid === Number(input.vmid));
    if (!neu || neu.name !== String(input.vm_name).trim()) return { success: false, error: `Vorlage ${String(input.vmid)} „${String(input.vm_name)}“ gibt es nicht` };
    if (!neu.probe) return { success: false, error: `${neu.name} ist noch nicht erprobt (probe_vorlage) — nichts gelöscht` };
    // eine nicht lesbare Konfiguration könnte ein verknüpfter Klon sein: dann wirft get und es wird nichts gelöscht
    const konfigs = await Promise.all((await this.getAllVms()).filter(x => x.type === 'qemu').map(async x => ({ vmid: x.vmid, node: x.node, cfg: await this.get<Record<string, unknown>>(`/nodes/${x.node}/qemu/${x.vmid}/config`) })));
    const { weg, behalten } = ueberzaehlige(bestand, neu, verknuepfteVorlagen(konfigs));
    const entfernt: VmVorlage[] = []; const fehler: string[] = [];
    for (const v of weg) {
      const r = await this.deleteVm({ vmid: v.vmid, vm_name: v.name });
      if (r.success) entfernt.push(v); else fehler.push(`${v.vmid} ${v.name}: ${r.error ?? '?'}`);
    }
    const bleibt = bestand.filter(v => !entfernt.includes(v));
    const inKonfig = (volid: string) => konfigs.some(k => !entfernt.some(e => e.vmid === k.vmid) && Object.entries(k.cfg).some(([f2, w]) => f2 !== 'description' && String(w).startsWith(`${volid},`)));
    const dateien: Array<{ volid: string; node: string; art: 'import' | 'iso' }> = [
      // ein Import-Image steckt nach dem Bau vollständig in der Vorlage
      ...[neu, ...entfernt].filter(v => v.image).map(v => ({ volid: v.image!, node: v.node, art: 'import' as const })),
      ...entfernt.flatMap(v => [v.iso, v.virtioIso].filter((x): x is string => !!x && !bleibt.some(b => b.node === v.node && (b.iso === x || b.virtioIso === x)) && !inKonfig(x)).map(volid => ({ volid, node: v.node, art: 'iso' as const }))),
    ];
    const geloescht: string[] = [];
    for (const d of dateien) {
      if (geloescht.includes(`${d.node} ${d.volid}`)) continue;
      try {
        const da = await this.get<Array<{ volid: string }>>(`/nodes/${d.node}/storage/${d.volid.split(':')[0]}/content?content=${d.art}`);
        if (!da.some(x => x.volid === d.volid)) continue;
        const r = d.art === 'iso' ? await this.deleteIso(d) : await this.deleteImage(d);
        if (r.success) geloescht.push(`${d.node} ${d.volid}`); else fehler.push(`${d.volid}: ${r.error ?? '?'}`);
      } catch (err) { fehler.push(`${d.volid}: ${(err as Error).message.slice(0, 120)}`); }
    }
    const display = [
      entfernt.length ? `Entfernt: ${entfernt.map(v => `${v.vmid} ${v.name}`).join(', ')}` : 'Keine überholte Vorlage zu entfernen',
      ...behalten.map(b => `Behalten: ${b.v.vmid} ${b.v.name} — ${b.grund}`),
      ...(geloescht.length ? [`Dateien gelöscht: ${geloescht.join(', ')}`] : []), ...fehler.map(x => `⚠️ ${x}`),
    ].join('\n');
    return { success: fehler.length === 0, data: { entfernt: entfernt.map(v => v.vmid), behalten: behalten.map(b => b.v.vmid), dateien: geloescht, fehler }, display, ...(fehler.length ? { error: `Aufräumen unvollständig: ${fehler.join('; ')}` } : {}) };
  }

  /** Neue VM aus einer Vorlage: Benutzer alfred, Host-Schlüssel von Alfred (Snippet am Knoten), feste IP, Fernzugang + CMDB */
  private async provisionVm(input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.fabrik) return { success: false, error: 'Vorlagen-Fabrik ist nicht eingerichtet (Fernzugriff fehlt)' };
    const f = this.pruefeEingabe({ ...input, action: 'provision_vm' });
    if (f) return { success: false, error: f };
    const name = input.hostname as string;
    const ip = input.ip as string;
    const ersatz = await this.vorlageErsetzen(input);
    const tpl = ersatz.vmid;
    const zusatz = linuxZusatzPlatten(input);
    const alle = await this.getAllVms();
    const vorlage = alle.find(v => v.vmid === tpl);
    if (!vorlage) return { success: false, error: `Vorlage ${tpl} gibt es nicht` };
    const node = (input.node as string) ?? vorlage.node;
    // Realfall 22.10. (docker-dev-01: VM stand, SSH kam wegen eines Trunk-Ports nicht durch): eine von Alfred angelegte VM mit genau
    // dieser IP wird fortgesetzt statt neu angelegt — der Fernzugang mit ihrem Host-Schlüssel besteht schon
    const da = alle.find(v => v.name === name && v.type === 'qemu');
    if (da) {
      const cfg = await this.get<Record<string, unknown> & { description?: string; ipconfig0?: string }>(`/nodes/${da.node}/qemu/${da.vmid}/config`).catch(() => ({} as Record<string, unknown> & { description?: string; ipconfig0?: string }));
      const vonAlfred = String(cfg.description ?? '').includes('Angelegt von Alfred (I5)') && String(cfg.ipconfig0 ?? '').includes(`ip=${ip},`);
      if (!vonAlfred || !this.fabrik.fortsetzen) return { success: false, error: `Name ${name} ist in Proxmox vergeben` };
      // I8e — Zusatzplatten werden bei der Fortsetzung nicht neu angelegt, nur geprüft (Position und Größe)
      const abweichend = zusatz.map((gb, i) => ({ k: `scsi${i + 1}`, gb })).filter(p => laufwerkGb(cfg[p.k]) !== p.gb || String(cfg[p.k]).includes('cloudinit'));
      if (abweichend.length) return { success: false, error: `Vorhandene VM ${name} (VMID ${da.vmid}): Zusatzplatten passen nicht — ${abweichend.map(p => `${p.k} erwartet ${p.gb} GB, ist ${cfg[p.k] === undefined ? 'leer' : `${laufwerkGb(cfg[p.k]) ?? '?'} GB`}`).join('; ')} — nichts geändert; neu anlegen nur nach delete_vm (vmid ${da.vmid}, vm_name ${name})`, data: { vmid: da.vmid, name, node: da.node } };
      // I8e Paket 2 — gewünschter Watchdog wird bei der Fortsetzung nicht nachgesetzt (neues QEMU-Gerät braucht Kaltstart), nur geprüft:
      // /config enthält ausstehende Werte schon — wirksam ist nur der Wert (value) aus /pending; eine ausstehende Änderung/Entfernung zählt nicht
      if (input.watchdog === WATCHDOG_MODELL) {
        type WPend = Array<{ key: string; value?: unknown; pending?: unknown; delete?: unknown }>;
        let wp: WPend | undefined;
        try { wp = await this.get<WPend>(`/nodes/${da.node}/qemu/${da.vmid}/pending`); } catch { wp = undefined; }
        // fail closed: ohne lesbares /pending gilt kein Watchdog als wirksam
        if (!Array.isArray(wp)) return { success: false, error: `Vorhandene VM ${name} (VMID ${da.vmid}): Watchdog nicht prüfbar — /pending nicht lesbar — nichts geändert`, data: { vmid: da.vmid, name, node: da.node } };
        const we = wp.find(x => x.key === 'watchdog');
        const wirksamW = we ? (typeof we.value === 'string' && we.value ? we.value : null) : (typeof cfg.watchdog === 'string' && cfg.watchdog ? cfg.watchdog : null);
        const hinweis = `nachrüsten bzw. korrigieren mit set_vm_watchdog (vmid ${da.vmid}, model ${WATCHDOG_MODELL}) und danach stop_vm/start_vm`;
        if (we && (we.pending !== undefined || !!we.delete)) return { success: false, error: `Vorhandene VM ${name} (VMID ${da.vmid}): watchdog noch ausstehend — stop_vm/start_vm nötig (wirksam ${wirksamW ?? '(keiner)'}, ausstehend ${we.delete ? 'Entfernen' : String(we.pending)}) — nichts geändert`, data: { vmid: da.vmid, name, node: da.node } };
        if (wirksamW !== WATCHDOG_WERT) return { success: false, error: `Vorhandene VM ${name} (VMID ${da.vmid}): watchdog erwartet ${WATCHDOG_WERT}, ist ${wirksamW ?? '(keiner)'} — nichts geändert; ${hinweis}`, data: { vmid: da.vmid, name, node: da.node } };
      }
      if (da.status !== 'running') await this.aufgabeOderFehler(await this.post<string>(`/nodes/${da.node}/qemu/${da.vmid}/status/start`, {}), 120_000, 'Starten');
      const a = await this.fabrik.fortsetzen({ name, ip: ip.replace(/\/\d+$/, ''), node: da.node, vmid: da.vmid, zeitlimitMs: 600_000 });
      if (!a.ok) return { success: false, error: `Fortsetzung von ${name} (VMID ${da.vmid}): ${a.meldung}`, data: { vmid: da.vmid, name, node: da.node } };
      const ga = await this.warteAufAgent(da.vmid, da.node, AGENT_WARTEN_MS);
      if (!ga.ok) return { success: false, error: `Fortsetzung von ${name} (VMID ${da.vmid}): ${a.meldung}\n${ga.meldung}`, data: { vmid: da.vmid, name, node: da.node } };
      await this.cloudInitLoesen(da.node, da.vmid);
      const sp = await this.get<{ path?: string }>('/storage/local').catch(() => ({} as { path?: string }));
      await this.fabrik.snippetEntfernen(da.node, `${sp.path ?? '/var/lib/vz'}/snippets/${snippetDatei(da.vmid)}`).catch(() => undefined);
      return { success: true, data: { vmid: da.vmid, name, node: da.node, ip: ip.replace(/\/\d+$/, ''), vorlage: tpl, fortgesetzt: true, ...(input.watchdog === WATCHDOG_MODELL ? { watchdog: WATCHDOG_MODELL } : {}), ...(zusatz.length ? { zusatzplatten: zusatz.map((gb, i) => ({ laufwerk: `scsi${i + 1}`, gb })) } : {}) }, display: `- vorhandene VM ${name} (VMID ${da.vmid}) fortgesetzt\n- ${a.meldung}` };
    }
    if (alle.some(v => v.name === name)) return { success: false, error: `Name ${name} ist in Proxmox vergeben` };
    const hindernisse = await this.fabrik.vorpruefung({ name, ip: ip.replace(/\/\d+$/, '') });
    if (hindernisse.length) return { success: false, error: hindernisse.join('; ') };
    const vmid = typeof input.new_vmid === 'number' ? input.new_vmid : parseInt(String(await this.get('/cluster/nextid')), 10);
    if (!(await this.vmidFrei(vmid))) return { success: false, error: `VMID ${vmid} ist vergeben` };
    const schritte: string[] = [];
    const clone: Record<string, unknown> = { newid: vmid, name, full: 1, target: node };
    // v1644 — Realfall 24.10. (5d960660): Proxmox klont nicht über Nodes in einen lokalen Speicher („can't clone to non-shared storage“).
    // Dann: auf den (gemeinsamen) Speicher der Vorlage an den Ziel-Node klonen und die Platte danach in den gewünschten Speicher verschieben.
    const wunsch = typeof input.storage === 'string' && input.storage ? input.storage : undefined;
    let verschiebenNach: string | undefined;
    if (wunsch) {
      const st = await this.get<{ type?: string; shared?: number }>(`/storage/${encodeURIComponent(wunsch)}`).catch(() => ({} as { type?: string; shared?: number }));
      const gemeinsam = !!st.shared || ['rbd', 'cephfs', 'nfs', 'cifs', 'glusterfs', 'iscsi', 'iscsidirect', 'pbs'].includes(String(st.type ?? ''));
      if (node !== vorlage.node && !gemeinsam) verschiebenNach = wunsch; else clone.storage = wunsch;
    }
    await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vorlage.node}/qemu/${tpl}/clone`, clone), 900_000, 'Klonen');
    this.vmCache = null;
    schritte.push(`VM ${name} (VMID ${vmid}) aus Vorlage ${tpl} auf ${node} geklont${ersatz.hinweis}`);
    if (verschiebenNach) {
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/move_disk`, { disk: 'scsi0', storage: verschiebenNach, delete: 1 }), 1_800_000, 'Platte verschieben');
      const nachher = await this.get<{ scsi0?: string }>(`/nodes/${node}/qemu/${vmid}/config`);
      if (!String(nachher.scsi0 ?? '').startsWith(`${verschiebenNach}:`)) return { success: false, error: `Platte von ${name} liegt nach dem Verschieben nicht auf ${verschiebenNach} (${String(nachher.scsi0 ?? '-').slice(0, 80)})`, data: { vmid, name, node, ip } };
      schritte.push(`Platte nach ${verschiebenNach} auf ${node} verschoben (lokaler Speicher, über den gemeinsamen Speicher der Vorlage geklont)`);
    }
    // Host-Schlüssel + Snippet
    const hs = await this.fabrik.hostSchluessel();
    // v1627 — Distribution der Vorlage aus ihrer Beschreibung („… aus <speicher>:import/<distro>-<stand>.qcow2“): wheel/dnf bei RPM-Familie
    const tplCfg = await this.get<{ description?: string }>(`/nodes/${vorlage.node}/qemu/${tpl}/config`).catch(() => ({} as { description?: string }));
    const tplDistro = distroAusImage(/aus (\S+\.qcow2)/.exec(String(tplCfg.description ?? ''))?.[1] ?? '');
    // v1758 (Owner 02.11.) — eigenes Konto des Owners (Standard „madh“, leer = keins) mit seinem Schlüssel aus dem Tresor, wie bei Windows
    const ownerKontoName = typeof input.owner_konto === 'string' ? input.owner_konto.trim().toLowerCase() : 'madh';
    const ownerKey = ownerKontoName ? await this.fabrik.ownerSchluessel?.().catch(() => undefined) : undefined;
    const daten = cloudInitBenutzerDaten({ familie: tplDistro ? DISTROS[tplDistro].familie : 'deb', hostname: name, alfredSchluessel: await this.fabrik.alfredSchluessel(), weitereSchluessel: typeof input.ssh_public_key === 'string' && input.ssh_public_key.trim() ? [input.ssh_public_key.trim()] : [], hostPrivat: hs.privat, hostOeffentlich: hs.oeffentlich, ...(ownerKontoName && ownerKey ? { ownerKonto: { name: ownerKontoName, schluessel: ownerKey } } : {}) });
    if (ownerKontoName && ownerKey) schritte.push(`Konto ${ownerKontoName} mit deinem SSH-Schlüssel (sudo)`);
    const snippetSpeicher = 'local';
    const sp = await this.get<{ path?: string }>(`/storage/${snippetSpeicher}`);
    const pfad = `${sp.path ?? '/var/lib/vz'}/snippets/${snippetDatei(vmid)}`;
    await this.fabrik.snippetSchreiben(node, pfad, daten);
    try {
      const konfig: Record<string, unknown> = {
        cicustom: `user=${snippetSpeicher}:snippets/${snippetDatei(vmid)}`,
        ipconfig0: `ip=${ip},gw=${input.gateway as string}`,
        agent: 'enabled=1',
        description: `Angelegt von Alfred (I5) aus Vorlage ${tpl} am ${new Date().toISOString().slice(0, 10)}. Host-Schlüssel ${hs.oeffentlich.split(' ')[1]?.slice(0, 16)}…`,
      };
      if (typeof input.nameserver === 'string' && input.nameserver.trim()) konfig.nameserver = input.nameserver.trim();
      // I8e Paket 2 — Watchdog vor dem ersten Start (SBD setzt den Gast damit selbst zurück)
      if (input.watchdog === WATCHDOG_MODELL) { konfig.watchdog = WATCHDOG_WERT; schritte.push(`Watchdog ${WATCHDOG_MODELL} (Aktion reset) in der Konfiguration`); }
      if (typeof input.memory === 'number') konfig.memory = input.memory;
      if (typeof input.cores === 'number') konfig.cores = input.cores;
      if (input.bridge || input.vlan_tag) konfig.net0 = `virtio,bridge=${(input.bridge as string) ?? 'vmbr0'}${input.vlan_tag ? `,tag=${input.vlan_tag as number}` : ''}`;
      await this.post(`/nodes/${node}/qemu/${vmid}/config`, konfig);
      if (typeof input.disk_size === 'number' && input.disk_size > 0) {
        await this.aufgabeOderFehler(await this.api<string>('PUT', `/nodes/${node}/qemu/${vmid}/resize`, { disk: 'scsi0', size: `${Math.floor(input.disk_size)}G` }), 120_000, 'Platte vergrößern');
      }
      if (zusatz.length) {
        const z = await this.linuxZusatzPlattenAnlegen(node, vmid, zusatz, wunsch);
        if (z.fehler) return { success: false, error: [...schritte, z.fehler].join('\n'), data: { vmid, name, node, ip } };
        // Fix-Welle M-11: die Verlegung des Cloud-Init-Laufwerks steht sichtbar im Ergebnis
        if (z.verlegt) schritte.push(`Cloud-Init-Laufwerk ${z.verlegt.von} → ${z.verlegt.nach} (Platz für die Zusatzplatten)`);
        schritte.push(`${zusatz.length === 1 ? 'Zusatzplatte' : `${zusatz.length} Zusatzplatten`} ${zusatz.map((gb, i) => `scsi${i + 1} ${gb} GB`).join(', ')}`);
      }
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${node}/qemu/${vmid}/status/start`, {}), 120_000, 'Starten');
      schritte.push(`gestartet mit ${ip}, Benutzer alfred, Host-Schlüssel von Alfred`);
      const a = await this.fabrik.anmelden({ name, ip: ip.replace(/\/\d+$/, ''), node, vmid, hostSchluessel: hs.oeffentlich, vorlage: tpl, zeitlimitMs: 600_000 });
      schritte.push(a.meldung);
      if (!a.ok) return { success: false, error: schritte.join('\n'), data: { vmid, name, node, ip } };
      // v1626 — Pflichtprüfung: ohne antwortenden Gast-Agent ist die Bereitstellung nicht fertig (Realfall docker-dev-01, 24.10.)
      const ga = await this.warteAufAgent(vmid, node, AGENT_WARTEN_MS);
      schritte.push(ga.meldung);
      if (!ga.ok) return { success: false, error: schritte.join('\n'), data: { vmid, name, node, ip } };
      // Cloud-Init ist in der VM abgeschaltet; Laufwerk und Snippet (mit dem privaten Host-Schlüssel) weg — das Laufwerk beim nächsten Kaltstart
      await this.cloudInitLoesen(node, vmid);
      schritte.push('Cloud-Init-Laufwerk zum Entfernen vorgemerkt');
    } finally {
      await this.fabrik.snippetEntfernen(node, pfad).catch(() => undefined);
      // Realfall 22.10. (docker-dev-01 startete nach Fehlschlag nicht mehr: „volume local:snippets/alfred-144-user.yaml does not exist“):
      // ohne Snippet darf kein Verweis darauf bleiben — Cloud-Init-Laufwerk mit entfernen (die VM hat ihre Daten vom ersten Start)
      await this.cloudInitLoesen(node, vmid);
    }
    schritte.push('Snippet am Knoten entfernt');
    return { success: true, data: { vmid, name, node, ip: ip.replace(/\/\d+$/, ''), vorlage: tpl, hostSchluessel: hs.oeffentlich, ...(input.watchdog === WATCHDOG_MODELL ? { watchdog: WATCHDOG_MODELL } : {}), ...(zusatz.length ? { zusatzplatten: zusatz.map((gb, i) => ({ laufwerk: `scsi${i + 1}`, gb })) } : {}) }, display: schritte.map(s => `- ${s}`).join('\n') };
  }

  /**
   * I8e — Zusatzplatten einer neuen Linux-VM (vor dem ersten Start) als scsi1…scsiN. Linux-Vorlagen tragen das Cloud-Init-Laufwerk auf
   * scsi1 (v1629: SCSI-CD, weil IDE/AHCI im schlanken Debian-Kernel fehlt) — es wird hinter die möglichen Zusatzplatten verlegt (erster
   * freier Platz ab scsi7), bleibt aber SCSI. Ein anderes Laufwerk auf einem der Plätze → Abbruch ohne Änderung (Meldung zurück).
   */
  private async linuxZusatzPlattenAnlegen(node: string, vmid: number, zusatz: number[], wunsch?: string): Promise<{ fehler?: string; verlegt?: { von: string; nach: string } }> {
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`);
    const st = wunsch ?? /^([\w-]+):/.exec(String(cfg.scsi0 ?? ''))?.[1];
    if (!st) return { fehler: 'Speicher für die Zusatzplatten unbekannt (storage angeben)' };
    const plaetze = zusatz.map((_, i) => `scsi${i + 1}`);
    const fremd = plaetze.filter(k => cfg[k] !== undefined && !String(cfg[k]).includes('cloudinit'));
    if (fremd.length) return { fehler: `Zusatzplatten: ${fremd.join(', ')} schon belegt (${fremd.map(k => String(cfg[k]).slice(0, 60)).join('; ')}) — nichts angehängt` };
    const ci = plaetze.filter(k => cfg[k] !== undefined);
    let verlegt: { von: string; nach: string } | undefined;
    if (ci.length) {
      const frei = Array.from({ length: 24 }, (_, i) => `scsi${i + 7}`).find(k => cfg[k] === undefined);
      if (!frei) return { fehler: 'Zusatzplatten: kein freier SCSI-Platz für das Cloud-Init-Laufwerk' };
      verlegt = { von: ci.join(', '), nach: frei };
      const ciSpeicher = /^([\w-]+):/.exec(String(cfg[ci[0]!]))?.[1] ?? st;
      // zwei Aufrufe: Löschen und Neuanlegen im selben Aufruf hängt von der Reihenfolge in Proxmox ab (pending-Änderungen)
      await this.post(`/nodes/${node}/qemu/${vmid}/config`, { delete: ci.join(',') });
      await this.post(`/nodes/${node}/qemu/${vmid}/config`, { [frei]: `${ciSpeicher}:cloudinit` });
    }
    const neu: Record<string, string> = {};
    zusatz.forEach((gb, i) => { neu[`scsi${i + 1}`] = `${st}:${gb},discard=on,iothread=1,ssd=1`; });
    await this.post(`/nodes/${node}/qemu/${vmid}/config`, neu);
    return verlegt ? { verlegt } : {};
  }

  /** v1629 — Snippet-Verweis und Cloud-Init-Laufwerk entfernen, egal an welchem Anschluss es hängt (alte Vorlagen ide2, neue scsi1) */
  private async cloudInitLoesen(node: string, vmid: number): Promise<void> {
    const cfg = await this.get<Record<string, unknown>>(`/nodes/${node}/qemu/${vmid}/config`).catch(() => ({} as Record<string, unknown>));
    const laufwerke = Object.keys(cfg).filter(k => /^(ide|sata|scsi)\d+$/.test(k) && String(cfg[k]).includes('cloudinit'));
    const weg = [...(cfg.cicustom !== undefined ? ['cicustom'] : []), ...laufwerke];
    if (weg.length) await this.post(`/nodes/${node}/qemu/${vmid}/config`, { delete: weg.join(',') }).catch(() => undefined);
  }

  /** v1626 — bis der Gast-Agent antwortet (höchstens `ms`); die Meldung nennt bei Misserfolg die Ursache aus Realfall docker-dev-01 */
  /** Einrichtung einer neuen Windows-VM über den Gast-Agenten nachholen (festes Skript, siehe WIN_EINRICHTUNG_NACHHOLEN) */
  private async windowsEinrichtungNachholen(vmid: number, node: string): Promise<string> {
    const b64 = Buffer.from(WIN_EINRICHTUNG_NACHHOLEN, 'utf16le').toString('base64');
    const { pid } = await this.post<{ pid: number }>(`/nodes/${node}/qemu/${vmid}/agent/exec`, { command: ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', b64] });
    // die Einrichtung selbst wiederholt bis zu 30× im Abstand von 20 s (Kontenverwaltung noch nicht bereit) — daher bis 12 min warten
    const ende = Date.now() + 720_000;
    while (Date.now() < ende) {
      await new Promise(res => setTimeout(res, 5_000));
      const st = await this.get<{ exited?: number | boolean; exitcode?: number; 'out-data'?: string; 'err-data'?: string }>(`/nodes/${node}/qemu/${vmid}/agent/exec-status?pid=${pid}`);
      if (st.exited) {
        const aus = String(st['out-data'] ?? '').split(/\r?\n/).filter(z => /^NACHHOLEN_/.test(z)).join(' ');
        return `Exit ${st.exitcode ?? '?'}: ${aus || String(st['err-data'] ?? '').trim().split(/\r?\n/)[0]?.slice(0, 160) || '(keine Ausgabe)'}`;
      }
    }
    return 'nach 12 min noch nicht fertig';
  }

  /**
   * Ruling R40 (Realfall L6-C 869080b1, 20.11.): sshd steht in der Vorlage auf Automatisch und erzeugt beim ersten Start eigene
   * Host-Schlüssel, bevor Cloudbase-Init Alfreds Schlüssel schreibt. Der erste SSH-Kontakt in dieser Lücke sperrte den Fernzugang.
   * Deshalb über den Gast-Agenten (Kanal über Proxmox) warten, bis Cloudbase-Init sich abgeschaltet hat UND die öffentliche
   * Host-Schlüsseldatei genau Alfreds Schlüssel enthält. Nach 5 min ohne Erfolg einmal die Einrichtung nachholen (probe-win25b).
   * Fail-closed: anderer Schlüssel nach abgeschlossener Einrichtung oder Zeitüberschreitung → kein SSH-Kontakt.
   */
  private async windowsHostSchluesselAbwarten(vmid: number, node: string, hostOeff: string, ms: number, nachholen: () => Promise<string>): Promise<{ ok: boolean; meldung: string }> {
    const start = Date.now();
    const soll = hostOeff.trim().split(/\s+/).slice(0, 2).join(' ');
    const befehl = '$ErrorActionPreference="Stop"; Write-Output ("CB=" + (Get-Service cloudbase-init).StartType); $p="C:\\ProgramData\\ssh\\ssh_host_ed25519_key.pub"; if (Test-Path -LiteralPath $p) { Write-Output ("HK=" + (Get-Content -LiteralPath $p -Raw).Trim()) } else { Write-Output "HK=" }';
    let letzte = ''; let nachgeholt = '';
    while (Date.now() - start < ms) {
      const r = await this.gastAusfuehren(node, vmid, ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', befehl], undefined, 60_000)
        .catch((e: Error) => ({ code: -1, stdout: '', stderr: e.message }));
      if (r.code === 0) {
        const zeilen = r.stdout.split(/\r?\n/).map(z => z.trim());
        const cb = zeilen.find(z => z.startsWith('CB='))?.slice(3) ?? '';
        const ist = (zeilen.find(z => z.startsWith('HK='))?.slice(3) ?? '').split(/\s+/).slice(0, 2).join(' ');
        const s = Math.round((Date.now() - start) / 1000);
        if (cb === 'Disabled' && ist === soll) return { ok: true, meldung: `Gast-Agent bestätigt nach ${s} s: Cloudbase-Init fertig, Host-Schlüssel in der VM ist Alfreds${nachgeholt ? ` (Einrichtung nachgeholt: ${nachgeholt})` : ''}` };
        if (cb === 'Disabled' && ist && ist !== soll) return { ok: false, meldung: `Gast-Agent: Cloudbase-Init fertig, aber der Host-Schlüssel in der VM ist NICHT Alfreds (${ist.slice(0, 40)}…) — kein SSH-Kontakt` };
        letzte = `Cloudbase-Init ${cb || '?'}, Host-Schlüssel ${!ist ? 'fehlt' : ist === soll ? 'passt' : 'noch der von sshd erzeugte'}`;
      } else letzte = (r.stderr || r.stdout).trim().split('\n').slice(-1)[0] ?? '';
      if (!nachgeholt && Date.now() - start > 300_000) nachgeholt = await nachholen().catch((e: Error) => `Fehler: ${e.message.slice(0, 160)}`);
      await new Promise(res => setTimeout(res, WIN_SCHLUESSEL_ABSTAND_MS));
    }
    return { ok: false, meldung: `Gast-Agent bestätigt Alfreds Host-Schlüssel nach ${Math.round(ms / 1000)} s nicht (${letzte.slice(0, 160)})${nachgeholt ? `; Nachholen: ${nachgeholt}` : ''} — kein SSH-Kontakt` };
  }

  private async warteAufAgent(vmid: number, node: string, ms: number): Promise<{ ok: boolean; meldung: string }> {
    const ende = Date.now() + ms;
    let letzte = '';
    for (;;) {
      const r = await this.agentStatus(vmid, node).catch((e: Error) => ({ success: false, error: e.message } as SkillResult));
      if (r.success) return { ok: true, meldung: r.display ?? 'Gast-Agent antwortet' };
      letzte = r.error ?? '';
      if (Date.now() >= ende) break;
      await new Promise(res => setTimeout(res, AGENT_ABSTAND_MS));
    }
    return { ok: false, meldung: `Gast-Agent antwortet nach ${Math.round(ms / 1000)} s nicht (${letzte.slice(0, 160)}). Häufigste Ursache: qemu-guest-agent konnte beim ersten Start nicht installiert werden (kein Internet im Netz der VM) — VM und Fernzugang bestehen, Agent per Change nachinstallieren.` };
  }

  /** VM oder Vorlage entfernen — nur mit passendem Namen, nie geschützte; laufende nur mit force_stop. Danach Fernzugang/CMDB abmelden. */
  private async deleteVm(input: Record<string, unknown>): Promise<SkillResult> {
    const f = this.pruefeEingabe({ ...input, action: 'delete_vm' });
    if (f) return { success: false, error: f };
    const vmid = Number(input.vmid);
    const name = String(input.vm_name).trim();
    this.vmCache = null;
    const vm = (await this.getAllVms()).find(v => v.vmid === vmid);
    if (!vm) return { success: true, data: { vmid, schonWeg: true }, display: `VMID ${vmid} gibt es nicht (mehr)` };
    if (vm.name !== name) return { success: false, error: `VMID ${vmid} heißt „${vm.name}“, nicht „${name}“ — nichts gelöscht` };
    if (vm.type !== 'qemu') return { success: false, error: 'delete_vm gilt nur für QEMU-VMs' };
    const cfg = await this.get<{ protection?: number; description?: string }>(`/nodes/${vm.node}/qemu/${vmid}/config`);
    if (cfg.protection) return { success: false, error: `${name} ist geschützt (protection) — nichts gelöscht` };
    const bauVm = String(cfg.description ?? '').startsWith('Windows-Vorlage von Alfred (I8a)');
    const st = await this.get<{ status?: string }>(`/nodes/${vm.node}/qemu/${vmid}/status/current`);
    if (st.status === 'running') {
      if (input.force_stop !== true) return { success: false, error: `${name} läuft — erst herunterfahren (oder force_stop)` };
      await this.aufgabeOderFehler(await this.post<string>(`/nodes/${vm.node}/qemu/${vmid}/status/stop`, {}), 120_000, 'Stoppen');
    }
    let hinweis = '';
    try {
      await this.aufgabeOderFehler(await this.del<string>(`/nodes/${vm.node}/qemu/${vmid}?purge=1&destroy-unreferenced-disks=1`), 600_000, 'Löschen');
    } catch (err) {
      // v1736 — Realfall 7f04dc5f (01.11.): die Suche nach verwaisten Platten durchsucht jeden Speicher des Knotens; nvme001 ist für pve
      // eingetragen, die Volume Group fehlt dort („no such logical volume“, vgscan Exit 5). Die eigenen Platten waren da schon gelöscht,
      // die VM blieb ohne Platten stehen. Dann: Verweise auf nicht mehr vorhandene Platten aus der Konfiguration nehmen und ohne die Suche löschen.
      if (!/no such logical volume|vgscan|is not online|not available on node|unable to activate storage/i.test((err as Error).message)) throw err;
      const cfg = await this.get<Record<string, unknown>>(`/nodes/${vm.node}/qemu/${vmid}/config`);
      const weg: string[] = [];
      for (const [k, v] of Object.entries(cfg)) {
        if (!/^(scsi|sata|ide|virtio|efidisk|tpmstate|unused)\d+$/.test(k) || String(v).includes('media=cdrom')) continue;
        const volid = String(v).split(',')[0]!;
        const sp = volid.split(':')[0]!;
        const da = await this.get<Array<{ volid: string }>>(`/nodes/${vm.node}/storage/${sp}/content?vmid=${vmid}`).then(l => l.some(x => x.volid === volid)).catch(() => true);
        if (!da) weg.push(k);
      }
      if (weg.length) await this.post(`/nodes/${vm.node}/qemu/${vmid}/config`, { delete: weg.join(',') });
      await this.aufgabeOderFehler(await this.del<string>(`/nodes/${vm.node}/qemu/${vmid}?purge=1`), 600_000, 'Löschen (ohne Suche nach verwaisten Platten)');
      hinweis = ` — Suche nach verwaisten Platten übersprungen (${(err as Error).message.slice(0, 120)}); ${weg.length ? `bereits gelöschte Platten aus der Konfiguration entfernt: ${weg.join(', ')}` : 'alle Platten waren noch referenziert'}`;
    }
    this.vmCache = null;
    // v1689 — eine wiederhergestellte Kopie trägt bis zur Umbenennung den Namen des Originals: Fernzugang und Server-Eintrag
    // gehören dann dem weiterlaufenden Original und bleiben (Rückweg eines Restoretests hätte sonst das Original abgemeldet)
    const nurVmid = (await this.getAllVms().catch(() => [])).some(v => v.vmid !== vmid && v.name === name);
    const ab = this.fabrik ? await this.fabrik.abmelden({ name, node: vm.node, vmid, ...(nurVmid ? { nurVmid } : {}) }).catch((e: Error) => `Abmelden fehlgeschlagen: ${e.message}`) : '';
    // Ruling R39 (I8e L6): Alfreds Windows-Bau-VM — ihr Antwort-ISO (Antwortdatei mit Einmal-Kennwort) gehört zu ihr und geht mit
    let antwortIso = '';
    if (bauVm) {
      const volid = `local:iso/alfred-antwort-${vmid}.iso`;
      const r = await this.deleteIso({ volid, node: vm.node }).catch((e: Error) => ({ success: false, error: e.message } as SkillResult));
      antwortIso = r.success ? (r.data as { entfernt?: boolean })?.entfernt ? `. Antwort-ISO ${volid} entfernt` : '' : `. Antwort-ISO ${volid} NICHT entfernt: ${r.error ?? '?'}`;
    }
    return { success: true, data: { vmid, name, node: vm.node, entfernt: true }, display: `VM ${name} (VMID ${vmid}) auf ${vm.node} entfernt${hinweis}${ab ? `. ${ab}` : ''}${antwortIso}` };
  }

  private async listNetworksAction(input: Record<string, unknown>): Promise<SkillResult> {
    const node = (input.node as string) ?? this.config.defaultNode ?? "pve1";
    const nets = await this.get<Array<Record<string, unknown>>>(`/nodes/${node}/network`);

    const lines = nets
      .filter((n: any) => n.type === 'bridge' || n.type === 'bond' || n.type === 'vlan')
      .map((n: any) => `| ${n.iface ?? '?'} | ${n.type} | ${n.address ?? 'dhcp'} | ${n.bridge_ports ?? '-'} | ${n.comments ?? ''} |`);

    const display = `## Proxmox Netzwerk (${node})\n\n| Interface | Typ | IP | Ports | Kommentar |\n|-----------|-----|-------|-------|------|\n${lines.join('\n')}`;
    return { success: true, data: nets, display };
  }

  private async waitReady(input: Record<string, unknown>): Promise<SkillResult> {
    const vmid = input.vmid as number;
    if (!vmid) return { success: false, error: 'vmid erforderlich' };
    const node = (input.node as string) ?? this.config.defaultNode ?? "pve1";

    // Poll VM status for up to 120 seconds
    const maxWait = 120_000;
    const start = Date.now();
    let status = 'unknown';

    while (Date.now() - start < maxWait) {
      try {
        const resolved = await this.resolveVm(vmid, node);
        const vmStatus = await this.get<Record<string, unknown>>(`/nodes/${resolved.node}/${resolved.type}/${vmid}/status/current`);
        status = vmStatus.status as string ?? 'unknown';
        if (status === 'running') {
          const waited = Math.round((Date.now() - start) / 1000);
          return {
            success: true,
            data: { vmid, status, waitedSeconds: waited },
            display: `✅ VM ${vmid} ist running (nach ${waited}s)`,
          };
        }
      } catch { /* VM might not exist yet (clone in progress) */ }
      await new Promise(r => setTimeout(r, 5_000));
    }

    return { success: false, error: `VM ${vmid} nach ${maxWait / 1000}s nicht ready (Status: ${status})` };
  }
}
