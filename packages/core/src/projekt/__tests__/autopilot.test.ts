import { describe, it, expect } from 'vitest';
import { SatellitProjekte, type Mutation, type ProjektStand } from '../satellit-projekt.js';
import { brauchtOwner, ohneUploadSchritte, ownerSchritte, testflightArchiv, testflightZiel, werkzeugEinordnen, zielBereinigen, AUTOPILOT_FIX_VERSUCHE } from '../autopilot.js';
import { vertrauenDeckt } from '../../geraete/vertrauen.js';
import type { GeraetEreignis } from '@alfred/types';

// v2034 — Realfall eRolla 25.12.: 43 Bestätigungen, sieben gescheiterte Installationen, „fertig“ ohne Build bei Apple
type Erg = { success: boolean; data?: unknown; display?: string; error?: string };
function aufbau(o: { geraet?: (aktion: string, params: Record<string, unknown>, n: number) => Erg | undefined; mutation?: Mutation; pruefVorschlag?: () => Promise<{ befehle: string[]; quelle: string } | undefined>; plan?: string[] } = {}) {
  const aufrufe: Array<{ aktion: string; params: Record<string, unknown> }> = [];
  const fragen: Array<{ text: string; nonce: string }> = [];
  const meldungen: string[] = [];
  let auftragNr = 0; const zahl: Record<string, number> = {};
  const uhr = { t: 1_800_000_000_000 };
  const p = new SatellitProjekte({
    planen: async () => o.plan ?? ['Gerüst', 'Spiel'],
    bewerten: async () => o.mutation ?? { kind: 'proceed' },
    anwenden: (rest: string[], _n: number, m: Mutation) => m.kind === 'extend' ? [m.newPhase!, ...rest] : rest,
    aktion: async (_g: string, aktion: string, params: Record<string, unknown>) => {
      aufrufe.push({ aktion, params });
      zahl[aktion] = (zahl[aktion] ?? 0) + 1;
      const e = o.geraet?.(aktion, params, zahl[aktion]!);
      if (e) return e;
      if (aktion === 'auftrag_starten') return { success: true, data: { id: `a${++auftragNr}` } };
      if (aktion === 'pruefen_befehl') return { success: true, data: { ok: true }, display: 'Alle Prüfungen bestanden' };
      return { success: true };
    },
    frage: async (_s: ProjektStand, text: string, nonce: string) => { fragen.push({ text, nonce }); },
    melde: async (_s: ProjektStand, text: string) => { meldungen.push(text); },
    ...(o.pruefVorschlag ? { pruefVorschlag: o.pruefVorschlag } : {}),
    now: () => uhr.t,
    logger: { info: () => undefined, warn: () => undefined },
  } as unknown as ConstructorParameters<typeof SatellitProjekte>[0]);
  const ruhe = () => new Promise(r => setTimeout(r, 10));
  const ende = async (s: ProjektStand, text = 'erledigt', status: GeraetEreignis['status'] = 'fertig') => {
    expect(p.auftragEnde({ typ: 'ereignis', art: 'auftrag', auftragId: p.hole(s.id)!.auftragId!, status, titel: '', projekt: s.projekt, text, kosten: 0.1 } as GeraetEreignis)).toBe(true);
    await ruhe();
  };
  const los = async (extra: Record<string, unknown> = {}) => {
    const s = await p.starte({ geraetId: 'mac', geraet: 'MacBook', projekt: '/Users/x/spiel', ziel: 'iOS-Spiel bauen', pruefBefehle: [], umgebung: 'macOS 26.1', autopilot: { upload: true }, ...extra } as Parameters<typeof p.starte>[0]);
    await p.antwort(s.id, fragen[0]!.nonce); await ruhe();
    return s;
  };
  const von = (aktion: string) => aufrufe.filter(a => a.aktion === aktion);
  return { p, aufrufe, fragen, meldungen, ende, los, von, ruhe, uhr };
}

