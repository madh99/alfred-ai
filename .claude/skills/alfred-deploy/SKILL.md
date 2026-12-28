---
name: alfred-deploy
description: Fertigen Alfred-Release (0.19.0-jarvis.<n>) per Tarball auf alfred1 (192.168.1.92) ausrollen und bis zur Bestätigung beobachten. Verwenden nach alfred-release oder wenn „deployen“, „ausrollen“, „live bringen“ gesagt wird.
---

# Alfred Deploy auf alfred1 (.92)

SSH: `ssh -i ~/.ssh/id_ed25519 madh@192.168.1.92`. Hilfsskripte liegen auf .92 in `/tmp/`; fehlen sie (Neustart leert /tmp), aus `scripts/` dieses Skills und aus `../alfred-auftrag/scripts/` per scp zurückkopieren.

**Ausnahme Freigabe-Skript (läuft als root):** `approve-sitzung.cjs` NIE aus /tmp starten. Es liegt root-eigen in `/root/alfred/scripts/` (Modus 0644); `deploy-explizit.sh` bricht ab, wenn es fehlt oder unsicher ist. Einmalig bzw. nach Änderung installieren:
```bash
scp -q -i ~/.ssh/id_ed25519 .claude/skills/alfred-deploy/scripts/approve-sitzung.cjs madh@192.168.1.92:/tmp/approve-neu.cjs
ssh … 'sudo install -d -o root -g root -m 0755 /root/alfred/scripts && sudo install -o root -g root -m 0644 /tmp/approve-neu.cjs /root/alfred/scripts/approve-sitzung.cjs && rm -f /tmp/approve-neu.cjs'
```
Das Skript gibt nur die EINE offene Bestätigung mit `skillName=selbstupdate`, `action=aktualisieren`, `quelle=datei` und exakt dieser Version frei; bei 0 oder mehreren Treffern nichts (fail-closed).

## 1. Voraussetzungen — alle müssen stimmen, sonst NICHT deployen
```bash
ssh … 'bash -s' <<'EOF'
Q() { sudo bash /tmp/q.sh -A -t -c "$1" </dev/null; }
TZ=Europe/Vienna date +%H:%M
Q "select id, status from cmdb_change_requests where status in ('in_progress','approved')"   # in_progress muss leer sein, approved siehe unten
Q "select m.role from messages m join conversations c on c.id=m.conversation_id where c.chat_id='owner:faden:infra-cf82f3f2' order by m.created_at desc limit 1"   # muss assistant sein
df -h / | tail -1
EOF
```
- **Pass-Fenster meiden** (Wiener Zeit): Minute :57–:02 und :27–:32.
- Ein laufender Change (`in_progress`, auch angehalten) blockt immer: Der Deploy bräche ihn hart ab.
- Ein freigegebener (`approved`) Change blockt ebenfalls, außer der Owner stimmt dem Deploy ausdrücklich zu. Auch dann nie kurz vor oder nach seinem Starttermin (`scheduled_at` ist UTC).
- Läuft ein Claude-Code-Projekt auf einem Gerät: auf eine Pause warten oder den Owner fragen. Mit OK nur einspielen, wenn gerade kein vom Server gesteuerter Schritt läuft (Abnahme, Upload, Verarbeitung bei Apple). Die Claude-Sitzung selbst übersteht den Neustart, der Satellit aktualisiert sich nach dem Lauf.

## 2. Hochladen und prüfen
```bash
cd /f/sources/alfred/packages/cli
scp -q -i ~/.ssh/id_ed25519 madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz.sha256 madh@192.168.1.92:/tmp/
ssh … 'cd /tmp && sed -i "s/ \*/  /" madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz.sha256 && sha256sum -c madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz.sha256'
```

## 3. Auslösen — OHNE sudo
```bash
ssh … 'bash /tmp/deploy-explizit.sh 0.19.0-jarvis.<n> 2>&1 | tail -6'
```
- **Nie `sudo bash deploy-explizit.sh`**: Die Antwortdatei in /tmp gehört madh → „Permission denied“, die Anfrage geht nicht raus, aber der Tarball ist schon in den Eingang verschoben (Realfall 15.12.). Dann: `sudo mv /root/alfred/data/updates/<tgz>{,.sha256} /tmp/` und ohne sudo neu starten.
- Erwartet: `approve 200 {"success":true}` — die Update-Bestätigung gebe ich selbst (Owner-Regel), nur ohne laufenden Change.

## 4. Beobachten (im Hintergrund, kein Vordergrund-sleep)
```bash
ssh … 'for i in $(seq 1 40); do sudo grep -q "\"version\":\"0.19.0-jarvis.<n>\".*Alfred is ready" /root/alfred/data/logs/alfred.$(TZ=Europe/Vienna date +%F).1.log && break; sleep 15; done
       sudo grep -h "\"version\":\"0.19.0-jarvis.<n>\".*Alfred is ready" /root/alfred/data/logs/alfred.$(TZ=Europe/Vienna date +%F).1.log | cut -c1-160
       for i in $(seq 1 30); do sudo grep -q "\"bestaetigt\": true" /root/.alfred/cli/aktuell.json && break; sleep 20; done; sudo cat /root/.alfred/cli/aktuell.json'
```
- Der Name der Logdatei folgt dem Wiener Datum, nicht UTC.
- Immer auf `"version":"0.19.0-jarvis.<n>"` greppen, nie nur auf `<n>` (stand schon im Zeitstempel einer alten Zeile).
- **Fertig melden erst bei `"bestaetigt": true`** in `/root/.alfred/cli/aktuell.json` mit der neuen Version.

## 5. Nach dem Deploy
- Live-Verhalten der Änderung selbst prüfen (Log/DB) und mit Beleg berichten.
- Fehler-Log-Check: `sudo grep -c '"level":50' /root/alfred/data/logs/alfred.<datum>.1.log` vorher/nachher vergleichen.
