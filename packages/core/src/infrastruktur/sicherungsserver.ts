/**
 * v2077 — Blick in den Sicherungsserver (Proxmox Backup Server) und Stand der Replikation zwischen den Nodes, beides ohne Modell.
 *
 * Realfall 02.01.2027: Der Stand von sql02 vom 29.11. hatte die Prüfung nicht bestanden, gemeldet wurde das nie. Proxmox zeigt nur, ob eine
 * Sicherung gelaufen ist; ob sie lesbar ist, ob überhaupt geprüft und ob aufgeräumt wird, weiß nur der Sicherungsserver. Gelesen wird mit
 * einem reinen Lesekonto, dessen Passwort im Tresor liegt (Eintrag „<speicher>-alfred-audit“).
 */

export const PBS_LESEKONTO = 'alfred-audit@pbs';
export const pbsTresorName = (storage: string): string => `${storage}-alfred-audit`;

export interface PbsTask { upid: string; worker_type: string; worker_id?: string; starttime: number; endtime?: number; status?: string }
export interface PbsStand { 'backup-type': string; 'backup-id': string; 'backup-time': number; size?: number; verification?: { state?: string; upid?: string } }
export interface PbsDaten { tasks: PbsTask[]; staende: PbsStand[]; gc?: { 'still-bad'?: number }; status?: { total?: number; used?: number; avail?: number } }

type Holen = (url: string, init: RequestInit) => Promise<Response>;
const HOECHSTENS_MS = 30_000;
/** Die Aufgabenliste reicht so weit zurück; ein wöchentlicher Prüflauf liegt sicher darin */
export const AUFGABEN_TAGE = 16;

/** Lesender Zugriff; die Anmeldung (Ticket) gilt zwei Stunden und wird 90 Minuten wiederverwendet */
export class PbsLeser {
  private ticket?: { wert: string; bis: number };
  constructor(private readonly d: { basis: string; datastore: string; passwort: () => Promise<string>; holen: Holen; jetzt?: () => number }) {}
  private uhr(): number { return this.d.jetzt?.() ?? Date.now(); }

  private async anmelden(): Promise<string> {
    if (this.ticket && this.ticket.bis > this.uhr()) return this.ticket.wert;
    const r = await this.d.holen(`${this.d.basis}/api2/json/access/ticket`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(HOECHSTENS_MS),
      body: new URLSearchParams({ username: PBS_LESEKONTO, password: await this.d.passwort() }).toString(),
    });
    if (!r.ok) throw new Error(`Anmeldung am Sicherungsserver: HTTP ${r.status}`);
    const wert = ((await r.json()) as { data?: { ticket?: string } }).data?.ticket;
    if (!wert) throw new Error('Anmeldung am Sicherungsserver ohne Ticket');
    this.ticket = { wert, bis: this.uhr() + 90 * 60_000 };
    return wert;
  }

  private async hole<T>(pfad: string, zweiter = false): Promise<T> {
    const t = await this.anmelden();
    const r = await this.d.holen(`${this.d.basis}/api2/json${pfad}`, { method: 'GET', headers: { Cookie: `PBSAuthCookie=${t}` }, signal: AbortSignal.timeout(HOECHSTENS_MS) });
    if (r.status === 401 && !zweiter) { this.ticket = undefined; return this.hole<T>(pfad, true); }
    if (!r.ok) throw new Error(`Sicherungsserver ${pfad.split('?')[0]}: HTTP ${r.status}`);
    return ((await r.json()) as { data: T }).data;
  }

  async lies(): Promise<PbsDaten> {
    const store = `/admin/datastore/${encodeURIComponent(this.d.datastore)}`;
    const seit = Math.floor(this.uhr() / 1000) - AUFGABEN_TAGE * 86_400;
    await this.anmelden(); // einmal vorab, sonst meldete sich jede parallele Lesung einzeln an
    const aufgaben = (art: string) => this.hole<PbsTask[]>(`/nodes/localhost/tasks?typefilter=${art}&since=${seit}&limit=500`);
    const [pruef, gcLauf, staende, gc, status] = await Promise.all([
      aufgaben('verif'), aufgaben('garbage_collection'), this.hole<PbsStand[]>(`${store}/snapshots`),
      this.hole<PbsDaten['gc']>(`${store}/gc`), this.hole<PbsDaten['status']>(`${store}/status`),
    ]);
    return { tasks: [...(pruef ?? []), ...(gcLauf ?? [])], staende: staende ?? [], ...(gc ? { gc } : {}), ...(status ? { status } : {}) };
  }
}

export interface DefekterStand { gast: string; zeit: number; /** jüngster geprüft guter Stand danach */ ersatz?: number }
export interface PbsLage {
  storage: string; anzahl: number; geprueft: number;
  defekt: DefekterStand[];
  /** nur gesetzt, wenn es ein Befund ist */
  pruefung?: string; aufraeumen?: string;
  belegtProzent?: number;
}

