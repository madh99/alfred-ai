import OpenAI from 'openai';
import { createHash } from 'node:crypto'; // v1355 Cache-Schlüssel
import type {
  LLMProviderConfig,
  LLMRequest,
  LLMResponse,
  LLMStreamEvent,
  LLMMessage,
  ToolCall,
  ToolDefinition,
} from '@alfred/types';
import { DiagnoseKette, istDiagnoseAblehnung, openaiDiagnose } from '../cache-diagnose.js';
import { entwicklerNachricht, haltepunkteAktiv, markiereLetzteNachricht } from '../cache-haltepunkte.js';
import { LLMProvider, lookupContextWindow, withPrematureCloseRetry, KEIN_SCHLUESSEL } from '../provider.js';
import { modellKern } from '../token-costs.js'; // v2008

/** v1703 — Modus des prompt_cache_key am echten OpenAI-Endpunkt */
export function openaiCacheKeyModus(env: Record<string, string | undefined> = process.env): 'aus' | 'gespraech' | 'inhalt' {
  const w = (env.ALFRED_OPENAI_CACHE_KEY ?? '').trim().toLowerCase();
  return w === 'gespraech' || w === 'inhalt' ? w : 'aus';
}

/**
 * Realfall 17.11. (Notbetrieb auf mistral-large-latest): OpenAI-kompatible Anbieter liefern `content` nicht nur als Text,
 * sondern auch als Liste von Bausteinen ({type:'text',text}, {type:'thinking',…}, {type:'reference',…}). Alles danach
 * erwartet Text — nur Text-Bausteine zählen, Denk- und Verweis-Bausteine fallen weg, Unbekanntes wird leer statt Absturz.
 */
