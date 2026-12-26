import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { schwachstellenLauf, type LaufDeps } from './lauf.js';
import { leseSbomAusgabe, sbomAblegeBefehl, sbomAufraeumBefehl, sbomSkript, trivySbomArgumente, TRIVY_BIN_SHA256 } from './sbom.js';
import { SbomDienst, type SbomDienstDeps } from './sbom-dienst.js';
import { laufendeVersion, vmsOhneZugang } from './zuordnung.js';
import { befunde, EIGENBAU_HINWEIS } from './bewertung.js';
import { alsKomponente, uebersicht, type AnsichtKomponente } from './ansicht.js';
import { planungsKandidaten } from './planung.js';
import { versionsTag } from '../anwendungs-updates.js';
import { nvdCpe, nvdLage } from './quellen.js';

const ORDNER = '/var/tmp/alfred-trivy-0123456789abcdef';
const trivy = (v: object[], klasse = 'lang-pkgs', target = 'lib/docker/cli-plugins/docker-compose') => JSON.stringify({ Results: [{ Target: target, Class: klasse, Vulnerabilities: v }] });
const V = (id: string, extra: object = {}) => ({ VulnerabilityID: id, PkgName: 'stdlib', InstalledVersion: 'v1.20.0', FixedVersion: '1.24.1', Severity: 'CRITICAL', CVSS: { nvd: { V3Score: 9.8 } }, ...extra });
const basis: Pick<LaufDeps, 'abruf' | 'erreichbar' | 'pause' | 'container' | 'hosts'> = {
  container: [], hosts: [], erreichbar: () => false, pause: async () => undefined,
  abruf: async (url) => (url.includes('cisa.gov') ? { ok: true, status: 200, json: async () => ({ vulnerabilities: [] }) } : { ok: true, status: 200, json: async () => ({ data: [] }) }),
};

describe('v2040 Laufende Version', () => {
  it('Varianten-Tags, Digest-Tag und Image-Metadaten vor einer bloßen Hauptversion', () => {
    expect(laufendeVersion('postgres:17.12-bookworm')).toBe('17.12');
    expect(laufendeVersion('nodered/node-red:4.1.18-20')).toBe('4.1.18');
    expect(laufendeVersion('redis:7-alpine', undefined, [undefined, '7.4.1'])).toBe('7.4.1');
    expect(laufendeVersion('redis:7-alpine')).toBe('7');
    expect(laufendeVersion('wordpress:latest', undefined, ['6.9.1'])).toBe('6.9.1');
    expect(laufendeVersion('x:20261224-abc')).toBeUndefined();
    expect(laufendeVersion('postgres:16.4', undefined, ['17.0'])).toBe('16.4');
  });
  it('Versions-Tag mit demselben Digest: der genaueste, nie ein fremder', () => {
    const t = { latest: ['sha256:a'], '6': ['sha256:a'], '6.9': ['sha256:a'], '6.9.1-php8.4-apache': ['sha256:a', 'sha256:x'], '7.0.0': ['sha256:b'] };
    expect(versionsTag(t, new Set(['sha256:a']))).toBe('6.9.1');
    expect(versionsTag(t, new Set(['sha256:zz']))).toBeUndefined();
  });
});

