import { describe, it, expect, vi } from 'vitest';
import { ModelRouter, ohneHalbeZeichen, fallbackKette, ultraFaelltZurueck, istRichtlinienAblehnung } from './model-router.js';
import type { LLMProvider } from './provider.js';
import type { LLMResponse, MultiModelConfig } from '@alfred/types';

/**
 * v868 — Billing-Fehler (Guthaben/Quota) lösen den Tier-Fallback aus.
 * Vorfall 11.06.: Anthropic "credit balance is too low" (400) → sofortiger
 * throw, der vorhandene Fallback auf OpenAI wurde nie erreicht — Insight/
 * Reasoning/Summarizer fielen still aus.
 */

const CREDIT_ERROR = new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}');
const NOTFOUND_ERROR = Object.assign(new Error('404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-fable-test-gibtsnicht"}}'), { status: 404 });

function mockProvider(behavior: 'ok' | 'billing' | 'overloaded' | 'notfound', label: string): LLMProvider {
  return {
    async initialize() { /* noop */ },
    async complete(): Promise<LLMResponse> {
      if (behavior === 'billing') throw CREDIT_ERROR;
      if (behavior === 'overloaded') throw new Error('529 overloaded_error');
      if (behavior === 'notfound') throw NOTFOUND_ERROR;
      return { content: `antwort-von-${label}`, model: label, usage: { inputTokens: 1, outputTokens: 1 } } as LLMResponse;
    },
    async *stream() {
      if (behavior !== 'ok') throw behavior === 'billing' ? CREDIT_ERROR : behavior === 'notfound' ? NOTFOUND_ERROR : new Error('529 overloaded');
      yield { type: 'text', text: `stream-${label}` };
    },
    async embed() { return undefined; },
    supportsEmbeddings() { return false; },
    isAvailable() { return true; },
    getContextWindow() { return { total: 100000, maxOutput: 4096 }; },
  } as unknown as LLMProvider;
}

/** Router mit injizierten Providern (initialize() würde echte Provider bauen). */
function buildRouter(tiers: Record<string, LLMProvider>, config?: Partial<MultiModelConfig>): ModelRouter {
  const cfg = {
    default: { provider: 'openai', model: 'gpt-test' },
    fast: { provider: 'anthropic', model: 'haiku-test' },
    ...config,
  } as MultiModelConfig;
  const router = new ModelRouter(cfg);
  const providersMap = (router as unknown as { providers: Map<string, LLMProvider> }).providers;
  for (const [tier, p] of Object.entries(tiers)) providersMap.set(tier, p);
  return router;
}

// v2058 — Realfall 30.12.: itsm search_history kürzte mitten in einem Emoji → OpenAI 400 invalid_json
describe('v2058 halbe Unicode-Zeichen', () => {
  const halb = 'Lösung \u{1F527}'.slice(0, 8);
  const messages = [
    { role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'itsm', input: { query: halb, liste: [halb] } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: halb }, { type: 'text', text: 'ganz 🔧' }] },
  ];
  const fang = () => {
    const gesehen: string[] = [];
    const p = { ...mockProvider('ok', 'x'), async complete(r: unknown) { gesehen.push(JSON.stringify(r)); return { content: 'ok', model: 'x', usage: { inputTokens: 1, outputTokens: 1 } }; }, async *stream(r: unknown) { gesehen.push(JSON.stringify(r)); yield { type: 'text', text: 'x' }; } };
    return { gesehen, router: buildRouter({ default: p as unknown as LLMProvider }) };
  };
  it('bereinigt Werkzeugergebnisse und Werkzeug-Eingaben in complete() und stream()', async () => {
    const { gesehen, router } = fang();
    expect(JSON.stringify(messages)).toMatch(/\\ud83d/); // so ginge es ohne Bereinigung hinaus
    await router.complete({ messages } as never);
    for await (const _ of router.stream({ messages } as never)) { /* leeren */ }
    expect(gesehen).toHaveLength(2);
    for (const g of gesehen) { expect(g).not.toMatch(/\\ud[89a-f]/i); expect(g).toContain('Lösung \uFFFD'); expect(g).toContain('ganz 🔧'); }
  });
  it('lässt Unverändertes und Bilder als dasselbe Objekt stehen', () => {
    const heil = [{ type: 'text', text: 'ganz 🔧' }];
    const bild = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
    expect(ohneHalbeZeichen(heil)).toBe(heil);
    expect(ohneHalbeZeichen(bild)).toBe(bild);
    expect(ohneHalbeZeichen(undefined)).toBeUndefined();
  });
});