export function inhaltAlsText(inhalt: unknown): string {
  if (typeof inhalt === 'string') return inhalt;
  if (!Array.isArray(inhalt)) return '';
  let text = '';
  for (const b of inhalt) {
    if (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string') text += (b as { text: string }).text;
  }
  return text;
}

export class OpenAIProvider extends LLMProvider {
  private client!: OpenAI;

  constructor(config: LLMProviderConfig) {
    super(config);
  }

  async initialize(): Promise<void> {
    this.client = new OpenAI({
      apiKey: this.config.apiKey || KEIN_SCHLUESSEL,                    // v2009 — nie OPENAI_API_KEY aus der Umgebung
      baseURL: this.config.baseUrl ?? 'https://api.openai.com/v1',     // v2009 — nie OPENAI_BASE_URL aus der Umgebung
      maxRetries: 5,
      // v919 — Wurzel-Fix: Das openai-SDK ist auf v6 aktualisiert (nutzt natives
      // `fetch`/undici, KEIN node-fetch v2 mehr → behebt „Premature close" für openai
      // UND mistral an der Wurzel). Der explizite `fetch: globalThis.fetch` bleibt als
      // Gürtel-und-Hosenträger (erzwingt nativen fetch unabhängig vom SDK-Default).
      fetch: globalThis.fetch as unknown as NonNullable<ConstructorParameters<typeof OpenAI>[0]>['fetch'],
    });
    const cw = lookupContextWindow(this.config.model);
    if (cw) this.contextWindow = cw;
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    // v1099 — Reasoning-Modelle sprechen die Responses-API: reasoning_effort
    // funktioniert dort ZUSAMMEN mit Function-Tools (chat/completions verbietet
    // die Kombination — der Haupt-Loop lief bisher ohne Reasoning), Effort
    // „max" (GPT-5.6) wird möglich und Reasoning lebt per previousResponseId
    // über Tool-Runden weiter. Fällt bei Endpoint-Problemen auf chat zurück.
    if (this.useResponsesApi()) {
      try {
        return await withPrematureCloseRetry(() => this.completeViaResponses(request));
      } catch (err) {
        if (!this.shouldFallbackToChat(err)) throw err;
        console.warn(`[OpenAIProvider] Responses-API-Fallback auf chat/completions: ${(err as Error).message?.slice(0, 160)}`);
      }
    }
    const messages = this.mapMessages(request.messages, request.system);
    const tools = request.tools ? this.mapTools(request.tools) : undefined;
    // gpt-5.5 limitation: chat/completions does NOT accept reasoning_effort + tools
    // simultaneously — would need /v1/responses endpoint. When tools are present we
    // drop the effort parameter and let the API use its default (medium).
    const reasoningEffort = tools ? undefined : this.reasoningEffortParam(request.reasoningEffort);

    // SDK v4.104 only types 'low'|'medium'|'high'; 'none'/'xhigh' (gpt-5.5) are accepted
    // by the API but not yet in the SDK's enum — cast to bypass narrow typing.
    const params = {
      model: this.config.model,
      ...this.tokenLimitParam(request.maxTokens),
      temperature: this.safeTemperature(request.temperature),
      messages,
      ...(tools ? { tools } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      ...this.extraRequestParams(request),
    } as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming;

    // v916 — Retry bei transientem node-fetch „Premature close" (gzip-Stream-Abbruch).
    const response = await withPrematureCloseRetry(() => this.client.chat.completions.create(params));

    return this.mapResponse(response);
  }

  /**
   * Hook for subclasses to inject provider-specific extra params into chat completion
   * requests (e.g. Mistral's `prompt_cache_key`). The OpenAI SDK passes unknown fields
   * through in the request body. Default: no extras.
   */
  protected extraRequestParams(request: LLMRequest): Record<string, unknown> {
    // v1355 — beim echten OpenAI-Endpunkt den Cache-Schlüssel mitschicken: Anfragen mit demselben System und denselben
    // Werkzeugen landen so auf demselben Cache (Live-Probe 11.10. gpt-6.1-sol: 3 219 von 3 222 Tokens gecacht).
    // Andere OpenAI-kompatible Endpunkte (OpenRouter, OpenWebUI) bekommen nichts Unbekanntes geschickt.
    if (!this.istEchterOpenAiEndpunkt()) return {};
    // v1703 (K1-Test, Owner 28.10.) — OpenAI empfiehlt, prompt_cache_key wegzulassen, wenn keine getrennte Cache-Abrechnung je
    // Nutzer nötig ist; mit Schlüssel je Gespräch traf die erste Runde trotz gleichem Prompt-Anfang 0 Token. Schalter
    // ALFRED_OPENAI_CACHE_KEY: aus (Standard im Test) | gespraech (v1694) | inhalt (v1355).
    if (openaiCacheKeyModus() === 'aus') return {};
    const key = this.computeCacheKey(request);
    return key ? { prompt_cache_key: key } : {};
  }

  /** v1355 — kein eigener baseUrl oder api.openai.com. */
  protected istEchterOpenAiEndpunkt(): boolean {
    const u = this.config.baseUrl;
    return !u || /^https:\/\/api\.openai\.com(\/|$)/i.test(u);
  }

  /**
   * Stabiler Cache-Schlüssel je (System + Werkzeuge), 32 Hex-Zeichen. undefined, wenn beides fehlt — für einen leeren
   * Aufbau bringt ein Schlüssel nichts. (v596 für Mistral eingeführt, v1355 in die Basisklasse gezogen.)
   */
  protected computeCacheKey(request: LLMRequest): string | undefined {
    if (openaiCacheKeyModus() === 'inhalt') request = { ...request, gespraech: undefined };
    // v1694 (K1) — je Gespräch ein fester Schlüssel: alle Nachrichten eines Fadens landen beim selben Cache, der gleiche
    // Anfang des Prompts wird wiederverwendet. Ohne Gespräch (Hintergrundjobs) bleibt der bisherige Schlüssel (v1355).
    if (request.gespraech) return createHash('sha256').update(`gespraech|${this.config.model}|${request.gespraech}`).digest('hex').slice(0, 32);
    const hasSystem = typeof request.system === 'string' && request.system.length > 0;
    const hasTools = Array.isArray(request.tools) && request.tools.length > 0;
    if (!hasSystem && !hasTools) return undefined;
    const seed = `${request.system ?? ''}\n${JSON.stringify(request.tools ?? [])}`;
    return createHash('sha256').update(seed).digest('hex').slice(0, 32);
  }

  async *stream(request: LLMRequest): AsyncIterable<LLMStreamEvent> {
    // v1099 — Reasoning-Modelle streamen über die Responses-API (siehe complete()).
    if (this.useResponsesApi()) {
      let fellBack = false;
      try {
        yield* this.streamViaResponses(request);
      } catch (err) {
        if (!this.shouldFallbackToChat(err)) throw err;
        console.warn(`[OpenAIProvider] Responses-Stream-Fallback auf chat/completions: ${(err as Error).message?.slice(0, 160)}`);
        fellBack = true;
      }
      if (!fellBack) return;
    }
    const messages = this.mapMessages(request.messages, request.system);
    const tools = request.tools ? this.mapTools(request.tools) : undefined;
    // Same gpt-5.5 chat/completions tool+effort incompatibility — see complete().
    const reasoningEffort = tools ? undefined : this.reasoningEffortParam(request.reasoningEffort);

    const params = {
      model: this.config.model,
      ...this.tokenLimitParam(request.maxTokens),
      temperature: this.safeTemperature(request.temperature),
      messages,
      ...(tools ? { tools } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      ...this.extraRequestParams(request),
      stream: true,
    } as unknown as OpenAI.ChatCompletionCreateParamsStreaming;

    const stream = await this.client.chat.completions.create(params);

    let currentToolCallId: string | undefined;
    let currentToolCallName: string | undefined;
    let currentToolCallArgs = '';
    let fullContent = '';
    const toolCalls: ToolCall[] = [];
    let finishReason: string | null = null;
    let promptTokens = 0;
    let completionTokens = 0;
    let cachedTokens = 0;

    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (!choice) continue;

      const delta = choice.delta;

      // Handle text content (Realfall 17.11.: Mistral liefert auch Listen von Bausteinen → inhaltAlsText)
      const deltaText = inhaltAlsText(delta?.content);
      if (deltaText) {
        fullContent += deltaText;
        yield { type: 'text_delta', text: deltaText };
      }

      // Handle tool calls
      if (delta?.tool_calls) {
        for (const toolCallDelta of delta.tool_calls) {
          if (toolCallDelta.id) {
            // New tool call starting - flush previous if any
            if (currentToolCallId) {
              let parsedArgs: Record<string, unknown>;
              try { parsedArgs = JSON.parse(currentToolCallArgs || '{}'); }
              catch { parsedArgs = {}; }
              toolCalls.push({
                id: currentToolCallId,
                name: currentToolCallName!,
                input: parsedArgs,
              });
            }
            currentToolCallId = toolCallDelta.id;
            currentToolCallName = toolCallDelta.function?.name;
            currentToolCallArgs = toolCallDelta.function?.arguments ?? '';
            yield {
              type: 'tool_use_start',
              toolCall: {
                id: currentToolCallId,
                name: currentToolCallName,
              },
            };
          } else if (toolCallDelta.function?.arguments) {
            // Arguments are accumulated as a string during streaming and parsed at completion
            currentToolCallArgs += toolCallDelta.function.arguments;
            yield {
              type: 'tool_use_delta',
              toolCall: {
                input: toolCallDelta.function.arguments as unknown as Record<string, unknown>,
              },
            };
          }
        }
      }

      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      // Capture usage from the final chunk if available
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens;
        completionTokens = chunk.usage.completion_tokens;
        cachedTokens = (chunk.usage as any).prompt_tokens_details?.cached_tokens ?? 0;
      }
    }

    // Flush last tool call if any
    if (currentToolCallId) {
      let parsedArgs: Record<string, unknown>;
      try { parsedArgs = JSON.parse(currentToolCallArgs || '{}'); }
      catch { parsedArgs = {}; }
      toolCalls.push({
        id: currentToolCallId,
        name: currentToolCallName!,
        input: parsedArgs,
      });
    }

    yield {
      type: 'message_complete',
      response: {
        content: fullContent,
        model: this.config.model,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        usage: {
          inputTokens: promptTokens,
          outputTokens: completionTokens,
          cacheReadTokens: cachedTokens,
        },
        stopReason: this.mapStopReason(finishReason),
      },
    };
  }

  isAvailable(): boolean {
    return !!this.config.apiKey;
  }

  async embed(text: string): Promise<import('../provider.js').EmbeddingResult | undefined> {
    try {
      const embeddingModel = this.config.model ?? 'text-embedding-3-small';
      // v916 — Retry bei transientem node-fetch „Premature close" (gzip-Stream-Abbruch).
      // v1495 — Format ausdrücklich „float": Ohne Angabe fordert das SDK base64 an und dekodiert die Antwort.
      // Mistral liefert trotzdem ein Zahlen-Array → das SDK machte daraus 256 Nullen (alle Embeddings seit 30.03.).
      const response = await withPrematureCloseRetry(() => this.client.embeddings.create({
        model: embeddingModel,
        input: text,
        encoding_format: 'float',
      }));
      const data = response.data[0];
      if (!Array.isArray(data?.embedding)) return undefined;
      return {
        embedding: data.embedding,
        model: embeddingModel,
        dimensions: data.embedding.length,
        totalTokens: response.usage?.total_tokens ?? 0,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[OpenAIProvider] embed() failed: ${msg}`);
      return undefined;
    }
  }

  supportsEmbeddings(): boolean {
    return true;
  }

  // ── v1099 — Responses-API-Pfad (Reasoning + Tools zusammen) ─────────────

  /** Reasoning-Modelle nehmen die Responses-API; responsesApi:false in der Provider-Config schaltet zurück. */
  private useResponsesApi(): boolean {
    return this.isReasoningModel() && (this.config as { responsesApi?: boolean }).responsesApi !== false;
  }

  /** Nur bei Endpoint-/Parameter-Problemen zurückfallen — echte Fehler (Rate-Limit, Auth) gehören dem Aufrufer. */
  private shouldFallbackToChat(err: unknown): boolean {
    const status = (err as { status?: number }).status;
    const msg = err instanceof Error ? err.message : String(err);
    return status === 404 || (status === 400 && /not supported|unknown parameter|unsupported|invalid model/i.test(msg));
  }

  /** LLMMessages (Anthropic-Blockstil) → Responses-input-Items. */
  private mapResponsesInput(messages: LLMMessage[]): Array<Record<string, unknown>> {
    const items: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        items.push({ role: msg.role, content: msg.content });
        continue;
      }
      if (msg.role === 'assistant') {
        const text = msg.content.filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text').map(b => b.text).join('\n');
        if (text.trim()) items.push({ role: 'assistant', content: text });
        for (const b of msg.content) {
          if (b.type === 'tool_use') {
            items.push({ type: 'function_call', call_id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) });
          }
        }
        continue;
      }
      const content: Array<Record<string, unknown>> = [];
      for (const b of msg.content) {
        if (b.type === 'text') content.push({ type: 'input_text', text: b.text });
        else if (b.type === 'image') content.push({ type: 'input_image', image_url: `data:${b.source.media_type};base64,${b.source.data}` });
        else if (b.type === 'tool_result') {
          // Tool-Ergebnisse sind Top-Level-Items (nicht Message-Content)
          items.push({ type: 'function_call_output', call_id: b.tool_use_id, output: b.is_error ? `FEHLER: ${b.content}` : b.content });
        }
      }
      if (content.length > 0) items.push({ role: 'user', content });
    }
    return items;
  }

  /** ToolDefinitions → Responses-Tools (FLACHES Format, nicht unter "function" verschachtelt wie bei chat). */
  private mapResponsesTools(tools: NonNullable<LLMRequest['tools']>): Array<Record<string, unknown>> {
    return tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema, strict: false }));
  }

  private buildResponsesParams(request: LLMRequest): Record<string, unknown> {
    // Etappe 2 — Kontinuität: kennt der Server die Vorrunde (previousResponseId),
    // schicken wir NUR die neuen Tool-Ergebnisse der letzten Message; Reasoning-
    // Items und Historie leben serverseitig weiter (store ist API-Default true).
    let input: Array<Record<string, unknown>>;
    if (request.previousResponseId) {
      const last = request.messages[request.messages.length - 1];
      // v1269 — Bilder aus Werkzeugergebnissen (Bildschirmfoto) hängen als Nutzer-Item hinter den Tool-Ergebnissen
      // derselben Nachricht; sie müssen mit, sonst sieht das Modell nur den Text (Realfall 07.10.: „nur der Fenstertitel")
      input = last ? this.mapResponsesInput([last]).filter(i => i.type === 'function_call_output' || i.role === 'user') : [];
      if (input.length === 0) input = this.mapResponsesInput(request.messages); // Kontrakt verletzt → voll senden
    } else {
      input = this.mapResponsesInput(request.messages);
    }
    // v1704 (K1c) — erste Runde: Systemprompt als Entwickler-Nachricht mit ausdrücklichen Cache-Haltepunkten; Folgerunden einer so
    // begonnenen Kette schicken den Systemprompt NICHT erneut (er liegt in der gespeicherten Vorrunde), sonst wie bisher
    const fortsetzung = !!request.previousResponseId && input.some(i => i.type === 'function_call_output');
    let ohneInstructions = false, explizit = false;
    if (fortsetzung) ohneInstructions = this.k1cKetten.has(request.previousResponseId!);
    else if (request.system && request.gespraech && !this.k1cAus && this.istEchterOpenAiEndpunkt() && haltepunkteAktiv(this.config.model)) { // nur Gespräche: Einzelaufrufe (Hintergrund) hätten nur Schreibkosten
      input = [entwicklerNachricht(request.system), ...markiereLetzteNachricht(input)];
      ohneInstructions = true; explizit = true;
    }
    const diag = this.diagnoseParam(request).prompt_cache_options as Record<string, unknown> | undefined; // v1693 (K2) — nur Messung
    const cacheOptionen = { ...(explizit ? { mode: 'explicit' } : {}), ...(diag ?? {}) };
    // v1917 — Live-Probe 21.11.: gpt-6.2-sol und gpt-6.2-astra lehnen effort 'none' mit 400 ab („Supported values are: 'low', …,
    // 'max'“); bisher ging der Wert hier ungefiltert hinaus (der chat-Weg bildete schon none→low ab). 'max' bleibt erhalten.
    const effort = request.reasoningEffort === 'none' && this.isReasoningModel() && /^gpt-6/.test(this.modellKern()) ? 'low' : request.reasoningEffort;
    return {
      model: this.config.model,
      input,
      ...(request.system && !ohneInstructions ? { instructions: request.system } : {}),
      max_output_tokens: request.maxTokens ?? this.config.maxTokens ?? 4096,
      ...(request.tools && request.tools.length > 0 ? { tools: this.mapResponsesTools(request.tools) } : {}),
      ...(effort ? { reasoning: { effort } } : {}),
      ...(request.previousResponseId && input.some(i => i.type === 'function_call_output')
        ? { previous_response_id: request.previousResponseId } : {}),
      ...this.extraRequestParams(request), // v1355 — prompt_cache_key auch im Responses-Weg (gpt-6.1-sol)
      ...(Object.keys(cacheOptionen).length ? { prompt_cache_options: cacheOptionen } : {}),
      // temperature bewusst weggelassen — Reasoning-Modelle lehnen sie ab
    };
  }

  private mapResponsesResponse(r: {
    id?: string; status?: string;
    incomplete_details?: { reason?: string } | null;
    output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }>; call_id?: string; name?: string; arguments?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } };
  }): LLMResponse {
    let content = '';
    const toolCalls: ToolCall[] = [];
    for (const item of r.output ?? []) {
      if (item.type === 'message') {
        for (const c of item.content ?? []) if (c.type === 'output_text' && c.text) content += c.text;
      } else if (item.type === 'function_call' && item.call_id && item.name) {
        let input: Record<string, unknown> = {};
        try { input = JSON.parse(item.arguments || '{}'); } catch { /* leere Args */ }
        toolCalls.push({ id: item.call_id, name: item.name, input });
      }
    }
    return {
      content,
      model: this.config.model,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: {
        inputTokens: r.usage?.input_tokens ?? 0,
        outputTokens: r.usage?.output_tokens ?? 0,
        cacheReadTokens: r.usage?.input_tokens_details?.cached_tokens ?? 0,
        ...(r.usage?.input_tokens_details?.cache_write_tokens ? { cacheCreationTokens: r.usage.input_tokens_details.cache_write_tokens } : {}), // v2029
      },
      // v1650 — abgeschnitten geht vor tool_use: ein Werkzeugaufruf am Limit hat unvollständige Argumente
      stopReason: r.status === 'incomplete' && r.incomplete_details?.reason === 'max_output_tokens' ? 'max_tokens'
        : toolCalls.length > 0 ? 'tool_use' : 'end_turn',
      ...(r.id ? { responseId: r.id } : {}),
    };
  }

  /** v1693 (K2) — letzte Antwort-ID je Gespräch; nur echter OpenAI-Endpunkt, nur Responses-Weg */
  private readonly diagnose = new DiagnoseKette();
  /** v1704 (K1c) — Antwort-IDs von Ketten, die mit Entwickler-Nachricht begonnen haben (Folgerunden ohne instructions) */
  private readonly k1cKetten = new Set<string>();
  private k1cAus = false;
  private merkeK1c(params: Record<string, unknown>, request: LLMRequest, responseId: string | undefined): void {
    if (!responseId || !request.system || 'instructions' in params) return;
    this.k1cKetten.add(responseId);
    if (this.k1cKetten.size > 2000) this.k1cKetten.delete(this.k1cKetten.values().next().value!);
  }
  /** v1704 — lehnt die API die Haltepunkte ab (400 mit Feldnamen), ohne sie wiederholen und für diese Instanz abschalten */
  private k1cAbgelehnt(err: unknown, params: Record<string, unknown>): boolean {
    const opt = params.prompt_cache_options as { mode?: string } | undefined;
    if (this.k1cAus || opt?.mode !== 'explicit') return false;
    const status = (err as { status?: number })?.status;
    const text = String((err as { message?: string })?.message ?? err ?? '');
    if (status !== 400 || !/prompt_cache_breakpoint|prompt_cache_options|developer|mode/i.test(text)) return false;
    this.k1cAus = true;
    console.warn('[OpenAIProvider] v1704 Cache-Haltepunkte abgelehnt — für ' + this.config.model + ' abgeschaltet: ' + text.slice(0, 160));
    return true;
  }

  private diagnoseParam(request: LLMRequest): Record<string, unknown> {
    if (!this.diagnose.aktiv(request.cacheDiagnose) || !this.istEchterOpenAiEndpunkt()) return {};
    const vorher = this.diagnose.vorher(request.cacheDiagnose);
    return vorher ? { prompt_cache_options: { comparison_response_id: vorher } } : {};
  }
  private diagnoseAbgelehnt(err: unknown): boolean {
    if (this.diagnose.aus || !istDiagnoseAblehnung(err, 'prompt_cache_options')) return false;
    this.diagnose.aus = true;
    console.warn('[OpenAIProvider] v1693 Cache-Diagnose abgelehnt — für ' + this.config.model + ' abgeschaltet');
    return true;
  }
  private mitDiagnose(r: LLMResponse, request: LLMRequest, roh: unknown, params: Record<string, unknown>): LLMResponse {
    if (!this.diagnose.aktiv(request.cacheDiagnose) || !this.istEchterOpenAiEndpunkt()) return r;
    this.diagnose.merke(request.cacheDiagnose, r.responseId);
    const d = openaiDiagnose((roh as { prompt_cache_diagnostics?: unknown })?.prompt_cache_diagnostics, !!(params.prompt_cache_options as { comparison_response_id?: string } | undefined)?.comparison_response_id);
    return d ? { ...r, cacheDiagnose: d } : r;
  }

  private async completeViaResponses(request: LLMRequest): Promise<LLMResponse> {
    let params = this.buildResponsesParams(request);
    let response: unknown;
    try {
      response = await (this.client.responses.create(params as never) as Promise<unknown>);
    } catch (err) {
      if (!this.k1cAbgelehnt(err, params) && (!('prompt_cache_options' in params) || !this.diagnoseAbgelehnt(err))) throw err;
      params = this.buildResponsesParams(request);
      response = await (this.client.responses.create(params as never) as Promise<unknown>);
    }
    this.merkeK1c(params, request, (response as { id?: string })?.id);
    return this.mitDiagnose(this.mapResponsesResponse(response as Parameters<OpenAIProvider['mapResponsesResponse']>[0]), request, response, params);
  }

  private async *streamViaResponses(request: LLMRequest): AsyncIterable<LLMStreamEvent> {
    let params: Record<string, unknown> = { ...this.buildResponsesParams(request), stream: true };
    let stream: AsyncIterable<Record<string, unknown>>;
    try {
      stream = await (this.client.responses.create(params as never) as unknown as Promise<AsyncIterable<Record<string, unknown>>>);
    } catch (err) {
      if (!this.k1cAbgelehnt(err, params) && (!('prompt_cache_options' in params) || !this.diagnoseAbgelehnt(err))) throw err;
      params = { ...this.buildResponsesParams(request), stream: true };
      stream = await (this.client.responses.create(params as never) as unknown as Promise<AsyncIterable<Record<string, unknown>>>);
    }
    for await (const ev of stream) {
      const type = ev.type as string;
      if (type === 'response.output_text.delta' && typeof ev.delta === 'string') {
        yield { type: 'text_delta', text: ev.delta };
      } else if (type === 'response.output_item.added') {
        const item = ev.item as { type?: string; call_id?: string; name?: string } | undefined;
        if (item?.type === 'function_call' && item.call_id && item.name) {
          yield { type: 'tool_use_start', toolCall: { id: item.call_id, name: item.name } };
        }
      } else if (type === 'response.function_call_arguments.delta' && typeof ev.delta === 'string') {
        yield { type: 'tool_use_delta', toolCall: { input: ev.delta as unknown as Record<string, unknown> } };
      } else if (type === 'response.completed' || type === 'response.incomplete') { // v1650 — auch am Ausgabelimit
        this.merkeK1c(params, request, (ev.response as { id?: string } | undefined)?.id);
        yield { type: 'message_complete', response: this.mitDiagnose(this.mapResponsesResponse(ev.response as Parameters<OpenAIProvider['mapResponsesResponse']>[0]), request, ev.response, params) };
      } else if (type === 'response.failed' || type === 'error') {
        const msg = (ev.response as { error?: { message?: string } } | undefined)?.error?.message
          ?? (ev as { message?: string }).message ?? 'Responses-Stream fehlgeschlagen';
        throw new Error(msg);
      }
    }
  }

  /**
   * Detect OpenAI reasoning models that use different API parameters.
   * Matches o1*, o3*, o4*, gpt-5, gpt-5.0, gpt-5.1, gpt-5.5, gpt-5.6 — but NOT gpt-5.2/5.3/5.4
   * v1097: gpt-5.6 (Luna/Terra/Sol) live verprobt 11.07. — temperature wird abgelehnt,
   * reasoning_effort none…xhigh ok (das neue Effort 'max' gibt es NUR in der Responses-API),
   * Tools+reasoning_effort in chat/completions weiterhin unvereinbar (wie gpt-5.5).
   * (gpt-5.2 restored support for temperature and is a "chat" model;
   *  gpt-5.5 is a frontier reasoning model with reasoning_effort).
   */
  /** v2008 — Modell ohne Anbieter-Präfix/Variante (OpenRouter „openai/gpt-6.2-sol“ → „gpt-6.2-sol“) für alle Modellregeln */
  protected modellKern(): string {
    return modellKern(this.config.model ?? '');
  }

  private isReasoningModel(): boolean {
    // v1156 — gpt-6-astra (Sept. 2026) ist laut Modellseite ein Reasoning-Modell
    // (reasoning.effort low…max, Responses- und Chat-API). Live-Probe stand wegen
    // leerem OpenAI-Guthaben aus — Verhalten analog gpt-5.6 angenommen.
    return /^(o[1-9]|gpt-6|gpt-5($|[.-][0156]))/.test(this.modellKern());
  }

  /**
   * Returns the reasoning_effort value to send to the OpenAI API.
   * Only reasoning models (gpt-5.5, o-series) accept this parameter — for chat models
   * we omit it entirely, otherwise the API rejects the call.
   */
  protected reasoningEffortParam(requested?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'): string | undefined {
    if (!requested) return undefined;
    if (!this.isReasoningModel()) return undefined;
    // v1156 — gpt-6-astra kennt laut Modellseite kein Effort 'none' (nur low…max)
    if (requested === 'none' && /^gpt-6/.test(this.modellKern())) return 'low';
    // v1099 — 'max' existiert nur in der Responses-API; chat/completions lehnt
    // es ab (live verprobt 11.07.) → beste verfügbare Stufe senden
    return requested === 'max' ? 'xhigh' : requested;
  }

  /**
   * Newer OpenAI models (gpt-5*, o1*, o3*, o4*) require `max_completion_tokens`
   * instead of `max_tokens`.  Returns the correct parameter for the current model.
   */
  protected tokenLimitParam(requestMax?: number): { max_tokens?: number; max_completion_tokens?: number } {
    const value = requestMax ?? this.config.maxTokens ?? 4096;
    if (/^(gpt-5|gpt-6|o[1-9])/.test(this.modellKern())) {
      return { max_completion_tokens: value };
    }
    return { max_tokens: value };
  }

  /**
   * Reasoning models (o1, o3, o4, gpt-5, gpt-5.1) reject temperature,
   * top_p, frequency_penalty, presence_penalty.  Returns undefined for
   * these models so the SDK omits the parameter.
   */
  protected safeTemperature(requested?: number): number | undefined {
    if (this.isReasoningModel()) return undefined;
    return requested ?? this.config.temperature;
  }

  private mapMessages(
    messages: LLMMessage[],
    system?: string,
  ): OpenAI.ChatCompletionMessageParam[] {
    const mapped: OpenAI.ChatCompletionMessageParam[] = [];

    if (system) {
      mapped.push({ role: 'system', content: system });
    }

    for (const msg of messages) {
      if (typeof msg.content === 'string') {
        mapped.push({ role: msg.role, content: msg.content });
        continue;
      }

      // Content is LLMContentBlock[] - need to split by block type
      const textParts: OpenAI.ChatCompletionContentPart[] = [];
      const toolUseParts: OpenAI.ChatCompletionMessageToolCall[] = [];
      const toolResultParts: { tool_call_id: string; content: string }[] = [];

      for (const block of msg.content) {
        switch (block.type) {
          case 'text':
            textParts.push({ type: 'text', text: block.text });
            break;
          case 'image':
            textParts.push({
              type: 'image_url',
              image_url: {
                url: `data:${block.source.media_type};base64,${block.source.data}`,
              },
            });
            break;
          case 'tool_use':
            toolUseParts.push({
              id: block.id,
              type: 'function',
              function: {
                name: block.name,
                arguments: JSON.stringify(block.input),
              },
            });
            break;
          case 'tool_result':
            toolResultParts.push({
              tool_call_id: block.tool_use_id,
              content: block.content,
            });
            break;
        }
      }

      // Assistant messages with tool calls
      if (msg.role === 'assistant' && toolUseParts.length > 0) {
        const textContent = textParts.map((p) => (p as { text: string }).text).join('');
        mapped.push({
          role: 'assistant',
          content: textContent || null,
          tool_calls: toolUseParts,
        });
      } else if (toolResultParts.length > 0) {
        // Tool result messages become separate 'tool' role messages
        for (const result of toolResultParts) {
          mapped.push({
            role: 'tool',
            tool_call_id: result.tool_call_id,
            content: result.content,
          });
        }
      } else if (textParts.length > 0) {
        if (msg.role === 'user') {
          mapped.push({ role: 'user', content: textParts });
        } else {
          mapped.push({ role: msg.role, content: textParts.map((p) => (p as { text: string }).text).join('') });
        }
      }
    }

    return mapped;
  }

  private mapTools(tools: ToolDefinition[]): OpenAI.ChatCompletionTool[] {
    return tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }

  private mapResponse(response: OpenAI.ChatCompletion): LLMResponse {
    const choice = response.choices[0];
    const message = choice?.message;

    const content = inhaltAlsText(message?.content);
    // v919 — openai-SDK v6: `tool_calls` ist eine Union (function|custom);
    // `.function` existiert nur beim function-Typ → per `tc.type` narrowen.
    const toolCalls: ToolCall[] | undefined = message?.tool_calls
      ?.map((tc): ToolCall | undefined => {
        if (tc.type !== 'function') return undefined;
        return {
          id: tc.id,
          name: tc.function.name,
          input: (() => { try { return JSON.parse(tc.function.arguments); } catch { return {}; } })(),
        };
      })
      .filter((x): x is ToolCall => x !== undefined);

    return {
      content,
      model: response.model ?? this.config.model,
      toolCalls: toolCalls && toolCalls.length > 0 ? toolCalls : undefined,
      usage: {
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
        cacheReadTokens: (response.usage as any)?.prompt_tokens_details?.cached_tokens ?? 0,
      },
      stopReason: this.mapStopReason(choice?.finish_reason ?? null),
    };
  }

  private mapStopReason(finishReason: string | null): LLMResponse['stopReason'] {
    switch (finishReason) {
      case 'stop':
        return 'end_turn';
      case 'tool_calls':
        return 'tool_use';
      case 'length':
        return 'max_tokens';
      default:
        return 'end_turn';
    }
  }
}
