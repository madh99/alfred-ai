/**
 * v2018 — Echtheit des Absenders aus dem Prüfergebnis des empfangenden Mailservers (Authentication-Results, RFC 8601).
 * Die From-Adresse allein ist fälschbar. Gewertet wird nur die oberste Kopfzeile: Sie stammt vom letzten, eigenen Server;
 * weiter unten stehende kann der Absender selbst mitgeschickt haben.
 * v2019: Nur für Exchange Online (Graph) — dort setzt der Server die oberste Zeile immer selbst. Bei IMAP ist unbekannt, ob der eigene Server
 * überhaupt prüft; die oberste Zeile könnte vom Absender stammen, deshalb meldet der IMAP-Anbieter immer „unbekannt“.
 */
export type Echtheit = 'bestaetigt' | 'abgelehnt' | 'unbekannt';

export function pruefeEchtheit(from: string, authResults: string[]): Echtheit {
  const adresse = from.slice(from.lastIndexOf('<') + 1).replace(/>\s*$/, '').trim().toLowerCase();
  const domain = adresse.slice(adresse.lastIndexOf('@') + 1);
  const oberste = authResults[0];
  if (!oberste || !adresse.includes('@') || !domain) return 'unbekannt';
  const teile = oberste.slice(0, 8_000).replace(/\([^()]*\)/g, ' ').split(';').map(t => t.trim().toLowerCase()).filter(t => t.startsWith('dmarc='));
  if (teile.length !== 1) return teile.length ? 'abgelehnt' : 'unbekannt';
  const ergebnis = /^dmarc=([a-z]+)/.exec(teile[0]!)?.[1];
  if (ergebnis === 'pass') return /\bheader\.from=([^\s;]+)/.exec(teile[0]!)?.[1] === domain ? 'bestaetigt' : 'abgelehnt';
  return ergebnis === 'fail' ? 'abgelehnt' : 'unbekannt';
}
