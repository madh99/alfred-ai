/**
 * v1997 — Owner 03.12. (Realfall LiveKit ff1e67b1, Home Assistant 76a5a1f9): die Planungsrunde liest im Käfig ohne Internet und schob
 * „Release Notes prüfen“ als Owner-Schritt in den Change. Alfred holt sie jetzt selbst — ohne Modell, vor der Planungsrunde — aus den
 * GitHub-Releases des Quell-Repositorys und legt die wichtigen Zeilen (Breaking Changes, Migrationen, Entferntes) in den Datenblock.
 */
import type { Abruf } from './quellen.js';
import { ANWENDUNGEN, imageRepo } from './zuordnung.js';

/** Versionsnummer eines Tags als Zahlenliste („v1.13.11“, „2026.12.0“, „release-1.2“); undefined ohne Zahl am Anfang */
export function versionsTeile(tag: string): number[] | undefined {
  const m = /^(?:[a-z-]*?)v?(\d+(?:\.\d+)*)/i.exec(tag.trim());
  return m ? m[1]!.split('.').map(Number) : undefined;
}

/** −1 / 0 / 1 wie üblich; fehlende Stellen zählen als 0 */
export function vergleiche(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

/** GitHub-Repository „owner/repo“: Zuordnungstabelle, sonst OCI-Label org.opencontainers.image.source (nur github.com) */
export function quellRepo(image?: string, sourceLabel?: string): string | undefined {
  const z = image ? ANWENDUNGEN[imageRepo(image)]?.github : undefined;
  if (z) return z;
  const m = sourceLabel ? /^(?:git\+)?https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(sourceLabel.trim()) : null;
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/** OCI-Label org.opencontainers.image.source aus Trivy-JSON (Metadata.ImageConfig.config.Labels) */
export function imageQuelle(json: string | Record<string, unknown>): string | undefined {
  try {
    const j = (typeof json === 'string' ? JSON.parse(json) : json) as { Metadata?: { ImageConfig?: { config?: { Labels?: Record<string, string> | null } } } };
    const v = j.Metadata?.ImageConfig?.config?.Labels?.['org.opencontainers.image.source'];
    return typeof v === 'string' && v.length <= 300 ? v : undefined;
  } catch { return undefined; }
}

/** Zeilen, die für ein Update zählen; Überschriften „Breaking …“ öffnen einen Abschnitt, dessen Punkte alle zählen */
const WICHTIG = /breaking|attention|important|warning|migrat|deprecat|removed|remove |incompatib|no longer|upgrade note|requires|must |manual|downgrade|schema|backward/i;
const UEBERSCHRIFT = /^\s*#{1,6}\s+|^\s*\*\*[^*]+\*\*\s*$/;

/** Auszug aus einem Release-Text: wichtige Zeilen, Markdown-Links gekürzt, höchstens max Zeichen */
export function auszug(body: string, max = 700): string {
  const aus: string[] = []; let abschnitt = false;
  for (const roh of body.split(/\r?\n/)) {
    const z = roh.replace(/\[([^\]]{0,200})\]\([^)]{0,500}\)/g, '$1').replace(/<[^>]{0,200}>/g, '').replace(/\s+/g, ' ').trim();
    if (!z) continue;
    if (UEBERSCHRIFT.test(roh)) { abschnitt = /breaking|migrat|upgrade|deprecat|removed|important|action required/i.test(z); if (abschnitt) aus.push(z.replace(/^#+\s*|\*\*/g, '')); continue; }
    if (abschnitt || WICHTIG.test(z)) aus.push(z.replace(/^[-*]\s*/, '• '));
    if (aus.join(' ').length > max) break;
  }
  const t = aus.join(' ');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Abruf mit optionalem Text (Release-Seiten sind HTML) */
export type RnAbruf = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text?(): Promise<string> }>;

/**
 * Projekte, die Breaking Changes nicht im GitHub-Release, sondern auf einer eigenen Release-Seite führen (Realfall Home Assistant 2026.12.0:
 * der Release-Text verlinkt nur den Blog). Nur diese Hosts werden abgerufen (kein beliebiger Link aus fremdem Text — SSRF).
 */
export const RELEASE_SEITEN: ReadonlySet<string> = new Set(['www.home-assistant.io']);

const textAusHtml = (h: string) => h.replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]{0,2000}>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&#8217;/g, "’").replace(/\s+/g, ' ').trim();

/**
 * Abschnitt „Backward-incompatible changes“ / „Breaking changes“ (h2 bis zum nächsten h2) einer Release-Seite: je Eintrag (details/summary)
 * Titel und erster Satz; ohne details-Blöcke der Abschnittstext. undefined, wenn die Seite keinen solchen Abschnitt hat.
 */
export function seitenAbschnitt(html: string, max = 4500): string | undefined {
  const m = /<h2[^>]*>(?:(?!<\/h2>)[\s\S]){0,300}?(incompatib|breaking)[\s\S]*?<\/h2>([\s\S]*?)(?=<h2[\s>]|$)/i.exec(html);
  if (!m) return undefined;
  const teil = m[2]!;
  const eintraege = [...teil.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi)]
    .map(e => { const titel = textAusHtml(e[1]!); const text = textAusHtml(e[2]!).replace(/\(\s*@[\w-]+\s*-\s*#\d+\s*\)[\s\S]*$/, '').trim(); const satz = /^.{20,280}?[.!?](?=\s|$)/.exec(text)?.[0] ?? text.slice(0, 280); return { titel, satz }; });
  // alle Titel zuerst (betroffene Integrationen/Komponenten), damit eine Kürzung keine verschluckt; danach je ein Satz
  const t = eintraege.length ? `${eintraege.length} Einträge (${eintraege.map(e => e.titel).join(', ')}) — ${eintraege.map(e => `${e.titel}: ${e.satz}`).join(' • ')}` : textAusHtml(teil);
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Links auf erlaubte Release-Seiten im Release-Text (höchstens zwei) */
export function seitenLinks(body: string): string[] {
  const urls = [...body.matchAll(/\((https:\/\/[^\s)]{1,300})\)/g)].map(x => x[1]!).filter(u => { try { const x = new URL(u); return x.protocol === 'https:' && RELEASE_SEITEN.has(x.hostname) && !/changelog/i.test(x.pathname); } catch { return false; } });
  return [...new Set(urls)].slice(0, 2);
}

export interface ReleaseNotes { repo: string; releases: Array<{ tag: string; datum?: string; auszug: string; link: string }>; fehlt?: string; ohneHinweis?: number }

/**
 * Releases des Repositorys zwischen laufender (ausschließlich) und Ziel-Version (einschließlich), älteste zuerst. Ohne laufende Version
 * nur das Ziel-Release. Vorabversionen und Entwürfe zählen nicht. Höchstens zwei Seiten (200 Releases), ein Fehler wird benannt.
 */
export async function holeReleaseNotes(abruf: Abruf | RnAbruf, repo: string, ist: string | undefined, ziel: string, token?: string): Promise<ReleaseNotes> {
  const z = versionsTeile(ziel); const i = ist ? versionsTeile(ist) : undefined;
  if (!z) return { repo, releases: [], fehlt: `Zielversion „${ziel.slice(0, 40)}“ nicht lesbar` };
  const alle: Array<{ tag_name?: string; name?: string; body?: string; published_at?: string; html_url?: string; prerelease?: boolean; draft?: boolean }> = [];
  for (let seite = 1; seite <= 2; seite++) {
    const r = await abruf(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${seite}`, { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
    if (!r.ok) return { repo, releases: [], fehlt: `GitHub-Releases von ${repo} nicht abrufbar (HTTP ${r.status})` };
    const liste = await r.json() as typeof alle;
    if (!Array.isArray(liste)) return { repo, releases: [], fehlt: `GitHub-Releases von ${repo}: unerwartete Antwort` };
    alle.push(...liste);
    // genug, sobald die Seite bis unter die laufende Version reicht
    const tiefste = liste.map(x => versionsTeile(x.tag_name ?? '')).filter((v): v is number[] => !!v).sort(vergleiche)[0];
    if (liste.length < 100 || !i || (tiefste && vergleiche(tiefste, i) <= 0)) break;
  }
  const passend = alle.filter(x => !x.draft && !x.prerelease).map(x => ({ x, v: versionsTeile(x.tag_name ?? '') }))
    .filter((e): e is { x: typeof alle[number]; v: number[] } => !!e.v && vergleiche(e.v, z) <= 0 && (i ? vergleiche(e.v, i) > 0 : vergleiche(e.v, z) === 0))
    .sort((a, b) => vergleiche(a.v, b.v));
  if (!passend.length) return { repo, releases: [], fehlt: `keine Releases zwischen ${ist ?? '?'} und ${ziel} in ${repo} gefunden` };
  const releases = passend.map(({ x }) => ({ tag: x.tag_name!, ...(x.published_at ? { datum: x.published_at.slice(0, 10) } : {}), auszug: auszug(x.body ?? ''), link: x.html_url ?? `https://github.com/${repo}/releases/tag/${x.tag_name}` }));
  // verlinkte Release-Seite (nur erlaubte Hosts): Abschnitt zu inkompatiblen Änderungen anhängen; höchstens drei Seiten je Aufruf
  let seiten = 0;
  for (const [n, { x }] of passend.entries()) {
    for (const url of seitenLinks(x.body ?? '')) {
      if (seiten >= 3) break;
      seiten++;
      try {
        const a = await (abruf as RnAbruf)(url, { headers: { Accept: 'text/html' } });
        const html = a.ok && a.text ? await a.text() : undefined;
        const abschnitt = html ? seitenAbschnitt(html) : undefined;
        releases[n]!.auszug = [releases[n]!.auszug, abschnitt ? `Release-Seite ${url} — inkompatible Änderungen: ${abschnitt}` : `Release-Seite ${url}: ${html ? 'kein Abschnitt zu inkompatiblen Änderungen' : `nicht abrufbar (HTTP ${a.status})`}`].filter(Boolean).join(' ');
      } catch (err) { releases[n]!.auszug = [releases[n]!.auszug, `Release-Seite ${url}: nicht abrufbar (${(err as Error).message.slice(0, 80)})`].filter(Boolean).join(' '); }
    }
  }
  return { repo, releases: releases.filter(r => r.auszug).slice(-12), ohneHinweis: releases.filter(r => !r.auszug).length };
}

/** Datenblock-Zeile: je Release Tag, Datum und Auszug; ohne Treffer ausdrücklich „keine Hinweise“, bei Fehler der Grund */
export function releaseNotesZeile(r: ReleaseNotes): string {
  if (r.fehlt) return `Release Notes (vom Server geholt): nicht verfügbar — ${r.fehlt}`;
  const kopf = `Release Notes ${r.repo} (vom Server geholt, ohne Modell; nur Zeilen zu Breaking Changes, Migration, Entferntem)`;
  if (!r.releases.length) return `${kopf}: in ${r.ohneHinweis ?? 0} Release(s) keine solchen Hinweise`;
  return `${kopf}: ${r.releases.map(x => `[${x.tag}${x.datum ? `, ${x.datum}` : ''}] ${x.auszug}`).join(' ¶ ')}${r.ohneHinweis ? ` ¶ (${r.ohneHinweis} weitere Release(s) ohne solche Hinweise)` : ''}`;
}
