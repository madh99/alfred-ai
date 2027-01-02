import crypto from 'node:crypto';
import type { Logger } from 'pino';
import type { Platform, ReasoningConfig, SendMessageOptions } from '@alfred/types';
import type { LLMProvider } from '@alfred/llm';
import type { MessagingAdapter } from '@alfred/messaging';
import type {
  TodoRepository,
  WatchRepository,
  MemoryRepository,
  ActivityRepository,
  SkillHealthRepository,
  CalendarNotificationRepository,
  UserRepository,
  FeedbackRepository,
  AsyncDbAdapter,
  WorkflowRepository,
} from '@alfred/storage';
import type { SkillRegistry, SkillSandbox, CalendarProvider } from '@alfred/skills';
import { healActionSynonym } from '@alfred/skills';
import type { ActivityLogger } from './activity-logger.js';
import type { ConfirmationQueue } from './confirmation-queue.js';
import { istGleicheConfirmationsIdentitaet } from './confirmation-queue.js';
import { InsightTracker } from './insight-tracker.js';
import { entferneWiederholungen, istMetaText, ohneMetaVorsatz, punkteAus, texteAusJson } from './insights/hinweis-pruefung.js'; // v1360, v1365
import { AUSGELASSEN_MARKER, trenneAusgelassen } from './insights/ausgelassen.js'; // v1489
import { THEMA_ERINNERUNG_TAGE, teileNachTagesgrenze, themaAus, themaBekannt, themenAus, type GemeldetesThema } from './insights/hinweis-thema.js'; // v2075
import { gleicheErinnerung, gleicherGegenstand } from './vorgaenge/erinnerung-dublette.js'; // v1492
import { hinweisKnoepfe, gezeigteIds, bekanntTreffer } from './insights/hinweis-reaktion.js'; // v1364
import { istSicherheitsText } from './vorgaenge/regeln.js'; // v1368
import { zustellProtokoll } from './zustellung/protokoll.js'; // v1369
import { anbieterDatenlage } from './vorgaenge/faktenpruefung.js'; // v1360
import { Kennzahlen, SCHRITT_ZU_KENNZAHL } from './kennzahlen/kennzahlen.js';
import { WarumSpeicher, insightTitel, kurzBegruendung, type PassBegruendung } from './interaktion/warum.js';
import { ruecknahmeHinweis } from './vorgaenge/ruecknahme.js';
import { knappeFassung, knappesInsight } from './interaktion/knapp.js';
import { ReasoningContextCollector, spaetestesDatumImText, istInsightEcho, type CollectedContext } from './reasoning-context-collector.js';
import { KnowledgeGraphService } from './knowledge-graph.js';
import { ActionFeedbackTracker } from './action-feedback-tracker.js';
import { buildSkillContext } from './context-factory.js';
import { DeliveryScheduler, type ActivityProfile } from './delivery-scheduler.js';
import { mitKostenZweck } from './kosten-zweck.js'; // v1507 D5

/** Schedule run-hours for the 'morning_noon_evening' preset. */
const MNE_HOURS = [7, 12, 18];

/**
 * v1142 — H1: Domänen-Objekte für den inhaltlichen Zustell-Dedup. Zwei Insights
 * über DASSELBE Objekt mit moderater Wort-Überlappung sind derselbe Sachverhalt
 * in neuer Formulierung (Realfall: die Wallbox-PV-Meldung ging 4× in 3 Tagen
 * raus, weil Topic-Hash und insight_delivered-Key aus dem WORTLAUT abgeleitet
 * werden und das LLM nie zweimal gleich formuliert).
 */
export const INSIGHT_OBJEKTE = [
  'wallbox', 'bmw', 'i4', 'batterie', 'akku', 'speicher', 'victron', 'ess',
  'pool', 'heizung', 'geschirrspüler', 'waschmaschine', 'trockner',
  'pv', 'solar', 'wechselrichter', 'strompreis', 'awattar',
  'proxmox', 'unifi', 'mikrotik', 'fritzbox', 'nas', 'backup', 'zertifikat', 'domain', 'mqtt',
  'kalender', 'termin', 'email', 'todo', 'erinnerung',
  'tanken', 'laden', 'ladevorgang', 'reichweite', 'soc',
] as const;

/**
 * v1148 — Korrektur-Durchsetzung. Realfall: Dem User wurde „BMW MQTT offline"
 * immer wieder gemeldet, obwohl er MEHRFACH erklärt hatte, dass der Stream nur
 * bei aktivem Fahrzeug sendet. Seine Aussagen wurden nie als Korrektur erfasst
 * (der insight_resolved-Pfad war strukturell tot), und Korrekturen wirkten nur
 * als Kontext-BITTE ans LLM. Jetzt: Unterdrückungs-Aussagen werden erkannt und
 * am Zustell-Gate HART durchgesetzt — modellunabhängig, für immer (Korrekturen
 * verfallen nicht und sind vor der Konsolidierung geschützt).
 */
export const UNTERDRUECKUNGS_MUSTER = /\b(ist (doch |völlig |ganz |eh |ohnehin )?(normal|ok|in ordnung|so gewollt)|kein (fehler|problem|defekt|grund zur)|falschalarm|nicht[^.!?\n]{0,60}\b(melden|warnen|alarmieren|erinnern)|sendet nur|nur (wenn|bei|während)|expected behavior|not an? (issue|error))\b/i;

export function istUnterdrueckungsAussage(text: string): boolean {
  return UNTERDRUECKUNGS_MUSTER.test(text);
}

const KORREKTUR_STOPWOERTER = new Set([
  'nicht', 'mehr', 'wenn', 'dann', 'aber', 'auch', 'wurde', 'wurden', 'bereits', 'mehrfach',
  'gesagt', 'wird', 'sind', 'ist', 'eine', 'einem', 'einer', 'dass', 'das', 'der', 'die',
  'weil', 'nur', 'sendet', 'alfred', 'immer', 'dauernd', 'ständig', 'melden', 'meldung',
  'meldungen', 'bitte', 'sich', 'sein', 'seit', 'oder', 'beim', 'diese', 'dieser',
]);

/** Zu generisch, um allein eine Unterdrückung zu tragen (False-Positive-Schutz). */
const GENERISCHE_WOERTER = new Set(['kritisch', 'kritischen', 'batterie', 'fehler', 'warnung', 'status', 'daten',
  'offline', 'online', 'problem', 'sensor', 'sensoren', 'aktuell', 'aktuelle', 'aktuellen', 'daher', 'verwenden',
  'wert', 'werte', 'sollte', 'sollten', 'tatsächlich', 'tatsächlichen', 'ausschließlich', 'konfiguriert',
  'konfigurierte', 'minimum', 'maximum', 'wieder', 'weiterhin', 'gerade', 'handlungsbedarf', 'offen', 'offene',
  'offenen', 'gemeldet', 'gemeldeten', 'vollständig', 'insight', 'insights',
  // v1152 — häufige Bindestrich-Wörter, die sonst als Fach-Anker durchgingen
  'e-mail', 'e-mails', 'nachricht', 'nachrichten', 'benachrichtigung', 'benachrichtigungen',
  // v1368 — Verfahrens- und Zustandswörter ≥10 Zeichen galten als Fach-Objekt (Realfälle 06.–12.10.: „erreichbar" aus
  // der Shelly-Korrektur schluckte Wallbox-Meldungen, „bestätigung" aus der BMW-Token-Korrektur den Claude-API-Hinweis)
  'erreichbar', 'unerreichbar', 'bestätigung', 'bestätigt', 'bestätigen', 'verlängert', 'verlängerung', 'erneuert',
  'erneuerung', 'prüfung', 'auftretende', 'aufforderung', 'aufforderungen', 'berücksichtigen', 'ausdrücklich', 'hinterlegt',
  'handlungsbedarfs', 'entscheidung', 'erledigung', 'durchgeführt', 'eingegangen']);

/**
 * v1149 — deterministischer Wortstamm: Beugungen desselben Worts („aktuelle"/
 * „aktuellen") zählen als EIN Treffer. Realfall 30.08.: die ESS-Korrektur
 * enthielt beide Formen, zwei Beugungen zählten als 2 Treffer + „spezifisch" —
 * damit blockte sie JEDEN Text mit „…aktuellen…" (auch reine Kopfzeilen).
 */
function wortstamm(w: string): string {
  for (const endung of ['ungen', 'igen', 'chen', 'en', 'er', 'es', 'em', 'e', 'n', 's']) {
    if (w.length - endung.length >= 4 && w.endsWith(endung)) return w.slice(0, -endung.length);
  }
  return w;
}
const GENERISCHE_STAEMME = new Set([...GENERISCHE_WOERTER].map(wortstamm));

/**
 * v1152 — Fach-Anker: Ein Kernwörter-Block braucht mindestens ein Wort, das ein
 * echtes Fach-Objekt bezeichnet. Deutsche Fach-Objekte sind Geräte-Kennungen
 * („sm-s928b"), Bindestrich-Komposita („mqtt-stream", „ess-batterie",
 * „google-konto") oder lange Komposita ≥10 Zeichen („elternaufsicht",
 * „trainingslager", „batteriestand"). Alltagsverben und -adjektive („werden",
 * „bestätigt", „geplant") und Jahreszahlen fallen durch — Realfall 30.08.:
 * `2026+werden` verschluckte viermal eine echte Domain-Ablauf-Frist.
 */
function istFachAnker(w: string): boolean {
  if (w.length < 6 || GENERISCHE_STAEMME.has(wortstamm(w))) return false;
  if (/\d/.test(w) && /[a-zäöüß]/.test(w)) return true;
  if (w.includes('-')) return true;
  return w.length >= 10;
}

export function kernwoerterAusKorrektur(text: string): string[] {
  const woerter = new Set<string>();
  for (const w of text.toLowerCase().replace(/[^a-z0-9äöüß\s-]/g, ' ').split(/\s+/)) {
    if (w.length >= 4 && !KORREKTUR_STOPWOERTER.has(w)) woerter.add(w);
  }
  return [...woerter];
}

/**
 * v1148 — hartes Gate: Insight wird unterdrückt, wenn eine Unterdrückungs-
 * Korrektur ≥2 Kernwort-Treffer hat, davon mindestens ein SPEZIFISCHES Wort
 * (≥6 Zeichen, nicht generisch) — „Sensor-Batterien kritisch" wird von einer
 * Handy-Batterie-Korrektur also NICHT verschluckt.
 */
/**
 * Eindeutige technische Objekte: Nennt die Korrektur eines davon, gilt die
 * Unterdrückung für ALLE Meldungen zu diesem Objekt (das ist die Absicht von
 * „MQTT nicht melden"). Breite Begriffe (batterie, soc, laden) stehen bewusst
 * NICHT hier — sie brauchen spezifische Wort-Treffer, sonst würde eine
 * Handy-Batterie-Korrektur echte Sensor-Batterie-Warnungen verschlucken.
 */
const DIREKT_OBJEKTE = ['mqtt', 'wallbox', 'victron', 'proxmox', 'unifi', 'mikrotik',
  'fritzbox', 'awattar', 'strompreis', 'wechselrichter', 'geschirrspüler', 'waschmaschine',
  'trockner', 'pool', 'heizung', 'zertifikat', 'commvault'];

/** v1150 — welche Korrektur hat gegriffen und warum (für beweisbare Logs). */
export interface UnterdrueckungsTreffer { key: string; grund: string }

/**
 * v1157 — Vorgangsbezogene Korrekturen („… wurde beglichen/ausgetauscht",
 * `_resolved`-Schlüssel) meinen EINEN Vorgang, nicht das Thema: Sie dürfen nie
 * objektweit wirken. Realfall 14.09.: `correction_awattar_payment_resolved`
 * schluckte über das Direkt-Objekt „awattar" jede Strompreis-Information.
 */
export function istVorgangsbezogeneKorrektur(k: { key: string; value: string }): boolean {
  if (/_(resolved|erledigt|done|bezahlt|beglichen)$/i.test(k.key)) return true;
  return /\b(beglichen|bezahlt|erledigt|abgeschlossen|behoben|ausgetauscht|getauscht|verlängert|resolved)\b/i.test(k.value);
}

/**
 * v1178 — Rundgang-Regel (rein, testbar). Volatile Sektionen ändern sich bei jedem
 * Tick, ohne dass es etwas zu denken gäbe: Aktivitätslog, Skill-Status, Insight-
 * Tracking, Feedback-Zähler, Trends, Wetter, Preise, Krypto. Fachlich sind alle
 * anderen (Kalender, Todos, Mails, Smart Home, BMW, CMDB, Feeds, Memories …).
 * Der Vollpass läuft, wenn eine fachliche Sektion geändert ist, beim ersten Tick
 * nach dem Start oder spätestens 2 h nach dem letzten Vollpass.
 */
// v1185 — 'feeds' volatil: neue RSS-Artikel sind kein Zustandswechsel in der Welt des Owners
// (Live 05.10.: feeds+cmdb lösten jeden 30-min-Tick einen Vollpass aus). Der 2-h-Vollpass
// und der Themen-Digest 06:30 sehen sie weiterhin.
// v1189 — 'vorgaenge' ist Alfreds eigenes Gedächtnis (jeder Vollpass schreibt Schritte → nächster
// Tick „geändert" → Vollpass, selbsterhaltend); 'charger' (Wallbox-Leistung) schwankt wie 'energy'.
// Live 05.10. 18:00: Vollpass wegen vorgaenge+charger+projects, ohne Weltänderung.
export const VOLATILE_SEKTIONEN = new Set(['activity', 'skillHealth', 'insightTracking', 'feedback', 'action_feedback', 'trends', 'weather', 'energy', 'crypto', 'infra', 'feeds', 'vorgaenge', 'charger']);
export const VOLLPASS_SPAETESTENS_MIN = 120;
export function istRundgangOhneAenderung(changedSections: string[], letzterVollpassAt: number, now: number): { ueberspringen: boolean; fachlich: string[]; seitVollpassMin: number } {
  const fachlich = changedSections.filter(k => !VOLATILE_SEKTIONEN.has(k));
  const seitVollpassMin = letzterVollpassAt > 0 ? Math.round((now - letzterVollpassAt) / 60_000) : Infinity;
  const ueberspringen = fachlich.length === 0 && letzterVollpassAt > 0 && seitVollpassMin < VOLLPASS_SPAETESTENS_MIN;
  return { ueberspringen, fachlich, seitVollpassMin };
}

/**
 * v1174 — Jarvis Schicht 1, „Widersprüche entscheidbar": Meldet das Weltmodell
 * für ein Objekt selbst eine Auffälligkeit (z. B. MQTT-Stream lieferte während
 * einer Fahrt nichts), dann gilt die generische Unterdrückungs-Korrektur zu
 * diesem Objekt („MQTT-Datenalter ist normal") für diesen Lauf NICHT — sie
 * beschreibt den Normalfall (stehendes Fahrzeug), nicht den beobachteten
 * Ausnahmefall. Deterministisch, modellunabhängig; nur Direkt-Objekt-Treffer.
 */
export function gateAusgesetztDurchWeltmodell(treffer: { key: string; grund: string } | null, auffaelligeObjekte: Iterable<string>): boolean {
  if (!treffer || !treffer.grund.startsWith('direkt-objekt:')) return false;
  const objekt = treffer.grund.slice('direkt-objekt:'.length);
  for (const o of auffaelligeObjekte) if (o === objekt) return true;
  return false;
}

/** v1368 — Füllteile von Korrektur-Schlüsseln (correction_bmw_api_token_resolved → Gegenstand „bmw"). */
const SCHLUESSEL_FUELL = new Set(['correction', 'korrektur', 'resolved', 'erledigt', 'done', 'alert', 'unterdruecke', 'unterdrücke',
  'issue', 'problem', 'renewal', 'domain', 'token', 'api', 'auth', 'oauth', 'current', 'minimum', 'maximum', 'not', 'no', 'kein',
  'low', 'high', 'new', 'old', 'alt', 'user', 'owner', 'check', 'status', 'fehler', 'error', 'warning', 'warnung', 'soc', 'id',
  'payment', 'bezahlt', 'beglichen', 'nicht', 'stream']);
/** Englische Schlüsselteile → deutsches Wort im Hinweis. */
const SCHLUESSEL_DEUTSCH: Record<string, string> = { house: 'haus', battery: 'batterie', car: 'auto', vehicle: 'fahrzeug', window: 'fenster',
  door: 'tür', heating: 'heizung', camera: 'kamera', invoice: 'rechnung', charger: 'wallbox' };

/**
 * v1368 — Gegenstand einer Korrektur aus ihrem Schlüssel: „correction_shelly_68c63afadba8_alert_resolved" → shelly, 68c63afadba8;
 * „correction_house_battery_low_soc_resolved" → haus, batterie. Ein Kernwörter-Treffer zählt nur, wenn der Hinweis den
 * Gegenstand nennt (Teilwort genügt: „Hausbatterie"): übersetzte Teile alle (Haus UND Batterie — sonst schluckte eine
 * Hausbatterie-Korrektur Sensor-Batterien), sonst mindestens einen Teil (Elternaufsicht ODER Linus). Ohne Gegenstand im
 * Schlüssel bleibt die bisherige Regel.
 */
export function gegenstandAusKorrekturSchluessel(key: string): string[] {
  return [...new Set(key.toLowerCase().split(/[^a-z0-9äöüß]+/)
    .filter(t => t.length >= 3 && !/^\d+$/.test(t) && !SCHLUESSEL_FUELL.has(t))
    .map(t => SCHLUESSEL_DEUTSCH[t] ?? t))];
}

export function nenntGegenstand(insightKlein: string, key: string): boolean {
  const teile = key.toLowerCase().split(/[^a-z0-9äöüß]+/).filter(t => t.length >= 3 && !/^\d+$/.test(t) && !SCHLUESSEL_FUELL.has(t));
  if (teile.length === 0) return true;
  const uebersetzt = teile.filter(t => SCHLUESSEL_DEUTSCH[t]).map(t => SCHLUESSEL_DEUTSCH[t]!);
  const eigen = teile.filter(t => !SCHLUESSEL_DEUTSCH[t]);
  if (!uebersetzt.every(g => insightKlein.includes(g))) return false;
  return eigen.length === 0 || eigen.some(g => insightKlein.includes(g));
}

export function findeVerletzteUnterdrueckungsKorrektur(
  insight: string,
  korrekturen: Array<{ key: string; value: string }>,
): UnterdrueckungsTreffer | null {
  const il = insight.toLowerCase();
  // v1368 — Sicherheit (unverriegelt, Rauch, Wasser, Einbruch …) ist nie durch eine Korrektur unterdrückbar
  if (istSicherheitsText(insight)) return null;
  for (const k of korrekturen) {
    if (!istUnterdrueckungsAussage(k.value)) continue;
    const kl = k.value.toLowerCase();
    if (!istVorgangsbezogeneKorrektur(k)) {
      for (const o of DIREKT_OBJEKTE) {
        if (kl.includes(o) && il.includes(o)) return { key: k.key, grund: `direkt-objekt:${o}` };
      }
    }
    const treffer = kernwoerterAusKorrektur(k.value).filter(w => il.includes(w));
    // v1149 — Geräte-Kennungen (Buchstaben+Ziffern, ≥6, z.B. „sm-s928b") wirken
    // objektweit wie DIREKT_OBJEKTE: ein Treffer genügt.
    const kennung = treffer.find(w => w.length >= 6 && /\d/.test(w) && /[a-zäöüß]/.test(w));
    if (kennung) return { key: k.key, grund: `geraete-kennung:${kennung}` };
    // v1149 — Treffer nach Wortstamm dedupliziert; v1152 — Block nur mit Fach-Anker.
    const staemme = new Set(treffer.map(wortstamm));
    if (!nenntGegenstand(il, k.key)) continue; // v1368 — Hinweis betrifft einen anderen Gegenstand
    if (staemme.size >= 2 && treffer.some(istFachAnker)) {
      return { key: k.key, grund: `kernwoerter:${treffer.join('+')}` };
    }
  }
  return null;
}

export function verletztUnterdrueckungsKorrektur(insight: string, korrekturWerte: string[]): boolean {
  return findeVerletzteUnterdrueckungsKorrektur(insight, korrekturWerte.map((value, i) => ({ key: `#${i}`, value }))) !== null;
}

const BULLET_RE = /^\s*(?:[-*•]|\d+[.)])\s+/;

/**
 * v1157 — Feinkörniges Gate: Das LLM bündelt mehrere Themen in EINE Sektion
 * („### Handlungsbedarf" + fünf Bullets). Bisher warf ein einziger Treffer die
 * ganze Sektion weg (Realfall 14.09.: fussball-cc-Todos fielen mit dem
 * Elternaufsicht-Bullet). Jetzt werden nur getroffene Bullets entfernt; trifft
 * die Kopfzeile selbst oder bleibt kein Bullet übrig, fällt die Sektion.
 * Sektionen ohne ≥2 Bullets bleiben unverändert (Ganzsegment-Gate greift dort).
 */
export function filtereSegmentMitKorrekturen(
  segment: string,
  korrekturen: Array<{ key: string; value: string }>,
): { text: string | null; entfernt: Array<{ zeile: string; treffer: UnterdrueckungsTreffer }> } {
  const zeilen = segment.split('\n');
  const bulletIdx = zeilen.map((z, i) => (BULLET_RE.test(z) ? i : -1)).filter(i => i >= 0);
  if (bulletIdx.length < 2) return { text: segment, entfernt: [] };
  const kopf = zeilen.slice(0, bulletIdx[0]).join('\n');
  if (kopf.trim().length > 0 && findeVerletzteUnterdrueckungsKorrektur(kopf, korrekturen)) {
    return { text: null, entfernt: [] };
  }
  const entfernt: Array<{ zeile: string; treffer: UnterdrueckungsTreffer }> = [];
  const behalten: string[] = [];
  let i = 0;
  while (i < zeilen.length) {
    if (!BULLET_RE.test(zeilen[i])) { behalten.push(zeilen[i]); i++; continue; }
    // Bullet + eingerückte Folgezeilen bilden einen Block
    let j = i + 1;
    while (j < zeilen.length && !BULLET_RE.test(zeilen[j]) && /^\s+\S/.test(zeilen[j])) j++;
    const block = zeilen.slice(i, j);
    const treffer = findeVerletzteUnterdrueckungsKorrektur(block.join('\n'), korrekturen);
    if (treffer) entfernt.push({ zeile: block[0].trim(), treffer });
    else behalten.push(...block);
    i = j;
  }
  if (!behalten.some(z => BULLET_RE.test(z))) return { text: null, entfernt };
  return { text: behalten.join('\n'), entfernt };
}

/** Erster Satz einer Korrektur, gedeckelt — für kompakte Inline-Annotationen. */
function korrekturKurzfassung(wert: string): string {
  const satz = wert.split(/(?<=[.!?])\s+/)[0] ?? wert;
  return (satz.length > 200 ? satz.slice(0, 200) + '…' : satz).trim();
}

const ANNOTATION_MARKER = '↳ NORMAL laut User-Korrektur';

/**
 * v1151 — Korrektur-Anwendung an der QUELLE statt Zensur am Ausgang.
 * Realfall: Die MQTT-Korrektur stand als „ABSOLUTER VORRANG"-Block im Prompt und
 * wurde trotzdem von jedem Modell ignoriert, weil die Rohdaten („BMW-Daten 6h
 * alt") weit entfernt davon standen — Nähe schlägt Ferne. Diese Funktion heftet
 * die verbindliche Deutung DIREKT an die getroffene Datenzeile (bzw. als
 * Sektions-Fußnote, wenn die Kernwörter über mehrere Zeilen verteilt sind).
 * Das Zustell-Gate bleibt als letztes Netz; wirkt die Annotation, entsteht der
 * falsche Insight gar nicht erst.
 */
export function annotiereKontextMitKorrekturen(
  ctx: { sections: Array<{ key: string; label: string; content: string }> },
  korrekturen: Array<{ key: string; value: string }>,
): string[] {
  const unterdrueckungen = korrekturen.filter(k => istUnterdrueckungsAussage(k.value));
  if (unterdrueckungen.length === 0) return [];
  const getroffen = new Set<string>();

  for (const s of ctx.sections) {
    if (s.key === 'memories') continue; // Korrekturen selbst nicht annotieren
    // Idempotenz: bereits gesetzte Annotationen zählen als erledigt.
    const annotiertInSektion = new Set<string>();
    for (const m of s.content.matchAll(/↳ NORMAL laut User-Korrektur[^[]*\[([^\]]+)\]/g)) {
      annotiertInSektion.add(m[1]);
    }
    const out: string[] = [];
    for (const zeile of s.content.split('\n')) {
      out.push(zeile);
      if (zeile.trim().length < 8 || zeile.includes(ANNOTATION_MARKER)) continue;
      const rest = unterdrueckungen.filter(k => !annotiertInSektion.has(k.key));
      if (rest.length === 0) continue;
      const t = findeVerletzteUnterdrueckungsKorrektur(zeile, rest);
      if (t) {
        annotiertInSektion.add(t.key);
        getroffen.add(t.key);
        const wert = unterdrueckungen.find(k => k.key === t.key)?.value ?? '';
        out.push(`   ${ANNOTATION_MARKER} [${t.key}]: ${korrekturKurzfassung(wert)} — KEIN Fehler, NICHT als Problem/Insight melden.`);
      }
    }
    // Sektions-Netz: Kernwörter über mehrere Zeilen verteilt → Fußnote ans Sektions-Ende.
    const rest = unterdrueckungen.filter(k => !annotiertInSektion.has(k.key));
    if (rest.length > 0) {
      const t = findeVerletzteUnterdrueckungsKorrektur(s.content, rest);
      if (t) {
        getroffen.add(t.key);
        const wert = unterdrueckungen.find(k => k.key === t.key)?.value ?? '';
        out.push(`${ANNOTATION_MARKER} für diesen Abschnitt [${t.key}]: ${korrekturKurzfassung(wert)} — entsprechende Beobachtungen sind NORMAL, NICHT melden.`);
      }
    }
    s.content = out.join('\n');
  }
  return [...getroffen];
}

