import { describe, it, expect } from 'vitest';
import type { CmdbChangeRequest } from '@alfred/types';
import type { ChangeSchrittDaten, Einwand } from '@alfred/storage';
import { ChangePlanung, planAusChange } from './change-planung.js';
import { EinwandDienst } from './einwand.js';
import type { GegenpruefungVermerk, UltraBefund } from './ultra-gegenpruefung.js';

/**
 * Spec Stufe ultra U2.2 — Ablauf in freigabe_anfragen: Risiko high wird einmal von ultra gegengeprüft; Befunde werden
 * Einwände (Quelle ultra) mit Antwortpflicht; Risiko low bekommt keine Prüfung; unlesbar → keine Freigabe-Frage.
 */
const skill = (name: string, aktionen: string[]) => ({ metadata: { name, inputSchema: { type: 'object', properties: { action: { type: 'string', enum: aktionen }, vmid: { type: 'number' }, name: { type: 'string' } }, required: ['action'] } } });
const SKILLS: Record<string, unknown> = { proxmox: skill('proxmox', ['vm_status', 'create_snapshot', 'delete_snapshot', 'list_vms', 'set_vm_config']) };
const assets: Array<{ id: string; name: string; environment?: string }> = [{ id: 'a-test', name: 'test-vm' }];
/** Owner 22.11. (G1) — Plan mit ändernder Aktion eines kritischen Skills (proxmox.set_vm_config) */
const aendernPlan = (risiko: string, ziel = 'test-vm') => ({
  titel: `Konfiguration ${risiko}`, begruendung: 'Probe für die Gegenprüfung nach G1', typ: 'normal', risiko, ausfallMinuten: 0, betroffen: [ziel],
  schritte: [
    { titel: 'Snapshot anlegen', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'p' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'p' }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'p' } } },
    { titel: 'Name setzen', art: 'aktion', skill: 'proxmox', aktion: 'set_vm_config', parameter: { vmid: 9001, name: 'neu' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status', erwartet: 'neu' }, rueckweg: { skill: 'proxmox', aktion: 'set_vm_config', parameter: { vmid: 9001, name: 'alt' } } },
  ],
});
const keineAuswirkung = async (ids: string[]) => ({ assets: ids, abhaengige: [], services: [], kritisch: false, offeneIncidents: [], ueberschneidungen: [] });
const plan = (risiko: string) => ({
  titel: `Snapshot ${risiko}`, begruendung: 'Probe für die Gegenprüfung', typ: 'normal', risiko, ausfallMinuten: 0, betroffen: ['test-vm'],
  schritte: [
    { titel: 'Zustand lesen', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: 9001 } },
    { titel: 'Snapshot anlegen', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'p' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'p' }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'p' } } },
  ],
});

