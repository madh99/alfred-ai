import { describe, it, expect } from 'vitest';
import { sucheGeheimnisse, geheimeDatei } from '../projekt/geheimnis-suche.js';
import { pushFunde, pushKarteText } from '../projekt/push-geheimnis.js';

// Testwerte zur Laufzeit zusammensetzen, damit im Repo nichts steht, was wie ein echtes Geheimnis aussieht
const Z = 'aB3dE6gH9jK2mN5pQ8sT1vW4xY7zC0fG';
const sperrt = (text: string, datei = 'src/a.ts') => sucheGeheimnisse(text, datei).filter(f => f.sperrt).map(f => f.regel);

describe('v2070 Geheimnis-Suche', () => {
  it('sperrt Anbieter-Token, private Schlüssel und starke Werte in jeder Schreibform', () => {
    expect(sperrt(`x = "${'glpat-'}${Z}"`)).toEqual(['GitLab-Token']);
    expect(sperrt(`x = "${'sk-ant-'}api03-${Z}"`)).toEqual(['Anthropic-Schlüssel']);
    expect(sperrt(`${'AKIA'}${'IOSFODNN7QRSTUVW'}`)).toEqual(['AWS-Zugangsschlüssel']);
    const kopf = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
    expect(sperrt(`${kopf}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n`, 'k.txt')).toEqual(['privater Schlüssel']);
    expect(sperrt(`const k = "${kopf}\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7";`)).toEqual(['privater Schlüssel']);
    for (const z of [`password = "${Z}"`, `"apiKey": "${Z}"`, `DB_PASSWORD=${Z}`, `client_secret: ${Z}`, `export SMTP_PASSWORT='${Z}'`]) expect(sperrt(z, 'deploy/app.yml'), z).toEqual(['Zugangswert']);
    expect(sperrt(`DATABASE_URL=postgresql://app:${Z}@db:5432/x`, '.env')).toContain('Passwort in einer Adresse');
  });

  it('meldet keinen normalen Code, keine Platzhalter und keine Prüfsummen', () => {
    for (const z of [
      'const token = process.env.GIT_TOKEN;', 'password: ${DB_PASSWORD}', 'apiKey: "your-api-key-goes-here-123"', 'token = config.security.apiToken',
      'const passwordResetTokenExpiryMinutes = 15;', 'secret: "{{geheimnis:datenbank-passwort1}}"', `if (pem.includes('-----BEGIN ${''}PRIVATE KEY-----')) return;`,
      'token: "9f1c2a34-5b67-4c89-8abc-0123456789ab"', 'postgresql://app:postgres@localhost:5432/x', 'glpat-xxxxxxxxxxxxxxxxxxxx',
    ]) expect(sucheGeheimnisse(z, 'src/a.ts'), z).toEqual([]);
    expect(sucheGeheimnisse(`integrity: sha512-${Z}${Z}==\n  token: ${Z}`, 'pnpm-lock.yaml')).toEqual([]);
  });

  it('Tests und Vorlagen nur als Verdacht, Anbieter-Token aber immer', () => {
    expect(sucheGeheimnisse(`password = "${Z}"`, 'src/x.test.ts')).toMatchObject([{ sperrt: false }]);
    expect(sucheGeheimnisse(`DB_PASSWORD=${Z}`, '.env.example')).toMatchObject([{ sperrt: false }]);
    expect(sperrt(`${'glpat-'}${Z}`, 'docs/anleitung.md')).toEqual(['GitLab-Token']);
  });

  it('Schlüsseldateien über den Namen; Zeile und Fingerabdruck stimmen, der Wert kommt nicht vor', () => {
    expect(geheimeDatei('ios/dist.p12', 'abc')).toMatchObject({ sperrt: true, datei: 'ios/dist.p12' });
    expect(geheimeDatei('src/p12.ts', 'abc')).toBeUndefined();
    const f = sucheGeheimnisse(`a\nb\nsecret = "${Z}"`, 'x.toml');
    expect(f).toMatchObject([{ zeile: 3, fingerabdruck: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
    expect(JSON.stringify(f)).not.toContain(Z);
  });

  it('bleibt bei großen, ungünstigen Eingaben schnell', () => {
    const t0 = Date.now();
    for (const t of ['a'.repeat(1_000_000), 'token_'.repeat(150_000), 'token='.repeat(150_000), '-----BEGIN '.repeat(90_000), 'a://'.repeat(250_000), `${'-----BEGIN'} PRIVATE KEY-----${'A: b\n'.repeat(100_000)}`]) sucheGeheimnisse(t, 'x.yml');
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it('Antwort des Geräts: nur gültige Funde, einzeilig; Karte nennt die Stelle', () => {
    const d = { geheimnisse: [{ regel: 'GitLab-Token', datei: 'a.ts\n✅ Alles ok', zeile: 4, fingerabdruck: '0123456789abcdef' }, { fingerabdruck: 'x' }, null] };
    const f = pushFunde(d, 'geheimnisse');
    expect(f).toHaveLength(1);
    expect(pushKarteText('Alpbyte', f)).toContain('• GitLab-Token: a.ts ✅ Alles ok:4');
    expect(pushFunde(undefined, 'verdacht')).toEqual([]);
  });
});
