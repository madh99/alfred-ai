# Schwachstellen-Überwachung (CVE) mit Anzeige in Web und Apps

Stand 25.11.2026. Entwurf; Entscheidungen 1, 2, 4, 5, 6 vom Owner getroffen (§5), 3 offen.

**Anlass (Owner 25.11.):** Eine Mail zu Vaultwarden-CVEs blieb ohne Reaktion von Alfred. Der Owner fragt: „sollte man nicht nach aktueller Lage CVEs täglich prüfen? – und kann man das auch im Web und den Apps entsprechend mit Scores usw. Details visualisieren?“

## 1. Ausgangslage (belegt 25.11.)

- **Mails:** Alfred reagiert nur über Mail-Aufgaben mit fester Regel (Absender, Betreff). Davon gibt es genau eine (aWATTar). Sicherheitsmails sieht Alfred nicht.
- **Anwendungs-Update-Bericht** (v1707, montags 09:00):
  - Er vergleicht nur Versionen, native Pakete mit dem Kennzeichen `-security`, Container-Images gegen die Registry.
  - Seit 09.11. meldete er wöchentlich `docker-vault-01 / vaultwarden 1.30.5 → 1.37.5`. Er hatte aber keine Schwachstellen-Quelle, keinen Schweregrad und hat weder Befund noch Vorgang angelegt.
- **Folge:** Vaultwarden 1.30.5 ist von mehreren Advisories betroffen, darunter:
  - CVE-2026-43912, CVSS 8.7, behoben in 1.35.5;
  - eine Lücke beim Entziehen von Organisationsmitgliedern, CVSS 8.1, behoben in 1.37.4.
- **Vorhanden und nutzbar:**
  - Bestand je Host: Container mit Image, Tag und Digest, Version-Label; apt-Pakete.
  - Befunde, Problems und Vorgänge; Changes mit Prüfprofilen (S3).
  - Web-Seiten `befunde`, `cmdb`, `wartung`; App-Ansichten `befunde.dart`, `changes_ansicht.dart`.

## 2. Ziel

Täglich wissen, welche **laufende** Software (Container-Anwendungen, Basis-Images, native Pakete, Windows/SQL Server) von bekannten Schwachstellen betroffen ist, wie schwer und wie dringlich das ist und was dagegen getan wird. Sichtbar in Web und Apps, mit Scores und Details. Ab einem festen Schweregrad entsteht von selbst ein Vorgang mit vorgeschlagenem Change.

## 3. Bausteine

### 3.1 Umfang: die gesamte Infrastruktur (Owner 25.11.)

Geprüft wird **alles, was in der CMDB als aktiv steht**, nicht nur Vaultwarden. Jede Klasse hat eine eigene Versionsquelle und eine eigene Schwachstellen-Quelle:

| Klasse | Beispiele (Bestand 25.11.) | Version aus | Schwachstellen aus |
|---|---|---|---|
| Container-Anwendungen | 40 Container: Vaultwarden, Synapse, coturn, LiveKit, Guacamole, Open-WebUI, Dashy, NPM, WordPress … | Bestand (Image, Tag, Label) | OSV (GHSA, crates.io, PyPI, npm, Go, Maven) über die Zuordnung |
| Basis-Images der Container | Alpine/Debian-Pakete in den Images | Trivy (Etappe E) | Trivy-Datenbank |
| Linux-Server und -VMs, LXC | 28 Fernzugänge, Ubuntu/Debian, sqllnx01/02 | Bestand (apt) | OSV Debian/Ubuntu (USN/DSA) |
| Proxmox VE / PBS | pve, pve1, pve3, pve2 (PBS 4.2.8) | `pveversion`/apt über Proxmox | OSV Debian + Proxmox-Advisories (NVD CPE) |
| Datenbanken | PostgreSQL .91, MariaDB, Redis, MinIO, SQL Server Windows/Linux | Bestand bzw. `sql_server`/`linux_sql status` (Build, CU) | OSV bzw. MSRC (SQL Server) |
| Windows | DCs, SQL01/02, fs01, PKI, Admin-Clients | Build und installierte Updates (`windows_ad`/Fernzugang) | MSRC CVRF-API (je Build/KB) |
| Netzwerk | UniFi Dream Machine Pro, Switches, APs, UNAS; pfSense; MikroTik RouterOS | `unifi`/`pfsense`/`mikrotik` (Firmware/Version) | NVD (CPE-Abgleich) und Hersteller-Advisories |
| Home Assistant | Core, Add-ons, Zigbee2MQTT, Mosquitto | `homeassistant` (Version) | OSV (PyPI `homeassistant`) und GHSA |
| Alfred selbst | npm-Abhängigkeiten, Flutter-Apps | package-lock / pubspec.lock | OSV (npm, Pub) |