/**
 * v1142 — H1: inhaltlicher Duplikat-Check gegen bereits gelieferte Insights.
 * Duplikat, wenn (a) starke Wort-Überlappung (Jaccard ≥ 0.5) ODER (b) dasselbe
 * Domänen-Objekt UND moderate Überlappung (≥ 0.25). Zwei ECHTE verschiedene
 * Meldungen zum selben Objekt („Wallbox Firmware-Update" vs. „Wallbox lädt
 * nicht") teilen fast nur das Objekt-Wort und bleiben getrennt.
 */
export function istInhaltlichesInsightDuplikat(neu: string, gelieferte: string[]): boolean {
  const tok = (s: string) => new Set(s.toLowerCase().replace(/[^a-zäöüß0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 4));
  const objekte = (s: string) => { const l = s.toLowerCase(); return INSIGHT_OBJEKTE.filter(o => l.includes(o)); };
  const ta = tok(neu);
  if (ta.size === 0) return false;
  const objNeu = new Set(objekte(neu));
  for (const g of gelieferte) {
    const tb = tok(g);
    if (tb.size === 0) continue;
    let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
    const jaccard = inter / (ta.size + tb.size - inter);
    if (jaccard >= 0.5) return true;
    if (jaccard >= 0.25 && objekte(g).some(o => objNeu.has(o))) return true;
  }
  return false;
}

/** Maximum tokens for reasoning detail response. */
const MAX_OUTPUT_TOKENS = 1536;

/** Marker separating text insights from structured actions in LLM response. */
const ACTION_MARKER = '---ACTIONS---';

/** Cooldown between event-triggered reasoning passes (ms). */
const EVENT_COOLDOWN_MS = 5 * 60 * 1000;
/** v1175 — Mini-Pass je Quelle+Objekt höchstens alle 6 h. */
const MINI_PASS_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** Marker separating scan findings from structured topic requests in scan response. */
const TOPICS_MARKER = '---TOPICS---';

/**
 * Check if the LLM response indicates no insights.
 * ONLY checks for the explicit KEINE_INSIGHTS marker — no natural language parsing.
 */
function isNoInsights(text: string): boolean {
  if (!text || text.length < 10) return true;
  const trimmed = text.trim();
  if (trimmed === 'KEINE_INSIGHTS') return true;
  if (trimmed.toLowerCase() === 'keine_insights') return true;
  return istLeererInsightText(trimmed); // v1337
}

/**
 * v1337 — Owner-Befund 09.10. 21:00: Der Reasoning-Pass lieferte „```json\n[]\n```", das wurde als Insight verschickt
 * („💡 Alfred Insights — ```json — []```" in Telegram und allen Apps). Leere JSON-Hüllen, Codezäune ohne Inhalt und
 * „Keine Insights …" sind keine Insights — deterministisch, unabhängig vom Modell.
 */
export function istLeererInsightText(text: string): boolean {
  const ohneZaun = (text ?? '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim();
  if (ohneZaun.length === 0) return true;
  if (/^(\[\s*\]|\{\s*\}|null|none|leer)$/i.test(ohneZaun)) return true;
  if (/^keine (neuen )?insights\b/i.test(ohneZaun)) return true;
  try {
    const j = JSON.parse(ohneZaun) as unknown;
    if (Array.isArray(j) && j.length === 0) return true;
    if (j && typeof j === 'object' && Object.keys(j as object).length === 0) return true;
    if (Array.isArray(j) && j.every(x => typeof x === 'string' && x.trim().length === 0)) return true;
  } catch { /* kein JSON — normaler Text */ }
  return false;
}

interface ScanResult {
  hasInsights: boolean;
  items: Array<{ summary: string; urgency: 'urgent' | 'high' | 'normal' | 'low'; warum?: string }>;
}

function parseScanResponse(text: string): ScanResult {
  if (!text || text.length < 10) return { hasInsights: false, items: [] };

  // Try JSON first
  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed.hasInsights === 'boolean') {
        return {
          hasInsights: parsed.hasInsights,
          items: Array.isArray(parsed.items) ? parsed.items : [],
        };
      }
    }
  } catch { /* fallback to text analysis */ }

  // Fallback: check for no-insight markers in text
  const upper = text.toUpperCase();
  if (upper.includes('KEINE_INSIGHTS') || upper.includes('KEINE NEUEN INSIGHTS') || upper.includes('KEINE INSIGHTS')) {
    return { hasInsights: false, items: [] };
  }

  // Has text content → treat as unstructured insights with normal urgency
  return { hasInsights: true, items: [{ summary: text, urgency: 'normal' }] };
}

type ReasoningActionType = 'execute_skill' | 'create_reminder' | 'execute_plan';

interface ProposedAction {
  type: ReasoningActionType;
  description: string;
  skillName: string;
  skillParams: Record<string, unknown>;
  urgency?: 'urgent' | 'high' | 'normal' | 'low';
}

interface ParsedReasoningResponse {
  insights: string[];
  actions: ProposedAction[];
}

interface ScanTopic {
  topic: string;
  reason?: string;
  params?: Record<string, unknown>;
}

export class ReasoningEngine {
  private tickTimer?: ReturnType<typeof setInterval>;
  private lastRunHour = -1;
  /** v1158 — Deferred-Insights täglich aufräumen (cleanup() existierte, wurde nie aufgerufen). */
  private lastDeferredCleanupDay = '';
  private lastEventTriggerAt = 0;
  private readonly enabled: boolean;
  private readonly schedule: ReasoningConfig['schedule'];
  private readonly tier: 'fast' | 'default';
  private readonly deduplicationHours: number;
  private readonly collector: ReasoningContextCollector;
  private deliveryScheduler?: DeliveryScheduler;
  private planningAgent?: import('./planning-agent.js').PlanningAgent;
  /** v927 — zentraler Notification-Router: unter Schwelle → still ins Wissen statt Telegram. */
  private notificationRouter?: import('./notification-router.js').NotificationRouter;

  /** Set optional planning agent for autonomous multi-step plans. */
  setPlanningAgent(agent: import('./planning-agent.js').PlanningAgent): void { this.planningAgent = agent; }

  /** v927 — Router setzen (Stiller Modus für Reasoning-Insights). */
  setNotificationRouter(router: import('./notification-router.js').NotificationRouter): void { this.notificationRouter = router; }

  /** v930 — Score-Kriterium 4: Items zu aktiven Interessen-Themen anheben. */
  private interestsRepo?: import('@alfred/storage').InterestsRepository;
  setInterestsRepo(repo: import('@alfred/storage').InterestsRepository): void { this.interestsRepo = repo; }
  /** v1179 — Jarvis Schicht 3: Vorgänge + Ausführungsgedächtnis. */
  private vorgaengeRepo?: import('@alfred/storage').VorgaengeRepository;
  setVorgaengeRepo(repo: import('@alfred/storage').VorgaengeRepository): void { this.vorgaengeRepo = repo; }
  /** v1222 — Befunde mit Identität: Insights zu einem offenen Befund werden kein Prosa-Vorgang. */
  private befundeRepo?: import('@alfred/storage').BefundeRepository;
  setBefundeRepo(repo: import('@alfred/storage').BefundeRepository): void { this.befundeRepo = repo; }
  private async protokolliereSchritt(action: ProposedAction, art: import('@alfred/storage').SchrittArt, ergebnis?: string, vorgangId?: string): Promise<void> {
    this.kennzahlen.zaehle(SCHRITT_ZU_KENNZAHL[art]);
    if (!this.vorgaengeRepo) return;
    try {
      const { klassifiziereAktion } = await import('./vorgaenge/autonomie.js');
      await this.vorgaengeRepo.schritt({
        vorgangId, userId: this.resolvedOwnerUserId || this.defaultChatId, art,
        skill: action.skillName, aktion: typeof action.skillParams?.action === 'string' ? action.skillParams.action : undefined,
        params: action.skillParams, beschreibung: action.description, ergebnis,
        autonomie: klassifiziereAktion(action.skillName, action.skillParams), quelle: 'reasoning',
      });
    } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1179 Schritt nicht protokolliert'); }
  }
  private async legeInsightVorgaengeAn(insights: string[]): Promise<void> {
    if (!this.vorgaengeRepo || insights.length === 0) return;
    try {
      const { istHandlungsInsight, vorgangTitelAus, istGenerischerTitel } = await import('./vorgaenge/autonomie.js');
      const { kategorieAus } = await import('./vorgaenge/kategorie.js');
      const userId = this.resolvedOwnerUserId || this.defaultChatId;
      let angelegt = 0;
      const { widersprichtWeltmodell } = await import('./vorgaenge/faktenpruefung.js');
      // v1222 — offene Befunde einmal laden; passt ein Insight dazu, ist der Befund das Objekt
      const { passtZuBefund } = await import('./ereignisse/befunde.js');
      const { themenGleich } = await import('@alfred/storage');
      const offeneBefunde = this.befundeRepo ? await this.befundeRepo.offene(userId).catch(() => []) : [];
      // v1428 — dieselbe Zuordnung wie bei Objekt-Hinweisen: passt ein Handlungs-Insight zu einem offenen Vorgang, keine Dublette
      const { objektTreffer, vorgangSignatur } = await import('./insights/objekt-hinweis.js');
      const offeneVorgaenge = (await this.vorgaengeRepo.offene(userId, 100).catch(() => [])).map(v => ({ art: 'vorgang' as const, id: v.id, titel: v.titel, text: v.ziel, signatur: vorgangSignatur(v), frist: v.frist }));
      for (const insight of insights) {
        if (!istHandlungsInsight(insight)) continue;
        const titel = vorgangTitelAus(insight);
        if (istGenerischerTitel(titel)) continue;
        const befund = offeneBefunde.find(b => passtZuBefund(titel, b, themenGleich) || passtZuBefund(insight.slice(0, 300), b, themenGleich));
        if (befund) {
          this.kennzahlen.zaehle('vorgaengeZuBefund');
          this.logger.info({ titel: titel.slice(0, 100), befund: `${befund.quelle}/${befund.gegenstand}`, seit: befund.entstanden, gesehen: befund.gesehenAnzahl }, 'v1222 Insight gehört zu offenem Befund — kein Prosa-Vorgang');
          continue;
        }
        const gleicher = objektTreffer(`${titel}\n${insight.slice(0, 300)}`, offeneVorgaenge);
        if (gleicher) {
          this.kennzahlen.zaehle('vorgaengeZuVorgang');
          this.logger.info({ titel: titel.slice(0, 100), vorgang: gleicher.objekt.id, vorhanden: gleicher.objekt.titel.slice(0, 80) }, 'v1428 Insight gehört zu offenem Vorgang — keine Dublette');
          continue;
        }
        // v1214 — Fakten-Gegenprobe: Ausfall-Behauptung gegen Datenlage NORMAL → kein Vorgang
        const widerspruch = widersprichtWeltmodell(insight, (k) => this.collector.sektionsInhalt(k));
        if (widerspruch) {
          this.kennzahlen.zaehle('vorgaengeWiderspruch');
          this.logger.info({ titel, sektion: widerspruch.sektion, grund: widerspruch.grund }, 'v1214 Vorgang widerspricht Weltmodell — nicht angelegt');
          continue;
        }
        const v = await this.vorgaengeRepo.anlegen({
          userId, titel, ziel: insight.slice(0, 500), besitzer: 'user', status: 'offen', naechsterSchritt: 'Owner entscheidet',
          frist: new Date(Date.now() + 7 * 86_400_000).toISOString(), quelle: 'reasoning-insight', autonomie: 'bestaetigen',
          kategorie: kategorieAus(insight), // v1195 — Weltmodell-Quellen statt Insight-Tracker-Liste
          begruendung: kurzBegruendung(this.aktuelleBegruendung), // v1201
          dedupeKey: `insight:${this.insightTopicHash(insight)}`,
        });
        angelegt++;
        if (v.erstellt === v.aktualisiert) this.kennzahlen.zaehle('vorgaengeAngelegt');
      }
      if (angelegt) this.logger.info({ angelegt, insights: insights.length }, 'v1180 Handlungs-Insights als Vorgänge angelegt');
    } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1180 Insight→Vorgang fehlgeschlagen'); }
  }

  /** v1492 — gibt es schon eine Erinnerung zum selben Gegenstand (offen oder in den letzten 72 h ausgelöst)? */
  private async bestehendeErinnerung(nachricht: string): Promise<{ id: string; text: string } | null> {
    if (!this.adapter || !nachricht.trim()) return null;
    try {
      if (!this.resolvedOwnerUserId) {
        try { const user = await this.userRepo.findOrCreate(this.defaultPlatform, this.defaultChatId); this.resolvedOwnerUserId = user.masterUserId ?? user.id ?? this.defaultChatId; } catch { this.resolvedOwnerUserId = this.defaultChatId; }
      }
      const cutoff = new Date(Date.now() - 72 * 60 * 60_000).toISOString();
      const rows = await this.adapter.query(
        'SELECT id, message FROM reminders WHERE (fired = 0 OR (fired = 1 AND trigger_at > ?)) AND (user_id = ? OR chat_id = ?)',
        [cutoff, this.resolvedOwnerUserId, this.defaultChatId],
      ) as Array<{ id: string; message: string }>;
      return gleicheErinnerung(nachricht, rows.map(x => ({ id: String(x.id), text: String(x.message) })));
    } catch { return null; }
  }

  /** v1179 — Aktionen mit Handlungsimplikation werden Vorgänge (dedupliziert über Skill+Beschreibung). */
  private async legeVorgaengeAn(actions: ProposedAction[]): Promise<Map<ProposedAction, string>> {
    const ids = new Map<ProposedAction, string>();
    if (!this.vorgaengeRepo || actions.length === 0) return ids;
    try {
      const { klassifiziereAktion } = await import('./vorgaenge/autonomie.js');
      const { widersprichtWeltmodell } = await import('./vorgaenge/faktenpruefung.js');
      const userId = this.resolvedOwnerUserId || this.defaultChatId;
      // v1492 — Realfall 10.–17.10.: „Erinnerung setzen“ wurde je Pass ein neuer Vorgang (Temp Terrasse 7×, easyname 6×), weil dieser
      // Weg — anders als Insights (v1222/v1428) — nicht gegen offene Vorgänge prüfte. Gehört die Aktion zu einem offenen Vorgang, wird sie
      // dort ein Schritt; dieser Vorgang wird durch die Aktion nie geschlossen (er kann ein Befund sein, den eine Erinnerung nicht löst).
      const offen = (await this.vorgaengeRepo.offene(userId, 100).catch(() => [])).map(v => ({ id: v.id, text: v.titel }));
      this.angehaengteVorgaenge = new Set();
      for (const a of actions.slice(0, 5)) {
        // v1492 — die Erinnerung gibt es schon: die Aktion wird gleich übersprungen, ein Vorgang dafür wäre nur Rauschen
        if (a.skillName === 'reminder' && typeof a.skillParams?.message === 'string') {
          const besteht = await this.bestehendeErinnerung(a.skillParams.message);
          if (besteht) { this.logger.info({ aktion: a.description.slice(0, 120), erinnerung: besteht.id }, 'v1492 Erinnerung besteht bereits — kein Vorgang'); continue; }
        }
        const gleich = gleicherGegenstand(a.description, offen);
        if (gleich) {
          ids.set(a, gleich.id); this.angehaengteVorgaenge.add(gleich.id);
          this.kennzahlen.zaehle('vorgaengeZuVorgang');
          this.logger.info({ aktion: a.description.slice(0, 120), vorgang: gleich.id, vorhanden: gleich.text.slice(0, 80) }, 'v1492 Aktion gehört zu offenem Vorgang — Schritt statt neuer Vorgang');
          await this.vorgaengeRepo.schritt({ vorgangId: gleich.id, userId, art: 'vorgeschlagen', skill: a.skillName, aktion: typeof a.skillParams?.action === 'string' ? a.skillParams.action : undefined, params: a.skillParams, beschreibung: a.description, quelle: 'reasoning' }).catch(() => undefined);
          continue;
        }
        // v1214 — Fakten-Gegenprobe auch für vorgeschlagene Aktionen (Realfall „BMW OAuth-Flow neu starten")
        const widerspruch = widersprichtWeltmodell(a.description, (k) => this.collector.sektionsInhalt(k));
        if (widerspruch) {
          this.kennzahlen.zaehle('vorgaengeWiderspruch');
          this.logger.info({ titel: a.description.slice(0, 120), sektion: widerspruch.sektion, grund: widerspruch.grund }, 'v1214 Vorgang widerspricht Weltmodell — nicht angelegt');
          continue;
        }
        const autonomie = klassifiziereAktion(a.skillName, a.skillParams);
        // v1537 Teil B — unvollständige Parameter (Realfall 21.10. `vm_status` ohne vmid) gleich am Vorgang benennen, damit der
        // nächste Pass einen gültigen Vorschlag macht und die App statt „Ausführen“ den Grund zeigt
        const { eingabeFehler } = await import('./vorgaenge/vorschlag.js');
        const pruefSkill = this.skillRegistry.get(a.skillName);
        const unvollstaendig = pruefSkill && a.skillParams ? eingabeFehler(pruefSkill, a.skillParams) : undefined;
        if (unvollstaendig) this.logger.info({ titel: a.description.slice(0, 120), skill: a.skillName, grund: unvollstaendig }, 'v1537 Vorschlag unvollständig — Vorgang mit Grund');
        const dedupeKey = `${a.skillName}:${a.description.toLowerCase().replace(/[^a-zäöüß0-9]+/g, ' ').trim().slice(0, 80)}`;
        const v = await this.vorgaengeRepo.anlegen({
          userId, titel: a.description.slice(0, 200), besitzer: autonomie === 'auto' ? 'alfred' : 'user', status: 'offen',
          naechsterSchritt: unvollstaendig ? `Vorschlag unvollständig (${unvollstaendig}) — Aktion mit gültigen Parametern neu vorschlagen`.slice(0, 300) : autonomie === 'auto' ? 'ausführen' : autonomie === 'nie' ? 'nur manuell durch den Owner' : 'Bestätigung des Owners',
          frist: new Date(Date.now() + 7 * 86_400_000).toISOString(), // v1185 — ohne Frist blieben übersprungene Vorschläge ewig „offen"
          quelle: 'reasoning', autonomie, dedupeKey, kategorie: a.skillName, // v1186 — bei Aktionen bleibt der Skill die Kategorie
          begruendung: kurzBegruendung(this.aktuelleBegruendung), // v1201
        });
        ids.set(a, v.id);
        offen.push({ id: v.id, text: v.titel }); // v1492 — spätere Aktionen desselben Passes hängen sich an
        await this.vorgaengeRepo.schritt({ vorgangId: v.id, userId, art: 'vorgeschlagen', skill: a.skillName, aktion: typeof a.skillParams?.action === 'string' ? a.skillParams.action : undefined, params: a.skillParams, beschreibung: a.description, autonomie, quelle: 'reasoning' });
      }
    } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1179 Vorgang nicht angelegt'); }
    return ids;
  }
  private resolvedOwnerUserId?: string;
  private activityProfile?: ActivityProfile;
  // Note: tickRunning guard is a local variable inside start() — intentionally not a class field
  // to avoid cross-method state leaks. triggerOnEvent uses EVENT_COOLDOWN_MS for its own guard.

  constructor(
    private readonly calendarProvider: CalendarProvider | undefined,
    private readonly todoRepo: TodoRepository,
    private readonly watchRepo: WatchRepository,
    private readonly memoryRepo: MemoryRepository,
    private readonly activityRepo: ActivityRepository,
    private readonly skillHealthRepo: SkillHealthRepository,
    private readonly notifRepo: CalendarNotificationRepository,
    private readonly skillRegistry: SkillRegistry,
    private readonly skillSandbox: SkillSandbox,
    private readonly llm: LLMProvider,
    private readonly adapters: Map<Platform, MessagingAdapter>,
    private readonly userRepo: UserRepository,
    private readonly defaultChatId: string,
    private readonly defaultPlatform: Platform,
    config: ReasoningConfig | undefined,
    private readonly logger: Logger,
    private readonly activityLogger?: ActivityLogger,
    private readonly defaultLocation?: string,
    private readonly feedbackRepo?: FeedbackRepository,
    private readonly confirmationQueue?: ConfirmationQueue,
    private readonly nodeId: string = 'single',
    private readonly adapter?: AsyncDbAdapter,
    private readonly insightTracker?: InsightTracker,
    collector?: ReasoningContextCollector,
    private readonly kgService?: KnowledgeGraphService,
    private readonly workflowRepo?: WorkflowRepository,
    bmwTelematicRepo?: import('@alfred/storage').BmwTelematicRepository,
    private readonly noteRepo?: import('@alfred/storage').NoteRepository,
    private readonly reminderRepoRef?: import('@alfred/storage').ReminderRepository,
    private readonly documentRepo?: import('@alfred/storage').DocumentRepository,
    private readonly userTimezone?: string,
    private readonly conversationRepo?: import('@alfred/storage').ConversationRepository,
    private readonly runbookRepo?: import('@alfred/storage').RunbookRepository,
    private readonly projectRepo?: import('@alfred/storage').ProjectRepository,
  ) {
    this.enabled = config?.enabled !== false;
    this.schedule = config?.schedule ?? 'hourly';
    this.tier = config?.tier ?? 'default';
    this.deduplicationHours = config?.deduplicationHours ?? 12;

    const tz = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.collector = collector ?? new ReasoningContextCollector(
      this.skillRegistry, this.skillSandbox, this.userRepo,
      this.calendarProvider, this.todoRepo, this.watchRepo,
      this.memoryRepo, this.activityRepo, this.skillHealthRepo,
      this.feedbackRepo, this.defaultChatId, this.defaultPlatform,
      this.defaultLocation, this.logger, this.workflowRepo,
      bmwTelematicRepo, noteRepo, reminderRepoRef, documentRepo,
      tz, this.conversationRepo, this.runbookRepo, this.projectRepo,
    );

    // Smart delivery timing
    if (this.adapter) {
      this.deliveryScheduler = new DeliveryScheduler(this.adapter, this.logger.child({ component: 'delivery-scheduler' }), tz,
        config?.quietHours ?? [22, 7]);
    }
  }

  start(): void {
    if (!this.enabled) {
      this.logger.info('Reasoning engine disabled');
      return;
    }
    // Tick every 60 seconds, decide inside whether to run. Guard against concurrent runs.
    let tickRunning = false;
    this.tickTimer = setInterval(() => {
      if (tickRunning) return;
      tickRunning = true;
      // v1507 D5 — eigener Takt außerhalb des Job-Registers: Kosten als Hintergrund verbuchen (live 19.10.: „sonstiges“)
      mitKostenZweck('hintergrund:reasoning', () => this.tick())
        .catch(err => this.logger.error({ err }, 'Reasoning tick unhandled error'))
        .finally(() => { tickRunning = false; });
    }, 60_000);
    this.logger.info({ schedule: this.schedule, tier: this.tier, nodeId: this.nodeId, budget: 3500 }, 'Reasoning engine started');
  }

  stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  /**
   * Trigger a focused reasoning pass in response to an event (watch alert, calendar, todo, post-skill).
   * Debounced: max one event-triggered reasoning per 5 minutes.
   */
  /** v1507 D5 — Kostenherkunft „hintergrund:reasoning-ereignis“ (vom Ereignis ausgelöster Pass). */
  triggerOnEvent(eventType: string, eventDescription: string, eventData: Record<string, unknown> = {}): Promise<void> {
    return mitKostenZweck('hintergrund:reasoning-ereignis', () => this.triggerOnEventIntern(eventType, eventDescription, eventData));
  }

  private async triggerOnEventIntern(eventType: string, eventDescription: string, eventData: Record<string, unknown>): Promise<void> {
    if (!this.enabled) return;

    // Local debounce (lightweight pre-check, protects SQLite single-node)
    const now = Date.now();
    if (now - this.lastEventTriggerAt < EVENT_COOLDOWN_MS) {
      this.logger.debug({ eventType }, 'Event-triggered reasoning debounced (local)');
      return;
    }
    this.lastEventTriggerAt = now;

    // HA distributed dedup: deterministic window key ensures both nodes generate the same slot
    if (this.adapter && this.adapter.type === 'postgres') {
      const windowId = Math.floor(now / EVENT_COOLDOWN_MS);
      const slotKey = `reasoning-event:${windowId}:${eventType}`;
      const result = await this.adapter.execute(
        'INSERT INTO reasoning_slots (slot_key, node_id, claimed_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
        [slotKey, this.nodeId, new Date().toISOString()],
      );
      if (result.changes === 0) return;
    }

    try {
      this.beginneBegruendung('ereignis', [`${eventType}: ${eventDescription}`.slice(0, 160)]); // v1196
      // Use collector for full context (holistic reasoning)
      const context = await this.collector.collect();
      await this.enrichWithKnowledgeGraph(context);
      await this.wendeKorrekturenAufKontextAn(context);

      // Scan pass: quick analysis of event in context
      const scanPrompt = `Du bist Alfreds holistisches Denk-Modul. Ein Event ist eingetreten:

EVENT: ${String(eventType).replace(/[=\n\r]/g, ' ').slice(0, 100)}
DETAILS: ${String(eventDescription).replace(/[=\n\r]/g, ' ').slice(0, 300)}
DATEN: ${JSON.stringify(eventData).replace(/[=\n\r]/g, ' ').slice(0, 500)}

KONTEXT (alle verfügbaren Datenquellen + Knowledge Graph):
${this.formatSections(context)}

Aufgabe: Analysiere ob dieses Event im Kontext der VERBINDUNGSKARTE eine Handlungsempfehlung ergibt.
- NUR Verbindungen zwischen IDENTISCHEN Entities (gleiche Person, gleicher Ort)
- NICHT raten oder vermuten. Fahrzeug-Akku ≠ Hausbatterie, RSS ≠ Monitor.
- Berücksichtige Trends, Feedback und bemerkenswerte Attribute
- Prüfe Daten in Memories gegen das aktuelle Datum — vergangene Events sind KEIN Handlungsbedarf
- KEINE_INSIGHTS wenn nur Routine-Status ohne Auffälligkeiten
- Melden wenn: Handlungsbedarf ODER relevante Info die zum User-Kontext passt
- Max 3 Stichpunkte, nur FAKTISCH belegte Zusammenhänge
- Bei RSS: Titel + URL + warum relevant

${this.buildTopicInstructions()}`;

      const scanResponse = await this.llm.complete({
        messages: [{ role: 'user', content: scanPrompt }],
        maxTokens: 512,
        tier: this.tier,
      });

      const scanText = scanResponse.content.trim();
      if (isNoInsights(scanText)) return;

      // Extract topics and enrich
      const { findings, topics } = this.extractTopics(scanText);

      let enrichedContext = new Map<string, string>();
      if (topics.length > 0) {
        enrichedContext = await this.collector.enrichTopics(topics);
      }

      // Detail pass with enriched context
      const detailPrompt = this.buildEventDetailPrompt(context, eventType, eventDescription, findings, enrichedContext);
      const detailResponse = await this.llm.complete({
        messages: [{ role: 'user', content: detailPrompt }],
        maxTokens: MAX_OUTPUT_TOKENS,
        tier: this.tier,
      });

      const text = detailResponse.content.trim();
      if (isNoInsights(text)) return;

      const parsed = this.parseReasoningResponse(text);

      // Send insights (event-triggered are always at least HIGH urgency)
      const newInsights: string[] = [];
      for (const insight of parsed.insights) await this.pruefeHinweis(insight, newInsights); // v1360 — legt Zugelassenes in newInsights ab
      if (newInsights.length > 0 || parsed.actions.length > 0) {
        const urgency = this.resolveUrgency(parsed.actions);
        // Event-triggered insights are at least 'high' urgency
        const effectiveUrgency = urgency === 'low' || urgency === 'normal' ? 'high' : urgency;
        await this.deliverOrDefer(newInsights, parsed.actions, effectiveUrgency);
      }
    } catch (err) {
      this.logger.warn({ err, eventType }, 'Event-triggered reasoning failed');
    }
  }

