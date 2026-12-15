import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FernzugriffSkill, dateiAblegenFehler, type FernzugriffRepo } from './fernzugriff-skill.js';
import type { Fernzugang } from '@alfred/storage';
import type { SkillContext } from '@alfred/types';

// v2003 — Datei aus dem Übergabeordner des Servers hashgeprüft auf einen Linux-Zugang (Realfall linoraOS 581e0985)
const ctx = { userId: 'owner', platform: 'api', chatId: 'c1', ausChange: true } as unknown as SkillContext;
const INHALT = Buffer.from('ZIP-INHALT '.repeat(500));
const HASH = createHash('sha256').update(INHALT).digest('hex');

async function welt(o: { zielHash?: string; zielSchon?: string; frei?: number; nachMv?: string } = {}) {
  const ordner = await mkdtemp(path.join(tmpdir(), 'uebergabe-'));
  await writeFile(path.join(ordner, 'site.zip'), INHALT);
  const z = (name: string, system?: 'windows'): Fernzugang => ({ id: name, userId: 'owner', name, host: '10.0.0.1', port: 22, benutzer: 'alfred', schluesselPfad: '/k', hostSchluessel: 'x', status: 'aktiv', erstellt: 't', geaendert: 't', ...(system ? { system } : {}) } as Fernzugang);
  const zugaenge = [z('web'), z('win', 'windows')];
  const repo = { liste: async () => zugaenge, finde: async (_u: string, n: string) => zugaenge.find(x => x.name === n) ?? null, merkeErgebnis: async () => undefined, setzeStatus: async () => undefined } as unknown as FernzugriffRepo;
  const befehle: string[] = [];
  const gesendet: Array<{ b: string; lokal: string }> = [];
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', hostSchluesselGeaendert: false });
  const skill = new FernzugriffSkill({
    repo, owner: () => 'owner', istOwner: () => true, bestaetigung: async () => true,
    keyscan: async () => '', schluessel: async () => ({ pfad: '/k', oeffentlich: 'k', neu: false }),
    uebergabeOrdner: ordner,
    ssh: async (_ziel, b) => {
      befehle.push(b);
      if (b.includes('df -B1')) return ok(`${o.zielSchon ? `${o.zielSchon}\n` : ''}${o.frei ?? 50_000_000_000}\n`);
      if (b.includes('stat -c %s')) return ok(`${INHALT.length}\n${o.zielHash ?? HASH}\n`);
      if (b.includes('test ! -e')) return ok(`${o.nachMv ?? HASH}\n`);
      return ok('');
    },
    dateiSenden: async (_z, b, lokal) => { gesendet.push({ b, lokal }); return ok(''); },
  });
  return { skill, befehle, gesendet, ordner };
}
const P = { action: 'datei_ablegen', datei: 'site.zip', ziel: 'web', ziel_pfad: '/srv/linoraos', sha256: HASH };

