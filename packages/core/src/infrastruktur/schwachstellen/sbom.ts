/**
 * v2040 — Stückliste (SBOM) direkt am Host, bewertet zentral auf dem Alfred-Server (Owner-Entscheidung 4: Trivy „für Images und als
 * Dateisystem-Scan der Hosts“). Zwei Fälle, die der Image-Scan aus der Registry nicht erreicht:
 *   image: selbst gebaute Images (nie in einer öffentlichen Registry — ein gleichnamiges fremdes Image dort wäre das falsche);
 *   host:  Software außerhalb der Paketverwaltung unter /opt, /usr/local, /srv.
 * Am Host läuft nur das Auflisten: Trivy-Programm (aus dem fest gepinnten Image, SHA-256 am Ziel geprüft) in einem Wegwerf-Ordner,
 * mit niedrigster Priorität, ohne Schwachstellen-Datenbank, danach alles entfernt. Die Bewertung läuft täglich über die gespeicherte
 * Stückliste mit aktueller Datenbank.
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { TRIVY_IMAGE } from './trivy.js';

/** /usr/local/bin/trivy aus TRIVY_IMAGE (linux/amd64) */
export const TRIVY_BIN_SHA256 = '6a972c69606c7b3ea4c6bdcc6fc9332ea9ad38381624310c1e85cc77345909f3';
export const SOFTWARE_ORDNER = ['/opt', '/usr/local', '/srv'] as const;
/** Host-Stücklisten werden wöchentlich erneuert; Images nur, wenn sich die Image-ID ändert */
export const HOST_SBOM_ALTER_MS = 7 * 86_400_000;

const ARBEIT = /^\/var\/tmp\/alfred-trivy-[0-9a-f]{16}$/;
const CONTAINER = /^[a-zA-Z0-9][\w.-]{0,127}$/;
export type SbomAuftrag = { art: 'image'; container: string } | { art: 'host' };
export interface Stueckliste { ziel: string; json: string }
export interface SbomErgebnis { listen: Stueckliste[]; hinweise: string[] }

const pruefeOrdner = (d: string): string => { if (!ARBEIT.test(d)) throw new Error('ungültiger Arbeitsordner'); return d; };

/** Programm als Standardeingabe in den Wegwerf-Ordner (scheitert, wenn es ihn schon gibt) */
export const sbomAblegeBefehl = (ordner: string): string => `umask 077; mkdir ${pruefeOrdner(ordner)} && cat > ${ordner}/trivy`;
export const sbomAufraeumBefehl = (ordner: string): string => `rm -rf -- ${pruefeOrdner(ordner)}`;

/** Festes Skript (bash über stdin); Ausgabe nur Zeilen SBOM / HINWEIS / FEHLER / ENDE */
export function sbomSkript(ordner: string, a: SbomAuftrag): string {
  const d = pruefeOrdner(ordner);
  if (a.art === 'image' && !CONTAINER.test(a.container)) throw new Error('ungültiger Containername');
  const kopf = `main() {
set -u
D=${d}
trap 'rm -rf -- "$D"' EXIT
trap 'exit 143' TERM INT HUP
ende() { echo "FEHLER $1"; exit 3; }
[ "$(uname -m)" = x86_64 ] || ende "Architektur $(uname -m) nicht unterstützt"
[ "$(sha256sum "$D/trivy" | cut -c1-64)" = ${TRIVY_BIN_SHA256} ] || ende "Prüfsumme des Scan-Programms stimmt nicht"
[ "$(awk '/^MemAvailable/{print int($2/1024)}' /proc/meminfo)" -ge 700 ] || ende "zu wenig freier Arbeitsspeicher (unter 700 MB)"
chmod 700 "$D/trivy"; mkdir "$D/t" "$D/c"
export TMPDIR="$D/t" TRIVY_CACHE_DIR="$D/c"
P="nice -n 19"; command -v ionice >/dev/null 2>&1 && P="$P ionice -c3"
aus() { gzip -c "$D/aus.json" > "$D/aus.gz"; echo "SBOM $1 $(sha256sum "$D/aus.gz" | cut -c1-64) $(base64 "$D/aus.gz" | tr -d '\\n')"; }
grund() { tail -n 1 "$D/fehler" | tr -cd '[:print:]' | cut -c1-160; }
frei() { df -B1 --output=avail "$D" | tail -n 1 | tr -d ' '; }
`;
  const teil = a.art === 'image'
    ? `I=$(docker inspect --type container --format '{{.Image}}' '${a.container}' 2>/dev/null) || ende "Container nicht gefunden"
G=$(docker image inspect --format '{{.Size}}' "$I" 2>/dev/null) || ende "Image nicht lesbar"
[ "$(frei)" -ge $((G * 2 + 2147483648)) ] || ende "zu wenig freier Speicherplatz für den Image-Scan"
$P "$D/trivy" image --quiet --image-src docker --skip-version-check --format cyclonedx --timeout 15m "$I" > "$D/aus.json" 2> "$D/fehler" || ende "Trivy: $(grund)"
aus image
`
    : `[ "$(frei)" -ge 1073741824 ] || ende "weniger als 1 GB frei"
for V in ${SOFTWARE_ORDNER.join(' ')}; do
  [ -d "$V" ] && [ ! -L "$V" ] && [ -n "$(ls -A "$V" 2>/dev/null)" ] || continue
  case "$(stat -f -c %T "$V")" in nfs*|cifs|smb*|fuse*|ceph) echo "HINWEIS $V liegt auf einem Netzlaufwerk — nicht geprüft"; continue;; esac
  set --; N=0
  while read -r _ M _; do case "$M" in "$V"/*) N=$((N + 1)); set -- "$@" --skip-dirs "$(printf '%b' "$M")";; esac; done < /proc/mounts
  [ "$N" -eq 0 ] || echo "HINWEIS $V: $N eingehängte Laufwerke nicht geprüft"
  if $P "$D/trivy" rootfs --quiet --skip-version-check --format cyclonedx --timeout 10m "$@" "$V" > "$D/aus.json" 2> "$D/fehler"; then aus "$V"; else ende "Trivy $V: $(grund)"; fi
done
`;
  return `${kopf}${teil}echo ENDE\n}\nmain </dev/null\n`;
}

