import { describe, it, expect } from 'vitest';
import type { CmdbChangeRequest } from '@alfred/types';
import type { ChangeSchrittDaten } from '@alfred/storage';
import { vmSteuerungRoh, aktionsArt, befehlNurLesend, changeFingerabdruck, dumpOhnePlatzpruefung, plaeneAusSchritten, pruefeChangePlan, zyklus, type PruefKontext, type ChangeSchritt } from './change-schritte.js';
import { ChangePlanung, planAusChange, vorgaengerAbdruckVon, FREIGABE_FRAGE_GUELTIG_MS, freigabeMoeglich, korrekturAbVon, changeAnzeige } from './change-planung.js';

// I3 — Changes mit Schritten: Prüfung beim Anlegen, Fingerabdruck, Paket, Owner-Freigabe
const skill = (name: string, aktionen: string[], props: Record<string, { type?: string }> = {}, pruefe?: (i: Record<string, unknown>) => string | undefined) =>
  ({ metadata: { name, inputSchema: { type: 'object', properties: { action: { type: 'string', enum: aktionen }, ...props }, required: ['action'] } }, ...(pruefe ? { pruefeEingabe: pruefe } : {}) });
const SKILLS: Record<string, ReturnType<typeof skill>> = {
  proxmox: skill('proxmox', ['list_vms', 'vm_status', 'create_snapshot', 'delete_snapshot', 'rollback_snapshot', 'clone_vm', 'start_vm', 'stop_vm', 'delete_vm'], { vmid: { type: 'number' }, name: { type: 'string' } }, i => (['create_snapshot', 'vm_status', 'start_vm', 'stop_vm', 'delete_snapshot', 'rollback_snapshot'].includes(String(i.action)) && i.vmid === undefined ? `${i.action} braucht vmid oder vm (Name)` : undefined)),
  nginx_proxy_manager: skill('nginx_proxy_manager', ['list_hosts', 'create_host', 'update_host', 'delete_host']),
  fernzugriff: skill('fernzugriff', ['lesen', 'ausfuehren', 'kopieren', 'geheim_uebernehmen'], { name: { type: 'string' }, befehl: { type: 'string' }, pfad: { type: 'string' }, tresor_name: { type: 'string' }, quelle: { type: 'string' }, ziel: { type: 'string' }, quelle_pfad: { type: 'string' }, ziel_pfad: { type: 'string' } }),
  itsm: skill('itsm', ['approve_change']),
};
const assets = [{ id: 'a-pve', name: 'pve' }, { id: 'a-dh', name: 'dockerhost' }, { id: 'a-dh2', name: 'dockerhost' }, { id: 'a-test', name: 'test-vm' }];
const ctx = (changes: PruefKontext['changes'] = []): PruefKontext => ({
  skill: n => SKILLS[n] as never,
  asset: k => { if (assets.some(a => a.id === k)) return assets.find(a => a.id === k)!; const t = assets.filter(a => a.name === k); return t.length > 1 ? { mehrdeutig: t.map(a => a.id) } : t[0]; },
  changes, jetzt: new Date('2026-10-22T10:00:00Z'),
});
const snapshotChange = () => ({
  titel: 'Snapshot-Probe test-vm', begruendung: 'Harmloser Probe-Change für den Ausführungsmotor', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
  schritte: [
    { titel: 'Zustand lesen', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: 9001 } },
    { titel: 'Snapshot anlegen', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'i3probe' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'i3probe' }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'i3probe' } } },
    { titel: 'Snapshot löschen', art: 'aktion', skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'i3probe' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status' }, rueckweg: { keiner: 'Probe-Snapshot, nichts zu bewahren' } },
    { titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'ping', ziel: '192.168.1.240' } },
  ],
});

describe('I3 Einordnung der Aktionen', () => {
  it('lesen, Sicherung, ändern, löschen; Fernzugriff nach Befehlsklasse', () => {
    expect(aktionsArt('proxmox', 'list_vms')).toBe('lesen');
    expect(aktionsArt('proxmox', 'create_snapshot')).toBe('sicherung');
    expect(aktionsArt('proxmox', 'clone_vm')).toBe('aendern');
    expect(aktionsArt('proxmox', 'delete_vm')).toBe('loeschen');
    expect(aktionsArt('proxmox', 'delete_backup')).toBe('loeschen');
    expect(aktionsArt('proxmox', 'delete_backup_job')).toBe('aendern'); // Rückweg des Übergangsjobs, kein Löschen von Daten
    expect(aktionsArt('proxmox', 'list_backup_jobs')).toBe('lesen');
    // Realfall 22.11. (Beweis 3 Stufe ultra): windows_lizenz liest nur, windows_aktivieren ändert
    expect(aktionsArt('proxmox', 'windows_lizenz')).toBe('lesen');
    expect(aktionsArt('proxmox', 'windows_aktivieren')).toBe('aendern');
    expect(aktionsArt('unifi', 'set_fixed_ip')).toBe('aendern');
    expect(aktionsArt('unifi', 'subnet_pruefen')).toBe('lesen'); // Bauplan V4: Vorab-Kontrolle „Netz frei“
    expect(aktionsArt('nginx_proxy_manager', 'update_host')).toBe('aendern');
    expect(aktionsArt('fernzugriff', 'ausfuehren', { befehl: 'uptime' })).toBe('lesen');
    expect(aktionsArt('fernzugriff', 'ausfuehren', { befehl: 'systemctl restart nginx' })).toBe('aendern');
    expect(aktionsArt('fernzugriff', 'pruefen')).toBe('lesen'); // v1628
    expect(aktionsArt('fernzugriff', 'liste')).toBe('lesen');
    expect(aktionsArt('fernzugriff', 'entfernen')).toBe('aendern');
  });
});

describe('I3 Prüfung beim Anlegen', () => {
  it('gültiger Snapshot-Probe-Change: keine Fehler, Pläne aus den Schritten', () => {
    const p = pruefeChangePlan(snapshotChange(), ctx());
    expect(p.fehler).toEqual([]);
    expect(p.betroffeneIds).toEqual(['a-test']);
    expect(p.plan.schritte.map(s => s.einordnung)).toEqual(['lesen', 'sicherung', 'aendern', undefined]);
    const pl = plaeneAusSchritten(p.plan);
    expect(pl.umsetzung).toContain('2. Snapshot anlegen — proxmox.create_snapshot (vmid=9001, name=i3probe) [sicherung]');
    expect(pl.rueckweg).toContain('zu Schritt 3 (Snapshot löschen): kein Rückweg — Probe-Snapshot');
    expect(pl.test).toContain('Schritt 4: Ping 192.168.1.240');
  });
  it('weist ab: unbekannte Aktion/Skill, Nie-Skill, fehlender Rückweg, keine Sicherung vor Änderung, Löschen ohne Stilllegung, Platzhalter, falsche Verweise, Nie-Befehl, mehrdeutiges Asset', () => {
    const f = pruefeChangePlan({
      titel: 'Alles falsch', begruendung: 'zeigt die Regeln', typ: 'standard', risiko: 'hoch', betroffen: ['dockerhost', 'gibtsnicht'],
      schritte: [
        { titel: 'VM klonen', art: 'aktion', skill: 'proxmox', aktion: 'clone_vm', parameter: { name: 'neu' }, pruefung: { typ: 'port', ziel: '10.0.0.5', port: 22 } },
        { titel: 'VLAN anlegen', art: 'aktion', skill: 'unifi', aktion: 'create_network' },
        { titel: 'Netz', art: 'aktion', skill: 'proxmox', aktion: 'create_vlan' },
        { titel: 'Selbst freigeben', art: 'aktion', skill: 'itsm', aktion: 'approve_change' },
        { titel: 'Alte VM weg', art: 'aktion', skill: 'proxmox', aktion: 'delete_vm', parameter: { vmid: 120 }, pruefung: { typ: 'ping', ziel: 'x' }, rueckweg: { keiner: 'geht nicht' } },
        { titel: 'Proxy', art: 'aktion', skill: 'nginx_proxy_manager', aktion: 'update_host', parameter: { forward_host: '{{schritt9.ip}}', id: '<host-id>' }, pruefung: { typ: 'http', ziel: 'https://x.at' }, rueckweg: { skill: 'nginx_proxy_manager', aktion: 'update_host' } },
        { titel: 'Platte', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: 'mkfs.ext4 /dev/sda' }, pruefung: { typ: 'befehl', zugang: 'dockerhost', befehl: 'rm -rf /tmp/x' }, rueckweg: { keiner: 'x' } },
        { titel: '', art: 'warten' },
      ],
    }, ctx()).fehler.join('\n');
    for (const t of ['Standard-Changes', 'ausfallMinuten fehlt', '„dockerhost“ ist mehrdeutig', '„gibtsnicht“ ist kein CMDB-Asset', 'Schritt 1: rueckweg fehlt', 'Skill „unifi“ gibt es nicht', 'proxmox kennt die Aktion „create_vlan“ nicht', 'als owner-Schritt planen', 'Skill itsm ist in Changes nicht erlaubt', 'entfernt Bestehendes endgültig', 'Verweis {{schritt9.ip}} zeigt nicht auf eine frühere Aktion', 'Platzhalter', 'Nie-Liste', 'kein reiner Lesebefehl', 'Schritt 8: titel fehlt', 'warten braucht sekunden oder eine pruefung', 'Vor der ersten ändernden Aktion (Schritt 1) fehlt eine Sicherung'])
      expect(f).toContain(t);
  });
  it('Final-Welle M2: Skill bauplan ist als Change-Schritt nicht erlaubt (Vorlagen wenden nur der Owner im Hauptgespräch an)', () => {
    const f = pruefeChangePlan({ titel: 'Bauplan im Change', begruendung: 'darf nicht', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
      schritte: [{ titel: 'Anwenden', art: 'aktion', skill: 'bauplan', aktion: 'bauplan_anwenden', parameter: { key: 'pki_lab' }, rueckweg: { keiner: 'x' } }] }, { ...ctx(), skill: n => (n === 'bauplan' ? skill('bauplan', ['bauplan_anwenden']) : SKILLS[n]) as never }).fehler.join('\n');
    expect(f).toContain('Skill bauplan ist in Changes nicht erlaubt');
    // auch nicht als Prüfung oder Rückweg
    const g = pruefeChangePlan({ titel: 'Bauplan versteckt', begruendung: 'darf nicht', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Start', art: 'aktion', skill: 'proxmox', aktion: 'start_vm', parameter: { vmid: 9001 }, pruefung: { typ: 'skill', skill: 'bauplan', aktion: 'bauplan_liste' }, rueckweg: { skill: 'bauplan', aktion: 'bauplan_anwenden' } },
      ] }, { ...ctx(), skill: n => (n === 'bauplan' ? skill('bauplan', ['bauplan_liste', 'bauplan_anwenden']) : SKILLS[n]) as never }).fehler.join('\n');
    expect(g.split('\n')).toContainEqual(expect.stringMatching(/^Schritt 1\S*: Skill bauplan ist in Changes nicht erlaubt$/));
    expect(g).toContain('Skill bauplan ist in Changes nicht erlaubt (Rückweg)');
  });
  it('ohneSicherungGrund erlaubt reine Neuanlage; Verweis auf frühere Aktion ist gültig; Owner-Schritt für fehlende Fähigkeiten', () => {
    const p = pruefeChangePlan({
      titel: 'Neue VM matrix', begruendung: 'Zielarchitektur Gruppe Kommunikation', risiko: 'mittel', ausfallMinuten: 0, betroffen: ['pve'], ohneSicherungGrund: 'legt nur eine neue VM an',
      schritte: [
        { titel: 'Klonen', art: 'aktion', skill: 'proxmox', aktion: 'clone_vm', parameter: { name: 'matrix' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'matrix' }, rueckweg: { skill: 'proxmox', aktion: 'stop_vm', parameter: { vmid: '{{schritt1.vmid}}' } } },
        { titel: 'Starten', art: 'aktion', skill: 'proxmox', aktion: 'start_vm', parameter: { vmid: '{{schritt1.vmid}}' }, pruefung: { typ: 'ping', ziel: '{{schritt1.ip}}' }, rueckweg: { skill: 'proxmox', aktion: 'stop_vm', parameter: { vmid: '{{schritt1.vmid}}' } } },
        { titel: 'VLAN 821 in UniFi anlegen', art: 'owner', frage: 'Bitte VLAN 821 in UniFi anlegen und bestätigen' },
        { titel: 'Warten bis SSH', art: 'warten', pruefung: { typ: 'port', ziel: '{{schritt1.ip}}', port: 22 }, zeitlimitS: 300 },
      ],
    }, ctx());
    expect(p.fehler).toEqual([]);
    expect(p.hinweise.join('\n')).toContain('Ohne Sicherung geplant');
    expect(p.hinweise.join('\n')).toContain('Owner-Schritte');
  });
  it('v1763 Realfall fd861baa: Gast-Agent direkt nach dem VM-Start nur mit Warteschritt auf den Agenten', () => {
    const plan = (mitWarten: boolean) => ({
      titel: 'UEFI-Probe 137', begruendung: 'Zertifikate einspielen und im Gast belegen', risiko: 'mittel', ausfallMinuten: 5, betroffen: ['pve'], ohneSicherungGrund: 'Probe',
      schritte: [
        { titel: 'Starten', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve', befehl: 'qm start 137' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: 137 } }, rueckweg: { keiner: 'Start' } },
        ...(mitWarten ? [{ titel: 'Agent bereit', art: 'warten', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'agent_status', parameter: { vmid: 137 } }, zeitlimitS: 900 }] : []),
        { titel: 'Gastnachweis', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve', befehl: 'qm guest exec 137 -- powershell -Command Confirm-SecureBootUEFI' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: 137 } }, rueckweg: { keiner: 'nur lesen' } },
      ],
    });
    expect(pruefeChangePlan(plan(false), ctx()).fehler.join('\n')).toContain('nutzt den Gast-Agenten von VM 137 direkt nach dem Start in Schritt 1');
    expect(pruefeChangePlan(plan(true), ctx()).fehler.join('\n')).not.toContain('Gast-Agenten');
    // v1764 — Realfall 91eb7ee9: Aufruf als Python-Liste
    const py = plan(false);
    py.schritte[1]!.parameter = { name: 'pve', befehl: "python3 - <<'PY'\nimport subprocess as S\nr=S.run(['qm','guest','exec','137','--','powershell.exe'])\nPY" };
    expect(pruefeChangePlan(py, ctx()).fehler.join('\n')).toContain('nutzt den Gast-Agenten von VM 137');
  });
  it('Fingerabdruck: gleich bei gleicher Struktur (Schlüsselreihenfolge egal), anders bei jeder Parameteränderung', () => {
    const a = pruefeChangePlan(snapshotChange(), ctx());
    const umgestellt = snapshotChange(); umgestellt.schritte[1]!.parameter = { name: 'i3probe', vmid: 9001 };
    const b = pruefeChangePlan(umgestellt, ctx());
    expect(changeFingerabdruck(a.plan, a.betroffeneIds, [])).toBe(changeFingerabdruck(b.plan, b.betroffeneIds, []));
    const geaendert = snapshotChange(); geaendert.schritte[1]!.parameter = { vmid: 9002, name: 'i3probe' };
    const c = pruefeChangePlan(geaendert, ctx());
    expect(changeFingerabdruck(c.plan, c.betroffeneIds, [])).not.toBe(changeFingerabdruck(a.plan, a.betroffeneIds, []));
    expect(changeFingerabdruck(a.plan, a.betroffeneIds, ['x'])).not.toBe(changeFingerabdruck(a.plan, a.betroffeneIds, []));
  });
  it('Zyklen', () => {
    expect(zyklus(new Map([['a', ['b']], ['b', ['c']], ['c', []]]))).toBeUndefined();
    expect(zyklus(new Map([['a', ['b']], ['b', ['a']]]))).toEqual(['a', 'b', 'a']);
  });
});

