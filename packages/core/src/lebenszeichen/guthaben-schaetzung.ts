/**
 * v1726 — Guthaben-Schätzung der LLM-Konten (Owner 01.11.: „funktioniert, da E-Mails mit dem aufgeladenen Betrag kommen“).
 * Weder OpenAI noch Anthropic liefern den Kontostand per API. Ausgangspunkt ist deshalb ein bekannter Stand: das letzte Ereignis
 * „Guthaben leer“ (Stand 0) oder — v1727 — ein vom Owner genannter Kontostand. Danach: Ladungen minus gemessene Kosten × Faktor.
 * Ohne Ausgangspunkt zählt vorsichtig nur die letzte Ladung. Rein und ohne Modell; Erkennung der Ladungen über feste Muster.
 *
 * v1727 (Owner 01.11., Abgleich mit der Konsole: OpenAI geschätzt 4,39 $, tatsächlich 2,07 $; Anthropic 15,39 $ / 13,94 $):
 * Alfred sieht nicht jeden Verbrauch (Claude Code und Playground teilen sich das Anthropic-Guthaben). Jeder genannte Kontostand
 * liefert deshalb einen Korrekturfaktor tatsächlicher/gemessener Verbrauch. Euro-Anzeige brutto (MwSt.) zum EZB-Kurs.
 */

export type GuthabenAnbieter = 'openai' | 'anthropic';
export interface Ladung { anbieter: GuthabenAnbieter; guthaben: number; zeit: string; mailId: string }
/** Bekannter Stand: „leer“ (Guthaben-Fehler, Betrag 0) oder vom Owner genannt */
export interface Anker { art: 'leer' | 'stand'; betrag: number; zeit: string }

/** MwSt. auf Ladungen (Österreich 20 %); OpenAI nennt nur den Kartenbetrag („We charged $24.00“ = 20 $ Guthaben) */
export const MWST = 0.2;
export const OPENAI_MWST = MWST;

const betrag = (s: string) => Number.parseFloat(s.replace(/,/g, ''));

