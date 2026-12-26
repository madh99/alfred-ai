/**
 * Spec Schwachstellen-Überwachung §3.1, Etappe D (v2043) — Windows und SQL Server über die Sicherheitsmeldungen von Microsoft (MSRC,
 * CVRF 3.0, ohne Konto). Maßgeblich ist die Build-Nummer: jede Meldung nennt je Produkt die behobene Build-Nummer (FixedBuild),
 * kumulative Updates heben sie an. Ohne Modell.
 */
import type { Abruf, Advisory } from './quellen.js';
import { schwereAusScore } from './quellen.js';

/** Eine zu prüfende Microsoft-Komponente: Build „10.0.26100.33822“ (Windows) bzw. „17.0.4025.3“ (SQL Server) */
export interface MsKomponente { art: 'windows' | 'sql'; build: string; server?: boolean }

interface Doc {
  ProductTree?: { FullProductName?: Array<{ ProductID: string; Value: string }> };
  Vulnerability?: Array<{ CVE?: string; Title?: { Value?: string }; CVSSScoreSets?: Array<{ BaseScore?: number; Vector?: string; ProductID?: string[] }>;
    Remediations?: Array<{ Description?: { Value?: string }; ProductID?: string[]; FixedBuild?: string }> }>;
}

const teile = (v: string) => (/^\d+(\.\d+){3}$/.test(v.trim()) ? v.trim().split('.').map(Number) : undefined);
const vergl = (a: number[], b: number[]) => { for (let i = 0; i < 4; i++) { const d = a[i]! - b[i]!; if (d) return d; } return 0; };
/** Wartungslinie: Windows = Build (26100); SQL Server = Hauptversion und GDR (Build unter 2000) oder CU */
const linie = (art: MsKomponente['art'], t: number[]) => art === 'windows' ? `${t[0]}.${t[1]}.${t[2]}` : `${t[0]}.${t[1]}.${t[2]! < 2000 ? 'gdr' : 'cu'}`;
const produktPasst = (k: MsKomponente, name: string) => k.art === 'sql' ? /^Microsoft SQL Server \d{4}/.test(name) && !/ on Windows$/.test(name)
  : k.server ? /^Windows Server /.test(name) : /^Windows 1\d /i.test(name);

/** Offene Lücken einer Komponente aus einem Monatsdokument. Behoben, sobald die Build einen genannten Stand ihrer Wartungslinie erreicht (auch Hotpatch). */
export function msrcLage(doc: Doc, k: MsKomponente): Advisory[] {
  const hier = teile(k.build);
  if (!hier) throw new Error(`Build nicht lesbar: ${k.build.slice(0, 40)}`);
  const ids = new Set((doc.ProductTree?.FullProductName ?? []).filter(p => produktPasst(k, p.Value)).map(p => p.ProductID));
  const aus: Advisory[] = [];
  for (const v of doc.Vulnerability ?? []) {
    if (!v.CVE) continue;
    const fixe = (v.Remediations ?? []).filter(r => r.FixedBuild && (r.ProductID ?? []).some(i => ids.has(i)))
      .flatMap(r => { const t = teile(r.FixedBuild!); return t && linie(k.art, t) === linie(k.art, hier) ? [{ t, build: r.FixedBuild!.trim(), kb: /^\d{6,8}$/.test(r.Description?.Value ?? '') ? `KB${r.Description!.Value}` : '' }] : []; })
      .sort((a, b) => vergl(a.t, b.t));
    if (!fixe.length || fixe.some(f => vergl(hier, f.t) >= 0)) continue;
    // das reguläre Update (höchste Build) nennen, ein Hotpatch setzt eine eigene Anmeldung voraus
    const ziel = fixe[fixe.length - 1]!;
    const s = (v.CVSSScoreSets ?? []).filter(x => (x.ProductID ?? []).some(i => ids.has(i))).sort((a, b) => (b.BaseScore ?? 0) - (a.BaseScore ?? 0))[0];
    aus.push({ id: v.CVE, aliase: [v.CVE], titel: (v.Title?.Value ?? '').slice(0, 300), behoben: ziel.kb ? `${ziel.build} (${ziel.kb})` : ziel.build,
      ...(typeof s?.BaseScore === 'number' ? { cvss: s.BaseScore } : {}), ...(s?.Vector ? { vektor: s.Vector } : {}), schwere: schwereAusScore(s?.BaseScore),
      link: `https://msrc.microsoft.com/update-guide/vulnerability/${encodeURIComponent(v.CVE)}`, quellen: ['msrc'] });
  }
  return aus;
}

/** Nur das Nötige eines Monatsdokuments (27 MB → wenige hundert kB): Windows- und SQL-Server-Produkte, Lücken mit Build-Nummer */
export function msrcKurz(doc: Doc): Doc {
  if (!doc.Vulnerability?.length || !doc.ProductTree?.FullProductName?.length) throw new Error('unerwartete Antwort');
  const FullProductName = doc.ProductTree.FullProductName.filter(p => /^(Windows Server |Windows 1\d |Microsoft SQL Server \d{4})/i.test(p.Value) && !/ on Windows$/.test(p.Value));
  const ids = new Set(FullProductName.map(p => p.ProductID)); const nur = (l?: string[]) => (l ?? []).filter(i => ids.has(i));
  const Vulnerability = doc.Vulnerability.flatMap(v => {
    const Remediations = (v.Remediations ?? []).flatMap(r => { const p = nur(r.ProductID); return r.FixedBuild && p.length ? [{ Description: { Value: r.Description?.Value ?? '' }, ProductID: p, FixedBuild: r.FixedBuild }] : []; });
    return Remediations.length ? [{ CVE: v.CVE, Title: { Value: v.Title?.Value ?? '' }, Remediations,
      CVSSScoreSets: (v.CVSSScoreSets ?? []).flatMap(c => { const p = nur(c.ProductID); return p.length ? [{ BaseScore: c.BaseScore, Vector: c.Vector, ProductID: p }] : []; }) }] : [];
  });
  return { ProductTree: { FullProductName }, Vulnerability };
}

