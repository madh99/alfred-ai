import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { leseMsStand, msrc, msrcKurz, msrcLage, MS_STAND_SKRIPT } from './microsoft.js';
import { eigenerBestand, geraeteBestand, gitlabBestand, leseGitlab, leseLinuxSql, microsoftBestand, msSpeicher } from './bestand-d.js';
import { leseAppBestand, leseNpmBestand, osvPakete } from './eigene-software.js';
import { nvdCpe, osv } from './quellen.js';
import { schwachstellenLauf, type LaufDeps } from './lauf.js';
import { befunde } from './bewertung.js';
import { parseMailRegel } from '../../ereignisse/mail-ereignisse.js';

const produkte = [{ ProductID: 's25', Value: 'Windows Server 2025' }, { ProductID: 'w11', Value: 'Windows 11 Version 24H2 for x64-based Systems' }, { ProductID: 'net', Value: 'Microsoft .NET Framework 4.8.1 on Windows Server 2025' },
  { ProductID: 'gdr', Value: 'Microsoft SQL Server 2025 for x64-based Systems (GDR)' }, { ProductID: 'cu', Value: 'Microsoft SQL Server 2025 for x64-based Systems (CU11)' }];
const cve = (id: string, score: number, ...f: Array<[string, string, string]>) => ({ CVE: id, Title: { Value: `Titel ${id}` }, CVSSScoreSets: [{ BaseScore: score, Vector: 'CVSS:3.1/AV:N', ProductID: f.map(x => x[0]) }],
  Remediations: f.map(([p, FixedBuild, kb]) => ({ Description: { Value: kb }, ProductID: [p], FixedBuild })) });
const doc = (...v: Array<ReturnType<typeof cve>>) => ({ ProductTree: { FullProductName: produkte }, Vulnerability: v });
const dez = doc(cve('CVE-1', 9.8, ['s25', '10.0.26100.34029', '5134635'], ['s25', '10.0.26100.33917', '5134633']), cve('CVE-2', 7.8, ['w11', '10.0.26100.7500', '5134000']),
  cve('CVE-3', 8.8, ['cu', '17.0.5075.4', '5133577'], ['gdr', '17.0.1165.4', '5136058']), cve('CVE-4', 7.5, ['net', '4.8.9300.0', '5100000']));
const nov = doc(cve('CVE-0', 8.1, ['s25', '10.0.26100.33822', '5131080']), cve('CVE-5', 6.5, ['gdr', '17.0.1155.3', '5132748']));
const antwort = (j: unknown, status = 200) => ({ ok: status === 200, status, json: async () => j });
const msAbruf = (rufe: string[] = []) => async (url: string) => { rufe.push(url);
  if (url.endsWith('/updates')) return antwort({ value: [{ ID: '2026-Nov', InitialReleaseDate: '2026-11-10T08:00:00Z', CurrentReleaseDate: '2026-11-20T08:00:00Z' }, { ID: '2026-Dec', InitialReleaseDate: '2026-12-08T08:00:00Z', CurrentReleaseDate: '2026-12-22T08:00:00Z' }, { ID: 'Mariner', InitialReleaseDate: '2026-12-09T08:00:00Z' }] });
  return antwort(url.endsWith('2026-Dec') ? dez : nov); };
const win = (build: string) => ({ art: 'windows' as const, build, server: true });