/** In-Memory-ITSM mit denselben Regeln wie das Repository (Freigabe nur bei passendem Fingerabdruck). */
function speicher() {
  const db = new Map<string, CmdbChangeRequest>(); let n = 0;
  const aus = (d: ChangeSchrittDaten, id: string, alt?: CmdbChangeRequest): CmdbChangeRequest => ({
    id, userId: 'o', title: d.title, description: d.description, type: d.type, status: alt?.status ?? 'submitted', riskLevel: d.riskLevel,
    affectedAssetIds: d.affectedAssetIds, affectedServiceIds: [], implementationPlan: d.implementationPlan, rollbackPlan: d.rollbackPlan, testPlan: d.testPlan,
    ...(d.scheduledAt ? { scheduledAt: d.scheduledAt } : {}), schritte: d.schritte, abhaengigVon: d.abhaengigVon, ausfallMinuten: d.ausfallMinuten, pruefung: d.pruefung, fingerabdruck: d.fingerabdruck,
    ...(d.vorhabenId ? { vorhabenId: d.vorhabenId } : {}), createdAt: 'x', updatedAt: 'x',
  });
  return {
    db,
    liste: async () => [...db.values()],
    hole: async (_o: string, id: string) => db.get(id) ?? null,
    legeAn: async (_o: string, d: ChangeSchrittDaten) => { const id = `chg-${String(++n).padStart(4, '0')}-0000`; db.set(id, aus(d, id)); return db.get(id)!; },
    setzeSchritte: async (_o: string, id: string, d: ChangeSchrittDaten) => { const e = db.get(id)!; const bleibt = e.status === 'approved' && e.freigabeFingerabdruck === d.fingerabdruck; const neu = aus(d, id, e); neu.status = bleibt ? 'approved' : 'submitted'; if (bleibt) neu.freigabeFingerabdruck = e.freigabeFingerabdruck; db.set(id, neu); return neu; },
    freigeben: async (_o: string, id: string, fp: string, ueber: 'frage' | 'web' | 'app') => { const e = db.get(id)!; if (e.status !== 'submitted' || e.fingerabdruck !== fp) throw new Error('Freigabe ungültig'); Object.assign(e, { status: 'approved', freigabeFingerabdruck: fp, freigegebenUeber: ueber }); return e; },
    setzeFreigabeAnfrage: async (_o: string, id: string, a: CmdbChangeRequest['freigabeAnfrage'] | null) => { const e = db.get(id)!; if (a) e.freigabeAnfrage = a; else delete e.freigabeAnfrage; },
  };
}
describe('v1644 angehaltenen Change ohne Wirkung neu planen (Realfall 5d960660)', () => {
  it('Halt nach Prüfung/fehlgeschlagenem Schritt ohne Daten → änderbar, Lauf weg, neue Freigabe; nach Wirkung → abgewiesen', async () => {
    const it3 = speicher();
    let haltFlag: boolean | undefined; let korrekturAb: number | undefined;
    const orig = it3.setzeSchritte;
    it3.setzeSchritte = async (o: string, id: string, d: ChangeSchrittDaten, x?: { haltOhneWirkung?: boolean; korrekturAb?: number }) => { haltFlag = x?.haltOhneWirkung; korrekturAb = x?.korrekturAb; const r = await orig(o, id, d); delete (r as { lauf?: unknown }).lauf; return r; };
    const pl = new ChangePlanung({ itsm: it3 as never, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const ok = await pl.planen('o', [snapshotChange()]);
    if (!ok.ok) throw new Error('planen');
    const c = it3.db.get(ok.changes[0]!.id)!;
    Object.assign(c, { status: 'in_progress', lauf: { phase: 'angehalten', schritt: 2, ergebnisse: [{ nr: 1, ok: true }, { nr: 2, ok: false }] } });
    const r = await pl.aendern('o', c.id, snapshotChange());
    expect(r.ok).toBe(true);
    expect(haltFlag).toBe(true);
    if (r.ok) expect(r.freigabeVerfallen).toBe(true);
    const d = it3.db.get(c.id)!;
    Object.assign(d, { status: 'in_progress', lauf: { phase: 'angehalten', schritt: 3, ergebnisse: [{ nr: 3, ok: false, aktionOk: true }] } }); // Schritt 3 (aendern) hat gewirkt
    // v1661 — Realfall 0cd5c0a4: mit Wirkung ab dem Haltepunkt korrigierbar; gelaufene Schritte übernimmt der Server unverändert
    const geaendert = snapshotChange();
    geaendert.schritte[0]!.titel = 'Zustand lesen (vom Modell umformuliert)';
    (geaendert.schritte[2]!.rueckweg as { keiner: string }).keiner = 'Probe-Snapshot, korrigierter Grund';
    const r2 = await pl.aendern('o', d.id, geaendert);
    expect(r2.ok).toBe(true);
    expect(korrekturAb).toBe(3);
    const e = it3.db.get(d.id)!;
    expect((e.schritte as ChangeSchritt[])[0]!.titel).toBe('Zustand lesen');
    expect((e.schritte as ChangeSchritt[])[2]!.rueckweg).toEqual({ keiner: 'Probe-Snapshot, korrigierter Grund' });
    if (r2.ok) expect(r2.freigabeVerfallen).toBe(true);
    // v1985 — verworfene Änderung am gelaufenen Schritt 1 wird benannt (nicht Schritt 2: unverändert gesendet)
    if (r2.ok) expect(r2.hinweis).toContain('Änderungen an Schritt 1 NICHT übernommen');
    if (r2.ok) expect(r2.hinweis).not.toContain('Schritt 1, 2');
    // v1985 — change_zeigen nennt den Haltepunkt vorab
    const vorab = { ...e, status: 'in_progress' as const, lauf: { phase: 'angehalten', schritt: 3, ergebnisse: [{ nr: 3, ok: false, aktionOk: true }] } };
    expect(korrekturAbVon(vorab)).toBe(3);
    expect(changeAnzeige(vorab)).toContain('**Korrektur:** nur ab Schritt 3 änderbar — Schritte 1–2 sind gelaufen');
    const kurz = snapshotChange(); kurz.schritte = kurz.schritte.slice(0, 2);
    Object.assign(it3.db.get(d.id)!, { status: 'in_progress', lauf: { phase: 'angehalten', schritt: 3, ergebnisse: [{ nr: 3, ok: false, aktionOk: true }] } });
    const r3 = await pl.aendern('o', d.id, kurz);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.fehler.join(' ')).toContain('nur ab Schritt 3 änderbar');
    Object.assign(it3.db.get(d.id)!, { status: 'in_progress', lauf: { phase: 'laeuft', schritt: 3, ergebnisse: [] } });
    const r4 = await pl.aendern('o', d.id, snapshotChange());
    expect(r4.ok).toBe(false);
    if (!r4.ok) expect(r4.fehler.join(' ')).toContain('läuft gerade');
    // v1787 — Realfall bc771a88: wartet bei einem Owner-Schritt, nur gelesen → neu planbar
    Object.assign(it3.db.get(d.id)!, { status: 'in_progress', lauf: { phase: 'wartet_owner', schritt: 2, ergebnisse: [{ nr: 1, ok: true }] } });
    haltFlag = undefined;
    const r5 = await pl.aendern('o', d.id, snapshotChange());
    expect(r5.ok).toBe(true);
    expect(haltFlag).toBe(true);
  });
});

const keineAuswirkung = async (ids: string[]) => ({ assets: ids, abhaengige: [], services: [], kritisch: false, offeneIncidents: [], ueberschneidungen: [] });

describe('I3 Paket planen und Owner-Freigabe', () => {
  it('Paket: alles oder nichts, Abhängigkeiten in Reihenfolge, Zyklen abgewiesen', async () => {
    const it3 = speicher();
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const kaputt = await pl.planen('o', [{ ...snapshotChange(), schluessel: 'a' }, { titel: 'x' }]);
    expect(kaputt.ok).toBe(false);
    expect(it3.db.size).toBe(0);
    const kreis = await pl.planen('o', [{ ...snapshotChange(), schluessel: 'a', abhaengigVon: ['b'] }, { ...snapshotChange(), schluessel: 'b', abhaengigVon: ['a'] }]);
    expect(kreis.ok).toBe(false);
    if (!kreis.ok) expect(kreis.fehler.join('\n')).toContain('Abhängigkeiten im Kreis');
    const ok = await pl.planen('o', [{ ...snapshotChange(), schluessel: 'spaeter', abhaengigVon: ['zuerst'] }, { ...snapshotChange(), schluessel: 'zuerst' }]);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const [erst, dann] = ok.changes;
    expect(dann!.abhaengigVon).toEqual([erst!.id]);
    expect(await pl.planen('o', [snapshotChange()], { id: 'v1', status: 'architektur_vorgeschlagen', titel: 'V' })).toMatchObject({ ok: false });
  });

  it('Freigabe nur über das Ja auf die Frage: Hash am Change, einmal verwendbar, an den Plan gebunden; Planänderung → neue Freigabe', async () => {
    const it3 = speicher();
    let frage: { description: string; params: Record<string, unknown> } | undefined;
    let jetzt = Date.parse('2026-10-22T10:00:00Z');
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung, bestaetigung: async f => { frage = f; return true; }, jetzt: () => jetzt });
    const r = await pl.planen('o', [snapshotChange()]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    // ohne Frage keine Freigabe (Modell ruft freigeben selbst)
    expect((await pl.freigebenNachJa('o', { changes: [{ id, fingerabdruck: r.changes[0]!.fingerabdruck }], freigabe: 'erfunden' })).ok).toBe(false);
    expect((await pl.freigabeAnfragen('o', [id.slice(0, 8)])).ok).toBe(true);
    expect(frage!.description).toContain('Snapshot-Probe test-vm');
    expect(frage!.description).toContain('Freigabe gilt genau für Plan');
    expect(it3.db.get(id)!.freigabeAnfrage!.hash).not.toBe(frage!.params.freigabe); // nur der Hash steht am Change
    // falscher Wert → nein; richtiger → ja; zweites Mal → nein
    expect((await pl.freigebenNachJa('o', { ...frage!.params, freigabe: 'falsch' })).ok).toBe(false);
    const ja = await pl.freigebenNachJa('o', frage!.params);
    expect(ja).toMatchObject({ ok: true });
    expect(it3.db.get(id)!.status).toBe('approved');
    expect((await pl.freigebenNachJa('o', frage!.params)).ok).toBe(false);
    // gleiche Struktur erneut speichern → Freigabe bleibt; geänderter Parameter → verfällt
    expect((await pl.aendern('o', id, planAusChange(it3.db.get(id)!)))).toMatchObject({ ok: true, freigabeVerfallen: false });
    const neu = snapshotChange(); neu.schritte[1]!.parameter = { vmid: 9001, name: 'anders' };
    expect(await pl.aendern('o', id, neu)).toMatchObject({ ok: true, freigabeVerfallen: true });
    expect(it3.db.get(id)!.status).toBe('submitted');
    // abgelaufene Frage
    await pl.freigabeAnfragen('o', [id]);
    jetzt += FREIGABE_FRAGE_GUELTIG_MS + 1000;
    expect((await pl.freigebenNachJa('o', frage!.params)).ok).toBe(false);
    // Frage gestellt, danach Plan geändert → altes Ja ungültig
    jetzt = Date.parse('2026-10-22T11:00:00Z');
    await pl.freigabeAnfragen('o', [id]);
    const alteFrage = frage!;
    const nochmal = snapshotChange(); nochmal.schritte[1]!.parameter = { vmid: 9001, name: 'drittens' };
    await pl.aendern('o', id, nochmal);
    expect((await pl.freigebenNachJa('o', alteFrage.params)).ok).toBe(false);
  });

  it('V3 — Zusatztext der Freigabe-Frage steht nach dem Kopf (Bauplan: Werte über Change-Grenzen); ohne Zusatz unverändert', async () => {
    const it3 = speicher();
    const fragen: string[] = [];
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung, bestaetigung: async f => { fragen.push(f.description); return true; } });
    const r = await pl.planen('o', [snapshotChange()]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const id = r.changes[0]!.id;
    expect((await pl.freigabeAnfragen('o', [id], 'Werte über Change-Grenzen:\n- Wert id aus Change a Schritt 2 (unifi.create_network)')).ok).toBe(true);
    expect(fragen[0]).toMatch(/^Change freigeben: /);
    expect(fragen[0]).toContain('Wert id aus Change a Schritt 2 (unifi.create_network)');
    expect(fragen[0]!.indexOf('Werte über Change-Grenzen')).toBeLessThan(fragen[0]!.indexOf('Nach dem Ja startet'));
    await pl.freigabeAnfragen('o', [id]);
    expect(fragen[1]).not.toContain('Werte über Change-Grenzen');
  });

  it('Web-Freigabe prüft erneut; offener kritischer Incident blockiert Normal-Changes', async () => {
    const it3 = speicher();
    let incidents: string[] = [];
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: async ids => ({ ...(await keineAuswirkung(ids)), offeneIncidents: incidents }) });
    const r = await pl.planen('o', [snapshotChange()]);
    if (!r.ok) throw new Error('x');
    incidents = ['Platte voll (critical)'];
    await expect(pl.freigebenWeb('o', r.changes[0]!.id)).rejects.toThrow('Offener kritischer Incident');
    incidents = [];
    expect((await pl.freigebenWeb('o', r.changes[0]!.id)).freigegebenUeber).toBe('web');
  });

  it('v1979 App-Freigabe: nur mit dem angezeigten Fingerabdruck, Weg „app“', async () => {
    const it3 = speicher();
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const r = await pl.planen('o', [snapshotChange()]);
    if (!r.ok) throw new Error('x');
    const c = r.changes[0]!;
    await expect(pl.freigebenWeb('o', c.id, { ueber: 'app', fingerabdruck: 'veraltet' })).rejects.toThrow('Plan hat sich seit der Anzeige geändert');
    expect((await it3.hole('o', c.id))!.status).toBe('submitted');
    expect((await pl.freigebenWeb('o', c.id, { ueber: 'app', fingerabdruck: c.fingerabdruck! })).freigegebenUeber).toBe('app');
  });
});

