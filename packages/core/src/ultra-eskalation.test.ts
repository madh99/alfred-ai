import { describe, it, expect } from 'vitest';
import { classifyConfirmationReply } from './confirmation-queue.js';
import { UltraEskalation, korrekturZiel, eskalationsZeile, angebotsZeile, laufKosten, ultraAntwort, nurFormfehler, ESKALATION_GUELTIG_MS } from './ultra-eskalation.js';

describe('Spec Stufe ultra U2.3 — Eskalations-Register', () => {
  it('Planprüfung: die zweite Ablehnung in Folge führt zur Frage, nicht zum Wechsel', () => {
    const r = new UltraEskalation();
    expect(r.planAbgelehnt('f')).toBe(false);
    expect(r.frageFaellig('f')).toBeUndefined();
    expect(r.planAbgelehnt('f')).toBe(true);
    expect(r.aktiv('f')).toBeUndefined(); // v2028 — nie von selbst
    expect(r.frageFaellig('f')).toBe('planpruefung');
    expect(r.frageFaellig('f')).toBeUndefined(); // nur einmal
    expect(r.planAbgelehnt('f')).toBe(false);
    expect(r.frageFaellig('f')).toBeUndefined();
    r.stimmeZu('f');
    expect(r.aktiv('f')).toBe('planpruefung');
    r.planGespeichert('f');
    expect(r.aktiv('f')).toBeUndefined();
    expect(r.planAbgelehnt('f')).toBe(false); // Zähler zurückgesetzt
  });

  it('Ablehnung, Erfolg, Ablehnung ist nicht „zweimal in Folge“', () => {
    const r = new UltraEskalation();
    r.planAbgelehnt('f'); r.planGespeichert('f'); r.planAbgelehnt('f');
    expect(r.frageFaellig('f')).toBeUndefined();
  });

  it('Zustimmung gilt je Faden, endet mit Absage oder Stufenwahl und verfällt; ohne Auslöser wirkungslos', () => {
    let t = 0;
    const r = new UltraEskalation(() => t);
    r.stimmeZu('a');
    expect(r.aktiv('a')).toBeUndefined();
    r.setze('a', 'einwand');
    r.stimmeZu('b');
    expect(r.aktiv('a')).toBeUndefined();
    r.stimmeZu('a');
    expect(r.aktiv('a')).toBe('einwand');
    r.setze('a', 'korrektur:3af9930c'); // weiterer Auslöser nimmt die Zustimmung nicht zurück
    expect(r.aktiv('a')).toBe('einwand');
    r.beende('a');
    expect(r.aktiv('a')).toBeUndefined();
    r.setze('a', 'einwand'); r.stimmeZu('a');
    t = ESKALATION_GUELTIG_MS + 1;
    expect(r.aktiv('a')).toBeUndefined();
    r.setze('a', 'einwand');
    expect(r.aktiv('a')).toBeUndefined(); // alte Zustimmung lebt nicht wieder auf
  });

  it('Korrektur: ID eines angehaltenen Changes im Text, außer bei festen Steuerbefehlen', () => {
    const halt = ['3af9930c-1111-2222-3333-444455556666'];
    expect(korrekturZiel('Plan von 3af9930c ab Schritt 4 korrigieren: Position 1. statt 2.', halt)).toBe('3af9930c');
    expect(korrekturZiel('Change 3af9930c Schritt wiederholen', halt)).toBeUndefined();
    expect(korrekturZiel('Change 3af9930c abbrechen', halt)).toBeUndefined();
    expect(korrekturZiel('Change 3af9930c Schritt überspringen', halt)).toBeUndefined();
    expect(korrekturZiel('was macht ab56d72f?', halt)).toBeUndefined();
  });

  it('Zeilen im Faden', () => {
    expect(eskalationsZeile('einwand')).toBe('↗ Auf ultra gewechselt, weil du einen Einwand erhoben hast.');
    expect(eskalationsZeile('korrektur:3af9930c')).toBe('↗ Auf ultra gewechselt, weil Change 3af9930c angehalten ist und korrigiert wird.');
    expect(angebotsZeile('planpruefung', [16.68, 29.69, 15.89, 9])).toContain('Die letzten 3 Läufe dieser Art kosteten 16,68 $, 29,69 $ und 15,89 $.');
    expect(angebotsZeile('einwand', [16.68])).toContain('Der letzte Lauf dieser Art kostete 16,68 $.');
    expect(angebotsZeile('einwand', [])).toContain('noch keine Erfahrungswerte');
  });
});

