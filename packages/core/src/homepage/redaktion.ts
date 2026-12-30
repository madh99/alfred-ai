/**
 * v2063 — Anbindung an die Redaktion einer Homepage (Alpbyte). Alfred liest die veröffentlichten Projekte und reicht Textvorschläge
 * mit Repo und Commit ein; übernehmen und veröffentlichen kann nur ein Mensch in der Redaktion. Schnittstelle: docs/spezifikation.md
 * im Alpbyte-Projekt, Abschnitt „Alfred-Schnittstelle“. Owner 30.12.: abschaltbar, einstellbar, bei einem Umzug änderbar.
 */
import { lookup as dnsLookup } from 'node:dns';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import type { LookupFunction } from 'node:net';
import path from 'node:path';

export interface RedaktionEinstellungen {
  aktiv: boolean;
  /** Adresse der Redaktion, z. B. https://redaktion.beispiel.at:3443 */
  adresse: string;
  /** Tresor-Eintrag mit dem Zugangsschlüssel */
  tokenName: string;
  /** Projektkennung der Homepage → GitLab-Pfad, mit @zweig, wenn nicht der Hauptzweig gelesen werden soll (v2064) */
  projekte: Record<string, string>;
}
export const STANDARD: RedaktionEinstellungen = { aktiv: false, adresse: '', tokenName: 'homepage-redaktion', projekte: {} };

export const TEXTFELDER = ['titel', 'kategorie', 'kurztext', 'beschreibung', 'einstieg'] as const;
const STATUSARTEN = ['aktiv', 'test', 'rueckblick'];
const KENNUNG = /^[a-z0-9][a-z0-9-]{0,60}$/;
const ZWEIG = /^[A-Za-z0-9][\w./-]{0,99}$/;
const REPO = /^[A-Za-z0-9_][\w.-]*(\/[A-Za-z0-9_][\w.-]*)+$/;
/** Nur eigene Einträge: Sonst ließe sich jedes andere Geheimnis aus dem Tresor an die eingestellte Adresse senden */
const TOKENNAME = /^homepage-redaktion(-[a-z0-9-]{1,40})?$/;

/** „gruppe/projekt“ oder „gruppe/projekt@zweig“ */
export function teileRepo(wert: string): { repo: string; zweig?: string } | undefined {
  const i = wert.indexOf('@');
  const repo = i < 0 ? wert : wert.slice(0, i), zweig = i < 0 ? undefined : wert.slice(i + 1);
  if (!REPO.test(repo) || (zweig !== undefined && (!ZWEIG.test(zweig) || zweig.includes('..')))) return undefined;
  return { repo, ...(zweig ? { zweig } : {}) };
}

/** Nur das Heimnetz: Der Zugangsschlüssel darf nie an einen fremden Server gehen, auch nicht über eine falsch eingestellte Adresse. */
export function istHeimnetz(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m || m.slice(1).some(x => Number(x) > 255)) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export const loeseAuf = (host: string): Promise<string[]> => new Promise((ok, fehler) => dnsLookup(host, { all: true, family: 4 }, (e, l) => e ? fehler(e) : ok(l.map(x => x.address))));

/** Namensauflösung der Verbindung selbst: Zwischen Prüfung und Senden kann kein anderer Server untergeschoben werden. */
export const heimnetzAufloesung = (aufloesen: (host: string) => Promise<string[]> = loeseAuf): LookupFunction => (host, optionen, cb) => {
  aufloesen(host).then(ips => {
    if (!ips.length || !ips.every(istHeimnetz)) return cb(new Error(`${host} zeigt nicht ins Heimnetz — nichts gesendet`), '', 4);
    if (optionen.all) return cb(null, ips.map(address => ({ address, family: 4 })));
    return cb(null, ips[0], 4);
  }, (e: Error) => cb(e, '', 4));
};

