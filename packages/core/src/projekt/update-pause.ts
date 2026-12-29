import { vergleicheVersion } from '../geraete/releases.js';

/**
 * v2057 — Vor dem nächsten Folgeauftrag bekommt ein veraltetes Gerät Zeit für sein Update.
 * Realfall MacBook 28./29.12.: Die Warteschlange startete den nächsten Auftrag Sekunden nach dem vorigen. Der Satellit
 * aktualisiert nur im Leerlauf, fand keinen und blieb über Tage auf der alten Version. Nach sechs Stunden Warten gibt er
 * außerdem auf und versucht es erst beim nächsten Willkommen wieder, deshalb wird er zu Beginn der Pause angestoßen.
 * Die Pause ist begrenzt und gilt je Gerät einmal: ein gescheitertes Update hält die Warteschlange nicht auf.
 */
export const UPDATE_PAUSE_MS = 15 * 60_000;
export const UPDATE_PAUSE_TAKT_MS = 30_000;

export type UpdatePauseErgebnis = 'weiter' | 'anstossen' | 'warten' | 'aufgegeben';

const SATELLIT_VERSION = /^\d+\.\d+\.\d+-jarvis\.\d+$/;

export class UpdatePause {
  private readonly seit = new Map<string, number>();
  private readonly aufgegeben = new Set<string>();

  constructor(private readonly serverVersion: string, private readonly now: () => number = Date.now) {}

  /** `beschaeftigt` = auf dem Gerät läuft noch ein anderes Projekt; das Update käme dann ohnehin nicht an die Reihe. */
  pruefe(g: { id: string; version: string | undefined; beschaeftigt: boolean }): UpdatePauseErgebnis {
    const veraltet = SATELLIT_VERSION.test(this.serverVersion) && SATELLIT_VERSION.test(g.version ?? '') && vergleicheVersion(this.serverVersion, g.version!) > 0;
    if (!veraltet || g.beschaeftigt || this.aufgegeben.has(g.id)) { this.seit.delete(g.id); return 'weiter'; }
    const seit = this.seit.get(g.id);
    if (seit === undefined) { this.seit.set(g.id, this.now()); return 'anstossen'; }
    if (this.now() - seit < UPDATE_PAUSE_MS) return 'warten';
    this.seit.delete(g.id); this.aufgegeben.add(g.id);
    return 'aufgegeben';
  }

  /** Läuft für das Gerät gerade eine Pause? Während des Neustarts ist es nicht verbunden, das Nachrücken muss trotzdem dranbleiben. */
  wartet(id: string): boolean {
    const seit = this.seit.get(id);
    return seit !== undefined && this.now() - seit < UPDATE_PAUSE_MS;
  }
}
