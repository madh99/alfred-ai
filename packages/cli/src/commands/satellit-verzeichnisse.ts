import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';

/**
 * v2053 — Liegt der Pfad in einem Ordner, den ein Cloud-Dienst abgleicht? Realfall eRolla 27.12.: Das Projekt lag unter „Dokumente“, iCloud
 * legte Kopien wie „DynamicsManager 2.asset“ an und lagerte Dateien aus. Liefert den Namen des Dienstes, sonst undefined.
 */
export function cloudOrdner(pfad: string, o: { home?: string; plattform?: NodeJS.Platform; existiert?: (p: string) => boolean; env?: NodeJS.ProcessEnv } = {}): string | undefined {
  const plattform = o.plattform ?? process.platform; const existiert = o.existiert ?? existsSync; const env = o.env ?? process.env;
  const px = plattform === 'win32' ? path.win32 : path.posix;
  const klein = plattform === 'win32' || plattform === 'darwin'; // beide unterscheiden Groß/Klein üblicherweise nicht
  const norm = (p: string) => { const n = px.resolve(p).replace(/[\\/]+$/, ''); return klein ? n.toLowerCase() : n; };
  const in_ = (ordner: string) => { const a = norm(pfad), b = norm(ordner); return a === b || a.startsWith(b + px.sep); };
  const home = o.home ?? os.homedir();
  if (plattform === 'darwin') {
    if (in_(px.join(home, 'Library/Mobile Documents'))) return 'iCloud';
    if (in_(px.join(home, 'Library/CloudStorage'))) return 'einem Cloud-Dienst';
    for (const n of ['Documents', 'Desktop']) if (in_(px.join(home, n)) && existiert(px.join(home, 'Library/Mobile Documents/com~apple~CloudDocs', n))) return 'iCloud';
  }
  if (plattform === 'win32') for (const n of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) if (env[n] && in_(env[n]!)) return 'OneDrive';
  if (!in_(home)) return undefined;
  const erster = norm(pfad).slice(norm(home).length + 1).split(px.sep)[0] ?? '';
  const m = /^(onedrive|dropbox|google ?drive|icloud ?drive|nextcloud|owncloud)\b/i.exec(erster);
  return m ? ({ onedrive: 'OneDrive', dropbox: 'Dropbox', nextcloud: 'Nextcloud', owncloud: 'ownCloud' } as Record<string, string>)[m[1]!.toLowerCase()] ?? (/^icloud/i.test(m[1]!) ? 'iCloud' : 'Google Drive') : undefined;
}

/**
 * v2053 — eigener Ordner für Projekte (~/Projekte), wenn eine Freigabe mit Schreibrecht in der Cloud liegt. Genau einmal: Nimmt der Owner
 * die Freigabe zurück, kommt sie nicht wieder. true = Konfiguration geändert.
 */
export function projektOrdnerEinrichten(k: { freigegebeneVerzeichnisse: string[]; projektOrdner?: string }, home = os.homedir(), inCloud: (p: string) => boolean = p => !!cloudOrdner(p, { home }), anlegen: (p: string) => void = p => { mkdirSync(p, { recursive: true }); }): boolean {
  if (k.projektOrdner || !k.freigegebeneVerzeichnisse.some(inCloud)) return false;
  const ziel = path.join(home, 'Projekte');
  if (inCloud(ziel)) return false;
  anlegen(ziel);
  if (!k.freigegebeneVerzeichnisse.includes(ziel)) k.freigegebeneVerzeichnisse.push(ziel);
  k.projektOrdner = ziel;
  return true;
}

/** v2053 — Cloud-Lage eines Projektpfads für das Gehirn; `besser` nur, solange der Projektordner freigegeben ist. */
export function cloudLage(projekt: string, k: { freigegebeneVerzeichnisse: string[]; projektOrdner?: string }): { dienst: string; besser?: string } | undefined {
  const dienst = cloudOrdner(projekt);
  if (!dienst) return undefined;
  return { dienst, ...(k.projektOrdner && k.freigegebeneVerzeichnisse.includes(k.projektOrdner) ? { besser: k.projektOrdner } : {}) };
}

