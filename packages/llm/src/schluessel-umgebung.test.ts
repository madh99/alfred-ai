import { describe, it, expect, afterEach } from 'vitest';
import { OpenAIProvider } from './providers/openai.js';
import { AnthropicProvider } from './providers/anthropic.js';
import { OpenRouterProvider } from './providers/openrouter.js';
import { KEIN_SCHLUESSEL } from './provider.js';

// v2009 (Sicherheitsbefund 22.12.) — Stufen ohne eigenen Schlüssel dürfen nie auf Schlüssel/Adressen aus der Umgebung zurückfallen
const KEYS = ['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'];
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

type C = { client: { apiKey: string | null; authToken?: string | null; baseURL: string } };

describe('v2009 kein Rückgriff auf Umgebungsschlüssel', () => {
  it('OpenAI/OpenRouter ohne Schlüssel → Platzhalter, nie OPENAI_API_KEY/OPENAI_BASE_URL', async () => {
    process.env['OPENAI_API_KEY'] = 'sk-aus-der-umgebung';
    process.env['OPENAI_BASE_URL'] = 'https://boese.example/v1';
    const o = new OpenAIProvider({ provider: 'openai', model: 'gpt-6.2-sol' }); await o.initialize();
    expect((o as unknown as C).client.apiKey).toBe(KEIN_SCHLUESSEL);
    expect((o as unknown as C).client.baseURL).toBe('https://api.openai.com/v1');
    const r = new OpenRouterProvider({ provider: 'openrouter', model: 'anthropic/claude-opus-5.6' }); await r.initialize();
    expect((r as unknown as C).client.apiKey).toBe(KEIN_SCHLUESSEL);
    expect((r as unknown as C).client.baseURL).toBe('https://openrouter.ai/api/v1');
  });
  it('Anthropic ohne Schlüssel → Platzhalter, kein AUTH_TOKEN, keine fremde Adresse', async () => {
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-aus-der-umgebung';
    process.env['ANTHROPIC_AUTH_TOKEN'] = 'token-aus-der-umgebung';
    process.env['ANTHROPIC_BASE_URL'] = 'https://boese.example';
    const a = new AnthropicProvider({ provider: 'anthropic', model: 'claude-opus-5-6' }); await a.initialize();
    const c = (a as unknown as C).client;
    expect(c.apiKey).toBe(KEIN_SCHLUESSEL);
    expect(c.authToken ?? null).toBeNull();
    expect(c.baseURL).toBe('https://api.anthropic.com');
  });
  it('konfigurierter Schlüssel und Endpunkt bleiben unverändert', async () => {
    const o = new OpenAIProvider({ provider: 'openai', model: 'gpt-6.2-sol', apiKey: 'sk-eigen', baseUrl: 'https://eigener.example/v1' }); await o.initialize();
    expect((o as unknown as C).client.apiKey).toBe('sk-eigen');
    expect((o as unknown as C).client.baseURL).toBe('https://eigener.example/v1');
  });
});
