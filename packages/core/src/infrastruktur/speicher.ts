/**
 * v2002 — Owner 14.12. („warum wird hier keine Gefahr gemeldet und warum wird keine Bereinigung vorgeschlagen?“). Realfall authProxy:
 * / zu 94 % belegt (13G/15G) — die Bestandsaufnahme las den Wert seit Tagen per df (cmdb_assets.attributes.disks), ausgewertet wurde er
 * nirgends; die Proxmox-Prüfung im Monitor (> 90 %) sieht die Belegung in einer VM nicht. Hier ohne Modell: Schwellen je Host und
 * Dateisystem, fester Schlüssel (kein Wortvergleich — „pve“ ≠ „pve2“), Hysterese beim Erledigen, Bereinigungsvorschlag im Incident.
 */

/**
 * Vorlage (k) „Platz schaffen“ — fester Befehl ohne Parameter: Docker-Build-Cache, Journal-Archive älter als 30 Tage, Paket-Cache;
 * Marker mit freiem Platz (KB) vorher/nachher. Die Planprüfung lässt genau diesen Befehl ohne Rückweg zu.
 * KEIN `docker image prune`: per Digest geladene Images haben keinen Tag und zählen als „dangling“ — A2 lädt per Digest, ein
 * unbenutztes Alt-Image kann der Rückweg eines Changes sein (Realfall 14.12. authProxy: NPM-Image ohne Tag, 843 MB).
 */
export const PLATZ_SCHAFFEN_BEFEHL = "v=$(df -Pk / | awk 'NR==2{print $4}'); if command -v docker >/dev/null 2>&1; then docker builder prune -f >/dev/null; fi; journalctl --vacuum-time=30d >/dev/null 2>&1; apt-get clean; n=$(df -Pk / | awk 'NR==2{print $4}'); echo \"PLATZ_GESCHAFFT frei_vorher_kb=$v frei_nachher_kb=$n\"";

export const SPEICHER_WARNUNG = 85;
export const SPEICHER_KRITISCH = 95;
/** erst darunter gilt ein offener Speicher-Incident als erledigt (kein Flattern um 85 %) */
export const SPEICHER_ERLEDIGT = 80;
/** ältere Bestandswerte zählen nicht (Host nicht mehr erfasst → keine Aussage) */
export const SPEICHER_HOECHSTALTER_MS = 3 * 24 * 3_600_000;

export interface Belegung { host: string; mount: string; prozent: number; belegt?: string; groesse?: string; typ?: string; assetId?: string }

/** Pseudo-, Nur-Lese- und Wechseldateisysteme: Belegung sagt nichts über drohenden Platzmangel */
const OHNE_BEDEUTUNG_TYP = /^(tmpfs|devtmpfs|overlay|squashfs|iso9660|udf|ramfs|efivarfs|proc|sysfs|cgroup2?|fuse\..*)$/i;
const OHNE_BEDEUTUNG_MOUNT = /^\/(snap|proc|sys|dev|run)(\/|$)/;

export function zaehlt(b: Belegung): boolean {
  if (!b.host || !b.mount.startsWith('/') || !Number.isFinite(b.prozent)) return false;
  if (b.typ && OHNE_BEDEUTUNG_TYP.test(b.typ)) return false;
  return !OHNE_BEDEUTUNG_MOUNT.test(b.mount);
}

/** Bestandszeile (attributes.disks der Bestandsaufnahme) → Belegung; unlesbares → undefined */
export function belegungAusBestand(host: string, d: unknown, assetId?: string): Belegung | undefined {
  if (!d || typeof d !== 'object') return undefined;
  const o = d as Record<string, unknown>;
  const prozent = typeof o.prozent === 'number' ? o.prozent : typeof o.prozent === 'string' ? parseInt(o.prozent, 10) : NaN;
  const mount = typeof o.mount === 'string' ? o.mount : '';
  if (!mount || !Number.isFinite(prozent)) return undefined;
  return { host, mount, prozent, ...(typeof o.belegt === 'string' ? { belegt: o.belegt } : {}), ...(typeof o.groesse === 'string' ? { groesse: o.groesse } : {}), ...(typeof o.typ === 'string' ? { typ: o.typ } : {}), ...(assetId ? { assetId } : {}) };
}