/** Ausgabe des Skripts lesen: Prüfsumme je Stückliste, CycloneDX; ohne ENDE (abgebrochen) oder mit FEHLER wird geworfen */
export function leseSbomAusgabe(t: string): SbomErgebnis {
  const listen: Stueckliste[] = []; const hinweise: string[] = []; let ende = false;
  for (const z of t.split('\n')) {
    const f = /^FEHLER (.*)$/.exec(z); if (f) throw new Error(sauber(f[1]!));
    const h = /^HINWEIS (.*)$/.exec(z); if (h) { hinweise.push(sauber(h[1]!)); continue; }
    if (z.trim() === 'ENDE') { ende = true; continue; }
    const s = /^SBOM (\S{1,40}) ([0-9a-f]{64}) ([A-Za-z0-9+/=]+)\s*$/.exec(z); if (!s) continue;
    if (s[1] !== 'image' && !(SOFTWARE_ORDNER as readonly string[]).includes(s[1]!)) throw new Error('Stückliste mit unbekanntem Ziel');
    const gz = Buffer.from(s[3]!, 'base64');
    if (createHash('sha256').update(gz).digest('hex') !== s[2]) throw new Error('Stückliste unvollständig übertragen');
    const json = gunzipSync(gz, { maxOutputLength: 200 * 1024 * 1024 }).toString('utf8');
    if ((JSON.parse(json) as { bomFormat?: string }).bomFormat !== 'CycloneDX') throw new Error('Stückliste nicht im erwarteten Format');
    listen.push({ ziel: s[1]!, json });
  }
  if (!ende) throw new Error('Stückliste abgebrochen (keine vollständige Ausgabe)');
  return { listen, hinweise };
}
/** Text vom Host nur gekürzt und ohne Steuer-/Auszeichnungszeichen (geht in Ansicht und Bericht) */
const sauber = (t: string): string => t.replace(/[^\p{L}\p{N} .,:;/()_%+—–-]/gu, ' ').replace(/ +/g, ' ').trim().slice(0, 200);

/**
 * Kennung vom Host (Dateipfad, Paketname, Version): Dateinamen und Paketdateien kann jeder Dienst am Host schreiben, der Text geht in
 * Befund und Planungsauftrag. Nur Zeichen, die in Pfaden und Paketnamen vorkommen — ohne Leerraum, Zeilenumbruch und Auszeichnung.
 */
export const hostKennung = (t: string, max = 160): string => t.replace(/[^\p{L}\p{N}._@+:~/-]/gu, '_').replace(/_+/g, '_').slice(0, max);

/** Bewertung einer gespeicherten Stückliste auf dem Alfred-Server (`docker`, ohne Shell) */
export function trivySbomArgumente(datei: string): string[] {
  if (!/^\/[\w./-]{1,300}\.json$/.test(datei) || datei.includes('..')) throw new Error('ungültiger Pfad der Stückliste');
  return ['run', '--rm', '-v', 'alfred-trivy-cache:/root/.cache/', '-v', `${datei}:/sbom.json:ro`, TRIVY_IMAGE, 'sbom', '--quiet', '--format', 'json', '--scanners', 'vuln', '--timeout', '15m', '--skip-version-check', '/sbom.json'];
}
