/**
 * Spec Stufe ultra U2.3 — Eskalation nach objektivem Fehlschlag. Ein Auslöser liegt vor, wenn
 *   - die Planprüfung einen Planentwurf (changes_planen / change_aendern) zweimal in Folge abgelehnt hat; reine Formfehler
 *     (mehrdeutiger Name, fehlendes Pflichtfeld) zählen nicht,
 *   - der Owner einen Einwand zu einem Change oder Vorhaben erhoben hat (Befunde der Gegenprüfung durch ultra zählen nicht),
 *   - die Nachricht einen angehaltenen Change über seine ID anspricht (Korrektur ab dem Haltepunkt), außer bei den festen
 *     Steuerbefehlen (wiederholen, abbrechen, überspringen, Rückweg).
 * v2028 — der Auslöser wechselt nicht mehr von selbst: Unter der Antwort steht einmal die Frage mit Grund und den Kosten der
 * letzten Läufe; erst die ausdrückliche Zustimmung des Owners („ultra ja“) schaltet um. Realfall 23./24.12.: drei
 * unbemerkte Läufe kosteten 62 $, zuletzt wegen eines mehrdeutigen Namens.
 * Die Stufe gilt, bis ein Entwurf gespeichert ist oder der Owner selbst eine Stufe wählt; spätestens nach GUELTIG_MS.
 * Deterministisch: kein Modell entscheidet, ob eskaliert wird (Architektur-Grundsatz).
 */

export type EskalationsGrund = 'einwand' | 'planpruefung' | `korrektur:${string}`;

export const ESKALATION_GUELTIG_MS = 6 * 3_600_000;
const STEUERBEFEHL = /(wiederhol|abbrech|überspring|ueberspring|rückweg ausführen|rueckweg ausfuehren|verwerf)/i;

export function eskalationsText(grund: EskalationsGrund): string {
  if (grund === 'einwand') return 'du einen Einwand erhoben hast';
  if (grund === 'planpruefung') return 'die Planprüfung den Entwurf zweimal in Folge abgelehnt hat';
  return `Change ${grund.slice('korrektur:'.length)} angehalten ist und korrigiert wird`;
}

export function eskalationsZeile(grund: EskalationsGrund): string {
  return `↗ Auf ultra gewechselt, weil ${eskalationsText(grund)}.`;
}

const usd = (n: number) => `${n.toFixed(2).replace('.', ',')} $`;

/** v2028 — Frage unter der Antwort; [kosten] = Kosten der letzten Läufe, neueste zuerst. */
export function angebotsZeile(grund: EskalationsGrund, kosten: number[]): string {
  const k = kosten.slice(0, 3).map(usd);
  const erfahrung = k.length === 0 ? 'Zu den Kosten gibt es noch keine Erfahrungswerte.'
    : k.length === 1 ? `Der letzte Lauf dieser Art kostete ${k[0]}.`
      : `Die letzten ${k.length} Läufe dieser Art kosteten ${k.slice(0, -1).join(', ')} und ${k[k.length - 1]}.`;
  // bewusst keine Ja/Nein-Frage: ein bloßes „ja“ gilt einer offenen Bestätigung
  return `↗ Auf Wunsch wechsle ich auf das teurere Modell (ultra), weil ${eskalationsText(grund)}. ${erfahrung} `
    + 'Dafür „ultra ja“ schreiben; das gilt, bis der Entwurf gespeichert ist (höchstens 6 Stunden). Sonst arbeite ich mit dem normalen Modell weiter.';
}

/** v2028 — Kosten je Lauf (neueste zuerst): Aufrufe im selben Faden mit weniger als 20 min Abstand gehören zusammen. */
export function laufKosten(zeilen: Array<{ zeit: string; ort?: string; kostenUsd: number }>): number[] {
  const offen = new Map<string, { ende: number; summe: number }>();
  const laeufe: Array<{ ende: number; summe: number }> = [];
  const sortiert = zeilen.map(z => ({ ...z, t: Date.parse(z.zeit) })).filter(z => Number.isFinite(z.t)).sort((a, b) => a.t - b.t);
  for (const z of sortiert) {
    const ort = z.ort ?? '';
    let l = offen.get(ort);
    if (!l || z.t - l.ende > 20 * 60_000) { l = { ende: z.t, summe: 0 }; offen.set(ort, l); laeufe.push(l); }
    l.ende = z.t; l.summe += z.kostenUsd;
  }
  return laeufe.sort((a, b) => b.ende - a.ende).map(l => l.summe);
}

const JA = '(?:ja|ok|okay|gerne|bitte)';
const ZUSTIMMUNG = new RegExp(`^(?:${JA}[,\\s]+)*(?:(?:mit|auf|nimm|nutze|verwende|wechsle auf|wechsel auf)\\s+)?ultra(?:[,\\s]+(?:${JA}|verwenden|nutzen|wechseln|weitermachen|weiterplanen))*$`, 'i');
const ABSAGE = /^(?:nein[,\s]+)?(?:(?:kein|ohne|nicht)\s+(?:mit\s+|auf\s+)?ultra(?:\s+(?:bitte|verwenden|nutzen|wechseln))?|ultra[,\s]+(?:nein|aus|nicht|beenden))$/i;

/**
 * v2028 — Antwort des Owners auf die Frage. Nur ein eigener Satz zählt („ultra ja“, „Ja, mit ultra.“); ein bloßes „ja“ kann
 * einer anderen Frage in derselben Antwort gelten, und ein Satz ÜBER ultra ist keine Zustimmung. Eine Absage geht vor.
 */