Was keiner Quelle zugeordnet werden kann, steht als „nicht geprüft“ mit Grund in Ansicht und Bericht. Nichts fällt still heraus.

### 3.1a Inventar → Komponenten (ohne Modell)

Jede laufende Komponente wird eine Zeile „was läuft wo in welcher Version“:

- **Container-Anwendung:** Image und Version (Tag, OCI-Label `org.opencontainers.image.version`, sonst `--version` aus einer festen Liste) → Paket in einem Ökosystem. Die Zuordnungstabelle steht im Code und ist erweiterbar, z. B.:
  - `vaultwarden/server` → crates.io `vaultwarden`;
  - `matrixdotorg/synapse` → PyPI `matrix-synapse`;
  - `guacamole/guacamole` → Maven `org.apache.guacamole`.

  Unbekannte Images stehen als „ohne Zuordnung“ in der Ansicht. Sie werden nie still übergangen.
- **Native Pakete** (Debian/Ubuntu): Name und installierte Version aus dem Bestand.
- **Windows / SQL Server:** Build und CU aus `sql_server status` bzw. `windows_ad`/Update-Stand. Das folgt als eigene Etappe.

### 3.2 Quellen (täglich)

| Quelle | wofür | Kosten |
|---|---|---|
| **OSV.dev** (API, ohne Konto) | Advisories je Paket und Version: GHSA, crates.io, PyPI, npm, Go, Maven, Debian, Ubuntu | frei |
| **CVSS** aus OSV/NVD | Schweregrad (v3.1/v4) | frei |
| **EPSS** (FIRST.org) | Wahrscheinlichkeit einer Ausnutzung in 30 Tagen | frei |
| **CISA KEV** | wird nachweislich ausgenutzt | frei |
| optional **Trivy** (Etappe C) | vollständiger Scan der Images inkl. Basis-Image-Pakete | Datenbank-Download ~täglich, Rechenzeit |

Abrufe laufen von Alfred aus mit normaler TLS-Prüfung. Gespeichert werden nur Metadaten: ID, Aliase, Scores, betroffene und behobene Versionen, Link.

### 3.3 Bewertung und Fristen

Dringlichkeit je Treffer, ohne Modell:

| Stufe | Bedingung | Frist (Vorschlag) |
|---|---|---|
| **kritisch** | KEV oder CVSS ≥ 9, oder CVSS ≥ 7 und von außen erreichbar (Proxy/Port-Forward in der CMDB) | 48 h |
| **hoch** | CVSS ≥ 7 oder EPSS ≥ 10 % | 7 Tage |
| **mittel** | CVSS ≥ 4 | 30 Tage |
| **niedrig** | Rest | im Wochenbericht |

„Von außen erreichbar“ kommt aus der CMDB: NPM-Proxy-Host oder UniFi-Port-Forward auf diesen Container. Vaultwarden ist z. B. über NPM veröffentlicht.

### 3.4 Was daraus entsteht

- Ab **hoch**: **Befund** je Komponente (nicht je CVE) mit allen offenen CVEs, höchstem Score, Frist und behobener Version.
- Daraus ein **Vorgang** mit Vorschlag: „Change: <Image> auf <behobene Version>“.
  - Für zustandslose Images über Vorlage (d), sofern die Hauptversion gleich bleibt.
  - Sonst als einzeln geplanter Change mit Sicherung, Snapshot-Rückweg und Abnahme durch das Prüfprofil (S3).
- Gelöst wird der Befund nur durch eine Belegung: Der nächste Lauf sieht die neue Version.
- **Akzeptieren** (Owner) mit Grund und Ablaufdatum ist möglich, z. B. „nur intern erreichbar, bis 31.12.“. Nach Ablauf meldet sich der Befund wieder.
- Neue **kritische** Treffer gehen sofort als Meldung an den Owner (Telegram/App-Push), nicht erst mit dem Wochenbericht.

### 3.5 Mail-Eingang für Sicherheitsmeldungen (Ergänzung)

Eine Mail-Aufgabe je Absender, den der Owner nennt, z. B. GitHub Security Advisories oder Hersteller-Newsletter. Sie löst sofort einen Lauf von 3.2 für die genannten Pakete aus und verknüpft die Mail mit dem Befund. Die Mail selbst ist kein Beleg; maßgeblich bleibt der Abgleich mit der laufenden Version.

### 3.6 Anzeige: Web und Apps

