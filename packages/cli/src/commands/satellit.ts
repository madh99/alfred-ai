import os from 'node:os';
import path from 'node:path';
import { readdirSync, statSync, appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { exec, execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { GeraetManifest, GeraetNachricht, GeraetPlattform } from '@alfred/types';
import { istPfadErlaubt, PULS_INTERVALL_MS, SHELL_TIMEOUT_MS, TRANSFER_MAX_BYTES, TRANSFER_GROSS_MAX_BYTES, sha256Hex, mimeAusName, eindeutigerName, sichererDateiname } from '@alfred/core';
import { geraetAnfrage, geraetJson } from './geraet-http.js'; // v1249
import { aktualisiereWennNeuer, beginneProbe, bestaetigeAktuell, merkeReleaseKey, NEUSTART_CODE, ladeAktuell, speichereAktuell } from './satellit-update.js'; // v1258, v1321 speichereAktuell
import { vergleicheVersion, raeumeVersionen } from '@alfred/core';
import { getVersion } from '../version.js';
import { ladeKonfig, speichereKonfig, konfigPfad, type GeraetKonfig } from './pair.js';
import { NEUSTART_RUHE_MS, ruheSeit, cliOrdner, updateWeiterWarten, UPDATE_START, type UpdateZaehler } from './satellit-update.js'; // v1274, v1516
import { installiereDienst, entferneDienst, dienstStatus, dienstLogPfad, laeuftErhoeht } from './satellit-dienst.js';
import { installiereStarter } from './satellit-starter.js'; // v1304
import { installieren, pruefeInstallation, INSTALL_QUELLEN } from './satellit-installieren.js'; // v1410 R3c
import { AscFehler, testflightHochladen, testflightStand, testflightVerfuegbar, testflightVerschluesselung } from './satellit-testflight.js'; // v2034
import { tlsOptionen, willkommenSicherheit, befehlPruefen, sicherheitsStand, setzeSicherheitsLog } from './satellit-sicherheit.js'; // v1531
import { aktivesVertrauen, aktiveAblageOrdner, einstellungen as einstellungsListe, wendeAn as einstellungAnwenden } from './satellit-einstellungen.js'; // v1411 R3d, v1529
import { BrowserHand, formatiereSeite } from './satellit-browser.js';
import { BeobachterVerwaltung, type BeobachterRegel } from './satellit-beobachter.js'; // v1429 R4a
import { SinneErfasser } from './satellit-sinne.js'; // v1237
import { bildschirmfoto, aktivesFensterTitel } from './satellit-bildschirm.js'; // v1268, v1281
import { kameraFoto, kameraVerfuegbar } from './satellit-kamera.js'; // v1325, v1328
import { laufendeAuftraege, claudeVerfuegbar, auftragStarten, auftragStand, auftragErgebnis, auftragAbbrechen, auftraege, formatiereMeta, endeEreignis, markiereGemeldet, offeneEndmeldungen, fortschrittVon, projektLesen, projektDiff, kurzTitel, anhangInsProjekt, protokollSchreiben, schwaerze, umgebungLesen, umgebungNeu, type AuftragMeta, type AuftragErgebnis } from './satellit-auftrag.js'; // v1342
import { fensterListe, programmStarten, programmBeenden, fensterVordergrund } from './satellit-fenster.js'; // v1271, v1327
import { zwischenablageLesen, zwischenablageSetzen, ZWISCHENABLAGE_MAX_ZEICHEN } from './satellit-zwischenablage.js'; // v1273
import { benachrichtigungen, appName } from './satellit-benachrichtigungen.js'; // v1275, v1431 appName
import { Bedienung, GESPERRTE_FENSTER_STANDARD } from './satellit-bedienen.js'; // v1276
import { cloudLage, linuxStandardVerzeichnisse, neuInCloud, projektOrdnerEinrichten, repariereStandardFreigaben } from './satellit-verzeichnisse.js'; // v1339
import { linuxSitzungsUmgebung } from './satellit-bedienen-linux.js'; // v1339
import { IpcServer, type IpcEreignisArt, type IpcAnhang, type SatellitStatus } from './satellit-ipc.js'; // v1302, v1325 Anhang
import { heimInParams, ergaenzterPfad } from './satellit-pfad.js'; // v1303, v2034
import { gitHolen, gitPush, gitRemoteSetzen, gitZweig, gitAktualisieren, paramsFuerLog } from './satellit-git.js'; // v1434 B13, v1444, v1455
import { startErkennen, startErkennenClaude, pruefBefehleErkennen, startAngabePruefen, devStarten, devStoppen, devStand, testBereitstellen, autostartPruefen } from './satellit-dev.js'; // v1460, v1462
import { envSchluessel } from './satellit-env.js'; // v1443 B15
import { pruefungenAus, pruefeAlle, type PruefMittel } from './satellit-pruefen.js'; // v1383 R1
import { outlookVorhanden, excelVorhanden, outlookPosteingang, outlookKonten, outlookMailLesen, outlookEntwurf, outlookSenden, outlookTermine, outlookTerminAnlegen, excelLesen, excelSchreiben } from './satellit-office.js'; // v1292

/** v1229 — eine Browser-Hand je Satellit-Prozess (eigenes Profil, sichtbares Fenster). */
let browserHand: BrowserHand | undefined;
/** v1249, v2047 — große Datei blockweise vom Server holen (Range), mit Wiederaufnahme; die Prüfsumme prüft der Aufrufer. */
export async function vomServerHolen(k: GeraetKonfig, downloadId: string, groesse: number, blockGroesse: number, anfrage: typeof geraetAnfrage = geraetAnfrage): Promise<Buffer<ArrayBuffer>> {
  const block = blockGroesse > 0 ? blockGroesse : 4 * 1024 * 1024;
  const teile: Buffer[] = []; let offset = 0; let fehler = 0;
  while (offset < groesse) {
    try {
      const r = await anfrage(k, 'GET', `/api/geraete/dateien/${encodeURIComponent(downloadId)}`, undefined, { headers: { Range: `bytes=${offset}-${Math.min(offset + block, groesse) - 1}` } });
      if (r.status !== 206 || r.data.length === 0) throw new Error(`HTTP ${r.status}`);
      teile.push(r.data); offset += r.data.length;
    } catch (err) { if (++fehler > 5) throw err; await new Promise(res => setTimeout(res, 1000 * fehler)); }
  }
  return Buffer.concat(teile);
}

function browser(k: GeraetKonfig): BrowserHand {
  if (!browserHand) browserHand = new BrowserHand({ executablePath: (k as GeraetKonfig & { browserPfad?: string }).browserPfad });
  return browserHand;
}

/**
 * v1224 — `alfred satellit`: der Dienst auf dem Gerät. Hält die Verbindung zum Gehirn, meldet
 * das Manifest und führt Aktionen lokal aus — nur innerhalb freigegebener Verzeichnisse.
 * Phase 1: oeffnen (bestaetigen), shell (bestaetigen), liste (auto), hinweis (auto).
 * Spec docs/specs/2026-10-06-geraete-architektur.md.
 */
export function plattform(): GeraetPlattform {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  return 'linux';
}

export function SATELLIT_STANDARD_VERZEICHNISSE(): string[] {
  const h = os.homedir();
  if (process.platform === 'linux') return linuxStandardVerzeichnisse(h); // v1339 — Dokumente/Schreibtisch aus user-dirs.dirs
  return [path.join(h, 'Documents'), path.join(h, 'Downloads'), path.join(h, 'Desktop')];
}

export function baueManifest(version: string): GeraetManifest {
  return {
    protokoll: 1,
    plattform: plattform(),
    hostname: os.hostname(),
    satellitVersion: version,
    aktionen: [
      // v1383 R1 — harte Prüfschritte ohne Modell (Abnahme nach einem Auftrag): ok/fehl je Kriterium
      { name: 'pruefen', beschreibung: 'Prüft Abnahmekriterien deterministisch und liefert ok/fehl je Kriterium: art datei (ziel = Pfad, existiert; enthaelt = Text), http (ziel = URL nur auf diesem Gerät, z. B. http://localhost:3000; status Standard 200; enthaelt), fenster (ziel = Fenstertitel oder leer = aktives Fenster; enthaelt = Text im Fenster). Für Befehle (npm test, Build) pruefen_befehl.', autonomie: 'auto', parameter: { pruefungen: { type: 'array', description: 'Liste von {art, ziel, enthaelt?, status?, cwd?, timeoutS?}', items: { type: 'object' } } } },
      { name: 'pruefen_befehl', beschreibung: 'Wie pruefen, zusätzlich http auf andere Adressen und art befehl (ziel = Befehl, cwd = Verzeichnis mit Schreibrecht, ok bei Exit 0; enthaelt = Text in der Ausgabe; timeoutS bis 600) — z. B. npm test, pytest, Build nach einem Claude-Code-Auftrag.', autonomie: 'bestaetigen', parameter: { pruefungen: { type: 'array', description: 'Liste von {art, ziel, enthaelt?, status?, cwd?, timeoutS?}', items: { type: 'object' } } } },
      { name: 'oeffnen', beschreibung: 'Öffnet eine Datei, einen Ordner (im Explorer/Finder) oder eine URL auf diesem Gerät', autonomie: 'bestaetigen', parameter: { path: { type: 'string', description: 'Absoluter Pfad (innerhalb freigegebener Verzeichnisse) oder URL' } } },
      { name: 'shell', beschreibung: `Führt einen Befehl auf diesem Gerät aus — ${process.platform === 'win32' ? 'PowerShell' : 'sh'} (Arbeitsverzeichnis innerhalb freigegebener Verzeichnisse). Zum Öffnen von Dateien, Ordnern oder URLs lieber „oeffnen" nutzen.`, autonomie: 'bestaetigen', parameter: { command: { type: 'string', description: process.platform === 'win32' ? 'PowerShell-Befehl' : 'Shell-Befehl' }, cwd: { type: 'string', description: 'Arbeitsverzeichnis (optional)' } } },
      { name: 'liste', beschreibung: 'Listet ein freigegebenes Verzeichnis dieses Geräts (Namen, Größe, Datum)', autonomie: 'auto', parameter: { path: { type: 'string', description: 'Absoluter Pfad eines freigegebenen Verzeichnisses' } } },
      { name: 'hinweis', beschreibung: 'Zeigt dem Owner einen kurzen Hinweis auf diesem Gerät', autonomie: 'auto', parameter: { text: { type: 'string', description: 'Text' } } },
      // v1235 — Dateitransfer in beide Richtungen (bis 8 MB, SHA-256, nur freigegebene Verzeichnisse)
      { name: 'datei_holen', beschreibung: 'Holt eine Datei (bis 8 MB) aus einem freigegebenen Verzeichnis dieses Geräts zum Server — kommt als Anhang zum Owner und in den Dateispeicher', autonomie: 'bestaetigen', parameter: { path: { type: 'string', description: 'Absoluter Pfad der Datei (innerhalb freigegebener Verzeichnisse)' } } },
      { name: 'datei_ablegen', beschreibung: 'Legt eine Datei vom Server in einem freigegebenen Verzeichnis dieses Geräts ab (überschreibt nie)', autonomie: 'bestaetigen', parameter: { path: { type: 'string', description: 'Zielverzeichnis oder Zielpfad (innerhalb freigegebener Verzeichnisse)' }, quelle: { type: 'string', description: 'FileStore-Schlüssel (aus „Saved to FileStore … key=…") oder Pfad der Datei am Server' } } },
      // v1229 — Browser-Hand (eigenes Alfred-Profil im Browser des Geräts, Fenster sichtbar)
      { name: 'browser_oeffnen', beschreibung: 'Öffnet eine URL im Alfred-Browser auf diesem Gerät und liefert Titel und Seitentext', autonomie: 'auto', parameter: { url: { type: 'string', description: 'URL' } } },
      { name: 'browser_lesen', beschreibung: 'Liest die aktuelle Browser-Seite: Text und nummerierte Element-Karte (Links, Buttons, Felder). Vor jedem Klicken/Tippen nötig', autonomie: 'auto' },
      { name: 'browser_klicken', beschreibung: 'Klickt Element Nr. N aus der Element-Karte. Kauf-, Bestell- und Anmelde-Elemente sind gesperrt', autonomie: 'bestaetigen', parameter: { element: { type: 'number', description: 'Nummer aus browser_lesen' } } },
      { name: 'browser_tippen', beschreibung: 'Tippt Text in Element Nr. N (Suchfeld, Formular), optional mit Enter. Passwortfelder sind gesperrt', autonomie: 'bestaetigen', parameter: { element: { type: 'number', description: 'Nummer aus browser_lesen' }, text: { type: 'string', description: 'Text' }, enter: { type: 'boolean', description: 'Enter danach' } } },
      { name: 'browser_zurueck', beschreibung: 'Eine Seite zurück', autonomie: 'auto' },
      { name: 'browser_screenshot', beschreibung: 'Screenshot der aktuellen Seite (JPEG, an den Owner)', autonomie: 'auto' },
      // v1273 — Zwischenablage (Lesen mit Bestätigung: oft Passwörter oder Vertrauliches)
      { name: 'zwischenablage_lesen', beschreibung: 'Liest den Text in der Zwischenablage dieses Geräts (für „was habe ich kopiert", „nimm den Text aus der Zwischenablage")', autonomie: 'bestaetigen' },
      { name: 'zwischenablage_setzen', beschreibung: 'Legt Text in die Zwischenablage dieses Geräts („kopier mir das in die Zwischenablage")', autonomie: 'auto', parameter: { text: { type: 'string', description: 'Text' } } },
      // v1276 — Bedienen Stufe A (Windows UIA, v1283 auch macOS Accessibility): Element-Karte, kein blinder Mausklick
      // v1339 — Linux/Wayland: feste Ziele statt Element-Karte, Text über Zwischenablage, Tasten/Maus über ydotool
      ...(process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux' ? [
        { name: 'fenster_lesen', beschreibung: process.platform === 'linux' ? 'Linux/Wayland: keine Element-Karte, sondern zwei feste Ziele — 1 = das Fenster, das gerade den Fokus hat (Text per Strg+V), 2 = Terminalfenster mit Fokus (Text per Strg+Umschalt+V). Fenstertitel sind nicht lesbar: vorher mit bildschirm prüfen, welches Fenster vorne ist; ein neues Terminal öffnet taste strg+alt+t. Mehrschrittig: zuerst action=vorhaben.' : 'Nummerierte Element-Karte des aktiven Fensters (oder nach Titel): Buttons, Felder, Menüs, Tabs mit Name, Wert, Zustand. Vor jedem element_klicken/tippen nötig, nach jeder Aktion erneut (Karte verfällt). Mehrschrittig: zuerst action=vorhaben mit den Bedien-Aktionen.', autonomie: 'auto' as const, parameter: { titel: { type: 'string', description: 'Teil des Fenstertitels oder Programmname (optional, sonst das aktive Fenster)' } } },
        { name: 'element_klicken', beschreibung: 'Betätigt Element Nr. N aus der Element-Karte (Button, Menü, Tab, Kontrollkästchen) über die Bedienhilfen — kein Mausklick. Kauf-, Zahlungs-, Banking-Fenster sind gesperrt.', autonomie: 'bestaetigen' as const, parameter: { nr: { type: 'number', description: 'Nummer aus fenster_lesen' } } },
        { name: 'tippen', beschreibung: 'Tippt Text in Element Nr. N (Eingabefeld, Dokument), optional mit Enter. Passwortfelder sind gesperrt.', autonomie: 'bestaetigen' as const, parameter: { nr: { type: 'number', description: 'Nummer aus fenster_lesen' }, text: { type: 'string', description: 'Text' }, enter: { type: 'boolean', description: 'danach Enter' } } },
        { name: 'taste', beschreibung: process.platform === 'darwin' ? 'Tastenkombination im aktiven Programm, z. B. cmd+s, cmd+q, enter, cmd+shift+t (cmd ist die Mac-Taste, strg = control). Zeichen wie * + / = direkt angeben, nicht shift+Ziffer (deutsches Layout)' : process.platform === 'linux' ? 'Tastenkombination im aktiven Fenster (ydotool), z. B. strg+s, alt+f4, enter, strg+shift+t, f5, strg+alt+t. Zeichen wie * + / = direkt angeben (werden über die Zwischenablage eingefügt). Der Fenstertitel ist unter Wayland nicht lesbar — vorher mit bildschirm prüfen, was aktiv ist' : 'Tastenkombination im aktiven Fenster, z. B. strg+s, alt+f4, enter, strg+shift+t, f5. Zeichen wie * + / = direkt angeben, nicht shift+Ziffer', autonomie: 'bestaetigen' as const, parameter: { kombi: { type: 'string', description: process.platform === 'darwin' ? 'z. B. cmd+s' : 'z. B. strg+s' } } },
        { name: 'klicken_bei', beschreibung: 'Rückfall ohne Element-Karte: Mausklick an einer Stelle des LETZTEN Bildschirmfotos (x, y in Fotopixeln). Nur wenn das Ziel keine Nummer hat. Klickt nur ins Vordergrundfenster; danach neues Foto zur Kontrolle.', autonomie: 'bestaetigen' as const, parameter: { x: { type: 'number', description: 'x im letzten Foto' }, y: { type: 'number', description: 'y im letzten Foto' }, doppelt: { type: 'boolean', description: 'Doppelklick' } } },
      ] : []),
      // v1275 — Systembenachrichtigungen (Bestätigung: Nachrichtenvorschauen, Codes)
      ...(process.platform === 'linux' ? [] : [{ name: 'benachrichtigungen', beschreibung: 'Liest die letzten Systembenachrichtigungen dieses Geräts (App, Zeit, Titel, Text) — für „was ist an Meldungen gekommen", „habe ich etwas verpasst"', autonomie: 'bestaetigen' as const, parameter: { stunden: { type: 'number', description: 'Zeitraum in Stunden (Standard 24)' }, anzahl: { type: 'number', description: 'Höchstens so viele (Standard 20)' } } }]),
      // v1272 — Freigaben aus dem Chat
      { name: 'freigaben', beschreibung: 'Zeigt die freigegebenen Verzeichnisse dieses Geräts mit Recht (lesen + schreiben / nur lesen)', autonomie: 'auto' },
      { name: 'freigabe_aendern', beschreibung: 'Gibt ein Verzeichnis frei oder entzieht die Freigabe: recht=lesen (liste, öffnen, holen), schreiben (zusätzlich ablegen, shell) oder keins (entfernen). Gilt sofort und dauerhaft.', autonomie: 'bestaetigen', parameter: { pfad: { type: 'string', description: 'Absoluter Pfad des Verzeichnisses (oder ~/…)' }, recht: { type: 'string', description: 'lesen | schreiben | keins' } } },
      // v1271 — Programme und Fenster
      { name: 'fenster', beschreibung: 'Listet die offenen Fenster dieses Geräts (Titel, Programm) — für „was ist offen", „welche Programme laufen"', autonomie: 'auto' },
      { name: 'fenster_vordergrund', beschreibung: 'Holt ein offenes Fenster in den Vordergrund (Suchtext im Titel oder Programmname)', autonomie: 'auto', parameter: { titel: { type: 'string', description: 'Teil des Fenstertitels oder Programmname, z. B. Outlook' } } },
      { name: 'programm_starten', beschreibung: 'Startet ein Programm auf diesem Gerät (Name im Pfad, App-Name unter macOS, oder voller Pfad), optional mit Argumenten', autonomie: 'bestaetigen', parameter: { programm: { type: 'string', description: 'Programmname oder Pfad, z. B. notepad, outlook, Safari' }, argumente: { type: 'string', description: 'Argumente, durch Leerzeichen getrennt (optional)' } } },
      // v1327 — sauberes Beenden statt Tastendruck (cmd+q hängt an der Element-Karte)
      { name: 'programm_beenden', beschreibung: 'Beendet ein laufendes Programm auf diesem Gerät sauber (macOS: Beenden, Windows: Hauptfenster schließen, Linux: Fenster schließen oder Signal) — für „schließe Photo Booth", „beende Outlook". Programmname wie in fenster.', autonomie: 'bestaetigen', parameter: { programm: { type: 'string', description: 'Programmname, z. B. Photo Booth, Outlook, firefox' } } },
      // v1268 — Bildschirm sehen: das Modell bekommt das Bild zu sehen und kann es beschreiben
      { name: 'bildschirm', beschreibung: 'Bildschirmfoto dieses Geräts (ganzer Bildschirm oder aktives Fenster). Alfred SIEHT das Bild danach selbst — für „was ist auf meinem Bildschirm", „was ist das für ein Fehler". Mit markieren=true trägt es die Nummern der letzten Element-Karte ein (Windows).', autonomie: 'auto', parameter: { bereich: { type: 'string', description: 'alles (alle Monitore, Standard) oder fenster (nur das aktive Fenster)' }, markieren: { type: 'boolean', description: 'Nummern der Element-Karte (fenster_lesen) ins Bild zeichnen' } } },
      { name: 'browser_schliessen', beschreibung: 'Schließt den Alfred-Browser', autonomie: 'auto' },
      // v1325 — Kamera: feste Aktion statt Oberflächen-Steuerung von Photo Booth (lokalisierte Ordner, 3-s-Countdown)
      // v1342 — Aufträge an Claude Code im Druckmodus (Owner 10.10.): Projekt anlegen/ändern nach Spezifikation, läuft abgekoppelt, Ende wird gemeldet
      ...(claudeVerfuegbar() ? [
        // v2034 — fester Weg zu TestFlight (Schlüssel bleibt am Gerät, kein Xcode-Klick, keine Schlüsselbund-Frage)
        ...(testflightVerfuegbar() ? [
          { name: 'testflight_hochladen', beschreibung: 'Signiert ein fertiges iOS-Archiv (.xcarchive im Projekt) in der Apple-Cloud und lädt es zu TestFlight hoch — ohne Xcode-Klicks und ohne Schlüsselbund-Frage, mit dem Apple-API-Schlüssel dieses Geräts. Reicht nichts zur App-Store-Prüfung ein. Dauert bis 40 min.', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, archiv: { type: 'string', description: 'Pfad des .xcarchive im Projekt' } } },
          { name: 'testflight_verschluesselung', beschreibung: 'Übernimmt für den hochgeladenen Build eines iOS-Archivs die Exportangabe zur Verschlüsselung vom vorigen Build derselben App. Ohne frühere Antwort des Owners wird nichts eingetragen', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, archiv: { type: 'string', description: 'Pfad des .xcarchive im Projekt' } } },
          { name: 'testflight_stand', beschreibung: 'Fragt Apple, ob der Build eines iOS-Archivs in TestFlight angekommen und verarbeitet ist — nur lesend', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, archiv: { type: 'string', description: 'Pfad des .xcarchive im Projekt' } } },
        ] : []),
        { name: 'auftrag_starten', beschreibung: 'Gibt Claude Code auf diesem Gerät einen Auftrag (Projekt anlegen, Funktion bauen, Fehler beheben) nach einer Spezifikation. Läuft im Hintergrund, oft viele Minuten; das Ende wird automatisch gemeldet. Ein EINZELNER Auftrag — für ein Projekt in mehreren Etappen mit Abnahme (Tests/Build je Etappe) stattdessen project_agent start mit geraet=<dieses Gerät>. projekt = vorhandenes Verzeichnis mit Schreibrecht; auftrag = vollständige Spezifikation (Ziel, Technik, Dateien, Abnahme).', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses (freigegeben, schreibend)' }, auftrag: { type: 'string', description: 'Spezifikation als Text (Markdown)' }, titel: { type: 'string', description: 'Kurztitel' }, max_kosten_usd: { type: 'number', description: 'Optional: Kostengrenze für diesen Auftrag in USD (Claude Code hält sie selbst ein)' }, git_uebernehmen: { type: 'boolean', description: 'Nur für Projekte (project_agent): bestehendes Verzeichnis ohne Git als Repository anlegen und den Stand als Ausgangs-Commit sichern' }, sudo_sperre: { type: 'boolean', description: 'Claude Code darf in diesem Auftrag kein sudo verwenden (gilt zusätzlich zur Geräte-Einstellung)' } } },
        { name: 'installieren', beschreibung: `Installiert ein Werkzeug systemweit bzw. für den Benutzer über eine Paketverwaltung (feste Quelle, geprüfter Paketname, kein freier Befehl): quelle = ${INSTALL_QUELLEN.join(' | ')} (apt nur Linux mit sudo ohne Passwort, brew Mac/Linux für Werkzeuge, brew-cask Mac für Programme wie blender oder unity-hub, apple nur rosetta, winget/winget-system Windows, npm global, pip für den Benutzer). Dauert bis 30 min.`, autonomie: 'bestaetigen' as const, parameter: { quelle: { type: 'string', description: INSTALL_QUELLEN.join(' | ') }, paket: { type: 'string', description: 'Paketname, z. B. pnpm (npm), ffmpeg (apt/brew), Git.Git (winget)' } } }, // v1410 R3c
        { name: 'projekt_protokoll', beschreibung: 'Schreibt den Bericht einer Projekt-Etappe nach .alfred/laeufe/<lauf>/ und committet nur diesen Ordner, wenn das Protokoll im Projekt an ist (sonst lokal, von git ausgeschlossen). Nur vom Gehirn nach jeder Etappe benutzt', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses' }, lauf: { type: 'string', description: 'Lauf-Kennung sat-…' }, nr: { type: 'number', description: 'Etappe' }, an: { type: 'boolean', description: 'mit committen' } } }, // v1425
        { name: 'projekt_anhaenge', beschreibung: 'Legt eine Datei des Owners (Screenshot, Dokument) für Claude Code im Projekt unter .alfred-anhaenge/ ab — lokal von git ausgeschlossen, überschreibt nie. Nur vom Gehirn vor Frage/Weiterarbeit benutzt', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses (freigegeben, Schreibrecht)' }, ordner: { type: 'string', description: 'Unterordner (Kennung)' }, dateiName: { type: 'string', description: 'Dateiname' } } }, // v1424
        { name: 'env_schluessel', beschreibung: 'v1443 — Schlüsselnamen der Umgebung eines Projekts erkennen (.env.example, process.env.X …) — nur Namen, nie Werte; .env wird nicht gelesen', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' } } },
        { name: 'git_holen', beschreibung: 'v1434 — Git-Repository (https://… oder git@…) in einen neuen, freigegebenen Ordner holen; Remote bleibt. Token nur vom Gehirn (Projektumgebung)', autonomie: 'bestaetigen' as const, parameter: { url: { type: 'string', description: 'Repo-Adresse ohne Zugangsdaten' }, ziel: { type: 'string', description: 'Absoluter Zielordner (neu oder leer, freigegeben)' } } },
        { name: 'git_remote', beschreibung: 'v1444 — Remote origin eines Projekts setzen (url) oder entfernen (ohne url); nur Konfiguration, kein Push', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, url: { type: 'string', description: 'Repo-Adresse ohne Zugangsdaten; leer = entfernen' } } },
        { name: 'pruefung_erkennen', beschreibung: 'v1485 — Prüfbefehle aus dem Projekt vorschlagen (package.json typecheck/lint/test, Cargo, Go, pytest) — ändert nichts', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner' } } },
        { name: 'start_erkennen', beschreibung: 'v1460 — erkennen, wie ein Projekt lokal startet (Startdatei, package.json, Procfile, docker-compose; mit_claude: Claude Code nur lesend als Rückfall) — ändert nichts', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner' }, mit_claude: { type: 'boolean', description: 'Rückfall Claude Code (nur lesend, ≤ 0,30 $)' } } },
        { name: 'dev_start', beschreibung: 'v1460 — dev am Gerät starten bzw. neu starten (Startbefehl im Projektordner, abgekoppelt; beendet nur Instanzen dieses Projekts; wartet, bis es antwortet)', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, start: { type: 'string', description: 'Startbefehl' }, port: { type: 'number', description: 'Port' }, pruefung: { type: 'string', description: 'Prüfadresse, z. B. /api/status' } } },
        { name: 'test_bereitstellen', beschreibung: 'v1462 — test am Gerät: eigenen Ordner (git worktree) auf den Stand des Zielzweigs bringen, Abhängigkeiten bei Bedarf installieren, .env aus der Umgebung test schreiben — ohne Netz und Token', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Projektordner (Repo)' }, ordner: { type: 'string', description: 'test-Ordner (freigegeben, außerhalb des Projekts)' }, zweig: { type: 'string', description: 'Zielzweig, z. B. main' } } },
        { name: 'dev_stop', beschreibung: 'v1460 — dev am Gerät stoppen (nur die von Alfred gestartete Instanz)', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' } } },
        { name: 'dev_stand', beschreibung: 'v1460 — läuft dev am Gerät, antwortet es, Link und letzte Protokollzeilen', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner' } } },
        { name: 'git_zweig', beschreibung: 'v1455 — Merge-Request-Modus: Zweig alfred/<lauf> im Projekt anlegen bzw. auschecken (ohne Netz, nicht eingecheckte Änderungen bleiben)', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, zweig: { type: 'string', description: 'alfred/<lauf>' } } },
        { name: 'git_aktualisieren', beschreibung: 'v1455 — nach dem Zusammenführen den Zielzweig aus GitLab holen und auschecken (nur Vorspulen; Token nur vom Gehirn, nie im Projekt-Repo)', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' }, zweig: { type: 'string', description: 'Zielzweig, z. B. main' } } },
        { name: 'git_push', beschreibung: 'v1434 — aktuellen Zweig eines Projekts nach origin pushen (Token nur vom Gehirn)', autonomie: 'bestaetigen' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Projektordner (freigegeben)' } } },
        { name: 'projekt_frage', beschreibung: 'Frage zum Projekt an Claude Code im Nur-Lese-Modus (Plan-Modus, ohne Schreib- und Shell-Werkzeuge — kann nichts ändern). Läuft im Hintergrund (≈1 min), die Antwort kommt als Ende-Meldung', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses (freigegeben)' }, frage: { type: 'string', description: 'Die Frage' }, sitzung: { type: 'string', description: 'v1432 — Claude-Code-Sitzung einer früheren Frage (Folgefrage, nur lesend)' } } }, // v1404
        { name: 'projekt_diff', beschreibung: 'Änderungen eines Commits im Projekt: Statistik bzw. Diff einer Datei — nur lesend', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses' }, commit: { type: 'string', description: 'Commit-Kennung' }, datei: { type: 'string', description: 'Optional: relativer Dateipfad für den Diff dieser Datei' } } }, // v1417
        { name: 'projekt_lesen', beschreibung: 'Bestand eines Projektordners nur lesend: README, Paket und Skripte, Struktur (Tiefe 2), letzte Commits — für Projekte (project_agent) und Fragen zum Stand', autonomie: 'auto' as const, parameter: { projekt: { type: 'string', description: 'Absoluter Pfad des Projektverzeichnisses (freigegeben, lesend)' } } }, // v1398
        { name: 'auftrag_stand', beschreibung: 'Stand eines laufenden oder beendeten Auftrags: läuft noch?, Dauer, letzte Protokollzeilen', autonomie: 'auto' as const, parameter: { id: { type: 'string', description: 'Auftrags-Kennung aus auftrag_starten' } } },
        { name: 'auftrag_ergebnis', beschreibung: 'Ergebnis eines beendeten Auftrags (Zusammenfassung von Claude Code, Kosten, Dauer)', autonomie: 'auto' as const, parameter: { id: { type: 'string', description: 'Auftrags-Kennung' } } },
        { name: 'auftraege', beschreibung: 'Liste der letzten Aufträge auf diesem Gerät mit Status', autonomie: 'auto' as const },
        { name: 'auftrag_abbrechen', beschreibung: 'Bricht einen laufenden Auftrag ab', autonomie: 'bestaetigen' as const, parameter: { id: { type: 'string', description: 'Auftrags-Kennung' } } },
      ] : []),
      ...(kameraVerfuegbar() ? [ // v1328 — auch Windows (WinRT MediaCapture) und Linux (ffmpeg/fswebcam)
        { name: 'foto', beschreibung: 'Nimmt ein Foto mit der Kamera dieses Geräts auf (macOS über Photo Booth mit 3 s Countdown, Windows über die Windows-Kamera, Linux über ffmpeg/fswebcam) und liefert es dem Owner als Bild — für „mach ein Foto mit der Kamera", „Kamerabild". Nicht für Bildschirmfotos (dafür bildschirm).', autonomie: 'bestaetigen' as const },
      ] : []),
      // v1292 — Office über COM (nur Windows mit klassischem Outlook-Profil bzw. Excel): Schnittstelle statt Oberfläche
      ...(outlookVorhanden() ? [
        { name: 'outlook_mails', beschreibung: 'Liest Outlook auf diesem Gerät: ohne id die neuesten Mails des Posteingangs (Absender, Betreff, Vorschau; optional nur ungelesen, Suchtext, Ordner), mit id eine Mail vollständig', autonomie: 'auto' as const, parameter: { id: { type: 'string', description: 'EntryID aus der Liste → ganze Mail lesen' }, anzahl: { type: 'number', description: 'Anzahl (Standard 15, max 50)' }, ungelesen: { type: 'boolean', description: 'nur ungelesene' }, suche: { type: 'string', description: 'Text in Betreff oder Absender' }, ordner: { type: 'string', description: 'posteingang (Standard), entwuerfe, gesendet' } } },
        { name: 'outlook_entwurf', beschreibung: 'Legt in Outlook einen Mail-Entwurf an (neu oder Antwort auf id) — gespeichert und geöffnet, NICHT gesendet. Senden ist ein eigener Schritt (outlook_senden).', autonomie: 'bestaetigen' as const, parameter: { an: { type: 'string', description: 'Empfänger (bei Antwort leer lassen)' }, betreff: { type: 'string', description: 'Betreff' }, text: { type: 'string', description: 'Mailtext' }, cc: { type: 'string', description: 'CC (optional)' }, antwortAuf: { type: 'string', description: 'EntryID der Mail, auf die geantwortet wird (optional)' }, anhaenge: { type: 'string', description: 'Dateipfade aus freigegebenen Verzeichnissen, durch ; getrennt (optional)' } } },
        { name: 'outlook_senden', beschreibung: 'Sendet einen vorhandenen Outlook-Entwurf (id aus outlook_entwurf oder Ordner entwuerfe)', autonomie: 'bestaetigen' as const, parameter: { id: { type: 'string', description: 'EntryID des Entwurfs' } } },
        { name: 'outlook_termine', beschreibung: 'Liest Termine aus dem Outlook-Kalender dieses Geräts (Standard: heute bis in 7 Tagen, Serien aufgelöst)', autonomie: 'auto' as const, parameter: { von: { type: 'string', description: 'Datum JJJJ-MM-TT (Standard heute)' }, bis: { type: 'string', description: 'Datum JJJJ-MM-TT (Standard heute + 7)' }, anzahl: { type: 'number', description: 'max. Anzahl (Standard 40)' } } },
        { name: 'outlook_termin_anlegen', beschreibung: 'Legt einen Termin im Outlook-Kalender an (gespeichert; Einladungen an Teilnehmer werden NICHT versendet)', autonomie: 'bestaetigen' as const, parameter: { betreff: { type: 'string', description: 'Betreff' }, start: { type: 'string', description: 'Beginn JJJJ-MM-TT HH:MM' }, ende: { type: 'string', description: 'Ende JJJJ-MM-TT HH:MM' }, ort: { type: 'string', description: 'Ort (optional)' }, text: { type: 'string', description: 'Notiz (optional)' }, teilnehmer: { type: 'string', description: 'Teilnehmer-Adressen, durch ; getrennt (optional)' } } },
      ] : []),
      ...(excelVorhanden() ? [
        { name: 'excel_lesen', beschreibung: 'Liest einen Bereich aus einer Excel-Datei in einem freigegebenen Verzeichnis (unsichtbar, nur lesend; max. 200 Zeilen × 30 Spalten)', autonomie: 'auto' as const, parameter: { datei: { type: 'string', description: 'Pfad der .xlsx' }, blatt: { type: 'string', description: 'Blattname (Standard erstes Blatt)' }, bereich: { type: 'string', description: 'z. B. A1:F20 (Standard: benutzter Bereich)' } } },
        { name: 'excel_schreiben', beschreibung: 'Schreibt einen Wert in eine Zelle einer Excel-Datei in einem freigegebenen Verzeichnis mit Schreibrecht und speichert', autonomie: 'bestaetigen' as const, parameter: { datei: { type: 'string', description: 'Pfad der .xlsx' }, blatt: { type: 'string', description: 'Blattname (optional)' }, zelle: { type: 'string', description: 'z. B. B7' }, wert: { type: 'string', description: 'Wert oder Formel (=SUMME(…))' } } },
      ] : []),
    ],
    sinne: ['leerlauf', 'fenster', 'akku'], // v1237
  };
}

/** v1237 — Sinne alle 60 s an das Gehirn. */
export const SINNE_INTERVALL_MS = 60_000;

type Ergebnis = { success: boolean; data?: unknown; display?: string; error?: string };

// v1276 — Bedienen (Stufe A): ein Zustand je Satellit (letzte Element-Karte, Notbremse)
let bedienung: Bedienung | undefined;
// v1281 — Geometrie des letzten Bildschirmfotos (für klicken_bei: Fotokoordinaten → Bildschirm)
let letztesFoto: { region: { x: number; y: number; w: number; h: number }; skala: number; zeit: number; breite: number; hoehe: number } | undefined;
function bedienen(k: GeraetKonfig): Bedienung {
  if (!bedienung) bedienung = new Bedienung(k.gesperrteFenster ?? GESPERRTE_FENSTER_STANDARD);
  return bedienung;
}

/**
 * v1274 — Entkoppeln: Kopplung (geraet.json), installierte Versionen (~/.alfred/cli) und den Autostart-Dienst entfernen,
 * dann beenden. Reihenfolge: erst die Dateien, dann der Dienst — der Dienst-Stopp kann diesen Prozess selbst beenden.
 */
export function entkoppleLokal(): string[] {
  const schritte: string[] = [];
  try { if (existsSync(konfigPfad())) { rmSync(konfigPfad(), { force: true }); schritte.push('Kopplung entfernt (geraet.json)'); } } catch (err) { schritte.push(`geraet.json nicht entfernt: ${(err as Error).message}`); }
  try { if (existsSync(cliOrdner())) { rmSync(cliOrdner(), { recursive: true, force: true }); schritte.push('installierte Versionen entfernt (~/.alfred/cli)'); } } catch (err) { schritte.push(`~/.alfred/cli nicht entfernt: ${(err as Error).message}`); }
  try { schritte.push(entferneDienst()); } catch (err) { schritte.push(`Dienst nicht entfernt: ${(err as Error).message}`); }
  return schritte;
}

/** v1491 — weitere Namen, unter denen Modelle den Projektordner übergeben (Realfall 16.10.: `cwd`) */
const PROJEKT_ERSATZ = ['cwd', 'ordner', 'projektordner', 'arbeitsverzeichnis', 'workdir', 'working_directory'];

/** v1318 — erster nicht-leerer String unter mehreren Parameternamen (das Modell schreibt „pfad", „ziel", „datei" statt „path"). */
/**
 * v1498 — Frage zum Projekt: keine feste Kostengrenze mehr (Owner-Regel 16.10., Realfall 19.10.: Abbruch nach 0,95 $
 * ohne Antwort). Eine Grenze gibt es nur, wenn der Owner eine nennt (budget_usd, höchstens 50). Titel = Frage des Owners.
 */
export function frageOptionen(params: Record<string, unknown>, frage: string): { titel: string; budget?: number } {
  const budget = typeof params.budget_usd === 'number' && params.budget_usd > 0 ? Math.min(params.budget_usd, 50) : undefined;
  const titel = String(params.titel ?? '').trim() || frage;
  return budget ? { titel, budget } : { titel };
}

export function pfadVon(params: Record<string, unknown>, ...namen: string[]): string {
  for (const n of namen) { const v = params[n]; if (typeof v === 'string' && v.trim()) return v.trim(); }
  return '';
}

/**
 * v1382 (R1) — Ende eines Claude-Code-Auftrags ans Gehirn melden. Gesendet wird über die gerade offene Verbindung; ohne
 * Verbindung bleibt der Auftrag ungemeldet und wird nach dem nächsten Willkommen nachgereicht (offeneEndmeldungen).
 */
let gehirnSende: ((n: Record<string, unknown>) => boolean) | undefined;
let endeWaechter: ReturnType<typeof setInterval> | undefined; // v1394
let autostartWaechter: ReturnType<typeof setInterval> | undefined; // v1462
let sinneSofort: (() => void) | undefined; // v1411
/** v1490 — in diesem Prozess schon gemeldete Enden: Ende-Rückruf und Minuten-Wächter trafen sich (Realfall 16.10. 20:03:49, zwei Meldungen) */
const gemeldetImProzess = new Set<string>();
function meldeAuftragEnde(m: AuftragMeta, erg: AuftragErgebnis, log?: (t: string) => void): void {
  beendeFortschritt(m.id); // v1418
  if (m.gemeldet || gemeldetImProzess.has(m.id)) return;
  try {
    if (gehirnSende?.(endeEreignis(m, erg))) { gemeldetImProzess.add(m.id); markiereGemeldet(m.id); log?.(`Auftrag ${m.id} (${m.status}) ans Gehirn gemeldet`); }
  } catch (err) { log?.(`Ende von Auftrag ${m.id} nicht gemeldet: ${(err as Error).message}`); }
}

export async function fuehreAus(k: GeraetKonfig, aktion: string, params: Record<string, unknown>): Promise<Ergebnis> {
  const frei = k.freigegebeneVerzeichnisse;
  const lesbar = [...frei, ...(k.nurLesen ?? [])]; // v1272 — Leserecht: freigegebene plus nur-lesen
  heimInParams(params); // v1303 — „~/Downloads" → Home-Verzeichnis, sonst scheitert die Rechteprüfung an der Tilde
  switch (aktion) {
    // v1276 — Bedienen Stufe A
    case 'fenster_lesen': {
      const karte = await bedienen(k).fensterLesen(params.titel ? String(params.titel) : undefined);
      return { success: true, data: { fenster: karte.fenster, programm: karte.programm, karte: karte.hash, elemente: karte.elemente.map(e => ({ nr: e.nr, typ: e.typ, name: e.name, wert: e.wert ?? undefined, zustand: e.zustand ?? undefined, passwort: e.passwort || undefined })) }, display: Bedienung.formatiere(karte) };
    }
    case 'element_klicken': {
      const r = await bedienen(k).klicken(Number(params.nr));
      return { success: true, data: { nr: r.element.nr, name: r.element.name, wie: r.wie, fenster: r.fenster }, display: `Betätigt: ${r.element.nr}. [${r.element.typ}] ${r.element.name} (${r.wie}) — Fenster jetzt „${r.fenster}". Karte verfallen: fenster_lesen vor dem nächsten Schritt.` };
    }
    case 'tippen': {
      const r = await bedienen(k).tippen(Number(params.nr), String(params.text ?? ''), params.enter === true || params.enter === 'true');
      return { success: true, data: { nr: r.element.nr, name: r.element.name, wie: r.wie, fenster: r.fenster }, display: `Getippt in ${r.element.nr}. [${r.element.typ}] ${r.element.name} (${r.wie}). Karte verfallen: fenster_lesen vor dem nächsten Schritt.` };
    }
    case 'klicken_bei': {
      if (!letztesFoto || Date.now() - letztesFoto.zeit > 60_000) return { success: false, error: 'Kein frisches Bildschirmfoto (höchstens 60 s alt) — erst bildschirm, dann klicken_bei' };
      const px = Number(params.x), py = Number(params.y);
      if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px > letztesFoto.breite || py > letztesFoto.hoehe) return { success: false, error: `x/y müssen im Foto liegen (0–${letztesFoto.breite} × 0–${letztesFoto.hoehe})` };
      const sx = letztesFoto.region.x + px * letztesFoto.skala, sy = letztesFoto.region.y + py * letztesFoto.skala;
      const r = await bedienen(k).klickenBei(sx, sy, params.doppelt === true || params.doppelt === 'true', await aktivesFensterTitel());
      letztesFoto = undefined; // nach dem Klick ist das Foto veraltet
      return { success: true, data: r, display: `Geklickt bei Foto (${Math.round(px)}, ${Math.round(py)}) = Bildschirm (${r.x}, ${r.y}). Neues Foto zur Kontrolle machen.` };
    }
    case 'taste': {
      const keys = await bedienen(k).taste(String(params.kombi ?? ''));
      return { success: true, data: { kombi: params.kombi, sendkeys: keys }, display: `Taste ${String(params.kombi)} gesendet. Karte verfallen: fenster_lesen vor dem nächsten Schritt.` };
    }
    // v1292 — Office über COM
    case 'outlook_mails': {
      if (params.id) {
        const m = await outlookMailLesen(String(params.id));
        return { success: true, data: m, display: `Mail auf ${k.name}: Von ${m.von} · ${m.datum}\nAn: ${m.an}${m.cc ? ` · CC: ${m.cc}` : ''}\nBetreff: ${m.betreff}${m.anhaenge.length ? `\nAnhänge: ${m.anhaenge.join(', ')}` : ''}\n\n${m.text}${m.gekuerzt ? '\n[… gekürzt]' : ''}` };
      }
      const ordner = ['posteingang', 'entwuerfe', 'gesendet'].includes(String(params.ordner)) ? String(params.ordner) as 'posteingang' | 'entwuerfe' | 'gesendet' : 'posteingang';
      const r = await outlookPosteingang({ anzahl: Number(params.anzahl) || undefined, ungelesen: params.ungelesen === true || params.ungelesen === 'true', suche: params.suche ? String(params.suche) : undefined, ordner });
      const zeile = (m: { id: string; datum: string; von: string; betreff: string; ungelesen: boolean; anhaenge: number; vorschau?: string }) => `- ${m.ungelesen ? '● ' : ''}${m.datum.slice(0, 16).replace('T', ' ')} ${m.von} — ${m.betreff}${m.anhaenge ? ` [${m.anhaenge} Anh.]` : ''} (id ${m.id.slice(-12)})`;
      return { success: true, data: r, display: `${r.ordner} auf ${k.name}: ${r.gesamt} Mails, ${r.ungelesen} ungelesen — ${r.mails.length} gezeigt:\n${r.mails.map(zeile).join('\n') || '(keine)'}\nGanze Mail: outlook_mails mit id (volle EntryID in data).` };
    }
    case 'outlook_entwurf': {
      const anhaenge = params.anhaenge ? String(params.anhaenge).split(';').map(p => p.trim()).filter(Boolean) : [];
      for (const p of anhaenge) if (!istPfadErlaubt(p, lesbar)) return { success: false, error: `Anhang nicht in einem freigegebenen Verzeichnis: ${p}` };
      const r = await outlookEntwurf({ an: String(params.an ?? ''), betreff: String(params.betreff ?? ''), text: String(params.text ?? ''), cc: params.cc ? String(params.cc) : undefined, antwortAuf: params.antwortAuf ? String(params.antwortAuf) : undefined, anhaenge });
      return { success: true, data: r, display: `Entwurf in Outlook angelegt und geöffnet: „${r.betreff}" an ${r.an || '(kein Empfänger)'} — NICHT gesendet. Senden: outlook_senden mit id ${r.id}` };
    }
    case 'outlook_senden': {
      if (!params.id) return { success: false, error: 'id des Entwurfs fehlt' };
      const r = await outlookSenden(String(params.id));
      return r.gesendet ? { success: true, data: r, display: `Gesendet: „${r.betreff}" an ${r.an}` } : { success: false, error: `Nicht gesendet: „${r.betreff}" (schon gesendet oder kein Entwurf)` };
    }
    case 'outlook_termine': {
      const r = await outlookTermine({ von: params.von ? String(params.von) : undefined, bis: params.bis ? String(params.bis) : undefined, anzahl: Number(params.anzahl) || undefined });
      const zeile = (t: { start: string; ende: string; betreff: string; ort: string; ganztags: boolean }) => `- ${t.ganztags ? t.start.slice(0, 10) + ' ganztags' : t.start.slice(0, 16).replace('T', ' ') + '–' + t.ende.slice(11, 16)} ${t.betreff}${t.ort ? ` (${t.ort})` : ''}`;
      return { success: true, data: r, display: `Termine ${r.von} bis ${r.bis} auf ${k.name} (${r.termine.length}):\n${r.termine.map(zeile).join('\n') || '(keine)'}` };
    }
    case 'outlook_termin_anlegen': {
      if (!params.betreff || !params.start || !params.ende) return { success: false, error: 'betreff, start und ende sind nötig' };
      const r = await outlookTerminAnlegen({ betreff: String(params.betreff), start: String(params.start), ende: String(params.ende), ort: params.ort ? String(params.ort) : undefined, text: params.text ? String(params.text) : undefined, teilnehmer: params.teilnehmer ? String(params.teilnehmer) : undefined });
      return { success: true, data: r, display: `Termin angelegt: „${r.betreff}" ${r.start.replace('T', ' ')} bis ${r.ende.slice(11, 16)}` };
    }
    case 'excel_lesen': {
      const datei = String(params.datei ?? '');
      if (!istPfadErlaubt(datei, lesbar)) return { success: false, error: `Datei nicht in einem freigegebenen Verzeichnis: ${datei}` };
      const r = await excelLesen({ datei, blatt: params.blatt ? String(params.blatt) : undefined, bereich: params.bereich ? String(params.bereich) : undefined });
      return { success: true, data: r, display: `${path.basename(datei)} · Blatt ${r.blatt} · ${r.bereich}${r.gekuerzt ? ' (gekürzt)' : ''}:\n${r.zeilen.map(z => z.join(' | ')).join('\n')}` };
    }
    case 'excel_schreiben': {
      const datei = String(params.datei ?? '');
      if (!istPfadErlaubt(datei, frei)) return { success: false, error: `Datei nicht in einem Verzeichnis mit Schreibrecht: ${datei}` };
      if (!params.zelle) return { success: false, error: 'zelle fehlt' };
      const r = await excelSchreiben({ datei, blatt: params.blatt ? String(params.blatt) : undefined, zelle: String(params.zelle), wert: String(params.wert ?? '') });
      return { success: true, data: r, display: `${path.basename(datei)} · ${r.blatt}!${r.zelle} = ${r.wert} (gespeichert)` };
    }
    // v1275 — Systembenachrichtigungen
    case 'benachrichtigungen': {
      const l = await benachrichtigungen(Number(params.stunden ?? 24) || 24, Number(params.anzahl ?? 20) || 20);
      const zeile = (b: { app: string; zeit: string; titel?: string; text: string }) => `- ${new Date(b.zeit).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} ${b.app}: ${b.titel ? `${b.titel} — ` : ''}${b.text}`;
      return { success: true, data: { benachrichtigungen: l }, display: l.length ? `Benachrichtigungen auf ${k.name} (${l.length}):\n${l.map(zeile).join('\n')}` : `Keine Benachrichtigungen im Zeitraum auf ${k.name}` };
    }
    // v1273 — Zwischenablage
    case 'zwischenablage_lesen': {
      const z = await zwischenablageLesen();
      if (!z.text) return { success: true, data: { text: '', leer: true }, display: `Die Zwischenablage auf ${k.name} enthält keinen Text` };
      return { success: true, data: { text: z.text, zeichen: z.text.length, gekuerzt: z.gekuerzt }, display: `Zwischenablage auf ${k.name} (${z.text.length} Zeichen${z.gekuerzt ? `, auf ${ZWISCHENABLAGE_MAX_ZEICHEN} gekürzt` : ''}):\n${z.text}` };
    }
    case 'zwischenablage_setzen': {
      const text = String(params.text ?? '');
      if (!text) return { success: false, error: 'text fehlt' };
      await zwischenablageSetzen(text);
      return { success: true, data: { zeichen: text.length }, display: `${text.length} Zeichen in die Zwischenablage auf ${k.name} gelegt` };
    }
    // v1272 — Freigaben aus dem Chat pflegen (Spec §17 Punkt 3)
    case 'freigaben': {
      const zeilen = [...frei.map(p => `- ${p} (lesen + schreiben)`), ...(k.nurLesen ?? []).map(p => `- ${p} (nur lesen)`)];
      return { success: true, data: { schreiben: frei, lesen: k.nurLesen ?? [] }, display: zeilen.length ? `Freigaben auf ${k.name}:\n${zeilen.join('\n')}` : `Keine Freigaben auf ${k.name}` };
    }
    case 'freigabe_aendern': {
      const roh = String(params.pfad ?? '').trim();
      const recht = String(params.recht ?? 'lesen');
      if (!roh) return { success: false, error: 'pfad fehlt' };
      if (!['lesen', 'schreiben', 'keins'].includes(recht)) return { success: false, error: 'recht muss lesen, schreiben oder keins sein' };
      const pfad = path.resolve(roh.startsWith('~') ? path.join(os.homedir(), roh.slice(1)) : roh);
      if (recht !== 'keins') {
        try { if (!statSync(pfad).isDirectory()) return { success: false, error: `Kein Verzeichnis: ${pfad}` }; } catch { return { success: false, error: `Verzeichnis nicht gefunden: ${pfad}` }; }
      }
      const gleich = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
      k.freigegebeneVerzeichnisse = k.freigegebeneVerzeichnisse.filter(p => !gleich(path.resolve(p), pfad));
      k.nurLesen = (k.nurLesen ?? []).filter(p => !gleich(path.resolve(p), pfad));
      if (recht === 'schreiben') k.freigegebeneVerzeichnisse.push(pfad);
      if (recht === 'lesen') k.nurLesen.push(pfad);
      speichereKonfig(k);
      const text = recht === 'keins' ? `Freigabe entfernt: ${pfad}` : `Freigegeben (${recht === 'schreiben' ? 'lesen + schreiben' : 'nur lesen'}): ${pfad}`;
      return { success: true, data: { pfad, recht, schreiben: k.freigegebeneVerzeichnisse, lesen: k.nurLesen }, display: `${text} — gilt sofort auf ${k.name}` };
    }
    case 'liste': {
      const p = pfadVon(params, 'path', 'pfad', 'ordner', 'verzeichnis'); // v1318 — Realfall Mac 09.10.: Modell schickte „pfad", Fehler hieß „Pfad nicht freigegeben: ."
      if (!p) return { success: false, error: 'Kein Pfad angegeben — Parameter "path" (z. B. /Users/madh/Downloads)' };
      if (!istPfadErlaubt(p, lesbar)) return { success: false, error: `Pfad nicht freigegeben: ${p}. Lesbar: ${lesbar.join(', ')}` };
      const eintraege = readdirSync(p).slice(0, 200).map(n => { try { const s = statSync(path.join(p, n)); return { name: n, typ: s.isDirectory() ? 'ordner' : 'datei', groesse: s.size, geaendert: s.mtime.toISOString() }; } catch { return { name: n, typ: '?' }; } });
      // v1255 — Größe und Datum stehen in der Anzeige (Owner-Fall Mac: „die drei kleinsten Dateien" löste sonst eine Shell aus)
      const groesseText = (b: number) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`;
      return { success: true, data: { path: p, eintraege }, display: `${p}: ${eintraege.length} Einträge (Name · Größe · geändert)\n` + eintraege.slice(0, 80).map(e => `- ${e.typ === 'ordner' ? '📁' : '📄'} ${e.name}${e.typ === 'datei' ? ` · ${groesseText(e.groesse ?? 0)}` : ''}${e.geaendert ? ` · ${e.geaendert.slice(0, 10)}` : ''}`).join('\n') };
    }
    case 'oeffnen': {
      const ziel = pfadVon(params, 'path', 'url', 'pfad', 'ziel', 'datei'); // v1318 Aliase
      if (!ziel) return { success: false, error: 'Kein Ziel angegeben — Parameter "path" (Datei/Ordner) oder "url"' };
      const istUrl = /^https?:\/\//i.test(ziel);
      if (!istUrl && !istPfadErlaubt(ziel, lesbar)) return { success: false, error: `Pfad nicht freigegeben: ${ziel}. Lesbar: ${lesbar.join(', ')}` };
      const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', ziel]] as const
        : process.platform === 'darwin' ? ['open', [ziel]] as const
        : ['xdg-open', [ziel]] as const;
      await new Promise<void>((resolve, reject) => { const c = spawn(cmd[0], [...cmd[1]], { detached: true, stdio: 'ignore', shell: false }); c.on('error', reject); c.on('spawn', () => { c.unref(); resolve(); }); });
      return { success: true, data: { ziel }, display: `Geöffnet auf ${k.name}: ${ziel}` };
    }
    // v1342 — Aufträge an Claude Code (Druckmodus, abgekoppelt); Stand und Ergebnis werden abgefragt (auftrag_stand/auftrag_ergebnis)
    case 'auftrag_starten': {
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      const auftrag = String(params.auftrag ?? params.spezifikation ?? params.text ?? '').trim();
      if (!projekt) return { success: false, error: 'projekt fehlt (absoluter Pfad eines freigegebenen Verzeichnisses)' };
      if (!auftrag) return { success: false, error: 'auftrag fehlt (Spezifikation als Text)' };
      if (!istPfadErlaubt(projekt, frei)) return { success: false, error: `Projektverzeichnis nicht freigegeben (Schreibrecht nötig): ${projekt}. Mit Schreibrecht: ${frei.join(', ')}` };
      { const c = neuInCloud(projekt, k); if (c) return { success: false, error: c }; } // v2053
      try {
        const maxK = Number(params.max_kosten_usd);
        const m = auftragStartenMitFortschritt({ projekt, auftrag, titel: params.titel ? String(params.titel) : undefined, beiEnde: (meta, erg) => meldeAuftragEnde(meta, erg), ...(Number.isFinite(maxK) && maxK > 0 ? { maxKostenUsd: Math.min(maxK, 100) } : {}), ...(params.git_uebernehmen === true ? { gitUebernehmen: true } : {}), ...(params.sudo_sperre === true || k.sudoSperre ? { sudoSperre: true } : {}), ...(params.autopilot === true ? { autopilot: true } : {}), ...(protokollAngabe(params.protokoll) ? { protokoll: protokollAngabe(params.protokoll) } : {}) }); // v1382 R1, v1394 Budget, v1397 Git, v1409 sudo-Sperre (Projekt oder Gerät), v1425 Protokoll
        return { success: true, data: { id: m.id, titel: m.titel, projekt: m.projekt, start: m.start, auftragDatei: m.auftragDatei, ...(m.git ? { git: m.git } : {}) }, display: `Auftrag ${m.id} („${m.titel}") auf ${k.name} gestartet in ${m.projekt}${m.gitAngelegt ? ' (neues Verzeichnis, als Git-Repository angelegt)' : ''}. Läuft im Hintergrund; Stand mit auftrag_stand ${m.id}, Ergebnis mit auftrag_ergebnis ${m.id}.` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    // v1410 R3c — Installieren: feste Quelle, geprüfter Paketname, ohne Shell; Bestätigung kommt vom Gehirn (Geräteaktion „bestaetigen" bzw. Projektfrage)
    case 'installieren': {
      const pr = pruefeInstallation(params.quelle, params.paket);
      if (typeof pr === 'string') return { success: false, error: pr };
      const pipx = pr.quelle === 'pip' && spawnPipx();
      const r = await installieren(pr.quelle, pr.paket, { pipx });
      umgebungNeu(); // Umgebung beim nächsten Lesen frisch
      return r.ok
        ? { success: true, data: { quelle: pr.quelle, paket: pr.paket, exit: r.exit }, display: `✅ ${pr.paket} installiert (${pr.quelle}) auf ${k.name}.\n${r.ausgabe.trim().split('\n').slice(-5).join('\n')}` }
        : { success: false, error: `Installation von ${pr.paket} (${pr.quelle}) fehlgeschlagen (Exit ${r.exit ?? '–'}): ${r.ausgabe.trim().slice(-800)}` };
    }
    case 'testflight_hochladen':
    case 'testflight_verschluesselung':
    case 'testflight_stand': { // v2034
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Projektverzeichnis nicht freigegeben (Schreibrecht nötig) oder fehlt: ${projekt ?? '-'}` };
      const archiv = String(params.archiv ?? '');
      try {
        if (aktion === 'testflight_stand') {
          const s = await testflightStand(projekt, archiv);
          return { success: true, data: s, display: `${s.info.bundle} ${s.info.version} (${s.info.build}): ${s.stand}` };
        }
        if (aktion === 'testflight_verschluesselung') { // v2037
          const v = await testflightVerschluesselung(projekt, archiv);
          return { success: true, data: v, display: v.angabe === 'uebernommen' ? `Verschlüsselungsangabe von Build ${v.ausBuild} übernommen` : v.angabe === 'vorhanden' ? 'Verschlüsselungsangabe ist schon vorhanden' : 'Noch keine frühere Angabe zur Verschlüsselung — in App Store Connect einmal beantworten' };
        }
        const r = await testflightHochladen(projekt, archiv);
        return r.ok ? { success: true, data: { info: r.info, stand: r.stand }, display: `${r.info!.bundle} ${r.info!.version} (${r.info!.build}) bei Apple: ${r.stand}` } : { success: false, error: r.owner ?? r.fehler ?? 'unbekannt', data: { ...(r.info ? { info: r.info } : {}), ...(r.owner ? { owner: r.owner } : {}), ...(r.wiederholen ? { wiederholen: true } : {}) } };
      } catch (err) { return { success: false, error: (err as Error).message.slice(0, 1000), ...(err instanceof AscFehler && err.art === 'netz' ? { data: { wiederholen: true } } : {}) }; }
    }
    // v1404 — Frage zum Projekt: Claude Code nur lesend (Plan-Modus + gesperrte Schreib-/Shell-Werkzeuge), Kosten je Frage gedeckelt
    case 'projekt_protokoll': { // v1425 — Etappenbericht ins Projekt (an: mit committen)
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Projektverzeichnis nicht freigegeben (Schreibrecht nötig) oder fehlt: ${projekt ?? '-'}` };
      const lauf = String(params.lauf ?? ''); const nr = Number(params.nr); const bericht = String(params.bericht ?? '');
      if (!lauf || !Number.isFinite(nr) || !bericht) return { success: false, error: 'lauf, nr und bericht nötig' };
      try {
        const r = protokollSchreiben(projekt, { lauf, nr, an: params.an !== false, bericht, nachricht: String(params.nachricht ?? `docs(alfred): Protokoll Etappe ${nr} (${lauf})`) });
        return { success: true, data: r, display: `Protokoll ${r.pfad}${r.commit ? ` committet (${r.commit})` : r.hinweis ? ` — ${r.hinweis}` : ''}` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    case 'projekt_anhaenge': { // v1424 — Anhänge des Owners für Claude Code (Frage/Weiterarbeit)
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Projektverzeichnis nicht freigegeben (Schreibrecht nötig) oder fehlt: ${projekt ?? '-'}` };
      let inhalt = typeof params.inhaltBase64 === 'string' ? Buffer.from(params.inhaltBase64, 'base64') : undefined;
      if (!inhalt && typeof params.downloadId === 'string') { // v2047 — über 8 MB blockweise
        const groesse = Number(params.groesse ?? 0);
        if (!groesse || groesse > TRANSFER_GROSS_MAX_BYTES) return { success: false, error: 'Größe fehlt oder zu groß' };
        inhalt = await vomServerHolen(k, params.downloadId, groesse, Number(params.blockGroesse ?? 0));
      }
      if (!inhalt || inhalt.length === 0) return { success: false, error: 'Kein Inhalt' };
      if (inhalt.length > TRANSFER_GROSS_MAX_BYTES) return { success: false, error: 'Datei zu groß' };
      if (typeof params.sha256 === 'string' && sha256Hex(inhalt) !== params.sha256) return { success: false, error: 'Prüfsumme stimmt nicht' };
      try {
        const rel = anhangInsProjekt(projekt, String(params.ordner ?? ''), sichererDateiname(params.dateiName), inhalt, eindeutigerName);
        return { success: true, data: { pfad: rel, groesse: inhalt.length }, display: `Anhang abgelegt: ${rel}` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    case 'env_schluessel': { // v1443 B15 — nur lesend, nur Schlüsselnamen
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, lesbar) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const keys = envSchluessel(projekt);
      return { success: true, data: { keys }, display: `${keys.length} Umgebungs-Schlüssel erkannt` };
    }
    // v1434 B13 — Git-Teil: holen und pushen; Token nur als Kopfzeile für diesen Aufruf (nie in Befehlszeile, Konfig oder Log)
    case 'git_holen': {
      const ziel = pfadVon(params, 'ziel', 'pfad', 'projekt', 'verzeichnis');
      if (!ziel) return { success: false, error: 'ziel fehlt (absoluter Ordner)' };
      if (!istPfadErlaubt(ziel, frei)) return { success: false, error: `Verzeichnis nicht freigegeben (Schreibrecht nötig): ${ziel}` };
      { const c = neuInCloud(ziel, k); if (c) return { success: false, error: c }; } // v2053
      const r = await gitHolen(String(params.url ?? ''), ziel, typeof params.token === 'string' && params.token ? params.token : undefined);
      return r.ok ? { success: true, data: { branch: r.branch, sha: r.sha, ziel }, display: `Geholt: ${r.text} (Zweig ${r.branch}${r.sha ? `, ${r.sha}` : ''})` } : { success: false, error: r.fehler };
    }
    case 'git_remote': { // v1444
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await gitRemoteSetzen(projekt, typeof params.url === 'string' && params.url.trim() ? params.url.trim() : undefined);
      return r.ok ? { success: true, display: r.text } : { success: false, error: r.fehler };
    }
    case 'pruefung_erkennen': { // v1485 F2 — nur lesend
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, lesbar) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const e = pruefBefehleErkennen(projekt);
      return { success: true, data: e, display: e.befehle.length ? `${e.befehle.join(', ')} (aus ${e.quelle})` : e.hinweise.join('; ') };
    }
    case 'start_erkennen': { // v1460 — nur lesend
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, lesbar) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      let e = startErkennen(projekt);
      if (!e.gefunden && params.mit_claude === true) e = await startErkennenClaude(projekt);
      return { success: true, data: e, display: e.gefunden ? `${e.angabe!.dienst ? `Start: ${e.angabe!.start}${e.angabe!.port ? `, Port ${e.angabe!.port}` : ''}${e.angabe!.pruefung ? `, Prüfadresse ${e.angabe!.pruefung}` : ''}` : 'kein Dienst'} (${e.hinweise.join('; ')})` : `Nicht erkannt: ${e.hinweise.join('; ')}` };
    }
    case 'dev_start': { // v1460
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben (Schreibrecht nötig) oder fehlt: ${projekt}` };
      const a = startAngabePruefen({ dienst: true, start: params.start, port: params.port, pruefung: params.pruefung });
      if (!a?.start) return { success: false, error: 'start fehlt oder ungültig (ein Befehl ohne Zeilenumbruch, Port 1–65535, Prüfadresse ab /)' };
      const r = await devStarten(projekt, a);
      return r.ok ? { success: true, data: { pid: r.pid, url: r.url }, display: r.text } : { success: false, error: `${r.fehler}${r.log ? `\n--- dev.log (Ende) ---\n${r.log}` : ''}` };
    }
    case 'test_bereitstellen': { // v1462
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      const ordner = pfadVon(params, 'ordner', 'ziel');
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Projektordner nicht freigegeben oder fehlt: ${projekt}` };
      if (!ordner || !istPfadErlaubt(ordner, frei)) return { success: false, error: `test-Ordner nicht freigegeben (Schreibrecht nötig): ${ordner}` };
      const einrichten = Array.isArray(params.einrichten) ? (params.einrichten as unknown[]).map(String).filter(x => x.trim() && x.length <= 300 && !/[\r\n\0]/.test(x)).slice(0, 5) : undefined; // v1464
      const r = await testBereitstellen(projekt, ordner, String(params.zweig ?? ''), typeof params.env === 'string' ? params.env : undefined, einrichten?.length ? einrichten : undefined);
      return r.ok ? { success: true, data: { sha: r.sha, zweig: r.zweig, neu: r.neu, installiert: r.installiert }, display: r.text } : { success: false, error: r.fehler };
    }
    case 'dev_stop': { // v1460
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await devStoppen(projekt);
      return { success: r.ok, ...(r.ok ? { display: r.text } : { error: r.text }) };
    }
    case 'dev_stand': { // v1460
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, lesbar) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await devStand(projekt);
      return { success: true, data: r, display: r.laeuft ? `dev läuft (PID ${r.pid})${r.url ? `: ${r.url}` : r.hinweis ? ` — ${r.hinweis}` : r.antwortet === false ? ' — antwortet nicht' : ''}` : 'dev läuft nicht' };
    }
    case 'git_zweig': { // v1455
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await gitZweig(projekt, String(params.zweig ?? ''));
      return r.ok ? { success: true, data: { zweig: r.zweig, vorher: r.vorher, neu: r.neu }, display: `Zweig ${r.zweig} ${r.neu ? 'angelegt' : 'ausgecheckt'} (vorher ${r.vorher})` } : { success: false, error: r.fehler };
    }
    case 'git_aktualisieren': { // v1455
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await gitAktualisieren(projekt, typeof params.token === 'string' && params.token ? params.token : undefined, typeof params.erwartet === 'string' ? params.erwartet : undefined, String(params.zweig ?? ''));
      return r.ok ? { success: true, data: { zweig: r.zweig, sha: r.sha }, display: `${r.zweig} am Gerät auf dem GitLab-Stand (${r.sha})` } : { success: false, error: r.fehler };
    }
    case 'git_push': {
      const projekt = pfadVon(params, 'projekt', 'pfad', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, frei) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = await gitPush(projekt, typeof params.token === 'string' && params.token ? params.token : undefined, typeof params.erwartet === 'string' ? params.erwartet : undefined, undefined, Array.isArray(params.erlaubteFunde) ? params.erlaubteFunde.map(String) : []); // v1435 nur zum Repo des Projekts
      return r.ok ? { success: true, data: { branch: r.branch, sha: r.sha, remote: r.remote, geprueft: true, ...(r.verdacht ? { verdacht: r.verdacht } : {}) }, display: `Gepusht: ${r.branch} (${r.sha}) → ${r.remote}` } : { success: false, error: r.fehler, ...(r.geheimnisse ? { data: { geheimnisse: r.geheimnisse } } : {}) };
    }
    case 'projekt_frage': {
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      const frage = String(params.frage ?? params.text ?? '').trim().slice(0, 4000);
      if (!projekt) return { success: false, error: 'projekt fehlt (absoluter Pfad)' };
      if (!frage) return { success: false, error: 'frage fehlt' };
      if (!istPfadErlaubt(projekt, lesbar)) return { success: false, error: `Verzeichnis nicht freigegeben: ${projekt}` };
      try {
        const sitzung = typeof params.sitzung === 'string' && /^[0-9a-f-]{8,64}$/i.test(params.sitzung) ? params.sitzung : undefined; // v1432 — Folgefrage
        const { titel, budget } = frageOptionen(params, frage); // v1498
        const m = auftragStartenMitFortschritt({ projekt, auftrag: frage, titel: `Frage: ${kurzTitel(titel, 70)}`, nurLesen: true, ...(budget ? { maxKostenUsd: budget } : {}), ...(sitzung ? { sitzung } : {}), beiEnde: (meta, erg) => meldeAuftragEnde(meta, erg) });
        return { success: true, data: { id: m.id, projekt: m.projekt }, display: `Frage an Claude Code auf ${k.name} gestellt (nur lesend${budget ? `, höchstens ${budget.toFixed(2).replace('.', ',')} $` : ''}). Die Antwort kommt, sobald Claude Code fertig ist.` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    // v1398 — Projekte sichtbar und fortsetzbar: Bestand lesen (nur lesend, nur freigegebene Verzeichnisse)
    case 'projekt_diff': { // v1417 G1 — nur lesend
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt || !istPfadErlaubt(projekt, lesbar) || !existsSync(projekt)) return { success: false, error: `Verzeichnis nicht freigegeben oder fehlt: ${projekt}` };
      const r = projektDiff(projekt, String(params.commit ?? ''), params.datei !== undefined ? String(params.datei) : undefined);
      return r.ok ? { success: true, display: r.text } : { success: false, error: r.fehler };
    }
    case 'projekt_lesen': {
      const projekt = pfadVon(params, 'projekt', 'pfad', 'path', 'verzeichnis', ...PROJEKT_ERSATZ);
      if (!projekt) return { success: false, error: 'projekt fehlt (absoluter Pfad)' };
      if (!istPfadErlaubt(projekt, lesbar)) return { success: false, error: `Verzeichnis nicht freigegeben: ${projekt}` };
      const cloud = cloudLage(projekt, k); // v2053
      // v1408 R3a — fehlt das Verzeichnis (neues Projekt), trotzdem die Umgebung des Geräts liefern
      if (!existsSync(projekt)) return { success: true, data: { baum: [], commits: [], git: false, fehlt: true, umgebung: umgebungLesen(projekt), ...(cloud ? { cloud } : {}), ...(k.sudoSperre ? { sudoSperreGeraet: true } : {}) }, display: `${projekt} fehlt noch — nur Umgebung gelesen` };
      if (!statSync(projekt).isDirectory()) return { success: false, error: `Kein Verzeichnis: ${projekt}` };
      const b = { ...projektLesen(projekt), ...(cloud ? { cloud } : {}), ...(k.sudoSperre ? { sudoSperreGeraet: true } : {}) }; // v1409
      return { success: true, data: b, display: `${projekt}: ${b.baum.length} Einträge, ${b.git ? `Git, ${b.commits.length} letzte Commits` : 'kein Git'}${b.readme ? ', README' : ''}` };
    }
    case 'auftrag_stand': {
      const id = String(params.id ?? '').trim();
      if (!id) return { success: false, error: 'id fehlt' };
      try {
        const s = auftragStand(id);
        return { success: true, data: { id, status: s.meta.status, laeuft: s.laeuft, dauerS: s.dauerS, titel: s.meta.titel, projekt: s.meta.projekt, werkzeuge: s.werkzeuge /* v1498 */ }, display: `${formatiereMeta(s.meta)}${s.laeuft ? ' (läuft)' : ''}\n\nLetzte Protokollzeilen:\n${s.letzteZeilen || '(noch keine Ausgabe)'}` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    case 'auftrag_ergebnis': {
      const id = String(params.id ?? '').trim();
      if (!id) return { success: false, error: 'id fehlt' };
      try {
        const r = auftragErgebnis(id);
        const kosten = r.ergebnis.kosten !== undefined ? ` · Kosten ${r.ergebnis.kosten.toFixed(2)} $` : '';
        // v1426 — dieselben Ende-Daten wie das Ereignis (Dateien, Dauer, Changelog): der Ende-Wächter des Gehirns baut daraus das Etappenende
        const ende = endeEreignis(r.meta, r.ergebnis) as { dateien?: string[]; dateienAnzahl?: number; dauerS?: number; changelogGeaendert?: boolean };
        return { success: true, data: { id, status: r.meta.status, text: r.ergebnis.text.slice(0, 8000), kosten: r.ergebnis.kosten, dauerMs: r.ergebnis.dauerMs, fehler: r.ergebnis.fehler, dateien: ende.dateien, dateienAnzahl: ende.dateienAnzahl, dauerS: ende.dauerS, changelogGeaendert: ende.changelogGeaendert, limitBis: r.ergebnis.limitBis }, display: `${formatiereMeta(r.meta)}${kosten}\n\n${r.ergebnis.fehler ? `Fehler: ${r.ergebnis.fehler}\n\n` : ''}${r.ergebnis.text.slice(0, 8000) || '(keine Ausgabe)'}` };
      } catch (err) { return { success: false, error: (err as Error).message }; }
    }
    case 'auftraege': {
      const l = auftraege();
      return { success: true, data: { auftraege: l.map(m => ({ id: m.id, titel: m.titel, projekt: m.projekt, status: m.status, start: m.start, ende: m.ende })) }, display: l.length ? `Aufträge auf ${k.name}:\n${l.map(formatiereMeta).join('\n')}` : `Keine Aufträge auf ${k.name}` };
    }
    case 'auftrag_abbrechen': {
      const id = String(params.id ?? '').trim();
      if (!id) return { success: false, error: 'id fehlt' };
      try { const m = auftragAbbrechen(id); return { success: true, data: { id, status: m.status }, display: `Auftrag ${id} abgebrochen (${m.titel})` }; }
      catch (err) { return { success: false, error: (err as Error).message }; }
    }
    // v1383 R1 — Prüfschritte; Befehle nur über pruefen_befehl (Bestätigung), Rechte wie shell/datei_holen
    case 'pruefen':
    case 'pruefen_befehl': {
      const liste = pruefungenAus(params, aktion === 'pruefen' ? ['datei', 'http', 'fenster'] : ['datei', 'http', 'fenster', 'befehl']);
      if (typeof liste === 'string') return { success: false, error: liste };
      const mittel: PruefMittel = {
        datei: async (pfad) => {
          if (!istPfadErlaubt(pfad, lesbar)) return { existiert: false, fehler: `Pfad nicht freigegeben: ${pfad}` };
          if (!existsSync(pfad)) return { existiert: false };
          const st = statSync(pfad);
          return { existiert: true, inhalt: st.isFile() && st.size <= 2_000_000 ? readFileSync(pfad, 'utf8') : '' };
        },
        // v1384 — ohne Bestätigung keine Weiterleitungen (localhost → LAN-Adresse wäre sonst ein Umweg)
        http: async (url, nurLokal) => {
          const r = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: nurLokal ? 'manual' : 'follow' });
          return { status: r.status, text: (await r.text()).slice(0, 200_000) };
        },
        fenster: async (titel) => {
          const karte = await bedienen(k).fensterLesen(titel);
          return [karte.fenster, karte.programm, ...karte.elemente.filter(e => !e.passwort).map(e => [e.name, e.wert].filter(Boolean).join(' '))].filter(Boolean).join('\n');
        },
        befehl: async (befehl, cwdRoh, timeoutMs) => {
          const cwd = cwdRoh ?? frei.find(d => existsSync(d)) ?? frei[0];
          if (!cwd || !istPfadErlaubt(cwd, frei)) throw new Error(`Arbeitsverzeichnis nicht freigegeben (Schreibrecht nötig): ${cwd ?? '-'}`);
          if (!existsSync(cwd)) throw new Error(`Arbeitsverzeichnis existiert nicht: ${cwd}`);
          return await new Promise((resolve) => {
            const fertig = (err: Error | null, so: string | Buffer, se: string | Buffer) => { const fe = err as (Error & { code?: number | string; killed?: boolean }) | null;
              const ausgabe = `${String(so)}${String(se) ? `\n${String(se)}` : ''}`.slice(-20_000);
              resolve({ exit: !fe ? 0 : fe.killed ? null : typeof fe.code === 'number' ? fe.code : 1, ausgabe });
            };
            const opts = { cwd, timeout: Math.min(timeoutMs, 600_000), maxBuffer: 4 * 1024 * 1024, windowsHide: true };
            if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', befehl], opts, fertig);
            else exec(befehl, { ...opts, shell: '/bin/sh' }, fertig);
          });
        },
      };
      const r = await pruefeAlle(liste, mittel, aktion === 'pruefen'); // v1384 nurLokal ohne Bestätigung
      return { success: true, data: { ok: r.ok, ergebnisse: r.ergebnisse }, display: r.text };
    }
    case 'shell': {
      const command = String(params.command ?? '').trim();
      if (!command) return { success: false, error: 'command fehlt' };
      // v1339 — Realfall Ubuntu-VM: frei[0] („Documents") existierte nicht → erstes vorhandenes Verzeichnis mit Schreibrecht
      const cwd = params.cwd ? String(params.cwd) : (frei.find(p => existsSync(p)) ?? frei[0]);
      if (!cwd) return { success: false, error: 'Kein Arbeitsverzeichnis: es ist kein Verzeichnis mit Schreibrecht freigegeben (freigabe_aendern)' };
      if (!istPfadErlaubt(cwd, frei)) return { success: false, error: `Arbeitsverzeichnis nicht freigegeben (Schreibrecht nötig): ${cwd}. Mit Schreibrecht: ${frei.join(', ')}` };
      // v1291 — Realfall Office-VM: Freigabe-Eintrag war ein zusammengeklebter Pfad → cwd existierte nicht → „spawn powershell.exe ENOENT" ohne Hinweis
      if (!existsSync(cwd)) return { success: false, error: `Arbeitsverzeichnis existiert nicht: ${cwd} — Freigaben mit freigaben prüfen` };
      // v1227 — Realfall 19:43: „Start-Process brave.exe" scheiterte, weil exec() unter Windows cmd.exe nutzt.
      // Der Owner (und das Modell) denken auf Windows in PowerShell → dort PowerShell, sonst sh.
      return await new Promise<Ergebnis>((resolve) => {
        const fertig = (err: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
          const out = String(stdout).slice(0, 4000); const errOut = String(stderr).slice(0, 2000);
          // v1450 — Realfall 14.10.: Neustart gelang, die Prüfung im selben Befehl kam zu früh → nur „Command failed: <Befehl>“, die
          // Ausgabe (Startprotokoll, Port) ging verloren. Jetzt Exit-Code bzw. Zeitlimit und die letzten Zeilen von stdout/stderr.
          if (err) {
            const e = err as Error & { code?: number | string; killed?: boolean; signal?: string };
            const grund = e.killed ? `Zeitlimit (${Math.round(SHELL_TIMEOUT_MS / 1000)} s) — Befehl abgebrochen` : typeof e.code === 'number' ? `Befehl endete mit Exit-Code ${e.code}` : e.message.split('\n')[0]!.slice(0, 300);
            const ende = (t: string, n: number) => t.trim().split('\n').slice(-n).join('\n');
            resolve({ success: false, error: [grund, out.trim() ? `--- Ausgabe (Ende) ---\n${ende(out, 25)}` : '', errOut.trim() ? `--- Fehlerausgabe (Ende) ---\n${ende(errOut, 15)}` : ''].filter(Boolean).join('\n'), data: { stdout: out, stderr: errOut, ...(typeof e.code === 'number' ? { exit: e.code } : {}) } });
            return;
          }
          else resolve({ success: true, data: { stdout: out, stderr: errOut, cwd }, display: out || errOut || '(keine Ausgabe)' });
        };
        const opts = { cwd, timeout: SHELL_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true };
        if (process.platform === 'win32') execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], opts, fertig);
        else exec(command, { ...opts, shell: '/bin/sh' }, fertig);
      });
    }
    case 'datei_holen': {
      const p = pfadVon(params, 'path', 'pfad', 'datei'); // v1318 Aliase
      if (!p) return { success: false, error: 'Keine Datei angegeben — Parameter "path"' };
      if (!istPfadErlaubt(p, lesbar)) return { success: false, error: `Pfad nicht freigegeben: ${p}. Lesbar: ${lesbar.join(', ')}` };
      if (!existsSync(p) || !statSync(p).isFile()) return { success: false, error: `Keine Datei: ${p}` };
      const st = statSync(p);
      const groesse = st.size;
      if (groesse > TRANSFER_GROSS_MAX_BYTES) return { success: false, error: `Datei zu groß (${groesse} B, Grenze ${TRANSFER_GROSS_MAX_BYTES} B)` };
      // v1255 — Owner-Fall Mac: iCloud-Drive-Dateien ohne lokale Kopie lassen sich nicht lesen (Systemfehler -11)
      if (process.platform !== 'win32' && groesse > 0 && st.blocks === 0) return { success: false, error: `Datei liegt nicht lokal vor (Cloud-Platzhalter, z. B. iCloud Drive): ${p} — bitte am Gerät herunterladen.` };
      let data: Buffer;
      try { data = readFileSync(p); }
      catch (err) { const m = (err as Error).message; return { success: false, error: /-11|EDEADLK|ENOTSUP|dataless/i.test(m) ? `Datei liegt nicht lokal vor (Cloud-Platzhalter): ${p} — bitte am Gerät herunterladen.` : `Lesen fehlgeschlagen: ${m}` }; }
      const name = path.basename(p);
      const sha256 = sha256Hex(data);
      if (groesse > TRANSFER_MAX_BYTES) {
        // v1249 — blockweise über HTTPS mit Wiederaufnahme; der Server speichert und liefert den Schlüssel
        const start = await geraetJson<{ id: string; blockGroesse: number }>(k, 'POST', '/api/geraete/dateien', { name, groesse, sha256 });
        let offset = 0; let fehler = 0;
        while (offset < groesse) {
          const block = data.subarray(offset, Math.min(offset + start.blockGroesse, groesse));
          try {
            const r = await geraetAnfrage(k, 'PUT', `/api/geraete/dateien/${start.id}?offset=${offset}`, block);
            const j = JSON.parse(r.data.toString('utf8') || '{}') as { empfangen?: number; offsetFehler?: boolean; error?: string };
            if (r.status === 409 && typeof j.empfangen === 'number') { offset = j.empfangen; continue; }
            if (r.status !== 200) throw new Error(j.error ?? `HTTP ${r.status}`);
            offset = j.empfangen ?? offset + block.length;
          } catch (err) {
            if (++fehler > 5) throw err;
            try { const st = await geraetJson<{ empfangen: number }>(k, 'GET', `/api/geraete/dateien/${start.id}`); offset = st.empfangen; } catch { /* nächster Versuch */ }
            await new Promise(r => setTimeout(r, 1000 * fehler));
          }
        }
        const fertig = await geraetJson<{ key: string }>(k, 'POST', `/api/geraete/dateien/${start.id}/fertig`);
        return { success: true, data: { key: fertig.key, dateiName: name, groesse, sha256, gross: true }, display: `${name} (${groesse} B) blockweise von ${k.name} hochgeladen, gespeichert als ${fertig.key}` };
      }
      return { success: true, data: { dateiBase64: data.toString('base64'), dateiName: name, mimeType: mimeAusName(name), groesse, sha256 }, display: `${name} (${groesse} B) von ${k.name} geholt` };
    }
    case 'datei_ablegen': {
      const ziel = pfadVon(params, 'path', 'pfad', 'ziel'); // v1318 Aliase
      if (!ziel) return { success: false, error: 'Kein Zielpfad angegeben — Parameter "path" (Datei mit Namen, z. B. /Users/madh/Downloads/x.txt)' };
      if (!istPfadErlaubt(ziel, frei)) return { success: false, error: `Pfad nicht freigegeben (Schreibrecht nötig): ${ziel}. Mit Schreibrecht: ${frei.join(', ')}` };
      let inhalt = typeof params.inhaltBase64 === 'string' ? Buffer.from(params.inhaltBase64, 'base64') : undefined;
      if (!inhalt && typeof params.downloadId === 'string') {
        // v1249 — große Datei blockweise vom Server holen (Range), mit Wiederaufnahme
        const groesse = Number(params.groesse ?? 0);
        if (!groesse || groesse > TRANSFER_GROSS_MAX_BYTES) return { success: false, error: 'Größe fehlt oder zu groß' };
        inhalt = await vomServerHolen(k, params.downloadId, groesse, Number(params.blockGroesse ?? 0));
      }
      if (!inhalt) return { success: false, error: 'Kein Inhalt vom Server erhalten' };
      if (inhalt.length > TRANSFER_GROSS_MAX_BYTES) return { success: false, error: 'Datei zu groß' };
      if (typeof params.sha256 === 'string' && sha256Hex(inhalt) !== params.sha256) return { success: false, error: 'Prüfsumme stimmt nicht' };
      const istOrdner = existsSync(ziel) && statSync(ziel).isDirectory();
      const ordner = istOrdner ? ziel : path.dirname(ziel);
      if (!existsSync(ordner)) return { success: false, error: `Zielordner fehlt: ${ordner}` };
      const gewuenscht = istOrdner ? sichererDateiname(params.dateiName) : path.basename(ziel);
      const name = eindeutigerName(gewuenscht, n => existsSync(path.join(ordner, n)));
      const voll = path.join(ordner, name);
      writeFileSync(voll, inhalt, { flag: 'wx' });
      return { success: true, data: { path: voll, groesse: inhalt.length, sha256: sha256Hex(inhalt) }, display: `Abgelegt auf ${k.name}: ${voll} (${inhalt.length} B)` };
    }
    case 'hinweis': {
      const text = String(params.text ?? '');
      console.log(`\n🔔 Hinweis von Alfred: ${text}\n`);
      return { success: true, display: `Hinweis angezeigt auf ${k.name}` };
    }
    // v1229 — Browser-Hand
    case 'browser_oeffnen': {
      const s = await browser(k).oeffnen(String(params.url ?? ''));
      return { success: true, data: s, display: formatiereSeite(s) };
    }
    case 'browser_lesen': {
      const s = await browser(k).lesen();
      return { success: true, data: { url: s.url, titel: s.titel, elemente: s.elemente.length }, display: formatiereSeite(s) };
    }
    case 'browser_klicken': {
      const s = await browser(k).klicken(Number(params.element));
      return { success: true, data: { url: s.url, titel: s.titel, geklickt: s.geklickt }, display: formatiereSeite(s) };
    }
    case 'browser_tippen': {
      const s = await browser(k).tippen(Number(params.element), String(params.text ?? ''), params.enter === true || params.enter === 'true');
      return { success: true, data: { url: s.url, titel: s.titel }, display: formatiereSeite(s) };
    }
    case 'browser_zurueck': {
      const s = await browser(k).zurueck();
      return { success: true, data: { url: s.url, titel: s.titel }, display: formatiereSeite(s) };
    }
    case 'browser_screenshot': {
      const b64 = await browser(k).screenshot();
      return { success: true, data: { screenshotBase64: b64, mimeType: 'image/jpeg' }, display: 'Screenshot aufgenommen' };
    }
    // v1271 — Programme und Fenster
    case 'fenster': {
      const l = await fensterListe();
      return { success: true, data: { fenster: l }, display: l.length ? `Offene Fenster auf ${k.name} (${l.length}):\n${l.map(f => `- ${f.titel || '(ohne Titel)'} — ${f.programm}`).join('\n')}` : `Keine Fenster mit Titel auf ${k.name}` };
    }
    case 'fenster_vordergrund': {
      const f = await fensterVordergrund(String(params.titel ?? ''));
      return { success: true, data: f, display: `Im Vordergrund: ${f.titel || f.programm} (${f.programm})` };
    }
    case 'programm_starten': {
      const argumente = Array.isArray(params.argumente) ? (params.argumente as unknown[]).map(String) : String(params.argumente ?? '').split(/\s+/).filter(Boolean);
      const t = await programmStarten(String(params.programm ?? ''), argumente);
      return { success: true, data: { programm: params.programm, argumente }, display: t };
    }
    case 'programm_beenden': { // v1327
      const t = await programmBeenden(String(params.programm ?? ''));
      return { success: true, data: { programm: params.programm }, display: t };
    }
    // v1325 — Kamera-Foto: wie datei_holen zugestellt (Dateispeicher + Anhang), das Gehirn muss keine Pfade raten
    case 'foto': {
      const f = await kameraFoto(k.name);
      return { success: true, data: { dateiBase64: f.daten.toString('base64'), dateiName: f.dateiName, sha256: sha256Hex(f.daten), mimeType: mimeAusName(f.dateiName), pfad: f.pfad, groesse: f.daten.length }, display: `Foto aufgenommen (${f.daten.length} B, ${f.dauerMs} ms): ${f.pfad}` };
    }
    // v1268 — Bildschirm sehen
    case 'bildschirm': {
      const bereich = params.bereich === 'fenster' ? 'fenster' : 'alles';
      // v1279 — Set of Marks: Nummern der letzten Element-Karte ins Bild (nur Windows, nur mit frischer Karte)
      const marken = (params.markieren === true || params.markieren === 'true') && process.platform === 'win32' ? bedienen(k).marken() : []; // Markierungen bisher nur Windows
      // v1281 — optionale Foto-Sperre (Owner: keine Sperre, wenn dann nur optional): Titelmuster in geraet.json `fotoSperre`
      const sperre = (k as GeraetKonfig & { fotoSperre?: string[] }).fotoSperre ?? [];
      if (sperre.length) {
        const titel = await aktivesFensterTitel();
        const treffer = sperre.find(m => m && titel.toLowerCase().includes(m.toLowerCase()));
        if (treffer) return { success: false, error: `Kein Bildschirmfoto: das aktive Fenster „${titel}" fällt unter die Foto-Sperre („${treffer}")` };
      }
      const f = await bildschirmfoto(bereich, 1600, marken);
      if (f.region && f.skala) letztesFoto = { region: f.region, skala: f.skala, zeit: Date.now(), breite: f.breite, hoehe: f.hoehe };
      return { success: true, data: { screenshotBase64: f.jpegBase64, mimeType: 'image/jpeg', breite: f.breite, hoehe: f.hoehe, titel: f.titel, bereich: f.bereich }, display: `Bildschirmfoto (${f.bereich === 'fenster' ? 'aktives Fenster' : 'ganzer Bildschirm'}, ${f.breite}×${f.hoehe}${f.titel ? `, Fenster „${f.titel}"` : ''}${f.marken ? `, ${f.marken} Elemente nummeriert wie in fenster_lesen` : ''})` };
    }
    case 'browser_schliessen': {
      await browser(k).schliessen();
      return { success: true, display: 'Alfred-Browser geschlossen' };
    }
    // v1274 — vom Gehirn angestoßen: erst antworten, dann lokal entkoppeln und beenden
    case 'entkoppeln': {
      setTimeout(() => { const s = entkoppleLokal(); console.log(`Entkoppelt: ${s.join('; ')}`); process.exit(0); }, 800);
      return { success: true, data: { entkoppelt: true }, display: `Satellit ${k.name} entfernt Kopplung, installierte Versionen und Dienst und beendet sich` };
    }
    default:
      return { success: false, error: `Aktion unbekannt: ${aktion}` };
  }
}

export async function satellitCommand(opts: { starter?: boolean; einmal?: boolean; install?: boolean; uninstall?: boolean; status?: boolean; dienst?: boolean; entkoppeln?: boolean }): Promise<void> {
  // v1274 — vollständig entkoppeln: Token im Gehirn widerrufen, dann lokal alles entfernen
  if (opts.entkoppeln) {
    const k = ladeKonfig();
    if (k) {
      try { const r = await geraetJson<{ ok: boolean }>(k, 'POST', '/api/geraete/abmelden'); console.log(r?.ok ? `Im Gehirn abgemeldet: ${k.name}` : 'Gehirn kannte das Gerät nicht mehr'); }
      catch (err) { console.log(`Gehirn nicht erreichbar (${(err as Error).message}) — das Gerät dort per Chat entkoppeln („Alfred, entkopple ${k.name}")`); }
    } else console.log('Keine Kopplung vorhanden');
    for (const s of entkoppleLokal()) console.log(s);
    console.log('Die CLI selbst bleibt installiert — entfernen mit: npm uninstall -g @madh-io/alfred-ai');
    return;
  }
  // v1228 — Dienst-Verwaltung
  if (opts.install) {
    // v1321 — Erstinstallation aus dem globalen Paket (Realfall Ubuntu-VM 09.10.): ohne aktuell.json fand der Starter keine
    // Version und der Dienst startete alle 5 s neu. Das laufende Paket wird als bestätigte Startversion eingetragen;
    // das erste Selbstupdate legt dann ~/.alfred/cli/<Version> an.
    if (!ladeAktuell()) {
      const einstieg = (() => { try { return realpathSync(process.argv[1] ?? ''); } catch { return process.argv[1] ?? ''; } })();
      if (einstieg && existsSync(einstieg)) {
        speichereAktuell({ version: getVersion(), einstieg, zeit: new Date().toISOString(), bestaetigt: true });
        console.log(`Startversion eingetragen: ${getVersion()} (${einstieg}) — Updates landen künftig unter ~/.alfred/cli`);
      }
    }
    console.log(installiereDienst()); for (const z of installiereStarter()) console.log(z); return; // v1304 — Starter in ~/.alfred/bin + PATH
  }
  if (opts.starter) { for (const z of installiereStarter()) console.log(z); return; }
  if (opts.uninstall) { console.log(entferneDienst()); return; }
  if (opts.status) { console.log(dienstStatus()); return; }
  if (opts.dienst) {
    // Im Dienstmodus gibt es keine Konsole: alles ins Protokoll ~/.alfred/satellit.log
    mkdirSync(path.dirname(dienstLogPfad()), { recursive: true });
    const schreibe = (...args: unknown[]) => { try { appendFileSync(dienstLogPfad(), `${new Date().toISOString()} ${args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}\n`); } catch { /* */ } };
    console.log = schreibe; console.error = schreibe;
  }
  const k = ladeKonfig();
  if (!k) { console.error('Nicht gekoppelt. Zuerst: alfred pair --server https://host:3420 --code <Code>'); process.exit(1); }
  // v1294 — Realfall Office-VM: erhöht gestarteter Satellit erreicht weder Outlook (COM 80080005) noch normale Fenster (UIA)
  if (laeuftErhoeht()) console.error('WARNUNG: Der Satellit läuft mit Administratorrechten. Outlook/Excel über COM und das Bedienen normaler Fenster scheitern dann. Bitte aus einer normalen (nicht erhöhten) Eingabeaufforderung starten: alfred satellit --install');
  process.env.PATH = ergaenzterPfad(process.env.PATH, { existiert: existsSync }); // v2034 — Homebrew & Co. auch im Dienst finden (Realfall 25.12.: spawn brew ENOENT)
  const s = starteSatellit(k, { einmal: opts.einmal, log: m => console.log(m), fehler: m => console.error(m) });
  process.on('SIGINT', () => { console.log('\nSatellit beendet.'); s.stop(); process.exit(0); });
  process.on('SIGTERM', () => { s.stop(); process.exit(0); });
  await s.fertig;
}

/**
 * v1232 — Der Satellit als Funktion: Verbindung halten, Aktionen ausführen, Ereignisse melden.
 * Genutzt vom Dienst (`alfred satellit`) und von der Sitzung (`alfred sitzung`), wenn kein Dienst läuft.
 */
function ipcPfadText(): string { try { return process.platform === 'win32' ? 'Named Pipe' : '~/.alfred/satellit.sock'; } catch { return 'IPC'; } }

export function starteSatellit(k: GeraetKonfig, opts: { einmal?: boolean; log?: (zeile: string) => void; fehler?: (zeile: string) => void; ohneIpc?: boolean }): { stop: () => void; fertig: Promise<void> } {
  const log = opts.log ?? (() => undefined);
  setzeSicherheitsLog(log); // v1531 — Pin-Meldungen ins Satelliten-Log
  const fehler = opts.fehler ?? log;
  const version = getVersion();
  // v1462 — bestätigte dev-/test-Instanzen nach einem Neustart des Geräts wieder hochfahren (und alle 10 min nachsehen)
  if (!opts.einmal && !autostartWaechter && !process.env.ALFRED_KEIN_AUTOSTART) {
    const pruefe = () => { void autostartPruefen(log).catch((err: Error) => fehler(`Autostart: ${err.message}`)); };
    setTimeout(pruefe, 20_000);
    autostartWaechter = setInterval(pruefe, 10 * 60_000);
  }
  // v1302 — lokales IPC: Status, Ereignisse und Bestätigungen für Sitzungen am Gerät (Spec §8)
  let verbunden = false; let serverVersion: string | undefined; let verbundenSeit: string | undefined;
  const status = (): SatellitStatus => ({ name: k.name, version, pid: process.pid, verbunden, serverVersion, verbundenSeit, aktionenLaufend });
  let ipc: IpcServer | undefined;
  const ereignis = (art: IpcEreignisArt, text: string, anhang?: IpcAnhang, faden?: string) => { try { ipc?.sende({ typ: 'ereignis', zeit: new Date().toISOString(), art, text, ...(anhang ? { anhang } : {}), ...(faden ? { faden } : {}) }); } catch { /* */ } };
  if (!opts.einmal && !opts.ohneIpc && !process.env.ALFRED_KEIN_IPC) {
    const s = new IpcServer(status, (befehl, antworte, n) => {
      if (befehl === 'status') antworte({ typ: 'status', status: status() });
      // v1312 — Desktop-App holt sich Server und Gerätetoken vom Satelliten (gleicher Benutzer, geschützter Zugang)
      if (befehl === 'konfig') antworte({ typ: 'konfig', konfig: { server: k.server, geraetId: k.geraetId, token: k.token, name: k.name, insecure: !!k.insecure, aktivierungswort: k.aktivierungswort, schluessel: k.serverSchluessel ?? [] } }); // v1314 Aktivierungswort für die App, v1531 Pins
      if (befehl === 'beenden') { log('Beendet über IPC (Sitzung)'); stop(); setTimeout(() => process.exit(0), 200); }
      // v1309 — Einstellungen geändert (Sitzung oder alfred einstellungen): geraet.json neu lesen, Bedienung mit neuer Sperrliste
      // v1529 — Desktop-App: Einstellungen lesen und lokal ändern (nur über IPC, nie aus dem Chat); vorerst nur die Ablage-Ordner
      if (befehl === 'einstellungen' || befehl === 'einstellung') {
        let r: { ok: boolean; text: string } | undefined;
        if (befehl === 'einstellung') {
          if (n?.schluessel !== 'ablage') r = { ok: false, text: 'Über die App änderbar: ablage' };
          else { r = einstellungAnwenden(k, 'ablage', String(n.arg ?? '')); if (r.ok) { speichereKonfig(k); log(`Einstellung (App): ${r.text}`); sinneSofort?.(); } }
        }
        antworte({ typ: 'einstellungen', liste: einstellungsListe(k, { version, dienst: '' }).map(e => ({ schluessel: e.schluessel, titel: e.titel, wert: e.wert, eintraege: e.eintraege })), ok: r?.ok, text: r?.text });
      }
      if (befehl === 'neuladen') {
        const neu = ladeKonfig();
        if (neu) { Object.assign(k, neu); if (!neu.vertrauen) k.vertrauen = undefined; if (!neu.ablageOrdner) k.ablageOrdner = undefined; /* v1529 */ if (!neu.sicherheitStreng) k.sicherheitStreng = undefined; if (!neu.serverSchluessel) k.serverSchluessel = undefined; /* v1531 */ if (!neu.beobachterAus) k.beobachterAus = undefined; beobachter.setze(beobachterRegeln); /* v1429 Veto sofort */ bedienung = undefined; log('Einstellungen neu geladen'); sinneSofort?.(); /* v1411 Vertrauen sofort melden */ antworte({ typ: 'ereignis', zeit: new Date().toISOString(), art: 'hinweis', text: 'Einstellungen neu geladen' }); }
      }
    });
    s.start().then(() => { ipc = s; log(`IPC bereit: ${ipcPfadText()}`); }).catch(err => fehler(`IPC nicht verfügbar: ${(err as Error).message}`));
  }
  const manifest = baueManifest(version);
  for (const a of manifest.aktionen) if (a.beschreibung.length > 300) a.beschreibung = a.beschreibung.slice(0, 297) + '…'; // v1277 — Manifest-Grenze des Gehirns
  const wsUrl = k.server.replace(/^http/i, 'ws') + '/api/geraete/ws';
  let rueckzugMs = 1000;
  let laeuft = true;
  let aktiv: WebSocket | undefined;
  // v1258 — Autoupdate: nach dem Willkommen prüfen, nur im Leerlauf, dann mit Code 75 beenden (der Starter startet die neue Version)
  let aktionenLaufend = 0;
  let letzteAktion = 0; // v2051
  let updateLaeuft = false;
  let manifestAbgewiesen = 0; // v1278
  const pruefeUpdate = (serverVersion: string) => {
    if (updateLaeuft || vergleicheVersion(serverVersion, version) <= 0) return;
    updateLaeuft = true;
    log(`Server ${serverVersion} ist neuer als ${version} — Update in 15 s`); // v1262 — sichtbar machen
    // v1516 — Wartezähler je Grund (vorher einer für alle: Auftrags-Warten verbrauchte die Grenze für Aktionen → Update aufgegeben)
    const versuch = async (z: UpdateZaehler) => {
      if (aktionenLaufend > 0) { const n = updateWeiterWarten(z, 'aktion'); log(`Update wartet: ${aktionenLaufend} Aktion(en) laufen (${z.aktion + 1}.)`); if (n) setTimeout(() => versuch(n), 30_000); else updateLaeuft = false; return; }
      // v1459 — Update-Sperre: nicht während einer Claude-Code-Etappe (höchstens 6 h warten, dann beim nächsten Server-Hinweis erneut)
      let auftr = 0; try { auftr = laufendeAuftraege(); } catch { /* Ordner nicht lesbar: nicht blockieren */ }
      if (auftr > 0) { const n = updateWeiterWarten(z, 'auftrag'); if (z.auftrag % 10 === 0) log(`Update wartet: ${auftr} Claude-Code-Auftrag/Aufträge laufen (${z.auftrag + 1}. Minute)`); if (z.auftrag === 0) ereignis('update', `Update auf ${serverVersion} wartet, bis der laufende Auftrag fertig ist`); if (n) setTimeout(() => versuch(n), 60_000); else updateLaeuft = false; return; }
      log('Update-Prüfung beim Server …');
      try {
        const neu = await aktualisiereWennNeuer(k, version, log);
        if (neu) {
          // v2051 — während der Installation kann Arbeit begonnen haben: erst neu starten, wenn Aktionen und Aufträge ruhen
          let ruhig: number | undefined = Date.now() - NEUSTART_RUHE_MS; let gemeldet = false;
          const neustart = () => {
            let a = 0; try { a = laufendeAuftraege(); } catch { /* Ordner nicht lesbar: nicht blockieren */ }
            ruhig = ruheSeit({ jetzt: Date.now(), beschaeftigt: aktionenLaufend > 0 || a > 0, letzteAktion, bisher: ruhig });
            if (ruhig === undefined || Date.now() - ruhig < NEUSTART_RUHE_MS) {
              if (!gemeldet) { gemeldet = true; log(`Update auf ${neu} installiert — Neustart, sobald laufende Arbeit fertig ist`); }
              setTimeout(neustart, 5_000); return;
            }
            log(`Update auf ${neu} installiert — Neustart über den Starter`); ereignis('update', `Update auf ${neu} installiert — Neustart`);
            setTimeout(() => { stop(); try { beginneProbe(neu); } catch (err) { fehler(`Probezeit nicht gesetzt: ${(err as Error).message}`); } process.exit(NEUSTART_CODE); }, 500); // v2055
          };
          neustart(); return;
        }
        // v1265 — Server ist neuer, hat sein Release aber noch nicht bereit (kurz nach dem Start): später erneut
        const n = updateWeiterWarten(z, 'nichtBereit');
        if (n) { log(`Release ${serverVersion} noch nicht bereit — neuer Versuch in 60 s`); setTimeout(() => versuch(n), 60_000); return; }
      } catch (err) { fehler(`Update fehlgeschlagen: ${(err as Error).message}`); const n = updateWeiterWarten(z, 'nichtBereit'); if (n) { setTimeout(() => versuch(n), 60_000); return; } }
      updateLaeuft = false;
    };
    setTimeout(() => versuch({ ...UPDATE_START }), 15_000);
  };
  const sinne = new SinneErfasser({ ohneFenster: (k as GeraetKonfig & { sinneOhneFenster?: boolean }).sinneOhneFenster === true });
  // v1429 R4a — Beobachter: Regeln kommen vom Gehirn (`beobachten`), nur freigegebene/lesbare Verzeichnisse, lokales Veto
  let beobachterRegeln: BeobachterRegel[] = [];
  const beobachter = new BeobachterVerwaltung({
    senden: (e) => { if (!gehirnSende?.({ typ: 'beobachtung', ereignisse: e })) log(`Beobachtung nicht gesendet (getrennt): ${e.length}`); },
    erlaubt: (p) => istPfadErlaubt(p, [...k.freigegebeneVerzeichnisse, ...(k.nurLesen ?? [])]),
    veto: () => k.beobachterAus === true,
    log,
    // v1430 R4b — Benachrichtigungen (Windows/macOS) und Outlook (Windows) als Quellen
    ...(process.platform === 'win32' || process.platform === 'darwin' ? { benachrichtigungen: async () => (await benachrichtigungen(1, 50)).map(b => ({ app: appName(b.app), roh: b.app, zeit: b.zeit, titel: b.titel })) } : {}), // v1431 lesbarer App-Name
    // v1431 R4c — Build-Wache über dieselbe Prüfung wie die Abnahme (pruefen_befehl), Pause während eines Auftrags im Ordner
    pruefen: async (pfad, befehle) => { const r = await fuehreAus(k, 'pruefen_befehl', { pruefungen: befehle.map(b => ({ art: 'befehl', ziel: b, cwd: pfad, timeoutS: 600 })) }); return { ok: r.success && (r.data as { ok?: boolean } | undefined)?.ok === true, text: schwaerze(String(r.display ?? r.error ?? '')) }; },
    beschaeftigt: (pfad) => { try { return auftraege().some(a => a.status === 'laeuft' && path.resolve(a.projekt) === path.resolve(pfad)); } catch { return false; } },
    ...(process.platform === 'win32' && outlookVorhanden() ? { outlook: async () => (await outlookPosteingang({ anzahl: 30 })).mails, outlookKonten: () => outlookKonten() } : {}),
  });
  const stop = () => { laeuft = false; sinne.stop(); beobachter.stopAlle(); try { aktiv?.close(); } catch { /* */ } try { ipc?.stop(); } catch { /* */ } };

  log(`Satellit ${k.name} (${manifest.plattform}, v${version}) → ${k.server}`);
  if (process.platform === 'linux') {
    // v1339 — Dienst ohne Anmeldesitzung: D-Bus/Wayland der Benutzersitzung ergänzen (Bildschirmfoto, Zwischenablage, Leerlauf, ydotool)
    Object.assign(process.env, linuxSitzungsUmgebung());
    // v1339 — nicht existierende englische Standardfreigaben durch die XDG-Ordner ersetzen (deutsches Ubuntu: Dokumente, Schreibtisch)
    const ersetzt = repariereStandardFreigaben(k.freigegebeneVerzeichnisse);
    if (ersetzt.length) { try { speichereKonfig(k); } catch { /* nur im Speicher */ } for (const e of ersetzt) log(`Freigabe repariert: ${e.alt} (fehlt) → ${e.neu}`); }
  }
  // v2053 — Projekte gehören nicht in iCloud/OneDrive: eigener Ordner, sobald eine Freigabe dort liegt
  try { if (projektOrdnerEinrichten(k)) { speichereKonfig(k); log(`Projektordner außerhalb der Cloud angelegt und freigegeben: ${k.projektOrdner}`); } } catch (err) { log(`Projektordner nicht angelegt: ${(err as Error).message}`); }
  log(`Freigegebene Verzeichnisse: ${k.freigegebeneVerzeichnisse.join(', ')}`);

  const fertig = (async () => {
    while (laeuft) {
      const ende = await new Promise<string>((resolve) => {
        const ws = new WebSocket(wsUrl, { ...tlsOptionen(k) }); // v1531 — Server-Schlüssel vor dem hallo (Token) geprüft
        aktiv = ws;
        let puls: ReturnType<typeof setInterval> | undefined;
        let sinneTimer: ReturnType<typeof setInterval> | undefined;
        const sende = (n: Record<string, unknown>): boolean => { if (ws.readyState !== WebSocket.OPEN) return false; ws.send(JSON.stringify({ id: randomUUID(), zeit: new Date().toISOString(), version: 1, ...n })); return true; };
        // v1411 R3d — aktive Vertrauensstufen mit den Sinnen melden (das Gehirn überspringt damit Einzelbestätigungen im Ordner)
        const sendeSinne = async () => { try { const w = { ...(await sinne.erfasse()), vertrauen: aktivesVertrauen(k), sicherheit: sicherheitsStand(k), ablage: aktiveAblageOrdner(k), schreibfreigaben: k.freigegebeneVerzeichnisse.map(p => path.resolve(p)), beobachter: beobachter.stand() }; /* v1529 ablage, v1530 Schreibfreigaben */ sende({ typ: 'sinne', werte: w }); } catch { /* nächste Minute */ } }; // v1429 Beobachter-Stand
        sinneSofort = () => { void sendeSinne(); };
        ws.on('open', () => {
          sende({ typ: 'hallo', geraetId: k.geraetId, token: k.token, manifest });
          puls = setInterval(() => sende({ typ: 'puls' }), PULS_INTERVALL_MS);
          // v1237 — Sinne: sofort nach dem Willkommen, dann jede Minute
          setTimeout(() => { void sendeSinne(); }, 1500);
          sinneTimer = setInterval(() => { void sendeSinne(); }, SINNE_INTERVALL_MS);
        });
        ws.on('message', async (raw) => {
          let n: GeraetNachricht;
          try { n = JSON.parse(String(raw)) as GeraetNachricht; } catch { return; }
          if (n.typ === 'willkommen') {
            rueckzugMs = 1000; log(`[${new Date().toLocaleTimeString('de-AT')}] Verbunden mit Alfred ${n.serverVersion} — im Gehirn als Skill ${n.skillName} (Satellit ${version})`);
            verbunden = true; serverVersion = String(n.serverVersion ?? ''); verbundenSeit = new Date().toISOString(); ereignis('verbunden', `Verbunden mit Alfred ${serverVersion}`); // v1302
            // v1258 — Release-Schlüssel merken, laufende Version bestätigen, Update prüfen
            willkommenSicherheit(k, n as { befehlsKey?: unknown; streng?: unknown }, log); // v1531
            const rk = merkeReleaseKey((n as { releaseKey?: unknown }).releaseKey);
            if (rk === 'gemerkt') log('Release-Schlüssel des Servers gemerkt'); else if (rk === 'abweichend') fehler('WARNUNG: Release-Schlüssel des Servers weicht vom gemerkten ab — Updates werden abgelehnt');
            bestaetigeAktuell(version);
            // v1288 — alte Installationen aufräumen (Befund PC 07.10.: 22 Versionen, je ~800 MB); bleibt: laufende + vorige
            try { const a = ladeAktuell(); const weg = raeumeVersionen([version, a?.version ?? '', a?.vorige ?? '']); if (weg.length) log(`Alte Versionen entfernt: ${weg.join(', ')}`); } catch { /* beim nächsten Mal */ }
            if (rk !== 'abweichend' && !process.env.ALFRED_KEIN_UPDATE) pruefeUpdate(String(n.serverVersion ?? ''));
            // v1382 R1 — ab jetzt Auftragsenden über diese Verbindung; Enden während Trennung/Neustart nachreichen
            gehirnSende = sende;
            // v1394 — Aufträge, die nach einem Satelliten-Neustart enden, haben keinen Exit-Handler mehr: jede Minute nachsehen
            if (!endeWaechter) endeWaechter = setInterval(() => { if (!gehirnSende) return; try { for (const o of offeneEndmeldungen()) meldeAuftragEnde(o.meta, o.ergebnis, log); } catch { /* nächste Minute */ } }, 60_000);
            try { for (const o of offeneEndmeldungen()) meldeAuftragEnde(o.meta, o.ergebnis, log); } catch (err) { log(`Offene Auftragsenden nicht lesbar: ${(err as Error).message}`); }
            return;
          }
          if (n.typ === 'puls_ok') return;
          if (n.typ === 'beobachten') { // v1429 R4a — Regeln vom Gehirn übernehmen, Stand sofort melden
            if (!befehlPruefen(k, n as unknown as Record<string, unknown>, fehler).erlaubt) return; // v1531
            beobachterRegeln = Array.isArray(n.regeln) ? (n.regeln as unknown as BeobachterRegel[]) : [];
            beobachter.setze(beobachterRegeln);
            setTimeout(() => { void sendeSinne(); }, 500);
            return;
          }
          if (n.typ === 'fehler') { fehler(`Fehler vom Gehirn: ${n.grund}`); return; }
          if (n.typ === 'abgemeldet') { fehler(`Abgemeldet: ${n.grund}. Bitte neu koppeln (alfred pair).`); stop(); ws.close(); return; }
          // v1302 — neue Bestätigung vom Gehirn: an angehängte Sitzungen weiterreichen
          if ((n as { typ: string }).typ === 'bestaetigung') {
            const b = (n as { bestaetigung?: { id: string; description: string } }).bestaetigung;
            if (b?.id) { log(`Bestätigung offen: ${b.description.slice(0, 100)}`); try { ipc?.sende({ typ: 'bestaetigung', bestaetigung: b }); } catch { /* */ } }
            return;
          }
          // v1318 — Antwort/Ergebnis vom Gehirn für die Sitzung dieses Geräts (z. B. „✅ datei_ablegen …" nach der Freigabe)
          // v1330 — das Gespräch wurde auf einem anderen Kanal fortgeführt (Telegram, andere App): Desktop-App lädt nach
          if ((n as { typ: string }).typ === 'gespraech') {
            const g = n as { faden?: string | null; von?: string };
            ereignis('gespraech', String(g.von ?? ''), undefined, typeof g.faden === 'string' ? g.faden : undefined);
            return;
          }
          // v1354 — Alfred arbeitet an einer Anfrage (auch aus Telegram): Phase, Status, Frage als JSON an die App
          if ((n as { typ: string }).typ === 'arbeit') {
            const a = n as { arbeit?: string; phase?: string; faden?: string | null; von?: string; kanal?: string; text?: string; frage?: string; projekt?: string; seit?: string; modell?: string; kostenUsd?: number; runde?: number };
            // v1422 — projekt mitgeben (G2): sonst zeigt die App einen Projektlauf als gewöhnliche Anfrage im Hauptgespräch
            // v1975 — Live-Zeile: seit wann, Modell, bisherige Kosten, Runde
            ereignis('arbeit', JSON.stringify({
              arbeit: a.arbeit, phase: a.phase, von: a.von, kanal: a.kanal, text: a.text, frage: a.frage, ...(typeof a.projekt === 'string' ? { projekt: a.projekt } : {}),
              ...(typeof a.seit === 'string' ? { seit: a.seit } : {}), ...(typeof a.modell === 'string' ? { modell: a.modell } : {}),
              ...(typeof a.kostenUsd === 'number' ? { kostenUsd: a.kostenUsd } : {}), ...(typeof a.runde === 'number' ? { runde: a.runde } : {}),
            }), undefined, typeof a.faden === 'string' ? a.faden : undefined);
            return;
          }
          if ((n as { typ: string }).typ === 'nachricht') {
            const text = String((n as { text?: string }).text ?? '');
            // v1325 — Anhang (Foto, Bildschirmfoto, Datei) für die Desktop-App; Telegram bekam Bilder, die Sitzung nur Text
            const a = (n as { anhang?: { name?: string; mime?: string; base64?: string } }).anhang;
            const anhang: IpcAnhang | undefined = a && typeof a.base64 === 'string' && a.base64.length <= 12_000_000 ? { name: String(a.name ?? 'anhang'), mime: String(a.mime ?? 'application/octet-stream'), base64: a.base64 } : undefined;
            const faden = (n as { faden?: unknown }).faden; // v1328 — Gesprächsfaden der Desktop-App
            if (text || anhang) { log(`Nachricht vom Gehirn: ${text.slice(0, 100)}${anhang ? ` [+${anhang.name}]` : ''}${typeof faden === 'string' ? ` (Faden ${faden})` : ''}`); ereignis('nachricht', text, anhang, typeof faden === 'string' ? faden : undefined); }
            return;
          }
          if (n.typ === 'aktion') {
            const start = Date.now();
            // v1531 — Befehlssignatur; in Stufe streng wird ein unsignierter oder fremder Befehl nicht ausgeführt
            const sp = befehlPruefen(k, n as unknown as Record<string, unknown>, fehler);
            if (!sp.erlaubt) { sende({ typ: 'aktion_ergebnis', id: n.id, success: false, error: `Befehl abgelehnt: Signatur ${sp.ergebnis}`, dauerMs: 0 }); return; }
            log(`[${new Date().toLocaleTimeString('de-AT')}] Aktion ${n.aktion} ${paramsFuerLog(n.params ?? {}).slice(0, 160)}`); // v1434 — Token nie ins Log
            ereignis('aktion', `Aktion ${n.aktion}`);
            let r: Ergebnis;
            aktionenLaufend += 1;
            try { r = await fuehreAus(k, n.aktion, n.params ?? {}); } catch (err) { r = { success: false, error: (err as Error).message }; }
            finally { aktionenLaufend -= 1; letzteAktion = Date.now(); }
            sende({ typ: 'aktion_ergebnis', id: n.id, success: r.success, data: r.data, display: r.display, error: r.error, dauerMs: Date.now() - start });
            log(`  → ${r.success ? 'ok' : 'Fehler: ' + r.error}`);
            ereignis('ergebnis', `${n.aktion}: ${r.success ? (r.display ?? 'ok').split('\n')[0]!.slice(0, 120) : 'Fehler: ' + (r.error ?? '').slice(0, 120)}`);
          }
        });
        ws.on('close', (code, reason) => { if (gehirnSende === sende) gehirnSende = undefined; if (puls) clearInterval(puls); if (sinneTimer) clearInterval(sinneTimer); if (verbunden) { verbunden = false; ereignis('getrennt', `Verbindung geschlossen (${code})`); } resolve(`geschlossen (${code} ${String(reason)})`); });
        ws.on('error', (err) => { resolve(`Fehler: ${err.message}`); });
      });
      // v1278 — Realfall 1276: Manifest vom Gehirn abgewiesen (4004) → Endlosschleife, der Starter konnte nicht zurückfallen.
      // Unter dem Starter nach dem zweiten Mal beenden (Code 1): er markiert die Probe als gescheitert und startet die vorige Version.
      if (/4004/.test(ende)) {
        manifestAbgewiesen += 1;
        if (manifestAbgewiesen >= 2 && process.env.ALFRED_STARTER_VERSION) { fehler('Manifest zweimal abgewiesen — beende mich, der Starter startet die vorige Version'); process.exit(1); }
      } else manifestAbgewiesen = 0;
      if (!laeuft || opts.einmal) break;
      log(`[${new Date().toLocaleTimeString('de-AT')}] Verbindung ${ende} — neuer Versuch in ${Math.round(rueckzugMs / 1000)} s`);
      await new Promise(r => setTimeout(r, rueckzugMs));
      rueckzugMs = Math.min(rueckzugMs * 2, 120_000);
    }
  })();
  return { stop, fertig };
}

/** v1410 — pipx vorhanden? (pip-Installationen dann über pipx: Ubuntu 24 lehnt pip --user ab, „externally managed") */
function spawnPipx(): boolean {
  try { return spawnSync('pipx', ['--version'], { timeout: 5000, windowsHide: true }).status === 0; } catch { return false; }
}

/**
 * v1418 G2 — Live-Aktivität: solange ein Auftrag läuft, alle 5 s neue Schritte ans Gehirn (nur wenn sich etwas geändert hat),
 * sonst jede Minute ein Lebenszeichen mit dem letzten Stand. Endet mit dem Auftrag.
 */
const fortschrittTimer = new Map<string, ReturnType<typeof setInterval>>();
function beendeFortschritt(id: string): void { const t = fortschrittTimer.get(id); if (t) { clearInterval(t); fortschrittTimer.delete(id); } }
function beobachteFortschritt(id: string): void {
  if (fortschrittTimer.has(id)) return;
  let letzte = -1; let gesendet = 0;
  const t = setInterval(() => {
    try {
      const f = fortschrittVon(id, 8);
      if (!f.laeuft) { beendeFortschritt(id); return; }
      const jetzt = Date.now();
      if (f.werkzeuge === letzte && jetzt - gesendet < 60_000) return;
      if (gehirnSende?.({ typ: 'fortschritt', auftragId: id, schritte: f.schritte, werkzeuge: f.werkzeuge })) { letzte = f.werkzeuge; gesendet = jetzt; }
    } catch { /* nächster Takt */ }
  }, 5_000);
  t.unref?.();
  fortschrittTimer.set(id, t);
}
/** v1425 — Protokoll-Angabe des Gehirns prüfen (lauf, nr, fix, an) */
function protokollAngabe(p: unknown): { lauf: string; nr: number; fix?: number; an: boolean } | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const o = p as { lauf?: unknown; nr?: unknown; fix?: unknown; an?: unknown };
  const nr = Number(o.nr); const fix = Number(o.fix);
  if (typeof o.lauf !== 'string' || !o.lauf || !Number.isFinite(nr)) return undefined;
  return { lauf: o.lauf, nr, ...(Number.isFinite(fix) && fix > 0 ? { fix } : {}), an: o.an !== false };
}

function auftragStartenMitFortschritt(o: Parameters<typeof auftragStarten>[0]): ReturnType<typeof auftragStarten> {
  const m = auftragStarten(o);
  beobachteFortschritt(m.id);
  return m;
}
