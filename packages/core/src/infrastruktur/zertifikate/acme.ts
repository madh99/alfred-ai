/**
 * v2059 — Let's-Encrypt-Zertifikate per DNS-01 (Realfall 30.12. Redaktion alpbyte.games: Dienst nur im Heimnetz, HTTP-01 des Nginx Proxy
 * Managers unmöglich). Schlanker ACME-Client (RFC 8555) nur mit dem, was dafür nötig ist: Konto, Bestellung, DNS-01, Abschluss, Abruf.
 * Reine Logik; Netz, DNS und Zeit kommen von außen. Private Schlüssel stehen nie in Meldungen.
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';

export const ACME_PRODUKTION = 'https://acme-v02.api.letsencrypt.org/directory';
export const ACME_TEST = 'https://acme-staging-v02.api.letsencrypt.org/directory';

const b64u = (b: Buffer | string) => Buffer.from(b as string).toString('base64url');

// ── DER: Zertifikatsanforderung (PKCS#10, P-384, SHA-384) mit subjectAltName ──
const der = (tag: number, ...inhalt: Buffer[]): Buffer => {
  const b = Buffer.concat(inhalt); const n = b.length;
  const laenge = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...laenge]), b]);
};
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const OID_SAN = '551d11', OID_EXTENSION_REQUEST = '2a864886f70d01090e', OID_ECDSA_SHA384 = '2a8648ce3d040303';

/** Betreff bleibt leer (der CN ist auf 64 Zeichen begrenzt und wird nicht mehr ausgewertet); maßgeblich sind die Namen im SAN */
export function erzeugeCsr(domains: string[], schluessel: KeyObject): Buffer {
  const san = der(0x30, ...domains.map(d => der(0x82, Buffer.from(d, 'ascii'))));
  const erweiterung = der(0x30, der(0x30, oid(OID_SAN), der(0x04, san)));
  const spki = createPublicKey(schluessel).export({ type: 'spki', format: 'der' });
  const kern = der(0x30, der(0x02, Buffer.from([0])), der(0x30), spki, der(0xa0, der(0x30, oid(OID_EXTENSION_REQUEST), der(0x31, erweiterung))));
  return der(0x30, kern, der(0x30, oid(OID_ECDSA_SHA384)), der(0x03, Buffer.from([0]), sign('sha384', kern, schluessel)));
}

/** P-384 für Zertifikat und Konto; Signaturen dazu ES384 (die SHA-256-Werte weiter unten schreibt das ACME-Protokoll fest vor) */
export const neuerSchluessel = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey;

