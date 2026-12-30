import type { SkillMetadata, SkillContext, SkillResult, NginxProxyManagerConfig } from '@alfred/types';
import { Skill } from '../skill.js';

type Action = 'list_hosts' | 'create_host' | 'update_host' | 'delete_host' | 'list_certificates' | 'renew_certificate';

/** v2004 — deckt der Zertifikatsname die Domain ab? Exakt oder Wildcard über genau eine Ebene (*.a.b deckt x.a.b, nicht a.b und nicht y.x.a.b). */
export function zertifikatDeckt(zertNamen: string[], domain: string): boolean {
  const d = domain.trim().toLowerCase().replace(/\.$/, '');
  return zertNamen.some(n => {
    const z = n.trim().toLowerCase().replace(/\.$/, '');
    if (z === d) return true;
    if (!z.startsWith('*.')) return false;
    const rest = z.slice(2);
    const i = d.indexOf('.');
    return i > 0 && d.slice(i + 1) === rest;
  });
}

/** v2005 — optionale Host-Schalter; nur echte Booleans, sonst Fehler (kein stilles Umdeuten von "false" o. Ä.) */
export function hostSchalter(input: Record<string, unknown>): { http2?: boolean; websocket?: boolean; block_exploits?: boolean } | { fehler: string } {
  const aus: { http2?: boolean; websocket?: boolean; block_exploits?: boolean } = {};
  for (const k of ['http2', 'websocket', 'block_exploits'] as const) {
    const v = input[k];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') return { fehler: `${k} muss true oder false sein` };
    aus[k] = v;
  }
  return aus;
}

/** v2059 — vorübergehende Störung bei Let's Encrypt (Wiederholen hilft), nie Mengenbegrenzung oder abgelehnte Prüfung */
export function leStoerung(meldung: string): boolean {
  if (/rate.?limit|too many|challenges have failed|unauthorized|CAA/i.test(meldung)) return false;
  return /no such (authorization|order|challenge)|certificate not found|order was already processing|server experienced an internal error|service busy|temporarily unavailable/i.test(meldung);
}

