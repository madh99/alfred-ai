import { describe, it, expect } from 'vitest';
import { standardErlaubt, faelligMitRegel, regelText } from '../vorgaenge/regeln.js';
import { karteFuer } from '../vorgaenge/karte.js';
import { standardAnwenden, nachpruefungFaellig, type StandardDeps } from '../vorgaenge/standardreaktion.js';
import { leseSperre } from '../message-pipeline.js';

const NIEDRIG = { quelle: 'energie', gegenstand: 'hausbatterie:niedrig', titel: 'Hausbatterie niedrig (12 %)' };

describe('v2039 — „Jedes Mal fragen“ wirkt', () => {
  it('überspringt Haltefrist und „nie“, lässt Sofortiges unverändert', () => {
    expect(faelligMitRegel('warten', 'immer_fragen')).toBe('faellig');
    expect(faelligMitRegel('nie', 'immer_fragen')).toBe('faellig');
    expect(faelligMitRegel('sofort', 'immer_fragen')).toBe('sofort');
  });
  it('ohne Regel bleibt alles wie bisher; eine Standardreaktion wartet die Haltefrist ab', () => {
    expect(faelligMitRegel('warten', undefined)).toBe('warten');
    expect(faelligMitRegel('nie', 'stumm')).toBe('nie');
    expect(faelligMitRegel('warten', 'standard_option')).toBe('warten');
    expect(faelligMitRegel('nie', 'standard_option', true)).toBe('faellig');
  });
});

describe('v2039 — was Alfred selbst entscheiden darf', () => {
  const s = { quelle: 'energie', gegenstand: 'hausbatterie:niedrig' };
  it('nur schließen als „kein Problem“, zurückstellen und nur lesend untersuchen', () => {
    expect(standardErlaubt(s, { art: 'kein_problem' })).toBe('schliessen');
    expect(standardErlaubt(s, { spaeterStunden: 72 })).toBe('spaeter');
    expect(standardErlaubt(s, { auftrag: 'x', lesend: true })).toBe('untersuchen');
    expect(standardErlaubt(s, { auftrag: 'Lade die Batterie' })).toBeNull();
    expect(standardErlaubt(s, { art: 'behoben' })).toBeNull();
    expect(standardErlaubt(s, { art: 'kein_problem', kuenftig: 'stumm' })).toBeNull();
    expect(standardErlaubt(s, {})).toBeNull();
  });
  it('nie bei Sicherheit, Abwesenheit, offenem Auto, Alfreds eigenem Zustand; Host-Ausfall nie selbst schließen', () => {
    for (const x of [
      { quelle: 'haus', gegenstand: 'haus:rauch:binary_sensor.x' }, { quelle: 'haus', gegenstand: 'haus:co:binary_sensor.x' }, { quelle: 'haus', gegenstand: 'haus:wasser:binary_sensor.x' },
      { quelle: 'haus', gegenstand: 'haus:alarm:x' }, { quelle: 'haus', gegenstand: 'haus:abwesenheit' }, { quelle: 'haus', gegenstand: 'haus:offen-bei-abwesenheit:binary_sensor.x' },
      { quelle: 'bmw', gegenstand: 'fahrzeug:unverriegelt' }, { quelle: 'bmw', gegenstand: 'tuer:offen' }, { quelle: 'lebenszeichen', gegenstand: 'job:x' },
    ]) for (const o of [{ art: 'kein_problem' }, { spaeterStunden: 24 }, { auftrag: 'x', lesend: true }]) expect(standardErlaubt(x, o), `${x.gegenstand} ${JSON.stringify(o)}`).toBeNull();
    expect(standardErlaubt({ quelle: 'infra', gegenstand: 'proxmox:pve1:offline' }, { art: 'kein_problem' })).toBeNull();
    expect(standardErlaubt({ quelle: 'infra', gegenstand: 'proxmox:pve1:offline' }, { auftrag: 'x', lesend: true })).toBe('untersuchen');
  });
  it('die Karte kennzeichnet nur diese Möglichkeiten', () => {
    expect(karteFuer(NIEDRIG).optionen.filter(o => o.standard).map(o => o.text)).toEqual(['Auf Sonne warten']);
    expect(karteFuer({ quelle: 'haus', gegenstand: 'haus:rauch:binary_sensor.x', titel: 'Rauch' }).optionen.some(o => o.standard)).toBe(false);
  });
  it('steht als Satz unter „Regeln“', () => {
    expect(regelText({ titel: 'Hausbatterie niedrig', wirkung: 'standard_option', wert: 'Auf Sonne warten' })).toBe('Hausbatterie niedrig: Alfred macht das künftig selbst: „Auf Sonne warten“');
  });
});

