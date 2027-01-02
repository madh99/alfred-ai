/**
 * v2075 — Ein Thema, eine Meldung (Spec Jarvis V6 „eine Meldung je Gegenstand").
 *
 * Realfall 23.12.–01.01.: 346 offene Hinweise, derselbe Gegenstand in immer neuen Worten („pve2 Backup-Speicher zu 92 %
 * belegt" / „Speicher pve2: /backup/store …"), weil die Wiederholungssperre (v1360) mindestens zwei Anker verlangt,
 * Gerätenamen wie `pve2` keine Anker waren und sie nur 48 h zurückblickt. Hier zählt der Gegenstand (Gerätekennung oder
 * Hausanlage) zusammen mit dem Aspekt (Speicher, Platte, Ausfall …). Deterministisch, für jedes Modell gleich.
 * Ohne erkannten Gegenstand oder Aspekt gibt es kein Thema — freie Information bleibt unverändert.
 * Ein Sammelhinweis gilt nur dann als bekannt, wenn JEDES Paar aus Gegenstand und Aspekt schon gemeldet wurde: ein neuer
 * Server in der Aufzählung geht sonst unter.
 */
import { istMetaText, istThemenWiederholung, punkteAus } from './hinweis-pruefung.js';
import { kategorieAus } from '../vorgaenge/kategorie.js';

/** Nach so vielen Tagen darf ein unverändertes Thema noch einmal erinnern. */
export const THEMA_ERINNERUNG_TAGE = 7;
/** Fast voller Speicher (ab THEMA_KRITISCH_PROZENT) erinnert täglich. */
export const THEMA_KRITISCH_PROZENT = 95;
/** Ab so vielen Prozentpunkten mehr gilt ein Füllstand als verschlechtert. */
export const THEMA_SCHLIMMER_PROZENT = 3;

/** Rauch, Wasser, Gas, Einbruch: nie als Wiederholung sperren, nie deckeln (Owner-Grenze v2039). */
const SICHERHEIT = /\b(rauch\w*|feuer\w*|brand(?!en)\w*|kohlenmonoxid|co-(melder|alarm|warn)\w*|gas(alarm|leck|melder|austritt)\w*|wasser(alarm|leck|melder|schaden|austritt|rohr)\w*|leck(age)?|überschwemm\w*|einbruch\w*|sabotage\w*|alarmanlage\w*|hausalarm)\b/i;
export function istSicherheitsHinweis(text: string): boolean { return SICHERHEIT.test(text); }

/** Hausanlagen ohne Gerätekennung. Reihenfolge ohne Bedeutung, mehrere möglich. */
const ANLAGEN: Array<[string, RegExp]> = [
  ['hausbatterie', /\b(hausbatterie\w*|hausakku\w*|heimspeicher\w*)\b/i],
  ['pv', /\b(pv|photovoltaik\w*|balkon-?pv|pv-(anlage|ertrag|leistung|erzeugung)\w*|wechselrichter\w*)\b/i],
  ['wallbox', /\bwallbox\w*\b/i],
  ['bmw', /\bbmw\b/i],
  ['kraftwerk', /\bkraftwerke?\b/i],
  ['commvault', /\bcommvault\b/i],
  ['macbook', /\bmacbook\b/i],
  ['ubuntu-vm', /\bubuntu-vm\b/i],
  ['ac-mesh', /\bac[ -]mesh\b/i],
  ['shield', /\bSHIELD\b/],
  ['waschkammerl', /\blichtwaschkammerl\b/i],
];

/** Alle zutreffenden zählen. SMART nur in Großbuchstaben („Smart Home“ ist keine Platte). */
const ASPEKTE: Array<[string, RegExp]> = [
  ['platte', /\b(SMART(?!-)|smartd|[Oo]ffline_?[Uu]ncorrectable\w*|[Pp]lattenfehler\w*|[Ll]esefehler)\b/],
  ['snapshot', /\bsnapshots?\b/i],
  ['anmeldung', /\b(authentifizier\w*|autorisier\w*|anmeldung|re-?auth\w*|token)\b/i],
  ['ausfall', /\b(unavailable|unverfügbar\w*|nicht\s+(mehr\s+)?(verfügbar\w*|erreichbar\w*)|ausgefallen\w*|getrennt|offline|entität(en)?\b.{0,80}\bausfall|ausfall\b.{0,40}\bentität)/i],
  ['ram', /\b(ram|arbeitsspeicher\w*)\b/i],
  ['cpu', /\bcpu\b/i],
  ['speicher', /\b(speicher(platz)?|backup-?speicher|belegt|laufwerk|füllstand|festplattenplatz|(root-)?dateisystem\w*|belegung)\b/i],
  ['ladung', /\b(soc|ladezustand|vollladung|akku(stand)?|ladeleistung|netzladung|netzladefenster)\b/i],
  ['ertrag', /\b(ertrag\w*|tagesertrag|pv-leistung|liefert)\b/i],
  ['antwortzeit', /\b(antwortzeit\w*|latenz\w*|langsam)\b/i],
];

