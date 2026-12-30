/**
 * v2060 — Realfall 30.12.2026 (git-server): der Schlüssel der GitLab-Paketquelle war seit 27.02.2026 abgelaufen. apt meldet das nur beim
 * Auffrischen und arbeitet mit dem alten Index weiter — neue Versionen (auch Sicherheitsupdates) blieben zehn Monate unsichtbar, und
 * „0 Updates ausstehend“ sah gesund aus. Der tägliche Lauf liest deshalb die Schlüssel der AKTIVEN Quellen (signed-by) samt Ablaufdatum.
 */

/** Einzeilig, nur lesend: läuft im Lese-Käfig (privates /tmp). Abgeschaltete .sources-Abschnitte (Enabled: no) zählen nicht. */
export const APT_SCHLUESSEL_BEFEHL = [
  'command -v gpg >/dev/null 2>&1 || { echo KEIN_GPG; exit 0; }',
  'd=$(mktemp -d) || exit 1',
  `for f in $( { cat /etc/apt/sources.list /etc/apt/sources.list.d/*.list 2>/dev/null; awk 'BEGIN{RS=""} !/(^|\\n)Enabled:[ \\t]*(no|false)/{print}' /etc/apt/sources.list.d/*.sources 2>/dev/null; } | grep -v '^[[:space:]]*#' | grep -ioE 'signed-by[=:][[:space:]]*/[^],[:space:]]+' | grep -oE '/.*' | sort -u)`,
  'do echo "DATEI $f"',
  `gpg --batch --homedir "$d" --with-colons --show-keys "$f" 2>/dev/null | grep '^pub:'`,
  'done',
  'echo ENDE',
].join('; ');

const TAG_MS = 86_400_000;
export const VORWARNUNG_TAGE = 30;

/** Hinweise zu abgelaufenen oder bald ablaufenden Schlüsseln. Eine Datei gilt als gültig, solange EIN Schlüssel darin gültig ist. */
export function aptSchluesselHinweise(ausgabe: string, jetzt: Date): string[] {
  const zeilen = ausgabe.split(/\r?\n/);
  if (zeilen.includes('KEIN_GPG')) return ['Ablauf der Paketquellen-Schlüssel nicht prüfbar (gpg fehlt)'];
  if (!zeilen.includes('ENDE')) return ['Ablauf der Paketquellen-Schlüssel nicht prüfbar (Ausgabe unvollständig)'];
  const dateien = new Map<string, number[]>(); let akt: number[] | undefined;
  for (const z of zeilen) {
    const d = /^DATEI (\/[\w./+@-]{1,200})$/.exec(z);
    if (d) { akt = []; dateien.set(d[1]!, akt); continue; }
    if (z.startsWith('DATEI ')) { akt = undefined; continue; }
    if (z.startsWith('pub:') && akt) { const e = z.split(':')[6] ?? ''; akt.push(/^\d{1,12}$/.test(e) ? Number(e) * 1000 : Number.POSITIVE_INFINITY); }
  }
  const h: string[] = [];
  for (const [datei, enden] of dateien) {
    if (!enden.length) continue; // kein lesbarer Schlüssel: apt meldet das selbst als Fehler, hier nichts behaupten
    const spaet = Math.max(...enden);
    if (!Number.isFinite(spaet)) continue;
    const tag = new Date(spaet).toISOString().slice(0, 10);
    if (spaet <= jetzt.getTime()) h.push(`Schlüssel der Paketquelle abgelaufen am ${tag} (${datei}) — neue Versionen aus dieser Quelle sind nicht sichtbar, auch Sicherheitsupdates`);
    else if (spaet - jetzt.getTime() <= VORWARNUNG_TAGE * TAG_MS) h.push(`Schlüssel der Paketquelle läuft am ${tag} ab (${datei}) — vorher erneuern`);
  }
  return h;
}