describe('Autopilot: Regeln', () => {
  it('Freigabesätze sind kein Projektziel', () => {
    expect(zielBereinigen('Du hast alle Freigaben.')).toMatchObject({ freigabe: true, leer: true });
    expect(zielBereinigen('Du hast hiermit alle meine Freigaben, arbeite bis TestFlight durch. Baue Level 2 fertig')).toMatchObject({ freigabe: true, leer: false });
    expect(zielBereinigen('Baue Level 2 fertig. Du hast alle nötigen Freigaben.').ziel).toBe('Baue Level 2 fertig.');
    const z = 'Rechteverwaltung: Admin hat alle Rechte, Gast nur lesen';
    expect(zielBereinigen(z)).toEqual({ ziel: z, freigabe: false, leer: false });
  });
  it('Werkzeuge: Paket, Handgriff oder unbekannt', () => {
    const mac = 'macOS 26.1';
    expect(werkzeugEinordnen('unity', mac)).toEqual({ art: 'paket', quelle: 'brew-cask', paket: 'unity-hub' });
    expect(werkzeugEinordnen('Blender', mac)).toEqual({ art: 'paket', quelle: 'brew-cask', paket: 'blender' });
    expect(werkzeugEinordnen('rosetta', mac)).toEqual({ art: 'paket', quelle: 'apple', paket: 'rosetta' });
    for (const w of ['unity-lizenz', 'apple-konto-anmeldung', 'xcode']) expect(werkzeugEinordnen(w, mac).art, w).toBe('owner');
    expect(werkzeugEinordnen('irgendwas', 'Windows 11')).toEqual({ art: 'unbekannt' });
    for (const w of ['postgresql-', 'node.js', 'a+']) expect(werkzeugEinordnen(w, 'Ubuntu 24.04').art, w).toBe('unbekannt'); // apt: entfernen bzw. Suchmuster
    expect(werkzeugEinordnen('rosetta', 'Ubuntu 24.04')).toEqual({ art: 'unbekannt' });
    expect(werkzeugEinordnen('constructor', mac)).toEqual({ art: 'paket', quelle: 'brew', paket: 'constructor' });
  });
  it('Zeilen OWNER und TESTFLIGHT', () => {
    expect(ownerSchritte('Text\nOWNER: Im Unity Hub anmelden\n**OWNER:** Im Unity Hub anmelden\nOWNER: keine')).toEqual(['Im Unity Hub anmelden']);
    expect(testflightArchiv('TESTFLIGHT: Builds/a.xcarchive\nTESTFLIGHT: `Builds/b.xcarchive`')).toBe('Builds/b.xcarchive');
    expect(testflightArchiv('Das Archiv liegt in Builds/a.xcarchive')).toBeUndefined();
    expect(testflightZiel('bis TestFlight')).toBe(true);
    expect(testflightZiel('nur lokal bauen, kein Upload zu TestFlight')).toBe(false);
  });
  it('Grenzen: was auch im Autopilot beim Owner bleibt', () => {
    for (const t of ['App im App Store veröffentlichen', 'Asset-Paket kaufen', 'Konto bei Firebase anlegen', 'Öffentliches Repository anlegen', 'Alte Daten auf dem Server löschen', 'Veröffentlichung im App Store', 'Paket auf npm veröffentlichen', 'App bei Apple zur Prüfung einreichen', 'GitHub-Release erstellen und publizieren']) expect(brauchtOwner(t), t).toBe(true);
    for (const t of ['Build für TestFlight bauen', 'Menü und Einstellungen', 'Alte Szene löschen', 'Kaufladen-Szene gestalten', 'In TestFlight veröffentlichen', 'Release-Build erstellen', 'Eintrag in App Store Connect prüfen']) expect(brauchtOwner(t), t).toBe(false);
  });
  it('Lesebefehle im Projektordner sind gedeckt, Installation und Schreiben außerhalb nicht', () => {
    const v = [{ pfad: '/Users/x/spiel', bis: new Date(Date.now() + 60_000).toISOString() }];
    const deckt = (command: string) => !!vertrauenDeckt('shell', { command, cwd: '/Users/x/spiel' }, v);
    for (const c of ['sw_vers', 'df -h', 'xcodebuild -version', 'brew list --cask', 'ls -la Builds']) expect(deckt(c), c).toBe(true);
    for (const c of ['brew install jq', 'xcodebuild -exportArchive', 'rm -rf Builds', 'cat /Users/x/.ssh/id', 'curl https://x.at']) expect(deckt(c), c).toBe(false);
  });
});

