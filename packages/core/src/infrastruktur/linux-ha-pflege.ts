/**
 * v2072 — Pflege eines bestehenden Linux-SQL-Clusters: Kernel und Watchdog-Modul, Cluster-Dienste, Datenstand der Replikate,
 * Betriebssystem-Updates und Neustart je Knoten.
 *
 * Realfall 01.01.2027: Automatische Updates installierten neue Kernel ohne `linux-modules-extra` (das Metapaket linux-image-virtual zieht es
 * nicht mit). Nach dem nächsten Neustart fehlte i6300esb, SBD startete nicht, und damit auch Pacemaker nicht — auf zwei Knoten zugleich.
 *
 * Datenstand: Im Cluster gilt REQUIRED_SYNCHRONIZED_SECONDARIES_TO_COMMIT = 0. `sequence_number` (sys.availability_groups) belegt nur den
 * Stand der AG-Konfiguration; eine Kopie mit gleicher Nummer kann trotzdem weniger Daten haben. Verglichen wird daher zusätzlich je
 * Datenbank das Protokollende (`end_of_log_lsn` der lokalen Zeile, Microsoft „Perform a forced manual failover“) in derselben
 * Log-Historie (`recovery_fork_guid`). Was sich nicht eindeutig lesen lässt, ist UNEINDEUTIG.
 */
import { registriereLinuxBaustein } from '../fernzugriff/linux-bausteine.js';
import { LINUX_HA_BAUSTEINE, HA_AG_RESSOURCE, HA_AG_KLON, HA_SBD_DROPIN, HA_WARTE_WATCHDOG } from './linux-ha.js';
import { PY_HA_KNOTEN_LAGE } from './linux-ha-standby.js';
import { sqlKopf, shQ, SQL_HILFE, SA_LESEN } from './linux-sql.js';

const sh = (s: string) => s.replaceAll('§{', '${');

/** Texte gleich OHNE_RUECKWEG_NUR_MIT_GRUND in change-schritte.ts */
export const WATCHDOG_MODUL_OHNE_RUECKWEG = 'nur Kernel-Pakete ergänzt, nichts entfernt und kein Dienst neu gestartet — der laufende Kernel bleibt';
export const OS_UPDATE_OHNE_RUECKWEG = 'Paketstand nicht zurücknehmbar, ein VM-Snapshot drehte das AG-Replikat zurück — Absicherung: Knoten im Standby, nie der Primär, SQL- und Cluster-Pakete unverändert, der andere Datenknoten bleibt unangetastet';
export const KNOTEN_NEUSTART_OHNE_RUECKWEG = 'ein Neustart ist nicht zurücknehmbar — Absicherung: Knoten im Standby, nie der Primär, Watchdog-Modul für den Boot-Kernel belegt; kommt er nicht wieder, bleibt er im Standby';

/** nie über diese Bausteine ändern (eigene Changes bzw. fest gehaltene Versionen) — nicht gehaltene werden nur für den Lauf gehalten */
const GESCHUETZT = '^(mssql-|pacemaker|corosync$|corosync-|pcs$|sbd$|resource-agents|fence-agents)';

const PFADE = [
  'BOOT_VERZ=/boot', 'GRUB_CONF=/etc/default/grub', 'GRUB_DIR=/etc/default/grub.d', 'GRUBENV=/boot/grub/grubenv', 'WD_SYS=/sys/class/watchdog',
  'BOOT_ID=/proc/sys/kernel/random/boot_id', 'NEUSTART_DATEI=/run/reboot-required', `SBD_DROPIN=${shQ(HA_SBD_DROPIN)}`, `WARTE_DATEI=${shQ(HA_WARTE_WATCHDOG)}`,
];

