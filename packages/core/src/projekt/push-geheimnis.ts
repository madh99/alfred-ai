import { fundZeile, type GeheimnisFund } from './geheimnis-suche.js';

/** v2070 — Meldungen und Karte zur Geheimnis-Suche vor dem Push. Nie mit dem gefundenen Wert: das Gerät schickt ihn gar nicht. */

/** Funde aus der Antwort des Geräts lesen (fremde Daten: nur gültige Einträge, gekürzt, einzeilig). */
export function pushFunde(data: unknown, feld: 'geheimnisse' | 'verdacht'): GeheimnisFund[] {
  const roh = (data as Record<string, unknown> | undefined)?.[feld];
  if (!Array.isArray(roh)) return [];
  const text = (v: unknown, n: number) => String(v ?? '').replace(/[\r\n\t`*]+/g, ' ').slice(0, n);
  return roh.slice(0, 50).flatMap((x) => {
    const e = x as Partial<GeheimnisFund> | null;
    if (!e || typeof e.fingerabdruck !== 'string' || !/^[0-9a-f]{16}$/.test(e.fingerabdruck)) return [];
    return [{ regel: text(e.regel, 60), datei: text(e.datei, 200), zeile: Number(e.zeile) || 1, fingerabdruck: e.fingerabdruck, sperrt: feld === 'geheimnisse' }];
  });
}

const liste = (funde: GeheimnisFund[], n = 10): string => funde.slice(0, n).map(f => `• ${fundZeile(f)}`).join('\n') + (funde.length > n ? `\n… und ${funde.length - n} weitere` : '');

export function pushAngehaltenText(funde: GeheimnisFund[], karte: boolean): string {
  return `🔒 Nicht gepusht: mögliche Geheimnisse im Code gefunden.\n${liste(funde)}\n${karte ? 'Ist es kein Geheimnis, gib die Stellen in der Bestätigung frei, dann hole ich den Push nach.' : 'Die Rückfrage dazu konnte ich nicht stellen; der nächste Push prüft neu.'} Ist es echt, muss es aus dem Code und aus den noch nicht gepushten Commits heraus.`;
}

export function pushKarteText(projekt: string, funde: GeheimnisFund[]): string {
  return `🔒 ${projekt}: Push angehalten, mögliche Geheimnisse im Code.\n${liste(funde)}\nTrotzdem pushen? „Ja“ nur, wenn das keine echten Zugangsdaten sind. Diese Werte werden für das Projekt dann nicht mehr gemeldet.`;
}

export function pushVerdachtText(funde: GeheimnisFund[]): string {
  return `🔎 Bitte ansehen, ob das Zugangsdaten sind (gepusht wurde trotzdem):\n${liste(funde, 5)}`;
}