  // ── Scheduling ──────────────────────────────────────────────

  /**
   * v1175 — Jarvis Schicht 2, Teil 1: Mini-Pass auf einen Zustandswechsel des
   * Weltmodells. EIN LLM-Aufruf mit dem betroffenen Ausschnitt statt Vollkontext
   * (Vollpass: ~5.000 Token Kontext + 2 Aufrufe). Je Quelle+Objekt höchstens
   * alle 6 h, HA-dedupliziert. Die neu auffälligen Objekte setzen für diesen Lauf
   * die generische Direkt-Objekt-Korrektur aus (v1174).
   */
  private readonly miniPassZuletzt = new Map<string, number>();
  /** v1178 — Rundgang: Zeitpunkt des letzten Vollpasses und Zahl der seither übersprungenen Ticks. */
  private letzterVollpassAt = 0;
  private rundgaengeOhneVollpass = 0;
  /** v1183 — Jarvis Schicht 4: deterministische Zähler, Tagesjob schreibt sie als Messwerte. */
  readonly kennzahlen = new Kennzahlen();
  /** v1196 — „Warum?": Begründung je proaktiver Meldung (Pass, Auslöser, Gate, Zustellung). */
  readonly warum = new WarumSpeicher();
  private aktuelleBegruendung?: Pick<PassBegruendung, 'art' | 'ausloeser' | 'gateAusgesetzt'>;
  private beginneBegruendung(art: PassBegruendung['art'], ausloeser: string[]): void {
    this.aktuelleBegruendung = { art, ausloeser, gateAusgesetzt: [] };
  }
  private merkeBegruendung(insights: string[], zustellung: PassBegruendung['zustellung'], dauerMs?: number, grund?: string): void {
    const b = this.aktuelleBegruendung ?? { art: 'vollpass' as const, ausloeser: [], gateAusgesetzt: [] };
    this.warum.merke({ zeit: new Date().toISOString(), art: b.art, ausloeser: [...b.ausloeser], gateAusgesetzt: [...b.gateAusgesetzt], insights: insights.map(insightTitel), zustellung, grund, dauerMs });
  }
  /**
   * v1203 — Gesprächsfaden: proaktive Meldungen werden als Assistant-Zug in der Unterhaltung
   * des Owners abgelegt. Realfall 05.10. 23:45: Owner fragte per Sprachnachricht nach „dem
   * Outlook-Problem" (Alfreds Meldung von 23:31) — das Modell kannte seine eigene Meldung nicht
   * und holte stattdessen eine Rechnung aus dem Postfach.
   */
  private async merkeImGespraech(text: string): Promise<void> {
    if (!this.conversationRepo || !text) return;
    try {
      const conv = await this.conversationRepo.findByPlatformChat(this.defaultPlatform, this.defaultChatId);
      // v1343 — Markierung „Insight" (herkunft): bleibt im Gespräch (Telegram, /verlauf, Kontext für „ja"), die Apps zeigen
      // sie kompakt und verweisen auf die Sammlung „Hinweise"
      if (conv) await this.conversationRepo.addMessage(conv.id, 'assistant', text.slice(0, 4000), undefined, 'insight:reasoning');
    } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1203 Meldung nicht in Unterhaltung abgelegt'); }
  }
  /** v1518 Phase 5 H2 — Push zu sofort zugestellten Hinweisen; Rückgabe `true` = Telegram-Nachricht auslassen. */
  private pushHinweise?: (anzahl: number, dringlichkeit?: string) => Promise<boolean>;
  setPushHinweise(fn: (anzahl: number, dringlichkeit?: string) => Promise<boolean>): void { this.pushHinweise = fn; }
  /** v1198 — Anwesenheit (Home Assistant) als Zustell-Signal an den Scheduler. */
  setAnwesenheitsQuelle(fn: () => import('./delivery-scheduler.js').Anwesenheit | undefined): void { this.deliveryScheduler?.setAnwesenheitsQuelle(fn); }
  /** v1507 D5 — Kostenherkunft „hintergrund:reasoning-ereignis“. */
  triggerMiniPass(ereignis: { quelle: string; beschreibung: string; ausschnitt: string[]; objekte: string[]; cooldownMin?: number }): Promise<void> {
    return mitKostenZweck('hintergrund:reasoning-ereignis', () => this.triggerMiniPassIntern(ereignis));
  }

