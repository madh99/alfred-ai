/**
 * Spec Schwachstellen-Überwachung Etappe A1 — ein Lauf über die gesamte Infrastruktur (Owner 25.11.: „für die komplette Infra“):
 *   Container aller Hosts: Anwendungs-Quellen (GitHub-Repo-Advisories, NVD-CPE, OSV) über die Zuordnung + Trivy-Image-Scan;
 *   Linux-Hosts (auch Proxmox-Knoten): ausstehende Sicherheitsupdates, angereichert über OSV (Debian/Ubuntu);
 *   danach EPSS und KEV je CVE, Stufe je Treffer. Gleiche Images/Versionen werden je Lauf nur einmal abgefragt.
 * Was nicht geprüft werden konnte, steht mit Grund an der Komponente; Quellenfehler im Ergebnis (nie still).
 */
import { epss, githubAdvisories, kev, nvdCpe, osv, osvKernel, osvLinux, zusammenfuehren, type Abruf, type Advisory, type EpssWert } from './quellen.js';
import { imageVersion, leseTrivy } from './trivy.js';
import { msrc, type MsKomponente, type MsSpeicher } from './microsoft.js';
import { osvBetroffene, osvPakete, type EigenesPaket } from './eigene-software.js';
import { quellpaket, type OsAngabe, type QuellListe } from './quellpakete.js';
import { ANWENDUNGEN, imageRepo, laufendeVersion } from './zuordnung.js';
import type { SbomScan } from './sbom-dienst.js';
import { hostKennung } from './sbom.js';
import { EIGENBAU_HINWEIS, stufe, type Komponente, type Treffer } from './bewertung.js';

export interface LaufDeps {
  /**
   * `amHost`: Image ist nicht über eine Registry prüfbar (Grund) — nie dort suchen, ein gleichnamiges fremdes Image wäre das falsche;
   * `eigenbau`: selbst gebaut; `versionAusTag`: Versions-Tag, der auf denselben Digest zeigt wie das laufende Image
   */
  container: Array<{ host: string; name: string; image: string; label?: string; digest?: string; versionAusTag?: string; amHost?: string; eigenbau?: boolean }>;
  /** `fehler`: Host nicht lesbar; `ohneApt`: kein apt-System; `hinweis`: Pakete gelesen, aber z. B. Container nicht */
  hosts: Array<{ host: string; os?: { id: string; version: string }; sicherheit: Array<{ paket: string; alt: string; neu: string }>; fehler?: string; ohneApt?: boolean; hinweis?: string }>;
  /** v2040 — was (noch) gar nicht geprüft wird: VMs ohne Fernzugang, Windows … — erscheint als eigene Zeile mit Grund */
  luecken?: Array<{ host: string; name: string; grund: string }>;
  /** v2043 — Windows- und SQL-Server-Stände; `fehler`: Host nicht lesbar */
  microsoft?: Array<{ host: string; name: string; anwendung: string; stand?: MsKomponente; fehler?: string }>;
  msSpeicher?: MsSpeicher;
  /** v2043 — Netzwerkgeräte über NVD (Kennungen mit Teil, z. B. o:mikrotik:routeros); ohne Version „nicht geprüft“ mit Grund */
  geraete?: Array<{ host: string; name: string; anwendung: string; version?: string; cpe: string[]; fehler?: string; /** v2059 — Produktausgabe, deren Angaben nicht gelten (sw_edition) */ ohneAusgabe?: string; erreichbar?: boolean }>;
  /** v2043 — Alfred selbst: installierte Pakete */
  eigene?: Array<{ host: string; name: string; anwendung: string; version?: string; pakete?: EigenesPaket[]; fehler?: string }>;
  /**
   * v2046 — VM-Vorlagen (Linux): Paketliste des Herausgebers zum Image-Stand. `fehler`: Liste nicht lesbar; `hinweis`: es gibt keine
   * (RPM-Familie, fremde Vorlagen). Windows-Vorlagen laufen über `microsoft`.
   */
  vorlagen?: Array<{ host: string; name: string; anwendung: string; version?: string; os?: OsAngabe; pakete?: Array<{ name: string; version: string }>; fehler?: string; hinweis?: string }>;
  /** v2046 — Zuordnung Binärpaket → Quellpaket je Ausgabe (OSV kennt nur Quellpakete); undefined = Ausgabe unbekannt */
  quellpakete?: (os: OsAngabe) => Promise<QuellListe | undefined>;
  /** v2040 — Stückliste am Host erzeugen und zentral bewerten (sbom-dienst.ts) */
  amHostScan?: { image: (host: string, container: string) => Promise<SbomScan>; host: (host: string) => Promise<SbomScan> };
  abruf: Abruf;
  /** Trivy-Scan (JSON); ohne → Images „nicht geprüft“ */
  trivy?: (ref: string) => Promise<string>;
  /** von außen erreichbar; undefined = unbekannt (keine Port-Daten) → als erreichbar gewertet und benannt (fail-closed) */
  erreichbar: (host: string, container: string) => boolean | undefined;
  /** Vorgeschichte offener Treffer je Komponente: `${id}|${paket}` → erstes Erkennen, zuletzt gespeicherte EPSS/KEV */
  erkannt?: (schluessel: string) => Map<string, Vorher>;
  githubToken?: string; nvdKey?: string;
  pause?: (ms: number) => Promise<void>;
}

