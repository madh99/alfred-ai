/**
 * v2021 — Webseiten-Wächter (Owner 24.12.): Am 24.12. waren alle Webseiten 1 h 45 min weg, ohne dass Alfred es von sich aus meldete.
 * Ruft jede Minute alle über den Proxy veröffentlichten Domains über ihre öffentliche Adresse auf — unabhängig von Changes, ohne Modell.
 * Gemeldet wird nur, was vorher erreichbar war: dauerhaft defekte Einträge lösen keinen Alarm aus.
 */
import { request } from 'node:https';
import { connect } from 'node:net';

export interface SeitenStand { warOk?: boolean; fehl: number; ausSeit?: string; grund?: string; gemeldet?: boolean }
export interface WaechterStand { seiten: Record<string, SeitenStand>; gruppeGemeldet?: string }
export interface SeitenErgebnis { domain: string; ok: boolean; grund?: string }

/** Viele Seiten gleichzeitig weg: nach zwei Fehlversuchen; eine einzelne (Neustart eines Dienstes) erst nach fünf */
export const FEHL_GRUPPE = 2;
export const FEHL_EINZELN = 5;
export const GRUPPE_AB = 3;
export const ERINNERUNG_MS = 30 * 60_000;
/** Eigener Takt, weil das Job-Register nur alle 10 min läuft; bericht() macht einen Ausfall dort sichtbar */
export const TAKT_MS = 60_000;

/** Öffentliche Domains: keine internen Namen, keine Platzhalter, keine IP-Adressen. */
export function oeffentlicheDomains(namen: string[]): string[] {
  return [...new Set(namen.map(n => n.trim().toLowerCase()))]
    .filter(n => /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(n) && !/\.(?:local|lan|internal|home|arpa)$/.test(n)).sort();
}

const uhr = (iso: string) => new Date(iso).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' });
const dauer = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const liste = (d: string[]) => `${d.slice(0, 12).join(', ')}${d.length > 12 ? ` und ${d.length - 12} weitere` : ''}`;

/** Neuer Stand und fällige Meldungen. Rein, testbar. */
export function bewerteSeiten(alt: WaechterStand, erg: SeitenErgebnis[], jetzt: Date, zusatz = ''): { stand: WaechterStand; meldungen: Array<{ text: string; dringend: boolean }> } {
  const iso = jetzt.toISOString();
  const seiten: Record<string, SeitenStand> = {};
  const zurueck: Array<{ domain: string; seit: string }> = [];
  for (const e of erg) {
    const v = alt.seiten[e.domain] ?? { fehl: 0 };
    if (e.ok) {
      if (v.gemeldet && v.ausSeit) zurueck.push({ domain: e.domain, seit: v.ausSeit });
      seiten[e.domain] = { warOk: true, fehl: 0 };
    } else if (!v.warOk) seiten[e.domain] = { fehl: 0 };
    else seiten[e.domain] = { ...v, fehl: Math.min(v.fehl + 1, FEHL_EINZELN), ausSeit: v.ausSeit ?? iso, ...(e.grund ? { grund: e.grund } : {}) };
  }

  type Eintrag = [string, SeitenStand];
  const meldungen: Array<{ text: string; dringend: boolean }> = [];
  const aus: Eintrag[] = Object.entries(seiten).filter(([, s]) => s.fehl > 0);
  const gemeinsam = aus.filter(([, s]) => s.fehl >= FEHL_GRUPPE);
  const neu = (l: Eintrag[]) => l.filter(([, s]) => !s.gemeldet);
  const seit = (l: Eintrag[]) => l.map(([, s]) => s.ausSeit!).sort()[0]!;
  const gruende = (l: Eintrag[]) => [...new Set(l.map(([, s]) => s.grund ?? 'keine Antwort'))].slice(0, 3).join('; ');
  const gemeldet = (l: Eintrag[]) => { for (const [, s] of l) s.gemeldet = true; };
  const anhang = zusatz ? `\n${zusatz}` : '';
  let gruppeGemeldet = aus.length ? alt.gruppeGemeldet : undefined;

  if (gemeinsam.length >= GRUPPE_AB) {
    const erinnern = !!gruppeGemeldet && jetzt.getTime() - Date.parse(gruppeGemeldet) >= ERINNERUNG_MS;
    if (neu(gemeinsam).length >= GRUPPE_AB || erinnern) {
      const ueberwacht = Object.values(seiten).filter(s => s.warOk).length;
      meldungen.push({ dringend: true, text: `🚨 ${gemeinsam.length} von ${ueberwacht} Webseiten sind ${erinnern ? 'weiterhin ' : ''}von außen nicht erreichbar, seit ${uhr(seit(gemeinsam))}.\nGrund: ${gruende(gemeinsam)}\nBetroffen: ${liste(gemeinsam.map(([d]) => d))}${anhang}` });
      gemeldet(gemeinsam);
      gruppeGemeldet = iso;
    }
  }
  const einzeln = neu(aus).filter(([, s]) => s.fehl >= FEHL_EINZELN);
  if (einzeln.length) {
    meldungen.push({ dringend: true, text: `⚠️ Von außen nicht erreichbar seit ${uhr(seit(einzeln))}: ${liste(einzeln.map(([d]) => d))}\nGrund: ${gruende(einzeln)}${anhang}` });
    gemeldet(einzeln);
  }
  if (zurueck.length) {
    const beginn = Date.parse(zurueck.map(z => z.seit).sort()[0]!);
    meldungen.push({ dringend: false, text: `✅ Wieder erreichbar: ${liste(zurueck.map(z => z.domain))} (Ausfall ${dauer(jetzt.getTime() - beginn)})` });
  }
  return { stand: { seiten, ...(gruppeGemeldet ? { gruppeGemeldet } : {}) }, meldungen };
}