describe('v2043 Microsoft (MSRC)', () => {
  it('offen unter der behobenen Build, auf Stand ab ihr; Hotpatch zählt; andere Produkte nicht', () => {
    expect(msrcLage(dez, win('10.0.26100.33822')).map(a => [a.id, a.behoben, a.schwere])).toEqual([['CVE-1', '10.0.26100.34029 (KB5134635)', 'kritisch']]);
    expect(msrcLage(dez, win('10.0.26100.34029'))).toEqual([]);
    expect(msrcLage(dez, win('10.0.26100.33917'))).toEqual([]);
    expect(msrcLage(dez, { art: 'windows', build: '10.0.26100.7400', server: false }).map(a => a.id)).toEqual(['CVE-2']);
  });
  it('SQL Server: GDR- und CU-Linie getrennt', () => {
    expect(msrcLage(dez, { art: 'sql', build: '17.0.4025.3' }).map(a => a.behoben)).toEqual(['17.0.5075.4 (KB5133577)']);
    expect(msrcLage(dez, { art: 'sql', build: '17.0.1000.7' }).map(a => a.behoben)).toEqual(['17.0.1165.4 (KB5136058)']);
    expect(msrcLage(dez, { art: 'sql', build: '17.0.5075.4' })).toEqual([]);
    expect(() => msrcLage(dez, { art: 'sql', build: '17.0' })).toThrow('Build nicht lesbar');
  });
  it('geht Monate zurück, bis der Host auf Stand ist; unbekannte Version wird benannt statt als sicher gewertet', async () => {
    const rufe: string[] = [];
    const r = await msrc(msAbruf(rufe) as never, [win('10.0.26100.33800')]);
    expect(r.treffer[0]!.map(a => a.id)).toEqual(['CVE-1', 'CVE-0']);
    const kurz: string[] = []; expect((await msrc(msAbruf(kurz) as never, [win('10.0.26100.34029')])).treffer[0]).toEqual([]);
    expect(kurz.filter(u => u.includes('/cvrf/2026'))).toHaveLength(1);
    const alt = await msrc(msAbruf() as never, [win('10.0.17763.1000')]);
    expect(alt.treffer[0]).toEqual([]); expect(alt.hinweise[0]![0]).toContain('nicht mehr gepflegt');
  });
  it('Zwischenspeicher: gekürzt, gleiche Aussage, beim zweiten Lauf nur die Monatsliste', async () => {
    expect(msrcLage(msrcKurz(dez), win('10.0.26100.33822'))).toEqual(msrcLage(dez, win('10.0.26100.33822')));
    expect(JSON.stringify(msrcKurz(dez))).not.toContain('CVE-4');
    const o = await mkdtemp(path.join(tmpdir(), 'msrc-'));
    try {
      const a = await msrc(msAbruf() as never, [win('10.0.26100.33800')], msSpeicher(o)); const rufe: string[] = [];
      expect(await msrc(msAbruf(rufe) as never, [win('10.0.26100.33800')], msSpeicher(o))).toMatchObject({ treffer: a.treffer }); expect(rufe).toHaveLength(1);
      await msSpeicher(o).schreib('2026-Dec', '2026-12-23T08:00:00Z', '{}'); expect((await readdir(o)).filter(f => f.startsWith('2026-Dec'))).toHaveLength(1);
    } finally { await rm(o, { recursive: true, force: true }); }
  });
  it('liest Windows- und SQL-Stand; abgeschnittene Ausgabe ist ein Fehler', () => {
    expect(leseMsStand('WINDOWS=10.0.26100.33822|Server Core\r\nSQL=MSSQLSERVER|17.0.4025.3\r\nENDE\r\n')).toEqual({ windows: win('10.0.26100.33822'), sql: [{ instanz: 'MSSQLSERVER', build: '17.0.4025.3' }] });
    expect(leseMsStand('WINDOWS=10.0.26200.7500|Client\nENDE').windows.server).toBe(false);
    expect(() => leseMsStand('WINDOWS=10.0.26100.33822|Server')).toThrow(); expect(() => leseMsStand('WINDOWS=10.0.26100.1|Server\nSQL=X|\nENDE')).toThrow();
    expect(MS_STAND_SKRIPT.join('\n')).not.toMatch(/Set-|New-|Remove-|Start-|Stop-Service|Invoke-/);
    expect(leseLinuxSql('install ok installed|17.0.4025.3-1')).toBe('17.0.4025.3'); expect(leseLinuxSql('')).toBeUndefined(); expect(leseLinuxSql('deinstall ok config-files|17.0.4025.3-1')).toBeUndefined();
  });
  it('nicht lesbarer Host: Windows mit Grund, bekannter SQL Server bleibt stehen', async () => {
    const r = await microsoftBestand({ windows: ['sql01', 'dc01'], linux: ['lnx'], aus: h => h === 'dc01', bekannteSql: [{ host: 'sql01', name: 'sql-server-mssqlserver' }, { host: 'lnx', name: 'sql-server' }], ausfuehren: async () => ({ code: 255, stdout: '', stderr: 'No route to host' }) });
    expect(r.map(x => [x.host, x.name, x.fehler])).toEqual([['sql01', 'windows', 'No route to host'], ['sql01', 'sql-server-mssqlserver', 'No route to host'], ['dc01', 'windows', 'VM ist ausgeschaltet'], ['lnx', 'sql-server', 'No route to host']]);
  });
});

