/**
 * Spec Schwachstellen-Überwachung §3.6, Etappe B (v1980, Owner 29.11.: „wann kommt die Übersicht in der App und im Web?“) —
 * Übersicht und Detail aus den gespeicherten Treffern, ohne Modell. Gleiche Regeln wie Befunde und Tagesdokument (bewertung.ts):
 * Zählung je CVE und Komponente, Handlungsbedarf (kritisch immer, hoch nur mit Fix, Basis ohne Fix/KEV nie), Frist ab dem ersten Erkennen.
 * Basis-Pakete sind die Treffer, die nur Trivy liefert (lauf.ts setzt `basis` genau dort).
 */
import { FRIST_H, handlungsbedarf, hoechste, zaehle, zielVersion, type Stufe, type Treffer } from './bewertung.js';

export interface AnsichtKomponente {
  id?: string; schluessel: string; host: string; name: string; art: string; image?: string; version?: string; anwendung?: string;
  erreichbar: boolean; nichtGeprueft: string[]; zuletzt: string;
}
export interface AnsichtTreffer {
  komponente: string; id: string; paket: string; installiert: string; behoben?: string; cvss?: number; vektor?: string; schwere: string; stufe: string;
  epss?: number; kev?: string; titel: string; link: string; quellen: string[]; aliase: string[]; erkannt: string; behobenAm?: string;
}
/** Verknüpfter Change des Befund-Problems (A2) — nur Status und Titel für die Anzeige */
export interface AnsichtChange { id: string; titel: string; status: string }

export type Status = 'offen' | 'Change geplant' | 'Change läuft' | 'kein Handlungsbedarf';

export interface UebersichtZeile {
  id?: string; schluessel: string; host: string; name: string; art: string; anwendung?: string; version?: string; ziel?: string; erreichbar: boolean;
  zaehler: Record<Stufe, number>; hoechste?: Stufe; cvss?: number; epss?: number; kev: boolean; handlungsbedarf: boolean;
  frist?: string; ueberfaellig: boolean; status: Status; change?: AnsichtChange; nichtGeprueft: string[]; zuletzt: string;
}
export interface Uebersicht {
  stand?: string; komponenten: number; ohneZuordnung: number; nichtGeprueft: number;
  offen: Record<Stufe, number>; handlungsbedarf: { kritisch: number; hoch: number }; ueberfaellig: number; aeltesteUeberfaellig?: string;
  ampel: 'rot' | 'gelb' | 'gruen'; zeilen: UebersichtZeile[];
}

const STUFEN: Stufe[] = ['kritisch', 'hoch', 'mittel', 'niedrig'];
const alsStufe = (s: string): Stufe => (STUFEN.includes(s as Stufe) ? (s as Stufe) : 'niedrig');
const istBasis = (t: Pick<AnsichtTreffer, 'quellen'>) => t.quellen.length > 0 && t.quellen.every(q => q === 'trivy');
const alsTreffer = (t: AnsichtTreffer): Treffer => ({
  id: t.id, aliase: t.aliase, titel: t.titel, link: t.link, quellen: t.quellen as Treffer['quellen'], schwere: t.schwere as Treffer['schwere'],
  ...(t.cvss !== undefined ? { cvss: t.cvss } : {}), ...(t.vektor ? { vektor: t.vektor } : {}), ...(t.behoben ? { behoben: t.behoben } : {}),
  paket: t.paket, installiert: t.installiert, ...(t.epss !== undefined ? { epss: t.epss } : {}), ...(t.kev ? { kev: t.kev } : {}),
  stufe: alsStufe(t.stufe), erkannt: t.erkannt, ...(istBasis(t) ? { basis: true } : {}),
} as Treffer);
const fristVon = (t: Pick<AnsichtTreffer, 'erkannt' | 'stufe'>): string | undefined => {
  const h = FRIST_H[alsStufe(t.stufe)]; const ab = Date.parse(t.erkannt);
  return h && Number.isFinite(ab) ? new Date(ab + h * 3_600_000).toISOString() : undefined;
};
const max = (xs: Array<number | undefined>) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length ? Math.max(...v) : undefined; };

function statusVon(handlung: boolean, change?: AnsichtChange): Status {
  if (!handlung) return 'kein Handlungsbedarf';
  if (change && (change.status === 'draft' || change.status === 'submitted')) return 'Change geplant';
  if (change && (change.status === 'approved' || change.status === 'in_progress')) return 'Change läuft';
  return 'offen';
}

/**
 * Übersicht: je Komponente Zählung, höchste Stufe, Handlungsbedarf, Frist der dringendsten Stufe mit Handlungsbedarf und Status.
 * Reihenfolge: überfällig, dann nach Handlungsbedarf (kritisch vor hoch), Frist, Anzahl; Rest nach höchster Stufe.
 * `changes`: Schlüssel `sicherheit:<host>:<name>` → verknüpfter Change des Befund-Problems.
 */