function aufbau(antworten: Array<{ befunde: UltraBefund[] } | { fehler: string }>, liste = assets) {
  const db = new Map<string, CmdbChangeRequest>(); let n = 0;
  const aus = (d: ChangeSchrittDaten, id: string): CmdbChangeRequest => ({
    id, userId: 'o', title: d.title, description: d.description, type: d.type, status: 'submitted', riskLevel: d.riskLevel, affectedAssetIds: d.affectedAssetIds, affectedServiceIds: [],
    implementationPlan: d.implementationPlan, rollbackPlan: d.rollbackPlan, testPlan: d.testPlan, schritte: d.schritte, abhaengigVon: d.abhaengigVon, ausfallMinuten: d.ausfallMinuten,
    pruefung: d.pruefung, fingerabdruck: d.fingerabdruck, createdAt: 'x', updatedAt: 'x',
  });
  const itsm = {
    liste: async () => [...db.values()],
    hole: async (_o: string, id: string) => db.get(id) ?? null,
    legeAn: async (_o: string, d: ChangeSchrittDaten) => { const id = `chg-${String(++n).padStart(4, '0')}-0000`; db.set(id, aus(d, id)); return db.get(id)!; },
    setzeSchritte: async (_o: string, id: string, d: ChangeSchrittDaten) => { db.set(id, aus(d, id)); return db.get(id)!; },
    freigeben: async (_o: string, id: string) => db.get(id)!,
    setzeFreigabeAnfrage: async () => undefined,
  };
  const einwaende: Einwand[] = [];
  const einwand = new EinwandDienst({
    repo: {
      anlegen: async (_o, e) => { const x = { ...e, id: `ew-${einwaende.length + 1}-000000`, status: 'offen', erstellt: 'x' } as unknown as Einwand; einwaende.push(x); return x; },
      liste: async (_o, a, i) => einwaende.filter(e => e.zielArt === a && e.zielId === i),
      beantworte: async (_o, id, art, antwort) => { Object.assign(einwaende.find(e => e.id === id)!, { status: 'beantwortet', antwortArt: art, antwort }); },
      erledige: async () => undefined,
    },
    sperreChange: async (_o, id) => { db.get(id)!.status = 'draft'; return 'draft'; },
    sperreVorhaben: async () => 'entwurf',
  });
  const vermerke = new Map<string, GegenpruefungVermerk>();
  let aufrufe = 0;
  const fragen: string[] = [];
  const pl = new ChangePlanung({
    itsm: itsm as never, skill: n => SKILLS[n] as never, assets: async () => liste, auswirkung: keineAuswirkung, einwand,
    bestaetigung: async f => { fragen.push(f.description); return true; },
    gegenpruefung: {
      pruefe: async () => { const r = antworten[aufrufe++]; if (!r) throw new Error('unerwarteter Aufruf'); return 'befunde' in r ? { ...r, modell: 'claude-fable-5-2' } : r; },
      vermerk: async (_o, id) => vermerke.get(id),
      setzeVermerk: async (_o, id, v) => { vermerke.set(id, v); },
    },
  });
  return { pl, db, einwaende, fragen, aufrufe: () => aufrufe };
}

