/**
 * v2076 — Proxmox-Sicherungen überwachen. Realfall 02.01.2027: der Sicherungsserver auf pve2 antwortete ab 04:27 nicht mehr, 21 Gäste auf
 * pve3 scheiterten, zwei Läufe auf pve und pve1 hingen sechs Stunden und froren eine laufende VM ein. Gemeldet wurde eine einzige VM (aus
 * der Proxmox-Mail), einsortiert beim Speicherbefund von pve2. Hier ohne Modell: Läufe, Gäste, Server und Alter der letzten vollständigen
 * Sicherung; ein Incident je Sicherungsspeicher mit festem Titelanfang, Ursache aus den Fehlertexten und lesend vom Sicherungsserver.
 */

export interface SicherungsJob { id: string; storage: string; schedule: string; /** Job läuft nur auf diesem Node */ node?: string; all: boolean; vmids: number[]; exclude: number[] }
export interface SicherungsGast { vmid: number; name?: string; node: string }
export interface SicherungsTask { node: string; upid: string; start: number; ende?: number; status?: string; log: string[] }
export interface SicherungsRohdaten {
  /** nur aktive Jobs */
  jobs: SicherungsJob[];
  gaeste: SicherungsGast[];
  tasks: SicherungsTask[];
  /** je Speicher: jüngste VOLLSTÄNDIGE Sicherung je VMID (Unix-Sekunden); fehlt der Speicher, war er nicht lesbar */
  letzte: Record<string, Record<number, number>>;
  server: Record<string, { host: string; port: number; datastore?: string; fingerprint?: string }>;
  /** Nodes, deren Gäste oder Aufgaben nicht lesbar waren — dann wird nichts als erledigt gemeldet */
  unlesbar: string[];
}

export type GastErgebnis = 'ok' | 'fehler' | 'abgebrochen' | 'laeuft';
export interface GastLauf { vmid: number; ergebnis: GastErgebnis; grund?: string }
export interface LaufAuswertung { storage?: string; gaeste: GastLauf[]; fortschritt: string; stillMinuten: number }

const zahlen = (t: unknown): number[] => String(t ?? '').split(/[,;\s]+/).filter(Boolean).map(Number).filter(Number.isInteger);

/** Antwort von /cluster/backup → aktive vzdump-Jobs */
export function jobsAus(roh: Array<Record<string, unknown>>): SicherungsJob[] {
  return roh.filter(j => String(j.enabled ?? '1') !== '0' && (!j.type || j.type === 'vzdump') && j.id && j.storage).map(j => ({
    id: String(j.id), storage: String(j.storage), schedule: String(j.schedule ?? ''), ...(j.node ? { node: String(j.node) } : {}), all: String(j.all ?? '0') === '1', vmids: zahlen(j.vmid), exclude: zahlen(j.exclude),
  }));
}

export const gaesteDesJobs = (j: SicherungsJob, gaeste: SicherungsGast[]): SicherungsGast[] =>
  gaeste.filter(g => (!j.node || g.node === j.node) && (j.all ? !j.exclude.includes(g.vmid) : j.vmids.includes(g.vmid)));

/** Tägliche Zeitpläne („04:00“, „*-*-* 03:30“) dürfen höchstens 30 h alt sein, alles andere 8 Tage */
export function hoechstalterStunden(schedule: string): number {
  return /^(\*-\*-\*\s+)?\d{1,2}:\d{2}(:\d{2})?$/.test(schedule.trim()) ? 30 : 8 * 24;
}

/**
 * Fortschritt ohne Laufzeit. Ein hängender Container-Lauf schreibt jede Minute weiter („processed 60.864 GiB in 13m, …“) — die Zeilenzahl
 * sagt also nichts, der Wert davor schon.
 */
function fortschrittswert(zeile: string): string {
  return zeile.replace(/\bin (\d+[hms]\s*)+/g, '').replace(/,?\s*(read|write): [^,]*/g, '').trim();
}

