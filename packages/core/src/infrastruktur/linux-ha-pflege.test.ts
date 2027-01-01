import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { LINUX_HA_BAUSTEINE, haErgebnis } from './linux-ha.js';
import {
  kernelStatusSkript, watchdogModulSkript, clusterDiensteSkript, promotionSperreSkript, osAktualisierenSkript, knotenNeustartSkript, agDatenstandSkript, DATENSTAND_TSQL,
  kernelStatusText, neustartMaengel, vergleicheDatenstand, leseDatenstand, datenstandText,
  WATCHDOG_MODUL_OHNE_RUECKWEG, OS_UPDATE_OHNE_RUECKWEG, KNOTEN_NEUSTART_OHNE_RUECKWEG, type KernelStatus, type KnotenStand,
} from './linux-ha-pflege.js';
import { LinuxHaSkill, LINUX_HA_MIN_ZEITLIMIT_S } from './linux-ha-skill.js';
import { linuxBausteinBekannt } from '../fernzugriff/linux-bausteine.js';
import { aktionsArt, pruefeChangePlan, FESTE_AUSGABEN } from './change-schritte.js';

// v2072 — Realfall 01.01.2027: Kernel ohne linux-modules-extra → i6300esb fehlt → sbd und Pacemaker starten nicht
afterEach(() => new Promise<void>(r => setImmediate(r)));
const BASH = (() => { const r = spawnSync('bash', ['-c', 'echo "$BASH_VERSION"'], { encoding: 'utf8' }); return r.status === 0 && /^\d+\./.test(r.stdout.trim()); })();
const PYTHON = ['python3', 'python'].find(p => spawnSync(p, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' }).stdout?.trim() === '3');
const PYTHON_PFAD = BASH && PYTHON ? spawnSync('bash', ['-c', `command -v ${PYTHON}`], { encoding: 'utf8' }).stdout.trim() : 'python3';
const ALT = '6.8.0-151-generic';
const NEU = '6.8.0-163-generic';
const imChange = { ausChange: true } as never;
type Dateien = Record<string, string>;

const crm = (o: { ich?: string; standby?: boolean; promoted?: string; quorum?: boolean; online?: number; aktiv?: boolean } = {}) => {
  const ich = o.ich ?? 'sqllnx02'; const p = o.promoted ?? 'sqllnx01';
  return `<r><summary><current_dc with_quorum="${o.quorum ?? true}"/></summary><nodes>${['sqllnx01', 'sqllnx02', 'sqllnxcfg'].map((n, i) => `<node name="${n}" online="${i < (o.online ?? 3)}" standby="${n === ich && (o.standby ?? true)}"/>`).join('')}</nodes><resources>`
    + (p === '-' ? '' : `<resource id="ag_cluster" role="Promoted" active="true"><node name="${p}"/></resource>`)
    + (o.aktiv ? `<resource id="ag_cluster" role="Unpromoted" active="true"><node name="${ich}"/></resource>` : '') + '</resources></r>';
};

/**
 * Stubs: Module je Kernel in $T/mod/<kernel>, /boot in $T/boot, installierte Pakete in $T/pk/<paket> (Version), Dienste in $T/d/<dienst>,
 * apt-Simulation in $T/sim; apt-get install legt die Module der angegebenen Kernel an (linux-image-generic bringt NEU mit).
 */
function lauf(skript: string, dateien: Dateien = {}, mehr = '') {
  const stubs = [
    `python3() { PYTHONIOENCODING=utf-8 '${PYTHON_PFAD}' "$@" | tr -d '\\r'; }`,
    'log() { printf "%s\\n" "$*" >>"$T/log"; }', 'sleep() { :; }', 'hostname() { echo sqllnx02; }', `uname() { echo ${ALT}; }`,
    'BOOT_VERZ=$T/boot GRUB_CONF=$T/grub GRUB_DIR=$T/grub.d GRUBENV=$T/grubenv WD_SYS=$T/wd BOOT_ID=$T/boot_id NEUSTART_DATEI=$T/reboot-required SBD_DROPIN=$T/dropin WARTE_DATEI=$T/warte',
    'modinfo() { [ -e "$T/mod/$2" ]; }',
    'modprobe() { log "modprobe $*"; mkdir -p "$T/wd/watchdog0"; echo "${WD_ID:-i6300ESB timer}" >"$T/wd/watchdog0/identity"; }',
    'df() { echo kopf; echo "x 1 1 ${FREI_KB:-9999999} 1% /"; }',
    'dpkg() { cat "$T/audit" 2>/dev/null || true; }',
    'dpkg-query() {',
    '  local f n',
    '  case "$*" in',
    '    *Package*) for f in "$T"/pk/*; do n=$(basename "$f"); case "$*" in *Status*) echo "$n $(cat "$T/hold/$n" 2>/dev/null || echo install) ok installed" ;; *) echo "$n $(cat "$f")" ;; esac; done ;;',
    '    *) [ -f "$T/pk/${@: -1}" ] && echo "install ok installed|$(cat "$T/pk/${@: -1}")" ;;',
    '  esac',
    '}',
    'apt-mark() { log "apt-mark $*"; }',
    'apt-get() {',
    '  local a; log "apt-get $*"',
    '  case " $* " in *" -s "*) cat "$T/sim" 2>/dev/null || true; return 0 ;; *" update "*) return 0 ;; esac',
    '  [ ! -e "$T/apt_kaputt" ] || { echo kaputt; return 100; }',
    '  for a in "$@"; do case "$a" in',
    '    linux-modules-extra-*) : >"$T/mod/${a#linux-modules-extra-}" ;;',
    `    linux-image-generic) : >"$T/mod/${NEU}"; : >"$T/boot/vmlinuz-${NEU}"; echo 1 >"$T/pk/$a" ;;`,
    '  esac; done',
    '  [ ! -e "$T/sql_neu" ] || echo 99 >"$T/pk/mssql-server"',
    '  return 0',
    '}',
    'systemctl() { case "$1" in is-active) cat "$T/d/$2" 2>/dev/null || echo inactive ;; is-enabled) [ ! -e "$T/aus_$3" ] ;; *) log "systemctl $*" ;; esac; }',
    'systemd-run() { log "systemd-run $*"; }',
    'crm_mon() { [ -s "$T/crm.xml" ] && cat "$T/crm.xml"; }',
    'pcs() {',
    '  log "pcs $*"',
    '  case "$*" in',
    '    "cluster start"*) for d in corosync sbd pacemaker; do echo active >"$T/d/$d"; done; cp "$T/crm_nach.xml" "$T/crm.xml" ;;',
    '    "cluster stop"*) echo inactive >"$T/d/corosync"; echo inactive >"$T/d/pacemaker" ;;',
    '    "resource ban"*) [ -e "$T/ban_wirkungslos" ] || echo ja >"$T/gesperrt" ;;',
    '    "resource clear"*) rm -f "$T/gesperrt" ;;',
    '  esac',
    '}',
    `cibadmin() { if [ -e "$T/gesperrt" ]; then echo '<constraints><rsc_location id="cli-ban-ag_cluster-clone-on-sqllnx01" rsc="ag_cluster-clone" role="Promoted" node="sqllnx01" score="-INFINITY"/></constraints>'; else echo '<constraints/>'; fi; }`,
    'mktemp() { command mktemp -d; }',
    mehr,
  ].join('\n');
  const basis: Dateien = {
    boot_id: 'b-alt', grub: 'GRUB_DEFAULT=0', dropin: 'x', warte: 'x', 'd/mssql-server': 'active', 'd/corosync': 'active', 'd/sbd': 'active', 'd/pacemaker': 'active',
    [`boot/vmlinuz-${ALT}`]: 'k', [`boot/vmlinuz-${NEU}`]: 'k', [`boot/initrd.img-${NEU}`]: 'i', 'pk/mssql-server': '17.0.5065.9-3', 'pk/pacemaker': '2.1.6', 'pk/linux-image-virtual': '1',
    'crm.xml': crm(), 'crm_nach.xml': crm({ standby: false }), ...dateien,
  };
  const huelle = [
    'T=$(mktemp -d); mkdir -p "$T"/{boot,mod,pk,d,hold,grub.d,wd}',
    ...Object.entries(basis).filter(([, w]) => w !== 'WEG').map(([n, w]) => `mkdir -p "$(dirname "$T/${n}")"; printf '%s\\n' '${w}' >"$T/${n}"`),
    `( ${skript.replace('# ALFRED-ABLAUF', () => `${stubs}\n# ALFRED-ABLAUF`)}\n) >"$T/aus" 2>&1; echo "RC=$?"`,
    'echo "---AUS"; cat "$T/aus"; echo "---LOG"; cat "$T/log" 2>/dev/null; rm -rf "$T"',
  ].join('\n');
  const o = spawnSync('bash', [], { input: huelle, encoding: 'utf8' }).stdout.replace(/\r/g, '');
  const aus = o.split('---AUS\n')[1]?.split('---LOG\n')[0] ?? '';
  return { rc: Number(/RC=(\d+)/.exec(o)?.[1] ?? -1), aus, e: haErgebnis<Record<string, unknown>>(aus), log: o.split('---LOG\n')[1] ?? '' };
}
const mod = (...k: string[]): Dateien => Object.fromEntries(k.map(x => [`mod/${x}`, 'x']));
const wd: Dateien = { 'wd/watchdog0/identity': 'i6300ESB timer' };

describe.skipIf(!BASH || !PYTHON)('Bausteine ausgeführt', { timeout: 120_000 }, () => {
  it('kernel_status: fehlendes Modul für beide Kernel, Neustart offen, Cluster läuft nicht', () => {
    const r = lauf(kernelStatusSkript(), { 'crm.xml': 'WEG', 'reboot-required': 'x', 'd/sbd': 'failed', 'd/pacemaker': 'WEG' });
    expect(r.rc, r.aus).toBe(0);
    expect(r.e).toMatchObject({ knoten: 'sqllnx02', laufend: ALT, naechster: NEU, modulLaufend: false, modulNaechster: false, neustartNoetig: true, geraet: false, warteskript: true, cluster: null, dienste: { sbd: 'failed', pacemaker: 'inactive', corosync: 'active' } });
    expect(kernelStatusText('sqllnx02', r.e as never)).toMatch(/^WATCHDOG_MODUL_FEHLT sqllnx02.*Neustart AUSSTEHEND/);
  });
  it('kernel_status: alles da; fester Boot-Eintrag → BOOT_KERNEL_UNKLAR', () => {
    const r = lauf(kernelStatusSkript(), { ...mod(ALT, NEU), ...wd });
    expect(r.e).toMatchObject({ modulLaufend: true, modulNaechster: true, geraet: true, cluster: { online: 3, gesamt: 3, quorum: true, standby: true, promoted: 'sqllnx01', instanzen: 0 } });
    const fest: Dateien[] = [{ grub: 'GRUB_DEFAULT=saved' }, { 'grub.d/50.cfg': 'GRUB_DEFAULT="1>2"' }, { grubenv: 'next_entry=1' }];
    for (const d of fest) {
      const u = lauf(kernelStatusSkript(), { ...mod(ALT, NEU), ...d });
      expect(u.e, JSON.stringify(d)).toMatchObject({ naechster: null, modulNaechster: null });
      expect(kernelStatusText('z', u.e as never)).toContain('BOOT_KERNEL_UNKLAR');
    }
  });

  it('watchdog_modul: ergänzt Module und Metapaket, lädt das Modul, hält SQL-/Cluster-Pakete nur für den Lauf, startet keinen Dienst', () => {
    const r = lauf(watchdogModulSkript());
    expect(r.rc, r.aus).toBe(0);
    expect(r.e).toMatchObject({ zustand: 'geaendert', laufend: ALT, naechster: NEU, geladen: true, pakete: `linux-image-generic linux-modules-extra-${ALT} linux-modules-extra-${NEU}` });
    expect(r.log).toContain('apt-mark hold mssql-server pacemaker');
    expect(r.log.trim().split('\n').at(-1)).toBe('apt-mark unhold mssql-server pacemaker');
    expect(r.log).not.toMatch(/pcs|systemctl/);
  });
  it('watchdog_modul: schon vollständig → nichts zu tun; schon gehaltene Pakete bleiben gehalten', () => {
    const r = lauf(watchdogModulSkript(), { ...mod(ALT, NEU), ...wd, 'pk/linux-image-generic': '1', 'hold/mssql-server': 'hold', 'hold/pacemaker': 'hold' });
    expect(r.e, r.aus).toMatchObject({ zustand: 'schon', pakete: '', geladen: false });
    expect(r.log).not.toMatch(/apt-mark| install /);
  });
  it('watchdog_modul bricht ohne Installation ab: Entfernung, SQL-Paket in der Simulation, zu wenig Platz', () => {
    const faelle: Array<[Dateien, string, string]> = [[{ sim: 'Remv linux-image-virtual [1]' }, '', 'entfernt Pakete'], [{ sim: 'Inst mssql-server [1] (2)' }, '', 'SQL- oder Cluster-Pakete'], [{}, 'FREI_KB=1000', 'zu wenig Platz']];
    for (const [d, m, text] of faelle) {
      const r = lauf(watchdogModulSkript(), d, m);
      expect(r.rc).toBe(1); expect(r.e?.fehler).toContain(text); expect(r.e?.fehler).toContain('nichts geändert');
      expect(r.log.split('\n').filter(z => z.includes(' install ') && !z.includes(' -s '))).toEqual([]);
    }
  });
  it('watchdog_modul: fremdes Watchdog-Gerät → Fehler', () => {
    const r = lauf(watchdogModulSkript(), mod(ALT, NEU), 'WD_ID="Software Watchdog"');
    expect(r.rc).toBe(1); expect(r.e?.fehler).toContain('kein softdog-Ersatz');
  });

  it('cluster_dienste an: Realfall (corosync läuft, sbd gescheitert) → erst stoppen, dann starten', () => {
    const r = lauf(clusterDiensteSkript({ an: true }), { ...mod(ALT), ...wd, 'd/sbd': 'failed', 'd/pacemaker': 'inactive', 'crm.xml': 'WEG' });
    expect(r.rc, r.aus).toBe(0);
    expect(r.e).toMatchObject({ zustand: 'geaendert', an: true, online: 3 });
    expect(r.log.split('\n').filter(z => z.startsWith('pcs'))).toEqual(['pcs cluster stop', 'pcs cluster start --wait=180']);
  });
  it('cluster_dienste an: läuft schon; ohne Modul, ohne Warteskript, Pacemaker ohne sbd → keine Änderung', () => {
    expect(lauf(clusterDiensteSkript({ an: true }), { ...mod(ALT), ...wd }).e).toMatchObject({ zustand: 'schon' });
    const aus: Dateien = { 'd/sbd': 'failed', 'd/pacemaker': 'inactive' };
    const faelle: Array<[Dateien, string]> = [[aus, 'watchdog_modul'], [{ ...mod(ALT), ...wd, ...aus, warte: 'WEG' }, 'Warteskript'], [{ ...mod(ALT), ...wd, 'd/sbd': 'failed' }, 'ohne sbd']];
    for (const [d, text] of faelle) {
      const r = lauf(clusterDiensteSkript({ an: true }), d);
      expect(r.rc).toBe(1); expect(r.e?.fehler).toContain(text); expect(r.log).not.toContain('pcs');
    }
  });
  it('cluster_dienste aus: nie der Primär, nie bei unlesbarem Cluster', () => {
    expect(lauf(clusterDiensteSkript({ an: false })).e).toMatchObject({ zustand: 'geaendert', an: false });
    for (const x of [crm({ promoted: 'sqllnx02' }), 'WEG']) {
      const r = lauf(clusterDiensteSkript({ an: false }), { 'crm.xml': x });
      expect(r.rc).toBe(1); expect(r.log).not.toContain('pcs');
    }
  });

  it('promotion_sperre: setzen belegt, aufheben erst mit anderem Primär', () => {
    const an = lauf(promotionSperreSkript({ knoten: 'sqllnx01', an: true }), { 'crm.xml': crm({ promoted: '-' }) });
    expect(an.rc, an.aus).toBe(0); expect(an.log).toContain('pcs resource ban ag_cluster-clone sqllnx01 --promoted');
    expect(lauf(promotionSperreSkript({ knoten: 'sqllnx01', an: true }), { ban_wirkungslos: 'x' }).e?.fehler).toContain('nicht belegt');
    const ab = lauf(promotionSperreSkript({ knoten: 'sqllnx01', an: false }), { gesperrt: 'x', 'crm.xml': crm({ promoted: 'sqllnx02' }) });
    expect(ab.e, ab.aus).toMatchObject({ zustand: 'geaendert', primaer: 'sqllnx02' });
    for (const p of ['-', 'sqllnx01']) {
      const r = lauf(promotionSperreSkript({ knoten: 'sqllnx01', an: false }), { gesperrt: 'x', 'crm.xml': crm({ promoted: p }) });
      expect(r.e?.fehler).toContain('bleibt gesetzt'); expect(r.log).not.toContain('clear');
    }
    expect(() => promotionSperreSkript({ knoten: 'a; rm', an: true })).toThrow();
  });

  it('os_aktualisieren: nur im Standby; Update, Modul für den neuen Kernel, Neustart gemeldet', () => {
    const r = lauf(osAktualisierenSkript(), { sim: `Inst libc6 [1] (2)\nInst linux-image-${NEU} (1)` });
    expect(r.rc, r.aus).toBe(0);
    expect(r.e).toMatchObject({ zustand: 'geaendert', anzahl: 2, naechster: NEU, neustartNoetig: true });
    expect(r.log).toMatch(/--force-confold .* upgrade --with-new-pkgs/);
  });
  it('os_aktualisieren bricht vor jeder Änderung ab', () => {
    const faelle: Array<[Dateien, string]> = [[{ 'crm.xml': crm({ standby: false }) }, 'Standby'], [{ 'crm.xml': crm({ aktiv: true }) }, 'Standby'], [{ 'crm.xml': crm({ promoted: 'sqllnx02' }) }, 'Primär'], [{ 'crm.xml': crm({ promoted: '-' }) }, 'Primär'],
      [{ 'crm.xml': crm({ quorum: false }) }, 'Quorum'], [{ 'crm.xml': crm({ online: 2 }) }, 'nicht alle Knoten'], [{ audit: 'halb installiert' }, 'nicht sauber']];
    for (const [d, text] of faelle) {
      const r = lauf(osAktualisierenSkript(), d);
      expect(r.rc, text).toBe(1); expect(r.e?.fehler).toContain(text); expect(r.log, text).not.toContain('apt-');
    }
  });
  it('os_aktualisieren: SQL-Paket trotzdem geändert bzw. apt scheitert → „NICHT neu starten“, Halten aufgehoben', () => {
    const faelle: Dateien[] = [{ sql_neu: 'x' }, { apt_kaputt: 'x' }];
    for (const d of faelle) {
      const r = lauf(osAktualisierenSkript(), { sim: 'Inst libc6 [1] (2)', ...d });
      expect(r.rc).toBe(1); expect(r.e?.fehler).toContain('NICHT neu starten'); expect(r.e?.fehler).not.toContain('nichts geändert'); expect(r.log).toContain('apt-mark unhold');
    }
  });

  it('knoten_neustart: nur mit Modul für den Boot-Kernel, im Standby, Dienste aktiviert', () => {
    const r = lauf(knotenNeustartSkript(), mod(NEU));
    expect(r.rc, r.aus).toBe(0); expect(r.e).toMatchObject({ zustand: 'geaendert', bootId: 'b-alt', naechster: NEU }); expect(r.log).toContain('systemctl reboot');
    const faelle: Array<[Dateien, string]> = [[{}, 'watchdog_modul'], [{ ...mod(NEU), 'crm.xml': crm({ standby: false }) }, 'Standby'], [{ ...mod(NEU), aus_sbd: 'x' }, 'sbd ist nicht für den Systemstart'], [{ ...mod(NEU), [`boot/initrd.img-${NEU}`]: 'WEG' }, 'initrd']];
    for (const [d, text] of faelle) {
      const x = lauf(knotenNeustartSkript(), d);
      expect(x.rc, text).toBe(1); expect(x.e?.fehler).toContain(text); expect(x.log).not.toContain('reboot');
    }
  });
});

// ── Datenstand ──
const stand = (knoten: string, o: Partial<KnotenStand> & { ende?: string; fork?: string; sync?: string; zustand?: string } = {}): KnotenStand => ({
  knoten, gruppe: o.gruppe ?? 'g1', sequenz: o.sequenz ?? '4294967300', requiredSync: '0', rolle: o.rolle ?? 'RESOLVING',
  dbs: o.dbs ?? [{ name: 'pruefdb01', zustand: o.zustand ?? 'ONLINE', sync: o.sync ?? 'NOT SYNCHRONIZING', fork: o.fork ?? 'f1', ende: o.ende ?? '45000000123400001', letzteBuchung: '-' }],
});
describe('Datenstand-Vergleich', () => {
  const v = vergleicheDatenstand;
  it('gleich, neuer nach Protokollende (auch bei gleicher sequence_number), neuer nach sequence_number', () => {
    expect(v(stand('sqllnx01'), stand('sqllnx02')).urteil).toBe('GLEICH');
    expect(v(stand('sqllnx01', { ende: '45000000999900001' }), stand('sqllnx02'))).toMatchObject({ urteil: 'NEUER', fuehrend: 'sqllnx01' });
    expect(v(stand('sqllnx01'), stand('sqllnx02', { sequenz: '4294967301' }))).toMatchObject({ urteil: 'NEUER', fuehrend: 'sqllnx02' });
    // lange LSN: nicht als Gleitkommazahl vergleichen
    expect(v(stand('sqllnx01', { ende: '4500000012340000100002' }), stand('sqllnx02', { ende: '4500000012340000100001' })).fuehrend).toBe('sqllnx01');
  });
  it('alles Unklare → UNEINDEUTIG', () => {
    const b = stand('sqllnx02');
    for (const a of [stand('sqllnx01', { gruppe: 'g2' }), stand('sqllnx01', { sequenz: '-' }), stand('sqllnx01', { fork: 'f2' }), stand('sqllnx01', { fork: '-' }), stand('sqllnx01', { ende: '-' }), stand('sqllnx01', { ende: '0' }), stand('sqllnx01', { dbs: [] }),
      stand('sqllnx01', { zustand: 'SUSPECT' }), stand('sqllnx02'), stand('sqllnx01', { sequenz: '4294967301', ende: '1' }), stand('sqllnx01', { rolle: 'PRIMARY', ende: '1' })]) expect(v(a, b).urteil, JSON.stringify(a)).toBe('UNEINDEUTIG');
    expect(v(stand('sqllnx01', { rolle: 'PRIMARY' }), stand('sqllnx02', { rolle: 'PRIMARY' })).urteil).toBe('UNEINDEUTIG');
  });
  it('v2074 Festlegung im Plan ersetzt fehlende Werte, nie einen Widerspruch', () => {
    const ohne = (k: string, o: Parameters<typeof stand>[1] = {}) => stand(k, { fork: '-', ...o });
    // Realfall 01.01.2027: ohne Primär ist die Log-Historie nirgends lesbar
    const offen = v(ohne('sqllnx01', { ende: '45000000999900001' }), ohne('sqllnx02'));
    expect(offen).toMatchObject({ urteil: 'UNEINDEUTIG', nurLuecken: true, fuehrend: 'sqllnx01' });
    expect(datenstandText(offen)).toMatch(/^DATENSTAND_UNEINDEUTIG \(lesbare Werte sprechen für sqllnx01\).*nicht lesbar auf sqllnx01 und sqllnx02.*Protokollende 45000000999900001/);
    const fest = v(ohne('sqllnx01', { ende: '45000000999900001' }), ohne('sqllnx02'), 'sqllnx01');
    expect(datenstandText(fest)).toMatch(/^DATENSTAND_FESTGELEGT sqllnx01 /);
    expect(v(ohne('sqllnx01'), ohne('sqllnx02'), 'sqllnx02')).toMatchObject({ urteil: 'FESTGELEGT', fuehrend: 'sqllnx02' });
    expect(v(stand('sqllnx01', { ende: '-' }), stand('sqllnx02'), 'sqllnx01').urteil).toBe('FESTGELEGT');
    // gegen lesbare Werte: abgelehnt
    for (const [a, b] of [[ohne('sqllnx01'), ohne('sqllnx02', { ende: '45000000999900001' })], [ohne('sqllnx01'), ohne('sqllnx02', { sequenz: '4294967301' })], [stand('sqllnx01'), stand('sqllnx02', { fork: 'f2' })],
      [ohne('sqllnx01'), ohne('sqllnx02', { zustand: 'SUSPECT' })], [ohne('sqllnx01'), ohne('sqllnx02', { rolle: 'PRIMARY' })], [stand('sqllnx01'), stand('sqllnx02', { ende: '45000000999900001' })], [ohne('sqllnx01', { gruppe: 'g2' }), ohne('sqllnx02')],
      [ohne('sqllnx01', { sequenz: '4294967301', ende: '1' }), ohne('sqllnx02')]] as const) expect(v(a, b, 'sqllnx01').urteil, JSON.stringify([a, b])).toBe('UNEINDEUTIG');
    expect(v(stand('sqllnx01', { ende: '45000000999900001' }), stand('sqllnx02'), 'sqllnx01').urteil).toBe('NEUER');
  });
  it('Primär nur, wenn die Gegenseite von ihm synchronisiert', () => {
    expect(v(stand('sqllnx01', { rolle: 'PRIMARY' }), stand('sqllnx02', { rolle: 'SECONDARY', sync: 'SYNCHRONIZED', ende: '45000000999900001' }))).toMatchObject({ urteil: 'PRIMAER', fuehrend: 'sqllnx01' });
  });
  it('Zeilen lesen; Abfrage nur lesend und mit lokaler Zeile', () => {
    const s = leseDatenstand({ knoten: 'sqllnx01', zeilen: ['ALFRED|G|sqllnxag01|g1|42|0|SECONDARY', 'ALFRED|D|pruefdb01|ONLINE|NOT SYNCHRONIZING|f1|4500|4400|2026-12-14T09:00:00|0'] }, 'sqllnxag01');
    expect(s).toMatchObject({ gruppe: 'g1', sequenz: '42', rolle: 'SECONDARY', dbs: [{ name: 'pruefdb01', fork: 'f1', ende: '4500', letzteBuchung: '2026-12-14T09:00:00' }] });
    expect(() => leseDatenstand({ knoten: 'sqllnx01', zeilen: [] }, 'sqllnxag01')).toThrow('nicht lesbar');
    expect(DATENSTAND_TSQL).toContain('x.is_local = 1');
    // Msg 451 (Realfall 01.01.2027): jede Textspalte aus Systemsichten braucht eine ausdrückliche Sortierung
    const zeilen = DATENSTAND_TSQL.split('\n').filter(z => z.startsWith('SELECT'));
    expect(zeilen).toHaveLength(2);
    for (const z of zeilen) for (const spalte of z.matchAll(/CAST\([^]*?AS nvarchar\(\d+\)\)(.{0,25})/g)) expect(spalte[1]).toMatch(/^ COLLATE DATABASE_DEFAULT/);
    expect(DATENSTAND_TSQL).not.toMatch(/\+ (?:g\.name|c\.database_name)/);
    expect(DATENSTAND_TSQL).toContain('d.name COLLATE DATABASE_DEFAULT = c.database_name COLLATE DATABASE_DEFAULT');
    expect(DATENSTAND_TSQL).not.toMatch(/\b(ALTER|CREATE|DROP|UPDATE|INSERT|DELETE|EXEC)\b/i);
    expect(agDatenstandSkript()).toContain('login_lesen');
  });
});

// ── Skill ──
function ks(o: Partial<KernelStatus> & { promoted?: string | null; quorum?: boolean; standby?: boolean; pacemaker?: string } = {}): KernelStatus {
  const pacemaker = o.pacemaker ?? 'active';
  return {
    zustand: 'ok', knoten: 'x', bootId: o.bootId ?? 'b-neu', laufend: o.laufend ?? NEU, naechster: NEU, modulLaufend: true, modulNaechster: o.modulNaechster ?? true, neustartNoetig: false, geraet: o.geraet ?? true, warteskript: true,
    dienste: o.dienste ?? { corosync: 'active', sbd: 'active', pacemaker, sql: 'active' },
    cluster: pacemaker !== 'active' ? null : { online: 3, gesamt: 3, quorum: o.quorum ?? true, standby: o.standby ?? true, promoted: o.promoted === undefined ? 'sqllnx01' : o.promoted, instanzen: 0 },
  };
}
const AUS = ks({ pacemaker: 'inactive' });
function skill(lage: Record<string, KernelStatus | (() => KernelStatus | Error)>, zeilen: Record<string, string[] | Error> = {}) {
  const rufe: string[] = [];
  const sk = new LinuxHaSkill({
    skript: async (z: string, b: string, p: unknown) => {
      const ok = (x: unknown) => ({ code: 0, stdout: `ALFRED-HA ${JSON.stringify(x)}\n`, stderr: '' });
      if (b === LINUX_HA_BAUSTEINE.kernelStatus) {
        const roh = lage[z]; const l = typeof roh === 'function' ? roh() : roh;
        if (!l || l instanceof Error) throw l ?? new Error('SSH nicht erreichbar');
        return ok({ ...l, knoten: z });
      }
      rufe.push(`${z} ${b.slice(3)} ${JSON.stringify(p)}`);
      if (b === LINUX_HA_BAUSTEINE.agDatenstand) {
        const x = zeilen[z];
        if (!x || x instanceof Error) throw x ?? new Error('SSH nicht erreichbar');
        return ok({ zustand: 'ok', knoten: z, zeilen: x });
      }
      if (b === LINUX_HA_BAUSTEINE.clusterDienste) return ok({ zustand: 'geaendert', an: (p as { an: boolean }).an, online: 2 });
      if (b === LINUX_HA_BAUSTEINE.knotenNeustart) return ok({ zustand: 'geaendert', bootId: 'b-alt', naechster: NEU });
      return ok({ zustand: 'geaendert', primaer: 'sqllnx02', laufend: ALT, naechster: NEU, pakete: 'p', geladen: true, anzahl: 3, neustartNoetig: true });
    },
    tresor: { namen: async () => new Set(['sqllnx01', 'sqllnx02'].flatMap(n => [`sqllnx-${n}-alfred-admin`, `sqllnx-${n}-alfred-status`])), lies: async () => 'geheim-1', setze: async () => undefined },
  } as never, async () => undefined);
  return { sk, rufe: () => rufe.filter(x => !x.includes('ag_datenstand')) };
}
const z = (ende: string) => ['ALFRED|G|sqllnxag01|g1|42|0|RESOLVING', `ALFRED|D|pruefdb01|ONLINE|NOT SYNCHRONIZING|f1|${ende}|${ende}|-|0`];

describe('cluster_dienste — wer darf starten', () => {
  const an = (s: ReturnType<typeof skill>, zugang: string) => s.sk.execute({ action: 'cluster_dienste', zugang, an: true }, imChange);
  const zeilen = { sqllnx01: z('100'), sqllnx02: z('200') };
  it('mit Primär: Start ohne Datenvergleich; eine alte Sperre wird aufgehoben', async () => {
    const s = skill({ sqllnx01: ks({ standby: false }), sqllnx02: AUS, sqllnxcfg: AUS });
    const r = await an(s, 'sqllnx02');
    expect(r.success, r.error).toBe(true);
    expect(s.rufe()).toEqual(['sqllnx02 cluster_dienste {"an":true}', 'sqllnx01 promotion_sperre {"knoten":"sqllnx02","an":false}']);
  });
  it('Realfall: ein Datenknoten nicht erreichbar → verweigert, für jeden Knoten', async () => {
    for (const k of ['sqllnx02', 'sqllnxcfg']) {
      const s = skill({ sqllnx02: AUS, sqllnxcfg: AUS }, { sqllnx02: z('100') });
      const r = await an(s, k);
      expect(r.success).toBe(false); expect(r.error).toContain('DATENSTAND_UNEINDEUTIG'); expect(r.error).toContain('sqllnx01 nicht lesbar'); expect(s.rufe()).toEqual([]);
    }
  });
  it('neuerer Knoten zuerst; der ältere erst mit Quorum und nur mit Beförderungssperre', async () => {
    const neuer = skill({ sqllnx01: AUS, sqllnx02: AUS, sqllnxcfg: AUS }, zeilen);
    expect((await an(neuer, 'sqllnx02')).success).toBe(true); expect(neuer.rufe()).toEqual(['sqllnx02 cluster_dienste {"an":true}']);
    const zuFrueh = skill({ sqllnx01: AUS, sqllnx02: ks({ promoted: null, quorum: false }), sqllnxcfg: AUS }, zeilen);
    expect((await an(zuFrueh, 'sqllnx01')).error).toContain('zuerst dort und auf sqllnxcfg'); expect(zuFrueh.rufe()).toEqual([]);
    const alt = skill({ sqllnx01: AUS, sqllnx02: ks({ promoted: null }), sqllnxcfg: ks({ promoted: null }) }, zeilen);
    const r = await an(alt, 'sqllnx01');
    expect(r.success, r.error).toBe(true);
    expect(alt.rufe()).toEqual(['sqllnx02 promotion_sperre {"knoten":"sqllnx01","an":true}', 'sqllnx01 cluster_dienste {"an":true}', 'sqllnx02 promotion_sperre {"knoten":"sqllnx01","an":false}']);
  });
  it('v2074 Log-Historie nicht lesbar: nur mit Festlegung; der andere bleibt gesperrt, bis der festgelegte führt', async () => {
    const ohne = { sqllnx01: z('200').map(x => x.replace('|f1|', '|-|')), sqllnx02: z('100').map(x => x.replace('|f1|', '|-|')) };
    const mit = (s: ReturnType<typeof skill>, zugang: string, fuehrend: string) => s.sk.execute({ action: 'cluster_dienste', zugang, an: true, fuehrend }, imChange);
    const aus = () => skill({ sqllnx01: AUS, sqllnx02: AUS, sqllnxcfg: AUS }, ohne);
    const s0 = aus(); expect((await an(s0, 'sqllnx01')).error).toContain('DATENSTAND_UNEINDEUTIG'); expect(s0.rufe()).toEqual([]);
    const s1 = aus(); expect((await mit(s1, 'sqllnx02', 'sqllnx02')).error).toContain('Festlegung sqllnx02 abgelehnt'); expect(s1.rufe()).toEqual([]);
    const s2 = aus(); expect((await mit(s2, 'sqllnx02', 'sqllnx01')).error).toContain('zuerst dort'); expect(s2.rufe()).toEqual([]);
    const s3 = aus(); expect((await mit(s3, 'sqllnx01', 'sqllnx01')).success).toBe(true);
    const s4 = skill({ sqllnx01: ks({ promoted: null }), sqllnx02: AUS, sqllnxcfg: ks({ promoted: null }) }, ohne);
    expect((await mit(s4, 'sqllnx02', 'sqllnx01')).success).toBe(true); expect(s4.rufe()[0]).toBe('sqllnx01 promotion_sperre {"knoten":"sqllnx02","an":true}');
    expect(s4.sk.pruefeEingabe({ action: 'cluster_dienste', zugang: 'sqllnx02', an: true, fuehrend: 'sqllnxcfg' })).toContain('Datenknoten');
    expect((await aus().sk.execute({ action: 'ag_datenstand', zugang: 'sqllnx01', fuehrend: 'sqllnx01' }, {} as never)).display).toContain('DATENSTAND_FESTGELEGT sqllnx01');
  });
  it('Konfig-Knoten bringt dem älteren Datenknoten kein Quorum', async () => {
    const s = skill({ sqllnx01: ks({ promoted: null, quorum: false }), sqllnx02: AUS, sqllnxcfg: AUS }, zeilen);
    expect((await an(s, 'sqllnxcfg')).error).toContain('bekäme sqllnx01 Quorum'); expect(s.rufe()).toEqual([]);
    expect((await an(skill({ sqllnx01: AUS, sqllnx02: AUS, sqllnxcfg: AUS }, zeilen), 'sqllnxcfg')).success).toBe(true);
  });
  it('ag_datenstand außerhalb eines Changes, Kennwort nie in der Ausgabe; ändernde Aktionen nur im Change', async () => {
    const s = skill({}, { sqllnx01: z('100'), sqllnx02: new Error('Login geheim-1 abgelehnt') });
    const r = await s.sk.execute({ action: 'ag_datenstand', zugang: 'sqllnx01' }, {} as never);
    expect(r.success, r.error).toBe(true); expect(r.display).toContain('DATENSTAND_UNEINDEUTIG'); expect(JSON.stringify(r)).not.toContain('geheim-1');
    expect((await s.sk.execute({ action: 'ag_datenstand', zugang: 'sqllnxcfg' }, {} as never)).error).toContain('Datenknoten');
    for (const action of ['watchdog_modul', 'cluster_dienste', 'os_aktualisieren', 'knoten_neustart']) expect((await s.sk.execute({ action, zugang: 'sqllnx02', an: true }, {} as never)).error).toContain('nur als Schritt');
  });
});

describe('knoten_neustart, watchdog_modul, ha_vorbereiten — Skill', () => {
  it('wartet, bis der Knoten vollständig zurück ist', async () => {
    const folge = [new Error('weg'), ks({ bootId: 'b-alt' }), ks({ pacemaker: 'activating' }), ks()]; let i = 0;
    const r = await skill({ sqllnx02: () => folge[Math.min(i++, 3)]! }).sk.execute({ action: 'knoten_neustart', zugang: 'sqllnx02' }, imChange);
    expect(r.success, r.error).toBe(true); expect(i).toBe(4); expect(r.display).toContain(`KNOTEN_NEU_GESTARTET sqllnx02: Kernel ${NEU}`);
  });
  it('kommt er nicht wieder → Fehler mit dem letzten Mangel und Daten (Schritt teilweise)', async () => {
    const r = await skill({ sqllnx02: ks({ geraet: false }) }).sk.execute({ action: 'knoten_neustart', zugang: 'sqllnx02' }, imChange);
    expect(r.success).toBe(false); expect(r.error).toContain('Watchdog-Gerät fehlt'); expect(r.data).toBeTruthy();
  });
  it('Mängel nach dem Neustart', () => {
    expect(neustartMaengel(ks(), 'b-alt', NEU)).toEqual([]);
    expect(neustartMaengel(ks({ laufend: ALT, standby: false, quorum: false }), 'b-neu', NEU).join('; ')).toMatch(/noch nicht neu gestartet.*Kernel.*Quorum nein.*nicht mehr im Standby/);
  });
  it('watchdog_modul warnt, wenn der Cluster auf dem Knoten steht; Nachprüfung zählt', async () => {
    const r = await skill({ sqllnx02: AUS }).sk.execute({ action: 'watchdog_modul', zugang: 'sqllnx02' }, imChange);
    expect(r.success, r.error).toBe(true); expect(r.display).toContain('WATCHDOG_MODUL_OK sqllnx02'); expect(r.display).toContain('startet der Cluster auf diesem Knoten von selbst');
    expect((await skill({ sqllnx02: ks({ modulNaechster: false }) }).sk.execute({ action: 'watchdog_modul', zugang: 'sqllnx02' }, imChange)).success).toBe(false);
  });
  it('ha_vorbereiten startet einen gescheiterten Knoten nicht am Datenvergleich vorbei', async () => {
    const s = skill({ sqllnx02: ks({ pacemaker: 'inactive', dienste: { ...AUS.dienste, sbd: 'failed' } }) });
    const r = await s.sk.execute({ action: 'ha_vorbereiten', zugang: 'sqllnx02', rolle: 'daten' }, imChange);
    expect(r.error).toContain('cluster_dienste an=true'); expect(s.rufe()).toEqual([]);
  });
});

describe('Planung', () => {
  it('registriert, Art, Zeitlimits, Wortlaut, Rückweg-Regeln', () => {
    for (const k of Object.values(LINUX_HA_BAUSTEINE)) expect(linuxBausteinBekannt(k)).toBe(true);
    for (const a of ['kernel_status', 'ag_datenstand']) expect(aktionsArt('linux_ha', a)).toBe('lesen');
    for (const a of ['watchdog_modul', 'cluster_dienste', 'os_aktualisieren', 'knoten_neustart']) {
      expect(aktionsArt('linux_ha', a)).toBe('aendern'); expect(LINUX_HA_MIN_ZEITLIMIT_S[a]).toBeGreaterThan(0); expect(FESTE_AUSGABEN[`linux_ha.${a}`]).toBeTruthy();
    }
    const { sk } = skill({});
    const ctx = { skill: (n: string) => (n === 'linux_ha' ? sk : undefined) as never, asset: (n: string) => ({ id: `a-${n}`, name: n }), changes: [] };
    const f = (aktion: string, rueckweg?: unknown, p: Record<string, unknown> = {}) => pruefeChangePlan({
      titel: 'Cluster patchen', begruendung: 'Kernel-Update im Linux-SQL-Cluster', typ: 'normal', risiko: 'medium', ausfallMinuten: 0, betroffen: ['sqllnx02'], ohneSicherungGrund: 'AG-Replikat, VM-Snapshot drehte es zurück',
      schritte: [{ titel: 's', art: 'aktion', skill: 'linux_ha', aktion, parameter: { zugang: 'sqllnx02', ...p }, zeitlimitS: 2400, ...(rueckweg ? { rueckweg } : {}) }],
    } as never, ctx as never).fehler;
    const ohne: Array<[string, string]> = [['watchdog_modul', WATCHDOG_MODUL_OHNE_RUECKWEG], ['os_aktualisieren', OS_UPDATE_OHNE_RUECKWEG], ['knoten_neustart', KNOTEN_NEUSTART_OHNE_RUECKWEG]];
    for (const [a, g] of ohne) { expect(f(a, { keiner: g }), a).toEqual([]); expect(f(a).length, a).toBeGreaterThan(0); }
    const r = (an: boolean) => ({ skill: 'linux_ha', aktion: 'cluster_dienste', parameter: { zugang: 'sqllnx02', an } });
    expect(f('cluster_dienste', r(false), { an: true })).toEqual([]);
    expect(f('cluster_dienste', r(true), { an: true }).some(x => x.includes('rueckweg an = false'))).toBe(true);
    expect(datenstandText({ urteil: 'NEUER', fuehrend: 'sqllnx01', gruende: ['g'] })).toBe('DATENSTAND_NEUER sqllnx01 — g');
  });
});
