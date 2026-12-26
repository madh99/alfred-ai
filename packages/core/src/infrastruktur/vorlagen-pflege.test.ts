import { describe, it, expect } from 'vitest';
import { ProxmoxSkill } from '@alfred/skills';
import { faelligeVorlage, gepflegte, neueresImage, linuxSchritte, windowsSchritte, paketlisteUrl, lesePaketliste, vorlagenZeilen, type CloudImage, type VmVorlage, type WindowsQuellen } from './vorlagen-pflege.js';
import { VORLAGEN, type StandardKontext } from './standard-vorlagen.js';
import { pruefeChangePlan, type PruefKontext } from './change-schritte.js';
import { rueckwegSchritte } from './change-lauf.js';
import { VORLAGEN_HOST } from './schwachstellen/bewertung.js';

// v2046 — VM-Vorlagen erneuern (Owner 26.12.)
const jetzt = new Date('2026-12-27T05:00:00Z');
const L = (o: Partial<VmVorlage> = {}): VmVorlage => ({ vmid: 9020, name: 'ubuntu-2404-20261017', node: 'pve3', art: 'linux', familie: 'ubuntu-24.04', distro: 'ubuntu-24.04', stand: '20261017', image: 'backupshare:import/ubuntu-24.04-20261017.qcow2', gebaut: '2026-10-22', storage: 'nvme-cs001', memory: 2048, cores: 2, bridge: 'vmbr0', ersetzt: [], ...o });
const W = (o: Partial<VmVorlage> = {}): VmVorlage => ({ vmid: 9100, name: 'win2025-std-core', node: 'pve', art: 'windows', familie: 'server-standard-core en-us', variante: 'server-standard-core', sprache: 'en-us', stand: '26100.32230', iso: 'local:iso/win-server-2025-eval-26100.32230-en-us.iso', virtioIso: 'local:iso/virtio-win-0.1.302.iso', gebaut: '2026-11-14', storage: 'data2-pve', memory: 8192, cores: 4, diskGb: 128, ersetzt: [], ...o });
const FREMD: VmVorlage = { vmid: 9000, name: 'rocky-9-generic-cloud', node: 'pve', art: 'fremd', ersetzt: [] };
const I: CloudImage = { distro: 'ubuntu-24.04', stand: 'release-20261213', url: 'https://cloud-images.ubuntu.com/releases/noble/release-20261213/ubuntu-24.04-server-cloudimg-amd64.img', checksum: 'a'.repeat(64), checksum_algorithm: 'sha256', filename: 'ubuntu-24.04-20261213.qcow2' };
const Q: WindowsQuellen = {
  isos: [{ produkt: 'Windows Server 2025', version: '2025', build: '26100.40000', sprache: 'en-us', url: 'https://software-static.download.prss.microsoft.com/x.iso', filename: 'win-server-2025-eval-26100.40000-en-us.iso' }, { produkt: 'Windows 11 Enterprise', version: '11', build: '26300.9999', sprache: 'en-us', url: 'https://software-static.download.prss.microsoft.com/y.iso', filename: 'win11-enterprise-eval-26300.9999-en-us.iso' }],
  virtio: { url: 'https://fedorapeople.org/groups/virt/virtio-win/v.iso', filename: 'virtio-win-0.1.310.iso' },
  cloudbase: { version: '1.1.9', url: 'https://github.com/cloudbase/cloudbase-init/releases/download/1.1.9/CloudbaseInitSetup_1_1_9_x64.msi' },
};

describe('v2046 fällige Vorlage', () => {
  const f = (vorlagen: VmVorlage[], kritisch: string[] = [], images = [I]) => faelligeVorlage({ vorlagen, kritisch: new Set(kritisch), images, jetzt });
  it('monatlich, bei kritisch sofort, höchstens eine; Linux nur mit neuerem Stand', () => {
    expect(f([L(), W()])?.v.vmid).toBe(9020);
    expect(f([L(), W()], ['win2025-std-core'])).toMatchObject({ v: { vmid: 9100 }, kritisch: true });
    expect(f([L({ gebaut: '2026-12-20' })])).toBeUndefined();
    expect(f([L({ gebaut: '2026-12-26' })], ['ubuntu-2404-20261017'])?.kritisch).toBe(true);
    expect(f([L({ image: 'backupshare:import/ubuntu-24.04-20261213.qcow2' })], ['ubuntu-2404-20261017'])).toBeUndefined();
    expect(f([W({ gebaut: '2026-12-24' })], ['win2025-std-core'])).toBeUndefined();
    expect(f([FREMD])).toBeUndefined();
  });
  it('ersetzte Vorgängerinnen zählen nicht mehr; ohne bestandene Probe bleibt die alte in Pflege', () => {
    const neu = L({ vmid: 9037, name: 'neu', gebaut: '2026-12-26', ersetzt: [9020], probe: '2026-12-26' });
    expect(gepflegte([L(), neu, W(), FREMD]).map(v => v.vmid)).toEqual([9037, 9100]);
    expect(neueresImage(L({ distro: 'debian-12' }), [I])).toBeUndefined();
  });
});