const HOECHSTENS = 5_000_000;
/** HTTPS-Abruf nur ins Heimnetz; Weiterleitungen werden nicht verfolgt */
export function heimnetzAbruf(url: string, init: { method: string; headers: Record<string, string>; body?: string }, aufloesung: LookupFunction = heimnetzAufloesung()): Promise<{ status: number; text: string }> {
  return new Promise((ok, fehler) => {
    const r = request(url, { method: init.method, headers: { ...init.headers, ...(init.body === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(init.body)) }) }, lookup: aufloesung, agent: false, signal: AbortSignal.timeout(20_000) }, (a) => {
      const teile: Buffer[] = []; let groesse = 0;
      a.on('data', (t: Buffer) => { groesse += t.length; if (groesse > HOECHSTENS) { a.destroy(new Error('Antwort zu groß')); return; } teile.push(t); });
      a.on('error', fehler);
      a.on('end', () => ok({ status: a.statusCode ?? 0, text: Buffer.concat(teile).toString('utf8') }));
    });
    r.on('error', fehler);
    r.end(init.body);
  });
}

/** Bereinigte Adresse (nur Schema, Name, Port) oder ein Fehlertext */
export function pruefeAdresse(roh: string): { adresse: string; host: string } | { fehler: string } {
  let u: URL;
  try { u = new URL(roh.trim()); } catch { return { fehler: 'adresse: vollständig angeben, z. B. https://redaktion.beispiel.at:3443' }; }
  if (u.protocol !== 'https:') return { fehler: 'adresse: nur https' };
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return { fehler: 'adresse: nur Name und Port, ohne Pfad oder Zugangsdaten' };
  return { adresse: u.origin, host: u.hostname };
}

/** Übernimmt nur genannte Angaben; ein leerer Wert bei projekte entfernt die Zuordnung. */
export function aendere(alt: RedaktionEinstellungen, e: Record<string, unknown>): { neu: RedaktionEinstellungen } | { fehler: string } {
  const neu: RedaktionEinstellungen = { ...alt, projekte: { ...alt.projekte } };
  if (e.aktiv !== undefined) { if (typeof e.aktiv !== 'boolean') return { fehler: 'aktiv: true oder false' }; neu.aktiv = e.aktiv; }
  if (e.adresse !== undefined) { const a = pruefeAdresse(String(e.adresse)); if ('fehler' in a) return a; neu.adresse = a.adresse; }
  if (e.token_name !== undefined) { const t = String(e.token_name); if (!TOKENNAME.test(t)) return { fehler: 'token_name: nur homepage-redaktion oder homepage-redaktion-<name>' }; neu.tokenName = t; }
  if (e.projekte !== undefined) {
    if (typeof e.projekte !== 'object' || e.projekte === null || Array.isArray(e.projekte)) return { fehler: 'projekte: Zuordnung Kennung → GitLab-Pfad' };
    for (const [k, v] of Object.entries(e.projekte)) {
      if (!KENNUNG.test(k)) return { fehler: `projekte: „${k.slice(0, 40)}“ ist keine Projektkennung` };
      if (v === '' || v === null) { delete neu.projekte[k]; continue; }
      if (typeof v !== 'string' || !teileRepo(v)) return { fehler: `projekte: „${k}“ braucht einen Pfad wie gruppe/projekt oder gruppe/projekt@zweig` };
      neu.projekte[k] = v;
    }
  }
  if (neu.aktiv && !neu.adresse) return { fehler: 'Zum Einschalten fehlt die adresse der Redaktion' };
  return { neu };
}

