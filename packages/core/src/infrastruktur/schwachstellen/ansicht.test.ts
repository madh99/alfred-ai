import { describe, it, expect } from 'vitest';
import { uebersicht, detail, type AnsichtKomponente, type AnsichtTreffer } from './ansicht.js';

const JETZT = Date.parse('2026-11-29T12:00:00Z');
const k = (host: string, name: string, x: Partial<AnsichtKomponente> = {}): AnsichtKomponente => ({ id: `id-${name}`, schluessel: `${host}/${name}`, host, name, art: 'container', erreichbar: false, nichtGeprueft: [], zuletzt: '2026-11-29T05:00:00Z', ...x });
const t = (komp: string, id: string, x: Partial<AnsichtTreffer> = {}): AnsichtTreffer => ({ komponente: komp, id, paket: 'app', installiert: '1.0', schwere: 'hoch', stufe: 'hoch', titel: id, link: '', quellen: ['github'], aliase: [], erkannt: '2026-11-28T00:00:00Z', ...x });

describe('v1980 Schwachstellen-Übersicht (Etappe B)', () => {
  it('Handlungsbedarf, Frist, überfällig, Status aus dem verknüpften Change, Ampel', () => {
    const komps = [k('h1', 'vault', { anwendung: 'app', version: '1.0' }), k('h1', 'nginx'), k('h2', 'alt')];
    const tr = [
      // kritisch mit Fix, erkannt vor 3 Tagen → Frist 48 h abgelaufen
      t('h1/vault', 'CVE-1', { stufe: 'kritisch', cvss: 9.8, behoben: '1.2', erkannt: '2026-11-26T00:00:00Z' }),
      t('h1/vault', 'CVE-1', { stufe: 'kritisch', paket: 'app2', behoben: '1.2', erkannt: '2026-11-26T00:00:00Z' }), // gleiche CVE zählt einmal
      // Basis-Paket (nur Trivy) kritisch ohne Fix und ohne KEV → kein Handlungsbedarf
      t('h1/nginx', 'CVE-2', { stufe: 'kritisch', quellen: ['trivy'], paket: 'libgnutls', epss: 0.73 }),
      // hoch ohne Fix → kein Handlungsbedarf; behobener Treffer zählt nicht
      t('h2/alt', 'CVE-3', { stufe: 'hoch' }),
      t('h2/alt', 'CVE-4', { stufe: 'kritisch', behoben: '2', behobenAm: '2026-11-28T00:00:00Z' }),
    ];
    const u = uebersicht(komps, tr, new Map([['sicherheit:h1:vault', { id: 'c1', titel: 'A2 x – Vaultwarden', status: 'submitted' }]]), JETZT);
    expect(u.offen).toEqual({ kritisch: 2, hoch: 1, mittel: 0, niedrig: 0 });
    expect(u.handlungsbedarf).toEqual({ kritisch: 1, hoch: 0 });
    expect(u.ampel).toBe('rot');
    expect(u.ueberfaellig).toBe(1);
    expect(u.aeltesteUeberfaellig).toBe('2026-11-28T00:00:00.000Z');
    const [z0, ...rest] = u.zeilen;
    expect(z0).toMatchObject({ name: 'vault', handlungsbedarf: true, ueberfaellig: true, status: 'Change geplant', cvss: 9.8, ziel: '1.2', zaehler: { kritisch: 1 } });
    expect(rest.map(z => [z.name, z.status])).toEqual([['nginx', 'kein Handlungsbedarf'], ['alt', 'kein Handlungsbedarf']]);
    expect(u.ohneZuordnung).toBe(2);
  });

  it('ohne Handlungsbedarf grün; laufender Change → „Change läuft“; abgeschlossener → „offen“', () => {
    expect(uebersicht([k('h', 'a')], [t('h/a', 'CVE-9', { stufe: 'mittel' })], new Map(), JETZT).ampel).toBe('gruen');
    const hoch = [t('h/a', 'CVE-5', { stufe: 'hoch', behoben: '2' })];
    expect(uebersicht([k('h', 'a')], hoch, new Map([['sicherheit:h:a', { id: 'c', titel: 'x', status: 'in_progress' }]]), JETZT).zeilen[0]!.status).toBe('Change läuft');
    const u = uebersicht([k('h', 'a')], hoch, new Map([['sicherheit:h:a', { id: 'c', titel: 'x', status: 'completed' }]]), JETZT);
    expect(u.zeilen[0]!.status).toBe('offen');
    expect(u.ampel).toBe('gelb');
    expect(u.zeilen[0]!.frist).toBe('2026-12-05T00:00:00.000Z'); // 7 Tage ab dem ersten Erkennen
  });

  it('Detail: nur offene Treffer der Komponente, Handlungsbedarf zuerst, Basis markiert', () => {
    const komp = k('h', 'a');
    const d = detail(komp, [
      t('h/a', 'CVE-B', { stufe: 'kritisch', quellen: ['trivy'] }),
      t('h/a', 'CVE-A', { stufe: 'hoch', behoben: '2', cvss: 7.5 }),
      t('h/a', 'CVE-X', { behobenAm: '2026-11-28T00:00:00Z' }),
      t('h/b', 'CVE-Y'),
    ]);
    expect(d.treffer.map(x => [x.id, x.handlungsbedarf, x.basis])).toEqual([['CVE-A', true, false], ['CVE-B', false, true]]);
    expect(d.gesamt).toBe(2);
    expect(d.gekuerzt).toBe(false);
  });
});
