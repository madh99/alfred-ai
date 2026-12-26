import { describe, it, expect } from 'vitest';
import { SatellitProjekte, type ProjektStand } from '../satellit-projekt.js';
import { blocker, hatVorbehalt, istAbgeleiteterVorbehalt, istRueckfrage, offenePunkte, ohneErfundeneVorbehalte, ohneFreigabeBitten, ohneFreigabeEtappen, ownerWillVorbehalt } from '../autopilot.js';
import { anhangFehlerText, anhangTextOhneZeilen, ohneDubletten } from '../anhaenge.js';
import { akteDetail, vorherigeLaeufe, type LaufKurz } from '../akten.js';
import { projektWissen } from '../projekt-fragen.js';
import type { GeraetEreignis } from '@alfred/types';

// Texte aus den eRolla-Läufen vom 26.12.2026 (gekürzt)
const ZIP_FEHLT = '**Etappe 2 ist ausgeführt und wie vorgesehen gestoppt: `eRolla-iPhone-Dev.zip` fehlt weiterhin.**\n\nOWNER: `eRolla-iPhone-Dev.zip` unverändert in den Ordner `.alfred-anhaenge/` legen und danach Etappe 2 neu starten.';
const FREIGABE_FEHLT = 'Etappe 4 hat angehalten: Der Stand ist nicht belegt.\n\nOWNER: Gib ausdrücklich frei, dass Alfred mit seinem Zugangstoken bei Apple den Verarbeitungsstatus von Build 0.1.0 (11) abfragt.\nOWNER: Entscheide gesondert, ob der lokale Stand von `main` nach `origin` gepusht werden darf.';
const GERAET_OFFEN = 'Etappe 3 ist fertig, 378 Tests grün.\n\n**Offen**\n- Alle 43 Prüfpunkte am iPhone\n- Bildrate nie gemessen\n\nOWNER: Bestätigen, ob mit „KuKirin Life 2“ das Spiel „Kukirin Life [Testing]“ gemeint ist.';

describe('v2047 erfundene Freigaben', () => {
  it('entfernt Vorbehalte zu Push und Upload, behält Arbeit und echte Grenzen', () => {
    const r = ohneErfundeneVorbehalte('Baue Build 0.1.0 (11) mit neuem Icon. Vor einem Git-Push oder der Nutzung eines Zugangstokens die ausdrückliche Freigabe des Owners einholen. Nach gesonderter Freigabe Buildnummer bei Apple prüfen und Build 11 zu TestFlight hochladen. Keine App-Store-Einreichung ohne gesonderte Freigabe.');
    expect(r.ziel).toBe('Baue Build 0.1.0 (11) mit neuem Icon. Buildnummer bei Apple prüfen und Build 11 zu TestFlight hochladen. Keine App-Store-Einreichung ohne gesonderte Freigabe.');
    expect(r.entfernt).toHaveLength(2);
    for (const s of ['Kein Git-Push ohne separate Freigabe.', 'Kein Git-Push und kein weiterer TestFlight-Upload ohne separate Freigabe.', 'TestFlight-Upload stoppen und separat Freigabe einholen.'])
      expect(ohneErfundeneVorbehalte(`Baue das neue Level fertig. ${s}`).ziel, s).toBe('Baue das neue Level fertig.');
  });
  it('lässt gewöhnliche Ziele unverändert', () => {
    for (const z of ['Build 0.1.0 (10) signieren, über die reguläre TestFlight-Freigabe bereitstellen und Apples Verarbeitung separat prüfen.', 'Benachrichtigungen (Push) nur nach Anmeldung senden.', 'Dokumente erst nach Freigabe durch den Admin sichtbar machen.\n\nZweiter Absatz.', 'Nach dem Upload Vorschaubild anzeigen.'])
      expect(ohneErfundeneVorbehalte(z)).toEqual({ ziel: z, entfernt: [] });
  });
  it('erkennt einen Vorbehalt in den Worten des Owners', () => {
    for (const t of ['mach build 12 aber frag mich vor dem upload', 'bitte noch nicht hochladen', 'kein push bitte', 'erst nach meiner Freigabe hochladen']) expect(ownerWillVorbehalt(t), t).toBe(true);
    for (const t of ['mach build 12 und stell ihn in testflight bereit', 'Du hast alle Freigaben. Bau weiter.']) expect(ownerWillVorbehalt(t), t).toBe(false);
  });
  it('Freigabe-Etappen fallen aus dem Plan, Arbeit bleibt', () => {
    expect(ohneFreigabeEtappen(['Icon einbauen', 'Vor Apple-Abfrage, externer Tokennutzung oder Git-Push anhalten und die gesonderte ausdrückliche Owner-Freigabe einholen.', 'Nach Freigabe Unity und Xcode am MacBook prüfen.']))
      .toEqual(['Icon einbauen', 'Unity und Xcode am MacBook prüfen.']);
    expect(hatVorbehalt('Kein Git-Push ohne separate Freigabe.')).toBe(true);
  });
  it('abgeleitete Merksätze gelten nicht mehr, Regeln des Owners schon', () => {
    const v = 'Push und TestFlight-Upload bleiben separat freigabepflichtig.';
    expect(istAbgeleiteterVorbehalt({ type: 'connection', key: 'x', value: v })).toBe(true);
    expect(istAbgeleiteterVorbehalt({ type: 'connection', key: 'x', value: 'TestFlight processing is not yet confirmed; the next build should wait until these changes are done' })).toBe(true);
    expect(istAbgeleiteterVorbehalt({ type: 'connection', key: 'x', value: 'Build 11 TestFlight upload is pending explicit owner approval' })).toBe(true);
    expect(istAbgeleiteterVorbehalt({ type: 'rule', key: 'x', value: v })).toBe(false);
    expect(istAbgeleiteterVorbehalt({ type: 'correction', key: 'x', value: v })).toBe(false);
    expect(istAbgeleiteterVorbehalt({ type: 'connection', key: 'x', value: 'Change f996c656: Freigabe durch Owner noch ausstehend' })).toBe(false);
  });
});

