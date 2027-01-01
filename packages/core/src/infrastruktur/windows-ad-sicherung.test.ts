import { describe, it, expect } from 'vitest';
import { sicherungStatusSkript, sicherungJetztSkript, katalogWiederherstellenSkript, leseSicherungsVersionen, neueSicherung, vssAuffaellig, sicherungStatusText, type SicherungStatusRoh } from './windows-ad-sicherung.js';
import { WindowsAdSkill } from './windows-ad-skill.js';
import { leseWinSicherung } from './sammler-windows.js';
import { ueberwachungsBefunde } from './bericht.js';
import { aktionsArt } from './change-schritte.js';
import { WIN_SICHERUNG, windowsBefehlsklasse } from '../fernzugriff/regeln.js';

const version = (id: string, was = 'Volume(s), File(s), Application(s), Bare Metal Recovery, System State') => `Backup time: x\r\nBackup target: Fixed Disk labeled S:\r\nVersion identifier: ${id}\r\nCan recover: ${was}\r\nSnapshot ID: {abc}\r\n\r\n`;
const liste = `wbadmin 1.0 - Backup command-line tool\r\n\r\n${version('12/05/2026-02:30')}${version('01/01/2027-19:10')}`;

describe('v2071 Systemstatus-Sicherung', () => {
  it('liest Versionen nach Zeit, nicht nach Reihenfolge, und verlangt den Systemstatus', () => {
    expect(leseSicherungsVersionen(version('01/01/2027-19:10') + version('12/05/2026-02:30')).map(v => v.zeit)).toEqual(['2026-12-05T02:30:00Z', '2027-01-01T19:10:00Z']);
    expect(neueSicherung(liste, '2027-01-01T19:10:40Z')?.id).toBe('01/01/2027-19:10');
    expect(neueSicherung(liste, '2027-01-01T20:00:00Z')).toBeUndefined();
    expect(neueSicherung(version('01/01/2027-19:10', 'Volume(s), File(s)'), '2027-01-01T19:10:00Z')).toBeUndefined();
  });

  it('Katalog wird nur mit Schalter, nur nach Absturz und mit Dateivergleich entfernt', () => {
    const s = sicherungJetztSkript({ laufwerk: 'S', katalogNeu: true });
    const pos = (t: string) => { const i = s.indexOf(t); expect(i, t).toBeGreaterThan(-1); return i; };
    expect(pos('(($p.katalogNeu -or $p.zielNeu) -and $ab -gt 0)')).toBeLessThan(pos('delete catalog'));
    expect(pos('$vorher = @(Dateien)')).toBeLessThan(pos('delete catalog'));
    // ohne zielNeu: eigener Zweig, Katalog entfernen, dann Dateivergleich, dann erneut sichern
    const zweig = s.slice(pos('\n  } else {\n')); const folge = ['delete catalog', '$nachher = @(Dateien)', '-cne', '$s = Sichere'].map(t => zweig.indexOf(t));
    expect(folge.every((x, i) => x > (i ? folge[i - 1]! : -1)), String(folge)).toBe(true);
    expect(s).not.toMatch(/Remove-Item|delete (backup|systemstatebackup)|-deleteOldest/i);
    expect(sicherungStatusSkript({ laufwerk: 'S' })).not.toMatch(/delete|restore|start systemstatebackup|Register-|Stop-/i);
    expect(katalogWiederherstellenSkript({ laufwerk: 'S' })).toContain('restore catalog');
  });

  it('v2073 Ablage neu: nur nach Absturz, umbenennen statt löschen, bei Misserfolg zurück', () => {
    const s = sicherungJetztSkript({ laufwerk: 'S', zielNeu: true });
    const pos = (t: string, ab = 0) => { const i = s.indexOf(t, ab); expect(i, t).toBeGreaterThan(-1); return i; };
    expect(pos('\nEngineAus')).toBeLessThan(pos('\n$s = Sichere'));
    const um = pos('Rename-Item -LiteralPath $w -NewName $abgelegt');
    expect(pos('-lt 15GB')).toBeLessThan(um); expect(pos('$vorher = @(Dateien)')).toBeLessThan(um);
    expect(pos('} catch {', um)).toBeLessThan(pos("-NewName 'WindowsImageBackup'", um));
    expect(s).not.toMatch(/Remove-Item|delete (backup|systemstatebackup)|-deleteOldest/i);
    const status = sicherungStatusSkript({ laufwerk: 'S' });
    expect(status.indexOf('if ($offen)')).toBeGreaterThan(-1);
    expect(status.indexOf('if ($offen)')).toBeLessThan(status.indexOf('get versions'));
  });

  it('v2073 Skill: Zustand der Ablage kommt im Fehler und im Erfolg an; beide Schalter zusammen abgelehnt', async () => {
    const skill = (roh: unknown) => new WindowsAdSkill({ skript: async () => ({ code: 0, stdout: `ALFRED-AD ${JSON.stringify(roh)}`, stderr: '' }) } as never);
    const ruf = (roh: unknown, mehr: object = {}) => skill(roh).execute({ action: 'sicherung_jetzt', zugang: 'dc02', laufwerk: 'S', ablage_neu_bei_absturz: true, ...mehr }, { ausChange: true } as never);
    const f = await ruf({ fehler: 'auch mit leerer Ablage gescheitert; alte Ablage zurückbenannt, 28 Dateien unverändert' });
    expect(f.success).toBe(false); expect(f.error).toContain('28 Dateien unverändert');
    const ok = await ruf({ beginn: '2027-01-01T19:10:30Z', katalogNeu: true, unveraendert: 28, abgelegt: 'WindowsImageBackup-alt-20270101-191000', versionen: liste, versionenCode: 0, freiGb: 30 });
    expect(ok.display).toContain('S:\\WindowsImageBackup-alt-20270101-191000');
    expect((await ruf({}, { katalog_neu_bei_absturz: true })).success).toBe(false);
  });

  it('Skill: alte Version gilt nicht als Beleg, Katalog-Rückweg nur im Change, Status ist lesend', async () => {
    const gesehen: string[] = [];
    const skill = (roh: unknown) => new WindowsAdSkill({ skript: async (_z: string, befehl: string) => { gesehen.push(befehl); return { code: 0, stdout: `ALFRED-AD ${JSON.stringify(roh)}`, stderr: '' }; } } as never);
    const roh = { beginn: '2027-01-01T20:00:00Z', katalogNeu: true, unveraendert: 42, versionen: liste, versionenCode: 0, freiGb: 30 };
    const alt = await skill(roh).execute({ action: 'sicherung_jetzt', zugang: 'dc02', laufwerk: 'S' }, { ausChange: true } as never);
    expect(alt.success).toBe(false); expect(alt.error).toContain('keine neue Version mit Systemstatus');
    const neu = await skill({ ...roh, beginn: '2027-01-01T19:10:30Z' }).execute({ action: 'sicherung_jetzt', zugang: 'dc02', laufwerk: 'S:', katalog_neu_bei_absturz: true }, { ausChange: true } as never);
    expect(neu.display).toContain('SYSTEMSTATUS_GESICHERT dc02'); expect(neu.display).toContain('42 vorhandene Sicherungsdateien unverändert');
    const n = gesehen.length;
    expect((await skill(roh).execute({ action: 'sicherung_katalog_wiederherstellen', zugang: 'dc02', laufwerk: 'S' }, {} as never)).success).toBe(false);
    expect(gesehen).toHaveLength(n);
    expect(aktionsArt('windows_ad', 'sicherung_status')).toBe('lesen');
    expect(aktionsArt('windows_ad', 'sicherung_katalog_wiederherstellen')).toBe('aendern');
  });

  it('Statustext: Fehler nach dem letzten Erfolg und Alter entscheiden', () => {
    const roh: SicherungStatusRoh = { jetzt: '2027-01-01T20:00:00Z', erfolg: '2027-01-01T19:30:00Z', fehler: null, abstuerze: { anzahl: 0 }, versionen: liste, versionenCode: 0,
      writer: "Writer name: 'NTDS'\r\n   Writer Id: {b}\r\n   State: [1] Stable\r\n   Last error: No error\r\n\r\nWriter name: 'DFS Replication service writer'\r\n   State: [8] Failed\r\n", dateien: { anzahl: 5, gib: 20 }, freiGb: 30 };
    expect(sicherungStatusText('dc02', roh).urteil).toBe('SICHERUNG_OK');
    expect(vssAuffaellig(roh.writer)).toEqual({ anzahl: 2, auffaellig: ['DFS Replication service writer [8]'] });
    expect(sicherungStatusText('dc02', { ...roh, fehler: { id: 546, zeit: '2027-01-01T19:40:00Z' } }).urteil).toBe('SICHERUNG_GESCHEITERT');
    expect(sicherungStatusText('dc02', { ...roh, jetzt: '2027-01-05T20:00:00Z' }).urteil).toBe('SICHERUNG_ALT');
    expect(sicherungStatusText('dc02', { ...roh, versionen: '', abstuerze: { anzahl: 9 } }).urteil).toBe('SICHERUNG_GESCHEITERT');
    const offen = sicherungStatusText('dc02', { ...roh, versionen: '', versionenCode: null, abstuerze: { anzahl: 9 }, abgelegt: ['WindowsImageBackup-alt-1'] });
    expect(offen.urteil).toBe('SICHERUNG_GESCHEITERT'); expect(offen.text).toContain('Versionsliste: nicht abgefragt'); expect(offen.text).toContain('beiseitegelegt: WindowsImageBackup-alt-1');
  });

  it('Überwachung: fester Lesebefehl, kein Befund ohne Aufgabe, hoch bei altem oder gescheitertem Stand', () => {
    expect(windowsBefehlsklasse(WIN_SICHERUNG)).toBe('lesen');
    expect(leseWinSicherung('{"Da":false}')).toBeUndefined();
    const b = (x: object) => ueberwachungsBefunde('dc02', { systemsicherung: leseWinSicherung(JSON.stringify({ Da: true, ...x })) }, new Date('2027-01-01T20:00:00Z')).map(a => `${a.schwere}|${a.schluessel}`);
    const k = 'ueberwachung:dc02:systemsicherung';
    expect(b({ Erfolg: '2027-01-01T02:40:00', Fehler: '2026-12-06T02:30:00' })).toEqual([]);
    expect(b({ Erfolg: '2026-12-05T02:40:00', Fehler: '2027-01-01T02:30:00' })).toEqual([`hoch|${k}`]);
    expect(b({ Erfolg: '2026-12-05T02:40:00', Fehler: null })).toEqual([`hoch|${k}`]);
    expect(b({ Erfolg: '2026-12-31T02:40:00', Fehler: '2027-01-01T02:30:00' })).toEqual([`mittel|${k}`]);
    expect(b({ Erfolg: null, Fehler: null })).toEqual([`mittel|${k}`]);
  });
});