  private async triggerMiniPassIntern(ereignis: { quelle: string; beschreibung: string; ausschnitt: string[]; objekte: string[]; cooldownMin?: number }): Promise<void> {
    if (!this.enabled) return;
    const key = `${ereignis.quelle}:${[...ereignis.objekte].sort().join('+')}`;
    const now = Date.now();
    // v1177 — Ereignis-spezifischer Cooldown (Rauch 10 min, Anwesenheit 30 min …), Standard 6 h
    const cooldownMs = (ereignis.cooldownMin ?? MINI_PASS_COOLDOWN_MS / 60_000) * 60_000;
    const zuletzt = this.miniPassZuletzt.get(key) ?? 0;
    if (now - zuletzt < cooldownMs) { this.logger.debug({ key }, 'v1175 Mini-Pass im Cooldown'); return; }
    this.miniPassZuletzt.set(key, now);
    if (this.adapter && this.adapter.type === 'postgres') {
      const slotKey = `mini:${key}:${Math.floor(now / cooldownMs)}`.slice(0, 180);
      const r = await this.adapter.execute('INSERT INTO reasoning_slots (slot_key, node_id, claimed_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [slotKey, this.nodeId, new Date().toISOString()]).catch(() => ({ changes: 1 }));
      if (r.changes === 0) return;
    }
    const start = Date.now();
    try {
      const korrekturen = await this.holeUnterdrueckungsKorrekturen();
      this.beginneBegruendung('minipass', [`${ereignis.quelle}: ${ereignis.beschreibung}`]); // v1196
      const sektion = { key: ereignis.quelle, label: ereignis.quelle, content: ereignis.ausschnitt.join('\n') };
      annotiereKontextMitKorrekturen({ sections: [sektion] }, korrekturen);
      for (const o of ereignis.objekte) (this.collector as unknown as { letzteAuffaelligeObjekte?: Set<string> }).letzteAuffaelligeObjekte?.add(o);
      const { baueMiniPassPrompt } = await import('./ereignisse/zustandswechsel.js');
      const prompt = baueMiniPassPrompt({
        beschreibung: ereignis.beschreibung, quelle: ereignis.quelle,
        ausschnitt: sektion.content.split('\n'),
        datum: new Date().toLocaleString('de-AT', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        korrekturen: korrekturen.map(k => k.value.slice(0, 200)),
      });
      const res = await this.llm.complete({ messages: [{ role: 'user', content: prompt }], maxTokens: 400, tier: this.tier });
      this.kennzahlen.zaehle('miniPaesse');
      this.kennzahlen.zaehle('miniPassDauerMs', Date.now() - start); // v1192 — Latenz Ereignis → Reaktion
      const text = res.content.trim();
      if (isNoInsights(text)) { this.logger.info({ quelle: ereignis.quelle, objekte: ereignis.objekte, dauerMs: Date.now() - start }, 'v1175 Mini-Pass: keine Meldung'); return; }
      const parsed = this.parseReasoningResponse(text);
      const neu: string[] = [];
      for (const insight of parsed.insights) await this.pruefeHinweis(insight, neu); // v1360 — legt Zugelassenes in neu ab
      this.logger.info({ quelle: ereignis.quelle, objekte: ereignis.objekte, insights: neu.length, verworfen: parsed.insights.length - neu.length, dauerMs: Date.now() - start }, 'v1175 Mini-Pass gelaufen');
      if (neu.length > 0 || parsed.actions.length > 0) await this.deliverOrDefer(neu, parsed.actions, 'high', Date.now() - start);
    } catch (err) {
      this.logger.warn({ err: (err as Error).message, quelle: ereignis.quelle }, 'v1175 Mini-Pass fehlgeschlagen');
    }
  }

  private shouldRun(): boolean {
    const now = new Date();
    const hour = now.getHours();
    const minute = now.getMinutes();

    switch (this.schedule) {
      case 'morning_noon_evening':
        if (MNE_HOURS.includes(hour) && minute === 0 && this.lastRunHour !== hour) {
          return true;
        }
        return false;

      case 'hourly':
        if (minute === 0 && this.lastRunHour !== hour) return true;
        return false;

      case 'half_hourly': {
        const inWindow = minute <= 1 || (minute >= 30 && minute <= 31);
        const slotId = hour * 100 + (minute < 2 ? 0 : 30);
        const notRun = this.lastRunHour !== slotId;
        if (inWindow) {
          this.logger.debug({ hour, minute, slotId, lastRunHour: this.lastRunHour, notRun }, 'half_hourly shouldRun check');
        }
        if (inWindow && notRun) return true;
        return false;
      }

      default:
        return false;
    }
  }

  private markRun(): void {
    const now = new Date();
    if (this.schedule === 'half_hourly') {
      // Store the SLOT id (rounded to :00 or :30), not the exact minute
      const minute = now.getMinutes();
      this.lastRunHour = now.getHours() * 100 + (minute < 15 ? 0 : 30);
    } else {
      this.lastRunHour = now.getHours();
    }
  }

  // ── Main Tick: Two-Pass Reasoning ───────────────────────────

  private async tick(): Promise<void> {
    if (!this.shouldRun()) return;
    this.markRun();

    // v1158 — verfallene/zugestellte Deferred-Insights einmal täglich löschen
    // (Realfall 28.09.: 178 verfallene Einträge seit April, nie aufgeräumt).
    const heute = new Date().toISOString().slice(0, 10);
    if (this.deliveryScheduler && this.lastDeferredCleanupDay !== heute) {
      this.lastDeferredCleanupDay = heute;
      try {
        const n = await this.deliveryScheduler.cleanup();
        if (n > 0) zustellProtokoll.merke('abgelaufen', n); // v1369
        if (n > 0) this.logger.info({ geloescht: n }, 'v1158 Deferred-Insights aufgeräumt');
      } catch { /* non-critical */ }
    }

    // Resolve owner masterUserId once (cached) for memory lookups in this tick
    if (!this.resolvedOwnerUserId) {
      try {
        const user = await this.userRepo.findOrCreate(this.defaultPlatform, this.defaultChatId);
        this.resolvedOwnerUserId = user.masterUserId ?? user.id ?? this.defaultChatId;
      } catch { this.resolvedOwnerUserId = this.defaultChatId; }
    }

    // Flush deferred insights if user recently active (cross-node safe — checks DB, not RAM)
    if (this.deliveryScheduler) {
      try {
        const deferred = await this.deliveryScheduler.getPendingDeferred(this.defaultChatId);
        if (deferred.length > 0) {
          // Check last user message timestamp from DB (cross-node activity detection)
          const lastMsg = await this.adapter?.queryOne(
            `SELECT MAX(created_at) as latest FROM messages WHERE conversation_id IN (
              SELECT id FROM conversations WHERE user_id = ?
            ) AND role = 'user'`,
            [this.resolvedOwnerUserId],
          ) as { latest: string } | undefined;
          const lastActive = lastMsg?.latest ? new Date(lastMsg.latest).getTime() : 0;
          const recentlyActive = (Date.now() - lastActive) < 30 * 60_000; // Active in last 30min

          if (recentlyActive) {
            const adapter = this.adapters.get(this.defaultPlatform);
            if (adapter) {
              for (const d of deferred) {
                let msg = d.message;
                if (d.created_at) {
                  const ageMin = Math.round((Date.now() - new Date(d.created_at).getTime()) / 60_000);
                  if (ageMin > 30) {
                    const ageStr = ageMin >= 120 ? `${Math.round(ageMin / 60)}h` : `${ageMin} Min`;
                    msg = msg.replace(/^(💡 \*\*Alfred Insights\*\*)/, `$1 _(erstellt vor ${ageStr})_`);
                  }
                }
                // v1364 — gespeichert als Aktionsliste (alt) oder { actions, tastatur }
                let gespeichert: unknown = [];
                try { gespeichert = JSON.parse(d.actions); } catch { /* keine Aktionen */ }
                const gespeicherteAktionen: ProposedAction[] = Array.isArray(gespeichert) ? gespeichert as ProposedAction[] : ((gespeichert as { actions?: ProposedAction[] } | null)?.actions ?? []);
                const gespeicherteTastatur = Array.isArray(gespeichert) ? undefined : (gespeichert as { tastatur?: SendMessageOptions } | null)?.tastatur;
                await adapter.sendMessage(this.defaultChatId, msg, gespeicherteTastatur);
                await this.merkeImGespraech(msg); // v1203
                if (this.insightTracker && d.message) {
                  const lines = d.message.split('\n').filter((l: string) => l.trim().length > 10);
                  const cats = lines.map((l: string) => InsightTracker.categorizeInsight(l));
                  this.insightTracker.trackInsightBatch(cats, lines);
                }
                try {
                  const deferredActions = await this.digestAbtrennen(gespeicherteAktionen); // v1937
                  if (deferredActions.length > 0) {
                    this.aktuelleVorgangIds = await this.legeVorgaengeAn(deferredActions); // v1182 — auch aufgeschobene Aktionen sind Vorgänge
                    await this.verknuepfeAktionen(this.aktuelleVorgangIds); // v2075
                    await this.processActions(deferredActions);
                    this.aktuelleVorgangIds = undefined;
                  }
                } catch { /* no actions */ }
              }
              await this.deliveryScheduler.markDelivered(deferred.map(d => d.id));
              // Mark deferred insight topics as "sent" so the upcoming scheduled pass
              // recognizes them as duplicates and doesn't re-generate the same insights.
              for (const d of deferred) {
                if (d.message) {
                  const lines = d.message.split('\n').filter((l: string) => l.trim().length > 20);
                  for (const line of lines.slice(0, 10)) {
                    try { await this.markSent(line); } catch { /* best effort */ }
                  }
                }
              }
              this.logger.info({ count: deferred.length }, 'Deferred insights flushed (cross-node activity detected)');
            }
          }
        }
      } catch { /* non-critical */ }
    }

    try {
      // Distributed dedup: only one node runs reasoning per slot
      // For half_hourly: include minute bucket (e.g. reasoning:2026-04-01T10:00 vs :30)
      if (this.adapter && this.adapter.type === 'postgres') {
        const now = new Date();
        const minuteBucket = now.getMinutes() < 15 ? '00' : '30';
        const slotKey = `reasoning:${now.toISOString().slice(0, 13)}:${minuteBucket}`;
        const result = await this.adapter.execute(
          'INSERT INTO reasoning_slots (slot_key, node_id, claimed_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
          [slotKey, this.nodeId, new Date().toISOString()],
        );
        if (result.changes === 0) {
          this.logger.debug('Reasoning slot already claimed by another node, skipping');
          return;
        }
      }

      this.logger.info({ nodeId: this.nodeId, schedule: this.schedule }, 'Reasoning pass starting');
      const startMs = Date.now();

      // PHASE 1: Collect context from all available data sources
      const context = await this.collector.collect();
      await this.enrichWithKnowledgeGraph(context);
      await this.wendeKorrekturenAufKontextAn(context);

      // v1178 — Jarvis Schicht 2: der 30-min-Tick ist ein RUNDGANG. Hat sich seit
      // dem letzten Vollpass keine fachliche Quelle geändert (nur Aktivität, Skill-
      // Status, Preise, Wetter …), entfällt der Vollpass (2 LLM-Aufrufe, ~5.000
      // Token) — spätestens alle 2 h läuft er trotzdem. Zustandswechsel und
      // Echtzeit-Ereignisse kommen ohnehin über Mini-Pässe.
      const rundgang = istRundgangOhneAenderung(context.changedSections, this.letzterVollpassAt, Date.now());
      if (rundgang.ueberspringen) {
        this.rundgaengeOhneVollpass++;
        this.kennzahlen.zaehle('rundgaenge');
        this.logger.info({ geaendert: context.changedSections, seitVollpassMin: rundgang.seitVollpassMin, uebersprungen: this.rundgaengeOhneVollpass }, 'v1178 Rundgang: keine fachliche Änderung — Vollpass übersprungen');
        return;
      }
      this.letzterVollpassAt = Date.now();
      this.kennzahlen.zaehle('vollpaesse');
      // v1196 — Auslöser des Vollpasses für „Warum?": geänderte fachliche Sektionen mit erster Abweichung
      {
        const abw = (this.collector as unknown as { letzteAbweichungen?: Map<string, { alt: string; neu: string } | undefined> }).letzteAbweichungen;
        const ausloeser = rundgang.fachlich.map(k => { const a = abw?.get(k); return a ? `${k}: „${a.alt}" → „${a.neu}"` : k; });
        this.beginneBegruendung('vollpass', ausloeser.length ? ausloeser : [this.letzterVollpassAt === 0 || rundgang.seitVollpassMin === Infinity ? 'erster Lauf nach Start' : `Vollpass nach ${rundgang.seitVollpassMin} min ohne fachliche Änderung (spätestens alle 2 h)`]);
      }
      this.logger.info({ fachlichGeaendert: rundgang.fachlich, seitVollpassMin: rundgang.seitVollpassMin, rundgaengeUebersprungen: this.rundgaengeOhneVollpass }, 'v1178 Vollpass läuft');
      this.rundgaengeOhneVollpass = 0;

      // PHASE 2: Scan-Pass — quick check for concerns/opportunities
      const scanPrompt = this.buildScanPrompt(context);
      const scanResponse = await this.llm.complete({
        messages: [{ role: 'user', content: scanPrompt }],
        maxTokens: 512,
        tier: this.tier,
      });

      const scanText = scanResponse.content.trim();
      const scanDurationMs = Date.now() - startMs;
      this.logger.debug({ response: scanText.slice(0, 500), durationMs: scanDurationMs }, 'Reasoning scan response');

      const scanResult = parseScanResponse(scanText);

      // v930 — Score-Kriterium 4 (Themen-Relevanz): Items zu aktiven
      // Interessen-Themen eine Stufe anheben (max high) + warum ergänzen.
      if (this.interestsRepo && scanResult.items.length > 0) {
        try {
          const userId = await this.resolveUserId();
          const topics = await this.interestsRepo.listTopics(userId, 'active');
          if (topics.length > 0) {
            const { boostByTopicRelevance } = await import('./topic-relevance.js');
            scanResult.items = boostByTopicRelevance(scanResult.items, topics);
          }
        } catch { /* non-critical — Score bleibt wie vom LLM */ }
      }

      if (!scanResult.hasInsights || scanResult.items.length === 0) {
        this.logger.info({ durationMs: scanDurationMs }, 'Reasoning pass: no insights (scan)');
        this.activityLogger?.logScheduledExec({
          actionId: 'reasoning-engine', actionName: 'Reasoning Engine',
          platform: this.defaultPlatform, chatId: this.defaultChatId,
          userId: this.resolvedOwnerUserId ?? this.defaultChatId, outcome: 'success', durationMs: scanDurationMs,
        });
        return;
      }

      // Urgency-Gate: only proceed with urgent/high items for immediate delivery
      const urgentItems = scanResult.items.filter(i => i.urgency === 'urgent' || i.urgency === 'high');
      const normalItems = scanResult.items.filter(i => i.urgency === 'normal');

      // v927 — low-Items wurden vorher KOMPLETT VERWORFEN. Mit Router werden sie
      // still als Wissen abgelegt (Insights-UI + silent_digest) — nichts geht verloren.
      const lowItems = scanResult.items.filter(i => i.urgency === 'low');
      if (this.notificationRouter && lowItems.length > 0) {
        for (const item of lowItems) {
          if (await this.wasRecentlySent(item.summary)) continue;
          await this.notificationRouter.store({
            source: 'reasoning', urgency: 'low',
            title: item.summary.split('\n')[0].slice(0, 120),
            body: item.summary,
            reasons: item.warum ? [item.warum] : undefined,
            chatId: this.defaultChatId, platform: this.defaultPlatform,
          });
          await this.markSent(item.summary);
        }
      }

      if (urgentItems.length === 0 && normalItems.length === 0) {
        this.logger.info({ durationMs: scanDurationMs, lowStored: lowItems.length }, 'Reasoning pass: only low-urgency items (stored silently)');
        return;
      }

      // Build findings string from scan items for the detail pass
      const findings = urgentItems.length > 0
        ? urgentItems.map(i => `- [${i.urgency.toUpperCase()}] ${i.summary}`).join('\n')
        : normalItems.map(i => `- ${i.summary}`).join('\n');

      // PHASE 2b: Extract topics for enrichment
      const { findings: extractedFindings, topics } = this.extractTopics(findings);

      let enrichedContext = new Map<string, string>();
      if (topics.length > 0) {
        this.logger.info({ topics: topics.map(t => t.topic) }, 'Reasoning: enriching topics');
        enrichedContext = await this.collector.enrichTopics(topics);
      }

      // PHASE 3: Detail-Pass — only for urgent/high items (normal items are logged but not sent immediately)
      const detailFindings = urgentItems.length > 0 ? findings : extractedFindings;
      const detailPrompt = this.buildDetailPrompt(context, detailFindings, enrichedContext);
      const detailResponse = await this.llm.complete({
        messages: [{ role: 'user', content: detailPrompt }],
        maxTokens: MAX_OUTPUT_TOKENS,
        tier: this.tier,
      });

      const text = detailResponse.content.trim();
      const durationMs = Date.now() - startMs;
      this.logger.debug({ response: text.slice(0, 500), durationMs }, 'Reasoning detail response');

      // Check if detail response is empty/no-insights
      const upperText = text.toUpperCase();
      if (!text || text.length < 20 || upperText.includes('KEINE_INSIGHTS') || upperText.includes('KEINE NEUEN INSIGHTS')) {
        this.logger.info({ durationMs }, 'Reasoning pass: no insights (detail)');
        return;
      }

      // PHASE 4: Parse, dedup, send
      const parsed = this.parseReasoningResponse(text);
      const newInsights: string[] = [];
      for (const insight of parsed.insights) {
        // v1157 — erst feinkörnig (nur getroffene Bullets entfernen), dann Ganzsegment-Gate; v1360 — Wiederholung je Punkt, Fakten-Gegenprobe
        const fein = await this.pruefeHinweis(insight, newInsights);
        if (!fein) continue;
        // Resolved-correction backup-gate: log if an insight slips through that could be
        // construed as overlapping with a `_resolved` correction. Default = pass (we trust
        // the LLM to follow the prompt rule about new vs. old refs). Programmatic check
        // here is for visibility/audit, not blocking.
        await this.auditResolvedCorrectionOverlap(fein).catch(() => { /* non-critical */ });
      }

      if (newInsights.length === 0 && parsed.actions.length === 0) {
        this.logger.info({ durationMs, total: parsed.insights.length }, 'Reasoning pass: all deduplicated');
        return;
      }

      // Determine urgency — use scan urgency as baseline, override with action urgency if higher
      const actionUrgency = this.resolveUrgency(parsed.actions);
      const scanUrgency = urgentItems.length > 0 ? (urgentItems.some(i => i.urgency === 'urgent') ? 'urgent' : 'high') : 'normal';
      const urgencyOrder: Record<string, number> = { urgent: 3, high: 2, normal: 1, low: 0 };
      const urgency = urgencyOrder[actionUrgency] >= urgencyOrder[scanUrgency] ? actionUrgency : scanUrgency;

      // If only normal urgency and no urgent items, log but don't send (daily digest concept)
      if (urgency === 'normal' && urgentItems.length === 0) {
        this.logger.info({ durationMs, insights: newInsights.length, urgency }, 'Reasoning pass: normal urgency — deferred (not sent)');
        // Mark as sent to prevent re-detection
        for (const insight of newInsights) await this.markSent(insight);
        return;
      }

      // Smart delivery: check if user is active, defer if not
      await this.deliverOrDefer(newInsights, parsed.actions, urgency, durationMs);

      this.activityLogger?.logScheduledExec({
        actionId: 'reasoning-engine', actionName: 'Reasoning Engine',
        platform: this.defaultPlatform, chatId: this.defaultChatId,
        userId: this.resolvedOwnerUserId ?? this.defaultChatId, outcome: 'success', durationMs,
      });
    } catch (err) {
      this.logger.error({ err }, 'Reasoning pass failed');
      this.activityLogger?.logScheduledExec({
        actionId: 'reasoning-engine', actionName: 'Reasoning Engine',
        platform: this.defaultPlatform, chatId: this.defaultChatId,
        userId: this.resolvedOwnerUserId ?? this.defaultChatId, outcome: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Build dynamic device types section from collected context sections. */
  private buildDeviceTypesSection(ctx: CollectedContext): string {
    // Check which skill-based sections have data (not error)
    const lines: string[] = [];
    for (const section of ctx.sections) {
      if (section.content.startsWith('(') && section.content.includes('fehlgeschlagen')) continue;
      switch (section.key) {
        case 'bmw': lines.push(`- Fahrzeug: ${section.content.slice(0, 80).split('\n')[0]}`); break;
        case 'crypto': lines.push('- Crypto-Portfolio: Finanzdaten'); break;
      }
    }
    // Device context from KG (injected as VERBINDUNGSKARTE section)
    const kgSection = ctx.sections.find(s => s.key === 'knowledge_graph');
    if (kgSection) {
      // KG already contains device entities — no need to duplicate
      return lines.length > 0 ? '\n' + lines.join('\n') : '';
    }
    return lines.length > 0 ? '\n' + lines.join('\n') : '';
  }

  // ── Knowledge Graph ──────────────────────────────────────────

  /**
   * Ingest entities/relations from sections into the persistent KG,
   * then add the connection map as a Priority-1 section.
   */
  private resolvedUserId?: string;

  private async resolveUserId(): Promise<string> {
    if (this.resolvedUserId) return this.resolvedUserId;
    try {
      const user = await this.userRepo.findOrCreate(this.defaultPlatform, this.defaultChatId);
      this.resolvedUserId = user.masterUserId ?? user.id;
    } catch {
      this.resolvedUserId = this.defaultChatId;
    }
    return this.resolvedUserId;
  }

  private async enrichWithKnowledgeGraph(ctx: CollectedContext): Promise<void> {
    if (!this.kgService) {
      this.logger.debug('KG: kgService is undefined, skipping');
      return;
    }
    try {
      const userId = await this.resolveUserId();
      this.logger.info({ userId, sections: ctx.sections.length }, 'KG: starting ingest');
      await this.kgService.ingest(userId, ctx.sections);
      const connectionMap = await this.kgService.buildConnectionMap(userId);
      if (connectionMap) {
        ctx.sections.push({
          key: 'knowledge_graph',
          label: 'VERBINDUNGSKARTE',
          content: connectionMap,
          priority: 1,
          tokenEstimate: Math.ceil(connectionMap.length / 4),
          changed: true,
        });
      }
      this.kgService.markPersonalContextDirty();
      this.logger.info({ connectionMap: connectionMap?.slice(0, 200) ?? 'empty' }, 'KG: ingest + connectionMap done');
    } catch (err) {
      this.logger.error({ err }, 'KG: enrichment FAILED');
    }
  }

  // ── Topic Extraction ─────────────────────────────────────────

  /**
   * Extract structured topics from scan response for enrichment.
   * Graceful fallback: if no ---TOPICS--- marker, returns empty topics array.
   */
  private extractTopics(scanText: string): { findings: string; topics: ScanTopic[] } {
    const idx = scanText.indexOf(TOPICS_MARKER);
    if (idx === -1) return { findings: scanText, topics: [] };

    const findings = scanText.slice(0, idx).trim();
    const jsonText = scanText.slice(idx + TOPICS_MARKER.length).trim();

    try {
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed)) return { findings, topics: [] };
      const topics = parsed.filter((t: unknown) =>
        t && typeof t === 'object' && typeof (t as Record<string, unknown>).topic === 'string',
      ) as ScanTopic[];
      return { findings, topics: topics.slice(0, 5) };
    } catch {
      this.logger.debug('Reasoning: failed to parse topics JSON, continuing without enrichment');
      return { findings, topics: [] };
    }
  }

  // ── Prompt Building ─────────────────────────────────────────

  private formatSections(ctx: CollectedContext): string {
    const header = `=== Aktuelles Datum & Uhrzeit ===\n${ctx.dateTime}`;

    // Extract correction memories and place them as a HARD BLOCK before all other sections.
    // This ensures the LLM cannot ignore corrections buried in the memories section.
    // Filter expired corrections (relevant_until past) — they remain in DB for history
    // but should not block today's reasoning.
    const memSection = ctx.sections.find(s => s.key === 'memories');
    const corrections: string[] = [];
    if (memSection) {
      for (const line of memSection.content.split('\n')) {
        if (!/\[correction\]/i.test(line)) continue;
        // Skip lines marked "abgelaufen seit ..." — these are temporal corrections
        // whose validity window has passed.
        if (/abgelaufen seit/i.test(line)) continue;
        corrections.push(line.replace(/^-\s*\[correction\]\s*/, '').trim());
      }
    }
    if (corrections.length > 0) {
      this.logger.info({ count: corrections.length, first: corrections[0]?.slice(0, 80) }, 'Reasoning: corrections extracted for prompt block');
    } else if (memSection) {
      const hasCorrection = memSection.content.includes('[correction]');
      this.logger.info({ hasCorrection, memoryLines: memSection.content.split('\n').length, preview: memSection.content.slice(0, 200) },
        'Reasoning: no corrections found in memories section');
    }
    const correctionBlock = corrections.length > 0
      ? `\n\n=== KORREKTUREN (ABSOLUTER VORRANG — MÜSSEN BEACHTET WERDEN) ===
Diese Korrekturen stammen direkt vom User. Sie überschreiben JEDE eigene Annahme oder Berechnung.

ZEITLICHE GÜLTIGKEIT:
- "(erfasst YYYY-MM-DD)" zeigt wann die Korrektur gespeichert wurde. Relative Zeitangaben ("morgen", "Montag") beziehen sich auf DIESES Datum, nicht auf heute.
- "(gültig bis YYYY-MM-DD)" definiert den Gültigkeitszeitraum. Nach diesem Datum gilt die Korrektur NICHT mehr.
- Korrekturen mit Suffix "_resolved" und "(betrifft: <refs>)" gelten NUR fuer die genannten Vorgaenge.

VORGANGS-GÜLTIGKEIT BEI _resolved KORREKTUREN:
Wenn eine Korrektur "betrifft: invoice:INV-X, date:Y, email:Z" anzeigt, blockt sie NUR diese spezifischen Vorgaenge. Wenn du einen NEUEN Vorgang siehst (neue Rechnungsnummer, neueres Datum, neue Email-ID), ist dieser ein EIGENER Vorgang — die Korrektur blockt ihn NICHT, du musst ihn als Insight melden.

Beispiel:
- Korrektur: "Anthropic ist bezahlt (erfasst 2026-04-05; betrifft: invoice:INV-2026-04-001)"
- NEUE Email: "Invoice INV-2026-05-001 due"
- → INV-2026-05-001 ist NICHT in "betrifft" → Insight erstellen, Korrektur greift nicht.

${corrections.map(c => `❌ ${c}`).join('\n')}`
      : '';

    const sections = ctx.sections.map(s => `=== ${s.label} ===\n${s.content}`).join('\n\n');
    return `${header}${correctionBlock}\n\n${sections}`;
  }

  private formatEnrichedContext(enriched: Map<string, string>): string {
    if (enriched.size === 0) return '';
    const parts = [...enriched.entries()].map(([topic, data]) => `--- ${topic} ---\n${data}`);
    return `\n=== VERTIEFTE DATEN (gezielt nachgeladen) ===\n${parts.join('\n\n')}\n\nHINWEIS: Nutze diese Daten für KONKRETE, quantitative Empfehlungen.`;
  }

  private buildTopicInstructions(): string {
    return `Falls du Auffälligkeiten findest, hänge nach deiner Analyse ein strukturiertes JSON an:
${TOPICS_MARKER}
[{"topic": "vehicle_battery", "reason": "Fahrzeug-Akku niedrig, Termin morgen"},
 {"topic": "routing", "params": {"from": "home", "to": "Linz"}, "reason": "Distanz prüfen"}]

Verfügbare Topics für Detaildaten:
- vehicle_battery — Fahrzeug Detailstatus (Akku, Reichweite, Ladezeit)
- routing — Route berechnen (params: from/to aus dem Kontext)
- weather_forecast — Mehrtages-Wetter für bestimmten Ort (params: location)
- email_detail — E-Mail Inbox Details
- calendar_detail — Kalender-Event Details (Teilnehmer, Beschreibung)
- smarthome_detail — Smart Home Geräte-Status
- crypto_detail — Crypto/Bitpanda Portfolio
- energy_forecast — Energiepreis-Prognose
- trend_analysis — Detaillierte Trend- und Anomalie-Daten (4-Wochen-Vergleich)

Wenn KEINE Topics nötig: lass den ${TOPICS_MARKER} Block weg.`;
  }

  private buildScanPrompt(ctx: CollectedContext): string {
    const changedInfo = ctx.changedSections.length > 0
      ? ctx.changedSections.map(k => ctx.sections.find(s => s.key === k)?.label).filter(Boolean).join(', ')
      : 'Keine Änderungen';

    return `Du bist Alfreds holistisches Denk-Modul. Du analysierst 20+ Datenquellen, einen persistenten Knowledge Graph (VERBINDUNGSKARTE), Trend-Daten und User-Feedback.

DATENQUELLEN-TYPEN (WICHTIG — nicht verwechseln!):
- Kalender: TERMINE mit Ort, Zeit, Teilnehmern
- Todos: AUFGABEN mit Fälligkeitsdatum und Priorität
- Watches: SKILL-BASIERTE MONITORE — jeder Watch nutzt einen bestimmten Skill. Watches sind NICHT RSS-Feeds.
- RSS Feeds: NACHRICHTENARTIKEL aus externen Quellen. Prüfe ob Artikel-Titel/Inhalt für den User RELEVANT sind (Bezug zu Kalender-Themen, KG-Entities, Interessen, Projekten). NUR relevante Artikel als Insight melden. Irrelevante Artikel IGNORIEREN — NICHT "keine Relevanz gefunden" melden.
- E-Mail: NACHRICHTEN von Personen. Antworten auf Anfragen sind KEIN Spam.
- Smart Home: HAUS-Geräte (Licht, Heizung, Hausbatterie/PV, Wallbox)
- Energiepreise: STROMMARKT-Daten (ct/kWh)
- Wetter: WETTERDATEN
- Infra/Monitor: SERVER-Status
${this.buildDeviceTypesSection(ctx)}

QUALITÄTSREGELN:
- Alle Datenquellen DÜRFEN miteinander kombiniert werden — keine verbotenen Kombinationen
- ABER: Verwechsle nicht verschiedene Geräte! Fahrzeug-Akku ≠ Hausbatterie. RSS-Feed ≠ Watch-Monitor. E-Mail-Antworten ≠ Spam.
  Achte auf die VERBINDUNGSKARTE und "Konfigurierte Geräte" Section — dort steht welches Gerät was ist.
- Verbinde nur wenn GLEICHE reale Entität oder SINNVOLLER kausaler Zusammenhang
- KEINE Vermutungen oder Spekulationen — nur was aus den Daten hervorgeht
- KEIN Werten von Nutzerverhalten

ZEITLICHE EINORDNUNG (WICHTIG):
Das aktuelle Datum steht oben im Kontext. Prüfe bei JEDER Information mit Datum:
- Liegt das Datum in der VERGANGENHEIT? → Das ist WISSEN (der User kann danach fragen), aber KEIN aktueller Handlungsbedarf. NICHT als Insight melden.
- Geburtstage mit vergangenem Datum → nächstes Jahr relevant, NICHT "morgen Geburtstag" melden wenn der Tag schon vorbei ist.
- Vergangene Termine, Events, Deadlines → IGNORIEREN für Insights. Sie sind Erinnerungen, keine offenen Aufgaben.
- Nur ZUKÜNFTIGE Events oder aktuell offene Aufgaben sind Insight-relevant.

VERBINDUNGSKARTE:
Die Section "VERBINDUNGSKARTE" zeigt STRUKTURIERT welche Entities in MEHREREN Datenquellen vorkommen. Nutze sie als primären Ausgangspunkt.

WONACH DU SUCHST:
1. Cross-Domain-Verbindungen (gleiche Person/Ort/Sache in verschiedenen Quellen → warum relevant?)
2. Konflikte (echte Ressourcen-Engpässe, Zeitüberschneidungen)
3. Gelegenheiten (gleicher Ort für verschiedene Zwecke, günstiger Zeitpunkt)
4. Trends & Anomalien (wenn vorhanden: echte Veränderungen)
5. Handlungsbedarf (überfällige Todos, Fehler die behoben werden müssen, Skill-Probleme)

GEÄNDERT SEIT LETZTEM LAUF:
${changedInfo}

${this.formatSections(ctx)}

Antworte NUR als JSON:
{
  "hasInsights": false
}

ODER wenn Auffälligkeiten:
{
  "hasInsights": true,
  "items": [
    {"summary": "BMW SoC 3%, Termin in 2h", "urgency": "urgent", "warum": "Deadline < 2h und Mobilität betroffen"},
    {"summary": "Relevanter RSS-Artikel zu KI", "urgency": "normal", "warum": "wissenswert, kein Zeitdruck"}
  ]
}

Das Feld "warum" (1 kurzer Satz) begründet die Einstufung — es wird dem User als Transparenz angezeigt.

Urgency-Stufen:
- "urgent": Sofort handeln (Ausfall, Sicherheit, < 24h Deadline, kritischer Fehler)
- "high": Zeitnah relevant (< 48h, wichtige Änderung)
- "normal": Wissenswert (RSS, Trends, Optimierung) — wird gesammelt, nicht sofort gemeldet
- "low": Routine-Status — wird NICHT gemeldet

KEIN Freitext, KEIN Markdown, NUR JSON.`;
  }

  private buildDetailPrompt(ctx: CollectedContext, scanFindings: string, enrichedContext?: Map<string, string>): string {
    const enrichedSection = enrichedContext && enrichedContext.size > 0
      ? this.formatEnrichedContext(enrichedContext)
      : '';

    return `Du bist Alfreds holistisches Denk-Modul. In der Vorab-Analyse wurden folgende Auffälligkeiten erkannt:

${scanFindings}

Formuliere daraus Insights. Es gibt ZWEI Insight-Typen:

1. **Handlungsbedarf** — Fehler, Konflikte, Probleme, überfällige Aufgaben → "Tu X jetzt"
2. **Relevante Information** — RSS-Artikel, Preisänderungen, Nachrichten die zu User-Profil passen (Portfolio, Geräte, Interessen, Projekte, Personen) → "Das solltest du wissen: [Titel + URL]"

KEIN Insight:
- Routine-Status ohne Auffälligkeiten ("alles läuft", "Backup ok", "Batterie stabil")
- Generische Tipps, Bewertungen des Nutzerverhaltens
- VERGANGENE Events/Termine aus Memories — Geburtstage die schon vorbei sind, Termine die vergangen sind, erledigte Aufgaben. Memories sind WISSEN über die Vergangenheit, kein aktueller Handlungsbedarf.

Bei RSS-Artikeln: Titel + URL + warum relevant (1 Satz).
Max 5, aber Qualität vor Quantität. Lieber 2 gute als 5 mittelmäßige.

AUSGELASSEN (nur für Alfreds Protokoll, der User sieht das NIE):
- Insights enthalten NUR Inhalt für den User. KEINE Sätze über deine Arbeitsweise, die Regeln oder die Vorab-Analyse.
- Warum du etwas NICHT meldest (Korrektur, kein Bezug, keine Treffer, schon bekannt) und Probleme mit den Daten: NACH den Insights in einen Block, der mit "${AUSGELASSEN_MARKER}" beginnt, eine Zeile je Punkt.
- Gibt es nichts zu melden: keine Insights schreiben, höchstens den ${AUSGELASSEN_MARKER}-Block.

REGELN:
- Nutze die VERBINDUNGSKARTE als Basis — dort sind Cross-Domain-Entities strukturiert
- Nutze VERTIEFTE DATEN (falls vorhanden) für konkrete Zahlen
- Berücksichtige TRENDS & ANOMALIEN (falls vorhanden)
- Berücksichtige USER-FEEDBACK (falls vorhanden)
- WICHTIG: Memories mit [correction] oder source=manual sind USER-KORREKTUREN. Diese haben ABSOLUTEN Vorrang vor eigenen Beobachtungen! Wenn ein Memory sagt "X ist kein Fehler" oder "X ist normales Verhalten", dann erstelle KEINEN Insight der X als Problem meldet. Interpretiere Beobachtungen IMMER im Kontext der erlernten Regeln.
- KEINE generischen Tipps, KEINE Bewertung des Nutzerverhaltens
- Jeder Insight: 1-2 Sätze, konkret und actionable, auf Deutsch
- Priorisiert nach Dringlichkeit
- FAKTEN-REGEL: Nenne KEINE Zahlen, Entfernungen, Preise, Zeitangaben oder Statistiken die nicht WÖRTLICH in den bereitgestellten Daten stehen. Wenn du keine exakte Zahl aus den Daten hast, sage "nicht verfügbar" oder lass die Angabe weg. NIEMALS Entfernungen zwischen Orten schätzen — nur nennen wenn aus Routing-Daten vorhanden.
- ZEIT-REGEL FÜR MEMORIES: Memories können relative Zeitangaben enthalten ("morgen", "nächste Woche", "gestern"). Diese beziehen sich auf den ERSTELLUNGSZEITPUNKT des Memorys, NICHT auf heute. Prüfe das Memory-Datum gegen das aktuelle Datum bevor du "morgen" oder "heute" in einem Insight verwendest.
- ABSOLUTE-DATEN-REGEL FÜR INSIGHTS (PFLICHT): Wenn DU einen Insight schreibst:
  1. NIEMALS Datums-Wörter selbst BERECHNEN ("morgen" = heute+1, "Montag" = nächster Wochentag, etc.). Du machst dabei systematisch Fehler.
  2. KOPIERE das Datum WÖRTLICH aus der QUELLE — das nächste Kalender-Event, das passende Memory, oder die explizite Korrektur zum Thema.
  3. Format im Insight: "Wochentag DD.MM. HH:MM" (z.B. "Mo 04.05. 07:00") — direkt aus der Quelle übernommen.
  4. NIEMALS "morgen", "heute", "übermorgen", "in X Tagen", oder allein stehende Wochentage ohne Datum verwenden — Insights werden tagelang gespeichert und sind ohne Tagesbezug zu lesen.
  5. Wenn KEIN konkretes Datum in der Quelle steht: KEINE Datums-Aussage. Lieber "siehe Memory bmw_pickup_appointment" als ein erfundenes "morgen".
  6. PRÜFUNG vor jedem Insight mit Datum: Steht GENAU dieses Datum so in der "Kalender (nächste 48h)" Section ODER in einem Memory der "User-Erinnerungen" Section? Wenn nicht: Datum WEGLASSEN.

QUALITÄTSREGELN:
- Alle Domains DÜRFEN kombiniert werden — aber verwechsle nicht verschiedene Dinge!
  BMW-Akku (Auto) ≠ Hausbatterie (PV/Speicher). RSS-Feed (News) ≠ Watch (Skill-Monitor). E-Mail-Antworten ≠ Spam.
- Verbinde Entities wenn es die GLEICHE reale Sache ist oder ein SINNVOLLER Zusammenhang besteht
- KEINE Vermutungen, KEINE Bewertung des Nutzerverhaltens

BEISPIELE guter Insights:
- "Müller hat E-Mail geschickt, Meeting steht an, Geschenk noch nicht besorgt — heute erledigen!"
- "RTX 5090 in Wien verfügbar + Zahnarzt-Termin Wien Mittwoch → Abholung nach Termin"
- "Fahrzeug 15% Akku (45km), Termin in 150km Entfernung → laden nötig, Strom gerade günstig"
- "BMW-API seit 24h offline → Token erneuern"

BEISPIELE SCHLECHTER Insights (NICHT generieren!):
- "RSS-Feed für Strompreise einrichten" ← RSS ist kein Monitor, dafür gibt es Watches mit energy_price Skill
- "Hausbatterie und BMW gleichzeitig laden" ← Zwei verschiedene Systeme, nicht vermischen
- "3 gleiche Willhaben-Nachrichten = Spam" ← Können normale Antworten auf eine Anfrage sein
- "Du liest zu viele News" ← Bevormundend, kein Insight

AKTUELLE DATEN:
${this.formatSections(ctx)}
${enrichedSection}
${this.confirmationQueue ? `
=== AKTIONEN ===
Du kannst Aktionen vorschlagen. Max 5. Nur wenn JETZT sinnvoll.
Alle nutzen type: "execute_skill". Format: nach Text-Insights, trenne mit "${ACTION_MARKER}", dann JSON-Array.

v693 — ACTION-DESIGN-REGELN (WICHTIG):
- GIB NIEMALS AUF wenn ein Tool/Skill nicht direkt zu deinem Wunsch passt. Probiere 2-3 Wege bevor du den Vorschlag verwirfst:
  1. Existiert eine Watch (action_field + condition)? Watch ist DAS Tool für „X überwachen, alarmiere wenn Y".
  2. Existiert ein scheduled_task? Das ist DAS Tool für „täglich/wöchentlich Y prüfen und Ergebnis loggen".
  3. Kombiniere mehrere Skills via workflow.
- BEVOR du eine action im skill_params eintippst: schau in der unten gelisteten Skill-Description nach den EXAKTEN Action-Namen. NIEMALS Action-Namen erfinden oder Patterns von anderen APIs übertragen (z.B. NICHT "get_X" wenn der Skill "list_X" hat).
- Wenn unsicher welcher Skill-Aufruf richtig ist: lieber konservative Aktion (memory speichern, todo anlegen) als gar nichts.

PATTERN-COOKBOOK (vermeidet typische Halluzinationen):
- "Täglich X-Anzahl beobachten" → watch.create mit skill_name=X, skill_params={action: 'list_X'}, condition_field='length' oder 'count', condition_operator='increased'/'gt', interval_minutes=1440
- "Wenn X passiert: Y ausführen" → watch.create mit action_skill_name=Y, action_on_trigger='alert_and_action'
- "Wert regelmäßig irgendwo hinschreiben" → scheduled_task.create mit Cron + Prompt der den Wert liest und in eine memory speichert
- "Schritt-Folge automatisieren" → workflow.create mit steps[]
- "Erinnern an Datum" → reminder.set mit triggerAt
- UniFi-Skill action für IPS-Alerts: list_alerts (NICHT get_alerts). Andere UniFi-Actions: list_devices, list_clients, list_events, archive_alerts.
- Todo anlegen: action "add" (NICHT create/update). Erledigt markieren: "complete" (NICHT mark_done/done). Todo-Actions: add, list, complete, uncomplete, delete, lists, clear.
- Memory speichern: action "save" (NICHT create/store). Abrufen: "recall" oder "search" (NICHT get). Memory-Actions: save, recall, search, list, delete.
- Bugs in ALFRED SELBST (Email-Skill, Reasoning, eigene Installation): project_agent.start mit dem Installations-cwd — der Self-Healing-Redirect arbeitet automatisch im Repo-Checkout und erstellt MR/PR zur Review. NIEMALS shell/code_agent auf /usr/lib/node_modules/@madh-io/alfred-ai oder bundle/index.js — Live-Patches sind flüchtig und unreviewt.

AKTIONSTYPEN:
1. Skill direkt ausführen: {"type":"execute_skill","description":"...","skillName":"homeassistant","skillParams":{"action":"turn_on","entity_id":"switch.wallbox"}}
2. Workflow erstellen: {"type":"execute_skill","description":"...","skillName":"workflow","skillParams":{"action":"create","name":"...","steps":[...]}}
3. Watch erstellen: {"type":"execute_skill","description":"...","skillName":"watch","skillParams":{"action":"create","name":"...","skill_name":"...","skill_params":{...},"condition_field":"...","condition_operator":"lt","condition_value":20,"interval_minutes":30}}
4. Komplexe Aufgabe delegieren: {"type":"execute_skill","description":"...","skillName":"delegate","skillParams":{"task":"...","max_iterations":10}}
5. Erinnerung erstellen: {"type":"execute_skill","description":"...","skillName":"reminder","skillParams":{"action":"set","message":"...","triggerAt":"2026-04-03T09:00"}}
5b. Erinnerung löschen: {"type":"execute_skill","description":"...","skillName":"reminder","skillParams":{"action":"cancel","reminderId":"<id-aus-liste>"}}
    WICHTIG: reminderId MUSS eine reale 8-stellige Hex-ID aus der oben gelisteten Erinnerungen-Section sein. NIEMALS erfinden, nicht aus dem Beispiel-Platzhalter ableiten — wenn keine passende ID in der Liste steht: NICHT enqueuen!
    WICHTIG: id MUSS die exakte 8-stellige Hex-ID aus der Erinnerungen-Liste sein. NIEMALS erfinden!

${this.skillRegistry.has('cmdb') ? `6. CMDB Discovery: {"type":"execute_skill","description":"...","skillName":"cmdb","skillParams":{"action":"discover"}}` : ''}
${this.skillRegistry.has('itsm') ? `7. ITSM Incident erstellen: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"create_incident","title":"...","severity":"high","symptoms":"..."}}
7b. ITSM Incident aktualisieren: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"update_incident","incident_id":"<id-aus-liste>","root_cause":"...","severity":"high"}}
7c. ITSM Investigation Notes: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"update_incident","incident_id":"<id-aus-liste>","investigation_notes":"SSH-Verbindung zum Server getestet, Port 22 offen, CPU bei 98%","status":"investigating"}}
    WICHTIG: incident_id MUSS eine reale 8-stellige Hex-ID aus der oben gelisteten Aktive-Incidents-Section sein. NIEMALS erfinden, nicht aus dem Beispiel-Platzhalter ableiten — wenn KEINE passende Incident-ID in der Liste steht: KEIN update_incident enqueuen, stattdessen create_incident verwenden!
8. ITSM Change Request: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"create_change_request","title":"...","type":"normal","risk_level":"medium"}}` : ''}

9. PLAN ERSTELLEN (für Szenarien die MEHRERE zusammenhängende Schritte erfordern):
{"type":"execute_plan","description":"...","goal":"Reise nach Weinburg vorbereiten","steps":[
  {"description":"Route berechnen","skillName":"routing","skillParams":{"action":"route","from":"Altlengbach","to":"Weinburg"},"riskLevel":"auto","onFailure":"skip"},
  {"description":"BMW SoC prüfen","skillName":"bmw","skillParams":{"action":"status"},"riskLevel":"auto","onFailure":"skip"},
  {"description":"Ladefenster vorschlagen","skillName":"homeassistant","skillParams":{"action":"set_state","entity_id":"input_boolean.ladefenster","state":"on"},"riskLevel":"checkpoint","onFailure":"skip"},
  {"description":"Reminder Abfahrt","skillName":"reminder","skillParams":{"action":"set","message":"Abfahrt Weinburg","triggerAt":"2026-04-17T07:30"},"riskLevel":"proactive","onFailure":"skip"}
]}
PLAN-REGELN:
- Nutze Pläne NUR wenn ≥3 zusammenhängende Schritte nötig sind (Route+Laden+Wetter+Reminder etc.)
- Max 10 Schritte. Der User gibt den ganzen Plan frei; "checkpoint" = Alfred fragt vor diesem Schritt noch einmal nach
- Schritte können Ergebnisse vorheriger Schritte referenzieren: {{step_0.distance_km}}
- condition (optional) nur als Vergleich: "step_1.soc < 70", mehrere mit && verbinden
- Keine Löschungen, Käufe oder Zahlungen in Plänen
- Prüfe "Aktive Pläne" Section VOR Planerstellung → keine Duplikate

WICHTIGE REGELN FÜR AKTIONSWAHL:
- Alfred kann NUR Skills ausführen die er hat. Wenn der User SELBST handeln muss (Browser öffnen, Zahlungsmethode ändern, Login auf Website) → IMMER Erinnerung (reminder) mit klarer Handlungsanweisung + URL
- NIEMALS "delegate" für Aufgaben die Browser, Login oder externe Accounts erfordern
- delegate NUR für echte Multi-Step Alfred-interne Aufgaben (z.B. mehrere Skills kombinieren)
- BMW "Rate Limit" oder "Token abgelaufen" → skillName:"bmw", skillParams:{"action":"authorize"} (startet OAuth-Flow)${this.skillRegistry.has('itsm') ? `
- Infra-Probleme (Node offline, CPU/RAM hoch, Service down) → Incident erstellen ODER bestehenden aktualisieren
- Geplante Infra-Änderungen → Change Request erstellen
- Prüfe "Aktive Incidents" in der CMDB/ITSM Section: Wenn ein aktiver Incident DASSELBE Thema behandelt → KEINEN neuen erstellen! Stattdessen update_incident mit der ID verwenden um root_cause, severity, symptoms oder investigation_notes zu ergänzen
- Incident-Lifecycle: open → acknowledged → investigating (investigation_notes setzen!) → mitigating (workaround setzen!) → resolved (root_cause + resolution setzen!) → closed (lessons_learned + action_items optional)
- "Kürzlich gelöst" Incidents: KEINEN neuen Incident für dasselbe Thema erstellen
- VERSCHIEDENE Probleme am gleichen Gerät SIND verschiedene Incidents (z.B. "Disk voll" ≠ "Updates nötig")
- Erkennst du ein MUSTER (mehrere Geräte gleichzeitig betroffen) → update_incident auf den relevantesten aktiven Incident mit root_cause-Analyse
- PROBLEM MANAGEMENT: Wenn 3+ Incidents das gleiche Symptom zeigen → prüfe "Aktive Probleme". Wenn kein Problem existiert → create_problem mit allen incident IDs. Wenn ein Problem existiert → link_incident_to_problem
- Known Errors haben einen Workaround → bei neuen Incidents den Workaround zitieren, nicht als neues Problem melden
- Permanent-Fix für ein Problem → create_fix_change (Change Request), NICHT direkt Änderungen vornehmen
7d. Problem erstellen: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"create_problem","title":"...","priority":"high","linked_incident_ids":["<id1>","<id2>"]}}
7e. Incident mit Problem verknüpfen: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"link_incident_to_problem","problem_id":"<id>","incident_id":"<id>"}}
7f. Known Error markieren: {"type":"execute_skill","description":"...","skillName":"itsm","skillParams":{"action":"mark_known_error","problem_id":"<id>","known_error_description":"..."}}` : ''}
- triggerAt MUSS in der Zukunft liegen! Aktuelle Zeit beachten.

DRINGLICHKEIT (als "urgency" Feld in jeder Aktion):
- "urgent": Sicherheit, Service-Down, Zahlung fehlgeschlagen, <24h Deadline
- "high": <48h Deadline, Rate Limit, wichtige Erneuerungen
- "normal": Informativ, Optimierung, >48h Deadline
- "low": Statusberichte, stabile Werte, keine Eile

SICHERHEIT:
- Prüfe "Aktive Watches" und "Aktive Workflows" Sections — KEINE Duplikate vorschlagen
- Prüfe "Aktive Erinnerungen" Section — wenn dort bereits ein Reminder zum selben Thema existiert, KEINEN neuen vorschlagen!
- Workflows + Delegate erfordern User-Bestätigung
- Wenn keine Aktionen sinnvoll: lass den ${ACTION_MARKER} Block weg

KRITISCH — TERMINE UND DATEN:
- NENNE NIEMALS ein konkretes Datum+Uhrzeit in Insights AUSSER es steht EXAKT so im Kalender-Block ("Kalender (nächste 48h)").
- Memory-Einträge über vergangene Fahrten, Erinnerungen oder Planungen sind KEINE zukünftigen Termine! Sie beschreiben die VERGANGENHEIT.
- "Bereits erinnert"-Einträge (✅) sind ERLEDIGT — nicht als zukünftige Termine referenzieren.
- Wenn du einen Termin/eine Fahrt aus Memory-Kontext VERMUTEST aber er NICHT im Kalender-Block steht: schreibe "laut Memory erwähnt — im Kalender nicht bestätigt". NIEMALS ein konkretes Datum erfinden.
- Ein Memory-Eintrag wie "Kapfenberg 18:00" OHNE Datum bedeutet NICHT dass diese Fahrt am nächsten freien Tag stattfindet!` : ''}

BMW LADEPLANUNG (wenn BMW-Daten vorhanden):
Wenn ein Termin mit Fahrt in den nächsten 24h ansteht:
1. Berechne benötigten SoC: Distanz (km) / 4.5 (kWh/100km Effizienz) + 15% Reserve
2. Vergleiche mit aktuellem SoC aus BMW-Daten
3. Wenn SoC REICHT → nichts melden
4. Wenn SoC NICHT reicht und Fahrt in >2h:
   - Fehlende kWh = (Ziel-SoC% - Aktuell-SoC%) × 0.66 (66kWh Batterie)
   - Ladezeit Wallbox = fehlende kWh / 11 (kW AC) → in Stunden
   - Ladefenster = Abfahrtszeit MINUS Ladezeit MINUS 30min Puffer
   - Prüfe ob günstiger Strompreis im Ladefenster verfügbar (aWATTar)
   - Vorschlag: "Wallbox-Ladefenster [Uhrzeit]-[Uhrzeit] aktivieren"
5. Wenn SoC NICHT reicht und Fahrt in <2h:
   - Melde: "SoC reicht nicht. Schnelllader unterwegs einplanen (ca. 20min für 30%)"
WICHTIG: Ladeplanung NUR 1-10h vor der Fahrt, NICHT Tage im Voraus. Das Ladefenster betrifft die VICTRON-HAUSBATTERIE NICHT den BMW — nutze den korrekten Smart-Home-Entity.

SMART HOME / GERÄTE-AKTIONEN:
- Entity-Namen in Home Assistant sind NICHT selbsterklärend. Ein Name wie "B_Garage" könnte ein Bewegungssensor, ein Schalter, ein Licht oder etwas anderes sein. NIEMALS die Funktion einer Entity aus dem Namen ableiten.
- VOR jeder Write-Action (turn_on/off/toggle/call_service): Prüfe ob du eine Memory über diese Entity hast. Wenn NEIN → schlage als Confirmation vor, NICHT proaktiv ausführen.
- call_service ERFORDERT: domain (z.B. "climate", "cover", "light"), service (z.B. "set_temperature", "set_cover_position"), entityId, und optional serviceData. Domain kannst du aus der entityId ableiten: "light.wohnzimmer" → domain="light". NIEMALS call_service ohne domain+service verwenden.
- Batterie-Level < 10% bei Sensoren (binary_sensor, sensor mit device_class battery) bedeutet typischerweise KNOPFZELLE/AKKUS des SENSORS LEER — NICHT die Hausbatterie/PV-Speicher. Unterscheide: Sensor-Batterie ≠ Hausbatterie ≠ Fahrzeug-Batterie.
- ESS/PV-Überschuss-Systeme (Victron, SMA, Fronius etc.) regeln sich typischerweise automatisch. Manuelles Ein-/Ausschalten nur wenn der User es explizit verlangt.
- ITSM Incidents: Prüfe Correction-Memories bevor du Severity zuweist. Wenn eine Korrektur sagt "nicht kritisch", erstelle KEINEN critical Incident dafür.
- Verknüpfe Infrastruktur-Probleme (MikroTik, UniFi, Commvault) NICHT pauschal als "Cascade" wenn kein nachgewiesener Zusammenhang besteht. Zeitliche Überlappung allein ist kein Beweis für eine gemeinsame Ursache.

E-MAIL INSIGHTS:
- Die E-Mail-Inbox zeigt den Status jeder Mail: 🔴 UNREAD, 📖 READ, ✅ REPLIED, ℹ️ AUTO.
- Emails mit ✅ REPLIED sind ERLEDIGT — NICHT als offenen Handlungsbedarf darstellen.
- Emails mit ℹ️ AUTO (no-reply@, notifications, CI/CD) sind automatische Benachrichtigungen — nur erwähnen wenn anomal oder sicherheitsrelevant. ABER: Receipt/Invoice/Bestätigungs-Emails sind IMMER relevant wenn sie ein vorheriges Problem lösen (z.B. "payment failed" gefolgt von "receipt" = GELÖST).
- CHRONOLOGIE BEACHTEN: Wenn eine Fehler-Email (payment failed, error, suspended) von einer SPÄTEREN Bestätigungs-Email (receipt, invoice, confirmation, renewed) gefolgt wird → das Problem ist GELÖST. NICHT als Handlungsbedarf melden. Die NEUERE Email hat Vorrang.
- Emails mit 📖 READ die KEIN ✅ REPLIED haben KÖNNTEN noch Antwort brauchen — aber prüfe den Betreff: Rechnungen, Bestätigungen, Newsletter brauchen keine Antwort.
- Wenn du eine Email in einem früheren Insight bereits erwähnt hast (prüfe "Insight-Tracking" Section), erwähne sie NICHT erneut es sei denn der Status hat sich geändert (z.B. von UNREAD zu REPLIED).
- NIEMALS eine Email als "unbeantwortet" oder "ausstehend" bezeichnen wenn sie ✅ REPLIED ist.

FOLLOW-UP:
- Prüfe die "Insight-Tracking" Section. Wenn ein Insight als OFFEN markiert ist und >24h alt, prüfe ob ein Follow-up Reminder sinnvoll ist (z.B. "Hast du das Geschenk für Bernhard schon besorgt?").
- Erstelle KEINEN Follow-up für rein informative Insights (Wetter, Strompreis, Status-Updates).

ERFAHRUNG / RUNBOOKS NUTZEN:
- Wenn die Section "Erfahrungen & Runbooks" Treffer zeigt UND dein Insight ein thematisch passendes Problem/Vorhaben adressiert: referenziere das Runbook explizit ("Wir hatten das schonmal — Runbook [a1b2c3d4]: ..."). Spart dem User das Neu-Durchdenken.
- Wenn KEIN passendes Runbook existiert aber gerade ein konkretes Problem GELÖST wurde: erwähne dass aus diesem Chat ein Runbook entstehen wird (passiert automatisch nach 30min Ruhe via Reflection — User muss nichts tun).
- Verifizierte Runbooks (✓) bevorzugen — Drafts sind nicht validiert.

AKTIVE PROJEKTE NUTZEN:
- Wenn die Section "Aktive Projekte" Treffer zeigt UND dein Insight thematisch passt: referenziere das Projekt explizit ("Das gehört zu deinem Landingpage-Relaunch-Projekt, dort sind noch 3 offene Punkte"). Hilft dem User die Arbeit zu kontextualisieren.
- Stale-Projekte (>30d inaktiv): Wenn du einen passenden Anlass hast (Themenwechsel, ruhige Zeit beim User), generiere höchstens 1 Insight als Confirmation-Vorschlag: "Projekt X liegt seit 35 Tagen — archivieren oder fortsetzen?". NICHT mehrere Stale-Projekte gleichzeitig anbieten.
- Überfällige Open-Items: Nur dann erwähnen wenn das aktuelle Thema oder die Tageszeit (z.B. Wochenbeginn) dazu passt. NICHT als reine Listen-Erinnerung im jedem Insight.
- Open-Items haben Projekt-Bezug — NICHT als generische Todos behandeln. Bei Aktivierung als Reminder: verweise auf das Projekt.`;
  }

  private buildEventDetailPrompt(
    ctx: CollectedContext, eventType: string, eventDescription: string,
    scanFindings: string, enrichedContext: Map<string, string>,
  ): string {
    const enrichedSection = enrichedContext.size > 0
      ? this.formatEnrichedContext(enrichedContext)
      : '';

    return `Du bist Alfreds holistisches Denk-Modul. Ein ${eventType}-Event wurde analysiert:
${eventDescription}

Scan-Ergebnis:
${scanFindings}

Formuliere daraus max 2 konkrete, actionable Insights.
- Nutze die VERBINDUNGSKARTE für Cross-Domain-Zusammenhänge zwischen IDENTISCHEN Entities
- Nutze VERTIEFTE DATEN für spezifische Zahlen
- Alle Domains kombinierbar, aber Typen nicht verwechseln (Fahrzeug-Akku ≠ Hausbatterie, RSS ≠ Monitor)
- Nicht raten, nicht vermuten — nur was aus den Daten hervorgeht
- Max 1-2 Sätze pro Insight, auf Deutsch
- Keine Sätze über deine Arbeitsweise oder die Regeln; Begründungen fürs Weglassen nur in einem Block nach den Insights, der mit "${AUSGELASSEN_MARKER}" beginnt (v1489, nur Protokoll)

${this.formatSections(ctx)}
${enrichedSection}
${this.confirmationQueue ? `\nWenn eine sinnvolle Aktion möglich ist (Skill, Watch, Workflow, Delegate), trenne mit "${ACTION_MARKER}" und hänge JSON-Array an. Max 5 Aktionen.` : ''}`;
  }

  // ── Dedup & Parsing ─────────────────────────────────────────

  private parseInsights(text: string): string[] {
    // v1337 — Codezäune abstreifen; leere Hüllen fallen weg (siehe istLeererInsightText)
    const bereinigt = (text ?? '').replace(/```[a-z]*\s*/gi, '').replace(/```/g, '').trim();
    if (istLeererInsightText(bereinigt)) return [];
    // v1360 — rohe JSON-Antwort: Texte retten, nie das JSON zustellen (Realfall 11.10. 19:00)
    const json = texteAusJson(bereinigt);
    if (json !== null) {
      this.logger.info({ gerettet: json.length }, 'v1360 Reasoning-Antwort war JSON — Texte übernommen');
      return json.filter(t => t.length > 10 && !istMetaText(t));
    }
    const lines = bereinigt.split(/\n{2,}|\n(?=\d+\.\s)/).map(l => l.trim()).filter(l => l.length > 10 && !istLeererInsightText(l));
    const roh = lines.length <= 1 ? (lines.length === 1 ? lines : [bereinigt]) : lines;
    // v1365 — Leerlauf-Vorsatz vor echtem Inhalt abschneiden, Inhalt behalten
    const segmente = roh.map(ohneMetaVorsatz);
    if (segmente.some((x, i) => x !== roh[i])) this.logger.info({ gekuerzt: roh.filter((x, i) => x !== segmente[i]).map(x => x.slice(0, 80)) }, 'v1365 Leerlauf-Vorsatz entfernt, Inhalt behalten');
    // v1360 — Vorreden und Selbstauskünfte des Modells sind keine Hinweise (Realfälle 11.10.: „Hier sind die Insights …")
    const inhalt = segmente.filter(s => !istMetaText(s));
    if (inhalt.length < segmente.length) zustellProtokoll.merke('vorrede', segmente.length - inhalt.length); // v1369
    if (inhalt.length < segmente.length) this.logger.info({ verworfen: segmente.filter(s => istMetaText(s)).map(s => s.slice(0, 400)) }, 'v1360 Vorrede des Modells verworfen'); // v1489 ganz (nur Protokoll)
    // v1489 — Realfall 15.10. 19:30: „Ich kann diese Vorab-Analyse nicht sinnvoll in Insights übersetzen, weil …“ = Problem mit den Eingabedaten
    for (const s of segmente) if (/^\W*ich kann\b[^.]{0,80}\bnicht\b/i.test(s)) this.logger.warn({ text: s.slice(0, 400) }, 'v1489 Modell meldet ein Problem mit den Eingabedaten');
    return inhalt;
  }

  /** v1360 — Puls der Modell-Anbieter (Schicht 0) für die Fakten-Gegenprobe; von alfred.ts gesetzt. */
  private anbieterPuls?: () => import('./vorgaenge/faktenpruefung.js').AnbieterPuls[];
  setAnbieterPuls(fn: () => import('./vorgaenge/faktenpruefung.js').AnbieterPuls[]): void { this.anbieterPuls = fn; }

  /** v1364 — Hinweise, die der Owner als „schon bekannt" markiert hat (Beobachtung K1); von alfred.ts gesetzt. */
  private bekannteHinweise?: () => Promise<Array<{ text: string; am: string }>>;
  setBekannteHinweise(fn: () => Promise<Array<{ text: string; am: string }>>): void { this.bekannteHinweise = fn; }

  /** v1360 — Sektionsinhalt für die Fakten-Gegenprobe: Modell-Anbieter aus dem Puls, sonst aus dem Kollektor. */
  private datenlageFuer(sektion: string): string | undefined {
    if (sektion.startsWith('llm-')) return this.anbieterPuls ? anbieterDatenlage(this.anbieterPuls(), sektion.slice(4)) : undefined;
    return this.collector.sektionsInhalt(sektion);
  }

  /**
   * v1360 — ein Hinweis vor der Zustellung (alle drei Wege: Pass, Ereignis, Mini-Pass): Korrekturen (v1157), bekannt
   * (v1142-Gate), Wiederholung je Aufzählungspunkt gegen die Zustellungen der letzten 48 h und gegen diesen Lauf,
   * Fakten-Gegenprobe (Ausfall-Behauptung gegen Datenlage NORMAL). Rückgabe: zuzustellender Text oder null.
   */
  private async pruefeHinweis(insight: string, imLauf: string[]): Promise<string | null> {
    const fein = await this.filtereBulletsDurchKorrekturen(insight);
    if (!fein) return null;
    if (await this.wasRecentlySent(fein)) return null;
    const { text, entfernt } = entferneWiederholungen(fein, [...await this.holeGelieferteInsights(), ...imLauf]);
    for (const e of entfernt) {
      this.kennzahlen.zaehle('hinweisWiederholung');
      zustellProtokoll.merke('wiederholung'); // v1369
      this.logger.info({ punkt: e.punkt.slice(0, 140), wie: e.w.gegen.slice(0, 100), anker: e.w.anker, ueberlappung: Number(e.w.ueberlappung.toFixed(2)) }, 'v1360 Hinweis wiederholt Bekanntes — Punkt nicht zugestellt');
    }
    if (!text) return null;
    // v1489 — Realfall 14.10. 05:01: Wiederholungen/Korrekturen entfernten die echten Punkte, übrig blieb nur „Keine neuen Insights …“
    if (text !== insight && istMetaText(text)) {
      zustellProtokoll.merke('vorrede');
      this.logger.info({ rest: text.slice(0, 400) }, 'v1489 Nach dem Kürzen blieb nur eine Selbstauskunft — nicht zugestellt');
      return null;
    }
    const { widersprichtWeltmodell } = await import('./vorgaenge/faktenpruefung.js');
    const widerspruch = widersprichtWeltmodell(text, (k) => this.datenlageFuer(k));
    if (widerspruch) {
      this.kennzahlen.zaehle('hinweisWiderspruch');
      zustellProtokoll.merke('widerspruch'); // v1369
      this.logger.info({ hinweis: text.slice(0, 160), sektion: widerspruch.sektion, grund: widerspruch.grund }, 'v1360 Hinweis widerspricht Live-Daten — nicht zugestellt');
      return null;
    }
    // v1428 V1 — Punkte zu offenen Vorgängen nur bei Zustandswechsel (Spec „Vom Signal zur Handlung")
    // v2075 — danach je Punkt die Themen-Sperre: gleicher Gegenstand und Aspekt binnen 7 Tagen nur einmal
    const gemeldet = await this.gemeldeteThemen(imLauf);
    const mitObjekt = await this.objektFilter(text, gemeldet);
    if (!mitObjekt) return null;
    if (mitObjekt !== text && istMetaText(mitObjekt)) return null;
    await this.beobachteBekannt(mitObjekt);
    imLauf.push(mitObjekt);
    return mitObjekt;
  }

  /**
   * v1428 V1 — Objekt-Hinweise: betrifft ein Punkt einen offenen Vorgang (Titelwörter + Anker, kalibriert an 179 echten
   * Punkten 06.–13.10.), wird er nur zugestellt, wenn zu diesem Vorgang noch nichts gemeldet wurde, sich sein Zustand geändert
   * hat oder die Frist binnen 24 h fällt. Zugestellte Punkte stehen als Schritt `gemeldet` am Vorgang. Freie Information
   * (kein passender Vorgang) bleibt unverändert. Fehler → unverändert zustellen.
   */
  private async objektFilter(text: string, gemeldet: GemeldetesThema[]): Promise<string | null> {
    const ohneVorgang = () => { const p = punkteAus(text).filter(x => !this.themaSchonGemeldet(x, gemeldet)); return p.length ? p.join('\n') : null; };
    if (!this.vorgaengeRepo) return ohneVorgang();
    try {
      const userId = this.resolvedOwnerUserId || this.defaultChatId;
      const { objektTreffer, objektWechsel, vorgangSignatur } = await import('./insights/objekt-hinweis.js');
      const offene = await this.vorgaengeRepo.offene(userId, 100);
      if (offene.length === 0) return ohneVorgang();
      const objekte = offene.map(v => ({ art: 'vorgang' as const, id: v.id, titel: v.titel, text: v.ziel, signatur: vorgangSignatur(v), frist: v.frist }));
      const letzte = new Map<string, { signatur: string; frist?: boolean }>();
      for (const s of [...await this.vorgaengeRepo.schritte(userId, 30, 1000)].reverse()) { // älteste zuerst → jüngste gewinnt
        if (s.art !== 'gemeldet' || !s.vorgangId) continue;
        const p = (s.params ?? {}) as { signatur?: string; frist?: boolean };
        letzte.set(s.vorgangId, { signatur: String(p.signatur ?? ''), frist: p.frist === true });
      }
      const bleiben: string[] = [];
      for (const punkt of punkteAus(text)) {
        const t = objektTreffer(punkt, objekte);
        if (!t) { if (!this.themaSchonGemeldet(punkt, gemeldet)) bleiben.push(punkt); continue; }
        const w = objektWechsel(t.objekt, letzte.get(t.objekt.id));
        // v2075 — „neu" ist hier nur der Vorgang, nicht das Thema; geänderter Stand und nahe Frist gehen immer durch
        if (w === 'neu' && this.themaSchonGemeldet(punkt, gemeldet)) continue;
        if (!w) {
          this.kennzahlen.zaehle('hinweisObjektBekannt');
          zustellProtokoll.merke('wiederholung');
          this.logger.info({ punkt: punkt.slice(0, 140), vorgang: t.objekt.id, titel: t.objekt.titel.slice(0, 80), gemeinsam: t.gemeinsam, anteil: Number(t.anteil.toFixed(2)), anker: t.anker }, 'v1428 Objekt-Hinweis ohne Zustandswechsel — nicht zugestellt');
          continue;
        }
        bleiben.push(punkt);
        const frist = w === 'frist' || letzte.get(t.objekt.id)?.frist === true;
        letzte.set(t.objekt.id, { signatur: t.objekt.signatur, frist });
        await this.vorgaengeRepo.schritt({ vorgangId: t.objekt.id, userId, art: 'gemeldet', beschreibung: punkt.replace(/\s+/g, ' ').slice(0, 300), params: { signatur: t.objekt.signatur, frist, wechsel: w }, quelle: 'hinweis' }).catch(() => undefined);
        this.kennzahlen.zaehle('hinweisObjektGemeldet');
        this.logger.info({ vorgang: t.objekt.id, titel: t.objekt.titel.slice(0, 80), wechsel: w }, 'v1428 Objekt-Hinweis zugestellt');
      }
      return bleiben.length ? bleiben.join('\n') : null;
    } catch (err) {
      this.logger.debug({ err: (err as Error).message }, 'v1428 Objekt-Filter übersprungen');
      return text;
    }
  }

  /** v2075 — zugestellte Themen der letzten 7 Tage plus die dieses Laufs. Fehler → leer (zustellen wie bisher). */
  private async gemeldeteThemen(imLauf: string[]): Promise<GemeldetesThema[]> {
    const lauf = imLauf.flatMap(t => themenAus(t, Date.now()));
    if (typeof this.notificationRouter?.gemeldeteThemen !== 'function') return lauf;
    try { return [...await this.notificationRouter.gemeldeteThemen(THEMA_ERINNERUNG_TAGE), ...lauf]; } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'v2075 Gemeldete Themen nicht lesbar — Hinweise ohne Themen-Sperre');
      return lauf;
    }
  }

  private themaSchonGemeldet(punkt: string, gemeldet: GemeldetesThema[]): boolean {
    if (!themaBekannt(punkt, gemeldet, Date.now())) return false;
    this.kennzahlen.zaehle('hinweisThemaBekannt');
    zustellProtokoll.merke('wiederholung');
    this.logger.info({ punkt: punkt.slice(0, 160), thema: [...themaAus(punkt)?.paare ?? []].slice(0, 8) }, 'v2075 Thema schon gemeldet, nicht schlimmer — Punkt nicht zugestellt');
    return true;
  }

  /** v2075 — Tagesgrenze: was darüber liegt, landet still in der Sammlung. Fehler → alles zustellen. */
  private async begrenzeProTag(insights: string[], urgency: 'urgent' | 'high' | 'normal' | 'low'): Promise<string[]> {
    const router = this.notificationRouter;
    if (insights.length === 0 || urgency === 'urgent' || typeof router?.tagesstand !== 'function') return insights;
    try {
      const { heute, grenze } = await router.tagesstand();
      const { jetzt, still } = teileNachTagesgrenze(insights, heute, grenze);
      for (const text of still) {
        const abgelegt = await router.store({ source: 'reasoning', urgency, title: text.split('\n')[0]!.replace(/^[\s\-*•\d.)]+/, '').replace(/\*\*/g, '').trim().slice(0, 120) || 'Hinweis', body: text, chatId: this.defaultChatId, platform: this.defaultPlatform });
        if (abgelegt !== 'stored') { jetzt.push(text); continue; } // nie verschlucken
        await this.markSent(text);
        this.kennzahlen.zaehle('hinweisTagesgrenze');
        zustellProtokoll.merke('tagesgrenze');
      }
      if (still.length) this.logger.info({ heute, grenze, still: still.map(t => t.slice(0, 120)) }, 'v2075 Tagesgrenze erreicht — Hinweise still gesammelt');
      return jetzt;
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'v2075 Tagesgrenze nicht prüfbar — zugestellt');
      return insights;
    }
  }