describe('v2043 Geräte und Alfred selbst', () => {
  it('Geräte aus der CMDB: Konsole, Router, übrige gesammelt mit Grund', () => {
    const g = geraeteBestand([{ name: 'UDMPRO', status: 'active', sourceSkill: 'unifi', attributes: { model: 'UDMPRO', version: '6.0.13.36383' } }, { name: 'AP', status: 'active', sourceSkill: 'unifi', attributes: { model: 'U7PRO', version: '8.7' } },
      { name: 'alt', status: 'unknown', sourceSkill: 'unifi', attributes: { model: 'U7PG2' } }, { name: 'MT', status: 'active', sourceSkill: 'mikrotik', attributes: { version: '7.25 (stable)' } }, { name: 'pf', status: 'active', sourceSkill: 'pfsense', attributes: {} }]);
    expect(g.map(x => [x.host, x.version, x.cpe.length, !!x.fehler])).toEqual([['UDMPRO', '6.0.13.36383', 1, false], ['MT', '7.25', 1, false], ['pf', undefined, 2, true], ['UniFi', undefined, 0, true]]);
  });
  it('npm-Bestand mit verschachtelten und Alias-Paketen, ohne eigene; App-Liste', async () => {
    const j = JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0' }, 'node_modules/a/node_modules/@x/b': { version: '2.0.0' }, 'node_modules/c': { name: 'echt', version: '3.0.0' }, 'node_modules/@madh-io/alfred-ai': { version: '9.9.9' } } });
    expect(leseNpmBestand(j).map(p => `${p.name}@${p.version}`)).toEqual(['a@1.0.0', '@x/b@2.0.0', 'echt@3.0.0']);
    expect(() => leseNpmBestand('{}')).toThrow(); expect(() => leseAppBestand('[]')).toThrow();
    const o = await mkdtemp(path.join(tmpdir(), 'eigen-')); const b = path.join(o, 'node_modules/@madh-io/alfred-ai/bundle');
    try {
      await mkdir(b, { recursive: true }); await writeFile(path.join(o, 'node_modules/.package-lock.json'), j); await writeFile(path.join(b, '../package.json'), '{"version":"0.19.0"}');
      const e = await eigenerBestand(b); expect(e[0]).toMatchObject({ version: '0.19.0' }); expect(e[0]!.pakete).toHaveLength(3); expect(e[1]!.fehler).toContain('nicht lesbar');
    } finally { await rm(o, { recursive: true, force: true }); }
  });
  it('OSV-Sammelabfrage: fehlende Antworten sind ein Fehler, nie „sicher“', async () => {
    await expect(osvPakete((async () => antwort({ results: [{}] })) as never, [{ oekosystem: 'npm', name: 'a', version: '1' }, { oekosystem: 'npm', name: 'b', version: '1' }])).rejects.toThrow('1 von 2');
  });
  it('OSV nennt mehrere Zweige → behobene Version ist die nächsthöhere (Realfall ws 8.21.0 → „5.2.8“)', async () => {
    const lies = async (eco: string, version: string) => (await osv((async () => antwort({ vulns: [{ id: 'CVE-1', affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '5.2.8' }] }, { events: [{ introduced: '8.0.0' }, { fixed: '9.0.0' }, { fixed: '8.21.4' }] }] }] }] })) as never, eco, 'ws', version))[0]!.behoben;
    expect(await lies('npm', '8.21.0')).toBe('8.21.4'); expect(await lies('npm', '5.0.0')).toBe('5.2.8'); expect(await lies('npm', '9.5.0')).toBeUndefined();
    // Debian-Versionen (Epoche, Revision) sind so nicht vergleichbar
    expect(await lies('Debian:12', '1:9.2-1')).toBe('5.2.8');
  });
  it('Mail-Regel: nur die feste Aktion, Unbekanntes ist ungültig', () => {
    expect(parseMailRegel('{"from":"no-reply@bitwarden.com","aktion":"schwachstellen"}')).toMatchObject({ aktion: 'schwachstellen' });
    expect(parseMailRegel('{"from":"x@y.z","aktion":"loeschen"}')).toBeNull();
  });
});

