/**
 * v2077 — Wiederherstellungsprobe (Owner 02.01.2027, Paket „Sicherungen vollständig“): vierteljährlich eine VM aus ihrer neuesten Sicherung
 * als Wegwerf-Kopie ohne Netzwerkkarte wiederherstellen, starten, den Gast antworten lassen und die Kopie löschen. Hier die Regeln ohne
 * Proxmox: welche VM taugt, welcher Speicher, was der Gast belegen muss.
 */

export const RESTORE_TEST_TEXT = 'Restore-Test von Alfred (Wegwerf-Kopie ohne Netz)';
export const restoreTestName = (vmid: number): string => `alfred-restore-test-${vmid}`;
/** Arbeitsspeicher der Kopie höchstens (reicht zum Hochfahren) und freier Speicher, der dem Node danach bleiben muss */
export const PROBE_RAM_MB = 4096;
const RAM_RESERVE_MB = 4096;
/** größere VMs dauern für eine Probe zu lange und belegen zu viel */
export const PROBE_MAX_GB = 200;

export interface ProbeKandidat { vmid: number; name: string; node: string; volid: string; zeit: number; gb: number }

const PLATTE = /^(?:scsi|sata|ide|virtio|efidisk|tpmstate)\d+$/;
const echtePlatten = (cfg: Record<string, unknown>): string[] => Object.entries(cfg).filter(([k, v]) => PLATTE.test(k) && !/media=cdrom/.test(String(v)) && !/^none\b/.test(String(v))).map(([, v]) => String(v));

/** Summe der Plattengrößen in GiB; `undefined`, wenn eine Größe nicht lesbar ist (dann keine Aussage statt einer falschen) */
export function plattenGb(cfg: Record<string, unknown>): number | undefined {
  let gb = 0;
  for (const p of echtePlatten(cfg)) {
    const m = /(?:^|,)size=(\d+(?:\.\d+)?)([KMGT])(?:,|$)/.exec(p);
    if (!m) return undefined;
    gb += Number(m[1]) * ({ K: 1 / 1024 ** 2, M: 1 / 1024, G: 1, T: 1024 } as Record<string, number>)[m[2]!]!;
  }
  return gb;
}

/** Warum eine VM nicht erprobt werden kann; `undefined` = geeignet */
export function probeHindernis(cfg: Record<string, unknown>): string | undefined {
  if (Number(cfg.template ?? 0) === 1) return 'ist eine Vorlage';
  const agent = String(cfg.agent ?? '');
  if (!/^1\b/.test(agent) && !/\benabled=1\b/.test(agent)) return 'ohne Gast-Agent (kein Beleg aus dem Gast möglich)';
  const geraet = Object.keys(cfg).find(k => /^(?:hostpci|usb|virtiofs|parallel)\d+$/.test(k));
  if (geraet) return `braucht ein Gerät des Hosts (${geraet})`;
  const gb = plattenGb(cfg);
  if (gb === undefined || gb <= 0) return 'Plattengröße nicht lesbar';
  if (gb > PROBE_MAX_GB) return `Platten zu groß (${Math.round(gb)} GiB, höchstens ${PROBE_MAX_GB})`;
  return undefined;
}

export interface ZielSpeicher { storage: string; type?: string; content?: string; active?: number; enabled?: number; avail?: number; total?: number }

/** Ziel auf demselben Node: blockbasiert und lokal zuerst, nie Netzfreigaben; nach der Kopie müssen 15 % frei bleiben */
export function probeSpeicher(liste: ZielSpeicher[], gb: number): string | undefined {
  const rang: Record<string, number> = { lvmthin: 0, zfspool: 1, rbd: 2 };
  return liste
    .filter(s => (s.content ?? '').split(',').includes('images') && Number(s.active ?? 0) === 1 && s.enabled !== 0 && rang[s.type ?? ''] !== undefined)
    .filter(s => Number(s.avail ?? 0) - gb * 1024 ** 3 >= Number(s.total ?? 0) * 0.15)
    .sort((a, b) => rang[a.type!]! - rang[b.type!]! || Number(b.avail) - Number(a.avail))[0]?.storage;
}

/** Arbeitsspeicher der Kopie in MiB oder Grund, warum der Node gerade keinen übrig hat */
export function probeRam(cfg: Record<string, unknown>, freiBytes: number): { mb: number } | { fehler: string } {
  const eigen = Number(/(\d+)/.exec(String(cfg.memory ?? ''))?.[1] ?? PROBE_RAM_MB);
  const mb = Math.min(eigen > 0 ? eigen : PROBE_RAM_MB, PROBE_RAM_MB);
  const frei = Math.floor(freiBytes / 1024 ** 2);
  return frei - mb >= RAM_RESERVE_MB ? { mb } : { fehler: `zu wenig freier Arbeitsspeicher am Node (${frei} MiB frei, gebraucht ${mb} + ${RAM_RESERVE_MB} Reserve)` };
}

/**
 * Änderungen an der Kopie VOR dem ersten Start: alle Netzwerkkarten und die Vorlagen-Einrichtung (Cloud-Init-Snippet) weg, kein Autostart,
 * kein Löschschutz, Wachhund weg (ohne Cluster-Nachbarn würde er die Kopie neu starten).
 */
export function probeUmbau(cfg: Record<string, unknown>, mb: number, text: string): Record<string, unknown> {
  const weg = Object.keys(cfg).filter(k => /^net\d+$/.test(k) || k === 'watchdog' || k === 'hookscript' || k === 'cicustom' || k === 'startup');
  return { description: text, onboot: 0, protection: 0, memory: mb, balloon: 0, ...(weg.length ? { delete: weg.join(',') } : {}) };
}

/** Steht die Kopie wirklich so da, dass sie gefahrlos starten darf? */
export function probeStartbar(cfg: Record<string, unknown>): string | undefined {
  const netze = Object.keys(cfg).filter(k => /^net\d+$/.test(k));
  if (netze.length) return `Netzwerkkarte ${netze.join(', ')} noch vorhanden`;
  if (Number(cfg.onboot ?? 0) !== 0) return 'Autostart noch an';
  if (cfg.hookscript) return 'Hook-Skript noch eingetragen';
  if (cfg.lock) return `noch gesperrt (${String(cfg.lock)})`;
  return undefined;
}

/** Beleg aus dem Gast: Rechnername und Dateisysteme. Der Name muss zum laufenden Original passen, wenn das antwortet. */
export function probeBeleg(kopie: { name?: string; dateisysteme?: number }, original?: string): { ok: boolean; text: string } {
  if (!kopie.name) return { ok: false, text: 'Gast-Agent antwortet, nennt aber keinen Rechnernamen' };
  if (!kopie.dateisysteme) return { ok: false, text: `Gast ${kopie.name} meldet kein eingehängtes Dateisystem` };
  if (original && original.toLowerCase() !== kopie.name.toLowerCase()) return { ok: false, text: `Gast meldet „${kopie.name}“, das Original heißt „${original}“` };
  return { ok: true, text: `Gast ${kopie.name} hochgefahren, ${kopie.dateisysteme} Dateisysteme eingehängt${original ? ', Rechnername wie beim Original' : ''}` };
}
