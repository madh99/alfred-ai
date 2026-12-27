import { describe, it, expect } from 'vitest';
import type { GeraetEreignis } from '@alfred/types';
import { SatellitProjekte, type ProjektStand } from '../satellit-projekt.js';
import { bildTyp, bildUrteilAus, bildZeilen, istSichtbar, kriterienAus, kriterienStand, letzteArbeitsetappe, nurAmGeraet, vorabWerkzeuge, vorgabenAus, vorhandenBefehl, type Bild, type BildUrteil } from '../abnahme.js';

const PNG = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([n, n, n])]);

describe('v2048 Regeln', () => {
  it('Programme: genannt ja, verneint nein', () => {
    expect(vorabWerkzeuge('Baue die Roller in Blender nach und wandle Videos mit ffmpeg.')).toEqual(['blender', 'ffmpeg']);
    expect(vorabWerkzeuge('Modelle ohne Blender bauen, kein GIMP verwenden')).toEqual([]);
    expect(vorhandenBefehl('blender', false)).toContain('/Applications/Blender.app');
  });
  it('Vorgaben nur aus der Aufzählung unter der Überschrift', () => {
    expect(vorgabenAus('Leg diese festen Vorgaben fest. Sie gelten für alle weiteren Läufe:\n\n- Vorbild ist Kukirin Life.\n- Keine Markenlogos.\n\nDann bitte:\n- Roller bauen')).toEqual(['Vorbild ist Kukirin Life.', 'Keine Markenlogos.']);
    expect(vorgabenAus('Bitte umsetzen:\n- Roller bauen')).toEqual([]);
    expect(vorgabenAus('mach die Grafik besser')).toEqual([]);
  });
  it('Kriterien: nur brauchbare, höchstens sechs', () => {
    expect(kriterienAus('Hier: {"kriterien":["Roller haben sichtbare Bremsen","Roller haben sichtbare Bremsen",3,"x"]}')).toEqual(['Roller haben sichtbare Bremsen']);
    expect(kriterienAus('kein JSON')).toEqual([]);
    expect(kriterienAus(JSON.stringify({ kriterien: Array.from({ length: 9 }, (_, i) => `Kriterium Nummer ${i}`) }))).toHaveLength(6);
  });
  it('Kriterien-Stand aus dem Bericht', () => {
    const s = kriterienStand('**KRITERIUM 1: erfüllt — Bild a.png**\n- KRITERIUM 2: offen — Schatten fehlen\nKRITERIUM 3: OWNER — am iPhone prüfen\nKRITERIUM 9: erfüllt', 3);
    expect(s[1]!.stand).toBe('erfuellt'); expect(s[2]).toEqual({ stand: 'offen', beleg: 'Schatten fehlen' }); expect(s[3]!.stand).toBe('owner'); expect(s[9]).toBeUndefined();
  });
  it('sichtbare Etappen und letzte Arbeitsetappe', () => {
    expect(istSichtbar('Roller in Blender modellieren')).toBe(true);
    expect(istSichtbar('Datenmodell und Speicherstand erweitern')).toBe(false);
    expect(istSichtbar('Archiv mit neuem Icon für TestFlight bauen')).toBe(false);
    expect(letzteArbeitsetappe(['A', 'B', 'Archiv für TestFlight'])).toBe(2);
    expect(letzteArbeitsetappe(['A', 'Abgenommenen iOS-Stand mit der nächsten freien Buildnummer lokal exportieren und übergeben'])).toBe(1); // v2050 Realfall
  });
  it('Bildpfade nur im Projekt', () => {
    const z = bildZeilen('BILD vorher: docs/bilder/a.png\n**BILD nachher: `/x/spiel/docs/bilder/b.jpg`**\nBILD nachher: ../../.ssh/k.png\nBILD nachher: /etc/x.png', '/x/spiel');
    expect(z).toEqual({ vorher: ['docs/bilder/a.png'], nachher: ['docs/bilder/b.jpg'] });
    expect(bildZeilen('BILD: nicht möglich — kein Simulator', '/x').keine).toBe('kein Simulator');
    expect(bildTyp(PNG(1))).toBe('image/png'); expect(bildTyp(Buffer.from('kein Bild, nur Text'))).toBeUndefined();
  });
  it('Bildurteil: ohne klares Ergebnis keines', () => {
    expect(bildUrteilAus('{"ok":false,"maengel":["Rad schwebt"]}')).toEqual({ ok: false, maengel: ['Rad schwebt'] });
    expect(bildUrteilAus('{"ok":false,"maengel":[]}')!.ok).toBe(true);
    expect(bildUrteilAus('weiß nicht')).toBeUndefined();
  });
});

