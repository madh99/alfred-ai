import { describe, expect, it } from 'vitest';
import { stabileReihe, werkzeugReiheAusText, WERKZEUG_RUHE_MS } from './message-pipeline.js';

const m = (...n: string[]) => n.map(name => ({ name }));
const namen = (x: Array<{ name: string }>) => x.map(y => y.name);

describe('v1724 K1b — Werkzeugliste eines Gesprächs nur erweitern', () => {
  const zul = m('infrastruktur', 'fernzugriff', 'proxmox', 'calculator', 'shell', 'weather', 'unifi');
  it('erste Nachricht: Auswahl unverändert', () => {
    expect(namen(stabileReihe(undefined, m('infrastruktur', 'fernzugriff'), zul, 0))).toEqual(['infrastruktur', 'fernzugriff']);
  });
  it('Folgenachricht: bisherige Reihenfolge bleibt, Neues hinten, nichts fällt weg', () => {
    const vorher = { namen: ['infrastruktur', 'fernzugriff', 'proxmox'], zuletzt: 1000 };
    const r = stabileReihe(vorher, m('calculator', 'infrastruktur', 'unifi'), zul, 2000);
    expect(namen(r)).toEqual(['infrastruktur', 'fernzugriff', 'proxmox', 'calculator', 'unifi', 'shell', 'weather']); // v2029: ab einem Drittel gleich alle
  });
  it('nicht mehr zulässige Werkzeuge (Rolle) fallen heraus', () => {
    const vorher = { namen: ['infrastruktur', 'shell', 'proxmox'], zuletzt: 1000 };
    const ohneShell = zul.filter(z => z.name !== 'shell');
    expect(namen(stabileReihe(vorher, m('infrastruktur'), ohneShell, 2000))).toEqual(['infrastruktur', 'proxmox']);
  });
  it('nach langer Ruhe beginnt die Reihe neu', () => {
    const vorher = { namen: ['infrastruktur', 'proxmox', 'unifi'], zuletzt: 0 };
    expect(namen(stabileReihe(vorher, m('weather'), zul, WERKZEUG_RUHE_MS + 1))).toEqual(['weather']);
  });
  it('v2029 — kleine Gespräche wachsen einzeln, ohne neues Werkzeug bleibt die Liste gleich', () => {
    expect(namen(stabileReihe({ namen: ['weather', 'unifi'], zuletzt: 0 }, m('shell'), zul, 1))).toEqual(['weather', 'unifi', 'shell']);
    expect(namen(stabileReihe({ namen: ['weather', 'unifi', 'shell'], zuletzt: 0 }, m('shell'), zul, 1))).toEqual(['weather', 'unifi', 'shell']);
  });
  it('v2029 — gespeicherte Reihe: nur Gültiges wird übernommen', () => {
    expect(werkzeugReiheAusText('{"namen":["a","b"],"zuletzt":5}')).toEqual({ namen: ['a', 'b'], zuletzt: 5 });
    for (const x of [undefined, '', 'kaputt', '{"namen":"a","zuletzt":1}', '{"namen":[1],"zuletzt":1}', '{"namen":["a"]}', 'null']) expect(werkzeugReiheAusText(x)).toBeUndefined();
  });
});