// v1248 — gestreamte Antworten werden verbucht wie complete()
describe('v1248 Stream-Kosten', () => {
  it('message_complete im Stream landet im Kostenzähler', async () => {
    const p = {
      ...mockProvider('ok', 'gpt'),
      async *stream() {
        yield { type: 'text_delta', text: 'Hal' };
        yield { type: 'text_delta', text: 'lo' };
        yield { type: 'message_complete', response: { content: 'Hallo', model: 'gpt-4o', usage: { inputTokens: 120, outputTokens: 30 }, stopReason: 'end_turn' } };
      },
    } as unknown as LLMProvider;
    const router = buildRouter({ default: p });
    const vorher = router.getCostSummary().totalInputTokens;
    let text = '';
    for await (const ev of router.stream({ messages: [{ role: 'user', content: 'hi' }] })) if (ev.type === 'text_delta') text += ev.text;
    expect(text).toBe('Hallo');
    expect(router.getCostSummary().totalInputTokens - vorher).toBe(120);
  });
});

describe('v868 ModelRouter Billing-Fallback', () => {
  it('Vorfalls-Szenario: fast (Anthropic, Guthaben leer) → Fallback auf default (OpenAI)', async () => {
    const router = buildRouter({
      fast: mockProvider('billing', 'haiku'),
      default: mockProvider('ok', 'gpt'),
    });
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }], tier: 'fast' });
    expect(res.content).toBe('antwort-von-gpt');
  });

  it('fallback-Tier (Mistral) springt ein wenn default UND fast billing-tot sind', async () => {
    const router = buildRouter({
      fast: mockProvider('billing', 'haiku'),
      default: mockProvider('billing', 'gpt'),
      fallback: mockProvider('ok', 'mistral'),
    }, { fallback: { provider: 'mistral', model: 'mistral-test' } } as Partial<MultiModelConfig>);
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }], tier: 'fast' });
    expect(res.content).toBe('antwort-von-mistral');
  });

  it('fallback-Tier wird NIE regulär geroutet (tier: fallback → default)', async () => {
    const router = buildRouter({
      default: mockProvider('ok', 'gpt'),
      fallback: mockProvider('ok', 'mistral'),
    });
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }], tier: 'fallback' as never });
    expect(res.content).toBe('antwort-von-gpt');
  });

  it('non-billing 4xx (z.B. echte invalid request ohne Guthaben-Bezug) wirft weiterhin sofort', async () => {
    const badRequest: LLMProvider = {
      ...mockProvider('ok', 'x'),
      async complete() { throw new Error('400 invalid_request_error: max_tokens exceeds model limit'); },
    } as unknown as LLMProvider;
    const router = buildRouter({ default: badRequest, fast: mockProvider('ok', 'haiku') });
    await expect(router.complete({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow('max_tokens');
  });

  it('Billing-Alert-Callback feuert mit Dedupe (1× pro Tier in 6h)', async () => {
    const alerts: Array<{ tier: string; provider: string }> = [];
    const router = buildRouter({
      fast: mockProvider('billing', 'haiku'),
      default: mockProvider('ok', 'gpt'),
    });
    router.setBillingAlertCallback((info) => alerts.push({ tier: info.tier, provider: info.provider }));
    await router.complete({ messages: [{ role: 'user', content: 'a' }], tier: 'fast' });
    await router.complete({ messages: [{ role: 'user', content: 'b' }], tier: 'fast' });
    expect(alerts.length).toBe(1); // dedupe — zweiter Fehler im 6h-Fenster alarmiert nicht erneut
    expect(alerts[0]).toEqual({ tier: 'fast', provider: 'anthropic' });
  });

  it('v869.5: DNS-/Connection-Fehler (EAI_AGAIN) löst Fallback aus (Vorfall 11.06. 23:05)', async () => {
    const dnsDead: LLMProvider = {
      ...mockProvider('ok', 'x'),
      async complete() { throw new Error('Connection error.: request to https://api.anthropic.com/v1/messages failed, reason: getaddrinfo EAI_AGAIN api.anthropic.com'); },
    } as unknown as LLMProvider;
    const router = buildRouter({ fast: dnsDead, default: mockProvider('ok', 'gpt') });
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }], tier: 'fast' });
    expect(res.content).toBe('antwort-von-gpt');
  });

  it('529/overloaded fällt weiterhin zurück (bestehendes Verhalten unverändert)', async () => {
    const router = buildRouter({
      fast: mockProvider('overloaded', 'haiku'),
      default: mockProvider('ok', 'gpt'),
    });
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }], tier: 'fast' });
    expect(res.content).toBe('antwort-von-gpt');
  });

  it('insufficient_quota (OpenAI-Wortlaut) wird als Billing erkannt', async () => {
    const quota: LLMProvider = {
      ...mockProvider('ok', 'x'),
      async complete() { throw new Error('429 You exceeded your current quota, please check your plan and billing details (insufficient_quota)'); },
    } as unknown as LLMProvider;
    const router = buildRouter({ default: quota, fast: mockProvider('ok', 'haiku') });
    const res = await router.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(res.content).toBe('antwort-von-haiku');
  });
});

