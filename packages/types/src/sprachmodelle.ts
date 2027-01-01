/**
 * v2070 — Sprachmodelle von Mistral an einer Stelle. Die Vorgänger (voxtral-mini-2602, voxtral-mini-transcribe-realtime-2602,
 * voxtral-mini-tts-2603) schaltet Mistral laut Modellliste unseres Kontos am 28.02.2027 ab. Feste Versionen statt `-latest`:
 * der Alias zeigte am 01.01.2027 noch auf das abgekündigte Modell.
 */
export const SPRACH_MODELLE = {
  erkennen: 'voxtral-small-transcribe-3-1',
  echtzeit: 'voxtral-mini-transcribe-realtime-3-1',
  sprechen: 'voxtral-mini-tts-3-1',
} as const;
