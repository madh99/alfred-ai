import { describe, expect, it } from 'vitest';
import { OwnerVerschiebung, zaehleSchritte } from './owner-verschiebung.js';

const plan = (aktionen: number, owner: number, betroffen = ['pve']) => [{ betroffen, schritte: [...Array(aktionen).fill({ art: 'aktion' }), ...Array(owner).fill({ art: 'owner', frage: 'bitte ausführen' })] }];

describe('v2056 Owner-Verschiebung nach Formfehlern (Realfall unbound 34783317)', () => {
  it('mahnt einmal, lässt danach mit Hinweis durch', () => {
    const w = new OwnerVerschiebung();
    w.abgewiesen('o', plan(11, 0));
    expect(w.pruefe('o', plan(5, 6)).mahnung).toContain('6 Schritte sind');
    w.abgewiesen('o', plan(5, 6)); // die erste Fassung bleibt der Maßstab
    const zweite = w.pruefe('o', plan(5, 6));
    expect(zweite.mahnung).toBeUndefined();
    expect(zweite.hinweis).toContain('6 Schritte');
  });
  it('schweigt ohne Abweisung, bei behobenem Plan, bei zusätzlichem Owner-Schritt ohne weniger Aktionen', () => {
    const w = new OwnerVerschiebung();
    expect(w.pruefe('o', plan(1, 5))).toEqual({});
    w.abgewiesen('o', plan(11, 1));
    expect(w.pruefe('o', plan(11, 1))).toEqual({});
    expect(w.pruefe('o', plan(11, 2))).toEqual({});
  });
  it('gilt nicht für ein anderes Vorhaben, wohl aber nach Wechsel von Name auf ID', () => {
    const w = new OwnerVerschiebung();
    w.abgewiesen('o', plan(11, 0));
    expect(w.pruefe('o', plan(2, 3, ['nas']))).toEqual({});
    expect(w.pruefe('o', plan(5, 6, ['8a816da1-239f-46ac-89f0-341b287a4f07'])).mahnung).toBeDefined();
  });
  it('verfällt nach einer Stunde und nach Annahme', () => {
    let t = 0; const w = new OwnerVerschiebung(() => t);
    w.abgewiesen('o', plan(11, 0)); t = 61 * 60_000;
    expect(w.pruefe('o', plan(5, 6))).toEqual({});
    w.abgewiesen('o', plan(11, 0)); w.angenommen('o');
    expect(w.pruefe('o', plan(5, 6))).toEqual({});
  });
  it('unbrauchbare Eingaben zählen als leer', () => {
    expect(zaehleSchritte([null, 'x', { schritte: [null] }])).toMatchObject({ owner: 0, aktionen: 0 });
  });
});
