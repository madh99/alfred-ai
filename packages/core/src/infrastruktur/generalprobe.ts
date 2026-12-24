/**
 * v2021 — Generalprobe-Pflicht (Owner 24.12.: „soetwas darf NICHT nochmals passieren!“). Realfall fa1a92bb: Der Rückweg eines Changes
 * war nie unter Proxmox-HA gelaufen und ließ authProxy ausgeschaltet zurück. Ein Change, der eine laufende VM ausschalten kann, ist
 * erst freigebbar, wenn Zurücksetzen und Wiederanlauf an einer Test-VM unter HA nachweislich funktioniert haben.
 */
import type { CmdbChangeRequest } from '@alfred/types';
import { genannteVms, type ChangeLauf, type LaufVm } from './change-lauf.js';
import type { ChangeSchritt } from './change-schritte.js';

/** Test-VMs heißen so; für sie gilt die Pflicht nicht (sonst wäre die Probe selbst nicht freigebbar) */
export const PROBE_NAME = /^generalprobe-/i;
export const PROBE_GUELTIG_MS = 180 * 86_400_000;
const SCHALTET = /^(?:shutdown_vm|stop_vm|reboot_vm|rollback_snapshot)$/;

/** Laufende VMs, die der Plan (Schritte und Rückwege) mit den proxmox-Bausteinen ausschalten kann — ohne Test-VMs. */
export function schaltbareVms(schritte: ChangeSchritt[], laufend: LaufVm[]): LaufVm[] {
  const teile = schritte.flatMap(s => [{ skill: s.skill, aktion: s.aktion, parameter: s.parameter }, ...(s.rueckweg ? [s.rueckweg] : [])])
    .filter(a => a.skill === 'proxmox' && SCHALTET.test(a.aktion ?? ''));
  const gefunden = new Map<number, LaufVm>();
  for (const a of teile) {
    for (const v of genannteVms([{ skill: 'proxmox', aktion: a.aktion, parameter: a.parameter } as ChangeSchritt], '', laufend)) {
      if (!v.nurAlarm && !PROBE_NAME.test(v.name)) gefunden.set(v.vmid, v);
    }
  }
  return [...gefunden.values()];
}

/** Letzter Beweis: Rückweg mit rollback_snapshot an einer Test-VM unter HA gelungen, die danach wieder lief. */
export function letzteGeneralprobe(changes: CmdbChangeRequest[], jetzt: number): { id: string; zeit: string } | undefined {
  const belege: Array<{ id: string; zeit: string }> = [];
  for (const c of changes) {
    const l = c.lauf as ChangeLauf | undefined;
    if (c.status !== 'rolled_back' || !l?.ende || !l.liefVorher?.length || l.wiederanlauf?.some(w => !w.ok)) continue;
    const zeit = Date.parse(l.ende);
    if (!(zeit <= jetzt && jetzt - zeit <= PROBE_GUELTIG_MS)) continue;
    const vms = new Set(l.liefVorher.filter(v => v.ha && PROBE_NAME.test(v.name)).map(v => v.vmid));
    const bewiesen = ((c.schritte ?? []) as ChangeSchritt[]).some(s => s.rueckweg?.skill === 'proxmox' && s.rueckweg.aktion === 'rollback_snapshot'
      && vms.has(Number(s.rueckweg.parameter?.vmid)) && l.rueckweg?.some(r => r.zuSchritt === s.nr && r.ok));
    if (bewiesen) belege.push({ id: c.id, zeit: l.ende });
  }
  return belege.sort((a, b) => b.zeit.localeCompare(a.zeit))[0];
}

/** Grund, warum der Plan (noch) nicht freigebbar ist, oder ein Hinweis für den Owner. Notfall-Changes nur mit Hinweis. */
export async function pruefeGeneralprobe(schritte: ChangeSchritt[], notfall: boolean, laufendeVms: () => Promise<LaufVm[]>, changes: () => Promise<CmdbChangeRequest[]>, jetzt: number): Promise<{ grund?: string; hinweis?: string }> {
  const schaltet = schritte.some(s => (s.skill === 'proxmox' && SCHALTET.test(s.aktion ?? '')) || (s.rueckweg?.skill === 'proxmox' && SCHALTET.test(s.rueckweg.aktion ?? '')));
  if (!schaltet) return {};
  let laufend: LaufVm[];
  try { laufend = await laufendeVms(); } catch (err) {
    const t = `Laufende VMs nicht lesbar (${(err as Error).message.slice(0, 160)})`;
    return notfall ? { hinweis: `${t} — Generalprobe nicht geprüft` } : { grund: `${t} — ohne sie ist nicht prüfbar, ob dieser Change eine laufende VM ausschalten kann` };
  }
  const vms = schaltbareVms(schritte, laufend);
  if (!vms.length) return {};
  const namen = vms.map(v => `${v.name} (${v.vmid})`).join(', ');
  const probe = letzteGeneralprobe(await changes(), jetzt);
  if (probe) return { hinweis: `Kann ${namen} ausschalten; Zurücksetzen und Wiederanlauf bewiesen am ${probe.zeit.slice(0, 10)} (Change ${probe.id.slice(0, 8)})` };
  const fehlt = `Dieser Change kann ${namen} ausschalten, und es gibt keine gültige Generalprobe des Rückwegs`;
  return notfall ? { hinweis: `${fehlt} — Notfall-Change, bitte bewusst entscheiden` }
    : { grund: `${fehlt}. Zuerst einen eigenen Change an einer laufenden Test-VM „generalprobe-…“ unter Proxmox-HA ausführen: create_snapshot, danach eine Änderung mit rueckweg proxmox.rollback_snapshot und beiFehler rueckweg, deren Prüfung absichtlich scheitert. Als Beweis zählt nur: zurückgerollt, und die VM läuft danach wieder (gilt 180 Tage)` };
}