describe('Autopilot: Ablauf', () => {
  it('ein Ja: Etappen ohne weitere Frage bis zum Ende, Karte nennt den Umfang', async () => {
    const a = aufbau();
    const s = await a.los();
    expect(a.fragen[0]!.text).toMatch(/Mit deinem Ja arbeite ich ohne weitere Rückfragen/);
    expect(a.fragen[0]!.text).toMatch(/Gefragt wirst du weiterhin bei: Kosten/);
    expect(a.von('auftrag_starten')[0]!.params.autopilot).toBe(true);
    expect(String(a.von('auftrag_starten')[0]!.params.auftrag)).toMatch(/was das GANZE Projekt bis zum Ziel braucht[\s\S]*tools\/pruefen\.sh/);
    await a.ende(s); await a.ende(s);
    expect(a.fragen).toHaveLength(1);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
    expect(a.meldungen.at(-1)).toContain('2 ohne Prüfbefehle');
  });
  it('ohne Autopilot bleibt die Abnahmefrage je Etappe', async () => {
    const a = aufbau();
    const s = await a.los({ autopilot: undefined });
    await a.ende(s);
    expect(a.fragen).toHaveLength(2);
    expect(a.von('auftrag_starten')[0]!.params.autopilot).toBeUndefined();
  });
  it('fehlende Werkzeuge: alle installieren, Fehlschlag beendet den Lauf nicht, Hinweis steht im nächsten Auftrag', async () => {
    const a = aufbau({ geraet: (k, p) => k === 'installieren' && p.paket === 'blender' ? { success: false, error: 'kein Platz' } : undefined });
    const s = await a.los();
    await a.ende(s, 'FEHLT: rosetta\nFEHLT: blender');
    expect(a.von('installieren').map(x => `${x.params.quelle}:${x.params.paket}`)).toEqual(['apple:rosetta', 'brew-cask:blender']);
    expect(a.fragen).toHaveLength(1);
    const zweiter = String(a.von('auftrag_starten')[1]!.params.auftrag);
    expect(zweiter).toMatch(/neu installiert: rosetta/);
    expect(zweiter).toMatch(/Installation von blender .*scheiterte: kein Platz/);
    await a.ende(s, 'FEHLT: blender'); // schon versucht → weder Schleife noch still „fertig“
    expect(a.von('installieren')).toHaveLength(2);
    expect(a.p.hole(s.id)!.nr).toBe(1);
    expect(a.fragen[1]!.text).toMatch(/blender installieren \(automatisch ging es nicht\)/);
  });
  it('Anmeldung und Lizenz: eine gesammelte Bitte, nie eine Installation; Ja startet die Etappe neu', async () => {
    const a = aufbau();
    const s = await a.los();
    await a.ende(s, 'FEHLT: unity-lizenz\nOWNER: Bei Apple anmelden');
    expect(a.von('installieren')).toHaveLength(0);
    expect(a.fragen).toHaveLength(2);
    expect(a.fragen[1]!.text).toMatch(/Bei Apple anmelden[\s\S]*Unity Hub anmelden/);
    await a.p.antwort(s.id, a.fragen[1]!.nonce); await a.ruhe();
    expect(String(a.von('auftrag_starten')[1]!.params.auftrag)).toMatch(/Der Owner meldet als erledigt: Bei Apple anmelden/);
  });
  it('Prüfbefehle des Projekts werden übernommen, rote Etappe repariert bis zur Grenze, dann ehrlich gefragt', async () => {
    const a = aufbau({ pruefVorschlag: async () => ({ befehle: ['bash tools/pruefen.sh'], quelle: 'tools/pruefen.sh' }), geraet: k => k === 'pruefen_befehl' ? { success: true, data: { ok: false }, display: '❌ rot' } : undefined });
    const s = await a.los();
    for (let i = 0; i <= AUTOPILOT_FIX_VERSUCHE; i++) if (a.p.hole(s.id)!.auftragId) await a.ende(s);
    expect(a.p.hole(s.id)!.pruefBefehle).toEqual(['bash tools/pruefen.sh']);
    expect(a.von('auftrag_starten')).toHaveLength(1 + AUTOPILOT_FIX_VERSUCHE);
    expect(['wartet_owner', 'angehalten']).toContain(a.p.hole(s.id)!.status);
  });
  it('sudo gesperrt: vom Lauf geschriebene Prüfbefehle nur nach Frage', async () => {
    const a = aufbau({ pruefVorschlag: async () => ({ befehle: ['bash tools/pruefen.sh'], quelle: 'tools/pruefen.sh' }) });
    const s = await a.los({ sudoSperre: 'geraet' });
    await a.ende(s);
    expect(a.fragen).toHaveLength(2);
    expect(a.von('pruefen_befehl')).toHaveLength(0);
  });
  it('Planänderung im Ziel selbst, Veröffentlichung nur nach Frage', async () => {
    const a = aufbau({ mutation: { kind: 'extend', newPhase: 'Tonausgabe reparieren', reason: 'x' } as Mutation });
    const s = await a.los();
    await a.ende(s);
    expect(a.fragen).toHaveLength(1);
    expect(a.p.hole(s.id)!.plan).toEqual(['Gerüst', 'Tonausgabe reparieren', 'Spiel']);
    const b = aufbau({ mutation: { kind: 'extend', newPhase: 'App im App Store veröffentlichen', reason: 'x' } as Mutation });
    const t = await b.los();
    await b.ende(t);
    expect(b.fragen).toHaveLength(2);
    expect(b.p.hole(t.id)!.plan).toHaveLength(2);
  });
});

