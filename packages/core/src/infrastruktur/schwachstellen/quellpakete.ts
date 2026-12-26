/**
 * v2046 — Zuordnung Binärpaket → Quellpaket (Debian/Ubuntu). OSV führt Debian- und Ubuntu-Lücken nur unter dem Quellpaket: „libssl3t64“
 * liefert 0 Treffer, „openssl“ in derselben Version 52 (gemessen 26.12.). Quelle sind die Paketlisten der Distribution, 7 Tage am Server
 * zwischengespeichert.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

export interface OsAngabe { id: string; version: string }
/** Name des Quellpakets; `v`: Quellversion, wo sie von der Binärversion `b` abweicht */
export interface QuellEintrag { q: string; b?: string; v?: string }
export type QuellListe = Map<string, QuellEintrag>;
export type LadeGz = (url: string) => Promise<Buffer>;

const CODENAME: Readonly<Record<string, string>> = { 'ubuntu:22.04': 'jammy', 'ubuntu:24.04': 'noble', 'ubuntu:26.04': 'resolute', 'debian:11': 'bullseye', 'debian:12': 'bookworm', 'debian:13': 'trixie' };
export const osSchluessel = (os: OsAngabe): string => `${os.id}:${os.id === 'debian' ? os.version.split('.')[0]! : os.version}`;

export function paketlisten(os: OsAngabe): string[] | undefined {
  const c = CODENAME[osSchluessel(os)]; if (!c) return undefined;
  if (os.id === 'debian') return [`https://deb.debian.org/debian/dists/${c}/main/binary-amd64/Packages.gz`];
  return [[c, 'main'], [`${c}-updates`, 'main'], [`${c}-security`, 'main'], [`${c}-updates`, 'universe'], [`${c}-security`, 'universe']]
    .map(([p, k]) => `https://archive.ubuntu.com/ubuntu/dists/${p}/${k}/binary-amd64/Packages.gz`);
}

/** Packages-Datei lesen; spätere Listen (updates, security) gewinnen */
export function lesePackages(text: string, liste: QuellListe): void {
  for (const absatz of text.split(/\n\n+/)) {
    const p = /^Package: (\S+)/m.exec(absatz)?.[1]; if (!p) continue;
    const s = /^Source: (\S+)(?: \(([^)]+)\))?/m.exec(absatz); const b = /^Version: (\S+)/m.exec(absatz)?.[1];
    liste.set(p, { q: s?.[1] ?? p, ...(s?.[2] && b ? { b, v: s[2] } : {}) });
  }
}

const TAGE_7 = 7 * 86_400_000;
export function quellpaketDienst(ordner: string, lade: LadeGz): (os: OsAngabe) => Promise<QuellListe | undefined> {
  const imLauf = new Map<string, Promise<QuellListe | undefined>>();
  const hole = async (os: OsAngabe): Promise<QuellListe | undefined> => {
    const urls = paketlisten(os); if (!urls) return undefined;
    const datei = path.join(ordner, `${osSchluessel(os).replace(/[^a-z0-9.]/g, '-')}.json`);
    const alt = async () => new Map(JSON.parse(await readFile(datei, 'utf8')) as Array<[string, QuellEintrag]>);
    const alter = await stat(datei).then(s => Date.now() - s.mtimeMs, () => Infinity);
    if (alter < TAGE_7) { try { return await alt(); } catch { /* beschädigt → neu laden */ } }
    try {
      const liste: QuellListe = new Map();
      for (const u of urls) lesePackages(gunzipSync(await lade(u)).toString('utf8'), liste);
      if (liste.size < 1000) throw new Error(`Paketliste ${osSchluessel(os)} unvollständig (${liste.size})`);
      await mkdir(ordner, { recursive: true }); await writeFile(datei, JSON.stringify([...liste]));
      return liste;
    } catch (e) {
      if (alter < Infinity) return alt(); // Namen ändern sich kaum: eine ältere Liste ist besser als keine
      throw e;
    }
  };
  return (os) => { const k = osSchluessel(os); if (!imLauf.has(k)) imLauf.set(k, hole(os)); return imLauf.get(k)!; };
}

/** Quellpaket und Quellversion zu einem installierten Binärpaket; undefined = in den Listen der Distribution unbekannt (Fremdquelle) */
export function quellpaket(liste: QuellListe, name: string, version: string): { name: string; version: string } | undefined {
  const n = name.replace(/:[a-z0-9]+$/, ''); const v = version.replace(/\+b\d+$/, '');
  // Kernel: signierte und Meta-Pakete tragen eigene Quellnamen, die Lücken stehen unter „linux“
  if (/^linux-(image|modules|modules-extra|headers|tools)-\d+\.\d+\.\d+-\d+(-generic)?$/.test(n)) return { name: 'linux', version: v };
  const e = liste.get(n); if (!e) return undefined;
  if (/^linux(-meta|-signed)(-amd64)?$/.test(e.q)) {
    const meta = /^(\d+\.\d+\.\d+)\.(\d+)\.\d+(?:~.*)?$/.exec(v); // Ubuntu-Meta 6.8.0.90.95 → Kernel 6.8.0-90.x
    return { name: 'linux', version: meta ? `${meta[1]}-${meta[2]}.9999` : v };
  }
  return { name: e.q, version: e.v && e.b === version ? e.v : v };
}