/** Geprüfte Felder eines Vorschlags; nichts geht stillschweigend verloren. */
export function pruefeFelder(roh: unknown): { felder: Record<string, unknown> } | { fehler: string } {
  if (typeof roh !== 'object' || roh === null || Array.isArray(roh)) return { fehler: `felder: Objekt mit ${TEXTFELDER.join(', ')} oder status` };
  const felder: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(roh)) {
    if ((TEXTFELDER as readonly string[]).includes(k)) { if (typeof v !== 'string' || !v.trim()) return { fehler: `felder.${k}: Text` }; felder[k] = v; }
    else if (k === 'status') {
      if (v === null || (v as { art?: unknown }).art === 'keiner') { felder.status = null; continue; }
      const s = v as { text?: unknown; art?: unknown };
      if (typeof v !== 'object' || typeof s.text !== 'string' || !STATUSARTEN.includes(String(s.art))) return { fehler: `felder.status: { text, art } mit art ${STATUSARTEN.join('/')} oder art keiner` };
      felder.status = { text: s.text, art: s.art };
    } else return { fehler: `felder.${k.slice(0, 40)} gibt es nicht — möglich: ${TEXTFELDER.join(', ')}, status. Bild, Links, Reihenfolge und Sichtbarkeit ändert nur die Redaktion` };
  }
  return Object.keys(felder).length ? { felder } : { fehler: 'felder: mindestens ein Feld angeben' };
}

export const BEITRAGSFELDER = ['art', 'thema', 'titel', 'vorschau', 'datum', 'bild', 'abschnitte', 'knopf'] as const;
const SPRACHE = /^[a-z]{2}$/;

/** v2065 — News und Blog: Werte und Pflichtfelder prüft die Redaktion, hier nur Form und Unbekanntes. „keiner“ entfernt thema, bild oder knopf. */
export function pruefeBeitrag(roh: unknown): { felder: Record<string, unknown> } | { fehler: string } {
  if (typeof roh !== 'object' || roh === null || Array.isArray(roh)) return { fehler: `beitragsfelder: Objekt mit ${BEITRAGSFELDER.join(', ')}` };
  const felder: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(roh)) {
    if (!(BEITRAGSFELDER as readonly string[]).includes(k)) return { fehler: `beitragsfelder.${k.slice(0, 40)} gibt es nicht — möglich: ${BEITRAGSFELDER.join(', ')}. Zustand, Termin und Reihenfolge ändert nur die Redaktion` };
    if (k === 'abschnitte') {
      if (!Array.isArray(v) || !v.length || v.some(a => typeof a !== 'object' || a === null || Array.isArray(a))) return { fehler: 'beitragsfelder.abschnitte: Liste mit titel, text und schritte' };
      felder[k] = v;
    } else if (k === 'bild' || k === 'knopf') {
      const schluessel = k === 'bild' ? 'motiv' : 'ziel';
      const wert = (v as Record<string, unknown> | null)?.[schluessel];
      if (v !== null && (typeof v !== 'object' || typeof wert !== 'string' || !wert)) return { fehler: `beitragsfelder.${k}: ${schluessel} angeben` };
      felder[k] = v === null || wert === 'keiner' ? null : v;
    } else {
      if (typeof v !== 'string' || !v.trim()) return { fehler: `beitragsfelder.${k}: Text` };
      felder[k] = k === 'thema' && v === 'keiner' ? null : v;
    }
  }
  return Object.keys(felder).length ? { felder } : { fehler: 'beitragsfelder: mindestens ein Feld angeben' };
}

const spracheTeil = (s?: string): string | undefined => {
  if (s === undefined) return undefined;
  if (!SPRACHE.test(s)) throw new Error('sprache: zwei Kleinbuchstaben, z. B. en');
  return s;
};

export interface RedaktionDeps {
  datei: string;
  token: (name: string) => Promise<string>;
  tokenVorhanden: (name: string) => Promise<boolean>;
  aufloesen: (host: string) => Promise<string[]>;
  abruf: (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text: string }>;
  /** GET auf die GitLab-API v4; fehlt ohne GitLab */
  gitlab?: (pfad: string) => Promise<unknown>;
  protokoll?: (msg: string, daten: Record<string, unknown>) => void;
}

export class HomepageRedaktion {
  private schlange: Promise<unknown> = Promise.resolve();
  constructor(private readonly d: RedaktionDeps) {}

