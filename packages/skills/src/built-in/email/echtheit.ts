/**
 * v2018 — Echtheit des Absenders aus dem Prüfergebnis des empfangenden Mailservers (Authentication-Results, RFC 8601).
 * Die From-Adresse allein ist fälschbar. Gewertet wird nur die oberste Kopfzeile: Sie stammt vom letzten, eigenen Server;
 * weiter unten stehende kann der Absender selbst mitgeschickt haben.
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

/** Kopfzeilen „Authentication-Results“ aus dem Rohtext einer Mail (nur Kopfbereich, Fortsetzungszeilen zusammengefasst) */
export function authResultsAusRoh(roh: string): string[] {
  const kopf = roh.slice(0, 200_000).split(/\r?\n\r?\n/, 1)[0]!.replace(/\r?\n[ \t]+/g, ' ');
  return kopf.split(/\r?\n/).filter(z => /^authentication-results:/i.test(z)).map(z => z.slice(z.indexOf(':') + 1).trim());
}
