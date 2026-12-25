/**
 * v1362 — Spec „Entscheiden statt Abhaken" (E1/E2, Owner 12.10. „ok wie empfohlen"): reine Regeln ohne Datenbank.
 *
 * - Vorgang ↔ Befund: Befund-Vorgänge tragen den Schlüssel `befund:<quelle>:<gegenstand>` (v1217).
 * - Nie stummschaltbar (Owner-Entscheidung 5): Rauch, CO, Wasser/Leck, Alarm, Einbruch/Sabotage, Alfreds eigener Ausfall.
 * - Haltefristen (Owner-Entscheidung 2), in E2 nur BEOBACHTEND: Sicherheit sofort, Ausfall 2 h, Batterie 24 h,
 *   Abweichung vom üblichen Wert 24 h, Haus-Check kein Vorgang.
 * - Regelvorschlag (Owner-Entscheidung 4 + „übernehmen können"): ab dem dritten „kein Problem" zum selben Befund.
 */

export interface BefundSchluessel { quelle: string; gegenstand: string }

/**
 * v2032 — Bewegung und offene Kontakte bei Abwesenheit teilen sich EINEN Vorgang je Abwesenheit. Realfall 15./16.12.: 53
 * Vorgänge an zwei Tagen, fast alle nach Minuten „von selbst erledigt". Die Befunde bleiben je Sensor einzeln.
 */
export const ABWESENHEIT_GEGENSTAND = 'haus:abwesenheit';
export function vorgangGegenstand(quelle: string, gegenstand: string): string {
  return quelle === 'haus' && /^haus:(bewegung|offen)-bei-abwesenheit:/.test(gegenstand) ? ABWESENHEIT_GEGENSTAND : gegenstand;
}

/** `befund:energie:hausbatterie:baseline` → { quelle: energie, gegenstand: hausbatterie:baseline } */
export function befundSchluesselAus(dedupeKey: string | undefined): BefundSchluessel | null {
  if (!dedupeKey?.startsWith('befund:')) return null;
  const rest = dedupeKey.slice('befund:'.length);
  const i = rest.indexOf(':');
  if (i <= 0 || i === rest.length - 1) return null;
  return { quelle: rest.slice(0, i), gegenstand: rest.slice(i + 1) };
}

const SICHERHEIT = /(rauch|smoke|carbon_monoxide|(^|[:._])co([:._]|$)|wasser|moisture|leck|leak|alarm|einbruch|sabotage|tamper|intrusion)/i;

/**
 * v1368 — dieselben Kategorien für Hinweis-Texte (Prosa): nie durch eine Korrektur unterdrückbar (Owner 12.10.: „nie
 * stummschaltbar: Rauch, CO, Wasser/Leck, Alarm, Einbruch/Sabotage"). Realfall 06.10.: „BMW steht seit 15:40 unverriegelt"
 * wurde von der Korrektur „BMW-Token erledigt" geschluckt. Fahrzeug/Haus offen oder unverriegelt gehört dazu.
 */
const SICHERHEIT_TEXT = /\b(unverriegelt|entriegelt|nicht (ab|ver)geschlossen|aufgebrochen|rauch\w*|kohlenmonoxid|co-?(melder|alarm)|wasser(alarm|schaden|leck|austritt)|leck\w*|einbruch\w*|sabotage|alarm(anlage)? (ausgelöst|löst aus)|alarm ausgelöst)\b/i;
export function istSicherheitsText(text: string): boolean {
  return SICHERHEIT_TEXT.test(text);
}

/** Owner-Entscheidung 5 — hier darf keine Regel eine echte Gefahr oder Alfreds eigenen Ausfall verdecken. */
export function nieStummschaltbar(s: BefundSchluessel): boolean {
  // v2032 — der Sammelvorgang nie als Ganzes (ein Klick würde jeden Einbruchshinweis abschalten); einzelne Sensoren weiter am Befund
  if (s.quelle === 'haus' && s.gegenstand === ABWESENHEIT_GEGENSTAND) return true;
  return s.quelle === 'lebenszeichen' || SICHERHEIT.test(`${s.quelle}:${s.gegenstand}`);
}

/** Haltefrist in Minuten, bis aus einem Befund ein Vorgang würde; null = nie ein Vorgang (Haus-Check). */
export function haltefristMin(s: BefundSchluessel): number | null {
  if (s.quelle === 'haus-check') return null;
  if (nieStummschaltbar(s)) return 0;
  const g = s.gegenstand.toLowerCase();
  // v1937 — Bewegung/offen bei Abwesenheit kann ein Einbruch sein: nie verzögern (stummschaltbar bleibt es wie bisher)
  if (/bei-abwesenheit/.test(g)) return 0;
  if (/baseline/.test(g)) return 24 * 60;
  if (/batter|akku|:leer|niedrig|low/.test(g) || s.quelle === 'sensorbatterien') return 24 * 60;
  if (/offline|ausgefallen|nicht.?verbunden|unavailable|down|stream|erreichbar/.test(g)) return 120;
  return 120;
}

/**
 * v1937 — E2 scharf (Owner 23.11. nach Auswertung Block 26.10.): Wann aus einem offenen Befund ein Vorgang wird.
 * 'sofort' (Sicherheit/Lebenszeichen), 'warten' (Haltefrist läuft), 'faellig' (Frist abgelaufen), 'nie' (Haus-Check).
 * Ein unlesbarer Entstehungszeitpunkt gilt als fällig — lieber melden als still verschlucken.
 */
