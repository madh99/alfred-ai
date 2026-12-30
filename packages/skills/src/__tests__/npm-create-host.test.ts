import { describe, it, expect } from 'vitest';
import { NginxProxyManagerSkill, leStoerung, zertifikatDeckt, hostSchalter } from '../built-in/nginx-proxy-manager.js';

const ZERTS = [
  { id: 3, domain_names: ['rs.3033.at'], expires_on: '2027-02-21 14:18:09' },
  { id: 7, domain_names: ['*.3033.at'], expires_on: '2027-03-01 00:00:00' },
];

// v1687 — Realfall 26.10. (Matrix J Schritt 21): create_host nach Zeitüberschreitung wiederholbar, kein zweiter Host
function welt(hosts: Array<Record<string, unknown>>) {
  const s = new NginxProxyManagerSkill({ baseUrl: 'https://npm', email: 'a@b', password: 'x' } as never);
  const aufrufe: Array<{ m: string; p: string; b?: Record<string, unknown>; t?: number }> = [];
  (s as unknown as { npmFetch: (p: string, o?: RequestInit, t?: number) => Promise<unknown> }).npmFetch = async (p, o, t) => {
    const m = o?.method ?? 'GET';
    aufrufe.push({ m, p, ...(o?.body ? { b: JSON.parse(String(o.body)) } : {}), ...(t ? { t } : {}) });
    if (m === 'GET' && p === '/nginx/proxy-hosts') return hosts;
    if (m === 'GET' && p === '/nginx/certificates') return ZERTS;
    if (m === 'GET' && p.startsWith('/nginx/proxy-hosts/')) return { ...hosts.find(h => `/nginx/proxy-hosts/${h.id}` === p), owner: {}, certificate: {} };
    if (m === 'PUT') return {};
    if (m === 'POST') return { id: 99, domain_names: [(JSON.parse(String(o!.body)) as { domain_names: string[] }).domain_names[0]] };
    throw new Error(`unerwartet ${m} ${p}`);
  };
  return { s, aufrufe };
}

describe('v1687 NPM create_host wiederholbar', () => {
  it('vorhandener Host mit gleichem Ziel: übernehmen, ssl_forced/http2 nachziehen, kein POST', async () => {
    const w = welt([{ id: 52, domain_names: ['rtc.3033.at'], forward_host: '10.203.27.2', forward_port: 7880, certificate_id: 76, ssl_forced: 0, http2_support: 0, allow_websocket_upgrade: 1 }]);
    const r = await w.s.execute({ action: 'create_host', domain: 'rtc.3033.at', target_host: '10.203.27.2', target_port: 7880, ssl: true, force_ssl: true }, {} as never);
    expect(r.success).toBe(true);
    expect((r.data as { id: number }).id).toBe(52);
    expect(w.aufrufe.some(a => a.m === 'POST')).toBe(false);
    const put = w.aufrufe.find(a => a.m === 'PUT')!;
    expect(put.b).toMatchObject({ ssl_forced: 1, http2_support: 1, certificate_id: 76 });
    expect(put.b).not.toHaveProperty('owner');
  });
  it('anderes Ziel: abweisen; neuer Host: POST mit langem Zeitlimit', async () => {
    const w = welt([{ id: 52, domain_names: ['rtc.3033.at'], forward_host: '10.0.0.1', forward_port: 80 }]);
    expect((await w.s.execute({ action: 'create_host', domain: 'rtc.3033.at', target_host: '10.203.27.2', target_port: 7880 }, {} as never)).success).toBe(false);
    const n = await w.s.execute({ action: 'create_host', domain: 'neu.3033.at', target_host: '10.203.27.2', target_port: 8090 }, {} as never);
    expect(n.success).toBe(true);
    expect(w.aufrufe.find(a => a.m === 'POST')!.t).toBe(180_000);
  });
});

