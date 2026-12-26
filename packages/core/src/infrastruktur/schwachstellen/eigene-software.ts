/**
 * Spec Schwachstellen-Überwachung §3.1, Etappe D (v2043) — Alfred selbst: die tatsächlich installierten npm-Pakete des laufenden Stands
 * (node_modules/.package-lock.json) und die Dart-Pakete der App (pubspec.lock, beim Bündeln als Liste beigelegt), geprüft über OSV.
 */
import { osv, type Abruf, type Advisory } from './quellen.js';

export interface EigenesPaket { /** npm, Pub oder (v2046) eine Linux-Ausgabe wie Debian:12 */ oekosystem: string; name: string; version: string }

/** Installierte npm-Pakete, je Name und Version einmal; die eigenen Pakete von Alfred zählen nicht */
export function leseNpmBestand(json: string): EigenesPaket[] {
  const p = (JSON.parse(json) as { packages?: Record<string, { version?: string; link?: boolean; name?: string }> }).packages;
  if (!p) throw new Error('npm-Paketliste nicht lesbar');
  const aus = new Map<string, EigenesPaket>();
  for (const [ort, v] of Object.entries(p)) {
    const i = ort.lastIndexOf('node_modules/'); if (i < 0 || !v.version || v.link) continue;
    // `name` steht nur bei Alias-Paketen und ist dann der echte Name
    const name = v.name ?? ort.slice(i + 13);
    if (/^@(alfred|madh-io)\//.test(name)) continue;
    aus.set(`${name}@${v.version}`, { oekosystem: 'npm', name, version: v.version });
  }
  if (!aus.size) throw new Error('npm-Paketliste leer');
  return [...aus.values()];
}

/** Liste der Dart-Pakete, von scripts/bundle.mjs aus pubspec.lock erzeugt */
export function leseAppBestand(json: string): EigenesPaket[] {
  const l = JSON.parse(json) as Array<{ name?: string; version?: string }>;
  if (!Array.isArray(l) || !l.length) throw new Error('App-Paketliste leer');
  return l.map(x => { if (!x.name || !x.version) throw new Error('App-Paketliste nicht lesbar'); return { oekosystem: 'Pub' as const, name: x.name, version: x.version }; });
}

const BLOCK = 500;

/** OSV-Sammelabfrage; Einzelheiten nur für Pakete mit Treffern */
/** v2046 — nur die Pakete, zu denen OSV überhaupt etwas kennt (Sammelabfrage) */
export async function osvBetroffene(abruf: Abruf, pakete: EigenesPaket[]): Promise<{ betroffen: EigenesPaket[]; abfragen: number }> {
  const betroffen: EigenesPaket[] = []; let abfragen = 0;
  for (let i = 0; i < pakete.length; i += BLOCK) {
    const teil = pakete.slice(i, i + BLOCK); abfragen++;
    betroffen.push(...await sammelabfrage(abruf, teil));
  }
  return { betroffen, abfragen };
}

export async function osvPakete(abruf: Abruf, pakete: EigenesPaket[]): Promise<{ treffer: Array<Advisory & { paket: string; installiert: string }>; abfragen: number }> {
  const treffer: Array<Advisory & { paket: string; installiert: string }> = [];
  const b = await osvBetroffene(abruf, pakete);
  for (const p of b.betroffen) for (const a of await osv(abruf, p.oekosystem, p.name, p.version)) treffer.push({ ...a, paket: p.name, installiert: p.version });
  return { treffer, abfragen: b.abfragen + b.betroffen.length };
}

async function sammelabfrage(abruf: Abruf, teil: EigenesPaket[]): Promise<EigenesPaket[]> {
  const r = await abruf('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries: teil.map(p => ({ package: { ecosystem: p.oekosystem, name: p.name }, version: p.version })) }) });
  if (!r.ok) throw new Error(`OSV-Sammelabfrage: HTTP ${r.status}`);
  const l = (await r.json() as { results?: Array<{ vulns?: unknown[] } | null> }).results;
  // jede Anfrage braucht ihre Antwort — sonst gälte ein Paket ohne Prüfung als sicher
  if (!Array.isArray(l) || l.length !== teil.length) throw new Error(`OSV-Sammelabfrage: ${l?.length ?? 0} von ${teil.length} Antworten`);
  return teil.filter((_, j) => !!l[j]?.vulns?.length);
}
