/**
 * Spec Infrastruktur-Vorhaben, I4b Teil 4 (Owner 22.10.2026: Standard-Changes „wie vorgeschlagen“, 5b-11 a–g) — vorab freigegebene
 * Vorlagen. Der Owner gibt jede Vorlage EINMAL frei (Button, an Schlüssel+Version gebunden, einzeln widerrufbar); danach darf Alfred
 * daraus innerhalb fester Grenzen Changes ohne Einzel-Ja anlegen. Jeder so erzeugte Change durchläuft dieselbe Planprüfung und
 * denselben Motor (Wartungsfenster, Sperrzeiten, Ankündigung). Die Grenzen prüft die Vorlage selbst, ohne Modell.
 *
 * Nie Standard (5b-11): Firewall/DNS/Netz/VLAN, Datenbanken, Datenlöschung, Hauptversions-Upgrades, Migrationen, Windows-Neustarts —
 * ausgenommen der Neustart in Vorlage (i) Windows-Updates im Wartungsfenster (Spec I8 3b-1, freigegeben 01.11.) und in Vorlage (j)
 * Sicherheits-Grundlinie (Spec I8 3b-2, Owner 07.11. „ja, so vorbereiten“).
 */
import { createHash } from 'node:crypto';
import { LINUX_BEFEHLE } from './sammler.js';
import type { Pruefung } from './change-schritte.js';
import { fensterAus, fensterStart, osUpdateSchritte } from './os-updates.js';
import { winUpdateSchritte } from './windows-updates.js';
import { winGrundlinieSchritte } from './windows-grundlinie.js';
import { profilSchritte } from './pruefprofile.js';
import { linuxSchritte, windowsSchritte, neueresImage, gepflegte, KRITISCH_TAGE, type CloudImage, type VmVorlage, type WindowsQuellen } from './vorlagen-pflege.js';
import { PLATZ_SCHAFFEN_BEFEHL } from './speicher.js';
export { PLATZ_SCHAFFEN_BEFEHL };

/** S1 (Spec 2026-10-27-standard-changes-eingangskontrolle §4.1) — Annahme einer Vorlage: lesende Prüfung, beim Anlegen UND als erster Schritt */
export interface Annahme { id: string; text: string; pruefung: Pruefung }

export interface StandardKontext {
  vm(nameOderId: string): Promise<{ assetId: string; vmid: number; node: string; name: string } | { fehler: string }>;
  /** Proxmox-VM, auf der ein Fernzugang läuft (gleiche IP) */
  vmFuerZugang(zugang: string): Promise<{ assetId: string; vmid: number; node: string; name: string } | undefined>;
  zugangAsset(zugang: string): Promise<string | undefined>;
  container(zugang: string, name: string): { image: string; gesundheit?: string; zustand: string; composeProjekt?: string; composeDienst?: string; composeDatei?: string } | undefined;
  snapshots(vmid: number, node: string): Promise<Array<{ name: string }>>;
  /** Schalter „Sicherheitsupdates automatisch“ je Fernzugang (5b-8) */
  updatesAn(zugang: string): Promise<boolean>;
  /** Anzahl Standard-Changes dieser Vorlage mit diesem Merkmal seit `seit` */
  anzahl(vorlage: string, merkmal: string, seit: number): Promise<number>;
  /** S4 — Fernzugänge mit Schalter „Sicherheitsupdates an“, Reihenfolge: unkritische zuerst (CMDB), sonst nach Name */
  zugaengeMitUpdates?(): Promise<string[]>;
  /** I8b — Fernzugang ist ein Windows-System (PowerShell über OpenSSH) */
  istWindows?(zugang: string): boolean;
  /** Vorlage (f) — NPM-Zertifikat nach ID */
  zertifikat?(id: number): Promise<{ id: number; domains: string[]; provider: string; ablauf?: string } | undefined>;
  /** v2046 — VM-Vorlagen des Clusters mit nächster freier VMID je Art, Bezugsquellen der Herausgeber */
  vmVorlagen?(): Promise<{ vorlagen: VmVorlage[]; naechste: { linux: number; windows: number } }>;
  cloudImages?(distro: string): Promise<CloudImage[]>;
  windowsQuellen?(sprache: string): Promise<WindowsQuellen>;
  /** v2077 — VMs mit erprobbarer Sicherung, auf denen Alfred einen Fernzugang hat */
  restoreKandidaten?(): Promise<Array<{ assetId: string; vmid: number; name: string; node: string; zeit: number; gb: number }>>;
  /** S3 — vom Owner bestätigtes Prüfprofil des Assets (undefined = keins) */
  pruefprofil?(assetId: string): Promise<Pruefung[] | undefined>;
  jetzt: Date;
}

export interface Vorlage {
  key: string; version: number; titel: string;
  /** Was die Vorlage tut und welche Grenzen gelten (steht in der Freigabe-Frage) */
  beschreibung: string;
  parameter: Record<string, string>;
  verfuegbar: boolean; folgt?: string;
  /** I8b — nur für dieses System (Serie wählt die Hosts danach); ohne Angabe Linux */
  system?: 'linux' | 'windows';
  /** S1 — wovon die Vorlage ausgeht (Texte gehen in den Abdruck: geänderte Annahmen = neue Freigabe) */
  annahmenText?: string[];
  annahmen?(p: Record<string, unknown>, k: StandardKontext): Promise<Annahme[]>;
  erzeuge?(p: Record<string, unknown>, k: StandardKontext): Promise<{ plan: Record<string, unknown>; merkmal: string } | { fehler: string }>;
}

const DB_ODER_HA = /(postgres|mysql|mariadb|mongo|redis|valkey|influx|timescale|clickhouse|elasticsearch|opensearch|cassandra|home-?assistant|homeassistant|zigbee2mqtt|mosquitto)/i;
const NAME = /^[\w.-]{1,80}$/;
const PFAD = /^\/[\w./-]{1,200}$/;
const tag = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, '');
const txt = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** v1748 — außerhalb des Startbereichs: Start beim nächsten Fensterbeginn (eine Serie überschreibt das mit ihrem eigenen Zeitpunkt) */
const fensterAb = (jetzt: Date, f: { von: string; bis: string }) => { const ab = fensterStart(jetzt, f); return ab ? { geplantAb: ab } : {}; };

