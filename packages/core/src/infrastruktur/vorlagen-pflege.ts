/**
 * v2046 (Owner 26.12.2026) — VM-Vorlagen aktuell halten: welche ist fällig, wie sieht der Change aus, welche Zeilen bekommt die
 * Schwachstellen-Überwachung. Ohne Netz und ohne Modell; den Bestand liefert proxmox list_vorlagen, die Quellen list_cloud_images und
 * list_windows_images.
 */
import type { CloudImage, VmVorlage } from '@alfred/skills';
import type { LaufDeps } from './schwachstellen/lauf.js';
import { VORLAGEN_HOST } from './schwachstellen/bewertung.js';
import type { OsAngabe } from './schwachstellen/quellpakete.js';

export type { CloudImage, VmVorlage };
export interface WindowsQuellen {
  isos: Array<{ produkt: string; version: string; build: string; sprache: string; url: string; filename: string }>;
  virtio?: { url: string; filename: string };
  cloudbase?: { version: string; url: string };
}

/** Owner 26.12.: monatlich; bei kritischen Lücken sofort (Windows frühestens nach einer Woche — so oft gibt es keine neuen Updates) */
export const ALTER_TAGE = 28;
export const KRITISCH_TAGE = 7;
const tageSeit = (tag: string | undefined, jetzt: Date) => (tag ? (jetzt.getTime() - Date.parse(`${tag}T00:00:00Z`)) / 86_400_000 : Infinity);

/** Neueste eigene Vorlage je Familie; Vorgängerinnen und fremde pflegt Alfred nicht */
export function gepflegte(vorlagen: VmVorlage[]): VmVorlage[] {
  const ersetzt = new Set(vorlagen.filter(v => v.probe).flatMap(v => v.ersetzt));
  const je = new Map<string, VmVorlage>();
  for (const v of vorlagen) {
    if (!v.familie || ersetzt.has(v.vmid)) continue;
    const alt = je.get(v.familie);
    if (!alt || `${v.gebaut ?? ''} ${String(v.vmid).padStart(9, '0')}` > `${alt.gebaut ?? ''} ${String(alt.vmid).padStart(9, '0')}`) je.set(v.familie, v);
  }
  return [...je.values()].sort((a, b) => a.vmid - b.vmid);
}

const schluessel = (datei: string) => datei.replace(/\d+/g, n => n.padStart(12, '0'));
/** Hat der Herausgeber einen neueren Stand als den, aus dem die Vorlage gebaut ist? (gleiches Namensschema: distro-stand.qcow2) */
export function neueresImage(v: VmVorlage, images: CloudImage[]): CloudImage | undefined {
  const i = images.find(x => x.distro === v.distro);
  return i && v.image && schluessel(i.filename) > schluessel(v.image.split('/').pop()!) ? i : undefined;
}

/**
 * Höchstens eine fällige Vorlage (nacheinander, damit nie zwei Bauten gleichzeitig laufen): zuerst die mit kritischer Lücke, dann die
 * älteste ab 28 Tagen. Linux nur, wenn es ein neueres Image gibt — ein Neubau aus demselben Stand änderte nichts.
 */
export function faelligeVorlage(d: { vorlagen: VmVorlage[]; kritisch: ReadonlySet<string>; images: CloudImage[]; jetzt: Date }): { v: VmVorlage; kritisch: boolean } | undefined {
  const kand = gepflegte(d.vorlagen)
    .map(v => ({ v, kritisch: d.kritisch.has(v.name), alter: tageSeit(v.gebaut, d.jetzt) }))
    .filter(x => (x.v.art === 'linux' ? !!neueresImage(x.v, d.images) && (x.kritisch || x.alter >= ALTER_TAGE) : x.alter >= (x.kritisch ? KRITISCH_TAGE : ALTER_TAGE)));
  kand.sort((a, b) => Number(b.kritisch) - Number(a.kritisch) || b.alter - a.alter || a.v.vmid - b.v.vmid);
  return kand[0] ? { v: kand[0].v, kritisch: kand[0].kritisch } : undefined;
}

const enthaelt = (node: string, storage: string, volid: string, content: 'import' | 'iso') => ({ typ: 'befehl' as const, zugang: node, befehl: `pvesm list ${storage} --content ${content}`, erwartet: volid });
const istVorlage = (vmid: number, name: string) => ({ typ: 'skill' as const, skill: 'proxmox', aktion: 'list_vorlagen', parameter: {}, erwartet: `- ${vmid} ${name} (` });
const loescheVm = (vmid: number, name: string) => ({ skill: 'proxmox', aktion: 'delete_vm', parameter: { vmid, vm_name: name, force_stop: true } });
const abschluss = (alt: VmVorlage, vmid: number, name: string) => [
  { titel: `Probe-VM aus ${name} starten (ohne Netz) und wieder löschen`, art: 'aktion', skill: 'proxmox', aktion: 'probe_vorlage', parameter: { vmid, vm_name: name, ersetzt: alt.vmid }, rueckweg: { keiner: 'die Probe-VM wird im Schritt selbst gelöscht; ohne bestandene Probe gilt die alte Vorlage weiter' }, zeitlimitS: 3600, beiFehler: 'rueckweg' },
  { titel: `Überholte Vorlagen (${alt.familie}) entfernen, ${alt.name} bleibt als Rückfall`, art: 'aktion', skill: 'proxmox', aktion: 'vorlagen_aufraeumen', parameter: { vmid, vm_name: name }, rueckweg: { keiner: 'entfernt nur ersetzte Vorlagen von Alfred; die letzte Vorgängerin bleibt' }, zeitlimitS: 900, beiFehler: 'weiter' },
];

