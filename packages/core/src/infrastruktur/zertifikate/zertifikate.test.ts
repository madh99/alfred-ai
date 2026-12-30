import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ACME_PRODUKTION, ACME_TEST, erneuerungFaellig, erzeugeCsr, neuerSchluessel, pruefeKette, stelleAus, type AcmeAntwort } from './acme.js';
import { ABLAGE_SKRIPTE, zielAblage } from './ablage.js';
import { ZertifikatsDienst, zertEingabeFehler, type ZertGelesen, type ZertZiel } from './dienst.js';
import { txtSichtbarkeit } from './dns.js';
import { TlsZertifikateSkill } from './tls-zertifikate-skill.js';
import { aktionsArt } from '../change-schritte.js';

const TAG = 86_400_000;
// ── kleine Test-CA (nur DER, ohne Abhängigkeit) ──
const der = (t: number, ...i: Buffer[]) => { const b = Buffer.concat(i); const n = b.length; return Buffer.concat([Buffer.from(n < 128 ? [t, n] : n < 256 ? [t, 0x81, n] : [t, 0x82, n >> 8, n & 255]), b]); };
const oid = (h: string) => der(6, Buffer.from(h, 'hex'));
const cn = (n: string) => der(0x30, der(0x31, der(0x30, oid('550403'), der(0x0c, Buffer.from(n)))));
const zeit = (ms: number) => der(0x18, Buffer.from(new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'));
function zertifikat(o: { subjekt: string; aussteller: string; oeffentlich: Buffer; ca: KeyObject; namen?: string[]; von: number; bis: number }) {
  const alg = der(0x30, oid('2a8648ce3d040303'));
  const ext = o.namen ? der(0x30, oid('551d11'), der(4, der(0x30, ...o.namen.map(n => der(0x82, Buffer.from(n)))))) : der(0x30, oid('551d13'), der(1, Buffer.from([255])), der(4, der(0x30, der(1, Buffer.from([255])))));
  const tbs = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1, Math.floor(Math.random() * 200), Math.floor(Math.random() * 200)])), alg, cn(o.aussteller), der(0x30, zeit(o.von), zeit(o.bis)), cn(o.subjekt), o.oeffentlich, der(0xa3, der(0x30, ext)));
  const roh = der(0x30, tbs, alg, der(3, Buffer.from([0]), sign('sha384', tbs, o.ca)));
  return `-----BEGIN CERTIFICATE-----\n${roh.toString('base64').replace(/(.{64})/g, '$1\n').trim()}\n-----END CERTIFICATE-----\n`;
}
const spki = (k: KeyObject) => createPublicKey(k).export({ type: 'spki', format: 'der' });
const CA = neuerSchluessel();
const caPem = zertifikat({ subjekt: 'Test-CA', aussteller: 'Test-CA', oeffentlich: spki(CA), ca: CA, von: Date.now() - TAG, bis: Date.now() + 999 * TAG });
const kette = (oeffentlich: Buffer, namen: string[], von: number, bis: number) => zertifikat({ subjekt: 'x', aussteller: 'Test-CA', oeffentlich, ca: CA, namen, von, bis }) + caPem;

