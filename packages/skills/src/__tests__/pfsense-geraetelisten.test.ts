import { describe, expect, it } from 'vitest';
import { PfSenseSkill } from '../built-in/pfsense.js';

// v2019 — Realfall 23.12.: /services/dhcpd/leases gibt es in der REST-API v2 nicht (404), die ARP-Tabelle nennt ip_address/mac_address
const skill = (antworten: Record<string, unknown[]>) => {
  const s = new PfSenseSkill({ baseUrl: 'https://pf', apiKey: 'k' } as never);
  const aufrufe: string[] = [];
  (s as unknown as { pfFetch: (p: string) => Promise<unknown> }).pfFetch = async p => {
    aufrufe.push(p);
    if (antworten[p]) return { data: antworten[p] };
    throw new Error(`pfSense API 404: ${p}`);
  };
  return { s, aufrufe };
};

describe('v2019 — pfSense-Gerätelisten', () => {
  it('liest DHCP-Leases vom v2-Pfad mit Status und Ablauf', async () => {
    const { s, aufrufe } = skill({ '/status/dhcp_server/leases': [{ ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:ff', hostname: 'pc', active_status: 'active', ends: '2026/12/24 10:00:00' }] });
    const r = await s.execute({ action: 'list_dhcp_leases' }, {} as never);
    expect(r.success).toBe(true);
    expect(aufrufe).toEqual(['/status/dhcp_server/leases']);
    expect(r.display).toContain('| 10.0.0.5 | aa:bb:cc:dd:ee:ff | pc | active | 2026/12/24 10:00:00 |');
  });
  it('gibt ARP-Einträge aus v2 auch als ip/mac weiter (CMDB-Zuordnung)', async () => {
    const { s, aufrufe } = skill({ '/diagnostics/arp_table': [{ ip_address: '10.0.0.7', mac_address: '11:22:33:44:55:66', interface: 'LAN', hostname: '' }] });
    const r = await s.execute({ action: 'list_arp' }, {} as never);
    expect(aufrufe).toEqual(['/diagnostics/arp_table']);
    expect(r.data).toEqual([expect.objectContaining({ ip: '10.0.0.7', mac: '11:22:33:44:55:66' })]);
    expect(r.display).toContain('| 10.0.0.7 | 11:22:33:44:55:66 | LAN | — |');
  });
  it('ältere API bleibt lesbar; sind beide Pfade weg, ist es ein Fehler und keine leere Liste', async () => {
    const alt = await skill({ '/diagnostics/arp': [{ ip: '10.0.0.8', mac: 'x', interface: 'LAN' }] }).s.execute({ action: 'list_arp' }, {} as never);
    expect(alt.data).toEqual([expect.objectContaining({ ip: '10.0.0.8', mac: 'x' })]);
    expect((await skill({}).s.execute({ action: 'list_dhcp_leases' }, {} as never)).success).toBe(false);
  });
});
