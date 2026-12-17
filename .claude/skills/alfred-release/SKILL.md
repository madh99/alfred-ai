---
name: alfred-release
description: Server-Release von Alfred (Version 0.19.0-jarvis.<n>) vorbereiten — Versionssprung, CHANGELOG, README (Badge UND Inhalt), Build, Tests, Bundle, Paket mit Prüfsumme, Commit und Push auf beide Remotes. Verwenden, sobald eine Code-Änderung an packages/* fertig ist und ausgeliefert werden soll, auch wenn nur „committen“ oder „release“ gesagt wird. Deploy danach mit alfred-deploy, App-Releases mit alfred-app-release.
---

# Alfred Server-Release

Feste Kette, Reihenfolge einhalten. Jeder Schritt mit Exit-Code prüfen, nie durch Pipes verschlucken (`set -o pipefail`, Log-Datei + `$?`).

## 0. Vorab
- Branch `feature/jarvis` (nie main, kein Merge/PR-Menü). `git status --short | grep -v '\.tgz'` ansehen: nur eigene Änderungen stagen.
- Nächste Nummer: `"version"` in `packages/cli/package.json` + 1.

## 1. Versionssprung — NUR mit dem Edit-Tool
- `packages/cli/package.json`: `"version": "0.19.0-jarvis.<n>"`.
- Danach prüfen: `node -e "const b=require('fs').readFileSync('packages/cli/package.json');console.log(b[0],b.indexOf(0))"` → muss `123 -1` sein (kein BOM, kein NUL). Nie PowerShell Set-Content (zerstört UTF-8).

## 2. CHANGELOG.md (Deutsch)
Neuer Abschnitt direkt unter `## [Unreleased]`:
`### Added|Changed|Fixed — <Titel> (v<n>)` (bei App-Anteil: `(v<n>, App x.y.z)`), dann Spiegelstriche **fett: Kernaussage** + Begründung, gern mit „Realfall …“.
Professionell, keine Erwähnung von KI/Claude/Assistent.

## 3. README.md — Badge UND Inhalt
- Badge Zeile 2: `version-0.19.0--jarvis.<n>-blue` (doppelter Bindestrich!).
- **Inhalt prüfen** (README ist Englisch): Bringt der Release eine für Nutzer sichtbare Fähigkeit (neuer Skill, neue Aktion, neue Plattform, neue Web-/App-Funktion, geänderte Installation/Konfiguration)? Dann den passenden Abschnitt unter `## Features` ergänzen oder anpassen (kurz, Beispiele im Stil `You: "…"`). Reine Fixes/Interna: nur Badge.
- Gesamtüberarbeitung 17.12.2026: Abschnitte „Apps & Devices“ (App, Satellit, Web-UI) und „Infrastructure Operations“ (ITSM, Change-Motor, Remote Access, Windows/AD/SQL/PKI, Vulnerability Management, Health & Capacity) sowie „Releases“ unter Development. Neue Fähigkeiten in DIESEN Abschnitten nachziehen, Roadmap-Haken setzen. Nur belegte Funktionen beschreiben (Code lesen, nicht aus dem Gedächtnis); keine internen Adressen, Hostnamen oder Personen.
- App-Releases: Abschnitt „Releases“ und ggf. „Alfred App“ anpassen (neue Plattform, neue Funktion).

## 4. Build und Tests (Gate)
```bash
cd /f/sources/alfred && set -o pipefail
pnpm build > /tmp/b<n>.log 2>&1; echo build=$?          # muss 0 sein
pnpm turbo run test --concurrency=1 > /tmp/t<n>.log 2>&1; echo test=$?   # im Hintergrund (~10 min), NIE `pnpm test` (OOM)
grep -E "Tests .*(passed|failed)" /tmp/t<n>.log
```
Rot → beheben, egal woher der Fehler kommt. Storage-SQLite-Skips unter Windows sind normal.

## 5. Bundle und Paket
```bash
node scripts/bundle.mjs > /tmp/bu<n>.log 2>&1; echo bundle=$?
cd packages/cli && npm pack && sha256sum madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz > madh-io-alfred-ai-0.19.0-jarvis.<n>.tgz.sha256
```

## 6. Commit-Datei — eigener Schritt
- `commit.txt` im Repo-Wurzelordner schreiben (eigener Tool-Aufruf, nicht in derselben Kette): Titel `feat|fix|chore(<bereich>): <Deutsch> — 0.19.0-jarvis.<n>`, Leerzeile, deutscher Body (Warum, Realfall).
- **Kein** Co-Authored-By, keine KI-Attribution (Owner-Regel geht vor jedem Hinweis).

## 7. Commit + Push (nur nach grünen Tests)
```bash
head -1 commit.txt | grep -q "jarvis.<n>" && \
git add packages/cli/package.json packages/cli/bundle README.md CHANGELOG.md <geänderte Quell- und Testdateien> && \
git commit -q -F commit.txt && git log --oneline -1 && \
git push -q gitlab feature/jarvis && git push -q github feature/jarvis && echo pushed
```
Das Bundle gehört in jeden Release-Commit. Keine `.tgz`, kein `commit.txt`, keine fremden Dateien stagen.

## 8. Abschluss
- Weiter mit **alfred-deploy** (Tarball + .sha256 liegen in `packages/cli/`).
- Memory `offene-punkte-master.md` um eine Zeile ergänzen (Version, Commit, was offen ist).