const KERNEL_HILFEN = sh(String.raw`export DEBIAN_FRONTEND=noninteractive
declare -F kurz >/dev/null || kurz() { printf "%s" "$1" | tail -n 6 | tr "\r\n" "  "; }
paket_version() { dpkg-query -W -f='§{Status}|§{Version}' "$1" 2>/dev/null | awk -F'|' '$1 ~ / ok installed$/ { print $2 }' || true; }
modul_da() { modinfo -k "$1" -F filename i6300esb >/dev/null 2>&1; }
# Kernel, den GRUB als Nächstes startet: der neueste in /boot — nur wenn GRUB_DEFAULT 0 (oder ungesetzt) und kein Einmal-Eintrag offen ist
boot_kernel() {
  local d n
  d=$(cat "$GRUB_CONF" "$GRUB_DIR"/*.cfg 2>/dev/null | sed -nE 's/^[[:space:]]*GRUB_DEFAULT=//p' | tail -n 1 | tr -d "\"' ")
  [ -z "$d" ] || [ "$d" = 0 ] || return 1
  n=$(sed -nE 's/^next_entry=(.+)$/\1/p' "$GRUBENV" 2>/dev/null || true)
  [ -z "$n" ] || return 1
  n=$(ls "$BOOT_VERZ" 2>/dev/null | sed -nE 's/^vmlinuz-([0-9][A-Za-z0-9.+~-]*)$/\1/p' | sort -V | tail -n 1)
  [ -n "$n" ] || return 1
  printf '%s' "$n"
}
dienst() { local z; z=$(systemctl is-active "$1" 2>/dev/null || true); printf '%s' "§{z:-unbekannt}"; }
# crm_mon → ON GES Q ST PROM AKT; läuft der Cluster hier nicht, ON leer
cluster_lage() { local x; ON=''; GES=''; Q=''; ST=''; PROM='-'; AKT=''; if x=$(crm_mon -1 --output-as=xml 2>/dev/null); then read -r ON GES Q ST PROM AKT <<<"$(python3 -c "$PY_LAGE" "$K" "$AG_RES" <<<"$x")"; [ -n "§{AKT:-}" ] || { ON=''; PROM='-'; }; fi; }
# Knoten ist aus dem Betrieb genommen: alle online, Quorum, ein anderer Knoten ist Primär, hier Standby ohne aktive Instanz
im_standby() {
  cluster_lage
  [ -n "$ON" ] || abbruch "Cluster auf $K nicht lesbar — nichts geändert"
  [ "$Q" = 1 ] || abbruch "Cluster ohne Quorum — nichts geändert"
  [ "$ON" = "$GES" ] && [ "$GES" -ge 3 ] || abbruch "nicht alle Knoten online ($ON/$GES) — nichts geändert"
  [ "$PROM" != - ] && [ "$PROM" != "$K" ] || abbruch "$K ist Primär oder es ist kein Primär erkennbar ($PROM) — nichts geändert"
  [ "$ST" = true ] && [ "$AKT" = 0 ] || abbruch "Knoten $K nicht vollständig im Standby (standby=$ST, Instanzen $AKT) — zuerst linux_ha knoten_standby an=true; nichts geändert"
}
platz_frei() { df -Pk "$1" | awk 'NR == 2 { print int($4 / 1024) }'; }
apt_holen() { apt-get -o DPkg::Lock::Timeout=300 update -q >"$ALFRED_TMP/apt.log" 2>&1 || abbruch "apt-get update fehlgeschlagen: $(kurz "$(cat "$ALFRED_TMP/apt.log")") — nichts geändert"; }
# Simulation: keine Entfernung, kein geschütztes Paket, nichts außer neu/aktualisiert; "$@" = apt-Argumente
simuliere() {
  local s g
  s=$(LC_ALL=C apt-get -s -o DPkg::Lock::Timeout=300 "$@" 2>&1) || abbruch "Simulation fehlgeschlagen: $(kurz "$s") — nichts geändert"
  g=$(sed -nE 's/^Remv ([^ ]+).*/\1/p' <<<"$s" | tr '\n' ' ')
  [ -z "$g" ] || abbruch "Simulation entfernt Pakete ($g) — nichts geändert"
  g=$(sed -nE 's/^Inst ([^ ]+).*/\1/p' <<<"$s" | grep -E "$GESCHUETZT" | tr '\n' ' ' || true)
  [ -z "$g" ] || abbruch "Simulation ändert SQL- oder Cluster-Pakete ($g) — nichts geändert"
  ANZAHL=$(grep -c '^Inst ' <<<"$s" || true)
}
installiere() { NEEDRESTART_MODE=l NEEDRESTART_SUSPEND=1 apt-get -o DPkg::Lock::Timeout=300 -y -q --no-install-recommends -o Dpkg::Options::=--force-confold -o Dpkg::Options::=--force-confdef "$@" >"$ALFRED_TMP/apt.log" 2>&1; }
geschuetzte_versionen() { dpkg-query -W -f='§{Package} §{Version}\n' 2>/dev/null | grep -E "$GESCHUETZT" | sort || true; }
# noch nicht gehaltene SQL-/Cluster-Pakete nur für diesen Lauf halten; alfred_aufraeumen (EXIT-Trap) hebt genau das wieder auf
GEHALTEN=()
schutz_halten() {
  local l; l=$(dpkg-query -W -f='§{Package} §{Status}\n' 2>/dev/null | awk '$2 == "install" && $4 == "installed" { print $1 }' | grep -E "$GESCHUETZT" || true)
  [ -n "$l" ] || return 0
  mapfile -t GEHALTEN <<<"$l"
  apt-mark hold "§{GEHALTEN[@]}" >/dev/null 2>&1 || abbruch "apt-mark hold fehlgeschlagen (§{GEHALTEN[*]})$NG"
}
alfred_aufraeumen() { [ "§{#GEHALTEN[@]}" -eq 0 ] || apt-mark unhold "§{GEHALTEN[@]}" >/dev/null 2>&1 || true; }
# Zusatzmodule für den laufenden und den nächsten Kernel; das Metapaket linux-image-generic zieht sie künftig mit jedem neuen Kernel mit
module_sicherstellen() {
  local k zu=()
  if [ -n "$(paket_version linux-image-virtual)" ] && [ -z "$(paket_version linux-image-generic)" ]; then zu+=(linux-image-generic); fi
  modul_da "$K_LAUF" || zu+=("linux-modules-extra-$K_LAUF")
  k=$(boot_kernel) || abbruch "nächster Boot-Kernel nicht eindeutig (GRUB_DEFAULT, next_entry, /boot)$NG"
  if [ "$k" != "$K_LAUF" ] && ! modul_da "$k"; then zu+=("linux-modules-extra-$k"); fi
  if [ "§{#zu[@]}" -gt 0 ]; then
    [ "$(platz_frei "$BOOT_VERZ")" -ge 300 ] && [ "$(platz_frei /)" -ge 4096 ] || abbruch "zu wenig Platz für Kernel-Pakete (/boot $(platz_frei "$BOOT_VERZ") MB, / $(platz_frei /) MB)$NG"
    simuliere install --no-install-recommends "§{zu[@]}"
    installiere install "§{zu[@]}" || abbruch "Kernel-Pakete §{zu[*]}: $(kurz "$(cat "$ALFRED_TMP/apt.log")") — möglicherweise teilweise installiert"
    NEU_PAKETE="§{zu[*]}"; NG=''
  fi
  K_BOOT=$(boot_kernel) || abbruch "nächster Boot-Kernel nach der Installation nicht eindeutig"
  modul_da "$K_BOOT" || abbruch "i6300esb fehlt für den nächsten Boot-Kernel $K_BOOT — NICHT neu starten"
}`);