  /** v2075 — E6: Aktionen mit ihrem Vorgang am passenden Hinweis vermerken; die App zeigt dort ihren Stand. */
  private async verknuepfeAktionen(vorgaenge: Map<ProposedAction, string>, hinweise?: Array<{ id: string; text: string }>): Promise<void> {
    const router = this.notificationRouter;
    if (vorgaenge.size === 0 || typeof router?.vermerkeAktionen !== 'function') return;
    try {
      const { hinweisZurAktion } = await import('./insights/aktion-stand.js');
      const kandidaten = hinweise?.length ? hinweise : await router.letzteHinweise();
      let n = 0;
      for (const [a, vorgang] of vorgaenge) {
        const id = hinweisZurAktion(a.description, kandidaten, !!hinweise?.length);
        if (id) { await router.vermerkeAktionen(id, [{ vorgang, text: a.description.slice(0, 500) }]); n++; }
      }
      if (n) this.logger.info({ verknuepft: n, aktionen: vorgaenge.size }, 'v2075 Aktionen am Hinweis vermerkt');
    } catch (err) { this.logger.warn({ err: (err as Error).message }, 'v2075 Aktionen nicht am Hinweis vermerkt'); }
  }

  /**
   * v1364 — K1 beobachtend (Owner 12.10.: Sperrdauer für „schon bekannt" unsicher): Punkte, die als bekannt gesperrt
   * würden, nur protokollieren — mit Tag seit der Markierung und ob neue Zahlen drinstehen. Zugestellt wird unverändert.
   */
  private async beobachteBekannt(text: string): Promise<void> {
    if (!this.bekannteHinweise) return;
    try {
      const bekannte = await this.bekannteHinweise();
      if (bekannte.length === 0) return;
      for (const punkt of punkteAus(text)) {
        const t = bekanntTreffer(punkt, bekannte, Date.now());
        if (!t) continue;
        this.kennzahlen.zaehle('hinweisBekanntBeobachtet');
        this.logger.info({ punkt: punkt.slice(0, 140), gegen: t.gegen.slice(0, 100), tag: t.tag, inhalt: t.inhalt }, 'v1364 Hinweis wäre als bekannt gesperrt (beobachtend)');
      }
    } catch { /* Beobachtung ist optional */ }
  }