export class NginxProxyManagerSkill extends Skill {
  readonly metadata: SkillMetadata = {
    name: 'nginx_proxy_manager',
    category: 'infrastructure',
    timeoutMs: 900_000, // v1687/v2059 — Let's-Encrypt-Ausstellung dauert länger als die Standard-30 s, dazu Wiederholungen
    description:
      'Nginx Proxy Manager — Reverse-Proxy-Verwaltung mit automatischem SSL. ' +
      '"list_hosts" zeigt alle Proxy-Hosts. ' +
      '"create_host" erstellt einen neuen Proxy-Host (domain, target_host, target_port). SSL via Let\'s Encrypt automatisch — oder mit certificate_id ein VORHANDENES Zertifikat zuweisen (muss alle Domains abdecken; z.B. Rückweg nach delete_host). Optional http2, websocket, block_exploits (sonst an) — für einen exakten Rückweg die erfassten Werte des alten Hosts übergeben. ' +
      '"update_host" aktualisiert einen Host (host_id), certificate_id weist ein vorhandenes Zertifikat zu. ' +
      '"delete_host" löscht einen Host (host_id). ' +
      '"list_certificates" zeigt SSL-Zertifikate. "renew_certificate" (certificate_id) erneuert ein Let\u2019s-Encrypt-Zertifikat und prüft danach das Ablaufdatum (Standard-Change f).',
    riskLevel: 'write',
    version: '1.0.0',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list_hosts', 'create_host', 'update_host', 'delete_host', 'list_certificates', 'renew_certificate'] },
        certificate_id: { type: 'number', description: 'renew_certificate: ID aus list_certificates. create_host/update_host: vorhandenes Zertifikat zuweisen statt ein neues anzufordern' },
        domain: { type: 'string', description: 'Domain für den Proxy-Host (z.B. uboot.cc)' },
        target_host: { type: 'string', description: 'Ziel-IP oder Hostname (z.B. 192.168.1.95)' },
        target_port: { type: 'number', description: 'Ziel-Port (z.B. 3000)' },
        ssl: { type: 'boolean', description: 'SSL via Let\'s Encrypt aktivieren (default: true)' },
        force_ssl: { type: 'boolean', description: 'HTTP → HTTPS Redirect erzwingen (default: true)' },
        host_id: { type: 'number', description: 'Host-ID für update/delete' },
        forward_scheme: { type: 'string', description: 'http oder https (default: http)' },
        additional_domains: { type: 'array', items: { type: 'string' }, description: 'Weitere Domains für denselben Host' },
        http2: { type: 'boolean', description: 'create_host/update_host: HTTP/2 (default bei create: true)' },
        websocket: { type: 'boolean', description: 'create_host/update_host: WebSocket-Upgrade erlauben (default bei create: true)' },
        block_exploits: { type: 'boolean', description: 'create_host/update_host: „Block Common Exploits“ (default bei create: true). Für exakte Rückwege die erfassten Werte des alten Hosts übergeben' },
      },
      required: ['action'],
    },
  };

  private readonly baseUrl: string;
  private readonly email: string;
  private readonly password: string;
  private token?: string;
  private tokenExpiresAt = 0;

  constructor(config: NginxProxyManagerConfig) {
    super();
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.email = config.email;
    this.password = config.password;
  }

  /** v2059 — Pflichtangaben je Aktion schon bei der Planung prüfen */
  pruefeEingabe(input: Record<string, unknown>): string | undefined {
    const PFLICHT: Record<string, string[]> = { create_host: ['domain', 'target_host', 'target_port'], update_host: ['host_id'], delete_host: ['host_id'], renew_certificate: ['certificate_id'] };
    const fehlt = (PFLICHT[String(input.action)] ?? []).filter(k => !input[k]);
    return fehlt.length ? `${String(input.action)}: ${fehlt.join(', ')} erforderlich` : undefined;
  }

  /** Wartezeiten vor den Wiederholungen (für Tests verkürzbar) */
  protected wartezeitenMs = [60_000, 150_000];

  /**
   * v2059 — Realfall 30.12. (07ca156e Schritt 27): Let's Encrypt antwortete zeitweise mit „No such authorization“, „Order was already
   * processing“ und „Certificate not found“; der Change hielt fünfmal, dann gelang derselbe Schritt. Nur diese Störungen werden bis zu
   * zweimal wiederholt: createHost übernimmt dabei den schon angelegten Host. Mehr nicht, denn jede Ausstellung zählt auf die Grenze von
   * fünf gleichen Zertifikaten je Woche; abgelehnte Namen und Mengenbegrenzungen werden nie wiederholt.
   */
  private async mitWiederholung(f: () => Promise<SkillResult>): Promise<SkillResult> {
    for (let i = 0; ; i++) {
      try {
        const r = await f();
        return i && r.success && r.display ? { ...r, display: `${r.display} (nach ${i + 1} Versuchen, Störung bei Let's Encrypt)` } : r;
      } catch (err) {
        const warten = this.wartezeitenMs[i];
        if (warten === undefined || !leStoerung((err as Error).message)) throw err;
        await new Promise(r => setTimeout(r, warten));
      }
    }
  }

  async execute(input: Record<string, unknown>, _context: SkillContext): Promise<SkillResult> {
    const action = input.action as Action;
    switch (action) {
      case 'list_hosts': return this.listHosts();
      case 'create_host': return this.mitWiederholung(() => this.createHost(input));
      case 'update_host': return this.updateHost(input);
      case 'delete_host': return this.deleteHost(input);
      case 'list_certificates': return this.listCertificates();
      case 'renew_certificate': return this.mitWiederholung(() => this.renewCertificate(input));
      default: return { success: false, error: `Unknown action: ${String(action)}` };
    }
  }

  /** Authenticate and get JWT token (auto-refresh). */
  private async ensureAuth(): Promise<string> {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;

    const res = await fetch(`${this.baseUrl}/api/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: this.email, secret: this.password }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`NPM Auth fehlgeschlagen: ${res.status} ${text.slice(0, 200)}`);
    }

    const data = await res.json() as { token: string; expires?: string };
    this.token = data.token;
    const expiresMs = data.expires ? new Date(data.expires).getTime() : Date.now() + 3_600_000;
    this.tokenExpiresAt = (isNaN(expiresMs) ? Date.now() + 3_600_000 : expiresMs) - 60_000;
    return this.token;
  }

  private async npmFetch(path: string, options?: RequestInit, timeoutMs = 15_000): Promise<any> {
    const token = await this.ensureAuth();
    const res = await fetch(`${this.baseUrl}/api${path}`, {
      ...options,
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options?.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`NPM API ${res.status}: ${text.slice(0, 300)}`);
    }

    return res.json();
  }

  private async listHosts(): Promise<SkillResult> {
    const hosts = await this.npmFetch('/nginx/proxy-hosts') as Array<{
      id: number; domain_names: string[]; forward_host: string; forward_port: number;
      forward_scheme: string; ssl_forced: number; enabled: number;
      meta?: { letsencrypt_email?: string };
    }>;

    const lines = hosts.map(h => {
      const domains = h.domain_names.join(', ');
      const ssl = h.ssl_forced ? '🔒' : '⬜';
      const status = h.enabled ? '🟢' : '🔴';
      return `| ${h.id} | ${domains} | ${h.forward_scheme}://${h.forward_host}:${h.forward_port} | ${ssl} | ${status} |`;
    });

    const display = `## Nginx Proxy Manager — Hosts\n\n| ID | Domains | Target | SSL | Status |\n|----|---------|--------|-----|--------|\n${lines.join('\n')}`;
    return { success: true, data: hosts, display };
  }

  private async createHost(input: Record<string, unknown>): Promise<SkillResult> {
    const domain = input.domain as string;
    const targetHost = input.target_host as string;
    const targetPort = input.target_port as number;
    if (!domain || !targetHost || !targetPort) {
      return { success: false, error: 'domain, target_host und target_port erforderlich' };
    }

    const domains = [domain, ...((input.additional_domains as string[]) ?? [])];
    const ssl = input.ssl !== false;
    const forceSsl = input.force_ssl !== false;
    const scheme = (input.forward_scheme as string) ?? 'http';
    const sch = hostSchalter(input);
    if ('fehler' in sch) return { success: false, error: sch.fehler };
    const http2 = sch.http2 ?? true, websocket = sch.websocket ?? true, blockExploits = sch.block_exploits ?? true;
    // v2004 — vorhandenes Zertifikat zuweisen (Rückweg nach delete_host, Umzug) statt ein neues anzufordern; fail-closed
    let zertId: number | undefined;
    if (input.certificate_id !== undefined) {
      if (input.ssl === false) return { success: false, error: 'certificate_id und ssl:false widersprechen sich' };
      const g = await this.zertifikatGeprueft(input.certificate_id, domains);
      if ('fehler' in g) return { success: false, error: g.fehler };
      zertId = g.id;
    }

    const body: Record<string, unknown> = {
      domain_names: domains,
      forward_scheme: scheme,
      forward_host: targetHost,
      forward_port: targetPort,
      access_list_id: 0,
      certificate_id: 0,
      ssl_forced: forceSsl ? 1 : 0,
      http2_support: http2 ? 1 : 0,
      block_exploits: blockExploits ? 1 : 0,
      allow_websocket_upgrade: websocket ? 1 : 0,
      meta: {
        letsencrypt_agree: true,
        dns_challenge: false,
      },
      advanced_config: '',
      locations: [],
    };

    // If SSL requested, create with Let's Encrypt — oder mit dem vorhandenen, geprüften Zertifikat
    if (zertId !== undefined) {
      body.certificate_id = zertId;
    } else if (ssl) {
      body.certificate_id = 'new';
      body.meta = {
        letsencrypt_email: this.email,
        letsencrypt_agree: true,
        dns_challenge: false,
      };
    }

    // v1687 — Realfall 26.10. (Matrix J Schritt 21): POST mit certificate_id „new“ holt das Let's-Encrypt-Zertifikat im selben Aufruf und lief
    // nach 15 s in die Zeitüberschreitung; NPM legte Host und Zertifikat trotzdem an, ssl_forced/http2 fehlten. Eine Wiederholung hätte einen
    // zweiten Host angelegt. Jetzt: vorhandenen Host mit gleicher Domain und gleichem Ziel übernehmen und Fehlendes nachziehen.
    const vorhanden = (await this.npmFetch('/nginx/proxy-hosts') as Array<Record<string, unknown> & { id: number; domain_names: string[] }>)
      .find(h => h.domain_names.some(d => d.toLowerCase() === domain.toLowerCase()));
    if (vorhanden) {
      if (vorhanden.forward_host !== targetHost || Number(vorhanden.forward_port) !== Number(targetPort)) {
        return { success: false, error: `${domain} gibt es schon als Proxy Host ${vorhanden.id} mit anderem Ziel (${String(vorhanden.forward_host)}:${String(vorhanden.forward_port)}) — update_host verwenden` };
      }
      if (zertId !== undefined && vorhanden.certificate_id && Number(vorhanden.certificate_id) !== zertId) {
        return { success: false, error: `${domain} gibt es schon als Proxy Host ${vorhanden.id} mit Zertifikat ${String(vorhanden.certificate_id)} statt ${zertId} — update_host verwenden` };
      }
      const nach: Record<string, unknown> = {};
      if (zertId !== undefined && !vorhanden.certificate_id) nach.certificate_id = zertId;
      else if (ssl && !vorhanden.certificate_id) { nach.certificate_id = 'new'; nach.meta = { letsencrypt_email: this.email, letsencrypt_agree: true, dns_challenge: false }; }
      if (ssl && forceSsl && !vorhanden.ssl_forced) nach.ssl_forced = 1;
      // v2005 — ausdrücklich übergebene Schalter gelten exakt; ohne Angabe wie bisher nur einschalten
      if (sch.http2 !== undefined) { if (Boolean(vorhanden.http2_support) !== sch.http2) nach.http2_support = sch.http2 ? 1 : 0; }
      else if (ssl && !vorhanden.http2_support) nach.http2_support = 1;
      if (sch.websocket !== undefined) { if (Boolean(vorhanden.allow_websocket_upgrade) !== sch.websocket) nach.allow_websocket_upgrade = sch.websocket ? 1 : 0; }
      else if (!vorhanden.allow_websocket_upgrade) nach.allow_websocket_upgrade = 1;
      if (sch.block_exploits !== undefined && Boolean(vorhanden.block_exploits) !== sch.block_exploits) nach.block_exploits = sch.block_exploits ? 1 : 0;
      if (Object.keys(nach).length) {
        const voll: Record<string, unknown> = { ...(await this.npmFetch(`/nginx/proxy-hosts/${vorhanden.id}`) as Record<string, unknown>), ...nach };
        for (const key of ['id', 'created_on', 'modified_on', 'owner_user_id', 'certificate', 'owner', 'access_list']) delete voll[key];
        await this.npmFetch(`/nginx/proxy-hosts/${vorhanden.id}`, { method: 'PUT', body: JSON.stringify(voll) }, nach.certificate_id === 'new' ? 180_000 : 30_000);
      }
      return {
        success: true,
        data: { id: vorhanden.id, domain_names: vorhanden.domain_names, vorhanden: true },
        display: `✅ Proxy Host ${domains.join(', ')} → ${scheme}://${targetHost}:${targetPort} war bereits angelegt (ID: ${vorhanden.id}) — übernommen${Object.keys(nach).length ? `, nachgezogen: ${Object.keys(nach).filter(k => k !== 'meta').join(', ')}` : ''}`,
      };
    }

    const result = await this.npmFetch('/nginx/proxy-hosts', {
      method: 'POST',
      body: JSON.stringify(body),
    }, body.certificate_id === 'new' ? 180_000 : 30_000) as { id: number; domain_names: string[] };

    return {
      success: true,
      data: result,
      display: `✅ Proxy Host erstellt: ${domains.join(', ')} → ${scheme}://${targetHost}:${targetPort}${zertId !== undefined ? ` (Zertifikat ${zertId})` : ssl ? ' (SSL auto)' : ''} — ID: ${result.id}`,
    };
  }

  private async updateHost(input: Record<string, unknown>): Promise<SkillResult> {
    const hostId = input.host_id as number;
    if (!hostId) return { success: false, error: 'host_id erforderlich' };

    // Fetch current config first
    const current = await this.npmFetch(`/nginx/proxy-hosts/${hostId}`) as Record<string, unknown>;

    // Merge updates
    const body: Record<string, unknown> = { ...current };
    if (input.domain) body.domain_names = [input.domain, ...((input.additional_domains as string[]) ?? [])];
    if (input.target_host) body.forward_host = input.target_host;
    if (input.target_port) body.forward_port = input.target_port;
    if (input.forward_scheme) body.forward_scheme = input.forward_scheme;
    if (input.force_ssl !== undefined) body.ssl_forced = input.force_ssl ? 1 : 0;
    const sch = hostSchalter(input);
    if ('fehler' in sch) return { success: false, error: sch.fehler };
    if (sch.http2 !== undefined) body.http2_support = sch.http2 ? 1 : 0;
    if (sch.websocket !== undefined) body.allow_websocket_upgrade = sch.websocket ? 1 : 0;
    if (sch.block_exploits !== undefined) body.block_exploits = sch.block_exploits ? 1 : 0;
    if (input.certificate_id !== undefined) {
      const g = await this.zertifikatGeprueft(input.certificate_id, (body.domain_names as string[] | undefined) ?? []);
      if ('fehler' in g) return { success: false, error: g.fehler };
      body.certificate_id = g.id;
    }

    // Remove read-only fields
    for (const key of ['id', 'created_on', 'modified_on', 'owner_user_id', 'certificate', 'owner', 'access_list']) {
      delete body[key];
    }

    const result = await this.npmFetch(`/nginx/proxy-hosts/${hostId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });

    return { success: true, data: result, display: `✅ Proxy Host ${hostId} aktualisiert` };
  }

  private async deleteHost(input: Record<string, unknown>): Promise<SkillResult> {
    const hostId = input.host_id as number;
    if (!hostId) return { success: false, error: 'host_id erforderlich' };

    await this.npmFetch(`/nginx/proxy-hosts/${hostId}`, { method: 'DELETE' });
    return { success: true, display: `✅ Proxy Host ${hostId} gelöscht` };
  }

  /** v2004 — vorhandenes Zertifikat: muss existieren und jede Domain des Hosts abdecken, sonst Abbruch ohne Änderung */
  private async zertifikatGeprueft(roh: unknown, domains: string[]): Promise<{ id: number } | { fehler: string }> {
    const id = Number(roh);
    if (!Number.isInteger(id) || id < 1) return { fehler: 'certificate_id muss eine Zertifikats-ID aus list_certificates sein' };
    if (!domains.length) return { fehler: 'Host ohne Domains — Zertifikat nicht prüfbar' };
    const z = (await this.npmFetch('/nginx/certificates') as Array<{ id: number; domain_names: string[]; expires_on?: string }>).find(c => c.id === id);
    if (!z) return { fehler: `Zertifikat ${id} gibt es nicht` };
    const fehlt = domains.filter(d => !zertifikatDeckt(z.domain_names ?? [], d));
    if (fehlt.length) return { fehler: `Zertifikat ${id} (${(z.domain_names ?? []).join(', ')}) deckt ${fehlt.join(', ')} nicht ab` };
    return { id };
  }

  /** Spec I4b Teil 4, Vorlage (f): Let's-Encrypt-Zertifikat erneuern; gilt erst, wenn das Ablaufdatum danach später liegt */
  private async renewCertificate(input: Record<string, unknown>): Promise<SkillResult> {
    const id = Number(input.certificate_id);
    if (!Number.isInteger(id) || id < 1) return { success: false, error: 'renew_certificate braucht certificate_id (Zahl aus list_certificates)' };
    type Z = { id: number; nice_name: string; domain_names: string[]; expires_on: string; provider: string };
    const vorher = (await this.npmFetch('/nginx/certificates') as Z[]).find(c => c.id === id);
    if (!vorher) return { success: false, error: `Zertifikat ${id} gibt es nicht` };
    if (vorher.provider !== 'letsencrypt') return { success: false, error: `Zertifikat ${id} ist kein Let's-Encrypt-Zertifikat (${vorher.provider}) — Erneuern geht nur dort` };
    await this.npmFetch(`/nginx/certificates/${id}/renew`, { method: 'POST' }, 180_000);
    const nachher = (await this.npmFetch('/nginx/certificates') as Z[]).find(c => c.id === id);
    const alt = Date.parse(vorher.expires_on), neu = Date.parse(nachher?.expires_on ?? '');
    if (!(neu > alt)) return { success: false, error: `Zertifikat ${id} (${vorher.domain_names.join(', ')}): Ablaufdatum nach dem Erneuern unverändert (${vorher.expires_on})` };
    return { success: true, data: { id, domains: vorher.domain_names, vorher: vorher.expires_on, nachher: nachher!.expires_on }, display: `✅ Zertifikat ${id} (${vorher.domain_names.join(', ')}) erneuert: gültig bis ${new Date(neu).toISOString().slice(0, 10)} (vorher ${new Date(alt).toISOString().slice(0, 10)})` };
  }

  private async listCertificates(): Promise<SkillResult> {
    const certs = await this.npmFetch('/nginx/certificates') as Array<{
      id: number; nice_name: string; domain_names: string[]; expires_on: string; provider: string;
    }>;

    const lines = certs.map(c => {
      const domains = c.domain_names.join(', ');
      const expires = c.expires_on ? new Date(c.expires_on).toLocaleDateString('de-AT') : '?';
      return `| ${c.id} | ${domains} | ${c.provider} | ${expires} |`;
    });

    const display = `## SSL-Zertifikate\n\n| ID | Domains | Provider | Ablauf |\n|----|---------|----------|--------|\n${lines.join('\n')}`;
    return { success: true, data: certs, display };
  }
}