describe('Autopilot: TestFlight', () => {
  const ziel = { ziel: 'iOS-Spiel bauen und in TestFlight bereitstellen' };
  const info = { bundle: 'com.x.spiel', version: '1.0', build: '2' };
  it('Archiv → Upload → Apple verarbeitet → erst dann fertig', async () => {
    let stand = 'PROCESSING';
    const a = aufbau({ plan: ['Spiel und Archiv'], geraet: k => k === 'testflight_hochladen' ? { success: true, data: { info, stand: 'PROCESSING' } } : k === 'testflight_stand' ? { success: true, data: { info, stand } } : undefined });
    const s = await a.los(ziel);
    expect(a.fragen[0]!.text).toMatch(/Hochladen zu TestFlight mit dem Apple-API-Schlüssel dieses Geräts/);
    await a.ende(s, 'TESTFLIGHT: Builds/spiel.xcarchive');
    expect(a.von('testflight_hochladen')[0]!.params).toEqual({ projekt: '/Users/x/spiel', archiv: 'Builds/spiel.xcarchive' });
    expect(a.p.hole(s.id)!.status).toBe('laeuft');
    await a.p.nachholen(); expect(a.p.hole(s.id)!.status).toBe('laeuft');
    stand = 'VALID';
    await a.p.nachholen(); await a.ruhe();
    expect(a.p.hole(s.id)!.status).toBe('fertig');
    expect(a.meldungen.at(-1)).toContain('Build 1.0 (2) in TestFlight');
    expect(a.fragen).toHaveLength(1);
  });
  it('kein Archiv gemeldet: eine eigene Etappe, danach angehalten statt „fertig“', async () => {
    const a = aufbau({ plan: ['Spiel'] });
    const s = await a.los(ziel);
    await a.ende(s); expect(a.p.hole(s.id)!.plan).toHaveLength(2);
    await a.ende(s);
    expect(a.p.hole(s.id)).toMatchObject({ status: 'angehalten', grund: expect.stringMatching(/Ziel nicht erreicht/) });
  });
  it('Uploadfehler geht als Fix an Claude Code; fehlende App ist eine Bitte an den Owner', async () => {
    const a = aufbau({ plan: ['Spiel'], geraet: (k, _p, n) => k !== 'testflight_hochladen' ? undefined : n === 1 ? { success: false, error: 'ITMS-90683 Missing purpose string' } : { success: false, error: 'x', data: { info, owner: 'App com.x.spiel anlegen' } } });
    const s = await a.los(ziel);
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(String(a.von('auftrag_starten')[1]!.params.auftrag)).toContain('ITMS-90683');
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(a.fragen[1]!.text).toContain('App com.x.spiel anlegen');
    await a.p.antwort(s.id, a.fragen[1]!.nonce); await a.ruhe();
    expect(a.von('testflight_hochladen')).toHaveLength(3);
  });
  it('ohne Autopilot wird vor dem Upload gefragt', async () => {
    const a = aufbau({ plan: ['Spiel'], geraet: k => k === 'testflight_hochladen' ? { success: true, data: { info, stand: 'VALID' } } : undefined });
    const s = await a.los({ ...ziel, autopilot: undefined });
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    for (let i = 1; i < 3 && a.fragen[i]; i++) { expect(a.von('testflight_hochladen')).toHaveLength(0); await a.p.antwort(s.id, a.fragen[i]!.nonce); await a.ruhe(); if (a.von('testflight_hochladen').length) break; }
    expect(a.fragen.some(f => /zu TestFlight hochladen\?/.test(f.text))).toBe(true);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
  });
});