/** fester Schlüssel und Titelanfang je Host und Dateisystem */
export const speicherSchluessel = (host: string, mount: string): string => `speicher:${host.toLowerCase()}:${mount}`;
export const speicherTitelAnfang = (host: string, mount: string): string => `speicher: ${host} ${mount} `;

export function stufe(prozent: number): 'kritisch' | 'warnung' | undefined {
  return prozent >= SPEICHER_KRITISCH ? 'kritisch' : prozent >= SPEICHER_WARNUNG ? 'warnung' : undefined;
}

const groesse = (b: Belegung): string => b.belegt && b.groesse ? ` (${b.belegt} von ${b.groesse})` : '';

/** v2012 — Titel mit aktuellem Wert (Realfall 23.12.: „authProxy / 93 %“ bei 86 %, „pve2 /backup/store 87 %“ bei 98 %); der Anfang bleibt fest */
export const speicherTitel = (b: Belegung): string => `${speicherTitelAnfang(b.host, b.mount)}${b.prozent} % belegt${groesse(b)}`;

/** Alert-Text wie die übrigen Monitor-Alerts (source „speicher“) */
export function speicherMeldung(b: Belegung): string {
  return `${b.host} ${b.mount} ${b.prozent} % belegt${groesse(b)}${stufe(b.prozent) === 'kritisch' ? ' — kritisch' : ''}`;
}

/** Was der Owner tun kann — ohne Modell, je nach Dateisystem */
export function bereinigungsVorschlag(b: Belegung): string {
  if (b.mount === '/backup/store' || /\b(pbs|datastore)\b/i.test(b.mount)) {
    return 'Sicherungsspeicher: Aufbewahrung (prune) und Garbage Collection des Datastores prüfen; reicht das nicht, Speicher erweitern. Kein Standard-Aufräumen — Sicherungen werden nie automatisch gelöscht.';
  }
  return [
    `Bereinigung: Standard-Change (k) „Platz schaffen“ für ${b.host} — entfernt nur Caches: Docker-Build-Cache, Journal-Archive älter als 30 Tage, Paket-Cache (apt-get clean); vorher/nachher df.`,
    'Nicht automatisch: Docker-Images (auch ohne Tag — per Digest geladene Images können Rückweg eines Changes sein), Volumes, Container, Logs von Anwendungen und Sicherungen — dafür zuerst lesend ermitteln, was belegt (du -x, docker system df -v), und ungenutzte Images gegen Stack-Dateien und offene Rückwege abgleichen (eigener Change).',
    'Reicht das nicht: Platte der VM vergrößern (eigener Change).',
  ].join('\n');
}

export interface SpeicherIncident { id: string; title: string; status: string }

/** Wiedervorlage, solange nichts geplant ist */
export const NACHFASSEN_MS = 7 * 24 * 3_600_000;
export interface NachfassChange { id: string; title: string; status: string; ende?: string; incidentIds: string[] }
export interface Nachfassen { id: string; notiz: string; meldung: string }

/**
 * v2013 — Realfall 9e87eb4f (authProxy): nach der Maßnahme vom 14.12. 86 % (erledigt erst unter 80 %), danach neun Tage nur Messwerte.
 * Ist ein Speicher-Incident weiter offen und kein Change dafür geplant, wird der nächste Schritt vorgelegt: 2 h nach dem letzten Change,
 * ohne Change 24 h nach dem Anlegen, danach alle 7 Tage. Der Vermerk im Incident („Nächster Schritt nötig [Zeit]“) übersteht Neustarts.
 */
