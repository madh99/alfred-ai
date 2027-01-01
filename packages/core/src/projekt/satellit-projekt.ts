import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { GeraetEreignis } from '@alfred/types';
import { konventionsBlock, changelogPflicht, changelogAuftrag, type Konventionen } from './konventionen.js'; // v1426
import { START_REGEL } from './geraet-dev.js'; // v1460
import { BILD_REGEL, bildTyp, bildZeilen, bilderAuftrag, istSichtbar, kriterienStand, letzteArbeitsetappe, vorabWerkzeuge, vorhandenBefehl, type Bild, type BildUrteil, type KriteriumStand } from './abnahme.js'; // v2048
import { pfadSchluessel } from './folgeauftraege.js'; // v1512
import {
  STANDARD_GRENZEN, begrenzePlan, etappenAuftrag, etappenBerichtText, fixAuftrag, grenzeErreicht, mutationAutomatisch, mutationText, planFrage, projektZeile, uhrzeit, fehlendeWerkzeuge, installVorschlag, pfadeSicher,
  type Grenzen, type MutationsArt,
  claudeSperre, naechsterVersuch, tagUhrzeit, NACH_SPERRE, type ClaudeSperre,
} from './satellit-projekt-regeln.js';
import { AUTOPILOT_FIX_VERSUCHE, AUTOPILOT_MAX_ETAPPEN, AUTOPILOT_MAX_INSTALLATIONEN, AUTOPILOT_MAX_PLANAENDERUNGEN, PLAN_REGEL, TESTFLIGHT_ETAPPE, bekanntesWerkzeug, blocker, brauchtOwner, hatVorbehalt, istZugang, meldetGruen, offenePunkte, ohneFreigabeBitten, ohneFreigabeEtappen, ohneUploadSchritte, ownerSchritte, testflightArchiv, testflightZiel, werkzeugEinordnen } from './autopilot.js'; // v2034, v2047

/**
 * v1387 (R2b/R2c, Owner-Freigabe 12.10.) — Projekt-Agent mit Ausführungsziel Satellit. Eigener schlanker Ablauf neben dem
 * unveränderten Server-Runner: Plan (Planer des Projekt-Agenten) → eine Owner-Bestätigung → je Etappe ein Claude-Code-Auftrag
 * auf dem Gerät → Ende-Meldung (R1) → Prüfbefehle (pruefen_befehl) → bei Rot Fix-Auftrag mit Prüfprotokoll (höchstens N) →
 * Umplanen (verkürzen automatisch, neuer Plantext nur nach Rückfrage) → nächste Etappe. Entscheidungen sind deterministisch;
 * die Ausgabe von Claude Code erreicht ein Modell nur im Umplan-Prüfer (mit Tor).
 *
 * Kein eigener Timer: Fortschritt kommt aus Ereignissen (Auftragsende, Owner-Antwort, Neustart). Der Stand liegt je Projekt
 * als JSON-Datei; nach einem Neustart setzt `fortsetzen()` an (Auftrag noch offen → Stand am Gerät abfragen).
 */

export interface Herkunft { chatId: string; platform: string; userId?: string }
export type ProjektStatus = 'wartet_owner' | 'laeuft' | 'fertig' | 'abgebrochen' | 'angehalten';
export interface EtappenErgebnis {
  nr: number; etappe: string; ok: boolean; geprueft: boolean; fixVersuche: number; kostenUsd: number; text: string;
  /** v1417 G1 — Etappenbericht: vollständige Zusammenfassung von Claude Code, geänderte Dateien, Commit, Abnahme, Dauer */
  zusammenfassung?: string; dateien?: string[]; dateienAnzahl?: number; commit?: { sha: string; titel: string }; abnahme?: { ok: boolean; protokoll: string }; dauerS?: number;
  /** v1484 F1 — ohne Prüfbefehle: der Owner hat die Etappe mit seinem Ja abgenommen (bleibt ungeprüft) */
  ownerAbgenommen?: boolean;
}
export interface ProjektStand {
  id: string; geraetId: string; geraet: string; projekt: string; ziel: string; pruefBefehle: string[]; grenzen: Grenzen;
  herkunft?: Herkunft; ownerId?: string; vorgangId?: string;
  status: ProjektStatus; grund?: string;
  plan: string[]; nr: number; erledigt: EtappenErgebnis[]; fixVersuch: number; kostenUsd: number; etappeKostenUsd: number;
  /** v1426 — Etappe, in der CHANGELOG.md geändert wurde bzw. für die der Nachtrag schon lief (kein zweiter) */
  changelogOk?: number; changelogNachgetragen?: number;
  start: number; aktualisiert: number;
  auftragId?: string;
  /** v1394 — Grenzen im neuen Format (Budget/Zeit nur vom Owner) */
  grenzenStand?: number;
  /** v1392 — Start des laufenden Auftrags (Lage, Vorgang) */
  etappeStart?: number;
  /** v1397 — bestehendes Verzeichnis ohne Git: beim ersten Auftrag Repository + Ausgangs-Commit (mit dem Plan freigegeben) */
  gitUebernehmen?: boolean;
  /** v1398 — Projektakte (Gerät + Pfad); Name schon bei der Planfrage, Kennung spätestens nach der Freigabe */
  akteId?: string;
  akteName?: string;
  /** v1398 — Weiterarbeit an einem bestehenden Projekt (Etappen-Auftrag erweitert statt neu) */
  bestehend?: boolean;
  /** v1408 R3a — Umgebung des Geräts (eine Zeile) für Planfrage und Etappen-Auftrag */
  umgebung?: string;
  /** v1409 R3b — sudo in den Aufträgen gesperrt (Projekt-Option); die Geräte-Einstellung wirkt am Satelliten selbst */
  sudoSperre?: boolean;
  /** v2038 — Prüfbefehle hat der Autopilot übernommen, der Owner hat sie nie einzeln bestätigt */
  pruefAuto?: boolean;
  /** v1453 — beim Start vorgefundene, nicht eingecheckte Änderungen (gehören dem Owner) */
  vorgefunden?: string[];
  /** v1455 — Merge-Request-Modus dieses Laufs: Zweig, Ziel, MR, gelesene Kommentare; `aus` = für diesen Lauf nicht möglich (Grund) */
  mr?: { zweig: string; ziel?: string; iid?: number; url?: string; kommentarBis?: number; zusammengefuehrt?: boolean; aus?: string; /** v1458 — Lauf setzt den offenen MR früherer Läufe fort */ fortsetzungVon?: string[]; /** v1458 — Zusammenführen wartet auf das Ja des Owners */ wartetAufJa?: boolean };
  frage?: { nonce: string; art: FrageArt; mutation?: Mutation; text: string; /** v1410 R3c */ installation?: { werkzeug: string; quelle: string; paket: string }; /** v1484 F1 — „Weiter?“ nach fertiger Etappe ohne Prüfbefehle: Ja = Abnahme durch den Owner */ ownerAbnahme?: boolean; /** v1485 F2 — vorgeschlagene Prüfbefehle (Ja = übernehmen) */ pruefVorschlag?: string[] };
  /** v1485 F2 — Vorschlag für Prüfbefehle in diesem Lauf abgelehnt (nicht noch einmal fragen) */
  pruefVorschlagAus?: boolean;
  /** v1410 R3c — Werkzeuge, nach deren Installation schon gefragt wurde (keine Schleife); letztes Prüfprotokoll für den Fix-Versuch ohne Installation */
  installiertGefragt?: string[];
  letztesProtokoll?: string;
  /** v1417 G1 — gesammelt über alle Aufträge der laufenden Etappe (inkl. Fix-Versuche) */
  etappeLauf?: { text: string; dateien: string[]; dateienAnzahl: number; dauerS: number };
  /** v1415 — Etappe konnte nicht starten, weil das Gerät kurz weg war (Update, Neustart): startet, sobald es wieder verbunden ist */
  wartetAufGeraet?: { auftrag: string; titel: string; seit: number };
  /** v2067 — letzter Auftrag im Wortlaut, damit er nach einer Sperre unverändert noch einmal laufen kann */
  letzterAuftrag?: { auftrag: string; titel: string };
  /** v2067 — Claude Code gesperrt (Nutzungslimit oder nicht angemeldet): `naechster` = nächster Versuch, `bis` = genannter Zeitpunkt */
  wartetAufClaude?: { art: ClaudeSperre['art']; seit: number; naechster: number; bis?: number };
  /** v2067 — Beginn der Sperre, schon gemeldet; fällt weg, sobald ein Auftrag wieder durchkommt */
  sperreSeit?: number;
  letzterText?: string;
  /** v2034 — der Owner hat den Lauf mit der Startkarte (oder später mit einer eigenen Bestätigung) bis zum Ziel freigegeben */
  autopilot?: boolean;
  /** v2034 — was seit dem letzten Versuch geschah (installiert, vom Owner erledigt); geht in den nächsten Auftrag */
  hinweise?: string[];
  ownerGefragt?: string[];
  planAenderungen?: number;
  /** v2034 — langer Schritt ohne Auftrag (Installation, Abnahme): bleibt stehen, wenn das Gerät wegbricht oder Alfred neu startet; nachholen() setzt dort fort */
  schritt?: { art: 'installieren' | 'pruefen'; seit: number };
  /** v2034 — fester Weg zu TestFlight; fertig ist der Lauf erst, wenn Apple den Build verarbeitet hat */
  testflight?: TestflightStand;
  /** v2048 — woran der Owner den Erfolg erkennt (Startkarte), gemeldeter Stand je Nummer, einmalige Nacharbeit */
  kriterien?: string[];
  kriterienStand?: Record<number, { stand: KriteriumStand; beleg: string }>;
  kriterienNacharbeit?: boolean;
  /** v2048 — feste Vorgaben aus der Nachricht des Owners: mit dem Ja zum Plan ins Projekt */
  neueVorgaben?: string[];
  /** v2051 — die Abnahme wurde unterbrochen und wird wiederholt: das erste rote Ergebnis kann von Resten des abgebrochenen Laufs kommen */
  pruefUnterbrochen?: boolean;
  /** v2052 — Auftrag, dessen rote Abnahme schon einmal wiederholt wurde („<Etappe>.<Fix-Versuch>“) */
  pruefWiederholt?: string;
  /** v2048 — Bilder der laufenden Etappe */
  bilder?: { nr: number; vorher: string[]; nachher: string[]; nachgefragt?: boolean; gebessert?: boolean; bericht?: string; notiz?: string };
}
export interface TestflightStand {
  /** ein Build in TestFlight gehört zum Ziel */ noetig?: boolean;
  /** Hochladen ist freigegeben (Startkarte mit Autopilot oder eigene Rückfrage) */ erlaubt?: boolean;
  /** gemeldetes, noch nicht erledigtes Archiv (Pfad im Projekt) */ archiv?: string;
  phase?: 'hochladen' | 'verarbeitung' | 'fertig'; seit?: number; versuche?: number;
  build?: string; stand?: string; etappeErgaenzt?: boolean;
  /** Etappe, aus der der verarbeitete Build stammt */ ausEtappe?: number;
  /** Netzfehler beim Upload: beim nächsten Nachsehen sofort noch einmal */ wiederholen?: boolean;
}
/** v1398 — Kontext für den Planer bei Weiterarbeit: frühere Läufe, letzte Commits, Bestand (als Daten). */
export interface PlanKontext { vorherige?: Array<{ goal: string; milestones: string[] }>; commits?: Array<{ sha: string; message: string; files: string[] }>; bestand?: string }

/** Antworten des Gateways, wenn das Gerät nicht (mehr) verbunden ist — kein Ergebnis der Aktion. */
const GERAET_WEG = /nicht verbunden|Gerät getrennt/i;
const OHNE_WERKZEUG = 'Löse es projekt-lokal oder ohne dieses Werkzeug; melde FEHLT nur noch einmal, wenn es ohne wirklich nicht weitergeht.';

export type FrageArt = 'plan' | 'weiter' | 'mutation' | 'installieren' | 'pruefung' | /** v2034 */ 'owner' | 'testflight';

export interface Mutation { kind: MutationsArt; reasoning?: string; phaseIndices?: number[]; newPhase?: string; newPhases?: string[]; afterIndex?: number }
type AktionsErgebnis = { success: boolean; data?: unknown; display?: string; error?: string };

export interface SatellitProjektDeps {
  planen: (ziel: string, kontext?: PlanKontext) => Promise<string[]>;
  /** v1398 — Projektakte: nach der Plan-Freigabe zuordnen bzw. anlegen; nach dem Ende berühren (letzte Aktivität) */
  akte?: { zuordnen: (s: ProjektStand) => Promise<string | undefined>; beruehren?: (s: ProjektStand) => Promise<void> };
  bewerten: (i: { goal: string; completedPhases: Array<{ index: number; description: string; modifiedFiles: string[]; resultSummary?: string }>; remainingPhases: string[]; buildPassed: boolean; buildOutput?: string }) => Promise<Mutation>;
  anwenden: (rest: string[], erledigt: number, m: Mutation) => string[];
  aktion: (geraetId: string, aktion: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<AktionsErgebnis>;
  frage: (s: ProjektStand, text: string, nonce: string) => Promise<void>;
  /** v1419 G3 — art: 'ende' (Projekt beendet → auch ins Hauptgespräch), 'frage' (Rückfrage, nur Projektfaden), sonst Etappenmeldung */
  melde: (s: ProjektStand, text: string, art?: 'etappe' | 'ende' | 'frage') => Promise<void>;
  vorgang?: { anlegen: (s: ProjektStand) => Promise<string | undefined>; schritt: (s: ProjektStand, text: string) => Promise<void>; abschliessen: (s: ProjektStand, text: string) => Promise<void>; /** v1392 — „nächster Schritt" nachführen */ stand?: (s: ProjektStand, text: string, wartet: boolean) => Promise<void> };
  /** v1425 — Protokoll im Projekt an (Auftrag + Bericht je Etappe mit committen) oder aus (nur lokal); Schalter je Projekt, Standard an */
  protokollAn?: (s: ProjektStand) => Promise<boolean>;
  /** v1426 — Konventionen des Projekts (README/CHANGELOG/Commits/eigene Regeln), Schalter je Projekt in App und Web */
  konventionen?: (s: ProjektStand) => Promise<Konventionen | undefined>;
  /** v1434 B13 — nach einer abgenommenen Etappe (z. B. Push zu GitLab); liefert eine Zeile für die Etappenmeldung oder nichts */
  nachAbnahme?: (s: ProjektStand, o?: { ohneDev?: boolean }) => Promise<string | undefined>;
  /** v1485 F2 — Prüfbefehle aus dem Projekt am Gerät vorschlagen (Satellit ≥ 1485, sonst undefined) */
  pruefVorschlag?: (s: ProjektStand) => Promise<{ befehle: string[]; quelle?: string } | undefined>;
  /** v1485 F2 — übernommene Prüfbefehle in die Projektakte (gelten für spätere Läufe) */
  pruefBefehleSetzen?: (s: ProjektStand, befehle: string[]) => Promise<void>;
  /** v1437 B14 — nach dem Ende eines Laufs (z. B. automatisch in dev deployen, wenn alle Etappen grün abgenommen sind) */
  nachLauf?: (s: ProjektStand) => Promise<void>;
  /** v1512 P1 — nach JEDEM Ende (fertig, abgebrochen, angehalten): wartende Folgeaufträge des Verzeichnisses nachrücken lassen */
  nachEnde?: (s: ProjektStand) => Promise<void>;
  /** v1512 P1 — Freigabe eines Plans, während im selben Verzeichnis schon ein Lauf läuft: als Folgeauftrag einreihen (Position) */
  alsFolgeauftrag?: (s: ProjektStand, nach: ProjektStand) => Promise<number>;
  /** v1512 P3 — offene Bestätigungen dieses Laufs zurückziehen (Projekt beendet → Karte nicht mehr anklickbar) */
  kartenZurueckziehen?: (s: ProjektStand) => Promise<number>;
  /** v1455 — vor jedem Auftrag (Merge-Request-Modus: Zweig anlegen, neue MR-Kommentare des Owners als Hinweise); Meldung geht in den Faden */
  vorEtappe?: (s: ProjektStand) => Promise<{ hinweise?: string; meldung?: string } | undefined>;
  /** v1460 — dev am Gerät für ein übernommenes Projekt eingeschaltet → Startregel in den Auftrag (neue Projekte bekommen sie immer) */
  devAktiv?: (s: ProjektStand) => Promise<boolean>;
  /** v1460 — Etappe ohne Abnahme (Owner prüft selbst): dev am Gerät trotzdem neu starten; liefert eine Meldezeile */
  devNachEtappe?: (s: ProjektStand) => Promise<string | undefined>;
  /** v2048 — Urteil über Vorher-/Nachher-Bilder (undefined = keines möglich) und Anzeige im Projektfaden */
  bildUrteil?: (s: ProjektStand, etappe: string, bilder: Bild[]) => Promise<BildUrteil | undefined>;
  bilderZeigen?: (s: ProjektStand, text: string, bilder: Bild[]) => Promise<void>;
  ordner?: string;
  logger: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
  now?: () => number;
}

const PRUEF_TIMEOUT_MS = 11 * 60_000;

export class SatellitProjekte {
  private readonly staende = new Map<string, ProjektStand>();
  private readonly ketten = new Map<string, Promise<void>>();
  /** v2034 — Läufe, deren Upload dieser Prozess gerade abwartet (nach einem Neustart leer → Nachfrage bei Apple) */
  private readonly imUpload = new Set<string>();
  /** v2038 — seit dem Start gesperrte Akten: eine Sperre während der Planung gilt auch für den Lauf, der gerade entsteht */
  private readonly gesperrteAkten = new Set<string>();
  private readonly imSchritt = new Set<string>();