describe('v2052 Regeln', () => {
  it('nur noch am Gerät zu messen → Owner, andere Mängel bleiben offen', () => {
    for (const b of ['Materialien, Licht und FPS-Anzeige im Simulator geprüft; es fehlt die Messung der 60 FPS am iPhone', 'Simulator im Mittel 40,3 Bilder/s (vorher 40,1), er steht aber bei rund 40 an; iPhone nicht gemessen, 60 FPS nicht belegt']) expect(nurAmGeraet(b), b).toBe(true);
    for (const b of ['Simulator noch rund 3 % langsamer als Build 13; Messung am iPhone fehlt, 60 FPS sind nicht belegt', '40 fps', 'Schatten fehlen, am iPhone nicht geprüft', 'Schatten fehlen', '']) expect(nurAmGeraet(b), b).toBe(false);
    expect(kriterienStand('KRITERIUM 1: offen — es fehlt die Messung am iPhone', 1)[1]!.stand).toBe('owner');
  });
  it('mehrere Bilder in einer Zeile, Zusatz dahinter', () => {
    const z = bildZeilen('BILD vorher: `docs/bilder/a.jpg`, `b.jpg`\nBILD nachher: docs/bilder/c.png (Mittag) und docs/bilder/d.png', '/x/spiel');
    expect(z.vorher).toEqual(['docs/bilder/a.jpg', 'docs/bilder/b.jpg']); expect(z.nachher).toEqual(['docs/bilder/c.png', 'docs/bilder/d.png']);
  });
});