  async einstellungen(): Promise<RedaktionEinstellungen> {
    let roh: string;
    try { roh = await readFile(this.d.datei, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ...STANDARD, projekte: {} }; throw e; }
    return { ...STANDARD, ...(JSON.parse(roh) as Partial<RedaktionEinstellungen>) };
  }

  /** Nacheinander, damit zwei gleichzeitige Änderungen einander nicht überschreiben */
  stelleEin(e: Record<string, unknown>): Promise<RedaktionEinstellungen> {
    const lauf = this.schlange.then(async () => {
      const alt = await this.einstellungen();
      const r = aendere(alt, e); if ('fehler' in r) throw new Error(r.fehler);
      if (r.neu.adresse && r.neu.adresse !== alt.adresse) await this.pruefeZiel(r.neu.adresse);
      await mkdir(path.dirname(this.d.datei), { recursive: true });
      const teil = `${this.d.datei}.neu`;
      await writeFile(teil, `${JSON.stringify(r.neu, null, 2)}\n`, { mode: 0o600 }); await rename(teil, this.d.datei);
      this.d.protokoll?.('v2063 Homepage-Redaktion eingestellt', { aktiv: r.neu.aktiv, adresse: r.neu.adresse, tokenName: r.neu.tokenName, projekte: Object.keys(r.neu.projekte).length });
      return r.neu;
    });
    this.schlange = lauf.catch(() => undefined);
    return lauf;
  }

  private async pruefeZiel(adresse: string): Promise<void> {
    const { hostname } = new URL(adresse);
    const ips = /^[\d.]+$/.test(hostname) ? [hostname] : await this.d.aufloesen(hostname).catch(() => [] as string[]);
    if (!ips.length) throw new Error(`${hostname} lässt sich nicht auflösen — zuerst den lokalen DNS-Eintrag anlegen`);
    if (!ips.every(istHeimnetz)) throw new Error(`${hostname} zeigt nicht ins Heimnetz — der Zugangsschlüssel wird nur an Adressen im eigenen Netz gesendet`);
  }