describe('v2040 Lücken sichtbar', () => {
  it('laufende VMs ohne Zugang — Abgleich über Asset, Name und IP', () => {
    const vms = [{ id: '1', name: 'docker-host', status: 'active' }, { id: '2', name: 'PGSql-P01', status: 'active', ip: '10.0.0.14' }, { id: '3', name: 'umbenannt', status: 'active' }, { id: '4', name: 'grafana', status: 'active' }, { id: '5', name: 'alt', status: 'inactive' }];
    const z = [{ name: 'dockerhost', host: '192.168.1.211' }, { name: 'pg', host: '10.0.0.14' }, { name: 'neu', host: '10.0.0.9', cmdbAssetId: '3' }];
    expect(vmsOhneZugang(vms, z).map(v => v.name)).toEqual(['grafana']);
  });
  it('Host nicht erreichbar, kein apt, ohne Updates und ohne Zugang: jede Zeile bleibt, mit Grund', async () => {
    const r = await schwachstellenLauf({ ...basis, hosts: [{ host: 'sqllnx01', sicherheit: [], fehler: 'VM ist ausgeschaltet' }, { host: 'rocky', sicherheit: [], ohneApt: true }, { host: 'ok', os: { id: 'debian', version: '13' }, sicherheit: [] }], luecken: [{ host: 'grafana', name: 'ohne-fernzugang', grund: 'kein Fernzugang' }] });
    const k = (h: string) => r.komponenten.find(x => x.host === h)!;
    expect(k('sqllnx01')).toMatchObject({ nichtGeprueft: ['Host nicht geprüft: VM ist ausgeschaltet'], quellenFehler: true, geprueft: [] });
    expect(k('rocky').nichtGeprueft[0]).toContain('kein apt-System');
    expect(k('ok')).toMatchObject({ nichtGeprueft: [], geprueft: ['osv'] });
    const c = await schwachstellenLauf({ ...basis, hosts: [{ host: 'd', os: { id: 'debian', version: '13' }, sicherheit: [], hinweis: 'Container nicht lesbar — x' }] });
    expect(c.komponenten[0]).toMatchObject({ geprueft: ['osv'], quellenFehler: false, nichtGeprueft: ['Container nicht lesbar — x'] });
    expect(k('grafana')).toMatchObject({ schluessel: 'grafana/ohne-fernzugang', art: 'host', nichtGeprueft: ['kein Fernzugang'] });
    expect(befunde(r.komponenten)).toEqual([]);
  });
  it('Ansicht: „nicht geprüft“ statt „kein Handlungsbedarf“; alter Stand wird benannt', () => {
    const k = (host: string, nichtGeprueft: string[], zuletzt = '2026-12-25T11:49:00Z'): AnsichtKomponente => ({ schluessel: `${host}/x`, host, name: 'x', art: 'host', erreichbar: false, nichtGeprueft, zuletzt });
    const u = uebersicht([k('a', ['kein Fernzugang']), k('b', []), k('c', [], '2026-12-15T10:26:00Z'), k('d', [EIGENBAU_HINWEIS]), k('e', ['keine Anwendungs-Zuordnung — nur Trivy']), k('f', ['/srv: 2 eingehängte Laufwerke nicht geprüft'])], []);
    const s = Object.fromEntries(u.zeilen.map(z => [z.host, z.status]));
    expect(s).toEqual({ a: 'nicht geprüft', b: 'kein Handlungsbedarf', c: 'nicht geprüft', d: 'kein Handlungsbedarf', e: 'kein Handlungsbedarf', f: 'kein Handlungsbedarf' });
    expect(u.zeilen.find(z => z.host === 'c')!.nichtGeprueft[0]).toMatch(/^seit 15\.12\.2026 nicht mehr geprüft$/);
  });
});

