import { describe, it, expect } from 'vitest';
import { vorlageAus, mitProbeMarken, nachfolgerin, ueberzaehlige, verknuepfteVorlagen, freieVorlagenVmid, probeWinErgebnis, PROBE_VM_TEXT, type VmVorlage } from './vorlagen-pflege.js';
import { medienAusBeschreibung, setupSkript, WIN_VARIANTEN, UPDATE_RUNDEN } from './windows-fabrik.js';
import { ProxmoxSkill } from './proxmox.js';

// v2046 — Vorlagenpflege (Owner 26.12.: Vorlagen regelmäßig und bei kritischen Lücken erneuern)
const LINUX = (stand: string, datum: string) => `Vorlage von Alfred (I5) aus backupshare:import/ubuntu-24.04-${stand}.qcow2, angelegt ${datum}`;
const WIN = (o: { build?: string; sprache?: string; datum?: string; virtio?: string } = {}) => `Windows-Vorlage von Alfred (I8a): server-standard-core, Abbild 1 „Windows Server 2025 Standard Evaluation“ Build 10.0.${o.build ?? '26100.32230'}, ISO local:iso/win-server-2025-eval-${o.build ?? '26100.32230'}-${o.sprache ?? 'en-us'}.iso, VirtIO local:iso/${o.virtio ?? 'virtio-win-0.1.302'}.iso (2k25), Cloudbase-Init 1_1_9 (SHA-256 abcdef0123456789…), gebaut ${o.datum ?? '2026-11-14'}`;
const cfgL = (stand: string, datum: string, mehr = '') => ({ template: 1, description: LINUX(stand, datum) + mehr, scsi0: 'nvme-cs001:base-1-disk-0,discard=on,size=3584M', net0: 'virtio=AA,bridge=vmbr0', memory: '2048', cores: 2 });

