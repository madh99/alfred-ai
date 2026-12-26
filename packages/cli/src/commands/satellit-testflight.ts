import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';

/**
 * v2034 — fester Weg zu TestFlight (Realfall eRolla 25.12.: Etappen „fertig“, aber kein Build bei Apple; dazwischen Xcode-Klicks und
 * Schlüsselbund-Fragen). Claude Code baut nur das Archiv (.xcarchive, unsigniert); Signieren, Hochladen und die Nachfrage bei Apple
 * macht der Satellit selbst:
 *  - Anmeldung mit dem App-Store-Connect-API-Schlüssel des Geräts (~/.config/alfred/asc.env, nur Pfad und Kennungen). Er geht nie
 *    an Claude Code, ins Projekt oder zum Gehirn (nicht übergeben;
 *    technisch läuft Claude Code unter demselben Benutzer, sein Lesewerkzeug ist im Autopilot für den Ordner gesperrt).
 *  - Export mit eigenem, leerem Home-Ordner: Xcode sieht keine lokale Identität und signiert in der Apple-Cloud; der Schlüsselbund
 *    des Benutzers bleibt unberührt, es gibt keine Passwortfrage.
 *  - Nur TestFlight. Eine Einreichung zur App-Store-Prüfung gibt es hier nicht.
 */
export interface AscZugang { schluesselPfad: string; keyId: string; issuerId: string; teamId?: string }
export interface ArchivInfo { bundle: string; version: string; build: string; team?: string; /** Zeitpunkt des Archivs (ms) */ erstellt?: number }
export type AppleStand = 'fehlt' | /** Nummer gehört zu einem früheren Upload */ 'vergeben' | 'keine_app' | 'PROCESSING' | 'VALID' | 'INVALID' | 'FAILED';

export const ASC_ENV = (home = os.homedir()): string => path.join(home, '.config', 'alfred', 'asc.env');
const ASC_API = 'https://api.appstoreconnect.apple.com';