/** v2015 — Betrag in deutscher oder englischer Schreibweise: 200 · 1,000 · 1.000 · 1.000,50 · 1,000.50 */
const betragFrei = (s: string): number => {
  const t = /[.,]\d{1,2}$/.exec(s);
  return t ? Number.parseFloat(`${s.slice(0, t.index).replace(/[.,]/g, '')}.${t[0].slice(1)}`) : Number.parseFloat(s.replace(/[.,]/g, ''));
};
/** Tatsächliche Adresse aus „Name <adresse>“ — der Anzeigename ist frei wählbar und zählt nie (v2016) */
const adresseAus = (von: string): string => { const a = von.lastIndexOf('<'); return (a < 0 ? von : von.slice(a + 1).replace(/>\s*$/, '')).trim().toLowerCase(); };
/** Gehört die tatsächliche Adresse zur Domain (oder einer Unterdomain)? */
const vonDomain = (von: string, domain: string): boolean => {
  const a = adresseAus(von); const at = a.lastIndexOf('@');
  if (at < 1 || /[\s<>"]/.test(a)) return false;
  const d = a.slice(at + 1); return d === domain || d.endsWith(`.${domain}`);
};
const istAnthropic = (von: string): boolean => vonDomain(von, 'anthropic.com');
/** v2016 — nur plausible Angaben ändern den Stand: Mail nicht aus der Zukunft, Betrag höchstens 10.000 $ */
const MAX_LADUNG_USD = 10_000;
const zeitPlausibel = (iso: string, jetzt = Date.now()): boolean => { const t = Date.parse(iso); return Number.isFinite(t) && t <= jetzt + 10 * 60_000; };
/** Für die Muster: Leerraum zusammengefasst, begrenzte Länge */
const mailText = (s: string): string => s.slice(0, 20_000).replace(/\s+/g, ' ');

/** v2015 — „Dein Claude API Zugang ist deaktiviert … kein Nutzungsguthaben mehr“: Stand 0 zu diesem Zeitpunkt, auch ohne eigenen Fehlaufruf */
export function istGuthabenLeerMail(m: { from: string; subject: string; body: string; date?: string }): boolean {
  return istAnthropic(m.from) && (m.date === undefined || zeitPlausibel(m.date)) && /api/i.test(m.subject) && /deaktiviert|disabled|deactivated/i.test(m.subject)
    && /kein (?:nutzungs)?guthaben mehr|(?:out of|no (?:more |remaining )?|run out of )\s*(?:usage |api )?credits/i.test(mailText(m.body));
}

/**
 * Erkennt eine Guthaben-Ladung (keine Abo-Rechnung) und liefert den Guthabenbetrag in USD ohne Steuer.
 * v2017 — Datum und Betrag werden hier für alle Anbieter geprüft; Unplausibles ändert den Stand nie.
 */
export function leseLadung(m: { id: string; from: string; subject: string; body: string; date: string }, mwstOpenai = OPENAI_MWST): Ladung | undefined {
  if (!zeitPlausibel(m.date)) return undefined;
  const l = ladungAusMail({ ...m, subject: mailText(m.subject), body: mailText(m.body) }, mwstOpenai);
  return l && Number.isFinite(l.guthaben) && l.guthaben > 0 && l.guthaben <= MAX_LADUNG_USD ? l : undefined;
}

function ladungAusMail(m: { id: string; from: string; subject: string; body: string; date: string }, mwstOpenai: number): Ladung | undefined {
  const von = m.from; // v2016 — geprüft wird immer die Adresse, nie der Anzeigename
  if (vonDomain(von, 'tm.openai.com') && /openai api account has been funded/i.test(m.subject)) {
    const t = /we charged \$\s?(\d[\d.,]{0,14})/i.exec(m.body);
    if (!t) return undefined;
    return { anbieter: 'openai', guthaben: Math.round((betrag(t[1]!) / (1 + mwstOpenai)) * 100) / 100, zeit: m.date, mailId: m.id };
  }
  // v1728 — Gratis-Guthaben (z. B. 9 $ nach Verknüpfung von ChatGPT-Konto und API-Organisation): voller Betrag, keine MwSt.
  if (vonDomain(von, 'tm.openai.com') && /api credits are ready/i.test(m.subject)) {
    const t = /you received \$\s?(\d[\d.,]{0,14}) in api credits/i.exec(m.body);
    if (!t) return undefined;
    return { anbieter: 'openai', guthaben: betrag(t[1]!), zeit: m.date, mailId: m.id };
  }
  // v2015 — Realfall 23.12.: Guthaben aus dem Claude-Abo kommt ohne Stripe-Beleg („$200 USD an API-Guthaben wurde hinzugefügt“)
  if (istAnthropic(von) && /api[- ]?(guthaben|credits?)/i.test(m.subject) && !istGuthabenLeerMail(m)) {
    const muster = [
      /(?:US)?\$\s?(\d[\d.,]{0,14})\s?(?:USD)?\s(?:an|in|of)\s+api[- ]?(?:guthaben|credits?)\b/i,
      /(?<![\d.,])(\d[\d.,]{0,14})\s?(?:\$|USD|US-Dollar)\s(?:an|in|of)\s+api[- ]?(?:guthaben|credits?)\b/i,
    ];
    // nur eine gebuchte Ladung zählt, kein Angebot
    const gebucht = /hinzugefügt|gutgeschrieben|erhalten|added|received|credited/i;
    for (const text of [m.subject, m.body]) {
      if (!gebucht.test(text)) continue;
      for (const re of muster) { const t = re.exec(text); if (t) return { anbieter: 'anthropic', guthaben: betragFrei(t[1]!), zeit: m.date, mailId: m.id }; }
    }
    return undefined;
  }
  if (/receipt from anthropic/i.test(m.subject) && (vonDomain(von, 'stripe.com') || istAnthropic(von))) {
    // nur Einmal-Guthaben; Abo-Rechnungen (Max plan, Team …) sind keine API-Ladung
    const t = /one-time credit purchase[^\n$€]{0,500}?\$\s?(\d[\d.,]{0,14})/i.exec(m.body);
    if (!t) return undefined;
    return { anbieter: 'anthropic', guthaben: betrag(t[1]!), zeit: m.date, mailId: m.id };
  }
  return undefined;
}

/** v2017 — Betreff und echte Absenderadresse sprechen für eine Guthaben-Mail; nur solche werden gelesen */
export function betrifftGuthaben(m: { from: string; subject: string }): boolean {
  if (vonDomain(m.from, 'tm.openai.com')) return /account has been funded|api credits are ready/i.test(m.subject);
  if (/receipt from anthropic/i.test(m.subject)) return vonDomain(m.from, 'stripe.com') || istAnthropic(m.from);
  return istAnthropic(m.from) && /\bapi\b/i.test(m.subject);
}

export interface GuthabenMail { id: string; from: string; subject: string; date: string }
export interface MailAuswertung { neu: Ladung[]; leer: string[]; unklar: GuthabenMail[]; lesefehler: number; unecht: number }
/** v2018 — gelesene Mail samt Echtheit; aussortiert = Spam-Ordner oder Papierkorb */
export interface GeleseneMail { from: string; subject: string; date: string; body: string; echtheit?: string; aussortiert?: boolean }
/** So oft wird eine nicht lesbare Mail erneut versucht (Takt 30 min), danach gilt sie als unklar */
export const MAX_LESEVERSUCHE = 6;

/**
 * v2017 — Guthaben-Mails auswerten (Owner 23.12.: „offensichtlich gibt es hier eine Lücke“). Eine Mail gilt erst nach erfolgreichem
 * Lesen als gesehen; vorher ging eine Ladung bei einem Lesefehler still verloren. Guthaben-Mails ohne erkannten Betrag kommen als
 * „unklar“ zurück. Dieselbe Ladung zählt nur einmal, auch wenn die Mail verschoben wurde (neue Mail-ID).
 * v2018: Nur vom Mailserver bestätigte Absender (DMARC) außerhalb von Spam und Papierkorb ändern den Stand; abgelehnte werden nur
 * gezählt, nicht feststellbare gemeldet.
 * Ändert gesehen, versuche und ladungen; merke() sichert vor dem Auswerten.
 */
export async function werteMailsAus(mails: GuthabenMail[], z: { gesehen: Set<string>; versuche: Record<string, number>; ladungen: Ladung[] }, lese: (id: string) => Promise<GeleseneMail | undefined>, merke: () => Promise<void>, jetzt = Date.now()): Promise<MailAuswertung> {
  const e: MailAuswertung = { neu: [], leer: [], unklar: [], lesefehler: 0, unecht: 0 };
  for (const m of mails) {
    if (z.gesehen.has(m.id) || !betrifftGuthaben(m)) continue;
    const mail = await lese(m.id).catch(() => undefined);
    // v2019 — geprüft und ausgewertet wird dieselbe Mail: weicht die gelesene von der Liste ab (IMAP-Nummern verschieben sich), später erneut
    const dieselbe = mail !== undefined && mail.from === m.from && mail.subject === m.subject && Date.parse(mail.date) === Date.parse(m.date);
    const body = !dieselbe || mail.aussortiert === undefined ? undefined : mail.body; // Ablageort nicht feststellbar → später erneut
    const frisch = jetzt - Date.parse(m.date) < 3 * 86_400_000;
    if (!body) {
      e.lesefehler++;
      z.versuche[m.id] = (z.versuche[m.id] ?? 0) + 1;
      if (z.versuche[m.id]! >= MAX_LESEVERSUCHE) { z.gesehen.add(m.id); delete z.versuche[m.id]; if (frisch) e.unklar.push(m); }
      await merke();
      continue;
    }
    z.gesehen.add(m.id); delete z.versuche[m.id];
    await merke(); // vor dem Auswerten, damit eine fehlerhafte Mail nicht endlos wiederkehrt (v2016)
    if (mail!.aussortiert || mail!.echtheit === 'abgelehnt') { e.unecht++; continue; }
    if (mail!.echtheit !== 'bestaetigt') { if (frisch) e.unklar.push(m); continue; }
    if (istGuthabenLeerMail({ ...m, body })) { e.leer.push(m.date); continue; }
    const l = leseLadung({ ...m, body });
    if (l) {
      if (z.ladungen.some(x => x.anbieter === l.anbieter && x.guthaben === l.guthaben && Date.parse(x.zeit) === Date.parse(l.zeit))) continue;
      z.ladungen.push(l); e.neu.push(l);
    } else if (frisch && !/receipt from anthropic/i.test(m.subject) && /guthaben|credits?|funded/i.test(m.subject)) e.unklar.push(m); // Abo-Belege sind keine Ladung
  }
  return e;
}

export const anbieterVonModell = (modell: string): GuthabenAnbieter | undefined =>
  /^(gpt-|o\d|text-embedding|chatgpt)/i.test(modell) ? 'openai' : /^claude-/i.test(modell) ? 'anthropic' : undefined;

export interface Schaetzung { anbieter: GuthabenAnbieter; rest: number; geladen: number; verbraucht: number; seit: string; grundlage: 'leer-ereignis' | 'kontostand' | 'letzte-ladung'; start: number; faktor: number; stundenRest?: number }

const ladungenZwischen = (l: Ladung[], a: GuthabenAnbieter, von: number, bis = Infinity) =>
  l.filter(x => x.anbieter === a && Date.parse(x.zeit) >= von && Date.parse(x.zeit) <= bis).reduce((s, x) => s + x.guthaben, 0);

/**
 * @param anker letzter bekannter Stand (leer oder genannt) oder undefined
 * @param kostenSeit gemessene Kosten (USD) des Anbieters ab einem Zeitpunkt
 * @param verbrauchProStunde gemessener Durchschnitt der letzten 24 h (USD/h), wird mit dem Faktor hochgerechnet
 * @param faktor tatsächlicher/gemessener Verbrauch (≥ 1)
 */
export function schaetze(anbieter: GuthabenAnbieter, ladungen: Ladung[], anker: Anker | undefined, kostenSeit: (iso: string) => number, verbrauchProStunde: number, faktor = 1): Schaetzung | undefined {
  const eigene = ladungen.filter(l => l.anbieter === anbieter).sort((a, b) => Date.parse(a.zeit) - Date.parse(b.zeit));
  let seit: string; let geladen: number; let start: number; let grundlage: Schaetzung['grundlage'];
  if (anker) {
    geladen = ladungenZwischen(ladungen, anbieter, Date.parse(anker.zeit));
    if (anker.art === 'leer' && geladen === 0) return undefined; // leer und noch nicht aufgeladen — meldet der Wächter
    seit = anker.zeit; start = anker.betrag; grundlage = anker.art === 'leer' ? 'leer-ereignis' : 'kontostand';
  } else {
    const letzte = eigene[eigene.length - 1];
    if (!letzte) return undefined;
    seit = letzte.zeit; geladen = letzte.guthaben; start = 0; grundlage = 'letzte-ladung';
  }
  const verbraucht = Math.round(kostenSeit(seit) * faktor * 100) / 100;
  const rest = Math.round((start + geladen - verbraucht) * 100) / 100;
  const proStunde = verbrauchProStunde * faktor;
  return { anbieter, rest, geladen, verbraucht, seit, grundlage, start, faktor, ...(proStunde > 0 ? { stundenRest: Math.max(0, rest) / proStunde } : {}) };
}

/**
 * v1727 — Korrekturfaktor aus zwei bekannten Ständen: tatsächlicher Verbrauch (Start + Ladungen − neuer Stand) geteilt durch den
 * gemessenen. Nur bei genug Verbrauch (≥ 2 $), begrenzt auf 1…2; mit dem bisherigen Faktor geglättet.
 */
export function neuerFaktor(vorher: Anker, neu: { betrag: number; zeit: string }, ladungen: Ladung[], anbieter: GuthabenAnbieter, gemessen: number, alterFaktor = 1): number {
  const tatsaechlich = vorher.betrag + ladungenZwischen(ladungen, anbieter, Date.parse(vorher.zeit), Date.parse(neu.zeit)) - neu.betrag;
  if (gemessen < 2 || tatsaechlich <= 0) return alterFaktor;
  const f = Math.min(2, Math.max(1, tatsaechlich / gemessen));
  return Math.round(((alterFaktor === 1 ? f : (f + alterFaktor) / 2)) * 1000) / 1000;
}

/** Warnen, wenn das Guthaben beim aktuellen Verbrauch weniger als `stunden` reicht oder unter `mindestUsd` liegt */
export function warnen(s: Schaetzung, stunden = 12, mindestUsd = 3): boolean {
  return s.rest < mindestUsd || (s.stundenRest !== undefined && s.stundenRest < stunden);
}

/** USD netto → Euro brutto (MwSt.) zum Kurs USD je EUR (EZB) */
export function bruttoEur(usd: number, usdJeEur: number, mwst = MWST): number {
  return Math.round((usd * (1 + mwst) / usdJeEur) * 100) / 100;
}

export function warnText(s: Schaetzung, usdJeEur?: number): string {
  const name = s.anbieter === 'openai' ? 'OpenAI' : 'Anthropic';
  const reicht = s.stundenRest !== undefined ? `, reicht beim Verbrauch der letzten 24 h noch etwa ${s.stundenRest < 1 ? 'unter 1' : Math.round(s.stundenRest)} h` : '';
  const basis = s.grundlage === 'kontostand' ? `ab deinem genannten Stand ${s.start.toFixed(2)} $` : s.grundlage === 'leer-ereignis' ? 'seit dem letzten leeren Stand' : 'nur aus der letzten Ladung (früherer Rest unbekannt)';
  const faktor = s.faktor > 1 ? `, Verbrauch inkl. Korrektur ×${s.faktor.toFixed(2)} für nicht gemessene Nutzung` : '';
  const eur = usdJeEur ? ` (Aufladen z. B. 50 $ ≈ ${bruttoEur(50, usdJeEur).toFixed(2)} € brutto)` : '';
  return `💳 ${name}-Guthaben geschätzt noch ${s.rest.toFixed(2)} $${reicht} — geladen ${s.geladen.toFixed(2)} $, verbraucht ${s.verbraucht.toFixed(2)} $ (${basis}${faktor}). Bitte aufladen oder Auto-Aufladung prüfen${eur}. Aktuellen Stand nennen mit z. B. „${name} Guthaben 12,34“.`;
}

/** v1727 — „OpenAI Guthaben 2,07“ / „Guthaben Anthropic: 13.94 $“ → Kontostand (deterministisch, ohne Modell) */
export function guthabenEingabe(text: string): { anbieter: GuthabenAnbieter; betrag: number } | undefined {
  const t = (text ?? '').trim();
  const m = /^(?:guthaben\s+(openai|anthropic)|(openai|anthropic)[\s-]*guthaben)\s*[:=]?\s*\$?\s*(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:\$|usd)?\.?$/i.exec(t);
  if (!m) return undefined;
  return { anbieter: (m[1] ?? m[2])!.toLowerCase() as GuthabenAnbieter, betrag: Number.parseFloat(m[3]!.replace(',', '.')) };
}

/** v1727 — EZB-Referenzkurs USD je EUR aus eurofxref-daily.xml */
export function leseEzbKurs(xml: string): number | undefined {
  const m = /currency=['"]USD['"]\s+rate=['"]([\d.]+)['"]/.exec(xml);
  const k = m ? Number.parseFloat(m[1]!) : NaN;
  return Number.isFinite(k) && k > 0.5 && k < 3 ? k : undefined;
}
