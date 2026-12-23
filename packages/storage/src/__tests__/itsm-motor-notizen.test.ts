import { describe, it, expect } from 'vitest';
import { ItsmRepository, nurMotorNotizen } from '../repositories/itsm-repository.js';

const MOTOR = '24.10.2026, 00:43 Möglicherweise durch Change 0b00ab64 „Neuer Router VM 9105“ verursacht (abgeschlossen 2026-10-23T15:13:35.729Z, berührt dieselben Assets). Rückweg nur auf ausdrücklichen Wunsch des Owners.';

describe('v2011 Selbstheilung trotz Motor-Notiz', () => {
  it('nur Notizen des Change-Motors gelten als maschinell', () => {
    expect(nurMotorNotizen(undefined)).toBe(true);
    expect(nurMotorNotizen(MOTOR)).toBe(true);
    expect(nurMotorNotizen(`${MOTOR}\n---\n${MOTOR}`)).toBe(true);
    expect(nurMotorNotizen(`${MOTOR}\n---\n25.10.2026, 08:00 Ich prüfe das`)).toBe(false);
    expect(nurMotorNotizen('25.10.2026, 08:00 Kabel getauscht')).toBe(false);
  });
  it('Kandidaten: Motor-Notiz bleibt drin, Notiz des Nutzers fällt heraus', async () => {
    const zeile = (id: string, notiz: string | null) => ({ id, title: 'proxmox: x RAM usage 96%', status: 'open', investigation_notes: notiz });
    const db = { query: async () => [zeile('a', MOTOR), zeile('b', 'eigene Notiz'), zeile('c', null)] };
    const k = await new ItsmRepository(db as never).findRecoveryCandidates('u', 60);
    expect(k.map(i => i.id)).toEqual(['a', 'c']);
  });
});