const kopfZeilen = (baustein: string, p: Record<string, unknown>) => [
  ...sqlKopf(baustein, p, 'ALFRED-HA'),
  ...PFADE,
  `PY_LAGE=${shQ(PY_HA_KNOTEN_LAGE)}`, `AG_RES=${shQ(HA_AG_RESSOURCE)}`, `AG_KLON=${shQ(HA_AG_KLON)}`, `GESCHUETZT=${shQ(GESCHUETZT)}`,
  KERNEL_HILFEN,
  '# ALFRED-ABLAUF',
  "NG=' — nichts geändert'; NEU_PAKETE=''; ANZAHL=0",
  'K=$(hostname -s); K_LAUF=$(uname -r)',
  '[[ "$K" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]] || abbruch "Knotenname ungültig ($K)$NG"',
];

// ── kernel_status (lesend) ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface KernelStatus {
  zustand: string; knoten: string; bootId: string; laufend: string; naechster: string | null; modulLaufend: boolean; modulNaechster: boolean | null;
  neustartNoetig: boolean; geraet: boolean; warteskript: boolean; dienste: { corosync: string; sbd: string; pacemaker: string; sql: string };
  cluster: { online: number; gesamt: number; quorum: boolean; standby: boolean; promoted: string | null; instanzen: number } | null;
}
export function kernelStatusSkript(): string {
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.kernelStatus, {}),
    'KB=$(boot_kernel) || KB=""',
    'ja() { if "$@"; then echo true; else echo false; fi; }',
    'ML=$(ja modul_da "$K_LAUF"); MB=null; [ -z "$KB" ] || MB=$(ja modul_da "$KB")',
    'NN=$(ja [ -e "$NEUSTART_DATEI" ]); GD=$(ja [ -e "$WD_SYS/watchdog0" ]); WS=false; if [ -s "$SBD_DROPIN" ] && [ -s "$WARTE_DATEI" ]; then WS=true; fi',
    'cluster_lage; CL=null',
    'if [ -n "$ON" ]; then P=null; [ "$PROM" = - ] || P="\\"$PROM\\""; CL="{\\"online\\":$ON,\\"gesamt\\":$GES,\\"quorum\\":$(ja [ "$Q" = 1 ]),\\"standby\\":$(ja [ "$ST" = true ]),\\"promoted\\":$P,\\"instanzen\\":$AKT}"; fi',
    'KBJ=null; [ -z "$KB" ] || KBJ="\\"$KB\\""',
    'ergebnis "{\\"zustand\\":\\"ok\\",\\"knoten\\":\\"$K\\",\\"bootId\\":\\"$(cat "$BOOT_ID")\\",\\"laufend\\":\\"$K_LAUF\\",\\"naechster\\":$KBJ,\\"modulLaufend\\":$ML,\\"modulNaechster\\":$MB,\\"neustartNoetig\\":$NN,\\"geraet\\":$GD,\\"warteskript\\":$WS,\\"dienste\\":{\\"corosync\\":\\"$(dienst corosync)\\",\\"sbd\\":\\"$(dienst sbd)\\",\\"pacemaker\\":\\"$(dienst pacemaker)\\",\\"sql\\":\\"$(dienst mssql-server)\\"},\\"cluster\\":$CL}"',
  ].join('\n');
}
export const neustartOffen = (s: KernelStatus) => s.neustartNoetig || (!!s.naechster && s.naechster !== s.laufend);
export function kernelStatusText(zugang: string, s: KernelStatus): string {
  const urteil = s.naechster === null ? 'BOOT_KERNEL_UNKLAR' : !s.modulNaechster || !s.modulLaufend ? 'WATCHDOG_MODUL_FEHLT' : 'WATCHDOG_MODUL_OK';
  const d = s.dienste; const c = s.cluster;
  return `${urteil} ${zugang}: laufender Kernel ${s.laufend} (i6300esb ${s.modulLaufend ? 'vorhanden' : 'fehlt'}), nächster Boot-Kernel ${s.naechster ?? 'nicht eindeutig'}${s.naechster ? ` (i6300esb ${s.modulNaechster ? 'vorhanden' : 'fehlt'})` : ''}; `
    + `${neustartOffen(s) ? 'Neustart AUSSTEHEND' : 'kein Neustart offen'}; Watchdog-Gerät ${s.geraet ? 'da' : 'fehlt'}; corosync ${d.corosync}, sbd ${d.sbd}, pacemaker ${d.pacemaker}, mssql-server ${d.sql}; `
    + (c ? `Cluster ${c.online}/${c.gesamt} online, Quorum ${c.quorum ? 'ja' : 'nein'}, Primär ${c.promoted ?? 'keiner'}${c.standby ? `, ${s.knoten} im Standby` : ''}` : 'Cluster läuft hier nicht');
}