describe('Spec Stufe ultra U2.2 — Gegenprüfung in freigabe_anfragen', () => {
  it('Risiko high mit Befunden: Einwände Quelle ultra, Entwurf, keine Frage; nach Antworten Frage mit Vermerk und Antworten, keine zweite Prüfung', async () => {
    const a = aufbau([{ befunde: [{ bezug: 'Schritt 2', text: 'Prüfung belegt den Snapshot nicht eindeutig' }] }]);
    const r = await a.pl.planen('o', [plan('hoch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    const f1 = await a.pl.freigabeAnfragen('o', [id]);
    expect(f1.ok).toBe(false);
    if (!f1.ok) expect(f1.fehler.join('\n')).toContain('von ultra gegengeprüft — 1 Befund');
    expect(a.fragen).toHaveLength(0);
    expect(a.db.get(id)!.status).toBe('draft');
    expect(a.einwaende[0]).toMatchObject({ quelle: 'ultra', bezug: 'Schritt 2', status: 'offen' });
    // v1985 — ohne Antwort änderbar, der offene Einwand steht im Hinweis und sperrt freigabe_anfragen
    const ae0 = await a.pl.aendern('o', id, planAusChange(a.db.get(id)!));
    expect(ae0.ok).toBe(true);
    if (ae0.ok) expect(ae0.hinweis).toContain('Noch 1 Einwand offen');
    const fOffen = await a.pl.freigabeAnfragen('o', [id]);
    expect(fOffen.ok).toBe(false);
    if (!fOffen.ok) expect(fOffen.fehler.join('\n')).toContain('offene Einwände');
    // unvollständige Antwort und Antwort auf einen unbekannten Einwand bleiben Fehler
    expect((await a.pl.beantworten('o', id, [{ einwand: a.einwaende[0]!.id, art: 'abgelehnt', text: 'x' }])).ok).toBe(false);
    expect((await a.pl.beantworten('o', id, [{ einwand: 'ffffffff-0000', art: 'abgelehnt', text: 'gibt es nicht' }])).ok).toBe(false);
    // nur antworten, Plan bleibt
    const abdruck = a.db.get(id)!.fingerabdruck;
    const ae = await a.pl.beantworten('o', id, [{ einwand: a.einwaende[0]!.id, art: 'abgelehnt', text: 'list_vms zeigt den Snapshot-Namen, reicht als Beleg' }]);
    expect(ae).toMatchObject({ ok: true, gespeichert: 1, offen: 0 });
    expect(a.db.get(id)!.fingerabdruck).toBe(abdruck);
    const f2 = await a.pl.freigabeAnfragen('o', [id]);
    expect(f2.ok).toBe(true);
    expect(a.aufrufe()).toBe(1); // einmal je Change
    expect(a.fragen[0]).toContain('Von ultra gegengeprüft (Anlass: Risiko high): 1 Befund');
    expect(a.fragen[0]).toContain('Befunde der Gegenprüfung (ultra):');
    expect(a.fragen[0]).toContain('nicht umgesetzt: list_vms zeigt');
  });

  it('v2069 Paket mit einem beanstandeten Change: keine Frage, und der fehlerfreie wird ausdrücklich genannt', async () => {
    const a = aufbau([{ befunde: [] }, { befunde: [{ bezug: 'Schritt 2', text: 'Beleg nicht eindeutig' }] }]);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) { const r = await a.pl.planen('o', [plan('hoch')]); if (!r.ok) throw new Error(r.fehler.join('\n')); ids.push(r.changes[0]!.id); }
    const f = await a.pl.freigabeAnfragen('o', ids);
    expect(a.fragen).toHaveLength(0);
    expect(f.ok).toBe(false);
    if (!f.ok) { expect(f.fehler[0]).toContain(ids[1]!.slice(0, 8)); expect(f.fehler.at(-1)).toMatch(new RegExp(`Auch für .*${ids[0]!.slice(0, 8)}.* KEINE Freigabe-Frage`)); }
    expect((await a.pl.freigabeAnfragen('o', [ids[0]!])).ok).toBe(true);
  });

  it('v2068 nur Antworten, ohne den Plan zu ändern: erst mit der letzten Antwort wieder eingereicht und freigebbar', async () => {
    const a = aufbau([{ befunde: [{ bezug: 'Schritt 2', text: 'Beleg nicht eindeutig' }, { bezug: 'gesamt', text: 'Probelauf fehlt im Plan' }] }]);
    const r = await a.pl.planen('o', [plan('hoch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    const abdruck = a.db.get(id)!.fingerabdruck;
    await a.pl.freigabeAnfragen('o', [id]);
    const antworte = (i: number) => a.pl.beantworten('o', id, [{ einwand: a.einwaende[i]!.id, art: 'abgelehnt', text: 'am Quelltext geprüft, kein Mangel' }]);
    expect(await antworte(0)).toMatchObject({ ok: true, offen: 1 });
    expect(a.db.get(id)!.status).toBe('draft');
    expect(await antworte(1)).toMatchObject({ ok: true, offen: 0 });
    expect(a.db.get(id)).toMatchObject({ status: 'submitted', fingerabdruck: abdruck });
    expect((await a.pl.freigabeAnfragen('o', [id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(1);
  });

  it('v2068 besteht der Plan die Prüfung nicht mehr, bleibt er Entwurf und der Grund steht da', async () => {
    const liste = [...assets];
    const a = aufbau([{ befunde: [{ bezug: 'Schritt 2', text: 'Beleg nicht eindeutig' }] }], liste);
    const r = await a.pl.planen('o', [plan('hoch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    await a.pl.freigabeAnfragen('o', [id]);
    liste.length = 0;
    const ae = await a.pl.beantworten('o', id, [{ einwand: a.einwaende[0]!.id, art: 'abgelehnt', text: 'am Quelltext geprüft, kein Mangel' }]);
    expect(ae.ok).toBe(false);
    if (!ae.ok) expect(ae.fehler[0]).toContain('Die Antworten sind gespeichert');
    expect(a.db.get(id)!.status).toBe('draft');
  });

  it('v1980 ein Lauf je Change: geänderter Plan → keine neue Prüfung, offen ausgewiesen; Stand für den Dialog', async () => {
    const a = aufbau([{ befunde: [] }, { befunde: [] }]);
    const r = await a.pl.planen('o', [plan('hoch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    const aendere = async (name: string) => { const p = plan('hoch'); (p.schritte[1]!.parameter as { name: string }).name = name; (p.schritte[1]!.pruefung as { erwartet: string }).erwartet = name; (p.schritte[1]!.rueckweg as { parameter: { name: string } }).parameter.name = name; expect((await a.pl.aendern('o', id, p)).ok).toBe(true); };
    const stand = async () => a.pl.gegenpruefungStand('o', (await a.pl.liste('o')).find(c => c.id === id)!);
    expect(await stand()).toContain('NICHT von ultra gegengeprüft');
    expect((await a.pl.freigabeAnfragen('o', [id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(1);
    expect(await stand()).toBe('Von ultra gegengeprüft (Anlass: Risiko high): keine Befunde.');
    await aendere('zwei');
    expect((await a.pl.freigabeAnfragen('o', [id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(1);
    expect(a.fragen[1]).toContain('an einer früheren Fassung gegengeprüft (keine Befunde)');
    expect(a.fragen[1]).toContain('diese Fassung ist NICHT gegengeprüft');
    expect(await stand()).toContain('diese Fassung ist NICHT gegengeprüft');
  });

  it('v1980 Stand: Risiko low ohne heiklen Schritt → keine Gegenprüfung nötig', async () => {
    const a = aufbau([]);
    const r = await a.pl.planen('o', [plan('niedrig')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    expect(await a.pl.gegenpruefungStand('o', (await a.pl.liste('o')).find(c => c.id === r.changes[0]!.id)!)).toContain('Keine Gegenprüfung nötig');
  });

  it('Risiko high ohne Befunde: Frage mit „keine Befunde“', async () => {
    const a = aufbau([{ befunde: [] }]);
    const r = await a.pl.planen('o', [plan('kritisch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    expect((await a.pl.freigabeAnfragen('o', [r.changes[0]!.id])).ok).toBe(true);
    expect(a.fragen[0]).toContain('Von ultra gegengeprüft (Anlass: Risiko critical): keine Befunde.');
  });

  it('Risiko low und medium: keine Gegenprüfung', async () => {
    const a = aufbau([]);
    const r = await a.pl.planen('o', [plan('niedrig'), plan('mittel')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    expect((await a.pl.freigabeAnfragen('o', r.changes.map(c => c.id))).ok).toBe(true);
    expect(a.aufrufe()).toBe(0);
    expect(a.fragen[0]).not.toContain('ultra');
  });

  it('G1: Risiko low, ändernder Schritt eines kritischen Skills an nicht eingeordnetem Asset → Gegenprüfung mit Anlass', async () => {
    const a = aufbau([{ befunde: [] }]);
    const r = await a.pl.planen('o', [aendernPlan('niedrig')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    expect((await a.pl.freigabeAnfragen('o', [r.changes[0]!.id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(1);
    expect(a.fragen[0]).toContain('Anlass: ändernder Schritt proxmox.set_vm_config an test-vm (produktiv)');
  });

  it('G1: alle betroffenen Assets ausdrücklich lab/test → keine Gegenprüfung', async () => {
    const a = aufbau([], [{ id: 'a-lab', name: 'lab-vm', environment: 'lab' }]);
    const r = await a.pl.planen('o', [aendernPlan('mittel', 'lab-vm')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    expect((await a.pl.freigabeAnfragen('o', [r.changes[0]!.id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(0);
  });

  it('unlesbar: keine Frage, kein Vermerk, erneuter Aufruf prüft neu (fail-closed)', async () => {
    const a = aufbau([{ fehler: 'Antwort nicht lesbar' }, { befunde: [] }]);
    const r = await a.pl.planen('o', [plan('hoch')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const f1 = await a.pl.freigabeAnfragen('o', [r.changes[0]!.id]);
    expect(f1.ok).toBe(false);
    if (!f1.ok) expect(f1.fehler.join('\n')).toContain('Gegenprüfung durch ultra nicht lesbar');
    expect(a.fragen).toHaveLength(0);
    expect((await a.pl.freigabeAnfragen('o', [r.changes[0]!.id])).ok).toBe(true);
    expect(a.aufrufe()).toBe(2);
  });
});