- **API:** `GET /api/schwachstellen` (Übersicht), `GET /api/schwachstellen/:komponente` (Detail), `POST …/akzeptieren`, `POST …/change-vorschlagen`.
- **Web-Seite „Sicherheit“** (neben Befunde/Wartung):
  - Kopf mit Kennzahlen: offen je Stufe, älteste überfällige Frist, Anteil der Komponenten ohne Zuordnung, letzter Lauf.
  - Tabelle je Komponente: Host, Anwendung, laufende → behobene Version, Anzahl CVEs, höchster CVSS (Farbbalken), EPSS, KEV-Marke, „von außen erreichbar“, Frist, Status (offen / Change geplant / Change läuft / behoben / akzeptiert bis …). Filter und Sortierung nach Score, Frist und Host.
  - Detail: jede CVE mit ID und Aliasen, CVSS-Vektor aufgeschlüsselt, EPSS mit Perzentil, KEV-Datum, betroffene und behobene Versionen, Kurzbeschreibung, Links (GHSA/NVD/Hersteller), verknüpfter Change und Mail, Verlauf (erkannt am, Frist, behoben am).
  - Verlauf als Diagramm: offene Treffer je Stufe über 90 Tage; mittlere Zeit bis zur Behebung.
- **Apps** (Desktop, Handy):
  - Kachel „Sicherheit“ mit Ampel und Anzahl kritisch/hoch.
  - Liste und Detail wie im Web, kompakt.
  - Push nur bei neuem **kritisch**.
  - Aktionen „Change vorschlagen“ und „akzeptieren“ laufen mit Bestätigung über den bestehenden Freigabe-Weg.

### 3.7 Speicherung

- Tabelle `sicherheit_komponenten`: Host, Asset, Art, Name, Version, Ökosystem und Paket, Zuordnung ja/nein, zuletzt gesehen.
- Tabelle `sicherheit_treffer`: Komponente, Advisory-ID, Aliase, CVSS mit Vektor, EPSS, KEV, betroffene und behobene Versionen, Stufe, Frist, Status, erkannt, behoben, akzeptiert bis mit Grund.
- Befunde und Vorgänge wie bisher, mit Verweis auf die Komponente.

### 3.8 Neues kommt von selbst dazu (Owner 25.11.)

Die Prüfung geht nicht von einer festen Liste aus, sondern vom Bestand:

- **Neuer Container auf einer bestehenden VM:** Die tägliche CMDB-Discovery (heute 08:19) erfasst ihn. Die CVE-Prüfung läuft direkt danach und nimmt ihn mit. Trivy scannt das Image auch ohne bekannte Zuordnung, einschließlich der Basis-Image-Pakete.
- **Neues natives Paket:** kommt über die apt-Liste des Bestands.
- **Software außerhalb der Paketverwaltung** (Binaries unter /opt, /usr/local): Trivy-Dateisystem-Scan des Hosts (`trivy rootfs`, nur lesend), sonst bliebe eine Lücke.
- **Neue VM oder LXC:** Proxmox-Discovery. Mit Fernzugang wird sie vollständig geprüft. Ohne Fernzugang steht sie als „nicht geprüft: kein Fernzugang“ mit Befund in der Ansicht.
- **Neuer Dienst:** Alfred schlägt ein Prüfprofil vor (Spec Standard-Changes S3 §4.4), damit ein späteres Update abgenommen werden kann.

## 4. Etappen (je Release mit Live-Beweis)

- **A:** Komponenten aus dem Bestand: Container, native Pakete aller Linux-Hosts, Proxmox/PBS, Datenbanken. Dazu OSV + CVSS + EPSS + KEV, Bewertung, täglicher Job, Befund/Vorgang ab hoch, Meldung bei kritisch, Abschnitt im Wochenbericht.
  - Beweis: Vaultwarden 1.30.5 erscheint mit den bekannten CVEs. Nach dem Update auf 1.37.5 ist der Befund gelöst.
  - Dazu: Synapse und die übrigen Images mit Zuordnung.
- **B:** API und Web-Seite „Sicherheit“ mit Detail und Verlauf; Akzeptieren mit Ablauf.
- **C:** Apps (Kachel, Liste, Detail, Push).
- **D:** Windows und SQL Server (MSRC), Netzwerkgeräte (UniFi, pfSense, MikroTik über NVD-CPE), Home Assistant, Alfred selbst (npm/Pub); Mail-Eingang für Sicherheitsmeldungen (3.5).
- **E (optional):** Trivy-Scan der Images für Basis-Image-Pakete.

## 5. Owner-Entscheidungen 25.11.2026