const TAG = 86_400;
const zeitText = (s: number): string => new Date(s * 1000).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const gastVon = (s: PbsStand): string => `${s['backup-type'] === 'ct' ? 'CT' : s['backup-type'] === 'vm' ? 'VM' : s['backup-type']} ${s['backup-id']}`;
const gut = (t: PbsTask): boolean => t.status === 'OK' || /^WARNINGS: \d+$/.test(t.status ?? '');
const neuester = (l: PbsTask[]): PbsTask | undefined => [...l].filter(t => t.endtime).sort((a, b) => b.starttime - a.starttime)[0];

/** Prüfläufe höchstens 9 Tage alt (wöchentlich plus Spielraum), Aufräumen höchstens 3 Tage (täglich plus Ausfall eines Laufs) */
export function pbsLage(storage: string, d: PbsDaten, jetzt: number): PbsLage {
  const s = Math.floor(jetzt / 1000);
  const defekt: DefekterStand[] = d.staende.filter(x => x.verification?.state === 'failed').map(x => {
    const ersatz = Math.max(0, ...d.staende.filter(y => y['backup-type'] === x['backup-type'] && y['backup-id'] === x['backup-id'] && y.verification?.state === 'ok' && y['backup-time'] > x['backup-time']).map(y => y['backup-time']));
    return { gast: gastVon(x), zeit: x['backup-time'], ...(ersatz ? { ersatz } : {}) };
  }).sort((a, b) => a.zeit - b.zeit);

  // Nur der geplante Lauf über den ganzen Datenspeicher zählt; eine Einzelprüfung von Hand belegt keine Regelmäßigkeit
  const pl = neuester(d.tasks.filter(t => t.worker_type === 'verificationjob' || t.worker_type === 'verify'));
  let pruefung: string | undefined;
  if (d.staende.length && !pl) pruefung = `seit mindestens ${AUFGABEN_TAGE} Tagen kein Prüflauf`;
  else if (pl && s - pl.starttime > 9 * TAG) pruefung = `letzter Prüflauf am ${zeitText(pl.starttime)}`;
  // Ein Prüflauf mit defektem Stand endet selbst als Fehler — das steht schon unter „defekt“
  else if (pl && !gut(pl) && !defekt.length) pruefung = `Prüflauf vom ${zeitText(pl.starttime)} gescheitert (${(pl.status ?? '?').slice(0, 160)})`;

  const gcs = d.tasks.filter(t => t.worker_type === 'garbage_collection');
  const g = neuester(gcs);
  let aufraeumen: string | undefined;
  if (d.staende.length && !g) aufraeumen = gcs.length ? undefined : `seit mindestens ${AUFGABEN_TAGE} Tagen kein Aufräumlauf`;
  else if (g && s - g.starttime > 3 * TAG && !gcs.some(t => !t.endtime)) aufraeumen = `letzter Aufräumlauf am ${zeitText(g.starttime)}`;
  else if (g && !gut(g)) aufraeumen = `Aufräumlauf vom ${zeitText(g.starttime)} gescheitert (${(g.status ?? '?').slice(0, 160)})`;
  if (!aufraeumen && Number(d.gc?.['still-bad'] ?? 0) > 0) aufraeumen = `${d.gc!['still-bad']} beschädigte Datenblöcke liegen noch im Datenspeicher`;

  const { used, avail } = d.status ?? {};
  return {
    storage, anzahl: d.staende.length, geprueft: d.staende.filter(x => x.verification?.state === 'ok').length, defekt,
    ...(pruefung ? { pruefung } : {}), ...(aufraeumen ? { aufraeumen } : {}),
    ...(used !== undefined && avail !== undefined && used + avail > 0 ? { belegtProzent: Math.round(used / (used + avail) * 100) } : {}),
  };
}

