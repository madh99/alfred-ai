import { describe, it, expect, vi } from 'vitest';

let n = 0;
vi.mock('node:fs/promises', () => ({
  statfs: async () => ({ blocks: 1000, bsize: 1024 ** 3, bavail: 500 - n, bfree: 500 - n++, type: 1 }), // Freiraum sinkt bei jeder Abfrage
  stat: async (p: string) => ({ dev: p.startsWith('/mnt') ? 2 : 1 }),
}));
const { collectNodeMetrics } = await import('./node-metrics.js');

describe('v2050 Laufwerke an der Gerätekennung erkennen', () => {
  it('gleiches Laufwerk nur einmal, auch wenn währenddessen geschrieben wird; ein anderes bleibt', async () => {
    expect((await collectNodeMetrics(['/', '/data', '/mnt/x'])).disks.map(d => d.path)).toEqual(['/', '/mnt/x']);
  });
});
