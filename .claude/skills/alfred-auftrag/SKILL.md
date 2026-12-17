---
name: alfred-auftrag
description: Alfred einen Auftrag oder eine Prüffrage im Infrastruktur-Faden geben, auf die Antwort warten und sie aus der Datenbank lesen; außerdem DB-Abfragen und offene Bestätigungen auf alfred1. Verwenden für alles, was Alfred auf Hosts, Proxmox, UniFi, Docker, Cloudflare usw. prüfen oder ändern soll, und für jede Abfrage der Alfred-Datenbank.
---

# Aufträge an Alfred und DB-Zugriff

Grundregeln:
- Aufträge **nur** im sichtbaren Faden `owner:faden:infra-cf82f3f2`, nie unsichtbare API-Chats.
- Was der Klassifikator mir verbietet (SSH auf Lab-VMs/Docker-Hosts, DB ändernde Befehle), läuft über Alfred.
- Ergebnisse nur mit Beleg aus DB oder Log melden. DB-Zeiten sind UTC (Wien = UTC+1).
- Geheimnisse nie ausgeben, keine env-Werte zeigen.

Skripte auf .92 in `/tmp/` (Sicherung in `scripts/`; bei Bedarf per scp zurückkopieren):
`q.sh` (psql über docker), `frage.sh` (Auftrag in den Faden), `pend.cjs` (offene Bestätigungen), `conf-ok.cjs <id>` (Bestätigung annehmen).

## DB-Abfragen
```bash
ssh -i ~/.ssh/id_ed25519 madh@192.168.1.92 'bash -s' <<'EOF'
Q() { sudo bash /tmp/q.sh -A -t -c "$1" </dev/null; }
Q "select …"
EOF
```
- **`</dev/null` ist Pflicht**: q.sh liest sonst den Rest des Heredocs als stdin, und alle folgenden Zeilen (auch frage.sh!) laufen still nicht.
- Heredoc immer quoten (`<<'EOF'`), sonst wird `$$` lokal ersetzt.
- Spalten nie raten: `information_schema.columns`. Wichtige Tabellen: `cmdb_change_requests` (status, schritte jsonb-Text, lauf, pruefung, freigabe_anfrage, scheduled_at, result), `cmdb_incidents`, `cmdb_problems`, `cmdb_assets` (attributes ist TEXT → `attributes::jsonb->>'node'`), `messages` + `conversations` (chat_id), `fernzugaenge`.

## Auftrag stellen
1. Letzte Nachricht im Faden muss von `assistant` sein:
   `Q "select m.role, m.created_at from messages m join conversations c on c.id=m.conversation_id where c.chat_id='owner:faden:infra-cf82f3f2' order by m.created_at desc limit 1"`
2. UTC-Zeit merken und senden — **ohne sudo**:
```bash
ssh … 'date -u +%FT%T; timeout 30 bash /tmp/frage.sh owner:faden:infra-cf82f3f2 "<Text>" </dev/null; echo rc=$?'
```
   `rc=124` ist normal (Antwort kommt asynchron). Mit sudo scheitert das Schreiben der Antwortdatei und die Anfrage geht nicht raus.
3. Formulierung: Zweck klar („Nur lesen, nichts ändern:“ oder „Owner-Auftrag:“), Belege verlangen, bei Changes „zur Freigabe stellen, NICHT selbst freigeben“.

## Antwort abwarten (Hintergrund-Job)
```bash
ssh … 'bash -s' <<'EOF'
Q() { sudo bash /tmp/q.sh -A -t -c "$1" </dev/null; }
for i in $(seq 1 80); do
  n=$(Q "select count(*) from messages m join conversations c on c.id=m.conversation_id where c.chat_id='owner:faden:infra-cf82f3f2' and m.role='assistant' and m.created_at > '<UTC-Zeit vom Senden>'")
  [ "$n" -ge 1 ] && break; sleep 15
done
Q "select m.content from messages m join conversations c on c.id=m.conversation_id where c.chat_id='owner:faden:infra-cf82f3f2' and m.role='assistant' and m.created_at > '<UTC-Zeit>' order by m.created_at"
EOF
```
Mit `run_in_background: true` starten und auf die Benachrichtigung warten, nicht pollen.

## Bestätigungen
- Offene ansehen: `ssh … 'sudo node /tmp/pend.cjs'`.
- Annehmen: `sudo node /tmp/conf-ok.cjs <id>`. Nur mit ausdrücklichem OK des Owners für genau diese Sache — nie auf Verdacht, nie stellvertretend. Owner-Schritte eines Changes nur bestätigen, wenn der Owner es ausdrücklich sagt.
- Blockt der Klassifikator das Annehmen, den Owner in Telegram bestätigen lassen.