describe('v2046 Standard-Vorlage (b)', () => {
  const px = new ProxmoxSkill({ baseUrl: 'https://pve:8006', tokenId: 't', tokenSecret: 's' } as never);
  const pctx: PruefKontext = { skill: n => (n === 'proxmox' ? px as never : undefined), asset: k => ({ id: k, name: k }), changes: [] };
  const vorlage = VORLAGEN.find(v => v.key === 'vorlage_neu_bauen')!;
  const kx = (vorlagen: VmVorlage[], o: Partial<StandardKontext> = {}) => ({ jetzt, zugangAsset: async (z: string) => `a-${z}`, anzahl: async () => 0, vmVorlagen: async () => ({ vorlagen, naechste: { linux: 9037, windows: 9113 } }), cloudImages: async () => [I], windowsQuellen: async () => Q, ...o }) as unknown as StandardKontext;
  const bau = async (vmid: number, k: StandardKontext) => { const e = await vorlage.erzeuge!({ vorlage: vmid }, k); if ('fehler' in e) throw new Error(e.fehler); return e; };
  it('Linux- und Windows-Plan bestehen die Planprüfung mit dem echten Proxmox-Skill', async () => {
    for (const id of [9020, 9100]) expect(pruefeChangePlan((await bau(id, kx([L(), W()]))).plan, pctx).fehler, String(id)).toEqual([]);
  });
  it('Linux: gleicher Ort wie bisher, Probe vor dem Aufräumen, Name trägt den Stand', async () => {
    const { plan, merkmal } = await bau(9020, kx([L(), W()]));
    expect(merkmal).toBe('vorlage:ubuntu-24.04'); expect(plan.geplantAb).toBeUndefined();
    const s = plan.schritte as Array<{ aktion: string; parameter: Record<string, unknown> }>;
    expect(s.map(x => x.aktion)).toEqual(['download_image', 'create_template', 'probe_vorlage', 'vorlagen_aufraeumen']);
    expect(s[1]!.parameter).toMatchObject({ node: 'pve3', storage: 'nvme-cs001', hostname: 'ubuntu-2404-20261213', new_vmid: 9037 });
    expect(s[2]!.parameter).toMatchObject({ vmid: 9037, ersetzt: 9020 });
  });
  it('Windows: nachts, neues ISO; andere Hauptversion oder kein ISO → vorhandenes ISO', async () => {
    const { plan } = await bau(9100, kx([L(), W()]));
    expect(plan.geplantAb).toMatch(/T00:30/);
    expect((plan.schritte as Array<{ parameter?: { iso?: string } }>).find(x => x.parameter?.iso)?.parameter?.iso).toBe('local:iso/win-server-2025-eval-26100.40000-en-us.iso');
    const neu = windowsSchritte(W(), { ...Q, isos: [{ ...Q.isos[0]!, build: '29000.1' }] }, 9113, jetzt);
    expect('iso' in neu && neu.iso).toBe('local:iso/win-server-2025-eval-26100.32230-en-us.iso');
    const w11 = windowsSchritte(W({ variante: 'win11', name: 'win11-ent-eval-20261101', iso: 'local:iso/win11-enterprise-eval-26200.1-en-us.iso' }), Q, 9113, jetzt);
    expect('iso' in w11 && [w11.iso, w11.name]).toEqual(['local:iso/win11-enterprise-eval-26300.9999-en-us.iso', 'win11-ent-eval-20261227']);
    expect(windowsSchritte(W(), { isos: [] }, 9113, jetzt)).toHaveProperty('fehler');
  });
  it('Grenzen: fremd, abgelöst, kein neuer Stand, höchstens 1× in 7 Tagen, ohne Bestand', async () => {
    const f = async (id: number, k: StandardKontext) => { const e = await vorlage.erzeuge!({ vorlage: id }, k); return 'fehler' in e ? e.fehler : 'ok'; };
    expect(await f(9000, kx([FREMD]))).toContain('nicht von Alfred');
    expect(await f(9020, kx([L(), L({ vmid: 9037, ersetzt: [9020], probe: '2026-12-26' })]))).toContain('abgelöst');
    expect(await f(9020, kx([L()], { cloudImages: async () => [] }))).toContain('keinen neueren Stand');
    expect(await f(9020, kx([L()], { anzahl: async () => 1 }))).toContain('höchstens 1×');
    expect(await f(9020, kx([L()], { vmVorlagen: undefined }))).toContain('nicht verfügbar');
    expect(await f(1, kx([L()]))).toContain('keine VM-Vorlage');
  });
  it('Rückweg lässt ein schon vorhandenes Image stehen, ein selbst geladenes nicht', () => {
    const l = linuxSchritte(L(), I, 9037); if ('fehler' in l) throw new Error(l.fehler);
    const s = l.schritte.map((x, i) => ({ ...(x as object), nr: i + 1 })) as never;
    const erg = (vorhanden: boolean) => [{ nr: 1, ok: true, start: '', daten: { vorhanden } }, { nr: 2, ok: true, start: '' }];
    expect(rueckwegSchritte(s, erg(true)).map(x => x.nr)).toEqual([2]);
    expect(rueckwegSchritte(s, erg(false)).map(x => x.nr)).toEqual([2, 1]);
  });
});