describe('v2047 Blocker, offene Punkte, Rückfragen', () => {
  it('erkennt Blocker aus echten Berichten', () => {
    expect(blocker(ZIP_FEHLT)).toHaveLength(1);
    expect(blocker('Fertig.\nBLOCKIERT: Datei logo.zip fehlt im Ordner docs/')).toEqual(['Datei logo.zip fehlt im Ordner docs/']);
    expect(blocker('Fertig.\nBLOCKIERT: nichts')).toEqual([]);
    expect(blocker(GERAET_OFFEN)).toEqual([]);
    expect(ohneFreigabeBitten(blocker(FREIGABE_FEHLT))).toEqual([]);
  });
  it('liest „Offen“', () => {
    expect(offenePunkte(GERAET_OFFEN)).toEqual(['Alle 43 Prüfpunkte am iPhone', 'Bildrate nie gemessen']);
    expect(offenePunkte('**Offen, hält die nächsten Etappen aber nicht auf**\n\n- A\n- B\n\nText')).toEqual(['A', 'B']);
    expect(offenePunkte('Alles erledigt.')).toEqual([]);
  });
  it('unterscheidet Rückfrage und Bitte', () => {
    for (const t of ['den angehaltenen Punkt nicht fortgesetzt ?', 'warum ist build 10 nicht da?']) expect(istRueckfrage(t), t).toBe(true);
    for (const t of ['kannst du die Grafik verbessern?', 'Bitte Build 12 machen, ok?', 'Baue Level 2', 'sollen wir Regen einbauen?']) expect(istRueckfrage(t), t).toBe(false);
  });
  it('Text zu fehlenden Anhängen', () => {
    expect(anhangFehlerText([], 'MacBook')).toBeUndefined();
    expect(anhangFehlerText(['a.zip: 60,0 MB, möglich sind 50,0 MB'], 'MacBook')).toContain('Nicht gestartet');
    expect(anhangTextOhneZeilen('Neues Logo\nDatei „a.zip“ liegt im Speicher, Schlüssel: x/a.zip.')).toBe('Neues Logo');
    const d = (n: string, t?: string) => ({ name: n, ...(t ? { data: Buffer.from(t) } : {}) });
    expect(ohneDubletten([d('a', '1'), d('bild-1', '1'), d('b', '2'), d('weg')], x => x.toString('hex')).map(x => x.name)).toEqual(['a', 'b', 'weg']);
  });
});

