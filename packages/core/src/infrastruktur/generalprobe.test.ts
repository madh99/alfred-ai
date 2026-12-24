import { describe, expect, it } from 'vitest';
import type { CmdbChangeRequest } from '@alfred/types';
import type { ChangeSchritt } from './change-schritte.js';
import { letzteGeneralprobe, pruefeGeneralprobe, schaltbareVms } from './generalprobe.js';

const S = (o: Partial<ChangeSchritt>): ChangeSchritt => ({ nr: 1, titel: 't', art: 'aktion', zeitlimitS: 60, beiFehler: 'rueckweg', ...o } as ChangeSchritt);
const zurueck = (vmid: number) => S({ skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { befehl: 'true' }, rueckweg: { skill: 'proxmox', aktion: 'rollback_snapshot', parameter: { vmid, snapshot: 'a' } } });
const jetzt = Date.parse('2026-12-24T12:00:00Z');
const laufend = [{ vmid: 122, name: 'authProxy', ha: true }, { vmid: 190, name: 'generalprobe-ha', ha: true }];
const probe = (o: { ha?: boolean; name?: string; status?: string; ok?: boolean; ende?: string; wieder?: boolean } = {}): CmdbChangeRequest => ({
  id: 'probe-0001', status: o.status ?? 'rolled_back', schritte: [zurueck(190)],
  lauf: {
    phase: 'fertig', schritt: 1, start: 'x', ende: o.ende ?? '2026-12-24T10:00:00Z', ergebnisse: [],
    liefVorher: [{ vmid: 190, name: o.name ?? 'generalprobe-ha', ha: o.ha ?? true }],
    rueckweg: [{ zuSchritt: 1, ok: o.ok ?? true, text: '', zeit: 'x' }],
    ...(o.wieder === false ? { wiederanlauf: [{ vmid: 190, name: 'x', ok: false, text: '', zeit: 'x' }] } : {}),
  },
} as unknown as CmdbChangeRequest);

describe('v2021 Generalprobe-Pflicht', () => {
  it('Realfall authProxy: ohne Beweis nicht freigebbar, mit Beweis Hinweis, Notfall nur Hinweis', async () => {
    const p = (cs: CmdbChangeRequest[], notfall = false) => pruefeGeneralprobe([zurueck(122)], notfall, async () => laufend, async () => cs, jetzt);
    expect((await p([])).grund).toContain('authProxy (122)');
    expect(await p([probe()])).toEqual({ hinweis: expect.stringContaining('probe-00') });
    const n = await p([], true);
    expect(n.grund).toBeUndefined();
    expect(n.hinweis).toContain('Notfall');
  });

  it('als Beweis zählt nur: Test-VM, unter HA, zurückgerollt, wieder gelaufen, nicht zu alt', () => {
    expect(letzteGeneralprobe([probe()], jetzt)?.id).toBe('probe-0001');
    for (const o of [{ ha: false }, { name: 'web-01' }, { status: 'completed' }, { status: 'failed' }, { ok: false }, { wieder: false }, { ende: '2026-05-01T00:00:00Z' }]) {
      expect(letzteGeneralprobe([probe(o)], jetzt), JSON.stringify(o)).toBeUndefined();
    }
  });

  it('gilt für Schritte und Rückwege; Test-VM, ausgeschaltete VM und Pläne ohne Ausschalten sind frei', async () => {
    expect(schaltbareVms([S({ skill: 'proxmox', aktion: 'shutdown_vm', parameter: { vmid: 122 } })], laufend).map(v => v.vmid)).toEqual([122]);
    expect(schaltbareVms([zurueck(190), zurueck(500)], laufend)).toEqual([]);
    const r = await pruefeGeneralprobe([S({ skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 122 } })], false, async () => { throw new Error('darf nicht gefragt werden'); }, async () => [], jetzt);
    expect(r).toEqual({});
  });

  it('VM-Liste nicht lesbar → keine Freigabe', async () => {
    const r = await pruefeGeneralprobe([zurueck(122)], false, async () => { throw new Error('Zeitüberschreitung'); }, async () => [probe()], jetzt);
    expect(r.grund).toContain('nicht lesbar');
  });
});