/** v868.3 — Billing-Cooldown + Recovery-Entwarnung. */
describe('v868.3 Billing-Cooldown + Recovery', () => {
  /** Provider mit umschaltbarem Verhalten + Call-Zähler. */
  function togglableProvider(label: string) {
    const state = { behavior: 'ok' as 'ok' | 'billing', calls: 0 };
    const provider = {
      async initialize() { /* noop */ },
      async complete(): Promise<LLMResponse> {
        state.calls++;
        if (state.behavior === 'billing') throw CREDIT_ERROR;
        return { content: `antwort-von-${label}`, model: label, usage: { inputTokens: 1, outputTokens: 1 } } as LLMResponse;
      },
      async *stream() { yield { type: 'text', text: label }; },
      async embed() { return undefined; },
      supportsEmbeddings() { return false; },
      isAvailable() { return true; },
      getContextWindow() { return { total: 100000, maxOutput: 4096 }; },
    } as unknown as LLMProvider;
    return { provider, state };
  }

  it('Cooldown: nach Billing-Fehler wird der Primary 5 min übersprungen (kein toter 400er pro Call)', async () => {
    const fast = togglableProvider('haiku');
    fast.state.behavior = 'billing';
    const router = buildRouter({ fast: fast.provider, default: mockProvider('ok', 'gpt') });
    await router.complete({ messages: [{ role: 'user', content: 'a' }], tier: 'fast' }); // Fehler → Cooldown
    expect(fast.state.calls).toBe(1);
    const res = await router.complete({ messages: [{ role: 'user', content: 'b' }], tier: 'fast' }); // Cooldown aktiv
    expect(res.content).toBe('antwort-von-gpt');
    expect(fast.state.calls).toBe(1); // Primary NICHT erneut probiert
  });

  it('Transient (529) setzt KEINEN Cooldown — Primary wird beim nächsten Call wieder probiert', async () => {
    let calls = 0;
    const overloaded: LLMProvider = {
      ...mockProvider('ok', 'x'),
      async complete() { calls++; throw new Error('529 overloaded_error'); },
    } as unknown as LLMProvider;
    const router = buildRouter({ fast: overloaded, default: mockProvider('ok', 'gpt') });
    await router.complete({ messages: [{ role: 'user', content: 'a' }], tier: 'fast' });
    await router.complete({ messages: [{ role: 'user', content: 'b' }], tier: 'fast' });
    expect(calls).toBe(2); // jedes Mal regulär probiert — stateless wie gehabt
  });

  it('Recovery: Re-Probe nach Cooldown-Ablauf → Entwarnung + Dedupe-Reset → erneuter Ausfall alarmiert sofort', async () => {
    const fast = togglableProvider('haiku');
    fast.state.behavior = 'billing';
    const router = buildRouter({ fast: fast.provider, default: mockProvider('ok', 'gpt') });
    const alerts: Array<{ kind: string; tier: string }> = [];
    router.setBillingAlertCallback((info) => alerts.push({ kind: info.kind, tier: info.tier }));

    // 1. Ausfall → failure-Alert + Cooldown
    await router.complete({ messages: [{ role: 'user', content: 'a' }], tier: 'fast' });
    expect(alerts).toEqual([{ kind: 'failure', tier: 'fast' }]);

    // Cooldown künstlich ablaufen lassen + Provider erholt sich (User hat aufgeladen)
    (router as unknown as { billingCooldownUntil: Map<string, number> }).billingCooldownUntil.set('fast', Date.now() - 1);
    fast.state.behavior = 'ok';

    // 2. Re-Probe erfolgreich → recovered-Entwarnung
    const res = await router.complete({ messages: [{ role: 'user', content: 'b' }], tier: 'fast' });
    expect(res.content).toBe('antwort-von-haiku');
    expect(alerts).toEqual([
      { kind: 'failure', tier: 'fast' },
      { kind: 'recovered', tier: 'fast' },
    ]);

    // 3. ERNEUTER Ausfall direkt danach → alarmiert SOFORT wieder (Dedupe wurde resettet)
    fast.state.behavior = 'billing';
    await router.complete({ messages: [{ role: 'user', content: 'c' }], tier: 'fast' });
    expect(alerts).toEqual([
      { kind: 'failure', tier: 'fast' },
      { kind: 'recovered', tier: 'fast' },
      { kind: 'failure', tier: 'fast' },
    ]);
  });

  it('Fallback-Kette überspringt Tiers im Cooldown (bekannt leer)', async () => {
    const fast = togglableProvider('haiku');
    const def = togglableProvider('gpt');
    fast.state.behavior = 'billing';
    def.state.behavior = 'billing';
    const router = buildRouter(
      { fast: fast.provider, default: def.provider, fallback: mockProvider('ok', 'mistral') },
      { fallback: { provider: 'mistral', model: 'mistral-test' } } as Partial<MultiModelConfig>,
    );
    // 1. Call: fast billing → Kette: default billing → mistral ok (beide bekommen Cooldown)
    const r1 = await router.complete({ messages: [{ role: 'user', content: 'a' }], tier: 'fast' });
    expect(r1.content).toBe('antwort-von-mistral');
    const fastCalls = fast.state.calls;
    const defCalls = def.state.calls;
    // 2. Call: beide im Cooldown → direkt mistral, keine weiteren toten Versuche
    const r2 = await router.complete({ messages: [{ role: 'user', content: 'b' }], tier: 'fast' });
    expect(r2.content).toBe('antwort-von-mistral');
    expect(fast.state.calls).toBe(fastCalls);
    expect(def.state.calls).toBe(defCalls);
  });
});