describe('v1979 freigabeMoeglich', () => {
  const s = [{ nr: 1 }] as never;
  it('submitted mit Schritten, korrigiert-angehalten mit neuem Plan — sonst nicht', () => {
    expect(freigabeMoeglich({ status: 'submitted', schritte: s })).toBe(true);
    expect(freigabeMoeglich({ status: 'submitted', schritte: [] as never })).toBe(false);
    expect(freigabeMoeglich({ status: 'in_progress', schritte: s, lauf: { korrektur: { ab: 2 }, phase: 'angehalten' }, fingerabdruck: 'neu', freigabeFingerabdruck: 'alt' } as never)).toBe(true);
    expect(freigabeMoeglich({ status: 'in_progress', schritte: s, lauf: { korrektur: { ab: 2 }, phase: 'angehalten' }, fingerabdruck: 'neu', freigabeFingerabdruck: 'neu' } as never)).toBe(false);
    expect(freigabeMoeglich({ status: 'in_progress', schritte: s, lauf: { phase: 'angehalten' }, fingerabdruck: 'neu', freigabeFingerabdruck: 'alt' } as never)).toBe(false);
    expect(freigabeMoeglich({ status: 'approved', schritte: s })).toBe(false);
  });
});

describe('I3 Asset-Auflösung (Realfall 22.10.: test-ubuntu als Deploy-Anwendung und VM)', () => {
  it('sourceId und ID-Anfang lösen auf; mehrdeutig nennt volle IDs mit Typ und Quelle', async () => {
    const it3 = speicher();
    const liste = [
      { id: 'cadab99c-0e34-4d48-bc0a-0adafcb31a96', name: 'test-ubuntu', status: 'active', assetType: 'application', sourceSkill: 'deploy', sourceId: 'deploy:192.168.1.96:test-ubuntu' },
      { id: 'f278eb95-3463-481a-9d06-497b2c5fecdf', name: 'test-ubuntu', status: 'active', assetType: 'vm', sourceSkill: 'proxmox', sourceId: 'pve3:142' },
      { id: '38cc7619-e59b-4a51-aa92-978685f142e3', name: 'test-ubuntu', status: 'unknown', assetType: 'vm', sourceSkill: 'proxmox', sourceId: 'pve:142' },
    ];
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => liste, auswirkung: keineAuswirkung });
    const mehr = await pl.planen('o', [{ ...snapshotChange(), betroffen: ['test-ubuntu'] }]);
    expect(mehr.ok).toBe(false);
    if (!mehr.ok) { expect(mehr.fehler.join('\n')).toContain('f278eb95-3463-481a-9d06-497b2c5fecdf (vm, proxmox pve3:142)'); expect(mehr.fehler.join('\n')).not.toContain('38cc7619'); }
    const r1 = await pl.planen('o', [{ ...snapshotChange(), betroffen: ['pve3:142'] }]);
    expect(r1.ok && r1.changes[0]!.affectedAssetIds).toEqual(['f278eb95-3463-481a-9d06-497b2c5fecdf']);
    const r2 = await pl.planen('o', [{ ...snapshotChange(), betroffen: ['f278eb95'] }]);
    expect(r2.ok && r2.changes[0]!.affectedAssetIds).toEqual(['f278eb95-3463-481a-9d06-497b2c5fecdf']);
  });
});

describe('v2056 Proxmox-Knoten und Fernzugang derselben Maschine (Realfall 28.12.: pve)', () => {
  const knoten = { id: 'b4e48d79-2872-45aa-9a45-6843a2a85c0f', name: 'pve', status: 'active', assetType: 'server', sourceSkill: 'proxmox', sourceId: 'node:pve', ipAddress: '192.168.1.30' };
  const zugang = { id: '8a816da1-239f-46ac-89f0-341b287a4f07', name: 'pve', status: 'active', assetType: 'server', sourceSkill: 'fernzugriff', sourceId: 'host:pve', ipAddress: '192.168.1.30' };
  const loese = (liste: unknown[]) => new ChangePlanung({ itsm: speicher(), skill: n => SKILLS[n] as never, assets: async () => liste as never, auswirkung: keineAuswirkung }).loeseAssets('o', ['pve']);
  it('gleicher Name und gleiche IP → Knoten', async () => { expect((await loese([zugang, knoten])).ids).toEqual([knoten.id]); });
  it('andere oder fehlende IP, dritter Treffer → weiter mehrdeutig', async () => {
    for (const l of [[{ ...zugang, ipAddress: '192.168.1.99' }, knoten], [{ ...zugang, ipAddress: undefined }, { ...knoten, ipAddress: undefined }], [zugang, knoten, { ...knoten, id: 'cccccccc-0000-0000-0000-000000000000', assetType: 'vm', sourceId: 'pve:1' }]]) expect((await loese(l)).fehler.join()).toContain('mehrdeutig');
  });
});

describe('I3 Negative Prüfung (Realfall 22.10.: „abbrechen, wenn i3probe schon existiert“)', () => {
  it('nichtEnthalten bei skill/befehl/http, sonst Fehler; im Plan lesbar', () => {
    const c = snapshotChange();
    c.schritte[0] = { titel: 'Snapshot darf noch nicht existieren', art: 'pruefung', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', nichtEnthalten: 'i3probe' } } as never;
    const p = pruefeChangePlan(c, ctx());
    expect(p.fehler).toEqual([]);
    expect(plaeneAusSchritten(p.plan).umsetzung).toContain('→ enthält nicht „i3probe“');
    c.schritte[0] = { titel: 'x', art: 'pruefung', pruefung: { typ: 'ping', ziel: 'a', nichtEnthalten: 'b' } } as never;
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).toContain('nichtEnthalten gibt es nur bei');
    // v1675 — Realfall 26.10. 5b7dc0f9: nichtEnthalten steckt im erwarteten Text → nie erfüllbar
    c.schritte[0] = { titel: 'x', art: 'pruefung', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'lvmthin: data2-pve3', nichtEnthalten: 'lvmthin: data2' } } as never;
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).toContain('kann nie bestehen');
    c.schritte[0] = { titel: 'x', art: 'pruefung', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'data2-pve3', nichtEnthalten: 'data2:' } } as never;
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).not.toContain('kann nie bestehen');
  });
});

describe('I4 Realfall: unerfüllbare Prüfung im Plan', () => {
  it('erwartet mit Verneinung wird abgewiesen, Textstück bleibt erlaubt', () => {
    const c = snapshotChange();
    (c.schritte[1] as { pruefung: Record<string, unknown> }).pruefung = { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'Snapshot i3probe ist nicht vorhanden' };
    expect(pruefeChangePlan(c, ctx()).fehler.join(' ')).toContain('nichtEnthalten mit dem Namen verwenden');
    (c.schritte[1] as { pruefung: Record<string, unknown> }).pruefung = { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'i3probe' };
    expect(pruefeChangePlan(c, ctx()).fehler).toEqual([]);
  });
});

// I6 — Geheimnis im selben Change übernehmen und am Ziel schreiben; Kopieren ohne Rückweg zulässig
describe('I6 Migration im Plan', () => {
  const plan = (mitUebernahme: boolean) => ({
    titel: 'Dashy umziehen', begruendung: 'Probe-Migration', typ: 'normal', risiko: 'niedrig', betroffen: ['dockerhost'], ohneSicherungGrund: 'Quelle bleibt unberührt',
    schritte: [
      ...(mitUebernahme ? [{ titel: '.env in den Tresor', art: 'aktion', skill: 'fernzugriff', aktion: 'geheim_uebernehmen', parameter: { name: 'dockerhost', pfad: '/opt/dashy/.env', tresor_name: 'dashy-env' }, rueckweg: { keiner: 'nur Tresor' } }] : []),
      { titel: 'Daten vorkopieren', art: 'aktion', skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'dockerhost', quelle_pfad: '/opt/dashy', ziel: 'web1', ziel_pfad: '/srv/dashy' }, pruefung: { typ: 'datei', zugang: 'web1', pfad: '/srv/dashy' }, rueckweg: { keiner: 'Quelle bleibt unberührt' } },
      { titel: '.env schreiben', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'web1', befehl: 'install -m 600 {{geheimdatei:dashy-env}} /srv/dashy/.env' }, pruefung: { typ: 'datei', zugang: 'web1', pfad: '/srv/dashy/.env' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'web1', befehl: 'rm -f /srv/dashy/.env' } } },
    ],
  });
  it('Tresor-Name aus geheim_uebernehmen gilt für spätere Schritte; ohne die Übernahme fehlt er', () => {
    const k = { ...ctx(), tresorNamen: new Set<string>() };
    const ok = pruefeChangePlan(plan(true), k);
    expect(ok.fehler.filter(x => /Tresor|Rückweg|rueckweg/.test(x))).toEqual([]);
    expect(pruefeChangePlan(plan(false), k).fehler.some(x => x.includes('Tresor-Eintrag „dashy-env“ gibt es nicht'))).toBe(true);
  });
});

describe('v1610 Kopierpfade schon beim Planen prüfen (Realfall dea4b9cd)', () => {
  it('quelle_pfad unter /root und ziel_pfad außerhalb der Zielbereiche werden abgewiesen, /srv geht', () => {
    const plan = (quelle: string, ziel: string) => ({ titel: 'Image übertragen', begruendung: 'Probe', typ: 'normal', risiko: 'niedrig', betroffen: ['dockerhost'], ohneSicherungGrund: 'Quelle bleibt',
      schritte: [{ titel: 'Archiv kopieren', art: 'aktion', skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'dockerhost', quelle_pfad: quelle, ziel: 'web1', ziel_pfad: ziel }, rueckweg: { keiner: 'Quelle bleibt' } }] });
    const f1 = pruefeChangePlan(plan('/root/wp-lk-dev-images', '/srv/wp-lk-dev-images'), ctx()).fehler;
    expect(f1.some(x => x.includes('quelle_pfad /root/wp-lk-dev-images: Systembereich'))).toBe(true);
    expect(pruefeChangePlan(plan('/srv/wp-export', '/etc/x'), ctx()).fehler.some(x => x.includes('ziel_pfad /etc/x'))).toBe(true);
    expect(pruefeChangePlan(plan('/srv/wp-export', '/srv/wp-lk-dev-images'), ctx()).fehler.filter(x => x.includes('_pfad'))).toEqual([]);
  });
});

describe('v1622 Stilllegung: Entfernen per Fernzugriff ohne Rückweg (Realfall Restwirkung b85e56af)', () => {
  const plan = (zweck?: string) => ({ titel: 'Hilfsarchiv entfernen', begruendung: 'Restwirkung eines abgebrochenen Changes', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'reines Hilfsarchiv', ...(zweck ? { zweck } : {}),
    schritte: [
      { titel: 'Vorhanden?', art: 'aktion', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehl: 'ls -la /srv/wp-lk-dev-export' } },
      { titel: 'Entfernen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: 'rm -rf -- /srv/wp-lk-dev-export' }, pruefung: { typ: 'skill', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehl: 'ls /srv' }, nichtEnthalten: 'wp-lk-dev-export' }, rueckweg: { keiner: 'Hilfsarchiv eines abgebrochenen Changes' } },
    ] });
  it('mit zweck stilllegung zulässig, sonst Rückweg nötig', () => {
    expect(pruefeChangePlan(plan('stilllegung'), ctx()).fehler).toEqual([]);
    expect(pruefeChangePlan(plan(), ctx()).fehler.join(' | ')).toContain('ohne Rückweg nur bei');
  });
  it('v1750 — qm/pct destroy, pvesm remove und LVM-Entfernen ebenso; --destroy-unreferenced-disks nie (Realfall pve2/NAS01)', () => {
    const mit = (befehl: string) => { const p = plan('stilllegung'); p.schritte[1] = { ...p.schritte[1]!, parameter: { name: 'dockerhost', befehl } }; return pruefeChangePlan(p, ctx()).fehler; };
    for (const ok of ['qm destroy 105 --purge', 'pct destroy 113 --purge', 'pvesm remove data2', 'pvesm free backupshare:backup/vzdump-qemu-100-2024_12_13-13_27_34.vma.zst', 'pct delsnapshot 111 aaa', 'qm delsnapshot 120 vor-x', 'vgremove data2', 'pvremove /dev/disk/by-id/ata-X']) expect(mit(ok), ok).toEqual([]);
    expect(mit('qm destroy 116 --purge --destroy-unreferenced-disks 1').join(' | ')).toContain('geteilten Speichern');
    expect(mit('wipefs -a /dev/sdd').join(' | ')).toContain('ohne Rückweg nur bei');
  });
});

describe('v1786 PBS-GC und Sicherungslauf nachholen ohne Rückweg (Realfall pbs-pve2 voll, Change bc771a88)', () => {
  const mit = (befehl: string) => pruefeChangePlan({ titel: 'PBS-GC nachholen', begruendung: 'Datastore voll', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'räumt nur Unreferenziertes auf',
    schritte: [
      { titel: 'Lesen', art: 'aktion', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehl: 'df -h' } },
      { titel: 'Start', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', als_root: true, befehl }, pruefung: { typ: 'skill', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehl: 'systemctl status alfred-pbs-gc --no-pager' }, erwartet: 'active (exited)' }, rueckweg: { keiner: 'GC und Sicherung wirken nur additiv' } },
    ] }, ctx()).fehler;
  it('GC-Start und vzdump mit harmlosen Optionen zulässig, auch über systemd-run', () => {
    for (const ok of ['proxmox-backup-manager garbage-collection start backup', 'systemd-run --unit=alfred-pbs-gc -r proxmox-backup-manager garbage-collection start backup',
      'systemd-run --unit=alfred-vzdump-nachholen --remain-after-exit vzdump --all 1 --exclude 100,137 --storage pbs-pve2 --mode snapshot', 'vzdump 101 102 --storage pbs-pve2 --mode snapshot'])
      expect(mit(ok), ok).toEqual([]);
  });
  it('vzdump mit --remove/--script/--stop und andere Befehle brauchen weiter einen Rückweg', () => {
    for (const nein of ['vzdump --all 1 --storage pbs-pve2 --remove 1', 'vzdump --all 1 --script /tmp/x.sh', 'vzdump 101 --stop 1', 'proxmox-backup-manager garbage-collection start backup; rm -rf /x',
      'systemd-run --unit=fremd -r proxmox-backup-manager garbage-collection start backup', 'proxmox-backup-manager datastore remove backup'])
      expect(mit(nein).join(' | '), nein).toContain('ohne Rückweg nur bei');
  });
});