// ── watchdog_modul ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export function watchdogModulSkript(): string {
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.watchdogModul, {}),
    'ALFRED_TMP=$(mktemp -d /run/alfred-ha.XXXXXX)',
    'schutz_halten',
    'apt_holen',
    'module_sicherstellen',
    'GELADEN=false',
    'if [ ! -e "$WD_SYS/watchdog0" ]; then',
    '  aus=$(modprobe i6300esb 2>&1) || abbruch "modprobe i6300esb fehlgeschlagen: $(kurz "$aus")"',
    '  for i in $(seq 1 10); do [ -e "$WD_SYS/watchdog0" ] && break; sleep 1; done',
    '  GELADEN=true',
    'fi',
    'id=$(cat "$WD_SYS/watchdog0/identity" 2>/dev/null || true)',
    'grep -qi i6300esb <<<"$id" || abbruch "Watchdog-Gerät stammt von \'${id:-unbekannt}\', erwartet i6300esb — kein softdog-Ersatz"',
    'Z=schon; if [ -n "$NEU_PAKETE" ] || [ "$GELADEN" = true ]; then Z=geaendert; fi',
    'ergebnis "{\\"zustand\\":\\"$Z\\",\\"knoten\\":\\"$K\\",\\"laufend\\":\\"$K_LAUF\\",\\"naechster\\":\\"$K_BOOT\\",\\"pakete\\":\\"$NEU_PAKETE\\",\\"geladen\\":$GELADEN}"',
  ].join('\n');
}

// ── cluster_dienste ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function pruefeAn(p: { an?: unknown }, was: string): string | undefined { return typeof p.an === 'boolean' ? undefined : `an: true oder false (${was})`; }
export function clusterDiensteSkript(p: { an: boolean }): string {
  const f = pruefeAn(p, 'Cluster-Dienste dieses Knotens'); if (f) throw new Error(f);
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.clusterDienste, { an: p.an }),
    'laufen() { [ "$(dienst corosync)" = active ] && [ "$(dienst sbd)" = active ] && [ "$(dienst pacemaker)" = active ]; }',
    'cluster_lage',
    ...(p.an ? [
      'if laufen && [ -n "$ON" ] && [ "$ST" != - ]; then ergebnis "{\\"zustand\\":\\"schon\\",\\"knoten\\":\\"$K\\",\\"an\\":true,\\"online\\":$ON}"; exit 0; fi',
      'modul_da "$K_LAUF" && [ -e "$WD_SYS/watchdog0" ] || abbruch "Watchdog i6300esb auf $K nicht geladen — zuerst linux_ha watchdog_modul$NG"',
      '[ -s "$SBD_DROPIN" ] && [ -s "$WARTE_DATEI" ] || abbruch "Warteskript vor sbd fehlt — zuerst linux_ha ha_vorbereiten$NG"',
      '[ "$(dienst mssql-server)" = active ] || abbruch "mssql-server läuft auf $K nicht$NG"',
      // corosync läuft, sbd nicht (Realfall 01.01.): sbd startet nur zusammen mit corosync — erst sauber stoppen; Pacemaker läuft hier nicht
      '[ "$(dienst sbd)" = active ] || [ "$(dienst pacemaker)" != active ] || abbruch "Pacemaker läuft auf $K ohne sbd — nicht automatisch$NG"',
      'systemctl reset-failed corosync sbd pacemaker >/dev/null 2>&1 || true',
      'if [ "$(dienst corosync)" = active ] && [ "$(dienst pacemaker)" != active ]; then aus=$(pcs cluster stop 2>&1) || abbruch "pcs cluster stop auf $K: $(kurz "$aus") — möglicherweise teilweise gestoppt"; fi',
      'aus=$(pcs cluster start --wait=180 2>&1) || abbruch "pcs cluster start auf $K: $(kurz "$aus") — möglicherweise teilweise gestartet"',
      'for i in $(seq 1 60); do cluster_lage; laufen && [ -n "$ON" ] && [ "$ST" != - ] && break; sleep 2; done',
      'laufen || abbruch "Cluster-Dienste auf $K nicht aktiv: corosync $(dienst corosync), sbd $(dienst sbd), pacemaker $(dienst pacemaker)"',
      '[ -n "$ON" ] && [ "$ST" != - ] || abbruch "Knoten $K nach dem Start nicht im Cluster"',
    ] : [
      'if [ "$(dienst corosync)" != active ] && [ "$(dienst pacemaker)" != active ]; then ergebnis "{\\"zustand\\":\\"schon\\",\\"knoten\\":\\"$K\\",\\"an\\":false,\\"online\\":0}"; exit 0; fi',
      '[ -n "$ON" ] || abbruch "Cluster auf $K nicht lesbar — Primär nicht ausschließbar$NG"',
      '[ "$PROM" != "$K" ] || abbruch "$K ist Primär — zuerst Failover$NG"',
      'aus=$(pcs cluster stop 2>&1) || abbruch "pcs cluster stop auf $K: $(kurz "$aus") — möglicherweise teilweise gestoppt"',
      '[ "$(dienst pacemaker)" != active ] && [ "$(dienst corosync)" != active ] || abbruch "Cluster-Dienste auf $K laufen nach dem Stopp noch"',
      'ON=0',
    ]),
    `ergebnis "{\\"zustand\\":\\"geaendert\\",\\"knoten\\":\\"$K\\",\\"an\\":${p.an},\\"online\\":$ON}"`,
  ].join('\n');
}

