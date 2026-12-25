/**
 * Spec Schwachstellen-Überwachung §3.6, Etappe B (v1980, Owner 29.11.: „wann kommt die Übersicht in der App und im Web?“) —
 * Übersicht und Detail aus den gespeicherten Treffern, ohne Modell. Gleiche Regeln wie Befunde und Tagesdokument (bewertung.ts):
 * Zählung je CVE und Komponente, Handlungsbedarf (kritisch immer, hoch nur mit Fix, Basis ohne Fix/KEV nie), Frist ab dem ersten Erkennen.
 * Basis-Pakete sind die Treffer, die nur Trivy liefert (lauf.ts setzt `basis` genau dort).
 */
import { EIGENBAU_HINWEIS, FRIST_H, akzeptiert, handlungsbedarfOhneAnnahme, hoechste, zaehle, zielVersion, type Komponente, type Stufe, type Treffer } from './bewertung.js';

export interface AnsichtKomponente {
  id?: string; schluessel: string; host: string; name: string; art: string; image?: string; version?: string; anwendung?: string;
  erreichbar: boolean; nichtGeprueft: string[]; zuletzt: string;
}
export interface AnsichtTreffer {
  komponente: string; id: string; paket: string; installiert: string; behoben?: string; cvss?: number; vektor?: string; schwere: string; stufe: string;
  epss?: number; epssPerzentil?: number; kev?: string; titel: string; link: string; quellen: string[]; aliase: string[]; erkannt: string; behobenAm?: string;
  akzeptiertBis?: string; akzeptiertGrund?: string;
}
/** Verknüpfter Change des Befund-Problems (A2) — nur Status und Titel für die Anzeige */
export interface AnsichtChange { id: string; titel: string; status: string }

export type Status = 'offen' | 'Change geplant' | 'Change läuft' | 'akzeptiert' | 'kein Handlungsbedarf' | 'nicht geprüft';

export interface UebersichtZeile {
  id?: string; schluessel: string; host: string; name: string; art: string; anwendung?: string; version?: string; ziel?: string; erreichbar: boolean;
  zaehler: Record<Stufe, number>; hoechste?: Stufe; cvss?: number; epss?: number; kev: boolean; handlungsbedarf: boolean;
  frist?: string; ueberfaellig: boolean; status: Status; change?: AnsichtChange; nichtGeprueft: string[]; zuletzt: string;
  /** v1982 — Status „akzeptiert“: früheste Ablaufzeit und Grund der Annahme */
  akzeptiertBis?: string; akzeptiertGrund?: string;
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
  stufe: alsStufe(t.stufe), erkannt: t.erkannt, ...(istBasis(t) ? { basis: true } : {}), ...(t.akzeptiertBis ? { akzeptiertBis: t.akzeptiertBis } : {}),
} as Treffer);
const fristVon = (t: Pick<AnsichtTreffer, 'erkannt' | 'stufe'>): string | undefined => {
  const h = FRIST_H[alsStufe(t.stufe)]; const ab = Date.parse(t.erkannt);
  return h && Number.isFinite(ab) ? new Date(ab + h * 3_600_000).toISOString() : undefined;
};
const max = (xs: Array<number | undefined>) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length ? Math.max(...v) : undefined; };

/** v2040 — Hinweise, trotz denen die Komponente geprüft ist (nur eine Teilquelle fehlt) */
const TEILWEISE = /^(keine Anwendungs-Zuordnung|selbst gebautes Image|Erreichbarkeit unbekannt|Stückliste vom|Container nicht lesbar|\/\S+( |:).*nicht geprüft$)|: keine laufende Version/;
/** Ergebnis älter als der letzte Lauf → diese Komponente wurde nicht mehr erreicht */
const VERALTET_MS = 36 * 3_600_000;

