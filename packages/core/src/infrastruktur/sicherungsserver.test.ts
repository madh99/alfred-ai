import { describe, it, expect } from 'vitest';
import { PbsLeser, pbsLage, pbsStoerung, pbsSchwere, pbsMeldung, pbsText, pbsTitelAnfang, pbsTresorName, replikationsMaengel, replikationsMeldung, replikationsSchwere, replikationsText, type PbsDaten, type PbsStand, type PbsTask } from './sicherungsserver.js';
import { VORLAGEN, type StandardKontext } from './standard-vorlagen.js';
import { pruefeChangePlan } from './change-schritte.js';
import { festerAlarmSchluessel } from '../ereignisse/befunde.js';

const JETZT = Date.parse('2027-01-02T13:00:00Z');
const s = (iso: string) => Date.parse(iso) / 1000;
const stand = (id: string, zeit: string, state?: string): PbsStand => ({ 'backup-type': 'vm', 'backup-id': id, 'backup-time': s(zeit), size: 1e9, ...(state ? { verification: { state, upid: 'UPID:x' } } : {}) });
const task = (worker_type: string, start: string, status: string | undefined = 'OK'): PbsTask => ({ upid: `UPID:${worker_type}:${start}`, worker_type, starttime: s(start), ...(status ? { endtime: s(start) + 60, status } : {}) });
const gesund: PbsTask[] = [task('verificationjob', '2026-12-27T06:00:00Z'), task('garbage_collection', '2027-01-02T06:30:00Z')];
const daten = (o: Partial<PbsDaten> = {}): PbsDaten => ({ tasks: gesund, staende: [stand('116', '2026-12-27T03:08:00Z', 'ok')], gc: { 'still-bad': 0 }, status: { total: 4000, used: 3400, avail: 600 }, ...o });

describe('v2077 Sicherungsserver', () => {
  it('Realfall sql02: defekter Stand vom 29.11. mit neuerem geprüftem Stand → Befund, aber nicht kritisch', () => {
    const l = pbsLage('pbs-pve2', daten({ staende: [stand('116', '2026-11-29T03:08:29Z', 'failed'), stand('116', '2026-12-27T03:08:29Z', 'ok'), stand('116', '2027-01-01T03:07:00Z')] }), JETZT);
    expect(l.defekt).toEqual([{ gast: 'VM 116', zeit: s('2026-11-29T03:08:29Z'), ersatz: s('2026-12-27T03:08:29Z') }]);
    expect(pbsStoerung(l)).toBe(true);
    expect(pbsSchwere(l)).toBe('medium');
    expect(`sicherungsserver: ${pbsMeldung(l)}`.startsWith(pbsTitelAnfang('pbs-pve2'))).toBe(true);
    expect(pbsText(l)).toMatch(/nicht wiederherstellbar.*neuerer Stand.*geprüft und in Ordnung/);
    expect(pbsText(l)).toContain('belegt sind 85 %');
  });
  it('ungeprüfte neuere Stände sind kein Ersatz; ein guter Stand einer anderen VM auch nicht', () => {
    const l = pbsLage('p', daten({ staende: [stand('116', '2026-12-27T03:00:00Z', 'failed'), stand('116', '2027-01-01T03:00:00Z'), stand('117', '2027-01-01T03:00:00Z', 'ok')] }), JETZT);
    expect(l.defekt[0]!.ersatz).toBeUndefined();
    expect(pbsSchwere(l)).toBe('critical');
  });
  it('gesund → keine Störung', () => { expect(pbsStoerung(pbsLage('p', daten(), JETZT))).toBe(false); });
  it('Prüflauf fehlt, ist zu alt oder gescheitert; eine Einzelprüfung zählt nicht', () => {
    const gc = gesund[1]!;
    expect(pbsLage('p', daten({ tasks: [gc] }), JETZT).pruefung).toContain('kein Prüflauf');
    expect(pbsLage('p', daten({ tasks: [gc, task('verify_snapshot', '2027-01-02T10:00:00Z')] }), JETZT).pruefung).toContain('kein Prüflauf');
    expect(pbsLage('p', daten({ tasks: [gc, task('verificationjob', '2026-12-23T06:00:00Z')] }), JETZT).pruefung).toContain('letzter Prüflauf');
    expect(pbsLage('p', daten({ tasks: [gc, task('verificationjob', '2026-12-27T06:00:00Z', 'connection error')] }), JETZT).pruefung).toContain('gescheitert');
  });
  it('Prüflauf endet wegen des defekten Stands als Fehler → nur einmal gemeldet', () => {
    const l = pbsLage('p', daten({ tasks: [gesund[1]!, task('verificationjob', '2026-12-27T06:00:00Z', 'verification failed')], staende: [stand('1', '2026-12-27T03:00:00Z', 'failed')] }), JETZT);
    expect(l.pruefung).toBeUndefined();
  });
  it('Aufräumen: zu alt, gescheitert, Warnungen sind in Ordnung, ein laufender Lauf ist kein Fehler', () => {
    const v = gesund[0]!;
    expect(pbsLage('p', daten({ tasks: [v, task('garbage_collection', '2026-12-29T06:30:00Z')] }), JETZT).aufraeumen).toContain('letzter Aufräumlauf');
    expect(pbsLage('p', daten({ tasks: [v, task('garbage_collection', '2026-12-29T06:30:00Z'), { upid: 'x', worker_type: 'garbage_collection', starttime: s('2027-01-02T06:30:00Z') }] }), JETZT).aufraeumen).toBeUndefined();
    expect(pbsLage('p', daten({ tasks: [v, task('garbage_collection', '2027-01-02T06:30:00Z', 'abort')] }), JETZT).aufraeumen).toContain('gescheitert');
    expect(pbsLage('p', daten({ tasks: [v, task('garbage_collection', '2027-01-02T06:30:00Z', 'WARNINGS: 2')] }), JETZT).aufraeumen).toBeUndefined();
    expect(pbsLage('p', daten({ gc: { 'still-bad': 3 } }), JETZT).aufraeumen).toContain('3 beschädigte');
  });
  it('leerer Speicher ist kein Befund', () => { expect(pbsStoerung(pbsLage('p', { tasks: [], staende: [] }, JETZT))).toBe(false); });
  it('Befundschlüssel hängen nicht an Zahlen', () => {
    expect(pbsTresorName('pbs-pve2')).toBe('pbs-pve2-alfred-audit');
    expect(festerAlarmSchluessel({ source: 'sicherungsserver', message: 'pbs-pve2 1 Sicherungsstand defekt (VM 116)' })).toBe('sicherungsserver:pbs-pve2');
    expect(festerAlarmSchluessel({ source: 'replikation', message: 'cluster 2 Replikationen gestört (103 → pve)' })).toBe('replikation:cluster');
  });
});