describe('Autopilot: Build ohne Rückfragen (v2037)', () => {
  const info = { bundle: 'com.x.spiel', version: '1.0', build: '4' };
  const mit = (v: (n: number) => Erg) => aufbau({ plan: ['Spiel'], geraet: (k, _p, n) => k === 'testflight_hochladen' || k === 'testflight_stand' ? { success: true, data: { info, stand: 'VALID' } } : k === 'testflight_verschluesselung' ? v(n) : undefined });
  it('Verschlüsselungsangabe: übernommen, offen oder nicht möglich — der Lauf wird in jedem Fall fertig', async () => {
    for (const [erg, text] of [
      [{ success: true, data: { angabe: 'uebernommen', ausBuild: '3' } }, /von Build 3 übernommen/],
      [{ success: true, data: { angabe: 'offen' } }, /einmal die Frage zur Verschlüsselung/],
      [{ success: false, error: 'Unbekannte Aktion' }, /konnte ich nicht eintragen/],
    ] as Array<[Erg, RegExp]>) {
      const a = mit(() => erg);
      const s = await a.los({ ziel: 'bis TestFlight' });
      await a.ende(s, 'TESTFLIGHT: a.xcarchive');
      expect(a.meldungen.join('\n')).toMatch(text);
      expect(a.p.hole(s.id)!.status).toBe('fertig');
      expect(a.fragen).toHaveLength(1);
    }
  });
  it('Gerät kurz weg: Angabe wird nachgeholt, nichts doppelt hochgeladen', async () => {
    const a = mit(n => n === 1 ? { success: false, error: 'Gerät getrennt (1006)' } : { success: true, data: { angabe: 'vorhanden' } });
    const s = await a.los({ ziel: 'bis TestFlight' });
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(a.p.hole(s.id)!.status).toBe('laeuft');
    await a.p.nachholen(); await a.ruhe();
    expect(a.p.hole(s.id)!.status).toBe('fertig');
    expect(a.von('testflight_hochladen')).toHaveLength(1);
  });
  it('Handgriffe zu Xcode-Konto und Signatur entfallen nur bei freigegebenem Upload', async () => {
    const xcode = 'Für den Upload in Etappe 4 Xcode mit Cmd-Q beenden, neu öffnen und unter Settings → Accounts prüfen, ob das Konto aktiv ist';
    const bleibt = ['Im Unity Hub anmelden und die Lizenz aktivieren', 'Xcode aus dem App Store installieren und einmal öffnen', 'Vertrag in App Store Connect bestätigen', 'Bei Firebase anmelden'];
    expect(ohneUploadSchritte([xcode, 'Zertifikat im Schlüsselbund freigeben', ...bleibt])).toEqual(bleibt);
    const a = aufbau();
    const s = await a.los({ ziel: 'bis TestFlight' });
    await a.ende(s, `fertig\nOWNER: ${xcode}`);
    expect(a.fragen).toHaveLength(1);
    expect(a.p.hole(s.id)!.nr).toBe(2);
    const b = aufbau();
    const t = await b.los({ ziel: 'bis TestFlight', autopilot: { upload: false } });
    await b.ende(t, `fertig\nOWNER: ${xcode}`);
    expect(b.fragen).toHaveLength(2);
  });
});