describe('I6 Planprüfung: Go-Templates und selbstprüfende Aktionen', () => {
  it('docker --format mit range/println/end ist kein Platzhalter; kopieren ohne eigene Prüfung zulässig', () => {
    const plan = {
      titel: 'Env exportieren', begruendung: 'Pilot: Umgebung exportieren und Daten kopieren', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'Quelle bleibt',
      schritte: [
        { titel: 'Env exportieren', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: "docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' pgadmin4-pgadmin-1 > /root/x.env" }, pruefung: { typ: 'datei', zugang: 'dockerhost', pfad: '/root/x.env' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: 'rm -f /root/x.env' } } },
        { titel: 'Kopieren', art: 'aktion', skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'dockerhost', quelle_pfad: '/opt/a', ziel: 'web1', ziel_pfad: '/srv/a' }, rueckweg: { keiner: 'Quelle bleibt' } },
      ],
    };
    const r = pruefeChangePlan(plan, ctx());
    expect(r.fehler).toEqual([]);
    const ohne = pruefeChangePlan({ ...plan, schritte: [{ ...plan.schritte[0], pruefung: undefined }] }, ctx());
    expect(ohne.fehler.some(x => x.includes('pruefung fehlt'))).toBe(true); // nur selbstprüfende Aktionen sind ausgenommen
    expect(pruefeChangePlan({ ...plan, schritte: [{ ...plan.schritte[0], parameter: { name: 'dockerhost', befehl: 'echo {{host_id}}' } }] }, ctx()).fehler.some(x => x.includes('Platzhalter'))).toBe(true);
  });
  it('v1994 Realfall A2 5ff1aef9: {{(index …)}} und {{- …}} sind Go-Templates; die Meldung nennt den Platzhalter und die Zeile', () => {
    const mitBefehl = (befehl: string) => pruefeChangePlan({
      titel: 'JWT', begruendung: 'Probe', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'nur lesen',
      schritte: [{ titel: 'Lesen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl }, pruefung: { typ: 'datei', zugang: 'dockerhost', pfad: '/root/x' }, rueckweg: { keiner: 'nur lesen' } }],
    }, ctx()).fehler;
    expect(mitBefehl(`set -eu\ntest "$(docker inspect --format '{{(index .NetworkSettings.Networks "rtc_default").IPAddress}}' jwt)" = 172.21.0.2\ndocker inspect --format '{{- .Name -}}' jwt`)
      .filter(x => x.includes('Platzhalter'))).toEqual([]);
    const f = mitBefehl('set -eu\numask 077\ndocker stop <Containername>').find(x => x.includes('Platzhalter'));
    expect(f).toContain('„<Containername>“');
    expect(f).toContain('Zeile 3');
  });
});

describe('v1636 Datenbank-Inventar als Vorher/Nachher-Nachweis', () => {
  it('datenbank_inventar ist lesend und als Prüfung mit Verweis auf den Vorher-Fingerabdruck zulässig', () => {
    SKILLS.fernzugriff = skill('fernzugriff', ['lesen', 'ausfuehren', 'kopieren', 'geheim_uebernehmen', 'pruefen', 'datenbank_inventar'], { name: { type: 'string' }, befehl: { type: 'string' }, container: { type: 'string' }, art: { type: 'string' } });
    expect(aktionsArt('fernzugriff', 'datenbank_inventar')).toBe('lesen');
    const p = pruefeChangePlan({ titel: 'Inventar-Probe', begruendung: 'Datenbestand vor und nach dem Umzug nachweisen', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Vorher', art: 'aktion', skill: 'fernzugriff', aktion: 'datenbank_inventar', parameter: { name: 'dockerhost', container: 'postgreDEV', art: 'postgres' } },
        { titel: 'Nachher gleich', art: 'pruefung', pruefung: { typ: 'skill', skill: 'fernzugriff', aktion: 'datenbank_inventar', parameter: { name: 'docker-dev-01', container: 'postgreDEV', art: 'postgres' }, erwartet: '{{schritt1.fingerabdruck}}' } },
      ] }, ctx());
    expect(p.fehler).toEqual([]);
  });
});

describe('v1664 nach einem Dienst-Stopp nur mit Rückweg (Realfall cb3fd65c)', () => {
  const plan = (nachStopp: 'anhalten' | 'rueckweg') => ({
    titel: 'Backend reparieren', begruendung: 'Probe', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 15, betroffen: ['test-vm'],
    schritte: [
      { titel: 'Sichern', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'vor' }, pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'list_vms', erwartet: 'vor' } },
      { titel: 'Backend stoppen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', beiFehler: 'rueckweg', parameter: { name: 'test-vm', befehl: 'docker stop -t 60 backend' }, pruefung: { typ: 'ping', ziel: '192.168.1.240' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: 'docker start backend' } } },
      { titel: 'Reparieren', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', beiFehler: nachStopp, parameter: { name: 'test-vm', befehl: 'touch /srv/x' }, pruefung: { typ: 'ping', ziel: '192.168.1.240' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: 'rm -f /srv/x' } } },
      { titel: 'Backend starten', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', beiFehler: 'rueckweg', parameter: { name: 'test-vm', befehl: 'docker start backend' }, pruefung: { typ: 'ping', ziel: '192.168.1.240' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: 'docker stop backend' } } },
      { titel: 'Abschluss', art: 'pruefung', beiFehler: 'anhalten', pruefung: { typ: 'ping', ziel: '192.168.1.240' } },
    ],
  });
  it('„anhalten“ nach dem Stopp wird abgewiesen, nach dem Wiederstart wieder erlaubt', () => {
    const schlecht = pruefeChangePlan(plan('anhalten'), ctx());
    expect(schlecht.fehler.join('\n')).toContain('Schritt 3: nach dem Dienst-Stopp in Schritt 2 muss beiFehler „rueckweg“ sein');
    const gut = pruefeChangePlan(plan('rueckweg'), ctx());
    expect(gut.fehler.filter(x => x.includes('Dienst-Stopp'))).toEqual([]); // Schritt 5 (nach dem Start) darf anhalten
  });
});

// v1673 — Realfall 25.10. pgsql-p01: Prüfbefehle wie zur Laufzeit (Leseliste, Metadaten oder Lese-Käfig), verändernde bleiben abgewiesen
describe('v1673 Prüfbefehle im Lese-Käfig', () => {
  it('lesende Befehle außerhalb der Leseliste sind zulässig, verändernde, mehrzeilige und Geheimnisse nicht', async () => {
    const { pruefbefehlFehler } = await import('./change-schritte.js');
    for (const ok of ['ls -l /etc/postgresql/17/main/pg_hba.conf.vor-peer-20261025', 'head -n 1 /etc/postgresql/17/main/pg_hba.conf',
      "ps -eo pid,args | grep 'postgres: 17/main: synapse'", 'cmp /etc/postgresql/17/main/pg_hba.conf /etc/postgresql/17/main/pg_hba.conf.vor-peer',
      "grep -c '^local' /etc/postgresql/17/main/pg_hba.conf", 'systemctl is-active postgresql@17-main', 'zpool status', 'ls -la /opt/app/.env']) {
      expect(pruefbefehlFehler(ok), ok).toBeUndefined();
    }
    for (const nein of ['rm -rf /tmp/x', 'mkfs.ext4 /dev/sda', 'cat /opt/app/.env', 'echo x > /etc/y', 'systemctl restart postgresql', 'docker restart synapse',
      "sed -i 's/a/b/' /etc/x", 'ls /tmp\ncat /etc/shadow', 'cat /etc/x | tee /etc/y', 'sudo -n rm /x']) {
      expect(pruefbefehlFehler(nein), nein).toBeDefined();
    }
  });
});

// v1676 — Realfall 26.10. Matrix E: image_holen mit @{{schrittN.digest}} und gitlab.registry als Prüfung
describe('v1676 Verweise im Teil eines Werts, GitLab lesend', () => {
  it('image_holen mit …@{{schritt1.digest}} besteht die Eingabeprüfung; gitlab ist lesend', async () => {
    const { FernzugriffSkill } = await import('../fernzugriff/fernzugriff-skill.js');
    const fz = Object.create(FernzugriffSkill.prototype) as { pruefeEingabe: (i: Record<string, unknown>) => string | undefined; metadata: unknown };
    const echt = skill('fernzugriff', ['image_hochladen', 'image_holen'], { name: { type: 'string' }, image: { type: 'string' }, registry_ziel: { type: 'string' } }, i => fz.pruefeEingabe(i));
    const c = {
      titel: 'Image übertragen', begruendung: 'Originalimage in die eigene Registry und am Ziel holen', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Hochladen', art: 'aktion', skill: 'fernzugriff', aktion: 'image_hochladen', parameter: { name: 'dockerhost-a', image: 'sha256:' + 'a'.repeat(64), registry_ziel: 'registry.lokalkraft.at/madh/alfred-ai/matrix-sydent:migration-20261026' }, pruefung: { typ: 'skill', skill: 'gitlab', aktion: 'registry', erwartet: '{{schritt1.digest}}' }, rueckweg: { keiner: 'nur Kopie' } },
        { titel: 'Holen', art: 'aktion', skill: 'fernzugriff', aktion: 'image_holen', parameter: { name: 'docker-com-01', image: 'registry.lokalkraft.at/madh/alfred-ai/matrix-sydent@{{schritt1.digest}}' }, rueckweg: { keiner: 'nur Image' } },
      ],
    };
    const k = { ...ctx(), skill: (n: string) => (n === 'fernzugriff' ? echt : n === 'gitlab' ? skill('gitlab', ['projekte', 'registry']) : SKILLS[n]) as never };
    const fehler = pruefeChangePlan(c, k).fehler.join('\n');
    expect(fehler).not.toContain('image_holen braucht');
    expect(fehler).not.toContain('gitlab.registry ist nicht lesend');
    expect(aktionsArt('gitlab', 'registry')).toBe('lesen');
  });
});

// v1677 — Realfall 26.10. Matrix I: Rückweg fernzugriff.kopieren (ohne Befehl) galt als Nie-Liste
describe('v1677 Rückweg kopieren', () => {
  it('kopieren als Rückweg ist erlaubt, ein Nie-Befehl im Rückweg weiter nicht', () => {
    const c = {
      titel: 'Daten kopieren', begruendung: 'Kaltkopie mit Rückkopie als Rückweg', typ: 'normal', risiko: 'mittel', ausfallMinuten: 30, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Snapshot', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'vor' }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'vor' } } },
        { titel: 'Kopie', art: 'aktion', skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'a', quelle_pfad: '/x', ziel: 'b', ziel_pfad: '/y' }, rueckweg: { skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'b', quelle_pfad: '/y', ziel: 'a', ziel_pfad: '/srv/zurueck' } } },
      ],
    };
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).not.toContain('Nie-Liste');
    (c.schritte[1] as { rueckweg: unknown }).rueckweg = { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'a', befehl: 'mkfs.ext4 /dev/sdb' } };
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).toContain('Nie-Liste');
  });
});

// Realfall 28.11. (22b399c8 Schritt 6): timedatectl im Käfig → „Failed to connect to bus“, Rückweg nahm die funktionierende Lösung zurück
// v2062 — Realfall 30.12. (7f489a94): Prüfungen im Lese-Käfig sehen nur ein eigenes, leeres /tmp und /var/tmp
describe('privates /tmp im Lese-Käfig', () => {
  it('lehnt Prüfungen ab, die dort nie etwas finden oder immer grün sind', async () => {
    const { pruefbefehlFehler, kaefigGrenze } = await import('./change-schritte.js');
    for (const nein of ['cat /var/tmp/alpbyte-redaktion-wan-baseline.ok', 'test ! -e /var/tmp/alfred-gl250-restore-20261230 && echo OK', 'test -f /tmp/a && echo OK',
      'grep -Fx OK "/tmp/a"', "stat -c %a '/var/tmp/a'", 'cat /var/"tmp"/a', 'T=/var/tmp; cat "$T/a"', 'cat //tmp/a', 'ls /tmp | wc -l',
      `python3 -c 'print(open("/tmp/a").read())'`, 'cat /etc/hostname /var/tmp/a', `python3 -c 'print(open(f"/tmp/{1}").read())'`]) {
      expect(pruefbefehlFehler(nein), nein).toMatch(/\/run\//);
      expect(kaefigGrenze(nein), nein).toMatch(/Lese-Käfig/);
    }
  });
  it('lässt echte Pfade, Suchtexte und Platzabfragen durch', async () => {
    const { pruefbefehlFehler } = await import('./change-schritte.js');
    for (const ok of ['cat /run/alpbyte-redaktion-wan-baseline.ok', 'cat /srv/tmp/a.ok', 'cat /srv/app/tmp/a.ok', 'cat "$D"/tmp/a.ok', 'cat /etc/tmpfiles.d/x.conf', 'cat /tmpdaten/a',
      "grep -F '/tmp' /etc/fstab", 'df -h /tmp', 'ls -l /tmp', 'test ! -e /var/tmp/a', 'test -f /tmp/a && test ! -e /tmp/b'])
      expect(pruefbefehlFehler(ok), ok).toBeUndefined();
  });
});

describe('D-Bus-Werkzeuge als Prüfbefehl', () => {
  it('timedatectl/hostnamectl/resolvectl werden beim Planen abgewiesen, die Datei-Lesung nicht', async () => {
    const { pruefbefehlFehler } = await import('./change-schritte.js');
    expect(pruefbefehlFehler('timedatectl show -p NTPSynchronized --value | grep -x yes')).toMatch(/D-Bus/);
    expect(pruefbefehlFehler('hostnamectl --static | grep -x web01')).toMatch(/D-Bus/);
    expect(pruefbefehlFehler('resolvectl status | grep -c DNS')).toMatch(/D-Bus/);
    expect(pruefbefehlFehler('ls /run/systemd/timesync/synchronized')).toBeUndefined();
  });
});

// v1678 — Review 26.10. Matrix: Netzproben im Käfig, Rückweg auf den Originalpfad
describe('v1678 Käfig-Netzproben und Rückweg aufs Original', () => {
  it('Netzprobe per python/curl/systemctl is-enabled abgewiesen, Leseliste erlaubt', async () => {
    const { pruefbefehlFehler } = await import('./change-schritte.js');
    expect(pruefbefehlFehler(`python3 -c 'import socket; socket.create_connection(("192.168.1.211",3000),5)'`)).toMatch(/ohne Netz/);
    expect(pruefbefehlFehler('systemctl is-enabled certbot.timer')).toMatch(/D-Bus/);
    expect(pruefbefehlFehler('curl -s https://chat.3033.at/_matrix/client/versions')).toMatch(/ohne Netz/);
    expect(pruefbefehlFehler('nc -z -w 5 192.168.1.211 3000')).toBeUndefined();
    expect(pruefbefehlFehler('systemctl is-active certbot.timer')).toBeUndefined();
    expect(pruefbefehlFehler('head -n 1 /etc/hosts')).toBeUndefined();
  });
  it('Rückweg kopieren mit loeschen auf den Originalpfad wird abgewiesen, Staging erlaubt', () => {
    const mk = (rueckZiel: string, loeschen: boolean) => ({
      titel: 'Kaltkopie', begruendung: 'Kaltkopie der Daten mit Rückweg', typ: 'normal', risiko: 'mittel', ausfallMinuten: 30, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Snapshot', art: 'aktion', skill: 'proxmox', aktion: 'create_snapshot', parameter: { vmid: 9001, name: 'vor' }, rueckweg: { skill: 'proxmox', aktion: 'delete_snapshot', parameter: { vmid: 9001, name: 'vor' } } },
        { titel: 'Kopie', art: 'aktion', skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'dockerhost', quelle_pfad: '/home/synapse/data', ziel: 'neu', ziel_pfad: '/srv/matrix/synapse', loeschen: true }, rueckweg: { skill: 'fernzugriff', aktion: 'kopieren', parameter: { quelle: 'neu', quelle_pfad: '/srv/matrix/synapse', ziel: 'dockerhost', ziel_pfad: rueckZiel, loeschen } } },
      ],
    });
    expect(pruefeChangePlan(mk('/home/synapse/data/', true), ctx()).fehler.join('\n')).toContain('Originalpfad');
    expect(pruefeChangePlan(mk('/srv/matrix-return/synapse', true), ctx()).fehler.join('\n')).not.toContain('Originalpfad');
    expect(pruefeChangePlan(mk('/home/synapse/data', false), ctx()).fehler.join('\n')).not.toContain('Originalpfad');
  });
});

