#!/bin/bash
# Aufruf: bash deploy-explizit.sh <version> — wie deploy-remote.sh, aber mit ausdrücklicher Versionsangabe für das Modell
set -e
V="$1"
T="madh-io-alfred-ai-$V.tgz"
sudo mv "/tmp/$T" "/tmp/$T.sha256" /root/alfred/data/updates/
TOK=$(sudo grep -h '^ALFRED_API_TOKEN=' /root/alfred/.env | cut -d= -f2- | tr -d '"'"'"'\r')
N="${V##*.}"
TEXT="Alfred, aktualisiere dich bitte auf die Version $V im Eingang (selbstupdate aktualisieren, quelle datei, version $V). Die Timeouts von heute kamen vom Durchsuchen hunderter alter Tarballs im Eingang; das ist seit v1666 behoben, der Aufruf ist schnell."
BODY=$(python3 -c 'import json,sys; print(json.dumps({"text":sys.argv[1],"userId":"api-user","chatId":"api-update-"+sys.argv[2]}))' "$TEXT" "$N")
curl -sk -N --max-time 120 -X POST https://127.0.0.1:3420/api/message -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d "$BODY" > /tmp/update-antwort.txt 2>&1 &
sleep 25
sudo node /tmp/approve-sitzung.cjs "$V"
wait
python3 - <<'PY'
import json
for z in open("/tmp/update-antwort.txt", encoding="utf-8", errors="replace"):
    if z.startswith("data:"):
        try: j = json.loads(z[5:])
        except Exception: continue
        if j.get("type") in ("response", "error"): print(j.get("type"), str(j.get("text", j))[:500])
PY
