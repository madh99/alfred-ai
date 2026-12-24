import { describe, it, expect } from 'vitest';
import { ProxmoxSkill } from './proxmox.js';

// v2020 — Realfall 24.12. (fa1a92bb): Snapshot-Rückweg einer HA-verwalteten VM ließ authProxy ausgeschaltet zurück
function welt(o: { status?: string; stopNach?: number; rollbackFehler?: boolean; lock?: string; ohneSnapshot?: boolean } = {}) {
  const px = new ProxmoxSkill({ baseUrl: 'https://pve:8006', tokenId: 't', tokenSecret: 's' } as never);
  const a = px as unknown as Record<string, unknown>;
  const posts: string[] = []; let status = o.status ?? 'running'; let bisStopp = -1;
  a.zustandAbstandMs = 0;
  a.getAllVms = async () => [{ vmid: 122, name: 'authProxy', node: 'pve1', type: 'qemu' }];
  a.post = async (p: string) => {
    const akt = p.split('/').pop()!; posts.push(akt);
    if (akt === 'shutdown') bisStopp = o.stopNach ?? 0;
    // Proxmox weist das Zurücksetzen nicht ab, wenn die VM noch läuft, sondern würgt sie ab — der Baustein muss vorher warten
    if (akt === 'rollback') { if (status !== 'stopped') throw new Error('VM läuft noch'); if (o.rollbackFehler) throw new Error('more recent snapshots exist'); }
    if (akt === 'start') status = 'running';
    return 'UPID:pve1:1:2:3:x:122:root@pam:';
  };
  a.get = async (p: string) => {
    if (p.endsWith('/snapshot')) return o.ohneSnapshot ? [{ name: 'current' }] : [{ name: 'vor' }, { name: 'current' }];
    if (p.includes('/tasks/')) return { status: 'stopped', exitstatus: 'OK' };
    if (bisStopp >= 0 && status === 'running' && !posts.includes('start') && bisStopp-- === 0) status = 'stopped';
    return { status, ...(o.lock ? { lock: o.lock } : {}), ha: { managed: 1 } };
  };
  return { px, posts, status: () => status, lauf: () => px.execute({ action: 'rollback_snapshot', vmid: 122, name: 'vor' }, {} as never) };
}
describe('proxmox rollback_snapshot', () => {
  it('HA: wartet, bis die VM wirklich aus ist, setzt zurück und startet wieder', async () => {
    const w = welt({ stopNach: 6 }); const r = await w.lauf();
    expect(r.error).toBeUndefined(); expect(r.success).toBe(true);
    expect(w.posts).toEqual(['shutdown', 'rollback', 'start']); expect(w.status()).toBe('running');
  });
  it('Zurücksetzen scheitert: VM läuft trotzdem wieder, Ergebnis bleibt ein Fehler', async () => {
    const w = welt({ rollbackFehler: true }); const r = await w.lauf();
    expect(r.success).toBe(false); expect(r.error).toContain('VM läuft wieder'); expect(w.status()).toBe('running');
  });
  it('fehlender Snapshot oder Sperre: nichts angefasst', async () => {
    for (const o of [{ ohneSnapshot: true }, { lock: 'backup' }]) { const w = welt(o); const r = await w.lauf(); expect(r.success).toBe(false); expect(w.posts).toEqual([]); }
  });
  it('v2023 Stopp kommt nicht zum Ende: Sollzustand wird trotzdem auf „started“ gesetzt', async () => {
    const w = welt({ stopNach: 1e9 }); const a = w.px as unknown as Record<string, unknown>;
    a.warteZustand = async (_n: string, _t: string, _v: number, soll: string) => soll === 'running';
    const r = await w.lauf(); expect(r.success).toBe(false); expect(w.posts).toEqual(['shutdown', 'stop', 'start']);
  });
  it('v2023 vm_status meldet ein laufendes Herunterfahren (HA-Zustand oder aktive Aufgabe), nicht eine beendete Aufgabe', async () => {
    const lies = async (ha: object, tasks: object[] | Error) => {
      const w = welt(); (w.px as unknown as Record<string, unknown>).get = async (p: string) => { if (!p.includes('/tasks?')) return { status: 'running', ha }; if (tasks instanceof Error) throw tasks; return tasks; };
      return ((await w.px.execute({ action: 'vm_status', vmid: 122 }, {} as never)).data as { faehrt_herunter?: boolean }).faehrt_herunter;
    };
    expect(await lies({ managed: 1, state: 'request_stop' }, [])).toBe(true);
    expect(await lies({ managed: 0 }, [{ type: 'qmshutdown', id: '122' }])).toBe(true);
    expect(await lies({ managed: 1, state: 'started' }, [{ type: 'qmshutdown', id: '122', endtime: 5 }, { type: 'qmstop', id: '99' }, { type: 'vzdump', id: '122' }])).toBe(false);
    expect(await lies({ managed: 1, state: 'started' }, new Error('403'))).toBe(false);
  });
  it('war sie vorher aus, bleibt sie aus', async () => {
    const w = welt({ status: 'stopped' }); expect((await w.lauf()).success).toBe(true); expect(w.posts).toEqual(['rollback']);
  });
});