export function linuxSchritte(v: VmVorlage, i: CloudImage, vmid: number): { name: string; schritte: unknown[] } | { fehler: string } {
  const lager = v.image?.split(':')[0];
  if (!v.storage || !lager) return { fehler: `${v.name}: Speicher der Vorlage nicht lesbar` };
  const name = i.filename.replace(/\.qcow2$/, '').replace(/[._+]/g, '-').replace(/^(ubuntu-\d\d)-(\d\d)/, '$1$2');
  const volid = `${lager}:import/${i.filename}`;
  return { name, schritte: [
    { titel: `Image ${i.distro} Stand ${i.stand} vom Herausgeber laden (Prüfsumme)`, art: 'aktion', skill: 'proxmox', aktion: 'download_image', parameter: { node: v.node, storage: lager, url: i.url, checksum: i.checksum, checksum_algorithm: i.checksum_algorithm, filename: i.filename }, pruefung: enthaelt(v.node, lager, volid, 'import'), rueckweg: { skill: 'proxmox', aktion: 'delete_image', parameter: { node: v.node, volid } }, zeitlimitS: 1800, beiFehler: 'rueckweg' },
    { titel: `Vorlage ${name} (VMID ${vmid}) anlegen`, art: 'aktion', skill: 'proxmox', aktion: 'create_template', parameter: { node: v.node, storage: v.storage, image: volid, hostname: name, new_vmid: vmid, ...(v.bridge ? { bridge: v.bridge } : {}), ...(v.memory ? { memory: v.memory } : {}), ...(v.cores ? { cores: v.cores } : {}) }, pruefung: istVorlage(vmid, name), rueckweg: loescheVm(vmid, name), zeitlimitS: 1200, beiFehler: 'rueckweg' },
    ...abschluss(v, vmid, name),
  ] };
}

export function windowsSchritte(v: VmVorlage, q: WindowsQuellen, vmid: number, jetzt: Date): { name: string; schritte: unknown[]; iso: string } | { fehler: string } {
  if (!v.storage || !v.iso || !v.virtioIso || !v.sprache) return { fehler: `${v.name}: Speicher, ISO oder Sprache der Vorlage nicht lesbar` };
  if (!q.cloudbase) return { fehler: 'Cloudbase-Init: keine Bezugsquelle erreichbar' };
  const lager = v.iso.split(':')[0]!; const server = v.variante !== 'win11';
  // eine neue Hauptversion des Servers (anderer Build) ist eine andere Vorlage: dann aus dem vorhandenen ISO, die Updates holt der Bau
  const iso = q.isos.find(x => x.sprache === v.sprache && /server/i.test(x.produkt) === server && (!server || x.build.split('.')[0] === (/(\d{5})\.\d+/.exec(v.iso!)?.[1] ?? v.stand?.split('.')[0])));
  const isoVol = iso ? `${lager}:iso/${iso.filename}` : v.iso;
  const vioLager = v.virtioIso.split(':')[0]!;
  const vioVol = q.virtio ? `${vioLager}:iso/${q.virtio.filename}` : v.virtioIso;
  const name = `${v.name.replace(/-\d{8}$/, '')}-${jetzt.toISOString().slice(0, 10).replace(/-/g, '')}`.slice(-63).replace(/^-+/, '');
  const laden = (titel: string, storage: string, url: string, filename: string) => ({ titel, art: 'aktion', skill: 'proxmox', aktion: 'download_iso', parameter: { node: v.node, storage, url, filename }, pruefung: enthaelt(v.node, storage, `${storage}:iso/${filename}`, 'iso'), rueckweg: { skill: 'proxmox', aktion: 'delete_iso', parameter: { node: v.node, volid: `${storage}:iso/${filename}` } }, zeitlimitS: 3600, beiFehler: 'rueckweg' });
  return { name, iso: isoVol, schritte: [
    ...(iso ? [laden(`${iso.produkt} Build ${iso.build} (${iso.sprache}) von Microsoft laden`, lager, iso.url, iso.filename)] : []),
    ...(q.virtio ? [laden('VirtIO-Treiber laden', vioLager, q.virtio.url, q.virtio.filename)] : []),
    { titel: `Windows-Vorlage ${name} (VMID ${vmid}) bauen`, art: 'aktion', skill: 'proxmox', aktion: 'build_windows_template', parameter: { node: v.node, storage: v.storage, iso: isoVol, virtio_iso: vioVol, cloudbase_url: q.cloudbase.url, variante: v.variante, hostname: name, new_vmid: vmid, cores: v.cores ?? 4, memory: v.memory ?? 8192, disk_size: v.diskGb ?? 128 }, pruefung: { typ: 'befehl', zugang: v.node, befehl: `qm config ${vmid}`, erwartet: `name: ${name}` }, rueckweg: loescheVm(vmid, name), zeitlimitS: 3600, beiFehler: 'rueckweg' },
    { titel: 'Installation, Windows-Updates und sysprep abwarten (VM schaltet sich aus)', art: 'warten', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid }, erwartet: 'stopped' }, zeitlimitS: 14_400, beiFehler: 'anhalten' },
    { titel: `Medienprüfung lesen und ${name} zur Vorlage machen`, art: 'aktion', skill: 'proxmox', aktion: 'finish_windows_template', parameter: { vmid, vm_name: name }, pruefung: istVorlage(vmid, name), rueckweg: loescheVm(vmid, name), zeitlimitS: 1800, beiFehler: 'anhalten' },
    ...abschluss(v, vmid, name),
  ] };
}

