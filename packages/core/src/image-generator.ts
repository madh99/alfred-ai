import type { Logger } from 'pino';
import type { ImageGeneratorInterface } from '@alfred/skills';
import { KEIN_SCHLUESSEL } from '@alfred/llm'; // v2009

interface ImageGeneratorConfig {
  provider: 'openai' | 'google';
  apiKey: string;
  baseUrl?: string;
  /** v1069 — lazy Google-Key für gemini-*-Bildmodelle (Nano Banana), unabhängig vom Haupt-Provider. */
  googleKeyProvider?: () => Promise<string | undefined>;
}

interface GenerateOptions {
  model?: string;
  size?: '1024x1024' | '1536x1024' | '1024x1536';
  quality?: 'low' | 'medium' | 'high';
  /** v1074 — Stil-Referenzbilder (lokale Pfade); nur der Gemini-Pfad wertet sie aus. */
  referenceImages?: string[];
}

/**
 * v1069 — Format-/Qualitäts-Mapping für Gemini-Bildmodelle (pure, testbar):
 * gpt-image-Größen → aspectRatio; image_quality → Auflösung (nur Pro-Modelle
 * unterstützen imageSize).
 */
export function geminiImageOptions(model: string, size?: string, quality?: string): { aspectRatio: string; imageSize?: string } {
  const aspectRatio = size === '1536x1024' ? '3:2' : size === '1024x1536' ? '2:3' : '1:1';
  const imageSize = /-pro-/.test(model) ? (quality === 'high' ? '2K' : '1K') : undefined;
  return { aspectRatio, ...(imageSize ? { imageSize } : {}) };
}

export class ImageGenerator implements ImageGeneratorInterface {
  constructor(
    private readonly config: ImageGeneratorConfig,
    private readonly logger: Logger,
  ) {}

  async generate(prompt: string, options: GenerateOptions = {}): Promise<{ data: Buffer; mimeType: string }> {
    this.logger.info({ provider: this.config.provider, model: options.model, size: options.size }, 'Generating image');

    // v1069 — Routing am Modellnamen: gemini-* (Nano Banana) läuft über die
    // Gemini-API, egal welcher Haupt-Provider konfiguriert ist. Der Key kommt
    // lazy (LLM-Config google oder Kanal-Secret GOOGLE_API_KEY).
    if (options.model && /^gemini-/.test(options.model)) {
      const key = (await this.config.googleKeyProvider?.().catch(() => undefined))
        ?? (this.config.provider === 'google' ? this.config.apiKey : undefined);
      if (!key) {
        throw new Error(`Gemini-Bildmodell „${options.model}" angefordert, aber kein Google-API-Key gefunden (LLM-Config google oder Secret GOOGLE_API_KEY in der Kanal-ENV-Stage).`);
      }
      return this.generateGemini(prompt, options.model, key, options);
    }
    if (this.config.provider === 'openai') {
      return this.generateOpenAI(prompt, options);
    }
    return this.generateGoogle(prompt, options);
  }

