import { describe, it, expect } from 'vitest';
import { getModelPricing, modellKern, calculateCost } from './token-costs.js';
import { lookupContextWindow } from './provider.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { MistralProvider } from './providers/mistral.js';
import { OpenRouterProvider } from './providers/openrouter.js';
import { nimmtKeineTemperatur, brauchtMaxCompletionTokens } from './modell-regeln.js';

// v2007 — Modell-Update Dezember 2026 (Live-Models-API 22.12.: claude-opus-5-6 / claude-sonnet-5-6 vom 21.12.; OpenAI gpt-6.3-astra 06.12.)
type P = { supportsTemperature(): boolean; thinkingParam(r: { reasoningEffort?: string }): Record<string, unknown>; lerneThinkingAusFehler(e: unknown): boolean };
const anthropic = (model: string) => new AnthropicProvider({ provider: 'anthropic', model, apiKey: 'x' }) as unknown as P;

describe('v2007 Anthropic — Opus 5.6 / Sonnet 5.6', () => {
  it('Preise: wie 5.5, Cache-Read 5 % (Opus $0.20, Sonnet $0.10); nicht mehr auf den Opus-5-Präfix ($5/$25)', () => {
    expect(getModelPricing('claude-opus-5-6')).toMatchObject({ input: 4.00, output: 20.00, cacheRead: 0.20, cacheWrite: 5.00 });
    expect(getModelPricing('claude-sonnet-5-6')).toMatchObject({ input: 2.00, output: 10.00, cacheRead: 0.10, cacheWrite: 2.50 });
    expect(lookupContextWindow('claude-opus-5-6')).toEqual({ maxInputTokens: 1_000_000, maxOutputTokens: 128_000 });
    expect(lookupContextWindow('claude-sonnet-5-6')).toEqual({ maxInputTokens: 1_000_000, maxOutputTokens: 128_000 });
  });
  it('keine temperature; Thinking immer an → sparsam nur über output_config.effort (kein disabled, kein between_tools)', () => {
    for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-7', 'claude-sonnet-5-9']) {
      const p = anthropic(m);
      expect(p.supportsTemperature(), m).toBe(false);
      expect(p.thinkingParam({ reasoningEffort: 'low' }), m).toEqual({ output_config: { effort: 'low' } });
      expect(p.thinkingParam({ reasoningEffort: 'none' }), m).toEqual({ output_config: { effort: 'low' } });
      expect(p.thinkingParam({ reasoningEffort: 'high' }), m).toEqual({});
    }
    expect(anthropic('claude-sonnet-5-5').thinkingParam({ reasoningEffort: 'low' })).toEqual({ thinking: { type: 'between_tools' } }); // 5.5 unverändert
  });
  it('Selbstheilung lernt aus der Sonnet-5.6-Ablehnung effort, nicht between_tools', () => {
    const p = anthropic('claude-sonnet-5-0x'); // unbekanntes künftiges Modell ohne feste Regel
    expect(p.thinkingParam({ reasoningEffort: 'low' })).toEqual({ thinking: { type: 'disabled' } });
    expect(p.lerneThinkingAusFehler({ status: 400, message: '"thinking.type.between_tools" is not supported for this model. Use "thinking.type.adaptive" and to minimize thinking, set "output_config.effort" to "low".' })).toBe(true);
    expect(p.thinkingParam({ reasoningEffort: 'low' })).toEqual({ output_config: { effort: 'low' } });
    const q = anthropic('claude-sonnet-5-0y');
    expect(q.lerneThinkingAusFehler({ status: 400, message: '"thinking.type.disabled" is not supported for this model. Use "thinking.type.adaptive" and to minimize thinking, set "output_config.effort" to "low".' })).toBe(true);
    expect(q.thinkingParam({ reasoningEffort: 'low' })).toEqual({ output_config: { effort: 'low' } });
  });
});

describe('v2007 OpenAI — gpt-6.3-astra', () => {
  it('eigener Preis statt generischem gpt-6 ($10/$50), Kontext 1.05M/128K', () => {
    expect(getModelPricing('gpt-6.3-astra')).toMatchObject({ input: 8.00, output: 40.00, cacheRead: 0.40 });
    expect(lookupContextWindow('gpt-6.3-astra')).toEqual({ maxInputTokens: 1_050_000, maxOutputTokens: 128_000 });
  });
});

