import { describe, it, expect } from 'vitest';
import { gehoertZuIncident, incidentFuer, gleicheIncidentsAb, kennungen, type IncidentKurz, type VorgangKurz } from './itsm-verweis.js';

// Offener Bestand der Produktion am 25.12.2026
const INC: IncidentKurz[] = [
  { id: '1f95e758', status: 'open', title: 'Rückweg gescheitert: authProxy VM 122: Docker 29.10.1 und containerd.io 2.4.3 – sechs geprüfte Pakete' },
  { id: '0f3ee596', status: 'open', title: 'Commvault Backup-Status unbekannt (fetch failed)' },
  { id: 'a7e8eb9e', status: 'open', title: 'homeassistant: 1 newly unavailable entities: [LG] webOS TV OLED55B7V — 1033 unavailable in total' },
  { id: '900b50af', status: 'open', title: 'AC Mesh Access Point nicht verbunden' },
  { id: '066c3423', status: 'open', title: 'Home Assistant: 72 neu nicht verfügbare Entitäten inkl. PV-Sensoren' },
  { id: 'e60cdbba', status: 'open', title: 'SMART OfflineUncorrectableSector auf pve2' },
];
const v = (id: string, titel: string, dedupeKey = `insight:${id}`): VorgangKurz => ({ id, titel, dedupeKey });
const OFFEN: Array<[VorgangKurz, string | undefined]> = [
  [v('eff7d562', 'Handlungsbedarf · Hoch | pve3: Der vzdump-Backup-Lauf ist fehlgeschlagen; VM 100 (workVM) wurde erfolgreich gesichert. Prüfe im vollständigen Bericht, welche Gä'), undefined],
  [v('817e4a3f', 'Temp Terrasse Batterie: nicht erreichbar (zuletzt 15.12. 07:57) → Sensor prüfen', 'befund:sensorbatterien:sensorbatterie:sensor.terrasse:offline'), undefined],
  [v('9bace8aa', 'Lernbedarf: „Vor der Freigabe von 30bd670c (Glances v4.5.10) bitte nur lesend die tatsächlichen Verbraucher von Glances auf docker-ho" konnte ich nicht beantworten'), undefined],
  [v('296f620c', 'Handlungsbedarf · Hoch | Alfreds Sprach-Workflows: Die mittlere Laufzeit des Shell-Skills ist von rund 0,38 auf 5,15 Sekunden gestiegen. Prüfe die Dauer des She'), undefined],
  [v('3c316b3d', 'Überfälliger Snapshot VM120'), undefined],
  [v('924d2285', 'MacBook (macos): getrennt seit 4 h 50 min', 'befund:geraete:geraet:MacBook:getrennt'), undefined],
  [v('67a4a652', 'Handlungsbedarf · Hoch | Claude-Anmeldelink: Falls du den Anmeldelink nicht angefordert hast, öffne ihn nicht und prüfe dein Konto direkt auf [claude.ai](https:'), undefined],
  [v('3eeb9752', 'Handlungsbedarf · Dringend | lokalkraft: Das externe Monitoring meldete ntfy, mein und landing in drei Prüfrunden als nicht erreichbar. Prüfe jetzt alle drei Di'), undefined],
  [v('2be896b2', 'Commvault-Backup-Status unbekannt'), '0f3ee596'],
  [v('dee7c696', 'Home Assistant: Die 48 neu nicht verfügbaren Entitäten nach Integration gruppieren. Erwartete PV-Ausfälle bei Dunkelheit ausnehmen; übrige Entitäten jetzt prüfe'), '066c3423'],
  [v('59d39230', 'Hausbatterie: SoC 13 %', 'befund:energie:hausbatterie:niedrig'), undefined],
  [v('432a258f', 'SMART-Fehler auf pve2: smartd meldet OfflineUncorrectableSector auf pve2. Festplatte prüfen (Ausfallrisiko) und Backup-Abdeckung dieses Hosts sicherstellen.'), 'e60cdbba'],
  [v('e85b74fd', 'Ich arbeite die Vorab-Analyse und die Daten durch. Die Korrekturen, die als erledigt oder bewusst gesetzt markiert sind, werde ich nicht als Problem melden.'), undefined],
  [v('f886a712', 'Handlungsbedarf – hoch | Alfreds Briefing: Die Trend-Auswertung meldet für web_search 100 % Fehler. Prüfe im letzten Lauf von briefing-aus-interessen-radar-erst'), undefined],
  [v('17550dcc', 'Home Assistant – 10 Entitäten neu nicht verfügbar: Die Verfügbarkeit der beiden Waschmaschinen-Energiesensoren und der Trockner-Schutzmeldungen (Überlast, Überh'), undefined], // andere Geräte als der Incident
  [v('625fcce2', 'Relevante Information | Alfreds Agenten-Workflows: [OpenAI: KI-Agenten übernehmen Chip-Experiment und planen „Hochzeit“](https://www.it-boltwise.de/openai-ki-ag'), undefined],
  [v('f2a48d10', 'Handlungsbedarf – CMDB/ITSM: Die angezeigte Asset-Gesamtzahl widerspricht sowohl in der CMDB als auch im ITSM-Dashboard der Statusaufschlüsselung. Prüfe die Ber'), undefined],
  [v('ad022498', 'Handlungsbedarf – hoch | Google AdSense: Eine E-Mail kündigt die Deaktivierung deines Kontos an. Öffne [Google AdSense](https://adsense.google.com/) direkt und '), undefined],
  [v('8bc3d586', 'Handlungsbedarf – hoch | Commvault: Der Abruf ist fehlgeschlagen; der Sicherungsstand ist unbekannt. Prüfe direkt in Commvault, welche Sicherung zuletzt erfolgr'), '0f3ee596'],
  [v('069aed3f', 'Erinnerung: Hausbatterie-Entscheidung bis 06.01. 18:00', 'reminder:x'), undefined],
  [v('64989440', 'PC-madh System: läuft seit 11 d (Start 13.12., 10:39)', 'befund:geraete:geraet:PC-madh:laufwerk:F'), undefined],
];