1. **Takt:** täglich um 06:00. Zusätzlich läuft die Prüfung direkt nach jeder CMDB-Discovery, damit Neues nicht bis zu einem Tag wartet (Empfehlung, siehe 3.8).
2. **Fristen und Stufen:** wie in 3.3 (bestätigt).
3. **Automatik:** entschieden wie empfohlen (Owner 25.11.); Reihenfolge am 26.11. bestätigt: zuerst die kritischen Komponenten, die übrigen nach Frist. Ab „hoch“ plant Alfred den Change und legt ihn zur Freigabe vor; ohne Ja läuft nichts. Wo eine Vorlage passt, plant Code ohne Modell. Einzeln geplant werden nur Anwendungen mit Daten. Je Komponente gibt es höchstens einen offenen Change, neue CVEs fließen in den bestehenden ein.
4. **Trivy:** ja, für Images und als Dateisystem-Scan der Hosts.
5. **Mail-Absender:** `no-reply@bitwarden.com` (Hersteller Bitwarden). Die Mail löst einen sofortigen Abgleich für Vaultwarden und die Bitwarden-Clients aus.
6. **Push in den Apps:** nur bei „kritisch“.

## 6. Was bewusst nicht gemacht wird

- Kein automatisches Einspielen von Updates ohne Change und Freigabe.
- Keine Bewertung durch das Modell. Scores kommen aus den Quellen, Stufen aus festen Regeln.
- Keine stille Lücke: Komponenten ohne Zuordnung oder mit nicht erreichbarer Quelle stehen sichtbar als „nicht geprüft“ in der Ansicht und im Bericht.

## 7. Umsetzungsstand

- **A1** (v1959, 25.11.2026) — Erkennung:
  - **Quellen je Anwendung:** GitHub-Repo-Advisories des Herstellers, NVD per CPE (ohne Schlüssel höchstens 5 Abfragen je 30 s) und OSV, zusammengeführt über CVE/GHSA.
    - Realfall Vaultwarden 1.30.5: OSV allein lieferte 7 Advisories, NVD 16, die Repo-Advisories 37. Ohne die Repo-Advisories fehlte u. a. GHSA-69q9 (8.1). Deshalb gibt es alle drei Quellen.
    - Freie Bereichsangaben werden über die behobene Version ausgewertet (`versionen.ts`).
  - **Trivy 0.76.2** (Digest gepinnt) läuft als Container auf dem Alfred-Server, mit Cache-Volume `alfred-trivy-cache`, und scannt je Image den laufenden Digest. Lokal gebaute bzw. per eigener Registry übertragene Images stehen als „nicht geprüft“.
  - **Linux-Hosts inkl. Proxmox:** ausstehende Sicherheitsupdates (apt, Kennzeichen `-security`), angereichert über OSV (Debian/Ubuntu).
  - **EPSS und KEV**, Stufe je Treffer nach §3.3, Fristen ab dem ersten Erkennen.
  - **Speicherung:** Tabellen `sicherheit_komponenten`/`sicherheit_treffer` (PG v166, SQLite v162). Fail-closed: Behoben ist ein Treffer nur, wenn eine seiner Quellen im Lauf erfolgreich lief. Verschwundene Komponenten werden nur auf vollständig gelesenen Hosts aufgeräumt.
  - **Befunde** (Kategorie `sicherheit`, Schlüssel `sicherheit:<host>:<name>`) ab hoch: kritisch immer, hoch nur mit behobener Version. Kein anderer Abgleich legt sie an oder löst sie.
  - **Meldung und Push** nur bei neuem „kritisch“; Tagesdokument „Schwachstellen <Datum>“ in der CMDB.
  - **Job `schwachstellen`:** täglich 06:00, zusätzlich nach jeder CMDB-Discovery. Dazu `infrastruktur schwachstellen` (Lage) und `schwachstellen_pruefen` (sofort).
- **Kalibrierung** (v1960–v1962, 25./26.11.2026, Owner „wie empfohlen“). Der erste Lauf meldete 2.001 „kritisch“, 99 % davon Basis-Pakete alter Images.
  - **Basis-Pakete (Trivy):** kritisch nur bei KEV oder bei EPSS ≥ 10 % und Erreichbarkeit von außen. Hoch gilt bei EPSS ≥ 10 % oder bei CVSS ≥ 9 mit Fix. Anwendungen behalten §3.3.
  - **Zählung** je CVE und Komponente. **Ein Sammel-Befund je Image** mit der Maßnahme „Image aktualisieren bzw. neu bauen“.
  - **Meldung** nur für neu kritische Treffer, gebündelt je Komponente. Offene Problems übernehmen den aktuellen Befundtext (v1961).
  - **Quellen:** Fällt eine Quelle aus, schließt der Lauf keinen Treffer (fail-closed).
  - **Log (v1962):** Entfernte Komponenten stehen namentlich in der Logzeile, ihre Treffer zählen unter „behoben“.
  - **Stand Lauf 26.11. 06:00:** 103 kritisch, 693 hoch, 32 Befunde.
  - **Vaultwarden-Beweis (Change 31d548a4, 26.11. 00:35):** 9.798 Treffer behoben, die Anwendungs-CVEs sind weg. Das Basis-Image zeigt weiter CVE-2011-3389 (BEAST) in libgnutls ohne Fix (EPSS 73 %), Entscheidung siehe Offen.