/** v2053 — Ablehnung, wenn ein NEUES Projekt in einem abgeglichenen Ordner entstehen soll und es einen besseren Ort gibt. */
export function neuInCloud(projekt: string, k: { freigegebeneVerzeichnisse: string[]; projektOrdner?: string }): string | undefined {
  const c = existsSync(projekt) ? undefined : cloudLage(projekt, k);
  return c?.besser ? `${projekt} wird mit ${c.dienst} abgeglichen, das beschädigt Projekte (doppelte und ausgelagerte Dateien). Nimm ${path.join(c.besser, path.basename(projekt))}.` : undefined;
}

/**
 * v1339 — Standardfreigaben je Plattform (Realfall Ubuntu-VM 09.10.: die festen englischen Namen „Documents"/„Desktop"
 * existieren auf einem deutschen Ubuntu nicht — dort heißen sie „Dokumente"/„Schreibtisch" laut
 * `~/.config/user-dirs.dirs`). Die Shell-Aktion nahm das erste freigegebene Verzeichnis als Arbeitsverzeichnis und
 * scheiterte mit „Arbeitsverzeichnis existiert nicht".
 */

/** `XDG_DOCUMENTS_DIR="$HOME/Dokumente"` → { DOCUMENTS: '/home/x/Dokumente', … } */
export function xdgBenutzerVerzeichnisse(home: string, inhalt: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const zeile of inhalt.split('\n')) {
    const m = /^\s*XDG_([A-Z]+)_DIR\s*=\s*"?([^"\n]*)"?\s*$/.exec(zeile);
    if (!m) continue;
    const wert = m[2]!.replace(/^\$HOME/, home).replace(/^~(?=\/|$)/, home);
    if (wert && wert !== home) out[m[1]!] = wert; // „$HOME" allein = Ordner abgeschaltet → nicht freigeben
  }
  return out;
}

/** Linux: Dokumente/Downloads/Schreibtisch aus user-dirs.dirs, sonst die englischen Namen. */
export function linuxStandardVerzeichnisse(home = os.homedir()): string[] {
  let xdg: Record<string, string> = {};
  try { xdg = xdgBenutzerVerzeichnisse(home, readFileSync(path.join(home, '.config', 'user-dirs.dirs'), 'utf8')); } catch { /* keine Datei */ }
  return [xdg.DOCUMENTS ?? path.join(home, 'Documents'), xdg.DOWNLOAD ?? path.join(home, 'Downloads'), xdg.DESKTOP ?? path.join(home, 'Desktop')];
}

/**
 * Beim Start: nicht existierende englische Standardeinträge (Documents, Downloads, Desktop im Home) durch die
 * XDG-Verzeichnisse ersetzen, wenn es die gibt. Nur diese drei Einträge, nur wenn der alte fehlt und der neue existiert —
 * vom Owner gesetzte Freigaben bleiben unberührt. Liefert die Ersetzungen (leer = nichts zu tun).
 */
export function repariereStandardFreigaben(freigaben: string[], home = os.homedir(), xdg: string[] = linuxStandardVerzeichnisse(home), existiert: (p: string) => boolean = existsSync): { alt: string; neu: string }[] {
  const paare: [string, string | undefined][] = [[path.join(home, 'Documents'), xdg[0]], [path.join(home, 'Downloads'), xdg[1]], [path.join(home, 'Desktop'), xdg[2]]];
  const ersetzt: { alt: string; neu: string }[] = [];
  for (const [alt, neu] of paare) {
    const i = freigaben.indexOf(alt);
    if (i < 0 || !neu || neu === alt || existiert(alt) || !existiert(neu)) continue;
    if (freigaben.includes(neu)) { freigaben.splice(i, 1); } else { freigaben[i] = neu; }
    ersetzt.push({ alt, neu });
  }
  return ersetzt;
}