export function uebersicht(komponenten: AnsichtKomponente[], treffer: AnsichtTreffer[], changes: Map<string, AnsichtChange> = new Map(), jetzt = Date.now()): Uebersicht {
  const je = new Map<string, AnsichtTreffer[]>();
  for (const t of treffer) { if (t.behobenAm) continue; const l = je.get(t.komponente) ?? []; l.push(t); je.set(t.komponente, l); }
  const zeilen: UebersichtZeile[] = komponenten.map(k => {
    const roh = je.get(k.schluessel) ?? []; const tr = roh.map(alsTreffer);
    const rel = tr.filter(handlungsbedarf); const h = hoechste(rel);
    const frist = h ? roh.filter((t, i) => rel.includes(tr[i]!) && tr[i]!.stufe === h).map(fristVon).filter((x): x is string => !!x).sort()[0] : undefined;
    const change = changes.get(`sicherheit:${k.host}:${k.name}`);
    const ziel = zielVersion(tr, k.anwendung);
    return {
      ...(k.id ? { id: k.id } : {}), schluessel: k.schluessel, host: k.host, name: k.name, art: k.art,
      ...(k.anwendung ? { anwendung: k.anwendung } : {}), ...(k.version ? { version: k.version } : {}), ...(ziel ? { ziel } : {}),
      erreichbar: k.erreichbar, zaehler: zaehle(tr), ...(hoechste(tr) ? { hoechste: hoechste(tr)! } : {}),
      ...(max(tr.map(t => t.cvss)) !== undefined ? { cvss: max(tr.map(t => t.cvss))! } : {}), ...(max(tr.map(t => t.epss)) !== undefined ? { epss: max(tr.map(t => t.epss))! } : {}),
      kev: tr.some(t => !!t.kev), handlungsbedarf: !!h, ...(frist ? { frist } : {}), ueberfaellig: !!frist && Date.parse(frist) < jetzt,
      status: statusVon(!!h, change), ...(change ? { change } : {}), nichtGeprueft: k.nichtGeprueft, zuletzt: k.zuletzt,
    };
  });
  const rang = (z: UebersichtZeile) => (z.ueberfaellig ? 0 : 10) + (!z.handlungsbedarf ? 5 : 0) + STUFEN.indexOf(z.hoechste ?? 'niedrig') + (z.hoechste ? 0 : 1);
  zeilen.sort((a, b) => rang(a) - rang(b) || (a.frist ?? '9').localeCompare(b.frist ?? '9') || (b.zaehler.kritisch * 1000 + b.zaehler.hoch) - (a.zaehler.kritisch * 1000 + a.zaehler.hoch) || a.schluessel.localeCompare(b.schluessel));
  const offen = { kritisch: 0, hoch: 0, mittel: 0, niedrig: 0 } as Record<Stufe, number>;
  for (const z of zeilen) for (const s of STUFEN) offen[s] += z.zaehler[s];
  // Handlungsbedarf je Komponente nach ihrer dringendsten Stufe mit Handlungsbedarf
  const hb = { kritisch: 0, hoch: 0 };
  for (const z of zeilen) {
    if (!z.handlungsbedarf) continue;
    const rel = (je.get(z.schluessel) ?? []).map(alsTreffer).filter(handlungsbedarf);
    if (hoechste(rel) === 'kritisch') hb.kritisch++; else hb.hoch++;
  }
  const ueber = zeilen.filter(z => z.ueberfaellig).map(z => z.frist!).sort();
  const stand = komponenten.map(k => k.zuletzt).sort().at(-1);
  return {
    ...(stand ? { stand } : {}), komponenten: komponenten.length, ohneZuordnung: komponenten.filter(k => k.art === 'container' && !k.anwendung).length,
    nichtGeprueft: komponenten.filter(k => k.nichtGeprueft.length).length, offen, handlungsbedarf: hb, ueberfaellig: ueber.length, ...(ueber[0] ? { aeltesteUeberfaellig: ueber[0] } : {}),
    ampel: hb.kritisch ? 'rot' : hb.hoch ? 'gelb' : 'gruen', zeilen,
  };
}

export interface DetailTreffer extends AnsichtTreffer { basis: boolean; handlungsbedarf: boolean; frist?: string }
export const DETAIL_MAX = 500;

/** Detail einer Komponente: jede CVE mit Stufe, Frist und Handlungsbedarf; höchstens DETAIL_MAX, dringende zuerst */
export function detail(k: AnsichtKomponente, treffer: AnsichtTreffer[]): { komponente: AnsichtKomponente; treffer: DetailTreffer[]; gesamt: number; gekuerzt: boolean } {
  const offen = treffer.filter(t => !t.behobenAm && t.komponente === k.schluessel).map(t => {
    const tr = alsTreffer(t); const f = fristVon(t);
    return { ...t, basis: istBasis(t), handlungsbedarf: handlungsbedarf(tr), ...(f ? { frist: f } : {}) };
  });
  offen.sort((a, b) => Number(b.handlungsbedarf) - Number(a.handlungsbedarf) || STUFEN.indexOf(alsStufe(a.stufe)) - STUFEN.indexOf(alsStufe(b.stufe))
    || Number(!!b.kev) - Number(!!a.kev) || (b.cvss ?? 0) - (a.cvss ?? 0) || (b.epss ?? 0) - (a.epss ?? 0) || a.id.localeCompare(b.id));
  return { komponente: k, treffer: offen.slice(0, DETAIL_MAX), gesamt: offen.length, gekuerzt: offen.length > DETAIL_MAX };
}
