import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SkillContext, SkillMetadata } from '@alfred/types';
import { werkzeugeFuerNachricht } from '../skill-filter.js';
import { HomepageRedaktionSkill } from './homepage-redaktion-skill.js';
import { HomepageRedaktion, heimnetzAbruf, heimnetzAufloesung, istHeimnetz, pruefeAdresse, pruefeFelder, type RedaktionDeps } from './redaktion.js';

const COMMIT = 'a'.repeat(40);
const ADRESSE = 'https://redaktion.beispiel.at:3443';
const owner = { userId: 'owner' } as SkillContext;
let ordner: string;
let rufe: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }>;
let antwort: { status: number; text: string };
let ips: string[];

const bau = (rest: Partial<RedaktionDeps> = {}) => {
  const r = new HomepageRedaktion({
    datei: path.join(ordner, 'x', 'homepage-redaktion.json'),
    token: async () => 'GEHEIM\n', tokenVorhanden: async () => true,
    aufloesen: async () => ips,
    abruf: async (url, init) => { rufe.push({ url, ...init }); return antwort; },
    gitlab: async (p) => {
      if (p.includes('/repository/tree')) return [{ name: 'src', type: 'tree' }, { name: 'README.md', type: 'blob' }];
      if (p.includes('/repository/files/')) return { content: Buffer.from('# FamHub 👋').toString('base64') };
      if (p.includes('/repository/commits?')) return [{ title: 'feat: Kalender', created_at: '2026-12-30T10:00:00Z' }];
      if (p.includes('/repository/commits/')) return { id: COMMIT };
      return { default_branch: 'main' };
    },
    ...rest,
  });
  return { r, s: new HomepageRedaktionSkill(r, c => c.userId === 'owner') };
};
const ein = { action: 'einstellen', aktiv: true, adresse: ADRESSE, projekt: 'famhub', repo: 'madh/famhub' };

beforeEach(async () => { ordner = await mkdtemp(path.join(os.tmpdir(), 'hp-')); rufe = []; ips = ['10.203.26.2']; antwort = { status: 200, text: JSON.stringify({ fassung: 3, projekte: [{ id: 'famhub', titel: 'FamHub', kurztext: 'Familie' }] }) }; });
afterEach(async () => { await rm(ordner, { recursive: true, force: true }); });

