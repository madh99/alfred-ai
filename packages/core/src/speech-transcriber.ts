import { SPRACH_MODELLE, type SpeechConfig } from '@alfred/types';
import type { Logger } from 'pino';

/** Resolved STT provider: 'openai' | 'groq' | 'mistral'. */
type SttProvider = 'openai' | 'groq' | 'mistral';

export class SpeechTranscriber {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly sttProvider: SttProvider;
  private readonly model: string;
  private usageCallback?: (model: string, units: number) => void;

  /** Set callback for tracking service usage (called with model + estimated audio seconds). */
  setUsageCallback(cb: (model: string, units: number) => void): void { this.usageCallback = cb; }

  /** v1467 — feste Sprache (ISO 639-1) aus personality.language. */
  private sprache?: string;
  setSprache(sprache: string | undefined): void { this.sprache = sprache; }

  constructor(
    config: SpeechConfig,
    private readonly logger: Logger,
  ) {
    // Determine effective STT provider
    this.sttProvider = config.sttProvider ?? (config.provider === 'groq' ? 'groq' : 'openai');

    // Use dedicated STT API key if provided, otherwise fall back to main speech key
    this.apiKey = config.sttApiKey ?? config.apiKey;

    // Resolve base URL and model per provider
    switch (this.sttProvider) {
      case 'mistral':
        this.baseUrl = 'https://api.mistral.ai/v1';
        this.model = config.sttModel ?? SPRACH_MODELLE.erkennen;
        break;
      case 'groq':
        this.baseUrl = config.baseUrl ?? 'https://api.groq.com/openai/v1';
        this.model = config.sttModel ?? 'whisper-large-v3-turbo'; // v2070 — Groq kennt kein whisper-1
        break;
      default:
        this.baseUrl = config.baseUrl ?? 'https://api.openai.com/v1';
        this.model = config.sttModel ?? 'whisper-1';
        break;
    }
  }

  async transcribe(audioBuffer: Buffer, mimeType: string): Promise<string> {
    const ext = this.mimeToExtension(mimeType);
    const formData = new FormData();
    formData.append('file', new Blob([audioBuffer], { type: mimeType }), `audio.${ext}`);
    formData.append('model', this.model);
    if (this.sprache) formData.append('language', this.sprache); // v1467 — sonst rät die Erkennung (Realfall: „Two shortest meters for the Dacia“)

    try {
      const response = await fetch(`${this.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${this.apiKey}`,
        },
        body: formData,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`STT API (${this.sttProvider}) ${response.status}: ${errorText}`);
      }

      const data = await response.json() as { text: string };
      // Estimate audio duration from buffer size (~16kbps for OGG voice)
      const estimatedSeconds = Math.max(1, audioBuffer.length / 2000);
      const estimatedMinutes = estimatedSeconds / 60;
      this.logger.info({ textLength: data.text.length, provider: this.sttProvider, estimatedSeconds: Math.round(estimatedSeconds) }, 'Voice transcribed');
      if (this.usageCallback) this.usageCallback(this.model, estimatedMinutes);
      return data.text;
    } catch (err) {
      this.logger.error({ err, provider: this.sttProvider }, 'Voice transcription failed');
      throw err;
    }
  }

  /** v1467 — „Deutsch“/„German“/„de-AT“ → „de“; unbekannt → undefined (dann rät die Erkennung wie bisher). */
  static spracheIso(sprache: string | undefined): string | undefined {
    const s = (sprache ?? '').trim().toLowerCase();
    if (!s) return undefined;
    const namen: Record<string, string> = { deutsch: 'de', german: 'de', englisch: 'en', english: 'en', französisch: 'fr', french: 'fr', italienisch: 'it', italian: 'it', spanisch: 'es', spanish: 'es' };
    if (namen[s]) return namen[s];
    const m = /^([a-z]{2})(?:[-_][a-z]{2})?$/.exec(s);
    return m ? m[1] : undefined;
  }

  private mimeToExtension(mimeType: string): string {
    const map: Record<string, string> = {
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/wav': 'wav',
      'audio/webm': 'webm',
      'audio/x-m4a': 'm4a',
    };
    return map[mimeType] ?? 'ogg';
  }
}
