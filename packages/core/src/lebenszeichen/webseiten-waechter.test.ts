import { describe, expect, it, vi } from 'vitest';
import { bewerteSeiten, oeffentlicheDomains, WebseitenWaechter, type WaechterStand } from './webseiten-waechter.js';

const T0 = Date.parse('2026-12-23T23:31:00Z');
const D = ['a.at', 'b.at', 'c.at', 'd.at'];

function welt(status: Record<string, boolean>) {
  let stand: WaechterStand = { seiten: {} };
  let min = 0;
  const texte: string[] = [];
  const o = { internet: true, zustellung: true };
  const w = new WebseitenWaechter({
    domains: async () => D,
    lade: async () => structuredClone(stand),
    speichere: async s => { stand = s; },
    zusatz: async () => 'Gerade läuft: X',
    melde: async t => { if (!o.zustellung) throw new Error('Telegram weg'); texte.push(t); },
    rufe: async domain => ({ domain, ok: status[domain] !== false, ...(status[domain] === false ? { grund: 'ECONNREFUSED' } : {}) }),
    internet: async () => o.internet,
    jetzt: () => new Date(T0 + min * 60_000),
  });
  return {
    w, texte, o,
    lauf: async (n = 1) => { for (let i = 0; i < n; i++) { await w.pruefe(); min++; } },
    alle: (ok: boolean) => { for (const d of D) status[d] = ok; },
  };
}

describe('v2021 Webseiten-Wächter', () => {
  it('Realfall 24.12.: alles weg → Alarm nach zwei Fehlversuchen, Erinnerung alle 30 min, Entwarnung mit Dauer', async () => {
    const x = welt({});
    await x.lauf();
    x.alle(false);
    await x.lauf();
    expect(x.texte).toEqual([]);
    await x.lauf();
    expect(x.texte).toHaveLength(1);
    expect(x.texte[0]).toContain('4 von 4 Webseiten');
    expect(x.texte[0]).toContain('seit 00:32');
    expect(x.texte[0]).toContain('Gerade läuft: X');
    await x.lauf(29);
    expect(x.texte).toHaveLength(1);
    await x.lauf();
    expect(x.texte).toHaveLength(2);
    expect(x.texte[1]).toContain('weiterhin');
    x.alle(true);
    await x.lauf();
    expect(x.texte[2]).toContain('Wieder erreichbar');
    expect(x.texte[2]).toContain('32 min');
  });

  it('eine einzelne Seite erst nach fünf Fehlversuchen und nur einmal; dauerhaft defekte nie', async () => {
    const s: Record<string, boolean> = { 'd.at': false };
    const x = welt(s);
    await x.lauf(20);
    expect(x.texte).toEqual([]);
    s['a.at'] = false;
    await x.lauf(4);
    expect(x.texte).toEqual([]);
    await x.lauf(200);
    expect(x.texte).toHaveLength(1);
    expect(x.texte[0]).toContain('a.at');
    expect(x.texte[0]).not.toContain('d.at');
  });

  it('ohne eigenes Internet kein Alarm; eine nicht zugestellte Meldung kommt erneut', async () => {
    const x = welt({});
    await x.lauf();
    x.alle(false);
    x.o.internet = false;
    await x.lauf(10);
    expect(x.texte).toEqual([]);
    x.o.internet = true;
    x.o.zustellung = false;
    await x.lauf(3);
    x.o.zustellung = true;
    await x.lauf();
    expect(x.texte).toHaveLength(1);
  });

  it('läuft jede Minute, startet nur einmal und hört beim Stoppen auf', async () => {
    vi.useFakeTimers();
    try {
      const x = welt({});
      x.w.starte();
      x.w.starte();
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(x.w.bericht().zaehler.laeufe).toBe(3);
      x.w.stoppe();
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(x.w.bericht()).toMatchObject({ ok: false, zaehler: { laeufe: 0 } });
    } finally { vi.useRealTimers(); }
  });

  it('Lebenszeichen: ohne gelungenen Lauf nicht ok', async () => {
    const x = welt({});
    expect(x.w.bericht().ok).toBe(false);
    await x.lauf(2);
    expect(x.w.bericht()).toMatchObject({ ok: true, zaehler: { laeufe: 2, seiten: 4, aus: 0 } });
    expect(x.w.bericht().ok).toBe(false);
  });

  it('nur öffentliche Domains; entfernte Einträge fallen weg', () => {
    expect(oeffentlicheDomains(['Lokalkraft.at', 'lokalkraft.at', 'nas.dohnal.local', '*.x.at', '10.0.0.1', 'www.linoraos.org'])).toEqual(['lokalkraft.at', 'www.linoraos.org']);
    const r = bewerteSeiten({ seiten: { 'weg.at': { warOk: true, fehl: 3, ausSeit: 'x' } } }, [{ domain: 'a.at', ok: true }], new Date(T0));
    expect(r.stand.seiten).toEqual({ 'a.at': { warOk: true, fehl: 0 } });
  });
});