// v2004 — Realfall 21.12. (rs.3033.at): Rückweg von delete_host muss das vorhandene Zertifikat wieder zuweisen können
describe('v2004 NPM vorhandenes Zertifikat zuweisen', () => {
  it('zertifikatDeckt: exakt und Wildcard über genau eine Ebene', () => {
    expect(zertifikatDeckt(['rs.3033.at'], 'RS.3033.at.')).toBe(true);
    expect(zertifikatDeckt(['*.3033.at'], 'rdp.3033.at')).toBe(true);
    expect(zertifikatDeckt(['*.3033.at'], '3033.at')).toBe(false);
    expect(zertifikatDeckt(['*.3033.at'], 'a.b.3033.at')).toBe(false);
    expect(zertifikatDeckt(['rs.3033.at'], 'rdp.3033.at')).toBe(false);
    expect(zertifikatDeckt([], 'rs.3033.at')).toBe(false);
  });

  it('create_host mit certificate_id: POST mit genau diesem Zertifikat, ohne Let’s-Encrypt-Anforderung, kurzes Zeitlimit', async () => {
    const w = welt([]);
    const r = await w.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, certificate_id: 3 }, {} as never);
    expect(r.success).toBe(true);
    expect((r.data as { id: number }).id).toBe(99);
    const post = w.aufrufe.find(a => a.m === 'POST')!;
    expect(post.b).toMatchObject({ certificate_id: 3, domain_names: ['rs.3033.at'] });
    expect(post.b!.meta).not.toHaveProperty('letsencrypt_email');
    expect(post.t).toBe(30_000);
  });

  it('fail-closed: unbekanntes, nicht deckendes oder widersprüchliches Zertifikat → keine Änderung', async () => {
    for (const eingabe of [
      { certificate_id: 42 },
      { certificate_id: 3, additional_domains: ['www.rs.3033.at'] },
      { certificate_id: 3, ssl: false },
      { certificate_id: 'drei' },
    ]) {
      const w = welt([]);
      const r = await w.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, ...eingabe }, {} as never);
      expect(r.success).toBe(false);
      expect(w.aufrufe.some(a => a.m === 'POST' || a.m === 'PUT')).toBe(false);
    }
  });

  it('vorhandener Host mit anderem Zertifikat: abweisen; ohne Zertifikat: genau dieses nachziehen', async () => {
    const anders = welt([{ id: 3, domain_names: ['rs.3033.at'], forward_host: '192.168.1.211', forward_port: 5000, certificate_id: 7 }]);
    expect((await anders.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, certificate_id: 3 }, {} as never)).success).toBe(false);
    expect(anders.aufrufe.some(a => a.m === 'PUT')).toBe(false);

    const ohne = welt([{ id: 3, domain_names: ['rs.3033.at'], forward_host: '192.168.1.211', forward_port: 5000, certificate_id: 0, ssl_forced: 1, http2_support: 1, allow_websocket_upgrade: 1 }]);
    const r = await ohne.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, certificate_id: 3 }, {} as never);
    expect(r.success).toBe(true);
    const put = ohne.aufrufe.find(a => a.m === 'PUT')!;
    expect(put.b).toMatchObject({ certificate_id: 3 });
    expect(put.t).toBe(30_000);
  });

  it('update_host mit certificate_id: prüft gegen die Domains des Hosts und setzt die ID', async () => {
    const w = welt([{ id: 4, domain_names: ['rdp.3033.at'], forward_host: '10.203.25.2', forward_port: 8080, certificate_id: 0 }]);
    expect((await w.s.execute({ action: 'update_host', host_id: 4, certificate_id: 3 }, {} as never)).success).toBe(false);
    expect(w.aufrufe.some(a => a.m === 'PUT')).toBe(false);
    const ok = await w.s.execute({ action: 'update_host', host_id: 4, certificate_id: 7 }, {} as never);
    expect(ok.success).toBe(true);
    const put = w.aufrufe.find(a => a.m === 'PUT')!;
    expect(put.b).toMatchObject({ certificate_id: 7 });
    expect(put.b).not.toHaveProperty('owner');
    expect(put.b).not.toHaveProperty('certificate');
  });
});

// v2005 — Realfall 21.12. (rs.3033.at): exakter Rückweg braucht die Host-Schalter des alten Hosts (Host 3: WebSocket aus, Block Exploits aus)
describe('v2005 NPM Host-Schalter http2/websocket/block_exploits', () => {
  it('hostSchalter: nur echte Booleans', () => {
    expect(hostSchalter({})).toEqual({});
    expect(hostSchalter({ websocket: false, block_exploits: false, http2: true })).toEqual({ websocket: false, block_exploits: false, http2: true });
    expect('fehler' in hostSchalter({ websocket: 'false' })).toBe(true);
    expect('fehler' in hostSchalter({ http2: 0 })).toBe(true);
  });

  it('create_host ohne Angabe: alles an (unverändert); mit Angabe: exakt die erfassten Werte', async () => {
    const std = welt([]);
    await std.s.execute({ action: 'create_host', domain: 'neu.3033.at', target_host: '10.0.0.1', target_port: 80 }, {} as never);
    expect(std.aufrufe.find(a => a.m === 'POST')!.b).toMatchObject({ http2_support: 1, allow_websocket_upgrade: 1, block_exploits: 1 });

    const rw = welt([]);
    const r = await rw.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, certificate_id: 3, force_ssl: true, http2: true, websocket: false, block_exploits: false }, {} as never);
    expect(r.success).toBe(true);
    expect(rw.aufrufe.find(a => a.m === 'POST')!.b).toMatchObject({ certificate_id: 3, ssl_forced: 1, http2_support: 1, allow_websocket_upgrade: 0, block_exploits: 0 });
  });

  it('ungültiger Schalter: keine Änderung', async () => {
    const w = welt([]);
    expect((await w.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, websocket: 'nein' }, {} as never)).success).toBe(false);
    expect((await w.s.execute({ action: 'update_host', host_id: 4, block_exploits: 'aus' }, {} as never)).success).toBe(false);
    expect(w.aufrufe.some(a => a.m === 'POST' || a.m === 'PUT')).toBe(false);
  });

  it('vorhandener Host: ausdrücklich übergebene Schalter werden exakt nachgezogen, auch ausschalten', async () => {
    const w = welt([{ id: 3, domain_names: ['rs.3033.at'], forward_host: '192.168.1.211', forward_port: 5000, certificate_id: 3, ssl_forced: 1, http2_support: 1, allow_websocket_upgrade: 1, block_exploits: 1 }]);
    const r = await w.s.execute({ action: 'create_host', domain: 'rs.3033.at', target_host: '192.168.1.211', target_port: 5000, certificate_id: 3, websocket: false, block_exploits: false }, {} as never);
    expect(r.success).toBe(true);
    expect(w.aufrufe.some(a => a.m === 'POST')).toBe(false);
    expect(w.aufrufe.find(a => a.m === 'PUT')!.b).toMatchObject({ allow_websocket_upgrade: 0, block_exploits: 0, http2_support: 1, certificate_id: 3 });
  });

  it('update_host setzt nur übergebene Schalter', async () => {
    const w = welt([{ id: 4, domain_names: ['rdp.3033.at'], forward_host: '10.203.25.2', forward_port: 8080, http2_support: 1, allow_websocket_upgrade: 1, block_exploits: 1 }]);
    expect((await w.s.execute({ action: 'update_host', host_id: 4, block_exploits: false }, {} as never)).success).toBe(true);
    expect(w.aufrufe.find(a => a.m === 'PUT')!.b).toMatchObject({ block_exploits: 0, allow_websocket_upgrade: 1, http2_support: 1 });
  });
});

