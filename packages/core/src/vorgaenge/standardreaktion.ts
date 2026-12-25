/**
 * v2039 — Spec „Vom Signal zur Handlung" V4: Alfred wählt beim nächsten Auftreten selbst die Möglichkeit, die der Owner beim
 * Entscheiden festgelegt hat („künftig selbst so machen“). Reine Entscheidung mit Abhängigkeiten, ohne Modell.
 *
 * - Was erlaubt ist, wird bei JEDEM Auftreten neu aus der aktuellen Karte bestimmt (`standardErlaubt`), nicht aus der Regel
 *   geglaubt. Gibt es die Möglichkeit nicht mehr oder ist sie nicht (mehr) erlaubt, bleibt der Vorgang offen und fragt.
 * - Nachprüfung: Ist der Befund einen Tag nach dem selbsttätigen Schließen noch auffällig, fragt Alfred wieder.
 */
import { karteFuer, type KarteBefund } from './karte.js';
import { standardErlaubt, vorgangGegenstand, type StandardWirkung } from './regeln.js';

export const STANDARD_AKTION = 'standardreaktion';
export const STANDARD_ERGEBNIS = 'Standardreaktion: ';
export const NACHPRUEFUNG_MS = 24 * 3_600_000;

export interface StandardRegel { id: string; wirkung: string; herkunft: string; wert?: string }
export interface StandardDeps {
  schliessen(vorgangId: string, ergebnis: string): Promise<void>;
  zurueckstellen(vorgangId: string, bis: string): Promise<void>;
  schritt(vorgangId: string, text: string, params: { regel: string; wirkung: StandardWirkung | 'gefragt' }): Promise<void>;
  /** Hat diese Regel in den letzten 24 h schon untersucht? (ein flatternder Befund darf keine Kette von Modellläufen auslösen) */
  schonUntersucht(regelId: string): Promise<boolean>;
  /** startet die Nur-Lese-Runde im Vorgangsfaden, wartet nicht auf ihr Ende */
  untersuche(vorgangId: string, auftrag: string): void;
}

export async function standardAnwenden(regel: StandardRegel, befund: KarteBefund, vorgangId: string, d: StandardDeps, jetzt = Date.now()): Promise<StandardWirkung | 'gefragt'> {
  const o = regel.wirkung === 'standard_option' && regel.herkunft === 'owner' ? karteFuer(befund).optionen.find(x => x.text === regel.wert) : undefined;
  const w = o ? standardErlaubt({ quelle: befund.quelle, gegenstand: vorgangGegenstand(befund.quelle, befund.gegenstand) }, o) : null;
  if (!o || !w) {
    await d.schritt(vorgangId, `Deine Standardreaktion „${regel.wert ?? '?'}“ passt hier nicht mehr, ich frage wieder.`, { regel: regel.id, wirkung: 'gefragt' });
    return 'gefragt';
  }
  if (w === 'untersuchen') {
    if (await d.schonUntersucht(regel.id)) {
      await d.schritt(vorgangId, 'In den letzten 24 Stunden schon untersucht, kein neuer Lauf.', { regel: regel.id, wirkung: 'gefragt' });
      return 'gefragt';
    }
    await d.schritt(vorgangId, `Nach deiner Regel: ${o.text}. Das Ergebnis steht im Gespräch zum Vorgang.`, { regel: regel.id, wirkung: w });
    d.untersuche(vorgangId, o.auftrag!);
    return w;
  }
  await d.schritt(vorgangId, `Nach deiner Regel selbst erledigt: ${o.text}`, { regel: regel.id, wirkung: w });
  if (w === 'spaeter') await d.zurueckstellen(vorgangId, new Date(jetzt + o.spaeterStunden! * 3_600_000).toISOString());
  else await d.schliessen(vorgangId, `${STANDARD_ERGEBNIS}${o.text}`);
  return w;
}

/** Muss ein selbst geschlossener Vorgang noch einmal vor den Owner? (Befund ist noch offen, das prüft der Aufrufer.) */
export function nachpruefungFaellig(v: { status: string; ergebnis?: string; aktualisiert: string } | null, jetzt = Date.now()): boolean {
  return !!v && v.status === 'erledigt' && !!v.ergebnis?.startsWith(STANDARD_ERGEBNIS) && jetzt - Date.parse(v.aktualisiert) >= NACHPRUEFUNG_MS;
}
