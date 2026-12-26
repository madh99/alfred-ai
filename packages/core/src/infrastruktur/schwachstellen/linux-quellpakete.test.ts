import { describe, it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { vergleicheDeb } from './debian-version.js';
import { cvss3Wert } from './cvss.js';
import { lesePackages, paketlisten, quellpaket, quellpaketDienst, type QuellListe } from './quellpakete.js';
import { osvKernel, osvLinux, type Abruf } from './quellen.js';
import { schwachstellenLauf } from './lauf.js';
import { befunde, VORLAGEN_HOST } from './bewertung.js';

const PACKAGES = `Package: libssl3t64
Source: openssl
Version: 3.0.13-0ubuntu3.9

Package: libgcc-s1
Source: gcc-14 (14.2.0-4ubuntu2~24.04)
Version: 14.2.0-4ubuntu2~24.04.1

Package: linux-image-virtual
Source: linux-meta
Version: 6.8.0.90.95

Package: bash
Version: 5.2.21-2ubuntu4
`;
const liste = (): QuellListe => { const l: QuellListe = new Map(); lesePackages(PACKAGES, l); return l; };

describe('v2046 Debian-Versionen', () => {
  it('Epoche, Revision, Tilde, Zusätze', () => {
    const kleiner: Array<[string, string]> = [['1.0~rc1', '1.0'], ['3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.10'], ['3.5.1-1', '3.5.1-1+deb13u1'], ['2:1.0', '3:0.1'], ['9.9', '1:0.1'], ['6.8.0-60.63', '6.8.0-90.9999'], ['3.0.17-1~deb12u3', '3.0.17-1']];
    for (const [a, b] of kleiner) { expect(vergleicheDeb(a, b), `${a} < ${b}`).toBeLessThan(0); expect(vergleicheDeb(b, a)).toBeGreaterThan(0); }
    expect(vergleicheDeb('1.02-1', '1.2-1')).toBe(0);
  });
  it('CVSS-3-Grundwert wie die amtlichen Beispiele', () => {
    expect(cvss3Wert('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
    expect(cvss3Wert('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H')).toBe(10);
    expect(cvss3Wert('CVSS:3.0/AV:N/AC:L/PR:L/UI:N/S:C/C:L/I:L/A:N')).toBe(6.4); // CVE-2013-1937
    expect(cvss3Wert('CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:H/A:H')).toBe(7.8);
    expect(cvss3Wert('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N')).toBe(0);
    expect(cvss3Wert('CVSS:4.0/AV:N')).toBeUndefined();
    expect(cvss3Wert('CVSS:3.1/AV:N')).toBeUndefined();
  });
});

describe('v2046 Quellpakete', () => {
  it('Binärpaket → Quellpaket, abweichende Quellversion, Kernel, Fremdpaket', () => {
    const l = liste();
    expect(quellpaket(l, 'libssl3t64:amd64', '3.0.13-0ubuntu3.5')).toEqual({ name: 'openssl', version: '3.0.13-0ubuntu3.5' });
    expect(quellpaket(l, 'libgcc-s1', '14.2.0-4ubuntu2~24.04.1')).toEqual({ name: 'gcc-14', version: '14.2.0-4ubuntu2~24.04' });
    expect(quellpaket(l, 'linux-image-virtual', '6.8.0.60.61')).toEqual({ name: 'linux', version: '6.8.0-60.9999' });
    expect(quellpaket(l, 'linux-image-6.8.0-60-generic', '6.8.0-60.63')).toEqual({ name: 'linux', version: '6.8.0-60.63' });
    expect(quellpaket(l, 'bash', '5.2.21-2ubuntu4')).toEqual({ name: 'bash', version: '5.2.21-2ubuntu4' });
    expect(quellpaket(l, 'pve-manager', '9.0')).toBeUndefined();
    expect(paketlisten({ id: 'debian', version: '12.8' })).toEqual(['https://deb.debian.org/debian/dists/bookworm/main/binary-amd64/Packages.gz']);
    expect(paketlisten({ id: 'rocky', version: '9' })).toBeUndefined();
  });
  it('Zwischenspeicher: einmal laden; unvollständige Liste ist ein Fehler', async () => {
    const ordner = await mkdtemp(path.join(os.tmpdir(), 'alfred-qp-'));
    try {
      let n = 0; const viele = Array.from({ length: 1200 }, (_, i) => `Package: p${i}\nVersion: 1\n`).join('\n') + '\n' + PACKAGES;
      const d = { id: 'debian', version: '12' };
      expect((await quellpaketDienst(ordner, async () => { n++; return gzipSync(viele); })(d))!.get('libssl3t64')).toEqual({ q: 'openssl' });
      expect((await quellpaketDienst(ordner, async () => { n++; throw new Error('aus'); })(d))!.size).toBe(1204);
      expect(n).toBe(1);
      await expect(quellpaketDienst(ordner, async () => gzipSync(PACKAGES))({ id: 'debian', version: '13' })).rejects.toThrow('unvollständig');
    } finally { await rm(ordner, { recursive: true, force: true }); }
  });
});

const V = (id: string, fixed: string | undefined, o: Record<string, unknown> = {}) => ({ id, upstream: [id.replace(/^(UBUNTU|DEBIAN)-/, '')], severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
  affected: [{ package: { ecosystem: 'Ubuntu:22.04:LTS', name: 'openssl' }, ranges: [{ events: [{ fixed: '1.1' }] }] }, { package: { ecosystem: 'Ubuntu:24.04:LTS', name: 'openssl' }, ranges: [{ events: [{ introduced: '0' }, ...(fixed ? [{ fixed }] : [])] }] }], ...o });
const antwort = (j: unknown) => ({ ok: true, status: 200, json: async () => j });

describe('v2046 OSV für Debian/Ubuntu', () => {
  const VULNS = [V('UBUNTU-CVE-2026-1', '3.0.13-0ubuntu3.6'), V('UBUNTU-CVE-2026-2', undefined), V('UBUNTU-CVE-2026-3', '3.0.13-0ubuntu3.99'), { ...V('USN-1-1', '3.0.13-0ubuntu3.6'), upstream: ['CVE-2026-1', 'UBUNTU-CVE-2026-1'] }];
  it('CVE-Nummer aus der Kennung, Fix nur aus dieser Ausgabe, Grenze durch das ausstehende Update, Sammelmeldung nicht doppelt, Folgeseiten', async () => {
    const rufe: string[] = [];
    const abruf: Abruf = async (_u, i) => { rufe.push(i!.body!); return antwort(rufe.length === 1 ? { vulns: VULNS.slice(0, 2), next_page_token: 'x' } : { vulns: VULNS.slice(2) }); };
    const r = await osvLinux(abruf, 'Ubuntu:24.04:LTS', 'openssl', '3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.9');
    expect(rufe).toHaveLength(2); expect(rufe[1]).toContain('page_token');
    expect(r.map(x => x.id)).toEqual(['CVE-2026-1']);
    expect(r[0]).toMatchObject({ cvss: 9.8, schwere: 'kritisch', behoben: '3.0.13-0ubuntu3.6' });
  });
  it('Kernel: Differenz der Kennungen statt Volltexte, Folgeseiten, Speicher je Version', async () => {
    const rufe: Array<{ version: string; page_token?: string }> = [];
    const a: Abruf = async (u, i) => {
      expect(u).toContain('querybatch'); const q = (JSON.parse(i!.body!) as { queries: typeof rufe }).queries[0]!; rufe.push(q);
      return antwort({ results: [q.version === '1' ? (q.page_token ? { vulns: [{ id: 'UBUNTU-CVE-2026-8' }, { id: 'USN-9-1' }] } : { vulns: [{ id: 'UBUNTU-CVE-2026-7' }], next_page_token: 'n' }) : { vulns: [{ id: 'UBUNTU-CVE-2026-7' }] }] });
    };
    const sp = new Map<string, Promise<Set<string>>>();
    expect((await osvKernel(a, 'Ubuntu:24.04:LTS', '1', undefined, sp)).map(x => [x.id, x.behoben])).toEqual([['CVE-2026-8', 'neuerer Kernel']]);
    expect((await osvKernel(a, 'Ubuntu:24.04:LTS', '1', '2', sp)).map(x => x.behoben)).toEqual(['2']);
    expect(rufe.map(q => q.version)).toEqual(['1', '1', '999999', '2']);
  });
  const abruf: Abruf = async (u, i) => {
    if (u.includes('querybatch')) return antwort({ results: (JSON.parse(i!.body!) as { queries: Array<{ package: { name: string } }> }).queries.map(q => (q.package.name === 'openssl' ? { vulns: [{}] } : {})) });
    if (u.includes('osv.dev')) return antwort({ vulns: (JSON.parse(i!.body!) as { package: { name: string } }).package.name === 'openssl' ? VULNS : [] });
    if (u.includes('first.org')) return antwort({ data: [] });
    return antwort({ vulnerabilities: [{ cveID: 'CVE-2026-1', dateAdded: '2026-12-01' }] });
  };
  const ub = { id: 'ubuntu', version: '24.04' };
  it('Realfall 26.12.: ausstehendes libssl3t64 am Host wird über openssl bewertet und KEV greift', async () => {
    const r = await schwachstellenLauf({ container: [], abruf, erreichbar: () => false, quellpakete: async () => liste(),
      hosts: [{ host: 'h', os: ub, sicherheit: [{ paket: 'libssl3t64', alt: '3.0.13-0ubuntu3.5', neu: '3.0.13-0ubuntu3.9' }, { paket: 'bash', alt: '5.2.21-2ubuntu3', neu: '5.2.21-2ubuntu4' }] }] });
    const k = r.komponenten[0]!;
    expect(k.treffer.map(t => [t.paket, t.id, t.stufe, !!t.kev])).toEqual([['openssl', 'CVE-2026-1', 'kritisch', true]]);
    expect(k.nichtGeprueft).toEqual(['Sicherheitsupdate ausstehend, OSV nennt dazu keine CVE: bash']);
    const aus = await schwachstellenLauf({ container: [], abruf, erreichbar: () => false, quellpakete: async () => { throw new Error('HTTP 503'); }, hosts: [{ host: 'h', os: ub, sicherheit: [{ paket: 'libssl3t64', alt: '1', neu: '2' }] }] });
    expect(aus.komponenten[0]).toMatchObject({ quellenFehler: true, geprueft: [] });
  });
  it('VM-Vorlagen: eigene Zeile je Vorlage, ohne Liste ehrlich „nicht geprüft“, nie ein Befund', async () => {
    const z = { host: VORLAGEN_HOST, anwendung: 'VM-Vorlage' };
    const r = await schwachstellenLauf({ container: [], hosts: [], abruf, erreichbar: () => false, quellpakete: async () => liste(), vorlagen: [
      { ...z, name: 'ubuntu', os: ub, pakete: [{ name: 'libssl3t64:amd64', version: '3.0.13-0ubuntu3.5' }, { name: 'libssl3t64', version: '3.0.13-0ubuntu3.5' }, { name: 'bash', version: '5.2.21-2ubuntu4' }, { name: 'fremd', version: '1' }] },
      { ...z, name: 'rocky', hinweis: 'keine Paketliste vom Herausgeber' }, { ...z, name: 'weg', fehler: 'HTTP 404' }] });
    const [u, ro, w] = r.komponenten;
    expect(u!.treffer.map(t => t.id)).toEqual(['CVE-2026-1', 'CVE-2026-3']); // 3.99 ist veröffentlicht, die Vorlage hat es nicht
    expect(u!.treffer[0]).toMatchObject({ basis: true, stufe: 'kritisch' });
    expect(u!.nichtGeprueft.join()).toContain('1 von 4 Paketen');
    expect(ro).toMatchObject({ nichtGeprueft: ['keine Paketliste vom Herausgeber'], geprueft: [], quellenFehler: false });
    expect(w).toMatchObject({ quellenFehler: true });
    expect(befunde(r.komponenten)).toEqual([]);
  });
});