/** Snapshot-Name der Vorlage a: alfred_JJJJMMTT_<Tage>d (Proxmox erlaubt Buchstaben, Ziffern, _ und -) */
export function snapshotName(d: Date, tage: number): string { return `alfred_${tag(d)}_${tage}d`; }
/**
 * v1751 — Realfall 02.11. 00:40 (6a669184): der Snapshot eines am selben Tag abgebrochenen Changes trug denselben Namen →
 * „already used“. Ist der Name auf der VM belegt, bekommt der neue eine laufende Nummer (alfred_JJJJMMTT_7d_2 …).
 */
export async function freierSnapshotName(k: StandardKontext, vm: { vmid: number; node: string }, tage: number): Promise<string> {
  const basis = snapshotName(k.jetzt, tage);
  const belegt = new Set((await k.snapshots(vm.vmid, vm.node).catch(() => [])).map(s => s.name));
  if (!belegt.has(basis)) return basis;
  for (let i = 2; i < 100; i++) if (!belegt.has(`${basis}_${i}`)) return `${basis}_${i}`;
  return `${basis}_${Date.now() % 100000}`;
}
export function snapshotAbgelaufen(name: string, jetzt: Date): boolean {
  const m = /^alfred_(\d{4})(\d{2})(\d{2})_(\d{1,2})d(?:_\d{1,5})?$/.exec(name);
  if (!m) return false;
  const ende = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + Number(m[4]) * 86_400_000;
  return jetzt.getTime() >= ende;
}
/** Tag mit festgelegter Hauptversion (z. B. 2, 2.3, 16-alpine, v1.4) — nicht latest/leer */
export function hauptversionFest(image: string): boolean {
  const t = image.replace(/@sha256:.*$/, '').split('/').pop()!.split(':')[1];
  return !!t && t !== 'latest' && /^v?\d+/.test(t);
}