describe('v2028 — Kosten je Lauf', () => {
  it('fasst Aufrufe eines Fadens zusammen, trennt Pausen und Fäden, neueste zuerst', () => {
    const z = (zeit: string, kostenUsd: number, ort = 'f') => ({ zeit, ort, kostenUsd });
    const k = laufKosten([
      z('2026-12-24T14:18:00Z', 10), z('2026-12-24T13:15:00Z', 1), z('2026-12-24T13:30:00Z', 2),
      z('2026-12-24T14:30:00Z', 6), z('2026-12-24T13:20:00Z', 5, 'g'),
    ]);
    expect(k).toEqual([16, 3, 5]);
    expect(laufKosten([])).toEqual([]);
  });
});

describe('v2028 — Antwort des Owners', () => {
  it.each(['ultra ja', 'Ultra ja.', 'ja, ultra', 'Ja, mit ultra.', 'ok, mit ultra weitermachen', '„ultra ja“', 'Termin 30.12. passt. Mit ultra bitte.', 'ja\nultra ja'])('Zustimmung: %s', (t) => {
    expect(ultraAntwort(t)).toBe('ja');
  });
  it.each(['nein, ohne ultra', 'kein ultra', 'ultra nein', 'nicht mit ultra', 'Ultra ja. Ach nein, ohne ultra.\nohne ultra'])('Absage: %s', (t) => {
    expect(ultraAntwort(t)).toBe('nein');
  });
  it.each(['ja', 'ok weitermachen', 'mit ultra?', 'Was kostet ein Lauf mit ultra?', 'Der Plan wurde mit ultra gegengeprüft.', 'Ja, aber ultra ist mir zu teuer', 'ultraschnell', ''])('weder noch: %s', (t) => {
    expect(ultraAntwort(t)).toBeUndefined();
  });
});

describe('v2028 — reine Formfehler', () => {
  const kopf = 'Änderung nicht gespeichert:\n- ';
  it('Realfall 24.12.: mehrdeutiger Name zählt nicht', () => {
    expect(nurFormfehler(`${kopf}betroffen: „docker-vault-01“ ist mehrdeutig: ac3bf67b (server, fernzugriff host:docker-vault-01); e63a7334 (vm, proxmox pve3:147) — die passende volle ID oder Quelle (z. B. pve3:142) angeben`)).toBe(true);
  });
  it.each([
    'betroffen: „147“ ist kein CMDB-Asset\n- Schritt 13: pruefung fehlt',
    'titel fehlt', 'risiko fehlt (niedrig/mittel/hoch/kritisch)', 'schritte fehlen',
    'Schritt 4: owner-Schritt braucht frage (was der Owner tun oder entscheiden soll)',
    'text_ersetzen: „abc: def“ kommt in Schritt 3 nicht vor', 'text_ersetzen „abc“: schritte (Nummern) angeben',
  ])('nur Form: %s', (p) => expect(nurFormfehler(kopf + p)).toBe(true));
  it.each([
    'Schritt 9: rueckweg fehlt (ändernde Aktion)',
    'Vor der ersten ändernden Aktion (Schritt 3) fehlt eine Sicherung (z. B. proxmox create_snapshot/backup_vm)',
    'betroffen: „147“ ist kein CMDB-Asset\n- Schritt 5: Prüfbefehl „cat x“ berührt Passwort-Tresor oder Geheimnis-Ordner — als Prüfung nicht zulässig',
    'Schritt 2: Prüfbefehl „echo x: titel fehlt“ ist nicht lesend', // Zitat im Befehl zählt nicht als Formfehler
  ])('inhaltlich: %s', (p) => expect(nurFormfehler(kopf + p)).toBe(false));
  it('ohne Punkte: unbekannter Change ist Form, alles andere zählt', () => {
    expect(nurFormfehler('Change „42bb“ nicht gefunden oder ohne Schritte')).toBe(true);
    expect(nurFormfehler('Architektur abgewiesen')).toBe(false);
    expect(nurFormfehler(undefined)).toBe(false);
  });
});

describe('v2028 — „ultra ja“ gibt nie einen Change frei', () => {
  it.each(['ultra ja', 'ja, mit ultra', 'ok, mit ultra', 'nein, ohne ultra'])('auch als direkte Antwort auf eine Bestätigung: %s', (x) => {
    expect(classifyConfirmationReply(x, true)).toBe('none');
    expect(classifyConfirmationReply(x, false)).toBe('none');
  });
  it('normale Antworten bleiben Bestätigungen; der Hinweis ist keine Ja/Nein-Frage', () => {
    expect(classifyConfirmationReply('ja', false)).toBe('yes');
    expect(classifyConfirmationReply('ja passt', true)).toBe('yes');
    expect(angebotsZeile('planpruefung', [])).not.toContain('?');
  });
});