// ── promotion_sperre (nur intern aus cluster_dienste): der ältere Datenknoten darf nicht Primär werden ───────────────────────
const KNOTEN_NAME = /^[a-z][a-z0-9-]{0,62}$/;
export function promotionSperreSkript(p: { knoten: string; an: boolean }): string {
  if (!KNOTEN_NAME.test(p.knoten) || typeof p.an !== 'boolean') throw new Error('promotion_sperre: knoten und an');
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.promotionSperre, { knoten: p.knoten, an: p.an }),
    `ALT=${shQ(p.knoten)}`,
    // rsc_location cli-ban-… für genau diesen Knoten; unlesbar → x
    `PY_SPERRE=${shQ(['import sys, xml.etree.ElementTree as ET', 'k = sys.argv[1]', 'r = ET.fromstring(sys.stdin.read())',
      'print(sum(1 for e in r.iter("rsc_location") if (e.get("id") or "").startswith("cli-ban-") and e.get("node") == k and e.get("role") in ("Promoted", "Master")))'].join('\n'))}`,
    'sperren() { local x n; x=$(cibadmin --query --scope constraints 2>/dev/null) || { echo x; return 0; }; n=$(python3 -c "$PY_SPERRE" "$ALT" <<<"$x" 2>/dev/null) || n=x; echo "$n"; }',
    'cluster_lage; [ -n "$ON" ] || abbruch "Cluster auf $K nicht lesbar$NG"',
    '[ "$Q" = 1 ] || abbruch "Cluster ohne Quorum$NG"',
    'S=$(sperren); [ "$S" != x ] || abbruch "Standort-Bedingungen nicht lesbar$NG"',
    ...(p.an ? [
      'if [ "$S" -gt 0 ]; then ergebnis "{\\"zustand\\":\\"schon\\",\\"an\\":true}"; exit 0; fi',
      'aus=$(pcs resource ban "$AG_KLON" "$ALT" --promoted 2>&1) || abbruch "pcs resource ban: $(kurz "$aus")"',
      'S=$(sperren); [ "$S" != x ] && [ "$S" -gt 0 ] || abbruch "Sperre für $ALT nicht belegt"',
    ] : [
      'if [ "$S" = 0 ]; then ergebnis "{\\"zustand\\":\\"schon\\",\\"an\\":false}"; exit 0; fi',
      // erst aufheben, wenn ein anderer Knoten Primär ist
      'for i in $(seq 1 120); do cluster_lage; [ "$PROM" != - ] && break; sleep 2; done',
      '[ "$PROM" != - ] && [ "$PROM" != "$ALT" ] || abbruch "kein Primär außer $ALT erkennbar ($PROM) — Sperre für $ALT bleibt gesetzt"',
      'aus=$(pcs resource clear "$AG_KLON" "$ALT" --promoted 2>&1) || abbruch "pcs resource clear: $(kurz "$aus") — Sperre für $ALT bleibt gesetzt"',
      'S=$(sperren); [ "$S" = 0 ] || abbruch "Sperre für $ALT besteht weiter ($S)"',
    ]),
    `P=null; [ "$PROM" = - ] || P="\\"$PROM\\""; ergebnis "{\\"zustand\\":\\"geaendert\\",\\"an\\":${p.an},\\"primaer\\":$P}"`,
  ].join('\n');
}

// ── ag_datenstand (lesend) ───────────────────────────────────────────────────────────────────────────────────────────────────
// COLLATE bei JEDEM Textwert: Systemsichten liefern *_desc in fester, Namen in Instanz-Sortierung (Msg 451, Realfall sqllnx01 01.01.2027)
const t = (x: string, n = 60) => `ISNULL(CAST(${x} AS nvarchar(${n})) COLLATE DATABASE_DEFAULT, N'-')`;
export const DATENSTAND_TSQL = [
  'SET NOCOUNT ON; -- ALFRED-AG-DATENSTAND',
  `SELECT N'ALFRED|G|' + ${t('g.name', 128)} + N'|' + ${t('g.group_id')} + N'|' + ${t('g.sequence_number')} + N'|' + ${t('g.required_synchronized_secondaries_to_commit')} + N'|' + ISNULL((SELECT UPPER(rs.role_desc) COLLATE DATABASE_DEFAULT FROM sys.dm_hadr_availability_replica_states rs WHERE rs.group_id = g.group_id AND rs.is_local = 1), N'-') FROM sys.availability_groups g;`,
  `SELECT N'ALFRED|D|' + ${t('c.database_name', 128)} + N'|' + ${t('d.state_desc')} + N'|' + ${t('UPPER(x.synchronization_state_desc)')} + N'|' + ${t('b.recovery_fork_guid')} + N'|' + ${t('x.end_of_log_lsn')} + N'|' + ${t('x.last_hardened_lsn')} + N'|' + ISNULL(CONVERT(nvarchar(30), x.last_commit_time, 126), N'-') + N'|' + ${t('x.is_suspended')}`,
  '  FROM sys.availability_databases_cluster c LEFT JOIN sys.databases d ON d.name COLLATE DATABASE_DEFAULT = c.database_name COLLATE DATABASE_DEFAULT',
  '  LEFT JOIN sys.dm_hadr_database_replica_states x ON x.database_id = d.database_id AND x.group_id = c.group_id AND x.is_local = 1',
  '  LEFT JOIN sys.database_recovery_status b ON b.database_id = d.database_id ORDER BY c.database_name;',
].join('\n');
export function agDatenstandSkript(): string {
  return [
    ...sqlKopf(LINUX_HA_BAUSTEINE.agDatenstand, {}, 'ALFRED-HA'),
    ...SQL_HILFE, ...SA_LESEN,
    'K=$(hostname -s)',
    'bereit || abbruch "SQL Server auf $K antwortet nicht"',
    `TSQL=${shQ(DATENSTAND_TSQL)}`,
    'aus=$(sql "$TSQL" 2>&1) || abbruch "Datenstand lesen: $(kurz "$aus")"',
    `zeilen=$(python3 -c 'import json,sys; print(json.dumps([z.strip() for z in sys.stdin.read().splitlines() if z.startswith("ALFRED|")]))' <<<"$aus")`,
    'ergebnis "{\\"zustand\\":\\"ok\\",\\"knoten\\":\\"$K\\",\\"zeilen\\":$zeilen}"',
  ].join('\n');
}

