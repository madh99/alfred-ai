/**
 * Spec Schwachstellen-Überwachung §3.2 — Abfragen der Quellen (nur lesend, normale TLS-Prüfung, keine Weiterleitung).
 *
 * Realfall 25.11. (Vaultwarden 1.30.5): OSV fand 7 Advisories, NVD per CPE 16, die Repo-Advisories des Herstellers 37 — darunter die
 * bei OSV/NVD fehlende GHSA-69q9-v8p6-xvx3 (8.1). Deshalb alle drei je Anwendung, zusammengeführt über CVE- bzw. GHSA-Kennung.
 */
import { betroffen, vergleiche, versionTeile } from './versionen.js';
import { cvss3Wert } from './cvss.js';
import { vergleicheDeb } from './debian-version.js';

export type Abruf = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type Schwere = 'kritisch' | 'hoch' | 'mittel' | 'niedrig' | 'unbekannt';
export interface Advisory {
  /** CVE-Kennung, sonst GHSA/OSV-Kennung */
  id: string; aliase: string[]; titel: string; cvss?: number; vektor?: string; schwere: Schwere; behoben?: string; link: string; quellen: string[];
}

export const schwereAusScore = (s: number | undefined): Schwere => (s === undefined ? 'unbekannt' : s >= 9 ? 'kritisch' : s >= 7 ? 'hoch' : s >= 4 ? 'mittel' : 'niedrig');
const schwereAusText = (t: unknown): Schwere => {
  const x = String(t ?? '').toLowerCase();
  return x === 'critical' ? 'kritisch' : x === 'high' ? 'hoch' : x === 'medium' || x === 'moderate' ? 'mittel' : x === 'low' ? 'niedrig' : 'unbekannt';
};
const RANG: Record<Schwere, number> = { kritisch: 4, hoch: 3, mittel: 2, niedrig: 1, unbekannt: 0 };
export const rang = (s: Schwere) => RANG[s];