// v1679 — Prüfbefehl mit Verweis wird nach dem Ersetzen eingeordnet (Realfall 26.10. Matrix E4)
describe('v1679 Verweise im Prüfbefehl', () => {
  it('docker image inspect …@{{schrittN.digest}} gilt als Leseliste', async () => {
    const { pruefbefehlFehler, ersetzeVerweise } = await import('./change-schritte.js');
    const b = "docker image inspect --format '{{json .RepoDigests}}' registry.lokalkraft.at/madh/alfred-ai/matrix-sydent@{{schritt3.digest}}";
    expect(pruefbefehlFehler(ersetzeVerweise(b))).toBeUndefined();
    expect(pruefbefehlFehler(ersetzeVerweise("docker network inspect --format '{{json .IPAM.Config}}' bridge"))).toMatch(/ohne Netz/);
  });
});

// v1680 — gezielte Schritt-Änderungen (Realfall 26.10. Matrix H/I)
describe('v1680 planMitSchrittAenderungen', () => {
  it('ersetzt einzelne Schritte, fügt ein und zieht Verweise nach', async () => {
    const { planMitSchrittAenderungen } = await import('./change-planung.js');
    const plan = { titel: 'x', schritte: [
      { nr: 1, titel: 'a', parameter: { v: 1 } },
      { nr: 2, titel: 'b', parameter: { image: 'r@{{schritt1.digest}}' } },
      { nr: 3, titel: 'c', parameter: { ref: '{{schritt2.id}} {{ schritt1.x }}' } },
    ] };
    const r = planMitSchrittAenderungen(plan, [{ nr: 1, schritt: { titel: 'A', parameter: { v: 2 } } }], [{ nach: 1, schritt: { titel: 'neu' } }]);
    expect('plan' in r).toBe(true);
    const s = (r as { plan: { schritte: Array<Record<string, unknown>> } }).plan.schritte;
    expect(s.map(x => x.titel)).toEqual(['A', 'neu', 'b', 'c']);
    expect(s.map(x => x.nr)).toEqual([1, 2, 3, 4]);
    expect((s[2]!.parameter as Record<string, string>).image).toBe('r@{{schritt1.digest}}');
    expect((s[3]!.parameter as Record<string, string>).ref).toBe('{{schritt3.id}} {{ schritt1.x }}');
    expect('fehler' in planMitSchrittAenderungen(plan, [{ nr: 9, schritt: {} }])).toBe(true);
    expect(plan.schritte[0]!.titel).toBe('a'); // Original unverändert
  });
  it('v1691 text_ersetzen: exakt, nur in den genannten Schritten, jeder muss den Text enthalten', async () => {
    const { planMitSchrittAenderungen } = await import('./change-planung.js');
    const befehl = (n: number) => `python3 -c 'print(dict(vm=${n},restore_sekunden=t["endtime"]-t["starttime"]))'`;
    const plan = { titel: 'x', schritte: [1, 2, 3].map(nr => ({ nr, titel: `s${nr}`, parameter: { befehl: befehl(nr) } })) };
    const r = planMitSchrittAenderungen(plan, undefined, undefined, [{ suchen: 'restore_sekunden=t["endtime"]-t["starttime"]', durch: 'restore_start=t["starttime"]', schritte: [1, 3] }]);
    const s = (r as { plan: { schritte: Array<{ parameter: { befehl: string } }> } }).plan.schritte;
    expect(s[0]!.parameter.befehl).toBe(`python3 -c 'print(dict(vm=1,restore_start=t["starttime"]))'`);
    expect(s[1]!.parameter.befehl).toBe(befehl(2));
    expect(s[2]!.parameter.befehl).toBe(`python3 -c 'print(dict(vm=3,restore_start=t["starttime"]))'`);
    const f = planMitSchrittAenderungen(plan, undefined, undefined, [{ suchen: 'gibtsnicht', durch: 'x', schritte: [2] }]);
    expect(f).toEqual({ fehler: ['text_ersetzen: „gibtsnicht“ kommt in Schritt 2 nicht vor'] });
    expect('fehler' in planMitSchrittAenderungen(plan, undefined, undefined, [{ suchen: 'vm=', durch: 'x' }])).toBe(true);
  });
});

// v1684 — Realfall 26.10. (Matrix J1): Prüfung/Schritt auf nicht vorhandenen Fernzugang
describe('v1684 Fernzugänge im Plan', () => {
  it('unbekannter Zugang wird abgewiesen, vorhandene und im Plan angelegte gelten', () => {
    const k = { ...ctx(), zugaenge: new Set(['dockerhost', 'pve3']) };
    const c = snapshotChange();
    c.schritte[3] = { titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'udm', befehl: 'zpool status' } } as never;
    expect(pruefeChangePlan(c, k).fehler.join('\n')).toContain('Fernzugang „udm“ gibt es nicht');
    c.schritte[3] = { titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'pve3', befehl: 'zpool status' } } as never;
    expect(pruefeChangePlan(c, k).fehler.join('\n')).not.toContain('gibt es nicht');
    // VM im selben Plan angelegt (Name als Parameter eines Nicht-Fernzugriff-Schritts) → Zugang gilt als vorhanden
    c.schritte[0] = { titel: 'VM', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid: 9001, name: 'neue-vm' } } as never;
    c.schritte[3] = { titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'neue-vm', befehl: 'zpool status' } } as never;
    expect(pruefeChangePlan(c, k).fehler.join('\n')).not.toContain('gibt es nicht');
    // ohne Zugangsliste keine Prüfung
    c.schritte[3] = { titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'udm', befehl: 'zpool status' } } as never;
    expect(pruefeChangePlan(c, ctx()).fehler.join('\n')).not.toContain('gibt es nicht');
  });
});

// v1685 — Realfall 26.10. (Matrix J wartet bei Owner-Schritt 19, die nötige Korrektur J1 wartete auf J): Korrektur auch bei wartet_owner
describe('v1685 Korrektur ab Haltepunkt bei wartendem Owner-Schritt', () => {
  it('ein auf den Owner wartender Change mit Wirkung ist ab dem Haltepunkt korrigierbar', async () => {
    const it3 = speicher();
    let korrekturAb: number | undefined;
    const orig = it3.setzeSchritte;
    it3.setzeSchritte = async (o: string, id: string, d: ChangeSchrittDaten, x?: { haltOhneWirkung?: boolean; korrekturAb?: number }) => { korrekturAb = x?.korrekturAb; return orig(o, id, d); };
    const pl = new ChangePlanung({ itsm: it3 as never, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const ok = await pl.planen('o', [snapshotChange()]);
    if (!ok.ok) throw new Error('planen');
    const c = it3.db.get(ok.changes[0]!.id)!;
    Object.assign(c, { status: 'in_progress', lauf: { phase: 'wartet_owner', schritt: 4, ergebnisse: [{ nr: 3, ok: true, aktionOk: true }] } }); // Schritt 3 (löschen) hat gewirkt
    const r = await pl.aendern('o', c.id, snapshotChange());
    expect(r.ok).toBe(true);
    expect(korrekturAb).toBe(4);
  });
});

describe('v1716 — Vergleich mit < und > ist kein Platzhalter', () => {
  it('„frei <20GiB oder … Backupdauer>“ geht durch, <host-id> bleibt Platzhalter', () => {
    const plan = {
      titel: 'Text', begruendung: 'Test', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'nur Meldung',
      schritte: [{ titel: 'Echo', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: 'echo "Melde wenn pgdata frei <20GiB oder Collector stale/Backupdauer>8h"' }, pruefung: { typ: 'befehl', zugang: 'dockerhost', befehl: 'uptime' }, rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl: 'true' } } }],
    };
    expect(pruefeChangePlan(plan, ctx()).fehler.filter(x => x.includes('Platzhalter'))).toEqual([]);
    const mit = { ...plan, schritte: [{ ...plan.schritte[0], parameter: { name: 'dockerhost', befehl: 'ping <host-id>' } }] };
    expect(pruefeChangePlan(mit, ctx()).fehler.some(x => x.includes('Platzhalter'))).toBe(true);
  });
});

describe('v1717 — Warte-Prüfung mit Textausgabe braucht erwartet', () => {
  const basis = (pruefung: Record<string, unknown>) => ({
    titel: 'Warten', begruendung: 'Test', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'nur warten',
    schritte: [{ titel: 'Bis Ziel warten', art: 'warten', pruefung, zeitlimitS: 3600 }],
  });
  const befehl = `python3 -c 'import time; print("ZEIT_ERREICHT" if time.time()>=1 else "WARTEN")'`;
  it('ohne erwartet abgewiesen, mit erwartet oder reinem Exit-Code-Befehl zulässig', () => {
    expect(pruefeChangePlan(basis({ typ: 'befehl', zugang: 'dockerhost', befehl }), ctx()).fehler.some(x => x.includes('kein erwartet'))).toBe(true);
    expect(pruefeChangePlan(basis({ typ: 'befehl', zugang: 'dockerhost', befehl, erwartet: 'ZEIT_ERREICHT' }), ctx()).fehler.some(x => x.includes('kein erwartet'))).toBe(false);
    expect(pruefeChangePlan(basis({ typ: 'befehl', zugang: 'dockerhost', befehl: 'test -f /srv/x/ok' }), ctx()).fehler.some(x => x.includes('kein erwartet'))).toBe(false);
  });
});

// Ruling R44 — Prüfung der Windows-Lizenz nach windows_aktivieren
describe('R44 — erwartet bei proxmox.windows_lizenz', () => {
  const plan = (erwartet: string) => ({ titel: 'Windows aktivieren', begruendung: 'Realfall sqladmw11', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['sqladmw11'],
    schritte: [{ titel: 'Lizenz prüfen', art: 'pruefung', pruefung: { typ: 'skill', skill: 'proxmox', aktion: 'windows_lizenz', parameter: { vmid: 119 }, erwartet } }] });
  const fehler = (e: string) => pruefeChangePlan(plan(e), ctx()).fehler.filter(x => x.includes('nicht vor'));
  it('„WINDOWS_LIZENZIERT“ und „gültig bis“ sind Stücke des Wortlauts, „aktiviert“ und „Licensed“ nicht', () => {
    for (const ok of ['WINDOWS_LIZENZIERT', 'gültig bis', '(Testversion)', 'unbefristet']) expect(fehler(ok), ok).toEqual([]);
    for (const nein of ['aktiviert', 'Licensed', 'Lizenzstatus: Lizenziert']) expect(fehler(nein), nein).not.toEqual([]);
  });
});

// Ruling R45 — Realfall 21.11.: „deaktiviert“ (2d2c5d5b/ab56d72f Schritt 15) und „1. ALLOW …“ (3af9930c Schritt 4) kamen nie vor
describe('R45 — erwartet bei unifi.list_firewall_policies', () => {
  const plan = (erwartet: string, parameter: Record<string, unknown>) => ({ titel: 'Webfenster schließen', begruendung: 'Realfall 2d2c5d5b', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['udm'],
    schritte: [{ titel: 'Prüfen', art: 'pruefung', pruefung: { typ: 'skill', skill: 'unifi', aktion: 'list_firewall_policies', parameter, erwartet } }] });
  const nachName = (e: string) => pruefeChangePlan(plan(e, { policy_name: 'I8e-L6C-sqladmw11-TEMP-SSMS-Web' }), ctx()).fehler.filter(x => x.includes('nicht vor'));
  const nachZonen = (e: string) => pruefeChangePlan(plan(e, { source_zone: 'Internal', destination_zone: 'SQL-Server' }), ctx()).fehler.filter(x => x.includes('nicht vor') || x.includes('Positionsnummer'));
  it('weist die Realfälle ab: Zustandswörter und Positionsnummer vor der Policy', () => {
    expect(nachName('deaktiviert').join(' ')).toContain('kommt in der Antwort von unifi.list_firewall_policies nicht vor');
    for (const nein of ['aktiviert', 'Policy ausgeschaltet', 'enabled', 'disabled'])
      expect(nachName(nein), nein).not.toEqual([]);
    expect(nachZonen('1. ALLOW „I8e-L6E-OwnerPC-RDP-Adminclients"').join(' ')).toContain('Positionsnummer');
  });
  it('lässt die tatsächlich ausgegebenen Formen und alle bisherigen Prüfwerte aus der DB durch (Namen mit Leerzeichen, Zonenpaare, Ports)', () => {
    for (const ok of ['(aus) ALLOW', '(aus) BLOCK „', 'I8e-L6C-sqladmw11-TEMP-SSMS-Web', 'eigene Policies mit „'])
      expect(nachName(ok), ok).toEqual([]);
    for (const ok of ['ALLOW „I8e-L6E-OwnerPC-RDP-Adminclients"', '(aus) ALLOW „I8e-L6E-OwnerPC-RDP-Adminclients"', 'in Auswertungsreihenfolge (erste passende gewinnt)', '— Systemregeln —',
      'Internal → AD-Identity', 'matrix827 Block Gateway Rest', 'BLOCK „PKILAB BLOCK Internet', 'pgAdmin zu VLAN998 Postgres (Internal)', '445', 'ALLOW', 'BLOCK', 'I8e-sqllnx01-', 'af96675b-74ad-4f0e-b337-5acc9771f818'])
      expect(nachZonen(ok), ok).toEqual([]);
  });
});

// v1753 — Realfall 02.11. (8f5375b0): Prüfbefehle, die im Lese-Käfig nie bestehen können, schon beim Planen abweisen
describe('v1767 — erwartet bei Status-Abfragen mit festem Wortlaut', () => {
  it('weist „SSH“ ab (Realfall 6f7b0b99 Schritt 3), lässt Wortlaut-Stücke, Namen, IPs und Platzhalter durch', async () => {
    const { FESTE_AUSGABEN } = await import('./change-schritte.js');
    expect(Object.keys(FESTE_AUSGABEN)).toEqual(['portainer.list_stacks', 'portainer.image_setzen', 'portainer.stack_zuruecksetzen', 'proxmox.agent_status', 'fernzugriff.pruefen', 'linux_sql.status', 'linux_sql.sicherungen', 'linux_sql.hadr_fortsetzen', 'linux_sql.aktualisieren',
      'linux_ha.kernel_status', 'linux_ha.ag_datenstand', 'linux_ha.watchdog_modul', 'linux_ha.cluster_dienste', 'linux_ha.os_aktualisieren', 'linux_ha.knoten_neustart', 'linux_ha.status',
      'windows_ad.sql_anmeldung_pruefen', 'windows_ad.spn_lesen', 'tls_zertifikate.status', 'proxmox.windows_lizenz', 'windows_pki.fremd_csr_ausstellen']);
    const plan = (pruefung: Record<string, unknown>) => ({ titel: 'Probe prüfen', begruendung: 'Realfall 6f7b0b99', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['probe-win25b'],
      schritte: [{ titel: 'Prüfen', art: 'pruefung', pruefung }] });
    const fz = (erwartet?: string) => pruefeChangePlan(plan({ typ: 'skill', skill: 'fernzugriff', aktion: 'pruefen', parameter: { name: 'probe-win25b' }, ...(erwartet ? { erwartet } : {}) }), ctx());
    const ag = (erwartet: string) => pruefeChangePlan(plan({ typ: 'skill', skill: 'proxmox', aktion: 'agent_status', parameter: { node: 'pve', vmid: 9102 }, erwartet }), ctx());
    expect(fz('SSH').fehler.join(' ')).toContain('kommt in der Antwort von fernzugriff.pruefen nicht vor');
    for (const ok of ['Verbindung ok', 'Lese-Käfig: aktiv', 'Lesen ok', 'eingeschränkt', 'Windows/PowerShell', 'probe-win25b', '192.168.1.223', '{{schritt1.ip}}'])
      expect(fz(ok).fehler.filter(x => x.includes('nicht vor')), ok).toEqual([]);
    expect(fz().fehler.filter(x => x.includes('nicht vor'))).toEqual([]);
    expect(ag('antwortet').fehler.filter(x => x.includes('nicht vor'))).toEqual([]);
    expect(ag('probe-win25b').fehler.filter(x => x.includes('nicht vor'))).toEqual([]);
    expect(ag('Agent bereit').fehler.join(' ')).toContain('kommt in der Antwort von proxmox.agent_status nicht vor');
  });
});

