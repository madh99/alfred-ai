import { describe, expect, it, vi } from 'vitest';
import { UsageRepository, localHourKey } from '../repositories/usage-repository.js';

/** v2015 — Realfall 23.12. 08:43 (Wien): 15,89 $ aus der Stunde „08“ fehlten in der Guthaben-Schätzung, weil der Schlüssel als UTC galt */
describe('v2015 kostenZwischen', () => {
  it('Schlüssel in lokaler Zeit, auch über die Sommerzeit', () => {
    expect(localHourKey(new Date('2026-12-23T07:43:37Z'), 'Europe/Vienna')).toBe('2026-12-23T08');
    expect(localHourKey(new Date('2026-07-01T22:30:00Z'), 'Europe/Vienna')).toBe('2026-07-02T00');
  });
  it('schließt die laufende Stunde ein und fragt mit lokalen Schlüsseln', async () => {
    const query = vi.fn().mockResolvedValue([{ model: 'claude-fable-5-2', kosten: '15.892405' }, { model: 'gpt-6.2-sol', kosten: null }]);
    const repo = new UsageRepository({ query } as never);
    (repo as unknown as { timezone: string }).timezone = 'Europe/Vienna';
    const r = await repo.kostenZwischen(new Date('2026-12-21T19:37:26Z'), new Date('2026-12-23T07:43:37Z'));
    expect(query.mock.calls[0]![1]).toEqual(['2026-12-21T20', '2026-12-23T08']);
    expect(r).toEqual([{ model: 'claude-fable-5-2', costUsd: 15.892405 }, { model: 'gpt-6.2-sol', costUsd: 0 }]);
  });
});

describe('v2028 ultraAufrufe', () => {
  it('liest einzelne Aufrufe je Auslöser-Präfix, Zahlen auch als Text (PG)', async () => {
    const query = vi.fn().mockResolvedValue([{ zeit: '2026-12-24T14:18:00.000Z', ort: 'f', kosten_usd: '16.68' }, { zeit: '2026-12-24T15:00:00.000Z', ort: null, kosten_usd: null }]);
    const r = await new UsageRepository({ query } as never).ultraAufrufe('eskalation:', new Date('2026-12-01T00:00:00Z'));
    expect(query.mock.calls[0]![1]).toEqual(['eskalation:%', '2026-12-01T00:00:00.000Z']);
    expect(r).toEqual([{ zeit: '2026-12-24T14:18:00.000Z', ort: 'f', kostenUsd: 16.68 }, { zeit: '2026-12-24T15:00:00.000Z', kostenUsd: 0 }]);
  });
});
