#!/bin/bash
# Aufruf: bash frage.sh <chatId> <text>
TOK=$(sudo grep -h '^ALFRED_API_TOKEN=' /root/alfred/.env | cut -d= -f2- | tr -d '"'"'"'\r')
TEXT=$(printf '%s' "$2" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()))')
curl -sk -N --max-time 170 -X POST https://127.0.0.1:3420/api/message -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' \
  -d "{\"text\":$TEXT,\"userId\":\"api-user\",\"chatId\":\"$1\"}" > /tmp/frage-antwort.txt 2>&1
python3 - <<'PY'
import json
for z in open('/tmp/frage-antwort.txt', encoding='utf-8'):
    if z.startswith('data:'):
        try: j = json.loads(z[5:])
        except Exception: continue
        if j.get('type') == 'response': print(j.get('text', ''))
        if j.get('type') == 'error': print('FEHLER', j)
PY