describe('v2048 Ablauf', () => {
  function aufbau(o: { plan?: string[]; ziel?: string; blender?: boolean; /** Ergebnisse der Abnahme der Reihe nach, danach grün */ abnahmen?: boolean[]; urteile?: Array<BildUrteil | undefined>; gleich?: boolean; befehle?: string[]; offline?: { an: boolean } } = {}) {
    const aufrufe: Array<{ aktion: string; params: Record<string, unknown> }> = [];
    const fragen: Array<{ text: string; nonce: string }> = []; const meldungen: string[] = []; const ziele: string[] = []; const gezeigt: Bild[][] = [];
    let n = 0;
    const p = new SatellitProjekte({
      planen: async (z: string) => { ziele.push(z); return o.plan ?? ['Speicherstand erweitern', 'Tests ergänzen']; }, bewerten: async () => ({ kind: 'proceed' }), anwenden: (r: string[]) => r,
      aktion: async (_g: string, aktion: string, params: Record<string, unknown>) => {
        aufrufe.push({ aktion, params });
        if (o.offline?.an) return { success: false, error: 'Gerät nicht verbunden' };
        if (aktion === 'auftrag_starten') return { success: true, data: { id: `a${++n}` } };
        if (aktion === 'pruefen_befehl') return { success: true, data: { ok: JSON.stringify(params).includes('command -v blender') ? !!o.blender : (o.abnahmen ?? []).shift() ?? true }, display: 'x FEHLER Schritt 3' };
        if (aktion === 'datei_holen') return { success: true, data: { dateiBase64: PNG(!o.gleich && String(params.path).includes('nach') ? 2 : 1).toString('base64') } };
        return { success: true, data: {} };
      },
      bildUrteil: async () => (o.urteile ?? []).shift(),
      bilderZeigen: async (_s: ProjektStand, _t: string, b: Bild[]) => { gezeigt.push(b); },
      frage: async (_s: ProjektStand, text: string, nonce: string) => { fragen.push({ text, nonce }); },
      melde: async (_s: ProjektStand, text: string) => { meldungen.push(text); },
      logger: { info: () => undefined, warn: () => undefined },
    } as unknown as ConstructorParameters<typeof SatellitProjekte>[0]);
    const ruhe = () => new Promise(r => setTimeout(r, 15));
    const start = (extra: Record<string, unknown> = {}) => p.starte({ geraetId: 'mac', geraet: 'MacBook', projekt: '/x/spiel', ziel: o.ziel ?? 'Speicherstand', pruefBefehle: o.befehle ?? ['npm test'], umgebung: 'macOS 26.1', autopilot: {}, ...extra } as Parameters<typeof p.starte>[0]);
    const ja = async (s: ProjektStand) => { await p.antwort(s.id, fragen.at(-1)!.nonce); await ruhe(); };
    const ende = async (s: ProjektStand, text: string) => { p.auftragEnde({ typ: 'ereignis', art: 'auftrag', auftragId: p.hole(s.id)!.auftragId!, status: 'fertig', titel: '', projekt: s.projekt, text, kosten: 0.1 } as GeraetEreignis); await ruhe(); };
    return { p, aufrufe, fragen, meldungen, ziele, gezeigt, start, ja, ende, ruhe, auftraege: () => aufrufe.filter(a => a.aktion === 'auftrag_starten').map(a => String(a.params.auftrag)) };
  }
  const BILDER = 'BILD vorher: docs/bilder/vor.png\nBILD nachher: docs/bilder/nach.png';

  it('installiert Blender vor Etappe 1 und sagt es auf der Karte', async () => {
    const a = aufbau({ ziel: 'Roller mit Blender bauen' }); const s = await a.start();
    expect(a.fragen[0]!.text).toContain('blender prüfen und bei Bedarf installieren');
    expect(a.aufrufe.some(x => x.aktion === 'installieren')).toBe(false);
    await a.ja(s);
    const folge = a.aufrufe.map(x => x.aktion);
    expect(folge.indexOf('installieren')).toBeGreaterThan(-1);
    expect(folge.indexOf('installieren')).toBeLessThan(folge.indexOf('auftrag_starten'));
    expect(a.auftraege()[0]).toContain('neu installiert: blender'); expect(s.nr).toBe(1);
  });
  it('vorhandenes Blender wird nicht neu installiert', async () => {
    const a = aufbau({ ziel: 'Roller mit Blender bauen', blender: true }); await a.ja(await a.start());
    expect(a.aufrufe.some(x => x.aktion === 'installieren')).toBe(false); expect(a.auftraege()).toHaveLength(1);
  });
  it('Gerät bei der Vorab-Installation weg: danach startet Etappe 1', async () => {
    const offline = { an: true }; const a = aufbau({ ziel: 'Roller mit Blender bauen', offline }); const s = await a.start(); await a.ja(s);
    expect(s.status).toBe('laeuft'); expect(s.nr).toBe(0);
    offline.an = false; await a.p.nachholen('mac'); await a.ruhe();
    expect(s.nr).toBe(1); expect(a.auftraege()).toHaveLength(1);
  });
  it('Vorgaben und Kriterien: Planer, Karte und Auftrag', async () => {
    const a = aufbau(); const s = await a.start({ vorgaben: ['Vorbild ist Kukirin Life.'], neueVorgaben: ['Keine Logos.'], kriterien: ['Spielstand übersteht Neustart'] });
    expect(a.ziele[0]).toContain('- Vorbild ist Kukirin Life.\n- Keine Logos.'); expect(a.ziele[0]).toContain('- Spielstand übersteht Neustart');
    expect(a.fragen[0]!.text).toContain('Fertig, wenn:\n1. Spielstand übersteht Neustart'); expect(a.fragen[0]!.text).toContain('neu gespeichert werden: „Keine Logos.“');
    expect(s.neueVorgaben).toEqual(['Keine Logos.']); expect(s.ziel).toBe('Speicherstand');
    await a.ja(s);
    expect(a.auftraege()[0]).toContain('(1) Spielstand übersteht Neustart'); expect(a.auftraege()[0]).not.toContain('KRITERIUM <Nummer>');
    await a.ende(s, 'fertig');
    expect(a.auftraege()[1]).toContain('KRITERIUM <Nummer>');
  });
  it('offene Kriterien: genau einmal nacharbeiten, dann ehrlich melden', async () => {
    const a = aufbau({ plan: ['Tests ergänzen'] }); const s = await a.start({ kriterien: ['Läuft mit 60 fps', 'Speichert alles'] }); await a.ja(s);
    await a.ende(s, 'KRITERIUM 1: offen — 40 fps\nKRITERIUM 2: erfüllt — Test');
    expect(s.plan).toHaveLength(2); expect(a.auftraege()[1]).toContain('Noch offene Kriterien erfüllen: Läuft mit 60 fps');
    await a.ende(s, 'KRITERIUM 1: offen — 50 fps');
    expect(s.plan).toHaveLength(2); expect(s.status).not.toBe('laeuft');
    expect(a.meldungen.at(-1)).toContain('❌ Läuft mit 60 fps — 50 fps'); expect(a.meldungen.at(-1)).toContain('✅ Speichert alles');
  });
  it('v2050 offene Kriterien verwerfen ein schon gemeldetes Archiv', async () => {
    const a = aufbau({ plan: ['Spiel bauen und verpacken'], ziel: 'Spiel bis TestFlight' }); const s = await a.start({ kriterien: ['Läuft mit 60 fps'], autopilot: { upload: true } }); await a.ja(s);
    await a.ende(s, 'KRITERIUM 1: offen — 40 fps\nTESTFLIGHT: Builds/alt.xcarchive');
    expect(a.aufrufe.some(x => x.aktion === 'testflight_hochladen')).toBe(false); expect(s.testflight?.archiv).toBeUndefined();
    await a.ende(s, 'KRITERIUM 1: erfüllt — 60 fps');
    expect(a.aufrufe.some(x => x.aktion === 'testflight_hochladen')).toBe(false); expect(a.auftraege().at(-1)).toContain('iOS-Archiv mit neuer Buildnummer');
    await a.ende(s, 'TESTFLIGHT: Builds/neu.xcarchive');
    expect(a.aufrufe.filter(x => x.aktion === 'testflight_hochladen').map(x => x.params.archiv)).toEqual(['Builds/neu.xcarchive']);
  });
  it('Bilder fehlen: einmal nachfordern, dann zeigen und abnehmen', async () => {
    const a = aufbau({ plan: ['Grafik der Stadt', 'Tests ergänzen'], urteile: [{ ok: true, maengel: [] }] }); const s = await a.start(); await a.ja(s);
    expect(a.auftraege()[0]).toContain('BILD vorher: <Pfad im Projekt>');
    await a.ende(s, 'Stadt gebaut'); expect(s.nr).toBe(1); expect(a.auftraege()[1]).toContain('fehlen die Bilder');
    await a.ende(s, BILDER); expect(s.nr).toBe(2);
    expect(a.gezeigt[0]!.map(b => b.art)).toEqual(['vorher', 'nachher']);
    expect(s.erledigt[0]!.text).toContain('Stadt gebaut');
  });
  it('Bilder überzeugen nicht: genau einmal nachbessern', async () => {
    const m = { ok: false, maengel: ['Rad schwebt'] }; const a = aufbau({ plan: ['Grafik der Roller', 'Tests ergänzen'], urteile: [m, m] }); const s = await a.start(); await a.ja(s);
    await a.ende(s, BILDER); expect(s.nr).toBe(1); expect(a.auftraege()[1]).toContain('Rad schwebt');
    await a.ende(s, BILDER); expect(s.nr).toBe(2); expect(a.meldungen.join('\n')).toContain('noch nicht überzeugend: Rad schwebt');
  });
  it('v2052 rot trotz grüner Meldung: erst wiederholen; Handgriffe für später halten nicht auf, das Archiv bleibt', async () => {
    const text = 'pruefen.sh endet mit Exit 0, alle 597 Tests sind grün.\nOWNER: Build 14 am iPhone darüber installieren und die Bildrate notieren.\nOWNER: Entscheiden, ob die Grafik genügt.\nTESTFLIGHT: Builds/a.xcarchive';
    const a = aufbau({ plan: ['iOS-Archiv für TestFlight'], ziel: 'Spiel bis TestFlight', abnahmen: [false, true] }); const s = await a.start({ autopilot: { upload: true } }); await a.ja(s);
    await a.ende(s, text);
    expect(a.fragen).toHaveLength(1); expect(a.auftraege()).toHaveLength(1); expect(a.meldungen.join('\n')).toContain('Ich wiederhole sie einmal');
    expect(a.aufrufe.filter(x => x.aktion === 'testflight_hochladen')).toHaveLength(1);
    const b = aufbau({ plan: ['Tests ergänzen'], abnahmen: [false, false] }); const t = await b.start(); await b.ja(t); await b.ende(t, text.replace(/\nTESTFLIGHT.*/, ''));
    expect(b.fragen).toHaveLength(1); expect(t.fixVersuch).toBe(1); expect(b.auftraege()[1]).toContain('FEHLER Schritt 3');
  });
  it('v2052 rote Abnahme mit fehlender Lizenz: Frage nennt das Rot, der neue Auftrag auch', async () => {
    const a = aufbau({ plan: ['Tests ergänzen'], abnahmen: [false] }); const s = await a.start(); await a.ja(s); await a.ende(s, 'OWNER: Im Unity Hub anmelden');
    expect(a.fragen).toHaveLength(2); expect(a.fragen[1]!.text).toContain('Die Abnahme der Etappe ist rot:\nx FEHLER Schritt 3');
    await a.ja(s); expect(a.auftraege()[1]).toContain('Die letzte Abnahme dieser Etappe war rot:');
  });
  it('v2052 Kriterien einer Zwischenetappe zählen nicht, Bilder überstehen einen Fix-Versuch', async () => {
    const a = aufbau({ plan: ['Grafik A', 'Tests'], abnahmen: [false], urteile: [{ ok: true, maengel: [] }] }); const s = await a.start({ kriterien: ['Wasser spiegelt'] }); await a.ja(s);
    await a.ende(s, `KRITERIUM 1: offen — 40 fps\n${BILDER}`); expect(s.kriterienStand).toBeUndefined(); expect(s.fixVersuch).toBe(1);
    await a.ende(s, 'repariert'); expect(s.nr).toBe(2); expect(a.gezeigt).toHaveLength(1); expect(a.auftraege().join('\n')).not.toContain('fehlen die Bilder');
  });
  it('v2052 Bilder einer anderen Etappe werden gezeigt, aber nicht beurteilt', async () => {
    const a = aufbau({ plan: ['Bildrate verbessern', 'Tests'], gleich: true }); const s = await a.start(); await a.ja(s); await a.ende(s, BILDER);
    expect(a.gezeigt).toHaveLength(1); expect(s.nr).toBe(2); expect(a.auftraege()).toHaveLength(2);
  });
  it('identische Bilder sind ein Mangel, fehlendes Urteil hält nicht auf', async () => {
    const a = aufbau({ plan: ['Grafik A', 'Tests'], gleich: true }); const s = await a.start(); await a.ja(s); await a.ende(s, BILDER);
    expect(a.auftraege()[1]).toContain('identisch');
    const b = aufbau({ plan: ['Grafik A', 'Tests'], befehle: [] }); const t = await b.start(); await b.ja(t); await b.ende(t, BILDER);
    expect(t.nr).toBe(2); expect(b.gezeigt).toHaveLength(1);
  });
});
