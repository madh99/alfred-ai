import { describe, it, expect } from 'vitest';
import { calculateCost } from './token-costs.js';
import { OpenAIProvider } from './providers/openai.js';

// v2029 — zwei Zählweisen des Inputs
describe('v2029 Kosten mit Cache', () => {
  it('OpenAI: geschriebene Tokens sind im Input enthalten und kosten das 1,25-Fache', () => {
    // 100k gesamt: 50k gelesen (0,10), 40k geschrieben (2,50), 10k frisch (2,00)
    expect(calculateCost('gpt-6.2-sol', { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 50_000, cacheCreationTokens: 40_000 })).toBeCloseTo(0.005 + 0.1 + 0.02, 6);
    expect(calculateCost('gpt-6.2-sol', { inputTokens: 100_000, outputTokens: 0, cacheReadTokens: 50_000 })).toBeCloseTo(0.005 + 0.1, 6);
  });
  it('Anthropic: input_tokens zählt ohne Cache — der frische Teil wird nicht mehr auf 0 gerechnet', () => {
    expect(calculateCost('claude-fable-5-2', { inputTokens: 14_000, outputTokens: 0, cacheReadTokens: 190_000, inputOhneCache: true })).toBeCloseTo(0.112 + 0.038, 6);
  });
  it('Responses-Antwort liefert die geschriebenen Tokens', () => {
    const p = new OpenAIProvider({ provider: 'openai', apiKey: 'test', model: 'gpt-6.2-sol' } as never) as unknown as { mapResponsesResponse: (r: unknown) => { usage: Record<string, number> } };
    expect(p.mapResponsesResponse({ usage: { input_tokens: 100, output_tokens: 1, input_tokens_details: { cached_tokens: 20, cache_write_tokens: 70 } } }).usage).toEqual({ inputTokens: 100, outputTokens: 1, cacheReadTokens: 20, cacheCreationTokens: 70 });
  });
});