describe('v2046 Vorlagen in der Schwachstellen-Überwachung', () => {
  const manifest = Array.from({ length: 120 }, (_, i) => `paket${i}:amd64\t1.${i}-1ubuntu1`).join('\n');
  it('Paketlisten der Herausgeber', () => {
    expect(paketlisteUrl(L())?.url).toBe('https://cloud-images.ubuntu.com/releases/noble/release-20261017/ubuntu-24.04-server-cloudimg-amd64.manifest');
    expect(paketlisteUrl(L({ distro: 'debian-12', stand: '20261021-2638' }))?.url).toBe('https://cloud.debian.org/images/cloud/bookworm/20261021-2638/debian-12-genericcloud-amd64-20261021-2638.json');
    expect(paketlisteUrl(L({ distro: 'rocky-9' }))).toBeUndefined();
    expect(lesePaketliste(manifest)[1]).toEqual({ name: 'paket1', version: '1.1-1ubuntu1' });
    expect(lesePaketliste(JSON.stringify({ items: [{}, { data: { packages: Array.from({ length: 100 }, (_, i) => ({ name: `p${i}`, version: '1' })) } }] }))).toHaveLength(100);
    expect(() => lesePaketliste('<html>')).toThrow('unvollständig');
  });
  it('jede Vorlage hat eine Zeile; Lücken mit Grund, nie still', async () => {
    const r = await vorlagenZeilen([FREMD, L(), L({ vmid: 9032, name: 'rocky', distro: 'rocky-9', familie: 'rocky-9' }), L({ vmid: 9030, name: 'deb', distro: 'debian-12', familie: 'debian-12' }), W(), W({ vmid: 9110, name: 'ohne', familie: 'win11 en-us', stand: undefined })],
      async url => { if (url.includes('debian')) throw new Error('HTTP 404'); return manifest; });
    const z = Object.fromEntries(r.vorlagen.map(x => [x.name, x]));
    expect(z['rocky-9-generic-cloud']!.hinweis).toContain('nicht von Alfred'); expect(z['ubuntu-2404-20261017']!.pakete).toHaveLength(120);
    expect(z.rocky!.hinweis).toContain('keine Paketliste'); expect(z.deb!.fehler).toContain('404');
    expect(r.microsoft[0]).toEqual({ host: VORLAGEN_HOST, name: 'win2025-std-core', anwendung: 'Windows-Vorlage', stand: { art: 'windows', build: '10.0.26100.32230', server: true } });
    expect(r.microsoft[1]!.fehler).toContain('Build');
  });
});
