/**
 * v2075 — Stand der Aktion am Hinweis (Spec „Entscheiden statt Abhaken", Baustein F / E6). Bisher stand am Hinweis nichts
 * davon, ob Alfred die vorgeschlagene Aktion ausgeführt hat, auf eine Bestätigung wartet oder gescheitert ist. Die
 * Verknüpfung läuft über den Vorgang der Aktion (v1179); der Stand wird beim Anzeigen gelesen, nicht gespeichert.
 */
import { gleicherGegenstand } from '../vorgaenge/erinnerung-dublette.js';
import { kennungenAus } from './hinweis-thema.js';

export interface HinweisAktion { vorgang: string; text: string }

/**
 * Zu welchem Hinweis gehört diese Aktion? Gleicher Gegenstand oder gemeinsame Gerätekennung; stammen beide aus demselben Lauf
 * und gibt es dort nur einen Hinweis, gehört sie zu ihm. Im Zweifel keiner (v1361: die erste Aktion hing früher an jedem Hinweis).
 */
export function hinweisZurAktion(aktion: string, hinweise: Array<{ id: string; text: string }>, selberLauf: boolean): string | null {
  if (selberLauf && hinweise.length === 1) return hinweise[0]!.id;
  const gleich = gleicherGegenstand(aktion, hinweise);
  if (gleich) return gleich.id;
  const k = kennungenAus(aktion);
  const treffer = k.size ? hinweise.filter(h => { const x = kennungenAus(h.text); return [...k].some(v => x.has(v)); }) : [];
  return treffer.length === 1 ? treffer[0]!.id : null;
}

const STAND: Record<string, string> = {
  ausgefuehrt: '✅ erledigt', bestaetigt: '✅ von dir bestätigt', zur_bestaetigung: '⏳ wartet auf deine Bestätigung',
  abgelehnt: '✖ von dir abgelehnt', fehlgeschlagen: '⚠ fehlgeschlagen', blockiert: '⛔ nicht erlaubt, nur durch dich', uebersprungen: 'übersprungen',
};

/** Eine Zeile zum Stand einer Aktion. `schritte` jüngste zuerst. */
export function aktionsStand(a: HinweisAktion, schritte: Array<{ art: string; beschreibung: string; ergebnis?: string }>, vorgang?: { status: string; ergebnis?: string } | null): string {
  const s = schritte.find(x => x.beschreibung === a.text && STAND[x.art]);
  if (s) return `${a.text} — ${STAND[s.art]}${s.ergebnis ? ` (${s.ergebnis.slice(0, 160)})` : ''}`;
  if (vorgang?.status === 'erledigt') return `${a.text} — ✅ erledigt${vorgang.ergebnis ? ` (${vorgang.ergebnis.slice(0, 160)})` : ''}`;
  if (vorgang?.status === 'verworfen' || vorgang?.status === 'verfallen') return `${a.text} — nicht ausgeführt${vorgang.ergebnis ? ` (${vorgang.ergebnis.slice(0, 160)})` : ''}`;
  return `${a.text} — vorgeschlagen, noch offen`;
}
