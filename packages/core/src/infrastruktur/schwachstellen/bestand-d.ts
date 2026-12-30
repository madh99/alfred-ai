/**
 * Spec Schwachstellen-Überwachung, Etappe D (v2043) — Stände für die Prüfung einsammeln: Windows/SQL Server, Netzwerkgeräte aus der
 * CMDB, Alfred selbst. Nur lesend und ohne Modell; was nicht lesbar ist, kommt mit Grund zurück und fällt nie still heraus.
 */
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { ps } from '../windows-updates.js';
import { leseMsStand, MS_STAND_SKRIPT, type MsSpeicher } from './microsoft.js';
import { leseAppBestand, leseNpmBestand } from './eigene-software.js';
import type { LaufDeps } from './lauf.js';

type Ausfuehren = (host: string, befehl: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const letzte = (t: string) => t.trim().split(/\r?\n/).slice(-1)[0]!.slice(0, 160);

export const LINUX_SQL_BEFEHL = "dpkg-query -W -f='${Status}|${Version}' mssql-server 2>/dev/null || true";
/** „install ok installed|17.0.4025.3-1“ → 17.0.4025.3; nicht installiert → undefined */
export function leseLinuxSql(t: string): string | undefined {
  const x = t.trim(); if (!/^\S+ \S+ installed\|/.test(x)) return undefined;
  const m = /\|(\d+\.\d+\.\d+\.\d+)(?:-\d+)?$/.exec(x); if (!m) throw new Error('SQL-Server-Paketversion nicht lesbar');
  return m[1];
}

/** `bekannteSql`: SQL-Server-Zeilen des letzten Laufs — ist ihr Host nicht lesbar, bleiben sie mit Grund stehen, statt als entfernt zu gelten */
export async function microsoftBestand(d: { windows: string[]; linux: string[]; ausfuehren: Ausfuehren; aus: (host: string) => boolean; bekannteSql: Array<{ host: string; name: string }> }): Promise<NonNullable<LaufDeps['microsoft']>> {
  const aus: NonNullable<LaufDeps['microsoft']> = [];
  const sqlOffen = (host: string, fehler: string) => { for (const b of d.bekannteSql) if (b.host === host) aus.push({ host, name: b.name, anwendung: 'SQL Server', fehler }); };
  for (const host of d.windows) {
    const kopf = { host, name: 'windows', anwendung: 'Windows' };
    try {
      if (d.aus(host)) throw new Error('VM ist ausgeschaltet');
      const r = await d.ausfuehren(host, ps(MS_STAND_SKRIPT));
      if (r.code !== 0) throw new Error(letzte(r.stderr || r.stdout) || `Exit ${r.code}`);
      const s = leseMsStand(r.stdout);
      aus.push({ ...kopf, stand: s.windows });
      for (const i of s.sql) aus.push({ host, name: `sql-server-${i.instanz.toLowerCase()}`, anwendung: 'SQL Server', stand: { art: 'sql', build: i.build } });
    } catch (e) { const fehler = letzte((e as Error).message); aus.push({ ...kopf, fehler }); sqlOffen(host, fehler); }
  }
  for (const host of d.linux) {
    try {
      const r = await d.ausfuehren(host, LINUX_SQL_BEFEHL); if (r.code !== 0) throw new Error(letzte(r.stderr || r.stdout) || `Exit ${r.code}`);
      const build = leseLinuxSql(r.stdout); if (build) aus.push({ host, name: 'sql-server', anwendung: 'SQL Server', stand: { art: 'sql', build } });
    } catch (e) { sqlOffen(host, letzte((e as Error).message)); }
  }
  return aus;
}

export const GITLAB_BEFEHL = "dpkg-query -W -f='${Package}|${Status}|${Version};' gitlab-ce gitlab-ee 2>/dev/null || true";
/** „gitlab-ce|install ok installed|18.5.0-ce.0;“ → Version und Ausgabe; nicht installiert → undefined */
export function leseGitlab(t: string): { version: string; ausgabe: 'ce' | 'ee' } | undefined {
  for (const zeile of t.split(';')) {
    const m = /^\s*gitlab-(ce|ee)\|\S+ \S+ installed\|(.*)$/.exec(zeile); if (!m) continue;
    const version = /^\d+\.\d+\.\d+/.exec(m[2]!)?.[0]; if (!version) throw new Error('GitLab-Paketversion nicht lesbar');
    return { version, ausgabe: m[1] as 'ce' | 'ee' };
  }
  return undefined;
}

/**
 * v2059 — Realfall 30.12.: GitLab CE 18.5.0 (Omnibus-Paket aus fremder Quelle) fehlte in der Prüfung; gemeldet wurden nur die Pakete der
 * Distribution. Community Edition: Lücken, die NVD nur für die Enterprise-Ausgabe nennt, gelten nicht. `bekannt`: wie `bekannteSql`.
 */
export async function gitlabBestand(d: { linux: string[]; ausfuehren: Ausfuehren; bekannt: string[]; erreichbar: (host: string) => boolean }): Promise<NonNullable<LaufDeps['geraete']>> {
  const aus: NonNullable<LaufDeps['geraete']> = [];
  for (const host of d.linux) {
    const kopf = { host, name: 'gitlab', cpe: ['a:gitlab:gitlab'], erreichbar: d.erreichbar(host) };
    try {
      const r = await d.ausfuehren(host, GITLAB_BEFEHL); if (r.code !== 0) throw new Error(letzte(r.stderr || r.stdout) || `Exit ${r.code}`);
      const g = leseGitlab(r.stdout); if (g) aus.push({ ...kopf, anwendung: g.ausgabe === 'ce' ? 'GitLab CE' : 'GitLab EE', version: g.version, ...(g.ausgabe === 'ce' ? { ohneAusgabe: 'enterprise' } : {}) });
    } catch (e) { if (d.bekannt.includes(host)) aus.push({ ...kopf, anwendung: 'GitLab', fehler: letzte((e as Error).message) }); }
  }
  return aus;
}

interface GeraetAsset { name: string; status: string; sourceSkill?: string; attributes: Record<string, unknown> }
/** UniFi-Konsolen, die NVD als eigenes Produkt führt (Modellkürzel des Controllers) */
const UNIFI_KONSOLEN: Readonly<Record<string, string>> = { UDMPRO: 'o:ui:unifi_dream_machine_pro_firmware' };

export function geraeteBestand(assets: GeraetAsset[]): NonNullable<LaufDeps['geraete']> {
  const aus: NonNullable<LaufDeps['geraete']> = []; const uebrige: string[] = [];
  for (const a of assets.filter(x => x.status === 'active')) {
    const roh = String(a.attributes['version'] ?? ''); const version = /^\d+(\.\d+)+/.exec(roh)?.[0];
    const mehr = version ? { version } : { fehler: 'keine Version in der CMDB' };
    if (a.sourceSkill === 'mikrotik') aus.push({ host: a.name, name: 'routeros', anwendung: 'RouterOS', cpe: ['o:mikrotik:routeros'], ...mehr });
    else if (a.sourceSkill === 'pfsense') aus.push({ host: a.name, name: 'pfsense', anwendung: 'pfSense', cpe: ['a:pfsense:pfsense', 'a:netgate:pfsense'], ...mehr });
    else if (a.sourceSkill === 'unifi') {
      const cpe = UNIFI_KONSOLEN[String(a.attributes['model'] ?? '')];
      if (cpe) aus.push({ host: a.name, name: 'unifi-os', anwendung: 'UniFi OS', cpe: [cpe], ...mehr }); else uebrige.push(`${a.name} ${version ?? '?'}`);
    }
  }
  if (uebrige.length) aus.push({ host: 'UniFi', name: 'access-points-switches', anwendung: 'UniFi-Geräte', cpe: [], fehler: `${uebrige.length} Access Points und Switches: NVD führt diese Modelle nicht — Firmware im UniFi-Controller aktuell halten` });
  return aus;
}

/** `bundleOrdner` = …/node_modules/@madh-io/alfred-ai/bundle */
export async function eigenerBestand(bundleOrdner: string): Promise<NonNullable<LaufDeps['eigene']>> {
  const lies = async (datei: string, parser: typeof leseNpmBestand) => { try { return { pakete: parser(await readFile(datei, 'utf8')) }; } catch (e) { return { fehler: `Paketliste nicht lesbar: ${letzte((e as Error).message)}` }; } };
  const version = await readFile(path.resolve(bundleOrdner, '../package.json'), 'utf8').then(t => (JSON.parse(t) as { version?: string }).version).catch(() => undefined);
  const v = version ? { version } : {};
  return [
    { host: 'Alfred', name: 'server', anwendung: 'Alfred-Server', ...v, ...await lies(path.resolve(bundleOrdner, '../../../.package-lock.json'), leseNpmBestand) },
    { host: 'Alfred', name: 'app', anwendung: 'Alfred-App', ...await lies(path.resolve(bundleOrdner, 'app-pakete.json'), leseAppBestand) },
  ];
}

/** Gekürzte MSRC-Monate in data/msrc; je Monat nur der neueste Stand */
export function msSpeicher(ordner: string): MsSpeicher {
  const datei = (monat: string, stand: string) => `${monat}_${stand.replace(/[^0-9TZ]/g, '')}.json`;
  return {
    lies: async (monat, stand) => { try { return await readFile(path.join(ordner, datei(monat, stand)), 'utf8'); } catch { return undefined; } },
    schreib: async (monat, stand, json) => {
      await mkdir(ordner, { recursive: true });
      for (const f of await readdir(ordner)) if (f.startsWith(`${monat}_`) && f.endsWith('.json')) await rm(path.join(ordner, f), { force: true });
      await writeFile(path.join(ordner, datei(monat, stand)), json);
    },
  };
}