export const VORLAGEN: Vorlage[] = [
  {
    key: 'snapshot_anlegen', version: 1, titel: '(a) Snapshot anlegen',
    beschreibung: 'Proxmox-Snapshot einer VM mit Namen alfred_JJJJMMTT_<Tage>d anlegen und prüfen. Haltbarkeit 1–14 Tage; abgelaufene löscht die Vorlage „snapshot_aufraeumen“. Kein Ausfall.',
    parameter: { vm: 'VM-Name oder VM-Nummer', tage: 'Haltbarkeit 1–14 (Standard 7)' }, verfuegbar: true,
    async erzeuge(p, k) {
      const vm = await k.vm(txt(p.vm) || String(p.vm ?? '')); if ('fehler' in vm) return vm;
      const tage = Number(p.tage ?? 7);
      if (!Number.isInteger(tage) || tage < 1 || tage > 14) return { fehler: 'tage 1–14' };
      const name = await freierSnapshotName(k, vm, tage);
      return { merkmal: `${vm.vmid}`, plan: {
        titel: `Standard: Snapshot ${name} für ${vm.name}`, begruendung: `Standard-Change (a) — Sicherungspunkt für ${vm.name}, haltbar ${tage} Tage.`, typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: [vm.assetId],
        schritte: [
          { titel: 'VM-Zustand lesen', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: vm.vmid, node: vm.node } },
          { titel: `Snapshot ${name} anlegen`, art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name, description: `Alfred Standard-Change, haltbar ${tage} Tage` }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_snapshots', parameter: { vmid: vm.vmid, node: vm.node }, erwartet: name }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name } } },
        ] } };
    },
  },
  {
    key: 'snapshot_aufraeumen', version: 1, titel: '(a) Eigene abgelaufene Snapshots löschen',
    beschreibung: 'Löscht auf einer VM nur Snapshots, die Alfred selbst angelegt hat (Name alfred_JJJJMMTT_<Tage>d) und deren Haltbarkeit abgelaufen ist. Fremde Snapshots werden nie berührt. Kein Ausfall.',
    parameter: { vm: 'VM-Name oder VM-Nummer' }, verfuegbar: true,
    async erzeuge(p, k) {
      const vm = await k.vm(txt(p.vm) || String(p.vm ?? '')); if ('fehler' in vm) return vm;
      const alt = (await k.snapshots(vm.vmid, vm.node)).map(s => s.name).filter(n => snapshotAbgelaufen(n, k.jetzt));
      if (!alt.length) return { fehler: `Keine abgelaufenen Alfred-Snapshots auf ${vm.name}` };
      return { merkmal: `${vm.vmid}`, plan: {
        titel: `Standard: abgelaufene Alfred-Snapshots auf ${vm.name} löschen`, begruendung: `Standard-Change (a) — ${alt.length} eigene Snapshots abgelaufen: ${alt.join(', ')}.`, typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: [vm.assetId],
        ohneSicherungGrund: 'löscht nur eigene, abgelaufene Snapshots',
        schritte: alt.map(n => ({ titel: `Snapshot ${n} löschen`, art: 'aktion', skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name: n }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_snapshots', parameter: { vmid: vm.vmid, node: vm.node }, nichtEnthalten: n }, rueckweg: { keiner: 'abgelaufener Alfred-Snapshot' } })),
      } };
    },
  },
  {
    key: 'vorlage_neu_bauen', version: 2, titel: '(b) VM-Vorlage neu bauen',
    beschreibung: 'VM-Vorlagen von Alfred (Linux und Windows) aktuell halten: monatlich, bei kritischen oder aktiv ausgenutzten Lücken sofort (Windows in der folgenden Nacht). Linux: neues Image des Herausgebers mit Prüfsumme laden und Vorlage bauen. Windows: neuestes ISO von Microsoft und VirtIO laden, unbeaufsichtigt installieren und dabei alle Windows-Updates einspielen; bleibt ein Sicherheitsupdate offen, entsteht keine Vorlage. Danach startet eine Probe-VM ohne Netz; erst wenn sie sauber hochfährt, nehmen neue VMs die neue Vorlage. Die letzte alte Vorlage bleibt als Rückfall, ältere von Alfred gebaute samt nicht mehr gebrauchter Images werden gelöscht. Nie: laufende VMs, fremde Vorlagen, Wechsel der Server-Hauptversion. Eine Vorlage nach der anderen.',
    parameter: { vorlage: 'VMID der Vorlage, die erneuert wird' }, verfuegbar: true,
    async erzeuge(p, k) {
      if (!k.vmVorlagen || !k.cloudImages || !k.windowsQuellen) return { fehler: 'Bestand der VM-Vorlagen ist hier nicht verfügbar' };
      const { vorlagen, naechste } = await k.vmVorlagen();
      const v = vorlagen.find(x => x.vmid === Number(p.vorlage));
      if (!v) return { fehler: `VMID ${String(p.vorlage)} ist keine VM-Vorlage (proxmox list_vorlagen)` };
      if (!gepflegte(vorlagen).includes(v)) return { fehler: `${v.name}: ${v.art === 'fremd' || !v.familie ? 'nicht von Alfred gebaut bzw. Herkunft nicht lesbar — wird nicht automatisch erneuert' : 'durch eine neuere Vorlage abgelöst'}` };
      const merkmal = `vorlage:${v.familie!}`;
      if (await k.anzahl('vorlage_neu_bauen', merkmal, k.jetzt.getTime() - KRITISCH_TAGE * 86_400_000) > 0) return { fehler: `${v.familie!}: höchstens 1× in ${KRITISCH_TAGE} Tagen` };
      const knoten = (await k.zugangAsset(v.node)) ?? v.node;
      const kopf = (name: string, was: string) => ({
        titel: `Standard: VM-Vorlage ${v.familie!} erneuern (${v.name} → ${name})`, begruendung: `Standard-Change (b) — ${was}. Neue VMs starten damit ohne die Lücken des alten Stands; laufende VMs sind nicht betroffen.`,
        typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: [knoten], ohneSicherungGrund: 'es entsteht nur Neues; die bisherige Vorlage bleibt unverändert als Rückfall',
      });
      if (v.art === 'linux') {
        const i = neueresImage(v, await k.cloudImages(v.distro!));
        if (!i) return { fehler: `${v.name}: der Herausgeber hat keinen neueren Stand als ${v.stand ?? '?'}` };
        const s = linuxSchritte(v, i, naechste.linux);
        return 'fehler' in s ? s : { merkmal, plan: { ...kopf(s.name, `Stand ${v.stand ?? '?'} → ${i.stand}`), schritte: s.schritte } };
      }
      const s = windowsSchritte(v, await k.windowsQuellen(v.sprache!), naechste.windows, k.jetzt);
      if ('fehler' in s) return s;
      if (vorlagen.some(x => x.name === s.name)) return { fehler: `${s.name} gibt es schon` };
      return { merkmal, plan: { ...kopf(s.name, `Build ${v.stand ?? '?'}, neu aus ${s.iso.split('/').pop()!} mit allen Windows-Updates; Testversion läuft ab dem Klonen neu`), ...fensterAb(k.jetzt, { von: '00:30', bis: '02:45' }), schritte: s.schritte } };
    },
  },
  {
    key: 'sicherheitsupdates', version: 1, titel: '(c) Sicherheitsupdates einspielen',
    beschreibung: 'Nur für Hosts mit Schalter „Sicherheitsupdates an“, die als Proxmox-VM laufen: Snapshot (3 Tage) → apt-get update → unattended-upgrade (nur Sicherheitsquellen) → Prüfung, dass keine Sicherheitsupdates offen sind, und Erreichbarkeit. Rückweg: Snapshot zurücksetzen. Im Wartungsfenster. Kein Neustart.',
    parameter: { zugang: 'Fernzugang-Name' }, verfuegbar: true,
    annahmenText: ['Debian-artiges System (apt)', 'unattended-upgrades ist installiert', 'keine Paketverwaltung blockiert (dpkg sauber)', 'Gast-Agent der VM antwortet'],
    async annahmen(p, k) {
      const z = txt(p.zugang);
      const vm = await k.vmFuerZugang(z);
      return [
        { id: 'os', text: 'Debian-artiges System (apt)', pruefung: { typ: 'befehl', zugang: z, befehl: 'cat /etc/os-release', erwartet: 'debian' } },
        { id: 'unattended', text: 'unattended-upgrades ist installiert', pruefung: { typ: 'befehl', zugang: z, befehl: "dpkg-query -W -f '${Status}' unattended-upgrades", erwartet: 'install ok installed' } },
        { id: 'dpkg', text: 'keine Paketverwaltung blockiert (dpkg sauber)', pruefung: { typ: 'befehl', zugang: z, befehl: 'dpkg --audit', nichtEnthalten: 'package' } },
        ...(vm ? [{ id: 'agent', text: 'Gast-Agent der VM antwortet', pruefung: { typ: 'skill' as const, skill: 'proxmox', aktion: 'agent_status', parameter: { vmid: vm.vmid, node: vm.node } } }] : []),
      ];
    },
    async erzeuge(p, k) {
      const z = txt(p.zugang);
      if (!NAME.test(z)) return { fehler: 'zugang fehlt' };
      if (k.istWindows?.(z)) return { fehler: `${z} ist ein Windows-System — dafür gibt es die Vorlage (i) windows_updates` };
      if (!(await k.updatesAn(z))) return { fehler: `Schalter „Sicherheitsupdates“ ist für ${z} aus — nur Info (Owner 22.10.)` };
      const vm = await k.vmFuerZugang(z);
      if (!vm) return { fehler: `${z} läuft nicht als Proxmox-VM — ohne Snapshot kein Standard-Change (Proxmox-Knoten nur als Normal-Change)` };
      const snap = await freierSnapshotName(k, vm, 3);
      const rueck = { skill: 'proxmox', aktion: 'rollback_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name: snap } };
      return { merkmal: z, plan: {
        titel: `Standard: Sicherheitsupdates ${z}`, begruendung: `Standard-Change (c) — Sicherheitsupdates auf ${z} (VM ${vm.vmid}), Snapshot ${snap} als Rückweg.`, typ: 'normal', risiko: 'mittel', ausfallMinuten: 5, betroffen: [vm.assetId, ...((await k.zugangAsset(z)) ? [(await k.zugangAsset(z))!] : [])],
        schritte: [
          { titel: `Snapshot ${snap}`, art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name: snap, description: 'Alfred Standard-Change Sicherheitsupdates, haltbar 3 Tage' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_snapshots', parameter: { vmid: vm.vmid, node: vm.node }, erwartet: snap }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: vm.vmid, node: vm.node, name: snap } } },
          { titel: 'Paketlisten aktualisieren', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: z, befehl: 'apt-get update' }, pruefung: { typ: 'befehl', zugang: z, befehl: 'apt list --upgradable' }, rueckweg: rueck, zeitlimitS: 600 },
          { titel: 'Sicherheitsupdates einspielen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: z, befehl: 'unattended-upgrade -v' }, pruefung: { typ: 'befehl', zugang: z, befehl: 'apt list --upgradable', nichtEnthalten: '-security' }, rueckweg: rueck, zeitlimitS: 3600 },
          { titel: 'Host erreichbar', art: 'pruefung', pruefung: { typ: 'befehl', zugang: z, befehl: 'uptime' } },
        ] } };
    },
  },
  {
    key: 'image_aktualisieren', version: 1, titel: '(d) Container-Image derselben Hauptversion aktualisieren',
    beschreibung: 'Nur Compose-Dienste mit Healthcheck und festgelegter Hauptversion im Tag (nicht latest), nie Datenbanken oder Home Assistant: altes Image merken → pull + up -d des Dienstes → warten bis healthy. Rückweg: altes Image zurücktaggen und den Dienst neu starten.',
    parameter: { zugang: 'Fernzugang-Name', container: 'Containername' }, verfuegbar: true,
    async erzeuge(p, k) {
      const z = txt(p.zugang), name = txt(p.container);
      if (!NAME.test(z) || !NAME.test(name)) return { fehler: 'zugang und container angeben' };
      const c = k.container(z, name);
      if (!c) return { fehler: `Container ${name} auf ${z} nicht im Bestand` };
      if (DB_ODER_HA.test(c.image) || DB_ODER_HA.test(name)) return { fehler: 'Datenbanken und Home Assistant sind nie Standard-Changes' };
      if (!c.gesundheit) return { fehler: `${name} hat keinen Healthcheck — ohne Prüfung kein Standard-Change` };
      if (!hauptversionFest(c.image)) return { fehler: `Image ${c.image} hat keine festgelegte Hauptversion (latest) — als Normal-Change planen` };
      if (!c.composeProjekt || !c.composeDienst || !c.composeDatei || !PFAD.test(c.composeDatei) || !NAME.test(c.composeProjekt) || !NAME.test(c.composeDienst)) return { fehler: `${name} ist kein Compose-Dienst mit bekannter Datei` };
      const dc = `docker compose -f ${c.composeDatei} -p ${c.composeProjekt}`;
      const bild = c.image.replace(/@sha256:.*$/, '');
      return { merkmal: `${z}:${name}`, plan: {
        titel: `Standard: Image ${bild} für ${name} aktualisieren`, begruendung: `Standard-Change (d) — gleiche Hauptversion (${bild}), Rückweg über das alte Image.`, typ: 'normal', risiko: 'niedrig', ausfallMinuten: 2,
        betroffen: [...((await k.zugangAsset(z)) ? [(await k.zugangAsset(z))!] : [])], ohneSicherungGrund: 'das alte Image bleibt lokal erhalten (Rückweg per docker tag)',
        schritte: [
          { titel: 'Altes Image merken', art: 'aktion', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: z, befehl: `docker inspect --format "{{.Image}}" ${name}` } },
          { titel: 'Image holen und Dienst neu erstellen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: z, befehl: `${dc} pull ${c.composeDienst} && ${dc} up -d ${c.composeDienst}` }, pruefung: { typ: 'befehl', zugang: z, befehl: LINUX_BEFEHLE.docker, erwartet: name }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: z, befehl: `docker tag {{schritt1.ausgabe}} ${bild} && ${dc} up -d ${c.composeDienst}` } }, zeitlimitS: 900, beiFehler: 'rueckweg' },
          { titel: 'Warten bis healthy', art: 'warten', pruefung: { typ: 'container_healthy', zugang: z, container: name }, zeitlimitS: 300 },
        ] } };
    },
  },
  {
    key: 'neustart_unhealthy', version: 1, titel: '(e) Container bei „unhealthy“ neu starten',
    beschreibung: 'Nur wenn der Container laut letztem Bestand unhealthy ist, höchstens 1× je Tag und Container, nie Datenbanken oder Home Assistant: docker restart → warten bis healthy (5 min). Kein Rückweg nötig.',
    parameter: { zugang: 'Fernzugang-Name', container: 'Containername' }, verfuegbar: true,
    async erzeuge(p, k) {
      const z = txt(p.zugang), name = txt(p.container);
      if (!NAME.test(z) || !NAME.test(name)) return { fehler: 'zugang und container angeben' };
      const c = k.container(z, name);
      if (!c) return { fehler: `Container ${name} auf ${z} nicht im Bestand` };
      if (DB_ODER_HA.test(c.image) || DB_ODER_HA.test(name)) return { fehler: 'Datenbanken und Home Assistant sind nie Standard-Changes' };
      if (c.gesundheit !== 'unhealthy') return { fehler: `${name} ist laut Bestand nicht unhealthy (${c.gesundheit ?? 'ohne Healthcheck'})` };
      if ((await k.anzahl('neustart_unhealthy', `${z}:${name}`, k.jetzt.getTime() - 24 * 3_600_000)) > 0) return { fehler: `${name} wurde in den letzten 24 h schon neu gestartet — höchstens 1× je Tag` };
      return { merkmal: `${z}:${name}`, plan: {
        titel: `Standard: ${name} neu starten (unhealthy)`, begruendung: `Standard-Change (e) — ${name} auf ${z} meldet unhealthy.`, typ: 'normal', risiko: 'niedrig', ausfallMinuten: 1,
        betroffen: [...((await k.zugangAsset(z)) ? [(await k.zugangAsset(z))!] : [])], ohneSicherungGrund: 'Neustart verändert keine Daten',
        schritte: [
          { titel: 'Container neu starten', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: z, befehl: `docker restart ${name}` }, pruefung: { typ: 'befehl', zugang: z, befehl: LINUX_BEFEHLE.docker, erwartet: name }, rueckweg: { keiner: 'Neustart hat keinen Rückweg' } },
          { titel: 'Warten bis healthy', art: 'warten', pruefung: { typ: 'container_healthy', zugang: z, container: name }, zeitlimitS: 300 },
        ] } };
    },
  },
  {
    key: 'os_updates', version: 3, titel: '(h) Betriebssystem-Updates (Updates v2)',
    beschreibung: 'Für Proxmox-VMs mit Schalter „Sicherheitsupdates an“: nur im Wartungsfenster (Standard 00:30–02:45 Wien) → Snapshot (7 Tage) → Vorher-Erhebung (Container, Ports, Dienste) → apt-get upgrade mit gesperrten Docker- und Datenbank-Paketen (PostgreSQL, MariaDB/MySQL, MongoDB, Redis/Valkey — deren Update ist ein eigener Change) und Simulation vorher → Neustart NUR bei reboot-required und spätestens 30 min vor Fensterende → Warten, VM und Gast-Agent → Nachher-Vergleich (dieselben Container mit gleichem Image, vorher Gesunde wieder gesund, Ports und Dienste wieder da) → Prüfprofil der VM (vom Owner bestätigte dienstspezifische Prüfungen; ohne Profil nur der generische Vergleich, der Plan sagt das). Rückweg: Snapshot zurücksetzen. Kein Distributions-Upgrade, kein Docker-Wechsel. Höchstens 1× je Tag und Host. Als Serie über mehrere Hosts mit einer Freigabe-Frage.',
    parameter: { zugang: 'Fernzugang-Name', fenster: 'optional HH:MM-HH:MM (Standard 00:30-02:45)' }, verfuegbar: true,
    annahmenText: ['Debian-artiges System (apt, python3-apt)', 'keine Paketverwaltung blockiert (dpkg sauber)', 'Gast-Agent der VM antwortet'],
    async annahmen(p, k) {
      const z = txt(p.zugang);
      const vm = await k.vmFuerZugang(z);
      return [
        { id: 'os', text: 'Debian-artiges System (apt, python3-apt)', pruefung: { typ: 'befehl', zugang: z, befehl: "dpkg-query -W -f '${Status}' python3-apt", erwartet: 'install ok installed' } },
        { id: 'dpkg', text: 'keine Paketverwaltung blockiert (dpkg sauber)', pruefung: { typ: 'befehl', zugang: z, befehl: 'dpkg --audit', nichtEnthalten: 'package' } },
        ...(vm ? [{ id: 'agent', text: 'Gast-Agent der VM antwortet', pruefung: { typ: 'skill' as const, skill: 'proxmox', aktion: 'agent_status', parameter: { vmid: vm.vmid, node: vm.node } } }] : []),
      ];
    },
    async erzeuge(p, k) {
      const z = txt(p.zugang);
      if (!NAME.test(z)) return { fehler: 'zugang fehlt' };
      if (k.istWindows?.(z)) return { fehler: `${z} ist ein Windows-System — dafür gibt es die Vorlage (i) windows_updates` };
      if (!(await k.updatesAn(z))) return { fehler: `Schalter „Sicherheitsupdates“ ist für ${z} aus — nur Info (Owner 22.10.)` };
      const vm = await k.vmFuerZugang(z);
      if (!vm) return { fehler: `${z} läuft nicht als Proxmox-VM — ohne Snapshot keine Standard-Updates` };
      const f = fensterAus(typeof p.fenster === 'string' ? p.fenster : undefined);
      if ('fehler' in f) return f;
      if (await k.anzahl('os_updates', z, k.jetzt.getTime() - 20 * 3_600_000) > 0) return { fehler: `${z}: höchstens 1× je Tag` };
      const snap = await freierSnapshotName(k, vm, 7);
      const za = await k.zugangAsset(z);
      // S3 — Prüfprofil der VM nach dem Nachher-Vergleich; ohne Profil steht das ausdrücklich in der Begründung (Spec §4.4)
      const profil = await k.pruefprofil?.(vm.assetId);
      return { merkmal: z, plan: {
        titel: `Standard: Betriebssystem-Updates ${z}`, begruendung: `Standard-Change (h) — Betriebssystem-Updates auf ${z} (VM ${vm.vmid}), Snapshot ${snap} als Rückweg, Fenster ${f.von}–${f.bis}. ${profil?.length ? `Prüfprofil ${vm.name}: ${profil.length} bestätigte Prüfungen.` : `Kein Prüfprofil für ${vm.name} — nur generischer Vorher-/Nachher-Vergleich.`}`,
        typ: 'normal', risiko: 'mittel', ausfallMinuten: 5, betroffen: [vm.assetId, ...(za ? [za] : [])], ...fensterAb(k.jetzt, f),
        schritte: [...osUpdateSchritte(z, vm, snap, f, `osupd-${snap}`), ...profilSchritte(vm.name, profil ?? [])],
      } };
    },
  },
  {
    key: 'windows_updates', version: 2, titel: '(i) Windows-Updates', system: 'windows',
    beschreibung: 'Für Windows-VMs auf Proxmox mit Schalter „Sicherheitsupdates an“: nur im Wartungsfenster (Standard 00:30–02:45 Wien) → Snapshot (7 Tage) → Vorher-Erhebung (laufende automatische Dienste) → Installation über den Windows-Update-Agenten als einmalige Aufgabe unter SYSTEM (alle Software-Updates außer Feature-Upgrades und Updates mit Benutzereingabe, keine Treiber), Start spätestens 45 min vor Fensterende → Neustart NUR wenn Windows ihn verlangt und spätestens 30 min vor Fensterende → Warten, VM, Gast-Agent und SSH → warten, bis die Windows-Wartung ruht (Windows startet nach kumulativen Updates teils selbst noch mehrmals neu), 5 min Ruhezeit, erneut prüfen → Nachher-Vergleich (kein Neustart mehr ausstehend, alle vorher laufenden Dienste laufen wieder). Rückweg: Snapshot zurücksetzen. Höchstens 1× je Tag und Host. Als Serie über mehrere Hosts mit einer Freigabe-Frage. Nicht für Cluster-Knoten (folgt mit I8d).',
    parameter: { zugang: 'Fernzugang-Name (Windows)', fenster: 'optional HH:MM-HH:MM (Standard 00:30-02:45)' }, verfuegbar: true,
    annahmenText: ['Windows mit Windows-Update-Dienst', 'OpenSSH-Server läuft', 'Gast-Agent der VM antwortet'],
    async annahmen(p, k) {
      const z = txt(p.zugang);
      const vm = await k.vmFuerZugang(z);
      return [
        { id: 'wu', text: 'Windows mit Windows-Update-Dienst', pruefung: { typ: 'befehl', zugang: z, befehl: 'Get-Service -Name wuauserv', erwartet: 'wuauserv' } },
        { id: 'ssh', text: 'OpenSSH-Server läuft', pruefung: { typ: 'befehl', zugang: z, befehl: 'Get-Service -Name sshd', erwartet: 'Running' } },
        ...(vm ? [{ id: 'agent', text: 'Gast-Agent der VM antwortet', pruefung: { typ: 'skill' as const, skill: 'proxmox', aktion: 'agent_status', parameter: { vmid: vm.vmid, node: vm.node } } }] : []),
      ];
    },
    async erzeuge(p, k) {
      const z = txt(p.zugang);
      if (!NAME.test(z)) return { fehler: 'zugang fehlt' };
      if (!k.istWindows?.(z)) return { fehler: `${z} ist kein Windows-System — dafür gibt es die Vorlage (h) os_updates` };
      if (!(await k.updatesAn(z))) return { fehler: `Schalter „Sicherheitsupdates“ ist für ${z} aus — nur Info (Owner 22.10.)` };
      const vm = await k.vmFuerZugang(z);
      if (!vm) return { fehler: `${z} läuft nicht als Proxmox-VM — ohne Snapshot keine Standard-Updates` };
      const f = fensterAus(typeof p.fenster === 'string' ? p.fenster : undefined);
      if ('fehler' in f) return f;
      if (await k.anzahl('windows_updates', z, k.jetzt.getTime() - 20 * 3_600_000) > 0) return { fehler: `${z}: höchstens 1× je Tag` };
      const snap = await freierSnapshotName(k, vm, 7);
      const za = await k.zugangAsset(z);
      return { merkmal: z, plan: {
        titel: `Standard: Windows-Updates ${z}`, begruendung: `Standard-Change (i) — Windows-Updates auf ${z} (VM ${vm.vmid}), Snapshot ${snap} als Rückweg, Fenster ${f.von}–${f.bis}.`,
        typ: 'normal', risiko: 'mittel', ausfallMinuten: 10, betroffen: [vm.assetId, ...(za ? [za] : [])], ...fensterAb(k.jetzt, f),
        schritte: winUpdateSchritte(z, vm, snap, f),
      } };
    },
  },
  {
    key: 'windows_grundlinie', version: 1, titel: '(j) Windows-Sicherheits-Grundlinie', system: 'windows',
    beschreibung: 'Für Windows-VMs auf Proxmox: nur im Wartungsfenster (Standard 00:30–02:45 Wien) → Snapshot (7 Tage) → Vorher-Erhebung (laufende automatische Dienste) → SMB-Signierung für Server und Client erzwingen, TLS 1.0 und 1.1 serverseitig und clientseitig abschalten (SCHANNEL, Enabled=0, DisabledByDefault=1), Start spätestens 45 min vor Fensterende → Neustart (immer, SCHANNEL liest die Protokolle nur beim Start), spätestens 30 min vor Fensterende → Warten, VM, Gast-Agent und SSH → Nachher-Vergleich (alle vorher laufenden Dienste laufen wieder) und Prüfung über die Lesebefehle der Bestandsaufnahme (Signierung erzwungen, TLS 1.0/1.1 aus). Rückweg: Snapshot zurücksetzen. Folge: Verbindungen zu SMB-Freigaben ohne Signierung und zu Gegenstellen, die nur TLS 1.0/1.1 können, scheitern danach. Nicht enthalten: Windows LAPS (mit dem AD, I8c) und RDP-Beschränkung auf Verwaltungszonen. Höchstens 1× je Tag und Host. Nicht für Cluster-Knoten (folgt mit I8d).',
    parameter: { zugang: 'Fernzugang-Name (Windows)', fenster: 'optional HH:MM-HH:MM (Standard 00:30-02:45)' }, verfuegbar: true,
    annahmenText: ['OpenSSH-Server läuft', 'SMB-Serverdienst vorhanden', 'Gast-Agent der VM antwortet'],
    async annahmen(p, k) {
      const z = txt(p.zugang);
      const vm = await k.vmFuerZugang(z);
      return [
        { id: 'ssh', text: 'OpenSSH-Server läuft', pruefung: { typ: 'befehl', zugang: z, befehl: 'Get-Service -Name sshd', erwartet: 'Running' } },
        { id: 'smb', text: 'SMB-Serverdienst vorhanden', pruefung: { typ: 'befehl', zugang: z, befehl: 'Get-Service -Name LanmanServer', erwartet: 'LanmanServer' } },
        ...(vm ? [{ id: 'agent', text: 'Gast-Agent der VM antwortet', pruefung: { typ: 'skill' as const, skill: 'proxmox', aktion: 'agent_status', parameter: { vmid: vm.vmid, node: vm.node } } }] : []),
      ];
    },
    async erzeuge(p, k) {
      const z = txt(p.zugang);
      if (!NAME.test(z)) return { fehler: 'zugang fehlt' };
      if (!k.istWindows?.(z)) return { fehler: `${z} ist kein Windows-System — die Grundlinie gibt es nur für Windows` };
      const vm = await k.vmFuerZugang(z);
      if (!vm) return { fehler: `${z} läuft nicht als Proxmox-VM — ohne Snapshot keine Standard-Grundlinie` };
      const f = fensterAus(typeof p.fenster === 'string' ? p.fenster : undefined);
      if ('fehler' in f) return f;
      if (await k.anzahl('windows_grundlinie', z, k.jetzt.getTime() - 20 * 3_600_000) > 0) return { fehler: `${z}: höchstens 1× je Tag` };
      const snap = await freierSnapshotName(k, vm, 7);
      const za = await k.zugangAsset(z);
      return { merkmal: z, plan: {
        titel: `Standard: Sicherheits-Grundlinie ${z}`, begruendung: `Standard-Change (j) — SMB-Signierung und TLS 1.0/1.1 auf ${z} (VM ${vm.vmid}) nach Spec I8 3b-2, Snapshot ${snap} als Rückweg, Fenster ${f.von}–${f.bis}.`,
        typ: 'normal', risiko: 'mittel', ausfallMinuten: 10, betroffen: [vm.assetId, ...(za ? [za] : [])], ...fensterAb(k.jetzt, f),
        schritte: winGrundlinieSchritte(z, vm, snap, f),
      } };
    },
  },
  {
    key: 'zertifikat_erneuern', version: 1, titel: '(f) NPM-Zertifikat erneuern',
    beschreibung: 'Let’s-Encrypt-Zertifikat in Nginx Proxy Manager erneuern — nur wenn es in weniger als 21 Tagen abläuft oder schon abgelaufen ist, höchstens 1× je Tag und Zertifikat. Danach muss das Ablaufdatum später liegen. Kein Rückweg nötig (das bisherige Zertifikat bleibt bis zum Tausch gültig).',
    parameter: { zertifikat: 'NPM-Zertifikat-ID (aus list_certificates)' }, verfuegbar: true,
    async erzeuge(p, k) {
      const id = Number(p.zertifikat);
      if (!Number.isInteger(id) || id < 1) return { fehler: 'zertifikat: ID aus list_certificates' };
      if (!k.zertifikat) return { fehler: 'Nginx Proxy Manager ist nicht verbunden' };
      const z = await k.zertifikat(id);
      if (!z) return { fehler: `Zertifikat ${id} gibt es nicht` };
      if (z.provider !== 'letsencrypt') return { fehler: `Zertifikat ${id} ist kein Let’s-Encrypt-Zertifikat (${z.provider})` };
      const tage = z.ablauf ? (Date.parse(z.ablauf) - k.jetzt.getTime()) / 86_400_000 : -1;
      if (tage >= 21) return { fehler: `Zertifikat ${id} (${z.domains.join(', ')}) läuft erst in ${Math.floor(tage)} Tagen ab — NPM erneuert selbst; Standard erst unter 21 Tagen` };
      if (await k.anzahl('zertifikat_erneuern', String(id), k.jetzt.getTime() - 20 * 3_600_000) > 0) return { fehler: `Zertifikat ${id}: höchstens 1× je Tag` };
      return { merkmal: String(id), plan: {
        titel: `Standard: Zertifikat ${z.domains[0] ?? id} erneuern`, begruendung: `Standard-Change (f) — Zertifikat ${id} (${z.domains.join(', ')}) läuft ${tage < 0 ? 'nicht mehr' : `in ${Math.floor(tage)} Tagen`} ab.`,
        typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: [], ohneSicherungGrund: 'Erneuern tauscht nur das Zertifikat; das bisherige bleibt bis dahin gültig',
        schritte: [
          { titel: 'Zertifikat erneuern und Ablauf prüfen', art: 'aktion', skill: 'nginx_proxy_manager', aktion: 'renew_certificate', parameter: { certificate_id: id }, rueckweg: { keiner: 'Erneuern hat keinen Rückweg; das bisherige Zertifikat bleibt bis zum Tausch gültig' }, zeitlimitS: 300 },
        ] } };
    },
  },
  {
    key: 'ca_sicherung', version: 1, titel: '(k) Wöchentliche Sicherung der Issuing-CA',
    beschreibung: 'PKI Etappe 5 (Owner 14.11.): native Sicherung der Issuing-CA pkiiss01 (Datenbank, privater Schlüssel kennwortgeschützt mit dem Tresor-Eintrag pki-iss-sicherung, Konfiguration, Manifest mit SHA-256) nach B:\\CA-Sicherung → hashgeprüfte unabhängige Kopie nach fs01 S:\\PKI-Sicherung\\Issuer → Aufbewahrung auf beiden Seiten: die 12 neuesten geprüften Sätze bleiben, die Erstsicherung ca-20261113-114935 bleibt immer, fehlerhafte Sätze werden nie gelöscht. Root-CA und Offsite nicht enthalten. Kein Ausfall (die CA läuft während der Sicherung weiter). Höchstens 1× in 5 Tagen.',
    parameter: {}, verfuegbar: true,
    async erzeuge(_p, k) {
      if (await k.anzahl('ca_sicherung', 'pkiiss01', k.jetzt.getTime() - 5 * 86_400_000) > 0) return { fehler: 'pkiiss01: höchstens 1× in 5 Tagen' };
      const za = await k.zugangAsset('pkiiss01');
      const quelle = { zugang: 'pkiiss01', ziel_ordner: 'B:\\CA-Sicherung' };
      const kopie = { zugang: 'fs01', ziel_ordner: 'S:\\PKI-Sicherung\\Issuer' };
      const geschuetzt = ['ca-20261113-114935'];
      const status = (z: { zugang: string; ziel_ordner: string }) => ({ typ: 'skill' as const, skill: 'windows_pki', aktion: 'ca_sicherung_status', parameter: z, erwartet: '{{schritt1.satz}} ok', nichtEnthalten: 'FEHLERHAFT' });
      return { merkmal: 'pkiiss01', plan: {
        titel: `Standard: wöchentliche Sicherung der Issuing-CA (${tag(k.jetzt)})`, begruendung: 'Standard-Change (k) — PKI Etappe 5: wöchentliche native CA-Sicherung mit unabhängiger Kopie und Aufbewahrung 12 Wochen.',
        typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: za ? [za] : [],
        ohneSicherungGrund: 'die Vorlage IST die Sicherung; gelöscht werden nur ältere geprüfte Sätze über der Aufbewahrung',
        schritte: [
          { titel: 'Issuing-CA sichern (pkiiss01)', art: 'aktion', skill: 'windows_pki', aktion: 'ca_sicherung', parameter: { ...quelle, passwort_tresor: 'pki-iss-sicherung' }, pruefung: status(quelle), rueckweg: { keiner: 'additive Sicherung' }, zeitlimitS: 1800 },
          { titel: 'Unabhängige Kopie nach fs01', art: 'aktion', skill: 'windows_pki', aktion: 'ca_sicherung_kopieren', parameter: { ...quelle, satz: '{{schritt1.satz}}', ziel_zugang: kopie.zugang, ziel_ziel_ordner: kopie.ziel_ordner }, pruefung: status(kopie), rueckweg: { keiner: 'additive Kopie' }, zeitlimitS: 1800 },
          { titel: 'Aufbewahrung auf pkiiss01 (12 neueste + Erstsicherung)', art: 'aktion', skill: 'windows_pki', aktion: 'ca_sicherung_aufraeumen', parameter: { ...quelle, behalten: 12, schuetzen: geschuetzt }, pruefung: status(quelle), rueckweg: { keiner: 'gelöscht werden nur ältere geprüfte Sätze über der Aufbewahrung' }, zeitlimitS: 600 },
          { titel: 'Aufbewahrung auf fs01 (12 neueste + Erstsicherung)', art: 'aktion', skill: 'windows_pki', aktion: 'ca_sicherung_aufraeumen', parameter: { ...kopie, behalten: 12, schuetzen: geschuetzt }, pruefung: status(kopie), rueckweg: { keiner: 'gelöscht werden nur ältere geprüfte Sätze über der Aufbewahrung' }, zeitlimitS: 600 },
        ] } };
    },
  },
  // v2077 — Owner 02.01.2027 (Paket „Sicherungen vollständig“): eine Sicherung gilt erst als Sicherung, wenn sie sich wiederherstellen lässt
  {
    key: 'restore_test', version: 1, titel: '(l) Wiederherstellung einer Sicherung erproben',
    beschreibung: 'Vierteljährlich eine VM aus ihrer neuesten Sicherung als Wegwerf-Kopie mit eigener Nummer wiederherstellen, alle Netzwerkkarten entfernen, mit höchstens 4 GB Arbeitsspeicher starten, prüfen, dass der Gast hochfährt und sich mit seinem Namen meldet, und die Kopie löschen. Reihum jedes Mal eine andere VM; nur VMs, auf denen Alfred einen Fernzugang hat, mit Gast-Agent und höchstens 200 GiB. Start zwischen 00:30 und 01:45, Lesetempo begrenzt. Das Original wird nur gelesen, kein Ausfall. Höchstens 1× in 80 Tagen von selbst, auf Wunsch des Owners für eine bestimmte VM jederzeit.',
    parameter: { vm: 'optional: VM-Name oder VM-Nummer; ohne Angabe die am längsten nicht erprobte' }, verfuegbar: true,
    async erzeuge(p, k) {
      if (!k.restoreKandidaten) return { fehler: 'Bestand der Sicherungen ist hier nicht verfügbar' };
      const kand = await k.restoreKandidaten();
      const wunsch = txt(p.vm) || (p.vm !== undefined && p.vm !== null ? String(p.vm) : '');
      let w: (typeof kand)[number] | undefined;
      if (wunsch) {
        w = kand.find(x => String(x.vmid) === wunsch || x.name.toLowerCase() === wunsch.toLowerCase());
        if (!w) return { fehler: `${wunsch}: keine erprobbare Sicherung (Fernzugang, Gast-Agent, höchstens 200 GiB, vollständiger Stand)` };
      } else {
        // reihum: die mit den wenigsten bisherigen Proben, bei Gleichstand die kleinste Nummer
        const mitZahl = await Promise.all(kand.map(async x => ({ x, n: await k.anzahl('restore_test', `vm:${x.vmid}`, 0) })));
        mitZahl.sort((a, b) => a.n - b.n || a.x.vmid - b.x.vmid);
        w = mitZahl[0]?.x;
        if (!w) return { fehler: 'keine VM mit erprobbarer Sicherung' };
      }
      const stand = new Date(w.zeit * 1000).toISOString().slice(0, 10);
      return { merkmal: `vm:${w.vmid}`, plan: {
        titel: `Standard: Wiederherstellung der Sicherung von ${w.name} erproben`, begruendung: `Standard-Change (l) — neueste Sicherung von ${w.name} (VM ${w.vmid}, Stand ${stand}, ${w.gb} GiB) als Wegwerf-Kopie ohne Netz. Das Original wird nur gelesen.`,
        typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: [w.assetId], ohneSicherungGrund: 'es entsteht nur eine Wegwerf-Kopie, das Original bleibt unberührt',
        ...fensterAb(k.jetzt, { von: '00:30', bis: '01:45' }),
        schritte: [
          { titel: `${w.name} aus der neuesten Sicherung wiederherstellen, ohne Netz starten, prüfen und löschen`, art: 'aktion', skill: 'proxmox', aktion: 'probe_sicherung', parameter: { vmid: w.vmid, vm_name: w.name }, rueckweg: { keiner: 'die Kopie wird im Schritt selbst gelöscht, auch nach einem Fehler' }, zeitlimitS: 7200 },
          { titel: 'Original läuft unverändert weiter', art: 'pruefung', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: w.vmid, node: w.node } } },
        ] } };
    },
  },
  // v2002 — Owner 14.12. (authProxy / 94 %, „warum wird keine Bereinigung vorgeschlagen?“): nur Ungenutztes und Caches
  {
    key: 'platz_schaffen', version: 1, titel: '(k) Platz schaffen (Linux)',
    beschreibung: 'Bei einem Speicher-Befund (Dateisystem ab 85 %), nur Linux, höchstens 1× je Tag und Host: leert den Docker-Build-Cache (docker builder prune -f), entfernt Journal-Archive älter als 30 Tage (journalctl --vacuum-time=30d) und leert den Paket-Cache (apt-get clean). Nie: Docker-Images (auch ohne Tag — per Digest geladene können Rückweg eines Changes sein), Container, Volumes, Netze, Anwendungs-Logs, Sicherungen. Freier Platz vorher und nachher in der Ausgabe. Kein Rückweg nötig (nur Caches), kein Ausfall.',
    parameter: { zugang: 'Fernzugang-Name' }, verfuegbar: true,
    async erzeuge(p, k) {
      const z = txt(p.zugang);
      if (!NAME.test(z)) return { fehler: 'zugang fehlt' };
      if (k.istWindows?.(z)) return { fehler: `${z} ist ein Windows-System — die Vorlage gilt nur für Linux` };
      if ((await k.anzahl('platz_schaffen', z, k.jetzt.getTime() - 20 * 3_600_000)) > 0) return { fehler: `${z}: höchstens 1× je Tag` };
      const za = await k.zugangAsset(z);
      return { merkmal: z, plan: {
        titel: `Standard: Platz schaffen auf ${z}`, begruendung: `Standard-Change (k) — Speicher-Befund auf ${z}: nur Docker-Build-Cache, Journal-Archive älter als 30 Tage und Paket-Cache; keine Images.`,
        typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: za ? [za] : [],
        ohneSicherungGrund: 'entfernt nur Caches und alte Journal-Archive',
        schritte: [
          { titel: 'Belegung vorher', art: 'pruefung', pruefung: { typ: 'befehl', zugang: z, befehl: 'df -h /', erwartet: 'Filesystem' } },
          { titel: 'Ungenutztes und Caches entfernen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', zeitlimitS: 900,
            parameter: { name: z, befehl: PLATZ_SCHAFFEN_BEFEHL },
            pruefung: { typ: 'befehl', zugang: z, befehl: 'df -h /', erwartet: 'Filesystem' }, rueckweg: { keiner: 'nur Caches und alte Journal-Archive' } },
        ] } };
    },
  },
  { key: 'testvm', version: 1, titel: '(g) Test-VM anlegen und nach Ablauf löschen', beschreibung: 'Wegwerf-VM aus Vorlage im Test-VLAN (2 vCPU/4 GB/32 GB, höchstens 3).', parameter: {}, verfuegbar: false, folgt: 'mit I5 (der Proxmox-Skill kann VMs noch nicht löschen)' },
];

/** Fingerabdruck einer Vorlage (Schlüssel, Version, Beschreibung inkl. Grenzen) — ändert sich die Vorlage, verfällt ihre Freigabe. */
export function vorlagenAbdruck(v: Vorlage): string { return createHash('sha256').update(`${v.key}\n${v.version}\n${v.beschreibung}${v.annahmenText?.length ? `\n${v.annahmenText.join('\n')}` : ''}`).digest('hex'); }
