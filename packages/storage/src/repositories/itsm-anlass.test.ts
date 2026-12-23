import { describe, it, expect } from 'vitest';
import { genannteIncidentIds, nurMotorNotizen } from './itsm-repository.js';

describe('v2013 genannte Incident-IDs', () => {
  it('Titel, Listen, volle IDs, Doppelpunkt und Backticks', () => {
    expect(genannteIncidentIds('authProxy: Image entfernen (Incident 9e87eb4f)')).toEqual(['9e87eb4f']);
    expect(genannteIncidentIds('Behebt Incidents 9e87eb4f, 3ad52e39 und `5f21935c`')).toEqual(['9e87eb4f', '3ad52e39', '5f21935c']);
    expect(genannteIncidentIds(undefined, 'Incident: 9e87eb4f-13aa-4610-8ef6-70988600b555')).toEqual(['9e87eb4f']);
  });
  it('ohne das Wort Incident oder in längeren Hashes keine Treffer', () => {
    expect(genannteIncidentIds('Folge von Change 3af12e8a', 'Image sha256 219fa0ba0547', 'Incident-Abbild 219fa0ba0547', null)).toEqual([]);
  });
  it('Vermerke des Motors sperren die Selbstheilung nicht, fremde Notizen schon', () => {
    expect(nurMotorNotizen('23.12.2026, 08:00 Change-Ergebnis 3af12e8a „x“: abgeschlossen.\n---\n23.12.2026, 10:00 Nächster Schritt nötig [2026-12-23T09:00:00.000Z]: y')).toBe(true);
    expect(nurMotorNotizen('23.12.2026, 08:00 Change-Ergebnis 3af12e8a „x“: abgeschlossen.\n---\n23.12.2026, 10:00 selbst geprüft')).toBe(false);
  });
});