/** asc.env lesen (KEY=WERT, optional export und Anführungszeichen; $HOME und ~ am Pfadanfang). Unvollständig → undefined. */
export function ascAus(text: string, home = os.homedir()): AscZugang | undefined {
  const w: Record<string, string> = {};
  for (const z of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?(ASC_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(z);
    if (m) w[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2');
  }
  const p = (w.ASC_KEY_PATH ?? '').replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, () => home);
  if (!p || !w.ASC_KEY_ID || !w.ASC_ISSUER_ID) return undefined;
  return { schluesselPfad: p, keyId: w.ASC_KEY_ID, issuerId: w.ASC_ISSUER_ID, ...(w.ASC_TEAM_ID ? { teamId: w.ASC_TEAM_ID } : {}) };
}

export function ascLaden(home = os.homedir()): AscZugang | undefined {
  try { const a = ascAus(readFileSync(ASC_ENV(home), 'utf8'), home); return a && existsSync(a.schluesselPfad) ? a : undefined; } catch { return undefined; }
}

export function testflightVerfuegbar(): boolean { return process.platform === 'darwin' && !!ascLaden(); }

/** Kurzlebige Anmeldung (ES256, 10 min) für die App-Store-Connect-Schnittstelle. */
export function ascToken(a: AscZugang, pem: string, jetztS = Math.floor(Date.now() / 1000)): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const kopf = `${b64({ alg: 'ES256', kid: a.keyId, typ: 'JWT' })}.${b64({ iss: a.issuerId, iat: jetztS, exp: jetztS + 600, aud: 'appstoreconnect-v1' })}`;
  return `${kopf}.${sign('sha256', Buffer.from(kopf), { key: createPrivateKey(pem), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

/** Archivpfad: nur ein vorhandenes .xcarchive im Projekt (auch hinter einem Link muss es dort liegen). Fehler als Text. */
export function archivPfad(projekt: string, archiv: string): { pfad: string } | { fehler: string } {
  const roh = archiv.trim();
  if (!roh || !/\.xcarchive\/?$/.test(roh)) return { fehler: 'archiv muss ein .xcarchive im Projekt sein' };
  try {
    const wurzel = realpathSync(projekt);
    const p = realpathSync(path.resolve(wurzel, roh));
    if (!p.startsWith(wurzel + path.sep)) return { fehler: 'archiv liegt außerhalb des Projekts' };
    if (!statSync(p).isDirectory()) return { fehler: 'archiv ist kein Ordner' };
    return { pfad: p };
  } catch { return { fehler: `Archiv fehlt: ${roh.slice(0, 200)}` }; }
}

/** Angaben aus der Info.plist des Archivs (als JSON von plutil). */
export function archivInfoAus(json: string): ArchivInfo | undefined {
  try {
    const p = (JSON.parse(json) as { ApplicationProperties?: Record<string, unknown> }).ApplicationProperties ?? {};
    const t = (k: string) => (typeof p[k] === 'string' || typeof p[k] === 'number' ? String(p[k]).trim() : '');
    const i = { bundle: t('CFBundleIdentifier'), version: t('CFBundleShortVersionString'), build: t('CFBundleVersion') };
    if (!/^[A-Za-z0-9.-]{3,155}$/.test(i.bundle) || !/^[0-9.]{1,20}$/.test(i.version) || !/^[0-9.]{1,20}$/.test(i.build)) return undefined;
    return { ...i, ...(/^[A-Z0-9]{10}$/.test(t('Team')) ? { team: t('Team') } : {}) };
  } catch { return undefined; }
}

export function archivInfo(archiv: string): ArchivInfo | undefined {
  // nur den benötigten Teil: CreationDate (Datum) lässt sich nicht als JSON ausgeben
  const r = spawnSync('/usr/bin/plutil', ['-extract', 'ApplicationProperties', 'json', '-o', '-', path.join(archiv, 'Info.plist')], { encoding: 'utf8', timeout: 20_000 });
  const info = r.status === 0 ? archivInfoAus(`{"ApplicationProperties":${r.stdout}}`) : undefined;
  if (!info) return undefined;
  const d = spawnSync('/usr/bin/plutil', ['-extract', 'CreationDate', 'raw', '-o', '-', path.join(archiv, 'Info.plist')], { encoding: 'utf8', timeout: 20_000 });
  const t = d.status === 0 ? Date.parse(d.stdout.trim()) : NaN;
  return { ...info, ...(Number.isFinite(t) ? { erstellt: t } : {}) };
}

export type AscAbruf = (pfad: string, /** v2037 — PATCH mit diesem Inhalt statt GET */ aendern?: object) => Promise<{ status: number; json: unknown }>;
export function ascAbruf(a: AscZugang): AscAbruf {
  return async (pfad, aendern) => {
    const r = await fetch(`${ASC_API}${pfad}`, { ...(aendern ? { method: 'PATCH', body: JSON.stringify(aendern) } : {}), headers: { authorization: `Bearer ${ascToken(a, readFileSync(a.schluesselPfad, 'utf8'))}`, ...(aendern ? { 'content-type': 'application/json' } : {}) }, signal: AbortSignal.timeout(30_000) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
}
const daten = (j: unknown): Array<{ id: string; attributes?: Record<string, unknown> }> => { const d = (j as { data?: unknown }).data; return Array.isArray(d) ? d as Array<{ id: string }> : []; };
const ascFehler = (r: { status: number; json: unknown }) => { const e = (r.json as { errors?: Array<{ title?: string; detail?: string }> }).errors?.[0]; return `App Store Connect antwortet mit ${r.status}${e ? `: ${e.title ?? ''} ${e.detail ?? ''}`.slice(0, 300) : ''}`; };

/** Fehler der Schnittstelle: Netz und Überlast lassen sich wiederholen, Anmeldung und Verträge kann nur der Owner lösen. */
export class AscFehler extends Error { constructor(text: string, readonly art: 'netz' | 'konto' | 'sonst') { super(text); } }
const ascWirf = (r: { status: number; json: unknown }): never => { throw new AscFehler(ascFehler(r), r.status === 401 || r.status === 403 ? 'konto' : r.status === 429 || r.status >= 500 ? 'netz' : 'sonst'); };

/** Wo steht dieser Build bei Apple? Ein Build, der älter als das Archiv ist, stammt aus einem früheren Upload. */
export async function appleStand(i: ArchivInfo, abruf: AscAbruf): Promise<{ stand: AppleStand; hochgeladen?: string }> {
  const app = await abruf(`/v1/apps?filter[bundleId]=${encodeURIComponent(i.bundle)}&limit=20`);
  if (app.status !== 200) ascWirf(app);
  const treffer = daten(app.json).find(x => x.attributes?.bundleId === i.bundle);
  if (!treffer) return { stand: 'keine_app' };
  const b = await abruf(`/v1/builds?filter[app]=${encodeURIComponent(treffer.id)}&filter[version]=${encodeURIComponent(i.build)}&filter[preReleaseVersion.version]=${encodeURIComponent(i.version)}&sort=-uploadedDate&limit=5`);
  if (b.status !== 200) ascWirf(b);
  const build = daten(b.json)[0];
  if (!build) return { stand: 'fehlt' };
  const st = String(build.attributes?.processingState ?? '');
  const hoch = Date.parse(String(build.attributes?.uploadedDate ?? ''));
  if (!i.erstellt || !(hoch >= i.erstellt)) return { stand: 'vergeben' }; // ohne beide Zeiten nicht nachweisbar → nicht als Erfolg werten
  return { stand: (['PROCESSING', 'VALID', 'INVALID', 'FAILED'].includes(st) ? st : 'PROCESSING') as AppleStand, ...(typeof build.attributes?.uploadedDate === 'string' ? { hochgeladen: build.attributes.uploadedDate } : {}) };
}

/**
 * v2037 — Exportangabe zur Verschlüsselung (Owner 25.12.: „compliance fragen … bei jedem build im web beantworten“). Apple gibt einen
 * Build erst danach an Tester. Steht die Angabe nicht in der App (ITSAppUsesNonExemptEncryption), gilt die letzte Antwort des Owners
 * zu derselben App weiter. Nur „keine ausgenommene Verschlüsselung überschritten“ (false) wird übernommen: Bei true verlangt Apple
 * Unterlagen, und ohne frühere Antwort gibt es nichts zu übernehmen — beides bleibt beim Owner.
 */
export type Verschluesselung = { angabe: 'vorhanden' } | { angabe: 'uebernommen'; ausBuild: string } | { angabe: 'offen' };
export async function verschluesselungUebernehmen(i: ArchivInfo, abruf: AscAbruf): Promise<Verschluesselung> {
  if ((await appleStand(i, abruf)).stand !== 'VALID') throw new AscFehler('Der Build ist bei Apple noch nicht verarbeitet', 'netz');
  const app = await abruf(`/v1/apps?filter[bundleId]=${encodeURIComponent(i.bundle)}&limit=20`);
  if (app.status !== 200) ascWirf(app);
  const appId = daten(app.json).find(x => x.attributes?.bundleId === i.bundle)?.id;
  if (!appId) throw new AscFehler('App bei Apple nicht gefunden', 'sonst');
  const eigener = await abruf(`/v1/builds?filter[app]=${encodeURIComponent(appId)}&filter[version]=${encodeURIComponent(i.build)}&filter[preReleaseVersion.version]=${encodeURIComponent(i.version)}&sort=-uploadedDate&limit=5`);
  if (eigener.status !== 200) ascWirf(eigener);
  const build = daten(eigener.json)[0];
  if (!build) throw new AscFehler('Build bei Apple nicht gefunden', 'netz');
  if (typeof build.attributes?.usesNonExemptEncryption === 'boolean') return { angabe: 'vorhanden' };
  const alle = await abruf(`/v1/builds?filter[app]=${encodeURIComponent(appId)}&sort=-uploadedDate&limit=50`);
  if (alle.status !== 200) ascWirf(alle);
  const zeit = (b: { attributes?: Record<string, unknown> }) => Date.parse(String(b.attributes?.uploadedDate ?? ''));
  const vorig = daten(alle.json).filter(b => b.id !== build.id && typeof b.attributes?.usesNonExemptEncryption === 'boolean' && zeit(b) < zeit(build)).sort((x, y) => zeit(y) - zeit(x))[0];
  if (vorig?.attributes?.usesNonExemptEncryption !== false) return { angabe: 'offen' };
  const r = await abruf(`/v1/builds/${encodeURIComponent(build.id)}`, { data: { type: 'builds', id: build.id, attributes: { usesNonExemptEncryption: false } } });
  if (r.status !== 200) ascWirf(r);
  return { angabe: 'uebernommen', ausBuild: String(vorig.attributes?.version ?? '?').slice(0, 20) };
}

export async function testflightVerschluesselung(projekt: string, archiv: string): Promise<Verschluesselung> {
  const a = ascLaden();
  if (!a) throw new Error('Kein App-Store-Connect-API-Schlüssel auf diesem Gerät');
  const p = archivPfad(projekt, archiv);
  if ('fehler' in p) throw new Error(p.fehler);
  const info = archivInfo(p.pfad);
  if (!info) throw new Error('Angaben im Archiv unvollständig');
  return verschluesselungUebernehmen(info, ascAbruf(a));
}

/**
 * v2049 — Hat der Owner die Frage für den jüngsten beantworteten Build dieser App mit „nein“ beantwortet? Dann kommt die Angabe schon vor
 * dem Upload in die App. Realfall Build 12 (26.12.): Die Übernahme danach lief erst mit der nächsten Abfrage (alle 10 min), Apple fragte
 * den Owner in der Zwischenzeit.
 */
export async function keineAusnahmeBekannt(i: ArchivInfo, abruf: AscAbruf): Promise<boolean> {
  const app = await abruf(`/v1/apps?filter[bundleId]=${encodeURIComponent(i.bundle)}&limit=20`);
  if (app.status !== 200) ascWirf(app);
  const appId = daten(app.json).find(x => x.attributes?.bundleId === i.bundle)?.id;
  if (!appId) return false;
  const alle = await abruf(`/v1/builds?filter[app]=${encodeURIComponent(appId)}&sort=-uploadedDate&limit=50`);
  if (alle.status !== 200) ascWirf(alle);
  const zeit = (b: { attributes?: Record<string, unknown> }) => Date.parse(String(b.attributes?.uploadedDate ?? ''));
  return daten(alle.json).filter(b => typeof b.attributes?.usesNonExemptEncryption === 'boolean' && Number.isFinite(zeit(b))).sort((x, y) => zeit(y) - zeit(x))[0]?.attributes?.usesNonExemptEncryption === false;
}

const PLUTIL = (args: string[]) => spawnSync('/usr/bin/plutil', args, { encoding: 'utf8', timeout: 20_000 }).status === 0;
/** Trägt „keine“ in die Info.plist der App im Archiv ein (vor dem Signieren). Eine vorhandene Angabe des Projekts bleibt stehen. */
export function angabeInsArchiv(archiv: string, plutil: (args: string[]) => boolean = PLUTIL): 'eingetragen' | 'vorhanden' | 'nicht' {
  try {
    const wurzel = realpathSync(archiv);
    const ordner = path.join(wurzel, 'Products', 'Applications');
    const apps = readdirSync(ordner).filter(x => x.endsWith('.app'));
    if (apps.length !== 1) return 'nicht';
    const plist = realpathSync(path.join(ordner, apps[0]!, 'Info.plist'));
    if (!plist.startsWith(wurzel + path.sep)) return 'nicht';
    if (plutil(['-extract', 'ITSAppUsesNonExemptEncryption', 'raw', '-o', '-', plist])) return 'vorhanden';
    return plutil(['-insert', 'ITSAppUsesNonExemptEncryption', '-bool', 'NO', plist]) ? 'eingetragen' : 'nicht';
  } catch { return 'nicht'; }
}

/** Team: aus dem Archiv, aus asc.env oder von Apple (Präfix der Bundle-IDs dieses Kontos). */
export async function teamErmitteln(i: ArchivInfo, a: AscZugang, abruf: AscAbruf): Promise<string | undefined> {
  if (i.team) return i.team;
  if (a.teamId) return a.teamId;
  const r = await abruf('/v1/bundleIds?limit=200');
  const l = daten(r.json);
  const seed = (l.find(x => x.attributes?.identifier === i.bundle) ?? l[0])?.attributes?.seedId;
  return typeof seed === 'string' && /^[A-Z0-9]{10}$/.test(seed) ? seed : undefined;
}

export function exportOptionen(team: string): string {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('Team-Kennung ungültig');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>${team}</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
`;
}

