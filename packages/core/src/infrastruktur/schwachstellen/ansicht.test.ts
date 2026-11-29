import { describe, it, expect } from 'vitest';
import { uebersicht, detail, verlauf, alsKomponente, type AnsichtKomponente, type AnsichtTreffer } from './ansicht.js';
import { handlungsbedarf } from './bewertung.js';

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

describe('v1982 akzeptieren, Verlauf, Behebungszeit, Change vorschlagen', () => {
  it('akzeptiert bis: kein Handlungsbedarf, Status „akzeptiert“; abgelaufen oder KEV → wieder Handlungsbedarf', () => {
    const offen = t('h/a', 'CVE-1', { stufe: 'kritisch', behoben: '2', akzeptiertBis: '2026-12-31T23:59:59.000Z', akzeptiertGrund: 'kein Netz' });
    const u = uebersicht([k('h', 'a')], [offen], new Map(), JETZT);
    expect(u.zeilen[0]).toMatchObject({ handlungsbedarf: false, status: 'akzeptiert', akzeptiertBis: '2026-12-31T23:59:59.000Z', akzeptiertGrund: 'kein Netz' });
    expect(u.ampel).toBe('gruen');
    expect(uebersicht([k('h', 'a')], [{ ...offen, akzeptiertBis: '2026-11-01T00:00:00Z' }], new Map(), JETZT).zeilen[0]!.status).toBe('offen');
    expect(uebersicht([k('h', 'a')], [{ ...offen, kev: '2026-11-20' }], new Map(), JETZT).zeilen[0]!.handlungsbedarf).toBe(true);
    // nichts, was ohnehin kein Handlungsbedarf ist, wird als „akzeptiert“ ausgewiesen
    expect(uebersicht([k('h', 'a')], [t('h/a', 'CVE-2', { stufe: 'mittel', akzeptiertBis: '2026-12-31T00:00:00Z' })], new Map(), JETZT).zeilen[0]!.status).toBe('kein Handlungsbedarf');
    expect(detail(k('h', 'a'), [offen], JETZT).treffer[0]!.handlungsbedarf).toBe(false);
    expect(handlungsbedarf({ stufe: 'kritisch', behoben: '2', akzeptiertBis: '2999-01-01T00:00:00Z' })).toBe(false);
  });

  it('Verlauf: offen je Tag und Stufe aus erkannt/behoben; Behebungszeit nur im Zeitraum behobene', () => {
    const v = verlauf([
      { komponente: 'h/a', id: 'CVE-1', stufe: 'kritisch', erkannt: '2026-11-26T08:00:00Z', behobenAm: '2026-11-28T06:00:00Z' }, // 26., 27. offen; am 28. behoben
      { komponente: 'h/a', id: 'CVE-2', stufe: 'hoch', erkannt: '2026-11-27T08:00:00Z' },
      { komponente: 'h/b', id: 'CVE-3', stufe: 'hoch', erkannt: '2026-11-27T08:00:00Z', behobenAm: '2026-11-27T20:00:00Z' }, // am selben Tag behoben → nie am Tagesende offen
      { komponente: 'h/a', id: 'CVE-4', stufe: 'niedrig', erkannt: '2026-11-26T08:00:00Z' }, // nicht im Verlauf
      { komponente: 'h/a', id: 'CVE-5', stufe: 'mittel', erkannt: '2026-01-01T00:00:00Z', behobenAm: '2026-02-01T00:00:00Z' }, // vor dem Zeitraum behoben
    ], JETZT);
    expect(v.tage[0]!.datum).toBe('2026-09-01');
    const tag = (d: string) => v.tage.find(x => x.datum === d)!;
    expect(tag('2026-11-26')).toEqual({ datum: '2026-11-26', kritisch: 1, hoch: 0, mittel: 0 });
    expect(tag('2026-11-27')).toEqual({ datum: '2026-11-27', kritisch: 1, hoch: 1, mittel: 0 });
    expect(tag('2026-11-29')).toEqual({ datum: '2026-11-29', kritisch: 0, hoch: 1, mittel: 0 });
    expect(v.tage.at(-1)!.datum).toBe('2026-11-29');
    expect(v.behebung).toEqual([{ stufe: 'kritisch', anzahl: 1, mittelTage: 1.9 }, { stufe: 'hoch', anzahl: 1, mittelTage: 0.5 }]);
    // erst seit kurzem Daten → Verlauf beginnt beim ersten Erkennen
    expect(verlauf([{ komponente: 'h/a', id: 'CVE-1', stufe: 'hoch', erkannt: '2026-11-28T00:00:00Z' }], JETZT).tage.map(x => x.datum)).toEqual(['2026-11-28', '2026-11-29']);
  });

  it('Verlauf zählt wie die Kennzahl: je Komponente und CVE einmal (v1982 live: 18 Zeilen neben Kennzahl 13)', () => {
    const zeilen: AnsichtTreffer[] = [
      t('h/a', 'CVE-1', { stufe: 'kritisch', paket: 'libssl' }), t('h/a', 'CVE-1', { stufe: 'kritisch', paket: 'libcrypto' }), // gleiche CVE, zwei Pakete
      t('h/b', 'CVE-1', { stufe: 'hoch' }), // andere Komponente zählt eigen
      t('h/a', 'CVE-2', { stufe: 'hoch', paket: 'x', behobenAm: '2026-11-28T10:00:00Z' }), t('h/a', 'CVE-2', { stufe: 'hoch', paket: 'y' }), // eine Zeile noch offen
    ];
    const u = uebersicht([k('h', 'a'), k('h', 'b')], zeilen, new Map(), JETZT);
    const heute = verlauf(zeilen, JETZT).tage.at(-1)!;
    expect({ kritisch: heute.kritisch, hoch: heute.hoch }).toEqual({ kritisch: u.offen.kritisch, hoch: u.offen.hoch });
    expect(heute).toMatchObject({ kritisch: 1, hoch: 2 });
  });

  it('offene Gruppe zählt nur mit der Stufe ihrer offenen Zeilen (v1983 live: hoch 354 neben 353)', () => {
    const zeilen: AnsichtTreffer[] = [
      t('h/a', 'CVE-9', { stufe: 'hoch', paket: 'x', behobenAm: '2026-11-28T10:00:00Z' }), // behobene Zeile war hoch
      t('h/a', 'CVE-9', { stufe: 'mittel', paket: 'y' }), // offene Zeile nur mittel
    ];
    const u = uebersicht([k('h', 'a')], zeilen, new Map(), JETZT);
    const heute = verlauf(zeilen, JETZT).tage.at(-1)!;
    expect({ hoch: heute.hoch, mittel: heute.mittel }).toEqual({ hoch: u.offen.hoch, mittel: u.offen.mittel });
    expect(heute).toMatchObject({ hoch: 0, mittel: 1 });
  });

  it('alsKomponente: nur offene Treffer, Basis aus den Quellen, Annahme bleibt erhalten', () => {
    const komp = alsKomponente(k('h', 'a', { image: 'x:1' }), [
      t('h/a', 'CVE-1', { stufe: 'kritisch', behoben: '2', akzeptiertBis: '2999-01-01T00:00:00Z' }),
      t('h/a', 'CVE-2', { quellen: ['trivy'] }),
      t('h/a', 'CVE-3', { behobenAm: '2026-11-28T00:00:00Z' }),
    ]);
    expect(komp).toMatchObject({ art: 'container', image: 'x:1', geprueft: [], quellenFehler: false });
    expect(komp.treffer.map(x => [x.id, !!x.basis, x.akzeptiertBis ?? null])).toEqual([['CVE-1', false, '2999-01-01T00:00:00Z'], ['CVE-2', true, null]]);
  });
});