  constructor(private readonly d: SatellitProjektDeps) {
    if (d.ordner) {
      try {
        for (const f of readdirSync(d.ordner)) {
          if (!f.endsWith('.json')) continue;
          try {
            const s = JSON.parse(readFileSync(path.join(d.ordner, f), 'utf8')) as ProjektStand;
            // v1394 — alte Stände: automatisch gesetzte 5 USD/4 h entfallen (nur vom Owner genannte Grenzen gelten)
            if (!s.grenzenStand) { if (s.grenzen.budgetUsd === 5) delete s.grenzen.budgetUsd; if (s.grenzen.maxStunden === 4) delete s.grenzen.maxStunden; s.grenzenStand = 1394; }
            this.staende.set(s.id, s);
          } catch { /* kaputt: überspringen */ }
        }
      } catch { /* Ordner fehlt */ }
    }
  }

  private jetzt(): number { return this.d.now?.() ?? Date.now(); }
  private sichere(s: ProjektStand): void {
    s.aktualisiert = this.jetzt();
    this.staende.set(s.id, s);
    if (!this.d.ordner) return;
    try { mkdirSync(this.d.ordner, { recursive: true }); const p = path.join(this.d.ordner, `${s.id}.json`); writeFileSync(`${p}.neu`, JSON.stringify(s, null, 1), { mode: 0o600 }); renameSync(`${p}.neu`, p); } catch (err) { this.d.logger.warn({ err: (err as Error).message, id: s.id }, 'v1387 Projektstand nicht gespeichert'); }
  }
  /** Schritte eines Projekts nacheinander (Ereignisse können sich überholen). */
  private seriell(id: string, f: () => Promise<void>): Promise<void> {
    const vorher = this.ketten.get(id) ?? Promise.resolve();
    const n = vorher.then(f).catch(err => this.d.logger.warn({ err: (err as Error).message, id }, 'v1387 Projektschritt fehlgeschlagen'));
    this.ketten.set(id, n);
    return n;
  }

  liste(): ProjektStand[] { return [...this.staende.values()].sort((a, b) => b.start - a.start); }
  hole(id: string): ProjektStand | undefined { return this.staende.get(id); }
  /** v1392 — Lage: laufende und wartende Projekte in einer Zeile (null, wenn keine). */
  lageZeile(): string | null {
    const z = this.liste().map(s => projektZeile(s, this.jetzt())).filter((x): x is string => !!x);
    return z.length ? `Projekte auf Geräten: ${z.slice(0, 3).join(' · ')}${z.length > 3 ? ` · +${z.length - 3}` : ''}` : null;
  }

  /**
   * v1415 — wartende Etappen starten (Gerät wieder verbunden bzw. Rückfall-Job). Nach 24 h ohne Gerät: angehalten.
   * `geraetId` = nur Läufe dieses Geräts. Liefert die Zahl der Startversuche.
   */
  async nachholen(geraetId?: string): Promise<number> {
    let n = 0;
    for (const s of this.staende.values()) {
      const w = s.wartetAufGeraet;
      if (s.status !== 'laeuft' || !w || (geraetId && s.geraetId !== geraetId)) continue;
      n++;
      await this.seriell(s.id, async () => {
        if (s.status !== 'laeuft' || !s.wartetAufGeraet) return;
        if (this.jetzt() - s.wartetAufGeraet.seit > 24 * 3_600_000) { s.wartetAufGeraet = undefined; await this.beende(s, 'angehalten', `${s.geraet} 24 h nicht erreichbar`); return; }
        await this.starteAuftrag(s, w.auftrag, w.titel);
      });
    }
    // v2067 — Nutzungslimit oder Anmeldung: zum genannten Zeitpunkt, sonst in festen Abständen erneut versuchen
    for (const s of this.staende.values()) {
      const w = s.wartetAufClaude;
      if (s.status !== 'laeuft' || !w || w.naechster > this.jetzt() || (geraetId && s.geraetId !== geraetId)) continue;
      n++;
      await this.seriell(s.id, async () => { if (s.status === 'laeuft' && s.wartetAufClaude) await this.nachSperre(s); });
    }
    // v2034 — Installation oder Abnahme, bei der das Gerät wegbrach bzw. Alfred neu startete
    for (const s of this.staende.values()) {
      if (s.status !== 'laeuft' || !s.schritt || this.imSchritt.has(s.id) || (geraetId && s.geraetId !== geraetId)) continue;
      n++;
      await this.seriell(s.id, async () => {
        const w = s.schritt;
        if (s.status !== 'laeuft' || !w || this.imSchritt.has(s.id)) return;
        if (this.jetzt() - w.seit > 24 * 3_600_000) { s.schritt = undefined; await this.beende(s, 'angehalten', `${s.geraet} seit 24 h nicht verbunden`); return; }
        if (w.art === 'pruefen') { s.pruefUnterbrochen ??= true; await this.pruefeEtappe(s, s.plan[s.nr - 1]!, s.etappeLauf?.text ?? s.letzterText ?? '', w.seit); return; }
        const da = await this.d.aktion(s.geraetId, 'auftraege', {}, 20_000).catch(() => undefined);
        if (GERAET_WEG.test(da?.error ?? 'nicht verbunden') && !da?.success) return;
        s.schritt = undefined;
        if (s.nr === 0) { await this.vorabInstallieren(s); return; } // v2048
        await this.etappeNeu(s, 'nach Unterbrechung');
      });
    }
    // v2034 — hochgeladene Builds: Apple verarbeitet sie meist 5 bis 30 min; hier (alle 10 min) nachfragen
    for (const s of this.staende.values()) {
      if (s.status !== 'laeuft' || (s.testflight?.phase !== 'hochladen' && s.testflight?.phase !== 'verarbeitung') || this.imUpload.has(s.id) || (geraetId && s.geraetId !== geraetId)) continue;
      n++;
      await this.seriell(s.id, () => this.testflightNachfragen(s));
    }
    return n;
  }

  /** v1398 — Läufe einer Akte (neueste zuerst) und Läufe ohne Akte (Migration beim Start). */
  laeufeDerAkte(akteId: string): ProjektStand[] { return this.liste().filter(s => s.akteId === akteId); }
  ohneAkte(): ProjektStand[] { return this.liste().filter(s => !s.akteId && s.status !== 'wartet_owner'); }
  setzeAkte(id: string, akteId: string, akteName?: string): void { const s = this.staende.get(id); if (!s) return; s.akteId = akteId; if (akteName) s.akteName = akteName; this.sichere(s); }

  /** v1457 — Läufe eines endgültig gelöschten Projekts entfernen (Speicher und Dateien); nur beendete — sonst 0 und nichts. */
  entferneLaeufe(akteId: string): number {
    const l = this.laeufeDerAkte(akteId);
    if (l.some(x => x.status === 'laeuft' || x.status === 'wartet_owner')) return 0;
    for (const x of l) { this.staende.delete(x.id); if (this.d.ordner) { try { rmSync(path.join(this.d.ordner, `${x.id}.json`), { force: true }); } catch { /* bleibt */ } } }
    return l.length;
  }

  /** v1455 — Laufstand nach einer Änderung von außen (z. B. Merge Request zusammengeführt) speichern. */
  merke(s: ProjektStand): void { if (this.staende.get(s.id) === s) this.sichere(s); }

  gehoertZuProjekt(auftragId: string): boolean { return [...this.staende.values()].some(s => s.auftragId === auftragId && s.status === 'laeuft'); }

  /** Start: Plan erstellen, Owner einmal fragen. Liefert die Projekt-ID sofort. */
  async starte(o: { /** v2048 */ kriterien?: string[]; vorgaben?: string[]; neueVorgaben?: string[]; geraetId: string; geraet: string; projekt: string; ziel: string; pruefBefehle?: string[]; grenzen?: Partial<Grenzen>; herkunft?: Herkunft; ownerId?: string; verzeichnisNeu?: boolean; gitUebernehmen?: boolean; akteId?: string; akteName?: string; nameNeu?: boolean; kontext?: PlanKontext; umgebung?: string; sudoSperre?: 'projekt' | 'geraet'; vorgefunden?: string[]; /** v1512 — Folgeauftrag mit Schalter „ohne Rückfrage“ */ ohneRueckfrage?: boolean; /** v1512 — Zeile vor der Planfrage (z. B. voriger Lauf abgebrochen) */ hinweis?: string; /** v2034 — ein Ja für den ganzen Lauf; upload = das Gerät kann zu TestFlight hochladen */ autopilot?: { upload: boolean } }): Promise<ProjektStand> {
    const g = { ...STANDARD_GRENZEN, ...(o.autopilot ? { maxFixVersuche: AUTOPILOT_FIX_VERSUCHE } : {}), ...(o.grenzen ?? {}) };
    const tfNoetig = testflightZiel(o.ziel);
    // v2035 — Folgelauf ohne Startkarte: hochladen nur, wenn der Owner das beim vorigen Lauf im Verzeichnis freigegeben hat
    const tfErlaubt = !!o.autopilot?.upload && (!o.ohneRueckfrage || this.letzterImVerzeichnis(o.geraetId, o.projekt)?.testflight?.erlaubt === true);
    // v2047 — keine erfundenen Freigabeschritte: außer das Ziel (vom Owner) verlangt sie
    const mitVorbehalt = hatVorbehalt(o.ziel);
    // v2048 — der Planer kennt Vorgaben und Kriterien (bisher bekamen die Projektregeln nur die Etappen)
    const alleVorgaben = [...new Set([...(o.vorgaben ?? []), ...(o.neueVorgaben ?? [])])];
    const planZiel = [o.ziel, alleVorgaben.length ? `Feste Vorgaben des Owners für dieses Projekt:\n${alleVorgaben.map(v => `- ${v}`).join('\n')}` : '', o.kriterien?.length ? `Fertig, wenn:\n${o.kriterien.map(k => `- ${k}`).join('\n')}` : '', o.autopilot && !mitVorbehalt ? PLAN_REGEL : ''].filter(Boolean).join('\n\n');
    const geplant = await this.d.planen(planZiel, o.kontext);
    const roh = o.autopilot && !mitVorbehalt ? ohneFreigabeEtappen(geplant) : geplant;
    if (!roh.length) throw new Error('Der Planer lieferte keine Etappen');
    const plan = begrenzePlan(roh, g.maxEtappen);
    const sperre = o.sudoSperre ?? (o.akteId && this.gesperrteAkten.has(o.akteId) ? 'projekt' as const : undefined);
    // ohne Startkarte hat der Owner geerbte Prüfbefehle nie gesehen; mit Sperre gelten sie dann nicht
    const autoGeerbt = !!o.ohneRueckfrage && this.letzterImVerzeichnis(o.geraetId, o.projekt)?.pruefAuto === true;
    const verwerfen = autoGeerbt && !!sperre;
    const s: ProjektStand = {
      id: `sat-${randomUUID().slice(0, 8)}`, geraetId: o.geraetId, geraet: o.geraet, projekt: o.projekt, ziel: o.ziel,
      pruefBefehle: verwerfen ? [] : [...new Set((o.pruefBefehle ?? []).map(b => b.trim()).filter(Boolean))] /* v1390 doppelte (Build = Test) nur einmal */, grenzen: g, herkunft: o.herkunft, ownerId: o.ownerId,
      ...(o.gitUebernehmen && !o.verzeichnisNeu ? { gitUebernehmen: true } : {}), ...(o.akteId ? { akteId: o.akteId } : {}), ...(o.akteName ? { akteName: o.akteName } : {}), ...(o.umgebung ? { umgebung: o.umgebung } : {}), ...(sperre ? { sudoSperre: true } : {}), ...(autoGeerbt && !verwerfen ? { pruefAuto: true } : {}), ...(o.vorgefunden?.length ? { vorgefunden: pfadeSicher(o.vorgefunden) } : {}), ...(o.kontext?.vorherige?.length || o.kontext?.bestand ? { bestehend: true } : {}), grenzenStand: 1394, ...(o.autopilot ? { autopilot: true } : {}), ...(tfNoetig ? { testflight: { noetig: true, ...(tfErlaubt ? { erlaubt: true } : {}) } } : {}), status: 'wartet_owner', plan, nr: 0, erledigt: [], fixVersuch: 0, kostenUsd: 0, etappeKostenUsd: 0, start: this.jetzt(), aktualisiert: this.jetzt(),
    };
    if (o.kriterien?.length) s.kriterien = o.kriterien;
    if (o.neueVorgaben?.length) s.neueVorgaben = o.neueVorgaben;
    if (verwerfen) this.pruefAusAkte(s);
    const text = planFrage({ kriterien: s.kriterien, ...(alleVorgaben.length ? { vorgaben: { alle: alleVorgaben.length, neu: o.neueVorgaben ?? [] } } : {}), ...(o.autopilot ? { vorab: vorabWerkzeuge(`${o.ziel}\n${plan.join('\n')}`) } : {}), geraet: s.geraet, projekt: s.projekt, ziel: s.ziel, plan, pruefBefehle: s.pruefBefehle, g, gekuerzt: roh.length > plan.length, verzeichnisNeu: o.verzeichnisNeu, gitUebernehmen: s.gitUebernehmen, name: s.akteName, nameNeu: o.nameNeu, laeufeBisher: o.kontext?.vorherige?.length, umgebung: o.umgebung, sudoSperre: sperre, vorgefunden: s.vorgefunden, ...(o.autopilot ? { autopilot: { ...(tfNoetig ? { testflight: o.autopilot.upload ? 'bereit' as const : 'fehlt' as const } : {}) } } : {}) });
    const planText = o.hinweis ? `${o.hinweis}\n\n${text}` : text;
    if (o.ohneRueckfrage) {
      // v1512 — Schalter „Folgeaufträge ohne Rückfrage starten“ (Owner 19.10., Standard aus): Plan melden und direkt freigeben
      const nonce = randomUUID();
      s.frage = { nonce, art: 'plan', text: planText };
      this.sichere(s);
      try { s.vorgangId = await this.d.vorgang?.anlegen(s); } catch { /* optional */ }
      await this.d.melde(s, `▶ Folgeauftrag ohne Rückfrage gestartet (Schalter am Projekt).\n\n${planText}`).catch(() => undefined);
      this.d.logger.info({ id: s.id, geraet: s.geraet, projekt: s.projekt, etappen: plan.length }, 'v1512 Folgeauftrag ohne Rückfrage gestartet');
      void this.antwort(s.id, nonce);
      return s;
    }
    await this.stelleFrage(s, 'plan', planText);
    try { s.vorgangId = await this.d.vorgang?.anlegen(s); } catch { /* optional */ }
    this.sichere(s);
    this.d.logger.info({ id: s.id, geraet: s.geraet, projekt: s.projekt, etappen: plan.length }, 'v1387 Satelliten-Projekt geplant');
    return s;
  }