describe('v2077 PbsLeser', () => {
  const welt = (o: { ersteAntwort?: number } = {}) => {
    const rufe: Array<{ url: string; init: RequestInit }> = []; let pw = 0; let einmal = o.ersteAntwort; let uhr = JETZT;
    const leser = new PbsLeser({
      basis: 'https://x:8007', datastore: 'backup', jetzt: () => uhr, passwort: async () => { pw++; return 'ge+heim&1'; },
      holen: async (url, init) => {
        rufe.push({ url, init });
        if (url.endsWith('/access/ticket')) return new Response(JSON.stringify({ data: { ticket: 'PBS:abc==' } }));
        if (einmal) { const st = einmal; einmal = undefined; return new Response('', { status: st }); }
        return new Response(JSON.stringify({ data: url.includes('/gc') ? { 'still-bad': 0 } : url.includes('/status') ? { used: 1, avail: 1 } : [] }));
      },
    });
    return { leser, rufe, pw: () => pw, weiter: (ms: number) => { uhr += ms; } };
  };
  it('nur lesende Aufrufe, Passwort kodiert im Körper, Ticket wiederverwendet bis zum Ablauf', async () => {
    const w = welt();
    await w.leser.lies(); const n = w.pw(); await w.leser.lies();
    expect(w.pw()).toBe(n);
    expect(w.rufe.filter(r => r.init.method !== 'GET').every(r => r.url.endsWith('/access/ticket'))).toBe(true);
    expect(w.rufe.some(r => r.url.includes('ge+heim') || r.url.includes('PBS:'))).toBe(false);
    expect(String(w.rufe[0]!.init.body)).toContain('password=ge%2Bheim%261');
    w.weiter(91 * 60_000); await w.leser.lies();
    expect(w.pw()).toBeGreaterThan(n);
  });
  it('eine parallele Lesung meldet sich nur einmal an', async () => { const w = welt(); await w.leser.lies(); expect(w.pw()).toBe(1); });
  it('abgelaufenes Ticket → einmal neu anmelden; fehlendes Recht → Fehler', async () => {
    const w = welt({ ersteAntwort: 401 }); await w.leser.lies(); expect(w.pw()).toBe(2);
    await expect(welt({ ersteAntwort: 403 }).leser.lies()).rejects.toThrow('HTTP 403');
  });
});