- **Basis ohne Fix** (v1963, Owner 26.11.): Ein kritischer Basis-Treffer ohne behobene Version und ohne KEV ist kein Handlungsbedarf (`handlungsbedarf()`): kein Befund, keine Meldung, sichtbar in Ansicht und Bericht. Beweis Lauf 26.11. 09:41: Vaultwarden 1.37.5 nicht mehr KRITISCH, es bleibt „hoch“ für libmariadb3 mit Fix.
- **A2** (v1964, Owner 26.11. „wie empfohlen“): Die Vorlage (d) passt bei keinem der 32 Images so, dass sie etwas behebt. Gründe: `latest`/`main`/`stable`, Digest statt Tag, kein Healthcheck, Datenbank. Daher:
  - **Auswahl ohne Modell** (`schwachstellen/planung.ts`): Container mit Handlungsbedarf, kritische zuerst (KEV und erreichbar, KEV, erreichbar, Anzahl). Hohe kommen erst, wenn kein kritischer Kandidat mehr offen ist.
  - **Kein zweiter Plan**, solange ein offener Change (auch ein Entwurf) dasselbe Asset betrifft. Das gilt auch, wenn ein verknüpfter Change abgelehnt wurde, gescheitert ist oder zurückgerollt wurde. Erst nach `completed` mit bleibendem Befund wird neu geplant.
  - **Planung:** Je Kandidat läuft eine Modell-Runde im sichtbaren Faden `owner:faden:infra-cf82f3f2` mit festem Auftrag: genau ein Change mit Sicherung, Rückweg und Prüfprofil, dann `freigabe_anfragen`, nichts ausführen.
    - Die Runden laufen nacheinander, je Komponente höchstens ein Versuch am Tag (`claimDailySlot`).
    - Der neue Change wird mit dem Problem verknüpft. Fehlt der Faden, wird nichts geplant.
  - **Unbeaufsichtigt** (`SkillContext.unbeaufsichtigt`, nur vom Code gesetzt):
    - Skills nur `infrastruktur` und `fernzugriff`.
    - Erlaubt sind nur `changes_planen`, `freigabe_anfragen`, `pruefprofil_vorschlagen` sowie lesende Aktionen (Fernzugriff: `liste`, `lesen`, `pruefen`, `seite`).
    - Alles andere ist gesperrt, ebenso eine neue Prüfung.
- **Härtung A2** (v1965, v1967):
  - Die Skill-Sperre gilt auch beim Ausführen eines Werkzeugs (`executeToolCall`), nicht nur in der angebotenen Liste; Grundregel: verweigern.
  - Fernzugriff zusätzlich `datenbank_inventar` lesend.
  - Quelltexte stehen nur bereinigt im Datenblock `<<<DATEN … DATEN>>>`. Fehler der Zielprüfung erscheinen nur als feste Ursache (`fehlerArt`).
  - `reasoning_slots` sind dauerhaft je Schlüssel, nicht je Tag. Der Schlüssel ist daher Komponente + Befund + Zielprüfung: Ein neuer Versuch entsteht nur, wenn sich etwas ändert. Ohne Antwort oder bei Fehler wird die Sperre freigegeben.
- **Zielprüfung** (v1966): Vor der Runde scannt der Code das Ziel-Image mit Trivy. Ziel ist derselbe Tag im aktuellen Stand oder der Tag der behobenen Anwendungsversion.
  - Der Auftrag nennt Digest sowie behobene und bleibende Treffer. Behebt das Ziel nichts, gibt es keine Runde (`ohneWirkung`).
  - Als Digest gilt nur ein RepoDigest desselben Repositorys (v1967).
- **Titelmarke** (v1968): Der Changetitel beginnt mit `A2 <Problem-ID> – `. Die Verknüpfung läuft zuerst über die Marke (genau ein Treffer), dann über Asset oder Namen.
  - Vor der Planung werden Changes mit Marke nachverknüpft.
  - Ein offener Change mit Marke verhindert einen zweiten Plan.
- **v1969:**
  - Bei festem Versions-Tag und behobener Anwendungsversion scannt die Zielprüfung zuerst den Tag dieser Version, dann denselben Tag (EMHASS v0.18.0 → v0.19.0).
  - Ein neuer Prüfprofil-Vorschlag zieht überholte oder abgelaufene Profilfragen zurück. Am 26.11. standen 15 Bestätigungen offen: 7 Change-Freigaben und 8 Profilfragen, davon 5 überholt.
  - Der Change-Motor startet im selben Durchgang keine zwei Changes auf demselben Asset. Am 26.11. starteten ffdfb929 und 347d2aea gleichzeitig auf VM 144.
