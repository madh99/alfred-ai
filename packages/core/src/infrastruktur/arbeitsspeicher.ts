/**
 * v2011 — Arbeitsspeicher aus dem Gast statt aus Proxmox. Realfall 23.12.: 13 offene Incidents „RAM usage > 95 %“, u. a. docker-host
 * 98,7 % (im Gast 22 % belegt), dc01 95,1 % (40 %), authProxy 92,4 % (22 %). Proxmox kennt bei QEMU-VMs nur den vom Host zugeteilten
 * Speicher; der Dateicache des Gasts zählt dort als belegt. Die Bestandsaufnahme liest den echten Wert (free / Win32_OperatingSystem),
 * hier wird er ohne Modell ausgewertet: Schwellen je Host, fester Titelanfang, Hysterese beim Erledigen.
 */

export const RAM_WARNUNG = 90;
export const RAM_KRITISCH = 97;
/** erst darunter gilt ein offener RAM-Incident als erledigt (kein Flattern um 90 %) */
export const RAM_ERLEDIGT = 85;

export interface RamBelegung { host: string; prozent: number; belegt: number; gesamt: number; assetId?: string }

const zahl = (x: unknown): number => typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN;

/** gesamt/belegt/verfügbar (Bytes) → Belegung; „verfügbar“ geht vor, weil es den freigebbaren Cache mitrechnet; Unlesbares → undefined */
export function ramAusWerten(host: string, gesamt: unknown, belegt: unknown, verfuegbar?: unknown, assetId?: string): RamBelegung | undefined {
  const g = zahl(gesamt), v = zahl(verfuegbar);
  const b = Number.isFinite(v) && v >= 0 && v <= g ? g - v : zahl(belegt);
  if (!host || !Number.isFinite(g) || g <= 0 || !Number.isFinite(b) || b < 0 || b > g) return undefined;
  return { host, prozent: Math.round((b / g) * 100), belegt: b, gesamt: g, ...(assetId ? { assetId } : {}) };
}

/** Bestand (attributes der Bestandsaufnahme) → Belegung */
export function ramAusBestand(host: string, attributes: unknown, assetId?: string): RamBelegung | undefined {
  if (!attributes || typeof attributes !== 'object') return undefined;
  const a = attributes as Record<string, unknown>;
  return ramAusWerten(host, a.ram_total, a.ram_used, a.ram_available, assetId);
}

export const ramTitelAnfang = (host: string): string => `arbeitsspeicher: ${host} `;

export function ramStufe(prozent: number): 'kritisch' | 'warnung' | undefined {
  return prozent >= RAM_KRITISCH ? 'kritisch' : prozent >= RAM_WARNUNG ? 'warnung' : undefined;
}

const gib = (n: number): string => `${(n / 1024 ** 3).toFixed(1)}G`;

export function ramMeldung(b: RamBelegung): string {
  return `${b.host} RAM ${b.prozent} % belegt (${gib(b.belegt)} von ${gib(b.gesamt)}, im Gast gemessen, ohne Dateicache)${ramStufe(b.prozent) === 'kritisch' ? ' — kritisch' : ''}`;
}

/** v2012 — Titel mit aktuellem Wert, fester Anfang */
export const ramTitel = (b: RamBelegung): string => `${ramTitelAnfang(b.host)}RAM ${b.prozent} % belegt`;

export interface RamAbgleich {
  neu: Array<{ b: RamBelegung; titel: string; schwere: 'critical' | 'medium'; text: string }>;
  fortschreiben: Array<{ id: string; b: RamBelegung; titel: string; text: string; hochgestuft: boolean }>;
  erledigen: Array<{ id: string; text: string }>;
}

/** Abgleich gegen offene RAM-Incidents; `letzte` = zuletzt gemeldeter Prozentwert je Host (nur bei Änderung fortschreiben) */
export function ramAbgleich(belegungen: RamBelegung[], offen: Array<{ id: string; title: string }>, letzte: Map<string, number>): RamAbgleich {
  const out: RamAbgleich = { neu: [], fortschreiben: [], erledigen: [] };
  const gesehen = new Set<string>();
  for (const b of belegungen) {
    const key = b.host.toLowerCase();
    if (gesehen.has(key)) continue;
    gesehen.add(key);
    const inc = offen.find(i => i.title.startsWith(ramTitelAnfang(b.host)));
    const s = ramStufe(b.prozent);
    if (s) {
      if (!inc) {
        out.neu.push({ b, titel: ramTitel(b), schwere: s === 'kritisch' ? 'critical' : 'medium',
          text: `${ramMeldung(b)}\n\nZuerst lesend ermitteln, welche Prozesse oder Container den Speicher belegen; danach begrenzen oder RAM der VM erhöhen (eigener Change).` });
      } else if (letzte.get(key) !== b.prozent) {
        out.fortschreiben.push({ id: inc.id, b, titel: ramTitel(b), text: ramMeldung(b), hochgestuft: s === 'kritisch' && (letzte.get(key) ?? 0) < RAM_KRITISCH });
      }
    } else if (inc && b.prozent < RAM_ERLEDIGT) {
      out.erledigen.push({ id: inc.id, text: `${b.host} RAM wieder bei ${b.prozent} % — erledigt (unter ${RAM_ERLEDIGT} %).` });
    }
    letzte.set(key, b.prozent);
  }
  return out;
}