describe('v2077 Replikation', () => {
  const jetzt = JETZT / 1000;
  const z = (o: Record<string, unknown>) => ({ id: '103-1', guest: 103, source: 'pve1', target: 'pve', last_sync: jetzt - 900, last_try: jetzt - 900, next_sync: jetzt + 900, fail_count: 0, ...o }) as never;
  const namen = new Map([[103, 'dns']]);
  it('gesund, abgeschaltet, einmaliger Fehler, nie gelaufen, gerade laufend → kein Mangel', () => {
    expect(replikationsMaengel([z({}), z({ disable: 1, next_sync: 1793662200 }), z({ fail_count: 1 }), z({ last_sync: 0, last_try: 0, next_sync: 1800 }), z({ next_sync: jetzt - 9000, pid: 4711 })], namen, JETZT)).toEqual([]);
  });
  it('zweimal gescheitert oder überfällig → Mangel mit Alter des letzten Abgleichs', () => {
    const m = replikationsMaengel([z({ fail_count: 3, error: 'no\nspace' }), z({ id: '104-0', guest: 104, next_sync: jetzt - 3 * 3600, last_sync: jetzt - 30 * 3600 })], namen, JETZT);
    expect(m.map(x => x.grund)).toEqual(['3-mal in Folge gescheitert: no space', 'seit 3 h überfällig']);
    expect(replikationsSchwere(m)).toBe('critical');
    expect(replikationsSchwere([m[0]!])).toBe('medium');
    expect(replikationsMeldung(m)).toBe('cluster 2 Replikationen gestört (103 dns → pve, 104 → pve)');
    expect(replikationsText(m)).toContain('Letzter Abgleich');
  });
});

describe('v2077 Standard-Vorlage Wiederherstellungsprobe', () => {
  const v = VORLAGEN.find(x => x.key === 'restore_test')!;
  const kand = [{ assetId: 'a1', vmid: 126, name: 'app', node: 'pve1', zeit: s('2027-01-03T03:05:00Z'), gb: 40 }, { assetId: 'a2', vmid: 142, name: 'web', node: 'pve', zeit: s('2027-01-03T03:09:00Z'), gb: 20 }];
  const k = (o: Partial<StandardKontext> = {}) => ({ jetzt: new Date('2027-01-09T10:00:00Z'), restoreKandidaten: async () => kand, anzahl: async () => 0, ...o }) as unknown as StandardKontext;
  it('nimmt reihum die am seltensten erprobte VM, der Plan besteht die Planprüfung', async () => {
    const r = await v.erzeuge!({}, k({ anzahl: async (_v, m) => (m === 'vm:126' ? 1 : 0) }));
    if ('fehler' in r) throw new Error(r.fehler);
    expect(r.merkmal).toBe('vm:142');
    const p = r.plan as { schritte: Array<Record<string, unknown>>; geplantAb?: string };
    expect(p.schritte[0]).toMatchObject({ aktion: 'probe_sicherung', parameter: { vmid: 142, vm_name: 'web' } });
    expect(p.geplantAb).toBeTruthy();
    const proxmox = { metadata: { name: 'proxmox', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['probe_sicherung', 'vm_status'] }, vmid: { type: 'number' }, vm_name: { type: 'string' }, node: { type: 'string' } }, required: ['action'] } } };
    const g = pruefeChangePlan(r.plan, { skill: n => (n === 'proxmox' ? proxmox : undefined) as never, asset: x => ({ id: x, name: x }), changes: [] });
    expect(g.fehler).toEqual([]);
  });
  it('bestimmte VM auf Wunsch, unbekannte oder leere Auswahl → Fehler', async () => {
    const r = await v.erzeuge!({ vm: 'APP' }, k()); expect('merkmal' in r && r.merkmal).toBe('vm:126');
    expect(await v.erzeuge!({ vm: 100 }, k())).toMatchObject({ fehler: expect.stringContaining('keine erprobbare') });
    expect(await v.erzeuge!({}, k({ restoreKandidaten: async () => [] }))).toMatchObject({ fehler: expect.stringContaining('keine VM') });
  });
});