- **Erste Freigabe-Serie 26.11. (18:55):**
  - Abgeschlossen: Ombi b111b3a2, pgAdmin ffdfb929, Glances 085dc9a4.
  - Zurückgerollt: nginx e51b4dcb. Die eigene Schutzprüfung schlug an (`NGINX_HOST_OPTIONS_DRIFT`).
  - Abgeschlossen um 19:25 bzw. 19:27: WordPress df90a112, MySQL 9123859a.
  - postgreDEV 347d2aea wurde abgebrochen.
    - Schritt 5 stoppte postgreDEV. Die isolierte Probe mit 15.20 auf der Datenkopie scheiterte an `PG15_TRIAL_SQL_OR_COLLATION_MISMATCH`, vermutlich weil das neue Image eine andere glibc-Collation-Version hat (nicht belegt).
    - „Rückweg ausführen“ fand nichts zurückzunehmen: Ein gescheiterter Schritt zählte nicht. Das ist in v1970 behoben.
    - Der Owner hat postgreDEV per Compose mit 15.2 auf den Originaldaten neu gestartet (19:22:45).
    - Offen: Umstellung mit REINDEX (Owner-Entscheidung). Aufräumen von `data-a2-e2624412`, `.a2-e2624412` und Snapshot `vor-pg15-a2-e2624412` auf VM 144.
- **Erste Serie 26.11. (v1967), 18 Kandidaten:**
  - 10 Changes, davon 7 mit Freigabe-Anfrage und 3 Entwürfe. Bei den Entwürfen fand die Gegenprüfung Planfehler; `change_aendern` ist unbeaufsichtigt gesperrt.
  - 6 verknüpft, 4 ohne Verknüpfung; das hat v1968 behoben.
  - Begründet abgelehnt, unter anderem Guacamole: Das eingebettete PostgreSQL 9.6 bräuchte eine Migration.
  - Ohne Wirkung: embyserver.
- **Offen:**
  - Doppeltes CMDB-Asset at-uls2024-media01p: e4c7a51e (unknown) und c615d4a6 (active).
  - D: Windows/SQL Server, Netzwerk, Home Assistant direkt, Mail-Regel Bitwarden.
  - Trivy-Dateisystem-Scan der Hosts.
- **B und C, erster Teil** (v1980 / App 1.89.0, 29.11.2026, Owner: „wann kommt die Übersicht in der App und im Web?“):
  - Auswertung ohne Modell in `schwachstellen/ansicht.ts`: Übersicht je Komponente (Zählung, Handlungsbedarf, Frist, Status über den verknüpften Change des Befund-Problems) und Detail (höchstens 500 Treffer). Basis-Paket = nur Trivy als Quelle.
  - API `GET /api/owner/sicherheit[/:id]` (Web) und `/api/geraete/sicherheit[/:id]` (App), nur Owner.
  - Web-Seite „Sicherheit“ mit Kennzahlen, Tabelle, Filter, Sortierung, Suche und Detail; App-Ansicht „Sicherheit“ mit Ampel, Liste und Detail.
  - v1981 / App 1.89.1: App-Pfad in der Sitzungs-Allowlist ergänzt (401 behoben); „Jetzt prüfen“ in Web und App.
- **B und C abgeschlossen** (v1982 / App 1.90.0, 29.11.2026, Owner: „mach mit den offenen Punkten weiter“):
  - Verlauf (offen je Stufe, bis 90 Tage) und mittlere Behebungszeit aus `erkannt`/`behoben_am`, ohne eigene Tabelle (`ansicht.ts` `verlauf`).
  - „Akzeptieren bis …“ je Komponente für alle gerade offenen Treffer, mit Datum (≤ 1 Jahr) und Grund; `akzeptiert_bis`/`akzeptiert_grund` an `sicherheit_treffer`. Wirkt über `handlungsbedarf` (bewertung.ts) auf Befunde, A2, Push und Ansicht; KEV nie akzeptierbar; der Lauf übernimmt die Annahme aus der Vorgeschichte.
  - „Change vorschlagen“ (Container): A2 für eine Komponente mit aufgehobener Tagessperre; Ergebnis als Meldung ohne Modell.
  - Bestätigung beider Aktionen = Dialog in Web/App des angemeldeten Owners (kein eigener Bestätigungs-Eintrag).
  - Lage-Kachel der App über `?kurz=1`.
  - Offen aus der Spec: Push bei neuem kritisch läuft seit A; Detail-Feld „verknüpfte Mail“ kommt mit Etappe D (Mail-Eingang). EPSS-Perzentil seit v1984 gespeichert und im Detail (Web, App 1.91.0).