function statusVon(handlung: boolean, change?: AnsichtChange, angenommen = false): Status {
  if (!handlung) return angenommen ? 'akzeptiert' : 'kein Handlungsbedarf';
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
  const handlungsbedarf = (t: Treffer) => handlungsbedarfOhneAnnahme(t) && !akzeptiert(t, jetzt);
  const je = new Map<string, AnsichtTreffer[]>();
  for (const t of treffer) { if (t.behobenAm) continue; const l = je.get(t.komponente) ?? []; l.push(t); je.set(t.komponente, l); }
  const neuester = Math.max(...komponenten.map(k => Date.parse(k.zuletzt)).filter(Number.isFinite), 0);
  const zeilen: UebersichtZeile[] = komponenten.map(k => {
    // v2040 — Realfall sqllnx01: Stand vom 15.12. sah zehn Tage lang aus wie ein aktuelles Ergebnis
    const alt = neuester - Date.parse(k.zuletzt) > VERALTET_MS;
    const nichtGeprueft = alt ? [`seit ${new Date(k.zuletzt).toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna' })} nicht mehr geprüft`, ...k.nichtGeprueft] : k.nichtGeprueft;
    const roh = je.get(k.schluessel) ?? []; const tr = roh.map(alsTreffer);
    const rel = tr.filter(handlungsbedarf); const h = hoechste(rel);
    const frist = h ? roh.filter((t, i) => rel.includes(tr[i]!) && tr[i]!.stufe === h).map(fristVon).filter((x): x is string => !!x).sort()[0] : undefined;
    const change = changes.get(`sicherheit:${k.host}:${k.name}`);
    const ziel = zielVersion(tr, k.anwendung);
    // v1982 — ohne Annahme hätte es Handlungsbedarf gegeben → Status „akzeptiert“ mit frühestem Ablauf
    const angenommen = !h ? roh.filter((t, i) => handlungsbedarfOhneAnnahme(tr[i]!) && akzeptiert(tr[i]!, jetzt)).sort((a, b) => a.akzeptiertBis!.localeCompare(b.akzeptiertBis!)) : [];
    return {
      ...(k.id ? { id: k.id } : {}), schluessel: k.schluessel, host: k.host, name: k.name, art: k.art,
      ...(k.anwendung ? { anwendung: k.anwendung } : {}), ...(k.version ? { version: k.version } : {}), ...(ziel ? { ziel } : {}),
      erreichbar: k.erreichbar, zaehler: zaehle(tr), ...(hoechste(tr) ? { hoechste: hoechste(tr)! } : {}),
      ...(max(tr.map(t => t.cvss)) !== undefined ? { cvss: max(tr.map(t => t.cvss))! } : {}), ...(max(tr.map(t => t.epss)) !== undefined ? { epss: max(tr.map(t => t.epss))! } : {}),
      kev: tr.some(t => !!t.kev), handlungsbedarf: !!h, ...(frist ? { frist } : {}), ueberfaellig: !!frist && Date.parse(frist) < jetzt,
      status: !h && !angenommen.length && !tr.length && nichtGeprueft.some(n => !TEILWEISE.test(n)) ? 'nicht geprüft' : statusVon(!!h, change, angenommen.length > 0), ...(change ? { change } : {}), nichtGeprueft, zuletzt: k.zuletzt,
      ...(angenommen[0] ? { akzeptiertBis: angenommen[0].akzeptiertBis!, akzeptiertGrund: angenommen[0].akzeptiertGrund ?? '' } : {}),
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
    nichtGeprueft: zeilen.filter(z => z.nichtGeprueft.length).length, offen, handlungsbedarf: hb, ueberfaellig: ueber.length, ...(ueber[0] ? { aeltesteUeberfaellig: ueber[0] } : {}),
    ampel: hb.kritisch ? 'rot' : hb.hoch ? 'gelb' : 'gruen', zeilen,
  };
}

export interface DetailTreffer extends AnsichtTreffer { basis: boolean; handlungsbedarf: boolean; frist?: string }
export const DETAIL_MAX = 500;

/** Detail einer Komponente: jede CVE mit Stufe, Frist und Handlungsbedarf; höchstens DETAIL_MAX, dringende zuerst */
export function detail(k: AnsichtKomponente, treffer: AnsichtTreffer[], jetzt = Date.now()): { komponente: AnsichtKomponente; treffer: DetailTreffer[]; gesamt: number; gekuerzt: boolean } {
  const offen = treffer.filter(t => !t.behobenAm && t.komponente === k.schluessel).map(t => {
    const tr = alsTreffer(t); const f = fristVon(t);
    return { ...t, basis: istBasis(t), handlungsbedarf: handlungsbedarfOhneAnnahme(tr) && !akzeptiert(tr, jetzt), ...(f ? { frist: f } : {}) };
  });
  offen.sort((a, b) => Number(b.handlungsbedarf) - Number(a.handlungsbedarf) || STUFEN.indexOf(alsStufe(a.stufe)) - STUFEN.indexOf(alsStufe(b.stufe))
    || Number(!!b.kev) - Number(!!a.kev) || (b.cvss ?? 0) - (a.cvss ?? 0) || (b.epss ?? 0) - (a.epss ?? 0) || a.id.localeCompare(b.id));
  return { komponente: k, treffer: offen.slice(0, DETAIL_MAX), gesamt: offen.length, gekuerzt: offen.length > DETAIL_MAX };
}

/** v1982 — gespeicherte Komponente als Bewertungs-Komponente (für „Change vorschlagen“ ohne neuen Lauf); nur offene Treffer */
export function alsKomponente(k: AnsichtKomponente, treffer: AnsichtTreffer[]): Komponente {
  return {
    schluessel: k.schluessel, host: k.host, name: k.name, art: k.art === 'host' ? 'host' : 'container',
    ...(k.image ? { image: k.image } : {}), ...(k.version ? { version: k.version } : {}), ...(k.anwendung ? { anwendung: k.anwendung } : {}),
    erreichbar: k.erreichbar, treffer: treffer.filter(t => !t.behobenAm && t.komponente === k.schluessel).map(alsTreffer),
    nichtGeprueft: k.nichtGeprueft, geprueft: [], quellenFehler: false, ...(k.nichtGeprueft.includes(EIGENBAU_HINWEIS) ? { eigenbau: true } : {}),
  };
}

export interface VerlaufTag { datum: string; kritisch: number; hoch: number; mittel: number }
export interface Behebungszeit { stufe: 'kritisch' | 'hoch'; anzahl: number; mittelTage?: number }
export interface Verlauf { tage: VerlaufTag[]; behebung: Behebungszeit[]; zeitraumTage: number }

/**
 * v1982 (Spec §3.6 „Verlauf als Diagramm: offene Treffer je Stufe über 90 Tage; mittlere Zeit bis zur Behebung“) — aus erkannt/behoben_am
 * der gespeicherten Treffer, ohne eigene Tabelle. Ein Tag zählt, was an seinem Ende offen war; die Stufe ist die zuletzt gespeicherte.
 * Behebungszeit: Treffer, die im Zeitraum behoben wurden (auch durch Entfernen der Komponente), Mittel von erkannt bis behoben.
 * Gezählt wie die Kennzahlen (zaehle): je Komponente und CVE einmal, mit der höchsten Stufe ihrer Zeilen (v1982 live: Zeilen gezählt ergab
 * 18 kritisch neben der Kennzahl 13). Eine CVE gilt ab ihrem ersten Erkennen als offen, bis keine ihrer Zeilen mehr offen ist.
 * Stufe niedrig wird nur mit Fix gespeichert — daher nicht im Verlauf.
 */
export function verlauf(zeilen: Array<Pick<AnsichtTreffer, 'komponente' | 'id' | 'stufe' | 'erkannt' | 'behobenAm'>>, jetzt = Date.now(), zeitraumTage = 90): Verlauf {
  // Je Komponente und CVE: offene Gruppe zählt mit der höchsten Stufe ihrer OFFENEN Zeilen (wie zaehle()), behobene mit der höchsten aller Zeilen
  const hoeher = (a: Stufe | undefined, b: Stufe): Stufe => (a === undefined || STUFEN.indexOf(b) < STUFEN.indexOf(a) ? b : a);
  const gruppen = new Map<string, { stufeAlle?: Stufe; stufeOffen?: Stufe; erkannt: string; behobenAm?: string }>();
  for (const z of zeilen) {
    const key = `${z.komponente}|${z.id}`; const s = alsStufe(z.stufe);
    const g = gruppen.get(key) ?? { erkannt: z.erkannt };
    gruppen.set(key, g);
    g.stufeAlle = hoeher(g.stufeAlle, s);
    if (z.erkannt < g.erkannt) g.erkannt = z.erkannt;
    if (!z.behobenAm) g.stufeOffen = hoeher(g.stufeOffen, s);
    else if (!g.behobenAm || z.behobenAm > g.behobenAm) g.behobenAm = z.behobenAm;
  }
  const treffer = [...gruppen.values()].map(g => (g.stufeOffen
    ? { stufe: g.stufeOffen, erkannt: g.erkannt }
    : { stufe: g.stufeAlle!, erkannt: g.erkannt, ...(g.behobenAm ? { behobenAm: g.behobenAm } : {}) }));
  const tagMs = 86_400_000;
  const heute = Math.floor(jetzt / tagMs) * tagMs;
  const erstes = treffer.map(t => Date.parse(t.erkannt)).filter(Number.isFinite).reduce((a, b) => Math.min(a, b), Infinity);
  const ab = Math.max(heute - (zeitraumTage - 1) * tagMs, Number.isFinite(erstes) ? Math.floor(erstes / tagMs) * tagMs : heute);
  const n = Math.round((heute - ab) / tagMs) + 1;
  // Differenzen je Tag: +1 am Tag des Erkennens, −1 am Tag des Behebens (am Tagesende nicht mehr offen); Treffer vor dem Zeitraum gehen in den Startwert
  const plus = { kritisch: new Array<number>(n + 1).fill(0), hoch: new Array<number>(n + 1).fill(0), mittel: new Array<number>(n + 1).fill(0) };
  const idx = (ms: number) => Math.max(0, Math.floor((ms - ab) / tagMs));
  for (const t of treffer) {
    const s = alsStufe(t.stufe); if (s === 'niedrig') continue;
    const e = Date.parse(t.erkannt); if (!Number.isFinite(e)) continue;
    const b = t.behobenAm ? Date.parse(t.behobenAm) : NaN;
    if (Number.isFinite(b) && b < ab) continue;
    const ie = idx(e); if (ie > n - 1) continue;
    plus[s][ie]! += 1;
    if (Number.isFinite(b)) { const ib = idx(b); if (ib <= n - 1) plus[s][ib]! -= 1; }
  }
  const tage: VerlaufTag[] = []; const lauf = { kritisch: 0, hoch: 0, mittel: 0 };
  for (let i = 0; i < n; i++) {
    lauf.kritisch += plus.kritisch[i]!; lauf.hoch += plus.hoch[i]!; lauf.mittel += plus.mittel[i]!;
    tage.push({ datum: new Date(ab + i * tagMs).toISOString().slice(0, 10), ...lauf });
  }
  const seit = jetzt - zeitraumTage * tagMs;
  const behebung = (['kritisch', 'hoch'] as const).map(stufe => {
    const d = treffer.filter(t => alsStufe(t.stufe) === stufe && t.behobenAm && Date.parse(t.behobenAm) >= seit)
      .map(t => (Date.parse(t.behobenAm!) - Date.parse(t.erkannt)) / tagMs).filter(x => Number.isFinite(x) && x >= 0);
    return { stufe, anzahl: d.length, ...(d.length ? { mittelTage: Math.round((d.reduce((a, b) => a + b, 0) / d.length) * 10) / 10 } : {}) };
  });
  return { tage, behebung, zeitraumTage };
}
