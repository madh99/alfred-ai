import type { LLMProviderConfig } from '@alfred/types';
import { OpenAIProvider } from './openai.js';
import { nimmtKeineTemperatur } from '../modell-regeln.js';

/**
 * OpenRouter provider — uses the OpenAI-compatible API with a custom base URL.
 * Models are specified as e.g. "anthropic/claude-3.5-sonnet", "google/gemini-pro", etc.
 */
export class OpenRouterProvider extends OpenAIProvider {
  constructor(config: LLMProviderConfig) {
    super({
      ...config,
      baseUrl: config.baseUrl ?? 'https://openrouter.ai/api/v1',
    });
  }

  isAvailable(): boolean {
    return !!this.config.apiKey;
  }

  supportsEmbeddings(): boolean {
    return false; // OpenRouter doesn't reliably support embeddings endpoint
  }

  /**
   * v2008 — OpenRouter reicht Parameter an den Zielanbieter durch. Modelle, die dort keine temperature annehmen,
   * bekommen auch über OpenRouter keine: Claude ab Opus 4.7 und die ganze 5er-Generation (400 „temperature is
   * deprecated“), Mistral 5 (400 „temperature is controlled by reasoning_effort“) — GPT-Reasoning-Modelle deckt die
   * Basisklasse über den Modellkern ab.
   */
  protected safeTemperature(requested?: number): number | undefined {
    if (nimmtKeineTemperatur(this.config.model ?? '')) return undefined;
    return super.safeTemperature(requested);
  }
}
