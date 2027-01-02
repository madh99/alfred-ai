import { describe, it, expect } from 'vitest';
import { plattenGb, probeHindernis, probeSpeicher, probeRam, probeUmbau, probeStartbar, probeBeleg, restoreTestName } from './sicherungs-probe.js';
import { ProxmoxSkill } from './proxmox.js';

const CFG = { name: 'web', agent: '1,fstrim_cloned_disks=1', memory: '8192', scsi0: 'data2-pve:vm-142-disk-0,size=32G', efidisk0: 'data2-pve:vm-142-disk-1,size=4M', ide2: 'local:iso/x.iso,media=cdrom,size=5G', net0: 'virtio=AA:BB,bridge=vmbr0', net1: 'virtio=AA:CC,bridge=vmbr1', onboot: 1, watchdog: 'model=i6300esb,action=reset' };
const GB = 1024 ** 3;

describe('v2077 Wiederherstellungsprobe — Regeln', () => {
  it('Plattengröße ohne CD, unlesbare Größe → keine Aussage', () => {
    expect(plattenGb(CFG)).toBeCloseTo(32, 1);
    expect(plattenGb({ virtio0: 'x:disk,size=1T' })).toBe(1024);
    expect(plattenGb({ scsi0: 'x:disk' })).toBeUndefined();
  });
  it('ungeeignet: Vorlage, ohne Agent, Host-Gerät, zu groß', () => {
    expect(probeHindernis(CFG)).toBeUndefined();
    expect(probeHindernis({ ...CFG, agent: 'enabled=1' })).toBeUndefined();
    expect(probeHindernis({ ...CFG, agent: '0' })).toContain('Gast-Agent');
    expect(probeHindernis({ ...CFG, agent: undefined })).toContain('Gast-Agent');
    expect(probeHindernis({ ...CFG, template: 1 })).toContain('Vorlage');
    expect(probeHindernis({ ...CFG, hostpci0: '01:00' })).toContain('hostpci0');
    expect(probeHindernis({ ...CFG, scsi1: 'x:d,size=500G' })).toContain('zu groß');
  });
  it('Speicher: lvmthin vor zfs, nie Netzfreigabe, 15 % bleiben frei', () => {
    const s = (storage: string, type: string, avail: number, total: number) => ({ storage, type, content: 'images,rootdir', active: 1, avail: avail * GB, total: total * GB });
    expect(probeSpeicher([s('data_safe', 'zfspool', 11039, 11040), s('data2', 'lvmthin', 2400, 3700), s('backupshare', 'cifs', 2700, 5000)], 32)).toBe('data2');
    expect(probeSpeicher([s('nvme001', 'lvmthin', 4, 1831), s('data_safe', 'zfspool', 2790, 11040)], 32)).toBe('data_safe');
    expect(probeSpeicher([s('nvme001', 'lvmthin', 300, 1831), s('backupshare', 'cifs', 2700, 5000)], 32)).toBeUndefined();
  });
  it('Arbeitsspeicher höchstens 4 GB und nur mit Reserve', () => {
    expect(probeRam(CFG, 28 * GB)).toEqual({ mb: 4096 });
    expect(probeRam({ memory: 'current=2048' }, 28 * GB)).toEqual({ mb: 2048 });
    expect(probeRam(CFG, 7 * GB)).toMatchObject({ fehler: expect.stringContaining('zu wenig') });
  });
  it('Umbau entfernt alle Karten und den Wachhund; startbar nur ohne Netz', () => {
    expect(probeUmbau(CFG, 4096, 't')).toMatchObject({ delete: 'net0,net1,watchdog', onboot: 0, protection: 0, memory: 4096 });
    expect(probeStartbar(CFG)).toContain('net0, net1');
    expect(probeStartbar({ name: 'x' })).toBeUndefined();
    expect(probeStartbar({ name: 'x', lock: 'create' })).toContain('gesperrt');
  });
  it('Beleg: Name und Dateisysteme, Name muss zum Original passen', () => {
    expect(probeBeleg({ name: 'web', dateisysteme: 3 }, 'WEB').ok).toBe(true);
    expect(probeBeleg({ name: 'web', dateisysteme: 3 }).ok).toBe(true);
    expect(probeBeleg({ name: 'localhost', dateisysteme: 3 }, 'web').ok).toBe(false);
    expect(probeBeleg({ name: 'web', dateisysteme: 0 }).ok).toBe(false);
  });
});