// ── Schwachstellen-Überwachung ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Paketliste des Herausgebers zu einem Image-Stand (nur Ubuntu und Debian veröffentlichen eine) */
export function paketlisteUrl(v: VmVorlage): { url: string; os: OsAngabe } | undefined {
  const m = /^(ubuntu|debian)-([\d.]+)$/.exec(v.distro ?? ''); if (!m || !v.stand) return undefined;
  const os = { id: m[1]!, version: m[2]! };
  if (m[1] === 'ubuntu') { const c = ({ '24.04': 'noble', '26.04': 'resolute' } as Record<string, string>)[m[2]!]; return c ? { os, url: `https://cloud-images.ubuntu.com/releases/${c}/release-${v.stand}/${v.distro}-server-cloudimg-amd64.manifest` } : undefined; }
  const c = ({ '12': 'bookworm', '13': 'trixie' } as Record<string, string>)[m[2]!];
  return c ? { os, url: `https://cloud.debian.org/images/cloud/${c}/${v.stand}/${v.distro}-genericcloud-amd64-${v.stand}.json` } : undefined;
}

export function lesePaketliste(text: string): Array<{ name: string; version: string }> {
  const aus = new Map<string, string>();
  if (text.trimStart().startsWith('{')) {
    const j = JSON.parse(text) as { items?: Array<{ data?: { packages?: Array<{ name?: string; version?: string }> } }> };
    for (const p of (j.items ?? []).flatMap(i => i.data?.packages ?? [])) if (p.name && p.version) aus.set(p.name, p.version);
  } else for (const z of text.split(/\r?\n/)) { const m = /^([a-z0-9][a-z0-9+.-]+)(?::\w+)?\t(\S+)$/.exec(z.trim()); if (m) aus.set(m[1]!, m[2]!); }
  if (aus.size < 100) throw new Error(`Paketliste unvollständig (${aus.size} Pakete)`);
  return [...aus].map(([name, version]) => ({ name, version }));
}

/** Zeilen der VM-Vorlagen für den Lauf: gepflegte mit Prüfung, fremde als „nicht geprüft“; Vorgängerinnen (nur Rückfall) bleiben weg */
export async function vorlagenZeilen(vorlagen: VmVorlage[], lade: (url: string) => Promise<string>): Promise<{ vorlagen: NonNullable<LaufDeps['vorlagen']>; microsoft: NonNullable<LaufDeps['microsoft']> }> {
  const linux: NonNullable<LaufDeps['vorlagen']> = []; const microsoft: NonNullable<LaufDeps['microsoft']> = [];
  for (const v of vorlagen.filter(x => x.art === 'fremd')) linux.push({ host: VORLAGEN_HOST, name: v.name, anwendung: 'VM-Vorlage', hinweis: `nicht von Alfred gebaut (VMID ${v.vmid} auf ${v.node}) — Stand unbekannt, wird nicht erneuert` });
  for (const v of gepflegte(vorlagen)) {
    if (v.art === 'windows') {
      const kopf = { host: VORLAGEN_HOST, name: v.name, anwendung: 'Windows-Vorlage' };
      microsoft.push(v.stand && /^\d{5}\.\d+$/.test(v.stand) ? { ...kopf, stand: { art: 'windows', build: `10.0.${v.stand}`, server: v.variante !== 'win11' && v.variante !== 'win11-pro' } } : { ...kopf, fehler: 'Build steht nicht in der Beschreibung' });
      continue;
    }
    const kopf = { host: VORLAGEN_HOST, name: v.name, anwendung: 'Linux-Vorlage', ...(v.stand ? { version: v.stand } : {}) };
    const q = paketlisteUrl(v);
    if (!q) { linux.push({ ...kopf, hinweis: `Der Herausgeber (${v.distro}) veröffentlicht keine Paketliste zum Image — erneuert wird monatlich` }); continue; }
    try { linux.push({ ...kopf, os: q.os, pakete: lesePaketliste(await lade(q.url)) }); }
    catch (e) { linux.push({ ...kopf, fehler: `Paketliste des Herausgebers nicht lesbar: ${(e as Error).message.slice(0, 120)}` }); }
  }
  return { vorlagen: linux, microsoft };
}