  private async rufe(methode: 'GET' | 'POST', pfad: string, inhalt?: unknown): Promise<unknown> {
    const e = await this.einstellungen();
    if (!e.aktiv) throw new Error('Die Anbindung an die Homepage-Redaktion ist ausgeschaltet (einschalten: einstellen mit aktiv=true)');
    await this.pruefeZiel(e.adresse); // vor jedem Senden: Der Name kann inzwischen woandershin zeigen
    const token = (await this.d.token(e.tokenName)).trim();
    let r: { status: number; text: string };
    try {
      r = await this.d.abruf(`${e.adresse}${pfad}`, { method: methode, headers: { Authorization: `Bearer ${token}`, ...(inhalt === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(inhalt === undefined ? {} : { body: JSON.stringify(inhalt) }) });
    } catch (err) { throw new Error(`Redaktion unter ${e.adresse} nicht erreichbar: ${String((err as Error).message).split(token).join('***').slice(0, 160)}`); }
    let daten: unknown;
    try { daten = JSON.parse(r.text); } catch { /* keine JSON-Antwort: siehe Status */ }
    if (r.status === 200 || r.status === 201) { if (daten === undefined) throw new Error('Unerwartete Antwort der Redaktion (kein JSON)'); return daten; }
    const grund = (daten as { fehler?: unknown } | undefined)?.fehler;
    if (r.status === 401) throw new Error(`Zugangsschlüssel „${e.tokenName}“ gilt nicht (mehr) — in der Redaktion erneuern und im Tresor ablegen`);
    if (r.status === 403 || (r.status === 404 && grund === undefined)) throw new Error(`Der Proxy lässt diesen Server nicht zur Schnittstelle (HTTP ${r.status}) — Freigabe am Proxy und in der Firewall prüfen`);
    throw new Error(`Redaktion: HTTP ${r.status}${typeof grund === 'string' ? ` — ${grund.slice(0, 400)}` : ''}`);
  }

  async projekte(sprache?: string): Promise<{ fassung: number; projekte: Array<Record<string, unknown>> }> {
    const l = spracheTeil(sprache);
    const r = await this.rufe('GET', `/alfred/projekte${l ? `?sprache=${l}` : ''}`) as { fassung?: unknown; projekte?: unknown };
    if (!Array.isArray(r.projekte)) throw new Error('Unerwartete Antwort der Redaktion (projekte fehlt)');
    return { fassung: Number(r.fassung), projekte: r.projekte as Array<Record<string, unknown>> };
  }

  /** Veröffentlichte Beiträge und die erlaubten Werte (Arten, Themen, Bilder, Ziele) */
  async beitraege(sprache?: string): Promise<{ fassung: number; beitraege: Array<Record<string, unknown>>; erlaubt: Record<string, Array<Record<string, unknown>>> }> {
    const l = spracheTeil(sprache);
    const r = await this.rufe('GET', `/alfred/beitraege${l ? `?sprache=${l}` : ''}`) as { fassung?: unknown; beitraege?: unknown; erlaubt?: unknown };
    if (!Array.isArray(r.beitraege) || typeof r.erlaubt !== 'object' || r.erlaubt === null) throw new Error('Unerwartete Antwort der Redaktion (beitraege fehlt)');
    return { fassung: Number(r.fassung), beitraege: r.beitraege as Array<Record<string, unknown>>, erlaubt: r.erlaubt as Record<string, Array<Record<string, unknown>>> };
  }

  private async repoFuer(projekt: string, repo?: string): Promise<{ repo: string; zweig?: string }> {
    if (!KENNUNG.test(projekt)) throw new Error('projekt: Kennung aus „projekte“, z. B. famhub');
    const pfad = repo ?? (await this.einstellungen()).projekte[projekt];
    if (!pfad) throw new Error(`Für „${projekt}“ ist kein GitLab-Projekt zugeordnet — repo angeben oder mit einstellen (projekt, repo) hinterlegen`);
    const r = teileRepo(pfad);
    if (!r) throw new Error('repo: Pfad wie gruppe/projekt oder gruppe/projekt@zweig, keine Adresse');
    return r;
  }

  /** Stand aus GitLab: der Commit kommt immer von hier, nie vom Modell */
  private async stand({ repo, zweig }: { repo: string; zweig?: string }): Promise<{ id: string; branch: string; commit: string }> {
    if (!this.d.gitlab) throw new Error('GitLab ist nicht eingerichtet');
    const id = encodeURIComponent(repo);
    const p = await this.d.gitlab(`/projects/${id}`) as { default_branch?: string };
    const branch = zweig ?? p.default_branch;
    if (!branch) throw new Error(`${repo} hat noch keinen Stand`);
    const c = await this.d.gitlab(`/projects/${id}/repository/commits/${encodeURIComponent(branch)}`) as { id?: string };
    if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(String(c.id))) throw new Error(`Commit von ${repo} nicht lesbar`);
    return { id, branch, commit: c.id! };
  }

  /** README und letzte Änderungen als Grundlage für einen Text */
  async quelle(projekt: string, repo?: string): Promise<{ repo: string; branch: string; commit: string; readme?: string; aenderungen: string[] }> {
    const ziel = await this.repoFuer(projekt, repo);
    const s = await this.stand(ziel), pfad = ziel.repo;
    const baum = await this.d.gitlab!(`/projects/${s.id}/repository/tree?ref=${s.commit}&per_page=100`) as Array<{ name: string; type: string }>;
    const name = baum.find(x => x.type === 'blob' && /^readme(\.(md|txt|rst))?$/i.test(x.name))?.name;
    let readme: string | undefined;
    if (name) {
      const f = await this.d.gitlab!(`/projects/${s.id}/repository/files/${encodeURIComponent(name)}?ref=${s.commit}`) as { content?: string };
      readme = Array.from(Buffer.from(String(f.content ?? ''), 'base64').toString('utf8')).slice(0, 12_000).join('');
    }
    const l = await this.d.gitlab!(`/projects/${s.id}/repository/commits?ref_name=${s.commit}&per_page=20`) as Array<{ title?: string; created_at?: string }>;
    return { repo: pfad, branch: s.branch, commit: s.commit, ...(readme ? { readme } : {}), aenderungen: l.map(c => `${String(c.created_at ?? '').slice(0, 10)} ${Array.from(String(c.title ?? '')).slice(0, 140).join('')}`) };
  }

  async vorschlagen(projekt: string, felder: unknown, repo?: string, sprache?: string): Promise<{ einreichung: number; unterschiede: unknown; repo: string; commit: string }> {
    const f = pruefeFelder(felder); if ('fehler' in f) throw new Error(f.fehler);
    const l = spracheTeil(sprache);
    const ziel = await this.repoFuer(projekt, repo);
    const s = await this.stand(ziel), pfad = ziel.repo;
    const r = await this.rufe('POST', '/alfred/entwuerfe', { projekt, quelle: { repo: pfad, commit: s.commit }, felder: f.felder, ...(l ? { sprache: l } : {}) }) as { einreichung?: unknown; unterschiede?: unknown };
    this.d.protokoll?.('v2063 Homepage-Vorschlag eingereicht', { projekt, repo: pfad, commit: s.commit.slice(0, 12), felder: Object.keys(f.felder), einreichung: r.einreichung });
    return { einreichung: Number(r.einreichung), unterschiede: r.unterschiede, repo: pfad, commit: s.commit };
  }

  /** Neuer Beitrag oder Änderung an einem veröffentlichten; `projekt` bestimmt die Quelle in GitLab */
  async beitragVorschlagen(a: { vorgang: string; beitrag: string; projekt: string; felder: unknown; repo?: string; sprache?: string }): Promise<{ einreichung: number; unterschiede: unknown; repo: string; commit: string }> {
    if (a.vorgang !== 'neu' && a.vorgang !== 'aenderung') throw new Error('vorgang: neu oder aenderung');
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(a.beitrag) || a.beitrag.length > 60) throw new Error('beitrag: Kennung aus Kleinbuchstaben, Ziffern und einzelnen Bindestrichen, höchstens 60 Zeichen');
    const f = pruefeBeitrag(a.felder); if ('fehler' in f) throw new Error(f.fehler);
    const l = spracheTeil(a.sprache);
    const ziel = await this.repoFuer(a.projekt, a.repo);
    const s = await this.stand(ziel);
    const r = await this.rufe('POST', '/alfred/beitraege', { vorgang: a.vorgang, beitrag: a.beitrag, quelle: { repo: ziel.repo, commit: s.commit }, felder: f.felder, ...(l ? { sprache: l } : {}) }) as { einreichung?: unknown; unterschiede?: unknown };
    this.d.protokoll?.('v2065 Homepage-Beitrag eingereicht', { vorgang: a.vorgang, beitrag: a.beitrag, sprache: l ?? 'de', repo: ziel.repo, commit: s.commit.slice(0, 12), felder: Object.keys(f.felder), einreichung: r.einreichung });
    return { einreichung: Number(r.einreichung), unterschiede: r.unterschiede, repo: ziel.repo, commit: s.commit };
  }

  async status(): Promise<{ e: RedaktionEinstellungen; token: boolean; lage: string }> {
    const e = await this.einstellungen(); const token = await this.d.tokenVorhanden(e.tokenName);
    if (!e.aktiv) return { e, token, lage: 'ausgeschaltet' };
    try { const p = await this.projekte(); return { e, token, lage: `REDAKTION_OK, Fassung ${p.fassung}, ${p.projekte.length} Projekte` }; }
    catch (err) { return { e, token, lage: `Fehler: ${(err as Error).message}` }; }
  }
}
