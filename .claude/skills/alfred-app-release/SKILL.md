---
name: alfred-app-release
description: Die Alfred-App (Flutter, apps/flutter) versionieren, für Windows, macOS, Linux und iOS bauen, signieren, auf den Alfred-Server bzw. TestFlight hochladen und das Selbstupdate nachweisen. Verwenden bei jeder Änderung unter apps/flutter, die zu Nutzern soll, und wenn „App bauen“, „App-Release“, „TestFlight“ oder eine Plattform genannt wird.
---

# Alfred-App: bauen und ausliefern

Quellen `apps/flutter`, Skripte `apps/flutter/release/`. Verteilung: Desktop über den Server (`/root/alfred/data/app-releases/<windows|macos|linux>/`, App fragt `/api/app/update?plattform=` beim Start und alle 6 h), iPhone über TestFlight.

## 1. Version und Änderungen
- `apps/flutter/pubspec.yaml`: `version: X.Y.Z+N`. X.Y.Z für jede App-Änderung erhöhen; **N bei jedem TestFlight-Upload +1** (auch ohne Versionsänderung).
- `flutter analyze` und `flutter test` müssen sauber sein. Fehler-Gate: `! grep -q "error -" analyze.log` (nie `| tail`, das verschluckte schon Fehler). Nach Patches Steuerzeichen-Scan (NUL/0x1F in Dart-Regex kamen schon vor).
- Neue Plugins: **alle drei Desktop-Builds prüfen** (flutter_secure_storage brach einst Windows/Linux).
- CHANGELOG-Abschnitt mit `(v<n>, App X.Y.Z)` bzw. eigener Abschnitt; README-Inhalt laut **alfred-release** prüfen.
- **Committen und pushen vor jedem Build**: Mac, Linux-VM und iOS bauen den committeten Stand (git archive HEAD), nicht die Arbeitskopie.
- Server-Änderungen, die die App braucht, zuerst ausrollen (alfred-release → alfred-deploy).

## 2. Windows (am PC)
```bash
export PATH=/f/tools/flutter/bin:$PATH   # sonst findet das Skript flutter nicht
node F:/sources/alfred/apps/flutter/release/windows.cjs        # bauen, signieren (Azure Key Vault), Inno Setup, Upload
```
- **Absoluter Pfad** beim Aufruf (cwd ist zwischen Aufrufen geteilt).
- Zugangsdaten `apps/flutter/.env.release` und `tools/AzureSignTool-x64.exe` sind gitignored Kopien aus `F:/sources/eda/eda-billing` — eda nie ändern, Werte nie ausgeben.
- Ergebnis `Alfred-X.Y.Z-setup.exe` + `.sha256`, landet direkt in `app-releases/windows/`.
- Lokal installieren nur aus **PowerShell**: `& "<setup.exe>" /SILENT /CLOSEAPPLICATIONS /NORESTART` (Git Bash verbiegt die Schalter → Setup läuft interaktiv).

## 3. macOS (Fernbuild am Mac 192.168.1.146)
```bash
bash apps/flutter/release/macos-fern.sh            # ~16 min inkl. Notarisierung, DMG über den PC zum Server
```
- Voraussetzung: **Owner am Mac angemeldet** (Schlüsselbund offen; der Build läuft als LaunchAgent `at.alfred.build` in seiner Sitzung). Über bloßes SSH scheitert die Signatur (errSecInternalComponent).
- Mac-Adresse kann sich ändern (`ALFRED_MAC=madh@<ip>`); Downloads am Mac enthalten Schlüsseldateien — nie übertragen.
- App am Mac aktualisieren: `ssh madh@192.168.1.146 'pkill -x Alfred; open -n -a ~/Applications/Alfred.app --args --update sofort'`.

## 4. Linux (Ubuntu-VM 192.168.1.178, madh)
Die VM hat keinen Server-Schlüssel → bauen dort, Upload über den PC:
```bash
cd /f/sources/alfred
git -c core.autocrlf=false -c core.eol=lf archive HEAD apps/flutter | ssh madh@192.168.1.178 "mkdir -p ~/dev/alfred-app && tar -x -C ~/dev/alfred-app --strip-components=1"
ssh madh@192.168.1.178 'export PATH=$HOME/dev/flutter/bin:$PATH; cd ~/dev/alfred-app/flutter && bash release/linux.sh --kein-upload'
V=X.Y.Z; T=$(mktemp -d)
scp -q "madh@192.168.1.178:dev/alfred-app/flutter/build/deb/alfred_${V}_amd64.deb*" "$T/" && (cd "$T" && sha256sum -c alfred_${V}_amd64.deb.sha256)
scp -q -i ~/.ssh/id_ed25519 "$T"/alfred_${V}_amd64.deb* madh@192.168.1.92:/tmp/
ssh -i ~/.ssh/id_ed25519 madh@192.168.1.92 "cd /tmp && sha256sum -c alfred_${V}_amd64.deb.sha256 && sudo install -m 644 alfred_${V}_amd64.deb alfred_${V}_amd64.deb.sha256 /root/alfred/data/app-releases/linux/"
```
- `~/dev/alfred-app` auf VM und Mac ist **kein** Git-Repo — immer vorher per git archive (LF!) hinüberspielen (Realfall: Mac baute 1.2.6 statt 1.2.7).
- VM-App neu starten: `pkill -x alfred_app; systemd-run --user --collect /opt/alfred/alfred_app` (nie `pkill -f /opt/alfred…`, trifft die eigene ssh).

## 5. iOS (TestFlight, Build am Mac)
```bash
bash apps/flutter/release/ios-testflight-fern.sh   # committeter Stand → ~/dev/alfred-ios-release/<Version>, bauen, Cloud-Signatur, Upload
```
- Jede Hochladung braucht ein neues `+N`. Voraussetzung am Mac: `~/.config/alfred/asc.env` (Owner hat sie angelegt; fremde ASC-Schlüssel nie selbst verwenden).
- Simulator: `START_JSON=… AUSGABE=… bash apps/flutter/release/ios-sim-fern.sh`. Der Simulator wird auch für FamHub genutzt → nicht ungefragt starten.
- Einmaliger errSecInternalComponent beim Export ist bekannt; das Skript wiederholt einmal.
- Der Export läuft in eigenem Home (`build/heim`), damit lokale Zertifikate anderer Projekte (eRolla, seit 25.12.) die Cloud-Signatur nicht verdrängen. Das lokale „Apple Distribution“ nie löschen.

## 6. Nachweis
- Server: `ls -la /root/alfred/data/app-releases/*/` zeigt die neue Datei mit `.sha256`; `/api/app/update?plattform=<p>` meldet die Version.
- Selbstupdate auf mindestens einem Gerät belegen (Log „App-Meldung“ bzw. installierte Version). Achtung: die installierte **alte** App führt ihren alten Update-Code aus — neuer Installationsweg ist erst ab der nächsten Version prüfbar.
- iPhone: Owner installiert den TestFlight-Build und bestätigt; Push/Live-Funktionen im Server-Log belegen.
- Master-Liste ergänzen (App-Version, Plattformen hochgeladen, was offen ist).
