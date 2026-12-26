import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { angabeInsArchiv, keineAusnahmeBekannt, appleStand, archivInfoAus, archivPfad, ascAus, ascToken, uploadFehlerArt, verschluesselungUebernehmen, exportFehler, exportOptionen, teamErmitteln } from './satellit-testflight.js';
import { brewArt, installBefehl, installieren, pruefeInstallation } from './satellit-installieren.js';
import { ergaenzterPfad } from './satellit-pfad.js';
import { argumenteFuer } from './satellit-auftrag.js';

const zugang = { schluesselPfad: '/Users/x/geheim/AuthKey_ABC.p8', keyId: 'ABC123DEFG', issuerId: '11111111-2222' };

describe('v2034 TestFlight am Gerät', () => {
  it('asc.env: Anführungszeichen, export, $HOME; unvollständig → undefined', () => {
    expect(ascAus('export ASC_KEY_PATH="$HOME/k.p8"\nASC_KEY_ID=K\nASC_ISSUER_ID=\'I\'', '/Users/x')).toEqual({ schluesselPfad: '/Users/x/k.p8', keyId: 'K', issuerId: 'I' });
    expect(ascAus('ASC_KEY_ID=K')).toBeUndefined();
  });
  it('Anmeldung: gültige ES256-Signatur, höchstens 10 Minuten', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const [k, n, s] = ascToken(zugang, privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, 1000).split('.');
    expect(verify('sha256', Buffer.from(`${k}.${n}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s!, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(n!, 'base64url').toString())).toMatchObject({ iat: 1000, exp: 1600, aud: 'appstoreconnect-v1' });
  });
  it('Archiv nur im Projekt, auch hinter einem Link', () => {
    const t = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'tf-')));
    try {
      mkdirSync(path.join(t, 'p', 'B', 'a.xcarchive'), { recursive: true }); mkdirSync(path.join(t, 'fremd.xcarchive'));
      expect(archivPfad(path.join(t, 'p'), 'B/a.xcarchive')).toEqual({ pfad: path.join(t, 'p', 'B', 'a.xcarchive') });
      expect(archivPfad(path.join(t, 'p'), '../fremd.xcarchive')).toHaveProperty('fehler');
      expect(archivPfad(path.join(t, 'p'), 'B')).toHaveProperty('fehler');
      let link = true; try { symlinkSync(path.join(t, 'fremd.xcarchive'), path.join(t, 'p', 'l.xcarchive'), 'junction'); } catch { link = false; }
      if (link) expect(archivPfad(path.join(t, 'p'), 'l.xcarchive')).toHaveProperty('fehler');
    } finally { rmSync(t, { recursive: true, force: true }); }
  });
  it('Angaben im Archiv und Exportoptionen', () => {
    const i = archivInfoAus(JSON.stringify({ ApplicationProperties: { CFBundleIdentifier: 'com.x.y', CFBundleShortVersionString: '1.0', CFBundleVersion: 2, Team: '' } }));
    expect(i).toEqual({ bundle: 'com.x.y', version: '1.0', build: '2' });
    expect(archivInfoAus('{"ApplicationProperties":{}}')).toBeUndefined();
    expect(exportOptionen('ABCDE12345')).toMatch(/app-store-connect[\s\S]*upload[\s\S]*ABCDE12345/);
    expect(() => exportOptionen('<x>')).toThrow();
  });
  it('Stand bei Apple: keine App, kein Build, in Verarbeitung; Anmeldefehler wird nicht verschluckt', async () => {
    const i = { bundle: 'com.x.y', version: '1.0', build: '2', erstellt: Date.parse('2026-12-25T10:00:00Z') };
    const mit = (apps: unknown[], builds: unknown[]) => async (p: string) => ({ status: 200, json: { data: p.startsWith('/v1/apps') ? apps : builds } });
    const app = { id: '1', attributes: { bundleId: 'com.x.y' } };
    expect((await appleStand(i, mit([{ id: '9', attributes: { bundleId: 'com.x.y.z' } }], []))).stand).toBe('keine_app');
    expect((await appleStand(i, mit([app], []))).stand).toBe('fehlt');
    const build = (uploadedDate?: string) => [{ id: 'b', attributes: { processingState: 'VALID', uploadedDate } }];
    expect((await appleStand(i, mit([app], build('2026-12-25T11:30:00+01:00')))).stand).toBe('VALID');
    expect((await appleStand(i, mit([app], build('2026-12-20T11:00:00Z')))).stand).toBe('vergeben'); // alter Upload mit derselben Nummer
    expect((await appleStand({ ...i, erstellt: undefined }, mit([app], build('2026-12-25T11:30:00Z')))).stand).toBe('vergeben');
    expect(uploadFehlerArt(null, '')).toBe('netz');
    expect(uploadFehlerArt(70, 'error: PLA Update available')).toBe('konto');
    expect(uploadFehlerArt(70, 'ITMS-90683')).toBe('sonst');
    await expect(appleStand(i, async () => ({ status: 401, json: { errors: [{ title: 'NOT_AUTHORIZED' }] } }))).rejects.toThrow(/401.*NOT_AUTHORIZED/);
    expect(await teamErmitteln(i, zugang, async () => ({ status: 200, json: { data: [{ id: 'x', attributes: { identifier: 'com.x.y', seedId: 'ABCDE12345' } }] } }))).toBe('ABCDE12345');
  });
  it('v2037 Verschlüsselungsangabe: nur die eigene frühere Antwort „false“ wird übernommen', async () => {
    const i = { bundle: 'com.x.y', version: '1.0', build: '4', erstellt: Date.parse('2026-12-25T10:00:00Z') };
    const b = (id: string, tag: string, wert: boolean | null) => ({ id, attributes: { version: id, processingState: 'VALID', uploadedDate: `2026-12-${tag}T11:00:00Z`, usesNonExemptEncryption: wert } });
    const lauf = async (eigener: unknown, frueher: unknown[], status = 200) => {
      const geaendert: Array<{ pfad: string; inhalt: unknown }> = [];
      const r = await verschluesselungUebernehmen(i, async (p, aendern) => {
        if (aendern) { geaendert.push({ pfad: p, inhalt: aendern }); return { status, json: {} }; }
        return { status: 200, json: { data: p.startsWith('/v1/apps') ? [{ id: '1', attributes: { bundleId: 'com.x.y' } }] : p.includes('filter[version]') ? [eigener] : [eigener, ...frueher] } };
      });
      return { r, geaendert };
    };
    const a = await lauf(b('4', '25', null), [b('2', '20', true), b('3', '24', false)]);
    expect(a.r).toEqual({ angabe: 'uebernommen', ausBuild: '3' });
    expect(a.geaendert).toEqual([{ pfad: '/v1/builds/4', inhalt: { data: { type: 'builds', id: '4', attributes: { usesNonExemptEncryption: false } } } }]);
    for (const [eigener, frueher, soll] of [
      [b('4', '25', false), [b('3', '24', false)], 'vorhanden'],
      [b('4', '25', null), [], 'offen'], // erste Antwort gibt immer der Owner
      [b('4', '25', null), [b('3', '24', null)], 'offen'],
      [b('4', '25', null), [b('2', '20', false), b('3', '24', true)], 'offen'], // zuletzt „ja“: Apple verlangt Unterlagen
      [b('4', '25', null), [b('5', '26', false)], 'offen'], // jüngerer Build ist keine frühere Antwort
    ] as const) { const x = await lauf(eigener, [...frueher]); expect(x.r.angabe).toBe(soll); expect(x.geaendert).toHaveLength(0); }
    await expect(lauf(b('4', '25', null), [b('3', '24', false)], 403)).rejects.toThrow(/403/);
  });
  it('v2049 Angabe vor dem Upload: nur wenn die jüngste Antwort „nein“ war', async () => {
    const i = { bundle: 'com.x.y', version: '1.0', build: '5' };
    const b = (tag: string, wert: boolean | null) => ({ id: tag, attributes: { uploadedDate: `2026-12-${tag}T11:00:00Z`, usesNonExemptEncryption: wert } });
    const mit = (builds: unknown[], apps: unknown[] = [{ id: '1', attributes: { bundleId: 'com.x.y' } }]) => keineAusnahmeBekannt(i, async p => ({ status: 200, json: { data: p.startsWith('/v1/apps') ? apps : builds } }));
    expect(await mit([b('25', null), b('24', false), b('20', true)])).toBe(true);
    expect(await mit([b('20', false), b('24', true)])).toBe(false);
    expect(await mit([b('24', null)])).toBe(false); expect(await mit([])).toBe(false); expect(await mit([b('24', false)], [])).toBe(false);
  });
  it('v2049 Eintrag ins Archiv: fehlende Angabe ergänzen, vorhandene nie ändern', () => {
    const t = mkdtempSync(path.join(os.tmpdir(), 'tf-'));
    try {
      const app = path.join(t, 'a.xcarchive', 'Products', 'Applications', 'Spiel.app'); mkdirSync(app, { recursive: true }); writeFileSync(path.join(app, 'Info.plist'), 'x');
      const rufe: string[][] = [];
      expect(angabeInsArchiv(path.join(t, 'a.xcarchive'), a => { rufe.push(a); return a[0] === '-insert'; })).toBe('eingetragen');
      expect(rufe[1]!.slice(0, 4)).toEqual(['-insert', 'ITSAppUsesNonExemptEncryption', '-bool', 'NO']);
      rufe.length = 0;
      expect(angabeInsArchiv(path.join(t, 'a.xcarchive'), a => { rufe.push(a); return true; })).toBe('vorhanden'); expect(rufe).toHaveLength(1);
      expect(angabeInsArchiv(path.join(t, 'fehlt.xcarchive'), () => true)).toBe('nicht');
    } finally { rmSync(t, { recursive: true, force: true }); }
  });
  it('Fehlertext ohne Schlüsselpfad und Kennungen', () => {
    const t = exportFehler(`error: exportArchive ${zugang.schluesselPfad} ${zugang.keyId} ${zugang.issuerId} No profiles`, zugang);
    expect(t).toContain('No profiles');
    for (const g of [zugang.schluesselPfad, zugang.keyId, zugang.issuerId]) expect(t).not.toContain(g);
  });
});

describe('v2034 Installieren und Suchpfad', () => {
  it('brew-cask und apple nur am Mac, keine fremden Quellen', () => {
    expect(installBefehl('brew-cask', 'blender', 'darwin')).toEqual({ cmd: 'brew', args: ['install', '--cask', 'blender'] });
    expect(installBefehl('brew-cask', 'blender', 'linux')).toBeNull();
    expect(installBefehl('apple', 'rosetta', 'darwin')!.cmd).toBe('/usr/sbin/softwareupdate');
    expect(pruefeInstallation('apple', 'xcode')).toMatch(/nur das Paket rosetta/);
    expect(pruefeInstallation('brew', 'fremd/tap/x')).toMatch(/keine fremden Quellen/);
  });
  it('brew info entscheidet über Formel, Programm oder unbekannt', async () => {
    expect(brewArt('{"formulae":[{}],"casks":[]}')).toBe('brew');
    expect(brewArt('{"formulae":[],"casks":[{}]}')).toBe('brew-cask');
    expect(brewArt('Error')).toBeUndefined();
    if (process.platform !== 'win32') expect((await installieren('brew', 'gibtsnicht', { brewInfo: () => '' })).ausgabe).toMatch(/gibt es kein Paket/);
  });
  it('Homebrew kommt hinten an den Suchpfad des Dienstes', () => {
    const da = (p: string) => p === '/opt/homebrew/bin' || p === '/usr/local/bin';
    expect(ergaenzterPfad('/usr/bin:/bin', { home: '/Users/x', plattform: 'darwin', existiert: da })).toBe('/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin');
    expect(ergaenzterPfad('/opt/homebrew/bin:/bin', { home: '/Users/x', plattform: 'darwin', existiert: da })).toBe('/opt/homebrew/bin:/bin:/usr/local/bin');
    expect(ergaenzterPfad('C:\\a;C:\\b', { plattform: 'win32', existiert: () => true })).toBe('C:\\a;C:\\b');
  });
  it('Autopilot sperrt Veröffentlichen technisch, ohne Autopilot bleibt alles wie bisher', () => {
    const a = argumenteFuer({ prompt: 'x', nurLesen: false, autopilot: true, sudoSperre: true });
    expect(a).toEqual(expect.arrayContaining(['Bash(sudo:*)', 'Bash(npm publish:*)', 'Bash(gh repo create:*)']));
    expect(a.filter(x => x === '--disallowedTools')).toHaveLength(1);
    expect(argumenteFuer({ prompt: 'x', nurLesen: false })).not.toContain('--disallowedTools');
  });
});