export interface DbStand { name: string; zustand: string; sync: string; fork: string; ende: string; letzteBuchung: string }
export interface KnotenStand { knoten: string; gruppe: string; sequenz: string; requiredSync: string; rolle: string; dbs: DbStand[] }
export function leseDatenstand(r: { knoten: string; zeilen: string[] }, ag: string): KnotenStand {
  const z = r.zeilen.map(x => x.split('|'));
  const g = z.filter(x => x[1] === 'G' && x[2] === ag);
  if (g.length !== 1) throw new Error(`${r.knoten}: Verfügbarkeitsgruppe ${ag} nicht lesbar`);
  return { knoten: r.knoten, gruppe: g[0]![3]!, sequenz: g[0]![4]!, requiredSync: g[0]![5]!, rolle: g[0]![6]!,
    dbs: z.filter(x => x[1] === 'D').map(x => ({ name: x[2]!, zustand: x[3]!, sync: x[4]!, fork: x[5]!, ende: x[6]!, letzteBuchung: x[8]! })) };
}

/** nurLuecken: kein Messwert widerspricht, es fehlen nur welche — dann darf der Plan den führenden Knoten festlegen */
export interface Datenstand { urteil: 'PRIMAER' | 'GLEICH' | 'NEUER' | 'FESTGELEGT' | 'UNEINDEUTIG'; fuehrend?: string; gruende: string[]; nurLuecken?: boolean }
const werteText = (k: KnotenStand) => `Werte ${k.knoten}: ${k.rolle}, sequence_number ${k.sequenz}${k.dbs.map(d => `, ${d.name} ${d.zustand}/${d.sync} Protokollende ${d.ende} letzte Buchung ${d.letzteBuchung} Log-Historie ${d.fork}`).join('')}`;

/**
 * Datenstand mit optional festgelegtem führendem Knoten (v2074). Realfall 01.01.2027: Ohne Primär sind die AG-Datenbanken nicht geöffnet,
 * sys.database_recovery_status liefert dann keine recovery_fork_guid — der strenge Vergleich allein käme nie zu einem Ergebnis.
 * Die Festlegung steht im freigegebenen Plan, ersetzt nur FEHLENDE Werte und gilt nie gegen einen lesbaren Widerspruch.
 */
export function vergleicheDatenstand(a: KnotenStand, b: KnotenStand, fuehrend?: string): Datenstand {
  const r = messeDatenstand(a, b);
  const werte = [werteText(a), werteText(b)];
  if (r.urteil === 'UNEINDEUTIG' && !r.nurLuecken) return { ...r, gruende: [...r.gruende, ...werte] };
  if (fuehrend === undefined) return r.urteil === 'UNEINDEUTIG' ? { ...r, gruende: [...r.gruende, ...werte] } : r;
  const f = [a, b].find(k => k.knoten === fuehrend); const n = f === a ? b : a;
  const nein = (grund: string): Datenstand => ({ urteil: 'UNEINDEUTIG', gruende: [`Festlegung ${fuehrend} abgelehnt: ${grund}`, ...r.gruende, ...werte] });
  if (!f) return nein('kein Datenknoten dieses Vergleichs');
  if (r.fuehrend && r.fuehrend !== fuehrend) return nein(`die lesbaren Werte sprechen für ${r.fuehrend}`);
  if (r.fuehrend && !r.nurLuecken) return r;
  if (n.rolle === 'PRIMARY') return nein(`${n.knoten} meldet PRIMARY`);
  return { urteil: 'FESTGELEGT', fuehrend, gruende: [`im Plan festgelegt, kein Messwert widerspricht`, ...r.gruende, ...werte] };
}

