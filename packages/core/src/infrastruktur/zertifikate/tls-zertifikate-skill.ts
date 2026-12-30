/** v2059 — Skill tls_zertifikate: Let's-Encrypt-Zertifikate per DNS-01 für Dienste ohne Zugang von außen (siehe dienst.ts) */
import { Skill } from '@alfred/skills';
import type { SkillContext, SkillMetadata, SkillResult } from '@alfred/types';
import { zertEingabeFehler, type ZertAkte, type ZertifikatsDienst } from './dienst.js';

const tag = (iso: string) => new Date(iso).toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna' });
const zeile = (a: ZertAkte) => `${a.domains.join(', ')} → ${a.ziel.zugang}:${a.ziel.ordner}${a.stand ? `, gültig bis ${tag(a.stand.bis)} (${a.stand.aussteller})` : ''}`;

export class TlsZertifikateSkill extends Skill {
  readonly metadata: SkillMetadata = {
    name: 'tls_zertifikate',
    category: 'infrastructure',
    timeoutMs: 600_000,
    description:
      'Allgemein gültige TLS-Zertifikate (Let\'s Encrypt) per DNS-Nachweis über Cloudflare — für Dienste, die von außen NICHT erreichbar sind; öffentliche Hosts weiter über nginx_proxy_manager. '
      + 'Alfred stellt aus, legt Kette und Schlüssel am Ziel ab, erneuert von selbst (täglich geprüft, ab 40 % Restlaufzeit), lädt den Container neu und meldet Fehler als Problem. Der DNS-Zugang bleibt auf dem Alfred-Server — nie ein DNS-Token auf das Ziel legen. '
      + '"status" zeigt alle Zertifikate samt am Ziel abgelegtem und ausgeliefertem Stand. Nur als Schritt eines Changes: '
      + '"probe" (domains) testet DNS-Zugang und Bestellung gegen die Testumgebung und legt nichts ab — sinnvoll als erster Schritt. '
      + '"einrichten" (name, domains, zugang, ziel_ordner unter /srv, uid des lesenden Benutzers; optional container für SIGHUP, pruef_adresse IP:Port) VOR dem Start des Dienstes; der findet <ziel_ordner>/current/fullchain.pem und privkey.pem — in Container den ziel_ordner einbinden, nicht current. Rückweg: "entfernen" (name). '
      + '"erneuern" (name) erzwingt eine neue Ausstellung.',
    riskLevel: 'write',
    version: '1.0.0',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'probe', 'einrichten', 'erneuern', 'entfernen'] },
        name: { type: 'string', description: 'Kurzname des Zertifikats, z. B. alpbyte-redaktion' },
        domains: { type: 'array', items: { type: 'string' }, description: 'probe/einrichten: vollständige Namen; die Zone muss bei Cloudflare liegen' },
        zugang: { type: 'string', description: 'einrichten: Fernzugang des Linux-Zielrechners' },
        ziel_ordner: { type: 'string', description: 'einrichten: eigener Ordner, z. B. /srv/dienst/tls' },
        uid: { type: 'number', description: 'einrichten: Benutzernummer im Container, die den Schlüssel lesen darf (Standard 0)' },
        container: { type: 'string', description: 'einrichten: Container, der nach jeder Erneuerung per SIGHUP neu lädt' },
        pruef_adresse: { type: 'string', description: 'einrichten: IP:Port am Zielrechner; das dort ausgelieferte Zertifikat wird täglich verglichen' },
      },
      required: ['action'],
    },
  };

  constructor(private readonly dienst: ZertifikatsDienst) { super(); }

  pruefeEingabe(input: Record<string, unknown>): string | undefined { return zertEingabeFehler(input); }

  async execute(input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const aktion = String(input.action ?? '');
    if (aktion !== 'status' && (context as { ausChange?: boolean } | undefined)?.ausChange !== true) return { success: false, error: `${aktion} läuft nur als Schritt eines freigegebenen Changes` };
    const fehler = zertEingabeFehler(input); if (fehler) return { success: false, error: fehler };
    const rest = (l: string[]) => l.length ? ` ⚠️ Prüfeintrag im DNS nicht entfernt: ${l.join('; ')}` : '';
    try {
      switch (aktion) {
        case 'status': {
          const l = await this.dienst.status();
          return { success: true, data: l, display: l.map(a => {
            const soll = a.stand?.fingerabdruck;
            const lage = !a.aktiv ? 'entfernt' : a.leseFehler ? `Ziel nicht lesbar: ${a.leseFehler}` : a.abgelegt !== soll ? 'am Ziel fehlt das aktuelle Zertifikat'
              : a.ziel.adresse && a.ausgeliefert !== soll ? `${a.ziel.adresse} liefert es nicht aus` : `ZERTIFIKAT_OK${a.ziel.adresse ? ', ausgeliefert' : ''}`;
            return `- ${a.name}: ${zeile(a)} — ${lage}${a.letzterFehler ? `; letzter Fehler: ${a.letzterFehler}` : ''}`;
          }).join('\n') || 'Keine von Alfred verwalteten Zertifikate.' };
        }
        case 'probe': {
          const r = await this.dienst.probe(input.domains as string[]);
          return { success: true, data: r, display: `✅ ZERTIFIKAT_PROBE_OK ${r.stand.domains.join(', ')}: DNS-Nachweis und Bestellung in der Testumgebung gelungen (${r.stand.aussteller}), nichts abgelegt${rest(r.aufraeumFehler)}` };
        }
        case 'einrichten': case 'erneuern': {
          const r = aktion === 'erneuern' ? await this.dienst.erneuern(String(input.name)) : await this.dienst.einrichten({ name: String(input.name), domains: input.domains as string[],
            ziel: { zugang: String(input.zugang).trim(), ordner: String(input.ziel_ordner), uid: Number(input.uid ?? 0), ...(input.container ? { container: String(input.container) } : {}), ...(input.pruef_adresse ? { adresse: String(input.pruef_adresse) } : {}) } });
          const { ziel } = r.akte;
          return { success: true, data: { name: r.akte.name, stand: r.akte.stand, neu: r.neu, neuGeladen: r.neuGeladen },
            display: `✅ ZERTIFIKAT_ABGELEGT ${r.akte.name}: ${zeile(r.akte)}, ${r.neu ? 'neu ausgestellt' : 'vorhandenes wiederverwendet'}${ziel.container ? `, Container ${ziel.container} ${r.neuGeladen ? 'neu geladen' : 'läuft noch nicht'}` : ''}; Erneuerung läuft von selbst — Rückweg entfernen (name ${r.akte.name})${rest(r.aufraeumFehler)}` };
        }
        case 'entfernen': {
          const r = await this.dienst.entfernen(String(input.name));
          return { success: true, data: r, display: `✅ ZERTIFIKAT_ENTFERNT ${String(input.name)}: ${r.vorhanden ? 'am Ziel gelöscht, keine Erneuerung mehr' : 'war nicht eingerichtet'}` };
        }
        default: return { success: false, error: `Unbekannte Aktion ${aktion}` };
      }
    } catch (err) { return { success: false, error: (err as Error).message.slice(0, 600) }; }
  }
}
