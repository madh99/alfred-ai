import { describe, it, expect } from 'vitest';
import { ramAusBestand, ramAusWerten, ramAbgleich, ramMeldung, ramStufe, type RamBelegung } from './arbeitsspeicher.js';
import { leseRam } from './sammler.js';
import { gleicherAlarmTitel, infraAlertSchluessel } from '../ereignisse/befunde.js';

const G = 1024 ** 3;
const host = (prozent: number, name = 'docker-ops-01'): RamBelegung => ({ host: name, prozent, belegt: prozent * G / 100, gesamt: G });

describe('v2011 Arbeitsspeicher aus dem Gast', () => {
  it('Realfälle 23.12.: Proxmox über 92 %, im Gast unauffällig', () => {
    const dockerhost = ramAusBestand('dockerhost', { ram_used: 2794217472, ram_total: 12465041408 }, 'a1')!;
    const dc01 = ramAusBestand('dc01', { ram_used: 1717129216, ram_total: 4253048832 })!;
    const authProxy = ramAusBestand('authProxy', { ram_used: 442798080, ram_total: 1986502656 })!;
    expect([dockerhost, dc01, authProxy].map(b => b.prozent)).toEqual([22, 40, 22]);
    expect(dockerhost.assetId).toBe('a1');
    expect(ramAbgleich([dockerhost, dc01, authProxy], [], new Map()).neu).toEqual([]);
  });

  it('verfügbar geht vor belegt; Unlesbares ergibt keine Aussage', () => {
    expect(ramAusWerten('h', 1000, 900, 700)!.prozent).toBe(30);
    expect(ramAusWerten('h', 1000, 900)!.prozent).toBe(90);
    expect(ramAusWerten('h', '1000', '950')!.prozent).toBe(95);
    for (const [g, b] of [[0, 1], [undefined, 1], [1000, undefined], [1000, 1200], [1000, null]]) expect(ramAusWerten('h', g, b)).toBeUndefined();
    expect(ramAusBestand('h', null)).toBeUndefined();
    expect(ramAusBestand('h', {})).toBeUndefined();
    expect(leseRam('       total used free shared buff/cache available\nMem: 8000 1200 1100 13 5700 6600')).toEqual({ gesamt: 8000, belegt: 1200, verfuegbar: 6600 });
  });

  it('neu, fortschreiben nur bei Änderung, hochstufen, erledigen erst unter 85 %', () => {
    expect([89, 90, 96, 97].map(ramStufe)).toEqual([undefined, 'warnung', 'warnung', 'kritisch']);
    const neu = ramAbgleich([host(92)], [], new Map()).neu[0]!;
    expect(neu).toMatchObject({ titel: 'arbeitsspeicher: docker-ops-01 RAM 92 % belegt', schwere: 'medium' });
    const offen = [{ id: 'i1', title: neu.titel }];
    const letzte = new Map([['docker-ops-01', 92]]);
    expect(ramAbgleich([host(92)], offen, letzte)).toEqual({ neu: [], fortschreiben: [], erledigen: [] });
    const hoch = ramAbgleich([host(98)], offen, letzte).fortschreiben[0]!;
    expect(hoch.hochgestuft).toBe(true);
    expect(hoch.titel).toMatch(/RAM 98 % belegt$/);
    expect(ramAbgleich([host(87)], offen, letzte)).toEqual({ neu: [], fortschreiben: [], erledigen: [] });
    expect(ramAbgleich([host(84)], offen, letzte).erledigen.map(e => e.id)).toEqual(['i1']);
    expect(ramAbgleich([], offen, letzte).erledigen).toEqual([]);
    expect(ramAbgleich([host(92, 'docker-ops-011')], offen, new Map()).neu).toHaveLength(1);
  });

  it('Befund-Schlüssel ohne Messwert', () => {
    expect(infraAlertSchluessel({ source: 'arbeitsspeicher', message: ramMeldung(host(92, 'dc01')) })).toBe('arbeitsspeicher:dc01');
  });
});

describe('v2011 Zuordnung Alarm → Incident über den Gegenstand', () => {
  it('Realfall: sqladm25 trifft nicht den Incident von authProxy, gleiche VM mit anderem Wert schon', () => {
    const passt = gleicherAlarmTitel({ source: 'proxmox', message: 'sqladm25 RAM usage 100.4%' })!;
    expect(passt('proxmox: authProxy RAM usage 100.4%')).toBe(false);
    expect(passt('proxmox: sqladm25 RAM usage 96.0%')).toBe(true);
    expect(passt('proxmox: sqladm25 disk usage 96.0%')).toBe(false);
    expect(passt('RAM-Auslastung sqladm25')).toBe(false);
  });
  it('UniFi-Gerät über den Zustand hinweg; ohne festen Gegenstand bleibt der Wortvergleich', () => {
    expect(gleicherAlarmTitel({ source: 'unifi', message: 'Device "UDMPRO" is not connected (state: 5)' })!('unifi: Device "UDMPRO" is not connected (state: 0)')).toBe(true);
    expect(gleicherAlarmTitel({ source: 'homeassistant', message: '1 newly unavailable entities: X' })).toBeUndefined();
    expect(gleicherAlarmTitel({ source: 'proxmox', message: 'Health check failed: timeout' })).toBeUndefined();
  });
});