  private async stelleFrage(s: ProjektStand, art: FrageArt, text: string, mutation?: Mutation, installation?: { werkzeug: string; quelle: string; paket: string }, extra?: { ownerAbnahme?: boolean; pruefVorschlag?: string[] }): Promise<void> {
    const nonce = randomUUID();
    s.frage = { nonce, art, text, ...(mutation ? { mutation } : {}), ...(installation ? { installation } : {}), ...(extra?.ownerAbnahme ? { ownerAbnahme: true } : {}), ...(extra?.pruefVorschlag?.length ? { pruefVorschlag: extra.pruefVorschlag } : {}) };
    if (art !== 'plan') s.status = 'wartet_owner';
    this.sichere(s);
    await this.d.frage(s, text, nonce);
    if (art !== 'plan') await this.d.melde(s, text, 'frage').catch(() => undefined); // v1419 G3 — Rückfrage auch im Projektfaden (die Bestätigung selbst geht wie bisher)
    if (art !== 'plan') await this.d.vorgang?.stand?.(s, `Wartet auf dich: ${text.split('\n')[0]!.slice(0, 150)}`, true).catch(() => undefined);
  }

  /** Owner hat bestätigt (Bestätigungs-Queue ruft mit der Einmal-Kennung). Falsche oder alte Kennungen bewirken nichts. */
  antwort(id: string, nonce: string): Promise<boolean> {
    const s = this.staende.get(id);
    if (!s?.frage || s.frage.nonce !== nonce || s.status === 'fertig' || s.status === 'abgebrochen') return Promise.resolve(false);
    const f = s.frage;
    s.frage = undefined;
    return this.seriell(id, async () => {
      if (f.art === 'plan') {
        // v1512 P1 — nie zwei Läufe im selben Verzeichnis: läuft dort inzwischen ein anderer, wird dieser zum Folgeauftrag
        const anderer = this.aktivImVerzeichnis(s.geraetId, s.projekt, s.id);
        if (anderer && anderer.status === 'laeuft') {
          const pos = await this.d.alsFolgeauftrag?.(s, anderer).catch(() => undefined);
          await this.beende(s, 'abgebrochen', `von Alfred eingereiht: im Verzeichnis läuft schon ${anderer.akteName ?? anderer.id} (${anderer.id})${pos ? ` — als Folgeauftrag Nr. ${pos} vorgemerkt` : ''}`, { ohneNachruecken: true });
          return;
        }
        s.status = 'laeuft'; s.start = this.jetzt();
        // v1398 — Akte zuordnen bzw. anlegen (erst mit der Freigabe: abgelehnte Pläne legen keine Akte an)
        if (this.d.akte) { const a = await this.d.akte.zuordnen(s).catch((err: Error) => { this.d.logger.warn({ id: s.id, err: err.message }, 'v1398 Akte nicht zugeordnet'); return undefined; }); if (a) s.akteId = a; }
        await this.vorabInstallieren(s); return;
      }
      if (f.art === 'installieren' && f.installation) { await this.installiereUndWiederhole(s, f.installation); return; } // v1410 R3c
      if (f.art === 'mutation' && f.mutation) {
        const rest = s.plan.slice(s.nr);
        s.plan = [...s.plan.slice(0, s.nr), ...this.d.anwenden(rest, s.nr, f.mutation)];
        await this.d.melde(s, `Plan geändert nach deiner Bestätigung (${f.mutation.kind}); jetzt ${s.plan.length} Etappen.`);
      }
      if (f.art === 'weiter' && f.ownerAbnahme) { await this.ownerAbnahme(s); return; } // v1484 F1
      if (f.art === 'pruefung' && f.pruefVorschlag?.length) { await this.uebernimmPruefbefehle(s, f.pruefVorschlag); return; } // v1485 F2
      s.status = 'laeuft';
      if (f.art === 'testflight' && s.testflight?.archiv) { await this.testflightHochladen(s); return; } // v2036 — gilt nur für dieses Archiv, nicht für den Lauf oder Folgeläufe
      if (f.art === 'owner') { // v2034 — Handgriff erledigt: Upload wiederholen bzw. Etappe neu starten
        if (s.testflight?.archiv && s.testflight.phase === 'hochladen') { await this.testflightHochladen(s); return; }
        s.hinweise = [...(s.hinweise ?? []), `Der Owner meldet als erledigt: ${(s.ownerGefragt ?? []).slice(-6).join(' | ')}. Prüfe es und mach weiter.`, ...(s.letztesProtokoll ? [`Die letzte Abnahme dieser Etappe war rot:\n${s.letztesProtokoll.slice(0, 1500)}`] : [])];
        await this.etappeNeu(s, 'nach Handgriff'); return;
      }
      await this.naechsteEtappe(s);
    }).then(() => true);
  }

  /**
   * v2034 — Autopilot für einen laufenden Lauf ein- oder ausschalten (Einschalten nur nach einer Bestätigung des Owners, das prüft
   * der Aufrufer). Offene Rückfragen, die der Autopilot selbst entscheiden darf, sind damit beantwortet.
   */
  async autopilotSetzen(id: string, an: boolean, /** v2036 — die bestätigte Karte nannte den Upload zu TestFlight */ upload = false): Promise<boolean> {
    const s = this.staende.get(id);
    if (!s || s.status === 'fertig' || s.status === 'abgebrochen') return false;
    s.autopilot = an || undefined;
    if (an) s.grenzen.maxFixVersuche = Math.max(s.grenzen.maxFixVersuche, AUTOPILOT_FIX_VERSUCHE);
    if (an && testflightZiel(s.ziel)) s.testflight = { ...(s.testflight ?? {}), noetig: true, erlaubt: upload || undefined };
    else if (s.testflight) s.testflight.erlaubt = undefined; // v2035 — steht der Upload nicht auf der Karte, bleibt er eine eigene Frage
    this.sichere(s);
    this.d.logger.info({ id, an }, 'v2034 Autopilot geändert');
    await this.d.melde(s, an ? '🧭 Autopilot an: Ich arbeite ohne weitere Rückfragen bis zum Ziel. Bei Kosten, neuen Konten oder Lizenzen, Löschen außerhalb des Projekts und öffentlicher Veröffentlichung frage ich weiterhin.' : '🧭 Autopilot aus: Ich frage wieder wie bisher.').catch(() => undefined);
    const f = s.frage;
    if (an && f && (f.ownerAbnahme || (f.art === 'pruefung' && !s.sudoSperre) || (f.art === 'installieren' && !s.sudoSperre) || (f.art === 'testflight' && !!s.testflight?.erlaubt) || (f.art === 'mutation' && !(f.mutation && this.neueEtappen(f.mutation).some(brauchtOwner))))) {
      await this.d.kartenZurueckziehen?.(s).catch(() => 0);
      void this.antwort(id, f.nonce);
    }
    return true;
  }

  /**
   * v2036 — sudo-Sperre des Projekts gilt sofort auch für laufende Läufe. Aufheben wirkt erst beim nächsten Lauf: hier ist nicht
   * erkennbar, ob daneben die Sperre am Gerät gilt.
   */
  sudoSperren(akteId: string): number {
    this.gesperrteAkten.add(akteId);
    let n = 0;
    for (const s of this.staende.values()) {
      if (s.akteId !== akteId || s.sudoSperre || s.status === 'fertig' || s.status === 'abgebrochen') continue;
      s.sudoSperre = true; n++;
      // v2038 — ungefragt übernommene Prüfbefehle laufen außerhalb der Sperren von Claude Code: ab jetzt entscheidet der Owner
      if (s.pruefAuto) {
        s.pruefBefehle = []; s.pruefAuto = undefined;
        this.pruefAusAkte(s);
      }
      this.sichere(s);
    }
    return n;
  }

  private pruefAusAkte(s: ProjektStand): void {
    void this.d.pruefBefehleSetzen?.(s, []).catch((err: Error) => this.d.logger.warn({ id: s.id, err: err.message }, 'v2038 Prüfbefehle in der Akte nicht zurückgenommen'));
  }

  /** v2038 — Sperre aufgehoben: gilt für neue Läufe. */
  sudoFreigeben(akteId: string): void { this.gesperrteAkten.delete(akteId); }

  /** v2034 — Ordner laufender, freigegebener Autopilot-Läufe eines Geräts: Lese- und Prüfbefehle dort brauchen keine Einzelbestätigung (v2035: nicht bei sudo-Sperre, Projektskripte liefen sonst außerhalb der Sperre). */
  autopilotOrdner(geraetId: string): string[] {
    return [...this.staende.values()].filter(s => s.autopilot && !s.sudoSperre && s.nr > 0 && s.geraetId === geraetId && (s.status === 'laeuft' || s.status === 'wartet_owner')).map(s => s.projekt);
  }

  /**
   * v1454 — Rückfrage per „Nein“ abgelehnt oder unbeantwortet abgelaufen (Bestätigungs-Queue, egal ob Telegram, Web oder App).
   * Realfall 15.10.: ein abgelehnter Plan blieb ohne Ende „wartet auf dich“ — nur die Projektansicht kannte die Ablehnung.
   * Plan → abgebrochen; Installation/Planänderung abgelehnt → ohne sie weiter; „Weitermachen?“ abgelehnt oder jede Rückfrage
   * abgelaufen → angehalten (fortsetzbar). Falsche oder alte Kennungen bewirken nichts.
   */
  abgelehnt(id: string, nonce: string, wie: 'abgelehnt' | 'abgelaufen'): Promise<boolean> {
    const s = this.staende.get(id);
    if (!s?.frage || s.frage.nonce !== nonce || s.status === 'fertig' || s.status === 'abgebrochen') return Promise.resolve(false);
    const art = s.frage.art;
    if (art === 'plan') return this.stoppe(id, wie === 'abgelehnt' ? 'Plan vom Owner abgelehnt' : 'Plan nicht bestätigt (Rückfrage abgelaufen)');
    if (wie === 'abgelehnt' && (art === 'installieren' || art === 'mutation')) return this.weiterOhneAenderung(id);
    if (wie === 'abgelehnt' && art === 'pruefung') return this.ohneVorschlag(id); // v1485 F2
    s.frage = undefined;
    return this.seriell(id, async () => {
      await this.beende(s, 'angehalten', wie === 'abgelehnt' ? 'Owner: nicht weitermachen' : 'Rückfrage unbeantwortet abgelaufen');
    }).then(() => true);
  }

  /** v1512 P2 — Standard „von Alfred gestoppt“; „vom Owner …“ nur, wenn der Owner selbst stoppt (Aufrufer gibt es an). */
  stoppe(id: string, grund = 'von Alfred gestoppt'): Promise<boolean> {
    const s = this.staende.get(id);
    if (!s || s.status === 'fertig' || s.status === 'abgebrochen') return Promise.resolve(false);
    return this.seriell(id, async () => {
      if (s.auftragId) { try { await this.d.aktion(s.geraetId, 'auftrag_abbrechen', { id: s.auftragId }, 30_000); } catch { /* Gerät weg */ } }
      await this.beende(s, 'abgebrochen', grund);
    }).then(() => true);
  }

  /** v1512 P1 — aktiver Lauf (läuft oder wartet auf den Owner) im selben Verzeichnis desselben Geräts; andere Verzeichnisse zählen nicht. */
  aktivImVerzeichnis(geraetId: string, projekt: string, ausser?: string): ProjektStand | undefined {
    const k = pfadSchluessel(geraetId, projekt);
    return [...this.staende.values()].find(x => x.id !== ausser && (x.status === 'laeuft' || x.status === 'wartet_owner') && pfadSchluessel(x.geraetId, x.projekt) === k);
  }

  /** v2057 — läuft auf dem Gerät gerade irgendein Projekt? */
  laeuftAufGeraet(geraetId: string): boolean { return [...this.staende.values()].some(x => x.geraetId === geraetId && x.status === 'laeuft' && !x.wartetAufClaude); }

  /** v2053 — Projekt liegt jetzt woanders: beendete Läufe zeigen auf den neuen Ordner (Autopilot und Upload-Freigabe hängen am Verzeichnis). */
  umziehen(akteId: string, pfad: string): number {
    const l = this.laeufeDerAkte(akteId).filter(s => s.status !== 'laeuft' && s.status !== 'wartet_owner');
    for (const s of l) { s.projekt = pfad; this.sichere(s); }
    return l.length;
  }

  /** v1512 P1 — zuletzt beendeter Lauf eines Verzeichnisses (für den Hinweis beim Nachrücken). */
  letzterImVerzeichnis(geraetId: string, projekt: string): ProjektStand | undefined {
    const k = pfadSchluessel(geraetId, projekt);
    return [...this.staende.values()].filter(x => pfadSchluessel(x.geraetId, x.projekt) === k && (x.status === 'fertig' || x.status === 'abgebrochen' || x.status === 'angehalten'))
      .sort((a, b) => b.aktualisiert - a.aktualisiert)[0];
  }

  /** Ende-Meldung eines Auftrags (R1). Gehört er zu einem laufenden Projekt, geht es dort weiter. */
  auftragEnde(e: GeraetEreignis): boolean {
    const s = [...this.staende.values()].find(x => x.auftragId === e.auftragId && x.status === 'laeuft');
    if (!s) return false;
    void this.seriell(s.id, () => this.nachAuftrag(s, e));
    return true;
  }

  /** Nach Neustart des Gehirns: offene Aufträge am Gerät abfragen; sonst kommt das Ende über das Nachreichen (R1). */
  async fortsetzen(): Promise<number> {
    let n = 0;
    for (const s of this.staende.values()) {
      if (s.status !== 'laeuft' || !s.auftragId) continue;
      n++;
      const id = s.auftragId;
      await this.seriell(s.id, async () => {
        const st = await this.d.aktion(s.geraetId, 'auftrag_stand', { id }, 30_000).catch(() => undefined);
        const daten = st?.data as { laeuft?: boolean; status?: string } | undefined;
        if (!st?.success || daten?.laeuft) return; // Gerät offline oder Auftrag läuft: Ende kommt als Ereignis
        const er = await this.d.aktion(s.geraetId, 'auftrag_ergebnis', { id }, 30_000).catch(() => undefined);
        const e = er?.data as { status?: string; text?: string; kosten?: number; dauerMs?: number; fehler?: string; dateien?: string[]; dateienAnzahl?: number; dauerS?: number; changelogGeaendert?: boolean; limitBis?: number } | undefined;
        if (s.auftragId !== id) return;
        // v1426 — Ende-Daten wie beim Ereignis übernehmen (ältere Satelliten liefern sie nicht)
        await this.nachAuftrag(s, { typ: 'ereignis', art: 'auftrag', auftragId: id, status: (e?.status === 'fertig' ? 'fertig' : 'fehler'), titel: '', projekt: s.projekt, text: e?.text ?? '', kosten: e?.kosten, ...(e?.fehler ? { fehler: e.fehler } : {}), ...(Array.isArray(e?.dateien) ? { dateien: e!.dateien, dateienAnzahl: e!.dateienAnzahl } : {}), ...(typeof e?.dauerS === 'number' ? { dauerS: e.dauerS } : {}), ...(typeof e?.changelogGeaendert === 'boolean' ? { changelogGeaendert: e.changelogGeaendert } : {}), ...(typeof e?.limitBis === 'number' ? { limitBis: e.limitBis } : {}) } as GeraetEreignis);
      });
    }
    return n;
  }

  // ── Ablauf ──────────────────────────────────────────────────

