import { describe, it, expect, vi } from 'vitest';
import { HINWEISE_PRO_TAG, teileNachTagesgrenze, themaAus, themaBekannt, themenAus, ueberholteHinweise } from '../insights/hinweis-thema.js';
import { aktionsStand, hinweisZurAktion } from '../insights/aktion-stand.js';
import { istMetaText, ohneMetaVorsatz } from '../insights/hinweis-pruefung.js';
import { trenneAusgelassen } from '../insights/ausgelassen.js';
import { NotificationRouter } from '../notification-router.js';
import { ReasoningEngine } from '../reasoning-engine.js';

const JETZT = Date.parse('2027-01-01T12:00:00Z');
const TAG = 86_400_000;
const SPEICHER = 'pve9 Backup-Speicher zu 89 % belegt (3,2 T von 3,6 T): alte Backups prüfen';
const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: vi.fn().mockReturnThis() }) as any;

describe('v2075 ein Thema, eine Meldung', () => {
  it('erkennt denselben Gegenstand in neuen Worten', () => {
    const g = themenAus(SPEICHER, JETZT - 2 * TAG);
    expect(themaBekannt('Speicher pve9: /backup/store ist zu 90 % belegt – Aufbewahrung prüfen', g, JETZT)).toBe(true);
  });

  it('lässt anderes Gerät, anderen Aspekt, deutlich Schlimmeres und Altes durch', () => {
    const g = themenAus(SPEICHER, JETZT - 2 * TAG);
    expect(themaBekannt('pve8 Backup-Speicher zu 89 % belegt', g, JETZT)).toBe(false);
    expect(themaBekannt('SMART meldet OfflineUncorrectableSector auf pve9', g, JETZT)).toBe(false);
    expect(themaBekannt('pve9 Backup-Speicher zu 93 % belegt', g, JETZT)).toBe(false);
    expect(themaBekannt(SPEICHER, g, JETZT + 6 * TAG)).toBe(false);
  });

  it('ein neuer Server in einer Aufzählung geht nicht unter', () => {
    const g = themenAus('RAM hoch: web-server 96 %', JETZT - TAG);
    expect(themaBekannt('RAM hoch: web-server 96 %, mail-server 97 %', g, JETZT)).toBe(false);
  });

  it('sperrt und deckelt Sicherheit nie; ohne Thema bleibt der Hinweis frei', () => {
    const t = 'Rauchmelder rm100 nicht erreichbar';
    expect(themaBekannt(t, themenAus(t, JETZT - 1000), JETZT)).toBe(false);
    expect(themaAus('Morgen hat Erika Geburtstag.')).toBeNull();
    expect(teileNachTagesgrenze([t], 99, 6)).toEqual({ jetzt: [t], still: [] });
  });
});

describe('v2075 Tagesgrenze', () => {
  it('behält Termine vor Infrastruktur und die Reihenfolge', () => {
    const infra = 'Docker-Container auf dem Server neu starten', termin = 'Termin beim Zahnarzt morgen 09:00';
    expect(teileNachTagesgrenze([infra, termin], HINWEISE_PRO_TAG - 1, HINWEISE_PRO_TAG)).toEqual({ jetzt: [termin], still: [infra] });
    expect(teileNachTagesgrenze([infra, termin], 50, 0).jetzt).toHaveLength(2);
  });
});

describe('v2075 überholte Hinweise', () => {
  it('der jüngste Stand je Thema bleibt, Selbstauskünfte laufen ab', () => {
    const weg = ueberholteHinweise([
      { id: 'alt', text: SPEICHER, am: 1 },
      { id: 'neu', text: 'Speicher pve9: /backup/store ist zu 92 % belegt', am: 3 },
      { id: 'anderes', text: 'pve9: SMART meldet OfflineUncorrectableSector', am: 2 },
      { id: 'marke', text: '---AUSGABE---', am: 4 },
      { id: 'rauch', text: 'Rauchmelder rm100 offline', am: 1 },
      { id: 'rauch2', text: 'Rauchmelder rm100 offline', am: 2 },
    ]);
    expect(weg.sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: 'alt', grund: 'neuerer_stand' }, { id: 'marke', grund: 'ohne_inhalt' }]);
  });

  it('ein Sammelhinweis bleibt, solange ein Punkt nicht abgedeckt ist', () => {
    expect(ueberholteHinweise([
      { id: 'sammel', text: `1. ${SPEICHER}\n2. mail-server RAM bei 97 %`, am: 1 },
      { id: 'neu', text: SPEICHER, am: 2 },
    ])).toEqual([]);
  });
});

describe('v2075 Selbstauskünfte des Modells', () => {
  it('Marken und Arbeitssprache sind kein Hinweis, echte Befunde schon', () => {
    for (const t of ['---AUSGABE---', '---AUSGABE (Insights)---', 'Hinweis: Die Vorab-Analyse nennt zwei Auffälligkeiten.']) expect(istMetaText(t), t).toBe(true);
    expect(istMetaText('5. **PC-buero – Laufwerk F: fast voll:** Laut Insight-Tracking nur noch 204 GB frei.')).toBe(false);
    expect(istMetaText('mail-server: RAM bei 97 %, Dienst prüfen.')).toBe(false);
  });
  it('ein Befund hinter der Vorrede bleibt erhalten', () => {
    expect(ohneMetaVorsatz('Die Vorab-Analyse nennt zwei Auffälligkeiten.\nmail-server: RAM bei 97 %, Dienst prüfen.')).toContain('mail-server');
  });
  it('auch ein zweiter Ausgelassen-Block wird abgetrennt', () => {
    const t = trenneAusgelassen('Echter Punkt\n---AUSGELASSEN---\n- a | bekannt\n---ENDE---\n---AUSGELASSEN---\n- b | bekannt\n---ENDE---');
    expect(t.rest).toContain('Echter Punkt');
    expect(t.rest).not.toMatch(/AUSGELASSEN|bekannt/);
  });
});