/** Fehlerzeilen aus der Xcode-Ausgabe, ohne Schlüsselpfad und Kennungen. */
export function exportFehler(log: string, a: AscZugang): string {
  const z = [...new Set(log.split(/\r?\n/).filter(l => /error:|Error Domain|ITMS-\d+|errSec|No Accounts|No profiles/i.test(l)).map(l => l.trim().slice(0, 400)))].slice(-10);
  let t = (z.length ? z : log.trim().split(/\r?\n/).slice(-10)).join('\n');
  for (const g of [a.schluesselPfad, a.keyId, a.issuerId]) t = t.split(g).join('…');
  return t.slice(0, 3000);
}

/** xcodebuild gescheitert: Netz/Zeitlimit (wiederholen), Konto (Owner) oder Code/Signatur (Fix). */
export function uploadFehlerArt(code: number | null, log: string): 'netz' | 'konto' | 'sonst' {
  if (/PLA Update|agreement|FORBIDDEN|not authorized|permission to perform|No Accounts/i.test(log)) return 'konto';
  if (code === null || /network connection|Internet connection|timed out|could not connect|NSURLErrorDomain|503 Service/i.test(log)) return 'netz';
  return 'sonst';
}

export interface UploadErgebnis { ok: boolean; /** Netzfehler: dasselbe Archiv später noch einmal */ wiederholen?: boolean; info?: ArchivInfo; stand?: AppleStand; fehler?: string; /** nur der Owner kann das lösen */ owner?: string }

