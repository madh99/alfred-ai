import { describe, it, expect } from 'vitest';
import { berichtKuerzen } from './satellit-auftrag.js';

describe('v2048 gekürzter Bericht', () => {
  it('behält die auswertbaren Schlusszeilen', () => {
    const k = berichtKuerzen(`${'Text und mehr Text.\n'.repeat(400)}FEHLT: blender\n**BILD nachher: docs/bilder/a.png**\nKRITERIUM 1: erfüllt — 60 fps\nnoch ein Satz`);
    expect(k).toContain('FEHLT: blender\n**BILD nachher: docs/bilder/a.png**\nKRITERIUM 1: erfüllt — 60 fps');
    expect(k).not.toContain('noch ein Satz');
    expect(k.length).toBeLessThan(3300);
  });
  it('kurze Berichte bleiben unverändert', () => { expect(berichtKuerzen('kurz\nFEHLT: x')).toBe('kurz\nFEHLT: x'); });
});
