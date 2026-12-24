/**
 * v2021 — Generalprobe-Pflicht (Owner 24.12.: „soetwas darf NICHT nochmals passieren!“). Realfall fa1a92bb: Der Rückweg eines Changes
 * war nie unter Proxmox-HA gelaufen und ließ authProxy ausgeschaltet zurück. Ein Change, der eine laufende VM ausschalten kann, ist
 * erst freigebbar, wenn Zurücksetzen und Wiederanlauf an einer Test-VM unter HA nachweislich funktioniert haben.
 */
import type { CmdbChangeRequest } from '@alfred/types';
import type { ChangeLauf, LaufVm } from './change-lauf.js';
import type { ChangeSchritt } from './change-schritte.js';

/** Test-VMs heißen so; für sie gilt die Pflicht nicht (sonst wäre die Probe selbst nicht freigebbar) */
export const PROBE_NAME = /^generalprobe-/i;
export const PROBE_GUELTIG_MS = 180 * 86_400_000;
/**
 * Aktionen, die eine VM ausschalten und danach wieder laufen lassen sollen. delete_vm gehört nicht dazu: Löschen ist gewollt endgültig,
 * nur im Stilllegungs-Change oder als Rückweg einer Neuanlage erlaubt, und eine Probe des Zurücksetzens sagt darüber nichts.
 */
const SCHALTET = /^(?:shutdown_vm|stop_vm|reboot_vm|suspend_vm|rollback_snapshot)$/;
/** Bausteine, die eine neue VM anlegen — ein Verweis auf ihre vmid meint keine bestehende VM */
const LEGT_AN = /^(?:provision_|create_template$|create_lxc$|clone_vm$|restore_backup$|build_windows_template$)/;

/**
 * Bestehende VMs, die der Plan (Schritte und Rückwege) mit den proxmox-Bausteinen ausschalten kann, unabhängig davon, ob sie gerade laufen
 * (zwischen Freigabe und Start können Stunden liegen). Ohne Test-VMs. „unklar“: Ziele, die sich keiner bekannten VM zuordnen lassen.
 */
