/**
 * v2054 — Realfall 28.12. (a248eb51, Docker-Update authProxy): Schritt 1 verlangte per `date | grep` einen Start zwischen 00:35 und 00:39.
 * Der Motor startete um 00:42, der Change hielt an, das Wartungsfenster war verloren. Den Zeitpunkt legt `geplantAb` fest, das Fenster der
 * Wartungskalender; ein Schritt vor der ersten Änderung darf den Lauf nicht an der Uhrzeit scheitern lassen.
 *
 * Erkannt wird eine Uhrzeit, die VERGLICHEN wird, in Shell, Python, awk und PowerShell. Bloße Ausgabe (echo "$(date)") und Altersrechnungen
 * (date +%s minus Zeitstempel einer Datei) sind keine Startfenster.
 */
const UHR_SHELL = /\bdate\b(?:\s+(?:-u|--utc|--universal))*\s+["']?\+[^\n;|&)`]*%-?_?[HIklMRTXrc]|\bdate\b[^\n;|&)`]*(?:-I\s*|--iso-8601=)["']?(?:hours|minutes|seconds|ns)|\bprintf\b[^\n;|&]*%\([^)]*%-?[HIklMRTXrc][^)]*\)T/;
/** Sekunden seit 1970 zählen nur gegen einen festen Zeitpunkt (Zahl oder ausgeschriebenes Datum) */
const EPOCHE = /\bdate\b(?:\s+(?:-u|--utc|--universal))*\s+["']?\+["']?%s|\bEPOCHSECONDS\b|%\(%s\)T|\btime\.time\(\)|\bsystime\(\)/;
const FESTER_ZEITPUNKT = /\b[12]\d{9}\b|\bdate\b[^\n;|&)`]*(?:-d|--date)[= ]?\s*["']?[^"')`]*\d{1,2}:\d{2}/;
const UHR_CODE = /\bdatetime(?:\.datetime)?\.(?:now|utcnow|today)\(|\btime\.(?:strftime|localtime|gmtime)\(|(?<!\.)\bstrftime\([^)]*%[HMRT]|\bnew Date\(\)|\[datetime\]::(?:Now|UtcNow)|\bGet-Date\b/i;
const VERGLEICH_CODE = /[<>]=?|==|!=|\s-(?:ge|gt|le|lt|eq|ne|match|notmatch|like|in)\b|\bin\s*[([{r]|\bre\.\w+\(|\bassert\b|\.match\(|\.test\(|~\s*\//i;
/** Uhr in Altersrechnung: now() minus Zeitstempel (Datei, Backup) — kein Startfenster, solange keine Stunde/Minute gelesen wird */
const UHRTEIL_CODE = /\.(?:hour|minute|time\(\)|Hour|Minute|TimeOfDay|getHours\(|getMinutes\(|getUTCHours\()|strftime\([^)]*%[HMRT]|isoformat\(|-Format\s+["']?[^"'\n;|]*(?:HH|mm)|ToString\(["'][^"']*(?:HH|mm)|-UFormat\s+["']?[^"'\n;|]*%[HMRT]|\d{1,2}:\d{2}|datetime\(\s*20\d\d/;

const PRUEFER = /(?:^|[\s;&|({!])(?:(?:e|f|z)?grep|rg|awk|gawk|mawk|sed|test|\[\[?|case|expr|bc)(?=\s|$)|\(\(/;

/** Variablen, die (auch über Zwischenschritte) die Uhrzeit tragen */
function uhrVariablen(befehl: string, uhr: RegExp): Set<string> {
  const zuweisungen = [...befehl.matchAll(/(?:^|[\s;&|({])(?:(?:local|export|readonly|declare)\s+(?:-\w+\s+)*)?([A-Za-z_]\w*)=((?:"(?:\\.|[^"\\])*"|'[^']*'|\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`|[^\s;&|])*)/g)].map(m => [m[1]!, m[2]!] as const);
  const v = new Set(zuweisungen.filter(([, w]) => uhr.test(w)).map(([n]) => n));
  for (const m of befehl.matchAll(/\bprintf\s+-v\s+(\w+)([^\n;|&]*)/g)) if (uhr.test(m[0])) v.add(m[1]!);
  for (const m of befehl.matchAll(/\bread\s+(?:-\w+\s+)*([\w ]+?)\s*(?:<<<|<\s*<\()([^\n;]*)/g)) if (uhr.test(m[2]!)) for (const n of m[1]!.split(/\s+/)) v.add(n);
  for (let neu = true; neu;) {
    neu = false;
    for (const [n, w] of zuweisungen) if (!v.has(n) && [...v].some(x => new RegExp(`\\$\\{?${x}\\b`).test(w))) { v.add(n); neu = true; }
  }
  return v;
}

/**
 * Ausgeschriebenes breites Fenster ('00:30'<=n<'02:15', Wiener Zeit; Vorlagen für Betriebssystem-Updates): zulässig, wenn es mindestens
 * 60 min umfasst und der geplante Beginn darin liegt und danach mindestens 30 min bleiben.
 */
export function breitesFenster(befehl: string, geplantAb?: string): boolean {
  const m = [...befehl.matchAll(/(["'])([01]\d|2[0-3]):([0-5]\d)\1\s*<=?\s*\w+\s*<=?\s*(["'])([01]\d|2[0-3]):([0-5]\d)\4/g)];
  if (m.length !== 1 || !befehl.includes('Europe/Vienna')) return false;
  const rest = befehl.replace(m[0]![0], '');
  if ((befehl.match(new RegExp(UHR_CODE.source, 'gi')) ?? []).length !== 1 || UHR_SHELL.test(befehl) || /[<>]=?|==|!=/.test(rest)) return false;
  const von = Number(m[0]![2]) * 60 + Number(m[0]![3]), bis = Number(m[0]![5]) * 60 + Number(m[0]![6]);
  if (bis - von < 60) return false;
  if (!geplantAb) return true;
  const [h, min] = new Date(geplantAb).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number);
  const start = h! * 60 + min!;
  return start >= von && bis - start >= 30;
}

/** Wird die Uhrzeit im Befehl verglichen? Rückgabe: die auslösende Stelle (gekürzt) */
export function uhrzeitVergleich(befehl: string): string | undefined {
  const code = UHR_CODE.exec(befehl);
  if (code && UHRTEIL_CODE.test(befehl) && VERGLEICH_CODE.test(befehl)) return code[0].trim();
  const uhr = UHR_SHELL.test(befehl) ? UHR_SHELL : EPOCHE.test(befehl) && FESTER_ZEITPUNKT.test(befehl) ? EPOCHE : undefined;
  if (!uhr) return undefined;
  const stelle = uhr.exec(befehl)![0].trim().slice(0, 60);
  if (/\btime\.time\(\)|\bsystime\(\)/.test(stelle)) return VERGLEICH_CODE.test(befehl) ? stelle : undefined;
  const vars = [...uhrVariablen(befehl, uhr)];
  const traegt = (t: string) => uhr.test(t) || vars.some(x => new RegExp(`\\$\\{?#?${x}\\b`).test(t) || new RegExp(`\\(\\([^)]*\\b${x}\\b`).test(t));
  // Anweisung = bis ; && || oder Zeilenende (Pipes bleiben zusammen); eine Zuweisung selbst ist noch kein Vergleich
  for (const a of befehl.split(/;|&&|\|\||\n/)) {
    if (!traegt(a)) continue;
    const ohneZuweisung = a.replace(/^\s*(?:(?:local|export|readonly|declare)\s+)?[A-Za-z_]\w*=(?:"[^"]*"|\$\([^)]*\)|`[^`]*`|\S*)\s*$/, m => (/\|\s*(?:e?grep|awk)\b/.test(m) ? m : ''));
    if (PRUEFER.test(ohneZuweisung) && traegt(ohneZuweisung)) return stelle;
  }
  return undefined;
}
