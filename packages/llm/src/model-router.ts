import type {
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  ModelTier,
  MultiModelConfig,
} from '@alfred/types';
import { LLMProvider } from './provider.js';
import type { ContextWindow, EmbeddingResult } from './provider.js';
import { createLLMProvider } from './provider-factory.js';
import { TokenCostTracker } from './token-costs.js';
import { aktuellerUltraAusloeser, ULTRA_OHNE_AUSLOESER } from './ultra-grund.js';
import type { TokenCostSummary, UsagePersistFn } from './token-costs.js';

const TIERS: ModelTier[] = ['default', 'strong', 'ultra', 'ultra_fallback', 'medium', 'fast', 'embeddings', 'local', 'fallback'];

/** v868 — Payload des Billing-Alert-Callbacks (Owner-Benachrichtigung).
 *  v868.3 — kind: 'failure' (Guthaben/Quota-Fehler) | 'recovered' (Entwarnung). */
/** v1162 — Jarvis Schicht 0: Puls-Ereignis je Tier (Erfolg oder klassifizierter Fehler). */
export type PulsFehlerKlasse = 'billing' | 'auth' | 'rate' | 'netz' | 'modell' | 'anfrage' | 'unbekannt';

/**
 * v1301 — Realfall 08.10.: die Probe schickte maxTokens 5; die OpenAI-Responses-API verlangt max_output_tokens ≥ 16
 * („400 Invalid 'max_output_tokens' … got 5"). Tier default galt ab 06:55 als gestört (Klasse „unbekannt"), der Wächter
 * warnte um 08:05 „nicht erreichbar (unbekannt)" — das echte Guthaben-Ende kam erst 09:14. 16 ist das kleinste Maximum,
 * das alle Anbieter annehmen.
 */
export const PROBE_MAX_TOKENS = 16;
export interface PulsEreignis {
  art: 'erfolg' | 'fehler';
  tier: ModelTier;
  provider: string;
  model: string;
  klasse?: PulsFehlerKlasse;
  fehler?: string;
}

export interface BillingAlertInfo {
  kind: 'failure' | 'recovered';
  tier: ModelTier;
  provider: string;
  model: string;
  message: string;
}

/** v868.3 — Billing-Cooldown: nach einem Guthaben-Fehler wird der Primary des
 *  Tiers 5 min übersprungen (direkt Fallback-Kette) — ein leeres Guthaben heilt
 *  nicht in Sekunden. Danach automatischer Re-Probe; Erfolg → Entwarnung +
 *  kompletter Reset (auch des Alert-Dedupe-Fensters, damit ein ERNEUTER Ausfall
 *  sofort wieder alarmiert). Bewusst NUR für Billing — 529/Transient bleiben
 *  stateless (SDK-Retries gelingen dort meist, ein Breaker würde Qualität kosten). */
const BILLING_COOLDOWN_MS = 5 * 60_000;

/** v868 — Fallback-Reihenfolge: 'fallback' (Notfall-Provider, z.B. Mistral)
 *  steht bewusst am ENDE — er springt nur ein wenn alle regulären Tiers
 *  ausgefallen sind. 'fallback' wird nie regulär geroutet (resolve() kennt
 *  ihn nicht als Request-Tier-Ziel; er lebt nur in dieser Kette). */
/** v1345 — Zeitmessung eines Stream-Aufrufs: Start und Zeit bis zum ersten Ereignis. */
interface StreamUhr { start: number; erstesMs?: number }

const FALLBACK_ORDER: ModelTier[] = ['default', 'strong', 'medium', 'fast', 'fallback'];

/**
 * v1922 (Spec Stufe ultra, U1) — Kette nach einem Ausfall: ultra fällt zuerst auf strong (gleiche Güteklasse), erst dann default usw.;
 * ultra selbst ist nie Ersatz für eine andere Stufe (doppelter Preis, nur auf Auslöser).
 */
/**
 * Spec Stufe ultra U1/Beweis 5 — ultra ist eine optionale Zusatzstufe: Jeder Fehler (auch 4xx wie „Modell nicht gefunden“,
 * abgelaufener Zugang, unbekannter Parameter) fällt auf strong zurück, statt die Anfrage scheitern zu lassen. Ausgenommen ist
 * nur ein Abbruch durch den Owner. Andere Stufen behalten die bisherige Regel (nur Netz, 5xx, 429, Guthaben).
 */
export function ultraFaelltZurueck(tier: ModelTier, err: unknown): boolean {
  if (tier !== 'ultra' && tier !== 'ultra_fallback') return false; // v2008 — der Ersatz ist ebenso optional
  const e = err as { name?: string; message?: string } | undefined;
  if (e?.name === 'AbortError' || /\babort(ed)?\b/i.test(String(e?.message ?? ''))) return false;
  return true;
}