describe('v2077 probe_sicherung — Ablauf', () => {
  const imChange = { ausChange: true } as never;
  function welt(o: { gast?: string; karteBleibt?: boolean; loeschenGeht?: boolean; rest?: { vmid: number }; stand?: unknown[]; restoreFehler?: boolean } = {}) {
    const px = new ProxmoxSkill({ baseUrl: 'https://pve:8006', tokenId: 't', tokenSecret: 's' } as never);
    const a = px as unknown as Record<string, unknown>;
    a.probeAbstandMs = 1;
    const k: Record<number, Record<string, unknown> & { name: string }> = { 142: { ...CFG } };
    if (o.rest) k[o.rest.vmid] = { name: restoreTestName(142) };
    const rufe: string[] = []; const laeuft = new Set([142]);
    a.getAllVms = async () => Object.entries(k).map(([id, c]) => ({ vmid: Number(id), name: c.name, node: 'pve', type: 'qemu', status: laeuft.has(Number(id)) ? 'running' : 'stopped' }));
    a.get = async (p: string) => {
      const m = /\/qemu\/(\d+)\/(.+)$/.exec(p); const id = Number(m?.[1]);
      if (m?.[2] === 'config') { if (!k[id]) throw new Error('404'); return { ...k[id] }; }
      if (m?.[2] === 'status/current') return { status: laeuft.has(id) ? 'running' : 'stopped' };
      if (m?.[2] === 'agent/get-host-name') return { result: { 'host-name': id === 142 ? 'web' : o.gast ?? 'web' } };
      if (m?.[2] === 'agent/get-fsinfo') return { result: [{}, {}] };
      if (p.endsWith('/storage?content=backup')) return [{ storage: 'pbs-pve2', active: 1 }];
      if (p.includes('/content?')) return o.stand ?? [
        { volid: 'pbs-pve2:backup/vm/142/2027-01-01T03:07:00Z', ctime: 100, size: 9e9 },
        { volid: 'pbs-pve2:backup/vm/142/2027-01-02T03:07:00Z', ctime: 200, size: 9e9 },
        { volid: 'pbs-pve2:backup/vm/142/2027-01-03T03:07:00Z', ctime: 300, size: 1 },
        { volid: 'pbs-pve2:backup/vm/142/2027-01-04T03:07:00Z', ctime: 400, size: 9e9, verification: { state: 'failed' } }];
      if (p.endsWith('/storage')) return [{ storage: 'data2-pve', type: 'lvmthin', content: 'images', active: 1, avail: 2000 * GB, total: 3700 * GB }];
      if (p.endsWith('/status')) return { memory: { available: 60 * GB } };
      return [];
    };
    a.post = async (p: string, b: Record<string, unknown>) => {
      rufe.push(`POST ${p} ${JSON.stringify(b)}`);
      if (p.endsWith('/qemu')) { if (o.restoreFehler) throw new Error('unable to restore'); k[Number(b.vmid)] = { ...CFG, name: String(b.name) }; }
      const s = /\/qemu\/(\d+)\/status\/(start|stop)/.exec(p); if (s) { if (s[2] === 'start') laeuft.add(Number(s[1])); else laeuft.delete(Number(s[1])); }
      return 'UPID:x';
    };
    a.api = async (m: string, p: string, b: Record<string, unknown>) => { rufe.push(`${m} ${p}`); const c = /\/qemu\/(\d+)\/config/.exec(p); if (c) { const { delete: weg, ...r } = b; Object.assign(k[Number(c[1])]!, r); if (!o.karteBleibt) for (const f of String(weg ?? '').split(',')) delete k[Number(c[1])]![f]; } return null; };
    a.del = async (p: string) => { rufe.push(`DELETE ${p}`); if (o.loeschenGeht === false) throw new Error('gesperrt'); const m = /\/qemu\/(\d+)\?/.exec(p); if (m) delete k[Number(m[1])]; return 'UPID:x'; };
    a.aufgabeOderFehler = async () => undefined;
    return { px, k, rufe };
  }
  const auftrag = { action: 'probe_sicherung', vmid: 142, vm_name: 'web' };

  it('nur im Change', async () => { const w = welt(); expect((await w.px.execute(auftrag, {} as never)).success).toBe(false); expect(w.rufe).toEqual([]); });
  it('jüngster vollständiger, nicht defekter Stand; ohne Netz gestartet; Kopie weg, Original unberührt', async () => {
    const w = welt(); const r = await w.px.execute(auftrag, imChange);
    expect(r.error).toBeUndefined();
    expect(r.display).toContain('RESTORE_TEST_OK web');
    expect(w.rufe[0]).toContain('2027-01-02T03:07:00Z');
    expect(w.rufe[0]).toContain('"unique":1,"start":0,"name":"alfred-restore-test-142"');
    expect(Object.keys(w.k)).toEqual(['142']);
    expect(w.k[142]).toEqual(CFG);
    expect(w.rufe.filter(x => x.includes('/qemu/142'))).toEqual([]);
  });
  it('Netzwerkkarte bleibt → nicht gestartet, trotzdem gelöscht', async () => {
    const w = welt({ karteBleibt: true }); const r = await w.px.execute(auftrag, imChange);
    expect(r.success).toBe(false); expect(r.error).toContain('nicht gestartet');
    expect(w.rufe.some(x => x.includes('/status/start'))).toBe(false);
    expect(Object.keys(w.k)).toEqual(['142']);
  });
  it('Wiederherstellen scheitert → Fehler, nichts bleibt', async () => {
    const r = await welt({ restoreFehler: true }).px.execute(auftrag, imChange);
    expect(r.error).toContain('unable to restore'); expect(r.error).toContain('nicht bestanden');
  });
  it('Kopie nicht löschbar → Fehler, auch wenn die Probe bestanden ist', async () => {
    const r = await welt({ loeschenGeht: false }).px.execute(auftrag, imChange);
    expect(r.success).toBe(false); expect(r.error).toContain('Rest geblieben');
  });
  it('Rest einer früheren Probe: im Probenbereich entfernt, außerhalb nie angefasst', async () => {
    const w = welt({ rest: { vmid: 9950 } }); expect((await w.px.execute(auftrag, imChange)).success).toBe(true);
    const f = welt({ rest: { vmid: 200 } }); const r = await f.px.execute(auftrag, imChange);
    expect(r.error).toContain('außerhalb'); expect(f.rufe).toEqual([]);
  });
  it('falscher Name oder keine Sicherung → nichts angelegt', async () => {
    const w = welt(); expect((await w.px.execute({ ...auftrag, vm_name: 'db' }, imChange)).success).toBe(false); expect(w.rufe).toEqual([]);
    const o = welt({ stand: [] }); expect((await o.px.execute(auftrag, imChange)).error).toContain('keine vollständige Sicherung'); expect(o.rufe).toEqual([]);
  });
});
