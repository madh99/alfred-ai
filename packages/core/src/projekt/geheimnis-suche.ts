import { createHash } from 'node:crypto';

/**
 * v2070 — Geheimnis-Suche vor dem Push vom Gerät (Spec Projekte, „Geheimnis-Suche vor Push“).
 *
 * Reine Textprüfung ohne Modell. Zwei Stufen:
 * - `sperrt: true`  — eindeutige Formate (Schlüssel, Anbieter-Token) und starke Zufallswerte hinter einem Geheimnis-Namen: kein Push.
 * - `sperrt: false` — Verdacht (schwache Werte, Beispiel- und Testdateien): der Push läuft, die Stelle wird genannt.
 *
 * Der gefundene Wert verlässt diese Funktion nie: Ergebnis sind Regel, Datei, Zeile und ein Fingerabdruck (SHA-256, gekürzt), mit dem
 * der Owner genau diesen Wert freigeben kann.
 */
export interface GeheimnisFund { regel: string; datei: string; zeile: number; fingerabdruck: string; sperrt: boolean }

interface Regel { name: string; muster: RegExp; /** Gruppe mit dem Wert (Standard 0) */ gruppe?: number }

/** Anbieter-Formate: feste Präfixe und Längen, praktisch keine Fehltreffer. */
const FORMATE: Regel[] = [
  { name: 'GitLab-Token', muster: /\bgl(?:pat|dt|rt|ptt|cbt|ft|soat)-[A-Za-z0-9_-]{20,}/g },
  { name: 'GitHub-Token', muster: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g },
  { name: 'Anthropic-Schlüssel', muster: /\bsk-ant-[A-Za-z0-9_-]{24,}/g },
  { name: 'OpenAI-Schlüssel', muster: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g },
  { name: 'AWS-Zugangsschlüssel', muster: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'Google-API-Schlüssel', muster: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  { name: 'Slack-Token', muster: /\bxox[abeprs]-[A-Za-z0-9-]{20,}/g },
  { name: 'Stripe-Schlüssel', muster: /\b[sr]k_live_[A-Za-z0-9]{20,}/g },
  { name: 'SendGrid-Schlüssel', muster: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{30,}/g },
  { name: 'npm-Token', muster: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { name: 'Hugging-Face-Token', muster: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { name: 'Telegram-Bot-Token', muster: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { name: 'Entra-Anwendungsgeheimnis', muster: /(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}(?![A-Za-z0-9_~.-])/g },
];

/** Kopfzeile UND Schlüsselinhalt: Code, der nur die Kopfzeile sucht oder nennt, ist kein Fund. `\\n` = in einer Zeichenkette. */
const PRIVATER_SCHLUESSEL = /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:\s|\\r|\\n|["'+,])*(?:[A-Za-z-]+: [^\n]*(?:\s|\\n)+)*([A-Za-z0-9+/=]{40,})/g;
/** user:passwort@host in Verbindungsadressen. */
const ADRESSE = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`<>]{1,80}:([^\s/@"'`<>]{6,200})@[A-Za-z0-9.-]+/gi;
/** name = "wert" bzw. name: wert — der Wert muss selbst stark genug sein. */
const ZUWEISUNG = /(?:^|[^A-Za-z0-9])[A-Za-z0-9_.-]{0,40}(?:passw(?:or[dt])?|passwort|kennwort|pwd|secret|geheimnis|api[_-]?key|access[_-]?key|auth[_-]?token|token|credential)s?[A-Za-z0-9_-]{0,20}["']?\s*(?::=|=>|[:=])\s*(["'`]?)([A-Za-z0-9+/_=.~!@#$%^&*-]{16,200})\1(?=$|[\s,;)}\]"'`])/gim;

/** Dateien, die als Ganzes ein Geheimnis sind — unabhängig vom Inhalt. */
const GEHEIM_DATEI = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p12|pfx|p8|jks|keystore|kdbx|mobileprovision\.key)|\.git-credentials|\.pgpass|\.netrc)$/i;
/** Echte Umgebungsdateien; .env.example u. ä. sind Vorlagen. */
const ENV_DATEI = /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)*$/i;
const VORLAGE = /(?:example|sample|template|beispiel|vorlage|muster|dist)/i;
const TESTDATEI = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?|testdata|spec|docs?)\/|\.(?:test|spec)\.[A-Za-z0-9]+$|\.(?:md|mdx|rst|adoc)$/i;
/** Erzeugte Dateien: Prüfsummen und gepackter Code; feste Formate werden auch hier gesucht. */
const ERZEUGT = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|composer\.lock|Cargo\.lock|poetry\.lock|go\.sum|Podfile\.lock)$|\.(?:min\.js|min\.css|map|svg)$/i;

const PLATZHALTER = /^(?:\$|<|\{|%|\*|x{4,}|\.{3})|\$\{|\{\{|%[A-Z_]+%|process\.env|os\.environ|getenv|import\.meta|(?:example|beispiel|changeme|change[_-]me|platzhalter|placeholder|dummy|redacted|geschwaerzt|your[_-]|dein[_-]|test[_-]?(?:key|token|secret|passw)|insert[_-]|todo)/i;

/** Shannon-Entropie in Bit je Zeichen. */
export function entropie(s: string): number {
  const n = new Map<string, number>();
  for (const z of s) n.set(z, (n.get(z) ?? 0) + 1);
  let e = 0;
  for (const k of n.values()) { const p = k / s.length; e -= p * Math.log2(p); }
  return e;
}

/** Zufallswert statt Bezeichner: Ziffern und Buchstaben gemischt, hohe Entropie, kein Platzhalter, kein Pfad oder Ausdruck. */
function zufaellig(wert: string): boolean {
  if (PLATZHALTER.test(wert)) return false;
  if (!/\d/.test(wert) || !/[A-Za-z]/.test(wert)) return false;
  if (/bcdefgh|3456789|qwertz|qwerty/i.test(wert)) return false; // Zeichentabelle, Muster
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(wert)) return false; // UUID
  if (/^(?:sha\d{3}[-:]|https?:|\.{0,2}\/)/i.test(wert)) return false;
  if (/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(wert)) return false; // config.alter.token1
  if ((wert.match(/\d/g) ?? []).length < 3) return false; // camelCase-Namen mit einzelner Ziffer
  return entropie(wert) >= (/^[0-9a-f]+$/i.test(wert) ? 3.0 : 3.6);
}

export function geheimnisFingerabdruck(wert: string): string { return createHash('sha256').update(wert).digest('hex').slice(0, 16); }

/** Dateiname allein reicht für einen Fund (Binärdateien, Schlüsselbunde). `inhaltId` = Blob-Kennung als Fingerabdruck. */
export function geheimeDatei(datei: string, inhaltId: string): GeheimnisFund | undefined {
  const pfad = datei.replace(/\\/g, '/');
  if (!GEHEIM_DATEI.test(pfad)) return undefined;
  return { regel: 'Schlüsseldatei', datei: pfad, zeile: 1, fingerabdruck: geheimnisFingerabdruck(inhaltId), sperrt: true };
}

/** Einen Text prüfen. Je Wert und Datei ein Fund (erste Stelle). */
export function sucheGeheimnisse(text: string, datei: string): GeheimnisFund[] {
  const pfad = datei.replace(/\\/g, '/');
  const weich = TESTDATEI.test(pfad) || VORLAGE.test(pfad.split('/').pop() ?? '');
  const istEnv = ENV_DATEI.test(pfad) && !VORLAGE.test(pfad);
  const funde = new Map<string, GeheimnisFund>();
  let umbrueche: number[] | undefined;
  const zeileVon = (index: number): number => {
    if (!umbrueche) { umbrueche = []; for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) umbrueche.push(i); }
    let lo = 0; let hi = umbrueche.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (umbrueche[m]! < index) lo = m + 1; else hi = m; }
    return lo + 1;
  };
  const merke = (regel: string, wert: string, index: number, sperrt: boolean): void => {
    const fingerabdruck = geheimnisFingerabdruck(wert);
    const alt = funde.get(fingerabdruck);
    if (alt) { if (sperrt && !alt.sperrt) { alt.sperrt = true; alt.regel = regel; } return; }
    funde.set(fingerabdruck, { regel, datei: pfad, zeile: zeileVon(index), fingerabdruck, sperrt });
  };
  for (const r of FORMATE) {
    for (const m of text.matchAll(r.muster)) {
      const wert = m[r.gruppe ?? 0]!;
      // Beispielwerte wie glpat-xxxxxxxx oder sk-ant-aaaa…: kein echter Zufall
      if (PLATZHALTER.test(wert) || entropie(wert.replace(/^[A-Za-z]+[-_]/, '')) < 3.0) continue;
      merke(r.name, wert, m.index, true);
    }
  }
  for (const m of text.matchAll(PRIVATER_SCHLUESSEL)) {
    if (entropie(m[1]!) < 3.5) continue;
    merke('privater Schlüssel', m[1]!, m.index, !TESTDATEI.test(pfad));
  }
  if (ERZEUGT.test(pfad)) return [...funde.values()];
  for (const m of text.matchAll(ADRESSE)) {
    const wert = m[1]!;
    if (PLATZHALTER.test(wert) || /^(?:password|passwort|postgres|secret|geheim|admin|root|user)\d{0,4}$/i.test(wert)) continue;
    merke('Passwort in einer Adresse', wert, m.index, !weich && wert.length >= 12 && zufaellig(wert));
  }
  for (const m of text.matchAll(ZUWEISUNG)) {
    const wert = m[2]!;
    if (!zufaellig(wert)) continue;
    // Ohne Anführungszeichen ist der Wert in Programmcode meist ein Ausdruck, in Konfigurationsdateien ein echter Wert
    const konfig = istEnv || /\.(?:env|ya?ml|ini|conf|cfg|properties|toml|json|sh|ps1)$/i.test(pfad) || /(?:^|\/)\.env/.test(pfad);
    if (!m[1] && !konfig) continue;
    merke('Zugangswert', wert, m.index + m[0].lastIndexOf(wert), !weich && wert.length >= 20);
  }
  return [...funde.values()];
}

/** Zeile für Meldungen — ohne Wert. */
export function fundZeile(f: GeheimnisFund): string { return `${f.regel}: ${f.datei}:${f.zeile}`; }