describe('v2046 Vorlagenpflege — Logik', () => {
  it('liest Linux-, Windows- und fremde Vorlagen', () => {
    expect(vorlageAus({ vmid: 9020, name: 'ubuntu-2404-20261017', node: 'pve3' }, cfgL('20261017', '2026-10-22'))).toMatchObject({ art: 'linux', familie: 'ubuntu-24.04', stand: '20261017', gebaut: '2026-10-22', storage: 'nvme-cs001', bridge: 'vmbr0', ersetzt: [] });
    const w = vorlageAus({ vmid: 9100, name: 'win2025-std-core', node: 'pve' }, { description: `${WIN()}\nMEDIENPRUEFUNG {"version":1,"ok":true,"build":"26100.34034"}\n`, scsi0: 'data2-pve:base-9100-disk-1,size=128G', net0: 'virtio=AA,bridge=vmbr1,tag=30', memory: 8192, cores: 4 });
    expect(w).toMatchObject({ art: 'windows', familie: 'server-standard-core en-us', stand: '26100.34034', diskGb: 128, vlan: 30, memory: 8192, iso: 'local:iso/win-server-2025-eval-26100.32230-en-us.iso', virtioIso: 'local:iso/virtio-win-0.1.302.iso', gebaut: '2026-11-14' });
    expect(vorlageAus({ vmid: 9100, name: 'w', node: 'pve' }, { description: WIN() }).stand).toBe('26100.32230');
    expect(vorlageAus({ vmid: 9000, name: 'rocky-9-generic-cloud', node: 'pve' }, { description: 'irgendwas' })).toMatchObject({ art: 'fremd', ersetzt: [] });
    // ein Text mitten in einer fremden Beschreibung macht die Vorlage nicht zu einer eigenen
    expect(vorlageAus({ vmid: 1, name: 'x', node: 'pve' }, { description: `Kopie: ${LINUX('20261017', '2026-10-22')}` }).art).toBe('fremd');
  });

  it('Marken stehen vor der Medienprüfung, die Zeile bleibt gültig; erneutes Setzen verdoppelt nichts', () => {
    const eins = mitProbeMarken(`${WIN()}\nMEDIENPRUEFUNG {"version":1}`, '2026-12-27', 'gestartet', [9100]);
    expect(medienAusBeschreibung(eins)).toBe('{"version":1}');
    const zwei = mitProbeMarken(eins, '2026-12-28', 'gestartet', [9100, 9099]);
    expect(zwei.match(/^PROBE /gm)).toHaveLength(1);
    expect(vorlageAus({ vmid: 9113, name: 'n', node: 'pve' }, { description: zwei })).toMatchObject({ probe: '2026-12-28', ersetzt: [9100, 9099] });
  });

  const v = (vmid: number, gebaut: string, o: Partial<VmVorlage> = {}): VmVorlage => ({ vmid, name: `t${vmid}`, node: 'pve', art: 'linux' as const, familie: 'ubuntu-24.04', gebaut, ersetzt: [] as number[], ...o });
  it('Nachfolgerin nur nach bestandener Probe; die neueste gewinnt', () => {
    const l = [v(9020, '2026-10-22'), v(9037, '2026-12-27', { ersetzt: [9020], probe: '2026-12-27' }), v(9038, '2027-01-27', { ersetzt: [9037, 9020] })];
    expect(nachfolgerin(l, 9020)?.vmid).toBe(9037);
    l[2]!.probe = '2027-01-27';
    expect(nachfolgerin(l, 9020)?.vmid).toBe(9038);
    expect(nachfolgerin(l, 9038)).toBeUndefined();
  });
  it('Aufräumen: letzte Vorgängerin bleibt, Geschütztes, Verknüpftes, Fremdes und andere Familien nie', () => {
    const neu = v(9040, '2027-02-01', { ersetzt: [9039, 9038, 9037, 9036, 9031], probe: '2027-02-01' });
    const l = [neu, v(9039, '2027-01-01'), v(9038, '2026-12-01'), v(9037, '2026-11-01', { geschuetzt: true }), v(9036, '2026-10-01'), v(9031, '2026-10-01', { familie: 'debian-13' }), v(9020, '2026-09-01')];
    const r = ueberzaehlige(l, neu, new Set([9036]));
    expect(r.weg.map(x => x.vmid)).toEqual([9038]);
    expect(r.behalten.map(x => x.v.vmid)).toEqual([9039, 9037, 9036]);
    expect(ueberzaehlige([neu, v(9039, '2027-01-01')], neu, new Set()).weg).toEqual([]);
  });
  it('verknüpfte Klone und freie VMIDs', () => {
    expect([...verknuepfteVorlagen([{ vmid: 9020, cfg: { scsi0: 'x:base-9020-disk-0' } }, { vmid: 140, cfg: { scsi0: 'x:base-9020-disk-0/vm-140-disk-0,size=3G' } }])]).toEqual([9020]);
    expect(freieVorlagenVmid('linux', [9020, 9021], [v(9030, '', { ersetzt: [9022] })])).toBe(9023);
    expect(freieVorlagenVmid('windows', [9110, 9111, 9112], [])).toBe(9113);
  });
  it('Windows-Probe: erst fertig ohne laufende Einrichtung und mit SSH-Dienst', () => {
    expect(probeWinErgebnis('PROBE setup=0 oobe=0 build=26100.34034 sshd=Running')).toMatchObject({ fertig: true, build: '26100.34034' });
    expect(probeWinErgebnis('PROBE setup=1 oobe=1 build=26100.34034 sshd=Running').fertig).toBe(false);
    expect(probeWinErgebnis('PROBE setup=0 oobe=0 build=26100.34034 sshd=').fertig).toBe(false);
    expect(probeWinErgebnis('').fertig).toBe(false);
  });
});

