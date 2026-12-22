import { modellKern } from './token-costs.js';

/**
 * v2008 — Gemeinsame Parameterregeln für Aufrufe, die NICHT über die Provider-Klassen laufen (eigene fetch-Wege wie
 * der KG-Entity-Linker) und für OpenRouter. Eine Liste statt verstreuter Regex-Kopien — sonst scheitert jeder Nebenweg
 * beim nächsten Modellwechsel mit 400 (Realfall 22.12.: Mistral 5 lehnt temperature ab).
 *
 * Arbeitet auf dem Modellkern, versteht also auch OpenRouter-Schreibweisen („anthropic/claude-opus-5.6“).
 */
export function nimmtKeineTemperatur(model: string): boolean {
  const k = modellKern(model);
  return /^(o[1-9]|gpt-6|gpt-5($|[.-][0156]))/.test(k)                                  // OpenAI-Reasoning-Modelle
    || /^claude-((fable|mythos|sonnet|opus|haiku)-([5-9]|\d{2,})\b|opus-4-([7-9]))/.test(k) // Claude ab Opus 4.7 und die 5er-Generation
    || /^mistral-([5-9]|\d{2,})(\b|-)/.test(k);                                            // Mistral 5 (temperature über reasoning_effort)
}

/** OpenAI-Modelle ab GPT-5 und die o-Serie verlangen max_completion_tokens statt max_tokens. */
export function brauchtMaxCompletionTokens(model: string): boolean {
  return /^(gpt-5|gpt-6|o[1-9])/.test(modellKern(model));
}
