import { modellKern } from './token-costs.js'; // v2008 — OpenRouter-Schreibweisen
import type {
  LLMProviderConfig,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
} from '@alfred/types';

export interface ContextWindow {
  maxInputTokens: number;
  maxOutputTokens: number;
}

export interface EmbeddingResult {
  embedding: number[];
  model: string;
  dimensions: number;
  totalTokens?: number;
}

/**
 * v916 — Erkennt einen transienten Stream-Abbruch: `ERR_STREAM_PREMATURE_CLOSE`
 * bzw. „Premature close". Ursache: das von `@anthropic-ai/sdk@0.39` (und dem
 * Embeddings-Pfad) genutzte `node-fetch@2.7.0` wirft beim gzip-Entpacken einen
 * fatalen Fehler, wenn die Antwortverbindung kurz unterbrochen wird — der
 * SDK-eigene `maxRetries` greift hier NICHT (er retried Request-Fehler, nicht
 * Body-Stream-Abbrüche nach Header-Empfang). Der Fehler ist transient (Einzel-
 * Retry kommt durch), daher fangen wir ihn gezielt ab.
 */
export function isPrematureCloseError(err: unknown): boolean {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } } | undefined;
  if (!e) return false;
  return e.code === 'ERR_STREAM_PREMATURE_CLOSE'
    || e.cause?.code === 'ERR_STREAM_PREMATURE_CLOSE'
    || /premature close/i.test(e.message ?? '')
    || /premature close/i.test(e.cause?.message ?? '');
}

/**
 * v916 — Wiederholt `fn` bei transientem „Premature close" (kurzer Backoff).
 * Andere Fehler werden unverändert durchgereicht. Default 3 Versuche.
 */
export async function withPrematureCloseRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isPrematureCloseError(err) || i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
  throw lastErr;
}