export function ultraAntwort(text: string): 'ja' | 'nein' | undefined {
  let ja = false;
  for (const m of (text ?? '').matchAll(/([^.!?\n]+)([.!?]*)/g)) {
    const satz = m[1]!.trim().replace(/^[„"'»«“”]+|[„"'»«“”]+$/g, '').trim();
    if (!satz || m[2]!.includes('?')) continue;
    if (ABSAGE.test(satz)) return 'nein';
    if (ZUSTIMMUNG.test(satz)) ja = true;
  }
  return ja ? 'ja' : undefined;
}

const FORMFEHLER = new RegExp('(?:^|: )(?:' + [
  '(?:betroffen: )?(?:„“ )?ist (?:mehrdeutig|kein CMDB-Asset)',
  '(?:titel|begruendung|risiko|ausfallMinuten|betroffen|schritte|pruefung) fehl(?:t|en)',
  'owner-Schritt braucht frage',
  'typ muss normal', 'art muss aktion', 'beiFehler muss anhalten', 'pruefung\\.typ muss',
  'geplantAb ist kein Zeitpunkt',
  '(?:text_ersetzen|schritte_ersetzen|schritte_einfuegen)(?: „“)?:',
].join('|') + ')');

/**
 * v2028 — besteht die Ablehnung nur aus Formfehlern (mehrdeutiger Name, fehlendes Pflichtfeld)? Die nennt die Planprüfung
 * wörtlich, dafür braucht es kein stärkeres Modell. Fehlender Rückweg oder fehlende Sicherung sind inhaltliche Mängel.
 */
export function nurFormfehler(fehlertext: string | undefined): boolean {
  if (!fehlertext) return false;
  const punkte = fehlertext.split(/\n- /).slice(1);
  if (punkte.length === 0) return /^(?:Change|Vorhaben) „[^“]*“ nicht gefunden/.test(fehlertext);
  return punkte.every(p => FORMFEHLER.test(p.replace(/„[^“]*“/g, '„“')));
}

/** Spricht der Text einen der angehaltenen Changes (IDs) an, ohne ein fester Steuerbefehl zu sein? → dessen ID8 */
export function korrekturZiel(text: string, angehalten: string[]): string | undefined {
  if (!text || STEUERBEFEHL.test(text)) return undefined;
  const t = text.toLowerCase();
  for (const id of angehalten) { const k = id.slice(0, 8).toLowerCase(); if (k.length === 8 && t.includes(k)) return k; }
  return undefined;
}

interface Eintrag { grund: EskalationsGrund; seit: number; gefragt: boolean; zugestimmt: boolean }

export class UltraEskalation {
  private aktivJe = new Map<string, Eintrag>();
  private fehlschlaege = new Map<string, number>();
  constructor(private readonly jetzt: () => number = Date.now) {}

  private eintrag(chatId: string): Eintrag | undefined {
    const e = this.aktivJe.get(chatId);
    if (!e) return undefined;
    if (this.jetzt() - e.seit > ESKALATION_GUELTIG_MS) { this.aktivJe.delete(chatId); return undefined; }
    return e;
  }

  /** Auslöser setzen. Derselbe Auslöser fragt nicht erneut; eine erteilte Zustimmung bleibt für den offenen Entwurf bestehen. */
  setze(chatId: string, grund: EskalationsGrund): void {
    if (!chatId) return;
    const alt = this.eintrag(chatId);
    if (alt && (alt.grund === grund || alt.zugestimmt)) return;
    this.aktivJe.set(chatId, { grund, seit: this.jetzt(), gefragt: false, zugestimmt: false });
  }

  /** Planentwurf abgelehnt (ohne reine Formfehler); beim zweiten Mal in Folge → Auslöser. Liefert true, wenn er jetzt neu ist. */
  planAbgelehnt(chatId: string): boolean {
    if (!chatId) return false;
    const n = (this.fehlschlaege.get(chatId) ?? 0) + 1;
    this.fehlschlaege.set(chatId, n);
    if (n >= 2 && !this.eintrag(chatId)) { this.setze(chatId, 'planpruefung'); return true; }
    return false;
  }

  /** Entwurf gespeichert → Zähler zurück, Eskalation beendet. */
  planGespeichert(chatId: string): void {
    this.fehlschlaege.delete(chatId);
    this.aktivJe.delete(chatId);
  }

  /** Owner hat ausdrücklich eine Stufe gewählt oder abgesagt → Eskalation endet, die Zählung beginnt neu. */
  beende(chatId: string): void { this.aktivJe.delete(chatId); this.fehlschlaege.delete(chatId); }

  /** v2028 — Owner hat zugestimmt; ohne offenen Auslöser wirkungslos. */
  stimmeZu(chatId: string): void {
    const e = this.eintrag(chatId);
    if (e) { e.zugestimmt = true; e.gefragt = true; e.seit = this.jetzt(); }
  }

  /** Auslöser, für den die Zustimmung vorliegt → diese Antwort läuft auf ultra. */
  aktiv(chatId: string): EskalationsGrund | undefined {
    const e = this.eintrag(chatId);
    return e?.zugestimmt ? e.grund : undefined;
  }

  /** v2028 — noch nicht gestellte Frage; gilt mit dem Abruf als gestellt. */
  frageFaellig(chatId: string): EskalationsGrund | undefined {
    const e = this.eintrag(chatId);
    if (!e || e.gefragt || e.zugestimmt) return undefined;
    e.gefragt = true;
    return e.grund;
  }
}