// Fix-Welle (Final-Review I8e Etappe 3): fester Wortlaut für die Kerberos-/TLS-Abnahme, SPN-Lesen und die Linux-TLS-Ausstellung
describe('Fix-Welle I8e Etappe 3 — FESTE_AUSGABEN windows_ad/windows_pki', () => {
  const plan = (pruefung: Record<string, unknown>) => ({ titel: 'Abnahme', begruendung: 'Test', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['sqllnx01'],
    schritte: [{ titel: 'Prüfen', art: 'pruefung', pruefung }] });
  const nichtVor = (skill: string, aktion: string, parameter: Record<string, unknown>, erwartet: string) =>
    pruefeChangePlan(plan({ typ: 'skill', skill, aktion, parameter, erwartet }), ctx()).fehler.filter(x => x.includes('nicht vor'));
  it('sql_anmeldung_pruefen: Marke SQL_KERBEROS_OK und Wortlaut-Stücke ja, Freitext nein', () => {
    const p = { zugang: 'sql01', server: 'sqllnx01.ad.3033.at', konto_tresor: 'ad-svc-sqllnx-test' };
    for (const ok of ['SQL_KERBEROS_OK', 'auth_scheme KERBEROS', 'encrypt_option TRUE', 'auth_scheme KERBEROS, encrypt_option TRUE', 'sqllnx01.ad.3033.at', '{{schritt1.x}}'])
      expect(nichtVor('windows_ad', 'sql_anmeldung_pruefen', p, ok), ok).toEqual([]);
    for (const frei of ['Kerberos ok', 'Anmeldung erfolgreich', 'verschlüsselt'])
      expect(nichtVor('windows_ad', 'sql_anmeldung_pruefen', p, frei).join(' '), frei).toContain('kommt in der Antwort von windows_ad.sql_anmeldung_pruefen nicht vor');
  });
  it('spn_lesen: SPN_EINDEUTIG und „genau einmal“ ja, Freitext nein', () => {
    const p = { zugang: 'dc01', spns: ['MSSQLSvc/sqllnx01.ad.3033.at:1433'] };
    for (const ok of ['SPN_EINDEUTIG', 'genau einmal', 'MSSQLSvc/sqllnx01.ad.3033.at:1433'])
      expect(nichtVor('windows_ad', 'spn_lesen', p, ok), ok).toEqual([]);
    for (const frei of ['SPN vorhanden', 'eindeutig gesetzt'])
      expect(nichtVor('windows_ad', 'spn_lesen', p, frei).join(' '), frei).toContain('kommt in der Antwort von windows_ad.spn_lesen nicht vor');
  });
  it('fremd_csr_ausstellen: SQL_TLS_LINUX_ISSUED und Wortlaut-Stücke ja, Freitext nein', () => {
    const p = { zugang: 'pkiiss01', cn: 'sqllnx01.ad.3033.at', sans: ['sqllnx01'], csr_base64: '{{schritt2.csrBase64}}', csr_sha256: '{{schritt2.csrSha256}}' };
    for (const ok of ['SQL_TLS_LINUX_ISSUED', '✅ SQL_TLS_LINUX_ISSUED', 'als DER-Base64 in data.zertBase64', 'Kette', 'sqllnx01.ad.3033.at'])
      expect(nichtVor('windows_pki', 'fremd_csr_ausstellen', p, ok), ok).toEqual([]);
    for (const frei of ['Zertifikat ausgestellt', 'ISSUED ok'])
      expect(nichtVor('windows_pki', 'fremd_csr_ausstellen', p, frei).join(' '), frei).toContain('kommt in der Antwort von windows_pki.fremd_csr_ausstellen nicht vor');
  });
  it('Wortlaut passt zu den Anzeigen der Skills', async () => {
    const { FESTE_AUSGABEN } = await import('./change-schritte.js');
    const { sqlAnmeldungAuswerten, spnLesenText } = await import('./windows-ad-linux.js');
    const muster = (k: string, i = 0) => new RegExp(`^${FESTE_AUSGABEN[k]!.split(' | ')[i]!.split(/\{[a-z]+\}/).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+?')}`);
    expect(sqlAnmeldungAuswerten({ sqlcmd: 'C:\\sqlcmd.exe', exit: 0, ausgabe: 'KERBEROS|TRUE|sqllnx01' }, 'sqllnx01.ad.3033.at').text).toMatch(muster('windows_ad.sql_anmeldung_pruefen'));
    expect(spnLesenText({ spns: [{ spn: 'MSSQLSvc/sqllnx01.ad.3033.at:1433', traeger: ['CN=gmsa-sqllnx,CN=Managed Service Accounts,DC=ad,DC=3033,DC=at'] }] } as never, 'gmsa-sqllnx').text).toMatch(muster('windows_ad.spn_lesen'));
  });
});

describe('v1772 — endtime aus dem Proxmox-Task-Status', () => {
  it('weist den Bericht aus Change 6f8f54d1 Schritt 8 ab, lässt die Aufgabenliste und status ohne endtime durch', async () => {
    const { taskStatusEndtimeFehler } = await import('./change-schritte.js');
    const real = 'python3 -c \'import json,subprocess\nget=lambda p,*a:json.loads(subprocess.check_output(["pvesh","get",p,"--output-format","json",*a],text=True))\nt=get("/nodes/pve3/tasks/{{schritt3.upid}}/status"); assert t["status"]=="stopped" and t["exitstatus"]=="OK"; assert t.get("endtime") and t.get("starttime")\'';
    const schritt = (befehl: string) => ({ titel: 'Bericht', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'dockerhost', befehl } });
    expect(taskStatusEndtimeFehler(schritt(real))).toContain('/nodes/<node>/tasks');
    expect(taskStatusEndtimeFehler(schritt('pvesh get /nodes/pve3/tasks/{{schritt3.upid}}/status --output-format json'))).toBeUndefined();
    expect(taskStatusEndtimeFehler(schritt('pvesh get /nodes/pve3/tasks --typefilter qmrestore --output-format json | python3 -c "import json,sys; print([t[\'endtime\'] for t in json.load(sys.stdin)])"'))).toBeUndefined();
    const plan = { titel: 'Restoretest', begruendung: 'Realfall 6f8f54d1', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], schritte: [schritt(real)] };
    expect(pruefeChangePlan(plan, ctx()).fehler.join(' | ')).toContain('Schritt 1: liest endtime aus /nodes/<node>/tasks/<upid>/status');
  });
});

describe('v2001 grep-Suchtexte sind Daten (Realfall 03.12. 23:00 LiveKit b0e66881, Zertifikats-Hook)', () => {
  it('ohneSuchmuster: alle Schreibweisen des Musters, Dateien und andere Segmente bleiben', async () => {
    const { ohneSuchmuster } = await import('./change-schritte.js');
    const H = '/etc/letsencrypt/renewal-hooks/deploy/livekit.sh';
    for (const [ein, aus] of [
      [`grep -c "docker restart matrix-element-call-livekit" ${H}`, `grep -c MUSTER ${H}`],
      [`grep -c 'docker restart x' ${H}`, `grep -c MUSTER ${H}`],
      [`grep -q docker ${H}`, `grep -q MUSTER ${H}`],
      [`grep -F -e "docker restart a" -e 'docker restart b' ${H}`, `grep -F -e MUSTER -e MUSTER ${H}`],
      [`grep --regexp="docker restart" ${H}`, `grep MUSTER ${H}`],
      [`grep -qe docker ${H}`, `grep -qe MUSTER ${H}`],
      [`sudo -n /usr/bin/grep -A 2 "docker restart" ${H}`, `sudo -n /usr/bin/grep -A 2 MUSTER ${H}`],
      [`cat ${H} | egrep "docker (restart|start)" | wc -l`, `cat ${H} | egrep MUSTER | wc -l`],
      [`test -f ${H} && grep -- "--docker restart" ${H}`, `test -f ${H} && grep -- MUSTER ${H}`],
      [`grep "docker"' restart' ${H}`, `grep MUSTER ${H}`],
      [`rg -c 'docker restart' ${H}`, `rg -c MUSTER ${H}`],
    ]) expect(ohneSuchmuster(ein), ein).toBe(aus);
    // bleibt stehen: Ersetzung im Muster, Code anderer Werkzeuge, docker als eigenes Segment, unausgeglichene Anführungszeichen
    for (const gleich of [
      `grep "$(docker restart x)" ${H}`, 'grep `docker ps` /x', 'grep $(docker ps -q) /x',
      `python3 -c "import subprocess; subprocess.run(['grep','docker restart','${H}'])"`,
      `sh -c "grep docker ${H}"`, `grep -l x ${H} | xargs docker restart`, `grep "docker restart ${H}`,
    ]) expect(ohneSuchmuster(gleich).includes('docker'), gleich).toBe(true);
  });

  it('Plan-Prüfung: Hook-Prüfung mit grep geht durch, echte Docker-/Schreibbefehle weiter abgewiesen', async () => {
    const { pruefbefehlFehler, kaefigGrenze } = await import('./change-schritte.js');
    const H = '/etc/letsencrypt/renewal-hooks/deploy/livekit.sh';
    for (const ja of [`grep -c "docker restart matrix-element-call-livekit" ${H}`, `grep -q 'docker restart x; rm -f /tmp/y' ${H}`, `grep -c "a > b" ${H}`, `grep -c "curl http://x" ${H}`])
      expect(pruefbefehlFehler(ja), ja).toBeUndefined();
    for (const nein of [`grep -l x ${H} | xargs docker restart`, `grep x ${H}; docker restart y`, `grep "$(docker restart x)" ${H}`, `grep x ${H} > /tmp/y`, `grep x>/tmp/y ${H}`, `grep -e x>/tmp/y ${H}`, `grep x ${H}>>/tmp/y`, `grep x<${H}>/tmp/y`,`sh -c "grep docker ${H}"`,
      `python3 -c "import subprocess; subprocess.run(['grep','docker restart','${H}'])"`])
      expect(pruefbefehlFehler(nein), nein).toBeDefined();
    expect(kaefigGrenze(`grep -c "docker restart" ${H}`)).toBeUndefined();
    expect(kaefigGrenze(`grep -c docker ${H} && docker ps`)).toBeTruthy(); // docker als eigenes Segment bleibt im Käfig unmöglich
  });
});

describe('v1753 Käfig-Grenzen der Prüfbefehle', () => {
  it('weist die gescheiterten Befehle ab und lässt die Leseliste-Gegenstücke durch', async () => {
    const { kaefigGrenze } = await import('./change-schritte.js');
    for (const nein of [
      "python3 - <<'PY'\nimport subprocess\nsubprocess.check_output(['lsblk','-n','/dev/disk/by-id/wwn-0x1'])\nPY",
      "python3 - <<'PY'\nimport subprocess\nsubprocess.check_output(['zpool','list','-H','-o','name'])\nPY",
      'zpool list -H -o name,health backup',
      'proxmox-backup-manager datastore list',
      'proxmox-backup-manager user permissions cluster@pbs --path /datastore/backup',
      "python3 - <<'PY'\nimport subprocess\nsubprocess.check_output(['systemctl','is-active','proxmox-backup-proxy'])\nPY",
    ]) expect(kaefigGrenze(nein), nein).toBeTruthy();
    for (const ja of ['systemctl is-active proxmox-backup-proxy', 'ss -lnt', 'zpool status backup', 'zfs list', 'ls -l /dev/disk/by-id', 'qm list', 'cat /etc/proxmox-backup/datastore.cfg', 'cat /proc/net/tcp6 /proc/net/tcp', 'lsblk -J -o NAME,TYPE,FSTYPE,WWN,SERIAL', 'Get-Service -Name sshd'])
      expect(kaefigGrenze(ja), ja).toBeUndefined();
  });
  it('gilt für Prüfungen über fernzugriff.lesen und für lesende Schritte', () => {
    const plan = { titel: 'PBS prüfen', begruendung: 'Realfall 8f5375b0', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'],
      schritte: [
        { titel: 'Datastore', art: 'pruefung', pruefung: { typ: 'skill', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehl: 'proxmox-backup-manager datastore list' }, erwartet: '/backup/store' } },
        { titel: 'Ports', art: 'aktion', skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'dockerhost', befehle: ['zpool list -H -o name,health backup'] } },
      ] };
    const f = pruefeChangePlan(plan, ctx()).fehler.join(' | ');
    expect(f).toContain('Schritt 1: Prüfbefehl „proxmox-backup-manager datastore list“ spricht den Proxmox-Dienst');
    expect(f).toContain('Schritt 2: Lesebefehl „zpool list -H -o name,health backup“ zpool/zfs finden');
  });
});

