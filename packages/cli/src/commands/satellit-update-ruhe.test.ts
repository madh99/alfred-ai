import { describe, it, expect } from 'vitest';
import { NEUSTART_RUHE_MS, ruheSeit } from './satellit-update.js';

describe('v2051 Neustart erst in Ruhe', () => {
  it('beschäftigt → keine Ruhe; danach zählt sie ab dem Ende der letzten Aktion', () => {
    expect(ruheSeit({ jetzt: 1000, beschaeftigt: true, letzteAktion: 0, bisher: 500 })).toBeUndefined();
    expect(ruheSeit({ jetzt: 5000, beschaeftigt: false, letzteAktion: 4000 })).toBe(5000);
    expect(ruheSeit({ jetzt: 50_000, beschaeftigt: false, letzteAktion: 48_000, bisher: 5000 })).toBe(48_000); // kurze Aktion zwischen zwei Blicken
  });
  it('war das Gerät schon ruhig, startet es sofort neu', () => {
    const jetzt = 100_000; expect(jetzt - ruheSeit({ jetzt, beschaeftigt: false, letzteAktion: 0, bisher: jetzt - NEUSTART_RUHE_MS })!).toBeGreaterThanOrEqual(NEUSTART_RUHE_MS);
  });
});