/**
 * v2028 — der Anbieter hat die Anfrage als möglichen Regelverstoß abgewiesen (HTTP 400, kein Ausfall). Realfall 24.12.: ein
 * harmloser Prüfauftrag endete mit „your prompt was flagged as potentially violating our usage policy“ und der Lauf brach ab.
 */
export function istRichtlinienAblehnung(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; code?: string; message?: string } | undefined;
  const msg = String(e?.message ?? '').toLowerCase();
  if ((e?.status ?? e?.statusCode) !== 400 && !/\b400\b/.test(msg)) return false;
  return e?.code === 'content_policy_violation' || msg.includes('content_policy_violation') || /flagged as potentially violating (our|the) usage polic/.test(msg);
}

export function fallbackKette(failedTier: ModelTier): ModelTier[] {
  // v2008 — zuerst der eigene Ultra-Ersatz (anderer Anbieter, gleiche Güteklasse), dann strong
  if (failedTier === 'ultra') return ['ultra_fallback', 'strong', ...FALLBACK_ORDER.filter(t => t !== 'strong')];
  // v2008 — fällt der Ultra-Ersatz selbst aus (nur erreichbar, wenn ultra nicht konfiguriert ist), weiter wie bei ultra
  if (failedTier === 'ultra_fallback') return ['strong', ...FALLBACK_ORDER.filter(t => t !== 'strong')];
  return FALLBACK_ORDER.filter(t => t !== failedTier);
}

/** v1922 — Meldung, wenn eine ultra-Anfrage nicht auf ultra lief (nicht konfiguriert oder ausgefallen) */
export interface UltraRueckfallInfo { ziel: ModelTier; grund: string }

/** Spec Stufe ultra U3 — ein verbuchter Aufruf, der ultra angefordert hat (stufe = tatsächlich gelaufene Stufe) */
export interface UltraNutzung { grund: string; ort?: string; stufe: ModelTier; modell: string; inputTokens: number; outputTokens: number; kostenUsd: number }

/**
 * Default reasoning_effort per tier — only applied when the underlying model is a
 * reasoning model (gpt-5.5, o-series). Chat models and non-OpenAI providers ignore it.
 *
 * Rationale: reasoning tokens are billed as output ($30/M for gpt-5.5), so calls that
 * don't need deep thinking should use 'low' to save real money.
 */
const TIER_DEFAULT_EFFORT: Partial<Record<ModelTier, 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'>> = {
  fast: 'low',
  medium: 'medium', // v979 — nur relevant, wenn medium auf ein Reasoning-Modell zeigt
  default: 'medium',
  strong: 'high',
  ultra: 'high', // v1922 (Spec Stufe ultra, O2) — max nur bei ausdrücklicher Wahl
  ultra_fallback: 'high', // v2008 — gleiche Gründlichkeit wie ultra
};

const HALBE_ZEICHEN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** v2058 — ersetzt halbe Unicode-Zeichen in allen Texten, auch in Blöcken und Werkzeug-Eingaben. Unveränderte Teile bleiben dasselbe Objekt; Bilddaten (base64) bleiben unberührt. */
export function ohneHalbeZeichen<T>(wert: T): T {
  if (typeof wert === 'string') return wert.replace(HALBE_ZEICHEN, '\uFFFD') as T;
  if (Array.isArray(wert)) {
    const neu = wert.map(x => ohneHalbeZeichen(x) as unknown);
    return (neu.some((x, i) => x !== wert[i]) ? neu : wert) as T;
  }
  if (wert && typeof wert === 'object') {
    if (Object.getPrototypeOf(wert) !== Object.prototype || (wert as { type?: unknown }).type === 'image') return wert;
    let geaendert = false;
    const neu = Object.entries(wert).map(([k, v]) => {
      const k2 = ohneHalbeZeichen(k), v2 = ohneHalbeZeichen(v as unknown);
      if (k2 !== k || v2 !== v) geaendert = true;
      return [k2, v2] as const;
    });
    return (geaendert ? Object.fromEntries(neu) : wert) as T;
  }
  return wert;
}

/** Minimal logger interface to avoid hard pino dependency. */
interface RouterLogger {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  debug(obj: Record<string, unknown>, msg: string): void;
}

/**
 * Routes LLM requests to different providers based on the requested tier.
 * Extends LLMProvider so it can be used as a drop-in replacement everywhere.
 */
export class ModelRouter extends LLMProvider {
  private readonly providers = new Map<ModelTier, LLMProvider>();
  private readonly multiConfig: MultiModelConfig;
  private readonly logger?: RouterLogger;
  private readonly costTracker = new TokenCostTracker();

  constructor(config: MultiModelConfig, logger?: RouterLogger) {
    super(config.default);
    this.multiConfig = config;
    this.logger = logger;
  }