/** Welche Kopie darf führen? Fail-closed: jede Lücke und jeder Widerspruch ergibt UNEINDEUTIG */
function messeDatenstand(a: KnotenStand, b: KnotenStand): Datenstand {
  const unklar = (...gruende: string[]): Datenstand => ({ urteil: 'UNEINDEUTIG', gruende });
  const zahl = (x: string) => (/^\d{1,30}$/.test(x) ? BigInt(x) : undefined);
  if (a.knoten === b.knoten) return unklar('beide Angaben stammen vom selben Knoten');
  if (a.gruppe === '-' || a.gruppe !== b.gruppe) return unklar('verschiedene Verfügbarkeitsgruppen (group_id)');
  const prim = [a, b].filter(x => x.rolle === 'PRIMARY');
  if (prim.length === 2) return unklar('beide Knoten melden PRIMARY');
  // Die Rolle allein belegt nichts (ein alter Primär kann sie noch tragen): nur wenn die Gegenseite gerade von ihm synchronisiert
  const gegen = prim[0] && (prim[0] === a ? b : a);
  if (gegen?.dbs.length && gegen.dbs.every(d => d.sync === 'SYNCHRONIZED' || d.sync === 'SYNCHRONIZING')) return { urteil: 'PRIMAER', fuehrend: prim[0]!.knoten, gruende: [`${prim[0]!.knoten} ist Primär, ${gegen.knoten} synchronisiert`] };
  const [sa, sb] = [zahl(a.sequenz), zahl(b.sequenz)];
  if (sa === undefined || sb === undefined) return unklar('sequence_number nicht lesbar');
  const namen = (x: KnotenStand) => x.dbs.map(d => d.name).sort().join(',');
  if (!a.dbs.length || namen(a) !== namen(b)) return unklar(`AG-Datenbanken verschieden (${a.knoten}: ${namen(a) || 'keine'}; ${b.knoten}: ${namen(b) || 'keine'})`);
  const luecken: string[] = []; let widerspruch = false; const gruende: string[] = [`sequence_number ${a.knoten} ${a.sequenz}, ${b.knoten} ${b.sequenz}`]; const vor = new Set<string>();
  if (sa !== sb) vor.add(sa > sb ? a.knoten : b.knoten);
  for (const da of a.dbs) {
    const db = b.dbs.find(d => d.name === da.name)!;
    const [ea, eb] = [zahl(da.ende), zahl(db.ende)];
    const kaputt = [[a, da], [b, db]].filter(([, d]) => ['SUSPECT', 'EMERGENCY', 'OFFLINE', '-'].includes((d as DbStand).zustand)).map(([k, d]) => `${(k as KnotenStand).knoten} ${(d as DbStand).zustand}`);
    if (kaputt.length) { widerspruch = true; luecken.push(`${da.name}: nicht nutzbar (${kaputt.join(', ')})`); continue; }
    const ohneFork = [[a, da], [b, db]].filter(([, d]) => (d as DbStand).fork === '-').map(([k]) => (k as KnotenStand).knoten);
    if (ohneFork.length) luecken.push(`${da.name}: Log-Historie (recovery_fork_guid) nicht lesbar auf ${ohneFork.join(' und ')}`);
    else if (da.fork !== db.fork) { widerspruch = true; luecken.push(`${da.name}: verschiedene Log-Historien — beide Seiten haben eigene Buchungen`); continue; }
    if (!ea || !eb) { luecken.push(`${da.name}: Protokollende nicht lesbar`); continue; }
    gruende.push(`${da.name}: Protokollende ${a.knoten} ${da.ende}, ${b.knoten} ${db.ende}`);
    if (ea !== eb) vor.add(ea > eb ? a.knoten : b.knoten);
  }
  if (vor.size > 1) return unklar(...luecken, 'widersprüchlich: nicht in allen Merkmalen führt derselbe Knoten', ...gruende);
  // fuehrend hier = der Knoten, für den die lesbaren Werte sprechen; eine Festlegung auf den anderen wird abgelehnt
  if (luecken.length) return { urteil: 'UNEINDEUTIG', gruende: luecken, ...(widerspruch ? {} : { nurLuecken: true, ...(vor.size ? { fuehrend: [...vor][0]! } : {}) }) };
  if (!vor.size) return { urteil: 'GLEICH', gruende };
  if (prim[0] && !vor.has(prim[0].knoten)) return unklar(`${prim[0].knoten} meldet PRIMARY, der neuere Stand liegt aber auf ${[...vor][0]}`, ...gruende);
  return { urteil: 'NEUER', fuehrend: [...vor][0]!, gruende };
}
export const datenstandText = (d: Datenstand) => `DATENSTAND_${d.urteil}${d.fuehrend ? (d.urteil === 'UNEINDEUTIG' ? ` (lesbare Werte sprechen für ${d.fuehrend})` : ` ${d.fuehrend}`) : ''} — ${d.gruende.join('; ')}`;