/** Wörter mit Ziffern, die keine Kennung sind (Einheiten, Normen, Kalender). */
const KEINE_KENNUNG = /^(\d+([.,]\d+)?(h|min|s|ms|w|kw|kwh|wh|gb|tb|gib|tib|mb|mib|g|t|v|a|c|x|d|k|st|er|te|ten|uhr)|q[1-4]|h\d|v\d+|co2|ipv[46]|sha256|md5|utf8|e[0-9]+|20\d\d\w*)$/i;

/** Technische Namen mit Ziffern, die kein Gerät bezeichnen. */
const KEIN_GERAET = new Set(['ipv4', 'ipv6', 'office365', 'microsoft365', 'zigbee2mqtt', 'sha256', 'base64', 'utf8']);

/** Gerätekennungen: Buchstaben und Ziffern gemischt (pve2, oled55c69lb, plugsg3, vm120, pgsql-p01) oder Name auf -server/-host bzw. pc-. */
export function kennungenAus(text: string): Set<string> {
  const k = new Set<string>();
  const t = text.toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/\b(vm|ct)[\s-]+(\d{2,4})\b/g, '$1$2');
  const gemischt = (w: string) => /[a-zäöüß]/.test(w) && /\d/.test(w) && !KEINE_KENNUNG.test(w) && !KEIN_GERAET.has(w);
  for (const m of t.matchAll(/[a-zäöüß0-9]+(?:-[a-zäöüß0-9]+)*/g)) {
    const teile = m[0].split('-');
    for (const [i, w] of teile.entries()) {
      if (!gemischt(w) || /^[0-9a-f]{8}$/.test(w)) continue; // 8 Hexzeichen = Vorgangs- oder Erinnerungsnummer
      if (w.length >= 4) k.add(w);
      else if (i > 0 && /^[a-zäöüß]{3,}$/.test(teile[i - 1]!)) k.add(`${teile[i - 1]}-${w}`); // pgsql-p01
    }
  }
  for (const m of t.matchAll(/\b([a-z]+-(?:server|host)|pc-[a-z]+)\b/g)) k.add(m[1]!);
  for (const m of t.matchAll(/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g)) k.add(m[0]); // Entität oder Skill: lauf_pool_netz_energie, web_search
  return k;
}

export interface HinweisThema { paare: Set<string>; prozent?: number }

/** Thema eines Hinweis-Punkts oder null, wenn Gegenstand oder Aspekt fehlt. */
export function themaAus(text: string): HinweisThema | null {
  const aspekte = ASPEKTE.filter(([, r]) => r.test(text)).map(([a]) => a);
  if (aspekte.length === 0) return null;
  const gegenstaende = kennungenAus(text);
  for (const [name, r] of ANLAGEN) if (r.test(text)) gegenstaende.add(name);
  if (gegenstaende.size === 0) return null;
  const paare = new Set<string>();
  for (const g of gegenstaende) for (const a of aspekte) paare.add(`${g}|${a}`);
  const werte = aspekte.includes('speicher') ? [...text.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s?%/g)].map(m => Number(m[1]!.replace(',', '.'))).filter(n => n <= 100) : [];
  return { paare, ...(werte.length ? { prozent: Math.max(...werte) } : {}) };
}

export interface GemeldetesThema extends HinweisThema { am: number }

/**
 * Ist dieser Punkt schon gemeldet? true nur, wenn alle Paare im Erinnerungszeitraum schon vorkamen und der Füllstand seither
 * nicht deutlich gestiegen ist. Sicherheit und Punkte ohne Thema: immer false (zustellen).
 */
