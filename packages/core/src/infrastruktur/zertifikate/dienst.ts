/**
 * v2059 — Zertifikatsdienst: stellt Zertifikate per DNS-01 aus, legt sie am Ziel ab und hält sie gültig. Der DNS-Zugang und die
 * Ausstellung bleiben auf dem Alfred-Server; das Ziel bekommt nur Kette und Schlüssel. Je Zertifikat ein Ordner unter data/zertifikate.
 */
import { createPrivateKey, type KeyObject } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ACME_PRODUKTION, ACME_TEST, erneuerungFaellig, neuerSchluessel, pruefeKette, stelleAus, type AcmeDeps, type ZertStand } from './acme.js';
import type { Auffaelligkeit } from '../bericht.js';

export interface ZertZiel { zugang: string; ordner: string; uid: number; container?: string; adresse?: string }
export interface ZertAkte { name: string; domains: string[]; ziel: ZertZiel; aktiv: boolean; stand?: ZertStand; letzterVersuch?: string; letzterFehler?: string }
export interface ZertGelesen { abgelegt?: string; ausgeliefert?: string }

export interface ZertDeps {
  ordner: string;
  acme: Omit<AcmeDeps, 'konto' | 'verzeichnis'>;
  /** Schlüssel nur über stdin; prüft Hash und Rechte, schaltet erst dann um und lädt den Container neu */
  ablegen: (z: ZertZiel, kette: string, schluessel: string, fingerabdruck: string) => Promise<{ neuGeladen: boolean }>;
  /** Fingerabdruck des abgelegten bzw. (mit Adresse) tatsächlich ausgelieferten Zertifikats */
  gelesen: (z: ZertZiel, domain: string) => Promise<ZertGelesen>;
  entfernen: (z: ZertZiel) => Promise<void>;
  protokoll?: (msg: string, daten: Record<string, unknown>) => void;
}

const NAME = /^[a-z0-9][a-z0-9-]{1,60}$/;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const ZIEL_ORDNER = /^\/srv(\/(?!\.+(\/|$))[\w.-]{1,80}){2,5}$/;

function domainsFehler(l: unknown): string | undefined {
  if (!Array.isArray(l) || !l.length || l.length > 10) return 'domains: Liste mit 1 bis 10 vollständigen Namen';
  const schlecht = l.findIndex(d => typeof d !== 'string' || !DOMAIN.test(d));
  if (schlecht >= 0) return `domains: „${String(l[schlecht]).slice(0, 80)}“ ist kein vollständiger Name in Kleinschreibung (keine Platzhalter-Zertifikate)`;
  return new Set(l).size === l.length ? undefined : 'domains enthält einen Namen doppelt';
}

/** Eingaben prüfen — rein, läuft schon bei der Planung */
export function zertEingabeFehler(input: Record<string, unknown>): string | undefined {
  const aktion = String(input.action ?? '');
  if (aktion === 'status') return undefined;
  if (aktion === 'probe') return domainsFehler(input.domains);
  if (!NAME.test(String(input.name ?? ''))) return 'name: Kurzname des Zertifikats (a–z, 0–9, Bindestrich)';
  if (aktion !== 'einrichten') return undefined;
  const df = domainsFehler(input.domains); if (df) return df;
  if (typeof input.zugang !== 'string' || !input.zugang.trim()) return 'zugang: Fernzugang des Zielrechners fehlt';
  if (!ZIEL_ORDNER.test(String(input.ziel_ordner ?? ''))) return 'ziel_ordner: eigener Ordner unter /srv, mindestens zwei Ebenen (z. B. /srv/dienst/tls)';
  const uid = Number(input.uid ?? 0); if (!Number.isInteger(uid) || uid < 0 || uid > 4_000_000) return 'uid: Benutzernummer, die den Schlüssel lesen darf (0 = root)';
  if (input.container !== undefined && !/^[a-zA-Z0-9][\w.-]{0,120}$/.test(String(input.container))) return 'container: Name des Containers, der neu lädt (SIGHUP)';
  if (input.pruef_adresse !== undefined && !/^\d{1,3}(\.\d{1,3}){3}:\d{2,5}$/.test(String(input.pruef_adresse))) return 'pruef_adresse: IP:Port am Zielrechner, an dem das Zertifikat ausgeliefert wird';
  return undefined;
}

const zielKennung = (z: ZertZiel) => `${z.zugang}:${z.ordner}`;

export class ZertifikatsDienst {
  /** ein Lauf nach dem anderen: Zeitplan und Change dürfen nie gleichzeitig bestellen */
  private schlange: Promise<unknown> = Promise.resolve();
  constructor(private readonly d: ZertDeps) {}
  private nacheinander<T>(f: () => Promise<T>): Promise<T> { const p = this.schlange.then(f, f); this.schlange = p.catch(() => undefined); return p; }