// Known context window sizes for popular models
const KNOWN_CONTEXT_WINDOWS: Record<string, ContextWindow> = {
  // Anthropic — Fable 5.1 / Fable 5 / Claude 4.8 / 4.7 / 4.6 / 4.5 / 4.x / 3.5 / 3.x
  // v1156 — Fable 5.1 / Mythos 5.1 (Sept. 2026, Models-Overview): 1M / 128k
  // v1917 — Fable 5.2 / Mythos 5.2 (09.11.2026; Live-Models-API 21.11.: 1000000 / 128000)
  'claude-fable-5-2':             { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-mythos-5-2':            { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-fable-5-1':             { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-mythos-5-1':            { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-fable-5':               { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-mythos-5':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  // v1204 — Opus 5.5 / Sonnet 5.5 (Models-Overview 06.10.2026: 1M / 128k; Live-Models-API: claude-opus-5-5, claude-sonnet-5-5)
  // v2007 — Opus 5.6 / Sonnet 5.6 (Live-Models-API 22.12.2026: 1000000 / 128000)
  'claude-opus-5-6':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-sonnet-5-6':            { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-opus-5-5':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-sonnet-5-5':            { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  // v1280 — Haiku 5.5 (Release 07.10.2026; Models-API: max_input_tokens 1000000, max_tokens 128000, thinking.disabled unterstützt)
  'claude-haiku-5-5':             { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  // v1135 — Claude Opus 5 (Juli 2026, per Live-Models-API verifiziert)
  'claude-opus-5':                { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-opus-4-8':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-opus-4-7':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-opus-4-6':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-sonnet-5':              { maxInputTokens: 1_000_000, maxOutputTokens: 128_000 },
  'claude-sonnet-4-6':            { maxInputTokens: 1_000_000, maxOutputTokens: 64_000 },
  'claude-opus-4-5-20251101':     { maxInputTokens: 1_000_000, maxOutputTokens: 64_000 },
  'claude-opus-4-20250514':       { maxInputTokens: 200_000, maxOutputTokens: 32_000 },
  'claude-sonnet-4-5-20250929':   { maxInputTokens: 1_000_000, maxOutputTokens: 64_000 },
  'claude-sonnet-4-20250514':     { maxInputTokens: 200_000, maxOutputTokens: 16_000 },
  'claude-haiku-4-5-20251001':    { maxInputTokens: 200_000, maxOutputTokens: 64_000 },
  'claude-3-5-sonnet-20241022':   { maxInputTokens: 200_000, maxOutputTokens: 8_192 },
  'claude-3-5-sonnet-20240620':   { maxInputTokens: 200_000, maxOutputTokens: 8_192 },
  'claude-3-5-haiku-20241022':    { maxInputTokens: 200_000, maxOutputTokens: 8_192 },
  'claude-haiku-3-5-20241022':    { maxInputTokens: 200_000, maxOutputTokens: 8_192 },
  'claude-3-opus-20240229':       { maxInputTokens: 200_000, maxOutputTokens: 4_096 },
  'claude-3-sonnet-20240229':     { maxInputTokens: 200_000, maxOutputTokens: 4_096 },
  'claude-3-haiku-20240307':      { maxInputTokens: 200_000, maxOutputTokens: 4_096 },
  // Generic Claude prefix fallback (future claude-* models default to 1M context)
  'claude-':                      { maxInputTokens: 1_000_000, maxOutputTokens: 64_000 },

  // OpenAI — GPT-6 / GPT-5.x / GPT-4.1 / GPT-4o / o-series
  // v1156 — GPT-6 Astra (Sept. 2026, Modellseite): 1.050.000 / 128.000
  'gpt-6-astra':                  { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  // v1204 — GPT-6.1 Sol (29.09.2026) und GPT-6 Sol/Luna (22.09.2026): 1.050.000 / 128.000 wie Astra
  // v1917 — GPT-6.2 Astra/Sol und GPT-6.1 Terra (Live-Modellliste 21.11.2026): wie die GPT-6-Familie
  'gpt-6.3-astra':                { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 }, // v2007 — 06.12.2026
  'gpt-6.2-astra':                { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6.2-sol':                  { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6.1-terra':                { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6.1-sol':                  { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6-sol':                    { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6-luna':                   { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-6':                        { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.6-sol':                  { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.6-terra':                { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.6-luna':                 { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.5':                      { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.4':                      { maxInputTokens: 1_050_000, maxOutputTokens: 128_000 },
  'gpt-5.4-mini':                 { maxInputTokens: 400_000,   maxOutputTokens: 128_000 },
  'gpt-5.4-nano':                 { maxInputTokens: 400_000,   maxOutputTokens: 128_000 },
  'gpt-5':                        { maxInputTokens: 400_000,   maxOutputTokens: 128_000 },
  'gpt-4.1':                      { maxInputTokens: 1_047_576, maxOutputTokens: 32_768 },
  'gpt-4.1-mini':                 { maxInputTokens: 1_047_576, maxOutputTokens: 32_768 },
  'gpt-4.1-nano':                 { maxInputTokens: 1_047_576, maxOutputTokens: 32_768 },
  'gpt-4o':                       { maxInputTokens: 128_000, maxOutputTokens: 16_384 },
  'gpt-4o-mini':                  { maxInputTokens: 128_000, maxOutputTokens: 16_384 },
  'gpt-4-turbo':                  { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'gpt-4':                        { maxInputTokens: 8_192,   maxOutputTokens: 8_192 },
  'gpt-3.5-turbo':                { maxInputTokens: 16_385,  maxOutputTokens: 4_096 },
  'o3':                           { maxInputTokens: 200_000, maxOutputTokens: 100_000 },
  'o3-mini':                      { maxInputTokens: 200_000, maxOutputTokens: 100_000 },
  'o4-mini':                      { maxInputTokens: 200_000, maxOutputTokens: 100_000 },
  'o1':                           { maxInputTokens: 200_000, maxOutputTokens: 100_000 },
  'o1-mini':                      { maxInputTokens: 128_000, maxOutputTokens: 65_536 },

  // Google Gemini
  // v1156 — Gemini 3.8/3.7/3.6/3.5 Flash (+3.5 Flash-Lite), 1M / 64k wie die 3.x-Generation
  'gemini-3.8-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3.7-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3.6-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3.5-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3.1-pro':               { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3.1-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3-pro':                 { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-3-flash':               { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-2.5-pro':               { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-2.5-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 65_536 },
  'gemini-2.0-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 8_192 },
  'gemini-2.0-pro':               { maxInputTokens: 1_048_576, maxOutputTokens: 8_192 },
  'gemini-1.5-pro':               { maxInputTokens: 2_097_152, maxOutputTokens: 8_192 },
  'gemini-1.5-flash':             { maxInputTokens: 1_048_576, maxOutputTokens: 8_192 },

  // Mistral AI
  // v1917 — Mistral Large 4 (Live-Modellliste 21.11.: max_context_length 1048576); 'mistral-large-latest' zeigt darauf
  'mistral-large-4':              { maxInputTokens: 1_048_576, maxOutputTokens: 256_000 },
  // v2008 — Mistral 5 Flash/Nano (/v1/models 22.12.: max_context_length 1048576)
  'mistral-5-flash':              { maxInputTokens: 1_048_576, maxOutputTokens: 128_000 },
  'mistral-5-0-flash':            { maxInputTokens: 1_048_576, maxOutputTokens: 128_000 },
  'mistral-5-nano':               { maxInputTokens: 1_048_576, maxOutputTokens: 128_000 },
  'mistral-5-0-nano':             { maxInputTokens: 1_048_576, maxOutputTokens: 128_000 },
  'mistral-large-latest':         { maxInputTokens: 1_048_576, maxOutputTokens: 256_000 },
  'mistral-large':                { maxInputTokens: 256_000, maxOutputTokens: 256_000 },
  // Mistral Medium 3.5 — must come BEFORE generic 'mistral-medium' so prefix-match catches it
  'mistral-medium-3-5':           { maxInputTokens: 256_000, maxOutputTokens: 131_072 },
  // v1156 — Aliase von Medium 3.5 in der Live-Modellliste (Punkt-Schreibweise, 2604, latest)
  'mistral-medium-3.5':           { maxInputTokens: 256_000, maxOutputTokens: 131_072 },
  'mistral-medium-2604':          { maxInputTokens: 256_000, maxOutputTokens: 131_072 },
  'mistral-medium-latest':        { maxInputTokens: 256_000, maxOutputTokens: 131_072 },
  'mistral-medium':               { maxInputTokens: 131_072, maxOutputTokens: 131_072 },
  'mistral-small':                { maxInputTokens: 256_000, maxOutputTokens: 256_000 },
  'codestral':                    { maxInputTokens: 256_000, maxOutputTokens: 256_000 },
  'magistral-medium':             { maxInputTokens: 40_000,  maxOutputTokens: 40_000 },
  'magistral-small':              { maxInputTokens: 128_000, maxOutputTokens: 128_000 },
  'ministral':                    { maxInputTokens: 128_000, maxOutputTokens: 128_000 },

  // Common Ollama / local models
  'llama4':                       { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'llama3.2':                     { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'llama3.1':                     { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'llama3':                       { maxInputTokens: 8_192,   maxOutputTokens: 4_096 },
  'gemma3':                       { maxInputTokens: 128_000, maxOutputTokens: 128_000 },
  'gemma2':                       { maxInputTokens: 8_192,   maxOutputTokens: 4_096 },
  'qwen3':                        { maxInputTokens: 128_000, maxOutputTokens: 8_192 },
  'qwen2.5':                      { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'mixtral':                      { maxInputTokens: 32_000,  maxOutputTokens: 4_096 },
  'phi3':                         { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'phi4':                         { maxInputTokens: 16_384,  maxOutputTokens: 4_096 },
  'deepseek-r1':                  { maxInputTokens: 128_000, maxOutputTokens: 64_000 },
  'deepseek-v3':                  { maxInputTokens: 128_000, maxOutputTokens: 8_192 },
  'deepseek-chat':                { maxInputTokens: 128_000, maxOutputTokens: 8_192 },
  'command-r':                    { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
  'command-r-plus':               { maxInputTokens: 128_000, maxOutputTokens: 4_096 },
};

const DEFAULT_CONTEXT_WINDOW: ContextWindow = { maxInputTokens: 128_000, maxOutputTokens: 8_192 };

/**
 * v2009 — Platzhalter, wenn eine Stufe keinen Schlüssel hat. Die SDKs lesen bei fehlendem apiKey/baseURL selbst
 * OPENAI_API_KEY / ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / GEMINI_API_KEY / OPENAI_BASE_URL / ANTHROPIC_BASE_URL aus der
 * Umgebung — eine Stufe ohne eigenen Schlüssel (z. B. auf OpenRouter oder einem fremden Endpunkt) hätte so einen
 * fremden Schlüssel versenden oder an eine fremde Adresse umgeleitet werden können. Mit Platzhalter scheitert sie mit 401.
 */
export const KEIN_SCHLUESSEL = 'kein-schluessel-konfiguriert';

export function lookupContextWindow(modelRoh: string): ContextWindow | undefined {
  // Exact match
  if (KNOWN_CONTEXT_WINDOWS[modelRoh]) return KNOWN_CONTEXT_WINDOWS[modelRoh];
  // v2008 — OpenRouter-/Anbieter-Schreibweisen auf die Tabellen-ID abbilden
  const model = modellKern(modelRoh);
  if (KNOWN_CONTEXT_WINDOWS[model]) return KNOWN_CONTEXT_WINDOWS[model];
  // Prefix match (e.g. "gpt-4o-2024-08-06" → "gpt-4o")
  // Sort by key length descending so longer/more-specific prefixes match first
  // (e.g. "gpt-4-turbo" matches before "gpt-4")
  const entries = Object.entries(KNOWN_CONTEXT_WINDOWS).sort(
    (a, b) => b[0].length - a[0].length,
  );
  for (const [key, value] of entries) {
    if (model.startsWith(key)) return value;
  }
  return undefined;
}

export abstract class LLMProvider {
  protected config: LLMProviderConfig;
  protected contextWindow: ContextWindow = DEFAULT_CONTEXT_WINDOW;

  constructor(config: LLMProviderConfig) {
    this.config = config;
  }

  abstract initialize(): Promise<void>;
  abstract complete(request: LLMRequest): Promise<LLMResponse>;
  abstract stream(request: LLMRequest): AsyncIterable<LLMStreamEvent>;
  abstract isAvailable(): boolean;

  getContextWindow(): ContextWindow {
    return this.contextWindow;
  }

  async embed(_text: string): Promise<EmbeddingResult | undefined> {
    return undefined;
  }

  supportsEmbeddings(): boolean {
    return false;
  }
}