// v1784 — Realfall 10.11. (I8c D 12d82a15): angelegter Snapshot ist Wirkung → Korrektur am Haltepunkt statt Neustart bei Schritt 1
describe('v1784 Sicherung zählt als Wirkung für die Korrektur am Haltepunkt', () => {
  it('Halt bei Schritt 3 nach gelungenem Snapshot in Schritt 2 → korrekturAb 3, kein Halt ohne Wirkung', async () => {
    const it3 = speicher();
    let haltFlag: boolean | undefined; let korrekturAb: number | undefined;
    const orig = it3.setzeSchritte;
    it3.setzeSchritte = async (o: string, id: string, d: ChangeSchrittDaten, x?: { haltOhneWirkung?: boolean; korrekturAb?: number }) => { haltFlag = x?.haltOhneWirkung; korrekturAb = x?.korrekturAb; return orig(o, id, d); };
    const pl = new ChangePlanung({ itsm: it3 as never, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const ok = await pl.planen('o', [snapshotChange()]);
    if (!ok.ok) throw new Error('planen');
    const c = it3.db.get(ok.changes[0]!.id)!;
    Object.assign(c, { status: 'in_progress', lauf: { phase: 'angehalten', schritt: 3, ergebnisse: [{ nr: 1, ok: true }, { nr: 2, ok: true }, { nr: 3, ok: false }] } });
    const r = await pl.aendern('o', c.id, snapshotChange());
    expect(r.ok).toBe(true);
    expect(haltFlag).toBe(false);
    expect(korrekturAb).toBe(3);
  });
});

describe('v1871 UniFi verwaiste Zonenverweise', () => {
  it('ändernd, nur im Change ohne Rückweg erlaubt', () => {
    expect(aktionsArt('unifi', 'remove_orphan_zone_networks')).not.toBe('lesen');
  });
});

// V3 Task 3 — Verweis über Change-Grenzen {{change:<schluessel>.schrittN.feld}} und Probe-Prüfung
describe('V3 Verweis über Change-Grenzen', () => {
  const lesePlan = (schluessel: string, abhaengigVon: string[], vmid: unknown, extra: Record<string, unknown> = {}) => ({
    titel: `Lesen ${schluessel}`, begruendung: 'Verweis über Change-Grenzen prüfen', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['pve'], schluessel, abhaengigVon,
    schritte: [{ titel: 'Status', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid, ...extra } }],
  });
  it('Validator: Schlüssel in Abhängigkeit ok (auch Zahlfeld und transitiv), ohne Abhängigkeit oder unbekannt → Fehler', () => {
    expect(pruefeChangePlan(lesePlan('b', ['a'], '{{change:a.schritt1.vmid}}'), ctx(), ['a', 'b']).fehler).toEqual([]);
    expect(pruefeChangePlan(lesePlan('b', ['a'], 9001, { name: 'x-{{change:a.schritt1.name}}' }), ctx(), ['a', 'b']).fehler).toEqual([]);
    // transitiv: c → b → a
    expect(pruefeChangePlan(lesePlan('c', ['b'], '{{change:a.schritt1.vmid}}'), ctx(), ['a', 'b', 'c'], new Map([['a', { abhaengigVon: [], schritte: [{ art: 'aktion' }] }], ['b', { abhaengigVon: ['a'], schritte: [] }], ['c', { abhaengigVon: ['b'], schritte: [] }]])).fehler).toEqual([]);
    const ohne = pruefeChangePlan(lesePlan('b', [], '{{change:a.schritt1.vmid}}'), ctx(), ['a', 'b']).fehler.join('\n');
    expect(ohne).toContain('{{change:a.schritt1.vmid}}');
    expect(ohne).toContain('keine Abhängigkeit');
    const unbekannt = pruefeChangePlan(lesePlan('b', ['a'], '{{change:zz.schritt1.vmid}}'), ctx(), ['a', 'b']).fehler.join('\n');
    expect(unbekannt).toContain('Change „zz“ unbekannt');
    // in einer Prüfung ebenso
    const pr = lesePlan('b', [], 9001); (pr.schritte as unknown[]).push({ titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'ping', ziel: '{{change:a.schritt1.ip}}' } });
    expect(pruefeChangePlan(pr, ctx(), ['a', 'b']).fehler.join('\n')).toContain('keine Abhängigkeit');
  });
  it('Validator: gespeicherte volle Change-ID gilt, wenn sie in abhaengigVon liegt; Präfix nicht', () => {
    const vorh = [{ id: 'chg-0001-0000', abhaengigVon: [], status: 'completed' }];
    expect(pruefeChangePlan(lesePlan('x', ['chg-0001-0000'], '{{change:chg-0001-0000.schritt1.vmid}}'), ctx(vorh)).fehler).toEqual([]);
    expect(pruefeChangePlan(lesePlan('x', ['chg-0001-0000'], '{{change:chg-0001.schritt1.vmid}}'), ctx(vorh)).fehler.join('\n')).toContain('unbekannt');
    expect(pruefeChangePlan(lesePlan('x', [], '{{change:chg-0001-0000.schritt1.vmid}}'), ctx(vorh)).fehler.join('\n')).toContain('keine Abhängigkeit');
  });
  it('Validator: Verweis als ganzer Befehl verboten (auch Groß-/Kleinschreibung), Freitext im Prüfbefehl verboten', () => {
    const p = {
      titel: 'Befehl aus Vorgänger', begruendung: 'darf nie als ganzer Befehl laufen', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['pve'], schluessel: 'b', abhaengigVon: ['a'],
      schritte: [
        { titel: 'Lesen', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve', befehl: '{{change:a.schritt1.befehl}}' } },
        { titel: 'Lesen2', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'pve', Command: ' {{change:a.schritt1.cmd}} ' } },
        { titel: 'Prüfen', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'pve', befehl: 'echo {{change:a.schritt1.text}}' } },
      ],
    };
    const f = pruefeChangePlan(p, ctx(), ['a', 'b']).fehler.join('\n');
    expect(f).toContain('Schritt 1: Verweis {{change:a.schritt1.befehl}} als ganzer Wert im Befehlsfeld „befehl“');
    expect(f).toContain('Befehlsfeld „Command“');
    expect(f).toContain('Freitext eines Ergebnisses');
  });
  it('planen schreibt {{change:<schlüssel>…}} vor dem Speichern auf die volle ID um; Freigabe-Prüfung besteht danach', async () => {
    const it3 = speicher();
    let frage: { description: string } | undefined;
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung, bestaetigung: async f => { frage = f; return true; } });
    const r = await pl.planen('o', [
      lesePlan('c2', ['c1'], '{{change:c1.schritt1.vmid}}', { name: '{{ change:c1.schritt2.policy_id }}' }),
      { ...snapshotChange(), schluessel: 'c1' },
    ]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const c1 = r.changes.find(c => c.title.startsWith('Snapshot'))!;
    const c2 = r.changes.find(c => c.title === 'Lesen c2')!;
    expect(c2.abhaengigVon).toEqual([c1.id]);
    expect((c2.schritte as ChangeSchritt[])[0]!.parameter).toEqual({ vmid: `{{change:${c1.id}.schritt1.vmid}}`, name: `{{ change:${c1.id}.schritt2.policy_id }}` });
    expect(JSON.stringify(c2.schritte)).not.toContain('change:c1.');
    // Fingerabdruck über den umgeschriebenen Plan; erneute Prüfung vor der Freigabe besteht
    expect((await pl.freigabeAnfragen('o', [c2.id])).ok).toBe(true);
    expect(frage!.description).toContain('Lesen c2');
  });
  it('pruefeNur: dieselben Prüfungen wie planen ohne Speichern, Fehler mit „Change <schlüssel>:“', async () => {
    const it3 = speicher();
    let angelegt = 0; const orig = it3.legeAn; it3.legeAn = async (o, d) => { angelegt++; return orig(o, d); };
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    expect(await pl.pruefeNur('o', [{ ...snapshotChange(), schluessel: 'c1' }, lesePlan('c2', ['c1'], '{{change:c1.schritt1.vmid}}')])).toEqual([]);
    const f = await pl.pruefeNur('o', [{ ...snapshotChange(), schluessel: 'c1' }, lesePlan('c2', [], '{{change:c1.schritt1.vmid}}'), { titel: 'x', schluessel: 'c3' }]);
    expect(f.some(x => x.startsWith('Change c2: ') && x.includes('keine Abhängigkeit'))).toBe(true);
    expect(f.some(x => x.startsWith('Change c3: '))).toBe(true);
    expect((await pl.pruefeNur('o', [{ ...snapshotChange(), schluessel: 'a', abhaengigVon: ['b'] }, { ...snapshotChange(), schluessel: 'b', abhaengigVon: ['a'] }])).join('\n')).toContain('Abhängigkeiten im Kreis');
    expect(await pl.pruefeNur('o', [{ ...snapshotChange(), schluessel: 'a' }, { ...snapshotChange(), schluessel: 'a' }])).toEqual(['schluessel der Changes müssen eindeutig sein']);
    expect(angelegt).toBe(0);
    expect(it3.db.size).toBe(0);
  });
});

// V3 Task 3 Fix-Runde 1
describe('V3 Change-Verweise — Fix-Runde 1', () => {
  const lesePlan = (schluessel: string, abhaengigVon: string[], vmid: unknown, extra: Record<string, unknown> = {}) => ({
    titel: `Lesen ${schluessel}`, begruendung: 'Verweis über Change-Grenzen prüfen', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['pve'], schluessel, abhaengigVon,
    schritte: [{ titel: 'Status', art: 'aktion', skill: 'proxmox', aktion: 'vm_status', parameter: { vmid, ...extra } }],
  });
  it('I-2: andere Schreibweise oder kaputter Verweis wird abgewiesen (Parameter und Prüfung)', () => {
    for (const v of ['{{Change:a.schritt1.policy_id}}', '{{change:a.schritt1.a b}}', '{{change:a.schritt1.policy_id }x}}', '{{Schritt1.vmid}}']) {
      const p = lesePlan('b', ['a'], 9001, { name: v });
      expect(pruefeChangePlan(p, ctx(), ['a', 'b']).fehler.join('\n'), v).toMatch(/fehlerhafter Verweis|Platzhalter/);
      const q = lesePlan('b', ['a'], 9001); (q.schritte as unknown[]).push({ titel: 'Abschluss', art: 'pruefung', pruefung: { typ: 'ping', ziel: v } });
      expect(pruefeChangePlan(q, ctx(), ['a', 'b']).fehler.join('\n'), v).toContain('fehlerhafter Verweis');
    }
  });
  it('M-4: Schritt muss im Vorgänger existieren und eine Aktion sein (Paket und gespeicherte Changes)', async () => {
    const pl = new ChangePlanung({ itsm: speicher(), skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const c1 = { ...snapshotChange(), schluessel: 'c1' }; // 4 Schritte, Schritt 4 ist eine Prüfung
    expect(await pl.pruefeNur('o', [c1, lesePlan('c2', ['c1'], '{{change:c1.schritt2.vmid}}')])).toEqual([]);
    expect((await pl.pruefeNur('o', [c1, lesePlan('c2', ['c1'], '{{change:c1.schritt9.vmid}}')])).join('\n')).toContain('Change c1 hat keinen Schritt 9');
    expect((await pl.pruefeNur('o', [c1, lesePlan('c2', ['c1'], '{{change:c1.schritt4.vmid}}')])).join('\n')).toContain('Schritt 4 von Change c1 ist keine Aktion');
    const vorh = [{ id: 'chg-0001-0000', abhaengigVon: [], status: 'completed', schritte: [{ nr: 1, art: 'pruefung' }] }];
    expect(pruefeChangePlan(lesePlan('x', ['chg-0001-0000'], '{{change:chg-0001-0000.schritt1.vmid}}'), ctx(vorh as never)).fehler.join('\n')).toContain('ist keine Aktion');
    expect(pruefeChangePlan(lesePlan('x', ['chg-0001-0000'], '{{change:chg-0001-0000.schritt2.vmid}}'), ctx(vorh as never)).fehler.join('\n')).toContain('hat keinen Schritt 2');
  });
  it('C-1: planen hält den Abdruck des Vorgängers fest (im Fingerabdruck); aendern des Vorgängers nennt die Abhängigen; aendern des Abhängigen nimmt den neuen Abdruck', async () => {
    const it3 = speicher();
    const pl = new ChangePlanung({ itsm: it3, skill: n => SKILLS[n] as never, assets: async () => assets, auswirkung: keineAuswirkung });
    const r = await pl.planen('o', [{ ...snapshotChange(), schluessel: 'c1' }, lesePlan('c2', ['c1'], '{{change:c1.schritt2.vmid}}')]);
    if (!r.ok) throw new Error(r.fehler.join('\n'));
    const [c1, c2] = r.changes;
    const zusatz = (c: CmdbChangeRequest) => (c.pruefung as unknown as { zusatz?: { vorgaengerAbdruck?: Record<string, string> } }).zusatz;
    expect(zusatz(c2!)?.vorgaengerAbdruck).toEqual({ [c1!.id]: c1!.fingerabdruck });
    expect(vorgaengerAbdruckVon(c2!)).toEqual({ [c1!.id]: c1!.fingerabdruck });
    expect('vorgaengerAbdruck' in planAusChange(c2!)).toBe(false); // N-2: nie über die Roh-Eingabe
    // der Abdruck gehört zum Fingerabdruck des Abhängigen
    const e = pruefeChangePlan(planAusChange(c2!), ctx([{ id: c1!.id, abhaengigVon: [], status: 'submitted' }]), [], undefined, vorgaengerAbdruckVon(c2!));
    expect(changeFingerabdruck(e.plan, e.betroffeneIds, c2!.abhaengigVon!)).toBe(c2!.fingerabdruck);
    expect(changeFingerabdruck({ ...e.plan, vorgaengerAbdruck: { [c1!.id]: 'anders' } }, e.betroffeneIds, c2!.abhaengigVon!)).not.toBe(c2!.fingerabdruck);
    // Vorgänger ändern → Hinweis auf den Abhängigen
    const neu = snapshotChange(); neu.schritte[1]!.parameter = { vmid: 142, name: 'i3probe' };
    const a = await pl.aendern('o', c1!.id, neu);
    if (!a.ok) throw new Error(a.fehler.join('\n'));
    expect(a.hinweis).toContain(c2!.id.slice(0, 8));
    expect(a.hinweis).toContain('halten an, bis sie neu geplant sind');
    // Abhängigen neu planen → frischer Abdruck des geänderten Vorgängers
    const b = await pl.aendern('o', c2!.id, planAusChange(it3.db.get(c2!.id)!));
    if (!b.ok) throw new Error(b.fehler.join('\n'));
    expect(zusatz(b.change)?.vorgaengerAbdruck).toEqual({ [c1!.id]: it3.db.get(c1!.id)!.fingerabdruck });
    expect(b.freigabeVerfallen === false || b.change.fingerabdruck !== c2!.fingerabdruck).toBe(true);
    expect(b.change.fingerabdruck).not.toBe(c2!.fingerabdruck);
  });
});

// V3 Task 3 Fix-Runde 2
describe('V3 Change-Verweise — Fix-Runde 2', () => {
  it('N-2: vorgaengerAbdruck aus der Roh-Eingabe wird ignoriert, nur der ausdrückliche Wert gilt', () => {
    const roh = { ...snapshotChange(), vorgaengerAbdruck: { 'chg-x': 'erfunden' } };
    expect(pruefeChangePlan(roh, ctx()).plan.vorgaengerAbdruck).toBeUndefined();
    expect(pruefeChangePlan(snapshotChange(), ctx(), [], undefined, { 'chg-x': 'fp' }).plan.vorgaengerAbdruck).toEqual({ 'chg-x': 'fp' });
  });
});

// v2006 — Realfall 18.12. (cb941499 Schritt 13): Dump nach /var/backups auf die volle Systemplatte, Rückweg nur „ls -ld“ → 20 GiB Teildatei blieb
describe('v2054 Uhrzeit als Startfenster', () => {
  const plan = (vor: boolean) => {
    const p = snapshotChange(); const uhr = { titel: 'Zeit', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'pve', befehl: "date +%H:%M | grep -E '^00:3[5-9]$'", erwartet: '00:3' } } as never;
    if (vor) p.schritte.unshift(uhr); else p.schritte.push(uhr);
    return pruefeChangePlan(p, ctx());
  };
  it('vor der ersten Änderung abgewiesen, danach nur Hinweis', () => {
    expect(plan(true).fehler.join()).toContain('Schritt 1 vergleicht vor der ersten Änderung die Uhrzeit');
    const n = plan(false);
    expect(n.fehler.filter(x => x.includes('Uhrzeit'))).toEqual([]);
    expect(n.hinweise.join()).toContain('Schritt 5 vergleicht die Uhrzeit');
  });
});

describe('v2066 festes Datum im Schritt', () => {
  it('auch in und nach der ersten Änderung abgewiesen', () => {
    const p = snapshotChange();
    p.schritte.push({ titel: 'Zeit', art: 'pruefung', pruefung: { typ: 'befehl', zugang: 'pve', befehl: "date +%FT%H:%M | grep -E '^2026-12-30T22:[012]'", erwartet: '2026' } } as never);
    const r = pruefeChangePlan(p, ctx());
    expect(r.fehler.join()).toContain('Schritt 5 vergleicht die aktuelle Zeit mit einem festen Datum');
    expect(r.hinweise.join()).not.toContain('Schritt 5 vergleicht die Uhrzeit');
  });
  it('auch im Rückweg', () => {
    const r = pruefeChangePlan({ titel: 'Paket', begruendung: 'Realfall 34783317', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'Rückfallpaket',
      schritte: [{ titel: 'Wechsel', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', beiFehler: 'rueckweg', parameter: { name: 'test-vm', befehl: 'touch /srv/a' }, pruefung: { typ: 'datei', zugang: 'test-vm', pfad: '/srv/a' },
        rueckweg: { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: '[ "$(date +%F)" = "2026-12-30" ] && rm -f -- /srv/a' } } }] }, ctx());
    expect(r.fehler.join()).toContain('mit einem festen Datum');
  });
});

