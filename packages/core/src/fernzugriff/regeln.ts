import { createHash } from 'node:crypto';

/**
 * v1539 (Owner 21.10. „ssh über cmdb plus skill fernzugriff, benutzer alfred mit sudo-rechten, er soll auch etwas machen können“).
 * Feste Regeln ohne Modell: welcher Befehl ist reines Lesen (läuft ohne Rückfrage), welcher ist nie erlaubt, alles andere braucht
 * die Bestätigung des Owners. Dazu der Host-Schlüssel: beim ersten Kontakt gelesen, vom Owner bestätigt, danach fest (Pinning).
 */

export type Befehlsklasse = 'lesen' | 'bestaetigen' | 'nie';

/** Zeichen, mit denen ein Befehl mehr als ein Befehl wird (Verkettung, Umleitung, Ersetzung) — dann nie „lesen“. */
const STEUERZEICHEN = /[;&|`<>\\\n\r]|\$[({A-Za-z_]/;

/** Lesende Befehle (ganzer Befehl, nach Normalisierung). Bewusst ohne cat/less beliebiger Dateien (Geheimnisse in /etc/pve). */
const LESE_BEFEHLE: RegExp[] = [
  /^zpool (status|list|iostat|get|history|events)( [-\w.@:/]+)*$/, // v1542 events
  /^zpool status$/,
  /^zfs (list|get)( [-\w.@:/,=]+)*$/,
  /^pvecm (status|nodes)$/,
  /^pvesm status( [-\w]+)*$/,
  /^pveversion( -v| --verbose)?$/,
  /^pvesh get \/[\w/.-]+( --output-format (json|text|yaml))?$/,
  /^ha-manager status$/,
  /^(qm|pct) list$/,
  /^(qm|pct) (status|config|pending) \d{1,9}$/,
  /^pveceph status$/,
  /^ceph (status|health( detail)?|df|osd (tree|df))$/,
  /^df( -[hHTi]+)*( [\w/.-]+)*$/,
  /^free( -[hmgb])*$/,
  /^(uptime|hostname|whoami|id|date|nproc)$/,
  /^uname( -[a-z]+)*$/,
  // v1542 (Owner 22.10. „F1–F4“) — Diagnose wie im Realfall 21.10. (NVMe in zfs-nvme002): Spalten, Geräte nach ID, Speicherinhalt
  /^lsblk( -[a-zA-Z]+| (-o|--output) [A-Za-z,:-]+)*( \/dev\/[\w/.:-]+)?$/,
  /^smartctl( -[aHiAxj]+| --(all|health|info|xall|json))+ \/dev\/([a-z0-9]+|disk\/by-(id|path|uuid)\/[\w.:-]+)$/,
  /^smartctl --scan(-open)?$/,
  /^nvme (list|(smart-log|error-log|id-ctrl) \/dev\/nvme\d+(n\d+)?)$/,
  /^ls( -[lahdR1]+)* \/dev\/disk(\/by-(id|uuid|path|label|partuuid))?\/?[\w.:*-]*$/,
  /^lspci( -[vnkt]+)*$/,
  /^pvesm list [\w.-]+( --content (backup|images|iso|vztmpl|rootdir|snippets|import)| --vmid \d{1,9})*$/,
  /^(qm|pct) listsnapshot \d{1,9}$/,
  // v1545 (Owner 22.10. „docker-lesebefehle aufnehmen“) — Docker-Host (z. B. Home Assistant neben anderen Containern). Volles
  // `docker inspect` und `docker compose config` zeigen Umgebungsvariablen (oft Passwörter) → nur mit Bestätigung; gezielt mit --format ja.
  // v1602 (Realfall 23.10., Erhebung Pilot Teil 2: 30 Docker-Abfragen fielen in den Käfig, der keinen Docker-Socket hat) — Filter,
  // Compose-Labels (nur com.docker.compose.*; andere Labels können Zugangsdaten tragen, v1546) und kurze Beschriftungen wie „img=“
  /^docker (ps|container ls)( -a| --all| -q| -s| --size| --no-trunc| --filter (name|status|ancestor|network|volume|label=com\.docker\.compose\.[\w.-]+)=?[\w.:/=-]*| --format (?<q>["'])(table )?((\{\{\.(ID|Image|Names|Status|State|Ports|RunningFor|CreatedAt|Size|Networks|Mounts|LocalVolumes|Label "com\.docker\.compose\.[\w.-]+")\}\})([ :,/=|-]|[A-Za-z]{1,16}=)*)+\k<q>)*$/,
  /^docker logs( --tail \d{1,5}| -n \d{1,5}| -t| --timestamps| --since (\d{1,4}[smhd]|\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?)| --until (\d{1,4}[smhd]|\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?))* [\w.-]+$/,
  /^docker stats --no-stream( --no-trunc| --format "(table )?(\{\{\.(Name|ID|Container|CPUPerc|MemUsage|MemPerc|NetIO|BlockIO|PIDs)\}\}[ :,/=|-]*)+")*( [\w.-]+)*$/,
  // v1546 (Sicherheitsprüfung) — feste Feldliste statt Sperre auf „Env“: {{json .Config}} oder {{json .}} enthielten die Umgebung trotzdem
  // v1602 — dazu Ports, Bind-Mounts, Links, Hosts-Einträge und Compose-Labels (Umzugserhebung); Env, Cmd, Entrypoint und Labels bleiben draußen
  /^docker inspect --format (?<q>["'])((\{\{((json )?\.(Name|Id|Created|RestartCount|Image|Platform|Driver|Mounts|State(\.\w+)*|NetworkSettings(\.(IPAddress|Ports|Networks|Gateway|MacAddress))?|HostConfig\.(RestartPolicy(\.\w+)?|NetworkMode|Memory|NanoCpus|PortBindings|Binds|Links|ExtraHosts|Dns|VolumesFrom)|Config\.(Image|Hostname|User|WorkingDir|ExposedPorts|Volumes))|index \.Config\.Labels "com\.docker\.compose\.[\w.-]+")\}\})([ :,/=|-]|[A-Za-z]{1,16}=)*)+\k<q> [\w.:/-]+( [\w.:/-]+)*$/,
  /^docker network inspect( [\w.-]+)+$/, // Mitglieder und Adressen eines Netzes (keine Geheimnisse)
  /^docker volume inspect --format "((\{\{(json )?\.(Name|Driver|Mountpoint|CreatedAt|Scope)\}\})([ :,/=|-]|[A-Za-z]{1,16}=)*)+"( [\w.-]+)+$/, // ohne Options (CIFS-Volumes tragen dort das Passwort)
  /^docker (images|image ls)( -a| --all| --digests| --no-trunc)*$/,
  // v1625 — Image-Identität für Umzüge (RepoDigest statt save/load, v1611); keine Config-Felder (Env kann Zugangsdaten tragen)
  // v1730 — dazu die öffentlichen OCI-Labels Version/Quelle/Revision (Anwendungs-Update-Bericht), keine anderen Labels; nur in der Form
  // {{with index .Config "Labels"}}…{{end}} — ein Image ohne Labels bricht sonst den ganzen Aufruf ab („map has no entry for key“)
  /^docker image inspect --format (?<q>["'])((\{\{(json )?\.(Id|RepoTags|RepoDigests|Created|Size|Architecture|Os)\}\}|\{\{with index \.Config "Labels"\}\}\{\{index \. "org\.opencontainers\.image\.(version|source|revision|ref\.name|base\.name)"\}\}\{\{end\}\})([ :,/=|-]|[A-Za-z]{1,16}=)*)+\k<q>( [\w.:/@-]+)+$/,
  /^docker (network|volume) ls$/,
  /^docker system df( -v)?$/,
  /^docker (version|info)$/,
  /^docker compose version( --short)?$/, // Pilot cf82f3f2: Prüfschritt nach der Docker-Installation
  // v1989 — Hilfe der Unterbefehle (welche Optionen kennt die installierte Compose-Version; Realfall 30.11. 95c09ad2: v2.5.0 ohne up --pull)
  /^docker compose (up|create|run|pull|config|down|rm|stop|start|restart|build|exec) --help$/,
  /^getent (hosts|ahosts|ahostsv4) [\w.-]+$/, // DNS-Auflösung über die Systemkonfiguration prüfen
  /^docker (top|port) [\w.-]+$/,
  /^docker compose ls( -a| --all)?$/,
  /^docker compose -p [\w-]+ (ps|top|images)( -a| --all)?$/,
  /^sensors$/,
  /^ip( -[a-z0-9]+)* (a|addr|address|r|route|link|neigh)( show)?( [\w.-]+)?$/,
  /^cat \/proc\/(mdstat|meminfo|loadavg|cpuinfo|version|pressure\/(cpu|memory|io))$/,
  /^top -b(n| -n) ?1$/,
  /^ps( aux| -ef| axu)$/,
  /^dmesg( -T| --ctime)?( -l (err|warn|crit|alert|emerg)(,(err|warn|crit|alert|emerg))*)?$/,
  // v1541 (Sicherheitsprüfung) — Zeitangaben nur im festen Format: ein freies „--since x --rotate“ lief sonst ungefragt als root
  /^journalctl( (-n \d{1,5}|-u [\w@.-]+|-p (err|warning|crit|alert|emerg|\d)|-b( -?\d)?|--(since|until) ("\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?"|\d{4}-\d{2}-\d{2}|today|yesterday|-\d{1,4}(min|h|d))|--no-pager|-k|-o (short|short-iso|cat)))+$/,
  /^systemctl (status [\w@.-]+( --no-pager)?|is-active [\w@.-]+|is-failed [\w@.-]+|--failed( --no-pager)?|list-units( --type=\w+)?( --state=\w+)?( --no-pager)?)$/,
  /^apt list --upgradable$/,
  // v1707 — Anwendungs-Update-Bericht: installierte Pakete (dpkg -l: Status, Name, Version) und verfügbare Paketnamen einer Familie (postgresql-…)
  /^dpkg -l$/,
  /^apt-cache pkgnames [a-z][a-z0-9.+-]{1,40}$/,
  /^last -n \d{1,3}$/,
  // v1549 (S1) — Netz-Diagnose außerhalb des Käfigs (der hat kein Netz): nur GET/HEAD, ping/dig mit Grenzen
  // v1551 (Sicherheitsprüfung, SSRF) — ohne Rückfrage nur an den Host selbst, ohne Query-String und ohne Weiterleitung (-L)
  // v1681 — Realfall 26.10. (Matrix J, JWT-Health): gleichwertige Langformen und -f (Fehler bei HTTP ≥ 400) — weiterhin nur localhost
  /^curl( -[sSIkvf]+| --(fail|silent|show-error|head|insecure)| -m \d{1,3}| --max-time \d{1,3}| --connect-timeout \d{1,3}| -o \/dev\/null| -w "%\{(http_code|time_total|time_connect|remote_ip)\}( %\{(http_code|time_total|time_connect|remote_ip)\})*")* https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[\w./%-]*)?$/,
  /^ping -c [1-9]( -W \d{1,2})? [\w.:-]+$/,
  // v1603 (Realfall 23.10., Change 4f2642ab: die Abschlussprobe `nc -z` lief im Käfig ohne Netz und scheiterte immer) — reiner
  // Verbindungstest: nur -z (sendet keine Daten), ein Port, kein -e/-l
  /^nc -z[vu]{0,2}( -w [1-9]\d?)? [\w.:-]+ \d{1,5}$/, // v1681 — auch UDP-Probe (-u), weiterhin ohne Daten
  /^(dig|nslookup|host)( [\w.:@+-]+){1,3}$/,
  /^ss( -[tulnpaxs]+)+$/,
  // v1714 — Realfall 29.10. (775ebaf3 Schritt 22): Prüfung der Host-Firewall lief im Käfig ohne root („you must be root“). Nur Anzeige,
  // keine Änderung (list), Regelwerke enthalten keine Geheimnisse
  /^nft( -[ans]+)* list (ruleset|tables|table (inet|ip|ip6|arp|bridge|netdev) [\w-]+|chain (inet|ip|ip6|arp|bridge|netdev) [\w-]+ [\w-]+)$/,
  // I1 Bestandsaufnahme (Spec Infrastruktur-Vorhaben) — Betriebssystem und genau die Compose-Zuordnung (nur diese zwei Labels)
  /^cat \/etc\/(os-release|hostname|debian_version|redhat-release|issue)$/,
  /^docker inspect --format '\{\{\.Name\}\},\{\{index \.Config\.Labels "com\.docker\.compose\.project"\}\},\{\{index \.Config\.Labels "com\.docker\.compose\.service"\}\}'( [\w.-]+)+$/,
];

/** Nie erlaubt, auch nicht mit Bestätigung: macht Datenträger, Pools oder das System unwiederbringlich kaputt. */
const NIE_BEFEHLE: RegExp[] = [
  /\bmkfs(\.\w+)?\b/,
  /\bwipefs\b/,
  /\bdd\b[^\n]*\bof=\/dev\//,
  /\brm\s+(-[a-zA-Z]*\s+)*(\/|\/\*|~|\/(etc|boot|usr|var|root|bin|sbin|lib)\/?)(\s|$)/,
  /\bzpool\s+(destroy|labelclear)\b/,
  /\bzfs\s+destroy\b[^\n]*-r/,
  /\bsgdisk\b[^\n]*(--zap|-Z\b)/,
  />\s*\/dev\/(sd|nvme|hd|vd)/,
  /:\(\)\s*\{/,
  /\bchmod\s+-R\s+777\s+\/(\s|$)/,
  /\bpvecm\s+delnode\b/,
];

export function normalisiereBefehl(befehl: string): string {
  // Realfall 22.10. (pgAdmin-Umzug, Schritt 5): Leerzeichen INNERHALB von Anführungszeichen sind Inhalt (YAML-Einrückung per printf) —
  // nur außerhalb zusammenfassen
  const b = befehl.trim().replace(/^sudo\s+(-n\s+)?/, '');
  let aus = ''; let q: string | null = null; let leer = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!;
    if (q) { aus += c; if (c === q && (q === "'" || b[i - 1] !== '\\')) q = null; continue; }
    if (c === "'" || c === '"') { q = c; aus += c; leer = false; continue; }
    if (/\s/.test(c)) { if (!leer) { aus += ' '; leer = true; } continue; }
    leer = false; aus += c;
  }
  return aus;
}

/**
 * v1609 — Realfall 23.10. (Change dea4b9cd, Schritt 2): ein freigegebenes mehrzeiliges Skript (Heredoc mit Python) kam als EINE Zeile an —
 * normalisiereBefehl fasste Zeilenumbrüche und Einrückung zusammen („sh: Syntax error: "(" unexpected“). Zum Ausführen bleibt ein
 * mehrzeiliger Befehl wörtlich (nur führendes sudo entfernt); einzeilige werden wie bisher normalisiert. Die Einordnung (befehlsklasse)
 * normalisiert weiter selbst — ein mehrzeiliger Befehl ist dort nie „lesen“.
 */
export function ausfuehrbarerBefehl(befehl: string): string {
  if (!/[\r\n]/.test(befehl.trim())) return normalisiereBefehl(befehl);
  return befehl.replace(/\r\n/g, '\n').trim().replace(/^sudo\s+(-n\s+)?/, '');
}

/** v1541 — Optionen, die etwas verändern oder fremde Dateien lesen; mit ihnen ist kein Befehl „lesen“, egal was das Muster erlaubt. */
const VERAENDERNDE_OPTIONEN = /(^| )(--vacuum[\w-]*|--rotate|--flush|--sync|--relinquish-var|--setup-keys|--file|--directory|--root|--merge|-D|-M|--output-fields|--update-catalog|--force|-f)( |=|$)/;

/** v1542 — Zeichen, die nie in einem Lese-Befehl vorkommen dürfen (Umleitung, Ersetzung, Fortsetzung, Hintergrund). */
const HARTE_ZEICHEN = /[`<>\\\n\r]|\$[({A-Za-z_]/;

/** v1542 — Filter, die hinter einer Pipe stehen dürfen: lesen nur ihre Eingabe, schreiben nichts, starten nichts. */
const FILTER: RegExp[] = [
  /^e?grep( -[a-eg-zA-Z]+)*( -e)? ("[^"]*"|'[^']*'|[\w.:/@=-]+)$/,
  /^(head|tail)( -n ?\+?\d{1,5}| -\d{1,5}| -c ?\+?\d{1,7})?$/, // v1548 (K3) — auch „ab Zeile N“ (-n +N)
  /^wc( -[lwcm]+)?$/,
  /^sort( -[nrhuV]+| -k ?[\d,]+)*$/,
  /^uniq( -[cdu]+)?$/,
  /^cut( -d ?('.'|"."|[^\s'"])| -[fc] ?[\d,-]+)+$/,
  /^sed( -[Ern]+)*( (-e )?__SED__)+$/, // v1729 — nur reine Ersetzungen (siehe maskiereLeseFormen)
];

/** v1729 — sed-Ausdruck aus reinen Ersetzungen s/…/…/ mit Flags g, I oder Zahl; kein e (führt aus), w (schreibt), p, kein anderer Befehl */
const SED_S = String.raw`s/(?:[^/\\\n]|\\.)*/(?:[^/\\\n]|\\.)*/[gI0-9]*`;
const SED_AUSDRUCK = new RegExp(`^\\s*${SED_S}(?:\\s*;\\s*${SED_S})*\\s*;?\\s*$`);

/**
 * v1729 — Realfall Element-X-Change 242f8d16 Schritt 12: `docker logs … 2>&1 | sed -E 's/…/…/g; s/…/…/g'` (Adressen schwärzen) galt
 * wegen `2>&1` und sed nicht als Lesen und lief im Käfig ohne Docker. `2>&1` legt nur die Fehlerausgabe in die Ausgabe (keine Datei);
 * sed-Ausdrücke aus reinen Ersetzungen stehen in Anführungszeichen, die Shell ersetzt darin nichts. Beides wird nur für die
 * Einordnung neutralisiert, ausgeführt wird der Befehl unverändert.
 */
function maskiereLeseFormen(b: string): string {
  return b
    .replace(/ 2>&1(?= *(\||;|&&|$))/g, '')
    .replace(/'([^']*)'|"([^"$`\\]*)"/g, (m, a?: string, d?: string) => (SED_AUSDRUCK.test(a ?? d ?? '') ? '__SED__' : m));
}

function einzelBefehl(b: string): Befehlsklasse {
  if (VERAENDERNDE_OPTIONEN.test(b)) return 'bestaetigen';
  return LESE_BEFEHLE.some(r => r.test(b)) ? 'lesen' : 'bestaetigen';
}

export function befehlsklasse(befehl: string): Befehlsklasse {
  // v1548 (K2, Realfall 22.10. 01:09) — nur für die Einordnung: `\t` (Tabulator in Docker-Formatvorlagen) wie ein Leerzeichen, und
  // '…' ohne $, Backtick und Backslash wie "…" (in einfachen Anführungszeichen ersetzt die Shell nichts). Ausgeführt wird unverändert.
  const roh = normalisiereBefehl(befehl.replace(/\\t/g, ' ').replace(/'([^'"$`\\]*)'/g, '"$1"'));
  if (!roh) return 'nie';
  if (NIE_BEFEHLE.some(r => r.test(roh))) return 'nie';
  const b = maskiereLeseFormen(roh);
  if (!STEUERZEICHEN.test(b)) return einzelBefehl(b);
  // v1542 (F2) — Ketten mit ; oder && sind „lesen“, wenn JEDER Teil liest; Pipes nur zu FILTER. Alles Übrige (||, einzelnes &,
  // Umleitung, Ersetzung) braucht die Bestätigung. Ein ; oder | in Anführungszeichen zerfällt beim Teilen und fällt damit durch.
  if (HARTE_ZEICHEN.test(b) || b.includes('||')) return 'bestaetigen';
  const ohneUnd = b.replace(/&&/g, ';');
  if (ohneUnd.includes('&')) return 'bestaetigen';
  const segmente = ohneUnd.split(';').map(s => s.trim());
  if (segmente.some(s => !s)) return segmente.filter(Boolean).length && segmente[segmente.length - 1] === '' && segmente.slice(0, -1).every(Boolean) ? pruefeSegmente(segmente.slice(0, -1)) : 'bestaetigen';
  return pruefeSegmente(segmente);
}

function pruefeSegmente(segmente: string[]): Befehlsklasse {
  for (const seg of segmente) {
    const stufen = seg.split('|').map(s => s.trim());
    if (stufen.some(s => !s)) return 'bestaetigen';
    if (einzelBefehl(normalisiereBefehl(stufen[0]!)) !== 'lesen') return 'bestaetigen';
    if (!stufen.slice(1).every(f => FILTER.some(r => r.test(f)))) return 'bestaetigen';
  }
  return 'lesen';
}

/** v1542 (F3) — lange Ausgaben kürzen, aber Anfang UND Ende behalten (Fehler und Zusammenfassungen stehen oft am Ende). */
export function kuerzeMitte(text: string, max: number): string {
  if (text.length <= max) return text;
  const kopf = Math.floor(max * 0.7), ende = Math.floor(max * 0.25);
  const a = text.slice(0, kopf), z = text.slice(text.length - ende);
  const aZeile = a.lastIndexOf('\n') > kopf * 0.8 ? a.slice(0, a.lastIndexOf('\n')) : a;
  const zZeile = z.indexOf('\n') >= 0 && z.indexOf('\n') < ende * 0.2 ? z.slice(z.indexOf('\n') + 1) : z;
  return `${aZeile}\n… (${text.length - aZeile.length - zZeile.length} Zeichen in der Mitte ausgelassen) …\n${zZeile}`;
}

/** Heredoc-Inhalte entfernen (`<<X`, `<<'X'`, `<<"X"`, `<<-X` bis zur Zeile X) — dort steht Text für andere Programme (bash, python3, cat > datei). */
export function ohneHeredocs(befehl: string): string {
  const zeilen = befehl.replace(/\r\n/g, '\n').split('\n');
  const aus: string[] = [];
  const offen: Array<{ ende: string; tabs: boolean }> = [];
  for (const z of zeilen) {
    if (offen.length) {
      const k = offen[0]!;
      if ((k.tabs ? z.replace(/^\t+/, '') : z) === k.ende) offen.shift();
      continue;
    }
    aus.push(z);
    // `<<<` ist ein Here-String (kein Heredoc) und selbst bash-Syntax — nicht als Heredoc werten
    for (const m of z.matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)) offen.push({ ende: m[3]!, tabs: m[1] === '-' });
  }
  return aus.join('\n');
}

/**
 * Realfall 28.11. (811c766d, Schritt 2: „sh: 1: set: Illegal option -o pipefail“) — als root laufen Fernzugriff-Befehle mit Steuerzeichen in
 * `sudo -n sh -c` (fernBefehl), auf Debian/Ubuntu also in dash. bash-Syntax außerhalb von Heredocs scheitert dort erst im Lauf.
 * Liefert die erste gefundene bash-Eigenheit (zum Melden beim Planen) oder undefined.
 */
export function bashEigenheit(befehl: string): string | undefined {
  const t = ohneHeredocs(ausfuehrbarerBefehl(befehl));
  const muster: Array<[RegExp, string]> = [
    [/\bpipefail\b/, 'set -o pipefail'],
    [/<<</, 'Here-String <<<'],
    // `[[ ` mit Leerzeichen — POSIX-Klassen wie '[[:space:]]' in grep/sed/awk sind erlaubt
    [/\[\[\s/, '[[ … ]]'],
    [/^\s*function\s+[A-Za-z_][\w-]*/m, 'function name'],
    [/\$\{[A-Za-z_]\w*\/\/?/, '${var/…/…}'],
    [/^\s*source\s+\S/m, 'source (in sh: .)'],
    [/(^|[\s;&|])[A-Za-z_]\w*=\(/m, 'Array-Zuweisung'],
  ];
  for (const [re, name] of muster) if (re.test(t)) return name;
  return undefined;
}

/** Befehl, wie er per ssh läuft: als root über sudo -n (kein Passwort-Prompt), komplexe Befehle in sh -c. */
export function fernBefehl(befehl: string, alsRoot: boolean): string {
  const b = ausfuehrbarerBefehl(befehl);
  if (!alsRoot) return b;
  if (!STEUERZEICHEN.test(b)) return `sudo -n ${b}`;
  return `sudo -n sh -c '${b.replace(/'/g, `'\\''`)}'`;
}

// ── Host-Schlüssel ──────────────────────────────────────────────────────────────────────────────────────────────

export interface HostSchluessel { typ: string; schluessel: string; fingerabdruck: string }

/** SHA256-Fingerabdruck wie `ssh-keygen -lf` (Base64 ohne Auffüllung). */
export function fingerabdruck(schluesselBase64: string): string {
  return 'SHA256:' + createHash('sha256').update(Buffer.from(schluesselBase64, 'base64')).digest('base64').replace(/=+$/, '');
}

/** Ausgabe von `ssh-keyscan` → Schlüssel (Kommentarzeilen und fremde Hosts ignoriert). */
export function leseKeyscan(ausgabe: string): HostSchluessel[] {
  const out: HostSchluessel[] = [];
  for (const zeile of ausgabe.split(/\r?\n/)) {
    const t = zeile.trim();
    if (!t || t.startsWith('#')) continue;
    const [, typ, schluessel] = t.split(/\s+/);
    if (!typ || !schluessel || !/^(ssh-ed25519|ecdsa-sha2-nistp\d+|ssh-rsa|sk-ssh-ed25519@openssh\.com)$/.test(typ) || !/^[A-Za-z0-9+/=]+$/.test(schluessel)) continue;
    if (!out.some(x => x.schluessel === schluessel)) out.push({ typ, schluessel, fingerabdruck: fingerabdruck(schluessel) });
  }
  return out;
}

/** Zeilen für eine eigene known_hosts-Datei (Port ≠ 22 in eckigen Klammern). */
export function knownHostsZeilen(host: string, port: number, schluessel: HostSchluessel[]): string {
  const name = port === 22 ? host : `[${host}]:${port}`;
  return schluessel.map(s => `${name} ${s.typ} ${s.schluessel}`).join('\n') + '\n';
}

/** Gültiger Host (Name oder IPv4/IPv6) — nichts, was ssh als Option lesen könnte. */
export function gueltigerHost(host: string): boolean {
  return /^(?!-)[A-Za-z0-9.-]{1,253}$/.test(host) || /^[0-9a-fA-F:]{2,39}$/.test(host);
}

export function gueltigerBenutzer(benutzer: string): boolean {
  return /^[a-z_][a-z0-9_-]{0,31}$/.test(benutzer);
}

/**
 * Anleitung für den Owner: Benutzer auf dem Host anlegen und Alfreds öffentlichen Schlüssel eintragen. Die sudo-Regel richtet
 * der Owner selbst ein (bewusst nicht von Alfred erzeugt); `pruefen` meldet danach, ob sudo ohne Passwort geht.
 */
export function einrichtungsBefehle(oeffentlicherSchluessel: string, benutzer = 'alfred'): string {
  return [
    `# als root auf dem Host ausführen`,
    `id ${benutzer} >/dev/null 2>&1 || useradd -m -s /bin/bash ${benutzer}`,
    `install -d -m 700 -o ${benutzer} -g ${benutzer} /home/${benutzer}/.ssh`,
    `echo '${oeffentlicherSchluessel.trim()}' >> /home/${benutzer}/.ssh/authorized_keys`,
    `chown ${benutzer}:${benutzer} /home/${benutzer}/.ssh/authorized_keys && chmod 600 /home/${benutzer}/.ssh/authorized_keys`,
    `# danach die sudo-Regel für ${benutzer} nach eigener Wahl in /etc/sudoers.d/ anlegen (mit visudo prüfen)`,
  ].join('\n');
}

// ── I8a/I8b — Windows (PowerShell über OpenSSH) ─────────────────────────────────────────────────────────────────

/**
 * Feste Leseliste für Windows (Spec I8b): nur Get-Befehle ohne Skriptblöcke, Variablen, Klammern oder Anführungszeichen; Pipes nur
 * zu Ausgabe-Filtern. Alles andere braucht die Bestätigung des Owners — einen Lese-Käfig gibt es unter Windows nicht (JEA folgt).
 */
const WIN_LESE: RegExp[] = [
  /^hostname$/i, /^whoami( \/(all|groups|priv))?$/i, /^Get-Date$/i,
  /^Get-ComputerInfo( -Property [\w*,]+)?$/i,
  /^Get-Service( -Name [\w*.-]+)?$/i,
  /^Get-HotFix$/i, /^Get-Volume$/i, /^Get-Disk$/i, /^Get-Partition$/i,
  /^Get-NetIPConfiguration$/i, /^Get-NetIPAddress( -AddressFamily IPv[46])?$/i, /^Get-NetAdapter$/i, /^Get-DnsClientServerAddress$/i,
  /^Get-NetFirewallProfile$/i, /^Get-NetTCPConnection -State Listen$/i,
  /^Get-WindowsFeature$/i, /^Get-WindowsCapability -Online( -Name [\w.~*]+)?$/i,
  /^Get-CimInstance (-ClassName )?Win32_(OperatingSystem|ComputerSystem|LogicalDisk|Processor|BIOS|QuickFixEngineering)$/i,
  // I8 3b-5 — Lizenzstatus (Teilschlüssel = letzte 5 Zeichen, kein Geheimnis)
  /^Get-CimInstance (-ClassName )?SoftwareLicensingProduct$/i,
  /^Get-LocalUser$/i, /^Get-LocalGroupMember( -Group)? Administrators$/i,
  /^Get-SmbShare$/i, // Get-ScheduledTask nicht: Aktionen können Befehlszeilen mit Zugangsdaten zeigen
  /^Get-Process$/i, // I8b — Prozessnamen zu offenen Ports (Bestand); ohne -IncludeUserName/Module
  /^Get-WinEvent -LogName (System|Application) -MaxEvents \d{1,4}$/i,
  // I8 3b-2a — Sicherheits-Grundlinie: SMB-Einstellungen und Defender-Zustand (nur Konfiguration, keine Inhalte)
  /^Get-SmbServerConfiguration$/i, /^Get-SmbClientConfiguration$/i, /^Get-MpComputerStatus$/i,
];
/**
 * I8 3b-2a — Grundlinien-Werte aus der Registry (RDP/NLA, TLS 1.0/1.1, Windows LAPS). Feste Pfade, nur einzelne Werte, keine Schlüssel
 * mit Geheimnissen; „?“ steht als Platzhalter für das Leerzeichen (kein Anführungszeichen nötig). Gilt nur in GENAU diesem Wortlaut als
 * lesend — Variablen, Klammern und Hashtable stecken im festen Text, nicht in einer Eingabe.
 */
export const WIN_GRUNDLINIE_REGISTRY = '[pscustomobject]@{'
  + 'RdpAus=(Get-ItemProperty -Path HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal?Server -ErrorAction SilentlyContinue).fDenyTSConnections;'
  + 'Nla=(Get-ItemProperty -Path HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Terminal?Server\\WinStations\\RDP-Tcp -ErrorAction SilentlyContinue).UserAuthentication;'
  + 'Tls10=(Get-ItemProperty -Path HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecurityProviders\\SCHANNEL\\Protocols\\TLS?1.0\\Server -ErrorAction SilentlyContinue).Enabled;'
  + 'Tls11=(Get-ItemProperty -Path HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecurityProviders\\SCHANNEL\\Protocols\\TLS?1.1\\Server -ErrorAction SilentlyContinue).Enabled;'
  + 'LapsCsp=(Get-ItemProperty -Path HKLM:\\SOFTWARE\\Microsoft\\Policies\\LAPS -ErrorAction SilentlyContinue).BackupDirectory;'
  + 'LapsGpo=(Get-ItemProperty -Path HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\LAPS -ErrorAction SilentlyContinue).BackupDirectory;'
  + 'LapsLokal=(Get-ItemProperty -Path HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\LAPS\\Config -ErrorAction SilentlyContinue).BackupDirectory'
  + '} | ConvertTo-Json -Compress';
/**
 * I8 3b-4 — Überwachung: feste Lesebefehle ohne Anführungszeichen (Wortlaut live an VM 100, 137 und 9102 geprüft, 07.11.).
 * Dienste: Start „Automatisch“, nicht laufend — ohne verzögerten Start und ohne Auslöser-Start (TriggerInfo), die stehen planmäßig still.
 * Ereignisse: System/Application, kritisch und Fehler der letzten 24 h, je Quelle gezählt (keine Meldungstexte — können Namen enthalten).
 * Zertifikate: Computerspeicher „Eigene“ — Betreff, Fingerabdruck, Ablauf (kein privater Schlüssel).
 */
export const WIN_UEBERWACHUNG_DIENSTE = 'ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Service | Where-Object StartMode -eq Auto'
  + ' | Where-Object State -ne Running | Where-Object DelayedAutoStart -ne $true'
  + ' | Where-Object { -not (Test-Path -Path (Join-Path -Path HKLM:\\SYSTEM\\CurrentControlSet\\Services -ChildPath (Join-Path -Path $_.Name -ChildPath TriggerInfo))) }'
  + ' | Select-Object Name, DisplayName, State, ExitCode)';
export const WIN_UEBERWACHUNG_EREIGNISSE = 'ConvertTo-Json -Compress -InputObject @(Get-WinEvent -FilterHashtable @{LogName=(Write-Output System Application);Level=1,2;StartTime=(Get-Date).AddHours(-24)} -ErrorAction SilentlyContinue'
  + ' | Group-Object ProviderName | Sort-Object Count -Descending | Select-Object -First 10'
  + ' | ForEach-Object { [pscustomobject]@{Quelle=$_.Name;Anzahl=$_.Count;Kritisch=@($_.Group | Where-Object Level -eq 1).Count;Id=$_.Group[0].Id;Zuletzt=$_.Group[0].TimeCreated} })';
export const WIN_UEBERWACHUNG_ZERTIFIKATE = 'ConvertTo-Json -Compress -InputObject @(Get-ChildItem -Path Cert:\\LocalMachine\\My | Select-Object Subject, Thumbprint, NotAfter)';
/**
 * I8c — Gesundheit eines Domänencontrollers: dcdiag nur Fehler (/q) und Replikationsstand (repadmin /showrepl /csv). Auf Hosts ohne
 * AD-Werkzeuge ({Dc:false}) — so ist ein Mitgliedsserver keine Erfassungslücke. Beide Programme lesen nur.
 */
export const WIN_DC_GESUNDHEIT = 'if (Get-Command -Name dcdiag -ErrorAction SilentlyContinue) { [pscustomobject]@{Dc=$true;Dcdiag=(dcdiag /q | Out-String);Repl=(repadmin /showrepl /csv | Out-String)} | ConvertTo-Json -Compress }'
  + ' else { [pscustomobject]@{Dc=$false} | ConvertTo-Json -Compress }';
/**
 * v2071 — Stand der täglichen Systemstatus-Sicherung (nur wo die Aufgabe „Alfred Systemstatus-Sicherung“ existiert). Realfall 01.01.2027: Auf
 * beiden DCs scheiterte sie wochenlang, das Ereignisprotokoll meldete einen einzelnen Fehler unter vielen.
 */
const WIN_SICHERUNG_EREIGNIS = (f: string) => `@(Get-WinEvent -FilterHashtable @{ProviderName=(Write-Output Microsoft-Windows-Backup);${f}} -MaxEvents 1 -ErrorAction SilentlyContinue | ForEach-Object { Get-Date -Date $_.TimeCreated.ToUniversalTime() -Format s })[0]`;
export const WIN_SICHERUNG = 'if (Get-ScheduledTask | Where-Object TaskName -like Alfred*Sicherung) { [pscustomobject]@{Da=$true;Erfolg=' + WIN_SICHERUNG_EREIGNIS('Id=4') + ';Fehler=' + WIN_SICHERUNG_EREIGNIS('Level=1,2')
  + '} | ConvertTo-Json -Compress } else { [pscustomobject]@{Da=$false} | ConvertTo-Json -Compress }';
const WIN_LESE_FEST = new Set([WIN_SICHERUNG, WIN_GRUNDLINIE_REGISTRY, WIN_UEBERWACHUNG_DIENSTE, WIN_UEBERWACHUNG_EREIGNISSE, WIN_UEBERWACHUNG_ZERTIFIKATE, WIN_DC_GESUNDHEIT]);
const WIN_FILTER: RegExp[] = [
  /^Select-Object( -Property)? [\w*]+( ?, ?[\w*]+)*$/i, /^Select-Object -(First|Last) \d{1,4}$/i,
  /^Format-List( [\w*]+( ?, ?[\w*]+)*)?$/i, /^Format-Table( -AutoSize)?( [\w*]+( ?, ?[\w*]+)*)?$/i,
  /^ConvertTo-Json( -Depth \d)?( -Compress)?$/i, /^Sort-Object [\w]+( -Descending)?$/i, /^Out-String -Width \d{2,4}$/i,
];
const WIN_NIE: RegExp[] = [/\b(Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition|Reset-PhysicalDisk)\b/i, /\bRemove-Item\b[^|]*\s-Recurse\b[^|]*\sC:\\?(\s|$)/i, /\bbcdedit\b/i, /\bcipher\s+\/w\b/i];

export function windowsBefehlsklasse(befehl: string): Befehlsklasse {
  const b = befehl.trim().replace(/\s+/g, ' ');
  if (!b) return 'nie';
  if (WIN_NIE.some(r => r.test(b))) return 'nie';
  if (WIN_LESE_FEST.has(b)) return 'lesen';
  if (/[;&$`{}()<>@"'\r\n\\]/.test(b)) return 'bestaetigen';
  const stufen = b.split('|').map(s => s.trim());
  if (stufen.some(s => !s)) return 'bestaetigen';
  if (!WIN_LESE.some(r => r.test(stufen[0]!))) return 'bestaetigen';
  return stufen.slice(1).every(f => WIN_FILTER.some(r => r.test(f))) ? 'lesen' : 'bestaetigen';
}

/**
 * I8b — Lese-Käfig für Windows: eingeschränkter PowerShell-Runspace (der Mechanismus hinter JEA, ohne WinRM — eine SSH-Anmeldung per
 * Schlüssel hat keine Anmeldedaten für einen Sprung auf localhost). Sprachmodus NoLanguage (keine Variablen, Skriptblöcke, Methoden),
 * nur die Cmdlets/Funktionen dieser Liste sichtbar, keine externen Programme und Skripte, kein Nachladen von Modulen. Der Befehl kommt
 * Base64-kodiert in die Hülle und kann sie nicht verlassen; die Hülle selbst geht als -EncodedCommand.
 */
export const WIN_KAEFIG_CMDLETS = [
  'Get-Service', 'Get-Process', 'Get-WinEvent', 'Get-NetIPConfiguration', 'Get-NetIPAddress', 'Get-NetAdapter', 'Get-NetRoute',
  'Get-NetTCPConnection', 'Get-NetUDPEndpoint', 'Get-NetFirewallProfile', 'Get-NetFirewallRule', 'Get-NetFirewallPortFilter',
  'Get-DnsClientServerAddress', 'Get-Volume', 'Get-Disk', 'Get-Partition', 'Get-PhysicalDisk',
  'Get-WindowsFeature', 'Get-WindowsCapability', 'Get-ComputerInfo', 'Get-LocalUser', 'Get-LocalGroup', 'Get-LocalGroupMember',
  'Get-SmbShare', 'Get-SmbShareAccess', 'Get-SmbSession', 'Get-TimeZone', 'Get-Date', 'Get-Culture',
  'Select-Object', 'Sort-Object', 'Where-Object', 'Group-Object', 'Measure-Object', 'Format-List', 'Format-Table', 'Format-Wide',
  'ConvertTo-Json', 'ConvertTo-Csv', 'Out-String', 'Out-Default',
] as const;
// Get-CimInstance bewusst nicht: Win32_Process zeigt Befehlszeilen (Zugangsdaten); die nötigen Klassen stehen auf der festen Leseliste.
// Resolve-DnsName/Get-Counter nicht: Netzverkehr zu frei wählbaren Zielen (Sicherheitsprüfung 01.11.).

/**
 * Sicherheitsprüfung 01.11. (zweite Runde) — eine Sperrliste war umgehbar (Parameter-Alias -__Server, Parameter nach „;“,
 * Positionsparameter, Platzhalter im LogName). Deshalb eine Erlaubnisliste: jedes Parameter-Token (Strich vor einem Wort, egal was
 * davor steht; auch Gedankenstriche, die PowerShell als Strich liest) muss GENAU einem dieser Namen entsprechen — Abkürzungen und
 * Aliase werden abgewiesen. Get-HotFix ist nicht im Käfig (zweites Positionsargument = -ComputerName); Get-WinEvent nur mit
 * System, Application oder Setup, ohne Platzhalter.
 */
const WIN_KAEFIG_PARAMETER = new Set([
  'name', 'displayname', 'id', 'logname', 'maxevents', 'property', 'excludeproperty', 'expandproperty', 'first', 'last', 'skip', 'unique',
  'descending', 'autosize', 'wrap', 'depth', 'compress', 'width', 'online', 'state', 'enabled', 'direction', 'action', 'addressfamily',
  'interfacealias', 'interfaceindex', 'localport', 'localaddress', 'remoteport', 'remoteaddress', 'protocol', 'status', 'starttype',
  'group', 'member', 'all', 'detailed', 'notypeinformation', 'sum', 'average', 'maximum', 'minimum', 'value', 'driveletter', 'number',
  // Vergleichsoperatoren der einfachen Where-Object-Schreibweise
  'eq', 'ne', 'gt', 'ge', 'lt', 'le', 'like', 'notlike', 'match', 'notmatch', 'contains', 'notcontains', 'in', 'notin',
  'ceq', 'cne', 'clike', 'cnotlike', 'cmatch', 'cnotmatch', 'ieq', 'ine', 'ilike', 'imatch',
]);
export function windowsKaefigGrund(befehl: string): string | undefined {
  // Dritte Runde der Sicherheitsprüfung: ein Zeilenumbruch trennt in PowerShell Anweisungen wie „;“ — ein zweites Get-WinEvent in
  // der nächsten Zeile entging der Protokoll-Prüfung. Im Käfig daher keine Zeilentrenner (auch nicht U+0085/U+2028/U+2029).
  if (/[\r\n\u0085\u2028\u2029\u000b\u000c]/.test(befehl)) return 'Zeilenumbrüche sind im Windows-Lese-Käfig nicht erlaubt — mehrere Befehle mit befehle=[…] einzeln senden';
  for (const m of befehl.matchAll(/(?<![\p{L}\p{N}_])[-\u2012\u2013\u2014\u2015]([\p{L}\p{N}_]*)/gu)) {
    const t = m[1]!.toLowerCase();
    if (!WIN_KAEFIG_PARAMETER.has(t)) return `Parameter „${m[0]}“ ist im Windows-Lese-Käfig nicht erlaubt (nur ausgeschriebene, freigegebene Parameter wie -Name, -LogName, -MaxEvents, -Property, -First)`;
  }
  if (/\bsecurity\b/i.test(befehl)) return 'das Sicherheitsprotokoll ist im Windows-Lese-Käfig gesperrt';
  for (const teil of befehl.split(/[|;\r\n]/)) {
    if (!/\bGet-WinEvent\b/i.test(teil)) continue;
    // Vierte Runde: „-LogName System , Microsoft-Windows-PowerShell/Operational“ ist eine Liste — der ganze Abschnitt muss exakt passen
    if (!/^\s*Get-WinEvent(\s+-LogName)?\s+(System|Application|Setup)(\s+-MaxEvents\s+\d{1,4})?\s*$/i.test(teil)) return 'Get-WinEvent nur genau so: Get-WinEvent -LogName System|Application|Setup [-MaxEvents N] (Ausgabe-Filter mit | dahinter)';
  }
  return undefined;
}

export function windowsKaefigBefehl(befehl: string): string {
  const b = befehl.trim();
  if (!b || b.length > 4000) throw new Error('Befehl leer oder zu lang (höchstens 4000 Zeichen)');
  const grund = windowsKaefigGrund(b);
  if (grund) throw new Error(grund);
  const innen = Buffer.from(b, 'utf-8').toString('base64');
  const huelle = [
    '$ErrorActionPreference = "Stop"',
    'function Nein($m) { [Console]::Error.WriteLine("KAEFIG: " + $m); exit 4 }',
    `$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${innen}'))`,
    `$erlaubt = @(${WIN_KAEFIG_CMDLETS.map(c => `'${c}'`).join(',')})`,
    '$iss = [Management.Automation.Runspaces.InitialSessionState]::CreateDefault2()',
    '$iss.Variables.Add((New-Object Management.Automation.Runspaces.SessionStateVariableEntry("PSModuleAutoLoadingPreference", "None", "")))',
    "$module = @('CimCmdlets','NetTCPIP','NetAdapter','NetSecurity','DnsClient','Storage','SmbShare','Microsoft.PowerShell.LocalAccounts','Microsoft.PowerShell.Diagnostics','Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Dism','ServerManager') | Where-Object { Get-Module -ListAvailable -Name $_ }",
    '$iss.ImportPSModule([string[]]$module)',
    '$rs = [Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace($iss); $rs.Open()',
    // Realfall probe-win25 (01.11.): in Windows PowerShell 5.1 sind $iss.Applications/Scripts bei CreateDefault2 nicht belegt —
    // die Listen des geöffneten Runspace leeren (leer = keine externen Programme/Skripte erlaubt)
    '$rs.SessionStateProxy.Applications.Clear(); $rs.SessionStateProxy.Scripts.Clear()',
    // Realfall probe-win25 (01.11.): Netz-/Speicher-Befehle sind CDXML-Funktionen und brauchen Skriptsprache — Module mit voller
    // Sprache laden (Funktionen behalten ihren Modus), danach den Runspace auf NoLanguage stellen (zusätzliche Sicherung; es wird
    // ohnehin kein Skripttext ausgeführt)
    '$rs.SessionStateProxy.LanguageMode = [Management.Automation.PSLanguageMode]::NoLanguage',
    '$alle = $rs.SessionStateProxy.InvokeCommand.GetCommands("*", [Management.Automation.CommandTypes]"Alias,Function,Filter,Cmdlet", $true)',
    'foreach ($c in $alle) { if ($erlaubt -notcontains $c.Name) { $c.Visibility = [Management.Automation.SessionStateEntryVisibility]::Private } }',
    // Realfall probe-win25 (01.11.): ein NoLanguage-Runspace nimmt keinen Skripttext an — der Befehl wird mit dem PowerShell-Parser
    // zerlegt und als Befehlsobjekte aufgebaut (wie JEA): genau eine Pipeline, nur erlaubte Befehle, nur feste Werte
    'function Wert($a) { $n = $a.GetType().Name; if ($n -eq "StringConstantExpressionAst" -or $n -eq "ConstantExpressionAst") { return $a.Value }; if ($n -eq "ArrayLiteralAst") { return ,@($a.Elements | ForEach-Object { Wert $_ }) }; Nein ("nur feste Werte erlaubt, nicht: " + $a.Extent.Text) }',
    '$fehler = $null; $tok = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseInput($t, [ref]$tok, [ref]$fehler)',
    'if ($fehler.Count) { Nein ("Syntaxfehler: " + $fehler[0].Message) }',
    '$st = $ast.EndBlock.Statements',
    'if ($ast.ParamBlock -or $ast.BeginBlock -or $ast.ProcessBlock -or $st.Count -ne 1 -or $st[0].GetType().Name -ne "PipelineAst") { Nein "genau eine Pipeline erlaubt" }',
    '$ps = [PowerShell]::Create(); $ps.Runspace = $rs',
    'foreach ($el in $st[0].PipelineElements) {',
    '  if ($el.GetType().Name -ne "CommandAst" -or $el.InvocationOperator -ne "Unknown" -or $el.Redirections.Count) { Nein ("nur Befehle ohne Umleitung: " + $el.Extent.Text) }',
    '  $ce = $el.CommandElements',
    '  if ($ce[0].GetType().Name -ne "StringConstantExpressionAst") { Nein "Befehlsname muss fest sein" }',
    '  $cmd = $rs.SessionStateProxy.InvokeCommand.GetCommand($ce[0].Value, [Management.Automation.CommandTypes]"Cmdlet,Function")',
    '  if (-not $cmd -or $erlaubt -notcontains $cmd.Name) { Nein ("Befehl nicht im Windows-Lese-Kaefig: " + $ce[0].Value) }',
    // Realfall probe-win25 (01.11.): AddCommand mit dem CommandInfo-Objekt scheitert bei CDXML-Funktionen („Cannot retrieve the
    // dynamic parameters“) — über den modulqualifizierten Namen (kein Alias/keine gleichnamige Funktion dazwischen)
    '  [void]$ps.AddCommand($(if ($cmd.ModuleName) { $cmd.ModuleName + "\\" + $cmd.Name } else { $cmd.Name }))',
    '  for ($i = 1; $i -lt $ce.Count; $i++) {',
    '    $e = $ce[$i]',
    '    if ($e.GetType().Name -eq "CommandParameterAst") {',
    '      $p = $cmd.Parameters[$e.ParameterName]',
    '      if (-not $p -or $p.Name -ne $e.ParameterName) { Nein ("Parameter nur ausgeschrieben: -" + $e.ParameterName) }',
    '      if ($e.Argument) { [void]$ps.AddParameter($p.Name, (Wert $e.Argument)) }',
    '      elseif ($p.SwitchParameter) { [void]$ps.AddParameter($p.Name, $true) }',
    '      else { $i++; if ($i -ge $ce.Count) { Nein ("Wert fehlt für -" + $p.Name) }; [void]$ps.AddParameter($p.Name, (Wert $ce[$i])) }',
    '    } else { [void]$ps.AddArgument((Wert $e)) }',
    '  }',
    '}',
    '[void]$ps.AddCommand("Out-String").AddParameter("Width", 250)',
    'try { $aus = $ps.Invoke() } catch { [Console]::Error.WriteLine("KAEFIG: " + $_.Exception.InnerException.Message + $_.Exception.Message); exit 3 }',
    '$aus | ForEach-Object { [Console]::Out.Write($_) }',
    'if ($ps.Streams.Error.Count) { $ps.Streams.Error | ForEach-Object { [Console]::Error.WriteLine("KAEFIG: " + $_.ToString()) }; exit 1 }',
    'exit 0',
  ].join('\n');
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(huelle, 'utf16le').toString('base64')}`;
}