// v2059 — Realfall 30.12. (07ca156e Schritt 27): fünfmal Halt wegen kurzer Störungen bei Let's Encrypt
describe("v2059 NPM wiederholt bei Störungen von Let's Encrypt", () => {
  const certbot = (t: string) => `NPM API 400: {"error":{"code":400,"message":"Certbot failed: An unexpected error occurred: ${t}"}}`;
  it('erkennt nur Vorübergehendes', () => {
    for (const t of ['No such authorization', 'Certificate not found', 'Error finalizing order :: Order was already processing.']) expect(leStoerung(certbot(t)), t).toBe(true);
    for (const t of [certbot('too many certificates (5) already issued: rate limit'), certbot('Some challenges have failed.'), 'NPM API 500: Internal Error', 'NPM Auth fehlgeschlagen: 401']) expect(leStoerung(t), t).toBe(false);
  });
  const lauf = async (fehler: string[]) => {
    const hosts: Array<Record<string, unknown>> = []; const w = welt(hosts); (w.s as unknown as { wartezeitenMs: number[] }).wartezeitenMs = [0, 0];
    const i = w.s as unknown as { npmFetch: (p: string, o?: RequestInit, t?: number) => Promise<unknown> }; const alt = i.npmFetch;
    i.npmFetch = async (p, o, t) => {
      const r = await alt(p, o, t); const neu = o?.body && (JSON.parse(String(o.body)) as { certificate_id?: unknown }).certificate_id === 'new';
      if (neu && o?.method === 'POST') hosts.push({ id: 60, domain_names: ['neu.example.org'], forward_host: '10.0.0.5', forward_port: 80, certificate_id: 0 });
      const f = neu ? fehler.shift() : undefined; if (f) throw new Error(f); return r;
    };
    return { w, r: w.s.execute({ action: 'create_host', domain: 'neu.example.org', target_host: '10.0.0.5', target_port: 80 }, {} as never) };
  };
  it('zweimal gestört, dann gelungen: nur ein Host angelegt, danach nur Zertifikat nachgezogen', async () => {
    const { w, r } = await lauf([certbot('No such authorization'), certbot('Certificate not found')]);
    expect((await r).display).toContain('nach 3 Versuchen');
    expect(w.aufrufe.filter(a => a.m === 'POST')).toHaveLength(1); expect(w.aufrufe.filter(a => a.m === 'PUT')).toHaveLength(2);
  });
  it('dauerhaft gestört: nach drei Versuchen der Fehler; Mengenbegrenzung sofort', async () => {
    await expect((await lauf(Array(5).fill(certbot('No such authorization')))).r).rejects.toThrow('No such authorization');
    const g = await lauf([certbot('too many certificates: rate limit')]); await expect(g.r).rejects.toThrow('rate limit'); expect(g.w.aufrufe.filter(a => a.m !== 'GET')).toHaveLength(1);
  });
  it('Pflichtangaben je Aktion', () => {
    const { s } = welt([]); expect(s.pruefeEingabe({ action: 'create_host', domain: 'a.example.org' })).toContain('target_host, target_port'); expect(s.pruefeEingabe({ action: 'delete_host', host_id: 1 })).toBeUndefined(); expect(s.pruefeEingabe({ action: 'list_hosts' })).toBeUndefined();
  });
});