describe('v2046 Vorlagenpflege — Proxmox', () => {
  const imChange = { ausChange: true } as never;
  function welt(konfigs: Record<number, Record<string, unknown> & { name: string }>, o: { laeuftDurch?: boolean; verknuepftGeht?: boolean; inhalt?: string[]; gast?: string } = {}) {
    const px = new ProxmoxSkill({ baseUrl: 'https://pve:8006', tokenId: 't', tokenSecret: 's' } as never);
    const a = px as unknown as Record<string, unknown>;
    const k = konfigs; const rufe: string[] = []; const zustand: Record<number, string[]> = {};
    a.zustandAbstandMs = 1; a.probeAbstandMs = 1;
    a.getAllVms = async () => Object.entries(k).map(([id, c]) => ({ vmid: Number(id), name: c.name, node: 'pve', type: 'qemu', status: 'stopped', ...(c.template ? { template: 1 } : {}) }));
    a.get = async (p: string) => {
      const m = /\/qemu\/(\d+)\/(config|status\/current)/.exec(p);
      if (m && m[2] === 'config') { if (!k[Number(m[1])]) throw new Error('404'); return { ...k[Number(m[1])] }; }
      if (m) { const z = zustand[Number(m[1])] ?? ['stopped']; return { status: z.length > 1 ? z.shift() : z[0] }; }
      if (p.includes('/content?')) return (o.inhalt ?? []).map(volid => ({ volid }));
      if (p === '/storage/local') return { path: '/var/lib/vz' };
      return {};
    };
    const setze = (id: number, b: Record<string, unknown>) => { const { delete: weg, ...rest } = b; Object.assign(k[id]!, rest); for (const f of String(weg ?? '').split(',')) if (f) delete k[id]![f]; };
    a.post = async (p: string, b: Record<string, unknown>) => {
      rufe.push(`POST ${p} ${JSON.stringify(b)}`);
      const cl = /\/qemu\/(\d+)\/clone/.exec(p);
      if (cl) { if (b.full === 0 && o.verknuepftGeht === false) throw new Error('linked clone feature is not supported'); const { template: _t, ...rest } = k[Number(cl[1])]!; k[Number(b.newid)] = { ...rest, name: String(b.name), description: b.description }; return 'UPID:x'; }
      const c = /\/qemu\/(\d+)\/config/.exec(p); if (c) setze(Number(c[1]), b);
      const s = /\/qemu\/(\d+)\/status\/start/.exec(p); if (s) zustand[Number(s[1])] = o.laeuftDurch === false ? ['stopped'] : ['stopped', 'running', 'running', 'stopped'];
      return 'UPID:x';
    };
    a.api = async (m: string, p: string, b: Record<string, unknown>) => { rufe.push(`${m} ${p}`); const c = /\/qemu\/(\d+)\/config/.exec(p); if (c) setze(Number(c[1]), b); return null; };
    a.del = async (p: string) => { rufe.push(`DELETE ${p}`); const m = /\/qemu\/(\d+)\?/.exec(p); if (m) delete k[Number(m[1])]; return 'UPID:x'; };
    a.aufgabeOderFehler = async () => undefined;
    a.gastAusfuehren = async () => ({ code: 0, stdout: o.gast ?? '', stderr: '' });
    const snippets: string[] = [];
    px.setVmFabrik({ snippetSchreiben: async (_n: string, pfad: string, t: string) => { snippets.push(`+${pfad} ${t}`); }, snippetEntfernen: async (_n: string, pfad: string) => { snippets.push(`-${pfad}`); }, abmelden: async () => '' } as never);
    return { px, k, rufe, snippets };
  }
  const zwei = () => ({ 9020: { name: 'ubuntu-alt', ...cfgL('20261017', '2026-10-22') }, 9021: { name: 'ubuntu-neu', ...cfgL('20261213', '2026-12-27') } });

  it('Probe Linux: ohne Netz gestartet, danach gelöscht, Vermerk erst nach Erfolg', async () => {
    const w = welt(zwei());
    const r = await w.px.execute({ action: 'probe_vorlage', vmid: 9021, vm_name: 'ubuntu-neu', ersetzt: 9020 }, imChange);
    expect(r.success, r.error).toBe(true);
    expect(w.k[9950]).toBeUndefined();
    const start = w.rufe.findIndex(x => x.includes('/status/start')), netzWeg = w.rufe.findIndex(x => x.includes('"delete":"net0"'));
    expect(netzWeg).toBeGreaterThan(-1); expect(netzWeg).toBeLessThan(start);
    expect(w.snippets[0]).toContain('mode: poweroff'); expect(w.snippets[1]).toMatch(/^-\/var\/lib\/vz\/snippets\//);
    expect(w.k[9021]!.description).toMatch(/PROBE \d{4}-\d{2}-\d{2} bestanden: .*\nERSETZT 9020$/);
    expect(w.k[9020]!.description).not.toContain('PROBE');
  });
  it('Probe nicht bestanden: kein Vermerk, Probe-VM trotzdem weg', async () => {
    const w = welt(zwei(), { laeuftDurch: false });
    (w.px as unknown as Record<string, unknown>).warteZustand = async () => false;
    const r = await w.px.execute({ action: 'probe_vorlage', vmid: 9021, vm_name: 'ubuntu-neu', ersetzt: 9020 }, imChange);
    expect(r.success).toBe(false); expect(r.error).toContain('bisherige Vorlage gilt weiter');
    expect(w.k[9950]).toBeUndefined(); expect(w.k[9021]!.description).not.toContain('PROBE');
  });
  it('Probe Windows über den Gast-Agenten; ohne verknüpften Klon vollständig geklont', async () => {
    const w = welt({ 9113: { name: 'win-neu', template: 1, description: `${WIN({ build: '26100.40000' })}\nMEDIENPRUEFUNG {"version":1}`, scsi0: 'd:base-9113-disk-1,size=128G', net0: 'virtio=A,bridge=vmbr0' } }, { verknuepftGeht: false, gast: 'PROBE setup=0 oobe=0 build=26100.40000 sshd=Running' });
    const r = await w.px.execute({ action: 'probe_vorlage', vmid: 9113, vm_name: 'win-neu' }, imChange);
    expect(r.success, r.error).toBe(true);
    expect(w.rufe.some(x => x.includes('/clone') && x.includes('"full":1'))).toBe(true);
    expect(medienAusBeschreibung(String(w.k[9113]!.description))).toBe('{"version":1}');
  });
  it('Grenzen: falscher Name, andere Familie, fremde Vorlage, fremde VM mit Probe-Namen, außerhalb eines Changes', async () => {
    const lauf = async (k: Parameters<typeof welt>[0], i: Record<string, unknown>, ctx = imChange) => { const w = welt(k); const r = await w.px.execute({ action: 'probe_vorlage', ...i }, ctx); return { r, w }; };
    expect((await lauf(zwei(), { vmid: 9021, vm_name: 'falsch' })).r.error).toContain('heißt');
    expect((await lauf({ ...zwei(), 9030: { name: 'deb', ...cfgL('x', '2026-10-22'), description: 'Vorlage von Alfred (I5) aus b:import/debian-12-20261021-2638.qcow2, angelegt 2026-10-22' } }, { vmid: 9021, vm_name: 'ubuntu-neu', ersetzt: 9030 })).r.error).toContain('nicht ersetzen');
    expect((await lauf({ 9000: { name: 'rocky', template: 1, description: 'fremd' } }, { vmid: 9000, vm_name: 'rocky' })).r.error).toContain('keine Vorlage von Alfred');
    const fremd = await lauf({ ...zwei(), 200: { name: 'alfred-probe-9021', description: 'meine VM' } }, { vmid: 9021, vm_name: 'ubuntu-neu' });
    expect(fremd.r.error).toContain('keine Probe-VM'); expect(fremd.w.k[200]).toBeDefined();
    const rest = await lauf({ ...zwei(), 9950: { name: 'alfred-probe-9021', description: `${PROBE_VM_TEXT}: alt` } }, { vmid: 9021, vm_name: 'ubuntu-neu' });
    expect(rest.r.success, rest.r.error).toBe(true);
    expect((await lauf(zwei(), { vmid: 9021, vm_name: 'ubuntu-neu' }, {} as never)).r.error).toContain('nur als Schritt eines freigegebenen Changes');
  });
  it('Aufräumen löscht die vorletzte Vorlage mit Image, nie ohne Probe, nie bei unlesbarer Konfiguration', async () => {
    const drei = () => ({ ...zwei(), 9019: { name: 'ubuntu-uralt', ...cfgL('20260901', '2026-09-01') } });
    const ohne = welt(drei());
    expect((await ohne.px.execute({ action: 'vorlagen_aufraeumen', vmid: 9021, vm_name: 'ubuntu-neu' }, imChange)).error).toContain('noch nicht erprobt');
    const k = drei(); k[9021].description += '\nPROBE 2026-12-27 bestanden: ok\nERSETZT 9020, 9019';
    const w = welt(k, { inhalt: ['backupshare:import/ubuntu-24.04-20261213.qcow2', 'backupshare:import/ubuntu-24.04-20260901.qcow2', 'backupshare:import/ubuntu-24.04-20261017.qcow2'] });
    const r = await w.px.execute({ action: 'vorlagen_aufraeumen', vmid: 9021, vm_name: 'ubuntu-neu' }, imChange);
    expect(r.success, r.error).toBe(true);
    expect(r.data).toMatchObject({ entfernt: [9019], behalten: [9020] });
    expect((r.data as { dateien: string[] }).dateien).toHaveLength(2);
    expect(w.k[9020]).toBeDefined(); expect(w.k[9019]).toBeUndefined();
    const k2 = drei(); k2[9021].description += '\nPROBE 2026-12-27 bestanden: ok\nERSETZT 9020, 9019';
    const u = welt(k2); const a = u.px as unknown as Record<string, unknown>; const alt = a.getAllVms as () => Promise<unknown[]>;
    a.getAllVms = async () => [...await alt(), { vmid: 300, name: 'weg', node: 'aus', type: 'qemu' }];
    expect((await u.px.execute({ action: 'vorlagen_aufraeumen', vmid: 9021, vm_name: 'ubuntu-neu' }, imChange)).success).toBe(false);
    expect(u.k[9019]).toBeDefined();
  });
  it('Aufräumen Windows: ISO nur, wenn es weder Vorlage noch VM mehr braucht', async () => {
    const t = (name: string, d: string, mehr = '') => ({ name, template: 1, description: d + mehr });
    const w = welt({ 9110: t('a', WIN({ build: '26100.1000', datum: '2026-09-01' })), 9111: t('b', WIN({ build: '26100.2000', datum: '2026-10-01' })), 9113: t('c', WIN({ build: '26100.3000', datum: '2026-12-01' }), '\nPROBE 2026-12-01 bestanden: ok\nERSETZT 9111, 9110') } as never,
      { inhalt: ['local:iso/win-server-2025-eval-26100.1000-en-us.iso', 'local:iso/virtio-win-0.1.302.iso'] });
    const r = await w.px.execute({ action: 'vorlagen_aufraeumen', vmid: 9113, vm_name: 'c' }, imChange);
    expect(r.success, r.error).toBe(true);
    expect((r.data as { dateien: string[] }).dateien).toEqual(['pve local:iso/win-server-2025-eval-26100.1000-en-us.iso']);
  });
  it('provision: ersetzte Vorlage → erprobte neue; vorlage_genau hält fest; list_vorlagen nennt freie VMIDs', async () => {
    const k = zwei(); k[9021].description += '\nPROBE 2026-12-27 bestanden: ok\nERSETZT 9020';
    const w = welt(k); const f = (w.px as unknown as { vorlageErsetzen(i: unknown): Promise<{ vmid: number; hinweis: string }> });
    expect(await f.vorlageErsetzen({ template: '9020' })).toMatchObject({ vmid: 9021, hinweis: expect.stringContaining('ersetzt') });
    expect(await f.vorlageErsetzen({ template: '9020', vorlage_genau: true })).toEqual({ vmid: 9020, hinweis: '' });
    const l = await w.px.execute({ action: 'list_vorlagen' }, {} as never);
    expect(l.data).toMatchObject({ naechste: { linux: 9022, windows: 9110 } });
  });
  it('download_image: vorhandener Stand wird übernommen', async () => {
    const px = new ProxmoxSkill({ baseUrl: 'https://pve:8006', tokenId: 't', tokenSecret: 's' } as never); const a = px as unknown as Record<string, unknown>;
    a.get = async (p: string) => (p.endsWith('/storage') ? [{ storage: 'b', content: 'import' }] : [{ volid: 'b:import/ubuntu-24.04-20261213.qcow2' }]);
    const r = await px.execute({ action: 'download_image', node: 'pve', storage: 'b', url: 'https://cloud-images.ubuntu.com/releases/noble/release-20261213/ubuntu-24.04-server-cloudimg-amd64.img', checksum: 'a'.repeat(64), checksum_algorithm: 'sha256', filename: 'ubuntu-24.04-20261213.qcow2' }, imChange);
    expect(r.data).toMatchObject({ vorhanden: true, volid: 'b:import/ubuntu-24.04-20261213.qcow2' });
  });
});

describe('v2046 Windows-Updates beim Bau', () => {
  it('nach OpenSSH, vor Cloudbase-Init und sysprep; offene Sicherheitsupdates brechen ab; Spuren werden entfernt', () => {
    for (const v of WIN_VARIANTEN) {
      const t = setupSkript({ variante: v }); const i = (s: string) => { const n = t.indexOf(s); expect(n, s).toBeGreaterThan(-1); return n; };
      expect(i('Marke "OpenSSH')).toBeLessThan(i('Microsoft.Update.Session'));
      expect(i('Microsoft.Update.Session')).toBeLessThan(i('Marke "Cloudbase-Init"'));
      expect(i('throw "Sicherheitsupdates nicht eingespielt')).toBeLessThan(i('sysprep.exe'));
      expect(i('Register-ScheduledTask')).toBeLessThan(i('Restart-Computer'));
      expect(i('Unregister-ScheduledTask')).toBeGreaterThan(i('Marke "Aufraeumen"'));
      expect(i('$mp.build =')).toBeLessThan(t.lastIndexOf('MpSchreiben'));
      expect(t).toContain(`$upRunde -ge ${UPDATE_RUNDEN}`);
      // Windows PowerShell 5.1 liest die Datei ohne BOM als ANSI
      expect(/^[\x00-\x7f]*$/.test(t), v).toBe(true);
    }
  });
});
