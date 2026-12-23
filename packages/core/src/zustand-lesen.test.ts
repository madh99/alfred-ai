import { describe, expect, it } from 'vitest';
import { leseZustand } from './zustand-lesen.js';

describe('v2018 — Zustand lesen', () => {
  it('liefert den Wert; fehlend, null und kaputtes JSON gelten als leer', async () => {
    expect(await leseZustand(async () => '[1]', [] as number[])).toEqual([1]);
    for (const x of [undefined, 'null', '{kaputt']) expect(await leseZustand(async () => x, 'leer')).toBe('leer');
  });
  it('reicht einen Datenbankfehler weiter, statt ihn als leer auszugeben', async () => {
    await expect(leseZustand(async () => { throw new Error('ECONNREFUSED'); }, [])).rejects.toThrow('ECONNREFUSED');
  });
});