/** Let's-Encrypt-Nachbau: prüft Signatur, Nonce und den TXT-Eintrag wie der echte Dienst */
function welt(o: { tage?: number; stoerung?: (url: string, n: number) => { status: number; typ: string; detail: string } | undefined; txtFalsch?: boolean; loeschenScheitert?: boolean } = {}) {
  const txt = new Map<string, string>(); const w = { txt, bestellungen: 0, konten: 0, aufrufe: [] as string[], pausen: 0, basis: new Set<string>(), jetzt: Date.now() };
  let nonce = 0; let gueltige = ''; let jwk: Record<string, string> = {}; let namen: string[] = []; const ok = new Set<string>(); let status = 'pending'; let zert = ''; const zaehler = new Map<string, number>();
  const antwort = (s: number, koerper: unknown, kopf: Record<string, string> = {}): AcmeAntwort => { gueltige = `n${++nonce}`; const k: Record<string, string> = { 'replay-nonce': gueltige, ...kopf }; return { status: s, kopf: n => k[n.toLowerCase()] ?? null, text: typeof koerper === 'string' ? koerper : JSON.stringify(koerper) }; };
  const bestellung = () => ({ status, authorizations: namen.map(n => `https://le/authz/${n}`), finalize: 'https://le/finalize', ...(zert ? { certificate: 'https://le/cert' } : {}) });
  const abruf = async (url: string, init: { method: string; body?: string }): Promise<AcmeAntwort> => {
    if (init.method === 'GET') { w.basis.add(url); return antwort(200, { newNonce: 'https://le/nonce', newAccount: 'https://le/konto', newOrder: 'https://le/bestellen' }); }
    if (init.method === 'HEAD') return antwort(200, '');
    const j = JSON.parse(init.body!) as { protected: string; payload: string; signature: string };
    const kopf = JSON.parse(Buffer.from(j.protected, 'base64url').toString()) as { alg: string; nonce: string; url: string; jwk?: Record<string, string>; kid?: string };
    expect(kopf.alg).toBe('ES384'); expect(kopf.url).toBe(url); expect(kopf.nonce).toBe(gueltige);
    if (kopf.jwk) jwk = kopf.jwk; else expect(kopf.kid).toBe('https://le/konto/1');
    expect(verify('sha384', Buffer.from(`${j.protected}.${j.payload}`), { key: createPublicKey({ key: jwk as never, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(j.signature, 'base64url'))).toBe(true);
    w.aufrufe.push(url); const n = (zaehler.get(url) ?? 0) + 1; zaehler.set(url, n);
    const st = o.stoerung?.(url, n); if (st) return antwort(st.status, { type: `urn:ietf:params:acme:error:${st.typ}`, detail: st.detail });
    const inhalt = j.payload ? JSON.parse(Buffer.from(j.payload, 'base64url').toString()) as Record<string, unknown> : undefined;
    if (url.endsWith('/konto')) { w.konten++; expect(inhalt).toEqual({ termsOfServiceAgreed: true }); return antwort(201, {}, { location: 'https://le/konto/1' }); }
    if (url.endsWith('/bestellen')) { w.bestellungen++; namen = (inhalt!.identifiers as Array<{ value: string }>).map(x => x.value); ok.clear(); status = 'pending'; zert = ''; return antwort(201, bestellung(), { location: 'https://le/bestellung' }); }
    if (url.endsWith('/bestellung')) return antwort(200, bestellung());
    if (url.includes('/authz/')) { const d = url.split('/authz/')[1]!; const s = ok.has(d) ? (o.txtFalsch ? 'invalid' : 'valid') : 'pending'; return antwort(200, { status: s, identifier: { value: d }, challenges: [{ type: 'http-01', url: 'x', token: 'x' }, { type: 'dns-01', url: `https://le/chall/${d}`, token: `t-${d}`, ...(s === 'invalid' ? { error: { detail: 'Incorrect TXT record' } } : {}) }] }); }
    if (url.includes('/chall/')) {
      const d = url.split('/chall/')[1]!; const daumen = createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).digest('base64url');
      expect(txt.get(`_acme-challenge.${d}`)).toBe(createHash('sha256').update(`t-${d}.${daumen}`).digest('base64url'));
      ok.add(d); if (ok.size === namen.length) status = 'ready'; return antwort(200, {});
    }
    if (url.endsWith('/finalize')) {
      const csr = Buffer.from(String(inhalt!.csr), 'base64url'); for (const d of namen) expect(csr.includes(Buffer.from(d))).toBe(true);
      const i = csr.indexOf(Buffer.from('3076301006072a8648ce3d020106052b81040022', 'hex')); expect(i).toBeGreaterThan(0);
      zert = kette(csr.subarray(i, i + 120), namen, w.jetzt - 3_600_000, w.jetzt + (o.tage ?? 90) * TAG); status = 'valid'; return antwort(200, bestellung());
    }
    if (url.endsWith('/cert')) return antwort(200, zert);
    throw new Error(`unerwartet ${url}`);
  };
  const acme = { abruf, schlafe: async () => { w.pausen++; }, txtSichtbar: async (n: string, v: string) => { expect(txt.get(n)).toBe(v); },
    txtSetzen: async (_d: string, n: string, v: string) => { txt.set(n, v); return async () => { if (o.loeschenScheitert) throw new Error('Cloudflare 500'); txt.delete(n); }; } };
  return { w, acme };
}

describe('v2059 ACME per DNS-01', () => {
  it('CSR: P-384, alle Namen im SAN, gültige Unterschrift (openssl, falls vorhanden)', async () => {
    const o = await mkdtemp(path.join(tmpdir(), 'csr-'));
    try {
      const datei = path.join(o, 'a.der'); await writeFile(datei, erzeugeCsr(['a.example.org', 'b.example.org'], neuerSchluessel()));
      let t: string; try { t = execFileSync('openssl', ['req', '-inform', 'DER', '-in', datei, '-noout', '-text', '-verify'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
      expect(t).toContain('DNS:a.example.org, DNS:b.example.org'); expect(t).toMatch(/384/);
    } finally { await rm(o, { recursive: true, force: true }); }
  });
  it('voller Lauf für zwei Namen; TXT danach weg; Kette passt zum Schlüssel', async () => {
    const { w, acme } = welt(); const k = neuerSchluessel();
    const r = await stelleAus({ ...acme, konto: neuerSchluessel(), verzeichnis: ACME_TEST }, ['a.example.org', 'b.example.org'], k);
    expect(w.txt.size).toBe(0); expect(r.aufraeumFehler).toEqual([]);
    expect(pruefeKette(r.kette, k, ['a.example.org', 'b.example.org'])).toMatchObject({ aussteller: 'Test-CA' });
    expect(() => pruefeKette(r.kette, neuerSchluessel(), ['a.example.org'])).toThrow('passt nicht zum Schlüssel');
    expect(() => pruefeKette(r.kette, k, ['c.example.org'])).toThrow('deckt c.example.org nicht ab');
    expect(() => pruefeKette(r.kette, k, ['a.example.org'], Date.now() + 200 * TAG)).toThrow('gilt nicht jetzt');
    expect(() => pruefeKette(r.kette.split('-----END CERTIFICATE-----\n')[0] + '-----END CERTIFICATE-----\n', k, ['a.example.org'])).toThrow('unvollständig');
  });
  it('Realfall 30.12.: 404 auf eben Angelegtes und verbrauchte Nonce werden wiederholt; doppelter Abschluss zählt nicht als Fehler', async () => {
    const { acme } = welt({ stoerung: (u, n) => (n === 1 && /authz|cert$/.test(u) ? { status: 404, typ: 'malformed', detail: 'No such authorization' } : n === 1 && u.endsWith('/bestellen') ? { status: 400, typ: 'badNonce', detail: 'x' } : undefined) });
    const k = neuerSchluessel(); const r = await stelleAus({ ...acme, konto: neuerSchluessel(), verzeichnis: ACME_TEST }, ['a.example.org'], k);
    expect(pruefeKette(r.kette, k, ['a.example.org']).domains).toEqual(['a.example.org']);
  });
  it('Mengenbegrenzung nie wiederholen; abgelehnte Prüfung mit Grund; TXT auch dann weg', async () => {
    const a = welt({ stoerung: u => (u.endsWith('/bestellen') ? { status: 429, typ: 'rateLimited', detail: 'too many certificates' } : undefined) });
    await expect(stelleAus({ ...a.acme, konto: neuerSchluessel(), verzeichnis: ACME_TEST }, ['a.example.org'], neuerSchluessel())).rejects.toThrow('rateLimited');
    expect(a.w.aufrufe.filter(u => u.endsWith('/bestellen'))).toHaveLength(1);
    const b = welt({ txtFalsch: true });
    await expect(stelleAus({ ...b.acme, konto: neuerSchluessel(), verzeichnis: ACME_TEST }, ['a.example.org'], neuerSchluessel())).rejects.toThrow('Incorrect TXT record');
    expect(b.w.txt.size).toBe(0);
    const c = welt({ loeschenScheitert: true });
    expect((await stelleAus({ ...c.acme, konto: neuerSchluessel(), verzeichnis: ACME_TEST }, ['a.example.org'], neuerSchluessel())).aufraeumFehler).toEqual(['Cloudflare 500']);
  });
  it('Erneuerung nach Anteil der Laufzeit: 90, 64 und 45 Tage', () => {
    const f = (laufzeit: number, rest: number) => { const j = Date.now(); return erneuerungFaellig({ von: new Date(j - (laufzeit - rest) * TAG).toISOString(), bis: new Date(j + rest * TAG).toISOString() }, j); };
    expect([f(90, 37), f(90, 35), f(64, 26), f(64, 25), f(45, 19), f(45, 17)]).toEqual([false, true, false, true, false, true]);
    expect(erneuerungFaellig({ von: 'kaputt', bis: 'kaputt' })).toBe(true);
  });
  it('Sichtbarkeit: alle zuständigen Nameserver, Zone wird gesucht, nie ewig', async () => {
    let runde = 0; const zonen: string[] = [];
    const dns = { ns: async (z: string) => { zonen.push(z); return z === 'example.org' ? ['n1', 'n2'] : []; }, ip: async (h: string) => [h === 'n1' ? '1.1.1.1' : '2.2.2.2'], txt: async (s: string) => (s === '1.1.1.1' || runde >= 2 ? ['wert'] : ['alt']) };
    await txtSichtbarkeit(async () => { runde++; }, dns)('_acme-challenge.a.example.org', 'wert');
    expect(runde).toBe(2); expect(zonen).toEqual(['a.example.org', 'example.org']);
    await expect(txtSichtbarkeit(async () => undefined, dns, 3)('_acme-challenge.a.example.org', 'neu')).rejects.toThrow('an 2 von 2');
    await expect(txtSichtbarkeit(async () => undefined, { ...dns, ns: async () => [] }, 3)('_acme-challenge.a.example.org', 'x')).rejects.toThrow('nicht gefunden');
  });
});

describe('v2059 Zertifikatsdienst', () => {
  let ordner: string;
  beforeEach(async () => { ordner = await mkdtemp(path.join(tmpdir(), 'zert-')); });
  afterEach(async () => { await rm(ordner, { recursive: true, force: true }); });
  const ZIEL: ZertZiel = { zugang: 'web-01', ordner: '/srv/dienst/tls', uid: 65532, container: 'lan', adresse: '10.0.0.2:3443' };
  const E = { name: 'dienst', domains: ['a.example.org'], ziel: ZIEL };
  function dienst(o: Parameters<typeof welt>[0] = {}) {
    const { w, acme } = welt(o); const ziel = { stand: {} as ZertGelesen, abgelegt: 0, entfernt: 0, ablegenFehler: '', liefertAlt: false };
    const d = new ZertifikatsDienst({ ordner, acme, protokoll: () => undefined,
      ablegen: async (_z, k, s, f) => { if (ziel.ablegenFehler) throw new Error(ziel.ablegenFehler); expect(k).toContain('BEGIN CERTIFICATE'); expect(s).toContain('PRIVATE KEY'); ziel.abgelegt++; ziel.stand = { abgelegt: f, ausgeliefert: ziel.liefertAlt ? 'alt' : f }; return { neuGeladen: true }; },
      gelesen: async () => ziel.stand, entfernen: async () => { ziel.entfernt++; ziel.stand = {}; } });
    return { d, w, ziel };
  }
  it('einrichten: Produktion, Ablage, Akte; zweites Mal ohne neue Bestellung; Dateien nur für den Besitzer', async () => {
    const { d, w, ziel } = dienst();
    const r = await d.einrichten(E); expect(r).toMatchObject({ neu: true, neuGeladen: true, akte: { aktiv: true } }); expect([...w.basis]).toEqual([ACME_PRODUKTION]);
    expect((await d.einrichten(E)).neu).toBe(false); expect(w.bestellungen).toBe(1); expect(ziel.abgelegt).toBe(2);
    if (process.platform !== 'win32') expect((await stat(path.join(ordner, 'dienst', 'schluessel.pem'))).mode & 0o777).toBe(0o600);
    expect(await readFile(path.join(ordner, 'dienst', 'akte.json'), 'utf8')).not.toContain('PRIVATE');
    await expect(d.einrichten({ ...E, domains: ['b.example.org'] })).rejects.toThrow('gibt es schon');
    await expect(d.einrichten({ ...E, name: 'zweiter' })).rejects.toThrow('gehört schon zu „dienst“');
  });
  it('Ablage scheitert: nichts aktiv, der nächste Versuch nutzt das ausgestellte Zertifikat', async () => {
    const { d, w, ziel } = dienst(); ziel.ablegenFehler = 'Platte voll';
    await expect(d.einrichten(E)).rejects.toThrow('Platte voll'); expect(await d.akten()).toEqual([]);
    ziel.ablegenFehler = ''; expect((await d.einrichten(E)).neu).toBe(false); expect(w.bestellungen).toBe(1);
  });
  it('probe nutzt die Testumgebung und legt nichts ab', async () => {
    const { d, w, ziel } = dienst(); await d.probe(['a.example.org']); expect([...w.basis]).toEqual([ACME_TEST]); expect(ziel.abgelegt).toBe(0); expect(await d.akten()).toEqual([]);
  });
  it('Pflege: nichts zu tun, fällig, am Ziel verschwunden, entfernt', async () => {
    const { d, w, ziel } = dienst(); await d.einrichten(E);
    expect(await d.pflege()).toMatchObject({ befunde: [], erneuert: [], aktiv: 1 }); expect(w.bestellungen).toBe(1);
    ziel.stand = {}; expect((await d.pflege()).befunde).toEqual([]); expect(ziel.stand.abgelegt).toBeTruthy(); expect(w.bestellungen).toBe(1);
    const alt = ziel.stand.abgelegt; const a = JSON.parse(await readFile(path.join(ordner, 'dienst', 'akte.json'), 'utf8')) as { stand: { von: string; bis: string } };
    a.stand.von = new Date(Date.now() - 60 * TAG).toISOString(); a.stand.bis = new Date(Date.now() + 20 * TAG).toISOString(); await writeFile(path.join(ordner, 'dienst', 'akte.json'), JSON.stringify(a));
    // die Akte allein löst keine Bestellung aus: maßgeblich ist das Zertifikat selbst
    expect((await d.pflege()).erneuert).toEqual([]); expect(ziel.stand.abgelegt).toBe(alt);
    await d.entfernen('dienst'); expect(ziel.entfernt).toBe(1);
    const nach = await d.pflege(); expect(nach.aktiv).toBe(0); expect([...nach.geprueft]).toEqual(['web-01']); expect((await d.entfernen('gibtsnicht')).vorhanden).toBe(false);
  });
  it('Pflege erneuert ein bald ablaufendes Zertifikat; Fehler wird Befund, Schwere nach Restlaufzeit', async () => {
    const kurz = dienst({ tage: 0.02 }); await kurz.d.einrichten(E); kurz.w.jetzt = Date.now();
    const r = await kurz.d.pflege(); expect(r.erneuert).toEqual(['dienst']); expect(kurz.w.bestellungen).toBe(2);
    kurz.ziel.ablegenFehler = 'keine Verbindung';
    const f = await kurz.d.pflege(); expect(f.befunde[0]).toMatchObject({ schwere: 'hoch', kategorie: 'pki', schluessel: 'pki:web-01:le-dienst', zugang: 'web-01' }); expect(f.befunde[0]!.text).toContain('keine Verbindung');
  });
  it('ausgeliefert wird noch das alte: Befund statt „in Ordnung“', async () => {
    const { d, ziel } = dienst(); await d.einrichten(E); ziel.liefertAlt = true; ziel.stand = { ...ziel.stand, ausgeliefert: 'alt' };
    const r = await d.pflege(); expect(r.befunde[0]).toMatchObject({ schwere: 'mittel' }); expect(r.befunde[0]!.text).toContain('liefert ein anderes Zertifikat aus');
    expect((await d.status())[0]).toMatchObject({ ausgeliefert: 'alt' });
  });
  it('erneuern erzwingt eine neue Ausstellung', async () => { const { d, w } = dienst(); await expect(d.erneuern('dienst')).rejects.toThrow('Kein aktives'); await d.einrichten(E); expect((await d.erneuern('dienst')).neu).toBe(true); expect(w.bestellungen).toBe(2); });

  it('Skill: ändernde Aktionen nur im Change; Eingaben und Einordnung', async () => {
    const { d } = dienst(); const s = new TlsZertifikateSkill(d); const p = { action: 'einrichten', name: 'dienst', domains: ['a.example.org'], zugang: 'web-01', ziel_ordner: '/srv/dienst/tls', uid: 65532, container: 'lan', pruef_adresse: '10.0.0.2:3443' };
    expect((await s.execute(p, {} as never)).error).toContain('freigegebenen Changes');
    const im = { ausChange: true } as never; const r = await s.execute(p, im); expect(r.display).toContain('ZERTIFIKAT_ABGELEGT dienst'); expect(JSON.stringify(r)).not.toContain('PRIVATE');
    expect((await s.execute({ action: 'status' })).display).toContain('ZERTIFIKAT_OK, ausgeliefert'); expect((await s.execute({ action: 'entfernen', name: 'dienst' }, im)).success).toBe(true);
    expect((await s.execute({ action: 'probe', domains: ['a.example.org'] }, im)).display).toContain('ZERTIFIKAT_PROBE_OK');
    expect([aktionsArt('tls_zertifikate', 'status'), aktionsArt('tls_zertifikate', 'einrichten'), aktionsArt('tls_zertifikate', 'entfernen')]).toEqual(['lesen', 'aendern', 'aendern']);
    const f = (x: Record<string, unknown>) => zertEingabeFehler({ ...p, ...x });
    expect(f({})).toBeUndefined();
    for (const x of [{ domains: ['*.example.org'] }, { domains: ['A.example.org'] }, { domains: [] }, { domains: 'a.example.org' }, { domains: ['a.example.org', 'a.example.org'] }, { ziel_ordner: '/etc/ssl' }, { ziel_ordner: '/srv/tls' }, { ziel_ordner: '/srv/a/../b' }, { ziel_ordner: '/srv/a/b;id' }, { name: '../x' }, { container: 'a b' }, { pruef_adresse: 'host:1' }, { uid: -1 }, { zugang: '' }]) expect(f(x), JSON.stringify(x)).toBeTruthy();
  });
});

describe('v2059 Ablage am Ziel', () => {
  it('Schlüssel nur über die Eingabe; Skripte ohne einfache Anführungszeichen; Fehler mit Grund', async () => {
    const l: Array<{ s: string; e?: string }> = []; let code = 0;
    const a = zielAblage(async (_z, s, e) => { l.push({ s, ...(e ? { e } : {}) }); return { code, stdout: s.includes('docker') ? 'NEU_GELADEN' : s.includes('openssl') ? `ABGELEGT ${Array(32).fill('AB').join(':')}\nAUSGELIEFERT \n` : '', stderr: 'grund' }; }, async () => undefined);
    const z = { zugang: 'h', ordner: '/srv/a/tls', uid: 65532, container: 'c', adresse: '10.0.0.2:3443' };
    expect(await a.ablegen(z, 'KETTE', 'GEHEIM', 'f'.repeat(64))).toEqual({ neuGeladen: true });
    expect(l.filter(x => x.e).map(x => x.e)).toEqual(['KETTE', 'GEHEIM']); expect(l.some(x => /GEHEIM|'/.test(x.s))).toBe(false);
    expect(await a.gelesen(z, 'a.example.org')).toEqual({ abgelegt: 'ab'.repeat(32) });
    code = 3; await expect(a.entfernen(z)).rejects.toThrow('Exit 3: grund'); await expect(a.entfernen({ ...z, ordner: '/etc' })).rejects.toThrow('ungültiger');
  });
  it('Skripte laufen wirklich (Linux): Paarwechsel, fremder Ordner, falscher Hash, Entfernen', async () => {
    if (process.platform === 'win32') return;
    const o = await mkdtemp(path.join(tmpdir(), 'abl-')); const t = `${o}/a/tls`; const uid = process.getuid!();
    const sh = (s: string, e = '') => execFileSync('sh', ['-c', s], { input: e, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); const h = (x: string) => createHash('sha256').update(x).digest('hex');
    try {
      for (const v of ['z-1', 'z-2']) {
        sh(ABLAGE_SKRIPTE.vorbereiten(t, v)); sh(ABLAGE_SKRIPTE.schreiben(t, v, 'fullchain.pem'), `K${v}`); sh(ABLAGE_SKRIPTE.schreiben(t, v, 'privkey.pem'), `S${v}`);
        expect(() => sh(ABLAGE_SKRIPTE.umschalten(t, v, uid, h('falsch'), h(`S${v}`)))).toThrow(); expect(sh(ABLAGE_SKRIPTE.umschalten(t, v, uid, h(`K${v}`), h(`S${v}`)))).toContain('ABGELEGT');
        expect(await readFile(`${t}/current/privkey.pem`, 'utf8')).toBe(`S${v}`);
      }
      expect(sh(`ls -A ${t}`).trim().split('\n').sort()).toEqual(['.alfred-zertifikat', 'current', 'z-2']);
      expect(sh(ABLAGE_SKRIPTE.entfernen(t))).toContain('ENTFERNT'); expect(sh(ABLAGE_SKRIPTE.entfernen(t))).toContain('ENTFERNT');
      sh(`mkdir -p ${t}; echo x > ${t}/fremd`); expect(() => sh(ABLAGE_SKRIPTE.vorbereiten(t, 'z-3'))).toThrow(); expect(() => sh(ABLAGE_SKRIPTE.entfernen(t))).toThrow();
    } finally { sh(`chmod -R u+w ${o}; rm -rf ${o}`); }
  });
});