describe('v2043 im Lauf', () => {
  const deps = (mehr: Partial<LaufDeps>, msAus = false): LaufDeps => ({ container: [], hosts: [], erreichbar: () => false, pause: async () => undefined, ...mehr,
    abruf: (async (url: string) => {
      if (url.includes('msrc')) return msAus ? antwort({}, 503) : msAbruf()(url);
      if (url.includes('nvd')) return antwort({ totalResults: 1, vulnerabilities: [{ cve: { id: 'CVE-9', descriptions: [], configurations: [{ nodes: [{ cpeMatch: [{ vulnerable: true, criteria: 'cpe:2.3:o:mikrotik:routeros:*:*:*:*:*:*:*:*', versionEndExcluding: '7.26' }] }] }] } }] });
      if (url.endsWith('/querybatch')) return antwort({ results: [{ vulns: [{ id: 'GHSA-1' }] }, {}] });
      if (url.endsWith('/query')) return antwort({ vulns: [{ id: 'GHSA-1', aliases: ['CVE-7'], database_specific: { severity: 'HIGH' }, affected: [{ ranges: [{ events: [{ fixed: '1.0.1' }] }] }] }] });
      return antwort(url.includes('epss') ? { data: [] } : { vulnerabilities: [] });
    }) as never });
  const microsoft: LaufDeps['microsoft'] = [{ host: 'dc01', name: 'windows', anwendung: 'Windows', stand: win('10.0.26100.33822') }, { host: 'dc02', name: 'windows', anwendung: 'Windows', fehler: 'aus' }];
  it('je Quelle eigene Zeilen mit Befund', async () => {
    const r = await schwachstellenLauf(deps({ microsoft, geraete: [{ host: 'MT', name: 'routeros', anwendung: 'RouterOS', version: '7.25', cpe: ['o:mikrotik:routeros'] }],
      eigene: [{ host: 'Alfred', name: 'server', anwendung: 'Alfred-Server', pakete: [{ oekosystem: 'npm', name: 'a', version: '1.0.0' }, { oekosystem: 'npm', name: 'b', version: '1.0.0' }] }] }));
    const k = new Map(r.komponenten.map(x => [x.schluessel, x]));
    expect(k.get('dc01/windows')).toMatchObject({ geprueft: ['msrc'], quellenFehler: false }); expect(k.get('dc01/windows')!.treffer[0]).toMatchObject({ id: 'CVE-1', stufe: 'kritisch' });
    expect(k.get('dc02/windows')).toMatchObject({ geprueft: [], quellenFehler: true, nichtGeprueft: ['Stand nicht lesbar: aus'] });
    expect(k.get('MT/routeros')!.treffer[0]).toMatchObject({ id: 'CVE-9', behoben: '7.26' });
    expect(k.get('Alfred/server')!.treffer).toHaveLength(1);
    expect(befunde(r.komponenten).find(b => b.bereich === 'dc01')!.text).toContain('Windows 10.0.26100.33822: 1 kritisch');
  });
  it('MSRC nicht erreichbar → nicht geprüft und quellenFehler, nie „sicher“', async () => {
    const r = await schwachstellenLauf(deps({ microsoft }, true));
    expect(r.komponenten[0]).toMatchObject({ geprueft: [], quellenFehler: true }); expect(r.komponenten[0]!.nichtGeprueft[0]).toContain('503');
  });
});