describe('Autopilot: Unterbrechungen', () => {
  const ziel = { ziel: 'Spiel bis TestFlight' };
  const info = { bundle: 'com.x.spiel', version: '1.0', build: '2' };
  it('Verbindung bricht beim Upload ab: kein Fix-Auftrag, Nachfrage bei Apple entscheidet', async () => {
    const a = aufbau({ plan: ['Spiel'], geraet: k => k === 'testflight_hochladen' ? { success: false, error: 'Gerät getrennt (1006)' } : k === 'testflight_stand' ? { success: true, data: { info, stand: 'VALID' } } : undefined });
    const s = await a.los(ziel);
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(a.von('auftrag_starten')).toHaveLength(1);
    await a.p.nachholen(); await a.ruhe();
    expect(a.p.hole(s.id)!.status).toBe('fertig');
  });
  it('Netzfehler: dasselbe Archiv beim nächsten Nachsehen noch einmal', async () => {
    const a = aufbau({ plan: ['Spiel'], geraet: (k, _p, n) => k === 'testflight_hochladen' ? (n === 1 ? { success: false, error: 'fetch failed', data: { info, wiederholen: true } } : { success: true, data: { info, stand: 'VALID' } }) : k === 'testflight_stand' ? { success: true, data: { info, stand: 'fehlt' } } : undefined });
    const s = await a.los(ziel);
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    await a.p.nachholen(); await a.ruhe();
    expect(a.von('auftrag_starten')).toHaveLength(1);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
  });
  it('Installation unterbrochen: Lauf bleibt nicht hängen, Werkzeug wird erneut versucht', async () => {
    const a = aufbau({ geraet: (k, _p, n) => k === 'installieren' && n === 1 ? { success: false, error: 'Gerät getrennt (1006)' } : undefined });
    const s = await a.los();
    await a.ende(s, 'FEHLT: blender');
    expect(a.von('auftrag_starten')).toHaveLength(1);
    await a.p.nachholen(); await a.ruhe();
    expect(a.von('auftrag_starten')).toHaveLength(2);
    await a.ende(s, 'FEHLT: blender');
    expect(a.von('installieren')).toHaveLength(2);
  });
  it('Abnahme ohne Gerät ist nicht rot, sondern wird nachgeholt', async () => {
    const a = aufbau({ geraet: (k, _p, n) => k === 'pruefen_befehl' && n === 1 ? { success: false, error: 'Gerät nicht verbunden' } : undefined });
    const s = await a.los({ pruefBefehle: ['npm test'] });
    await a.ende(s);
    expect(a.von('auftrag_starten')).toHaveLength(1);
    await a.p.nachholen(); await a.ruhe();
    expect(a.p.hole(s.id)!.nr).toBe(2);
  });
  it('v2051 unterbrochene Abnahme: rote Wiederholung wird einmal wiederholt, erst dann repariert', async () => {
    const rot = { success: true, data: { ok: false }, display: 'Projekt gesperrt' };
    const weg = { success: false, error: 'Gerät nicht verbunden' };
    const lauf = async (folge: Array<Erg | undefined>) => {
      const a = aufbau({ geraet: (k, _p, n) => k === 'pruefen_befehl' ? folge[n - 1] : undefined });
      const s = await a.los({ pruefBefehle: ['npm test'] }); await a.ende(s);
      for (let i = 1; i < folge.length; i++) { expect(a.von('auftrag_starten')).toHaveLength(1); await a.p.nachholen(); await a.ruhe(); }
      return a.p.hole(s.id)!;
    };
    expect(await lauf([weg, rot, undefined])).toMatchObject({ nr: 2, fixVersuch: 0 }); // Realfall eRolla: Rest des abgebrochenen Laufs
    expect(await lauf([weg, rot, rot])).toMatchObject({ nr: 1, fixVersuch: 1 }); // wirklich rot
    expect(await lauf([weg, rot, weg, rot, undefined])).toMatchObject({ nr: 2, fixVersuch: 0 }); // erneut unterbrochen
    expect(await lauf([rot])).toMatchObject({ nr: 1, fixVersuch: 1 }); // ohne Unterbrechung wie bisher
  });
  it('nach einem Fix geht kein altes Archiv zu Apple', async () => {
    const a = aufbau({ plan: ['Spiel'], geraet: (k, _p, n) => k === 'pruefen_befehl' && n === 1 ? { success: true, data: { ok: false }, display: 'rot' } : undefined });
    const s = await a.los({ ...ziel, pruefBefehle: ['x'] });
    await a.ende(s, 'TESTFLIGHT: alt.xcarchive');
    await a.ende(s, 'behoben');
    expect(a.von('testflight_hochladen')).toHaveLength(0);
    expect(a.p.hole(s.id)!.plan).toHaveLength(2); // stattdessen eigene Etappe
  });
  it('„page: not found“ in der Prüfausgabe installiert nichts', async () => {
    const a = aufbau({ geraet: k => k === 'pruefen_befehl' ? { success: true, data: { ok: false }, display: 'page: not found' } : undefined });
    const s = await a.los({ pruefBefehle: ['x'], umgebung: 'Ubuntu 24.04' });
    await a.ende(s);
    expect(a.von('installieren')).toHaveLength(0);
  });
  it('ohne Autopilot endet ein Lauf mit TestFlight im Ziel wie bisher', async () => {
    const a = aufbau({ plan: ['Spiel'] });
    const s = await a.los({ ...ziel, autopilot: undefined, pruefBefehle: ['x'] });
    await a.ende(s);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
  });
});