describe('v2007 Mistral 5 Flash / Nano (Realfall Sonde 22.12.: jede Anfrage 400 wegen temperature)', () => {
  type M = { safeTemperature(t?: number): number | undefined; reasoningEffortParam(e?: string): string | undefined };
  const mistral = (model: string) => new MistralProvider({ provider: 'mistral', model, apiKey: 'x', temperature: 0.7 }) as unknown as M;
  it('keine temperature, Denkstufen nur low/high/max', () => {
    for (const m of ['mistral-5-flash', 'mistral-5-nano', 'mistral-5-0-flash']) {
      const p = mistral(m);
      expect(p.safeTemperature(0.7), m).toBeUndefined();
      expect(p.safeTemperature(), m).toBeUndefined();
      expect(p.reasoningEffortParam('none'), m).toBe('low');
      expect(p.reasoningEffortParam('low'), m).toBe('low');
      expect(p.reasoningEffortParam('medium'), m).toBeUndefined();
      expect(p.reasoningEffortParam('high'), m).toBe('high');
      expect(p.reasoningEffortParam('xhigh'), m).toBe('max');
    }
  });
  it('ältere Mistral-Modelle unverändert: temperature bleibt, kein reasoning_effort', () => {
    for (const m of ['mistral-large-latest', 'mistral-medium-latest', 'magistral-medium-latest', 'mistral-small-latest']) {
      expect(mistral(m).safeTemperature(0.7), m).toBe(0.7);
      expect(mistral(m).reasoningEffortParam('low'), m).toBeUndefined();
    }
  });
  it('bepreist (vorher keine Zeile → Kosten 0)', () => {
    expect(getModelPricing('mistral-5-flash')).toMatchObject({ input: 0.21, output: 0.60 });
    expect(getModelPricing('mistral-5-nano')).toMatchObject({ input: 0.105, output: 0.30 });
  });
});

describe('v2008 Modellkern — OpenRouter-/Anbieter-Schreibweisen', () => {
  it('Kern ohne Präfix/Variante, Claude-Punkt → Bindestrich', () => {
    expect(modellKern('anthropic/claude-opus-5.6')).toBe('claude-opus-5-6');
    expect(modellKern('openai/gpt-6.2-sol:batch')).toBe('gpt-6.2-sol');
    expect(modellKern('mistralai/mistral-5-flash')).toBe('mistral-5-flash');
    expect(modellKern('google/gemini-3.8-flash')).toBe('gemini-3.8-flash');
    expect(modellKern('gpt-6.2-sol')).toBe('gpt-6.2-sol'); // direkte IDs unverändert
  });
  it('Preis und Kontext auch für OpenRouter-IDs (vorher Kosten 0)', () => {
    expect(getModelPricing('anthropic/claude-opus-5.6')).toMatchObject({ input: 4.00, output: 20.00 });
    expect(getModelPricing('anthropic/claude-sonnet-5.6')).toMatchObject({ input: 2.00, output: 10.00 });
    expect(getModelPricing('openai/gpt-6.3-astra')).toMatchObject({ input: 8.00, output: 40.00 });
    expect(getModelPricing('mistralai/mistral-5-flash')).toMatchObject({ input: 0.21 });
    expect(lookupContextWindow('anthropic/claude-opus-5.6')).toEqual({ maxInputTokens: 1_000_000, maxOutputTokens: 128_000 });
    expect(lookupContextWindow('mistral-5-flash')?.maxInputTokens).toBe(1_048_576);
    expect(calculateCost('openai/gpt-6.2-sol', { inputTokens: 100_000, outputTokens: 0 })).toBeCloseTo(0.2);
  });
  it('OpenRouter: keine temperature für Claude 5.x / Opus 4.7+ / Mistral 5 / GPT-Reasoning, sonst wie bisher', () => {
    type O = { safeTemperature(t?: number): number | undefined; tokenLimitParam(n?: number): Record<string, number> };
    const or = (model: string) => new OpenRouterProvider({ provider: 'openrouter', model, apiKey: 'x', temperature: 0.7 }) as unknown as O;
    for (const m of ['anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-opus-4.8', 'mistralai/mistral-5-flash', 'openai/gpt-6.2-sol'])
      expect(or(m).safeTemperature(0.7), m).toBeUndefined();
    for (const m of ['anthropic/claude-sonnet-4.6', 'meta-llama/llama-4-maverick', 'mistralai/mistral-large'])
      expect(or(m).safeTemperature(0.7), m).toBe(0.7);
    expect(or('openai/gpt-6.2-sol').tokenLimitParam(100)).toEqual({ max_completion_tokens: 100 });
  });
});

describe('v2008 gemeinsame Modellregeln (Nebenwege ohne Provider-Klasse)', () => {
  it('temperature und Token-Feld je Modell', () => {
    for (const m of ['gpt-6.2-sol', 'gpt-5.6-sol', 'o3', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-4-8', 'mistral-5-flash', 'anthropic/claude-opus-5.6'])
      expect(nimmtKeineTemperatur(m), m).toBe(true);
    for (const m of ['mistral-small-latest', 'mistral-large-latest', 'claude-sonnet-4-6', 'gpt-4o', 'gemini-3.8-flash', 'llama3.2'])
      expect(nimmtKeineTemperatur(m), m).toBe(false);
    expect(brauchtMaxCompletionTokens('gpt-6.2-sol')).toBe(true);
    expect(brauchtMaxCompletionTokens('openai/gpt-6.3-astra')).toBe(true);
    expect(brauchtMaxCompletionTokens('mistral-small-latest')).toBe(false);
  });
});