  private ort(name: string, datei: string): string { if (!NAME.test(name)) throw new Error('ungültiger Zertifikatsname'); return path.join(this.d.ordner, name, datei); }
  private async schreibe(datei: string, inhalt: string): Promise<void> {
    await mkdir(path.dirname(datei), { recursive: true, mode: 0o700 }); const teil = `${datei}.neu`;
    await writeFile(teil, inhalt, { mode: 0o600 }); await chmod(teil, 0o600); await rename(teil, datei);
  }
  private async lies(datei: string): Promise<string | undefined> { try { return await readFile(datei, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; } }
  private async kontoSchluessel(test: boolean): Promise<KeyObject> {
    const datei = path.join(this.d.ordner, test ? 'konto-test.pem' : 'konto.pem'); const da = await this.lies(datei); if (da) return createPrivateKey(da);
    const k = neuerSchluessel(); await this.schreibe(datei, k.export({ type: 'pkcs8', format: 'pem' }) as string); return k;
  }

  async akte(name: string): Promise<ZertAkte | undefined> { const t = await this.lies(this.ort(name, 'akte.json')); return t ? JSON.parse(t) as ZertAkte : undefined; }
  private speichere(a: ZertAkte): Promise<void> { return this.schreibe(this.ort(a.name, 'akte.json'), JSON.stringify(a, null, 1)); }
  async akten(): Promise<ZertAkte[]> {
    let namen: string[];
    try { namen = (await readdir(this.d.ordner, { withFileTypes: true })).filter(e => e.isDirectory() && NAME.test(e.name)).map(e => e.name); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
    return (await Promise.all(namen.sort().map(n => this.akte(n)))).filter((a): a is ZertAkte => !!a);
  }

  private async bestelle(domains: string[], test: boolean): Promise<{ kette: string; schluessel: string; stand: ZertStand; aufraeumFehler: string[] }> {
    const k = neuerSchluessel();
    const r = await stelleAus({ ...this.d.acme, verzeichnis: test ? ACME_TEST : ACME_PRODUKTION, konto: await this.kontoSchluessel(test) }, domains, k);
    return { kette: r.kette, schluessel: k.export({ type: 'pkcs8', format: 'pem' }) as string, stand: pruefeKette(r.kette, k, domains), aufraeumFehler: r.aufraeumFehler };
  }

  /** ganzer Weg gegen die Testumgebung: DNS-Zugang, Sichtbarkeit, Bestellung; nichts wird abgelegt, keine Mengenbegrenzung berührt */
  probe(domains: string[]): Promise<{ stand: ZertStand; aufraeumFehler: string[] }> {
    return this.nacheinander(async () => { const { stand, aufraeumFehler } = await this.bestelle(domains, true); return { stand, aufraeumFehler }; });
  }

  private async vorhandenes(a: ZertAkte): Promise<{ kette: string; schluessel: string; stand: ZertStand } | undefined> {
    const [kette, schluessel] = await Promise.all([this.lies(this.ort(a.name, 'kette.pem')), this.lies(this.ort(a.name, 'schluessel.pem'))]);
    if (!kette || !schluessel) return undefined;
    // fremde Namen, abgelaufen oder halb geschrieben → neu bestellen
    try { return { kette, schluessel, stand: pruefeKette(kette, createPrivateKey(schluessel), a.domains) }; } catch { return undefined; }
  }

  private async sichereStand(a: ZertAkte, erzwingen: boolean): Promise<{ neu: boolean; neuGeladen: boolean; aufraeumFehler: string[] }> {
    let z = await this.vorhandenes(a); let neu = false; let aufraeumFehler: string[] = [];
    if (!z || erzwingen || erneuerungFaellig(z.stand)) {
      const b = await this.bestelle(a.domains, false);
      await this.schreibe(this.ort(a.name, 'schluessel.pem'), b.schluessel); await this.schreibe(this.ort(a.name, 'kette.pem'), b.kette);
      ({ aufraeumFehler } = b); z = b; neu = true;
      this.d.protokoll?.('v2059 Zertifikat ausgestellt', { name: a.name, domains: a.domains, bis: b.stand.bis, aussteller: b.stand.aussteller });
    }
    a.stand = z.stand;
    const { neuGeladen } = await this.d.ablegen(a.ziel, z.kette, z.schluessel, z.stand.fingerabdruck);
    delete a.letzterFehler;
    return { neu, neuGeladen, aufraeumFehler };
  }

  einrichten(e: { name: string; domains: string[]; ziel: ZertZiel }): Promise<{ akte: ZertAkte; neu: boolean; neuGeladen: boolean; aufraeumFehler: string[] }> {
    return this.nacheinander(async () => {
      const alt = await this.akte(e.name);
      if (alt?.aktiv && (zielKennung(alt.ziel) !== zielKennung(e.ziel) || alt.domains.join() !== e.domains.join())) throw new Error(`„${e.name}“ gibt es schon mit anderem Ziel oder anderen Namen (${zielKennung(alt.ziel)}, ${alt.domains.join(', ')}) — anderen Namen wählen oder zuerst entfernen`);
      const belegt = (await this.akten()).find(x => x.aktiv && x.name !== e.name && zielKennung(x.ziel) === zielKennung(e.ziel));
      if (belegt) throw new Error(`Zielordner gehört schon zu „${belegt.name}“`);
      // ein noch gültiges Zertifikat mit denselben Namen wird wiederverwendet (höchstens 5 gleiche je Woche bei Let's Encrypt)
      const a: ZertAkte = { name: e.name, domains: e.domains, ziel: e.ziel, aktiv: true, letzterVersuch: new Date().toISOString() };
      const r = await this.sichereStand(a, false);
      await this.speichere(a);
      return { akte: a, ...r };
    });
  }

  erneuern(name: string): Promise<{ akte: ZertAkte; neu: boolean; neuGeladen: boolean; aufraeumFehler: string[] }> {
    return this.nacheinander(async () => {
      const a = await this.akte(name); if (!a?.aktiv) throw new Error(`Kein aktives Zertifikat „${name}“`);
      a.letzterVersuch = new Date().toISOString();
      try { const r = await this.sichereStand(a, true); await this.speichere(a); return { akte: a, ...r }; }
      catch (err) { a.letzterFehler = (err as Error).message.slice(0, 300); await this.speichere(a); throw err; }
    });
  }

  /** Dateien am Ziel weg, keine Verlängerung mehr; Zertifikat und Akte bleiben hier (Wiedereinrichten ohne neue Bestellung) */
  entfernen(name: string): Promise<{ vorhanden: boolean }> {
    return this.nacheinander(async () => {
      const a = await this.akte(name); if (!a) return { vorhanden: false };
      await this.d.entfernen(a.ziel); a.aktiv = false; delete a.letzterFehler; await this.speichere(a); return { vorhanden: true };
    });
  }

  async status(): Promise<Array<ZertAkte & ZertGelesen & { leseFehler?: string }>> {
    return Promise.all((await this.akten()).map(async a => {
      if (!a.aktiv) return a;
      try { return { ...a, ...await this.d.gelesen(a.ziel, a.domains[0]!) }; } catch (e) { return { ...a, leseFehler: (e as Error).message.slice(0, 200) }; }
    }));
  }

  /** täglicher Lauf: Fälliges erneuern, Fehlendes nachliefern, danach am Ziel nachlesen; jede Abweichung wird ein Befund */
  async pflege(jetzt = Date.now()): Promise<{ befunde: Auffaelligkeit[]; geprueft: Set<string>; erneuert: string[]; aktiv: number }> {
    const befunde: Auffaelligkeit[] = []; const geprueft = new Set<string>(); const erneuert: string[] = []; let aktiv = 0;
    for (const { name, ziel } of await this.akten()) {
      geprueft.add(ziel.zugang); // auch entfernte: ihr offener Befund ist damit erledigt
      const a = await this.nacheinander(() => this.pflegeEins(name, jetzt, erneuert));
      if (!a) continue;
      aktiv++;
      if (!a.letzterFehler) continue;
      const tage = a.stand ? Math.floor((Date.parse(a.stand.bis) - jetzt) / 86_400_000) : 0;
      befunde.push({ schwere: tage <= 14 ? 'hoch' : 'mittel', bereich: a.ziel.zugang, kategorie: 'pki', zugang: a.ziel.zugang, schluessel: `pki:${a.ziel.zugang}:le-${name}`,
        text: `Zertifikat ${a.domains.join(', ')} nicht erneuert oder nicht ausgeliefert (noch ${tage} Tage gültig): ${a.letzterFehler}` });
    }
    return { befunde, geprueft, erneuert, aktiv };
  }

  private async pflegeEins(name: string, jetzt: number, erneuert: string[]): Promise<ZertAkte | undefined> {
    const a = await this.akte(name); if (!a?.aktiv) return undefined;
    a.letzterVersuch = new Date(jetzt).toISOString();
    const abweichung = async (): Promise<string | undefined> => {
      const g = await this.d.gelesen(a.ziel, a.domains[0]!); const soll = a.stand?.fingerabdruck;
      if (!soll || g.abgelegt !== soll) return 'am Ziel fehlt das aktuelle Zertifikat';
      return a.ziel.adresse && g.ausgeliefert !== soll ? `${a.ziel.adresse} liefert ${g.ausgeliefert ? 'ein anderes' : 'kein'} Zertifikat aus` : undefined;
    };
    try {
      if (!a.stand || erneuerungFaellig(a.stand, jetzt) || await abweichung()) { if ((await this.sichereStand(a, false)).neu) erneuert.push(name); }
      const rest = await abweichung(); if (rest) throw new Error(rest);
      delete a.letzterFehler;
    } catch (err) { a.letzterFehler = (err as Error).message.replace(/\s+/g, ' ').slice(0, 300); }
    await this.speichere(a); return a;
  }
}