describe('Autopilot: Umfang der Freigabe (v2035)', () => {
  it('sudo gesperrt: Projektordner gilt nicht als vertraut', async () => {
    const a = aufbau();
    await a.los({ sudoSperre: 'projekt' });
    expect(a.p.autopilotOrdner('mac')).toEqual([]);
  });
  it('sudo-Sperre während des Laufs wirkt sofort', async () => {
    const a = aufbau();
    const s = await a.los({ akteId: 'prj-1' });
    expect(a.p.autopilotOrdner('mac')).toHaveLength(1);
    expect(a.p.sudoSperren('prj-1')).toBe(1);
    expect(a.p.autopilotOrdner('mac')).toEqual([]);
    await a.ende(s);
    expect(a.von('auftrag_starten')[1]!.params.sudo_sperre).toBe(true);
  });
  it('v2038 Sperre während der Planung gilt für den entstehenden Lauf; aufgehoben gilt sie nicht mehr', async () => {
    const a = aufbau();
    const o = { geraetId: 'mac', geraet: 'MacBook', projekt: '/Users/x/spiel', ziel: 'Spiel', akteId: 'prj-1', autopilot: { upload: true } } as Parameters<typeof a.p.starte>[0];
    const start = a.p.starte(o); // plant noch
    a.p.sudoSperren('prj-1');
    expect((await start).sudoSperre).toBe(true);
    a.p.sudoFreigeben('prj-1');
    expect((await a.p.starte({ ...o, projekt: '/Users/x/spiel2' })).sudoSperre).toBeUndefined();
  });
  it('v2038 Sperre nimmt ungefragt übernommene Prüfbefehle zurück: der Owner bestätigt sie', async () => {
    const a = aufbau({ plan: ['A', 'B', 'C'], pruefVorschlag: async () => ({ befehle: ['bash tools/pruefen.sh'], quelle: 'tools/pruefen.sh' }) });
    const s = await a.los({ akteId: 'prj-1' });
    await a.ende(s);
    expect(a.von('pruefen_befehl')).toHaveLength(1);
    a.p.sudoSperren('prj-1');
    await a.ende(s);
    expect(a.von('pruefen_befehl')).toHaveLength(1);
    expect(a.fragen.at(-1)!.text).toMatch(/tools\/pruefen\.sh/);
    await a.p.antwort(s.id, a.fragen.at(-1)!.nonce); await a.ruhe();
    expect(a.von('pruefen_befehl')).toHaveLength(2);
  });
  it('v2038 gesperrter Folgelauf ohne Startkarte erbt keine unbestätigten Prüfbefehle', async () => {
    const a = aufbau({ plan: ['A'], pruefVorschlag: async () => ({ befehle: ['bash tools/pruefen.sh'], quelle: 'tools/pruefen.sh' }) });
    const s = await a.los({ akteId: 'prj-1' });
    await a.ende(s);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
    const o = { geraetId: 'mac', geraet: 'MacBook', projekt: '/Users/x/spiel', ziel: 'Weiter', akteId: 'prj-1', pruefBefehle: ['bash tools/pruefen.sh'], autopilot: { upload: true }, ohneRueckfrage: true };
    const t = await a.p.starte({ ...o, sudoSperre: 'projekt' } as Parameters<typeof a.p.starte>[0]); await a.ruhe();
    expect(a.p.hole(t.id)!.pruefBefehle).toEqual([]);
    await a.ende(t);
    expect(a.von('pruefen_befehl')).toHaveLength(1); // nur der erste, ungesperrte Lauf
    expect(a.p.hole(t.id)!.status).toBe('wartet_owner');
  });
  it('v2038 Sperre, während die Abnahme auf das Gerät wartet: nie mit leerer Prüfung grün', async () => {
    const a = aufbau({ pruefVorschlag: async () => ({ befehle: ['bash tools/pruefen.sh'], quelle: 'tools/pruefen.sh' }), geraet: k => k === 'pruefen_befehl' ? { success: false, error: 'Gerät nicht verbunden' } : undefined });
    const s = await a.los({ akteId: 'prj-1' });
    await a.ende(s);
    a.p.sudoSperren('prj-1');
    await a.p.nachholen(); await a.ruhe();
    expect(a.von('pruefen_befehl')).toHaveLength(1);
    expect(a.p.hole(s.id)!).toMatchObject({ nr: 1, status: 'wartet_owner' });
  });
  it('fehlte der Apple-Schlüssel auf der Startkarte, wird vor dem Upload gefragt; das Ja gilt nur für dieses Archiv', async () => {
    const a = aufbau({ plan: ['Spiel'] });
    const s = await a.los({ ziel: 'bis TestFlight', autopilot: { upload: false } });
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(a.von('testflight_hochladen')).toHaveLength(0);
    await a.p.antwort(s.id, a.fragen.at(-1)!.nonce); await a.ruhe();
    expect(a.von('testflight_hochladen')).toHaveLength(1);
    expect(a.p.hole(s.id)!.testflight!.erlaubt).toBeUndefined();
  });
  it('Einschalten ohne TestFlight im Ziel beantwortet die Upload-Frage nicht', async () => {
    const a = aufbau({ plan: ['Spiel'] });
    const s = await a.los({ autopilot: undefined, pruefBefehle: ['x'] });
    await a.ende(s, 'TESTFLIGHT: a.xcarchive');
    expect(a.fragen.at(-1)!.text).toMatch(/hochladen\?/);
    await a.p.autopilotSetzen(s.id, true); await a.ruhe();
    expect(a.von('testflight_hochladen')).toHaveLength(0);
    expect(a.p.hole(s.id)!.status).toBe('wartet_owner');
  });
  it('Folgelauf ohne Startkarte: Upload nur mit Freigabe aus dem vorigen Lauf', async () => {
    const a = aufbau({ plan: ['Spiel'] });
    const s = await a.los(); await a.ende(s);
    const folge = { geraetId: 'mac', geraet: 'MacBook', projekt: '/Users/x/spiel', ziel: 'bis TestFlight', pruefBefehle: ['x'], autopilot: { upload: true }, ohneRueckfrage: true };
    const t = await a.p.starte(folge as Parameters<typeof a.p.starte>[0]); await a.ruhe();
    expect(a.p.hole(t.id)!.testflight).toEqual({ noetig: true });
  });
});

