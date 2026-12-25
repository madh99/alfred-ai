'use client';

/**
 * v1980 — Spec Schwachstellen-Überwachung §3.6, Etappe B: Seite „Sicherheit“. Kennzahlen (offen je Stufe, Handlungsbedarf,
 * überfällig, letzter Lauf), Tabelle je Komponente mit Filter und Sortierung, Detail mit jeder CVE. Daten aus dem
 * täglichen Lauf (06:00 und nach jeder CMDB-Discovery). v1982: Verlauf (90 Tage) und mittlere Behebungszeit, im Detail
 * „Change vorschlagen“ und „akzeptieren bis …“ (jeweils mit Bestätigung).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { useConfig } from '@/context/ConfigContext';
import type { SicherheitDetail, SicherheitStufe, SicherheitUebersicht, SicherheitVerlauf, SicherheitZeile } from '@/lib/alfred-client';

const STUFEN: SicherheitStufe[] = ['kritisch', 'hoch', 'mittel', 'niedrig'];
const STUFE_FARBE: Record<SicherheitStufe, string> = {
  kritisch: 'text-red-300 bg-red-500/15 border-red-500/40',
  hoch: 'text-amber-300 bg-amber-500/15 border-amber-500/40',
  mittel: 'text-yellow-200 bg-yellow-500/10 border-yellow-500/30',
  niedrig: 'text-gray-400 bg-gray-500/10 border-gray-500/30',
};
const zeit = (iso?: string) => (iso ? new Date(iso).toLocaleString('de-AT', { timeZone: 'Europe/Vienna', dateStyle: 'short', timeStyle: 'short' }) : '—');
const prozent = (x?: number) => (x === undefined ? '—' : `${Math.round(x * 1000) / 10} %`);

type Filter = 'handlung' | 'alle' | 'ueberfaellig' | 'ungeprueft';
type Sortierung = 'dringend' | 'cvss' | 'frist' | 'host';

function Stufe({ s }: { s?: SicherheitStufe }) {
  if (!s) return <span className="text-gray-600">—</span>;
  return <span className={clsx('px-1.5 py-0.5 text-[11px] rounded border', STUFE_FARBE[s])}>{s}</span>;
}

function CvssBalken({ v }: { v?: number }) {
  if (v === undefined) return <span className="text-gray-600">—</span>;
  const farbe = v >= 9 ? 'bg-red-500' : v >= 7 ? 'bg-amber-500' : v >= 4 ? 'bg-yellow-500' : 'bg-gray-500';
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="w-12 h-1.5 rounded bg-[#222] overflow-hidden"><span className={clsx('block h-full', farbe)} style={{ width: `${Math.min(100, v * 10)}%` }} /></span>
      <span className="tabular-nums">{v.toFixed(1)}</span>
    </span>
  );
}

function Kennzahl({ titel, wert, ton }: { titel: string; wert: string | number; ton?: 'rot' | 'gelb' | 'gruen' }) {
  return (
    <div className="bg-[#111111] border border-[#1f1f1f] rounded-xl px-3 py-2 min-w-[7rem]">
      <div className="text-[11px] text-gray-500">{titel}</div>
      <div className={clsx('text-lg font-semibold tabular-nums', ton === 'rot' ? 'text-red-300' : ton === 'gelb' ? 'text-amber-300' : ton === 'gruen' ? 'text-emerald-300' : 'text-gray-200')}>{wert}</div>
    </div>
  );
}

/** v1982 — offene Treffer je Stufe über die Zeit (Linien), darunter die mittlere Zeit bis zur Behebung */
function VerlaufDiagramm({ v }: { v: SicherheitVerlauf }) {
  const B = 600; const H = 120; const n = v.tage.length;
  const max = Math.max(1, ...v.tage.map(t => Math.max(t.kritisch, t.hoch, t.mittel)));
  const x = (i: number) => (n <= 1 ? B / 2 : (i / (n - 1)) * B);
  const y = (w: number) => H - (w / max) * (H - 8);
  const linie = (k: 'kritisch' | 'hoch' | 'mittel') => v.tage.map((t, i) => `${x(i).toFixed(1)},${y(t[k]).toFixed(1)}`).join(' ');
  const serien = [{ k: 'kritisch' as const, farbe: '#f87171' }, { k: 'hoch' as const, farbe: '#fbbf24' }, { k: 'mittel' as const, farbe: '#fde047' }];
  const letzt = v.tage.at(-1);
  return (
    <section className="bg-[#111111] border border-[#1f1f1f] rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-gray-300">Verlauf offener Treffer</h2>
        <div className="flex gap-3 text-[11px]">
          {serien.map(s => <span key={s.k} className="inline-flex items-center gap-1 text-gray-400"><span className="w-3 h-0.5 inline-block" style={{ background: s.farbe }} />{s.k}{letzt ? ` ${letzt[s.k]}` : ''}</span>)}
        </div>
      </div>
      {n < 2 ? <div className="text-xs text-gray-500">Noch zu wenige Tage für einen Verlauf (Daten seit {v.tage[0]?.datum ?? '—'}).</div> : (
        <svg viewBox={`0 0 ${B} ${H}`} className="w-full h-32" preserveAspectRatio="none" role="img" aria-label="Offene Treffer je Stufe über die Zeit">
          <line x1="0" x2={B} y1={H - 0.5} y2={H - 0.5} stroke="#2a2a2a" />
          {serien.map(s => <polyline key={s.k} points={linie(s.k)} fill="none" stroke={s.farbe} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
        </svg>
      )}
      <div className="flex justify-between text-[10px] text-gray-600"><span>{v.tage[0]?.datum}</span><span>max. {max}</span><span>{letzt?.datum}</span></div>
      <div className="text-xs text-gray-400">
        Mittlere Zeit bis behoben (letzte {v.zeitraumTage} Tage, auch durch Entfernen der Komponente):{' '}
        {v.behebung.map(b => `${b.stufe} ${b.mittelTage !== undefined ? `${b.mittelTage.toLocaleString('de-AT')} Tage (${b.anzahl})` : '— (noch keine)'}`).join(' · ')}
      </div>
    </section>
  );
}

const inTagen = (n: number) => { const d = new Date(Date.now() + n * 86_400_000); return d.toISOString().slice(0, 10); };

function Detail({ id, zeile, onSchliessen, onGeaendert }: { id: string; zeile?: SicherheitZeile; onSchliessen: () => void; onGeaendert: () => void }) {
  const { client } = useConfig();
  const [d, setD] = useState<SicherheitDetail | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [nurHandlung, setNurHandlung] = useState(false);
  const [formular, setFormular] = useState<null | 'akzeptieren' | 'vorschlagen'>(null);
  const [bis, setBis] = useState(inTagen(30));
  const [grund, setGrund] = useState('');
  const [antwort, setAntwort] = useState<string | null>(null);
  const laden = useCallback(() => { setD(null); setFehler(null); client.fetchSicherheitDetail(id).then(setD, e => setFehler((e as Error).message)); }, [client, id]);
  useEffect(() => { laden(); setFormular(null); setAntwort(null); }, [laden]);
  const ausfuehren = async (body: Parameters<typeof client.sicherheitAktion>[1]) => {
    setAntwort('…');
    try { const r = await client.sicherheitAktion(id, body); setAntwort(r.text); if (r.ok) { setFormular(null); if (body.aktion === 'akzeptieren' || body.aktion === 'aufheben') { laden(); onGeaendert(); } } }
    catch (e) { setAntwort(`Fehler: ${(e as Error).message}`); }
  };
  const angenommen = d?.treffer.filter(t => t.akzeptiertBis && Date.parse(t.akzeptiertBis) > Date.now()) ?? [];
  const liste = d ? d.treffer.filter(t => !nurHandlung || t.handlungsbedarf) : [];
  return (
    <section className="bg-[#0d0d0d] border border-[#2a2a2a] rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-gray-200">{d ? `${d.komponente.host} / ${d.komponente.name}` : 'Laden…'}</h2>
          {d && (
            <div className="text-xs text-gray-500 mt-0.5">
              {d.komponente.anwendung ? `${d.komponente.anwendung} ${d.komponente.version ?? ''} · ` : ''}{d.komponente.image ? `${d.komponente.image.slice(0, 90)} · ` : ''}
              {d.komponente.erreichbar ? 'von außen erreichbar' : 'nicht von außen erreichbar'} · geprüft {zeit(d.komponente.zuletzt)}
            </div>
          )}
        </div>
        <button onClick={onSchliessen} className="text-gray-500 hover:text-gray-300 text-sm">✕</button>
      </div>
      {fehler && <div className="text-red-400 text-sm">Nicht geladen: {fehler}</div>}
      {d && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button onClick={() => setFormular(f => (f === 'vorschlagen' ? null : 'vorschlagen'))} className="px-2.5 py-1 rounded border border-blue-500/40 text-blue-300 hover:bg-blue-500/10"
              title={d.komponente.art === 'container' ? 'Alfred plant sofort einen Update-Change für diese Komponente (Zielprüfung per Trivy, dann Freigabe-Frage)' : 'Alfred plant einen Change für die Sicherheitsupdates dieses Hosts (Freigabe-Frage, nichts läuft ohne dein Ja)'}>Change vorschlagen</button>
            <button onClick={() => setFormular(f => (f === 'akzeptieren' ? null : 'akzeptieren'))} className="px-2.5 py-1 rounded border border-[#2a2a2a] text-gray-300 hover:bg-[#161616]"
              title="Offene Treffer dieser Komponente bis zu einem Datum nicht als Handlungsbedarf werten">Akzeptieren bis …</button>
            {angenommen.length > 0 && (
              <span className="text-gray-400">
                {angenommen.length} Treffer akzeptiert bis {new Date(angenommen.map(t => t.akzeptiertBis!).sort()[0]!).toLocaleDateString('de-AT', { timeZone: 'UTC' })}{angenommen[0]!.akzeptiertGrund ? ` — „${angenommen[0]!.akzeptiertGrund}“` : ''}
                <button onClick={() => void ausfuehren({ aktion: 'aufheben' })} className="ml-2 text-amber-300 hover:underline">Annahme aufheben</button>
              </span>
            )}
            {zeile?.change && <span className="text-gray-500">verknüpfter Change {zeile.change.id.slice(0, 8)} · {zeile.change.status}</span>}
          </div>
          {formular === 'vorschlagen' && (
            <div className="bg-[#111] border border-blue-500/30 rounded-lg p-3 text-xs text-gray-300 space-y-2">
              <div>Alfred prüft per Trivy, ob ein neueres Image die Lücken mit Handlungsbedarf behebt, und plant dann <b>einen</b> Change im Infrastruktur-Faden. Ausgeführt wird nichts — die Freigabe bleibt bei dir. Das Ergebnis meldet Alfred im Chat.</div>
              <div className="flex gap-2"><button onClick={() => void ausfuehren({ aktion: 'change_vorschlagen' })} className="px-2.5 py-1 rounded bg-blue-600/80 text-white hover:bg-blue-600">Ja, Change planen</button>
                <button onClick={() => setFormular(null)} className="px-2.5 py-1 rounded border border-[#2a2a2a] text-gray-400">Abbrechen</button></div>
            </div>
          )}
          {formular === 'akzeptieren' && (
            <div className="bg-[#111] border border-amber-500/30 rounded-lg p-3 text-xs text-gray-300 space-y-2">
              <div>Alle <b>{d.gesamt}</b> gerade offenen Treffer von {d.komponente.host}/{d.komponente.name} gelten bis zum Datum nicht als Handlungsbedarf (keine Befunde, keine Change-Planung). Aktiv ausgenutzte (KEV) bleiben Handlungsbedarf, neu erkannte Treffer zeigen sich wieder.</div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-gray-400">bis <input type="date" value={bis} min={inTagen(1)} max={inTagen(365)} onChange={e => setBis(e.target.value)} className="ml-1 bg-[#0d0d0d] border border-[#2a2a2a] rounded px-2 py-1 text-gray-200" /></label>
                <input value={grund} onChange={e => setGrund(e.target.value)} maxLength={300} placeholder="Grund (z. B. nur intern, kein Fix verfügbar)" className="flex-1 min-w-[14rem] bg-[#0d0d0d] border border-[#2a2a2a] rounded px-2 py-1 text-gray-200" />
              </div>
              <div className="flex gap-2"><button disabled={grund.trim().length < 3} onClick={() => void ausfuehren({ aktion: 'akzeptieren', bis, grund: grund.trim() })} className="px-2.5 py-1 rounded bg-amber-600/80 text-white hover:bg-amber-600 disabled:opacity-40">Ja, akzeptieren</button>
                <button onClick={() => setFormular(null)} className="px-2.5 py-1 rounded border border-[#2a2a2a] text-gray-400">Abbrechen</button></div>
            </div>
          )}
          {antwort && <div className="text-xs text-gray-400">{antwort}</div>}
        </div>
      )}
      {d?.planung && (
        <div className="text-xs text-gray-300 border border-[#2a2a2a] rounded px-2 py-1" title={`Stand ${zeit(d.planung.zeit)}`}>
          <span className="text-gray-500">Automatische Planung: </span>
          {{ geplant: 'geplant', ohne_wirkung: 'kein Fix beim Hersteller', ohne_change: 'Planung ohne Change', nur_auf_anforderung: 'nur auf Anforderung', nur_hauptversion: 'Fix nur mit neuer Hauptversion' }[d.planung.art]} — {d.planung.text}
          {d.planung.geprueft && <div className="text-gray-500 mt-1">Geprüft: {d.planung.geprueft}</div>}
          {/* v1994 — Owner 02.12.: Ablehnung mit beauftragbaren Wegen; Versions-/Migrationssprung ausdrücklich beauftragen */}
          {d.komponente.art === 'container' && (d.planung.art === 'ohne_change' || d.planung.art === 'nur_hauptversion') && (
            <div className="mt-2 space-y-1">
              {(d.planung.wege ?? []).map((w, i) => (
                <div key={i} className="flex items-start gap-2">
                  <button onClick={() => void ausfuehren({ aktion: 'weg_planen', weg: i })} className="shrink-0 px-2 py-0.5 rounded border border-blue-500/40 text-blue-300 hover:bg-blue-500/10"
                    title="Alfred plant genau diesen Weg als Change (Freigabe bleibt bei dir)">Weg {i + 1} planen</button>
                  <span className="text-gray-300">{w}</span>
                </div>
              ))}
              <button onClick={() => void ausfuehren({ aktion: 'migration_planen' })} className="px-2 py-0.5 rounded border border-amber-500/40 text-amber-300 hover:bg-amber-500/10"
                title="Alfred plant den Versions- bzw. Migrationssprung vollständig: Release Notes und Upgrade-Pfad, Dump und Snapshot, Kompatibilität, Abnahme mit Daten-Check, Rückweg — Freigabe bleibt bei dir">Migration planen</button>
            </div>
          )}
        </div>
      )}
      {d && d.komponente.nichtGeprueft.length > 0 && (
        <ul className="text-xs text-amber-200/80 list-disc pl-4">{d.komponente.nichtGeprueft.map(n => <li key={n}>{n}</li>)}</ul>
      )}
      {d && (
        <>
          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input type="checkbox" checked={nurHandlung} onChange={e => setNurHandlung(e.target.checked)} /> nur mit Handlungsbedarf
            <span className="text-gray-600">· {d.gesamt} offene Treffer{d.gekuerzt ? `, die ${d.treffer.length} dringendsten gezeigt` : ''}</span>
          </label>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-gray-500 text-left">
                <tr><th className="py-1 pr-2">CVE</th><th className="pr-2">Stufe</th><th className="pr-2">Paket</th><th className="pr-2">installiert → behoben</th><th className="pr-2">CVSS</th><th className="pr-2">EPSS</th><th className="pr-2">KEV</th><th className="pr-2">Frist</th></tr>
              </thead>
              <tbody>
                {liste.map(t => (
                  <tr key={`${t.id}|${t.paket}`} className="border-t border-[#1a1a1a] align-top">
                    <td className="py-1 pr-2">
                      {t.link ? <a href={t.link} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">{t.id}</a> : t.id}
                      {t.aliase.length > 0 && <div className="text-[10px] text-gray-600">{t.aliase.slice(0, 3).join(', ')}</div>}
                      <div className="text-[11px] text-gray-400 max-w-md">{t.titel}</div>
                    </td>
                    <td className="pr-2"><Stufe s={t.stufe} />{t.handlungsbedarf && <div className="text-[10px] text-red-300 mt-0.5">Handlungsbedarf</div>}{t.akzeptiertBis && Date.parse(t.akzeptiertBis) > Date.now() && <div className="text-[10px] text-gray-500 mt-0.5">akzeptiert bis {new Date(t.akzeptiertBis).toLocaleDateString('de-AT', { timeZone: 'UTC' })}</div>}</td>
                    <td className="pr-2 text-gray-300">{t.paket}{t.basis && d.komponente.art === 'container' && <div className="text-[10px] text-gray-500">Basis-Image</div>}</td>
                    <td className="pr-2 text-gray-300">{t.installiert} → {t.behoben ?? <span className="text-gray-500">kein Fix</span>}</td>
                    <td className="pr-2"><CvssBalken v={t.cvss} />{t.vektor && <div className="text-[10px] text-gray-600 break-all max-w-[12rem]">{t.vektor}</div>}</td>
                    <td className="pr-2 tabular-nums text-gray-300" title={t.epssPerzentil !== undefined ? `höher als ${Math.round(t.epssPerzentil * 1000) / 10} % aller CVEs` : undefined}>{prozent(t.epss)}{t.epssPerzentil !== undefined && <span className="text-gray-500"> · Perzentil {Math.round(t.epssPerzentil * 100)}</span>}</td>
                    <td className="pr-2">{t.kev ? <span className="text-red-300">ja ({t.kev})</span> : <span className="text-gray-600">—</span>}</td>
                    <td className="pr-2 text-gray-400">{t.frist ? zeit(t.frist) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export function SicherheitPage() {
  const { client } = useConfig();
  const [u, setU] = useState<SicherheitUebersicht | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('handlung');
  const [sort, setSort] = useState<Sortierung>('dringend');
  const [suche, setSuche] = useState('');
  const [offen, setOffen] = useState<string | null>(null);
  const [laufText, setLaufText] = useState<string | null>(null);
  const pruefen = async () => {
    setLaufText('…');
    try { setLaufText((await client.sicherheitPruefen()).text); } catch (e) { setLaufText(`Nicht gestartet: ${(e as Error).message}`); }
  };

  const laden = useCallback(async () => {
    try { setU(await client.fetchSicherheit()); setFehler(null); } catch (e) { setFehler((e as Error).message); }
  }, [client]);
  useEffect(() => { void laden(); }, [laden]);

  const zeilen = useMemo(() => {
    if (!u) return [] as SicherheitZeile[];
    const q = suche.trim().toLowerCase();
    const l = u.zeilen.filter(z => (filter === 'alle' || (filter === 'handlung' ? z.handlungsbedarf : filter === 'ungeprueft' ? z.status === 'nicht geprüft' : z.ueberfaellig))
      && (!q || `${z.host} ${z.name} ${z.anwendung ?? ''}`.toLowerCase().includes(q)));
    if (sort === 'cvss') return [...l].sort((a, b) => (b.cvss ?? -1) - (a.cvss ?? -1));
    if (sort === 'frist') return [...l].sort((a, b) => (a.frist ?? '9').localeCompare(b.frist ?? '9'));
    if (sort === 'host') return [...l].sort((a, b) => a.host.localeCompare(b.host) || a.name.localeCompare(b.name));
    return l; // Server-Reihenfolge: überfällig, Handlungsbedarf, Frist
  }, [u, filter, sort, suche]);

  const chip = (f: Filter, text: string) => (
    <button onClick={() => setFilter(f)} className={clsx('px-2.5 py-1 text-xs rounded-full border', filter === f ? 'border-blue-500/50 bg-blue-500/10 text-blue-300' : 'border-[#2a2a2a] text-gray-400 hover:text-gray-200')}>{text}</button>
  );

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-gray-200">🛡️ Sicherheit</h1>
        <div className="flex items-center gap-2">
          {laufText && <span className="text-xs text-gray-500">{laufText}</span>}
          <button onClick={() => void pruefen()} title="Schwachstellen-Lauf sofort starten (dauert einige Minuten)" className="px-2.5 py-1 text-xs rounded border border-blue-500/40 text-blue-300 hover:bg-blue-500/10">Jetzt prüfen</button>
          <button onClick={() => laden()} className="px-2.5 py-1 text-xs rounded border border-[#1f1f1f] text-gray-500 hover:text-gray-300">Aktualisieren</button>
        </div>
      </div>
      <div className="text-xs text-gray-500">Bekannte Schwachstellen (CVE) in Containern und Hosts. Geprüft täglich um 06:00 und nach jeder Bestandsaufnahme. Handlungsbedarf: kritisch immer, hoch nur mit verfügbarem Fix.</div>

      {fehler ? <div className="text-red-400 text-sm">Nicht geladen: {fehler}</div> : !u ? <div className="text-gray-500 text-sm">Laden…</div> : (
        <>
          <div className="flex flex-wrap gap-2">
            <Kennzahl titel="Lage" wert={u.ampel === 'rot' ? 'kritisch' : u.ampel === 'gelb' ? 'hoch' : 'ok'} ton={u.ampel} />
            <Kennzahl titel="Handlungsbedarf kritisch" wert={u.handlungsbedarf.kritisch} ton={u.handlungsbedarf.kritisch ? 'rot' : undefined} />
            <Kennzahl titel="Handlungsbedarf hoch" wert={u.handlungsbedarf.hoch} ton={u.handlungsbedarf.hoch ? 'gelb' : undefined} />
            <Kennzahl titel="Frist überschritten" wert={u.ueberfaellig} ton={u.ueberfaellig ? 'rot' : undefined} />
            {STUFEN.map(s => <Kennzahl key={s} titel={`offen ${s}`} wert={u.offen[s]} />)}
            <Kennzahl titel="Komponenten" wert={u.komponenten} />
          </div>
          <div className="text-xs text-gray-500">
            Letzter Lauf {zeit(u.stand)}{u.aeltesteUeberfaellig ? ` · älteste überschrittene Frist ${zeit(u.aeltesteUeberfaellig)}` : ''} · {u.ohneZuordnung} Container ohne Anwendungs-Zuordnung (nur Trivy) · {u.nichtGeprueft} mit Prüflücken
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {chip('handlung', `Handlungsbedarf (${u.zeilen.filter(z => z.handlungsbedarf).length})`)}
            {chip('ueberfaellig', `Frist überschritten (${u.ueberfaellig})`)}
            {chip('ungeprueft', `Nicht geprüft (${u.zeilen.filter(z => z.status === 'nicht geprüft').length})`)}
            {chip('alle', `Alle (${u.zeilen.length})`)}
            <select value={sort} onChange={e => setSort(e.target.value as Sortierung)} className="ml-2 bg-[#111] border border-[#2a2a2a] rounded px-2 py-1 text-xs text-gray-300">
              <option value="dringend">nach Dringlichkeit</option><option value="cvss">nach CVSS</option><option value="frist">nach Frist</option><option value="host">nach Host</option>
            </select>
            <input value={suche} onChange={e => setSuche(e.target.value)} placeholder="Host, Container, Anwendung …" className="ml-2 bg-[#111] border border-[#2a2a2a] rounded px-2 py-1 text-xs text-gray-300 w-56" />
          </div>

          {u.verlauf && <VerlaufDiagramm v={u.verlauf} />}

          {offen && <Detail id={offen} zeile={u.zeilen.find(z => z.id === offen)} onSchliessen={() => setOffen(null)} onGeaendert={() => void laden()} />}

          {zeilen.length === 0 ? <div className="py-6 text-sm text-gray-500">Keine Komponenten in dieser Auswahl.</div> : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-gray-500 text-left">
                  <tr><th className="py-1 pr-2">Komponente</th><th className="pr-2">Version → behoben</th><th className="pr-2">Stufe</th><th className="pr-2">offen (k/h/m)</th><th className="pr-2">CVSS</th><th className="pr-2">EPSS</th><th className="pr-2">KEV</th><th className="pr-2">außen</th><th className="pr-2">Frist</th><th className="pr-2">Status</th></tr>
                </thead>
                <tbody>
                  {zeilen.map(z => (
                    <tr key={z.schluessel} onClick={() => z.id && setOffen(o => (o === z.id ? null : z.id!))}
                      className={clsx('border-t border-[#1a1a1a] cursor-pointer hover:bg-[#141414]', offen === z.id && 'bg-[#141414]')}>
                      <td className="py-1.5 pr-2"><div className="text-gray-200">{z.name}</div><div className="text-[10px] text-gray-500">{z.host}{z.anwendung ? ` · ${z.anwendung}` : ''}</div></td>
                      <td className="pr-2 text-gray-300">{z.version ?? '—'}{z.ziel ? ` → ${z.ziel}` : ''}</td>
                      <td className="pr-2"><Stufe s={z.hoechste} /></td>
                      <td className="pr-2 tabular-nums text-gray-300">{z.zaehler.kritisch}/{z.zaehler.hoch}/{z.zaehler.mittel}</td>
                      <td className="pr-2"><CvssBalken v={z.cvss} /></td>
                      <td className="pr-2 tabular-nums text-gray-300">{prozent(z.epss)}</td>
                      <td className="pr-2">{z.kev ? <span className="text-red-300">ja</span> : <span className="text-gray-600">—</span>}</td>
                      <td className="pr-2">{z.erreichbar ? <span className="text-amber-300">ja</span> : <span className="text-gray-600">nein</span>}</td>
                      <td className={clsx('pr-2', z.ueberfaellig ? 'text-red-300' : 'text-gray-400')}>{z.frist ? zeit(z.frist) : '—'}</td>
                      <td className="pr-2 text-gray-300">{z.status === 'akzeptiert' && z.akzeptiertBis ? `akzeptiert bis ${new Date(z.akzeptiertBis).toLocaleDateString('de-AT', { timeZone: 'UTC' })}` : z.status}{z.change && <div className="text-[10px] text-gray-500">{z.change.id.slice(0, 8)} · {z.change.status}</div>}{z.status === 'akzeptiert' && z.akzeptiertGrund && <div className="text-[10px] text-gray-500">{z.akzeptiertGrund}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