/** GitHub-Repo-Advisories (veröffentlicht), betroffen nach Bereich und behobener Version */
export async function githubAdvisories(abruf: Abruf, repo: string, version: string, token?: string): Promise<Advisory[]> {
  const aus: Advisory[] = [];
  for (let seite = 1; seite <= 5; seite++) {
    const r = await abruf(`https://api.github.com/repos/${repo}/security-advisories?per_page=100&state=published&page=${seite}`, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    if (!r.ok) throw new Error(`GitHub ${repo}: HTTP ${r.status}`);
    const l = await r.json() as Array<{ ghsa_id: string; cve_id: string | null; summary?: string; severity?: string; html_url?: string; cvss?: { score?: number | null; vector_string?: string | null }; cvss_severities?: { cvss_v3?: { score?: number | null; vector_string?: string | null }; cvss_v4?: { score?: number | null; vector_string?: string | null } }; vulnerabilities?: Array<{ vulnerable_version_range?: string | null; patched_versions?: string | null }> }>;
    if (!Array.isArray(l)) throw new Error(`GitHub ${repo}: unerwartete Antwort`);
    for (const a of l) {
      const v = a.vulnerabilities ?? [];
      const treffer = v.map(x => betroffen(version, x.vulnerable_version_range ?? undefined, x.patched_versions ?? undefined));
      if (!treffer.some(t => t === true)) continue;
      const fix = v.map(x => x.patched_versions ?? '').filter(Boolean)[0];
      const c3 = a.cvss_severities?.cvss_v3; const c4 = a.cvss_severities?.cvss_v4;
      const score = c3?.score ?? a.cvss?.score ?? c4?.score ?? undefined;
      const vektor = c3?.vector_string ?? a.cvss?.vector_string ?? c4?.vector_string ?? undefined;
      aus.push({ id: a.cve_id ?? a.ghsa_id, aliase: [a.ghsa_id, ...(a.cve_id ? [a.cve_id] : [])], titel: (a.summary ?? '').slice(0, 300), ...(typeof score === 'number' ? { cvss: score } : {}), ...(vektor ? { vektor } : {}),
        schwere: typeof score === 'number' ? schwereAusScore(score) : schwereAusText(a.severity), ...(fix ? { behoben: fix } : {}), link: a.html_url ?? `https://github.com/${repo}/security/advisories/${a.ghsa_id}`, quellen: ['github'] });
    }
    if (l.length < 100) break;
  }
  return aus;
}

export interface NvdKonfiguration { nodes?: Array<{ cpeMatch?: Array<{ vulnerable?: boolean; criteria: string; versionStartIncluding?: string; versionStartExcluding?: string; versionEndIncluding?: string; versionEndExcluding?: string }> }> }

/** Angaben einer NVD-Konfiguration zu genau diesem Produkt (vendor:product) */
function eigeneAngaben(konfig: NvdKonfiguration[] | undefined, cpe: string | string[]) {
  const produkte = new Set([cpe].flat().map(c => c.toLowerCase()));
  return (konfig ?? []).flatMap(k => k.nodes ?? []).flatMap(n => n.cpeMatch ?? []).flatMap(m => {
    // Trennzeichen „:“ kann im Feld maskiert vorkommen („\\:“)
    const f = m.criteria.toLowerCase().split(/(?<!\\):/);
    return produkte.has(`${f[3]}:${f[4]}`) ? [{ m, v: (f[5] ?? '*').replace(/\\/g, ''), update: f[6] ?? '*' }] : [];
  });
}

/**
 * v2041 — die NVD-Suche mit Version ist unbrauchbar (Realfall 26.12.): Sie lieferte CVE-2016-3065 (nur PostgreSQL 9.5) für 17.12 und
 * ließ bei MongoDB 7.0.11 86 von 118 zutreffenden Lücken aus. Deshalb wird die ganze Produktliste geholt und hier ausgewertet. Maßgeblich sind die mitgelieferten Angaben: genannte Version oder Bereich des Produkts. Version „-“ (nicht anwendbar) und
 * das Produkt nur als Umgebung (vulnerable: false) treffen nicht zu. Fehlen Angaben zum Produkt ganz, bleibt der Treffer stehen.
 * behoben: Ende des zutreffenden Bereichs.
 */
export function nvdLage(konfig: NvdKonfiguration[] | undefined, cpe: string | string[], version: string, zweige: { gepflegt?: boolean; stellen?: 1 | 2 } = {}): { betroffen: boolean; behoben?: string } {
  const eigene = eigeneAngaben(konfig, cpe);
  if (!eigene.length || !versionTeile(version)) return { betroffen: true };
  const vorabHier = /(?:^|[^a-z])(?:rc|alpha|beta|dev|pre|milestone)/i.test(version);
  let betroffen = false; const fixe: string[] = [];
  for (const { m, v, update } of eigene) {
    if (m.vulnerable === false || v === '-') continue;
    // v2042 — eigene Zählung einer Kaufausgabe (nginx Plus r22 bis r27) ist mit 1.31.10 nicht vergleichbar und gilt hier nicht
    if (!/^r\d/i.test(version) && [v, m.versionStartIncluding, m.versionStartExcluding, m.versionEndIncluding, m.versionEndExcluding].some(x => /^r\d/i.test(x ?? ''))) continue;
    if (v !== '*') {
      if (/^(rc|alpha|beta|dev|pre|milestone)/.test(update) && !vorabHier) continue;
      const d = vergleiche(version, v);
      if (d === undefined || d === 0) betroffen = true;
      continue;
    }
    const ok = (grenze: string | undefined, pruefe: (d: number) => boolean) => { if (!grenze) return true; const d = vergleiche(version, grenze); return d === undefined || pruefe(d); };
    if (!ok(m.versionStartIncluding, d => d >= 0) || !ok(m.versionStartExcluding, d => d > 0) || !ok(m.versionEndIncluding, d => d <= 0) || !ok(m.versionEndExcluding, d => d < 0)) continue;
    betroffen = true;
    if (m.versionEndExcluding) fixe.push(m.versionEndExcluding);
  }
  if (!betroffen && !zweige.gepflegt) {
    const ziel = ausgelassenerZweig(bereicheVon(eigene), version, zweige.stellen);
    if (ziel) return { betroffen: true, behoben: ziel };
  }
  const behoben = fixe.sort((a, b) => vergleiche(a, b) ?? 0).pop();
  return { betroffen, ...(betroffen && behoben ? { behoben } : {}) };
}

/**
 * v2042 — Realfall 26.12. MariaDB 11.3.2: Hersteller melden nur gepflegte Zweige (… 10.11, 11.4, 11.8). Ein ausgelaufener Zweig
 * dazwischen fehlt in den Bereichen, ist aber betroffen und bekommt keine Korrektur mehr. Liegt die Version zwischen einem betroffenen
 * älteren und einem betroffenen neueren Zweig und ist ihr eigener Zweig nicht genannt, gilt sie als betroffen; Ergebnis ist die
 * behobene Version des nächsten neueren Zweigs. Nennt der Hersteller den Zweig zeitnah oder später noch (gepflegt), gilt die Regel
 * nicht: dann ist er in dieser Meldung bewusst nicht betroffen (Realfall PostgreSQL 17.12, CVE-2026-14673).
 */
function ausgelassenerZweig(bereiche: Bereich[], version: string, stellen: 1 | 2 = zweigStellen([bereiche], version)): string | undefined {
  const b = geschlossen(bereiche); const genannt = nenntZweig(bereiche, version, stellen);
  if (b.length < 2 || genannt) return undefined;
  if (!b.some(x => (vergleiche(version, x.bis) ?? -1) >= 0)) return undefined;
  return b.filter(x => (vergleiche(version, x.von) ?? 1) < 0).sort((x, y) => vergleiche(x.von, y.von) ?? 0)[0]?.bis;
}

interface Bereich { versionStartIncluding?: string; versionEndExcluding?: string }

const bereicheVon = (angaben: ReturnType<typeof eigeneAngaben>): Bereich[] => angaben.filter(e => e.m.vulnerable !== false && e.v === '*').map(e => e.m);
const geschlossen = (bereiche: Bereich[]) => bereiche.flatMap(m => m.versionStartIncluding && m.versionEndExcluding ? [{ von: m.versionStartIncluding, bis: m.versionEndExcluding }] : []);
const zweigVon = (v: string, stellen: number) => v.replace(/^v/i, '').split(/[.\-+]/).slice(0, stellen).join('.');

/**
 * Zählweise der Zweige beim Produkt: zweistellig, sobald eine Meldung zur Hauptversion der laufenden Version zwei Zweige nennt
 * (MariaDB 11.4 und 11.8), sonst ist die Hauptversion der Zweig (PostgreSQL 17). Maßgeblich ist die ganze Produktliste.
 */
function zweigStellen(meldungen: Bereich[][], version: string): 1 | 2 {
  const haupt = zweigVon(version, 1);
  return meldungen.some(m => new Set(geschlossen(m).filter(x => zweigVon(x.von, 1) === haupt).map(x => zweigVon(x.von, 2))).size > 1) ? 2 : 1;
}
const nenntZweig = (bereiche: Bereich[], version: string, stellen: number) => geschlossen(bereiche).some(x => [x.von, x.bis].some(g => zweigVon(g, stellen) === zweigVon(version, stellen)));

/** wie zweigStellen, aber auch für Bereiche mit „bis einschließlich“ (MySQL 8.0 und 8.4) */
const zweigStellenOffen = (angaben: Array<ReturnType<typeof eigeneAngaben>>, version: string): 1 | 2 => zweigStellen(angaben.map(a => a.filter(e => e.m.vulnerable !== false && e.v === '*').map(e => ({ versionStartIncluding: e.m.versionStartIncluding, versionEndExcluding: e.m.versionEndExcluding ?? e.m.versionEndIncluding }))), version);

/** So lange nach der letzten Nennung gilt ein Zweig noch als gepflegt */
const ZWEIG_FRIST_MS = 180 * 86_400_000;

/** Ab so vielen neueren Meldungen, die nur noch neuere Zweige nennen, und so lange nach der letzten Nennung gilt ein Zweig als nicht mehr bewertet */
const VERSTUMMT_AB = 3; const VERSTUMMT_MS = 80 * 86_400_000;

/**
 * v2044 — Realfall 26.12. MySQL 8.0.46: Oracle bewertet 8.0 seit April nicht mehr, neue Meldungen nennen nur 8.4 und neuer. „Keine
 * Lücken“ wäre falsche Sicherheit, „betroffen“ eine Behauptung ohne Beleg — daher ein Hinweis bei der Komponente.
 */
function verstummterZweig(meldungen: Array<{ zeit: number; angaben: ReturnType<typeof eigeneAngaben> }>, version: string, stellen: number): string | undefined {
  const zweig = zweigVon(version, stellen);
  const grenzen = (a: ReturnType<typeof eigeneAngaben>) => a.filter(e => e.m.vulnerable !== false && e.v !== '-').map(e => e.v !== '*' ? [e.v] : [e.m.versionStartIncluding ?? e.m.versionStartExcluding, e.m.versionEndIncluding ?? e.m.versionEndExcluding].filter((x): x is string => !!x));
  const mitZeit = meldungen.filter(m => Number.isFinite(m.zeit)).map(m => ({ zeit: m.zeit, g: grenzen(m.angaben) }));
  const zuletzt = Math.max(...mitZeit.filter(m => m.g.flat().some(x => zweigVon(x, stellen) === zweig)).map(m => m.zeit), -Infinity);
  if (!Number.isFinite(zuletzt)) return undefined;
  // nur Meldungen, deren Angaben sämtlich mit einem neueren Zweig beginnen
  const neuer = mitZeit.filter(m => m.zeit > zuletzt + VERSTUMMT_MS && m.g.length && m.g.every(g => g.length && zweigVon(g[0]!, stellen) !== zweig && (vergleiche(g[0]!, version) ?? 0) > 0));
  return neuer.length >= VERSTUMMT_AB ? `Zweig ${zweig} wird seit ${new Date(zuletzt).toISOString().slice(0, 10)} nicht mehr bewertet: ${neuer.length} neuere Lücken nennen nur neuere Versionen, ob ${version} betroffen ist, bleibt offen — auf einen gepflegten Zweig umsteigen` : undefined;
}

/** NVD über die CPE (vendor:product, bei Geräten mit Teil: o:mikrotik:routeros) und die laufende Version. Mehrere Kennungen (umbenanntes Produkt) werden gemeinsam ausgewertet. */
export async function nvdCpe(abruf: Abruf, kennungen: string | string[], version: string, apiKey?: string, opt: { warten?: () => Promise<void>; hinweise?: string[]; ohneAusgabe?: string } = {}): Promise<Advisory[]> {
  const cpes: string[] = []; const liste = new Map<string, NvdEintrag>();
  for (const kennung of [kennungen].flat()) {
    await opt.warten?.();
    const { cpe, eintraege } = await nvdListe(abruf, kennung, apiKey);
    cpes.push(cpe); for (const e of eintraege) liste.set(e.cve.id, e);
  }
  const eintraege = opt.ohneAusgabe ? ohneFremdeAusgabe([...liste.values()], cpes, opt.ohneAusgabe) : [...liste.values()];
  return nvdAuswerten(eintraege, cpes, version, opt.hinweise);
}

/**
 * v2059 — Angaben zu einer anderen Ausgabe des Produkts (Feld sw_edition, z. B. „enterprise“) weglassen. Nennt eine Meldung das Produkt
 * nur in dieser Ausgabe, entfällt sie ganz; ohne Angaben zum Produkt bleibt sie stehen (gleiche Vorsicht wie nvdLage).
 */
function ohneFremdeAusgabe(eintraege: NvdEintrag[], cpe: string[], ausgabe: string): NvdEintrag[] {
  const fremd = (criteria: string) => { const f = criteria.toLowerCase().split(/(?<!\\):/); return cpe.includes(`${f[3]}:${f[4]}`) && f[9] === ausgabe; };
  return eintraege.flatMap(e => {
    const configurations = (e.cve.configurations ?? []).map(k => ({ ...k, nodes: (k.nodes ?? []).map(n => ({ ...n, cpeMatch: (n.cpeMatch ?? []).filter(m => !fremd(m.criteria)) })) }));
    if (eigeneAngaben(e.cve.configurations, cpe).length && !eigeneAngaben(configurations, cpe).length) return [];
    return [{ ...e, cve: { ...e.cve, configurations } }];
  });
}

interface NvdEintrag { cve: { id: string; published?: string; configurations?: NvdKonfiguration[]; descriptions?: Array<{ lang: string; value: string }>; metrics?: Record<string, Array<{ cvssData: { baseScore: number; vectorString: string } }>> } }

async function nvdListe(abruf: Abruf, kennung: string, apiKey?: string): Promise<{ cpe: string; eintraege: NvdEintrag[] }> {
  const teile = kennung.split(':'); const teil = teile.length === 3 ? teile[0]! : 'a'; const cpe = teile.slice(-2).join(':');
  const r = await abruf(`https://services.nvd.nist.gov/rest/json/cves/2.0?virtualMatchString=${encodeURIComponent(`cpe:2.3:${teil}:${cpe}`)}&resultsPerPage=2000`, { headers: apiKey ? { apiKey } : {} });
  if (!r.ok) throw new Error(`NVD ${cpe}: HTTP ${r.status}`);
  const j = await r.json() as { totalResults?: number; vulnerabilities?: NvdEintrag[] };
  // nie eine abgeschnittene Liste als vollständig werten (größtes Produkt am 26.12.: 431 Einträge)
  if ((j.totalResults ?? 0) > (j.vulnerabilities ?? []).length) throw new Error(`NVD ${cpe}: Liste unvollständig (${(j.vulnerabilities ?? []).length} von ${j.totalResults})`);
  return { cpe, eintraege: j.vulnerabilities ?? [] };
}

function nvdAuswerten(eintraege: NvdEintrag[], cpe: string[], version: string, hinweise?: string[]): Advisory[] {
  const zeit = (p: string | undefined) => Date.parse(p ? (/[zZ]|[+-]\d\d:\d\d$/.test(p) ? p : `${p}Z`) : '');
  const meldungen = eintraege.map(({ cve }) => { const angaben = eigeneAngaben(cve.configurations, cpe); return { zeit: zeit(cve.published), angaben, bereiche: bereicheVon(angaben) }; });
  const stellen = zweigStellen(meldungen.map(m => m.bereiche), version);
  const zuletzt = Math.max(...meldungen.filter(m => Number.isFinite(m.zeit) && nenntZweig(m.bereiche, version, stellen)).map(m => m.zeit), -Infinity);
  const still = verstummterZweig(meldungen, version, Math.max(stellen, zweigStellenOffen(meldungen.map(m => m.angaben), version))); if (still) hinweise?.push(still);
  return eintraege.flatMap(({ cve }) => {
    const t = zeit(cve.published);
    const lage = nvdLage(cve.configurations, cpe, version, { stellen, gepflegt: Number.isFinite(t) && zuletzt >= t - ZWEIG_FRIST_MS });
    if (!lage.betroffen) return [];
    const m = cve.metrics ?? {};
    const s = (m.cvssMetricV31 ?? m.cvssMetricV30 ?? m.cvssMetricV40 ?? [])[0]?.cvssData;
    return [{ id: cve.id, aliase: [cve.id], titel: (cve.descriptions?.find(d => d.lang === 'en')?.value ?? '').slice(0, 300), ...(lage.behoben ? { behoben: lage.behoben } : {}), ...(s ? { cvss: s.baseScore, vektor: s.vectorString } : {}),
      schwere: schwereAusScore(s?.baseScore), link: `https://nvd.nist.gov/vuln/detail/${cve.id}`, quellen: ['nvd'] }];
  });
}

/** OSV: Advisories zu Paket und Version eines Ökosystems (crates.io, PyPI, npm, Go, Maven, Debian:12, Ubuntu:24.04:LTS …) */
export async function osv(abruf: Abruf, oekosystem: string, paket: string, version: string): Promise<Advisory[]> {
  const r = await abruf('https://api.osv.dev/v1/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ package: { ecosystem: oekosystem, name: paket }, version }) });
  if (!r.ok) throw new Error(`OSV ${oekosystem}/${paket}: HTTP ${r.status}`);
  const j = await r.json() as { vulns?: Array<{ id: string; aliases?: string[]; summary?: string; details?: string; severity?: Array<{ type: string; score: string }>; database_specific?: { severity?: string }; affected?: Array<{ ranges?: Array<{ events?: Array<{ fixed?: string }> }> }> }> };
  return (j.vulns ?? []).map(x => {
    const cve = [x.id, ...(x.aliases ?? [])].find(a => a.startsWith('CVE-'));
    const fixe = (x.affected ?? []).flatMap(a => a.ranges ?? []).flatMap(rg => rg.events ?? []).flatMap(e => e.fixed ? [e.fixed] : []);
    // v2043 — mehrere Zweige: die nächsthöhere behobene Version (Realfall ws 8.21.0 → „5.2.8“); Debian/Ubuntu-Versionen sind so nicht vergleichbar
    const fix = /^(Debian|Ubuntu)/.test(oekosystem) ? fixe[0] : fixe.filter(f => (vergleiche(f, version) ?? 1) > 0).sort((a, b) => vergleiche(a, b) ?? 0)[0];
    const vektor = x.severity?.find(s => s.type === 'CVSS_V3')?.score ?? x.severity?.find(s => s.type === 'CVSS_V4')?.score;
    const cvss = cvss3Wert(vektor); const text = schwereAusText(x.database_specific?.severity);
    return { id: cve ?? x.id, aliase: [...new Set([x.id, ...(x.aliases ?? [])])], titel: (x.summary ?? x.details ?? '').slice(0, 300), ...(cvss !== undefined ? { cvss } : {}), ...(vektor ? { vektor } : {}),
      schwere: text === 'unbekannt' ? schwereAusScore(cvss) : text, ...(fix ? { behoben: fix } : {}), link: `https://osv.dev/vulnerability/${x.id}`, quellen: ['osv'] };
  });
}

interface OsvLinux { id: string; aliases?: string[]; upstream?: string[]; summary?: string; details?: string; severity?: Array<{ type: string; score: string }>; affected?: Array<{ package?: { ecosystem?: string; name?: string }; ranges?: Array<{ events?: Array<{ fixed?: string }> }> }> }

/**
 * v2046 — OSV für Debian/Ubuntu, nur über das QUELLPAKET (quellpakete.ts). Die Einträge heißen dort DEBIAN-CVE-…/UBUNTU-CVE-…, die
 * CVE-Nummer steht in der Kennung statt in aliases — ohne sie griffen weder KEV noch EPSS. Geliefert wird nur, was in genau dieser
 * Ausgabe behoben ist (bei `bis`: spätestens mit dieser Version); für alles andere gibt es am Host nichts einzuspielen.
 */
export async function osvLinux(abruf: Abruf, oekosystem: string, quellpaket: string, version: string, bis?: string): Promise<Advisory[]> {
  const eintraege: OsvLinux[] = []; let token: string | undefined;
  for (let seite = 0; seite < 30; seite++) {
    const r = await abruf('https://api.osv.dev/v1/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ package: { ecosystem: oekosystem, name: quellpaket }, version, ...(token ? { page_token: token } : {}) }) });
    if (!r.ok) throw new Error(`OSV ${oekosystem}/${quellpaket}: HTTP ${r.status}`);
    const j = await r.json() as { vulns?: OsvLinux[]; next_page_token?: string };
    eintraege.push(...(j.vulns ?? [])); token = j.next_page_token; if (!token) break;
  }
  if (token) throw new Error(`OSV ${oekosystem}/${quellpaket}: Antwort unvollständig`);
  const aus: Advisory[] = [];
  for (const x of eintraege) {
    const fixe = (x.affected ?? []).filter(a => !a.package || (a.package.ecosystem === oekosystem && a.package.name === quellpaket)).flatMap(a => a.ranges ?? []).flatMap(g => g.events ?? [])
      .flatMap(e => (e.fixed && vergleicheDeb(e.fixed, version) > 0 ? [e.fixed] : [])).sort(vergleicheDeb);
    const fix = fixe[0]; if (!fix || (bis && vergleicheDeb(fix, bis) > 0)) continue;
    const cves = [...new Set([x.id, ...(x.aliases ?? []), ...(x.upstream ?? [])].flatMap(i => /CVE-\d{4}-\d+$/.exec(i)?.[0] ?? []))];
    const vektor = x.severity?.find(s => s.type === 'CVSS_V3')?.score ?? x.severity?.find(s => s.type === 'CVSS_V4')?.score; const cvss = cvss3Wert(vektor);
    aus.push({ id: /CVE-\d{4}-\d+$/.exec(x.id)?.[0] ?? (cves.length === 1 ? cves[0]! : x.id), aliase: [...new Set([x.id, ...cves])], titel: (x.summary ?? x.details ?? '').slice(0, 300), ...(cvss !== undefined ? { cvss } : {}), ...(vektor ? { vektor } : {}),
      schwere: cvss !== undefined ? schwereAusScore(cvss) : schwereAusText(x.severity?.find(s => s.type === 'Ubuntu')?.score), behoben: fix, link: `https://osv.dev/vulnerability/${x.id}`, quellen: ['osv'] });
  }
  // Sammelmeldungen (DSA, DLA, USN) nur, wo sie eine CVE nennen, die nicht schon einzeln dasteht
  const einzeln = new Set(aus.filter(a => a.id.startsWith('CVE-')).map(a => a.id));
  return zusammenfuehren([aus.filter(a => a.id.startsWith('CVE-')), aus.filter(a => !a.id.startsWith('CVE-') && !(a.aliase.length > 1 && a.aliase.slice(1).every(c => einzeln.has(c))))]);
}

const HINTER_ALLEM = '999999';
/**
 * v2046 — Kernel über die reinen Kennungen (Sammelabfrage): die Volltexte sind hunderte MB groß (jede Lücke mit allen Kernel-Varianten,
 * gemessen 26.12.: 50 MB je Seite), die Kennungen unter 1 MB. Was die installierte Version hat und die neue nicht mehr, behebt das
 * Update; ohne `bis` zählt alles, wofür es überhaupt einen Fix gibt. CVSS fehlt hier — die Stufe kommt aus KEV und EPSS.
 */
export async function osvKernel(abruf: Abruf, oekosystem: string, version: string, bis: string | undefined, speicher: Map<string, Promise<Set<string>>>): Promise<Advisory[]> {
  const ids = (v: string): Promise<Set<string>> => {
    const key = `${oekosystem}|${v}`;
    if (!speicher.has(key)) speicher.set(key, (async () => {
      const aus = new Set<string>(); let token: string | undefined;
      for (let seite = 0; seite < 60; seite++) {
        const r = await abruf('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries: [{ package: { ecosystem: oekosystem, name: 'linux' }, version: v, ...(token ? { page_token: token } : {}) }] }) });
        if (!r.ok) throw new Error(`OSV ${oekosystem}/linux: HTTP ${r.status}`);
        const l = (await r.json() as { results?: Array<{ vulns?: Array<{ id: string }>; next_page_token?: string } | null> }).results;
        if (!Array.isArray(l) || l.length !== 1) throw new Error(`OSV ${oekosystem}/linux: Antwort unvollständig`);
        for (const x of l[0]?.vulns ?? []) aus.add(x.id);
        token = l[0]?.next_page_token; if (!token) return aus;
      }
      throw new Error(`OSV ${oekosystem}/linux: Antwort unvollständig`);
    })());
    return speicher.get(key)!;
  };
  const alt = await ids(version); const neu = await ids(bis ?? HINTER_ALLEM);
  return [...alt].filter(i => !neu.has(i)).flatMap(i => {
    const cve = /CVE-\d{4}-\d+$/.exec(i)?.[0]; if (!cve) return []; // USN/DSA nennen dieselben CVE noch einmal
    return [{ id: cve, aliase: [i, cve], titel: 'Linux-Kernel', schwere: 'unbekannt' as Schwere, behoben: bis ?? 'neuerer Kernel', link: `https://osv.dev/vulnerability/${i}`, quellen: ['osv'] }];
  });
}

/** Zusammenführen über CVE/GHSA-Kennung: höchster Score, Vektor, Titel und behobene Version aus der ersten Quelle, die sie hat */
export function zusammenfuehren(listen: Advisory[][]): Advisory[] {
  const aus: Advisory[] = [];
  for (const a of listen.flat()) {
    const schl = new Set([a.id, ...a.aliase]);
    const da = aus.find(x => x.id === a.id || x.aliase.some(y => schl.has(y)));
    if (!da) { aus.push({ ...a, aliase: [...schl] }); continue; }
    if (a.id.startsWith('CVE-') && !da.id.startsWith('CVE-')) da.id = a.id;
    da.aliase = [...new Set([...da.aliase, ...schl])];
    if (typeof a.cvss === 'number' && (da.cvss === undefined || a.cvss > da.cvss)) { da.cvss = a.cvss; if (a.vektor) da.vektor = a.vektor; }
    if (rang(a.schwere) > rang(da.schwere)) da.schwere = a.schwere;
    if (!da.behoben && a.behoben) da.behoben = a.behoben;
    if (!da.titel && a.titel) da.titel = a.titel;
    da.quellen = [...new Set([...da.quellen, ...a.quellen])];
  }
  return aus;
}

export interface EpssWert { wert: number; /** Anteil aller CVEs mit niedrigerer Wahrscheinlichkeit, 0..1 */ perzentil?: number }

/** EPSS je CVE (Wahrscheinlichkeit 0..1, dazu das Perzentil), Abruf in Blöcken zu 100 */
export async function epss(abruf: Abruf, cves: string[]): Promise<Map<string, EpssWert>> {
  const m = new Map<string, EpssWert>();
  const liste = [...new Set(cves.filter(c => /^CVE-\d{4}-\d+$/.test(c)))];
  for (let i = 0; i < liste.length; i += 100) {
    const r = await abruf(`https://api.first.org/data/v1/epss?cve=${liste.slice(i, i + 100).join(',')}`);
    if (!r.ok) throw new Error(`EPSS: HTTP ${r.status}`);
    const j = await r.json() as { data?: Array<{ cve: string; epss: string; percentile?: string }> };
    for (const d of j.data ?? []) {
      const wert = Number(d.epss); if (!Number.isFinite(wert)) continue;
      const p = d.percentile === undefined ? NaN : Number(d.percentile);
      m.set(d.cve, { wert, ...(Number.isFinite(p) && p >= 0 && p <= 1 ? { perzentil: p } : {}) });
    }
  }
  return m;
}

/** CISA KEV: nachweislich ausgenutzte CVEs mit Aufnahmedatum */
export async function kev(abruf: Abruf): Promise<Map<string, string>> {
  const r = await abruf('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json');
  if (!r.ok) throw new Error(`KEV: HTTP ${r.status}`);
  const j = await r.json() as { vulnerabilities?: Array<{ cveID: string; dateAdded: string }> };
  return new Map((j.vulnerabilities ?? []).map(v => [v.cveID, v.dateAdded]));
}