describe('Autopilot nachträglich', () => {
  it('Einschalten übernimmt TestFlight aus dem Ziel eines älteren Laufs', async () => {
    const a = aufbau();
    const s = await a.los({ ziel: 'Spiel bis TestFlight', autopilot: undefined });
    a.p.hole(s.id)!.testflight = undefined;
    await a.p.autopilotSetzen(s.id, true); // Karte ohne Upload (Schlüssel fehlte)
    expect(a.p.hole(s.id)!.testflight).toEqual({ noetig: true });
    await a.p.autopilotSetzen(s.id, true, true);
    expect(a.p.hole(s.id)!.testflight).toMatchObject({ noetig: true, erlaubt: true });
  });
  it('Einschalten beantwortet die offene Abnahmefrage, Ordner gilt nur während des Laufs', async () => {
    const a = aufbau();
    const s = await a.los({ autopilot: undefined });
    await a.ende(s);
    expect(a.p.autopilotOrdner('mac')).toEqual([]);
    expect(await a.p.autopilotSetzen(s.id, true)).toBe(true); await a.ruhe();
    expect(a.p.hole(s.id)!.nr).toBe(2);
    expect(a.p.autopilotOrdner('mac')).toEqual(['/Users/x/spiel']);
    await a.ende(s);
    expect(a.p.hole(s.id)!.status).toBe('fertig');
    expect(a.p.autopilotOrdner('mac')).toEqual([]);
  });
});
