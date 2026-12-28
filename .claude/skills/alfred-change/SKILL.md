---
name: alfred-change
description: Einen von Alfred geplanten Infrastruktur-Change (cmdb_change_requests) für den Owner aufbereiten, zur Freigabe vorlegen und den Lauf bis zum Abschluss beobachten. Verwenden, wenn ein Change geplant, freigegeben, geprüft oder verfolgt werden soll, oder wenn der Owner fragt „soll ich freigeben?“.
---

# Change aufbereiten, freigeben, beobachten

DB-Zugriff und Aufträge wie in **alfred-auftrag**.

## 1. Plan lesen
```sql
select id, status, risk_level, title, ausfall_minuten, scheduled_at, pruefung::text from cmdb_change_requests where id::text like '<kurz>%';
select s->>'nr', s->>'art', coalesce(s->>'titel', s->>'aktion') from cmdb_change_requests c, jsonb_array_elements(c.schritte::jsonb) s where c.id::text like '<kurz>%';
```
Plus die Bestätigung aus `pend.cjs` (enthält Ultra-Ergebnis, betroffene Assets, Hinweise, Plan-Fingerabdruck).

## 2. Dem Owner vorlegen — immer diese Punkte
- Was passiert, Risiko, Ausfallzeit, Zahl der Schritte mit Wirkung.
- **Owner-Schritte** (`art = owner`): was genau er tun muss. Gibt es einen Owner-Schritt „Datei kopieren“: seit v2003 kann Alfred das mit `fernzugriff datei_ablegen` aus `/root/alfred/data/uebergabe` → neu planen lassen.
- **Gegenprüfung**: „Von ultra gegengeprüft: keine Befunde“ oder „an einer früheren Fassung geprüft — diese Fassung NICHT“. Das offen sagen.
- **Owner-Regeln, die berührt sein können** und die er entscheiden muss: Firewall-Regeln (Grundsatz „Firewall bleibt auf Any“), ZFS/docker-tv/Hardware (gehören dem Owner), DCs ohne PBS/Snapshots, keine Sicherung für VM 105/106/CT 111, pbs-unas/VM 130/154 bewusst aus, VM 100/137 kein Fernzugang.
- Überschneidungen mit anderen Changes, offene Incidents auf betroffenen Assets.
- Schlussfrage in eigenem Absatz: was genau freigegeben würde (Change-ID + Ziel).

- **Prozessprüfungen vorab beweisen**: Schritte mit `pgrep -f` oder Prozesslisten vor der Freigabe nur lesend am Ziel laufen lassen. Realfälle: `pgrep -f` traf den eigenen `bash -ec`-Aufruf; `unattended-upgrade-shutdown --wait-for-signal` läuft unter Ubuntu dauernd und ist keine Paketinstallation.

## 3. Freigabe
Nur mit ausdrücklichem OK. Weg: Bestätigung per `conf-ok.cjs <id>` (siehe alfred-auftrag) oder der Owner in Telegram. Abgelaufene Freigabe-Anfrage (24 h) → Alfred neu anfragen lassen; Terminänderung verwirft die Freigabe.

## 4. Lauf beobachten
- Nach ≤ 1 min prüfen, ob er gestartet ist; wenn nicht, Log/DB lesen und Ursache melden (nicht blind warten).
- Fortschritt: `select status, lauf::text from cmdb_change_requests …` bzw. je Schritt:
  `select e->>'nr', e->>'ok', left(coalesce(e->>'ausgabe',''),160) from cmdb_change_requests c, jsonb_array_elements(c.lauf::jsonb->'ergebnisse') e where c.id::text like '<kurz>%';`
- **Halt erkennen**: Ein angehaltener Change behält `status = in_progress`. Maßgeblich ist `lauf::jsonb->>'phase' = 'angehalten'` (Grund in `lauf::jsonb->>'grund'`); jeder Beobachter muss die Phase prüfen.
- **Jeden Halt sofort melden** (Schritt, Fehlertext, Rückweg-Zustand).
- Owner-Schritte: ab v2029 gilt ein vom Standard (600) abweichendes zeitlimitS als Frist (danach beiFehler: Rückweg oder Halt); mit 600 wartet der Change unbegrenzt. Vor v2029 galt nie eine Frist.
- Abschluss erst mit `status = completed` und eigener Nachprüfung von außen (curl, Port, Version, Hash) melden.

## 5. Nachsorge
Notfall-Snapshots, die der Change angelegt hat, nennen und nach Owner-OK von Alfred entfernen lassen. Master-Liste ergänzen.