export interface Vorher { erkannt: string; epss?: number; epssPerzentil?: number; kev?: string; stufe?: string; akzeptiertBis?: string }

export interface LaufErgebnis { komponenten: Komponente[]; fehler: string[]; abfragen: { github: number; nvd: number; osv: number; trivy: number; msrc: number } }

const OEKO = (os?: { id: string; version: string }) => {
  if (!os) return undefined;
  if (os.id === 'debian') return `Debian:${os.version.split('.')[0]}`;
  if (os.id === 'ubuntu') return /^\d{2}\.04$/.test(os.version) && Number(os.version.slice(0, 2)) % 2 === 0 ? `Ubuntu:${os.version}:LTS` : `Ubuntu:${os.version}`;
  return undefined;
};

export async function schwachstellenLauf(d: LaufDeps): Promise<LaufErgebnis> {
  const pause = d.pause ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const fehler: string[] = []; const abfragen = { github: 0, nvd: 0, osv: 0, trivy: 0, msrc: 0 };
  const appCache = new Map<string, Promise<{ adv: Advisory[]; fehler: string[]; ok: string[]; hinweise: string[] }>>();
  const trivyCache = new Map<string, Promise<{ treffer: Treffer[]; version?: string } | { fehler: string }>>();
  let nvdZuletzt = 0;

  // NVD ohne Schlüssel: höchstens 5 Abfragen je 30 s
  const nvdLesen = (cpe: string | string[], version: string, hinweise: string[], ohneAusgabe?: string) => nvdCpe(d.abruf, cpe, version, d.nvdKey, { hinweise, ...(ohneAusgabe ? { ohneAusgabe } : {}), warten: async () => {
    const warten = (d.nvdKey ? 700 : 6500) - (Date.now() - nvdZuletzt); if (warten > 0) await pause(warten);
    abfragen.nvd++; nvdZuletzt = Date.now();
  } });

  const anwendungsLage = (repo: string, version: string) => {
    const key = `${repo}@${version}`;
    if (!appCache.has(key)) appCache.set(key, (async () => {
      const a = ANWENDUNGEN[repo]!; const listen: Advisory[][] = []; const f: string[] = []; const ok: string[] = []; const hinweise: string[] = [];
      if (a.github) { abfragen.github++; try { listen.push(await githubAdvisories(d.abruf, a.github, version, d.githubToken)); ok.push('github'); } catch (e) { f.push((e as Error).message); } }
      if (a.cpe) { try { listen.push(await nvdLesen(a.cpe, version, hinweise)); ok.push('nvd'); } catch (e) { f.push((e as Error).message); } }
      if (a.osv) { abfragen.osv++; try { listen.push(await osv(d.abruf, a.osv.oekosystem, a.osv.paket, version.replace(/^v/i, ''))); ok.push('osv'); } catch (e) { f.push((e as Error).message); } }
      return { adv: zusammenfuehren(listen), fehler: f, ok, hinweise };
    })());
    return appCache.get(key)!;
  };

  const trivyLage = (ref: string) => {
    if (!trivyCache.has(ref)) trivyCache.set(ref, (async () => {
      abfragen.trivy++;
      try {
        const roh = await d.trivy!(ref); const v = imageVersion(roh, ref)?.version;
        return { treffer: leseTrivy(roh).treffer.map(t => ({ ...t, stufe: 'niedrig' as const, basis: true })), ...(v ? { version: v } : {}) };
      } catch (e) { return { fehler: `Trivy: ${(e as Error).message.slice(0, 200)}` }; }
    })());
    return trivyCache.get(ref)!;
  };

  const komponenten: Komponente[] = [];
  for (const c of d.container) {
    const repo = imageRepo(c.image); const app = ANWENDUNGEN[repo];
    // v2040 — erst das Image lesen: seine Metadaten liefern die Version, wenn Label und Tag keine nennen (Realfall redis:7-alpine, wordpress:latest)
    const lokal = c.amHost !== undefined;
    let bild: { treffer: Treffer[]; version?: string } | { fehler: string; ausfall: boolean };
    const bildHinweise: string[] = [];
    if (lokal) {
      if (!d.amHostScan) bild = { fehler: `Image-Scan: ${c.amHost}`, ausfall: false };
      else try {
        abfragen.trivy++;
        const s = await d.amHostScan.image(c.host, c.name); bildHinweise.push(...s.hinweise);
        bild = { treffer: s.jsons.flatMap(j => leseTrivy(j.json).treffer.map(t => ({ ...t, paket: hostKennung(t.paket), installiert: hostKennung(t.installiert, 80), stufe: 'niedrig' as const, basis: true }))) };
      } catch (e) { bild = { fehler: `Image-Scan am Host: ${(e as Error).message.slice(0, 200)}`, ausfall: true }; }
    } else if (!d.trivy) bild = { fehler: 'Trivy nicht verfügbar', ausfall: false };
    else { const b = await trivyLage(c.digest ?? c.image); bild = 'fehler' in b ? { ...b, ausfall: true } : b; }
    const version = laufendeVersion(c.image, app?.nurTag ? undefined : c.label, [c.versionAusTag, 'version' in bild ? bild.version : undefined]);
    const er = d.erreichbar(c.host, c.name);
    const k: Komponente = { schluessel: `${c.host}/${c.name}`, host: c.host, name: c.name, art: 'container', image: c.image, ...(c.digest ? { digest: c.digest } : {}), ...(version ? { version } : {}), ...(app ? { anwendung: app.name } : {}), erreichbar: er !== false, treffer: [], nichtGeprueft: [], geprueft: [], quellenFehler: false };
    if (er === undefined) k.nichtGeprueft.push('Erreichbarkeit unbekannt (keine Port-Daten) — als von außen erreichbar gewertet');
    if (app && version) {
      const r = await anwendungsLage(repo, version);
      for (const a of r.adv) k.treffer.push({ ...a, paket: app.name, installiert: version, stufe: 'niedrig' });
      for (const f of r.fehler) k.nichtGeprueft.push(`${app.name}: ${f}`);
      if (r.fehler.length) k.quellenFehler = true;
      k.nichtGeprueft.push(...r.hinweise.map(x => `${app.name}: ${x}`));
      k.geprueft.push(...r.ok);
    } else if (app) k.nichtGeprueft.push(`${app.name}: keine laufende Version (Tag ohne Version, kein Versions-Label) — nur Trivy`);
    else k.nichtGeprueft.push(c.eigenbau ? EIGENBAU_HINWEIS : 'keine Anwendungs-Zuordnung — nur Trivy');
    if (c.eigenbau) k.eigenbau = true;
    k.nichtGeprueft.push(...bildHinweise);
    if ('fehler' in bild) { k.nichtGeprueft.push(bild.fehler); if (bild.ausfall) k.quellenFehler = true; }
    else {
      k.geprueft.push('trivy');
      for (const t of bild.treffer) if (!k.treffer.some(x => (x.id === t.id || x.aliase.includes(t.id)) && x.paket === t.paket)) k.treffer.push({ ...t });
    }
    komponenten.push(k);
  }

  // Ergebnis (nicht den verschluckten Fehler) zwischenspeichern: jeder Host, der einen Fehler aus dem Speicher liest, benennt ihn selbst
  const osvCache = new Map<string, Promise<{ adv: Advisory[] } | { fehler: string }>>();
  const KERNEL_HINWEIS = 'Kernel-Lücken ohne CVSS-Wert (OSV-Kennungen) — Stufe nur aus KEV und EPSS';
  const kernelIds = new Map<string, Promise<Set<string>>>();
  /** ein Quellpaket einer Ausgabe; Ergebnis je Version nur einmal abgefragt (mehrere Hosts und Vorlagen mit demselben Stand) */
  const linuxPaket = (eco: string, paket: string, alt: string, neu?: string) => {
    const key = `${eco}|${paket}|${alt}|${neu ?? ''}`;
    if (!osvCache.has(key)) { abfragen.osv++; osvCache.set(key, (paket === 'linux' ? osvKernel(d.abruf, eco, alt, neu, kernelIds) : osvLinux(d.abruf, eco, paket, alt, neu)).then(adv => ({ adv }), e => ({ fehler: (e as Error).message }))); }
    return osvCache.get(key)!;
  };
  for (const h of d.hosts) {
    const eco = OEKO(h.os);
    const k: Komponente = { schluessel: `${h.host}/sicherheitsupdates`, host: h.host, name: 'sicherheitsupdates', art: 'host', erreichbar: false, treffer: [], nichtGeprueft: [], geprueft: [], quellenFehler: false };
    // v2040 — jeder Host behält seine Zeile: ohne ausstehende Updates „geprüft, nichts offen“, nicht lesbar mit Grund (Realfall sqllnx01,
    // seit 15.12. aus — fiel still heraus, die Zeile zeigte weiter den alten Stand). Offene Treffer bleiben dann offen (quellenFehler).
    if (h.hinweis) k.nichtGeprueft.push(h.hinweis);
    if (h.fehler) { k.nichtGeprueft.push(`Host nicht geprüft: ${h.fehler}`); k.quellenFehler = true; komponenten.push(k); continue; }
    if (h.ohneApt) { k.nichtGeprueft.push('kein apt-System — Pakete nicht geprüft'); komponenten.push(k); continue; }
    if (!h.sicherheit.length) { k.geprueft.push('osv'); komponenten.push(k); continue; }
    if (!eco) { k.nichtGeprueft.push(`System ${h.os?.id ?? '?'} ${h.os?.version ?? ''} ohne OSV-Ökosystem — ${h.sicherheit.length} Sicherheitsupdates ausstehend`); komponenten.push(k); continue; }
    // v2046 — Binärpakete auf ihre Quellpakete abbilden (libssl3t64 → openssl), je Quellpaket eine Abfrage; gezählt wird, was das
    // ausstehende Update behebt. Ohne Liste gälte jede Bibliothek als sauber → Lauf dieses Hosts ist dann unvollständig.
    let liste: QuellListe | undefined;
    try { liste = await d.quellpakete?.(h.os!); if (d.quellpakete && !liste) k.nichtGeprueft.push(`keine Paketliste für ${h.os!.id} ${h.os!.version} — Bibliotheken evtl. nicht zugeordnet`); }
    catch (e) { k.nichtGeprueft.push(`Quellpaket-Liste nicht abrufbar: ${(e as Error).message.slice(0, 160)}`); k.quellenFehler = true; }
    const quellen = new Map<string, { paket: string; alt: string; neu: string }>();
    for (const p of h.sicherheit) {
      const a = liste && quellpaket(liste, p.paket, p.alt); const n = liste && quellpaket(liste, p.paket, p.neu);
      const q = a ? { paket: a.name, alt: a.version, neu: n?.version ?? p.neu } : p;
      if (!quellen.has(q.paket)) quellen.set(q.paket, q);
    }
    for (const p of quellen.values()) {
      const r = await linuxPaket(eco, p.paket, p.alt, p.neu);
      if ('fehler' in r) { k.nichtGeprueft.push(`${p.paket}: ${r.fehler}`); k.quellenFehler = true; continue; }
      for (const a of r.adv) k.treffer.push({ ...a, paket: p.paket, installiert: p.alt, stufe: 'niedrig' });
    }
    if (k.treffer.some(t => t.paket === 'linux')) k.nichtGeprueft.push(KERNEL_HINWEIS);
    const ohneCve = [...quellen.keys()].filter(q => !k.treffer.some(t => t.paket === q));
    if (ohneCve.length && !k.quellenFehler) k.nichtGeprueft.push(`Sicherheitsupdate ausstehend, OSV nennt dazu keine CVE: ${ohneCve.slice(0, 8).join(', ')}${ohneCve.length > 8 ? ' …' : ''}`);
    if (!k.quellenFehler) k.geprueft.push('osv');
    komponenten.push(k);
  }

  // v2040 — Software außerhalb der Paketverwaltung (/opt, /usr/local, /srv) über die Stückliste des Hosts
  if (d.amHostScan) for (const h of d.hosts) {
    if (h.fehler) continue;
    const k: Komponente = { schluessel: `${h.host}/software`, host: h.host, name: 'software', art: 'host', erreichbar: false, treffer: [], nichtGeprueft: [], geprueft: [], quellenFehler: false };
    try {
      abfragen.trivy++;
      const s = await d.amHostScan.host(h.host); k.nichtGeprueft.push(...s.hinweise);
      for (const j of s.jsons) for (const { ort: innen, ...roh } of leseTrivy(j.json, undefined, true).treffer) {
        const t = { ...roh, paket: hostKennung(roh.paket), installiert: hostKennung(roh.installiert, 80) };
        // derselbe Baustein steckt oft in mehreren Programmen: je CVE und Paket eine Zeile, die Fundorte gesammelt
        const stelle = `${t.installiert} in ${innen ? `${j.ziel}/${hostKennung(innen.replace(/^\/+/, ''))}` : j.ziel}`;
        const da = k.treffer.find(x => x.id === t.id && x.paket === t.paket);
        if (!da) k.treffer.push({ ...t, installiert: stelle, stufe: 'niedrig', basis: true });
        else if (!da.installiert.split(', ').includes(stelle) && da.installiert.length < 400) da.installiert += `, ${stelle}`;
      }
      k.geprueft.push('trivy');
    } catch (e) { k.nichtGeprueft.push(`Software-Scan: ${(e as Error).message.slice(0, 200)}`); k.quellenFehler = true; }
    komponenten.push(k);
  }
  // v2043 (Etappe D) — Windows und SQL Server, Netzwerkgeräte, Alfred selbst. Fällt eine Quelle aus, bleiben offene Treffer offen.
  const zeile = (x: { host: string; name: string; anwendung: string }, version?: string): Komponente => ({ schluessel: `${x.host}/${x.name}`, host: x.host, name: x.name, art: 'host', anwendung: x.anwendung, ...(version ? { version } : {}), erreichbar: false, treffer: [], nichtGeprueft: [], geprueft: [], quellenFehler: false });
  const ausfall = (k: Komponente, grund: string) => { k.nichtGeprueft.push(grund.slice(0, 260)); k.quellenFehler = true; };
  const ms = (d.microsoft ?? []).map(m => ({ m, k: zeile(m, m.stand?.build) }));
  const lesbar = ms.filter(x => x.m.stand);
  try {
    const r = await msrc(d.abruf, lesbar.map(x => x.m.stand!), d.msSpeicher); abfragen.msrc += r.abfragen;
    lesbar.forEach(({ m, k }, i) => {
      for (const a of r.treffer[i]!) k.treffer.push({ ...a, paket: m.anwendung, installiert: m.stand!.build, stufe: 'niedrig' });
      if (r.hinweise[i]!.length) k.nichtGeprueft.push(...r.hinweise[i]!); else k.geprueft.push('msrc');
    });
  } catch (e) { for (const { k } of lesbar) ausfall(k, (e as Error).message); }
  for (const { m, k } of ms) { if (!m.stand) ausfall(k, `Stand nicht lesbar: ${m.fehler ?? 'ohne Grund'}`); komponenten.push(k); }
  for (const g of d.geraete ?? []) {
    const k = zeile(g, g.version); if (g.erreichbar) k.erreichbar = true; komponenten.push(k);
    if (!g.version || !g.cpe.length) { if (g.fehler && g.cpe.length) ausfall(k, g.fehler); else k.nichtGeprueft.push(g.fehler ?? 'keine Version bekannt'); continue; }
    try { for (const a of await nvdLesen(g.cpe, g.version, k.nichtGeprueft, g.ohneAusgabe)) k.treffer.push({ ...a, paket: g.anwendung, installiert: g.version, stufe: 'niedrig' }); k.geprueft.push('nvd'); } catch (e) { ausfall(k, (e as Error).message); }
  }
  for (const x of d.eigene ?? []) {
    const k = zeile(x, x.version); komponenten.push(k);
    if (!x.pakete) { ausfall(k, x.fehler ?? 'Paketliste nicht lesbar'); continue; }
    try {
      const r = await osvPakete(d.abruf, x.pakete); abfragen.osv += r.abfragen; k.geprueft.push('osv');
      for (const t of r.treffer) if (!k.treffer.some(y => y.id === t.id && y.paket === t.paket)) k.treffer.push({ ...t, stufe: 'niedrig' });
    } catch (e) { ausfall(k, (e as Error).message); }
  }
  // v2046 — Linux-Vorlagen: jedes Paket des Images über sein Quellpaket; wie Pakete im Container-Image bewertet (`basis`)
  for (const x of d.vorlagen ?? []) {
    const k = zeile(x, x.version); komponenten.push(k);
    if (x.fehler) { ausfall(k, x.fehler); continue; }
    const eco = OEKO(x.os);
    if (!x.pakete || !eco) { k.nichtGeprueft.push(x.hinweis ?? 'keine Paketliste zum Image'); continue; }
    try {
      const liste = await d.quellpakete?.(x.os!); if (!liste) throw new Error('keine Paketliste der Distribution');
      const q = new Map<string, EigenesPaket>(); let fremd = 0;
      for (const p of x.pakete) { const s = quellpaket(liste, p.name, p.version); if (s) q.set(`${s.name}@${s.version}`, { oekosystem: eco, ...s }); else fremd++; }
      if (fremd) k.nichtGeprueft.push(`${fremd} von ${x.pakete.length} Paketen ohne Zuordnung zu einem Quellpaket`);
      const kernel = [...q].filter(([, p]) => p.name === 'linux'); // Meta-Paket nur, wenn das Kernel-Paket selbst fehlt
      if (kernel.some(([, p]) => !p.version.endsWith('.9999'))) for (const [s, p] of kernel) if (p.version.endsWith('.9999')) q.delete(s);
      const b = await osvBetroffene(d.abruf, [...q.values()]); abfragen.osv += b.abfragen;
      for (const p of b.betroffen) {
        const r = await linuxPaket(eco, p.name, p.version); if ('fehler' in r) throw new Error(r.fehler);
        for (const a of r.adv) if (!k.treffer.some(y => y.id === a.id && y.paket === p.name)) k.treffer.push({ ...a, paket: p.name, installiert: p.version, stufe: 'niedrig', basis: true });
      }
      if (k.treffer.some(t => t.paket === 'linux')) k.nichtGeprueft.push(KERNEL_HINWEIS);
      k.geprueft.push('osv');
    } catch (e) { ausfall(k, (e as Error).message); }
  }
  for (const l of d.luecken ?? []) komponenten.push({ schluessel: `${l.host}/${l.name}`, host: l.host, name: l.name, art: 'host', erreichbar: false, treffer: [], nichtGeprueft: [l.grund], geprueft: [], quellenFehler: false });

  // EPSS + KEV je CVE, dann Stufe je Treffer; erstes Erkennen aus der Vorgeschichte
  const cves = komponenten.flatMap(k => k.treffer.flatMap(t => [t.id, ...t.aliase])).filter(x => x.startsWith('CVE-'));
  // Fail-closed: ist EPSS oder KEV nicht abrufbar, gelten die zuletzt gespeicherten Werte (nie still herabstufen), und kein Befund wird
  // in diesem Lauf als gelöst gewertet (quellenFehler an jeder Komponente)
  let epFehler = false; let kvFehler = false;
  const ep = await epss(d.abruf, cves).catch(e => { fehler.push((e as Error).message); epFehler = true; return new Map<string, EpssWert>(); });
  const kv = await kev(d.abruf).catch(e => { fehler.push((e as Error).message); kvFehler = true; return new Map<string, string>(); });
  for (const k of komponenten) {
    if (epFehler || kvFehler) { k.quellenFehler = true; k.nichtGeprueft.push(`${[epFehler ? 'EPSS' : '', kvFehler ? 'KEV' : ''].filter(Boolean).join(' und ')} nicht abrufbar — zuletzt gespeicherte Werte`); }
    const vor = d.erkannt?.(k.schluessel);
    for (const t of k.treffer) {
      const ids = [t.id, ...t.aliase];
      const alt = vor?.get(`${t.id}|${t.paket}`);
      const neuEp = ids.map(i => ep.get(i)).find(x => x !== undefined);
      const e = epFehler ? alt?.epss : neuEp?.wert;
      const p = epFehler ? alt?.epssPerzentil : neuEp?.perzentil;
      const v = kvFehler ? alt?.kev : ids.map(i => kv.get(i)).find(Boolean);
      if (e !== undefined) t.epss = e;
      if (p !== undefined) t.epssPerzentil = p;
      if (v) t.kev = v;
      t.stufe = stufe(t, k.erreichbar);
      if (alt) { t.erkannt = alt.erkannt; if (alt.akzeptiertBis) t.akzeptiertBis = alt.akzeptiertBis; } // v1982 Annahme des Owners mitnehmen
    }
  }
  return { komponenten, fehler, abfragen };
}