describe('v1510 D6b stufen()', () => {
  it('nur Chat-Stufen mit Modell, Gründlichkeit und Verfügbarkeit (ohne embeddings/fallback)', () => {
    const r = buildRouter(
      { default: mockProvider('ok', 'gpt'), fast: mockProvider('ok', 'haiku'), strong: mockProvider('ok', 'opus'), embeddings: mockProvider('ok', 'emb'), fallback: mockProvider('ok', 'mistral') },
      { strong: { provider: 'anthropic', model: 'opus-test' } } as Partial<MultiModelConfig>,
    );
    const s = r.stufen();
    expect(s.map(x => x.stufe).sort()).toEqual(['default', 'fast', 'strong']);
    expect(s.find(x => x.stufe === 'default')).toEqual({ stufe: 'default', modell: 'gpt-test', gruendlichkeit: 'medium', verfuegbar: true });
    expect(s.find(x => x.stufe === 'strong')?.gruendlichkeit).toBe('high');
    expect(s.find(x => x.stufe === 'fast')?.gruendlichkeit).toBe('low');
  });
});

// v1922 (Spec Stufe ultra, U1)
describe('v1922 Stufe ultra', () => {
  it('ausdrücklich ultra → Fable antwortet, mit Gründlichkeit high; Anzeige-Liste enthält ultra', async () => {
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider('ok', 'fable') },
      { strong: { provider: 'anthropic', model: 'opus-test' }, ultra: { provider: 'anthropic', model: 'claude-fable-5-2' } } as Partial<MultiModelConfig>);
    const res = await r.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never);
    expect(res.content).toBe('antwort-von-fable');
    expect(r.stufen().find(x => x.stufe === 'ultra')).toEqual({ stufe: 'ultra', modell: 'claude-fable-5-2', gruendlichkeit: 'high', verfuegbar: true });
  });
  it('ultra nicht konfiguriert → strong (nicht default), mit Meldung', async () => {
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus') }, { strong: { provider: 'anthropic', model: 'opus-test' } } as Partial<MultiModelConfig>);
    const meldungen: Array<{ ziel: string; grund: string }> = [];
    r.setUltraRueckfallCallback(i => meldungen.push(i));
    const res = await r.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never);
    expect(res.content).toBe('antwort-von-opus');
    expect(meldungen).toEqual([{ ziel: 'strong', grund: 'Stufe ultra ist nicht konfiguriert' }]);
  });
  it('ultra fällt aus (Guthaben) → zuerst strong, nicht default; Meldung mit Fehlertext; auch im Stream', async () => {
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider('billing', 'fable') },
      { strong: { provider: 'anthropic', model: 'opus-test' }, ultra: { provider: 'anthropic', model: 'claude-fable-5-2' } } as Partial<MultiModelConfig>);
    const meldungen: Array<{ ziel: string; grund: string }> = [];
    r.setUltraRueckfallCallback(i => meldungen.push(i));
    const res = await r.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never);
    expect(res.content).toBe('antwort-von-opus');
    expect(meldungen[0]?.ziel).toBe('strong');
    expect(meldungen[0]?.grund).toMatch(/^Stufe ultra ausgefallen: /);
    const r2 = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider('overloaded', 'fable') },
      { strong: { provider: 'anthropic', model: 'opus-test' }, ultra: { provider: 'anthropic', model: 'claude-fable-5-2' } } as Partial<MultiModelConfig>);
    const teile: string[] = [];
    for await (const ev of r2.stream({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never)) if ((ev as { type: string; text?: string }).type === 'text') teile.push((ev as { text: string }).text);
    expect(teile).toEqual(['stream-opus']);
  });
  it('Beweis 5: ultra mit falschem Modell (404) → strong mit Meldung, auch im Stream; andere Stufen werfen 404 weiter', async () => {
    const cfg = { strong: { provider: 'anthropic', model: 'opus-test' }, ultra: { provider: 'anthropic', model: 'claude-fable-test-gibtsnicht' } } as Partial<MultiModelConfig>;
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider('notfound', 'fable') }, cfg);
    const meldungen: Array<{ ziel: string; grund: string }> = [];
    r.setUltraRueckfallCallback(i => meldungen.push(i));
    expect((await r.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never)).content).toBe('antwort-von-opus');
    expect(meldungen[0]?.ziel).toBe('strong');
    expect(meldungen[0]?.grund).toMatch(/not_found_error/);
    const teile: string[] = [];
    for await (const ev of r.stream({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never)) if ((ev as { type: string }).type === 'text') teile.push((ev as { text: string }).text);
    expect(teile).toEqual(['stream-opus']);
    const r2 = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('notfound', 'opus') }, cfg);
    await expect(r2.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'strong' } as never)).rejects.toThrow(/404/);
  });
  it('ultraFaelltZurueck: nur ultra, nie bei Abbruch durch den Owner', () => {
    expect(ultraFaelltZurueck('ultra', NOTFOUND_ERROR)).toBe(true);
    expect(ultraFaelltZurueck('strong', NOTFOUND_ERROR)).toBe(false);
    expect(ultraFaelltZurueck('ultra', Object.assign(new Error('Request was aborted.'), { name: 'AbortError' }))).toBe(false);
    expect(ultraFaelltZurueck('ultra', new Error('Request was aborted.'))).toBe(false);
  });
  it('ultra ist nie Ersatz für andere Stufen; Kette nach ultra: erst Ultra-Ersatz, dann strong (v2008)', () => {
    expect(fallbackKette('ultra')).toEqual(['ultra_fallback', 'strong', 'default', 'medium', 'fast', 'fallback']);
    for (const t of ['default', 'strong', 'medium', 'fast'] as const) { expect(fallbackKette(t)).not.toContain('ultra'); expect(fallbackKette(t)).not.toContain('ultra_fallback'); }
  });
});

