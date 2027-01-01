# Code-Agenten: Server absichern, unabhängiger Prüfer

Stand 02.01.2027. **Status: zurückgestellt (Owner 02.01.2027: „für später in die Specs“). Keine Freigabe zur Umsetzung.**

Betrifft Claude Code, Codex und Mistral Vibe. Die Arbeitsweise auf den Satelliten (Etappen, Etappengrößen, Übergabe, Auftragstexte) bleibt unverändert.

## 1. Code-Agenten am Server reparieren und absichern

### Befund (02.01.2027)
- Claude Code ist für den ausführenden Benutzer abgemeldet; die Läufe vom 25.12.2026 endeten mit „OAuth session expired“. Alfred meldete nur Exit 1.
- Codex läuft als root mit ausgeschalteter Sandbox (`codeAgents` in der Konfiguration, `codex-adapter.ts`).
- `agent-executor.ts` und `env-util.ts` geben die gesamte Prozessumgebung an das Werkzeug weiter. Aus dem Code belegt, in einem Lauf nicht beobachtet.
- Claude Code läuft mit `bypassPermissions` und fest eingestelltem älteren Modell.
- `codex-adapter.ts` setzt `--sandbox` und `-C` hinter `resume`; Codex lehnt das ab (Exit 2), davor werden sie angenommen. `agent-executor.ts` ist nicht betroffen.
- Installiert: Codex 0.132.0, Vibe 2.15.0, Claude Code 2.1.248. Verfügbar: 0.180.0, 3.2.10, 2.1.358.

### Umsetzung
1. Codex unter einem Benutzer ohne root, `workspace-write`, Schreibrecht nur im Projektordner.
2. Umgebung als Positivliste statt vollständiger Weitergabe, für alle Adapter und den Executor.
3. Claude Code mit `--permission-mode auto`; Modell nicht mehr fest auf eine alte Fassung.
4. Anmeldung mit langlebigem Token (`claude setup-token`) im Tresor, Warnung vor dem Ablauf. Vorher klären, ob die Nutzungsbedingungen diesen Einsatz abdecken.
5. Abgelaufene Anmeldung und Nutzungslimit erkennen und im Klartext melden, wie am Satelliten (`claudeSperre`).
6. Reihenfolge der Optionen beim Fortsetzen in `codex-adapter.ts` korrigieren.
7. Werkzeuge aktualisieren, danach je ein kleiner Testauftrag.

### Fertig, wenn
- Je Werkzeug ein echter Testauftrag samt Fortsetzen gelingt.
- Ein Schreibversuch außerhalb des Projektordners scheitert.
- Die Umgebung des Werkzeugs keine Zugangsdaten von Alfred enthält.
- Eine abgelaufene Anmeldung mit Ursache gemeldet wird.

### Offene Entscheidung
Code-Agenten am Server behalten oder dort abschalten und nur Satelliten nutzen.

## 2. Unabhängiger Prüfer, Versuch an einem eRolla-Auftrag

### Anlass
Von 182 eRolla-Etappen mit Arbeit ist keine als gescheitert vermerkt (13 ohne Prüfbefehle), trotzdem fand der Owner am iPhone Mängel bei Bewegungen, Verhalten und Stadt. Die Bildprüfung beanstandete 11 von 32 Prüfungen. Den Code liest bisher kein unabhängiger Prüfer.

### Umsetzung
1. Nach wichtigen Etappen eine frische Sitzung ohne Vorgeschichte, nur lesend.
2. Eingaben: Auftrag, Kriterien, Änderungen der Etappe, Bilder; bei Bewegung und Verhalten Bildfolgen.
3. Gemeldet werden nur Fehler und nicht erfüllte Anforderungen mit Beleg, keine Stilfragen.
4. Höchstens eine Nachbesserung je Etappe; der Schalter gilt je Projekt und ist anfangs aus.

### Auswertung
Gefundene echte Fehler, Fehlalarme, Mängel des Owners am iPhone, Dauer und Verbrauch im Vergleich zu ähnlichen Aufträgen. Der Nutzen ist nicht bewiesen: Ohne erkennbaren Gewinn wird der Prüfer wieder entfernt.

### Offene Entscheidung
Auftrag für den Versuch, Vorschlag C2 (Bewegungen).