  async initialize(): Promise<void> {
    for (const tier of TIERS) {
      const tierConfig = this.multiConfig[tier];
      if (tierConfig) {
        const provider = createLLMProvider(tierConfig);
        await provider.initialize();
        this.providers.set(tier, provider);
        this.logger?.info(
          { tier, provider: tierConfig.provider, model: tierConfig.model },
          'LLM tier initialized',
        );
      }
    }
    if (!this.providers.has('default')) {
      throw new Error(
        'ModelRouter: no "default" tier configured. ' +
        `Available tiers: [${[...this.providers.keys()].join(', ')}]`,
      );
    }
  }

  private resolve(tier?: ModelTier): { provider: LLMProvider; resolvedTier: ModelTier } {
    // v868 — 'fallback' ist kein reguläres Routing-Ziel (nur Notfall-Kette)
    if (tier && tier !== 'fallback' && tier !== 'ultra_fallback' && this.providers.has(tier)) {
      return { provider: this.providers.get(tier)!, resolvedTier: tier };
    }
    // v2008 — ultra nicht konfiguriert, aber ein Ultra-Ersatz → der Ersatz (gleiche Güteklasse), mit Meldung
    if (tier === 'ultra' && this.providers.has('ultra_fallback')) {
      this.meldeUltraRueckfall('ultra_fallback', 'Stufe ultra ist nicht konfiguriert');
      return { provider: this.providers.get('ultra_fallback')!, resolvedTier: 'ultra_fallback' };
    }
    // v1922 (Spec Stufe ultra, U1) — ultra nicht konfiguriert → strong statt default, mit Meldung
    if (tier === 'ultra' && this.providers.has('strong')) {
      this.meldeUltraRueckfall('strong', 'Stufe ultra ist nicht konfiguriert');
      return { provider: this.providers.get('strong')!, resolvedTier: 'strong' };
    }
    if (tier === 'ultra') this.meldeUltraRueckfall('default', 'Stufe ultra und strong sind nicht konfiguriert');
    const defaultProvider = this.providers.get('default');
    if (!defaultProvider) {
      throw new Error(
        'ModelRouter: no "default" tier available. Was initialize() called?',
      );
    }
    return { provider: defaultProvider, resolvedTier: 'default' };
  }

  /**
   * Strip unpaired Unicode surrogates that cause JSON serialization errors in API requests.
   * v2058 — auch in Inhaltsblöcken: Werkzeugergebnisse werden oft nach Zeichenzahl gekürzt, dabei zerfällt ein Emoji in zwei Hälften.
   * Realfall 30.12.: itsm search_history kürzte mitten in einem Emoji, OpenAI wies die ganze Anfrage ab (400 invalid_json).
   */
  private sanitizeRequest(request: LLMRequest): LLMRequest {
    return {
      ...request,
      system: ohneHalbeZeichen(request.system),
      messages: request.messages.map(m => ({ ...m, content: ohneHalbeZeichen(m.content) })),
    };
  }

  /** Apply the tier's default reasoning_effort if the caller didn't set one explicitly. */
  private withTierEffort(request: LLMRequest, tier: ModelTier): LLMRequest {
    if (request.reasoningEffort) return request;
    const tierEffort = TIER_DEFAULT_EFFORT[tier];
    if (!tierEffort) return request;
    return { ...request, reasoningEffort: tierEffort };
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const sanitized = this.sanitizeRequest(request);
    const { provider, resolvedTier } = this.resolve(sanitized.tier);
    const tierConfig = this.multiConfig[resolvedTier];
    const withEffort = this.withTierEffort(sanitized, resolvedTier);
    this.logger?.debug(
      { requestedTier: sanitized.tier ?? 'default', resolvedTier, model: tierConfig?.model },
      'LLM routing request',
    );
    // v868.3 — Billing-Cooldown: Primary für 5 min überspringen statt pro Call
    // einen toten 400er zu produzieren. Nach Ablauf automatischer Re-Probe.
    if (this.isInBillingCooldown(resolvedTier)) {
      this.logger?.info({ tier: resolvedTier }, 'v868.3 billing-cooldown aktiv — Primary übersprungen, Fallback-Kette');
      return this.completeWithFallback(withEffort, resolvedTier, new Error(`Tier "${resolvedTier}" im Billing-Cooldown (Guthaben/Quota-Fehler vor < 5 min)`));
    }
    try {
      const response = await this.executeComplete(provider, resolvedTier, withEffort);
      // v868.3 — Re-Probe erfolgreich → Entwarnung + Reset (inkl. Alert-Dedupe)
      this.maybeNotifyRecovery(resolvedTier);
      this.meldePuls('erfolg', resolvedTier);
      return response;
    } catch (err) {
      this.meldePuls('fehler', resolvedTier, err);
      // v868 — Billing-Fehler (Guthaben leer, Quota erschöpft) lösen jetzt
      // ebenfalls den Tier-Fallback aus. Vorher: 400 → sofort throw, der
      // Fallback-Code eine Zeile darunter wurde nie erreicht — beim
      // Anthropic-Guthaben-Vorfall 11.06. fielen dadurch Insight/Reasoning/
      // Summarizer aus, obwohl OpenAI als default-Tier verfügbar war.
      const billing = this.isBillingError(err);
      if (billing) this.registerBillingFailure(resolvedTier, err);
      if (!billing && !this.isRetryableError(err) && !istRichtlinienAblehnung(err) && !ultraFaelltZurueck(resolvedTier, err)) throw err;
      this.logger?.warn(
        { err, tier: resolvedTier, billing },
        billing ? 'Provider billing failure (credit/quota), attempting fallback' : 'Provider failed, attempting fallback',
      );
      return this.completeWithFallback(withEffort, resolvedTier, err);
    }
  }

