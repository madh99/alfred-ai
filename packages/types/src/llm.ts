export interface LLMProviderConfig {
  provider: 'anthropic' | 'openai' | 'openrouter' | 'ollama' | 'openwebui' | 'google' | 'mistral';
  apiKey?: string;
  baseUrl?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
}

/** v868 — 'fallback': reiner Notfall-Provider (z.B. Mistral). Wird nie regulär
 *  geroutet, steht nur am Ende der Fallback-Kette wenn default/strong/fast
 *  ausfallen (Transient- oder Billing-Fehler).
 *  v979 — 'medium': hochwertige Serienproduktion (z.B. Studio-Redaktionstexte,
 *  Übersetzungen) — Qualität über 'fast', Kosten unter 'strong', entkoppelt
 *  vom Chat-Alltag ('default'). Nicht konfiguriert → Router fällt auf
 *  'default' zurück. */
/** v1922 (Spec Stufe ultra, U1) — 'ultra' oberhalb von strong: nur ausdrücklich, Gegenprüfung riskanter Changes oder Eskalation;
 *  nicht konfiguriert oder ausgefallen → strong, dann default. */
/** v2008 — 'ultra_fallback': Ersatz für ultra mit einem Modell eines anderen Anbieters (z. B. gpt-6.3-astra hinter claude-fable-5-2);
 *  nie direkt angesteuert, nur wenn ultra ausfällt oder nicht konfiguriert ist — erst danach strong. */
export type ModelTier = 'default' | 'medium' | 'strong' | 'ultra' | 'ultra_fallback' | 'fast' | 'embeddings' | 'local' | 'fallback';

export type MultiModelConfig = {
  [K in ModelTier]?: LLMProviderConfig;
} & {
  default: LLMProviderConfig;
  /** v1205 — Tagesbudget für LLM-Kosten in USD; der Degradations-Wächter meldet eine Überschreitung mit einem Satz. */
  tagesbudgetUsd?: number;
};

export interface LLMMessage {
  role: 'user' | 'assistant';
  content: string | LLMContentBlock[];
}

export type LLMContentBlock =
  | LLMTextBlock
  | LLMImageBlock
  | LLMToolUseBlock
  | LLMToolResultBlock;

export interface LLMImageBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export interface LLMTextBlock {
  type: 'text';
  text: string;
}

export interface LLMToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface LLMToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export interface LLMRequest {
  messages: LLMMessage[];
  system?: string;
  tools?: ToolDefinition[];
  maxTokens?: number;
  temperature?: number;
  tier?: ModelTier;
  /**
   * Reasoning depth for reasoning-capable models (gpt-5.5/5.6, o-series).
   * Ignored by chat models and non-OpenAI providers.
   * - `none`: no internal reasoning (fastest, cheapest)
   * - `low`: minimal reasoning
   * - `medium`: default
   * - `high`: deep reasoning
   * - `xhigh`: maximum reasoning (slowest, most expensive)
   * - `max` (v1099): tiefste Stufe der GPT-5.6-Familie — existiert NUR in der
   *   Responses-API; auf dem chat/completions-Pfad wird sie zu `xhigh`.
   */
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /**
   * v1099 — Responses-API-Kontinuität (Etappe 2): ID der vorherigen Antwort
   * DERSELBEN Tool-Schleife. Der OpenAI-Provider sendet dann nur die neuen
   * Tool-Ergebnisse (der Server kennt den Rest inkl. Reasoning-Items);
   * andere Provider ignorieren das Feld — die messages bleiben vollständig.
   */
  previousResponseId?: string;
  /** v1693 (K2) — Gesprächsschlüssel für die Cache-Diagnose (Vergleich mit der vorigen Antwort desselben Gesprächs); nur Messung */
  cacheDiagnose?: string;
  /**
   * v1694 (K1) — Gesprächsschlüssel für das Cache-Routing: OpenAI-kompatible Provider bilden den prompt_cache_key daraus statt
   * aus dem ganzen Systemprompt (dessen wechselnde Teile gaben jeder Nachricht einen neuen Schlüssel — Diagnose 27.10.:
   * prompt_cache_key_changed). Ändert nichts am gesendeten Inhalt.
   */
  gespraech?: string;
}

/** v1693 (K2) — Ergebnis der Cache-Diagnose eines Aufrufs (Anthropic diagnostics / OpenAI prompt_cache_diagnostics) */
export interface CacheDiagnose {
  ergebnis: 'erster' | 'treffer' | 'abweichung' | 'keine_basis' | 'nicht_verfuegbar' | 'ausstehend';
  /** bei abweichung: z. B. system_changed, tools_changed, prompt_cache_key_changed, input_changed */
  grund?: string;
  /** geschätzte Token nach dem Abweichungspunkt (Größenordnung, keine Abrechnungszahl) */
  verloreneToken?: number;
}

export interface LLMResponse {
  content: string;
  model?: string;
  toolCalls?: ToolCall[];
  usage: LLMUsage;
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence';
  /** v1099 — Responses-API: ID dieser Antwort (für previousResponseId der nächsten Tool-Runde). */
  responseId?: string;
  /** v1659 — vom Router verbuchte Kosten dieses einen Aufrufs (Cache-Lesen und -Schreiben berücksichtigt) */
  kostenUsd?: number;
  /** v1693 (K2) — Cache-Diagnose dieses Aufrufs, falls angefordert */
  cacheDiagnose?: CacheDiagnose;
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  content: string;
  isError?: boolean;
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  /** v2029 — Anthropic: inputTokens zählt Cache-Lesen und -Schreiben NICHT mit (OpenAI, Google: mitgezählt) */
  inputOhneCache?: boolean;
}

export interface LLMStreamEvent {
  type: 'text_delta' | 'tool_use_start' | 'tool_use_delta' | 'message_complete';
  text?: string;
  toolCall?: Partial<ToolCall>;
  response?: LLMResponse;
}
