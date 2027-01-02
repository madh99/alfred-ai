import { describe, it, expect } from 'vitest';
import {
  jobsAus, hoechstalterStunden, werteLaufAus, ursacheAus, sicherungsLagen, sicherungsAbgleich, sicherungTitel, sicherungsText, sicherungsVorschlag,
  schwereAus, istStoerung, serverBefund, SERVER_LESEN, type SicherungsRohdaten, type SicherungsTask,
} from './sicherungslauf.js';
import { festerAlarmSchluessel, passtZuBefund } from '../ereignisse/befunde.js';
import { befehlsklasse } from '../fernzugriff/regeln.js';
import { karteFuer } from '../vorgaenge/karte.js';

const s = (iso: string) => Date.parse(iso) / 1000;
const START = s('2027-01-02T03:00:01Z');
const KOPF = "INFO: starting new backup job: vzdump --notes-template '{{guestname}}' --exclude 105,106 --storage pbs-pve2 --mode snapshot --quiet 1 --all 1";
const ok = (id: number) => [`INFO: Starting Backup of VM ${id} (qemu)`, `INFO: Finished Backup of VM ${id} (00:00:08)`];
const fehl = (id: number, grund: string) => [`INFO: Starting Backup of VM ${id} (qemu)`, `ERROR: Backup of VM ${id} failed - ${grund}`, 'INFO: Failed at 2027-01-02 04:24:57'];
const HAENGT = ['INFO: Starting Backup of VM 103 (lxc)', ...[...Array(13)].map((_, i) => `INFO: processed 60.864 GiB in ${i + 2}m, uploaded 274.587 MiB`)];
const ZEITLIMIT = (id: number) => `VM ${id} qmp command 'backup' failed - backup connect failed: command error: http upgrade request timed out`;

const task = (node: string, log: string[], o: Partial<SicherungsTask> = {}): SicherungsTask => ({ node, upid: `UPID:${node}`, start: START, log: [KOPF, ...log], ...o });
const JOB = { id: 'alfred-pbs-taeglich', type: 'vzdump', enabled: 1, storage: 'pbs-pve2', schedule: '04:00', all: 1, exclude: '105,106' };
const GESTERN = s('2027-01-01T03:00:05Z');
const HEUTE = s('2027-01-02T03:10:00Z');
const roh = (tasks: SicherungsTask[], letzte: Record<number, number>, o: Partial<SicherungsRohdaten> = {}): SicherungsRohdaten => ({
  jobs: jobsAus([JOB]), tasks, letzte: { 'pbs-pve2': letzte }, server: { 'pbs-pve2': { host: '192.168.1.151', port: 8007 } }, unlesbar: [],
  gaeste: [{ vmid: 100, name: 'workVM', node: 'pve3' }, { vmid: 101, name: 'fs01', node: 'pve' }, { vmid: 103, name: 'influxDB2', node: 'pve1' }, { vmid: 105, name: 'prometheus', node: 'pve' }], ...o,
});
const DA = { 'pbs-pve2': true }, WEG = { 'pbs-pve2': false };
const um = (iso: string) => Date.parse(iso);