  /** v1069 — Nano Banana (gemini-*-image): generateContent mit Bild-Output + imageConfig. */
  private async generateGemini(prompt: string, model: string, apiKey: string, options: GenerateOptions): Promise<{ data: Buffer; mimeType: string }> {
    // @ts-ignore — @google/genai is an optional peer dep (installed at runtime)
    const { GoogleGenAI } = await import('@google/genai');
    const genai = new GoogleGenAI({ apiKey: apiKey || KEIN_SCHLUESSEL }); // v2009
    const imageConfig = geminiImageOptions(model, options.size, options.quality);
    // v1074 — Stil-Referenzen: gepinnte Stamm-Bilder geben Look/Farbwelt vor;
    // best-effort (unlesbare Datei wird übersprungen, Motiv bleibt neu)
    const reqParts: Array<Record<string, unknown>> = [];
    if (options.referenceImages && options.referenceImages.length > 0) {
      const { readFile } = await import('node:fs/promises');
      for (const p of options.referenceImages.slice(0, 3)) {
        try {
          const data = await readFile(p);
          const mime = /\.jpe?g$/i.test(p) ? 'image/jpeg' : 'image/png';
          reqParts.push({ inlineData: { mimeType: mime, data: data.toString('base64') } });
        } catch { /* Referenz best-effort */ }
      }
    }
    const styleRefPrefix = reqParts.length > 0
      ? 'Übernimm Look, Farbwelt, Lichtstimmung und Bildsprache der Referenzbilder — erzeuge aber ein NEUES Motiv (kein Nachbau der Referenzen). Aufgabe: '
      : '';
    reqParts.push({ text: `${styleRefPrefix}${prompt}` });
    const response = await genai.models.generateContent({
      model,
      contents: [{ role: 'user', parts: reqParts }],
      config: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig,
      },
    });
    const parts = response.candidates?.[0]?.content?.parts;
    const imagePart = parts?.find((p: any) => p.inlineData?.mimeType?.startsWith('image/'));
    if (!imagePart?.inlineData) {
      const text = parts?.find((p: any) => typeof p.text === 'string')?.text;
      throw new Error(`Gemini image generation returned no image data${text ? ` (${String(text).slice(0, 150)})` : ''}`);
    }
    let buffer = Buffer.from(imagePart.inlineData.data!, 'base64');
    let mimeType = imagePart.inlineData.mimeType ?? 'image/png';
    // v1070 — auf PNG normalisieren: Gemini liefert JPEG, die nachgelagerte
    // Pipeline (Vision-Gate, studio-*.png-Dateien, Overlays) nimmt PNG an —
    // das Vision-Gate verwarf JPEG-Bytes mit PNG-Etikett fail-closed
    // (Realfall 09.07.). Ohne sharp bleibt JPEG mit EHRLICHEM mimeType.
    if (mimeType !== 'image/png') {
      try {
        const { loadSharp } = await import('@alfred/skills');
        const sharp = await loadSharp();
        if (sharp) {
          const png = await (sharp as unknown as (i: Buffer) => { png(): { toBuffer(): Promise<Buffer> } })(buffer).png().toBuffer();
          buffer = Buffer.from(png);
          mimeType = 'image/png';
        }
      } catch { /* best-effort — ehrlicher mimeType reicht dem Gate (v1070) */ }
    }
    this.logger.info({ model, bytes: buffer.length, mimeType, ...imageConfig }, 'v1069 image generated via Gemini');
    return { data: buffer, mimeType };
  }

  private async generateOpenAI(prompt: string, options: GenerateOptions): Promise<{ data: Buffer; mimeType: string }> {
    // @ts-ignore — openai is an optional peer dep (installed at runtime)
    const { default: OpenAI } = await import('openai');
    // v2009 — nie OPENAI_API_KEY/OPENAI_BASE_URL aus der Umgebung (Sicherheitsbefund 22.12.)
    const client = new OpenAI({
      apiKey: this.config.apiKey || KEIN_SCHLUESSEL,
      baseURL: this.config.baseUrl || 'https://api.openai.com/v1',
    });

    const model = options.model ?? 'gpt-image-1';
    const response = await client.images.generate({
      model,
      prompt,
      n: 1,
      size: options.size ?? '1024x1024',
      quality: options.quality ?? 'medium',
    } as any);

    const b64 = (response.data?.[0] as any)?.b64_json;
    if (!b64) {
      throw new Error('OpenAI image generation returned no data');
    }

    const buffer = Buffer.from(b64, 'base64');
    this.logger.info({ model, bytes: buffer.length }, 'Image generated via OpenAI');
    return { data: buffer, mimeType: 'image/png' };
  }

  private async generateGoogle(prompt: string, options: GenerateOptions): Promise<{ data: Buffer; mimeType: string }> {
    // @ts-ignore — @google/genai is an optional peer dep (installed at runtime)
    const { GoogleGenAI } = await import('@google/genai');
    const genai = new GoogleGenAI({ apiKey: this.config.apiKey || KEIN_SCHLUESSEL }); // v2009 — nie GEMINI_/GOOGLE_API_KEY aus der Umgebung

    const model = options.model ?? 'gemini-2.0-flash-exp';
    const response = await genai.models.generateContent({
      model,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseModalities: ['IMAGE', 'TEXT'],
      },
    });

    const parts = response.candidates?.[0]?.content?.parts;
    const imagePart = parts?.find((p: any) => p.inlineData?.mimeType?.startsWith('image/'));
    if (!imagePart?.inlineData) {
      throw new Error('Google image generation returned no image data');
    }

    const buffer = Buffer.from(imagePart.inlineData.data!, 'base64');
    const mimeType = imagePart.inlineData.mimeType ?? 'image/png';
    this.logger.info({ model, bytes: buffer.length, mimeType }, 'Image generated via Google');
    return { data: buffer, mimeType };
  }
}
