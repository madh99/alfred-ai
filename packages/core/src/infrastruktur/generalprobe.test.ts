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

  it('gilt für Schritte und Rückwege; Test-VM und Pläne ohne Ausschalten sind frei', async () => {
    for (const aktion of ['shutdown_vm', 'stop_vm', 'reboot_vm', 'suspend_vm', 'rollback_snapshot']) expect(schaltbareVms([S({ skill: 'proxmox', aktion, parameter: { vmid: 122 } })], laufend).vms.map(v => v.vmid), aktion).toEqual([122]);
    expect(schaltbareVms([S({ skill: 'proxmox', aktion: 'stop_vm', parameter: { vm: 'AUTHPROXY' } })], laufend).vms.map(v => v.vmid)).toEqual([122]);
    expect(schaltbareVms([zurueck(190)], laufend)).toEqual({ vms: [], unklar: [] });
    const r = await pruefeGeneralprobe([S({ skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 122 } })], false, async () => { throw new Error('darf nicht gefragt werden'); }, async () => [], jetzt);
    expect(r).toEqual({});
  });

  it('v2022 unklares Ziel sperrt, auch mit Beweis; frei ist nur der Verweis auf eine im selben Plan angelegte VM', async () => {
    const stop = (vmid: unknown) => S({ nr: 2, skill: 'proxmox', aktion: 'stop_vm', parameter: { vmid } });
    const p = (s: ChangeSchritt[]) => pruefeGeneralprobe(s, false, async () => laufend, async () => [probe()], jetzt);
    for (const v of ['{{schritt1.vmid}}', '{{change:x.schritt1.vmid}}', 500, undefined, 'auth']) expect((await p([S({ skill: 'fernzugriff', aktion: 'lesen' }), stop(v)])).grund, String(v)).toContain('nicht eindeutig');
    const neu = (parameter: Record<string, unknown>) => p([S({ skill: 'proxmox', aktion: 'provision_vm', parameter }), stop('{{schritt1.vmid}}')]);
    expect(await neu({ hostname: 'neu-01', new_vmid: 700 })).toEqual({});
    // provision_vm übernimmt eine vorhandene VM gleichen Namens
    for (const x of [{ hostname: 'authproxy' }, { hostname: 'neu-01', new_vmid: 122 }, { hostname: '{{schritt9.name}}' }, {}]) expect((await neu(x)).grund, JSON.stringify(x)).toContain('nicht eindeutig');
  });

  it('v2024 im selben Plan mit fester Nummer angelegte VM gilt als neu, aber erst nach der Anlage', () => {
    const an = (x: Partial<ChangeSchritt> = {}) => S({ nr: 4, skill: 'proxmox', aktion: 'restore_backup', parameter: { hostname: 'kopie', new_vmid: 132 }, ...x });
    const stop = (nr: number, vmid: unknown = 132) => S({ nr, skill: 'proxmox', aktion: 'rollback_snapshot', parameter: { vmid } });
    expect(schaltbareVms([an(), stop(9), stop(10, '132')], laufend)).toEqual({ vms: [], unklar: [] });
    for (const plan of [[stop(3), an()], [an(), stop(9, 133)], [an({ beiFehler: 'weiter' }), stop(9)], [stop(9)]]) expect(schaltbareVms(plan, laufend).unklar).toHaveLength(1);
    // v2026 — als Text vergeben die Anlage-Bausteine eine andere Nummer
    expect(schaltbareVms([an({ parameter: { hostname: 'kopie', new_vmid: '132' } }), stop(9)], laufend).unklar).toHaveLength(1);
    // Nummer schon vergeben: es zählt die bestehende VM
    expect(schaltbareVms([an({ parameter: { hostname: 'kopie', new_vmid: 122 } }), stop(9, 122)], laufend).vms.map(v => v.vmid)).toEqual([122]);
  });

  it('v2022 widersprüchliche Zielangaben sperren; eine Zahl in vmid gilt allein', () => {
    const z = (parameter: Record<string, unknown>) => schaltbareVms([S({ skill: 'proxmox', aktion: 'stop_vm', parameter })], laufend);
    expect(z({ vmid: 'generalprobe-ha', vm: 'authProxy' }).unklar[0]).toContain('widersprüchlich');
    expect(z({ vm: 'generalprobe-ha', vm_name: 'authProxy' }).unklar).toHaveLength(1);
    expect(z({ vmid: 122, vm: 'generalprobe-ha' }).vms.map(v => v.vmid)).toEqual([122]);
    expect(z({ vm: 'authProxy', vm_name: 'authproxy' }).vms.map(v => v.vmid)).toEqual([122]);
  });

  it('VM-Liste nicht lesbar → keine Freigabe', async () => {
    const r = await pruefeGeneralprobe([zurueck(122)], false, async () => { throw new Error('Zeitüberschreitung'); }, async () => [probe()], jetzt);
    expect(r.grund).toContain('nicht lesbar');
  });
});
