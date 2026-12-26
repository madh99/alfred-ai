import { describe, it, expect } from 'vitest';
import { vomServerHolen } from './satellit.js';

// v2047 — Realfall eRolla 26.12.: ZIP mit 18,5 MB kam nie am Gerät an
describe('v2047 große Anhänge blockweise', () => {
  it('holt alle Blöcke der Reihe nach und setzt nach einem Fehler fort', async () => {
    const quelle = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    const bereiche: string[] = [];
    let n = 0;
    const r = await vomServerHolen({} as never, 'id1', quelle.length, 300, (async (_k: unknown, _m: string, _p: string, _b: unknown, o: { headers: Record<string, string> }) => {
      bereiche.push(o.headers.Range!);
      if (++n === 2) return { status: 503, data: Buffer.alloc(0) };
      const [von, bis] = o.headers.Range!.replace('bytes=', '').split('-').map(Number);
      return { status: 206, data: quelle.subarray(von!, bis! + 1) };
    }) as never);
    expect(r.equals(quelle)).toBe(true);
    expect(bereiche).toEqual(['bytes=0-299', 'bytes=300-599', 'bytes=300-599', 'bytes=600-899', 'bytes=900-999']);
  });
});
