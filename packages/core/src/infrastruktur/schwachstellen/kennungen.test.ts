import { describe, it, expect } from 'vitest';
import { nvdCpe } from './quellen.js';
import { ANWENDUNGEN } from './zuordnung.js';
import { schwachstellenLauf } from './lauf.js';

const cve = (id: string, published: string, produkt: string, ...b: Array<[string, string]>) => ({ cve: { id, published, configurations: [{ nodes: [{ cpeMatch: b.map(([von, bis]) => ({ vulnerable: true, criteria: `cpe:2.3:a:${produkt}:*:*:*:*:*:*:*:*`, versionStartIncluding: von, versionEndIncluding: bis })) }] }] } });
const alt = [cve('CVE-A', '2026-04-21T10:00:00.000', 'oracle:mysql', ['8.0.0', '8.0.45'], ['8.4.0', '8.4.8'])];
const neu = ['CVE-B', 'CVE-C', 'CVE-D'].map(id => cve(id, '2026-10-20T10:00:00.000', 'oracle:mysql_server', ['8.4.0', '8.4.12'], ['9.7.0', '9.7.3']));
const abruf = (rufe: string[] = [], ausfall = false) => (async (url: string) => { rufe.push(url); const u = decodeURIComponent(url);
  if (!u.includes('nvd.nist')) return { ok: true, status: 200, json: async () => ({ data: [], vulnerabilities: [] }) };
  if (ausfall && u.includes('mysql_server')) return { ok: false, status: 503, json: async () => ({}) };
  const l = u.includes('oracle:mysql_server&') ? neu : u.includes('oracle:mysql&') ? alt : []; return { ok: true, status: 200, json: async () => ({ totalResults: l.length, vulnerabilities: l }) }; }) as never;
const MYSQL = ['oracle:mysql', 'oracle:mysql_server'];

describe('v2044 — NVD-Kennungen', () => {
  it('mehrere Kennungen eines Produkts werden gemeinsam ausgewertet (Realfall MySQL: seit Sommer 2026 mysql_server)', async () => {
    const lies = async (v: string) => (await nvdCpe(abruf(), MYSQL, v)).map(a => a.id);
    expect(await lies('8.4.7')).toEqual(['CVE-A', 'CVE-B', 'CVE-C', 'CVE-D']);
    expect(await lies('8.4.10')).toEqual(['CVE-B', 'CVE-C', 'CVE-D']); expect(await lies('8.4.13')).toEqual([]);
    await expect(nvdCpe(abruf([], true), MYSQL, '8.4.7')).rejects.toThrow('503');
  });
  it('nicht mehr genannter Zweig: Hinweis statt „keine Lücken“ (Realfall MySQL 8.0.46)', async () => {
    const h = async (v: string) => { const l: string[] = []; await nvdCpe(abruf(), MYSQL, v, undefined, { hinweise: l }); return l; };
    expect((await h('8.0.46'))[0]).toContain('Zweig 8.0'); expect((await h('8.0.46'))[0]).toContain('3 neuere');
    expect(await h('8.4.13')).toEqual([]); expect(await h('9.7.4')).toEqual([]);
  });
  it('im Lauf: je Kennung mit Abstand, Hinweis steht bei der Komponente, geprüft bleibt geprüft', async () => {
    const rufe: string[] = []; const pausen: number[] = [];
    const r = await schwachstellenLauf({ container: [{ host: 'h', name: 'db', image: 'mysql:8.0.46' }], hosts: [], erreichbar: () => false, pause: async (ms: number) => { pausen.push(ms); }, abruf: abruf(rufe) } as never);
    expect(rufe.filter(u => u.includes('nvd.nist'))).toHaveLength(2); expect(pausen.some(p => p > 6000)).toBe(true); expect(r.abfragen.nvd).toBe(2);
    expect(r.komponenten[0]!.nichtGeprueft.some(x => x.includes('Zweig 8.0'))).toBe(true); expect(r.komponenten[0]!.geprueft).toContain('nvd');
  });
  it('umbenannte Produkte: aktuelle Kennung ist dabei', () => {
    expect(ANWENDUNGEN['mysql']!.cpe).toContain('oracle:mysql_server'); expect(ANWENDUNGEN['nginx']!.cpe).toContain('f5:nginx_open_source'); expect(ANWENDUNGEN['chainguard/nginx']!.cpe).toContain('f5:nginx_open_source');
    expect(ANWENDUNGEN['matrixdotorg/synapse']!.cpe).toContain('element:synapse');
  });
});
