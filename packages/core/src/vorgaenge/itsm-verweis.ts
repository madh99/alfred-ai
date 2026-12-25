/**
 * v2032 — Spec V6 (Owner 13.10.: „ITSM führt bei Infrastruktur, der Vorgang verweist darauf"): Ein offener Vorgang zum
 * selben Gegenstand wie ein offener Incident verweist auf ihn und schließt sich mit ihm. Realfall 25.12.: Commvault,
 * SMART pve2 und Home Assistant standen je einmal als Incident und ein- bis zweimal als Vorgang offen.
 *
 * Zuordnung ohne Modell und im Zweifel gar nicht. v2033 — automatisch geschlossen wird nur bei gleichem Alarm-Schlüssel; wer nur
 * über Wörter zugeordnet ist, kommt nach dem Incident zur Prüfung zurück. Sicherheitsmeldungen bekommen keinen Wort-Verweis.
 */
import { themenGleich, titelAehnlichkeit } from '@alfred/storage';
import { befundSchluesselAus, istSicherheitsText } from './regeln.js';
import { festerAlarmSchluessel } from '../ereignisse/befunde.js';

export interface IncidentKurz { id: string; title: string; status: string; resolution?: string }
export interface VorgangKurz { id: string; titel: string; ziel?: string; dedupeKey?: string; incidentId?: string }

const ZU = new Set(['resolved', 'closed']);
export const incidentOffen = (i: { status: string }): boolean => !ZU.has(i.status);

/** Kennungen wie pve2, dc01, VM 120, sql-01: nennen beide Texte welche und keine gemeinsame, sind es zwei Dinge. */
export function kennungen(s: string): Set<string> {
  const out = new Set<string>();
  const t = s.toLowerCase();
  for (const m of t.matchAll(/\b(vm|ct|lxc)[\s-]?(\d{2,5})\b/g)) out.add(`${m[1]}${m[2]}`);
  for (const m of t.matchAll(/(?<![\p{L}\p{N}._/-])[a-z][a-z-]*\d+[a-z]?(?:-[a-z0-9]+)*(?![\p{L}\p{N}])/gu)) if (!/^(v|vm|ct|lxc)-?\d+$/.test(m[0])) out.add(m[0]);
  return out;
}

const GENERISCH = /^(verfügbar\w*|entität\w*|handlungsbedarf|status|prüfe\w*|fehler\w*|fehlgeschlagen\w*|aktuell\w*|nicht|bitte)$/;
const woerter = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 5 && !GENERISCH.test(w)));

/** Gegenstand eines Hinweis-Titels: „Handlungsbedarf – hoch | Commvault: …" → „commvault". */
function gegenstandAus(titel: string): string | undefined {
  const t = titel.replace(/^[^|:]{0,60}\|\s*/, '').match(/^([^:|]{4,40}):\s/);
  return t?.[1].trim().toLowerCase();
}

/** Infra-Befund und Monitor-Incident mit demselben festen Schlüssel: sicher derselbe Gegenstand. */
export function gleicherSchluessel(v: VorgangKurz, i: IncidentKurz): boolean {
  const s = befundSchluesselAus(v.dedupeKey);
  const alarm = i.title.match(/^([a-z][a-z-]*): (.+)$/s);
  return s?.quelle === 'infra' && !!alarm && festerAlarmSchluessel({ source: alarm[1], message: alarm[2] }) === s.gegenstand;
}