/** Signieren und hochladen. Ist genau dieser Build schon bei Apple, wird nichts noch einmal hochgeladen. */
export async function testflightHochladen(projekt: string, archiv: string, o: { timeoutMs?: number } = {}): Promise<UploadErgebnis> {
  const a = ascLaden();
  if (!a) return { ok: false, fehler: 'Auf diesem Gerät ist kein App-Store-Connect-API-Schlüssel eingerichtet (~/.config/alfred/asc.env)' };
  const p = archivPfad(projekt, archiv);
  if ('fehler' in p) return { ok: false, fehler: p.fehler };
  const info = archivInfo(p.pfad);
  if (!info) return { ok: false, fehler: 'Im Archiv fehlen Bundle-ID, Version oder Buildnummer (Info.plist, ApplicationProperties)' };
  const abruf = ascAbruf(a);
  let vorher: Awaited<ReturnType<typeof appleStand>>; let team: string | undefined;
  try {
    vorher = await appleStand(info, abruf);
    team = vorher.stand === 'fehlt' ? await teamErmitteln(info, a, abruf) : undefined;
  } catch (err) {
    const text = (err as Error).message;
    if (err instanceof AscFehler && err.art === 'konto') return { ok: false, info, owner: `Apple lehnt den API-Schlüssel ab (${text}). Bitte in App Store Connect prüfen: offene Verträge bestätigen, Schlüssel gültig und mit der Rolle Admin oder App-Manager.` };
    return { ok: false, info, fehler: text, ...(!(err instanceof AscFehler) || err.art === 'netz' ? { wiederholen: true } : {}) };
  }
  if (vorher.stand === 'keine_app') return { ok: false, info, owner: `Die App ${info.bundle} gibt es in App Store Connect noch nicht. Bitte dort einmal anlegen (Apps → + → Neue App, Bundle-ID ${info.bundle}); das erlaubt Apple nur im Browser.` };
  if (vorher.stand === 'vergeben') return { ok: false, info, fehler: `Version ${info.version} mit Buildnummer ${info.build} gibt es bei Apple schon aus einem früheren Upload. Erhöhe die Buildnummer und baue das Archiv neu.` };
  if (vorher.stand !== 'fehlt') return { ok: true, info, stand: vorher.stand };
  if (!team) return { ok: false, info, owner: 'Die Apple-Team-Kennung ließ sich nicht ermitteln: ASC_TEAM_ID in ~/.config/alfred/asc.env eintragen' };
  // v2049 — scheitert das, bleibt der Weg nach dem Upload (testflight_verschluesselung)
  if (await keineAusnahmeBekannt(info, abruf).catch(() => false)) angabeInsArchiv(p.pfad);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'alfred-tf-'));
  try {
    const heim = path.join(tmp, 'heim');
    mkdirSync(path.join(heim, 'Library', 'Keychains'), { recursive: true });
    mkdirSync(path.join(heim, 'Library', 'Preferences'), { recursive: true });
    const plist = path.join(tmp, 'ExportOptions.plist');
    writeFileSync(plist, exportOptionen(team));
    const args = ['-exportArchive', '-archivePath', p.pfad, '-exportOptionsPlist', plist, '-exportPath', path.join(tmp, 'ipa'), '-allowProvisioningUpdates', '-authenticationKeyPath', a.schluesselPfad, '-authenticationKeyID', a.keyId, '-authenticationKeyIssuerID', a.issuerId];
    const r = await new Promise<{ code: number | null; log: string }>((resolve) => {
      let log = '';
      const kind = spawn('/usr/bin/xcodebuild', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: heim, CFFIXED_USER_HOME: heim } });
      const timer = setTimeout(() => { try { kind.kill(); } catch { /* weg */ } }, o.timeoutMs ?? 40 * 60_000);
      const sammle = (d: Buffer) => { log = (log + d.toString('utf8')).slice(-400_000); };
      kind.stdout.on('data', sammle); kind.stderr.on('data', sammle);
      kind.on('error', (err) => { clearTimeout(timer); resolve({ code: null, log: `error: ${err.message}` }); });
      kind.on('close', (code) => { clearTimeout(timer); resolve({ code, log }); });
    });
    if (r.code !== 0 && uploadFehlerArt(r.code, r.log) === 'konto') return { ok: false, info, owner: `Apple verlangt etwas am Konto (Vertrag, Rolle oder Berechtigung):\n${exportFehler(r.log, a).slice(0, 600)}` };
    if (r.code !== 0) return { ok: false, info, ...(uploadFehlerArt(r.code, r.log) === 'netz' ? { wiederholen: true } : {}), fehler: `Signieren oder Hochladen fehlgeschlagen (Exit ${r.code ?? 'Zeitlimit'}):\n${exportFehler(r.log, a)}` };
    return { ok: true, info, stand: 'PROCESSING' };
  } finally { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* bleibt im Temp-Ordner */ } }
}

/** Nur nachfragen: Stand des Builds aus diesem Archiv bei Apple. */
export async function testflightStand(projekt: string, archiv: string): Promise<{ info: ArchivInfo; stand: AppleStand }> {
  const a = ascLaden();
  if (!a) throw new Error('Kein App-Store-Connect-API-Schlüssel auf diesem Gerät');
  const p = archivPfad(projekt, archiv);
  if ('fehler' in p) throw new Error(p.fehler);
  const info = archivInfo(p.pfad);
  if (!info) throw new Error('Angaben im Archiv unvollständig');
  return { info, stand: (await appleStand(info, ascAbruf(a))).stand };
}
