#!/bin/bash
# Aufruf (OHNE sudo): bash deploy-explizit.sh <version>
# Legt den geprüften Tarball in den Update-Eingang und bittet Alfred um das Selbstupdate.
# Das Freigabe-Skript läuft als root NUR aus dem root-eigenen Ordner $SKRIPTE, nie aus /tmp.
set -euo pipefail
V="${1:-}"
[[ "$V" =~ ^0\.19\.0-jarvis\.[0-9]+$ ]] || { echo "ungültige Version: '$V'"; exit 2; }
SKRIPTE=/root/alfred/scripts
T="madh-io-alfred-ai-$V.tgz"
ICH=$(id -un)

# Quelldateien: reguläre Dateien (kein Link), mir gehörig, nicht für andere beschreibbar
for f in "/tmp/$T" "/tmp/$T.sha256"; do
  [[ -f "$f" && ! -L "$f" ]] || { echo "fehlt oder ist kein reguläre Datei: $f"; exit 3; }
  [[ "$(stat -c %U "$f")" == "$ICH" ]] || { echo "falscher Eigentümer: $f"; exit 3; }
  [[ $(( 0$(stat -c %a "$f") & 022 )) -eq 0 ]] || { echo "für andere beschreibbar: $f"; exit 3; }
done
# Prüfsumme vor dem Verschieben (der .sha256-Wert wurde am PC beim Packen erzeugt und dort verglichen)
( cd /tmp && sha256sum -c "$T.sha256" ) || { echo "Prüfsumme stimmt nicht"; exit 3; }
# Freigabe-Skript: root-eigen, nicht für andere beschreibbar
A="$SKRIPTE/approve-sitzung.cjs"
sudo test -f "$A" -a ! -L "$A" || { echo "fehlt: $A (einmalig installieren, siehe SKILL.md)"; exit 3; }
[[ "$(sudo stat -c %U "$A")" == root && $(( 0$(sudo stat -c %a "$A") & 022 )) -eq 0 ]] || { echo "unsicher: $A"; exit 3; }

sudo mv "/tmp/$T" "/tmp/$T.sha256" /root/alfred/data/updates/
TOK=$(sudo grep -h '^ALFRED_API_TOKEN=' /root/alfred/.env | cut -d= -f2- | tr -d '"'"'"'\r')
N="${V##*.}"
TEXT="Alfred, aktualisiere dich bitte auf die Version $V im Eingang (selbstupdate aktualisieren, quelle datei, version $V)."
BODY=$(python3 -c 'import json,sys; print(json.dumps({"text":sys.argv[1],"userId":"api-user","chatId":"api-update-"+sys.argv[2]}))' "$TEXT" "$N")
curl -sk -N --max-time 120 -X POST https://127.0.0.1:3420/api/message -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d "$BODY" > /tmp/update-antwort.txt 2>&1 &
sleep 25
sudo node "$A" "$V"
wait || true   # curl endet bei langem Stream mit Zeitlimit — kein Fehler
python3 - <<'PY'
import json
for z in open("/tmp/update-antwort.txt", encoding="utf-8", errors="replace"):
    if z.startswith("data:"):
        try: j = json.loads(z[5:])
        except Exception: continue
        if j.get("type") in ("response", "error"): print(j.get("type"), str(j.get("text", j))[:500])
PY