describe('v2006 Dump nur mit Platzprüfung, Rückweg darf nicht nur lesen', () => {
  const real = 'set -eu\nd=/var/backups/a2-6ee85cc6\ninstall -d -m 700 "$d"\ntmp=$(mktemp "$d/synapse.dump.XXXXXXXX")\nrunuser -u postgres -- /usr/lib/postgresql/17/bin/pg_dump -w -Fc -d synapse > "$tmp"\nmv -T "$tmp" "$d/synapse.dump"';
  const mitPlatz = real.replace('install -d', 'frei=$(df -B1 --output=avail /pgdata | tail -1); [ "$frei" -gt 200000000000 ] || { echo PLATZ_FEHLT; exit 1; }\ninstall -d');
  const plan = (befehl: string, rueckweg: Record<string, unknown>) => ({ titel: 'Synapse-Dump anlegen', begruendung: 'Realfall cb941499', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, betroffen: ['test-vm'], ohneSicherungGrund: 'nur Dump',
    schritte: [{ titel: 'Dump', art: 'aktion', skill: 'fernzugriff', aktion: 'ausfuehren', beiFehler: 'rueckweg', parameter: { name: 'test-vm', befehl }, pruefung: { typ: 'datei', zugang: 'test-vm', pfad: '/pgdata/x/synapse.dump' }, rueckweg }] });
  const aufraeumen = { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: 'rm -f -- /var/backups/a2-6ee85cc6/synapse.dump' } };

  it('der Realfall wird zweifach abgewiesen: keine Platzprüfung, Rückweg liest nur', () => {
    const r = pruefeChangePlan(plan(real, { skill: 'fernzugriff', aktion: 'lesen', parameter: { name: 'test-vm', befehl: 'ls -ld /var/backups/a2-6ee85cc6' } }), ctx());
    const t = r.fehler.join('\n');
    expect(t).toContain('pg_dump ohne vorherige Platzprüfung');
    expect(t).toContain('Rückweg fernzugriff.lesen liest nur');
  });
  it('Rückweg per ausfuehren mit reinem Lesebefehl zählt ebenso wenig', () => {
    const r = pruefeChangePlan(plan(mitPlatz, { skill: 'fernzugriff', aktion: 'ausfuehren', parameter: { name: 'test-vm', befehl: 'ls -ld /var/backups/a2-6ee85cc6' } }), ctx());
    expect(r.fehler.join('\n')).toContain('liest nur');
  });
  it('mit Platzprüfung vor dem Dump und aufräumendem Rückweg: keine dieser Meldungen', () => {
    const r = pruefeChangePlan(plan(mitPlatz, aufraeumen), ctx());
    expect(r.fehler.filter(x => /Platzprüfung|liest nur/.test(x))).toEqual([]);
  });
  it('alle Schreibformen des Dumps werden erkannt', () => {
    for (const b of ['pg_dump -Fc app > /srv/a.dump', '/usr/lib/postgresql/17/bin/pg_dump app -f /srv/a', 'sudo -u postgres pg_dumpall > /srv/all.sql', 'docker exec db mysqldump app > /srv/a.sql',
      'sh -c "mariadb-dump app > /srv/a.sql"', 'x=$(pg_basebackup -D /srv/base)', 'mongodump --out=/srv/m', 'runuser -u postgres -- pg_dump app|gzip>/srv/a.gz', 'mariabackup --backup --target-dir=/srv/b'])
      expect(dumpOhnePlatzpruefung(b), b).toBeDefined();
  });
  it('Platzprüfung in allen Schreibformen, aber nur VOR dem Dump', () => {
    for (const p of ['df -B1 /srv', '/usr/bin/df --output=avail /srv', 'findmnt -no AVAIL /srv', 'stat -f -c %a /srv', 'stat --file-system /srv', 'python3 -c "import shutil; shutil.disk_usage(\'/srv\')"', 'python3 -c "import os; os.statvfs(\'/srv\')"'])
      expect(dumpOhnePlatzpruefung(`${p} && pg_dump app > /srv/a.dump`), p).toBeUndefined();
    expect(dumpOhnePlatzpruefung('pg_dump app > /srv/a.dump; df -h /srv')).toBeDefined();
  });
  it('kein Fehlalarm: Suchtext in grep, ähnliche Namen, kein Dump', () => {
    for (const b of ['grep -c pg_dump /var/log/x.log', 'ls /usr/lib/postgresql/17/bin/pg_dumpx', 'echo ok', 'pg_restore -l /srv/a.dump', 'cp /srv/pdf /srv/b'])
      expect(dumpOhnePlatzpruefung(b), b).toBeUndefined();
  });
});

describe('v2006 befehlNurLesend (Rückweg ohne Wirkung)', () => {
  it('reine Lesebefehle in allen Formen', () => {
    for (const b of ['ls -ld /var/backups/a2-6ee85cc6', 'sudo ls -l /srv', '/usr/bin/stat /srv/x', 'test -f /srv/x && echo da', 'cat /etc/hostname | head -1', 'find /srv -name "*.dump"', 'du -sh /var/backups; df -h /'])
      expect(befehlNurLesend(b), b).toBe(true);
  });
  it('alles mit Wirkung zählt nicht als nur lesend', () => {
    for (const b of ['rm -f -- /srv/a.dump', 'test -f /srv/x && rm -f /srv/x', 'echo x > /srv/y', 'find /srv -name "*.tmp" -delete', 'find /srv -exec rm {} +', 'ls $(rm -f /x)', 'qm rollback 120 vor', 'docker start backend', 'python3 /srv/zurueck.py', ''])
      expect(befehlNurLesend(b), b).toBe(false);
  });
});

// v2012 — Realfall 23.12. (e22ddf28): Platzprüfung mit Vergleich „>=“ galt als Umleitung; der Auslöser wurde nicht genannt
describe('v2012 Umleitung nur außerhalb von Anführungszeichen', () => {
  it('Vergleiche in Python/awk/test und harmlose Umleitungen sind zulässig', async () => {
    const { pruefbefehlFehler } = await import('./change-schritte.js');
    for (const ok of [
      `python3 -c 'import os,sys; s=os.statvfs("/"); frei=s.f_bavail*s.f_frsize; print("PLATZ_OK",frei) if frei >= 1500000000 else sys.exit("PLATZ_FEHLT")'`,
      `python3 -c "import os; s=os.statvfs('/'); assert s.f_bavail*s.f_frsize > 1500000000; print('PLATZ_OK')"`,
      `df -Pk / | awk 'NR==2 && $4 > 1500000 {print "PLATZ_OK"}'`,
      'du -sb /var/lib/docker/volumes/x/_data 2>/dev/null', 'du -sb /srv 2>&1', 'du -sb /srv >/dev/null 2>&1', 'echo "a\\" > /etc/y"',
      `python3 -c 'import os; s=os.statvfs("/var/lib/docker"); assert s.f_bavail*s.f_frsize >= 1500000000; print("PLATZ_OK")'`]) {
      expect(pruefbefehlFehler(ok), ok).toBeUndefined();
    }
  });
  it('echte Umleitungen bleiben in allen Schreibformen abgewiesen und werden benannt', async () => {
    const { pruefbefehlFehler, schreibUmleitung } = await import('./change-schritte.js');
    for (const nein of ['echo x > /etc/y', 'echo x >> /etc/y', 'echo x >/etc/y', 'echo x >| /etc/y', 'echo x &> /etc/y', 'echo x >& /etc/y', 'echo x > "/etc/y"', "echo x > '/etc/y'",
      'du -s /srv 2>/tmp/f', 'echo x > /dev/nullx', 'echo x >/dev/null >/etc/y', `sh -c 'echo x > /etc/y'`, `bash -lc "echo x > /etc/y"`, `eval 'echo x > /etc/y'`,
      `echo "$(echo x > /etc/y)"`, 'echo "`echo x > /etc/y`"', `awk '{print $1 > "/etc/y"}' /etc/hosts`, `echo 'a > /etc/y`]) {
      expect(schreibUmleitung(nein), nein).toBeDefined();
      expect(pruefbefehlFehler(nein), nein).toBeDefined();
    }
    for (const d of ['/usr/bin/docker top x | head', `python3 -c 'import subprocess; subprocess.run(["docker","ps"])'`, 'ls -l /run/docker.sock | wc -c | xargs echo']) expect(pruefbefehlFehler(d), d).toMatch(/Docker-Socket/);
    expect(pruefbefehlFehler('head -n1 /etc/hosts > /etc/y')).toMatch(/Umleitung in eine Datei „> \/etc\/y“/);
    expect(pruefbefehlFehler('head -n1 /etc/hosts | tee /etc/y')).toMatch(/verändert etwas\): „tee“/);
  });
});

describe('v2013 Cache-Pflege ohne Rückweg', () => {
  it('nur die genauen Einzelbefehle, Journal ab 30 Tagen', async () => {
    const { cachePflegeBefehl } = await import('./change-schritte.js');
    for (const ja of ['journalctl --vacuum-time=30d', 'sudo journalctl --vacuum-time=90d', 'sudo -n journalctl --vacuum-time=30days', 'docker builder prune -f', 'apt-get clean']) expect(cachePflegeBefehl(ja), ja).toBe(true);
    for (const nein of ['journalctl --vacuum-time=7d', 'journalctl --vacuum-time=30s', 'journalctl --vacuum-size=100M', 'journalctl --rotate --vacuum-time=30d', 'journalctl --vacuum-time=30d; rm -rf /srv',
      'journalctl --vacuum-time=30d\nrm -rf /srv', 'journalctl --vacuum-time=30d -D /srv', 'docker builder prune -af', 'docker image prune -f', 'docker system prune -f', 'apt-get clean && reboot', 'apt-get autoremove']) expect(cachePflegeBefehl(nein), nein).toBe(false);
  });
});

describe('v2020 VM-Steuerung im eigenen Befehl', () => {
  it('erkennt alle Schreibformen (Realfall fa1a92bb)', () => {
    for (const b of ['qm shutdown 122 --timeout 90 --forceStop 0', 'if ! /usr/sbin/qm stop 122; then exit 1; fi', 'QM=/usr/sbin/qm; $QM rollback 122 vor', '"${QM_BIN}" shutdown 122', "python3 -c \"s.run(['qm','shutdown','122'])\"", 'pct stop 110', 'ha-manager set vm:122 --state stopped', 'ha-manager crm-command stop vm:122 60', 'pvesh create /nodes/pve1/qemu/122/status/stop', 'pvesh create /nodes/pve1/qemu/122/snapshot/vor/rollback', 'zfs rollback -r tank/vm-122-disk-0@vor', 'set -e\nqm shutdown \\\n 122'])
      expect(vmSteuerungRoh(b), b).toBeTruthy();
  });
  it('v2021 ha-manager: aufnehmen und herausnehmen erlaubt, ausgeschaltet aufnehmen nicht', () => {
    expect(vmSteuerungRoh('ha-manager add vm:190 --state started')).toBeUndefined();
    expect(vmSteuerungRoh('ha-manager remove vm:190')).toBeUndefined();
    expect(vmSteuerungRoh('ha-manager add vm:122 --state stopped')).toBeTruthy();
    expect(vmSteuerungRoh('ha-manager set vm:122 --state stopped')).toBeTruthy();
  });
  it('lässt Lesen, Starten, Gast-Befehle und Dienste zu', () => {
    for (const b of ['qm status 122', 'qm config 122', 'qm start 122', 'qm guest exec 122 -- systemctl stop docker', 'ha-manager status', 'docker stop app', 'zfs rollback tank/daten@vor', "journalctl | grep 'qm shutdown'", 'pvesh get /nodes/pve1/qemu/122/status/current', 'systemctl stop qmeventd'])
      expect(vmSteuerungRoh(b), b).toBeUndefined();
  });
});

describe('v2059 — Pflichtangaben und Zertifikate schon beim Planen', () => {
  const mit = (s: Record<string, unknown>, geplantAb = '2026-12-30T08:00:00Z') => {
    const k = ctx(); const sk = k.skill;
    k.skill = n => (n === 'scheduled_task' ? skill('scheduled_task', ['create'], {}, i => (i.description ? undefined : 'Missing required field "description"'))
      : n === 'tls_zertifikate' ? skill('tls_zertifikate', ['status', 'probe', 'einrichten', 'erneuern', 'entfernen']) : sk(n)) as never;
    return pruefeChangePlan({ titel: 'Zertifikat für Dienst', begruendung: 'Dienst nur im Heimnetz', typ: 'normal', risiko: 'niedrig', ausfallMinuten: 0, geplantAb, betroffen: ['test-vm'], ohneSicherungGrund: 'nur neue Dateien', schritte: [{ titel: 'Schritt', art: 'aktion', ...s }] }, k).fehler.join(' | ');
  };
  const task = (p: Record<string, unknown>) => ({ skill: 'scheduled_task', aktion: 'create', parameter: { schedule_type: 'once', name: 'x', ...p } });
  it('Realfälle 35d571ed und 21b635e8: fehlende description, Termin vor dem Beginn', () => {
    expect(mit(task({ schedule_value: '2026-12-30T09:10:00Z' }))).toContain('Missing required field "description"');
    expect(mit(task({ description: 'y', schedule_value: '2026-12-30T07:00:00Z' }))).toContain('liegt nicht nach dem Beginn');
    expect(mit(task({ description: 'y', schedule_value: '2026-12-30T09:10:00Z' }))).not.toMatch(/Beginn|description/);
  });
  it('tls_zertifikate: einrichten nur mit entfernen als Rückweg, probe ohne', () => {
    const t = (aktion: string, rueckweg: Record<string, unknown>) => mit({ skill: 'tls_zertifikate', aktion, parameter: { name: 'd' }, rueckweg });
    expect(t('probe', { keiner: 'legt nichts ab' })).toBe('');
    expect(t('einrichten', { keiner: 'x' })).toContain('braucht immer einen Rückweg');
    expect(t('einrichten', { skill: 'tls_zertifikate', aktion: 'entfernen', parameter: { name: 'anders' } })).toContain('name = d wie einrichten');
    expect(t('einrichten', { skill: 'tls_zertifikate', aktion: 'entfernen', parameter: { name: 'd' } })).toBe('');
  });
});