  /**
   * v2048 — Programme, die Ziel oder Plan nennen, vor Etappe 1 bereitstellen (Realfall eRolla 26.12.: Blender war gewünscht, nie
   * installiert, und die Läufe bauten Ersatzformen im Code). Danach startet die erste Etappe.
   */
  private async vorabInstallieren(s: ProjektStand): Promise<void> {
    if (s.autopilot) {
      const windows = /windows/i.test(s.umgebung ?? '');
      for (const w of vorabWerkzeuge(`${s.ziel}\n${s.plan.join('\n')}`)) {
        if ((s.installiertGefragt ?? []).includes(w)) continue;
        const e = werkzeugEinordnen(w, s.umgebung);
        if (e.art !== 'paket' || (s.sudoSperre && e.quelle === 'apt')) continue; // meldet die Etappe als FEHLT
        s.schritt = { art: 'installieren', seit: this.jetzt() }; this.sichere(s);
        this.imSchritt.add(s.id);
        const r = await this.d.aktion(s.geraetId, 'pruefen_befehl', { pruefungen: [{ art: 'befehl', ziel: vorhandenBefehl(w, windows), cwd: s.projekt, timeoutS: 30 }] }, 60_000).catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message })).finally(() => this.imSchritt.delete(s.id));
        if (s.status !== 'laeuft') return;
        const da = r.success && (r.data as { ok?: boolean } | undefined)?.ok === true;
        this.d.logger.info({ id: s.id, werkzeug: w, vorhanden: da }, 'v2048 Programm vor Etappe 1 geprüft');
        const h = da ? `${w} ist auf dem Gerät vorhanden` : await this.installiere(s, { werkzeug: w, quelle: e.quelle, paket: e.paket });
        if (s.status !== 'laeuft') return;
        if (h === undefined) return; // Gerät weg: nachholen() setzt hier fort
        s.schritt = undefined;
        s.installiertGefragt = [...(s.installiertGefragt ?? []), w];
        s.hinweise = [...(s.hinweise ?? []), h];
        this.sichere(s);
      }
    }
    await this.naechsteEtappe(s);
  }

  private async naechsteEtappe(s: ProjektStand): Promise<void> {
    if (s.nr >= s.plan.length) { await this.amZiel(s); return; }
    s.nr += 1; s.fixVersuch = 0; s.etappeKostenUsd = 0; s.etappeLauf = undefined; s.bilder = undefined;
    await this.etappeNeu(s);
  }

  /** v2034 — Auftrag der aktuellen Etappe (erster Start, Fortsetzen, nach Installation oder Handgriff); Hinweise gehen einmal mit. */
  private async etappeNeu(s: ProjektStand, zusatz?: string): Promise<void> {
    this.archivVerwerfen(s);
    const auftrag = etappenAuftrag({ ziel: s.ziel, plan: s.plan, nr: s.nr, pruefBefehle: s.pruefBefehle, bestehend: s.bestehend, vorgefunden: s.vorgefunden, umgebung: s.umgebung, fakten: this.fakten(s), kriterien: s.kriterien, ...this.autopilotAngaben(s) });
    s.hinweise = undefined;
    await this.starteAuftrag(s, auftrag, zusatz ? `Etappe ${s.nr}: ${zusatz}` : `Etappe ${s.nr}: ${s.plan[s.nr - 1]!.slice(0, 60)}`);
  }

  /** v2047 — was Alfred bei Apple schon geprüft hat, auch aus früheren Läufen desselben Verzeichnisses (die zwei neuesten Builds). */
  private fakten(s: ProjektStand): string[] {
    const k = pfadSchluessel(s.geraetId, s.projekt);
    const da = [...this.staende.values()].filter(x => x.testflight?.stand === 'VALID' && x.testflight.build && pfadSchluessel(x.geraetId, x.projekt) === k).sort((a, b) => b.start - a.start).slice(0, 2);
    return da.length ? [`In TestFlight und von Apple verarbeitet: ${da.map(x => `Build ${x.testflight!.build}`).join(', ')}.`] : [];
  }

  /** v2047 — Bitten, die der freigegebene Lauf ohnehin abdeckt (Upload, Push, Stand bei Apple), nicht an den Owner geben. */
  private ohneGedeckte(s: ProjektStand, l: string[]): string[] {
    if (!s.autopilot || hatVorbehalt(s.ziel)) return l;
    return s.testflight?.erlaubt ? ohneFreigabeBitten(ohneUploadSchritte(l)) : l;
  }

  /** v2047 — offene Punkte aus den Berichten: Handgriffe aller Etappen (neueste zuerst), dazu „Offen“ der letzten. */
  private offenFuerOwner(s: ProjektStand): string[] {
    const e = [...s.erledigt].sort((a, b) => b.nr - a.nr);
    const text = (x: EtappenErgebnis | undefined) => x?.zusammenfassung ?? x?.text ?? '';
    return [...new Set([...this.ohneGedeckte(s, e.flatMap(x => ownerSchritte(text(x)))).slice(0, 6), ...offenePunkte(text(e[0]))])];
  }

  /**
   * v2047 — Datei oder Angabe für einen Lauf, der genau darauf wartet: geht mit dem nächsten Versuch der Etappe mit. Das Ja des Owners
   * auf die Rückfrage ersetzt es nicht.
   */
  nachreichen(geraetId: string, projekt: string, text: string): ProjektStand | undefined {
    const s = this.aktivImVerzeichnis(geraetId, projekt);
    if (s?.status !== 'wartet_owner' || s.frage?.art !== 'owner' || !s.autopilot) return undefined;
    s.hinweise = [...(s.hinweise ?? []), text];
    this.sichere(s);
    return s;
  }

  /** Nach neuer Arbeit am Code gilt ein früher gemeldetes Archiv nicht mehr (sonst ginge der Stand vor dem Fix zu Apple). */
  private archivVerwerfen(s: ProjektStand): void {
    if (s.testflight?.archiv) { s.testflight.archiv = undefined; s.testflight.phase = undefined; s.testflight.stand = undefined; }
  }

  private autopilotAngaben(s: ProjektStand): { autopilot?: { testflight?: boolean; hinweise?: string[] } } {
    return s.autopilot ? { autopilot: { ...(s.testflight?.noetig ? { testflight: true } : {}), ...(s.hinweise?.length ? { hinweise: s.hinweise } : {}) } } : {};
  }

  /**
   * v2034 — Plan abgearbeitet. Gehört ein Build in TestFlight zum Ziel, ist der Lauf erst fertig, wenn Apple ihn verarbeitet hat
   * (Realfall 25.12.: „5/5 fertig“, bei Apple war nichts). Fehlt er, folgt einmal eine eigene Etappe, danach ehrlich angehalten.
   */
  private async amZiel(s: ProjektStand): Promise<void> {
    const tf = s.testflight;
    // ohne Autopilot kennt Claude Code den festen Weg nicht: Ende wie bisher
    if (s.autopilot && tf?.noetig && tf.stand !== 'VALID') {
      if (!tf.etappeErgaenzt) {
        tf.etappeErgaenzt = true;
        s.plan = [...s.plan, TESTFLIGHT_ETAPPE];
        await this.d.melde(s, '🧭 Alle geplanten Etappen sind durch, aber in TestFlight ist noch kein Build. Ich hänge eine Etappe dafür an.').catch(() => undefined);
        await this.naechsteEtappe(s);
        return;
      }
      await this.beende(s, 'angehalten', 'Ziel nicht erreicht: kein verarbeiteter Build in TestFlight');
      return;
    }
    await this.beende(s, 'fertig');
  }

  private async starteAuftrag(s: ProjektStand, auftrag: string, titel: string): Promise<void> {
    const grenze = grenzeErreicht({ kostenUsd: s.kostenUsd, startMs: s.start, jetztMs: this.jetzt(), g: s.grenzen });
    if (grenze) { await this.beende(s, 'angehalten', grenze); return; }
    // v1394 — mit Budget: Claude Code bekommt das Restbudget und hält es selbst ein (--max-budget-usd)
    const rest = s.grenzen.budgetUsd !== undefined ? Math.max(0.05, Number((s.grenzen.budgetUsd - s.kostenUsd).toFixed(2))) : undefined;
    const protokoll = { lauf: s.id, nr: s.nr, ...(s.fixVersuch ? { fix: s.fixVersuch } : {}), an: await this.protokollAn(s) }; // v1425
    if (!auftrag.includes('Projektregeln des Owners (gelten für jede Etappe)')) auftrag = `${auftrag}${konventionsBlock(await this.konventionen(s))}`; // v1426 — jede Etappe, jeder Fix, jeder Nachtrag; nach Warten aufs Gerät nicht doppelt
    // v1455 — Merge-Request-Modus: Zweig vor dem ersten Auftrag, Kommentare des Owners aus dem MR in den Auftrag
    if (!auftrag.includes('Startangabe: Ist das Projekt') && (!s.bestehend || await this.d.devAktiv?.(s).catch(() => false))) auftrag = `${auftrag}\n${START_REGEL}`; // v1460
    const vor: { hinweise?: string; meldung?: string } | undefined = await this.d.vorEtappe?.(s).catch((err: Error) => ({ meldung: `⚠️ Merge Request: ${err.message}` }));
    if (vor?.hinweise) auftrag = `${auftrag}${vor.hinweise}`;
    if (vor?.meldung) await this.d.melde(s, vor.meldung).catch(() => undefined);
    s.letzterAuftrag = { auftrag, titel }; s.wartetAufClaude = undefined; // v2067
    const r = await this.d.aktion(s.geraetId, 'auftrag_starten', { projekt: s.projekt, auftrag, titel, ...(rest !== undefined ? { max_kosten_usd: rest } : {}), ...(s.gitUebernehmen ? { git_uebernehmen: true } : {}), ...(s.sudoSperre ? { sudo_sperre: true } : {}), ...(s.autopilot ? { autopilot: true } : {}), protokoll }, 150_000);
    const id = (r.data as { id?: string } | undefined)?.id;
    // v1415 — Realfall 13.10. 01:11: Etappe 2 sollte genau starten, als der Satellit für ein Update kurz weg war → Projekt angehalten.
    // Ein nicht verbundenes Gerät hält das Projekt nicht an: die Etappe startet, sobald es wieder da ist (höchstens 24 h).
    if (!r.success && (GERAET_WEG.test(r.error ?? '') || /antwortete nicht/i.test(r.error ?? ''))) {
      const erstes = !s.wartetAufGeraet;
      s.wartetAufGeraet = { auftrag, titel, seit: s.wartetAufGeraet?.seit ?? this.jetzt() };
      this.sichere(s);
      this.d.logger.info({ id: s.id, etappe: s.nr, geraet: s.geraet }, 'v1415 Etappe wartet auf das Gerät');
      if (erstes) {
        await this.d.melde(s, `⏳ ${s.geraet} ist gerade nicht verbunden — Etappe ${s.nr}/${s.plan.length} startet, sobald es wieder da ist.`);
        await this.d.vorgang?.stand?.(s, `Etappe ${s.nr}/${s.plan.length} wartet auf ${s.geraet}`, false).catch(() => undefined);
      }
      return;
    }
    if (!r.success || !id) { await this.beende(s, 'angehalten', `Auftrag nicht gestartet: ${r.error ?? 'keine Kennung'}`); return; }
    s.wartetAufGeraet = undefined;
    s.auftragId = id;
    s.etappeStart = this.jetzt();
    // v1397 — Ergebnis der Git-Übernahme melden (einmal; ältere Satelliten liefern nichts → ohne Meldung)
    const gitText = s.gitUebernehmen ? gitMeldung((r.data as { git?: GitErgebnis } | undefined)?.git) : undefined;
    s.gitUebernehmen = undefined;
    this.sichere(s);
    if (gitText) await this.d.melde(s, gitText);
    this.d.logger.info({ id: s.id, etappe: s.nr, fix: s.fixVersuch, auftrag: id }, 'v1387 Etappe gestartet');
    // v1392 — sichtbar machen, dass etwas läuft (Fix-Versuche haben ihre eigene Meldung)
    if (!s.fixVersuch && s.sperreSeit === undefined) await this.d.melde(s, `▶ Etappe ${s.nr}/${s.plan.length} gestartet: ${s.plan[s.nr - 1]!.slice(0, 140)}`);
    await this.d.vorgang?.stand?.(s, `Etappe ${s.nr}/${s.plan.length}${s.fixVersuch ? ` (Fix ${s.fixVersuch})` : ''} läuft seit ${uhrzeit(s.etappeStart)}`, false).catch(() => undefined);
  }

  private async nachAuftrag(s: ProjektStand, e: GeraetEreignis): Promise<void> {
    if (s.auftragId !== e.auftragId || s.status !== 'laeuft') return;
    s.auftragId = undefined;
    const kosten = e.kosten ?? 0;
    s.kostenUsd += kosten; s.etappeKostenUsd += kosten;
    // v2067 — vor jeder Auswertung: die Meldung „Limit erreicht“ ist kein Bericht (Realfall eRolla 01.01.: neun Etappen ohne Arbeit „abgenommen“)
    const sperre = claudeSperre(e);
    if (sperre) { await this.warteAufClaude(s, sperre, e); return; }
    s.sperreSeit = undefined;
    // v2048 — ein reiner Bilder-Nachtrag ersetzt die Zusammenfassung der Etappe nicht
    if (!(s.bilder?.nr === s.nr && s.bilder.bericht && !s.bilder.gebessert)) s.letzterText = (e.text ?? '').slice(-400);
    // v1417 G1 — Bericht der Etappe sammeln (Fix-Versuche ergänzen Dateien und Dauer, der letzte Text zählt)
    const alt = s.etappeLauf;
    const dateien = [...new Set([...(alt?.dateien ?? []), ...(e.dateien ?? [])])].slice(0, 200);
    s.etappeLauf = { text: (e.text ?? '').slice(-8000) || alt?.text || '', dateien, dateienAnzahl: Math.max(dateien.length, (alt?.dateienAnzahl ?? 0) + (e.dateienAnzahl ?? 0) - (e.dateien?.filter(d => alt?.dateien.includes(d)).length ?? 0)), dauerS: (alt?.dauerS ?? 0) + (e.dauerS ?? 0) };
    // v2048 — nach einem Bilder-Nachtrag bleibt der eigentliche Bericht der Etappe erhalten
    if (s.bilder?.nr === s.nr && s.bilder.bericht) { s.etappeLauf.text = `${s.bilder.bericht}\n\n${s.etappeLauf.text}`.slice(-8000); s.bilder.bericht = undefined; }
    // v2052 — nur die Etappen, die danach gefragt werden (Realfall 27.12.: Etappe 1 zählte ihre Kriterien selbst durch, Nr. 3 war dort die Bildrate)
    if (s.kriterien?.length && s.nr >= letzteArbeitsetappe(s.plan)) s.kriterienStand = { ...(s.kriterienStand ?? {}), ...kriterienStand(e.text ?? '', s.kriterien.length) };
    this.bilderMerken(s, e.text ?? '');
    const archiv = testflightArchiv(e.text ?? ''); // v2034
    if (archiv) s.testflight = { ...(s.testflight ?? {}), archiv, phase: undefined, stand: undefined, versuche: 0 };
    this.sichere(s);
    const etappe = s.plan[s.nr - 1]!;
    if (e.status === 'abgebrochen') { await this.beende(s, 'abgebrochen', 'Auftrag am Gerät abgebrochen'); return; }
    // v2047 — vor Changelog und Abnahme: bei grünen Prüfbefehlen las bisher niemand FEHLT und OWNER (Realfall eRolla 26.12.: drei Läufe
    // ohne die nötige Datei „abgenommen“)
    if (e.status === 'fertig') {
      const text = e.text ?? '';
      const werkzeuge = s.autopilot ? fehlendeWerkzeuge(text, '', 8).filter(w => bekanntesWerkzeug(w) && !(s.installiertGefragt ?? []).includes(w)) : [];
      if (werkzeuge.length && s.pruefBefehle.length && await this.fehlendesBehandeln(s, etappe, werkzeuge.map(w => `FEHLT: ${w}`).join('\n'), '')) return;
      const halt = archiv || werkzeuge.length ? [] : this.ohneGedeckte(s, blocker(text));
      if (halt.length) {
        await this.vermerke(s, { ok: false, geprueft: false });
        await this.frageOwner(s, halt, true);
        return;
      }
    }
    // v1426 — Projektregel „CHANGELOG pflegen": fehlt der Eintrag nach einer erfolgreichen Etappe, einmal nachtragen lassen (vor der Abnahme).
    // Ältere Satelliten melden changelogGeaendert nicht → keine Prüfung (nie raten).
    if (e.changelogGeaendert === true) s.changelogOk = s.nr;
    // v2047 — reine Prüf- und Doku-Etappen brauchen keinen Eintrag (Dateiliste fehlt bei älteren Satelliten → wie bisher)
    const nurDoku = Array.isArray(e.dateien) && (e.dateienAnzahl ?? e.dateien.length) <= e.dateien.length && e.dateien.every(d => /\.(md|txt)$/i.test(d) || /(^|[\\/])\.alfred[\\/]/.test(d));
    if (e.status === 'fertig' && !nurDoku && e.changelogGeaendert === false && s.changelogOk !== s.nr && s.changelogNachgetragen !== s.nr) {
      const k = await this.konventionen(s);
      if (changelogPflicht(k)) {
        s.changelogNachgetragen = s.nr; this.sichere(s);
        this.d.logger.info({ id: s.id, etappe: s.nr }, 'v1426 Changelog fehlt — Nachtrag');
        await this.d.melde(s, `📝 Etappe ${s.nr}: CHANGELOG.md wurde nicht ergänzt — Alfred lässt den Eintrag nachtragen (Projektregel).`);
        await this.starteAuftrag(s, changelogAuftrag({ nr: s.nr, etappe, format: k?.changelog?.format, zusammenfassung: s.etappeLauf?.text }), `Etappe ${s.nr}: Changelog nachtragen`);
        return;
      }
    }

    if (!s.pruefBefehle.length) {
      // v1410 R3c — auch ohne Abnahme: meldet Claude Code ein fehlendes Werkzeug, zuerst nach der Installation fragen
      if (await this.fehlendesBehandeln(s, etappe, e.text ?? '', '')) return;
      // v2034 — Autopilot: ein gescheiterter Auftrag wird repariert, nicht zur Frage „weitermachen?“
      if (s.autopilot && e.status !== 'fertig') { await this.nachRot(s, etappe, `Der Auftrag endete mit einem Fehler: ${(e.fehler ?? e.text ?? 'ohne Angabe').slice(-3000)}`); return; }
      // v1485 F2 — Prüfbefehle aus dem Projekt vorschlagen (einmal je Lauf, nur nach einer fertigen Etappe)
      if (e.status === 'fertig' && !s.pruefVorschlagAus && this.d.pruefVorschlag) {
        const v = await this.d.pruefVorschlag(s).catch(() => undefined);
        // v2034 — Autopilot übernimmt sie selbst (steht auf der Startkarte). Bei gesperrtem sudo fragt er: das Skript stammt aus dem Lauf und
        // liefe außerhalb der Sperren von Claude Code
        if (v?.befehle.length && s.autopilot && !s.sudoSperre) { await this.uebernimmPruefbefehle(s, v.befehle, true); return; }
        if (v?.befehle.length) { await this.frageVorschlag(s, etappe, v); return; }
      }
      if (e.status === 'fertig') {
        s.schritt = { art: 'pruefen', seit: this.jetzt() }; this.sichere(s); this.imSchritt.add(s.id);
        try { if (await this.bildAbnahme(s, etappe, e.text ?? '')) return; } finally { this.imSchritt.delete(s.id); }
        s.schritt = undefined;
        if (s.status !== 'laeuft') return;
      }
      await this.ohnePruefbefehle(s, etappe, e.status === 'fertig');
      return;
    }
    // v2067 — grüne Prüfbefehle belegen nur, dass nichts kaputt ist, nicht dass die Etappe gemacht wurde
    if (e.status !== 'fertig') {
      if (await this.fehlendesBehandeln(s, etappe, e.text ?? '', '')) return;
      await this.nachRot(s, etappe, `Der Auftrag endete mit einem Fehler: ${(e.fehler ?? e.text ?? 'ohne Angabe').slice(-3000)}`);
      return;
    }
    await this.pruefeEtappe(s, etappe, e.text ?? '');
  }

  /** v2067 — Claude Code ist am Gerät gesperrt: Etappe bleibt offen, kein Fix-Versuch, keine Abnahme; nachholen() versucht es wieder. */
  private async warteAufClaude(s: ProjektStand, sperre: ClaudeSperre, e: GeraetEreignis): Promise<void> {
    const jetzt = this.jetzt();
    const erstes = s.sperreSeit === undefined;
    s.sperreSeit ??= jetzt;
    // Dateien einer mitten in der Arbeit unterbrochenen Etappe gehören weiter in ihren Bericht
    if (e.dateien?.length || e.dauerS) {
      const dateien = [...new Set([...(s.etappeLauf?.dateien ?? []), ...(e.dateien ?? [])])].slice(0, 200);
      s.etappeLauf = { text: s.etappeLauf?.text ?? '', dateien, dateienAnzahl: Math.max(dateien.length, s.etappeLauf?.dateienAnzahl ?? 0), dauerS: (s.etappeLauf?.dauerS ?? 0) + (e.dauerS ?? 0) };
    }
    if (e.changelogGeaendert === true) s.changelogOk = s.nr;
    s.wartetAufClaude = { art: sperre.art, seit: s.sperreSeit, naechster: naechsterVersuch(sperre, jetzt), ...(sperre.bis ? { bis: sperre.bis } : {}) };
    this.sichere(s);
    this.d.logger.info({ id: s.id, etappe: s.nr, art: sperre.art, bis: sperre.bis }, 'v2067 Claude Code gesperrt, Etappe wartet');
    if (!erstes) return;
    await this.d.melde(s, sperre.art === 'limit'
      ? `⏳ Das Nutzungslimit von Claude Code auf ${s.geraet} ist erreicht${sperre.bis ? `, frei ab ${tagUhrzeit(sperre.bis)}` : ''}. Etappe ${s.nr}/${s.plan.length} bleibt offen und geht von selbst weiter. Ist vorher ein anderes Konto angemeldet oder Guthaben da, merkt Alfred das spätestens nach 6 Stunden; „fortsetzen“ startet sofort.`
      : `🔑 Claude Code auf ${s.geraet} ist nicht angemeldet. Bitte dort anmelden (claude, dann /login). Etappe ${s.nr}/${s.plan.length} bleibt offen und geht danach von selbst weiter; „fortsetzen“ startet sofort.`);
    await this.d.vorgang?.stand?.(s, `Etappe ${s.nr}/${s.plan.length} wartet auf Claude Code (${sperre.art === 'limit' ? 'Nutzungslimit' : 'Anmeldung'})`, sperre.art === 'anmeldung').catch(() => undefined);
  }

  private async nachSperre(s: ProjektStand): Promise<void> {
    const a = s.letzterAuftrag;
    if (!a) { s.wartetAufClaude = undefined; await this.etappeNeu(s, 'nach Unterbrechung'); return; }
    await this.starteAuftrag(s, a.auftrag.includes(NACH_SPERRE) ? a.auftrag : `${a.auftrag}\n\n${NACH_SPERRE}`, a.titel);
  }

  /** Etappe ohne Prüfbefehle: vermerken (ungeprüft), dev neu starten, den Owner fragen. */
  private async ohnePruefbefehle(s: ProjektStand, etappe: string, fertig: boolean): Promise<void> {
    // ohne Abnahme keine automatische nächste Etappe (Owner-Entscheidung 12.10.)
    await this.vermerke(s, { ok: fertig, geprueft: false });
    // v1460 — gerade ohne Abnahme prüft der Owner selbst: dev am Gerät vorher neu starten
    if (fertig) { const dz = await this.d.devNachEtappe?.(s).catch((err: Error) => `⚠️ dev: ${err.message}`); if (dz) await this.d.melde(s, dz).catch(() => undefined); }
    // v1484 F1 — Realfall 16.10. (Heizölpreis): ohne Prüfbefehle wurde nie gepusht, die Commits blieben lokal. Das Ja zu einer
    // fertigen Etappe ist jetzt die Abnahme durch den Owner (Push/MR wie bei einer geprüften Etappe); die Frage sagt das.
    // v2034 — Autopilot: die Startkarte ist die Abnahme (bleibt als ungeprüft vermerkt), Push wie sonst
    if (fertig && s.autopilot) {
      const nach = await this.d.nachAbnahme?.(s, { ohneDev: true }).catch((err: Error) => `⚠️ Nach der Abnahme: ${err.message}`);
      await this.d.melde(s, `☑️ Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" fertig (Autopilot, noch ohne Prüfbefehle) · ${s.etappeKostenUsd.toFixed(2)} USD, gesamt ${s.kostenUsd.toFixed(2)} USD.${nach ? `\n${nach}` : ''}${this.bildNotiz(s)}`);
      await this.umplanen(s, true, 'Etappe fertig, keine Prüfbefehle eingerichtet');
      return;
    }
    if (fertig) {
      const letzte = s.nr >= s.plan.length;
      await this.stelleFrage(s, 'weiter', `Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" fertig (ungeprüft: keine Prüfbefehle, ${s.etappeKostenUsd.toFixed(2)} USD).\nJa = du nimmst sie ab: wie bei einer geprüften Etappe wird gepusht bzw. der Merge Request nachgeführt (wenn ein Repo eingerichtet ist), ${letzte ? 'dann ist das Projekt fertig' : 'dann folgt die nächste Etappe'}. Nein = das Projekt hält an.\n${letzte ? 'Abnehmen und abschließen?' : 'Abnehmen und weitermachen?'}`, undefined, undefined, { ownerAbnahme: true });
      return;
    }
    await this.stelleFrage(s, 'weiter', `Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" mit Fehler beendet (ungeprüft, ${s.etappeKostenUsd.toFixed(2)} USD). Mit der nächsten Etappe weitermachen?`);
  }

  /** Abnahme mit den Prüfbefehlen am Gerät: grün → abgenommen (Push/MR), rot → Installation oder Fix-Versuch. */
  private async pruefeEtappe(s: ProjektStand, etappe: string, text: string, seit?: number): Promise<void> {
    if (!s.pruefBefehle.length) { // v2038 — inzwischen zurückgenommen: nie mit leerer Liste „grün“
      s.schritt = undefined;
      const v = s.pruefVorschlagAus ? undefined : await this.d.pruefVorschlag?.(s).catch(() => undefined);
      if (v?.befehle.length) await this.frageVorschlag(s, etappe, v); else await this.ohnePruefbefehle(s, etappe, true);
      return;
    }
    s.schritt = { art: 'pruefen', seit: seit ?? this.jetzt() }; this.sichere(s); this.imSchritt.add(s.id);
    try {
    const pruefe = () => this.d.aktion(s.geraetId, 'pruefen_befehl', { pruefungen: s.pruefBefehle.map(b => ({ art: 'befehl', ziel: b, cwd: s.projekt, timeoutS: 600 })) }, PRUEF_TIMEOUT_MS).catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message }));
    let p = await pruefe();
    // v2052 — der Lauf meldet grün, die Abnahme ist rot: einmal wiederholen, bevor repariert wird (Realfall 27.12. 10:48: der C#-Compiler stürzte ab)
    const versuch = `${s.nr}.${s.fixVersuch}`;
    if (s.status === 'laeuft' && !s.pruefUnterbrochen && s.pruefWiederholt !== versuch && !(p.success && (p.data as { ok?: boolean } | undefined)?.ok === true) && !GERAET_WEG.test(p.error ?? '') && meldetGruen(text)) {
      s.pruefWiederholt = versuch; this.sichere(s);
      this.d.logger.info({ id: s.id, etappe: s.nr, protokoll: (p.display ?? p.error ?? '').slice(0, 1500) }, 'v2052 Abnahme rot trotz grüner Meldung — wird wiederholt');
      await this.d.melde(s, `⏳ Etappe ${s.nr}: Die Abnahme ist rot, obwohl der Lauf die Prüfung grün gemeldet hat. Ich wiederhole sie einmal, bevor etwas repariert wird.`).catch(() => undefined);
      p = await pruefe();
    }
    if (s.status !== 'laeuft') { s.schritt = undefined; this.sichere(s); return; } // inzwischen gestoppt
    if (!p.success && GERAET_WEG.test(p.error ?? '')) { s.pruefUnterbrochen = undefined; this.sichere(s); this.d.logger.info({ id: s.id, etappe: s.nr }, 'v2034 Abnahme wartet auf das Gerät'); return; } // kein rotes Ergebnis
    const ok = p.success && (p.data as { ok?: boolean } | undefined)?.ok === true;
    if (!ok && s.pruefUnterbrochen) { // v2051 — der 10-min-Job wiederholt einmal, erst dann zählt rot
      s.pruefUnterbrochen = false; this.sichere(s);
      this.d.logger.info({ id: s.id, etappe: s.nr }, 'v2051 Abnahme nach Unterbrechung rot — wird wiederholt');
      await this.d.melde(s, `⏳ Etappe ${s.nr}: Die Abnahme wurde unterbrochen und ihre Wiederholung war rot. Ich prüfe in einigen Minuten noch einmal, bevor etwas repariert wird.`).catch(() => undefined);
      return;
    }
    s.pruefUnterbrochen = undefined;
    if (ok && await this.bildAbnahme(s, etappe, text)) return; // v2048
    s.schritt = undefined;
    if (s.status !== 'laeuft') return;
    const protokoll = p.display ?? p.error ?? 'keine Ausgabe';
    if (ok) {
      s.letztesProtokoll = undefined;
      await this.vermerke(s, { ok: true, geprueft: true, protokoll });
      const nach = await this.d.nachAbnahme?.(s).catch((err: Error) => `⚠️ Nach der Abnahme: ${err.message}`); // v1434 B13
      await this.d.melde(s, `✅ Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" abgenommen${s.fixVersuch ? ` nach ${s.fixVersuch} Fix-Versuch(en)` : ''} · ${s.etappeKostenUsd.toFixed(2)} USD, gesamt ${s.kostenUsd.toFixed(2)} USD.${nach ? `\n${nach}` : ''}${this.bildNotiz(s)}${this.notiz(s, text)}`);
      await this.d.vorgang?.schritt(s, `Etappe ${s.nr} abgenommen: ${etappe.slice(0, 160)}`).catch(() => undefined);
      await this.umplanen(s, true, protokoll);
      return;
    }
    // v1410 R3c — fehlt ein Werkzeug, statt Fix-Versuch fragen, ob installiert werden soll (einmal je Werkzeug)
    s.letztesProtokoll = protokoll;
    this.d.logger.info({ id: s.id, etappe: s.nr, protokoll: protokoll.slice(0, 1500) }, 'v2052 Abnahme rot');
    if (await this.fehlendesBehandeln(s, etappe, text, protokoll)) return;
    await this.nachRot(s, etappe, protokoll);
    } finally { this.imSchritt.delete(s.id); }
  }

  private bildNotiz(s: ProjektStand): string { return s.bilder?.nr === s.nr && s.bilder.notiz ? `\n🖼 ${s.bilder.notiz}` : ''; }

  /** Bild aus dem Projekt am Gerät; undefined = nicht da, zu groß oder kein Bild. */
  private async bildHolen(s: ProjektStand, pfad: string, art: Bild['art']): Promise<Bild | undefined> {
    const t = s.projekt.includes('\\') && !s.projekt.includes('/') ? '\\' : '/';
    const r = await this.d.aktion(s.geraetId, 'datei_holen', { path: `${s.projekt.replace(/[\\/]+$/, '')}${t}${pfad.split('/').join(t)}` }, 120_000).catch(() => undefined);
    const roh = (r?.data as { dateiBase64?: unknown } | undefined)?.dateiBase64;
    if (!r?.success || typeof roh !== 'string') return undefined;
    const daten = Buffer.from(roh, 'base64'); const mime = bildTyp(daten);
    return mime ? { name: pfad.split('/').pop()!, art, mime, daten } : undefined;
  }

  /** v2052 — Bilder jedes Berichts merken: nach einer roten Abnahme nennt der Fix-Versuch sie meist nicht noch einmal. */
  private bilderMerken(s: ProjektStand, text: string): void {
    const neu = bildZeilen(text, s.projekt);
    if (!neu.vorher.length && !neu.nachher.length) return;
    const alt = s.bilder?.nr === s.nr ? s.bilder : undefined;
    s.bilder = { ...(alt ?? {}), nr: s.nr, vorher: alt?.vorher.length ? alt.vorher : neu.vorher, nachher: neu.nachher.length ? neu.nachher : alt?.nachher ?? [] };
  }

  /**
   * v2048 — sichtbare Etappen auch nach Bildern abnehmen (Realfall eRolla: alle Tests grün, das Spiel sah kaum besser aus). Fehlen
   * Bilder, werden sie einmal nachgefordert; zeigen sie das Ergebnis nicht, wird einmal nachgebessert. Danach geht es weiter, und der
   * Owner sieht die Bilder mit dem Befund. true = ein weiterer Auftrag läuft.
   */
  private async bildAbnahme(s: ProjektStand, etappe: string, text: string): Promise<boolean> {
    if (!s.autopilot) return false;
    // v2052 — liefert eine andere Etappe von sich aus Bilder, sieht der Owner sie auch (Realfall 27.12.: Verkehr, sechs Bilder, keines im
    // Chat). Nur zeigen: Bei „Bildrate verbessern“ sollen Vorher und Nachher gerade gleich aussehen.
    const nurZeigen = !istSichtbar(etappe);
    if (nurZeigen && !(s.bilder?.nr === s.nr && s.bilder.nachher.length)) return false;
    const alt = s.bilder?.nr === s.nr ? s.bilder : undefined;
    const neu = bildZeilen(text, s.projekt);
    const b = { ...(alt ?? {}), nr: s.nr, vorher: alt?.vorher.length ? alt.vorher : neu.vorher, nachher: neu.nachher.length ? neu.nachher : alt?.nachher ?? [], notiz: undefined as string | undefined };
    s.bilder = b;
    if (!b.nachher.length) {
      if (neu.keine || b.nachgefragt) { b.notiz = `Ohne Bild abgenommen${neu.keine ? `: ${neu.keine}` : ' (der Lauf lieferte keines)'}.`; return false; }
      b.nachgefragt = true; b.bericht = s.etappeLauf?.text; s.schritt = undefined;
      this.d.logger.info({ id: s.id, etappe: s.nr }, 'v2048 Bilder für die Abnahme nachgefordert');
      await this.d.melde(s, `🖼 Etappe ${s.nr}: Für die Abnahme fehlen Bilder. Ich lasse sie aufnehmen.`).catch(() => undefined);
      await this.starteAuftrag(s, bilderAuftrag(s.nr, etappe), `Etappe ${s.nr}: Bilder`);
      return true;
    }
    const bilder = (await Promise.all([...b.vorher.map(p => this.bildHolen(s, p, 'vorher')), ...b.nachher.map(p => this.bildHolen(s, p, 'nachher'))])).filter((x): x is Bild => !!x);
    const nachher = bilder.filter(x => x.art === 'nachher');
    if (!nachher.length) { b.notiz = `Bilder nicht abrufbar: ${b.nachher.join(', ')}.`; return false; }
    if (nurZeigen) {
      await this.d.bilderZeigen?.(s, `Etappe ${s.nr}/${s.plan.length}: ${etappe.slice(0, 120)}`, bilder).catch((err: Error) => this.d.logger.warn({ id: s.id, err: err.message }, 'v2048 Bilder nicht gezeigt'));
      return false;
    }
    const gleich = nachher.every(n => bilder.some(v => v.art === 'vorher' && v.daten.equals(n.daten)));
    const urteil: BildUrteil | undefined = gleich ? { ok: false, maengel: ['Vorher- und Nachher-Bild sind identisch: Die Änderung ist im laufenden Programm nicht zu sehen.'] }
      : await this.d.bildUrteil?.(s, etappe, bilder).catch((err: Error) => { this.d.logger.warn({ id: s.id, etappe: s.nr, err: err.message }, 'v2048 kein Bildurteil'); return undefined; });
    this.d.logger.info({ id: s.id, etappe: s.nr, bilder: bilder.length, ok: urteil?.ok, maengel: urteil?.maengel }, 'v2048 Bilder geprüft');
    await this.d.bilderZeigen?.(s, `Etappe ${s.nr}/${s.plan.length}: ${etappe.slice(0, 120)}`, bilder).catch((err: Error) => this.d.logger.warn({ id: s.id, err: err.message }, 'v2048 Bilder nicht gezeigt'));
    if (s.status !== 'laeuft') return false;
    if (!urteil) { b.notiz = 'Automatisch beurteilt wurden die Bilder nicht, bitte selbst ansehen.'; return false; }
    if (urteil.ok) { b.notiz = 'Auf den Bildern ist das Ergebnis zu sehen.'; return false; }
    if (b.gebessert) { b.notiz = `Auf den Bildern noch nicht überzeugend: ${urteil.maengel.join(' ')}`; return false; }
    b.gebessert = true; b.bericht = s.etappeLauf?.text; s.schritt = undefined;
    this.archivVerwerfen(s);
    await this.d.melde(s, `🖼 Etappe ${s.nr}: Auf den Bildern fällt noch etwas auf, ich lasse einmal nachbessern:\n${urteil.maengel.map(m => `• ${m}`).join('\n')}`).catch(() => undefined);
    await this.starteAuftrag(s, `${fixAuftrag({ ziel: s.ziel, nr: s.nr, etappe, versuch: 1, pruefprotokoll: `Die Prüfbefehle sind in Ordnung, die Prüfung der Bilder nicht:\n${urteil.maengel.map(m => `- ${m}`).join('\n')}`, vorgefunden: s.vorgefunden, umgebung: s.umgebung, ohnePruefung: !s.pruefBefehle.length, ...this.autopilotAngaben(s) })}\n${BILD_REGEL}`, `Etappe ${s.nr}: nach Bildprüfung`);
    return true;
  }

  /** v2048 — Kriterien der Startkarte für die Abschlussmeldung. */
  private kriterienText(s: ProjektStand): string {
    if (!s.kriterien?.length) return '';
    const z = { erfuellt: '✅', offen: '❌', owner: '👤' };
    return `\n\nFertig, wenn:\n${s.kriterien.map((k, i) => { const st = s.kriterienStand?.[i + 1]; return `${st ? z[st.stand] : '❔'} ${k}${!st ? ' (nicht belegt)' : st.stand !== 'erfuellt' && st.beleg ? ` — ${st.beleg}` : ''}`; }).join('\n')}`;
  }

  /** v2047 — Handgriffe, die den Lauf nicht aufhalten, gleich in der Etappenmeldung nennen. */
  private notiz(s: ProjektStand, text: string): string {
    const l = this.ohneGedeckte(s, ownerSchritte(text)).slice(0, 4);
    return l.length ? `\nFür dich, hält den Lauf nicht auf:\n${l.map(t => `• ${t}`).join('\n')}` : '';
  }

  /** Abnahme rot: Fix-Versuch oder (nach maxFixVersuche) Rückfrage. */
  private async nachRot(s: ProjektStand, etappe: string, protokoll: string): Promise<void> {
    this.archivVerwerfen(s); // v2034
    if (s.fixVersuch < s.grenzen.maxFixVersuche) {
      s.fixVersuch += 1;
      await this.d.melde(s, `🔧 Etappe ${s.nr}: Abnahme rot — Fix-Versuch ${s.fixVersuch}/${s.grenzen.maxFixVersuche}.`);
      await this.starteAuftrag(s, fixAuftrag({ ziel: s.ziel, nr: s.nr, etappe, versuch: s.fixVersuch, pruefprotokoll: protokoll, vorgefunden: s.vorgefunden, umgebung: s.umgebung, ohnePruefung: !s.pruefBefehle.length, ...this.autopilotAngaben(s) }), `Etappe ${s.nr}: Fix ${s.fixVersuch}`);
      return;
    }
    await this.vermerke(s, { ok: false, geprueft: true, protokoll });
    await this.stelleFrage(s, 'weiter', `❌ Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" nach ${s.grenzen.maxFixVersuche} Fix-Versuchen weiter rot:\n${protokoll.slice(0, 800)}\nTrotzdem mit der nächsten Etappe weitermachen? (Sonst: stoppen)`);
  }

  /** v1485 F2 — Rückfrage: vorgeschlagene Prüfbefehle übernehmen? */
  private async frageVorschlag(s: ProjektStand, etappe: string, v: { befehle: string[]; quelle?: string }): Promise<void> {
    this.d.logger.info({ id: s.id, etappe: s.nr, befehle: v.befehle, quelle: v.quelle }, 'v1485 Prüfbefehle vorgeschlagen');
    await this.stelleFrage(s, 'pruefung', `🧪 Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 100)}" fertig. Für dieses Projekt sind keine Prüfbefehle eingerichtet.\nVorschlag${v.quelle ? ` aus ${v.quelle}` : ''}: ${v.befehle.join(' · ')}\nJa = übernehmen: Sie prüfen gleich diese Etappe und danach jede weitere. Grün wird automatisch abgenommen und gepusht, rot führt wie gewohnt zu einem Fix-Versuch. Sie gelten auch für spätere Läufe.\nNein = ohne Prüfbefehle weiter: du nimmst jede Etappe selbst ab.`, undefined, undefined, { pruefVorschlag: v.befehle });
  }

  /** v1485 F2 — Ja: Prüfbefehle übernehmen (Lauf + Akte) und die fertige Etappe gleich damit abnehmen. */
  private async uebernimmPruefbefehle(s: ProjektStand, befehle: string[], auto = false): Promise<void> {
    s.pruefBefehle = [...befehle]; s.pruefAuto = auto || undefined; s.status = 'laeuft'; this.sichere(s);
    this.d.logger.info({ id: s.id, etappe: s.nr, befehle }, 'v1485 Prüfbefehle übernommen');
    const fehler = await this.d.pruefBefehleSetzen?.(s, befehle).then(() => undefined, (err: Error) => err.message);
    if (fehler) this.d.logger.warn({ id: s.id, err: fehler }, 'v1485 Prüfbefehle nicht in die Akte geschrieben');
    await this.d.melde(s, `🧪 Prüfbefehle übernommen: ${befehle.join(' · ')}${fehler ? ' (nur für diesen Lauf, Projektakte nicht geändert)' : ''}. Sie prüfen jetzt Etappe ${s.nr}.`);
    await this.pruefeEtappe(s, s.plan[s.nr - 1]!, s.etappeLauf?.text ?? s.letzterText ?? '');
  }

  /** v1485 F2 — Nein: ohne Prüfbefehle weiter (Owner-Abnahme), in diesem Lauf nicht noch einmal vorschlagen. */
  ohneVorschlag(id: string): Promise<boolean> {
    const s = this.staende.get(id);
    if (s?.frage?.art !== 'pruefung') return Promise.resolve(false);
    s.frage = undefined;
    return this.seriell(id, async () => {
      s.pruefVorschlagAus = true; s.status = 'laeuft';
      await this.ohnePruefbefehle(s, s.plan[s.nr - 1]!, true);
    }).then(() => true);
  }

  /** v1484 F1 — Etappe ohne Prüfbefehle: das Ja des Owners ist die Abnahme. Bleibt ungeprüft (kein Auto-Merge, kein Auto-dev), wird aber gepusht. */
  private async ownerAbnahme(s: ProjektStand): Promise<void> {
    const etappe = s.plan[s.nr - 1]!;
    s.erledigt = s.erledigt.map(x => x.nr === s.nr ? { ...x, ownerAbgenommen: true } : x);
    s.status = 'laeuft'; this.sichere(s);
    this.d.logger.info({ id: s.id, etappe: s.nr }, 'v1484 Etappe vom Owner abgenommen (ohne Prüfbefehle)');
    const nach = await this.d.nachAbnahme?.(s, { ohneDev: true }).catch((err: Error) => `⚠️ Nach der Abnahme: ${err.message}`); // dev lief schon vor der Frage
    await this.d.melde(s, `✅ Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" von dir abgenommen (ungeprüft) · ${s.etappeKostenUsd.toFixed(2)} USD, gesamt ${s.kostenUsd.toFixed(2)} USD.${nach ? `\n${nach}` : ''}`);
    await this.d.vorgang?.schritt(s, `Etappe ${s.nr} vom Owner abgenommen: ${etappe.slice(0, 160)}`).catch(() => undefined);
    await this.umplanen(s, true, 'Etappe vom Owner abgenommen (keine Prüfbefehle eingerichtet)');
  }

  private async vermerke(s: ProjektStand, o: { ok: boolean; geprueft: boolean; protokoll?: string }): Promise<void> {
    const l = s.etappeLauf;
    const commit = await this.letzterEtappenCommit(s);
    const eintrag: EtappenErgebnis = {
      nr: s.nr, etappe: s.plan[s.nr - 1]!, ok: o.ok, geprueft: o.geprueft, fixVersuche: s.fixVersuch, kostenUsd: s.etappeKostenUsd, text: s.letzterText ?? '',
      ...(l?.text ? { zusammenfassung: l.text } : {}), ...(l ? { dateien: l.dateien, dateienAnzahl: l.dateienAnzahl, dauerS: l.dauerS } : {}),
      ...(commit ? { commit } : {}), ...(o.geprueft && o.protokoll !== undefined ? { abnahme: { ok: o.ok, protokoll: o.protokoll.slice(0, 2000) } } : {}),
    };
    s.erledigt = [...s.erledigt.filter(x => x.nr !== s.nr), eintrag];
    this.sichere(s);
    await this.protokolliere(s, eintrag); // v1425 — nach dem Commit der Etappe (der Etappen-Commit ist oben schon erkannt)
  }

  private async konventionen(s: ProjektStand): Promise<Konventionen | undefined> {
    try { return this.d.konventionen ? await this.d.konventionen(s) : undefined; } catch { return undefined; }
  }

  private async protokollAn(s: ProjektStand): Promise<boolean> {
    try { return this.d.protokollAn ? await this.d.protokollAn(s) : true; } catch { return true; }
  }

  /** v1425 — Etappenbericht ins Projekt (Satellit schreibt und committet nur den Protokollordner); ältere Satelliten: nur Logzeile. */
  private async protokolliere(s: ProjektStand, e: EtappenErgebnis): Promise<void> {
    const an = await this.protokollAn(s);
    const bericht = etappenBerichtText({ lauf: s.id, geraet: s.geraet, ziel: s.ziel, plan: s.plan, zeit: new Date(this.jetzt()).toISOString().slice(0, 16).replace('T', ' ') + ' UTC', e });
    const r = await this.d.aktion(s.geraetId, 'projekt_protokoll', { projekt: s.projekt, lauf: s.id, nr: s.nr, an, bericht, nachricht: `docs(alfred): Protokoll Etappe ${s.nr}/${s.plan.length} (${s.id})` }, 60_000).catch((err: Error) => ({ success: false, error: err.message, data: undefined, display: undefined }));
    if (r.success) this.d.logger.info({ id: s.id, etappe: s.nr, an, ...(r.data as object | undefined) }, 'v1425 Etappenprotokoll im Projekt');
    else this.d.logger.info({ id: s.id, etappe: s.nr, an, fehler: r.error }, 'v1425 Etappenprotokoll nicht geschrieben');
  }

  /** v1417 G1 — Commit dieser Etappe (Etappen-Auftrag committet mit „Etappe <n>: …"); nur lesend, Fehler egal. */
  private async letzterEtappenCommit(s: ProjektStand): Promise<{ sha: string; titel: string } | undefined> {
    const r = await this.d.aktion(s.geraetId, 'projekt_lesen', { projekt: s.projekt }, 30_000).catch(() => undefined);
    // v1426 — nicht nur der neueste: Changelog-Nachtrag und Protokoll (v1425) committen danach mit eigenem Text
    const c = (r?.data as { commits?: Array<{ sha: string; message: string }> } | undefined)?.commits?.slice(0, 5).find(x => new RegExp(`^Etappe ${s.nr}\\b`).test(x.message));
    if (!c) return undefined;
    if (s.erledigt.some(x => x.nr !== s.nr && x.commit?.sha === c.sha)) return undefined;
    return { sha: c.sha, titel: c.message.split('\n')[0]!.slice(0, 160) };
  }

  private async umplanen(s: ProjektStand, buildOk: boolean, protokoll: string): Promise<void> {
    // v2048 — meldet der Lauf nach der letzten Arbeit offene Kriterien, einmal daran weiterarbeiten, bevor etwas ausgeliefert wird
    const offen = s.autopilot && !s.kriterienNacharbeit && s.nr >= letzteArbeitsetappe(s.plan) ? (s.kriterien ?? []).filter((_, i) => s.kriterienStand?.[i + 1]?.stand === 'offen') : [];
    if (offen.length) {
      s.kriterienNacharbeit = true;
      this.archivVerwerfen(s); // v2050 — ein schon gemeldetes Archiv enthält die Nacharbeit nicht
      s.plan = [...s.plan.slice(0, s.nr), `Noch offene Kriterien erfüllen: ${offen.join(' | ')}`, ...s.plan.slice(s.nr)];
      this.d.logger.info({ id: s.id, offen: offen.length }, 'v2048 Nacharbeit für offene Kriterien');
      await this.d.melde(s, `🎯 Noch nicht erfüllt, ich arbeite daran weiter:\n${offen.map(k => `• ${k}`).join('\n')}`).catch(() => undefined);
      await this.naechsteEtappe(s);
      return;
    }
    if (await this.testflightSchritt(s)) return; // v2034 — ein gemeldetes Archiv geht zuerst zu Apple
    const rest = s.plan.slice(s.nr);
    if (!rest.length) { await this.amZiel(s); return; }
    let m: Mutation = { kind: 'proceed' };
    try {
      m = await this.d.bewerten({
        goal: s.ziel,
        completedPhases: s.erledigt.map(x => ({ index: x.nr - 1, description: x.etappe, modifiedFiles: [], resultSummary: x.text })),
        remainingPhases: rest, buildPassed: buildOk, buildOutput: protokoll.slice(0, 1500),
      });
    } catch { m = { kind: 'proceed' }; }
    if (m.kind === 'proceed') { await this.naechsteEtappe(s); return; }
    if (mutationAutomatisch(m.kind)) {
      s.plan = [...s.plan.slice(0, s.nr), ...this.d.anwenden(rest, s.nr, m)];
      this.d.logger.info({ id: s.id, art: m.kind, etappen: s.plan.length }, 'v1387 Plan verkürzt');
      await this.d.melde(s, `Plan verkürzt (${m.kind}): ${String(m.reasoning ?? '').slice(0, 200)} — jetzt ${s.plan.length} Etappen.`);
      await this.naechsteEtappe(s);
      return;
    }
    // v2034 — Autopilot: Planänderungen innerhalb des Ziels selbst übernehmen, begrenzt in Zahl und Länge; was beim Owner bleibt, wird gefragt
    if (s.autopilot && !this.neueEtappen(m).some(brauchtOwner)) {
      const neu = [...s.plan.slice(0, s.nr), ...this.d.anwenden(rest, s.nr, m)];
      if ((s.planAenderungen ?? 0) < AUTOPILOT_MAX_PLANAENDERUNGEN && neu.length <= AUTOPILOT_MAX_ETAPPEN) {
        s.plan = neu; s.planAenderungen = (s.planAenderungen ?? 0) + 1;
        this.d.logger.info({ id: s.id, art: m.kind, etappen: s.plan.length }, 'v2034 Planänderung im Autopilot übernommen');
        await this.d.melde(s, `🧭 ${mutationText(m, rest).replace('Planänderung vorgeschlagen', 'Plan angepasst')}\nJetzt ${s.plan.length} Etappen.`);
      } else this.d.logger.info({ id: s.id, art: m.kind }, 'v2034 Planänderung nicht übernommen (Grenze), Plan bleibt');
      await this.naechsteEtappe(s);
      return;
    }
    // neuer Plantext: nur nach Rückfrage
    this.d.logger.info({ id: s.id, art: m.kind }, 'v1387 Planänderung zur Rückfrage');
    await this.stelleFrage(s, 'mutation', `${mutationText(m, rest)}\nÜbernehmen? (Sonst geht es mit dem bisherigen Plan weiter: Projekt stoppen oder mit „weiter ohne Änderung" fortsetzen)`, m);
  }

  /**
   * v1391 — angehaltenes Projekt fortsetzen (Realfall 12.10.: Etappe 1 scheiterte am fehlenden Verzeichnis, „resume" gab es nicht,
   * Alfred plante ein neues Projekt mit neuer Bestätigung). Die aktuelle Etappe startet neu; die Planfreigabe gilt weiter,
   * Budget und Zeitgrenze ebenso — ist eine erreicht, gibt es kein Fortsetzen.
   */
  fortsetzenNach(id: string): Promise<{ ok: boolean; grund?: string }> {
    const s = this.staende.get(id);
    if (!s) return Promise.resolve({ ok: false, grund: `Projekt ${id} unbekannt` });
    if (s.status === 'laeuft' && s.wartetAufClaude) return this.seriell(id, async () => { if (s.wartetAufClaude) await this.nachSperre(s); }).then(() => ({ ok: true })); // v2067
    if (s.status !== 'angehalten') return Promise.resolve({ ok: false, grund: `Projekt ${id} ist ${s.status}, nicht angehalten` });
    const grenze = grenzeErreicht({ kostenUsd: s.kostenUsd, startMs: s.start, jetztMs: this.jetzt(), g: s.grenzen });
    if (grenze) return Promise.resolve({ ok: false, grund: `${grenze} — neues Projekt mit höherer Grenze starten` });
    return this.seriell(id, async () => {
      s.status = 'laeuft'; s.grund = undefined;
      if (s.nr === 0) { await this.naechsteEtappe(s); return; }
      if (s.testflight?.archiv && s.testflight.phase) { s.testflight.versuche = 0; await this.d.melde(s, '▶ Fortgesetzt mit dem Upload zu TestFlight.'); await this.testflightHochladen(s); return; } // v2034
      s.fixVersuch = 0;
      await this.d.melde(s, `▶ Fortgesetzt mit Etappe ${s.nr}/${s.plan.length}.`);
      await this.etappeNeu(s);
    }).then(() => ({ ok: true }));
  }

  /** Owner will ohne die vorgeschlagene Änderung weiter (Rückfrage „mutation" abgelehnt). */
  weiterOhneAenderung(id: string): Promise<boolean> {
    const s = this.staende.get(id);
    if (!s?.frage || (s.frage.art !== 'mutation' && s.frage.art !== 'installieren')) return Promise.resolve(false);
    const art = s.frage.art;
    s.frage = undefined;
    return this.seriell(id, async () => {
      s.status = 'laeuft';
      if (art === 'mutation') { await this.naechsteEtappe(s); return; }
      // v1410 R3c — ohne Installation: wie bisher Fix-Versuch (mit Abnahme) bzw. Frage nach der nächsten Etappe (ohne)
      const etappe = s.plan[s.nr - 1]!;
      if (s.pruefBefehle.length) { await this.nachRot(s, etappe, s.letztesProtokoll ?? ''); return; }
      await this.vermerke(s, { ok: false, geprueft: false });
      await this.stelleFrage(s, 'weiter', `Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 120)}" ohne Installation (ungeprüft). Mit der nächsten Etappe weitermachen?`);
    }).then(() => true);
  }

  private neueEtappen(m: Mutation): string[] { return m.newPhases ?? (m.newPhase ? [m.newPhase] : []); }

  /**
   * v2034 — „FEHLT: …“ und „OWNER: …“ nach einem Auftrag. Pakete: im Autopilot selbst installieren, sonst fragen. Anmeldungen und
   * Lizenzen sind nie ein Paket (Realfall 25.12.: „brew install unity-lizenz“), sondern eine gesammelte Bitte an den Owner.
   * Liefert true, wenn der Ablauf hier weitergeht (Frage gestellt oder Etappe neu gestartet).
   */
  private async fehlendesBehandeln(s: ProjektStand, etappe: string, text: string, protokoll: string): Promise<boolean> {
    const bekannt = s.installiertGefragt ?? [];
    const gemeldet = fehlendeWerkzeuge(text, '', 8);
    // im Autopilot zählen Namen aus der Prüfausgabe nur, wenn sie ein festes Paket haben („page: not found“ ist kein Werkzeug)
    const fehlt = (s.autopilot ? [...new Set([...gemeldet, ...fehlendeWerkzeuge('', protokoll, 8).filter(bekanntesWerkzeug)])] : fehlendeWerkzeuge(text, protokoll)).filter(w => !bekannt.includes(w));
    const einordnung = fehlt.map(w => ({ w, e: werkzeugEinordnen(w, s.umgebung) }));
    // meldet der Lauf dasselbe noch einmal, kommt er ohne es nicht weiter: wieder an den Owner, nie still als fertig werten
    const nochmal = s.autopilot ? gemeldet.filter(w => bekannt.includes(w)).map(w => { const e = werkzeugEinordnen(w, s.umgebung); return e.art === 'owner' ? e.text : `${w} installieren (automatisch ging es nicht)`; }) : [];
    // v2052 — bei roter Abnahme nur, was sie erklären kann; der Rest ist ein Hinweis für später, und es wird repariert
    const handgriffe = ownerSchritte(text).filter(t => !(s.autopilot && s.pruefBefehle.length) || istZugang(t));
    const vomOwner = [...new Set([...this.ohneGedeckte(s, handgriffe), ...einordnung.flatMap(x => x.e.art === 'owner' ? [x.e.text] : []), ...nochmal])].filter(t => s.autopilot || !(s.ownerGefragt ?? []).includes(t)).slice(0, 8);
    const pakete = einordnung.filter(x => x.e.art === 'paket');
    const merke = (l: string[]) => { s.installiertGefragt = [...(s.installiertGefragt ?? []), ...l]; };
    const ohnePaket = einordnung.filter(x => x.e.art !== 'paket').map(x => x.w);
    if (!s.autopilot) {
      if (pakete.length) { await this.frageInstallation(s, pakete[0]!.w, etappe); return true; }
      merke(ohnePaket);
      if (!vomOwner.length) return false;
      await this.frageOwner(s, vomOwner);
      return true;
    }
    if (!fehlt.length && !vomOwner.length) return false;
    // sudo gesperrt: apt (läuft mit sudo) nicht ohne Rückfrage
    const mitSudo = s.sudoSperre ? pakete.find(x => x.e.art === 'paket' && x.e.quelle === 'apt') : undefined;
    if (mitSudo) { await this.frageInstallation(s, mitSudo.w, etappe); return true; }
    const hinweise: string[] = [];
    for (const { w, e } of pakete) {
      if (e.art !== 'paket') continue;
      const zuViel = (s.installiertGefragt ?? []).length >= AUTOPILOT_MAX_INSTALLATIONEN;
      const h = zuViel ? `${w} wurde nicht installiert (Grenze von ${AUTOPILOT_MAX_INSTALLATIONEN} Werkzeugen je Lauf). ${OHNE_WERKZEUG}` : await this.installiere(s, { werkzeug: w, quelle: e.quelle, paket: e.paket });
      if (s.status !== 'laeuft') return true; // inzwischen gestoppt
      if (h === undefined) { s.hinweise = [...(s.hinweise ?? []), ...hinweise]; this.sichere(s); return true; } // Gerät weg: nachholen() setzt fort
      merke([w]);
      hinweise.push(h);
    }
    for (const x of einordnung) if (x.e.art === 'unbekannt') hinweise.push(`Für „${x.w}“ kennt Alfred auf ${s.geraet} kein Paket. ${OHNE_WERKZEUG}`);
    merke(ohnePaket);
    s.hinweise = [...(s.hinweise ?? []), ...hinweise];
    if (vomOwner.length) { await this.frageOwner(s, vomOwner, false, protokoll); return true; }
    await this.etappeNeu(s, 'nach Installation');
    return true;
  }

  /** v2034 — eine gesammelte Bitte um Handgriffe, die nur der Owner machen kann. */
  private async frageOwner(s: ProjektStand, schritte: string[], /** v2047 */ blockiert = false, /** v2052 — rote Abnahme gehört in die Frage */ rot = ''): Promise<void> {
    s.ownerGefragt = [...(s.ownerGefragt ?? []), ...schritte];
    this.d.logger.info({ id: s.id, etappe: s.nr, anzahl: schritte.length }, 'v2034 Handgriffe des Owners');
    await this.stelleFrage(s, 'owner', `🙋 Etappe ${s.nr}/${s.plan.length} ${blockiert ? 'kommt ohne dich nicht weiter' : `braucht etwas, das nur du auf ${s.geraet} erledigen kannst`} (Angabe aus dem Lauf):\n${schritte.map(t => `• ${t}`).join('\n')}\n${rot ? `Die Abnahme der Etappe ist rot:\n${rot.slice(0, 700)}\n` : ''}${blockiert && s.autopilot ? 'Fehlt eine Datei, schick sie einfach hier im Projekt; ich lege sie auf dem Gerät ab.\n' : ''}Ja = erledigt, ich mache weiter. Nein = der Lauf hält an und lässt sich später fortsetzen.`);
  }

  // ── v2034 TestFlight ────────────────────────────────────────

  /** Gemeldetes Archiv: hochladen (freigegeben) oder einmal fragen. true = der Ablauf geht dort weiter. */
  private async testflightSchritt(s: ProjektStand): Promise<boolean> {
    const tf = s.testflight;
    if (!tf?.archiv) return false;
    if (tf.erlaubt) { await this.testflightHochladen(s); return true; }
    await this.stelleFrage(s, 'testflight', `⬆️ Das iOS-Archiv ${tf.archiv} ist fertig. Mit dem Apple-API-Schlüssel von ${s.geraet} signieren und zu TestFlight hochladen?\nJa = hochladen und die Verschlüsselungsangabe vom vorigen Build der App übernehmen (keine Einreichung zur App-Store-Prüfung). Nein = der Lauf hält an.`);
    return true;
  }

  /** Upload anstoßen; das Warten (bis 45 min) läuft außerhalb der Schrittkette, damit „Stopp“ sofort wirkt. */
  private async testflightHochladen(s: ProjektStand): Promise<void> {
    const tf = s.testflight!;
    if (this.imUpload.has(s.id)) return;
    tf.phase = 'hochladen'; tf.seit = this.jetzt(); tf.versuche = (tf.versuche ?? 0) + 1; tf.stand = undefined;
    this.sichere(s);
    this.d.logger.info({ id: s.id, archiv: tf.archiv, versuch: tf.versuche }, 'v2034 Upload zu TestFlight gestartet');
    await this.d.melde(s, `⬆️ Signiere ${tf.archiv} und lade es zu TestFlight hoch …`).catch(() => undefined);
    await this.d.vorgang?.stand?.(s, 'Upload zu TestFlight läuft', false).catch(() => undefined);
    const archiv = tf.archiv;
    this.imUpload.add(s.id);
    void this.d.aktion(s.geraetId, 'testflight_hochladen', { projekt: s.projekt, archiv }, 45 * 60_000)
      .catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message }))
      .then(r => { this.imUpload.delete(s.id); return this.seriell(s.id, () => this.nachUpload(s, archiv!, r)); });
  }

  private async nachUpload(s: ProjektStand, archiv: string, r: AktionsErgebnis): Promise<void> {
    const tf = s.testflight;
    if (s.status !== 'laeuft' || tf?.phase !== 'hochladen' || tf.archiv !== archiv) return;
    const d = r.data as { info?: { version?: string; build?: string }; stand?: string; owner?: string; wiederholen?: boolean } | undefined;
    if (d?.info?.build) tf.build = `${d.info.version ?? '?'} (${d.info.build})`;
    tf.wiederholen = d?.wiederholen || undefined;
    if (r.success) { await this.testflightBewerten(s, d?.stand ?? 'PROCESSING', true); return; }
    const fehler = String(r.error ?? 'unbekannt');
    this.d.logger.warn({ id: s.id, fehler: fehler.slice(0, 500) }, 'v2034 Upload zu TestFlight fehlgeschlagen');
    if (d?.owner) { this.sichere(s); await this.frageOwner(s, [d.owner]); return; } // Phase bleibt „hochladen“: nach dem Ja geht es dort weiter
    if (d?.wiederholen || GERAET_WEG.test(fehler) || /antwortete nicht/i.test(fehler)) { this.sichere(s); return; } // Netz oder Gerät weg: Archiv bleibt, der 10-min-Job fragt nach
    if (/unbekannte? Aktion|Aktion unbekannt|kein App-Store-Connect-API-Schlüssel/i.test(fehler)) { await this.beende(s, 'angehalten', `Hochladen zu TestFlight geht auf ${s.geraet} nicht: Apple-API-Schlüssel fehlt (~/.config/alfred/asc.env) oder der Satellit ist zu alt`); return; }
    await this.testflightRot(s, fehler);
  }

  private async testflightNachfragen(s: ProjektStand): Promise<void> {
    const tf = s.testflight;
    if (s.status !== 'laeuft' || !tf?.archiv || !tf.phase || tf.phase === 'fertig' || this.imUpload.has(s.id)) return;
    const r = await this.d.aktion(s.geraetId, 'testflight_stand', { projekt: s.projekt, archiv: tf.archiv }, 60_000).catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message }));
    if (!r.success) {
      this.d.logger.info({ id: s.id, fehler: r.error }, 'v2034 Stand bei Apple nicht abfragbar');
      if (this.jetzt() - (tf.seit ?? this.jetzt()) > 24 * 3_600_000) await this.beende(s, 'angehalten', 'Stand des Builds bei Apple seit 24 h nicht abfragbar');
      return;
    }
    const d = r.data as { info?: { version?: string; build?: string }; stand?: string } | undefined;
    if (d?.info?.build) tf.build = `${d.info.version ?? '?'} (${d.info.build})`;
    await this.testflightBewerten(s, d?.stand ?? 'fehlt', false);
  }

  private async testflightBewerten(s: ProjektStand, stand: string, neu: boolean): Promise<void> {
    const tf = s.testflight!;
    const alter = this.jetzt() - (tf.seit ?? this.jetzt());
    tf.stand = stand;
    if (stand === 'VALID') {
      const angabe = await this.verschluesselung(s, alter);
      if (angabe === undefined) { tf.stand = undefined; this.sichere(s); return; } // Netz oder Gerät weg: der 10-min-Job fragt wieder nach
      if (s.status !== 'laeuft') return; // inzwischen gestoppt
      tf.phase = 'fertig'; tf.archiv = undefined; tf.ausEtappe = s.nr;
      this.sichere(s);
      this.d.logger.info({ id: s.id, build: tf.build }, 'v2034 Build in TestFlight');
      await this.d.melde(s, `✅ Build ${tf.build ?? ''} ist bei Apple verarbeitet und in TestFlight.${angabe}`);
      await this.d.vorgang?.schritt(s, `Build ${tf.build ?? ''} in TestFlight`).catch(() => undefined);
      await this.umplanen(s, true, `Build ${tf.build ?? ''} ist in TestFlight verarbeitet`);
      return;
    }
    if (stand === 'INVALID' || stand === 'FAILED') { await this.testflightRot(s, `Apple hat den Build ${tf.build ?? ''} abgelehnt (${stand}). Der genaue Grund steht nur in der E-Mail von Apple. Prüfe Info.plist, Symbole, Datenschutzangaben (PrivacyInfo.xcprivacy) und Entitlements und erhöhe die Buildnummer.`); return; }
    if (stand === 'vergeben') { await this.testflightRot(s, `Version und Buildnummer ${tf.build ?? ''} gibt es bei Apple schon aus einem früheren Upload. Erhöhe die Buildnummer und baue das Archiv neu.`); return; }
    if (stand === 'fehlt' || stand === 'keine_app') {
      // Upload gerade erst gelaufen oder am Gerät noch unterwegs: Apple listet den Build oft erst nach Minuten
      if (tf.phase === 'hochladen' && (tf.wiederholen || alter > 50 * 60_000)) {
        if ((tf.versuche ?? 0) < 3) { await this.testflightHochladen(s); return; }
        await this.beende(s, 'angehalten', 'Upload zu TestFlight dreimal ohne Ergebnis'); return;
      }
      if (tf.phase === 'verarbeitung' && alter > 3 * 3_600_000) { await this.testflightRot(s, 'Der Upload wurde angenommen, der Build erscheint aber seit 3 Stunden nicht bei Apple. Erhöhe die Buildnummer und baue das Archiv neu.'); return; }
      this.sichere(s);
      return;
    }
    if (tf.phase === 'hochladen') {
      tf.phase = 'verarbeitung'; tf.seit = this.jetzt();
      if (neu || stand === 'PROCESSING') await this.d.melde(s, `⬆️ Build ${tf.build ?? ''} ist hochgeladen. Apple verarbeitet ihn; ich frage nach und melde mich.`).catch(() => undefined);
      await this.d.vorgang?.stand?.(s, 'Apple verarbeitet den Build', false).catch(() => undefined);
    } else if (alter > 24 * 3_600_000) { await this.beende(s, 'angehalten', 'Apple verarbeitet den Build seit mehr als 24 h'); return; }
    this.sichere(s);
  }

  /**
   * v2037 — Exportangabe zur Verschlüsselung für den freigegebenen Upload vom vorigen Build übernehmen. Liefert den Zusatz für die
   * Meldung; undefined = gerade nicht möglich, später noch einmal. Hält den Lauf nie an: ohne Angabe fehlt nur die Freigabe an Tester.
   */
  private async verschluesselung(s: ProjektStand, alter: number): Promise<string | undefined> {
    const r = await this.d.aktion(s.geraetId, 'testflight_verschluesselung', { projekt: s.projekt, archiv: s.testflight!.archiv }, 90_000).catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message }));
    const d = r.data as { angabe?: string; ausBuild?: string; wiederholen?: boolean } | undefined;
    this.d.logger.info({ id: s.id, angabe: d?.angabe, ...(r.success ? {} : { fehler: String(r.error ?? '').slice(0, 300) }) }, 'v2037 Verschlüsselungsangabe');
    if (r.success && d?.angabe === 'uebernommen') return ` Die Verschlüsselungsangabe habe ich von Build ${d.ausBuild ?? '?'} übernommen.`;
    if (r.success && d?.angabe === 'vorhanden') return '';
    if (!r.success && (d?.wiederholen || GERAET_WEG.test(r.error ?? '') || /antwortete nicht/i.test(r.error ?? '')) && alter < 2 * 3_600_000) return undefined;
    return r.success
      ? ' Tester bekommen ihn erst, wenn du in App Store Connect einmal die Frage zur Verschlüsselung beantwortest. Bei „keine“ übernehme ich die Antwort für alle weiteren Builds dieser App.'
      : ' Die Verschlüsselungsangabe konnte ich nicht eintragen; bitte in App Store Connect nachsehen, ob Apple dort noch danach fragt.';
  }

  /** Upload oder Verarbeitung gescheitert: Fix-Versuch mit dem Fehlertext (danach muss ein neues Archiv gemeldet werden). */
  private async testflightRot(s: ProjektStand, fehler: string): Promise<void> {
    const tf = s.testflight!;
    tf.archiv = undefined; tf.phase = undefined; tf.stand = undefined;
    await this.nachRot(s, s.plan[s.nr - 1]!, `TestFlight: ${fehler}`);
  }

  /** v1410 R3c — Rückfrage „Werkzeug installieren?" (ohne Autopilot jede Installation einzeln, Owner 13.10.). */
  private async frageInstallation(s: ProjektStand, werkzeug: string, etappe: string): Promise<void> {
    const v = installVorschlag(werkzeug, s.umgebung)!;
    s.installiertGefragt = [...(s.installiertGefragt ?? []), werkzeug];
    this.d.logger.info({ id: s.id, etappe: s.nr, werkzeug, ...v }, 'v1410 Installation zur Rückfrage');
    await this.stelleFrage(s, 'installieren', `🧩 Etappe ${s.nr}/${s.plan.length} „${etappe.slice(0, 100)}" braucht „${werkzeug}“, das auf ${s.geraet} fehlt.\nInstallieren mit ${v.quelle}: ${v.paket}?\nJa: installieren und die Etappe neu starten · Nein / „weiter ohne Installation": normaler Fix-Versuch.`, undefined, { werkzeug, ...v });
  }

  /** Installieren und melden; liefert die Hinweiszeile für den nächsten Auftrag. */
  private async installiere(s: ProjektStand, i: { werkzeug: string; quelle: string; paket: string }): Promise<string | undefined> {
    s.schritt = { art: 'installieren', seit: this.jetzt() }; this.sichere(s); this.imSchritt.add(s.id);
    await this.d.melde(s, `🧩 Installiere ${i.paket} (${i.quelle}) auf ${s.geraet} …`);
    const r = await this.d.aktion(s.geraetId, 'installieren', { quelle: i.quelle, paket: i.paket }, 31 * 60_000).catch((err: Error): AktionsErgebnis => ({ success: false, error: err.message })).finally(() => this.imSchritt.delete(s.id));
    if (s.status === 'laeuft' && !r.success && GERAET_WEG.test(r.error ?? '')) {
      await this.d.melde(s, `⏳ ${s.geraet} ist gerade nicht verbunden — ich mache weiter, sobald es wieder da ist.`).catch(() => undefined);
      return undefined;
    }
    s.schritt = undefined;
    const fehler = String(r.error ?? 'unbekannt').slice(0, 300);
    this.d.logger.info({ id: s.id, werkzeug: i.werkzeug, quelle: i.quelle, paket: i.paket, ok: r.success, ...(r.success ? {} : { fehler }) }, 'v2034 Installation');
    await this.d.melde(s, r.success ? `✅ ${i.paket} installiert${s.autopilot ? '' : ` — Etappe ${s.nr} startet neu`}.` : `⚠️ ${i.paket} ließ sich nicht installieren: ${fehler}`);
    return r.success ? `neu installiert: ${i.werkzeug} (${i.quelle}: ${i.paket})` : `Die Installation von ${i.werkzeug} (${i.quelle}: ${i.paket}) scheiterte: ${fehler}. ${OHNE_WERKZEUG}`;
  }

  /** v1410 R3c — nach dem Ja: installieren, Ergebnis melden, Etappe neu starten. v2034 — ein Fehlschlag beendet den Lauf nicht mehr. */
  private async installiereUndWiederhole(s: ProjektStand, i: { werkzeug: string; quelle: string; paket: string }): Promise<void> {
    s.status = 'laeuft';
    const hinweis = await this.installiere(s, i);
    if (s.status !== 'laeuft') return;
    if (hinweis === undefined) { s.installiertGefragt = (s.installiertGefragt ?? []).filter(w => w !== i.werkzeug); this.sichere(s); return; }
    if (s.autopilot) { s.hinweise = [...(s.hinweise ?? []), hinweis]; await this.etappeNeu(s, 'nach Installation'); return; }
    await this.starteAuftrag(s, etappenAuftrag({ ziel: s.ziel, plan: s.plan, nr: s.nr, pruefBefehle: s.pruefBefehle, bestehend: s.bestehend, vorgefunden: s.vorgefunden, umgebung: [s.umgebung, hinweis].filter(Boolean).join(' · ') }), `Etappe ${s.nr}: nach Installation`);
  }

  private async beende(s: ProjektStand, status: 'fertig' | 'abgebrochen' | 'angehalten', grund?: string, opt?: { ohneNachruecken?: boolean }): Promise<void> {
    s.status = status; s.grund = grund; s.auftragId = undefined; s.frage = undefined; s.schritt = undefined; s.wartetAufClaude = undefined; s.sperreSeit = undefined; s.letzterAuftrag = undefined;
    this.sichere(s);
    await this.d.kartenZurueckziehen?.(s).catch(() => 0); // v1512 P3
    const ok = s.erledigt.filter(x => x.ok).length;
    const ungeprueft = s.erledigt.filter(x => x.ok && !x.geprueft).length;
    let text = `${status === 'fertig' ? '🏁 Projekt fertig' : status === 'angehalten' ? '⏸ Projekt angehalten' : '⏹ Projekt abgebrochen'}: „${s.ziel.slice(0, 120)}" auf ${s.geraet}${grund ? ` — ${grund}` : ''}. ${ok}/${s.plan.length} Etappen ok${s.autopilot && ungeprueft ? ` (${ungeprueft} ohne Prüfbefehle)` : ''}${s.testflight?.stand === 'VALID' ? `, Build ${s.testflight.build ?? ''} in TestFlight${(s.testflight.ausEtappe ?? s.nr) < s.nr ? ` (aus Etappe ${s.testflight.ausEtappe}, spätere Änderungen sind dort noch nicht enthalten)` : ''}` : ''}, ${s.kostenUsd.toFixed(2)} USD, ${Math.round((this.jetzt() - s.start) / 60_000)} min. Verzeichnis: ${s.projekt}`;
    this.d.logger.info({ id: s.id, status, grund, etappenOk: ok, etappen: s.plan.length, kostenUsd: s.kostenUsd }, 'v1387 Satelliten-Projekt beendet');
    const offen = status === 'abgebrochen' ? [] : this.offenFuerOwner(s); // v2047
    if (status !== 'abgebrochen') text += this.kriterienText(s); // v2048
    await this.d.melde(s, offen.length ? `${text}\n\nOffen laut den Berichten:\n${offen.map(t => `• ${t}`).join('\n')}` : text, 'ende');
    await this.d.vorgang?.abschliessen(s, text).catch(() => undefined);
    await this.d.akte?.beruehren?.(s).catch(() => undefined); // v1398
    if (status === 'fertig') void this.d.nachLauf?.(s).catch((err: Error) => this.d.logger.warn({ id: s.id, err: err.message }, 'v1437 nach dem Lauf fehlgeschlagen'));
    if (!opt?.ohneNachruecken) void this.d.nachEnde?.(s).catch((err: Error) => this.d.logger.warn({ id: s.id, err: err.message }, 'v1512 Nachrücken fehlgeschlagen')); // v1512 P1
  }
}

/** v1397 — Antwort des Satelliten auf git_uebernehmen */
export interface GitErgebnis { status?: string; commit?: string; grosse?: string[]; fehler?: string }

export function gitMeldung(g: GitErgebnis | undefined): string | undefined {
  if (!g?.status) return undefined;
  if (g.status === 'schon-repository') return 'Git: Das Verzeichnis liegt bereits in einem Git-Repository — die Etappen committen dort.';
  if (g.status === 'ohne-git') return 'Git: Auf dem Gerät ist Git nicht installiert — das Projekt läuft ohne Commits weiter.';
  if (g.fehler) return `Git: Repository angelegt, Ausgangs-Commit fehlgeschlagen (${g.fehler}) — die Etappen committen trotzdem.`;
  const gross = g.grosse?.length ? ` Nicht aufgenommen (über 10 MB): ${g.grosse.slice(0, 5).join(', ')}${g.grosse.length > 5 ? ` und ${g.grosse.length - 5} weitere` : ''}.` : '';
  return `Git: Repository angelegt${g.commit ? `, Ausgangs-Commit ${g.commit} „Stand vor Alfred"` : ' (Verzeichnis war leer)'}.${gross}`;
}
