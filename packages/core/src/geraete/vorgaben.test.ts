import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { npmGrund, schreibeVorgaben, tarballPaket } from './aktualisierung.js';

const eintrag = (name: string, inhalt: string) => { const d = Buffer.from(inhalt); const k = Buffer.alloc(512); k.write(name, 0); k.write(d.length.toString(8).padStart(11, '0') + '\0', 124); return Buffer.concat([k, d, Buffer.alloc((512 - d.length % 512) % 512)]); };
const tar = (...e: Buffer[]) => gzipSync(Buffer.concat([...e, Buffer.alloc(1024)]));
let o: string;
beforeEach(() => { o = mkdtempSync(path.join(tmpdir(), 'vorgaben-')); }); afterEach(() => rmSync(o, { recursive: true, force: true }));

describe('v2045 — Paket-Vorgaben beim Selbstupdate', () => {
  it('liest package.json hinter anderen Dateien und übernimmt overrides in den Installationsordner', () => {
    const t = path.join(o, 'a.tgz'); writeFileSync(t, tar(eintrag('package/bundle/index.js', 'x'.repeat(1500)), eintrag('package/leer', ''), eintrag('package/package.json', JSON.stringify({ name: 'a', version: '1.0.0', overrides: { ccxt: { ws: '^8.23.4' } } }))));
    expect(tarballPaket(t).version).toBe('1.0.0');
    const z = path.join(o, 'z'); mkdirSync(z); schreibeVorgaben(t, z);
    expect(JSON.parse(readFileSync(path.join(z, 'package.json'), 'utf8'))).toEqual({ private: true, overrides: { ccxt: { ws: '^8.23.4' } } });
  });
  it('ohne Vorgaben keine Datei; Tarball ohne package.json ist ein Fehler', () => {
    const t = path.join(o, 'b.tgz'); writeFileSync(t, tar(eintrag('package/package.json', '{"name":"b"}'))); schreibeVorgaben(t, o); expect(existsSync(path.join(o, 'package.json'))).toBe(false);
    writeFileSync(t, tar(eintrag('package/x', '1'))); expect(() => tarballPaket(t)).toThrow('keine package.json');
  });
  it('Fehlergrund statt npm-Hinweisen', () => {
    expect(npmGrund('npm error code 1\nnpm error command failed\nnpm notice New version\nnpm notice\nnpm error A complete log of this run can be found in: x\n')).toBe('npm error code 1 | npm error command failed');
  });
  it('die eigene Paketdatei nennt die nötigen Vorgaben, dieselben wie das Projekt', () => {
    const cli = JSON.parse(readFileSync(new URL('../../../cli/package.json', import.meta.url), 'utf8')) as { overrides: Record<string, unknown> };
    const wurzel = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8')) as { pnpm: { overrides: Record<string, string> } };
    for (const n of ['request', 'unzipper', 'basic-ftp', 'domutils']) { expect(cli.overrides[n]).toBeTruthy(); expect(wurzel.pnpm.overrides[n]).toBe(cli.overrides[n]); }
  });
});
