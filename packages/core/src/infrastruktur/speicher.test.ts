import { describe, it, expect } from 'vitest';
import { belegungAusBestand, speicherAbgleich, speicherMeldung, speicherTitelAnfang, bereinigungsVorschlag, zaehlt, stufe, type Belegung } from './speicher.js';
import { infraAlertSchluessel } from '../ereignisse/befunde.js';
import { VORLAGEN, PLATZ_SCHAFFEN_BEFEHL } from './standard-vorlagen.js';

// v2002 — Owner 14.12.: authProxy / 94 % stand seit Tagen im Bestand, gemeldet wurde nichts
const AUTHPROXY = belegungAusBestand('authProxy', { typ: 'ext4', mount: '/', belegt: '13G', groesse: '15G', prozent: 94 }, 'a1')!;
const PVE2 = belegungAusBestand('pve2', { typ: 'zfs', mount: '/backup/store', belegt: '3.1T', groesse: '3.6T', prozent: 86 })!;

describe('v2002 Speicher je Host und Dateisystem', () => {
  it('Realfall-Bestand lesen, Stufen, Pseudo-Dateisysteme zählen nicht', () => {
    expect(AUTHPROXY).toEqual({ host: 'authProxy', mount: '/', prozent: 94, belegt: '13G', groesse: '15G', typ: 'ext4', assetId: 'a1' });
    expect(belegungAusBestand('x', { mount: '/', prozent: '91' })!.prozent).toBe(91);
    expect(belegungAusBestand('x', { mount: '/' })).toBeUndefined();
    expect(belegungAusBestand('x', null)).toBeUndefined();
    expect([stufe(84), stufe(85), stufe(94), stufe(95)]).toEqual([undefined, 'warnung', 'warnung', 'kritisch']);
    expect(zaehlt({ host: 'h', mount: '/snap/core/1', prozent: 100 })).toBe(false);
    expect(zaehlt({ host: 'h', mount: '/run', prozent: 100, typ: 'tmpfs' })).toBe(false);
    expect(zaehlt({ host: 'h', mount: '/x', prozent: 99, typ: 'overlay' })).toBe(false);
    expect(zaehlt(AUTHPROXY)).toBe(true);
  });

  it('neu: eigener Incident je Host+Dateisystem mit Bereinigungsvorschlag; Sicherungsspeicher ohne Standard-Aufräumen', () => {
    const ab = speicherAbgleich([AUTHPROXY, PVE2, { host: 'pve', mount: '/', prozent: 50 }], [], new Map());
    expect(ab.neu.map(n => n.titel)).toEqual(['speicher: authProxy / 94 % belegt (13G von 15G)', 'speicher: pve2 /backup/store 86 % belegt (3.1T von 3.6T)']);
    expect(ab.neu.map(n => n.schwere)).toEqual(['medium', 'medium']);
    expect(ab.neu[0]!.text).toContain('Standard-Change (k) „Platz schaffen“ für authProxy');
    expect(ab.neu[0]!.text).toContain('Platte der VM vergrößern');
    expect(ab.neu[1]!.text).toContain('Sicherungen werden nie automatisch gelöscht');
    expect(ab.neu[1]!.text).not.toContain('Platz schaffen');
    expect(speicherAbgleich([{ ...AUTHPROXY, prozent: 97 }], [], new Map()).neu[0]!.schwere).toBe('critical');
  });

  it('fester Titelanfang statt Wortvergleich: pve ≠ pve2, / ≠ /backup/store', () => {
    const offen = [{ id: 'i-pve2', title: 'speicher: pve2 / 90 % belegt', status: 'open' }];
    const ab = speicherAbgleich([{ host: 'pve', mount: '/', prozent: 90 }, { host: 'pve2', mount: '/backup/store', prozent: 90 }], offen, new Map());
    expect(ab.neu.map(n => n.b.host + n.b.mount)).toEqual(['pve/', 'pve2/backup/store']);
    expect(ab.fortschreiben).toEqual([]);
    expect(speicherTitelAnfang('pve', '/')).toBe('speicher: pve / ');
  });

  it('fortschreiben nur bei geändertem Wert, hochstufen bei kritisch, erledigen erst unter 80 % (Hysterese)', () => {
    const offen = [{ id: 'i1', title: 'speicher: authProxy / 94 % belegt (13G von 15G)', status: 'open' }];
    const letzte = new Map<string, number>();
    expect(speicherAbgleich([AUTHPROXY], offen, letzte).fortschreiben.map(f => f.id)).toEqual(['i1']); // erster Lauf nach Neustart
    expect(speicherAbgleich([AUTHPROXY], offen, letzte).fortschreiben).toEqual([]); // gleicher Wert → kein Eintrag
    const hoch = speicherAbgleich([{ ...AUTHPROXY, prozent: 96 }], offen, letzte).fortschreiben[0]!;
    expect(hoch.hochgestuft).toBe(true);
    expect(hoch.titel).toMatch(/^speicher: authProxy \/ 96 % belegt/); // v2012 — Titel nennt den aktuellen Wert
    expect(speicherAbgleich([{ ...AUTHPROXY, prozent: 82 }], offen, letzte)).toEqual({ neu: [], fortschreiben: [], erledigen: [] });
    expect(speicherAbgleich([{ ...AUTHPROXY, prozent: 79 }], offen, letzte).erledigen).toEqual([{ id: 'i1', text: 'authProxy / wieder bei 79 % — erledigt (unter 80 %).' }]);
    // Host ohne aktuellen Bestand → keine Aussage, nichts erledigt
    expect(speicherAbgleich([], offen, letzte).erledigen).toEqual([]);
  });

  it('Befund-Schlüssel fest je Host und Dateisystem (Wert zählt nicht)', () => {
    expect(infraAlertSchluessel({ source: 'speicher', message: speicherMeldung(AUTHPROXY) })).toBe('speicher:authproxy:/');
    expect(infraAlertSchluessel({ source: 'speicher', message: speicherMeldung({ ...AUTHPROXY, prozent: 97 }) })).toBe('speicher:authproxy:/');
    expect(infraAlertSchluessel({ source: 'speicher', message: speicherMeldung(PVE2) })).toBe('speicher:pve2:/backup/store');
    expect(speicherMeldung({ ...AUTHPROXY, prozent: 97 })).toBe('authProxy / 97 % belegt (13G von 15G) — kritisch');
  });

  it('Vorlage (k): fester Befehl entfernt nur Ungenutztes, Grenzen 1× je Tag und nur Linux', async () => {
    expect(PLATZ_SCHAFFEN_BEFEHL).toContain('docker builder prune -f');
    expect(PLATZ_SCHAFFEN_BEFEHL).toContain('journalctl --vacuum-time=30d');
    // Realfall 14.12. authProxy: NPM-Image ohne Tag (per Digest, möglicher Rückweg) — Images nie automatisch
    expect(PLATZ_SCHAFFEN_BEFEHL).not.toMatch(/image prune|prune -a|--all|volume|system prune|container prune|network prune|rm -|rmi/);
    expect(PLATZ_SCHAFFEN_BEFEHL).toContain('PLATZ_GESCHAFFT frei_vorher_kb=$v frei_nachher_kb=$n');
    const v = VORLAGEN.find(x => x.key === 'platz_schaffen')!;
    const k = { jetzt: new Date(), anzahl: async () => 1, zugangAsset: async () => 'a', istWindows: () => false } as never;
    expect(await v.erzeuge!({ zugang: 'authProxy' }, k)).toEqual({ fehler: 'authProxy: höchstens 1× je Tag' });
    expect(await v.erzeuge!({ zugang: 'dc01' }, { jetzt: new Date(), anzahl: async () => 0, zugangAsset: async () => 'a', istWindows: () => true } as never)).toMatchObject({ fehler: expect.stringContaining('Windows') });
    expect(bereinigungsVorschlag(AUTHPROXY)).toContain('Nicht automatisch: Docker-Images (auch ohne Tag');
  });
});