export const pbsStoerung = (l: PbsLage): boolean => l.defekt.length > 0 || !!l.pruefung || !!l.aufraeumen;
/** kritisch nur, wenn einem Gast ein geprüft guter neuerer Stand fehlt */
export const pbsSchwere = (l: PbsLage): 'critical' | 'medium' => (l.defekt.some(d => !d.ersatz) ? 'critical' : 'medium');
export const pbsTitelAnfang = (storage: string): string => `sicherungsserver: ${storage} `;
export function pbsMeldung(l: PbsLage): string {
  const t: string[] = [];
  if (l.defekt.length) t.push(`${l.defekt.length} ${l.defekt.length === 1 ? 'Sicherungsstand' : 'Sicherungsstände'} defekt (${[...new Set(l.defekt.map(d => d.gast))].slice(0, 6).join(', ')})`);
  if (l.pruefung) t.push('Prüfung der Stände fehlt oder scheitert');
  if (l.aufraeumen) t.push('Aufräumen fehlt oder scheitert');
  return `${l.storage} ${t.join(', ')}`;
}
export function pbsText(l: PbsLage): string {
  const z = l.defekt.map(d => `${d.gast}: Stand vom ${zeitText(d.zeit)} hat die Prüfung nicht bestanden und ist nicht wiederherstellbar. ${d.ersatz ? `Ein neuerer Stand vom ${zeitText(d.ersatz)} ist geprüft und in Ordnung.` : 'Einen neueren geprüften Stand gibt es nicht.'}`);
  if (l.pruefung) z.push(`Prüfung der Stände: ${l.pruefung}.`);
  if (l.aufraeumen) z.push(`Aufräumen: ${l.aufraeumen}.`);
  z.push(`Auf dem Speicher liegen ${l.anzahl} Stände, ${l.geprueft} davon geprüft und in Ordnung${l.belegtProzent !== undefined ? `, belegt sind ${l.belegtProzent} %` : ''}.`);
  const ohne = l.defekt.filter(d => !d.ersatz);
  if (ohne.length) z.push(`Nächster Schritt: ${[...new Set(ohne.map(d => d.gast))].join(', ')} einen neueren Stand am Sicherungsserver prüfen lassen; gibt es keinen, neu sichern.`);
  else if (l.defekt.length) z.push('Nächster Schritt: keiner nötig, der defekte Stand läuft mit der Aufbewahrung aus. Treten weitere auf, den Datenspeicher prüfen.');
  else z.push('Nächster Schritt: den genannten Lauf am Sicherungsserver ansehen.');
  return z.join('\n');
}

export interface ReplikationsZeile { id: string; guest: number; source?: string; target: string; schedule?: string; disable?: number | string; last_sync?: number; last_try?: number; next_sync?: number; fail_count?: number; error?: string; pid?: number }
export interface ReplikationsMangel { id: string; gast: string; von: string; nach: string; grund: string; letzte?: number; laenger24h: boolean }

/**
 * Gestörte Replikation: zweimal in Folge gescheitert oder seit mehr als zwei Stunden überfällig. Ein einzelner Fehlversuch zählt nicht, der
 * nächste Lauf holt ihn nach. Abgeschaltete und noch nie gelaufene Jobs sind kein Befund.
 */
export function replikationsMaengel(zeilen: ReplikationsZeile[], namen: Map<number, string>, jetzt: number): ReplikationsMangel[] {
  const s = jetzt / 1000;
  const out: ReplikationsMangel[] = [];
  for (const z of zeilen) {
    if (String(z.disable ?? '0') === '1') continue;
    const fehler = Number(z.fail_count ?? 0);
    const gelaufen = Number(z.last_try ?? 0) > 0 || Number(z.last_sync ?? 0) > 0;
    const ueber = s - Number(z.next_sync ?? s);
    let grund: string | undefined;
    if (fehler >= 2) grund = `${fehler}-mal in Folge gescheitert${z.error ? `: ${z.error.replace(/\s+/g, ' ').trim().slice(0, 200)}` : ''}`;
    else if (gelaufen && !z.pid && Number(z.next_sync ?? 0) > 0 && ueber > 2 * 3600) grund = `seit ${Math.round(ueber / 3600)} h überfällig`;
    if (!grund) continue;
    const letzte = Number(z.last_sync ?? 0) || undefined;
    out.push({ id: z.id, gast: `${z.guest}${namen.get(z.guest) ? ` ${namen.get(z.guest)}` : ''}`, von: z.source ?? '?', nach: z.target, grund, ...(letzte ? { letzte } : {}), laenger24h: !letzte || s - letzte > TAG });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id, 'de', { numeric: true }));
}
export const REPLIKATION_TITEL = 'replikation: cluster ';
export const replikationsMeldung = (m: ReplikationsMangel[]): string => `cluster ${m.length} ${m.length === 1 ? 'Replikation' : 'Replikationen'} gestört (${m.slice(0, 6).map(x => `${x.gast} → ${x.nach}`).join(', ')}${m.length > 6 ? ', …' : ''})`;
export const replikationsSchwere = (m: ReplikationsMangel[]): 'critical' | 'medium' => (m.some(x => x.laenger24h) ? 'critical' : 'medium');
export const replikationsText = (m: ReplikationsMangel[]): string =>
  `${m.map(x => `${x.gast}: ${x.von} → ${x.nach}, ${x.grund}. Letzter Abgleich: ${x.letzte ? zeitText(x.letzte) : 'noch nie'}.`).join('\n')}\nFällt der Quell-Node aus, startet der Gast am Ziel mit dem letzten abgeglichenen Stand.\nNächster Schritt: Ursache am Quell-Node prüfen (Platz, Erreichbarkeit des Ziels, liegen gebliebene Snapshots).`;
