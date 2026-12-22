import { describe, it, expect } from 'vitest';
import { getModelPricing } from './token-costs.js';
import { lookupContextWindow } from './provider.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { MistralProvider } from './providers/mistral.js';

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