describe('v2013 Nachfassen bei offenem Speicher-Incident (Realfall 9e87eb4f)', () => {
  const T = (s: string) => Date.parse(s);
  const inc = (notizen?: string) => ({ id: '9e87eb4f-13aa-4610-8ef6-70988600b555', title: 'speicher: authProxy / 86 % belegt', status: 'open', angelegt: '2026-12-14T10:30:00Z', ...(notizen ? { notizen } : {}) });
  const fertig = { id: '3af12e8a-1', title: 'Image entfernen', status: 'completed', ende: '2026-12-14T14:44:00Z', incidentIds: ['9e87eb4f'] };
  const b86 = [{ ...AUTHPROXY, prozent: 86 }];
  it('Maßnahme reichte nicht → einmal vorlegen, nach 7 Tagen erneut, nach neuem Change erneut', async () => {
    const { speicherNachfassen } = await import('./speicher.js');
    expect(speicherNachfassen(b86, [inc()], [fertig], T('2026-12-14T15:30:00Z'))).toEqual([]);
    const r = speicherNachfassen(b86, [inc()], [fertig], T('2026-12-14T17:00:00Z'));
    expect(r).toHaveLength(1);
    expect(r[0]!.meldung).toMatch(/86 %.*3af12e8a.*reichte nicht/);
    expect(speicherNachfassen(b86, [inc(r[0]!.notiz)], [fertig], T('2026-12-16T17:00:00Z'))).toEqual([]);
    expect(speicherNachfassen(b86, [inc(r[0]!.notiz)], [fertig], T('2026-12-21T17:01:00Z'))).toHaveLength(1);
    expect(speicherNachfassen(b86, [inc(r[0]!.notiz)], [fertig, { ...fertig, id: 'neu12345', ende: '2026-12-15T10:00:00Z' }], T('2026-12-15T12:30:00Z'))).toHaveLength(1);
  });
  it('still bei geplantem Change, unter 80 %, ohne Messwert und in den ersten 24 h ohne Change', async () => {
    const { speicherNachfassen } = await import('./speicher.js');
    const jetzt = T('2026-12-20T00:00:00Z');
    expect(speicherNachfassen(b86, [inc()], [fertig, { ...fertig, id: 'x', status: 'submitted' }], jetzt)).toEqual([]);
    expect(speicherNachfassen([{ ...AUTHPROXY, prozent: 79 }], [inc()], [fertig], jetzt)).toEqual([]);
    expect(speicherNachfassen([], [inc()], [fertig], jetzt)).toEqual([]);
    expect(speicherNachfassen(b86, [inc()], [], T('2026-12-15T10:00:00Z'))).toEqual([]);
    expect(speicherNachfassen(b86, [inc()], [], T('2026-12-15T11:00:00Z'))).toHaveLength(1);
  });
});