export interface AcmeAntwort { status: number; kopf: (name: string) => string | null; text: string }
export interface AcmeDeps {
  abruf: (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => Promise<AcmeAntwort>;
  /** TXT-Eintrag anlegen; liefert die Funktion zum Entfernen */
  txtSetzen: (domain: string, name: string, wert: string) => Promise<() => Promise<void>>;
  /** wartet, bis der Eintrag an den zuständigen Nameservern sichtbar ist (sonst Fehler) */
  txtSichtbar: (name: string, wert: string) => Promise<void>;
  schlafe: (ms: number) => Promise<void>;
  verzeichnis: string;
  konto: KeyObject;
}

export class AcmeFehler extends Error { constructor(text: string, readonly typ = '', readonly status = 0) { super(text); } }

interface Verzeichnis { newNonce: string; newAccount: string; newOrder: string }
interface Bestellung { status: string; authorizations: string[]; finalize: string; certificate?: string; error?: { detail?: string } }
interface Berechtigung { status: string; identifier: { value: string }; challenges: Array<{ type: string; url: string; token: string; error?: { detail?: string } }> }

/** Ein vollständiger Ausstellungslauf. Angelegte TXT-Einträge werden immer wieder entfernt, auch bei Fehlern. */
export async function stelleAus(d: AcmeDeps, domains: string[], schluessel: KeyObject): Promise<{ kette: string; aufraeumFehler: string[] }> {
  const start = await d.abruf(d.verzeichnis, { method: 'GET' });
  if (start.status !== 200) throw new AcmeFehler(`Let's Encrypt nicht erreichbar: HTTP ${start.status}`, '', start.status);
  const verz = JSON.parse(start.text) as Verzeichnis;
  const { kty, crv, x, y } = createPublicKey(d.konto).export({ format: 'jwk' }) as { kty: string; crv: string; x: string; y: string };
  const jwk = { crv, kty, x, y }; // Reihenfolge für den Fingerabdruck vorgeschrieben (RFC 7638)
  const daumen = b64u(createHash('sha256').update(JSON.stringify(jwk)).digest());
  let nonce: string | null = null; let kid: string | undefined;

  const post = async (url: string, inhalt?: unknown): Promise<AcmeAntwort> => {
    for (let v = 1; ; v++) {
      nonce ??= (await d.abruf(verz.newNonce, { method: 'HEAD' })).kopf('replay-nonce');
      if (!nonce) throw new AcmeFehler("Let's Encrypt: keine Nonce erhalten");
      const geschuetzt = b64u(JSON.stringify({ alg: 'ES384', nonce, url, ...(kid ? { kid } : { jwk }) }));
      const nutzlast = inhalt === undefined ? '' : b64u(JSON.stringify(inhalt));
      const signature = b64u(sign('sha384', Buffer.from(`${geschuetzt}.${nutzlast}`), { key: d.konto, dsaEncoding: 'ieee-p1363' }));
      const r = await d.abruf(url, { method: 'POST', headers: { 'Content-Type': 'application/jose+json' }, body: JSON.stringify({ protected: geschuetzt, payload: nutzlast, signature }) });
      nonce = r.kopf('replay-nonce');
      if (r.status < 400) return r;
      let p: { type?: string; detail?: string } = {}; try { p = JSON.parse(r.text) as typeof p; } catch { /* kein JSON */ }
      const typ = String(p.type ?? '').split(':').pop()!;
      // nur Vorübergehendes wiederholen: verbrauchte Nonce sofort, Serverfehler mit Pause; Mengenbegrenzungen nie. 404 auf eben erst
      // angelegte Objekte („No such authorization“, „Certificate not found“) kommt bei Let's Encrypt zeitweise vor (Realfall 30.12.)
      if (v < 5 && (typ === 'badNonce' || r.status >= 500 || r.status === 404)) { if (typ !== 'badNonce') await d.schlafe(5_000 * v); continue; }
      throw new AcmeFehler(`Let's Encrypt HTTP ${r.status}${typ ? ` (${typ})` : ''}: ${String(p.detail ?? '').slice(0, 300) || 'ohne Begründung'}`, typ, r.status);
    }
  };
  const lies = async <T>(url: string) => JSON.parse((await post(url)).text) as T;

  kid = (await post(verz.newAccount, { termsOfServiceAgreed: true })).kopf('location') ?? undefined;
  if (!kid) throw new AcmeFehler("Let's Encrypt: kein Konto erhalten");
  const antwort = await post(verz.newOrder, { identifiers: domains.map(value => ({ type: 'dns', value })) });
  const bestellUrl = antwort.kopf('location');
  if (!bestellUrl) throw new AcmeFehler("Let's Encrypt: Bestellung ohne Adresse");
  let bestellung = JSON.parse(antwort.text) as Bestellung;

  const weg: Array<() => Promise<void>> = []; const aufraeumFehler: string[] = [];
  try {
    for (const url of bestellung.authorizations) {
      let a = await lies<Berechtigung>(url);
      if (a.status === 'valid') continue;
      const c = a.challenges.find(z => z.type === 'dns-01');
      if (!c) throw new AcmeFehler(`${a.identifier.value}: keine DNS-Prüfung angeboten`);
      const wert = b64u(createHash('sha256').update(`${c.token}.${daumen}`).digest()); const name = `_acme-challenge.${a.identifier.value}`;
      weg.push(await d.txtSetzen(a.identifier.value, name, wert));
      await d.txtSichtbar(name, wert);
      await post(c.url, {});
      for (let i = 0; i < 40 && (i === 0 || a.status === 'pending'); i++) { await d.schlafe(3_000); a = await lies<Berechtigung>(url); }
      if (a.status !== 'valid') throw new AcmeFehler(`${a.identifier.value}: DNS-Prüfung ${a.status} — ${a.challenges.find(z => z.type === 'dns-01')?.error?.detail?.slice(0, 300) ?? 'ohne Begründung'}`);
    }
    const warte = async (solange: string, ms: number) => { for (let i = 0; i < 40 && bestellung.status === solange; i++) { await d.schlafe(ms); bestellung = await lies<Bestellung>(bestellUrl); } };
    await warte('pending', 1_500);
    if (bestellung.status === 'ready') {
      try { bestellung = JSON.parse((await post(bestellung.finalize, { csr: b64u(erzeugeCsr(domains, schluessel)) })).text) as Bestellung; }
      catch (err) {
        // „Order was already processing“ nach einer Wiederholung: der erste Abschluss kam an — die Bestellung selbst entscheidet
        bestellung = await lies<Bestellung>(bestellUrl);
        if (bestellung.status !== 'processing' && bestellung.status !== 'valid') throw err;
      }
    }
    await warte('processing', 3_000);
    if (bestellung.status !== 'valid' || !bestellung.certificate) throw new AcmeFehler(`Bestellung ${bestellung.status}: ${bestellung.error?.detail?.slice(0, 300) ?? 'kein Zertifikat'}`);
    return { kette: (await post(bestellung.certificate)).text, aufraeumFehler };
  } finally {
    for (const w of weg) await w().catch((e: Error) => { aufraeumFehler.push(e.message.slice(0, 200)); });
  }
}

export interface ZertStand { domains: string[]; aussteller: string; von: string; bis: string; fingerabdruck: string }

/** Kette prüfen: Namen, Laufzeit, passender Schlüssel, Unterschrift durch das Zwischenzertifikat. Wirft mit Grund. */
export function pruefeKette(kette: string, schluessel: KeyObject, domains: string[], jetzt = Date.now()): ZertStand {
  const [blatt, zwischen] = (kette.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []).map(t => new X509Certificate(t));
  if (!blatt || !zwischen) throw new Error('Kette unvollständig (Zertifikat und Zwischenzertifikat nötig)');
  if (!blatt.checkPrivateKey(schluessel)) throw new Error('Zertifikat passt nicht zum Schlüssel');
  if (!blatt.checkIssued(zwischen) || !blatt.verify(zwischen.publicKey)) throw new Error('Zertifikat ist nicht vom Zwischenzertifikat unterschrieben');
  const fehlt = domains.filter(d => !blatt.checkHost(d, { wildcards: false })); if (fehlt.length) throw new Error(`Zertifikat deckt ${fehlt.join(', ')} nicht ab`);
  const von = Date.parse(blatt.validFrom), bis = Date.parse(blatt.validTo);
  if (!(von <= jetzt + 3_600_000 && bis > jetzt)) throw new Error(`Zertifikat gilt nicht jetzt (${blatt.validFrom} – ${blatt.validTo})`);
  return { domains, aussteller: /CN=(.+)/.exec(blatt.issuer)?.[1] ?? blatt.issuer, von: new Date(von).toISOString(), bis: new Date(bis).toISOString(), fingerabdruck: blatt.fingerprint256.replace(/:/g, '').toLowerCase() };
}

/**
 * Erneuern, sobald höchstens 40 % der Laufzeit übrig sind — nie über feste Tage: Let's Encrypt kürzt die Laufzeit am 10.02.2027 auf
 * 64 und am 16.02.2028 auf 45 Tage. 90 Tage → ab 36 Tagen, 64 → ab 25, 45 → ab 18 Tagen Rest.
 */
export function erneuerungFaellig(z: Pick<ZertStand, 'von' | 'bis'>, jetzt = Date.now()): boolean {
  const von = Date.parse(z.von), bis = Date.parse(z.bis);
  return !(bis - jetzt > (bis - von) * 0.4);
}