// v2008 — Ultra-Ersatz eines anderen Anbieters (gpt-6.3-astra hinter claude-fable-5-2)
describe('v2008 Stufe ultra_fallback', () => {
  const cfg = { strong: { provider: 'anthropic', model: 'opus-test' }, ultra: { provider: 'anthropic', model: 'claude-fable-5-2' }, ultra_fallback: { provider: 'openai', model: 'gpt-6.3-astra' } } as Partial<MultiModelConfig>;
  const frage = { messages: [{ role: 'user', content: 'x' }], tier: 'ultra' } as never;
  it('ultra fällt aus (Guthaben, 404, Überlast) → Astra statt Opus, mit Meldung; auch im Stream', async () => {
    for (const art of ['billing', 'notfound', 'overloaded'] as const) {
      const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider(art, 'fable'), ultra_fallback: mockProvider('ok', 'astra') }, cfg);
      const meldungen: Array<{ ziel: string; grund: string }> = [];
      r.setUltraRueckfallCallback(i => meldungen.push(i));
      expect((await r.complete(frage)).content, art).toBe('antwort-von-astra');
      expect(meldungen[0]?.ziel, art).toBe('ultra_fallback');
      const teile: string[] = [];
      for await (const ev of r.stream(frage)) if ((ev as { type: string }).type === 'text') teile.push((ev as { text: string }).text);
      expect(teile.join(''), art).toBe('stream-astra');
    }
  });
  it('fällt auch der Ultra-Ersatz aus → strong', async () => {
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra: mockProvider('billing', 'fable'), ultra_fallback: mockProvider('notfound', 'astra') }, cfg);
    expect((await r.complete(frage)).content).toBe('antwort-von-opus');
  });
  it('ultra nicht konfiguriert → Ultra-Ersatz statt strong; der Ersatz wird nie direkt angesteuert', async () => {
    const r = buildRouter({ default: mockProvider('ok', 'gpt'), strong: mockProvider('ok', 'opus'), ultra_fallback: mockProvider('ok', 'astra') }, { strong: cfg.strong, ultra_fallback: cfg.ultra_fallback } as Partial<MultiModelConfig>);
    const meldungen: Array<{ ziel: string; grund: string }> = [];
    r.setUltraRueckfallCallback(i => meldungen.push(i));
    expect((await r.complete(frage)).content).toBe('antwort-von-astra');
    expect(meldungen).toEqual([{ ziel: 'ultra_fallback', grund: 'Stufe ultra ist nicht konfiguriert' }]);
    expect((await r.complete({ messages: [{ role: 'user', content: 'x' }], tier: 'ultra_fallback' } as never)).content).toBe('antwort-von-gpt');
    expect(r.stufen().map(s => s.stufe)).not.toContain('ultra_fallback');
  });
  it('ultraFaelltZurueck gilt auch für den Ersatz', () => {
    expect(ultraFaelltZurueck('ultra_fallback', NOTFOUND_ERROR)).toBe(true);
    expect(fallbackKette('ultra_fallback')).toEqual(['strong', 'default', 'medium', 'fast', 'fallback']);
  });
});

