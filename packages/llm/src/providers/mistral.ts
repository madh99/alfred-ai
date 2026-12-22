import type { LLMProviderConfig, LLMRequest } from '@alfred/types';
import { OpenAIProvider } from './openai.js';

/**
 * Mistral AI provider — uses the OpenAI-compatible API endpoint.
 *
 * v596: Injects `prompt_cache_key` via the OpenAIProvider's extraRequestParams hook
 * for Mistral Medium 3.5+ models. Mistral charges cached tokens at 10% of standard
 * input rate, but caching is opt-in via this parameter (different from OpenAI/Anthropic
 * which auto-cache).
 *
 * Cache-Key Strategy: stable SHA-256 hash over (system prompt + tool definitions).
 * Same system+tools → same cache key → cache-hit on subsequent calls. System-prompt
 * changes (e.g. memory updates that alter the rendered prompt) invalidate the cache,
 * which is the correct behavior.
 *
 * Conservative scope: only enabled for `mistral-medium-3-5*` models. Other Mistral
 * models (small, large, magistral, ministral, codestral, embed) get the standard call
 * without `prompt_cache_key` since Mistral docs don't explicitly confirm support across
 * all models.
 */
export class MistralProvider extends OpenAIProvider {
  constructor(config: LLMProviderConfig) {
    super({
      ...config,
      baseUrl: config.baseUrl ?? 'https://api.mistral.ai/v1/',
    });
  }

  isAvailable(): boolean {
    return !!this.config.apiKey;
  }

  supportsEmbeddings(): boolean {
    return true;
  }

  /** True iff the active model has documented prompt-caching support. */
  protected supportsPromptCaching(): boolean {
    // v1156 — Medium 3.5 heißt live auch 'mistral-medium-3.5', '-2604' und '-latest'.
    return /^mistral-medium-(3-5|3\.5|2604|latest)/i.test(this.config.model);
  }

  /**
   * v2007 — Mistral 5 (mistral-5-flash / mistral-5-nano, Live-Modellliste 22.12.2026) ist ein Reasoning-Modell:
   * `temperature` wird abgelehnt („temperature is controlled by reasoning_effort for this model; omit it or use 1.0.“,
   * HTTP 400) — Alfred schickt sonst immer die Konfigurations-Temperatur 0.7 mit, jede Anfrage scheiterte. Die Denkstufen
   * sind laut /v1/models nur low, high und max.
   */
  private istMistralReasoning(): boolean {
    return /^mistral-([5-9]|\d{2,})(\b|-)/i.test(this.config.model);
  }

  protected safeTemperature(requested?: number): number | undefined {
    if (this.istMistralReasoning()) return undefined;
    return super.safeTemperature(requested);
  }

  protected reasoningEffortParam(requested?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'): string | undefined {
    if (!this.istMistralReasoning()) return super.reasoningEffortParam(requested);
    if (!requested || requested === 'medium') return undefined; // Modell-Standard
    if (requested === 'none' || requested === 'low') return 'low';
    if (requested === 'high') return 'high';
    return 'max'; // xhigh, max
  }

  /** Inject prompt_cache_key into the chat completion request body via the parent hook. */
  protected extraRequestParams(request: LLMRequest): Record<string, unknown> {
    if (!this.supportsPromptCaching()) return {};
    const key = this.computeCacheKey(request);
    return key ? { prompt_cache_key: key } : {};
  }
}