describe('v2003 datei_ablegen', () => {
  it('nur in Changes; Eingaben geprüft (Dateiname ohne Pfad, Ziel nur Daten-Bereiche, sha256 Pflicht)', async () => {
    const w = await welt();
    expect((await w.skill.execute(P, { ...ctx, ausChange: false } as SkillContext)).error).toContain('nur als Schritt eines freigegebenen Changes');
    expect(dateiAblegenFehler(P)).toBeUndefined();
    for (const datei of ['../x.zip', 'a/b.zip', '.versteckt', '']) expect(dateiAblegenFehler({ ...P, datei }), datei).toContain('datei');
    for (const ziel_pfad of ['/tmp', '/etc/nginx', '/srv/../etc', 'srv/x', '/root/x']) expect(dateiAblegenFehler({ ...P, ziel_pfad }), ziel_pfad).toBeDefined();
    expect(dateiAblegenFehler({ ...P, sha256: undefined })).toContain('sha256');
    expect(w.skill.pruefeEingabe({ ...P, datei: '../etc/passwd' })).toContain('datei');
  });

  it('streamt in eine Teildatei, prüft Größe und Hash am Ziel und benennt erst danach um', async () => {
    const w = await welt();
    const r = await w.skill.execute(P, ctx);
    expect(r.display, String(r.error)).toContain('DATEI_ABGELEGT');
    expect(r.data).toMatchObject({ zustand: 'abgelegt', pfad: '/srv/linoraos/site.zip', sha256: HASH, bytes: INHALT.length });
    expect(w.gesendet).toHaveLength(1);
    expect(w.gesendet[0]!.lokal).toBe(path.join(w.ordner, 'site.zip'));
    expect(w.gesendet[0]!.b).toMatch(/^sudo -n sh -c .*cat > \/srv\/linoraos\/\.alfred-[0-9a-f]{12}\.part/);
    const pr = w.befehle.findIndex(b => b.includes('stat -c %s')), mv = w.befehle.findIndex(b => b.includes('mv -n'));
    expect(pr).toBeGreaterThan(-1);
    expect(mv).toBeGreaterThan(pr);
  });

  it('falscher erwarteter Hash → nichts übertragen, kein Befehl am Ziel', async () => {
    const w = await welt();
    const r = await w.skill.execute({ ...P, sha256: 'b'.repeat(64) }, ctx);
    expect(r.error).toContain('statt erwartet');
    expect(w.gesendet).toHaveLength(0);
    expect(w.befehle).toHaveLength(0);
  });

  it('am Ziel abweichend → Teildatei entfernt, nicht umbenannt', async () => {
    const w = await welt({ zielHash: 'f'.repeat(64) });
    const r = await w.skill.execute(P, ctx);
    expect(r.success).toBe(false);
    expect(r.error).toContain('am Ziel abweichend');
    expect(w.befehle.some(b => b.includes('mv -n'))).toBe(false);
    expect(w.befehle.some(b => /rm -f \/srv\/linoraos\/\.alfred-/.test(b))).toBe(true);
  });

  it('Umbenennen nicht belegt → Fehler und Teildatei entfernt', async () => {
    const w = await welt({ nachMv: 'c'.repeat(64) });
    const r = await w.skill.execute(P, ctx);
    expect(r.success).toBe(false);
    expect(r.error).toContain('nicht belegt');
    expect(w.befehle.some(b => /rm -f \/srv\/linoraos\/\.alfred-/.test(b))).toBe(true);
  });

  it('gleiche Datei schon da → nur Abnahme; andere Datei gleichen Namens → nie überschrieben; zu wenig Platz → Abbruch', async () => {
    const gleich = await welt({ zielSchon: HASH });
    const r = await gleich.skill.execute(P, ctx);
    expect(r.display).toContain('schon vorhanden');
    expect(gleich.gesendet).toHaveLength(0);
    expect((await (await welt({ zielSchon: 'a'.repeat(64) })).skill.execute(P, ctx)).error).toContain('nicht überschrieben');
    expect((await (await welt({ frei: 1000 })).skill.execute(P, ctx)).error).toContain('zu wenig Platz');
  });

  it('fehlende Datei, Unterordner, Windows-Ziel → Abbruch', async () => {
    const w = await welt();
    expect((await w.skill.execute({ ...P, datei: 'fehlt.zip' }, ctx)).error).toContain('nicht als reguläre Datei');
    await mkdir(path.join(w.ordner, 'ordner.zip'));
    expect((await w.skill.execute({ ...P, datei: 'ordner.zip' }, ctx)).error).toContain('nicht als reguläre Datei');
    expect((await w.skill.execute({ ...P, ziel: 'win' }, ctx)).error).toContain('kein Linux-Zugang');
  });

  it.skipIf(process.platform === 'win32')('symbolischer Link im Übergabeordner wird nicht übertragen', async () => {
    const w = await welt();
    await symlink('/etc/passwd', path.join(w.ordner, 'link.zip'));
    const r = await w.skill.execute({ ...P, datei: 'link.zip' }, ctx);
    expect(r.error).toContain('nicht als reguläre Datei');
    expect(w.gesendet).toHaveLength(0);
  });
});