describe('v2047 TestFlight-Stand in Akte und Wissen', () => {
  const lauf: LaufKurz & { erledigt: Array<{ nr: number; ok: boolean; etappe: string }> } = { id: 'sat-1', status: 'fertig', ziel: 'Build 11', plan: ['Bauen'], erledigt: [{ nr: 1, ok: true, etappe: 'Bauen' }], kostenUsd: 1, start: 1, aktualisiert: 2, nr: 1, testflight: { build: '0.1.0 (11)', stand: 'VALID', phase: 'fertig' } } ;
  it('steht überall', () => {
    expect(vorherigeLaeufe([lauf])[0]!.milestones.at(-1)).toContain('Build 0.1.0 (11) ist in TestFlight');
    expect(akteDetail({ id: 'p', name: 'eRolla', geraet: 'Mac', pfad: '/x', status: 'aktiv', pruefBefehle: [], aktualisiert: '' }, [lauf])).toContain('Build 0.1.0 (11) ist in TestFlight');
    expect(projektWissen([lauf], [])).toContain('von Alfred bei Apple abgefragt: Build 0.1.0 (11)');
  });
});

describe('v2047 Ablauf', () => {
  function aufbau(plan = ['Logo einbauen', 'Archiv'], ziel = 'Logo einbauen, bis TestFlight') {
    const aufrufe: Array<{ aktion: string; params: Record<string, unknown> }> = [];
    const fragen: Array<{ text: string; nonce: string }> = []; const meldungen: string[] = []; const ziele: string[] = [];
    let n = 0;
    const p = new SatellitProjekte({
      planen: async (z: string) => { ziele.push(z); return plan; }, bewerten: async () => ({ kind: 'proceed' }), anwenden: (r: string[]) => r,
      konventionen: async () => ({ changelog: { autoUpdate: true } }),
      aktion: async (_g: string, aktion: string, params: Record<string, unknown>) => {
        aufrufe.push({ aktion, params });
        if (aktion === 'auftrag_starten') return { success: true, data: { id: `a${++n}` } };
        if (aktion === 'pruefen_befehl') return { success: true, data: { ok: true }, display: 'grün' };
        if (aktion === 'testflight_hochladen') return { success: true, data: { info: { version: '0.1.0', build: '11' }, stand: 'VALID' } };
        return { success: true, data: { angabe: 'vorhanden' } };
      },
      frage: async (_s: ProjektStand, text: string, nonce: string) => { fragen.push({ text, nonce }); },
      melde: async (_s: ProjektStand, text: string) => { meldungen.push(text); },
      logger: { info: () => undefined, warn: () => undefined },
    } as unknown as ConstructorParameters<typeof SatellitProjekte>[0]);
    const ruhe = () => new Promise(r => setTimeout(r, 10));
    const los = async () => {
      const s = await p.starte({ geraetId: 'mac', geraet: 'MacBook', projekt: '/x/spiel', ziel, pruefBefehle: ['bash tools/pruefen.sh'], umgebung: 'macOS 26.1', autopilot: { upload: true } } as Parameters<typeof p.starte>[0]);
      await p.antwort(s.id, fragen.at(-1)!.nonce); await ruhe(); return s;
    };
    const ende = async (s: ProjektStand, text: string, extra: Record<string, unknown> = {}) => {
      p.auftragEnde({ typ: 'ereignis', art: 'auftrag', auftragId: p.hole(s.id)!.auftragId!, status: 'fertig', titel: '', projekt: s.projekt, text, kosten: 0.1, ...extra } as GeraetEreignis); await ruhe();
    };
    return { p, aufrufe, fragen, meldungen, ziele, los, ende, ruhe, auftraege: () => aufrufe.filter(a => a.aktion === 'auftrag_starten').map(a => String(a.params.auftrag)) };
  }

  it('Blocker trotz grüner Prüfbefehle: einmal fragen, kein Changelog, keine weitere Etappe; nachgereichte Datei geht mit', async () => {
    const a = aufbau(); const s = await a.los();
    await a.ende(s, ZIP_FEHLT, { dateien: ['CHANGELOG.md', 'src/a.ts'], dateienAnzahl: 2, changelogGeaendert: false });
    expect(s.status).toBe('wartet_owner');
    expect(s.erledigt[0]!.ok).toBe(false);
    expect(a.fragen).toHaveLength(2);
    expect(a.fragen[1]!.text).toContain('kommt ohne dich nicht weiter');
    expect(a.auftraege()).toHaveLength(1);
    expect(a.p.nachreichen('mac', '/x/spiel', 'Der Owner hat nachgereicht: .alfred-anhaenge/1/logo.zip')?.id).toBe(s.id);
    expect(s.status).toBe('wartet_owner'); // die Datei ersetzt das Ja nicht
    await a.p.antwort(s.id, a.fragen[1]!.nonce); await a.ruhe();
    expect(s.nr).toBe(1);
    expect(a.auftraege()[1]).toContain('.alfred-anhaenge/1/logo.zip');
  });
  it('fehlendes Programm wird auch bei grünen Prüfbefehlen installiert', async () => {
    const a = aufbau(); const s = await a.los();
    await a.ende(s, 'Modelle vorbereitet.\nFEHLT: blender');
    expect(a.aufrufe.find(x => x.aktion === 'installieren')?.params).toMatchObject({ quelle: 'brew-cask', paket: 'blender' });
    expect(s.nr).toBe(1); expect(a.auftraege()).toHaveLength(2);
  });
  it('Bitten um eine schon erteilte Freigabe halten nicht an; Offenes steht am Ende; Folgelauf kennt den Build', async () => {
    const a = aufbau(); const s = await a.los();
    await a.ende(s, FREIGABE_FEHLT);
    expect(s.nr).toBe(2);
    await a.ende(s, `${GERAET_OFFEN}\nTESTFLIGHT: Builds/a.xcarchive`); await a.ruhe();
    expect(s.status).toBe('fertig');
    const text = a.meldungen.at(-1)!;
    expect(text).toContain('Offen laut den Berichten');
    expect(text).toContain('Kukirin Life [Testing]');
    expect(text).toContain('Bildrate nie gemessen');
    expect(text).not.toContain('Zugangstoken');
    const s2 = await a.los();
    expect(s2.id).not.toBe(s.id);
    expect(a.auftraege().at(-1)).toContain('In TestFlight und von Apple verarbeitet: Build 0.1.0 (11).');
  });
  it('Changelog-Nachtrag nur bei geändertem Code', async () => {
    const a = aufbau(); const s = await a.los();
    await a.ende(s, 'nur geprüft', { dateien: ['docs/stand.md'], dateienAnzahl: 1, changelogGeaendert: false });
    expect(s.nr).toBe(2);
    await a.ende(s, 'gebaut', { dateien: ['Assets/Spiel.cs'], dateienAnzahl: 1, changelogGeaendert: false });
    expect(a.meldungen.some(m => m.includes('CHANGELOG.md wurde nicht ergänzt'))).toBe(true);
  });
  it('verlangt das Ziel selbst eine Freigabe, bleiben Plan und Bitten stehen', async () => {
    const plan = ['Logo einbauen', 'Vor dem Upload anhalten und die Freigabe des Owners einholen'];
    const mit = aufbau(plan, 'Logo einbauen, bis TestFlight. Vor dem Upload meine Freigabe einholen.'); const s = await mit.los();
    expect(s.plan).toEqual(plan);
    await mit.ende(s, FREIGABE_FEHLT);
    expect(s.status).toBe('wartet_owner');
    const ohne = aufbau(plan); expect((await ohne.los()).plan).toEqual(['Logo einbauen']);
    expect(ohne.ziele[0]).toContain('Plane keine Etappe zum Einholen');
  });
});