export function schaltbareVms(schritte: ChangeSchritt[], alle: LaufVm[]): { vms: LaufVm[]; unklar: string[] } {
  const vms = new Map<number, LaufVm>(); const unklar: string[] = [];
  // provision_vm übernimmt eine vorhandene VM gleichen Namens — neu ist sie nur, wenn weder Name noch vorgegebene Nummer schon vergeben sind
  const neueVm = new Set(schritte.filter(s => {
    if (s.skill !== 'proxmox' || !LEGT_AN.test(s.aktion ?? '')) return false;
    const name = String(s.parameter?.hostname ?? '').trim().toLowerCase(); const id = s.parameter?.new_vmid;
    if (!name || name.includes('{{') || (id !== undefined && !/^\d+$/.test(String(id).trim()))) return false;
    return !alle.some(v => v.name.toLowerCase() === name || (id !== undefined && v.vmid === Number(id)));
  }).map(s => s.nr));
  // v2024 — feste Nummer einer neuen VM (Realfall 24.12., 25ce2904: Probe an einer frischen Kopie „132“): gilt nur für Schritte nach der
  // Anlage. Ist die Nummer bis dahin doch vergeben, scheitert schon das Anlegen, bevor etwas ausgeschaltet wird.
  // v2026 — nur als Zahl: Text übergehen die Anlage-Bausteine und nehmen die nächste freie Nummer. Dass die Anlage wirklich diese Nummer
  // ergab, prüft der Motor (falscheNummer).
  const angelegtIn = new Map(schritte.filter(s => neueVm.has(s.nr) && s.beiFehler !== 'weiter' && typeof s.parameter?.new_vmid === 'number').map(s => [s.parameter!.new_vmid as number, s.nr]));
  for (const s of schritte) {
    for (const a of [{ skill: s.skill, aktion: s.aktion, parameter: s.parameter }, ...(s.rueckweg ? [s.rueckweg] : [])]) {
      if (a.skill !== 'proxmox' || !SCHALTET.test(a.aktion ?? '')) continue;
      const p = a.parameter ?? {};
      const angaben = [p.vmid, p.vm, p.vm_name, p.vmname].filter(x => x !== undefined && x !== null && String(x).trim()).map(x => String(x).trim());
      const ziel = angaben[0] ?? '';
      // Eine Zahl in vmid gilt auch im proxmox-Skill allein; sonst müssen alle Angaben dieselbe VM nennen
      if (!(p.vmid !== undefined && /^\d+$/.test(ziel)) && new Set(angaben.map(x => x.toLowerCase())).size > 1) { unklar.push(`Schritt ${s.nr} ${a.aktion}: widersprüchliche Zielangaben „${angaben.join('“ / „')}“`); continue; }
      const verweis = /^\{\{\s*schritt(\d+)\.vmid\s*\}\}$/.exec(ziel);
      if (verweis && neueVm.has(Number(verweis[1]))) continue;
      if (/^\d+$/.test(ziel) && (angelegtIn.get(Number(ziel)) ?? Infinity) < s.nr) continue;
      const treffer = /^\d+$/.test(ziel) ? alle.filter(v => v.vmid === Number(ziel)) : ziel ? alle.filter(v => v.name.toLowerCase() === ziel.toLowerCase()) : [];
      if (treffer.length !== 1) unklar.push(`Schritt ${s.nr} ${a.aktion}: „${ziel || 'ohne Angabe'}“`);
      else if (!PROBE_NAME.test(treffer[0]!.name)) vms.set(treffer[0]!.vmid, treffer[0]!);
    }
  }
  return { vms: [...vms.values()], unklar };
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
export async function pruefeGeneralprobe(schritte: ChangeSchritt[], notfall: boolean, alleVms: () => Promise<LaufVm[]>, changes: () => Promise<CmdbChangeRequest[]>, jetzt: number): Promise<{ grund?: string; hinweis?: string }> {
  const schaltet = schritte.some(s => (s.skill === 'proxmox' && SCHALTET.test(s.aktion ?? '')) || (s.rueckweg?.skill === 'proxmox' && SCHALTET.test(s.rueckweg.aktion ?? '')));
  if (!schaltet) return {};
  const sperre = (text: string, abhilfe = ''): { grund?: string; hinweis?: string } => (notfall ? { hinweis: `${text} — Notfall-Change, bitte bewusst entscheiden` } : { grund: `${text}${abhilfe}` });
  let alle: LaufVm[];
  try { alle = await alleVms(); } catch (err) { return sperre(`VM-Liste nicht lesbar (${(err as Error).message.slice(0, 160)}) — ohne sie ist nicht prüfbar, welche VM dieser Change ausschalten kann`); }
  const { vms, unklar } = schaltbareVms(schritte, alle);
  if (!vms.length && !unklar.length) return {};
  const probe = letzteGeneralprobe(await changes(), jetzt);
  if (unklar.length) return sperre(`Ziel nicht eindeutig: ${unklar.slice(0, 4).join('; ')}`, ' — vmid einer vorhandenen VM als Zahl angeben (eine VM aus einem früheren Change muss schon bestehen)');
  const namen = vms.map(v => `${v.name} (${v.vmid})`).join(', ');
  if (probe) return { hinweis: `Kann ${namen} ausschalten; Zurücksetzen und Wiederanlauf bewiesen am ${probe.zeit.slice(0, 10)} (Change ${probe.id.slice(0, 8)})` };
  return sperre(`Dieser Change kann ${namen} ausschalten, und es gibt keine gültige Generalprobe des Rückwegs`,
    '. Zuerst einen eigenen Change an einer laufenden Test-VM „generalprobe-…“ unter Proxmox-HA ausführen: create_snapshot, danach eine Änderung mit rueckweg proxmox.rollback_snapshot und beiFehler rueckweg, deren Prüfung absichtlich scheitert. Als Beweis zählt nur: zurückgerollt, und die VM läuft danach wieder (gilt 180 Tage)');
}
