import { describe, it, expect } from 'vitest';
import { pfadUnter, umzugPruefen, type Bestand } from './akten.js';

const b = (sha: string[], extra: Partial<Bestand> = {}): Bestand => ({ git: true, commits: sha.map(s => ({ sha: s, message: '', files: [] })), ...extra });

describe('v2053 Projekt umziehen', () => {
  it('neuer Ort behält den Ordnernamen', () => {
    expect(pfadUnter('/Users/x/Projekte', '/Users/x/Documents/eRolla/')).toBe('/Users/x/Projekte/eRolla');
    expect(pfadUnter('C:\\Users\\x\\Projekte', 'C:\\Users\\x\\OneDrive\\a')).toBe('C:\\Users\\x\\Projekte\\a');
  });
  it('nur eine belegte Kopie zählt', () => {
    expect(umzugPruefen(b(['3948ed4']), b(['3948ed4', 'a']))).toBeUndefined();
    expect(umzugPruefen(undefined, b(['3948ed4']), '3948ed4aa11')).toBeUndefined();
    expect(umzugPruefen(b(['3948ed4']), b(['a']))).toContain('3948ed4');
    expect(umzugPruefen(b(['a']), { git: false })).toContain('kein Git');
    expect(umzugPruefen(b(['a']), undefined)).toContain('kein Git');
    expect(umzugPruefen(undefined, b(['a']))).toContain('nicht bekannt');
    expect(umzugPruefen(b(['a']), b(['a'], { cloud: { dienst: 'iCloud' } }))).toContain('iCloud');
  });
});