describe('v2028 Richtlinien-Ablehnung → einmal ein anderer Anbieter', () => {
  const FLAG = Object.assign(new Error('400 Invalid prompt: your prompt was flagged as potentially violating our usage policy. Please try again with a different prompt'), { status: 400 });
  const wirft = (err: Error, label: string) => {
    const z = { n: 0 };
    const p = { ...mockProvider('ok', label), async complete() { z.n++; throw err; }, async *stream() { z.n++; throw err; } } as unknown as LLMProvider;
    return { p, z };
  };
  const frage = { messages: [{ role: 'user' as const, content: 'hi' }] };

  it('Realfall 24.12.: OpenAI weist ab, Anthropic antwortet (complete und stream); gleicher Anbieter wird übersprungen', async () => {
    const a = wirft(FLAG, 'gpt'); const gleich = wirft(FLAG, 'gpt-gross');
    const router = buildRouter({ default: a.p, strong: gleich.p, fast: mockProvider('ok', 'haiku') }, { strong: { provider: 'openai', model: 'gpt-gross' } } as Partial<MultiModelConfig>);
    expect((await router.complete(frage)).content).toBe('antwort-von-haiku');
    let text = '';
    for await (const ev of router.stream(frage)) text += (ev as { text?: string }).text ?? '';
    expect(text).toBe('stream-haiku');
    expect(gleich.z.n).toBe(0);
  });

  it('lehnt auch der zweite Anbieter ab, wird kein dritter probiert; der ursprüngliche Fehler bleibt', async () => {
    const zwei = wirft(Object.assign(new Error('400 content_policy_violation'), { status: 400 }), 'opus'); const drei = wirft(FLAG, 'mistral');
    const router = buildRouter({ default: wirft(FLAG, 'gpt').p, strong: zwei.p, fallback: drei.p }, { strong: { provider: 'anthropic', model: 'opus' }, fallback: { provider: 'mistral', model: 'm' } } as Partial<MultiModelConfig>);
    await expect(router.complete(frage)).rejects.toThrow('flagged');
    await expect((async () => { for await (const _ of router.stream(frage)) { /* leer */ } })()).rejects.toThrow('flagged');
    expect(zwei.z.n).toBe(2);
    expect(drei.z.n).toBe(0);
  });

  it('erkennt nur die Richtlinien-Ablehnung, keine anderen 400er', () => {
    expect(istRichtlinienAblehnung(FLAG)).toBe(true);
    expect(istRichtlinienAblehnung(new Error("400 Invalid 'max_output_tokens'"))).toBe(false);
    expect(istRichtlinienAblehnung(new Error('500 flagged as potentially violating our usage policy'))).toBe(false);
    expect(istRichtlinienAblehnung(undefined)).toBe(false);
  });
});