/** Ablage der gekürzten Monatsdokumente; `stand` = letzte Änderung laut Microsoft */
export interface MsSpeicher { lies: (monat: string, stand: string) => Promise<string | undefined>; schreib: (monat: string, stand: string, json: string) => Promise<void> }

const MONATE_MAX = 24;
const MONAT = /^\d{4}-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;

/**
 * Alle offenen Lücken je Komponente: Monatsdokumente vom neuesten zurück. Updates sind kumulativ — ist eine Komponente in
 * einem Monat mit Meldungen zu ihrer Wartungslinie auf Stand, braucht sie ältere Monate nicht mehr.
 */
export async function msrc(abruf: Abruf, liste: MsKomponente[], speicher?: MsSpeicher): Promise<{ treffer: Advisory[][]; abfragen: number; hinweise: string[][] }> {
  const treffer: Advisory[][] = liste.map(() => []); const hinweise: string[][] = liste.map(() => []); let abfragen = 0;
  if (!liste.length) return { treffer, abfragen, hinweise };
  const hol = async (url: string) => { abfragen++; const r = await abruf(url, { headers: { Accept: 'application/json' } }); if (!r.ok) throw new Error(`MSRC: HTTP ${r.status}`); return r.json(); };
  const index = await hol('https://api.msrc.microsoft.com/cvrf/v3.0/updates') as { value?: Array<{ ID?: string; InitialReleaseDate?: string; CurrentReleaseDate?: string }> };
  const monate = (index.value ?? []).filter(m => MONAT.test(m.ID ?? '') && m.InitialReleaseDate).sort((a, b) => Date.parse(b.InitialReleaseDate!) - Date.parse(a.InitialReleaseDate!)).slice(0, MONATE_MAX);
  if (!monate.length) throw new Error('MSRC: Monatsliste leer');
  const offen = new Set(liste.map((_, i) => i)); const gesehen = liste.map(() => 0);
  for (const m of monate) {
    if (!offen.size) break;
    const stand = m.CurrentReleaseDate ?? m.InitialReleaseDate!;
    let doc: Doc | undefined;
    try { const j = await speicher?.lies(m.ID!, stand); if (j) doc = JSON.parse(j) as Doc; } catch { /* unlesbar → neu holen */ }
    if (!doc) {
      try { doc = msrcKurz(await hol(`https://api.msrc.microsoft.com/cvrf/v3.0/cvrf/${m.ID}`) as Doc); } catch (e) { throw new Error(`MSRC ${m.ID}: ${(e as Error).message}`); }
      await speicher?.schreib(m.ID!, stand, JSON.stringify(doc)).catch(() => undefined);
    }
    for (const i of [...offen]) {
      const k = liste[i]!;
      // gibt es in dem Monat überhaupt Meldungen zu dieser Wartungslinie? (Build 0 = alles offen)
      const null0 = teile(k.build)!; const alle = msrcLage(doc, { ...k, build: `${null0[0]}.${null0[1]}.${k.art === 'windows' ? null0[2] : null0[2]! < 2000 ? 0 : 2000}.0` }).length;
      if (!alle) continue;
      gesehen[i]!++;
      const l = msrcLage(doc, k);
      treffer[i]!.push(...l.filter(a => !treffer[i]!.some(x => x.id === a.id)));
      if (!l.length) offen.delete(i);
    }
  }
  liste.forEach((k, i) => { if (!gesehen[i]) hinweise[i]!.push(`Build ${k.build}: in ${monate.length} Monaten keine Meldung von Microsoft zu dieser Version — nicht mehr gepflegt oder unbekannt`); });
  return { treffer, abfragen, hinweise };
}

/** Festes Leseskript: Windows-Build und SQL-Server-Instanzen aus der Registry — ohne Anmeldung am SQL Server, ändert nichts */
export const MS_STAND_SKRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$c = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'",
  '"WINDOWS=10.0." + $c.CurrentBuildNumber + "." + [int]$c.UBR + "|" + $c.InstallationType',
  "$p = 'HKLM:\\SOFTWARE\\Microsoft\\Microsoft SQL Server'",
  'if (Test-Path "$p\\Instance Names\\SQL") { $n = Get-Item "$p\\Instance Names\\SQL"; foreach ($i in $n.GetValueNames()) { $id = $n.GetValue($i); $s = Get-ItemProperty "$p\\$id\\Setup"; "SQL=" + $i + "|" + $s.PatchLevel } }',
  '"ENDE"',
];

export function leseMsStand(t: string): { windows: MsKomponente; sql: Array<{ instanz: string; build: string }> } {
  const z = t.replace(/^﻿/, '').split(/\r?\n/).map(x => x.trim());
  const w = z.map(x => /^WINDOWS=(\d+\.\d+\.\d+\.\d+)\|([A-Za-z ]*)$/.exec(x)).find(Boolean);
  if (!w || !z.includes('ENDE')) throw new Error('Windows-Stand nicht vollständig gelesen');
  const sql = z.flatMap(x => { if (!x.startsWith('SQL=')) return []; const m = /^SQL=([A-Za-z0-9_$#]{1,16})\|(\d+\.\d+\.\d+\.\d+)$/.exec(x); if (!m) throw new Error('SQL-Server-Stand nicht lesbar'); return [{ instanz: m[1]!, build: m[2]! }]; });
  return { windows: { art: 'windows', build: w[1]!, server: /server/i.test(w[2]!) }, sql };
}