/**
 * Ein Aufruf wie von einem Besucher: Antwort ab dem Status, der Inhalt wird nicht geladen (Ereignis-Ströme enden nie). Unter 500 gilt als
 * erreichbar (Anmeldung, 404). Ein ungültiges oder abgelaufenes
 * Zertifikat zählt als nicht erreichbar, denn so sieht es auch ein Besucher.
 */
export function rufeAuf(domain: string, timeoutMs = 10_000): Promise<SeitenErgebnis> {
  return new Promise(resolve => {
    const req = request({ host: domain, port: 443, path: '/', method: 'GET', servername: domain, agent: false, headers: { 'user-agent': 'Mozilla/5.0 (Erreichbarkeitspruefung)' } });
    const ende = (ok: boolean, grund?: string) => { clearTimeout(t); resolve({ domain, ok, ...(grund ? { grund } : {}) }); req.destroy(); };
    const t = setTimeout(() => ende(false, 'Zeitüberschreitung'), timeoutMs);
    req.on('response', res => {
      const s = res.statusCode ?? 0;
      res.on('error', () => undefined);
      ende(s > 0 && s < 500, s >= 500 ? `HTTP ${s}` : undefined);
    });
    req.on('error', (e: NodeJS.ErrnoException) => ende(false, e.code ?? e.message.slice(0, 80)));
    req.end();
  });
}

const verbindet = (host: string): Promise<boolean> => new Promise(resolve => {
  const s = connect({ host, port: 443 });
  const e = (ok: boolean) => { s.destroy(); resolve(ok); };
  s.setTimeout(4_000, () => e(false));
  s.once('connect', () => e(true));
  s.on('error', () => e(false));
});
/** Hat Alfred selbst Internet? Sonst sagt ein Fehlschlag nichts über die Webseiten. */
export const internetDa = async (): Promise<boolean> => (await Promise.all(['1.1.1.1', '8.8.8.8'].map(verbindet))).some(Boolean);

export interface WebseitenDeps {
  domains(): Promise<string[]>;
  lade(): Promise<WaechterStand>;
  speichere(s: WaechterStand): Promise<void>;
  melde(text: string, dringend: boolean): Promise<void>;
  zusatz?(): Promise<string>;
  rufe?(domain: string): Promise<SeitenErgebnis>;
  internet?(): Promise<boolean>;
  jetzt?(): Date;
}

export class WebseitenWaechter {
  private laeuft = false;
  private zaehler = { laeufe: 0, fehler: 0, ohneInternet: 0 };
  private letzte = { seiten: 0, aus: 0 };
  private fehlertext?: string;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly d: WebseitenDeps) {}

  starte(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.pruefe(); }, TAKT_MS);
    this.timer.unref?.();
  }

  stoppe(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async pruefe(): Promise<void> {
    if (this.laeuft) return;
    this.laeuft = true;
    try {
      const domains = oeffentlicheDomains(await this.d.domains());
      if (!domains.length) throw new Error('keine öffentlichen Domains in der CMDB');
      const rufe = this.d.rufe ?? ((x: string) => rufeAuf(x));
      const erg: SeitenErgebnis[] = [];
      for (let i = 0; i < domains.length; i += 10) erg.push(...await Promise.all(domains.slice(i, i + 10).map(x => rufe(x))));
      if (erg.every(e => !e.ok) && !(await (this.d.internet ?? internetDa)())) { this.zaehler.ohneInternet++; this.zaehler.laeufe++; return; }
      const alt = await this.d.lade();
      const zusatz = erg.some(e => !e.ok && alt.seiten[e.domain]?.warOk) ? await this.d.zusatz?.().catch(() => '') : '';
      const { stand, meldungen } = bewerteSeiten(alt, erg, this.d.jetzt?.() ?? new Date(), zusatz ?? '');
      // Zuerst melden, dann speichern: scheitert die Zustellung, kommt die Meldung beim nächsten Lauf erneut
      for (const m of meldungen) await this.d.melde(m.text, m.dringend);
      if (JSON.stringify(stand) !== JSON.stringify(alt)) await this.d.speichere(stand);
      const werte = Object.values(stand.seiten);
      this.letzte = { seiten: werte.filter(s => s.warOk).length, aus: werte.filter(s => s.fehl > 0).length };
      this.zaehler.laeufe++;
    } catch (err) {
      this.zaehler.fehler++;
      this.fehlertext = (err as Error).message.slice(0, 200);
    } finally { this.laeuft = false; }
  }

  /** Lebenszeichen seit der letzten Abfrage: ohne gelungenen Lauf gilt der Wächter als ausgefallen. */
  bericht(): { ok: boolean; zaehler: Record<string, number>; fehlertext?: string } {
    const z = { ...this.zaehler, ...this.letzte };
    const f = this.fehlertext;
    this.zaehler = { laeufe: 0, fehler: 0, ohneInternet: 0 };
    this.fehlertext = undefined;
    return { ok: z.laeufe > 0, zaehler: z, ...(f ? { fehlertext: f } : {}) };
  }
}