export function vorgangFaellig(s: BefundSchluessel, entstanden: string, jetzt: number): 'sofort' | 'warten' | 'faellig' | 'nie' {
  const frist = haltefristMin(s);
  if (frist === null) return 'nie';
  if (frist === 0) return 'sofort';
  const t = Date.parse(entstanden);
  if (!Number.isFinite(t)) return 'faellig';
  return jetzt - t < frist * 60_000 ? 'warten' : 'faellig';
}

/**
 * v2033 — Zurückgestellt heißt „später daran denken“, nicht „nichts mehr davon hören“: Eine NEUE Sicherheitsmeldung (sofort fällig)
 * holt den Vorgang zurück. Sonst läge Bewegung bei Abwesenheit oder Rauch bis zu einer Woche verdeckt unter „Zurückgestellt“.
 */
export function wecktZurueckgestellten(faellig: ReturnType<typeof vorgangFaellig>, zurueckBis: string | undefined, jetzt: number): boolean {
  return faellig === 'sofort' && !!zurueckBis && !(Date.parse(zurueckBis) <= jetzt);
}

/**
 * v1938 — offene Befunde, für die nach der Haltefrist jetzt ein Vorgang fällig ist. Nur Quellen aus dem Weltmodell-Weg
 * (`weltmodellQuellen`, beim Sync gesammelt): licht, cmdb-umgebung, beobachter u. a. legen bewusst nie Vorgänge an.
 * Leere Menge (frisch nach Neustart) → nichts fällig, bis die Quelle einmal synchronisiert hat.
 */
export function faelligOhneVorgang<T extends { quelle: string; gegenstand: string; entstanden: string; vorgangId?: string }>(
  befunde: readonly T[], weltmodellQuellen: ReadonlySet<string>, jetzt: number,
): T[] {
  return befunde.filter(b => !b.vorgangId && weltmodellQuellen.has(b.quelle)
    && vorgangFaellig({ quelle: b.quelle, gegenstand: b.gegenstand }, b.entstanden, jetzt) === 'faellig');
}

export const REGEL_VORSCHLAG_AB = 3;
export const STUMM_TAGE = [7, 30, 90] as const;
export const STUMM_STANDARD_TAGE = 30;

/**
 * v2039 — „Jedes Mal fragen“ wirkt: Der Vorgang entsteht sofort, ohne Haltefrist und auch für Quellen, die sonst nie einen anlegen.
 * Bis dahin war die Regel nur gespeichert. Eine Standardreaktion braucht den Vorgang nur bei Quellen ohne eigenen Weg sofort;
 * sonst bleibt die Haltefrist, weil sich vieles von selbst erledigt.
 */
export function faelligMitRegel(f: ReturnType<typeof vorgangFaellig>, wirkung: string | undefined, quelleOhneVorgaenge = false): ReturnType<typeof vorgangFaellig> {
  if (f === 'sofort') return f;
  return wirkung === 'immer_fragen' || (wirkung === 'standard_option' && quelleOhneVorgaenge) ? 'faellig' : f;
}

export type StandardWirkung = 'schliessen' | 'spaeter' | 'untersuchen';
/**
 * v2039 (V4) — was Alfred beim nächsten Auftreten selbst tun darf; null = immer fragen. Erlaubt sind nur harmlose Wirkungen im
 * eigenen Buch: als „kein Problem“ schließen, zurückstellen, nur lesend untersuchen. Nie bei Sicherheit, Abwesenheit, offenem
 * Auto oder Haus und Alfreds eigenem Zustand. Einen ausgefallenen Host schließt er nie selbst. „Behoben“ behauptet er nie, und
 * Aufträge mit Wirkung schickt weiter der Owner ab.
 */
export function standardErlaubt(s: BefundSchluessel, o: { art?: string; kuenftig?: string; spaeterStunden?: number; auftrag?: string; lesend?: boolean }): StandardWirkung | null {
  if (nieStummschaltbar(s) || /bei-abwesenheit|offen|entriegelt|unverriegelt/i.test(s.gegenstand)) return null;
  if (o.auftrag) return o.lesend === true ? 'untersuchen' : null;
  if (o.spaeterStunden) return 'spaeter';
  if (o.art !== 'kein_problem' || o.kuenftig) return null;
  return /^proxmox:.+:offline$/.test(s.gegenstand) ? null : 'schliessen';
}

/** Regel in einem Satz (App, Lage, Logzeile). */
export function regelText(r: { titel: string; wirkung: 'stumm' | 'immer_fragen' | 'standard_option'; wert?: string; bis?: string }, jetzt = new Date()): string {
  if (r.wirkung === 'standard_option') return `${r.titel}: Alfred macht das künftig selbst: „${r.wert ?? '?'}“`;
  if (r.wirkung === 'immer_fragen') return `${r.titel}: jedes Mal fragen`;
  if (!r.bis) return `${r.titel}: nicht melden`;
  const bis = new Date(r.bis);
  const datum = `${String(bis.getDate()).padStart(2, '0')}.${String(bis.getMonth() + 1).padStart(2, '0')}.`;
  return bis.getTime() > jetzt.getTime() ? `${r.titel}: nicht melden bis ${datum}` : `${r.titel}: abgelaufen am ${datum}`;
}