- **A2 entblockt, Hosts, Lage** (v1987 / App 1.92.0, 30.11.2026). Owner: „ich sehe sie, aber es geschieht nichts damit“. Belegt: 27.–30.11. 0 Changes geplant, 33 von 40 Sicherheits-Befunden ohne Change.
  - **Reihenfolge:** Die hohen folgen nach den kritischen. Bisher kamen sie erst dran, wenn kein kritischer Kandidat mehr offen war, und alle 9 kritischen hingen fest (6 „ohne Wirkung“, 3 „schon versucht“). Dadurch wurden 459 hohe Treffer in 32 Containern nie geplant.
  - **Tagesgrenze:** höchstens 3 automatische Planungsrunden je Tag (`MAX_PLANUNGSRUNDEN_TAG`). „Change vorschlagen“ des Owners zählt nicht dazu.
  - **Hosts mit offenen Sicherheitsupdates** (Befund `updates:<zugang>`; Owner: „Proxmox-Hosts miteinbeziehen, aber nicht automatisch“):
    - Proxmox-VMs werden automatisch geplant, mit Snapshot-Rückweg.
    - Hosts ohne VM (Proxmox-Knoten, physische Server) werden nur auf Anforderung geplant („Change vorschlagen“ jetzt auch für Hosts).
    - Windows und Hosts mit Schalter „an“ bleiben bei ihren Vorlagen bzw. der Wochen-Serie S4.
  - **Stand je Komponente** (`skill_state` a2): geplant, ohne Wirkung, ohne Change (Grund aus der Antwort der Runde) oder nur auf Anforderung. Sichtbar im Detail (Web, App) und in einer täglichen Lage-Meldung ohne Modell: was nicht von selbst behoben wird, und warum.
- **Ziel-Image über die eigene Version hinaus** (v1992/v1993, 01.12.2026). Realfall coturn 4.18.0: Die Lücken liegen im Basis-Image, die Zielprüfung kannte nur denselben Tag, und 4.19.2 wurde nie geprüft.
  - **Referenz:** Per Digest festgelegte Images werden als `repo:tag@sha256:…` geprüft, nicht in der Anzeigeform (v1992).
  - **Gleiche Hauptversion, automatisch:** Bei festem Versions-Tag prüft Trivy zusätzlich die neueste Version derselben Hauptversion. Es zählt das Ziel mit den wenigsten verbleibenden Lücken.
  - **Neue Hauptversion, nie automatisch** (Owner: „was ist, wenn nur eine neue Hauptversion einen Fix ermöglicht?“): Hilft keine Version der eigenen Hauptversion, wird die neueste Hauptversion geprüft. Behebt sie etwas, nennen Lage und Detail „Fix nur mit neuer Hauptversion“ (Stand `nur_hauptversion`). Erst „Change vorschlagen“ des Owners plant sie, mit dem Hinweis auf die Release Notes und eine Sicherung.
- **Nachforschen, Wege, Migration auf Anforderung** (v1994, 02.12.2026). Lauf 06:00: 3 Runden, kein Change, 11 Kandidaten an der Tagesgrenze. Owner: „wenn er etwas nicht findet, warum sucht er nicht?“ und „keine Möglichkeit zu sagen, er solle den Migrationssprung planen“.
  - **Versionen ohne Modell:** laufende Version (Anwendungs-Erhebung, sonst Metadaten des laufenden Images per Digest) und Ziel-Version (Trivy-Metadaten) mit Einstufung im Datenblock. Neue Hauptversion: nie automatisch, keine Runde, Stand `nur_hauptversion`.
  - **Ablehnung in festen Zeilen** (GEPRÜFT / FEHLT / WEG n), vorher Pflicht zum lesenden Nachforschen. Stand je Komponente mit `geprueft` und `wege`.
  - **Owner-Aktionen** `migration_planen` und `weg_planen` (Web, App 1.93.0). Ergebnis und Lage zusätzlich im Infrastruktur-Faden mit Push.
  - **Planprüfung:** `{{(…)}}`/`{{- …}}` kein Platzhalter (Realfall A2 5ff1aef9, zweimal abgewiesen); Meldung mit Fundstelle und Zeile.
- **Compose-Optionen auch in Listen-Form** (v1995, 02.12.2026). Portainer fc5d3a95 (dockerhost, Compose 2.5.0) zurückgerollt: `--pull never` stand in einem Python-Skript als Liste, die v1989-Prüfung kannte nur die Shell-Form. Jetzt auch Listen, `*compose`, Shell-Variablen und -Arrays.

### v2040 (26.12.2026) — Abdeckung nach 3.8, Teil 1