describe('v2063 Homepage-Redaktion', () => {
  it('ist ab Werk aus und sendet ausgeschaltet nichts', async () => {
    const { s } = bau();
    expect((await s.execute({ action: 'status' }, owner)).display).toContain('ausgeschaltet');
    const r = await s.execute({ action: 'projekte' }, owner);
    expect(r.success).toBe(false); expect(r.error).toContain('ausgeschaltet'); expect(rufe).toEqual([]);
  });

  it('einschalten, umziehen, ausschalten: Angaben bleiben erhalten', async () => {
    const { r, s } = bau();
    expect((await s.execute({ action: 'einstellen', aktiv: true }, owner)).error).toContain('adresse');
    expect((await s.execute(ein, owner)).display).toContain('REDAKTION_OK, Fassung 3, 1 Projekte');
    await s.execute({ action: 'einstellen', adresse: 'https://neu.beispiel.at/' }, owner);
    expect(await r.einstellungen()).toEqual({ aktiv: true, adresse: 'https://neu.beispiel.at', tokenName: 'homepage-redaktion', projekte: { famhub: 'madh/famhub' } });
    rufe = [];
    await s.execute({ action: 'einstellen', aktiv: false }, owner);
    expect((await s.execute({ action: 'vorschlagen', projekt: 'famhub', felder: { kurztext: 'x' } }, owner)).error).toContain('ausgeschaltet');
    expect(rufe).toEqual([]);
    expect((await r.einstellungen()).projekte).toEqual({ famhub: 'madh/famhub' });
    expect(await readFile(path.join(ordner, 'x', 'homepage-redaktion.json'), 'utf8')).not.toContain('GEHEIM');
  });

  it('Zuordnung ergänzen und entfernen', async () => {
    const { r, s } = bau(); await s.execute(ein, owner);
    await s.execute({ action: 'einstellen', projekt: 'erolla', repo: 'madh/eRolla' }, owner);
    expect((await s.execute({ action: 'einstellen', projekt: 'erolla' }, owner)).success).toBe(false);
    expect((await s.execute({ action: 'einstellen', projekt: 'erolla', repo: 'https://git.at/a/b' }, owner)).success).toBe(false);
    await s.execute({ action: 'einstellen', projekt: 'famhub', repo: 'keines' }, owner);
    expect((await r.einstellungen()).projekte).toEqual({ erolla: 'madh/eRolla' });
  });

  it('anderer Zweig: Commit und README kommen von dort, als Quelle bleibt der reine Pfad', async () => {
    const pfade: string[] = [];
    const { s } = bau({ gitlab: async (p) => { pfade.push(p); return p.includes('/tree') || p.includes('/commits?') ? [] : p.includes('/commits/') ? { id: COMMIT } : { default_branch: 'main' }; } });
    await s.execute(ein, owner);
    expect((await s.execute({ action: 'einstellen', projekt: 'alfred', repo: 'madh/alfred-ai@feature/jarvis' }, owner)).display).toContain('alfred → madh/alfred-ai@feature/jarvis');
    expect((await s.execute({ action: 'quelle', projekt: 'alfred' }, owner)).display).toContain('madh/alfred-ai (feature/jarvis,');
    expect(pfade).toContain('/projects/madh%2Falfred-ai/repository/commits/feature%2Fjarvis');
    antwort = { status: 201, text: '{"einreichung":11,"unterschiede":[]}' }; rufe = [];
    await s.execute({ action: 'vorschlagen', projekt: 'alfred', felder: { kurztext: 'x' } }, owner);
    expect(JSON.parse(rufe[0].body!).quelle).toEqual({ repo: 'madh/alfred-ai', commit: COMMIT });
    for (const r of ['madh/a@', 'madh/a@../x', 'madh/a@x y', 'madh/a@x@y', 'a@b']) expect((await s.execute({ action: 'einstellen', projekt: 'alfred', repo: r }, owner)).success).toBe(false);
  });

  it('v2065 Beiträge: lesen, neu einreichen, ändern, Sprache; Unbekanntes geht nicht hinaus', async () => {
    const { s } = bau(); await s.execute(ein, owner);
    antwort = { status: 200, text: JSON.stringify({ fassung: 4, sprache: 'de', beitraege: [{ id: 'steam', art: 'news', titel: 'Steam', vorschau: 'V', datum: '2026-12-30' }], erlaubt: { arten: [{ wert: 'news', name: 'News', einreichen: true }, { wert: 'blog', name: 'Blog', einreichen: false }], themen: [], bilder: [{ motiv: 'steam.webp~ganz', beschreibung: 'Konsole' }], ziele: [] } }) };
    const l = (await s.execute({ action: 'beitraege' }, owner)).display!;
    expect(l).toContain('**steam** · news'); expect(l).toContain('blog (Blog, nimmt die Redaktion gerade nicht an)'); expect(l).toContain('steam.webp~ganz (Konsole)'); expect(l).toContain('Themen: keine');
    antwort = { status: 201, text: '{"einreichung":12,"unterschiede":[]}' }; rufe = [];
    const neu = { action: 'beitrag_vorschlagen', vorgang: 'neu', beitrag: 'famhub-kalender', projekt: 'famhub', beitragsfelder: { art: 'news', titel: 'Kalender', abschnitte: [{ text: 'Neu.' }] } };
    expect((await s.execute(neu, owner)).display).toContain('BEITRAG_EINGEREICHT famhub-kalender: Nummer 12');
    expect(rufe[0].url).toBe(`${ADRESSE}/alfred/beitraege`);
    expect(JSON.parse(rufe[0].body!)).toEqual({ vorgang: 'neu', beitrag: 'famhub-kalender', quelle: { repo: 'madh/famhub', commit: COMMIT }, felder: neu.beitragsfelder });
    await s.execute({ ...neu, vorgang: 'aenderung', sprache: 'en', beitragsfelder: { thema: 'keiner', bild: { motiv: 'keiner' }, knopf: null } }, owner);
    expect(JSON.parse(rufe[1].body!)).toMatchObject({ vorgang: 'aenderung', sprache: 'en', felder: { thema: null, bild: null, knopf: null } });
    rufe = [];
    for (const falsch of [{ vorgang: 'loeschen' }, { vorgang: undefined }, { beitrag: 'Groß' }, { beitrag: 'a--b' }, { beitrag: '../x' }, { sprache: 'en&x=1' }, { beitragsfelder: { zustand: 'live' } }, { beitragsfelder: { abschnitte: [] } }, { beitragsfelder: { bild: {} } }, { beitragsfelder: {} }, { beitragsfelder: 'x' }])
      expect((await s.execute({ ...neu, ...falsch }, owner)).success, JSON.stringify(falsch)).toBe(false);
    expect((await s.execute(neu, { userId: 'gast' } as SkillContext)).success).toBe(false);
    expect(rufe).toEqual([]);
  });

  it('gleichzeitige Änderungen überschreiben einander nicht', async () => {
    const { r } = bau();
    await Promise.all([r.stelleEin({ projekte: { a: 'g/a' } }), r.stelleEin({ projekte: { b: 'g/b' } }), r.stelleEin({ adresse: ADRESSE })]);
    expect(await r.einstellungen()).toMatchObject({ adresse: ADRESSE, projekte: { a: 'g/a', b: 'g/b' } });
  });

  it('der Schlüssel geht nur ins Heimnetz, auch wenn der Name später woandershin zeigt', async () => {
    const { s } = bau();
    ips = ['1.2.3.4']; expect((await s.execute(ein, owner)).error).toContain('nicht ins Heimnetz');
    ips = ['10.203.26.2', '1.2.3.4']; expect((await s.execute(ein, owner)).success).toBe(false);
    ips = ['10.203.26.2']; expect((await s.execute(ein, owner)).success).toBe(true);
    rufe = []; ips = ['1.2.3.4'];
    expect((await s.execute({ action: 'projekte' }, owner)).error).toContain('nicht ins Heimnetz'); expect(rufe).toEqual([]);
    expect(['10.0.0.1', '172.16.0.1', '172.31.9.9', '192.168.1.2'].every(istHeimnetz)).toBe(true);
    expect(['172.32.0.1', '127.0.0.1', '169.254.1.1', '11.0.0.1', '10.0.0.999', '::1'].some(istHeimnetz)).toBe(false);
    for (const a of ['http://a.at', 'https://u:p@a.at', 'https://a.at/pfad', 'https://a.at/?x=1', 'a.at']) expect('fehler' in pruefeAdresse(a)).toBe(true);
  });

  it('die Verbindung prüft die Adresse selbst (Name wechselt nach der Prüfung)', async () => {
    const init = { method: 'GET', headers: { Authorization: 'Bearer GEHEIM' } };
    await expect(heimnetzAbruf('https://wechsel.beispiel.at:3443/alfred/projekte', init, heimnetzAufloesung(async () => ['127.0.0.1']))).rejects.toThrow('nicht ins Heimnetz');
    await expect(heimnetzAbruf('https://wechsel.beispiel.at:3443/alfred/projekte', init, heimnetzAufloesung(async () => ['10.0.0.1', '1.2.3.4']))).rejects.toThrow('nicht ins Heimnetz');
    const los = (all: boolean) => new Promise(ok => heimnetzAufloesung(async () => ['10.0.0.1'])('a.at', { all }, (e, a) => ok([e, a])));
    expect(await los(true)).toEqual([null, [{ address: '10.0.0.1', family: 4 }]]);
    expect(await los(false)).toEqual([null, '10.0.0.1']);
  });

  it('andere Tresor-Einträge lassen sich nicht als Schlüssel wählen', async () => {
    const { r, s } = bau();
    for (const n of ['proxmox-root', 'homepage-redaktionx', 'x-homepage-redaktion']) expect((await s.execute({ ...ein, token_name: n }, owner)).error).toContain('token_name');
    expect((await r.stelleEin({ token_name: 'homepage-redaktion-neu' })).tokenName).toBe('homepage-redaktion-neu');
  });

  it('vorschlagen: Commit aus GitLab, nur genannte Felder, Hinweis auf fehlende Veröffentlichung', async () => {
    const { s } = bau(); await s.execute(ein, owner); rufe = [];
    antwort = { status: 201, text: JSON.stringify({ einreichung: 7, unterschiede: [] }) };
    const r = await s.execute({ action: 'vorschlagen', projekt: 'famhub', felder: { kurztext: 'Neu', status: null }, commit: 'erfunden' }, owner);
    expect(r.display).toContain('VORSCHLAG_EINGEREICHT famhub: Nummer 7'); expect(r.display).toContain('Noch nicht online');
    expect(rufe).toHaveLength(1);
    expect(rufe[0]).toMatchObject({ url: `${ADRESSE}/alfred/entwuerfe`, method: 'POST', headers: { Authorization: 'Bearer GEHEIM' } });
    expect(JSON.parse(rufe[0].body!)).toEqual({ projekt: 'famhub', quelle: { repo: 'madh/famhub', commit: COMMIT }, felder: { kurztext: 'Neu', status: null } });
    expect((await s.execute({ action: 'vorschlagen', projekt: 'erolla', felder: { kurztext: 'x' } }, owner)).error).toContain('kein GitLab-Projekt');
  });

  it('Felder: Bild, Links und leere Angaben werden abgelehnt', () => {
    for (const f of [{ bild: 'x' }, { links: [] }, {}, [], null, { titel: ' ' }, { status: { text: 'x', art: 'live' } }]) expect('fehler' in pruefeFelder(f)).toBe(true);
    expect(pruefeFelder({ status: { art: 'keiner' } })).toEqual({ felder: { status: null } });
    expect(pruefeFelder({ status: { text: 'Im Test', art: 'test' } })).toEqual({ felder: { status: { text: 'Im Test', art: 'test' } } });
  });

  it('quelle liefert README und Änderungen', async () => {
    const { s } = bau(); await s.execute(ein, owner);
    const r = await s.execute({ action: 'quelle', projekt: 'famhub' }, owner);
    expect(r.display).toContain('# FamHub 👋'); expect(r.display).toContain('2026-12-30 feat: Kalender');
  });

  it('Fehler sind verständlich und verraten den Schlüssel nicht', async () => {
    const { s } = bau(); await s.execute(ein, owner);
    antwort = { status: 401, text: '{"fehler":"Das Token fehlt oder ist ungültig."}' };
    expect((await s.execute({ action: 'projekte' }, owner)).error).toContain('gilt nicht');
    antwort = { status: 404, text: '<html>404</html>' };
    expect((await s.execute({ action: 'projekte' }, owner)).error).toContain('Proxy');
    antwort = { status: 422, text: '{"fehler":"Zu lang."}' };
    expect((await s.execute({ action: 'vorschlagen', projekt: 'famhub', felder: { titel: 'x' } }, owner)).error).toContain('Zu lang.');
    antwort = { status: 200, text: '<html>' };
    expect((await s.execute({ action: 'projekte' }, owner)).error).toContain('kein JSON');
    const kaputt = bau({ abruf: async () => { throw new Error('Kopf Bearer GEHEIM abgelehnt'); } }).s;
    const e = (await kaputt.execute({ action: 'projekte' }, owner)).error!;
    expect(e).toContain('nicht erreichbar'); expect(e).not.toContain('GEHEIM');
  });

  it('ist bei Homepage-Fragen in der Werkzeugliste, sonst nicht', () => {
    const alle = [bau().s.metadata, { ...bau().s.metadata, name: 'todo', category: 'productivity' } as SkillMetadata];
    const namen = (t: string) => werkzeugeFuerNachricht(t, [], alle).metas.map(m => m.name);
    expect(namen('Aktualisiere die Beschreibung von FamHub auf der Homepage')).toContain('homepage_redaktion');
    expect(namen('Schalte die Anbindung an die Redaktion aus')).toContain('homepage_redaktion');
    expect(namen('Welche Notizen habe ich?')).toEqual(['todo']);
  });

  it('nur der Owner', async () => {
    expect((await bau().s.execute(ein, { userId: 'fremd' } as SkillContext)).success).toBe(false); expect(rufe).toEqual([]);
  });
});