export function werteLaufAus(t: Pick<SicherungsTask, 'log' | 'ende'>): LaufAuswertung {
  const gaeste = new Map<number, GastLauf>();
  let storage: string | undefined; let offen: number | undefined;
  for (const z of t.log) {
    let m: RegExpMatchArray | null;
    if (!storage && /vzdump\b/.test(z) && (m = z.match(/--storage\s+'?([\w.-]+)/))) storage = m[1];
    if ((m = z.match(/Starting Backup of VM (\d+) \(/))) { offen = Number(m[1]); gaeste.set(offen, { vmid: offen, ergebnis: 'laeuft' }); }
    else if ((m = z.match(/Finished Backup of VM (\d+) \(/))) { gaeste.set(Number(m[1]), { vmid: Number(m[1]), ergebnis: 'ok' }); offen = undefined; }
    else if ((m = z.match(/^ERROR: Backup of VM (\d+) failed - (.*)$/))) { gaeste.set(Number(m[1]), { vmid: Number(m[1]), ergebnis: 'fehler', grund: m[2]!.trim() }); offen = undefined; }
  }
  if (t.ende && offen !== undefined && gaeste.get(offen)?.ergebnis === 'laeuft') {
    gaeste.set(offen, { vmid: offen, ergebnis: 'abgebrochen', grund: [...t.log].reverse().find(z => z.startsWith('ERROR:'))?.slice(7).trim() || 'Lauf endete ohne Abschluss' });
  }
  const werte = t.log.map(z => z.trim()).filter(Boolean);
  const letzter = fortschrittswert(werte.at(-1) ?? '');
  // „in 13m“ am Ende derselben Fortschrittszeile: wie lange steht der Wert schon? (eine Zeile je Minute)
  let gleich = 0;
  if (/^INFO: processed /.test(werte.at(-1) ?? '')) for (let i = werte.length - 2; i >= 0 && fortschrittswert(werte[i]!) === letzter; i--) gleich++;
  return { ...(storage ? { storage } : {}), gaeste: [...gaeste.values()], fortschritt: `${offen ?? '-'}|${letzter}`, stillMinuten: gleich };
}

export type Ursache = 'server' | 'abbruch' | 'platz' | 'gast' | 'sonst';
/** Fehlertext von vzdump → Ursache (Reihenfolge zählt: „command … failed: interrupted by signal“ ist ein Abbruch) */
export function ursacheAus(grund: string): Ursache {
  if (/interrupted by signal|unexpected status|ohne Abschluss/i.test(grund)) return 'abbruch';
  if (/no space left|ENOSPC|out of space|disk quota|not enough space/i.test(grund)) return 'platz';
  if (/backup connect failed|upgrade request timed out|connection (refused|reset|timed out)|error trying to connect|no route to host|broken pipe|connection error/i.test(grund)) return 'server';
  if (/is locked|can't lock|snapshot .*(exists|failed)|qmp|guest-agent/i.test(grund)) return 'gast';
  return 'sonst';
}

const URSACHE_TEXT: Record<Ursache, string> = {
  server: 'Der Sicherungsserver antwortet nicht oder zu langsam', abbruch: 'Der Lauf wurde abgebrochen', platz: 'Kein Platz auf dem Ziel',
  gast: 'Der Gast antwortet nicht oder ist gesperrt', sonst: 'Andere Fehler',
};

export interface SicherungsLage {
  storage: string; jobs: string[]; server?: { host: string; port: number; erreichbar: boolean };
  umfang: number;
  haengend: Array<{ node: string; upid: string; vmid?: number; stunden: number; warum: string }>;
  /** letzter Versuch gescheitert und danach keine vollständige Sicherung */
  gescheitert: Array<{ vmid: number; name?: string; node: string; ursache: Ursache; grund: string; letzte?: number }>;
  /** kein gescheiterter Versuch bekannt, aber die letzte vollständige Sicherung ist zu alt */
  veraltet: Array<{ vmid: number; name?: string; node: string; letzte: number }>;
  inhaltUnlesbar: boolean;
  unlesbareNodes: string[];
  laeuft: boolean;
}

/** Beobachteter Fortschritt je Lauf (UPID) über die Prüfungen hinweg */
export type Fortschritte = Map<string, { wert: string; seit: number }>;
export const STILLSTAND_MS = 20 * 60_000;

/** `erreichbar`: Ergebnis der Erreichbarkeitsprüfung je Speicher; fehlt der Eintrag, gibt es dazu keine Aussage. */
export function sicherungsLagen(d: SicherungsRohdaten, erreichbar: Record<string, boolean>, fortschritte: Fortschritte, jetzt: number): SicherungsLage[] {
  const laeufe = d.tasks.map(t => ({ t, a: werteLaufAus(t) }));
  const aktiv = new Set(laeufe.filter(l => !l.t.ende).map(l => l.t.upid));
  for (const k of [...fortschritte.keys()]) if (!aktiv.has(k)) fortschritte.delete(k);

  const out: SicherungsLage[] = [];
  for (const storage of [...new Set(d.jobs.map(j => j.storage))].sort()) {
    const jobs = d.jobs.filter(j => j.storage === storage);
    const eigene = laeufe.filter(l => l.a.storage === storage).sort((x, y) => x.t.start - y.t.start);
    const srv = d.server[storage];
    const antwortet = erreichbar[storage];
    const lage: SicherungsLage = {
      storage, jobs: jobs.map(j => j.id), umfang: 0, haengend: [], gescheitert: [], veraltet: [], inhaltUnlesbar: !d.letzte[storage], unlesbareNodes: d.unlesbar, laeuft: eigene.some(l => !l.t.ende),
      ...(srv && antwortet !== undefined ? { server: { ...srv, erreichbar: antwortet } } : {}),
    };
    for (const { t, a } of eigene.filter(l => !l.t.ende)) {
      const alt = fortschritte.get(t.upid);
      if (!alt || alt.wert !== a.fortschritt) fortschritte.set(t.upid, { wert: a.fortschritt, seit: jetzt });
      const still = Math.max(jetzt - fortschritte.get(t.upid)!.seit, a.stillMinuten * 60_000);
      const warum = antwortet === false ? 'der Sicherungsserver antwortet nicht' : still >= STILLSTAND_MS ? `seit ${Math.round(still / 60_000)} min kein Fortschritt` : undefined;
      if (warum) {
        const vmid = a.gaeste.find(g => g.ergebnis === 'laeuft')?.vmid;
        lage.haengend.push({ node: t.node, upid: t.upid, ...(vmid !== undefined ? { vmid } : {}), stunden: (jetzt / 1000 - t.start) / 3600, warum });
      }
    }
    // letzter Versuch je Gast, unabhängig davon, ob er aus dem Job oder von Hand kam
    const versuch = new Map<number, GastLauf & { start: number }>();
    for (const { t, a } of eigene) for (const g of a.gaeste) versuch.set(g.vmid, { ...g, start: t.start });
    const gaeste = new Map<number, { g: SicherungsGast; stunden: number }>();
    for (const j of jobs) for (const g of gaesteDesJobs(j, d.gaeste)) {
      const stunden = hoechstalterStunden(j.schedule);
      const da = gaeste.get(g.vmid);
      if (!da || stunden < da.stunden) gaeste.set(g.vmid, { g, stunden });
    }
    lage.umfang = gaeste.size;
    for (const { g, stunden } of [...gaeste.values()].sort((x, y) => x.g.vmid - y.g.vmid)) {
      const letzte = d.letzte[storage]?.[g.vmid];
      const v = versuch.get(g.vmid);
      const kopf = { vmid: g.vmid, ...(g.name ? { name: g.name } : {}), node: g.node };
      if (v && (v.ergebnis === 'fehler' || v.ergebnis === 'abgebrochen') && !(letzte !== undefined && letzte >= v.start)) {
        lage.gescheitert.push({ ...kopf, ursache: ursacheAus(v.grund ?? ''), grund: (v.grund ?? '').slice(0, 300), ...(letzte !== undefined ? { letzte } : {}) });
      } else if (letzte !== undefined && v?.ergebnis !== 'laeuft' && jetzt / 1000 - letzte > stunden * 3600) {
        // noch nie gesichert ist kein Befund: ein neuer Gast kommt beim nächsten Lauf dran, scheitert er dort, steht er oben
        lage.veraltet.push({ ...kopf, letzte });
      }
    }
    out.push(lage);
  }
  return out;
}

/**
 * Störung? Ein Ausfall des Servers ohne laufende Sicherung zählt erst bei der zweiten Prüfung in Folge (Neustart, Update).
 * `ohneServer`: Zahl der aufeinanderfolgenden Prüfungen ohne Antwort.
 */
export function istStoerung(l: SicherungsLage, ohneServer: number): boolean {
  return l.haengend.length > 0 || l.gescheitert.length > 0 || l.veraltet.length > 0 || (l.server?.erreichbar === false && ohneServer >= 2);
}

export const schwereAus = (l: SicherungsLage): 'critical' | 'medium' =>
  l.haengend.length > 0 || l.server?.erreichbar === false || (l.umfang > 0 && (l.gescheitert.length + l.veraltet.length) * 2 >= l.umfang) ? 'critical' : 'medium';

/** fester Anfang von Titel und Alarmtext je Speicher */
export const sicherungTitelAnfang = (storage: string): string => `sicherung: ${storage} `;
export function sicherungsMeldung(l: SicherungsLage): string {
  const teile: string[] = [];
  if (l.server?.erreichbar === false) teile.push('Server antwortet nicht');
  if (l.haengend.length) teile.push(`${l.haengend.length} ${l.haengend.length === 1 ? 'Lauf hängt' : 'Läufe hängen'} (${l.haengend.map(h => h.node).join(', ')})`);
  if (l.gescheitert.length) teile.push(`${l.gescheitert.length} von ${l.umfang} Gästen gescheitert`);
  if (l.veraltet.length) teile.push(`${l.veraltet.length} von ${l.umfang} Gästen ohne aktuelle Sicherung`);
  return `${l.storage} ${teile.join(', ')}`;
}
export const sicherungTitel = (l: SicherungsLage): string => `sicherung: ${sicherungsMeldung(l)}`.slice(0, 200);

const gastText = (g: { vmid: number; name?: string }): string => `${g.vmid}${g.name ? ` ${g.name}` : ''}`;
const zeitText = (s: number): string => new Date(s * 1000).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Vollständiger Text für Incident und Meldung: alle betroffenen Gäste, nach Ursache gruppiert */
export function sicherungsText(l: SicherungsLage): string {
  const z: string[] = [];
  if (l.server?.erreichbar === false) z.push(`Sicherungsserver ${l.server.host}:${l.server.port} antwortet nicht.`);
  for (const h of l.haengend) z.push(`Lauf auf ${h.node} hängt${h.vmid !== undefined ? ` bei VM ${h.vmid}` : ''} (läuft seit ${h.stunden.toFixed(1)} h, ${h.warum}).`);
  if (l.haengend.length) z.push('Ein hängender Lauf kann die betroffene VM einfrieren.');
  for (const u of ['server', 'abbruch', 'platz', 'gast', 'sonst'] as Ursache[]) {
    const g = l.gescheitert.filter(x => x.ursache === u);
    if (g.length) z.push(`${URSACHE_TEXT[u]} (${g.length}): ${g.map(gastText).join(', ')}.${u === 'sonst' || u === 'gast' ? ` Beispiel: ${g[0]!.grund.slice(0, 200)}` : ''}`);
  }
  if (l.veraltet.length) z.push(`Letzte vollständige Sicherung zu alt (${l.veraltet.length}): ${l.veraltet.map(g => `${gastText(g)} (${zeitText(g.letzte)})`).join(', ')}.`);
  const ohne = l.gescheitert.filter(g => g.letzte === undefined);
  if (l.inhaltUnlesbar) z.push('Die vorhandenen Sicherungen sind gerade nicht lesbar, ältere Stände also nicht bestätigt.');
  else if (ohne.length) z.push(`Ganz ohne vollständige Sicherung: ${ohne.map(gastText).join(', ')}.`);
  else if (l.gescheitert.length) z.push(`Jeder gescheiterte Gast hat eine ältere vollständige Sicherung (älteste vom ${zeitText(Math.min(...l.gescheitert.map(g => g.letzte!)))}).`);
  if (l.unlesbareNodes.length) z.push(`Ohne Aussage, weil nicht lesbar: ${l.unlesbareNodes.join(', ')}.`);
  return z.join('\n');
}

/** Nächster Schritt je Ursache — ohne Modell */
export function sicherungsVorschlag(l: SicherungsLage): string {
  const u = new Set(l.gescheitert.map(g => g.ursache));
  if (l.haengend.length) return 'Nächster Schritt: hängende Läufe beenden, damit die VMs wieder arbeiten, dann den Sicherungsserver wieder in Gang bringen. Reste (Sperren, lokale Snapshots, unvollständige Stände) danach aufräumen.';
  // v2077 — Server antwortet wieder: nichts mehr „in Gang bringen“
  if (l.server?.erreichbar === true && u.has('server')) return 'Der Sicherungsserver antwortet wieder. Der nächste geplante Lauf holt die Sicherungen nach; früher geht es mit einer Probesicherung.';
  if (l.server?.erreichbar === false || u.has('server')) return 'Nächster Schritt: Sicherungsserver prüfen und wieder in Gang bringen, danach eine Probesicherung.';
  if (u.has('platz')) return 'Nächster Schritt: Platz auf dem Sicherungsspeicher schaffen (Aufbewahrung, Garbage Collection). Sicherungen werden nie automatisch gelöscht.';
  if (u.has('abbruch')) return 'Nächster Schritt: Reste des abgebrochenen Laufs prüfen (Sperren, Snapshots „vzdump“), der nächste geplante Lauf holt die Sicherung nach.';
  if (l.gescheitert.length) return 'Nächster Schritt: die genannten Gäste einzeln prüfen, danach eine Probesicherung.';
  return 'Nächster Schritt: prüfen, warum der geplante Lauf nicht stattgefunden hat.';
}

/** Lesende Befehle auf dem Sicherungsserver (stehen alle auf der Leseliste) */
export const SERVER_LESEN = { kernel: 'journalctl -k -p warning --since -12h --no-pager', prozesse: 'ps aux', last: 'cat /proc/loadavg' } as const;

/** Kernel-Meldungen und blockierte Prozesse → Zeilen für den Incident; nichts Auffälliges → das sagen */
export function serverBefund(name: string, roh: { kernel?: string; prozesse?: string; last?: string }, fehler: string[] = []): string {
  const z: string[] = [];
  const kern = [...new Set((roh.kernel ?? '').split('\n').map(x => x.trim()).filter(x =>
    /\bOops\b|BUG:|kernel panic|general protection fault|blocked for more than|I\/O error|Out of memory|oom-kill|Machine check|Hardware Error|writeback stall|PANIC at/i.test(x)))];
  if (kern.length) z.push(`Kernel (${kern.length} auffällige Zeilen): ${kern.slice(0, 5).map(x => x.slice(0, 200)).join(' | ')}`);
  const blockiert = (roh.prozesse ?? '').split('\n').slice(1).map(x => x.trim().split(/\s+/)).filter(s => /^D/.test(s[7] ?? '')).map(s => s.slice(10).join(' ').slice(0, 60));
  if (blockiert.length) z.push(`Blockierte Prozesse (${blockiert.length}): ${[...new Set(blockiert)].slice(0, 6).join(', ')}`);
  if (roh.last) z.push(`Last: ${roh.last.trim().split(/\s+/).slice(0, 3).join(' ')}`);
  if (fehler.length) z.push(`Nicht lesbar: ${fehler.join('; ')}`);
  if (!kern.length && !blockiert.length && !fehler.length) z.push('Keine auffälligen Kernelmeldungen, keine blockierten Prozesse.');
  return `Auf ${name} nachgesehen: ${z.join('\n')}`;
}

export interface SicherungsIncident { id: string; title: string }
export interface SicherungsAbgleich {
  neu: Array<{ l: SicherungsLage; titel: string; schwere: 'critical' | 'medium'; text: string }>;
  fortschreiben: Array<{ id: string; l: SicherungsLage; titel: string; schwere: 'critical' | 'medium'; text: string }>;
  erledigen: Array<{ id: string; storage: string; text: string }>;
}

/** Erledigt erst, wenn belegt: Server antwortet, kein Lauf aktiv, Inhalt lesbar und kein Gast offen. Ohne Aussage bleibt der Incident. */
export function sicherungsAbgleich(lagen: SicherungsLage[], offen: SicherungsIncident[], ohneServer: Map<string, number>): SicherungsAbgleich {
  const out: SicherungsAbgleich = { neu: [], fortschreiben: [], erledigen: [] };
  for (const l of lagen) {
    const n = l.server?.erreichbar === false ? (ohneServer.get(l.storage) ?? 0) + 1 : 0;
    ohneServer.set(l.storage, n);
    const inc = offen.find(i => i.title.startsWith(sicherungTitelAnfang(l.storage)));
    if (istStoerung(l, n)) {
      const e = { l, titel: sicherungTitel(l), schwere: schwereAus(l), text: `${sicherungsText(l)}\n\n${sicherungsVorschlag(l)}` };
      if (!inc) out.neu.push(e);
      else if (inc.title !== e.titel) out.fortschreiben.push({ id: inc.id, ...e });
    } else if (inc && !l.laeuft && !l.inhaltUnlesbar && !l.unlesbareNodes.length && l.server?.erreichbar !== false) {
      out.erledigen.push({ id: inc.id, storage: l.storage, text: `Alle ${l.umfang} Gäste auf ${l.storage} haben wieder eine aktuelle vollständige Sicherung.` });
    }
  }
  return out;
}