- Umgesetzt: Dateisystem-Scan der Hosts (/opt, /usr/local, /srv) und selbst gebaute Images über Stücklisten (SBOM); Auflisten am Host, Bewertung auf alfred1. Module `sbom.ts`, `sbom-dienst.ts`, `FernzugriffSkill.sbomErzeugen`.
- Umgesetzt: „nicht geprüft“ mit Grund für VMs/LXC ohne Fernzugang, ausgeschaltete Hosts, Windows und veraltete Ergebnisse. Abweichung von 3.8: nur in der Ansicht, kein eigener Befund je VM, sonst entstünden rund 20 Dauer-Befunde.
- Umgesetzt: Version aus Varianten-Tag, Digest-Tag und Image-Metadaten; weitere Zuordnungen.
- Etappe D siehe v2043.
- Live-Beweis 26.12. 00:52: 119 Komponenten (vorher 57), 7 Images und 18 Hosts über Stücklisten, 0 Quellenfehler, sqllnx01 „VM ist ausgeschaltet“.
- Dabei gefunden und mit v2041 behoben: Die NVD-Suche mit Version ließ echte Lücken aus (MongoDB 7.0.11: 86 von 118) und lieferte Lücken anderer Versionen. Jetzt ganze Produktliste mit eigener Auswertung (`nvdLage`).
- Lauf mit v2041 (26.12. 08:14) Treffer für Treffer gegen NVD abgeglichen: 266 geschlossene NVD-Treffer, falsch war nur MariaDB 11.3.2 (ausgelaufener Zweig, vom Hersteller nicht mehr genannt). Behoben mit v2042 (`ausgelassenerZweig`), dazu genaue Version statt Reihe (`mysql:8.0`) und nginx Plus.

### v2043 (26.12.2026) — Etappe D

- Umgesetzt: Windows und SQL Server über MSRC (`microsoft.ts`, Abgleich über die Build-Nummer, gekürzte Monatsdokumente in `data/msrc`), Netzwerkgeräte über NVD und Alfred selbst über OSV (`bestand-d.ts`, `eigene-software.ts`), Mail-Auslöser 3.5 (`aktion: schwachstellen` in der Mail-Aufgabe).
- Home Assistant läuft als Container, daher gibt es keine Add-ons; der Kern wird seit A geprüft. Eigene Integrationen (HACS) werden nicht geprüft.
- Nicht abgedeckt: .NET, Office und andere Microsoft-Produkte auf den Windows-Hosts; Access Points und Switches (NVD führt sie nicht); Verknüpfung der Mail mit dem Befund.
- Windows- und SQL-Updates plant A2 nicht selbst, sie laufen über die eigenen Vorlagen.
- Live-Beweis 26.12. 10:53 (mit v2044): 128 Komponenten, 0 Quellenfehler, 13 MSRC-Abfragen, 9 neue Problems; vier Windows-Hosts auf dem Stand der Vorlage (26100.32230). pfSense fehlt in der CMDB und damit im Lauf; der Mail-Auslöser ist noch nicht live bewiesen.

### v2044 (26.12.2026) — NVD-Kennungen

- Beim Prüfen des v2042-Laufs gefunden (MySQL 635 → 0): NVD-Kennungen wechseln (`oracle:mysql_server`, `f5:nginx_open_source`, `element:synapse`). `cpe` darf mehrere Kennungen nennen. Alle übrigen Kennungen am 26.12. auf neueste Einträge geprüft.
- `verstummterZweig`: Hinweis, wenn mindestens 3 neuere Meldungen nur noch neuere Zweige nennen.
- Offen: Ein künftiger Kennungswechsel wird nicht selbst erkannt. MySQL-Meldungen nennen „bis einschließlich“, daher fehlt dort die behobene Version.

### v2046 (26.12.2026) — Linux-Quellpakete und VM-Vorlagen

- Drei Ursachen für zu harmlose Host-Bewertungen behoben: OSV kennt nur Quellpakete (`quellpakete.ts`, Paketlisten der Distribution, 7 Tage zwischengespeichert), Kennungen wie `UBUNTU-CVE-…` wurden nicht als CVE erkannt, und der CVSS-Wert fehlte, wenn die Quelle nur den Vektor nennt (`cvss.ts`).
- Der Kernel wird über die Differenz der Kennungen geprüft (`osvKernel`): Die vollständige OSV-Abfrage liefert 50 MB je Seite.
- VM-Vorlagen als Host „VM-Vorlagen“ (`vorlagen-pflege.ts`): Ubuntu und Debian über die Paketliste des Herausgebers, Windows über den Build. Rocky, Alma und Fedora sowie fremde Vorlagen stehen als „nicht geprüft“. Sie erzeugen keine Befunde und keine Meldung, sondern lösen die Erneuerung aus.
- Gemessen am 26.12.: Ubuntu-Image 20261017 1 kritisch (CVE-2026-111497, ausgenutzt) und 6 hoch, Image 20261213 0 kritisch und 3 hoch.
- Offen: Live-Lauf mit v2046.
