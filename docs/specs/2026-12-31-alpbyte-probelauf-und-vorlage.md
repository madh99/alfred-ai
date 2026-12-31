# Alpbyte: Probelauf-Umgebung und feste Umstellungs-Vorlage

Stand: 31.12.2026 – umgesetzt, N5 ist mit der Vorlage live. Änderungen an Servern brauchen jeweils eine eigene Freigabe.

## Anlass

Die Umstellung auf N4 wurde am 31.12. dreimal zurückgerollt und einmal angehalten. Die Anwendung war jedes Mal in Ordnung, falsch waren Kontrollen im Plan:

| Lauf | Schritt | Falsche Annahme |
|---|---|---|
| e4d56449 | 8 | Inhalte der Website als fester Sollwert (`/en/` = 404) |
| d9e8f578 | 13 | feste Netzliste des Redaktions-Proxys |
| 9215d62b (Halt) | 7 | neueste Sicherung hat noch das alte Schema |
| 9215d62b | 9 | nur der Postdienst benutzt seine Volumes |

Der Plan hatte rund 800 Zeilen. Der Gesamtablauf wurde nie vor dem Live-Lauf geübt.

## Ziel

1. Jede Umstellung läuft samt Rückweg einmal vollständig an einer getrennten Kopie, bevor die Freigabefrage gestellt wird.
2. Der Ablauf liegt als geprüftes Skript im Alpbyte-Repo. Ein Change tauscht nur Version und Prüfsumme.

## Teil 1: Probelauf-Umgebung

**Ort: eigene kleine Test-VM aus der Vorlage Ubuntu 24.04.** Geprüfte Alternativen:

- Ubuntu-VM 192.168.1.178: Docker läuft dort als Snap. Container mit `no-new-privileges` und `init` starten damit nicht, der Schutz der echten Umgebung wäre nicht prüfbar.
- 192.168.1.96: rund 40 Container anderer Projekte, 79 % Platte belegt. Kein sauberer Ort für Rückweg-Proben.
- docker-web-01 mit eigenem Projektnamen: gleiche Pfade und Namen wären nicht möglich, die Probe würde einen anderen Ablauf testen als den echten.

**Aufbau**

- Gleiche Docker-Hauptversion, gleiche Pfade (`/srv/alpbyte/…`), gleiche Container-, Netz- und Volume-Namen wie auf docker-web-01.
- Beide Proxys (öffentlicher Ingress, Redaktion 3443) mit den echten Konfigurationen.
- Adressen über `/etc/hosts` nur in der Test-VM, eigenes Testzertifikat. Keine Verbindung zur echten Website, keine echten Zugänge, kein Microsoft-Zugang.
- Datenbank: Testinhalte statt der echten Kontaktanfragen.
- Snapshot „ausgangslage“. Vor jeder Probe zurück auf diesen Stand.

**Pflichtläufe je Version**

1. Umstellung bis zum Ende.
2. Umstellung mit absichtlichem Fehler nach jedem Schritt mit Wirkung, jeweils Rückweg und Vergleich mit der Ausgangslage.
3. Zweiter Versuch nach einem Rückweg, ohne vorheriges Aufräumen (deckt Reste früherer Läufe ab).

## Teil 2: Feste Vorlage

Ein Skript `betrieb/umstellung.sh` im Alpbyte-Repo mit festen Teilbefehlen. Der Change ruft nur noch diese auf:

| Teilbefehl | Aufgabe | Ausfall |
|---|---|---|
| `vorbereiten` | Quelle prüfen, entpacken, Abbild bauen, Containerprüfung | nein |
| `proben` | Schema-Probe an einer frischen Sicherung, Vorprobe aller Kontrollen am alten Stand | nein |
| `umstellen` | Schreibsperre, Stand erfassen, Sicherung, Wechsel | kurz |
| `abnehmen` | gleiche Kontrollen wie in `proben`, Vergleich vorher/nachher | nein |
| `freigeben` | Schreibsperre aufheben | nein |
| `rueckweg` | Rückkehr zum alten Stand, bei neuen Daten kein Restore | kurz |

Ein eigenes Aufräumen gibt es nicht: `rueckweg` entfernt alles, was erst durch die Umstellung entstand, und der nächste Anlauf geht ohne Handarbeit.

**Regeln für Kontrollen**

- Kein Inhalt, keine Adressliste und keine Netzliste als fester Wert. Immer Stand vorher erfassen und nachher vergleichen.
- Was eine Version absichtlich ändert, steht in `betrieb/erwartet.json` der jeweiligen Version. Bisher genügt dort, ob sich `compose.yaml` ändert. Schema, Dienste, Volumes und Netze liest das Skript selbst ab.
- `proben` nimmt die jüngste Sicherung mit dem Schema, das gerade läuft, nie einfach „die neueste Datei“.
- Jede Kontrolle meldet bei einem Fehler Name, erwarteten und gefundenen Wert.
- Schlüssel kommen nur als Dateipfad aus dem Tresor in den Aufruf.

## Umsetzungsstand

| Schritt | Stand |
|---|---|
| N4 live, Ablauf als Grundlage | erledigt 31.12. 18:01 (Change 76a48dac, 15 Schritte in 3 Minuten) |
| Test-VM `alpbyte-probe-01` (VM 207, pve3, 4 vCPU, 6 GB, 40 GB) mit Snapshot „ausgangslage“ | erledigt 31.12. (Change 78cced20) |
| Skripte in `betrieb/` des Alpbyte-Repos: `umstellung.sh`, `probeumgebung.sh`, `probelauf.sh` | erledigt (Commit 1caad7b) |
| Probelauf N4 → N5: sieben absichtliche Fehler, harter Abbruch, neue Anfrage während der Umstellung, zuletzt der ganze Lauf | bestanden 31.12. 18:22 (Change 6c64a391). Ein erster Anlauf scheiterte an der Probeumgebung selbst. |
| N5 mit der Vorlage live | erledigt 31.12. 18:31 (Change abe0073e, 10 Schritte in 3 Minuten, Website rund 1 Sekunde weg, Schema 8 → 9) |

Die Test-VM läuft nur für Proben, ohne Autostart, Hochverfügbarkeit und Sicherung.

## Offen

- Ob dieselbe Test-VM später auch andere Webseiten auf docker-web-01 abdeckt.