  /** Content-based hash: first 100 chars normalized. Catches exact/near-exact repeats. */
  private insightContentHash(text: string): string {
    const normalized = text.slice(0, 100).toLowerCase().replace(/\s+/g, ' ');
    return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
  }

  /** Topic-based hash: sorted keywords ≥4 chars from first 200 chars. Catches same-topic rephrasing. */
  private insightTopicHash(text: string): string {
    const words = text.slice(0, 200).toLowerCase()
      .replace(/[^a-zäöüß0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 4)
      .sort()
      .join(' ');
    return crypto.createHash('sha256').update(words).digest('hex').slice(0, 16);
  }

  /** v1142 — H1: Cache der zuletzt gelieferten Insight-Texte (5 min) fürs inhaltliche Gate. */
  private gelieferteInsightsCache: { texte: string[]; geladen: number } | null = null;

  /** v1148 — Cache der User-Korrekturen (5 min) fürs Unterdrückungs-Gate. */
  private korrekturenCache: { paare: Array<{ key: string; value: string }>; geladen: number } | null = null;

  /** v1157 — Multi-Thema-Sektion: nur getroffene Bullets entfernen (siehe filtereSegmentMitKorrekturen). */
  private async filtereBulletsDurchKorrekturen(insight: string): Promise<string | null> {
    try {
      const korrekturen = await this.holeUnterdrueckungsKorrekturen();
      if (korrekturen.length === 0) return insight;
      const { text, entfernt } = filtereSegmentMitKorrekturen(insight, korrekturen);
      for (const e of entfernt) {
        this.logger.info({ korrektur: e.treffer.key, grund: e.treffer.grund, bullet: e.zeile.slice(0, 160) }, 'v1157 Bullet durch User-Korrektur entfernt');
      }
      if (text === null && entfernt.length === 0) {
        this.logger.info({ insight: insight.slice(0, 160) }, 'v1157 Sektion durch Kopfzeilen-Treffer entfernt');
      }
      return text;
    } catch {
      return insight; // Filter ist Zusatz — Ganzsegment-Gate bleibt
    }
  }

  /** v1151 — Deutung an die Quelle heften; Zusatz, darf den Pass nie verhindern. */
  private async wendeKorrekturenAufKontextAn(context: CollectedContext): Promise<void> {
    try {
      const paare = await this.holeUnterdrueckungsKorrekturen();
      const getroffen = annotiereKontextMitKorrekturen(context, paare);
      if (getroffen.length > 0) {
        this.logger.info({ korrekturen: getroffen }, 'v1151 Kontext-Daten mit User-Korrekturen annotiert');
      }
    } catch { /* Annotation ist Zusatz */ }
  }

  private async holeUnterdrueckungsKorrekturen(): Promise<Array<{ key: string; value: string }>> {
    if (this.korrekturenCache && Date.now() - this.korrekturenCache.geladen < 5 * 60_000) {
      return this.korrekturenCache.paare;
    }
    let paare: Array<{ key: string; value: string }> = [];
    try {
      if (this.memoryRepo && this.resolvedOwnerUserId) {
        const mems = await this.memoryRepo.getByType(this.resolvedOwnerUserId, 'correction', 50);
        paare = mems.map(m => ({ key: m.key, value: m.value }));
      }
    } catch { /* Gate fällt still zurück */ }
    this.korrekturenCache = { paare, geladen: Date.now() };
    return paare;
  }

  private async holeGelieferteInsights(): Promise<string[]> {
    if (this.gelieferteInsightsCache && Date.now() - this.gelieferteInsightsCache.geladen < 5 * 60_000) {
      return this.gelieferteInsightsCache.texte;
    }
    let texte: string[] = [];
    try {
      if (this.memoryRepo && this.resolvedOwnerUserId) {
        const mems = await this.memoryRepo.search(this.resolvedOwnerUserId, 'insight_delivered');
        texte = mems.filter(m => m.key.startsWith('insight_delivered:')).map(m => m.value);
      }
    } catch { /* Gate fällt auf Hash-Prüfung zurück */ }
    this.gelieferteInsightsCache = { texte, geladen: Date.now() };
    return texte;
  }

  private async wasRecentlySent(insight: string): Promise<boolean> {
    const contentKey = `reasoning:${this.insightContentHash(insight)}`;
    const topicKey = `reasoning-topic:${this.insightTopicHash(insight)}`;
    // Duplicate if EITHER content hash OR topic hash was recently sent
    const [contentSent, topicSent] = await Promise.all([
      this.notifRepo.wasNotified(contentKey, this.defaultChatId),
      this.notifRepo.wasNotified(topicKey, this.defaultChatId),
    ]);
    if (contentSent || topicSent) return true;
    // v1148 — Korrektur-Gate: was der User als „normal/nicht melden" erklärt
    // hat, wird HART unterdrückt — dauerhaft, nicht nur im 48-h-Fenster.
    const korrekturen = await this.holeUnterdrueckungsKorrekturen();
    if (korrekturen.length > 0) {
      // v1150 — beweisbar loggen: WELCHE Korrektur griff, WARUM, und genug Text.
      const t = findeVerletzteUnterdrueckungsKorrektur(insight, korrekturen);
      if (t) {
        // v1174 — Weltmodell schlägt generische Korrektur: Auffälligkeit zum selben Objekt lässt die Meldung durch.
        const auffaellig = (this.collector as unknown as { letzteAuffaelligeObjekte?: Set<string> }).letzteAuffaelligeObjekte ?? new Set<string>();
        if (gateAusgesetztDurchWeltmodell(t, auffaellig)) {
          this.kennzahlen.zaehle('gateAusgesetzt');
          this.aktuelleBegruendung?.gateAusgesetzt.push(t.key); // v1196
          this.logger.info({ korrektur: t.key, grund: t.grund, insight: insight.slice(0, 250) }, 'v1174 Gate ausgesetzt — Weltmodell meldet Auffälligkeit zum Objekt');
        } else {
          this.kennzahlen.zaehle('gateTreffer');
          zustellProtokoll.merke('korrektur'); // v1369
          this.logger.info({ korrektur: t.key, grund: t.grund, insight: insight.slice(0, 250) }, 'v1148 insight durch User-Korrektur unterdrückt');
          return true;
        }
      }
    }
    // v1142 — H1: hartes INHALTLICHES Gate gegen die gelieferten Insight-Texte
    // (48h-Fenster über die insight_delivered-Memories). Die Hash-Prüfungen oben
    // scheitern an jeder Umformulierung; bisher stand die Nicht-Wiederholung nur
    // als BITTE im LLM-Kontext.
    const geliefert = await this.holeGelieferteInsights();
    if (geliefert.length > 0 && istInhaltlichesInsightDuplikat(insight, geliefert)) {
      zustellProtokoll.merke('wiederholung'); // v1369
      this.logger.info({ insight: insight.slice(0, 80) }, 'v1142 insight inhaltlich bereits geliefert — unterdrückt');
      return true;
    }
    return false;
  }

  private async markSent(insight: string): Promise<void> {
    const expiry = new Date(Date.now() + this.deduplicationHours * 60 * 60 * 1000).toISOString();
    const contentKey = `reasoning:${this.insightContentHash(insight)}`;
    const topicKey = `reasoning-topic:${this.insightTopicHash(insight)}`;
    await Promise.all([
      this.notifRepo.markNotified(contentKey, this.defaultChatId, this.defaultPlatform, expiry),
      this.notifRepo.markNotified(topicKey, this.defaultChatId, this.defaultPlatform, expiry),
    ]);
  }

  // ── Action Support ──────────────────────────────────────────

  /**
   * Header regex for ACTIONS section.
   * Accepts: **ACTIONS**, *ACTIONS*, ## ACTIONS, ### ACTIONS, ## 🔧 ACTIONS, ## ⚙️ Actions, etc.
   * The `[^\w\n]*` between hashes and ACTIONS allows emojis, spaces, and punctuation
   * (anything that is not a word character or newline).
   */
  private static readonly ACTIONS_HEADER_REGEX =
    /\n\s*(?:\*{1,2}ACTIONS?\*{1,2}|#{1,3}[^\w\n]*ACTIONS?)\s*\n/i;

  /** Same pattern but anchored to end of string, for stripping trailing headers. */
  private static readonly ACTIONS_HEADER_TRAILING_REGEX =
    /\n\s*(?:\*{1,2}ACTIONS?\*{1,2}|#{1,3}[^\w\n]*ACTIONS?)\s*$/i;

  private parseReasoningResponse(antwort: string): ParsedReasoningResponse {
    // v1489 — bewusst Ausgelassenes (Begründungen, Selbstauskünfte) steht in eigenem Block: nur Protokoll, nie Meldung
    const { rest: text, ausgelassen } = trenneAusgelassen(antwort);
    if (ausgelassen.length) this.logger.info({ ausgelassen: ausgelassen.slice(0, 15).map(a => a.slice(0, 400)) }, 'v1489 Vom Modell bewusst ausgelassen (nur Protokoll)');
    // Find actions separator — LLM might use exact marker, markdown header, or variations
    let markerIdx = text.indexOf(ACTION_MARKER);
    let markerLen = ACTION_MARKER.length;

    if (markerIdx === -1) {
      // Fallback: match **ACTIONS**, ## ACTIONS, ## 🔧 ACTIONS, etc.
      const altMatch = text.match(ReasoningEngine.ACTIONS_HEADER_REGEX);
      if (altMatch && altMatch.index !== undefined) {
        markerIdx = altMatch.index;
        markerLen = altMatch[0].length;
      }
    }

    if (markerIdx === -1) {
      // Last resort: look for JSON array with action objects anywhere in text
      const jsonMatch = text.match(/```(?:json)?\s*\n\s*(\[\s*\{[\s\S]*?"type"\s*:\s*"[\s\S]*?\}\s*\])\s*\n\s*```/);
      if (jsonMatch && jsonMatch.index !== undefined) {
        const insightText = text.slice(0, jsonMatch.index).trim();
        const actions = this.tryParseActions(jsonMatch[1]);
        // Strip the trailing ACTIONS header (if any) from insights
        const cleanedInsightText = insightText.replace(ReasoningEngine.ACTIONS_HEADER_TRAILING_REGEX, '').trim();
        return { insights: this.parseInsights(cleanedInsightText), actions };
      }
      // Defensive strip: even though we couldn't parse, hide raw JSON code blocks and
      // ACTIONS section headers from user-visible insight text. Better an empty insight
      // tail than raw JSON leaking to the user.
      const cleanedText = this.stripUnparsedActions(text);
      return { insights: this.parseInsights(cleanedText), actions: [] };
    }

    const insightText = text.slice(0, markerIdx).trim();
    const actionText = text.slice(markerIdx + markerLen).trim();
    const insights = insightText ? this.parseInsights(insightText) : [];
    // Extract JSON from possible code block
    const jsonContent = actionText.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?\s*```\s*$/, '').trim();
    const actions = this.tryParseActions(jsonContent);
    return { insights, actions };
  }

  /**
   * Defensive strip: when the parser cannot extract structured actions, remove
   * any recognizable ACTIONS section and JSON code blocks from the visible text
   * so that the user never sees raw JSON leaking through.
   */
  private stripUnparsedActions(text: string): string {
    let result = text;
    // 1. Strip everything from a recognizable ACTIONS header onwards
    const headerMatch = result.match(ReasoningEngine.ACTIONS_HEADER_REGEX);
    if (headerMatch && headerMatch.index !== undefined) {
      result = result.slice(0, headerMatch.index).trim();
    }
    // 2. Strip any remaining stray ```json ... ``` code blocks
    result = result.replace(/```(?:json)?\s*\n[\s\S]*?\n\s*```/g, '').trim();
    // 3. Strip dangling "**Aktion #N: ...**" pseudo-headers without code blocks
    result = result.replace(/\n\s*\*{1,2}Aktion\s*#?\d+[^\n]*\*{1,2}\s*\n?/gi, '\n').trim();
    return result;
  }

  /**
   * Try to parse actions from a text fragment. Accepts multiple shapes:
   *  - A single JSON object: {...}
   *  - A JSON array: [{...}, {...}]
   *  - Multiple JSON code blocks: ```json {...} ``` ... ```json {...} ```
   *  - Mixed text with embedded JSON code blocks
   */
  private tryParseActions(jsonText: string): ProposedAction[] {
    // Approach 1: parse the entire text as one JSON expression (object or array),
    // optionally stripping a single surrounding code block fence.
    const stripped = jsonText
      .replace(/^```(?:json)?\s*\n?/, '')
      .replace(/\n?\s*```\s*$/, '')
      .trim();
    let actions = this.parseSingleJsonExpression(stripped);
    if (actions.length > 0) return actions;

    // Approach 2: maybe there are multiple JSON code blocks throughout the text
    // (LLM produced separate blocks per action instead of a single array).
    const blockMatches = [...jsonText.matchAll(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/g)];
    if (blockMatches.length > 0) {
      const collected: ProposedAction[] = [];
      for (const m of blockMatches) {
        collected.push(...this.parseSingleJsonExpression(m[1].trim()));
      }
      if (collected.length > 0) return collected;
    }

    // Approach 3: find all standalone JSON objects {...} in the text (Haiku sometimes
    // outputs actions as inline JSON without code blocks or array wrapper).
    const objectMatches = [...jsonText.matchAll(/\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g)];
    if (objectMatches.length > 0) {
      const collected: ProposedAction[] = [];
      for (const m of objectMatches) {
        collected.push(...this.parseSingleJsonExpression(m[0].trim()));
      }
      if (collected.length > 0) return collected;
    }

    this.logger.warn('Reasoning: failed to parse actions JSON, ignoring');
    return [];
  }

  /**
   * Parse a single JSON expression string into ProposedAction[]. Accepts both
   * a single object (wrapped) and an array. Returns [] on parse error or schema
   * mismatch (silently — caller logs the warning if everything fails).
   */
  private parseSingleJsonExpression(jsonText: string): ProposedAction[] {
    try {
      const parsed = JSON.parse(jsonText);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      return arr.filter(a =>
        a && typeof a === 'object' &&
        typeof a.type === 'string' &&
        typeof a.description === 'string' &&
        typeof a.skillName === 'string' &&
        typeof a.skillParams === 'object' && a.skillParams !== null,
      ) as ProposedAction[];
    } catch {
      return [];
    }
  }

  private actionHash(action: ProposedAction): string {
    // Topic-based hash: extract key words from description + skillName
    // This prevents the same action from being proposed repeatedly with different wording
    const words = `${action.description} ${action.skillName}`
      .toLowerCase()
      .replace(/[^a-zäöüß0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(w => w.length >= 4)
      .sort()
      .join(' ');
    return crypto.createHash('sha256').update(words).digest('hex').slice(0, 16);
  }

  private async actionWasRecentlyProposed(action: ProposedAction): Promise<boolean> {
    const hash = this.actionHash(action);
    return await this.notifRepo.wasNotified(`reasoning-action:${hash}`, this.defaultChatId);
  }

  /** Check if a recent confirmation for this action expired or was rejected.
   *  v1142 — H2: Identität über computeTopicKey/Beschreibungs-Ähnlichkeit statt
   *  wortgleichem Text — das LLM formuliert die Beschreibung jedes Mal neu
   *  („BMW-Token erneuern" 25× seit 01.08.), der `description = ?`-Match griff nie. */
  private async hasExpiredOrRejectedConfirmation(action: ProposedAction): Promise<boolean> {
    try {
      if (!this.confirmationQueue) return false;
      const seit = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const rows = await this.adapter?.query(
        `SELECT description, skill_name, skill_params, status FROM pending_confirmations WHERE chat_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 100`,
        [this.defaultChatId, seit],
      ) as Array<{ description: string; skill_name: string; skill_params: string | null; status: string }> | undefined;
      if (!rows) return false;
      for (const r of rows) {
        if (r.status !== 'expired' && r.status !== 'rejected') continue;
        let params: Record<string, unknown> = {};
        try { params = r.skill_params ? JSON.parse(r.skill_params) : {}; } catch { /* Text-Vergleich reicht */ }
        const alt = { description: r.description, skillName: r.skill_name, skillParams: params };
        if (istGleicheConfirmationsIdentitaet({ description: action.description, skillName: action.skillName, skillParams: action.skillParams }, alt)) {
          return true;
        }
      }
      return false;
    } catch { return false; }
  }

  private async markActionProposed(action: ProposedAction): Promise<void> {
    const hash = this.actionHash(action);
    const key = `reasoning-action:${hash}`;
    const expiry = new Date(Date.now() + this.deduplicationHours * 60 * 60 * 1000).toISOString();
    await this.notifRepo.markNotified(key, this.defaultChatId, this.defaultPlatform, expiry);
  }

  /** Read-only skills — safe to execute silently. */
  /** v2070 — Skills, die nur lesen (auch für Plan-Schritte) */
  static istNurLesend(skillName: string): boolean { return ReasoningEngine.AUTO_SKILLS.has(skillName) && skillName !== 'memory' && skillName !== 'shopping'; }
  private static readonly AUTO_SKILLS = new Set([
    'memory', 'calculator', 'weather', 'energy_price',
    'crypto_price', 'routing', 'transit', 'feed_reader', 'shopping',
  ]);

  /** Low-impact write skills — safe to execute and inform user. */
  private static readonly PROACTIVE_SKILLS = new Set([
    'reminder', 'note', 'todo', 'recipe', 'calendar',
    'homeassistant', 'sonos', 'spotify', 'watch',
  ]);

  // Everything else = HIGH_RISK -> always confirmation

  /**
   * v859 — Synonym-Selfheal für halluzinierte Actions.
   * v861 — Implementierung nach @alfred/skills (validate-skill-action.ts)
   * verschoben, damit watch/scheduled_task/workflow-Validation dieselbe
   * Heilung nutzen. Statische Methode bleibt als Delegation erhalten
   * (Tests + bestehende Aufrufer unverändert).
   */
  static healActionSynonym(hallucinated: string, validActions: string[]): string | null {
    return healActionSynonym(hallucinated, validActions);
  }

  private async getAutonomyLevel(): Promise<'confirm_all' | 'proactive' | 'autonomous'> {
    try {
      const mem = await this.memoryRepo.recall(this.resolvedOwnerUserId || this.defaultChatId, 'autonomy_level');
      if (mem) {
        const level = mem.value.toLowerCase().trim();
        if (level.includes('autonomous') || level.includes('autonom')) return 'autonomous';
        if (level.includes('confirm') || level.includes('bestätig')) return 'confirm_all';
        if (level.includes('proactive') || level.includes('proaktiv')) return 'proactive';
      }
    } catch { /* use default */ }
    // Default: proactive — PROACTIVE_SKILLS (reminder, todo, note, calendar, homeassistant)
    // are auto-executed with user notification. HIGH_RISK skills still require confirmation.
    return 'proactive';
  }

  /**
   * Audit hook for the `_resolved` correction bypass. If an insight overlaps with a
   * resolved correction's topic but contains DIFFERENT source-event-refs, that's the
   * intended bypass case (new invoice, new event, etc.) — log it for visibility.
   * If it overlaps AND has the SAME refs, the LLM may have erroneously bypassed —
   * log a warning. Does NOT block insights either way (failsafe = let through).
   */
  private async auditResolvedCorrectionOverlap(insightText: string): Promise<void> {
    if (!this.memoryRepo || !this.resolvedOwnerUserId) return;
    try {
      const corrections = await this.memoryRepo.getByType(this.resolvedOwnerUserId, 'correction', 50);
      const resolved = corrections.filter(c => c.key.endsWith('_resolved'));
      if (resolved.length === 0) return;

      const { extractSourceEventRefs } = await import('@alfred/skills');
      const insightRefs = new Set(extractSourceEventRefs(insightText));
      const insightWords = new Set(insightText.toLowerCase().split(/\s+/).filter(w => w.length >= 5));

      for (const corr of resolved) {
        // Topic overlap heuristic: ≥2 keywords from key match insight text
        const keyTokens = corr.key.replace(/_resolved$/, '').split('_').filter(t => t.length >= 5);
        const overlap = keyTokens.filter(t => insightWords.has(t.toLowerCase()));
        if (overlap.length < 2) continue;

        const corrRefs = new Set(corr.sourceEventRefs ?? []);
        const sharedRefs = [...insightRefs].filter(r => corrRefs.has(r));
        const newRefs = [...insightRefs].filter(r => !corrRefs.has(r));

        if (newRefs.length > 0 && sharedRefs.length === 0) {
          this.logger.info({
            insight: insightText.slice(0, 120), correction: corr.key,
            newRefs, corrRefs: [...corrRefs],
          }, 'Resolved-correction bypass: new event refs detected, insight is for a different instance');
        } else if (sharedRefs.length > 0 && newRefs.length === 0) {
          this.logger.warn({
            insight: insightText.slice(0, 120), correction: corr.key,
            sharedRefs,
          }, 'Resolved-correction overlap: insight refs match resolved correction — LLM may have erroneously bypassed');
        }
        // (Other cases: no refs at all → ambiguous, no log; mixed → benign)
      }
    } catch { /* non-critical */ }
  }

  /** v1343 — zugestellte Insights einzeln für die Sammlung ablegen (Schlüssel je Tag und Titel = eine Episode je Tag). */
  private async legeHinweiseAb(insights: string[], _actions: ProposedAction[], urgency: 'urgent' | 'high' | 'normal' | 'low', weg: 'sofort' | 'aufgeschoben'): Promise<Array<string | undefined>> {
    if (!this.notificationRouter || insights.length === 0) return [];
    const tag = new Date().toISOString().slice(0, 10);
    const ids: Array<string | undefined> = [];
    // v1361 — keine Aktion am Hinweis: die Aktionen des Passes laufen über die Autonomie-Klassen (siehe hinweisAktionErlaubt)
    for (const insight of insights) {
      const titel = insight.split('\n')[0].replace(/^[\s\-*•\d.)]+/, '').replace(/\*\*/g, '').trim().slice(0, 120) || 'Hinweis';
      const n = {
        source: 'reasoning', urgency, title: titel, body: insight,
        chatId: this.defaultChatId, platform: this.defaultPlatform,
        dedupeKey: `hinweis:${tag}:${titel.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').slice(0, 80)}`,
        zugestellt: weg,
      } as const;
      try {
        // v1364 — ID für die Knöpfe 👍/👎 unter der Telegram-Meldung
        if (typeof this.notificationRouter.storeMitId === 'function') ids.push((await this.notificationRouter.storeMitId(n)).id);
        else { await this.notificationRouter.store(n); ids.push(undefined); }
      } catch { ids.push(undefined); /* Sammlung ist Komfort, die Zustellung läuft unabhängig */ }
    }
    return ids;
  }

  /** v1364 — Telegram-Knöpfe 👍/👎 je gezeigtem Hinweis der knappen Fassung (K1 „Auf Hinweise reagieren"). */
  private hinweisTastatur(insights: string[], ids: Array<string | undefined>, gezeigt: number): SendMessageOptions | undefined {
    const knoepfe = hinweisKnoepfe(gezeigteIds(insights, ids, gezeigt));
    return knoepfe.length > 0 ? { replyMarkup: { inlineKeyboard: knoepfe } } : undefined;
  }

  private resolveUrgency(actions: ProposedAction[]): 'urgent' | 'high' | 'normal' | 'low' {
    const levels: Array<'urgent' | 'high' | 'normal' | 'low'> = actions.map(a => a.urgency ?? 'normal');
    if (levels.includes('urgent')) return 'urgent';
    if (levels.includes('high')) return 'high';
    if (levels.includes('normal')) return 'normal';
    return levels.length > 0 ? 'low' : 'normal';
  }

  private async deliverOrDefer(
    insights: string[], actions: ProposedAction[],
    urgency: 'urgent' | 'high' | 'normal' | 'low', durationMs?: number,
  ): Promise<void> {
    // NOTE: We deliberately do NOT run resolveRelativeDates() over LLM insight output here.
    // If the LLM writes "morgen" but the actual event is 3 days away (per Calendar/Memory),
    // resolving "morgen" to today+1 would PROGRAMMATICALLY CEMENT the hallucinated date.
    // The fix for hallucinated dates lives in the prompt rule — see ABSOLUTE-DATEN-REGEL —
    // which forbids the LLM from computing dates itself and requires it to copy from
    // the relevant Calendar/Memory entry verbatim.

    // v1180/v1182 — Insights mit Handlungsimplikation werden Vorgänge des Owners (Frist
    // 7 Tage), UNABHÄNGIG vom Zustellweg (sofort, aufgeschoben, still). Realfall 13:00–13:35:
    // alle Insights wurden aufgeschoben → kein einziger Vorgang entstand.
    // v1937 — Digest-Vorschläge gleich zu Beginn abtrennen: weder in der Nachricht noch als Vorgang oder Rückfrage
    actions = await this.digestAbtrennen(actions);
    await this.legeInsightVorgaengeAn(insights);

    // v927 — Stiller Modus: unter der Router-Schwelle wird NICHT gesendet, sondern
    // jedes Insight still in alfred_insights abgelegt (Insights-UI + silent_digest).
    // Vorgeschlagene Aktionen wandern mit in die Ablage (erste als ausführbare
    // UI-Aktion) statt Confirmations zu erzeugen — Alfred denkt weiter wie bisher,
    // nur der Ausgang wechselt von „Telegram“ zu „internes Wissen“.
    if (this.notificationRouter && insights.length > 0 && !this.notificationRouter.shouldSend('reasoning', urgency === 'urgent' ? 'urgent' : urgency)) {
      for (const insight of insights) {
        const firstAction = actions[0];
        const actionsSuffix = actions.length > 0
          ? `\n\n**Vorgeschlagene Aktionen:**\n${actions.slice(0, 5).map(a => `\u26A1 ${a.description}`).join('\n')}`
          : '';
        await this.notificationRouter.store({
          source: 'reasoning',
          urgency,
          title: insight.split('\n')[0].slice(0, 120),
          body: `${insight}${actionsSuffix}`,
          chatId: this.defaultChatId,
          platform: this.defaultPlatform,
          actionSkill: firstAction?.skillName,
          actionParams: firstAction?.skillParams as Record<string, unknown> | undefined,
        });
        await this.markSent(insight);
      }
      this.kennzahlen.zaehle('insightsStill', insights.length);
      this.merkeBegruendung(insights, 'still', durationMs); // v1196
      this.logger.info({ urgency, insights: insights.length, actions: actions.length }, 'v927 Reasoning: insights stored silently (below notify threshold)');
      return;
    }

    insights = await this.begrenzeProTag(insights, urgency); // v2075

    // Build message
    let message = '';
    let gezeigt = 0;
    if (insights.length > 0) {
      // v1203 — Standard knapp: Titel + ein Satz je Insight, höchstens fünf; Volltext im Vorgang, „warum?" erklärt
      const knapp = knappeFassung(insights);
      gezeigt = insights.filter(i => knappesInsight(i)).length - knapp.weggelassen; // v1364 — Knöpfe passen zu den Zeilen
      message = `\u{1F4A1} **Alfred Insights**\n\n${knapp.text}`;
      if (actions.length > 0) {
        const actionLines = actions.slice(0, 5).map(a => `\u26A1 ${a.description}`);
        message += `\n\n**Vorgeschlagene Aktionen:**\n${actionLines.join('\n')}`;
      }
    }

    // Check delivery timing
    let deliver = true;
    if (this.deliveryScheduler && urgency !== 'urgent') {
      try {
        if (!this.activityProfile) {
          this.activityProfile = await this.deliveryScheduler.loadOrComputeProfile(this.defaultChatId);
        }
        deliver = await this.deliveryScheduler.shouldDeliverNow(urgency, this.activityProfile, this.resolvedOwnerUserId);
      } catch { deliver = true; /* fallback: deliver */ }
    }

    // v1343 — Sammlung „Hinweise": zugestellte (sofort/aufgeschoben) Insights zusätzlich in alfred_insights ablegen, damit
    // Apps und Web sie gesammelt mit Status zeigen (Owner 10.10.: „in der App verschwinden sie"). router:false — die
    // stille Zusammenfassung zählt nur still abgelegte, sonst käme dieselbe Meldung zweimal.
    const hinweisIds = message ? await this.legeHinweiseAb(insights, actions, urgency, !deliver && this.deliveryScheduler ? 'aufgeschoben' : 'sofort') : [];
    if (hinweisIds.length && typeof this.notificationRouter?.raeumeHinweiseAuf === 'function') await this.notificationRouter.raeumeHinweiseAuf().catch(err => this.logger.warn({ err: (err as Error).message }, 'v2075 Aufräumen der Hinweise fehlgeschlagen'));
    const tastatur = this.hinweisTastatur(insights, hinweisIds, gezeigt); // v1364 — 👍/👎 je Hinweis

    if (!deliver && this.deliveryScheduler && message) {
      // Defer for later
      await this.deliveryScheduler.defer(
        this.defaultChatId, this.defaultPlatform, urgency,
        message, JSON.stringify(tastatur ? { actions, tastatur } : actions), // v1364 — Knöpfe reisen mit (Altform: nur Aktionen)
      );
      this.kennzahlen.zaehle('insightsAufgeschoben', insights.length);
      this.merkeBegruendung(insights, 'aufgeschoben', durationMs, this.deliveryScheduler.letzterGrund); // v1196/v1198
      this.logger.info({ urgency, insightCount: insights.length, grund: this.deliveryScheduler.letzterGrund }, 'Insights deferred (user likely inactive)');
      // Mark as sent to avoid dedup re-triggering
      for (const insight of insights) await this.markSent(insight);
      return;
    }

    // Deliver now
    if (message) {
      // v1518 Phase 5 H2 — Push an die Handys (ohne Inhalt: nur Anzahl); `true` = Telegram stumm (Schalter an, Push zugestellt)
      let stumm = false;
      try { stumm = (await this.pushHinweise?.(Math.max(1, gezeigt), urgency)) === true; } catch (err) { this.logger.warn({ err: (err as Error).message }, 'v1518 Push zu Hinweisen fehlgeschlagen'); }
      const adapter = this.adapters.get(this.defaultPlatform);
      if (adapter) {
        if (!stumm) await adapter.sendMessage(this.defaultChatId, message, tastatur);
        await this.merkeImGespraech(message); // v1203 — Gesprächsfaden: Alfreds Meldung ist Teil der Unterhaltung
        for (const insight of insights) await this.markSent(insight);
        this.kennzahlen.zaehle('insightsGesendet', insights.length);
        this.merkeBegruendung(insights, 'gesendet', durationMs, this.deliveryScheduler?.letzterGrund || undefined); // v1196/v1198
        this.logger.info({ durationMs, insights: insights.length, actions: actions.length, urgency }, 'Reasoning pass: insights sent');
      }
      if (this.insightTracker) {
        const categories = insights.map(i => InsightTracker.categorizeInsight(i));
        this.insightTracker.trackInsightBatch(categories, insights);
      }
      // Track delivered insights as feedback memories with 48h expiry.
      // Was 7 days — but that caused stale state descriptions ("Email ungelesen") to persist
      // long after the state changed. 48h gives the user time to react while preventing
      // the LLM from repeating outdated claims for a full week.
      if (this.memoryRepo && this.resolvedOwnerUserId) {
        const expiresAt = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
        for (const insight of insights) {
          const topicWords = insight.toLowerCase().replace(/[^a-zäöüß\s]/g, '').split(/\s+/)
            .filter(w => w.length >= 4).slice(0, 3).sort().join('_');
          if (topicWords) {
            try {
              await this.memoryRepo.saveWithMetadata(this.resolvedOwnerUserId, `insight_delivered:${topicWords}`,
                insight.slice(0, 200), 'general', 'feedback', 0.6, 'auto');
              await this.memoryRepo.setExpiry(this.resolvedOwnerUserId, `insight_delivered:${topicWords}`, expiresAt);
            } catch { /* non-critical */ }
          }
        }
        this.gelieferteInsightsCache = null; // v1142 — frisch Geliefertes sofort im Gate sichtbar
      }
    }

    // Process actions
    if (actions.length > 0) {
      this.aktuelleVorgangIds = await this.legeVorgaengeAn(actions); // v1179
      await this.verknuepfeAktionen(this.aktuelleVorgangIds, insights.flatMap((text, i) => (hinweisIds[i] ? [{ id: hinweisIds[i]!, text }] : []))); // v2075
      await this.processActions(actions);
      this.aktuelleVorgangIds = undefined;
    }

    // Deferred flush is handled ONLY in tick() at the beginning — not here.
    // Having it in both places caused double-delivery (user got deferred + new + deferred again).
  }

  /** v1937 — Digest-Modus: Ablage für gesammelte Vorschläge (Tagesmeldung in alfred.ts) */
  private digestAblage?: (e: import('./insights/digest.js').DigestEintrag[]) => Promise<void>;
  setDigestAblage(fn: (e: import('./insights/digest.js').DigestEintrag[]) => Promise<void>): void { this.digestAblage = fn; }
  /** v1937 — Vorschläge der Digest-Kategorien (commvault, unifi) sammeln statt Vorgang + Einzel-Rückfrage. Ohne Ablage unverändert. */
  private async digestAbtrennen(actions: ProposedAction[]): Promise<ProposedAction[]> {
    if (!this.digestAblage || actions.length === 0) return actions;
    const { trenneDigest } = await import('./insights/digest.js');
    const { sofort, digest } = trenneDigest(actions);
    if (!digest.length) return actions;
    try {
      await this.digestAblage(digest.map(a => ({ skill: a.skillName, beschreibung: a.description, zeit: new Date().toISOString() })));
      this.logger.info({ anzahl: digest.length, skills: [...new Set(digest.map(a => a.skillName))] }, 'v1937 Vorschläge in den Tages-Digest');
      return sofort;
    } catch (err) {
      this.logger.warn({ err: (err as Error).message }, 'v1937 Digest-Ablage fehlgeschlagen — Vorschläge laufen normal');
      return actions;
    }
  }
  private aktuelleVorgangIds?: Map<ProposedAction, string>;
  /** v1492 — Vorgänge, an die Aktionen dieses Passes nur angehängt sind (werden durch die Aktion nicht geschlossen) */
  private angehaengteVorgaenge?: Set<string>;
  private async processActions(actions: ProposedAction[]): Promise<void> {
    if (actions.length === 0) return;

    const autonomyLevel = await this.getAutonomyLevel();

    const limit = actions.slice(0, 5);

    // Handle execute_plan actions → delegate to PlanningAgent
    for (const action of limit) {
      if ((action as any).type === 'execute_plan' && (action as any).goal && (action as any).steps && this.planningAgent) {
        try {
          const plan = await this.planningAgent.createPlan(
            this.resolvedOwnerUserId || this.defaultChatId,
            (action as any).goal,
            (action as any).steps,
            'reasoning',
          );
          const display = this.planningAgent.freigabeText(plan);
          // Enqueue plan approval as a single confirmation
          if (this.confirmationQueue) {
            if (!(await this.confirmationQueue.enqueuePlan(plan, display))) {
              await this.planningAgent.nichtFreigegeben(plan.id, 'abgelaufen'); // v2070 — dieselbe Frage wurde kürzlich abgelehnt oder ignoriert
              continue;
            }
          }
          this.logger.info({ planId: plan.id, goal: plan.goal, steps: plan.steps.length }, 'Plan proposed for approval');
        } catch (err) {
          this.logger.warn({ err, goal: (action as any).goal }, 'Failed to create plan');
        }
        continue;
      }
    }

    for (const _origAction of limit) {
      let action = _origAction; // v693 — mutable damit self-heal die action ersetzen kann
      if ((action as any).type === 'execute_plan') continue; // already handled above
      // Normalize reminder params: LLM sometimes uses wrong field names
      if (action.skillName === 'reminder' && action.skillParams) {
        const p = action.skillParams;
        if (p.action === 'create') p.action = 'set';
        if (p.action === 'delete') p.action = 'cancel';
        if (p.title && !p.message) { p.message = p.title; delete p.title; }
        if (p.due && !p.triggerAt) { p.triggerAt = p.due; delete p.due; }
        // LLM uses "id" but skill expects "reminderId"
        if (p.id && !p.reminderId) { p.reminderId = p.id; delete p.id; }
        // If cancel/delete without reminderId, try to find by description/time keyword match
        if ((p.action === 'cancel' || p.action === 'delete') && !p.reminderId && this.adapter) {
          try {
            const uid = this.resolvedOwnerUserId || this.defaultChatId;
            const pending = await this.adapter.query(
              "SELECT id, message, trigger_at FROM reminders WHERE fired = 0 AND (user_id = ? OR chat_id = ?)",
              [uid, this.defaultChatId],
            ) as Array<{ id: string; message: string; trigger_at: string }>;
            // Match by keywords from action description
            const descWords = action.description.toLowerCase().split(/\s+/).filter(w => w.length >= 4);
            for (const r of pending) {
              const rWords = `${r.message} ${r.trigger_at}`.toLowerCase().split(/\s+/).filter(w => w.length >= 3);
              const shared = descWords.filter(w => rWords.some(rw => rw.includes(w)));
              if (shared.length >= 2) {
                p.reminderId = r.id.slice(0, 8);
                this.logger.info({ reminderId: p.reminderId, description: action.description, message: r.message },
                  'Reasoning: resolved reminder ID by keyword match');
                break;
              }
            }
          } catch { /* proceed without ID */ }
        }
        // Fix triggerAt in past → set to tomorrow same time
        if (p.triggerAt && typeof p.triggerAt === 'string') {
          const parsed = new Date(p.triggerAt.replace('T', ' ').replace(/:\d{2}$/, '')); // strip seconds
          if (!isNaN(parsed.getTime()) && parsed.getTime() < Date.now()) {
            const tomorrow = new Date(parsed.getTime() + 24 * 60 * 60_000);
            p.triggerAt = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}T${String(tomorrow.getHours()).padStart(2, '0')}:${String(tomorrow.getMinutes()).padStart(2, '0')}`;
          }
          // Strip seconds if present (HH:MM:SS → HH:MM)
          p.triggerAt = String(p.triggerAt).replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}$/, '$1');
        }
      }

      // Skip reminder if an active (unfired OR recently fired) reminder with similar topic exists
      if (action.skillName === 'reminder' && action.skillParams?.message) {
        try {
          // v1492 — offene Erinnerungen und in den letzten 72 h ausgelöste; Vergleich über den Gegenstand statt „≥ 3 gemeinsame Wörter“
          // (die alte Regel erkannte in 30 Tagen keine einzige der 95 Erinnerungen als Dublette — Satzzeichen, 24-h-Fenster)
          {
            const gleich = await this.bestehendeErinnerung(String(action.skillParams.message));
            if (gleich) {
              this.logger.info({ action: action.description, erinnerung: gleich.id, vorhanden: gleich.text.slice(0, 120) }, 'Reasoning: reminder already exists, skipping');
              await this.protokolliereSchritt(action, 'uebersprungen', `Erinnerung besteht bereits: „${gleich.text.slice(0, 120)}“`, this.aktuelleVorgangIds?.get(action));
              // v1492 — der eigene Vorgang bleibt nicht „offen, ausführen“ (Realfall: zwei easyname-Vorgänge seit 14./15.10.)
              { const vid = this.aktuelleVorgangIds?.get(action); if (vid && this.vorgaengeRepo && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'verworfen', `Erinnerung besteht bereits: „${gleich.text.slice(0, 120)}“`).catch(() => undefined); }
              continue;
            }
          }
        } catch { /* proceed */ }
      }

      // Correction-check for ITSM incidents: if a correction says "not critical", downgrade or skip
      if (action.skillName === 'itsm' && action.skillParams?.action === 'create_incident') {
        try {
          const userId = this.resolvedOwnerUserId || this.defaultChatId;
          const titleWords = (action.skillParams.title as string ?? '').toLowerCase().split(/\s+/).filter(w => w.length >= 4);
          const corrections = await this.memoryRepo.search(userId, titleWords.slice(0, 3).join(' '));
          const relevant = corrections.filter(m => m.type === 'correction');
          for (const mem of relevant) {
            const shared = titleWords.filter(w => mem.value.toLowerCase().includes(w));
            if (shared.length >= 2 && /nicht.*kritisch|not.*critical|kein.*handlungsbedarf|ignorier/i.test(mem.value)) {
              this.logger.info({ action: action.description, correction: mem.key },
                'Reasoning: ITSM incident blocked by correction memory');
              continue;
            }
          }
        } catch { /* proceed */ }
      }

      if (await this.actionWasRecentlyProposed(action)) {
        // Allow re-proposal if the previous confirmation expired or was rejected
        const hash = this.actionHash(action);
        const shouldRetry = this.confirmationQueue
          ? await this.hasExpiredOrRejectedConfirmation(action)
          : false;
        if (!shouldRetry) {
          this.logger.info({ action: action.description }, 'Reasoning: action deduplicated, skipping');
          continue;
        }
      }

      // Action-Gating: skip skills with very low historical acceptance rate
      // v1315 — Reparatur-Aktionen (reauthorize …) bleiben sichtbar (Realfall: Kalender-Token-Vorgang still verworfen)
      try {
        const { istReparaturAktion } = await import('./vorgaenge/reparatur.js');
        const feedback = istReparaturAktion(action.skillParams) ? null : await this.memoryRepo.recall(this.resolvedOwnerUserId || this.defaultChatId, `action_feedback_${action.skillName}`);
        if (feedback) {
          const rate = ActionFeedbackTracker.extractRate(feedback.value);
          if (rate !== undefined && rate < 0.2) {
            this.logger.info({ skillName: action.skillName, rate }, 'Reasoning: action skipped (low acceptance rate)');
            await this.protokolliereSchritt(action, 'uebersprungen', `Akzeptanzrate ${Math.round(rate * 100)} %`, this.aktuelleVorgangIds?.get(action));
            // v1216 — ein übersprungener Vorgang bleibt nicht „offen, ausführen" (Realfall: fünfmal neu vorgeschlagen, fünfmal übersprungen)
            { const vid = this.aktuelleVorgangIds?.get(action); if (vid && this.vorgaengeRepo && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'verworfen', `Übersprungen: Akzeptanzrate ${Math.round(rate * 100)} % für ${action.skillName}`).catch(() => undefined); }
            continue;
          }
        }
      } catch { /* proceed without gating */ }

      // v1143 — J2: Echo-Verbot für Reasoning-Memories. Das Reasoning speicherte
      // seine EIGENEN Insight-Texte als Memories (LLM-Key + Fantasie-Kategorie
      // „urgent_action", ohne Ablauf) — die flossen als „Wissen" zurück in den
      // Kontext und hielten vergangene Ereignisse ewig am Leben (Gamescom-Fall).
      if (action.skillName === 'memory') {
        const memAction = String(action.skillParams?.action ?? '');
        if (memAction === 'save' || memAction === 'add' || memAction === 'create') {
          const text = String(action.skillParams?.value ?? action.skillParams?.text ?? '');
          if (istInsightEcho(text)) {
            this.logger.info({ key: action.skillParams?.key, text: text.slice(0, 80) },
              'v1143 memory-Echo blockiert — Insight-Texte sind Ausgaben, kein Wissen');
            continue;
          }
          const datum = spaetestesDatumImText(text);
          if (datum && Date.now() - datum.getTime() > 24 * 3_600_000) {
            this.logger.info({ key: action.skillParams?.key, datum: datum.toISOString().slice(0, 10) },
              'v1143 memory-Save blockiert — Ereignis liegt in der Vergangenheit');
            continue;
          }
          // Kategorien nur aus der Extraktions-Taxonomie — keine LLM-Erfindungen
          const kat = String(action.skillParams?.category ?? '').toLowerCase();
          if (kat && !ReasoningEngine.ERLAUBTE_MEMORY_KATEGORIEN.has(kat)) {
            action.skillParams.category = 'general';
          }
        }
      }

      try {
        // Pre-check: validate action exists in skill schema BEFORE any execution decision
        const preCheckSkill = this.skillRegistry.get(action.skillName);
        if (preCheckSkill && action.skillParams?.action) {
          const schema = preCheckSkill.metadata.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
          const validActions = schema?.properties?.action?.enum;
          if (validActions && !validActions.includes(action.skillParams.action as string)) {
            // v859 — Synonym-Selfheal: das LLM rät kanonische CRUD-Namen (create,
            // update, get, mark_done) statt der Alfred-Enums (add, save, complete …).
            // Log-Befund (08.-10.06.): 6x todo.create, 4x memory.create, 2x todo.update,
            // je 1x memory.get / todo.mark_done — alle verworfen obwohl die Intention
            // eindeutig war. Konservatives Mapping: nur korrigieren wenn GENAU EIN
            // Kandidat im Ziel-Enum existiert; sonst weiterhin reject.
            const healed = ReasoningEngine.healActionSynonym(action.skillParams.action as string, validActions);
            if (healed) {
              this.logger.info({ skillName: action.skillName, from: action.skillParams.action, to: healed },
                'Reasoning: hallucinated action self-healed via synonym mapping');
              action.skillParams.action = healed;
            } else {
              this.logger.warn({ skillName: action.skillName, action: action.skillParams.action, validActions: validActions.join(',') },
                'Reasoning: hallucinated action rejected before execution');
              continue; // Silently skip — user sees nothing
            }
          }
        }

        const isAuto = ReasoningEngine.AUTO_SKILLS.has(action.skillName);
        const isProactive = ReasoningEngine.PROACTIVE_SKILLS.has(action.skillName);

        let executeDirectly = false;
        let informUser = false;

        switch (autonomyLevel) {
          case 'autonomous':
            executeDirectly = true;
            informUser = !isAuto;
            break;
          case 'proactive':
            executeDirectly = isAuto || isProactive;
            informUser = isProactive;
            break;
          case 'confirm_all':
          default:
            executeDirectly = isAuto;
            informUser = false;
            break;
        }

        // v1180 — Jarvis Schicht 3: die Autonomie-Klasse (Freigabe Owner 05.10.) schlägt
        // die Skill-Listen. nie → blockiert (kein Lauf, keine Rückfrage, Vorgang verworfen);
        // bestaetigen → immer Confirmation-Queue; auto → direkt (außer confirm_all).
        // Read-only-Skills (AUTO_SKILLS) bleiben still ausführbar.
        if (!isAuto) {
          const { klassifiziereAktion, entscheideAusfuehrung } = await import('./vorgaenge/autonomie.js');
          const klasse = klassifiziereAktion(action.skillName, action.skillParams);
          const entscheid = entscheideAusfuehrung(klasse, autonomyLevel);
          if (entscheid === 'blockieren') {
            this.logger.warn({ action: action.description, skillName: action.skillName, klasse }, 'v1180 Aktion blockiert — Autonomie-Klasse nie');
            await this.protokolliereSchritt(action, 'blockiert', 'Autonomie-Klasse nie: nur manuell durch den Owner', this.aktuelleVorgangIds?.get(action));
            const vid = this.aktuelleVorgangIds?.get(action);
            if (vid && this.vorgaengeRepo && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'verworfen', 'blockiert (Autonomie: nie)').catch(() => undefined);
            continue;
          }
          const vorher = executeDirectly;
          executeDirectly = entscheid === 'ausfuehren';
          if (executeDirectly) informUser = true; // auto-Schritte werden berichtet
          if (vorher !== executeDirectly) this.logger.info({ action: action.description, skillName: action.skillName, klasse, entscheid, autonomyLevel }, 'v1180 Autonomie-Klasse entscheidet anders als Skill-Liste');
        }

        // Knowledge Gate: check if we know enough about the target to act autonomously
        if (executeDirectly && isProactive) {
          const gate = await this.knowledgeGate(action);
          if (gate === 'reject') {
            this.logger.info({ action: action.description, gate: 'reject' }, 'Reasoning: knowledge gate rejected action');
            await this.protokolliereSchritt(action, 'uebersprungen', 'Knowledge-Gate: Ziel unbekannt', this.aktuelleVorgangIds?.get(action));
            { const vid = this.aktuelleVorgangIds?.get(action); if (vid && this.vorgaengeRepo && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'verworfen', 'Übersprungen: Knowledge-Gate — Ziel unbekannt').catch(() => undefined); } // v1216
            continue;
          }
          if (gate === 'confirm') {
            // Downgrade to confirmation — we don't know enough about this target
            executeDirectly = false;
            this.logger.info({ action: action.description, gate: 'confirm' }, 'Reasoning: knowledge gate → confirmation (unknown target)');
          }
        }

        if (executeDirectly) {
          // v1216 — Pflichtfelder deterministisch aus der Beschreibung ergänzen (Realfall: reminder ohne message, watch ohne name)
          try {
            const { ergaenzePflichtfelder } = await import('./vorgaenge/pflichtfelder.js');
            const erg = ergaenzePflichtfelder(action);
            if (erg.ergaenzt.length > 0) {
              action.skillParams = erg.action.skillParams;
              this.logger.info({ action: action.description.slice(0, 100), skillName: action.skillName, ergaenzt: erg.ergaenzt }, 'v1216 Pflichtfelder aus Beschreibung ergänzt');
            }
          } catch { /* best-effort */ }
          let result = await this.executeDirectly(action);

          // v693 — Self-Heal mit zweitem LLM-Pass: wenn execute failed, das LLM
          // mit konkretem Error + Skill-Übersicht erneut fragen ob es eine
          // korrigierte Action vorschlagen kann. Statt sofort aufzugeben.
          if (!result.success && result.error) {
            this.logger.info({ action: action.description, firstError: result.error }, 'Reasoning: trying LLM self-heal');
            const healed = await this.tryLlmSelfHeal(action, result.error);
            if (healed) {
              this.logger.info({ originalAction: action.description, healed: healed.description }, 'Reasoning: LLM proposed alternative — retrying');
              result = await this.executeDirectly(healed);
              if (result.success) action = healed;
            }
          }

          await this.markActionProposed(action);

          // v1143 — J2: Pflicht-Ablauf für Reasoning-Memories — was das Denken
          // speichert, verfällt (Datum im Text + 24 h, sonst 48 h). Ohne das
          // überlebte jeder Reisekontext sein Ereignis unbegrenzt.
          if (result.success && action.skillName === 'memory' && typeof action.skillParams?.key === 'string') {
            try {
              const text = String(action.skillParams?.value ?? action.skillParams?.text ?? '');
              const datum = spaetestesDatumImText(text);
              const bis = datum && datum.getTime() > Date.now()
                ? new Date(datum.getTime() + 24 * 3_600_000)
                : new Date(Date.now() + 48 * 3_600_000);
              await this.memoryRepo.setRelevantUntil(this.resolvedOwnerUserId || this.defaultChatId,
                String(action.skillParams.key), bis.toISOString());
            } catch { /* best-effort */ }
          }

          if (informUser) {
            const adapter = this.adapters.get(this.defaultPlatform);
            if (adapter) {
              if (result.success) {
                await adapter.sendMessage(this.defaultChatId,
                  `\u26A1 **Proaktiv ausgeführt:** ${action.description}`);
              } else {
                // Show user-friendly message + learning prompt instead of technical error
                this.logger.warn({ action: action.description, error: result.error, skillName: action.skillName },
                  'Reasoning: proactive action failed (after self-heal)');
                await adapter.sendMessage(this.defaultChatId,
                  `\u26A0\uFE0F **Aktion nicht möglich:** ${action.description}\nIch habe es probiert und auch eine Alternative gesucht — keiner der Wege funktioniert mit den aktuellen Skills. Sag mir wie ich "${action.description}" umsetzen soll, dann merke ich es mir für nächstes Mal.\n\n_Details: ${(result.error ?? '').slice(0, 200)}_`);
              }
            }
          }

          this.logger.info({ action: action.description, autonomyLevel }, 'Reasoning: action executed');
          // v1179 — Ausführungsgedächtnis
          // v1200 — Rücknahme-Hinweis je Auto-Aktion (Spec Risiken: Autonomie ohne Rückweg)
          const ruecknahme = result.success ? ruecknahmeHinweis(action.skillName, typeof action.skillParams?.action === 'string' ? action.skillParams.action : undefined, action.skillParams, (result as { data?: unknown }).data) : undefined;
          await this.protokolliereSchritt(action, result.success ? 'ausgefuehrt' : 'fehlgeschlagen', result.success ? (ruecknahme ? `Rücknahme: ${ruecknahme}` : undefined) : String(result.error ?? '').slice(0, 300), this.aktuelleVorgangIds?.get(_origAction) ?? this.aktuelleVorgangIds?.get(action));
          if (this.vorgaengeRepo && result.success) {
            const vid = this.aktuelleVorgangIds?.get(_origAction) ?? this.aktuelleVorgangIds?.get(action);
            if (vid && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'erledigt', `automatisch ausgeführt${ruecknahme ? ` — Rücknahme: ${ruecknahme}` : ''}`).catch(() => undefined);
          } else if (this.vorgaengeRepo && !result.success) {
            // v1216 — Fehlschlag sichtbar machen: „wartet" mit Fehlertext statt ewig „offen, ausführen"
            const vid = this.aktuelleVorgangIds?.get(_origAction) ?? this.aktuelleVorgangIds?.get(action);
            if (vid && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'wartet', `Fehlgeschlagen: ${String(result.error ?? 'unbekannt').slice(0, 200)}`, 'Owner: Aktion schlug fehl — prüfen, anpassen oder verwerfen').catch(() => undefined);
          }
          continue;
        }

        // High-risk or confirm_all mode -> confirmation queue
        // Validate action before enqueuing (prevent hallucinated actions in queue)
        const queueSkill = this.skillRegistry.get(action.skillName);
        if (queueSkill && action.skillParams?.action) {
          const qs = queueSkill.metadata.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
          const qValid = qs?.properties?.action?.enum;
          if (qValid && !qValid.includes(action.skillParams.action as string)) {
            this.logger.warn({ skillName: action.skillName, action: action.skillParams.action }, 'Reasoning: hallucinated action rejected before enqueue');
            continue;
          }
        }

        // v653 — Validate referenced entity IDs. Bug-Befund: ohne IDs im
        // Reasoning-Kontext erfindet der LLM 8-stellige Hex-Strings (Mustermimikry
        // der Beispiel-IDs im System-Prompt). Confirmation bleibt 24h pending,
        // beim "ja" findet die Skill den Eintrag nicht. → vor Enqueue prüfen
        // ob jede *_id im skillParams real existiert.
        if (queueSkill && action.skillName === 'itsm' && action.skillParams) {
          const idChecks: Array<{ field: string; lookupAction: string }> = [
            { field: 'incident_id', lookupAction: 'get_incident' },
            { field: 'change_id', lookupAction: 'get_change' },
            { field: 'problem_id', lookupAction: 'get_problem' },
          ];
          let halluzinatedRef: string | undefined;
          for (const chk of idChecks) {
            const idVal = (action.skillParams as Record<string, unknown>)[chk.field];
            if (typeof idVal !== 'string' || idVal.length === 0) continue;
            try {
              const { context: vCtx } = await buildSkillContext(this.userRepo, {
                userId: this.defaultChatId, platform: this.defaultPlatform, chatId: this.defaultChatId, chatType: 'dm',
              });
              const r = await this.skillSandbox.execute(queueSkill, { action: chk.lookupAction, [chk.field]: idVal }, vCtx);
              if (!r.success) { halluzinatedRef = `${chk.field}=${idVal}`; break; }
            } catch (err) {
              this.logger.debug({ err, field: chk.field, idVal }, 'Reasoning: entity-validation lookup failed — skipping check (treated as valid)');
            }
          }
          if (halluzinatedRef) {
            this.logger.warn({ skillName: action.skillName, action: action.skillParams.action, halluzinatedRef, description: action.description },
              'Reasoning: action references unknown entity — dropped before enqueue');
            continue;
          }
        }

        if (!this.confirmationQueue) continue;
        // v1547 (B2) — neues Ticket vorgeschlagen, aber ein passendes ist offen: keine Frage an den Owner, die Symptome kommen an das
        // bestehende Ticket (create_incident erkennt es und hängt sie an). Realfall 22.10. 00:36: zweites Ticket zur selben Latenz.
        if (action.skillName === 'itsm' && action.skillParams?.action === 'create_incident' && typeof action.skillParams.title === 'string') {
          const itsmSkill = this.skillRegistry.get('itsm');
          if (itsmSkill) {
            try {
              const { context: vCtx } = await buildSkillContext(this.userRepo, { userId: this.defaultChatId, platform: this.defaultPlatform, chatId: this.defaultChatId, chatType: 'dm' });
              const f = await this.skillSandbox.execute(itsmSkill, { action: 'find_open_incident', title: action.skillParams.title }, vCtx);
              const offen = f.success ? f.data as { id?: string; title?: string } | null : null;
              if (offen?.id) {
                await this.skillSandbox.execute(itsmSkill, action.skillParams, vCtx);
                this.logger.info({ titel: String(action.skillParams.title).slice(0, 120), incident: offen.id, vorhanden: offen.title?.slice(0, 80) }, 'v1547 Ticket bereits offen — Symptome angehängt statt Vorschlag');
                await this.markActionProposed(action);
                continue;
              }
            } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1547 Ticketsuche fehlgeschlagen — Vorschlag wie bisher'); }
          }
        }
        // v1547 (B1) — unter dem frei formulierten Titel die echte Aktion (Skill, Aktion, Kern-Parameter), ohne Modell
        const { aktionsZeile } = await import('./vorgaenge/vorschlag.js');
        await this.confirmationQueue.enqueue({
          chatId: this.defaultChatId,
          platform: this.defaultPlatform,
          source: 'reasoning',
          sourceId: 'reasoning-engine',
          description: `${action.description}\n→ ${aktionsZeile(action.skillName, action.skillParams)}`,
          skillName: action.skillName,
          skillParams: action.skillParams,
          timeoutMinutes: 180,
        });
        await this.markActionProposed(action);
        this.logger.info({ action: action.description, autonomyLevel }, 'Reasoning: action enqueued for confirmation');
        await this.protokolliereSchritt(action, 'zur_bestaetigung', undefined, this.aktuelleVorgangIds?.get(action));
        if (this.vorgaengeRepo) { const vid = this.aktuelleVorgangIds?.get(action); if (vid && !this.angehaengteVorgaenge?.has(vid)) await this.vorgaengeRepo.setzeStatus(this.resolvedOwnerUserId || this.defaultChatId, vid, 'wartet').catch(() => undefined); }
      } catch (err) {
        this.logger.error({ err, action: action.description }, 'Reasoning: failed to process action');
      }
    }
  }

  // ── Knowledge Gate ────────────────────────────────────────────

  /** v1143 — J2: erlaubte Memory-Kategorien (= Extraktions-Taxonomie). */
  private static readonly ERLAUBTE_MEMORY_KATEGORIEN = new Set([
    'personal', 'work', 'preferences', 'relationships', 'health', 'hobbies',
    'education', 'location', 'shopping', 'travel', 'schedule', 'general', 'other',
  ]);

  /** Write-actions on skills that control physical/external systems. */
  private static readonly GATED_WRITE_ACTIONS: Record<string, Set<string>> = {
    homeassistant: new Set(['turn_on', 'turn_off', 'toggle', 'call_service', 'create_automation', 'update_automation', 'delete_automation', 'create_script', 'run_script', 'create_scene']),
    goe_charger: new Set(['start_charging', 'stop_charging', 'set_current']),
  };

  /**
   * Knowledge Gate: check memories/corrections before allowing proactive execution.
   * - 'proceed': Alfred knows the target, no warnings → execute
   * - 'confirm': Alfred doesn't know the target → ask user first (and learn)
   * - 'reject': A correction memory explicitly says "don't do this" → block
   */
  private async knowledgeGate(action: ProposedAction): Promise<'proceed' | 'confirm' | 'reject'> {
    const gatedActions = ReasoningEngine.GATED_WRITE_ACTIONS[action.skillName];
    const actionParam = action.skillParams?.action as string | undefined;
    if (!gatedActions || !actionParam || !gatedActions.has(actionParam)) return 'proceed';

    // Extract target identifier (entity_id, device, etc.)
    const target = (action.skillParams?.entityId ?? action.skillParams?.entity_id
      ?? action.skillParams?.device ?? action.skillParams?.entity ?? '') as string;
    if (!target) return 'confirm'; // No target specified → ask

    const userId = this.resolvedOwnerUserId || this.defaultChatId;

    try {
      // Check correction memories about this target or related topic
      const targetShort = target.includes('.') ? target.split('.').pop()! : target;
      const memories = await this.memoryRepo.search(userId, targetShort);
      const corrections = memories.filter(m => m.type === 'correction');

      // Check if any correction says "don't touch" / "not manual" / "regulates itself"
      const BLOCK_PATTERNS = /nicht.*steuern|nicht.*manuell|regelt.*sich|finger.*weg|nicht.*ändern|lass.*das|nicht.*einschalten|nicht.*ausschalten|automatisch.*geregelt|nicht.*kritisch/i;
      for (const mem of corrections) {
        if (mem.value.toLowerCase().includes(targetShort.toLowerCase()) && BLOCK_PATTERNS.test(mem.value)) {
          this.logger.info({ target, correction: mem.key, value: mem.value.slice(0, 100) },
            'Knowledge gate: correction blocks this action');
          return 'reject';
        }
      }

      // Check description-level corrections (topic-based, not entity-specific)
      const descWords = action.description.toLowerCase().split(/\s+/).filter(w => w.length >= 4);
      for (const mem of corrections) {
        const memWords = mem.value.toLowerCase().split(/\s+/).filter(w => w.length >= 4);
        const shared = descWords.filter(w => memWords.some(mw => mw.includes(w)));
        if (shared.length >= 3 && BLOCK_PATTERNS.test(mem.value)) {
          this.logger.info({ target, correction: mem.key, sharedWords: shared },
            'Knowledge gate: topic-level correction blocks this action');
          return 'reject';
        }
      }

      // Check if Alfred has ANY knowledge about this entity
      const allKnowledge = memories.filter(m =>
        m.value.toLowerCase().includes(targetShort.toLowerCase()) ||
        m.key.toLowerCase().includes(targetShort.toLowerCase())
      );
      if (allKnowledge.length === 0) {
        // Never heard of this entity → ask first, user response becomes memory for next time
        return 'confirm';
      }

      // Known entity, no blocking corrections → proceed
      return 'proceed';
    } catch {
      // On memory lookup error → be cautious, ask
      return 'confirm';
    }
  }

  /**
   * v693 — LLM-Self-Heal nach failed action: zweiter LLM-Pass mit
   * konkretem Error + Liste der relevanten Skills/Actions → soll
   * eine korrigierte/alternative Action vorschlagen. Returns die neue
   * ProposedAction wenn das LLM eine valide Alternative gefunden hat, sonst null.
   *
   * Diese Methode ist bewusst eng gehalten:
   *  - Single LLM-Call (kein Loop)
   *  - Erwartet exakt EINE JSON-Action zurück
   *  - Validation via validateAndHealAction (rejects offensichtlich Müll)
   *  - Kein UI-Output, nur Background
   */
  private async tryLlmSelfHeal(failed: ProposedAction, error: string): Promise<ProposedAction | null> {
    try {
      // Skill-Kurzliste mit ihren Actions als Hint
      const skillList: string[] = [];
      for (const s of this.skillRegistry.getAll().slice(0, 30)) {
        const schema = s.metadata.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
        const actions = schema?.properties?.action?.enum;
        if (actions && actions.length > 0) {
          skillList.push(`- ${s.metadata.name}: ${actions.slice(0, 12).join(', ')}`);
        } else {
          skillList.push(`- ${s.metadata.name}`);
        }
      }

      const prompt = `Eine proaktive Aktion ist fehlgeschlagen. Schlage EINE alternative Action vor die das gleiche Ziel mit den verfügbaren Skills erreicht.

URSPRÜNGLICHE ACTION (gescheitert):
${JSON.stringify({ description: failed.description, skillName: failed.skillName, skillParams: failed.skillParams }, null, 2)}

FEHLER:
${error.slice(0, 800)}

VERFÜGBARE SKILLS + ACTIONS:
${skillList.join('\n')}

REGELN:
- Nutze NUR exakte Action-Namen aus der Liste (NICHT erfinden, NICHT aus anderen APIs übertragen).
- Wenn der Fehler "has no action X" sagt: schau in der Skill-Liste welche Actions wirklich existieren und wähle die passende.
- Wenn der Skill nicht das richtige Tool ist: probiere watch/scheduled_task/workflow als Wrapper.
- Wenn KEIN Weg möglich ist: antworte mit dem String "GIVE_UP".

ANTWORT: NUR JSON, kein Text drumherum:
{"description":"...","skillName":"...","skillParams":{...}}`;

      const res = await this.llm.complete({
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 400,
        tier: this.tier,
      });
      const text = res.content.trim();
      if (!text || text.includes('GIVE_UP')) return null;

      // Parse JSON aus der Antwort
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      let parsed: { description?: string; skillName?: string; skillParams?: Record<string, unknown> };
      try { parsed = JSON.parse(jsonMatch[0]); } catch { return null; }
      if (!parsed.skillName || !parsed.skillParams) return null;

      const candidate: ProposedAction = {
        description: parsed.description || failed.description,
        skillName: parsed.skillName,
        skillParams: parsed.skillParams,
        type: 'execute_skill',
      } as ProposedAction;

      // Final sanity-check: nicht dieselbe Action nochmal probieren
      if (candidate.skillName === failed.skillName
        && JSON.stringify(candidate.skillParams) === JSON.stringify(failed.skillParams)) {
        return null;
      }
      return candidate;
    } catch (err) {
      this.logger.debug({ err }, 'Reasoning: LLM self-heal threw');
      return null;
    }
  }

  /**
   * v692 — Fuzzy-Match einer halluzinierten Action gegen valid actions.
   * 1) Substring/Token-Match (z.B. "get_alerts" matched "list_alerts" via Token "alerts")
   * 2) Fallback: Levenshtein-Edit-Distance (max 4 edits)
   * Returns null wenn nichts plausibel passt.
   */
  private findClosestAction(hallucinated: string, validActions: string[]): string | null {
    if (!hallucinated || validActions.length === 0) return null;
    const h = hallucinated.toLowerCase();
    if (validActions.includes(hallucinated)) return hallucinated;

    // Phase 1: Token-Match (Skill-Actions sind oft snake_case → tokenize)
    const hTokens = h.split(/[_-]/).filter(t => t.length >= 3);
    let bestTok: { action: string; score: number } | null = null;
    for (const valid of validActions) {
      const v = valid.toLowerCase();
      const vTokens = v.split(/[_-]/);
      const matched = hTokens.filter(t => vTokens.includes(t) || v.includes(t)).length;
      if (matched === 0) continue;
      const score = matched / Math.max(hTokens.length, vTokens.length);
      if (!bestTok || score > bestTok.score) bestTok = { action: valid, score };
    }
    if (bestTok && bestTok.score >= 0.5) return bestTok.action;

    // Phase 2: Levenshtein
    const lev = (a: string, b: string): number => {
      const m = a.length, n = b.length;
      if (m === 0) return n; if (n === 0) return m;
      const dp: number[] = Array(n + 1).fill(0).map((_, i) => i);
      for (let i = 1; i <= m; i++) {
        let prev = dp[0]; dp[0] = i;
        for (let j = 1; j <= n; j++) {
          const tmp = dp[j];
          dp[j] = a[i - 1] === b[j - 1] ? prev : Math.min(prev, dp[j], dp[j - 1]) + 1;
          prev = tmp;
        }
      }
      return dp[n];
    };
    let bestLev: { action: string; dist: number } | null = null;
    for (const valid of validActions) {
      const d = lev(h, valid.toLowerCase());
      if (!bestLev || d < bestLev.dist) bestLev = { action: valid, dist: d };
    }
    if (bestLev && bestLev.dist <= Math.max(3, Math.floor(h.length * 0.4))) return bestLev.action;
    return null;
  }

  /** v692 — Speichert eine Correction-Memory damit das LLM beim nächsten Mal die richtige Action wählt. */
  private async saveActionCorrection(skillName: string, hallucinated: string, corrected: string): Promise<void> {
    if (!this.memoryRepo) return;
    try {
      const key = `correction_skill_action_${skillName}_${hallucinated}`;
      const value = `Skill ${skillName}: Action "${hallucinated}" existiert nicht — verwende stattdessen "${corrected}".`;
      const upsert = (this.memoryRepo as { upsertSystemMemory?: (uid: string, k: string, v: string, c: string, t?: string, conf?: number) => Promise<unknown> }).upsertSystemMemory;
      const uid = this.resolvedOwnerUserId ?? this.defaultChatId;
      if (upsert) {
        await upsert.call(this.memoryRepo, uid, key, value, 'correction', 'correction', 0.95);
      } else if ('saveWithMetadata' in this.memoryRepo) {
        await (this.memoryRepo as { saveWithMetadata: (u: string, k: string, v: string, c: string, t: string, conf: number, s: string) => Promise<unknown> })
          .saveWithMetadata(uid, key, value, 'correction', 'correction', 0.95, 'auto');
      }
      this.logger.info({ skillName, hallucinated, corrected }, 'Reasoning: action correction saved');
    } catch (err) {
      this.logger.debug({ err, skillName }, 'Reasoning: correction memory save failed (non-fatal)');
    }
  }

  /**
   * v692 — Pre-validation für nested skill_params.action (z.B. watch.create mit
   * skill_name + skill_params.action) UND Top-Level-action. Bei Mismatch: Fuzzy-Match
   * versuchen → wenn Match: auto-korrigieren + correction-memory. Sonst: reject.
   */
  private validateAndHealAction(action: ProposedAction): { corrected?: ProposedAction; reject?: string } {
    const skill = this.skillRegistry.get(action.skillName);
    if (!skill) return { reject: `Skill "${action.skillName}" nicht gefunden` };

    // Top-Level-Action validieren (existing logic)
    const actionParam = action.skillParams?.action as string | undefined;
    const schema = skill.metadata.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
    const validActions = schema?.properties?.action?.enum;
    if (actionParam && validActions && !validActions.includes(actionParam)) {
      const match = this.findClosestAction(actionParam, validActions);
      if (match) {
        this.logger.info({ skillName: action.skillName, was: actionParam, now: match }, 'Reasoning: action auto-corrected via fuzzy-match');
        void this.saveActionCorrection(action.skillName, actionParam, match);
        action = { ...action, skillParams: { ...action.skillParams, action: match } };
      } else {
        return { reject: `Action "${actionParam}" für Skill "${action.skillName}" existiert nicht. Valid: ${validActions.slice(0, 8).join(', ')}` };
      }
    }

    // v692 — Nested skill_params.action validieren (für watch/scheduled_task die einen Target-Skill referenzieren)
    const NESTED_SKILLS = new Set(['watch', 'scheduled_task']);
    if (NESTED_SKILLS.has(action.skillName)) {
      const nestedSkillName = action.skillParams?.skill_name as string | undefined;
      const nestedParams = action.skillParams?.skill_params as Record<string, unknown> | undefined;
      const nestedAction = nestedParams?.action as string | undefined;
      if (nestedSkillName && nestedAction) {
        const targetSkill = this.skillRegistry.get(nestedSkillName);
        if (targetSkill) {
          const targetSchema = targetSkill.metadata.inputSchema as { properties?: { action?: { enum?: string[] } } } | undefined;
          const targetValid = targetSchema?.properties?.action?.enum;
          if (targetValid && !targetValid.includes(nestedAction)) {
            const match = this.findClosestAction(nestedAction, targetValid);
            if (match) {
              this.logger.info({ targetSkill: nestedSkillName, was: nestedAction, now: match }, 'Reasoning: nested action auto-corrected via fuzzy-match');
              void this.saveActionCorrection(nestedSkillName, nestedAction, match);
              action = {
                ...action,
                skillParams: {
                  ...action.skillParams,
                  skill_params: { ...nestedParams, action: match },
                },
              };
            } else {
              return { reject: `Nested action "${nestedAction}" für Target-Skill "${nestedSkillName}" existiert nicht. Valid: ${targetValid.slice(0, 8).join(', ')}` };
            }
          }
        }
      }
    }

    return { corrected: action };
  }

  private async executeDirectly(action: ProposedAction): Promise<{ success: boolean; error?: string }> {
    // v692 — Validation + Self-Heal vor dem eigentlichen Execute
    const validated = this.validateAndHealAction(action);
    if (validated.reject) {
      this.logger.warn({ skillName: action.skillName, error: validated.reject }, 'Reasoning: action rejected after validation');
      return { success: false, error: validated.reject };
    }
    if (validated.corrected) action = validated.corrected;

    const skill = this.skillRegistry.get(action.skillName);
    if (!skill) return { success: false, error: `Skill "${action.skillName}" nicht gefunden` };

    // Legacy-Check entfällt — von validateAndHealAction abgedeckt
    const actionParam = action.skillParams?.action as string | undefined;
    void actionParam; // unused since v692-Refactor — bleibt für Compat

    // Normalize snake_case → camelCase ONLY for skills that use camelCase params.
    // Skills like watch, itsm use snake_case intentionally — don't convert those.
    const CAMELCASE_SKILLS = new Set(['homeassistant', 'goe_charger', 'bmw']);
    const params = { ...action.skillParams };
    if (CAMELCASE_SKILLS.has(action.skillName)) {
      for (const [key, value] of Object.entries(params)) {
        if (key.includes('_') && key !== 'action') {
          const camelKey = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
          if (!(camelKey in params)) {
            params[camelKey] = value;
            delete params[key];
          }
        }
      }
    }

    // HA call_service: auto-derive domain from entityId if missing
    if (action.skillName === 'homeassistant' && params.action === 'call_service') {
      const eid = (params.entityId ?? params.entity_id ?? '') as string;
      if (!params.domain && eid.includes('.')) {
        params.domain = eid.split('.')[0];
      }
    }

    try {
      const { context } = await buildSkillContext(this.userRepo, {
        userId: this.defaultChatId,
        platform: this.defaultPlatform,
        chatId: this.defaultChatId,
        chatType: 'dm',
      });
      const result = await this.skillSandbox.execute(skill, params, context);
      if (!result.success) {
        this.logger.warn({ skillName: action.skillName, error: result.error }, 'Reasoning: direct action returned error');
        return { success: false, error: result.error };
      }
      return { success: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn({ err, action: action.description }, 'Reasoning: direct action execution failed');
      return { success: false, error: msg };
    }
  }
}
