import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigLoader } from './loader.js';

// v2008 — Ultra-Ersatz (ultra_fallback) aus ENV, in der Live-Konstellation wie v1923 (YAML mit Tiers + ENV-Flachschlüssel)
const KEYS = ['ALFRED_LLM_PROVIDER', 'ALFRED_LLM_MODEL', 'ALFRED_OPENAI_API_KEY', 'ALFRED_LLM_ULTRA_PROVIDER', 'ALFRED_LLM_ULTRA_MODEL', 'ALFRED_LLM_ULTRA_API_KEY',
  'ALFRED_LLM_ULTRA_FALLBACK_PROVIDER', 'ALFRED_LLM_ULTRA_FALLBACK_MODEL', 'ALFRED_LLM_ULTRA_FALLBACK_API_KEY'];
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

function yaml(): string {
  const file = path.join(os.tmpdir(), `alfred-v2008-${process.pid}-${Math.random().toString(36).slice(2)}.yml`);
  fs.writeFileSync(file, ['llm:', '  default:', '    provider: openai', '    model: gpt-6.2-sol', '  strong:', '    provider: anthropic', '    model: claude-opus-5-6', ''].join('\n'));
  return file;
}

describe('v2008 Stufe ultra_fallback aus ENV', () => {
  it('ALFRED_LLM_ULTRA_FALLBACK_* landet in llm.ultra_fallback, ultra bleibt unberührt; ohne eigenen Schlüssel erbt der Ersatz den gemeinsamen', () => {
    const file = yaml();
    process.env['ALFRED_LLM_PROVIDER'] = 'openai';
    process.env['ALFRED_LLM_MODEL'] = 'gpt-6.2-sol';
    process.env['ALFRED_OPENAI_API_KEY'] = 'sk-openai-gemeinsam';
    process.env['ALFRED_LLM_ULTRA_PROVIDER'] = 'anthropic';
    process.env['ALFRED_LLM_ULTRA_MODEL'] = 'claude-fable-5-2';
    process.env['ALFRED_LLM_ULTRA_API_KEY'] = 'sk-ant-ultra';
    process.env['ALFRED_LLM_ULTRA_FALLBACK_PROVIDER'] = 'openai';
    process.env['ALFRED_LLM_ULTRA_FALLBACK_MODEL'] = 'gpt-6.3-astra';
    try {
      const llm = new ConfigLoader().loadConfig(file).llm as unknown as Record<string, { provider?: string; model?: string; apiKey?: string } | undefined>;
      expect(llm.ultra_fallback).toMatchObject({ provider: 'openai', model: 'gpt-6.3-astra', apiKey: 'sk-openai-gemeinsam' });
      expect(llm.ultra).toMatchObject({ provider: 'anthropic', model: 'claude-fable-5-2', apiKey: 'sk-ant-ultra' });
      expect((llm.default as Record<string, unknown>).ultra_fallback).toBeUndefined();
    } finally { fs.rmSync(file, { force: true }); }
  });
  it('eigener Schlüssel für den Ersatz hat Vorrang', () => {
    const file = yaml();
    process.env['ALFRED_OPENAI_API_KEY'] = 'sk-openai-gemeinsam';
    process.env['ALFRED_LLM_ULTRA_FALLBACK_PROVIDER'] = 'openai';
    process.env['ALFRED_LLM_ULTRA_FALLBACK_MODEL'] = 'gpt-6.3-astra';
    process.env['ALFRED_LLM_ULTRA_FALLBACK_API_KEY'] = 'sk-openai-eigen';
    try {
      const llm = new ConfigLoader().loadConfig(file).llm as unknown as Record<string, { apiKey?: string } | undefined>;
      expect(llm.ultra_fallback?.apiKey).toBe('sk-openai-eigen');
    } finally { fs.rmSync(file, { force: true }); }
  });
});

describe('v2009 gemeinsamer Schlüssel nur für denselben Anbieter und Endpunkt (Sicherheitsbefund 22.12.)', () => {
  it('Stufe mit anderem Anbieter oder eigener baseUrl erbt den gemeinsamen Schlüssel nicht', () => {
    const file = path.join(os.tmpdir(), `alfred-v2009-${process.pid}-${Math.random().toString(36).slice(2)}.yml`);
    fs.writeFileSync(file, ['llm:', '  default:', '    provider: openai', '    model: gpt-6.2-sol',
      '  strong:', '    provider: openrouter', '    model: anthropic/claude-opus-5.6',
      '  medium:', '    provider: openai', '    model: gpt-6.1-terra', '    baseUrl: https://fremder-endpunkt.example/v1',
      '  fast:', '    provider: openai', '    model: gpt-6-luna', ''].join('\n'));
    process.env['ALFRED_OPENAI_API_KEY'] = 'sk-openai-gemeinsam';
    process.env['ALFRED_LLM_PROVIDER'] = 'openai'; // Live-Konstellation: ENV-Flachschlüssel wie auf dem Server
    process.env['ALFRED_LLM_MODEL'] = 'gpt-6.2-sol';
    try {
      const llm = new ConfigLoader().loadConfig(file).llm as unknown as Record<string, { apiKey?: string } | undefined>;
      expect(llm.default?.apiKey).toBe('sk-openai-gemeinsam');
      expect(llm.fast?.apiKey).toBe('sk-openai-gemeinsam');   // gleicher Anbieter, gleicher Endpunkt
      expect(llm.strong?.apiKey).toBeUndefined();              // anderer Anbieter
      expect(llm.medium?.apiKey).toBeUndefined();              // gleicher Anbieter, fremder Endpunkt
    } finally { fs.rmSync(file, { force: true }); }
  });
});