describe('v2075 Aktion am Hinweis (E6)', () => {
  it('ordnet nur eindeutig zu', () => {
    const h = [{ id: 'a', text: SPEICHER }, { id: 'b', text: 'mail-server RAM bei 97 %' }];
    expect(hinweisZurAktion('Aufbewahrung auf pve9 prüfen', h, true)).toBe('a');
    expect(hinweisZurAktion('Blumen gießen', h, true)).toBeNull();
    expect(hinweisZurAktion('Blumen gießen', [h[0]!], true)).toBe('a');
    expect(hinweisZurAktion('Blumen gießen', [h[0]!], false)).toBeNull();
  });
  it('zeigt den jüngsten Stand des Vorgangs', () => {
    const a = { vorgang: 'v', text: 'Dienst prüfen' };
    expect(aktionsStand(a, [{ art: 'zur_bestaetigung', beschreibung: 'Dienst prüfen' }])).toContain('wartet auf deine Bestätigung');
    expect(aktionsStand(a, [{ art: 'ausgefuehrt', beschreibung: 'Dienst prüfen' }, { art: 'zur_bestaetigung', beschreibung: 'Dienst prüfen' }])).toContain('erledigt');
    expect(aktionsStand(a, [{ art: 'ausgefuehrt', beschreibung: 'etwas anderes' }])).toContain('noch offen');
    expect(aktionsStand(a, [], { status: 'verworfen', ergebnis: 'Ziel unbekannt' })).toContain('nicht ausgeführt (Ziel unbekannt)');
  });
});

describe('v2075 Router', () => {
  const zeile = (id: string, body: string, sourceData: Record<string, unknown>) => ({ id, body, title: body, createdAt: new Date().toISOString(), sourceData });
  it('zählt nur Zugestelltes, räumt auf und verknüpft ohne Dublette', async () => {
    const zeilen = [zeile('1', SPEICHER, { zugestellt: 'sofort' }), zeile('2', 'mail-server RAM 97 %', { router: true })];
    const repo = { seit: vi.fn().mockResolvedValue(zeilen), list: vi.fn().mockResolvedValue([zeile('m', '---AUSGABE---', {})]), laufAb: vi.fn().mockResolvedValue(1), getById: vi.fn().mockResolvedValue(zeile('1', SPEICHER, { aktionen: [{ vorgang: 'v', text: 'x' }] })), ergaenzeQuelldaten: vi.fn() } as any;
    const r = new NotificationRouter(repo, new Map(), {}, logger(), 'o');
    expect(await r.tagesstand()).toEqual({ heute: 1, grenze: HINWEISE_PRO_TAG });
    expect(await r.gemeldeteThemen(7)).toHaveLength(1);
    expect(await r.raeumeHinweiseAuf()).toEqual({ ohneInhalt: 1, neuererStand: 0, offen: 0 });
    expect(repo.laufAb).toHaveBeenCalledWith('o', ['m']);
    await r.vermerkeAktionen('1', [{ vorgang: 'v', text: 'x' }]);
    expect(repo.ergaenzeQuelldaten).not.toHaveBeenCalled();
    r.updateConfig({ maxProTag: 0 });
    expect(await r.tagesstand()).toEqual({ heute: 0, grenze: 0 });
  });
});

describe('v2075 Engine', () => {
  const engine = (router: Record<string, unknown>, vorgaenge?: Record<string, unknown>) => Object.assign(Object.create(ReasoningEngine.prototype), {
    logger: logger(), kennzahlen: { zaehle: vi.fn() }, notificationRouter: router, vorgaengeRepo: vorgaenge, defaultChatId: 'c', defaultPlatform: 'telegram', markSent: vi.fn(),
  }) as any;

  it('filtert je Punkt, auch ohne offene Vorgänge', async () => {
    const e = engine({}, { offene: vi.fn().mockResolvedValue([]) });
    const g = themenAus(SPEICHER, Date.now() - TAG);
    expect(await e.objektFilter(`1. ${SPEICHER}\n2. mail-server RAM bei 97 %`, g)).toBe('2. mail-server RAM bei 97 %');
    expect(await e.objektFilter(SPEICHER, g)).toBeNull();
  });

  it('über der Grenze still gesammelt, bei gescheiterter Ablage doch zugestellt, dringend ohne Grenze', async () => {
    const store = vi.fn().mockResolvedValue('stored');
    const e = engine({ tagesstand: vi.fn().mockResolvedValue({ heute: 6, grenze: 6 }), store });
    expect(await e.begrenzeProTag(['Ein Punkt'], 'high')).toEqual([]);
    expect(store.mock.calls[0]![0].zugestellt).toBeUndefined();
    store.mockResolvedValue('dropped');
    expect(await e.begrenzeProTag(['Ein Punkt'], 'high')).toEqual(['Ein Punkt']);
    expect(await e.begrenzeProTag(['Ein Punkt'], 'urgent')).toEqual(['Ein Punkt']);
  });

  it('ein Lesefehler unterdrückt nichts', async () => {
    const e = engine({ gemeldeteThemen: vi.fn().mockRejectedValue(new Error('db')), tagesstand: vi.fn().mockRejectedValue(new Error('db')) });
    expect(await e.gemeldeteThemen([])).toEqual([]);
    expect(await e.begrenzeProTag(['Ein Punkt'], 'high')).toEqual(['Ein Punkt']);
  });
});