export function speicherNachfassen(belegungen: Belegung[], offen: Array<SpeicherIncident & { angelegt: string; notizen?: string }>, changes: NachfassChange[], jetzt: number): Nachfassen[] {
  const out: Nachfassen[] = [];
  for (const i of offen) {
    const b = belegungen.find(x => zaehlt(x) && i.title.startsWith(speicherTitelAnfang(x.host, x.mount)));
    if (!b || b.prozent < SPEICHER_ERLEDIGT) continue;
    const eigene = changes.filter(c => c.incidentIds.some(id => i.id.startsWith(id)));
    if (eigene.some(c => ['draft', 'submitted', 'approved', 'in_progress'].includes(c.status))) continue;
    const letzter = eigene.filter(c => c.status === 'completed' && c.ende).sort((x, y) => y.ende!.localeCompare(x.ende!))[0];
    const faellig = letzter ? Date.parse(letzter.ende!) + 2 * 3_600_000 : Date.parse(i.angelegt) + 24 * 3_600_000;
    if (!(jetzt >= faellig)) continue;
    const vermerke = [...(i.notizen ?? '').matchAll(/Nächster Schritt nötig \[([^\]]+)\]/g)].map(m => Date.parse(m[1]!)).filter(Number.isFinite);
    const zuletzt = Math.max(0, ...vermerke);
    // ein neuer abgeschlossener Change macht erneut fällig, sonst Wiedervorlage
    if (zuletzt >= faellig && jetzt - zuletzt < NACHFASSEN_MS) continue;
    const warum = letzter ? `Change ${letzter.id.slice(0, 8)} „${letzter.title}“ reichte nicht` : 'bisher ist keine Maßnahme geplant';
    const kopf = `${speicherMeldung(b)}; ${warum} (erledigt erst unter ${SPEICHER_ERLEDIGT} %)`;
    out.push({
      id: i.id, notiz: `Nächster Schritt nötig [${new Date(jetzt).toISOString()}]: ${kopf}.`,
      meldung: `💾 Speicher: ${kopf}.\n${bereinigungsVorschlag(b)}\nZum Planen im Chat: „Plane den nächsten Schritt für Incident ${i.id.slice(0, 8)}“.`,
    });
  }
  return out;
}

export interface SpeicherAbgleich {
  /** neu anlegen */
  neu: Array<{ b: Belegung; titel: string; schwere: 'critical' | 'medium'; text: string }>;
  /** offenen Incident fortschreiben (Wert geändert oder Stufe gestiegen) */
  fortschreiben: Array<{ id: string; b: Belegung; titel: string; text: string; hochgestuft: boolean }>;
  /** offenen Incident erledigen (Wert unter SPEICHER_ERLEDIGT) */
  erledigen: Array<{ id: string; text: string }>;
}

/**
 * Abgleich ohne Modell: aktuelle Belegungen gegen offene Speicher-Incidents (Titelanfang je Host+Dateisystem).
 * `letzte` = zuletzt gemeldeter Prozentwert je Schlüssel (nur fortschreiben, wenn er sich ändert — kein Spam je Monitor-Lauf).
 */
export function speicherAbgleich(belegungen: Belegung[], offen: SpeicherIncident[], letzte: Map<string, number>): SpeicherAbgleich {
  const out: SpeicherAbgleich = { neu: [], fortschreiben: [], erledigen: [] };
  const gesehen = new Set<string>();
  const offenNach = (b: Belegung) => offen.find(i => i.title.startsWith(speicherTitelAnfang(b.host, b.mount)));
  for (const b of belegungen.filter(zaehlt)) {
    const key = speicherSchluessel(b.host, b.mount);
    if (gesehen.has(key)) continue;
    gesehen.add(key);
    const inc = offenNach(b);
    const s = stufe(b.prozent);
    if (s) {
      const text = `${speicherMeldung(b)}\n\n${bereinigungsVorschlag(b)}`;
      if (!inc) out.neu.push({ b, titel: speicherTitel(b), schwere: s === 'kritisch' ? 'critical' : 'medium', text });
      else if (letzte.get(key) !== b.prozent) out.fortschreiben.push({ id: inc.id, b, titel: speicherTitel(b), text: speicherMeldung(b), hochgestuft: s === 'kritisch' && (letzte.get(key) ?? 0) < SPEICHER_KRITISCH });
    } else if (inc && b.prozent < SPEICHER_ERLEDIGT) {
      out.erledigen.push({ id: inc.id, text: `${b.host} ${b.mount} wieder bei ${b.prozent} % — erledigt (unter ${SPEICHER_ERLEDIGT} %).` });
    }
    letzte.set(key, b.prozent);
  }
  return out;
}
