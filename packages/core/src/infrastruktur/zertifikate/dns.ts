/** v2059 — wartet, bis ein TXT-Eintrag an ALLEN zuständigen Nameservern der Zone steht (öffentliche Resolver merken sich ältere Antworten) */
import { Resolver } from 'node:dns/promises';

export interface DnsAbfrage { ns: (zone: string) => Promise<string[]>; ip: (host: string) => Promise<string[]>; txt: (server: string, name: string) => Promise<string[]> }

const leer = (e: unknown) => ['ENOTFOUND', 'ENODATA'].includes(String((e as { code?: string }).code));

export function echteAbfrage(): DnsAbfrage {
  const oeffentlich = new Resolver({ timeout: 4_000, tries: 2 }); oeffentlich.setServers(['1.1.1.1', '9.9.9.9']);
  return {
    ns: async (zone) => oeffentlich.resolveNs(zone).catch(e => { if (leer(e)) return []; throw e; }),
    ip: (host) => oeffentlich.resolve4(host),
    txt: async (server, name) => {
      const r = new Resolver({ timeout: 4_000, tries: 1 }); r.setServers([server]);
      return r.resolveTxt(name).then(l => l.map(t => t.join('')), e => { if (leer(e)) return []; throw e; });
    },
  };
}

export function txtSichtbarkeit(schlafe: (ms: number) => Promise<void>, dns: DnsAbfrage = echteAbfrage(), versuche = 30): (name: string, wert: string) => Promise<void> {
  return async (name, wert) => {
    const teile = name.split('.'); let ns: string[] = [];
    for (let i = 1; i < teile.length - 1 && !ns.length; i++) ns = await dns.ns(teile.slice(i).join('.'));
    if (!ns.length) throw new Error(`${name}: zuständige Nameserver nicht gefunden`);
    const server = await Promise.all(ns.map(async n => (await dns.ip(n))[0]!));
    let offen = server; let grund = 'Eintrag fehlt';
    for (let i = 0; i < versuche; i++) {
      const da = await Promise.all(offen.map(s => dns.txt(s, name).then(l => l.includes(wert), (e: Error) => { grund = e.message.slice(0, 120); return false; })));
      offen = offen.filter((_, n) => !da[n]);
      if (!offen.length) return;
      await schlafe(4_000);
    }
    throw new Error(`${name}: an ${offen.length} von ${server.length} Nameservern nicht sichtbar (${grund})`);
  };
}