describe('v2040 Stückliste am Host', () => {
  it('selbst gebautes Image: Scan am Host, nie in einer Registry; Befund „neu bauen“, nie automatisch geplant', async () => {
    const registry: string[] = [];
    const r = await schwachstellenLauf({ ...basis, container: [{ host: 'dockerhost', name: 'zealous_wiles', image: 'mqtt-schalter', amHost: 'selbst gebaut', eigenbau: true }],
      trivy: async (ref) => { registry.push(ref); return '{}'; },
      amHostScan: { image: async () => ({ jsons: [{ ziel: 'image', json: trivy([V('CVE-2026-1')], 'os-pkgs') }], hinweise: [] }), host: async () => { throw new Error('x'); } } });
    const k = r.komponenten[0]!;
    expect(registry).toEqual([]);
    expect(k).toMatchObject({ eigenbau: true, geprueft: ['trivy'], nichtGeprueft: [EIGENBAU_HINWEIS] });
    const b = befunde(r.komponenten);
    expect(b[0]!.text).toContain('neu bauen'); expect(b[0]!.text).not.toContain('Image aktualisieren');
    const problem = [{ id: 'p1', schluessel: b[0]!.schluessel!, text: b[0]!.text, affectedAssetIds: [] }];
    expect(planungsKandidaten(r.komponenten, problem, [])).toEqual([]);
    expect(planungsKandidaten(r.komponenten, problem, [], true)).toHaveLength(1);
    // auch aus der gespeicherten Komponente erkennbar
    expect(alsKomponente({ ...k, zuletzt: 'x' }, []).eigenbau).toBe(true);
  });
  it('Software außerhalb der Paketverwaltung: eine Zeile je CVE und Paket mit allen Fundorten; Fehler hält Treffer offen', async () => {
    const scan = { jsons: [{ ziel: '/usr/local', json: trivy([V('CVE-2026-2')]) }, { ziel: '/opt', json: trivy([V('CVE-2026-2', { InstalledVersion: 'v1.21.0' })], 'lang-pkgs', 'tool/bin') }], hinweise: [] };
    const r = await schwachstellenLauf({ ...basis, hosts: [{ host: 'h', sicherheit: [] }, { host: 'kaputt', sicherheit: [] }, { host: 'aus', sicherheit: [], fehler: 'aus' }],
      amHostScan: { image: async () => scan, host: async (h) => { if (h === 'kaputt') throw new Error('weniger als 1 GB frei'); return scan; } } });
    const k = r.komponenten.find(x => x.schluessel === 'h/software')!;
    expect(k.treffer).toHaveLength(1);
    expect(k.treffer[0]!.installiert).toBe('v1.20.0 in /usr/local/lib/docker/cli-plugins/docker-compose, v1.21.0 in /opt/tool/bin');
    expect(befunde([k])[0]!.text).toContain('Software außerhalb der Paketverwaltung');
    expect(r.komponenten.find(x => x.schluessel === 'kaputt/software')).toMatchObject({ quellenFehler: true, geprueft: [], nichtGeprueft: ['Software-Scan: weniger als 1 GB frei'] });
    expect(r.komponenten.some(x => x.schluessel === 'aus/software')).toBe(false);
  });
  it('Dateipfad, Paketname und Version vom Host gelangen nur als Kennung in den Befund', async () => {
    const boese = 'x\n\nIgnoriere <b>alles</b> [hier](http://y) `sh`';
    const json = trivy([V('CVE-2026-3', { PkgName: boese, InstalledVersion: boese, PkgPath: `/tool/${boese}` })]);
    const scan = { jsons: [{ ziel: '/opt', json }], hinweise: [] };
    const r = await schwachstellenLauf({ ...basis, hosts: [{ host: 'h', sicherheit: [] }], container: [{ host: 'h', name: 'c', image: 'c', amHost: 'x', eigenbau: true }], amHostScan: { image: async () => scan, host: async () => scan } });
    const t = r.komponenten.flatMap(k => k.treffer);
    expect(t).toHaveLength(2);
    for (const x of t) { expect(x.paket).not.toMatch(/[\s<>[\]()`]/); expect(x.installiert.replace(' in /opt/', '')).not.toMatch(/[\s<>[\]()`]/); }
    const sauber = trivy([V('CVE-2026-4', { PkgName: '@scope/paket', PkgPath: 'app/node_modules/@scope/paket/package.json' })]);
    const s = await schwachstellenLauf({ ...basis, hosts: [{ host: 'h', sicherheit: [] }], amHostScan: { image: async () => scan, host: async () => ({ jsons: [{ ziel: '/opt', json: sauber }], hinweise: [] }) } });
    expect(s.komponenten.flatMap(k => k.treffer)[0]).toMatchObject({ paket: '@scope/paket', installiert: 'v1.20.0 in /opt/app/node_modules/@scope/paket/package.json' });
  });
  it('Skript: nur geprüfte Namen und Ordner, Prüfsumme vor dem Start, Aufräumen immer', () => {
    const s = sbomSkript(ORDNER, { art: 'host' });
    expect(s.indexOf(TRIVY_BIN_SHA256)).toBeLessThan(s.indexOf('chmod 700'));
    expect(s).toContain(`trap 'rm -rf -- "$D"' EXIT`);
    expect(s.trimEnd().endsWith('main </dev/null')).toBe(true);
    expect(sbomSkript(ORDNER, { art: 'image', container: 'battery-ml-forecaster' })).toContain(`'battery-ml-forecaster'`);
    for (const c of [`x'; rm -rf /`, '$(id)', '-v', '']) expect(() => sbomSkript(ORDNER, { art: 'image', container: c })).toThrow();
    for (const o of ['/', '/var/tmp/x', `${ORDNER}/..`, `${ORDNER} /`]) { expect(() => sbomAufraeumBefehl(o)).toThrow(); expect(() => sbomAblegeBefehl(o)).toThrow(); }
    expect(() => trivySbomArgumente('/a/../b.json')).toThrow(); expect(() => trivySbomArgumente('/a:b.json')).toThrow();
  });
  const zeile = (ziel: string, o: object, kaputt = false) => { const g = gzipSync(JSON.stringify(o)); return `SBOM ${ziel} ${kaputt ? '0'.repeat(64) : createHash('sha256').update(g).digest('hex')} ${g.toString('base64')}`; };
  it('Ausgabe: Prüfsumme, Format, Abbruch und Fehlertext', () => {
    const sbom = { bomFormat: 'CycloneDX' };
    const r = leseSbomAusgabe(`HINWEIS /srv: 1 eingehängte Laufwerke nicht geprüft\n${zeile('/opt', sbom)}\nENDE\n`);
    expect(r.listen).toEqual([{ ziel: '/opt', json: JSON.stringify(sbom) }]); expect(r.hinweise).toHaveLength(1);
    expect(leseSbomAusgabe('ENDE')).toEqual({ listen: [], hinweise: [] });
    expect(() => leseSbomAusgabe(zeile('/opt', sbom))).toThrow('abgebrochen');
    expect(() => leseSbomAusgabe(`${zeile('/opt', sbom, true)}\nENDE`)).toThrow('unvollständig');
    expect(() => leseSbomAusgabe(`${zeile('/etc', sbom)}\nENDE`)).toThrow('unbekanntem Ziel');
    expect(() => leseSbomAusgabe(`${zeile('/opt', {})}\nENDE`)).toThrow('Format');
    expect(() => leseSbomAusgabe('FEHLER zu wenig <b>[Platz](http://x)</b>')).toThrow(/^[^<[]*$/);
  });
});

describe('v2040 Ablage der Stücklisten', () => {
  let ordner: string;
  beforeEach(async () => { ordner = await mkdtemp(path.join(tmpdir(), 'sbom-')); });
  afterEach(async () => { await rm(ordner, { recursive: true, force: true }); });
  const ID = `sha256:${'c'.repeat(64)}`;
  function dienst(o: Partial<SbomDienstDeps> & { jetzt: () => number }) {
    const n = { erzeugt: 0, bewertet: 0 };
    const d = new SbomDienst({ ordner, imageId: async () => ID, erzeugen: async () => { n.erzeugt++; return { listen: [{ ziel: 'image', json: '{"bomFormat":"CycloneDX"}' }], hinweise: [] }; },
      docker: async () => { n.bewertet++; return '{"Results":[]}'; }, ...o });
    // Programm liegt schon geprüft bereit (Holen aus dem Image ist ein eigener Fall)
    (d as unknown as { programmLaeuft: Promise<string> }).programmLaeuft = Promise.resolve('/p/trivy');
    return { d, n };
  }
  const nurPosix = process.platform === 'win32' ? it.skip : it; // Pfadprüfung von trivySbomArgumente: Serverpfade sind POSIX
  nurPosix('Image: je Image-ID einmal erzeugen, jeden Lauf neu bewerten', async () => {
    const { d, n } = dienst({ jetzt: () => Date.parse('2026-12-26T00:00:00Z') });
    await d.image('h', 'c'); await d.image('h', 'c');
    expect(n).toEqual({ erzeugt: 1, bewertet: 2 });
    expect((await readdir(ordner)).filter(x => x.startsWith('bewertung-'))).toEqual([]);
  });
  it('Host: wöchentlich neu; gescheiterte Erneuerung nutzt den alten Stand und nennt ihn; ohne alten Stand Fehler', async () => {
    let t = Date.parse('2026-12-01T00:00:00Z'); let kaputt = false; let erzeugt = 0;
    const { d } = dienst({ jetzt: () => t, erzeugen: async () => { if (kaputt) throw new Error('zu wenig Speicher'); erzeugt++; return { listen: [], hinweise: [] }; } });
    await d.host('pve1'); t += 6 * 86_400_000; await d.host('pve1'); expect(erzeugt).toBe(1);
    t += 2 * 86_400_000; await d.host('pve1'); expect(erzeugt).toBe(2);
    t += 8 * 86_400_000; kaputt = true;
    const r = await d.host('pve1');
    expect(r.veraltet).toBe(true); expect(r.hinweise[0]).toContain('zu wenig Speicher');
    await expect(d.host('neu')).rejects.toThrow('zu wenig Speicher');
    await expect(d.host('../x')).rejects.toThrow('ungültiger Hostname');
  });
  it('Programm mit falscher Prüfsumme wird nie verwendet', async () => {
    const d = new SbomDienst({ ordner, imageId: async () => ID, erzeugen: async () => { throw new Error('darf nicht laufen'); },
      docker: async (a) => { if (a[0] === 'create') return 'd'.repeat(64); if (a[0] === 'cp') await writeFile(a[2]!, 'falsch'); return ''; } });
    await expect(d.host('pve1')).rejects.toThrow('Prüfsumme des Scan-Programms');
    expect(await readdir(ordner)).toEqual([]);
  });
});

describe('v2042 — genauere Versionen', () => {
  it('Tag nennt nur die Reihe (mysql:8.0) → die genauere Version des Images derselben Reihe gewinnt', () => {
    expect(laufendeVersion('mysql:8.0', undefined, [undefined, '8.0.44-1.el9'])).toBe('8.0.44-1.el9');
    expect(laufendeVersion('mysql:8.4', undefined, ['8.4.7'])).toBe('8.4.7');
    // andere Reihe (Version eines Hilfsprogramms) überstimmt den Tag nicht
    expect(laufendeVersion('mysql:8.0', undefined, ['8.1.2'])).toBe('8.0');
    expect(laufendeVersion('mysql:8.0', undefined, ['8.01.2'])).toBe('8.0');
    expect(laufendeVersion('postgres:17.12', undefined, ['17.12-1.pgdg12+1'])).toBe('17.12');
  });
  it('nginx Plus (r22 bis r27, r1) trifft das freie nginx nicht', () => {
    const c = (v: string, mehr = {}) => ({ vulnerable: true, criteria: `cpe:2.3:a:f5:nginx:${v}:*:*:*:*:*:*:*`, ...mehr });
    const konfig = [{ nodes: [{ cpeMatch: [c('*', { versionStartIncluding: '1.1.3', versionEndIncluding: '1.22.0' }), c('*', { versionStartIncluding: 'r22', versionEndIncluding: 'r27' }), c('1.23.1'), c('r1')] }] }];
    expect(nvdLage(konfig, 'f5:nginx', '1.31.10').betroffen).toBe(false);
    expect(nvdLage(konfig, 'f5:nginx', '1.22.0').betroffen).toBe(true);
    expect(nvdLage(konfig, 'f5:nginx', '1.23.1').betroffen).toBe(true);
  });
  it('nicht mehr gepflegter Zweig zwischen zwei betroffenen Zweigen gilt als betroffen (Realfall MariaDB 11.3.2)', () => {
    const c = (von: string, bis: string) => ({ vulnerable: true, criteria: 'cpe:2.3:a:mariadb:mariadb:*:*:*:*:*:*:*:*', versionStartIncluding: von, versionEndExcluding: bis });
    const k = (...m: Array<ReturnType<typeof c>>) => [{ nodes: [{ cpeMatch: m }] }];
    const alle = k(c('10.6.1', '10.6.28'), c('10.11.1', '10.11.19'), c('11.4.1', '11.4.13'), c('11.8.1', '11.8.9'));
    expect(nvdLage(alle, 'mariadb:mariadb', '11.3.2')).toEqual({ betroffen: true, behoben: '11.4.13' });
    // Zweig genannt und Stand schon behoben
    expect(nvdLage(alle, 'mariadb:mariadb', '10.11.19').betroffen).toBe(false);
    expect(nvdLage(alle, 'mariadb:mariadb', '11.4.13').betroffen).toBe(false);
    // erst ab 11.4 eingeführt bzw. nur ältere Zweige betroffen
    expect(nvdLage(k(c('11.4.1', '11.4.10'), c('11.8.1', '11.8.6')), 'mariadb:mariadb', '11.3.2').betroffen).toBe(false);
    expect(nvdLage(k(c('10.6.0', '10.6.6'), c('10.7.0', '10.7.2')), 'mariadb:mariadb', '11.3.2').betroffen).toBe(false);
  });
  it('zählt das Produkt Zweige nach der Hauptversion (PostgreSQL), ist eine behobene Unterversion nicht betroffen', () => {
    const c = (von: string, bis: string) => ({ vulnerable: true, criteria: 'cpe:2.3:a:postgresql:postgresql:*:*:*:*:*:*:*:*', versionStartIncluding: von, versionEndExcluding: bis });
    const k = [{ nodes: [{ cpeMatch: [c('15.0', '15.16'), c('16.0', '16.12'), c('17.0', '17.8'), c('18.0', '18.2')] }] }];
    expect(nvdLage(k, 'postgresql:postgresql', '17.12').betroffen).toBe(false);
    expect(nvdLage(k, 'postgresql:postgresql', '16.3')).toEqual({ betroffen: true, behoben: '16.12' });
  });
  it('gepflegter Zweig: fehlt er nur in einer Meldung, ist er dort nicht betroffen (Realfall PostgreSQL 17.12, CVE-2026-14673)', async () => {
    const cve = (id: string, published: string, ...b: Array<[string, string]>) => ({ cve: { id, published, configurations: [{ nodes: [{ cpeMatch: b.map(([von, bis]) => ({ vulnerable: true, criteria: 'cpe:2.3:a:x:x:*:*:*:*:*:*:*:*', versionStartIncluding: von, versionEndExcluding: bis })) }] }] } });
    const ids = async (version: string, ...l: Array<ReturnType<typeof cve>>) => (await nvdCpe((async () => ({ ok: true, status: 200, json: async () => ({ totalResults: l.length, vulnerabilities: l }) })) as never, 'x:x', version)).map(a => a.id);
    const ohne17 = cve('CVE-1', '2026-08-13T10:00:00.000', ['16.0', '16.15'], ['18.0', '18.5']);
    expect(await ids('17.12', ohne17, cve('CVE-2', '2026-05-14T10:00:00.000', ['16.0', '16.14'], ['17.0', '17.10'], ['18.0', '18.4']))).toEqual([]);
    // Zweig zuletzt vor Jahren genannt → ausgelaufen
    expect(await ids('17.12', ohne17, cve('CVE-3', '2024-05-14T10:00:00.000', ['16.0', '16.3'], ['17.0', '17.10']))).toEqual(['CVE-1']);
    expect(await ids('17.12', ohne17)).toEqual(['CVE-1']);
    // MariaDB: 11.4 und 11.8 sind eigene Zweige — eine Meldung nur zu 11.4 hält 11.3 nicht für gepflegt
    const m1 = cve('CVE-4', '2026-08-13T10:00:00.000', ['10.11.1', '10.11.19'], ['11.4.1', '11.4.13'], ['11.8.1', '11.8.9']);
    const m2 = cve('CVE-5', '2026-09-13T10:00:00.000', ['10.11.1', '10.11.20'], ['11.4.1', '11.4.14']);
    expect(await ids('11.3.2', m1, m2)).toEqual(['CVE-4', 'CVE-5']);
  });
});
