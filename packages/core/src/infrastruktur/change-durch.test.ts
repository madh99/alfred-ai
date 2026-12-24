import { describe, it, expect } from 'vitest';
import { durchFehler, type ChangeSchritt } from './change-schritte.js';
import { planMitSchrittAenderungen, vmJeZugang } from './change-planung.js';

// v2025 — rueckweg {durch: N}: der Snapshot-Rückweg eines früheren Schritts deckt eine Änderung in derselben VM ab
const S = (x: Partial<ChangeSchritt>): ChangeSchritt => ({ nr: 1, titel: 't', art: 'aktion', zeitlimitS: 60, beiFehler: 'anhalten', ...x });
const plan = (): ChangeSchritt[] => [
  S({ nr: 1, skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 122, name: 'vor' }, einordnung: 'sicherung' }),
  S({ nr: 2, skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve1', befehl: 'touch /run/scharf' }, einordnung: 'aendern', rueckweg: { skill: 'proxmox', aktion: 'rollback_snapshot', parameter: { vmid: 122, name: 'vor' } } }),
  S({ nr: 3, skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'authProxy', befehl: 'apt-get install x' }, einordnung: 'aendern', beiFehler: 'weiter', rueckweg: { durch: 2 } }),
  S({ nr: 4, art: 'pruefung', beiFehler: 'rueckweg' }),
];
const vm = new Map([['authproxy', 122], ['web', 115]]);
const mit = (aendere: (p: ChangeSchritt[]) => void) => { const p = plan(); aendere(p); return durchFehler(p, vm).join('\n'); };

describe('v2025 rueckweg durch', () => {
  it('gültig: Snapshot derselben VM, vorher scharf gestellt, danach entscheidet eine Prüfung', () => {
    expect(durchFehler(plan(), vm)).toEqual([]);
  });
  it('abgelehnt: falscher oder späterer Schritt, kein Snapshot-Rückweg, fremde oder unbekannte VM, Snapshot fehlt oder unsicher', () => {
    expect(mit(p => { p[2]!.rueckweg = { durch: 3 }; })).toContain('früheren Schritt');
    expect(mit(p => { p[2]!.rueckweg = { durch: 1.5 }; })).toContain('früheren Schritt');
    expect(mit(p => { p[2]!.rueckweg = { durch: NaN }; })).toContain('früheren Schritt');
    expect(mit(p => { p[1]!.rueckweg = { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve1', befehl: 'rm x' } }; })).toContain('rollback_snapshot');
    expect(mit(p => { p[2]!.parameter!.name = 'web'; })).toContain('ist VM 115');
    expect(mit(p => { p[2]!.parameter!.name = 'neu'; })).toContain('keiner VM eindeutig');
    expect(durchFehler(plan()).join()).toContain('keiner VM eindeutig');
    expect(mit(p => { p[0]!.parameter!.name = 'anders'; })).toContain('muss vor Schritt 2');
    expect(mit(p => { p[0]!.beiFehler = 'weiter'; })).toContain('muss vor Schritt 2');
    expect(mit(p => { p[1]!.beiFehler = 'weiter'; })).toContain('nicht sicher scharf');
    expect(mit(p => { p[2]!.einordnung = 'loeschen'; })).toContain('endgültiges Löschen');
    expect(mit(p => { p[3]!.beiFehler = 'anhalten'; })).toContain('entscheiden');
  });
  it('abgelehnt: ein weiterer Snapshot-Schritt derselben VM dazwischen', () => {
    const p = plan(); p.splice(1, 0, S({ skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 122, name: 'neuer' } }));
    p.forEach((s, i) => { s.nr = i + 1; }); p[3]!.rueckweg = { durch: 3 };
    expect(durchFehler(p, vm).join()).toContain('ändert ein weiterer Schritt die Snapshots');
  });
  it('Einfügen eines Schritts zieht die Nummer nach', () => {
    const r = planMitSchrittAenderungen({ schritte: plan() }, undefined, [{ nach: 1, schritt: { titel: 'neu', art: 'pruefung' } }]) as { plan: { schritte: ChangeSchritt[] } };
    expect(r.plan.schritte[3]!.rueckweg).toEqual({ durch: 3 });
  });
  it('v2027 Einfügen und Ersetzen in einem Aufruf: durch im gelieferten Schritt meint die fertige Nummer', () => {
    const alt = plan().filter(s => s.nr !== 2).map((s, i) => ({ ...s, nr: i + 1, rueckweg: undefined }));
    const scharf = plan()[1]!; const gast = plan()[2]!;
    const r = planMitSchrittAenderungen({ schritte: alt }, [{ nr: 2, schritt: gast }], [{ nach: 1, schritt: scharf }, { nach: 2, schritt: { titel: 'beleg', art: 'pruefung' } }]) as { plan: { schritte: ChangeSchritt[] } };
    expect(r.plan.schritte.map(s => s.titel)).toEqual(['t', 't', 't', 'beleg', 't']);
    expect(r.plan.schritte[2]!.rueckweg).toEqual({ durch: 2 });
    expect(durchFehler(r.plan.schritte, vm)).toEqual([]);
  });
  it('VM je Zugang: gleicher Name oder hinterlegter Zugang, Widersprüche zählen nicht', () => {
    const a = (name: string, vmid: number, x = {}) => ({ name, assetType: 'vm', status: 'active', attributes: { vmid, ...x } });
    const m = vmJeZugang([a('authProxy', 122), a('authProxy', 122, { fernzugang: { name: 'authProxy' } }), a('doppelt', 1), a('doppelt', 2), a('VM-X', 7, { fernzugang: { name: 'xzugang' } }), { name: 'server', assetType: 'server', attributes: { vmid: 9 } }]);
    expect([...m]).toEqual([['authproxy', 122], ['vm-x', 7], ['xzugang', 7]]);
  });
});