  /** v868 — Guthaben-/Quota-Fehler: nicht retrybar beim selben Provider,
   *  aber ein ANDERER Provider kann übernehmen. */
  private isBillingError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const msg = err.message.toLowerCase();
    return msg.includes('credit balance is too low') ||
      msg.includes('insufficient_quota') ||
      msg.includes('insufficient credits') ||
      msg.includes('exceeded your current quota') ||
      // v1164 — OpenAI seit 2026: „429 You have no credits remaining. Add credits
      // to continue using the API …" — lief als Rate-Limit durch: kein Cooldown,
      // jeder Call erst gegen den toten Primary, Puls-Klasse „rate" statt „billing".
      msg.includes('no credits remaining') ||
      msg.includes('add credits to continue') ||
      msg.includes('billing') && msg.includes('error');
  }

  /** v1162 — Puls-Callback: jeder Erfolg/Fehler je Tier geht an den Provider-Puls. */
  private pulsCallback?: (ev: PulsEreignis) => void;
  setPulsCallback(cb: (ev: PulsEreignis) => void): void { this.pulsCallback = cb; }

  private meldePuls(art: 'erfolg' | 'fehler', tier: ModelTier, err?: unknown): void {
    if (!this.pulsCallback) return;
    const cfg = this.multiConfig[tier];
    try {
      this.pulsCallback({
        art, tier, provider: cfg?.provider ?? 'unknown', model: cfg?.model ?? 'unknown',
        ...(art === 'fehler' ? { klasse: this.klassifiziereFehler(err), fehler: ((err as Error)?.message ?? String(err)).slice(0, 300) } : {}),
      });
    } catch { /* Puls darf nichts brechen */ }
  }

  /** v1162 — deterministische Fehlerklasse für den Degradations-Wächter. */
  klassifiziereFehler(err: unknown): PulsFehlerKlasse {
    if (this.isBillingError(err)) return 'billing';
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    const status = (err as Record<string, unknown>)?.status ?? (err as Record<string, unknown>)?.statusCode;
    if (status === 401 || status === 403 || msg.includes('401') || msg.includes('403') || msg.includes('invalid api key') || msg.includes('invalid x-api-key') || msg.includes('authentication') || msg.includes('permission')) return 'auth';
    // v1301 — 400/422 = unsere Anfrage ist ungültig (Parameter, Schema), nicht der Anbieter: eigene Klasse statt „unbekannt"
    if (status === 400 || status === 422 || /\b(400|422)\b/.test(msg) || msg.includes('invalid_request') || msg.includes('below minimum value') || msg.includes('unsupported parameter')) return 'anfrage';
    if (status === 429 || msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests') || msg.includes('overloaded') || msg.includes('529')) return 'rate';
    if (msg.includes('econnrefused') || msg.includes('enotfound') || msg.includes('etimedout') || msg.includes('econnreset') || msg.includes('socket hang up') || msg.includes('fetch failed') || msg.includes('eai_again') || msg.includes('getaddrinfo') || msg.includes('connection error') || msg.includes('502') || msg.includes('503') || msg.includes('504')) return 'netz';
    if (status === 404 || msg.includes('404') || msg.includes('model') && (msg.includes('not found') || msg.includes('does not exist') || msg.includes('not supported'))) return 'modell';
    return 'unbekannt';
  }

  /**
   * v1162 — Synthetische Probe eines Tiers OHNE Fallback-Kette: ein Minimal-
   * Request direkt an den Tier-Provider. Misst Verfügbarkeit UND Guthaben und
   * meldet das Ergebnis an den Puls. Der reguläre complete() würde den Ausfall
   * durch den Fallback verdecken.
   */
  async probeTier(tier: ModelTier): Promise<{ tier: ModelTier; ok: boolean; provider: string; model: string; klasse?: PulsFehlerKlasse; fehler?: string; dauerMs: number }> {
    const cfg = this.multiConfig[tier];
    const provider = this.providers.get(tier);
    const basis = { tier, provider: cfg?.provider ?? 'unknown', model: cfg?.model ?? 'unknown' };
    if (!provider) return { ...basis, ok: false, klasse: 'modell', fehler: 'Tier nicht konfiguriert', dauerMs: 0 };
    const t0 = Date.now();
    try {
      await provider.complete({ messages: [{ role: 'user', content: 'Antworte nur mit OK.' }], maxTokens: PROBE_MAX_TOKENS, tier });
      this.meldePuls('erfolg', tier);
      this.maybeNotifyRecovery(tier);
      return { ...basis, ok: true, dauerMs: Date.now() - t0 };
    } catch (err) {
      if (this.isBillingError(err)) this.registerBillingFailure(tier, err);
      this.meldePuls('fehler', tier, err);
      return { ...basis, ok: false, klasse: this.klassifiziereFehler(err), fehler: ((err as Error)?.message ?? String(err)).slice(0, 300), dauerMs: Date.now() - t0 };
    }
  }

  konfigurierteTiers(): ModelTier[] { return [...this.providers.keys()]; }

  /** v868 — Owner-Alert bei Billing-Fehlern, dedupe 6h pro Tier. */
  private billingAlertCallback?: (info: BillingAlertInfo) => void;
  private lastBillingAlertAt = new Map<ModelTier, number>();
  /** v868.3 — Cooldown pro Tier (Primary überspringen bis Timestamp). */
  private billingCooldownUntil = new Map<ModelTier, number>();
  /** v868.3 — Tiers mit offenem Billing-Vorfall (für die Entwarnung). */
  private pendingRecovery = new Set<ModelTier>();
  setBillingAlertCallback(cb: (info: BillingAlertInfo) => void): void { this.billingAlertCallback = cb; }

  /** v1922 (Spec Stufe ultra, U1) — jeder Rückfall einer ultra-Anfrage wird gemeldet (Log immer, Owner über den Callback) */
  private ultraRueckfallCallback?: (info: UltraRueckfallInfo) => void;
  setUltraRueckfallCallback(cb: (info: UltraRueckfallInfo) => void): void { this.ultraRueckfallCallback = cb; }
  /** Spec Stufe ultra U3 — jeder verbuchte Aufruf mit angeforderter Stufe ultra (Auslöser + Kosten) */
  private ultraNutzungCallback?: (n: UltraNutzung) => void;
  setUltraNutzungCallback(cb: (n: UltraNutzung) => void): void { this.ultraNutzungCallback = cb; }

  /** Spec Stufe ultra U3 — Auslöser für die Logzeile „LLM call completed“ und Meldung an den Callback; leer, wenn nicht ultra angefordert. */
  private ultraErfassen(angefordert: ModelTier | undefined, stufe: ModelTier, modell: string, usage: LLMResponse['usage'] | undefined, kostenUsd: number): Record<string, unknown> {
    if (angefordert !== 'ultra') return {};
    const a = aktuellerUltraAusloeser();
    const grund = a?.grund ?? ULTRA_OHNE_AUSLOESER;
    if (!a) this.logger?.warn({ stufe, modell }, 'Spec ultra U3: ultra-Aufruf ohne Auslöser');
    try {
      this.ultraNutzungCallback?.({ grund, ...(a?.ort ? { ort: a.ort } : {}), stufe, modell, inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0, kostenUsd });
    } catch { /* Erfassung darf den Aufruf nie stören */ }
    return { ultra: grund };
  }

  private meldeUltraRueckfall(ziel: ModelTier, grund: string): void {
    this.logger?.warn({ ziel, grund }, 'v1922 ultra-Rückfall');
    try { this.ultraRueckfallCallback?.({ ziel, grund }); } catch { /* Meldung darf den Aufruf nie stören */ }
  }

  /** v868.3 — zentraler Einstieg für Billing-Fehler: Cooldown setzen + Alert (deduped). */
  private registerBillingFailure(tier: ModelTier, err: unknown): void {
    this.billingCooldownUntil.set(tier, Date.now() + BILLING_COOLDOWN_MS);
    this.pendingRecovery.add(tier);
    this.notifyBillingError(tier, err);
  }

  private isInBillingCooldown(tier: ModelTier): boolean {
    return (this.billingCooldownUntil.get(tier) ?? 0) > Date.now();
  }

  /** v868.3 — erfolgreicher Call auf einem Tier mit offenem Billing-Vorfall:
   *  Entwarnung senden + ALLES zurücksetzen, inkl. Alert-Dedupe-Fenster —
   *  ein erneuter Ausfall nach der Gut-Meldung alarmiert sofort wieder. */
  private maybeNotifyRecovery(tier: ModelTier): void {
    if (!this.pendingRecovery.has(tier)) return;
    this.pendingRecovery.delete(tier);
    this.lastBillingAlertAt.delete(tier);
    this.billingCooldownUntil.delete(tier);
    const cfg = this.multiConfig[tier];
    try {
      this.billingAlertCallback?.({
        kind: 'recovered',
        tier,
        provider: cfg?.provider ?? 'unknown',
        model: cfg?.model ?? 'unknown',
        message: 'Provider antwortet wieder regulär — Fallback nicht mehr aktiv.',
      });
    } catch { /* Alert darf nichts brechen */ }
  }

  private notifyBillingError(tier: ModelTier, err: unknown): void {
    if (!this.billingAlertCallback) return;
    const last = this.lastBillingAlertAt.get(tier) ?? 0;
    if (Date.now() - last < 6 * 3600_000) return;
    this.lastBillingAlertAt.set(tier, Date.now());
    const cfg = this.multiConfig[tier];
    try {
      this.billingAlertCallback({
        kind: 'failure',
        tier,
        provider: cfg?.provider ?? 'unknown',
        model: cfg?.model ?? 'unknown',
        message: (err as Error).message.slice(0, 300),
      });
    } catch { /* Alert darf nichts brechen */ }
  }

  /** v1248 — Streams verbuchen Kosten wie complete(): Kostenwächter und llm_usage sehen auch gestreamte Antworten. */
  private verbucheStream(resolvedTier: ModelTier, event: LLMStreamEvent, uhr?: StreamUhr, angefordert?: ModelTier): void {
    // v1345 — Zeit bis zur ersten Antwort (erstes Text-/Werkzeug-Ereignis) und Gesamtdauer je Aufruf.
    if (uhr && uhr.erstesMs === undefined && event.type !== 'message_complete') uhr.erstesMs = Date.now() - uhr.start;
    if (event.type !== 'message_complete' || !event.response) return;
    const tierConfig = this.multiConfig[resolvedTier];
    const model = event.response.model ?? tierConfig?.model ?? 'unknown';
    if (!event.response.model) event.response.model = model;
    const costUsd = this.costTracker.record(model, event.response.usage);
    event.response.kostenUsd = costUsd; // v1659
    const ultra = this.ultraErfassen(angefordert, resolvedTier, model, event.response.usage, costUsd);
    this.logger?.info(
      {
        tier: resolvedTier, model, costUsd: Math.round(costUsd * 1_000_000) / 1_000_000, stream: true, ...ultra,
        ...(uhr ? { durationMs: Date.now() - uhr.start, ersteAntwortMs: uhr.erstesMs ?? null } : {}),
        inputTokens: event.response.usage?.inputTokens, outputTokens: event.response.usage?.outputTokens,
        cacheReadTokens: event.response.usage?.cacheReadTokens, cacheWriteTokens: event.response.usage?.cacheCreationTokens,
        ...(event.response.cacheDiagnose ? { cacheDiagnose: event.response.cacheDiagnose } : {}), // v1693 (K2)
      },
      'LLM call completed',
    );
  }

  private async executeComplete(provider: LLMProvider, resolvedTier: ModelTier, request: LLMRequest): Promise<LLMResponse> {
    const tierConfig = this.multiConfig[resolvedTier];
    const start = Date.now();
    const response = await provider.complete(request);
    const durationMs = Date.now() - start; // v1345 — Dauer je Modellaufruf (ohne Stream: erste Antwort = Ende)
    const model = response.model ?? tierConfig?.model ?? 'unknown';
    if (!response.model) response.model = model;
    const costUsd = this.costTracker.record(model, response.usage);
    response.kostenUsd = costUsd; // v1659 — die Pipeline summiert die echten Kosten je Aufruf
    const ultra = this.ultraErfassen(request.tier, resolvedTier, model, response.usage, costUsd);
    this.logger?.info(
      {
        tier: resolvedTier, model, costUsd: Math.round(costUsd * 1_000_000) / 1_000_000, durationMs, ...ultra,
        inputTokens: response.usage?.inputTokens, outputTokens: response.usage?.outputTokens,
        cacheReadTokens: response.usage?.cacheReadTokens, cacheWriteTokens: response.usage?.cacheCreationTokens,
        ...(response.cacheDiagnose ? { cacheDiagnose: response.cacheDiagnose } : {}), // v1693 (K2)
      },
      'LLM call completed',
    );
    return response;
  }

  private isRetryableError(err: unknown): boolean {
    if (err instanceof Error) {
      const msg = err.message.toLowerCase();
      // Network errors, 5xx, rate limits → retryable
      if (msg.includes('econnrefused') || msg.includes('enotfound') ||
          msg.includes('etimedout') || msg.includes('econnreset') ||
          msg.includes('socket hang up') || msg.includes('fetch failed')) return true;
      // v869.5 — DNS-/Verbindungsfehler (Vorfall 11.06. 23:05: getaddrinfo
      // EAI_AGAIN api.anthropic.com → Reasoning+Insight starben ohne einen
      // einzigen Fallback-Versuch). Schlechtester Fall: alle Tiers scheitern
      // → derselbe Original-Fehler wie vorher, nur Sekunden später.
      if (msg.includes('eai_again') || msg.includes('getaddrinfo') ||
          msg.includes('connection error')) return true;
      // HTTP status-based
      if (msg.includes('500') || msg.includes('502') || msg.includes('503') ||
          msg.includes('504') || msg.includes('529') || msg.includes('rate limit') ||
          msg.includes('overloaded') || msg.includes('too many requests')) return true;
    }
    // Check for status code on error object
    const status = (err as Record<string, unknown>)?.status ?? (err as Record<string, unknown>)?.statusCode;
    if (typeof status === 'number' && (status >= 500 || status === 429)) return true;
    return false;
  }

  /** v2028 — nach einer Richtlinien-Ablehnung nur ein ANDERER Anbieter: derselbe würde dieselbe Anfrage wieder abweisen. */
  private ersatzKette(failedTier: ModelTier, originalErr: unknown): ModelTier[] {
    const kette = fallbackKette(failedTier);
    if (!istRichtlinienAblehnung(originalErr)) return kette;
    const anbieter = this.multiConfig[failedTier]?.provider;
    return kette.filter(t => this.multiConfig[t]?.provider !== anbieter);
  }

  private async completeWithFallback(request: LLMRequest, failedTier: ModelTier, originalErr: unknown): Promise<LLMResponse> {
    // v868 — 'fallback'-Tier (Notfall-Provider) ans Ende der Kette
    const fallbackOrder = this.ersatzKette(failedTier, originalErr);
    for (const tier of fallbackOrder) {
      // v868.3 — Tiers im Billing-Cooldown überspringen (bekannt leer)
      if (this.isInBillingCooldown(tier)) continue;
      const provider = this.providers.get(tier);
      if (!provider) continue;
      try {
        this.logger?.info({ tier }, 'Fallback to tier');
        if (failedTier === 'ultra' || failedTier === 'ultra_fallback') this.meldeUltraRueckfall(tier, `Stufe ${failedTier} ausgefallen: ${((originalErr as Error)?.message ?? String(originalErr)).slice(0, 160)}`);
        const response = await this.executeComplete(provider, tier, request);
        this.maybeNotifyRecovery(tier); // v868.3 — Tier hat sich bewiesen
        this.meldePuls('erfolg', tier);
        return response;
      } catch (err) {
        // v868/v868.3 — Billing-Fehler im Fallback-Tier: Cooldown + Alert (deduped)
        if (this.isBillingError(err)) this.registerBillingFailure(tier, err);
        this.meldePuls('fehler', tier, err);
        // v2028 — lehnt auch ein zweiter Anbieter aus Richtliniengründen ab, ist Schluss: kein Durchprobieren weiterer Modelle
        if (istRichtlinienAblehnung(originalErr) && istRichtlinienAblehnung(err)) break;
        continue;
      }
    }
    throw originalErr;
  }

  async *stream(anfrage: LLMRequest): AsyncIterable<LLMStreamEvent> {
    const request = this.sanitizeRequest(anfrage); // v2058 — wie bei complete()
    const { provider, resolvedTier } = this.resolve(request.tier);
    const withEffort = this.withTierEffort(request, resolvedTier);
    // v868.3 — Billing-Cooldown: Primary überspringen, direkt Fallback-Kette
    if (this.isInBillingCooldown(resolvedTier)) {
      this.logger?.info({ tier: resolvedTier }, 'v868.3 billing-cooldown aktiv — Stream direkt über Fallback-Kette');
      yield* this.streamFallback(request, resolvedTier, new Error(`Tier "${resolvedTier}" im Billing-Cooldown`));
      return;
    }
    let hasYielded = false;
    try {
      const uhr: StreamUhr = { start: Date.now() };
      for await (const event of provider.stream(withEffort)) {
        hasYielded = true;
        this.verbucheStream(resolvedTier, event, uhr, request.tier); // v1248, v1345 Zeitmessung, U3 Auslöser
        yield event;
      }
      this.maybeNotifyRecovery(resolvedTier); // v868.3 — Re-Probe erfolgreich
      this.meldePuls('erfolg', resolvedTier);
      return;
    } catch (err) {
      // If we already yielded chunks, fallback would produce a spliced/garbled stream
      // v868 — Billing-Fehler (Guthaben/Quota) lösen den Fallback ebenfalls aus
      const billing = this.isBillingError(err);
      if (billing) this.registerBillingFailure(resolvedTier, err);
      this.meldePuls('fehler', resolvedTier, err);
      if (hasYielded || (!billing && !this.isRetryableError(err) && !istRichtlinienAblehnung(err) && !ultraFaelltZurueck(resolvedTier, err))) throw err;
      this.logger?.warn(
        { err, tier: resolvedTier, billing },
        'Stream provider failed before first chunk, attempting fallback',
      );
      yield* this.streamFallback(request, resolvedTier, err);
    }
  }

  /** v868.3 — Fallback-Kette für Streams (Cooldown-aware, mit Recovery-Check). */
  private async *streamFallback(request: LLMRequest, failedTier: ModelTier, originalErr: unknown): AsyncIterable<LLMStreamEvent> {
    const fallbackOrder = this.ersatzKette(failedTier, originalErr);
    for (const tier of fallbackOrder) {
      if (this.isInBillingCooldown(tier)) continue; // bekannt leer — überspringen
      const fbProvider = this.providers.get(tier);
      if (!fbProvider) continue;
      try {
        this.logger?.info({ tier }, 'Stream fallback to tier');
        if (failedTier === 'ultra' || failedTier === 'ultra_fallback') this.meldeUltraRueckfall(tier, `Stufe ${failedTier} ausgefallen: ${((originalErr as Error)?.message ?? String(originalErr)).slice(0, 160)}`);
        const uhr: StreamUhr = { start: Date.now() };
        for await (const event of fbProvider.stream(this.withTierEffort(request, tier))) { this.verbucheStream(tier, event, uhr, request.tier); yield event; }
        this.maybeNotifyRecovery(tier);
        this.meldePuls('erfolg', tier);
        return;
      } catch (fbErr) {
        if (this.isBillingError(fbErr)) this.registerBillingFailure(tier, fbErr);
        this.meldePuls('fehler', tier, fbErr);
        if (istRichtlinienAblehnung(originalErr) && istRichtlinienAblehnung(fbErr)) break; // v2028
        continue;
      }
    }
    throw originalErr;
  }

  async embed(text: string): Promise<EmbeddingResult | undefined> {
    const result = await (this.providers.get('embeddings') ?? this.resolve().provider).embed(text);
    if (result?.totalTokens) {
      this.costTracker.record(result.model, { inputTokens: result.totalTokens, outputTokens: 0 });
    }
    return result;
  }

  supportsEmbeddings(): boolean {
    return (this.providers.get('embeddings') ?? this.resolve().provider).supportsEmbeddings();
  }

  isAvailable(): boolean {
    return this.resolve().provider.isAvailable();
  }

  getContextWindow(): ContextWindow {
    return this.resolve().provider.getContextWindow();
  }

  /** v1510 D6b — Stufen für die Anzeige in der App: Modell, Gründlichkeit (reasoning effort) und Verfügbarkeit je Stufe;
   *  „Automatisch“ (keine Stufe gewählt) läuft auf `default`. */
  stufen(): Array<{ stufe: ModelTier; modell: string; gruendlichkeit?: string; verfuegbar: boolean }> {
    const aus: Array<{ stufe: ModelTier; modell: string; gruendlichkeit?: string; verfuegbar: boolean }> = [];
    for (const tier of TIERS) {
      const provider = this.providers.get(tier);
      if (!provider || !['fast', 'medium', 'default', 'strong', 'ultra'].includes(tier)) continue; // nur Chat-Stufen (ohne embeddings, local, fallback)
      const effort = TIER_DEFAULT_EFFORT[tier];
      aus.push({ stufe: tier, modell: this.multiConfig[tier]?.model ?? 'unbekannt', ...(effort ? { gruendlichkeit: effort } : {}), verfuegbar: provider.isAvailable() });
    }
    return aus;
  }

  getProviderStatuses(): Record<string, { model: string; available: boolean }> {
    const result: Record<string, { model: string; available: boolean }> = {};
    for (const tier of TIERS) {
      const provider = this.providers.get(tier);
      if (provider) {
        const tierConfig = this.multiConfig[tier];
        result[tier] = {
          model: tierConfig?.model ?? 'unknown',
          available: provider.isAvailable(),
        };
      }
    }
    return result;
  }

  getCostSummary(): TokenCostSummary {
    return this.costTracker.getSummary();
  }

  /** Wire SQLite persistence for usage tracking. */
  setPersist(fn: UsagePersistFn): void {
    this.costTracker.setPersist(fn);
  }
}

export function createModelRouter(config: MultiModelConfig, logger?: RouterLogger): ModelRouter {
  return new ModelRouter(config, logger);
}