describe('v2032 Vorgang ↔ Incident', () => {
  it.each(OFFEN.map(([x, i]) => [x.id, x, i] as const))('Bestand 25.12.: %s', (_id, x, erwartet) => {
    expect(incidentFuer(x, INC)?.id).toBe(erwartet);
  });

  it('andere Kennung = anderer Gegenstand, auch bei gleichem Wortlaut', () => {
    expect(gehoertZuIncident(v('a', 'SMART-Fehler auf pve3: smartd meldet OfflineUncorrectableSector'), INC[5])).toBe(false);
    expect(gehoertZuIncident(v('a', 'SMART-Fehler: smartd meldet OfflineUncorrectableSector'), INC[5])).toBe(false); // Host fehlt → nicht belegt
    expect([...kennungen('VM 120 auf pve2, sql-01')].sort()).toEqual(['pve2', 'sql-01', 'vm120']);
  });

  it('Infra-Befund: nur derselbe feste Alarm-Schlüssel (v2011: „usage" und Prozentwert trafen fremde Hosts)', () => {
    const b = v('a', 'proxmox: dc01 RAM usage 96.0%', 'befund:infra:proxmox:dc01:ram');
    expect(gehoertZuIncident(b, { id: 'i', status: 'open', title: 'proxmox: dc01 RAM usage 95.1%' })).toBe(true);
    expect(gehoertZuIncident(b, { id: 'i', status: 'open', title: 'proxmox: sqladm25 RAM usage 96.0%' })).toBe(false);
  });

  it('passen mehrere offene Incidents, wird keiner gewählt; geschlossene zählen nicht', () => {
    const doppelt = [...INC, { id: 'x', status: 'open', title: 'Commvault Backup-Status unbekannt' }];
    expect(incidentFuer(OFFEN[8][0], doppelt)).toBeUndefined();
    expect(incidentFuer(OFFEN[8][0], INC.map(i => ({ ...i, status: 'closed' })))).toBeUndefined();
  });

  const lauf = async (vorgang: VorgangKurz, incident: IncidentKurz | null, befundOffen = false) => {
    const log: string[] = [];
    const r = await gleicheIncidentsAb({
      offeneVorgaenge: async () => [vorgang], offeneIncidents: async () => (incident?.status === 'open' ? [incident] : []), incident: async () => incident,
      befundOffen: async () => befundOffen, verweise: async (_v, i) => { log.push(`verweis:${i}`); }, schliesse: async (_v, e) => { log.push(`zu:${e}`); }, schritt: async (_v, t) => { log.push(`schritt:${t}`); },
    });
    return { r, log };
  };

  it('v2033 — über Wörter zugeordnet: kommt nach dem Incident zur Prüfung zurück, wird nie still geschlossen', async () => {
    const x = OFFEN[8][0];
    expect((await lauf(x, INC[1])).log).toEqual(['verweis:0f3ee596', 'schritt:Gehört zu Incident 0f3ee596: Commvault Backup-Status unbekannt (fetch failed)']);
    expect((await lauf({ ...x, incidentId: '0f3ee596' }, INC[1])).log).toEqual([]);
    expect((await lauf({ ...x, incidentId: '0f3ee596' }, { ...INC[1], status: 'closed', resolution: 'Monitoring abgeschaltet' })).log).toEqual(['verweis:null', 'schritt:Incident 0f3ee596 ist geschlossen: Monitoring abgeschaltet. Bitte prüfen, ob damit auch dieser Vorgang erledigt ist.']);
  });

  it('gleicher Alarm-Schlüssel: schließt mit dem Incident und übernimmt dessen Lösung', async () => {
    const b = { ...v('a', 'proxmox: dc01 RAM usage 96.0%', 'befund:infra:proxmox:dc01:ram'), incidentId: 'i1' };
    const i = { id: 'i1', status: 'closed', title: 'proxmox: dc01 RAM usage 95.1%', resolution: 'RAM erhöht' };
    expect((await lauf(b, i)).log).toEqual(['zu:mit Incident i1 geschlossen: RAM erhöht']);
    expect((await lauf(b, i, true)).r.geloest).toBe(1);
  });

  it('v2033 — Sicherheitsmeldungen bekommen keinen Wort-Verweis', () => {
    expect(gehoertZuIncident(v('a', 'Wasseraustritt im Keller unbekannt'), { id: 'i', status: 'open', title: 'Wasseraustritt im Keller unbekannt' })).toBe(false);
  });

  it('bleibt offen, wenn der Befund noch besteht; ein gelöschter Incident löst nur den Verweis', async () => {
    const x = { ...OFFEN[8][0], incidentId: '0f3ee596' };
    const a = await lauf(x, { ...INC[1], status: 'resolved' }, true);
    expect(a.r).toEqual({ verwiesen: 0, geschlossen: 0, geloest: 1 });
    expect(a.log[0]).toBe('verweis:null');
    expect((await lauf(x, null)).r.geloest).toBe(1);
  });
});