describe('v2059 GitLab', () => {
  it('Paketstand: Community und Enterprise, entfernt, unlesbar', () => {
    expect(leseGitlab('gitlab-ce|install ok installed|18.5.0-ce.0;')).toEqual({ version: '18.5.0', ausgabe: 'ce' });
    expect(leseGitlab('gitlab-ce|deinstall ok config-files|17.0.0-ce.0;gitlab-ee|hold ok installed|18.5.1-ee.0;')).toEqual({ version: '18.5.1', ausgabe: 'ee' });
    expect(leseGitlab('')).toBeUndefined(); expect(() => leseGitlab('gitlab-ce|install ok installed|kaputt;')).toThrow('nicht lesbar');
  });
  it('nur Hosts mit GitLab; bekannter Host bleibt bei Lesefehler mit Grund stehen', async () => {
    const r = await gitlabBestand({ linux: ['git', 'web', 'altgit'], bekannt: ['altgit'], erreichbar: h => h === 'git', ausfuehren: async h => (h === 'altgit' ? { code: 255, stdout: '', stderr: 'No route to host' } : { code: 0, stdout: h === 'git' ? 'gitlab-ce|install ok installed|18.5.0-ce.0;' : '', stderr: '' }) });
    expect(r.map(x => [x.host, x.anwendung, x.version, x.ohneAusgabe, x.erreichbar, x.fehler])).toEqual([['git', 'GitLab CE', '18.5.0', 'enterprise', true, undefined], ['altgit', 'GitLab', undefined, undefined, false, 'No route to host']]);
  });
  it('Community Edition: nur für Enterprise genannte Lücken entfallen, gemeinsame und unklare bleiben', async () => {
    const m = (ausgabe: string, bis: string) => ({ vulnerable: true, criteria: `cpe:2.3:a:gitlab:gitlab:*:*:*:*:${ausgabe}:*:*:*`, versionStartIncluding: '17.8.0', versionEndExcluding: bis });
    const cve = (id: string, ...cpeMatch: unknown[]) => ({ cve: { id, published: '2026-12-01T00:00:00', configurations: cpeMatch.length ? [{ nodes: [{ cpeMatch }] }] : undefined } });
    const liste = [cve('CVE-1', m('enterprise', '19.3.6')), cve('CVE-2', m('enterprise', '19.3.6'), m('community', '18.11.9')), cve('CVE-3', m('*', '19.3.6')), cve('CVE-4'), cve('CVE-5', m('community', '18.2.0'))];
    const abruf = (async () => ({ ok: true, status: 200, json: async () => ({ totalResults: liste.length, vulnerabilities: liste }) })) as never;
    const lies = async (ohneAusgabe?: string) => (await nvdCpe(abruf, 'a:gitlab:gitlab', '18.5.0', undefined, ohneAusgabe ? { ohneAusgabe } : {})).map(a => [a.id, a.behoben]);
    expect(await lies('enterprise')).toEqual([['CVE-2', '18.11.9'], ['CVE-3', '19.3.6'], ['CVE-4', undefined]]);
    expect((await lies()).map(x => x[0])).toEqual(['CVE-1', 'CVE-2', 'CVE-3', 'CVE-4']);
  });
});