// ── os_aktualisieren ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function osAktualisierenSkript(): string {
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.osAktualisieren, {}),
    'im_standby',
    'a=$(dpkg --audit 2>&1); [ -z "$a" ] || abbruch "Paketverwaltung nicht sauber: $(kurz "$a")$NG"',
    '[ "$(platz_frei "$BOOT_VERZ")" -ge 300 ] && [ "$(platz_frei /)" -ge 3072 ] || abbruch "zu wenig Platz (/boot $(platz_frei "$BOOT_VERZ") MB, / $(platz_frei /) MB)$NG"',
    'ALFRED_TMP=$(mktemp -d /run/alfred-ha.XXXXXX)',
    'schutz_halten',
    'apt_holen',
    'V0=$(geschuetzte_versionen)',
    'simuliere upgrade --with-new-pkgs; N=$ANZAHL',
    'if [ "$N" -gt 0 ]; then',
    '  installiere upgrade --with-new-pkgs || abbruch "apt-get upgrade: $(kurz "$(cat "$ALFRED_TMP/apt.log")") — möglicherweise teilweise aktualisiert; NICHT neu starten"',
    "  NG=''",
    'fi',
    'module_sicherstellen',
    '[ "$(geschuetzte_versionen)" = "$V0" ] || abbruch "SQL- oder Cluster-Pakete haben sich geändert — NICHT neu starten"',
    'a=$(dpkg --audit 2>&1); [ -z "$a" ] || abbruch "Paketverwaltung nach dem Update nicht sauber: $(kurz "$a")"',
    '[ "$(dienst mssql-server)" = active ] || abbruch "mssql-server ist nach dem Update nicht aktiv"',
    'im_standby',
    "OFFEN=$(LC_ALL=C apt-mark showhold 2>/dev/null | sort | tr '\\n' ' ')",
    'NN=false; if [ -e "$NEUSTART_DATEI" ] || [ "$K_BOOT" != "$K_LAUF" ]; then NN=true; fi',
    'Z=schon; if [ "$N" -gt 0 ] || [ -n "$NEU_PAKETE" ]; then Z=geaendert; fi',
    'ergebnis "{\\"zustand\\":\\"$Z\\",\\"knoten\\":\\"$K\\",\\"anzahl\\":$N,\\"laufend\\":\\"$K_LAUF\\",\\"naechster\\":\\"$K_BOOT\\",\\"neustartNoetig\\":$NN,\\"gehalten\\":\\"${OFFEN% }\\"}"',
  ].join('\n');
}

// ── knoten_neustart (Auslöser; das Warten übernimmt der Skill) ───────────────────────────────────────────────────────────────
export function knotenNeustartSkript(): string {
  return [
    ...kopfZeilen(LINUX_HA_BAUSTEINE.knotenNeustart, {}),
    'im_standby',
    'K_BOOT=$(boot_kernel) || abbruch "nächster Boot-Kernel nicht eindeutig$NG"',
    'modul_da "$K_BOOT" || abbruch "i6300esb fehlt für den nächsten Boot-Kernel $K_BOOT — zuerst linux_ha watchdog_modul$NG"',
    '[ -s "$BOOT_VERZ/initrd.img-$K_BOOT" ] || abbruch "initrd für $K_BOOT fehlt$NG"',
    '[ -s "$SBD_DROPIN" ] && [ -s "$WARTE_DATEI" ] || abbruch "Warteskript vor sbd fehlt — zuerst linux_ha ha_vorbereiten$NG"',
    'for d in corosync sbd pacemaker mssql-server; do systemctl is-enabled --quiet "$d" || abbruch "$d ist nicht für den Systemstart aktiviert$NG"; done',
    'a=$(dpkg --audit 2>&1); [ -z "$a" ] || abbruch "Paketverwaltung nicht sauber: $(kurz "$a")$NG"',
    'B=$(cat "$BOOT_ID")',
    'if [ ! -e "$NEUSTART_DATEI" ] && [ "$K_BOOT" = "$K_LAUF" ]; then ergebnis "{\\"zustand\\":\\"schon\\",\\"knoten\\":\\"$K\\",\\"bootId\\":\\"$B\\",\\"naechster\\":\\"$K_BOOT\\"}"; exit 0; fi',
    'systemd-run --quiet --collect --on-active=5 systemctl reboot >/dev/null 2>&1 || abbruch "Neustart nicht planbar$NG"',
    'ergebnis "{\\"zustand\\":\\"geaendert\\",\\"knoten\\":\\"$K\\",\\"bootId\\":\\"$B\\",\\"naechster\\":\\"$K_BOOT\\"}"',
  ].join('\n');
}
/** Was nach dem Neustart noch fehlt (leer = fertig) */
export function neustartMaengel(s: KernelStatus, bootIdVorher: string, kernel: string): string[] {
  const c = s.cluster; const d = s.dienste;
  return [
    s.bootId === bootIdVorher && 'noch nicht neu gestartet', s.laufend !== kernel && `Kernel ${s.laufend}, erwartet ${kernel}`, !s.geraet && 'Watchdog-Gerät fehlt',
    ...(['corosync', 'sbd', 'pacemaker', 'sql'] as const).map(n => d[n] !== 'active' && `${n} ${d[n]}`),
    !c ? 'Cluster nicht lesbar' : (!c.quorum || c.online !== c.gesamt) && `Cluster ${c.online}/${c.gesamt} online, Quorum ${c.quorum ? 'ja' : 'nein'}`,
    c && !c.standby && 'nicht mehr im Standby', neustartOffen(s) && 'Neustart weiter ausstehend',
  ].filter((x): x is string => typeof x === 'string');
}

registriereLinuxBaustein(LINUX_HA_BAUSTEINE.kernelStatus, () => kernelStatusSkript());
registriereLinuxBaustein(LINUX_HA_BAUSTEINE.watchdogModul, () => watchdogModulSkript());
registriereLinuxBaustein<{ an: boolean }>(LINUX_HA_BAUSTEINE.clusterDienste, clusterDiensteSkript);
registriereLinuxBaustein<{ knoten: string; an: boolean }>(LINUX_HA_BAUSTEINE.promotionSperre, promotionSperreSkript);
registriereLinuxBaustein(LINUX_HA_BAUSTEINE.agDatenstand, () => agDatenstandSkript());
registriereLinuxBaustein(LINUX_HA_BAUSTEINE.osAktualisieren, () => osAktualisierenSkript());
registriereLinuxBaustein(LINUX_HA_BAUSTEINE.knotenNeustart, () => knotenNeustartSkript());