describe('v2076 Sicherungsläufe', () => {
  it('nur aktive Jobs; Ausschlüsse zählen nicht zum Umfang', () => {
    expect(jobsAus([JOB, { ...JOB, id: 'alt', enabled: 0 }])).toHaveLength(1);
    const l = sicherungsLagen(roh([], { 100: HEUTE, 101: HEUTE, 103: HEUTE }), DA, new Map(), um('2027-01-02T10:00:00Z'))[0]!;
    expect(l.umfang).toBe(3);
    expect(istStoerung(l, 0)).toBe(false);
    expect([hoechstalterStunden('04:00'), hoechstalterStunden('*-*-* 03:30'), hoechstalterStunden('sat 03:00')]).toEqual([30, 30, 192]);
  });

  it('ein Job je Node: Umfang nur aus den aktiven Jobs, kein Gast doppelt', () => {
    const je = (node: string, enabled = 1) => ({ ...JOB, id: `alfred-pbs-taeglich-${node}`, node, enabled });
    const d = (jobs: Array<Record<string, unknown>>) => roh([], { 100: GESTERN, 101: GESTERN, 103: GESTERN }, { jobs: jobsAus(jobs) });
    const jetzt = um('2027-01-02T10:00:00Z');
    expect(sicherungsLagen(d([je('pve'), je('pve1'), je('pve3'), { ...JOB, enabled: 0 }]), DA, new Map(), jetzt)[0]!.umfang).toBe(3);
    expect(sicherungsLagen(d([je('pve'), je('pve1', 0), je('pve3')]), DA, new Map(), jetzt)[0]!.veraltet.map(g => g.vmid)).toEqual([100, 101]);
  });

  it('Log auswerten: ok, gescheitert, abgebrochen, laufend', () => {
    const a = werteLaufAus(task('pve', [...ok(101), ...fehl(104, ZEITLIMIT(104)), 'INFO: Starting Backup of VM 118 (qemu)', 'ERROR: interrupted by signal'], { ende: START + 9 }));
    expect(a.storage).toBe('pbs-pve2');
    expect(a.gaeste.map(g => [g.vmid, g.ergebnis])).toEqual([[101, 'ok'], [104, 'fehler'], [118, 'abgebrochen']]);
    expect(a.gaeste[2]!.grund).toBe('interrupted by signal');
    expect(werteLaufAus(task('pve1', HAENGT))).toMatchObject({ gaeste: [{ vmid: 103, ergebnis: 'laeuft' }], stillMinuten: 12 });
    expect(werteLaufAus(task('pve1', ['INFO: Starting Backup of VM 103 (lxc)', 'INFO: processed 40.8 GiB in 1m, uploaded 1 MiB', 'INFO: processed 60.8 GiB in 2m, uploaded 1 MiB'])).stillMinuten).toBe(0);
  });

  it('Ursache aus dem Fehlertext', () => {
    expect(ursacheAus(ZEITLIMIT(104))).toBe('server');
    expect(ursacheAus("command '/usr/bin/proxmox-backup-client backup' failed: interrupted by signal")).toBe('abbruch');
    expect(ursacheAus('No space left on device')).toBe('platz');
    expect(ursacheAus("VM 100 qmp command 'cont' failed - unable to connect to VM 100 qmp socket")).toBe('gast');
    expect(ursacheAus('exit code 255')).toBe('sonst');
  });

  it('Realfall 02.01. um 04:30: Server weg, Läufe hängen → sofort kritisch, mit Node und VM', () => {
    const d = roh([task('pve1', HAENGT), task('pve3', fehl(100, ZEITLIMIT(100)))], { 100: GESTERN, 101: GESTERN, 103: GESTERN });
    const l = sicherungsLagen(d, WEG, new Map(), um('2027-01-02T03:30:00Z'))[0]!;
    expect(l.haengend.map(h => [h.node, h.vmid])).toEqual([['pve1', 103], ['pve3', undefined]]);
    expect(l.gescheitert.map(g => [g.vmid, g.ursache])).toEqual([[100, 'server']]);
    expect(schwereAus(l)).toBe('critical');
    expect(sicherungTitel(l)).toBe('sicherung: pbs-pve2 Server antwortet nicht, 2 Läufe hängen (pve1, pve3), 1 von 3 Gästen gescheitert');
    expect(sicherungsText(l)).toContain('100 workVM');
    expect(sicherungsText(l)).toContain('ältere vollständige Sicherung');
    expect(sicherungsVorschlag(l)).toMatch(/hängende Läufe beenden/);
  });

  it('Stillstand bei erreichbarem Server erst nach 20 min, auch ohne Minutenzeilen', () => {
    const f = new Map();
    const d = roh([task('pve', ['INFO: Starting Backup of VM 101 (qemu)', 'INFO:  12% (1.2 GiB of 100 GiB) in 3s, read: 1 GiB/s, write: 0 B/s'])], { 100: HEUTE, 101: GESTERN, 103: HEUTE });
    expect(sicherungsLagen(d, DA, f, um('2027-01-02T03:30:00Z'))[0]!.haengend).toEqual([]);
    expect(sicherungsLagen(d, DA, f, um('2027-01-02T04:00:00Z'))[0]!.haengend[0]!.warum).toBe('seit 30 min kein Fortschritt');
    const weiter = roh([task('pve', ['INFO: Starting Backup of VM 101 (qemu)', 'INFO:  55% (55 GiB of 100 GiB) in 40m 2s, read: 1 GiB/s, write: 0 B/s'])], { 100: HEUTE, 101: GESTERN, 103: HEUTE });
    expect(sicherungsLagen(weiter, DA, f, um('2027-01-02T04:30:00Z'))[0]!.haengend).toEqual([]);
  });

  it('nennt ALLE gescheiterten Gäste; eine spätere Sicherung hebt den Fehler auf', () => {
    const viele = [...Array(21)].map((_, i) => 200 + i);
    const d = roh([task('pve3', viele.flatMap(v => fehl(v, ZEITLIMIT(v))), { ende: START + 3800 })], Object.fromEntries([...viele.map(v => [v, GESTERN]), [viele[0]!, START + 7200]]), { gaeste: viele.map(vmid => ({ vmid, node: 'pve3' })) });
    const l = sicherungsLagen(d, DA, new Map(), um('2027-01-02T06:00:00Z'))[0]!;
    expect(l.gescheitert.map(g => g.vmid)).toEqual(viele.slice(1));
    for (const v of viele.slice(1)) expect(sicherungsText(l)).toContain(String(v));
  });

  it('ausgefallener Lauf: zu alte Sicherung wird gemeldet, ein noch nie gesicherter neuer Gast nicht', () => {
    const l = sicherungsLagen(roh([], { 100: GESTERN, 101: GESTERN }), DA, new Map(), um('2027-01-02T10:00:00Z'))[0]!;
    expect(l.veraltet.map(g => g.vmid)).toEqual([100, 101]);
    expect(sicherungsVorschlag(l)).toMatch(/geplante Lauf nicht stattgefunden/);
  });

  it('Abgleich: kurzer Ausfall ohne Lauf erst bei der zweiten Prüfung; erledigt nur mit Beleg', () => {
    const gut = { 100: HEUTE, 101: HEUTE, 103: HEUTE }; const jetzt = um('2027-01-02T10:00:00Z');
    const zaehler = new Map<string, number>();
    const aus = sicherungsLagen(roh([], gut), WEG, new Map(), jetzt);
    expect(sicherungsAbgleich(aus, [], zaehler).neu).toEqual([]);
    const neu = sicherungsAbgleich(aus, [], zaehler).neu[0]!;
    expect(neu).toMatchObject({ titel: 'sicherung: pbs-pve2 Server antwortet nicht', schwere: 'critical' });
    const offen = [{ id: 'i1', title: neu.titel }];
    expect(sicherungsAbgleich(aus, offen, zaehler)).toEqual({ neu: [], fortschreiben: [], erledigen: [] });
    expect(sicherungsAbgleich(sicherungsLagen(roh([], gut), DA, new Map(), jetzt), offen, zaehler).erledigen.map(e => e.id)).toEqual(['i1']);
    const ohneBeleg = [roh([], gut, { letzte: {} }), roh([], gut, { unlesbar: ['pve3'] }), roh([task('pve', ok(101))], gut)];
    for (const d of ohneBeleg) expect(sicherungsAbgleich(sicherungsLagen(d, DA, new Map(), jetzt), offen, zaehler).erledigen).toEqual([]);
    // ein anderer Speicher mit gleichem Anfang ist ein anderer Incident
    expect(sicherungsAbgleich(sicherungsLagen(roh([], gut), DA, new Map(), jetzt), [{ id: 'i2', title: 'sicherung: pbs-pve22 Server antwortet nicht' }], zaehler).erledigen).toEqual([]);
  });

  it('Befund vom Sicherungsserver: Kernelfehler und blockierte Prozesse, Befehle stehen auf der Leseliste', () => {
    for (const b of Object.values(SERVER_LESEN)) expect(befehlsklasse(b)).toBe('lesen');
    const t = serverBefund('pve2', {
      kernel: 'Jan 02 04:00:54 pve2 kernel: Oops: general protection fault, probably for non-canonical address\nJan 02 04:00:54 pve2 kernel: usb 1-1: new device',
      prozesse: 'USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND\nroot 77 0.0 0.0 0 0 ? D 04:00 0:10 [kswapd0]\nroot 1 0.0 0.0 0 0 ? Ss 04:00 0:10 /sbin/init', last: '31.2 30.9 28.0 1/500 1234',
    });
    expect(t).toContain('Oops'); expect(t).toContain('[kswapd0]'); expect(t).not.toContain('/sbin/init'); expect(t).not.toContain('usb 1-1');
    expect(serverBefund('pve2', { kernel: '', prozesse: 'kopf' })).toContain('Keine auffälligen');
  });

  it('eigener Befund mit Karte, nicht beim Speicherbefund', () => {
    const a = { source: 'sicherung', message: 'pbs-pve2 21 von 47 Gästen gescheitert' };
    expect(festerAlarmSchluessel(a)).toBe('sicherung:pbs-pve2');
    const gleich = () => true;
    const text = 'Backup der workVM (VM 100) auf pbs-pve2 fehlgeschlagen';
    expect(passtZuBefund(text, { gegenstand: 'speicher:pve2:/backup/store', titel: 'speicher: pve2 /backup/store 92 %' }, gleich)).toBe(false);
    expect(passtZuBefund(text, { gegenstand: 'sicherung:pbs-pve2', titel: 'x' }, () => false)).toBe(true);
    expect(passtZuBefund('pve2 /backup/store ist zu 92 % belegt', { gegenstand: 'speicher:pve2:/backup/store', titel: 'speicher: pve2' }, gleich)).toBe(true);
    const k = karteFuer({ quelle: 'infra', gegenstand: 'sicherung:pbs-pve2', titel: `sicherung: ${a.message}` });
    expect(k.optionen[0]!.auftrag).toMatch(/Nur planen/);
  });
});
