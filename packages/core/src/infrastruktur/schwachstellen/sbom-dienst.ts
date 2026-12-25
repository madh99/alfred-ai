/**
 * v2040 — Stücklisten beschaffen, aufbewahren und bewerten. Dateien unter <Daten>/sbom: je Image-ID eine (unveränderlich), je Host eine
 * (wöchentlich neu). Scheitert die Erneuerung, gilt die ältere Stückliste weiter — mit Datum und Grund benannt, nie still.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TRIVY_IMAGE } from './trivy.js';
import { HOST_SBOM_ALTER_MS, TRIVY_BIN_SHA256, trivySbomArgumente, type SbomAuftrag, type SbomErgebnis } from './sbom.js';

export interface SbomDienstDeps {
  ordner: string;
  /** Stückliste am Host erzeugen (Fernzugriff) */
  erzeugen: (host: string, programm: string, auftrag: SbomAuftrag) => Promise<SbomErgebnis>;
  /** Image-ID (sha256:…) des laufenden Containers */
  imageId: (host: string, container: string) => Promise<string>;
  /** `docker <argumente>` auf dem Alfred-Server → Standardausgabe */
  docker: (args: string[]) => Promise<string>;
  jetzt?: () => number;
}
export interface SbomScan { jsons: Array<{ ziel: string; json: string }>; hinweise: string[]; veraltet?: boolean }
interface Ablage { erstellt: string; listen: Array<{ ziel: string; json: string }>; hinweise: string[] }

const summe = (datei: string) => new Promise<string>((ok, nein) => { const h = createHash('sha256'); createReadStream(datei).on('data', d => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', nein); });
const tag = (iso: string) => new Date(iso).toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna' });

export class SbomDienst {
  private programmLaeuft?: Promise<string>;
  constructor(private readonly d: SbomDienstDeps) {}
  private get jetzt() { return this.d.jetzt?.() ?? Date.now(); }

  /** Trivy-Programm aus dem gepinnten Image holen; gilt nur mit der erwarteten Prüfsumme */
  private programm(): Promise<string> {
    this.programmLaeuft ??= (async () => {
      const ziel = path.join(this.d.ordner, 'trivy');
      await mkdir(this.d.ordner, { recursive: true, mode: 0o700 });
      if (await summe(ziel).catch(() => '') === TRIVY_BIN_SHA256) return ziel;
      const id = (await this.d.docker(['create', TRIVY_IMAGE])).trim().split(/\s+/).pop() ?? '';
      if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('Scan-Programm nicht aus dem Trivy-Image lesbar');
      try { await rm(ziel, { force: true }); await this.d.docker(['cp', `${id}:/usr/local/bin/trivy`, ziel]); }
      finally { await this.d.docker(['rm', id]).catch(() => undefined); }
      if (await summe(ziel) !== TRIVY_BIN_SHA256) { await rm(ziel, { force: true }); throw new Error('Prüfsumme des Scan-Programms stimmt nicht'); }
      return ziel;
    })().catch(e => { this.programmLaeuft = undefined; throw e; });
    return this.programmLaeuft;
  }

  private async lesen(name: string): Promise<Ablage | undefined> {
    try { const a = JSON.parse(await readFile(path.join(this.d.ordner, name), 'utf8')) as Ablage; return Array.isArray(a.listen) && Number.isFinite(Date.parse(a.erstellt)) ? a : undefined; } catch { return undefined; }
  }
  private async schreiben(name: string, inhalt: string): Promise<string> {
    const ziel = path.join(this.d.ordner, name);
    await mkdir(this.d.ordner, { recursive: true, mode: 0o700 });
    await writeFile(`${ziel}.neu`, inhalt, { mode: 0o600 }); await rename(`${ziel}.neu`, ziel);
    return ziel;
  }
  private async holen(name: string, host: string, auftrag: SbomAuftrag): Promise<Ablage> {
    const e = await this.d.erzeugen(host, await this.programm(), auftrag);
    const a: Ablage = { erstellt: new Date(this.jetzt).toISOString(), listen: e.listen, hinweise: e.hinweise };
    await this.schreiben(name, JSON.stringify(a));
    return a;
  }
  private async bewerten(a: Ablage): Promise<SbomScan['jsons']> {
    const aus: SbomScan['jsons'] = [];
    for (const l of a.listen) {
      const datei = await this.schreiben(`bewertung-${createHash('sha256').update(l.json).digest('hex').slice(0, 24)}.json`, l.json);
      try { aus.push({ ziel: l.ziel, json: await this.d.docker(trivySbomArgumente(datei)) }); } finally { await rm(datei, { force: true }); }
    }
    return aus;
  }

  async image(host: string, container: string): Promise<SbomScan> {
    const id = (await this.d.imageId(host, container)).trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(id)) throw new Error('Image-ID des Containers nicht lesbar');
    const name = `image-${id.slice(7)}.json`;
    const a = await this.lesen(name) ?? await this.holen(name, host, { art: 'image', container });
    if (!a.listen.length) throw new Error('leere Stückliste');
    return { jsons: await this.bewerten(a), hinweise: a.hinweise };
  }

  async host(host: string): Promise<SbomScan> {
    if (!/^[\w.-]{1,80}$/.test(host)) throw new Error('ungültiger Hostname');
    const name = `host-${host}.json`;
    let a = await this.lesen(name); const hinweise: string[] = []; let veraltet = false;
    if (!a || this.jetzt - Date.parse(a.erstellt) > HOST_SBOM_ALTER_MS) {
      try { a = await this.holen(name, host, { art: 'host' }); } catch (e) {
        if (!a) throw e;
        veraltet = true; hinweise.push(`Stückliste vom ${tag(a.erstellt)} — Erneuerung gescheitert: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    return { jsons: await this.bewerten(a), hinweise: [...hinweise, ...a.hinweise], ...(veraltet ? { veraltet } : {}) };
  }
}
