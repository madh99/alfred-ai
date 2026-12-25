import { describe, it, expect } from 'vitest';
import { OwnerAnsichten, type OwnerAnsichtenDeps } from '../geraete/owner-ansichten.js';

// v1480 — „Später“ und „Ausführen“ aus der App
describe('v1480 Vorgänge: Später und Ausführen', () => {
  const jetzt = new Date('2026-10-16T10:00:00Z');
  const gesetzt: Array<{ id: string; bis: string | null }> = [];
  const deps: OwnerAnsichtenDeps = {
    owner: 'o', todos: {} as never, erinnerungen: {} as never, db: {} as never, vorgangEntscheiden: async () => null, jetzt: () => jetzt,
    vorgangZurueckstellen: async (_u, id, bis) => { gesetzt.push({ id, bis }); return { titel: 'Domain', zurueckBis: bis ?? undefined }; },
    vorgangAusfuehren: async (_u, id) => (id === 'v1' ? { titel: 'Domain', erfolg: true, text: 'Erinnerung gesetzt' } : null),
  };
  const a = new OwnerAnsichten(deps);

  it('stellt um 3 h, bis morgen 08:00 zurück und nimmt wieder auf', async () => {
    await a.vorgangSpaeter('v1', { stunden: 3 });
    await a.vorgangSpaeter('v1', { bis: 'morgen' });
    await a.vorgangSpaeter('v1', { bis: 'zurueck' });
    expect(gesetzt[0]!.bis).toBe('2026-10-16T13:00:00.000Z');
    const m = new Date(gesetzt[1]!.bis!);
    expect(m.getHours()).toBe(8);
    expect(m.getDate()).toBe(new Date(jetzt.getTime() + 86_400_000).getDate());
    expect(gesetzt[2]!.bis).toBeNull();
    await expect(a.vorgangSpaeter('v1', { stunden: 5 })).rejects.toThrow('stunden');
  });

  it('v2033 — Möglichkeit wählen: Regel, Zurückstellen, Auftrag, unbekannt; die Wirkung bestimmt der Server', async () => {
    const abschluss: unknown[] = [], regeln: Array<{ bis?: string; wirkung: string }> = [];
    const o = new OwnerAnsichten({
      ...deps,
      vorgangHolen: async () => ({ titel: 'MacBook getrennt', dedupeKey: 'befund:geraete:geraet:MacBook:getrennt', status: 'offen' }) as never,
      vorgangAbschliessen: async (_u, _id, e) => { abschluss.push(e); return { titel: 'MacBook getrennt', ergebnis: 'Kein Problem' }; },
      regeln: { liste: async () => [], vorschlagen: async () => null, setzeStatus: async () => null, hole: async () => null, anlegen: async (e: { bis?: string; wirkung: string }) => { regeln.push(e); return { ...e, id: 'r', status: 'aktiv', erstellt: '' } as never; } } as never,
      vorgangKarte: async (_u, id) => (id === 'v1' ? { optionen: [{ text: 'Nie', art: 'kein_problem', kuenftig: 'stumm' }, { text: 'Fertig', art: 'behoben' }, { text: 'Später', spaeterStunden: 168 }, { text: 'Untersuchen', auftrag: 'x' }, { text: 'Hinweis' }] } : null),
    });
    expect((await o.vorgangOption('v1', { option: 'Nie' }))?.regel).toContain('nicht melden bis');
    expect(regeln).toHaveLength(1);
    expect(regeln[0]).toMatchObject({ wirkung: 'stumm', bis: '2026-11-15T10:00:00.000Z' });
    await o.vorgangOption('v1', { option: 'Fertig', kuenftig: { art: 'stumm' }, ergebnis: { art: 'anders' } }); // Zusätze des Clients zählen nicht
    expect(regeln).toHaveLength(1);
    expect(abschluss).toMatchObject([{ art: 'kein_problem', text: 'Nie' }, { art: 'behoben', massnahme: 'Fertig' }]);
    expect((await o.vorgangOption('v1', { option: 'Später' }))?.zurueckBis).toBe('2026-10-23T10:00:00.000Z');
    await expect(o.vorgangOption('v1', { option: 'Untersuchen' })).rejects.toThrow('führt nichts aus');
    await expect(o.vorgangOption('v1', { option: 'Hinweis' })).rejects.toThrow('führt nichts aus');
    await expect(o.vorgangOption('v1', { option: 'gibt es nicht' })).rejects.toThrow('neu laden');
    expect(abschluss).toHaveLength(2);
    expect(await o.vorgangOption('v9', { option: 'Nie' })).toBeNull();
  });

  it('Ausführen gibt das Ergebnis durch; unbekannt → null', async () => {
    expect(await a.vorgangAusfuehren('v1')).toEqual({ titel: 'Domain', erfolg: true, text: 'Erinnerung gesetzt' });
    expect(await a.vorgangAusfuehren('v9')).toBeNull();
  });
});