describe('v2039 — Standardreaktion anwenden', () => {
  const lauf = (schonUntersucht = false) => {
    const p: string[] = [];
    const d: StandardDeps = {
      schliessen: async (_i, e) => { p.push(`schliessen:${e}`); }, zurueckstellen: async (_i, bis) => { p.push(`bis:${bis}`); },
      schritt: async (_i, _t, x) => { p.push(`schritt:${x.wirkung}`); }, schonUntersucht: async () => schonUntersucht, untersuche: (_i, a) => { p.push(`untersuche:${a.slice(0, 11)}`); },
    };
    return { p, d };
  };
  const regel = (wert: string, x: object = {}) => ({ id: 'r1', wirkung: 'standard_option', herkunft: 'owner', wert, ...x });
  const jetzt = Date.parse('2026-12-26T08:00:00Z');

  it('schließt mit Schritt und erkennbarem Ergebnis', async () => {
    const { p, d } = lauf();
    expect(await standardAnwenden(regel('Auf Sonne warten'), NIEDRIG, 'v1', d, jetzt)).toBe('schliessen');
    expect(p).toEqual(['schritt:schliessen', 'schliessen:Standardreaktion: Auf Sonne warten']);
  });
  it('stellt zurück', async () => {
    const { p, d } = lauf();
    const b = { quelle: 'sensorbatterien', gegenstand: 'sensorbatterie:sensor.x:niedrig', titel: 'Batterie' };
    expect(await standardAnwenden(regel('In einer Woche wieder erinnern'), b, 'v1', d, jetzt)).toBe('spaeter');
    expect(p[1]).toBe('bis:2027-01-02T08:00:00.000Z');
  });
  it('untersucht höchstens einmal am Tag', async () => {
    const b = { quelle: 'licht', gegenstand: 'licht:lange-an:light.x', titel: 'Licht' };
    const w = 'Nein: Alfred Automation und Melder prüfen lassen';
    const a = lauf(); expect(await standardAnwenden(regel(w), b, 'v1', a.d, jetzt)).toBe('untersuchen'); expect(a.p).toEqual(['schritt:untersuchen', 'untersuche:Untersuche ']);
    const z = lauf(true); expect(await standardAnwenden(regel(w), b, 'v1', z.d, jetzt)).toBe('gefragt'); expect(z.p).toEqual(['schritt:gefragt']);
  });
  it('fragt, wenn die Möglichkeit fehlt, eine Wirkung hätte, oder die Regel nicht vom Owner stammt', async () => {
    for (const r of [regel('gibt es nicht'), regel('Aus dem Netz laden, wenn der Strom günstig ist'), regel('Auf Sonne warten', { herkunft: 'alfred' })]) {
      const { p, d } = lauf(); expect(await standardAnwenden(r, NIEDRIG, 'v1', d, jetzt)).toBe('gefragt'); expect(p).toEqual(['schritt:gefragt']);
    }
  });
  it('prüft einen Tag später nach, aber nur eigene Abschlüsse', () => {
    const v = (x: object) => ({ status: 'erledigt', ergebnis: 'Standardreaktion: Auf Sonne warten', aktualisiert: '2026-12-25T07:00:00Z', ...x });
    expect(nachpruefungFaellig(v({}), jetzt)).toBe(true);
    expect(nachpruefungFaellig(v({ aktualisiert: '2026-12-25T09:00:00Z' }), jetzt)).toBe(false);
    expect(nachpruefungFaellig(v({ ergebnis: 'Kein Problem' }), jetzt)).toBe(false);
    expect(nachpruefungFaellig(v({ status: 'offen' }), jetzt)).toBe(false);
    expect(nachpruefungFaellig(null, jetzt)).toBe(false);
  });
});

describe('v2039 — Nur-Lese-Runde', () => {
  it('lässt Leseaktionen durch und sperrt alles andere', () => {
    expect(leseSperre('homeassistant', { action: 'state', entityId: 'light.x' })).toBeNull();
    expect(leseSperre('proxmox', { action: 'list_vms' })).toBeNull();
    expect(leseSperre('weather', { location: 'Wien' })).toBeNull();
    for (const [w, e] of [['homeassistant', { action: 'turn_on', entityId: 'light.x' }], ['homeassistant', {}], ['proxmox', { action: 'stop_vm' }], ['shell', { command: 'ls' }], ['fernzugriff', { action: 'lesen' }], ['homeassistant', undefined]] as const) expect(leseSperre(w, e), w).toBeTruthy();
  });
});