export function themaBekannt(text: string, gemeldet: GemeldetesThema[], jetzt: number): boolean {
  if (istSicherheitsHinweis(text)) return false;
  const t = themaAus(text);
  if (!t) return false;
  const tage = (t.prozent ?? 0) >= THEMA_KRITISCH_PROZENT ? 1 : THEMA_ERINNERUNG_TAGE;
  const frisch = gemeldet.filter(g => jetzt - g.am < tage * 86_400_000);
  const bekannt = new Set(frisch.flatMap(g => [...g.paare]));
  for (const p of t.paare) if (!bekannt.has(p)) return false;
  if (t.prozent === undefined) return true;
  const verwandt = frisch.filter(g => g.prozent !== undefined && [...g.paare].some(p => t.paare.has(p)));
  return verwandt.length === 0 || t.prozent < Math.max(...verwandt.map(g => g.prozent!)) + THEMA_SCHLIMMER_PROZENT;
}

/** Themen aller Punkte eines gespeicherten Hinweises. */
export function themenAus(text: string, am: number): GemeldetesThema[] {
  return punkteAus(text).map(p => themaAus(p)).filter((t): t is HinweisThema => !!t).map(t => ({ ...t, am }));
}

export interface OffenerHinweis { id: string; text: string; am: number }

/**
 * Offene Hinweise, die überholt sind: reine Ausgabemarken bzw. Selbstauskünfte und solche, deren Inhalt jüngere offene Hinweise
 * vollständig abdecken (alle Punkte). Der jüngste Stand je Thema bleibt immer offen; Sicherheitshinweise bleiben alle.
 */
export function ueberholteHinweise(offene: OffenerHinweis[]): Array<{ id: string; grund: 'ohne_inhalt' | 'neuerer_stand' }> {
  const weg: Array<{ id: string; grund: 'ohne_inhalt' | 'neuerer_stand' }> = [];
  const paare = new Set<string>();
  const juengerePunkte: string[] = [];
  for (const h of [...offene].sort((a, b) => b.am - a.am)) {
    if (istMetaText(h.text)) { weg.push({ id: h.id, grund: 'ohne_inhalt' }); continue; }
    const punkte = punkteAus(h.text).filter(p => !istMetaText(p));
    const abgedeckt = punkte.length > 0 && !istSicherheitsHinweis(h.text) && punkte.every(p => {
      const t = themaAus(p);
      return t ? [...t.paare].every(x => paare.has(x)) : !!istThemenWiederholung(p, juengerePunkte);
    });
    if (abgedeckt) { weg.push({ id: h.id, grund: 'neuerer_stand' }); continue; }
    for (const p of punkte) { juengerePunkte.push(p); for (const x of themaAus(p)?.paare ?? []) paare.add(x); }
  }
  return weg;
}

/** Vorgabe der Tagesgrenze, wenn der Owner nichts eingestellt hat. */
export const HINWEISE_PRO_TAG = 6;

/** Mensch vor Maschine: kleiner = zuerst (Spec Jarvis, Rangfolge der Vorgangsarten). */
function rang(text: string): number {
  if (istSicherheitsHinweis(text)) return 0;
  const k = kategorieAus(text);
  if (['kalender', 'aufgaben', 'email', 'finanzen', 'reise'].includes(k)) return 1;
  if (['haus', 'energie', 'bmw', 'wetter'].includes(k)) return 2;
  if (['infra', 'itsm'].includes(k)) return 3;
  return 4;
}

/** Teilt Hinweise an der Tagesgrenze: `jetzt` zustellen (Reihenfolge bleibt), `still` nur sammeln. Sicherheit zählt nie gegen die Grenze. */
export function teileNachTagesgrenze(hinweise: string[], heuteSchon: number, grenze: number): { jetzt: string[]; still: string[] } {
  if (grenze <= 0) return { jetzt: hinweise, still: [] };
  const sicher = new Set(hinweise.filter(istSicherheitsHinweis));
  const uebrige = hinweise.filter(h => !sicher.has(h));
  const frei = Math.max(0, grenze - heuteSchon);
  const gewaehlt = new Set([...uebrige].map((h, i) => ({ h, i, r: rang(h) })).sort((a, b) => a.r - b.r || a.i - b.i).slice(0, frei).map(x => x.h));
  return { jetzt: hinweise.filter(h => sicher.has(h) || gewaehlt.has(h)), still: uebrige.filter(h => !gewaehlt.has(h)) };
}