export function gehoertZuIncident(v: VorgangKurz, i: IncidentKurz): boolean {
  const s = befundSchluesselAus(v.dedupeKey);
  const alarm = i.title.match(/^([a-z][a-z-]*): (.+)$/s);
  const schluessel = alarm ? festerAlarmSchluessel({ source: alarm[1], message: alarm[2] }) : undefined;
  // Infra-Befund und Monitor-Incident tragen denselben festen Schlüssel → nur der zählt (v2011: Wortvergleich traf fremde Hosts)
  if (s?.quelle === 'infra' && schluessel) return schluessel === s.gegenstand;
  // Übrige Befunde (Haus, Auto, Energie, Geräte, Sensoren) haben keinen Incident als Gegenstück
  if (s && s.quelle !== 'infra') return false;
  const text = `${v.titel}\n${v.ziel ?? ''}`;
  if (istSicherheitsText(text)) return false;
  const kv = kennungen(text), ki = kennungen(i.title);
  if (ki.size > 0 && ![...ki].some(k => kv.has(k))) return false;
  if (themenGleich(v.titel, i.title) || titelAehnlichkeit(v.titel, i.title) >= 1) return true;
  const g = gegenstandAus(v.titel);
  if (!g || !i.title.toLowerCase().includes(g)) return false;
  const namen = woerter(g), wi = woerter(i.title);
  return [...woerter(v.titel)].some(w => !namen.has(w) && wi.has(w));
}

/** Nur eindeutige Treffer: passen mehrere offene Incidents, entscheidet Alfred nichts. */
export function incidentFuer(v: VorgangKurz, offene: readonly IncidentKurz[]): IncidentKurz | undefined {
  const t = offene.filter(i => incidentOffen(i) && gehoertZuIncident(v, i));
  return t.length === 1 ? t[0] : undefined;
}

export interface VerweisDeps {
  offeneVorgaenge(): Promise<VorgangKurz[]>;
  offeneIncidents(): Promise<IncidentKurz[]>;
  incident(id: string): Promise<IncidentKurz | null>;
  /** Hängt noch ein offener Befund am Vorgang? Dann besteht das Problem weiter. */
  befundOffen(v: VorgangKurz): Promise<boolean>;
  verweise(vorgangId: string, incidentId: string | null): Promise<void>;
  schliesse(vorgangId: string, ergebnis: string): Promise<void>;
  schritt(vorgangId: string, text: string): Promise<void>;
}

/** Alle 10 min: neue Verweise setzen, Vorgänge geschlossener Incidents schließen. */
export async function gleicheIncidentsAb(d: VerweisDeps): Promise<{ verwiesen: number; geschlossen: number; geloest: number }> {
  const r = { verwiesen: 0, geschlossen: 0, geloest: 0 };
  const vorgaenge = await d.offeneVorgaenge();
  if (vorgaenge.length === 0) return r;
  const offene = await d.offeneIncidents();
  for (const v of vorgaenge) {
    if (v.incidentId) {
      const i = offene.find(x => x.id === v.incidentId) ?? await d.incident(v.incidentId);
      if (i && incidentOffen(i)) continue;
      const noch = !!i && await d.befundOffen(v);
      if (!i || noch || !gleicherSchluessel(v, i)) {
        await d.verweise(v.id, null);
        await d.schritt(v.id, (!i ? 'Der verknüpfte Incident existiert nicht mehr.'
          : noch ? `Incident ${i.id.slice(0, 8)} ist geschlossen, das Problem ist aber noch messbar. Der Vorgang bleibt offen.`
            : `Incident ${i.id.slice(0, 8)} ist geschlossen: ${(i.resolution ?? '').trim() || i.title}. Bitte prüfen, ob damit auch dieser Vorgang erledigt ist.`).slice(0, 480));
        r.geloest++;
        continue;
      }
      await d.schliesse(v.id, `mit Incident ${i.id.slice(0, 8)} geschlossen: ${(i.resolution ?? '').trim().slice(0, 300) || i.title}`);
      r.geschlossen++;
      continue;
    }
    const i = incidentFuer(v, offene);
    if (!i) continue;
    await d.verweise(v.id, i.id);
    await d.schritt(v.id, `Gehört zu Incident ${i.id.slice(0, 8)}: ${i.title}`.slice(0, 480));
    r.verwiesen++;
  }
  return r;
}
