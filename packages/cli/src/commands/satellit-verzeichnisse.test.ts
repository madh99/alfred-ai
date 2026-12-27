import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { cloudOrdner, projektOrdnerEinrichten } from './satellit-verzeichnisse.js';

describe('v2053 Projekte nie im abgeglichenen Ordner', () => {
  const mac = (p: string, icloud = true) => cloudOrdner(p, { home: '/Users/x', plattform: 'darwin', existiert: () => icloud, env: {} });
  it('Mac: Dokumente und Schreibtisch nur bei eingeschaltetem iCloud-Abgleich', () => {
    for (const p of ['/Users/x/Documents/eRolla', '/Users/x/documents/eRolla/', '/Users/x/Desktop', '/Users/x/Library/Mobile Documents/com~apple~CloudDocs/a']) expect(mac(p), p).toBe('iCloud');
    for (const p of ['/Users/x/Projekte/eRolla', '/Users/x/DocumentsAlt/a', '/Users/x/Downloads', '/tmp/a']) expect(mac(p), p).toBeUndefined();
    expect(mac('/Users/x/Documents/eRolla', false)).toBeUndefined();
    expect(mac('/Users/x/Library/CloudStorage/GoogleDrive-a/b')).toBeTruthy();
  });
  it('Windows: OneDrive aus der Umgebung und dem Ordnernamen; Linux: Dropbox und Nextcloud', () => {
    const win = (p: string) => cloudOrdner(p, { home: 'C:\\Users\\x', plattform: 'win32', existiert: () => true, env: { OneDrive: 'D:\\Wolke' } });
    expect(win('d:\\wolke\\Dokumente\\a')).toBe('OneDrive'); expect(win('C:\\Users\\x\\OneDrive - Firma\\a')).toBe('OneDrive');
    expect(win('C:\\Users\\x\\Documents\\a')).toBeUndefined(); expect(win('C:\\Projekte\\OneDrive')).toBeUndefined();
    const lin = (p: string) => cloudOrdner(p, { home: '/home/x', plattform: 'linux', existiert: () => true, env: {} });
    expect(lin('/home/x/Dropbox/a')).toBe('Dropbox'); expect(lin('/home/x/Nextcloud')).toBe('Nextcloud'); expect(lin('/home/x/Documents/a')).toBeUndefined();
  });
  it('Projektordner genau einmal, nur bei einer Freigabe in der Cloud; zurückgenommen bleibt zurückgenommen', () => {
    const ziel = path.join('/h', 'Projekte'); const angelegt: string[] = [];
    const k: { freigegebeneVerzeichnisse: string[]; projektOrdner?: string } = { freigegebeneVerzeichnisse: ['/h/Documents'] };
    const ein = () => projektOrdnerEinrichten(k, '/h', p => p === '/h/Documents', p => { angelegt.push(p); });
    expect(ein()).toBe(true); expect(k.freigegebeneVerzeichnisse).toEqual(['/h/Documents', ziel]); expect(angelegt).toEqual([ziel]);
    k.freigegebeneVerzeichnisse = ['/h/Documents']; expect(ein()).toBe(false); expect(k.freigegebeneVerzeichnisse).toHaveLength(1);
    expect(projektOrdnerEinrichten({ freigegebeneVerzeichnisse: ['/h/dev'] }, '/h', () => false, () => { throw new Error('nie'); })).toBe(false);
  });
});
