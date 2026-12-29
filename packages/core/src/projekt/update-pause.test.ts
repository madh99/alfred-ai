import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { UpdatePause, UPDATE_PAUSE_MS } from './update-pause.js';
import { GeraeteGateway } from '../geraete/gateway.js';

const V = (n: number) => `0.19.0-jarvis.${n}`;

describe('v2057 Update-Pause vor dem nächsten Folgeauftrag', () => {
  const aufbau = () => { let t = 1_000; const p = new UpdatePause(V(2057), () => t); return { p, vor: (ms: number) => { t += ms; } }; };

  it('aktuelles oder neueres Gerät: keine Pause', () => {
    const { p } = aufbau();
    expect(p.pruefe({ id: 'mac', version: V(2057), beschaeftigt: false })).toBe('weiter');
    expect(p.pruefe({ id: 'mac', version: V(2058), beschaeftigt: false })).toBe('weiter');
    expect(p.wartet('mac')).toBe(false);
  });

  it('Realfall MacBook (2053, Server neuer): einmal anstoßen, warten, nach dem Update weiter', () => {
    const { p, vor } = aufbau();
    expect(p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: false })).toBe('anstossen');
    expect(p.wartet('mac')).toBe(true);
    vor(60_000);
    expect(p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: false })).toBe('warten');
    vor(60_000);
    expect(p.pruefe({ id: 'mac', version: V(2057), beschaeftigt: false })).toBe('weiter');
    expect(p.wartet('mac')).toBe(false);
  });

  it('Update klappt nicht: nach der Grenze startet der Auftrag, weitere Aufträge warten nicht noch einmal', () => {
    const { p, vor } = aufbau();
    p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: false });
    vor(UPDATE_PAUSE_MS);
    expect(p.wartet('mac')).toBe(false);
    expect(p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: false })).toBe('aufgegeben');
    expect(p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: false })).toBe('weiter');
    expect(p.pruefe({ id: 'vm', version: V(2053), beschaeftigt: false })).toBe('anstossen'); // anderes Gerät unberührt
  });

  it('keine Pause, wenn auf dem Gerät ein anderes Projekt läuft (Update käme ohnehin nicht dran) oder die Version unbekannt ist', () => {
    const { p } = aufbau();
    expect(p.pruefe({ id: 'mac', version: V(2053), beschaeftigt: true })).toBe('weiter');
    expect(p.pruefe({ id: 'mac', version: '', beschaeftigt: false })).toBe('weiter');
    expect(p.pruefe({ id: 'mac', version: undefined, beschaeftigt: false })).toBe('weiter');
    expect(p.pruefe({ id: 'iphone', version: 'app-1.97.0', beschaeftigt: false })).toBe('weiter');
    expect(new UpdatePause('jarvis').pruefe({ id: 'mac', version: V(2053), beschaeftigt: false })).toBe('weiter');
  });
});

describe('v2057 Gateway: Gerät zum Update anstoßen', () => {
  it('schickt das Willkommen mit der Serverversion erneut; ohne Verbindung false', () => {
    const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const gw = new GeraeteGateway({ logger, repo: {}, skillRegistry: {}, serverVersion: V(2057), ownerUserId: () => 'o', transferOrdner: path.join(os.tmpdir(), 'alfred-test-transfers') } as never);
    const gesendet: Array<{ typ: string; serverVersion?: string }> = [];
    const ws = { readyState: 1, OPEN: 1, send: (s: string) => { gesendet.push(JSON.parse(s)); } };
    (gw as unknown as { verbindungen: Map<string, unknown> }).verbindungen.set('g1', { eintrag: { id: 'g1', name: 'MacBook', manifest: { satellitVersion: V(2053) } }, ws, skillName: 'geraet_macbook', offen: new Map() });
    expect(gw.satellitVersion('g1')).toBe(V(2053));
    expect(gw.updateAnstossen('g1')).toBe(true);
    expect(gesendet).toMatchObject([{ typ: 'willkommen', serverVersion: V(2057) }]);
    expect(gw.updateAnstossen('weg')).toBe(false);
    expect(gw.satellitVersion('weg')).toBeUndefined();
  });
});
