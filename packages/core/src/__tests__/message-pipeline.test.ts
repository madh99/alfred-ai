import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessagePipeline, leereAntwortText, ChangeKorrekturZaehler, changeKorrekturHaltText, werkzeugZeitlimitMs } from '../message-pipeline.js';
import { UltraEskalation } from '../ultra-eskalation.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockLLM = {
  initialize: vi.fn(),
  complete: vi.fn(),
  stream: vi.fn(),
  isAvailable: vi.fn(() => true),
  getContextWindow: vi.fn(() => ({ maxInputTokens: 200_000, maxOutputTokens: 4_096 })),
  supportsEmbeddings: vi.fn(() => false),
  embed: vi.fn(),
  config: { provider: 'anthropic' as const, model: 'test', apiKey: 'test' },
};

const mockConversationManager = {
  getOrCreateConversation: vi.fn(() => ({
    id: 'conv-1',
    platform: 'telegram',
    chatId: 'chat-1',
    userId: 'user-1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })),
  getHistory: vi.fn(() => []),
  addMessage: vi.fn(),
};

const mockUsers = {
  findOrCreate: vi.fn(() => ({
    id: 'user-1',
    platform: 'telegram',
    platformUserId: 'u1',
    username: 'testuser',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })),
  update: vi.fn(),
  findById: vi.fn(),
  findByPlatformId: vi.fn(),
};

const mockLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(() => mockLogger),
};

function makeMessage(overrides?: Record<string, unknown>) {
  return {
    id: 'msg-1',
    platform: 'telegram' as const,
    chatId: 'chat-1',
    chatType: 'dm' as const,
    userId: 'u1',
    userName: 'testuser',
    text: 'Hello Alfred',
    timestamp: new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('MessagePipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ---- Test 1: Simple message without tools ----
  it('should process a simple message without tools', async () => {
    mockLLM.complete.mockResolvedValueOnce({
      content: 'Hello!',
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: 'end_turn',
    });

    const pipeline = new MessagePipeline({
      llm: mockLLM as any,
      conversationManager: mockConversationManager as any,
      users: mockUsers as any,
      logger: mockLogger as any,
    });

    const result = await pipeline.process(makeMessage());

    expect(result.text).toBe('Hello!');
    expect(result.attachments).toBeUndefined();
    expect(mockUsers.findOrCreate).toHaveBeenCalled();
    expect(mockConversationManager.getOrCreateConversation).toHaveBeenCalled();
    // addMessage is called twice: once for the user message, once for the assistant response
    expect(mockConversationManager.addMessage).toHaveBeenCalledTimes(2);
  });

  // ---- Test 2: Message with tool use ----
  it('should process a message with tool calls', async () => {
    // First LLM call returns a tool call
    mockLLM.complete.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        { id: 'tc1', name: 'calculator', input: { expression: '2+2' } },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: 'tool_use',
    });

    // Second LLM call returns plain text after processing tool result
    mockLLM.complete.mockResolvedValueOnce({
      content: 'The result is 4',
      usage: { inputTokens: 20, outputTokens: 10 },
      stopReason: 'end_turn',
    });

    // Mock skill
    const mockSkill = {
      metadata: {
        name: 'calculator',
        description: 'Calculator',
        riskLevel: 'read' as const,
        version: '1.0.0',
        inputSchema: { type: 'object', properties: {} },
      },
      execute: vi.fn(),
    };

    const mockSkillRegistry = {
      get: vi.fn((name: string) => (name === 'calculator' ? mockSkill : undefined)),
      getAll: vi.fn(() => [mockSkill]),
      has: vi.fn(),
      toToolDefinitions: vi.fn(),
    };

    const mockSkillSandbox = {
      execute: vi.fn().mockResolvedValueOnce({
        success: true,
        data: 4,
        display: '2+2 = 4',
      }),
    };

    const pipeline = new MessagePipeline({
      llm: mockLLM as any,
      conversationManager: mockConversationManager as any,
      users: mockUsers as any,
      logger: mockLogger as any,
      skillRegistry: mockSkillRegistry as any,
      skillSandbox: mockSkillSandbox as any,
    });

    const result = await pipeline.process(makeMessage());

    expect(result.text).toBe('The result is 4');
    expect(mockLLM.complete).toHaveBeenCalledTimes(2);
    expect(mockSkillSandbox.execute).toHaveBeenCalledTimes(1);
  });

  // ---- v1659: Anfragekosten = Summe der echten Kosten je Aufruf (Cache berücksichtigt) ----
  it('v1659 Realfall web-v1: Kosten der Anfrage aus den Aufrufen, nicht aus der Token-Summe', async () => {
    mockLLM.complete.mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'tc1', name: 'calculator', input: { expression: '1+1' } }], usage: { inputTokens: 120_000, outputTokens: 200, cacheReadTokens: 119_000 }, stopReason: 'tool_use', model: 'gpt-6.1-sol', kostenUsd: 0.015 });
    mockLLM.complete.mockResolvedValueOnce({ content: 'Fertig.', usage: { inputTokens: 121_000, outputTokens: 300, cacheReadTokens: 120_000 }, stopReason: 'end_turn', model: 'gpt-6.1-sol', kostenUsd: 0.017 });
    const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const pipeline = new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: { execute: vi.fn().mockResolvedValue({ success: true, data: 2, display: '2' }) } as any,
    });
    const vorher = pipeline.getMetrics().totalCostUsd;
    await pipeline.process(makeMessage());
    expect(pipeline.getMetrics().totalCostUsd - vorher).toBeCloseTo(0.032, 6);
  });

  // ---- v1650: abgeschnittener Werkzeugaufruf wird nie mit {} ausgeführt ----
  for (const fall of [
    { name: 'Wiederholung mit größerem Limit liefert den vollständigen Aufruf', zweiterAbgeschnitten: false, erwarteteAusfuehrungen: 1 },
    { name: 'bleibt abgeschnitten → verworfen, Hinweis zum Aufteilen, nichts ausgeführt', zweiterAbgeschnitten: true, erwarteteAusfuehrungen: 0 },
  ]) {
    it(`v1650 ${fall.name}`, async () => {
      const abgeschnitten = { content: '', toolCalls: [{ id: 'tc1', name: 'calculator', input: {} }], usage: { inputTokens: 1, outputTokens: 4096 }, stopReason: 'max_tokens' };
      mockLLM.complete.mockResolvedValueOnce(abgeschnitten);
      mockLLM.complete.mockResolvedValueOnce(fall.zweiterAbgeschnitten ? abgeschnitten
        : { content: '', toolCalls: [{ id: 'tc2', name: 'calculator', input: { expression: '2+2' } }], usage: { inputTokens: 1, outputTokens: 5000 }, stopReason: 'tool_use' });
      mockLLM.complete.mockResolvedValueOnce({ content: 'Fertig.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
      const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
      const sandbox = { execute: vi.fn().mockResolvedValue({ success: true, data: 4, display: '4' }) };
      const pipeline = new MessagePipeline({
        llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
        skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
        skillSandbox: sandbox as any,
      });
      const result = await pipeline.process(makeMessage());
      expect(result.text).toBe('Fertig.');
      expect(mockLLM.complete.mock.calls[1][0].maxTokens).toBe(4096);
      // v2029 — dieselbe Anfrage: Gesprächsschlüssel, Kette, System und Werkzeuge bleiben, nur das Limit wächst
      const { maxTokens: _l1, messages: _m1, ...erste } = mockLLM.complete.mock.calls[0][0]; const { maxTokens: _l2, messages: _m2, ...zweite } = mockLLM.complete.mock.calls[1][0];
      expect(zweite).toEqual(erste);
      expect(zweite.gespraech).toBeTruthy();
      const schleife = sandbox.execute.mock.calls.filter((c: any[]) => !(c[1] as Record<string, unknown>)?.action); // ohne Kontext-Vorladung
      expect(schleife).toHaveLength(fall.erwarteteAusfuehrungen);
      expect(schleife.every((c: any[]) => Object.keys(c[1] as object).length > 0)).toBe(true);
      if (fall.zweiterAbgeschnitten) {
        const letzte = mockLLM.complete.mock.calls[2][0].messages.at(-1);
        expect(letzte.content).toContain('abgeschnitten und NICHT ausgeführt');
      }
    });
  }

  // ---- v1674: leere Antwort am Ausgabelimit (Denkblock) → einmal mit größerem Limit, Werkzeugaufruf wird ausgeführt ----
  it('v1674 leere max_tokens-Antwort: Wiederholung mit größerem Limit, danach Werkzeug ausgeführt statt „(no response)“', async () => {
    const leer = { content: '', usage: { inputTokens: 1, outputTokens: 4096 }, stopReason: 'max_tokens' };
    mockLLM.complete.mockResolvedValueOnce(leer);
    mockLLM.complete.mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'tc1', name: 'calculator', input: { expression: '2+2' } }], usage: { inputTokens: 1, outputTokens: 6000 }, stopReason: 'tool_use' });
    mockLLM.complete.mockResolvedValueOnce({ content: 'Change vorgelegt.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
    const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const sandbox = { execute: vi.fn().mockResolvedValue({ success: true, data: 4, display: '4' }) };
    const pipeline = new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: sandbox as any,
    });
    const result = await pipeline.process(makeMessage());
    expect(result.text).toBe('Change vorgelegt.');
    expect(mockLLM.complete.mock.calls[1][0].maxTokens).toBeGreaterThan(0);
    expect(mockLLM.complete.mock.calls[1][0].messages).toEqual(mockLLM.complete.mock.calls[0][0].messages); // dieselbe Anfrage, kein „kürzer“-Zusatz
    expect(sandbox.execute.mock.calls.filter((c: any[]) => !(c[1] as Record<string, unknown>)?.action)).toHaveLength(1);
  });

  it('v1985 Schlussantwort bleibt am Ausgabelimit leer: Fortsetzungen mit größerem Limit, Ersatztext nennt die gelaufenen Werkzeuge', async () => {
    const leer = { content: '', usage: { inputTokens: 1, outputTokens: 48000 }, stopReason: 'max_tokens' };
    mockLLM.complete.mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'tc1', name: 'calculator', input: { action: 'rechnen', expression: '2+2' } }], usage: { inputTokens: 1, outputTokens: 10 }, stopReason: 'tool_use' });
    mockLLM.complete.mockResolvedValue(leer);
    const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const sandbox = { execute: vi.fn().mockResolvedValue({ success: true, data: 4, display: '4' }) };
    const pipeline = new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: sandbox as any,
    });
    const result = await pipeline.process(makeMessage());
    expect(result.text).not.toBe('(no response)');
    expect(result.text).toContain('am Ausgabelimit des Modells leer geblieben');
    expect(result.text).toContain('Bereits ausgeführt: calculator.rechnen');
    const aufrufe = mockLLM.complete.mock.calls.map((c: any[]) => c[0].maxTokens);
    // Aufruf 0 Werkzeug, 1 leer, 2 vergrößerte Wiederholung, danach die Fortsetzungen — alle mit dem größeren Limit
    expect(aufrufe.length).toBeGreaterThanOrEqual(4);
    expect(aufrufe.slice(2).every((x: unknown) => typeof x === 'number' && x === aufrufe[2])).toBe(true);
  });

  // ---- v2014: Realfall 23.12. — Stufe ultra: großes Limit ab der ersten Runde, längeres Zeitlimit, Abbruch nie als Ergebnis lesbar ----
  const mitWerkzeug = () => {
    const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const sandbox = { execute: vi.fn().mockResolvedValue({ success: true, data: 4, display: '4' }) };
    return new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: sandbox as any,
    });
  };
  const werkzeugRunde = (id: string) => ({ content: '', toolCalls: [{ id, name: 'calculator', input: { expression: id } }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'tool_use' });

  it('v2014 ultra: jede Runde beginnt mit dem großen Limit, kein zweiter Aufruf je Runde', async () => {
    mockLLM.complete.mockReset();
    mockLLM.complete.mockResolvedValueOnce(werkzeugRunde('1+1')).mockResolvedValueOnce(werkzeugRunde('2+2'))
      .mockResolvedValueOnce({ content: 'Fertig.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
    const r = await mitWerkzeug().process(makeMessage({ metadata: { tier: 'ultra' } }));
    expect(r.text).toContain('Fertig.');
    expect(mockLLM.complete.mock.calls.map((c: any[]) => c[0].maxTokens)).toEqual([4096, 4096, 4096]); // Modellgrenze des Mocks
  });

  it('v2014 andere Stufen: erst ohne Vorgabe, nach dem ersten Bedarf bleibt das große Limit für die folgenden Runden', async () => {
    mockLLM.complete.mockReset();
    mockLLM.complete.mockResolvedValueOnce({ content: '', usage: { inputTokens: 1, outputTokens: 4096 }, stopReason: 'max_tokens' })
      .mockResolvedValueOnce(werkzeugRunde('1+1')).mockResolvedValueOnce({ content: 'Fertig.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
    await mitWerkzeug().process(makeMessage());
    expect(mockLLM.complete.mock.calls.map((c: any[]) => c[0].maxTokens)).toEqual([undefined, 4096, 4096]);
  });

  it('v2014 Zeitlimit: ultra 45 min, sonst 15; der Abbruch steht fest im Text, auch wenn das Modell nur ankündigt', async () => {
    expect(werkzeugZeitlimitMs('ultra')).toBe(45 * 60_000);
    expect(werkzeugZeitlimitMs('strong')).toBe(15 * 60_000);
    expect(werkzeugZeitlimitMs(undefined)).toBe(15 * 60_000);
    const echt = Date.now; let versatz = 0;
    const uhr = vi.spyOn(Date, 'now').mockImplementation(() => echt() + versatz);
    try {
      for (const [tier, minuten, abbruch] of [['strong', 20, true], ['ultra', 20, false], ['ultra', 50, true]] as const) {
        versatz = 0; mockLLM.complete.mockReset();
        mockLLM.complete.mockImplementationOnce(async () => { versatz = minuten * 60_000; return werkzeugRunde('1+1'); });
        mockLLM.complete.mockResolvedValue({ content: 'Ich kläre zuerst lesend.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
        const r = await mitWerkzeug().process(makeMessage({ metadata: { tier } }));
        expect(r.text.includes('Der Auftrag ist NICHT fertig')).toBe(abbruch);
        if (abbruch) expect(r.text).toContain('1 geplante Werkzeugaufrufe wurden nicht ausgeführt');
      }
    } finally { uhr.mockRestore(); mockLLM.complete.mockReset(); }
  });

  it('v1985 leereAntwortText: ohne Werkzeuge und ohne Limit bleibt „(no response)“', () => {
    expect(leereAntwortText([], false)).toBe('(no response)');
    expect(leereAntwortText([{ name: 'infrastruktur', input: { action: 'change_zeigen' } }, { name: 'infrastruktur', input: { action: 'change_zeigen' } }], false)).toContain('infrastruktur.change_zeigen ×2');
    expect(leereAntwortText([], true)).toContain('Es wurde nichts ausgeführt');
  });

  // ---- v1986: Fortschrittsgrenze für Change-Korrekturen (Realfall 28.11., Fallback-Modell, 16 min ohne Fortschritt) ----
  it('v1986 Realfall 3fa56c38: dreimal nicht gespeichert (wechselnder Suchtext, dazwischen change_zeigen) → Halt mit fester Meldung', async () => {
    const runde = (id: string, input: Record<string, unknown>) => ({ content: '', toolCalls: [{ id, name: 'infrastruktur', input }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'tool_use', model: 'mistral-large-latest' });
    const aendern = (n: number) => runde(`a${n}`, { action: 'change_aendern', change: '3fa56c38', text_ersetzen: [{ schritte: [4], suchen: `variante ${n}`, durch: 'x' }] });
    mockLLM.complete
      .mockResolvedValueOnce(aendern(1)).mockResolvedValueOnce(runde('z1', { action: 'change_zeigen', change: '3fa56c38' }))
      .mockResolvedValueOnce(aendern(2)).mockResolvedValueOnce(runde('z2', { action: 'change_zeigen', change: '3fa56c38' }))
      .mockResolvedValueOnce(aendern(3))
      .mockResolvedValueOnce({ content: 'Ich komme nicht weiter.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' })
      .mockResolvedValue(aendern(99)); // dürfte nie mehr kommen
    const skill = { metadata: { name: 'infrastruktur', description: 'Infra', riskLevel: 'write' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const sandbox = { execute: vi.fn(async (_s: unknown, input: Record<string, unknown>) => input?.action === 'change_aendern'
      ? { success: false, error: `Änderung nicht gespeichert:\n- text_ersetzen: „${(input.text_ersetzen as Array<{ suchen: string }>)[0]!.suchen}“ kommt in Schritt 4 nicht vor` }
      : { success: true, data: {}, display: 'Change 3fa56c38' }) };
    const pipeline = new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: sandbox as any,
    });
    const result = await pipeline.process(makeMessage({ text: 'korrigiere 3fa56c38' }));
    expect(sandbox.execute.mock.calls.filter((c: any[]) => c[1]?.action === 'change_aendern')).toHaveLength(3);
    expect(result.text).toContain('Ich komme nicht weiter.');
    expect(result.text).toContain('⛔ Korrektur an Change 3fa56c38 angehalten: 3 Änderungsversuche');
    expect(result.text).toContain('„variante 3“ kommt in Schritt 4 nicht vor');
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.objectContaining({ change: '3fa56c38', versuche: 3 }), 'v1986 Change-Korrektur angehalten — kein Fortschritt');
  });

  it('v1986 ChangeKorrekturZaehler: gespeichertes change_aendern setzt zurück, je Change getrennt, andere Werkzeuge zählen nicht', () => {
    const z = new ChangeKorrekturZaehler();
    const a = (id: string, change: string, action = 'change_aendern') => ({ id, name: 'infrastruktur', input: { action, change } });
    const r = (id: string, fehler: boolean) => ({ type: 'tool_result' as const, tool_use_id: id, content: fehler ? 'Error: Änderung nicht gespeichert' : 'ok', ...(fehler ? { is_error: true } : {}) });
    expect(z.verbuche([a('1', 'c1')], [r('1', true)])).toBeUndefined();
    expect(z.verbuche([a('2', 'c1')], [r('2', true)])).toBeUndefined();
    expect(z.verbuche([a('3', 'c1')], [r('3', false)])).toBeUndefined(); // gespeichert → zurück auf 0
    expect(z.verbuche([a('4', 'c1'), a('5', 'c2')], [r('4', true), r('5', true)])).toBeUndefined();
    expect(z.verbuche([a('6', 'c1', 'freigabe_anfragen')], [r('6', true)])).toBeUndefined(); // anderes Werkzeug zählt nicht
    expect(z.verbuche([a('7', 'c1')], [r('7', true)])).toBeUndefined();
    const h = z.verbuche([a('8', 'c1')], [r('8', true)]);
    expect(h).toMatchObject({ change: 'c1', versuche: 3 });
    expect(changeKorrekturHaltText(h!)).toContain('Letzter Prüffehler: „Änderung nicht gespeichert“');
  });

  it('v1674 Fortsetzung liefert einen Werkzeugaufruf → wird ausgeführt', async () => {
    mockLLM.complete.mockResolvedValueOnce({ content: 'Teil 1 ', usage: { inputTokens: 1, outputTokens: 4096 }, stopReason: 'max_tokens' });
    mockLLM.complete.mockResolvedValueOnce({ content: 'Teil 2', toolCalls: [{ id: 'tc1', name: 'calculator', input: { expression: '1+1' } }], usage: { inputTokens: 1, outputTokens: 10 }, stopReason: 'tool_use' });
    mockLLM.complete.mockResolvedValueOnce({ content: 'Ergebnis 2.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
    const skill = { metadata: { name: 'calculator', description: 'Calculator', riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
    const sandbox = { execute: vi.fn().mockResolvedValue({ success: true, data: 2, display: '2' }) };
    const pipeline = new MessagePipeline({
      llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
      skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
      skillSandbox: sandbox as any,
    });
    const result = await pipeline.process(makeMessage());
    expect(sandbox.execute.mock.calls.filter((c: any[]) => !(c[1] as Record<string, unknown>)?.action)).toHaveLength(1);
    expect(result.text).toContain('Ergebnis 2.');
  });

  // ---- v1450: frühere Runden nur bei echten geplanten Aufgaben, nie aus dem Verlauf ----
  for (const fall of [
    { name: 'geplante Aufgabe (ohne Verlauf): Bericht aus Runde 1 wird mitgeliefert', metadata: { scheduled: true, skipHistory: true }, erwartetBericht: true },
    { name: 'Fortsetzung nach Freigabe (mit Verlauf): keine alten Texte, nur die Antwort', metadata: { scheduled: true }, erwartetBericht: false },
  ]) {
    it(`v1450 ${fall.name}`, async () => {
      const alt = '✅ Etappe 5/8 alte Meldung aus dem Faden. ' + 'x'.repeat(300);
      mockConversationManager.getHistory.mockReturnValueOnce([{ id: 'h1', conversationId: 'conv-1', role: 'assistant', content: alt, createdAt: new Date().toISOString() }] as any);
      const bericht = '## Bericht\n' + 'Zeile mit Inhalt. '.repeat(20);
      mockLLM.complete.mockResolvedValueOnce({ content: bericht, toolCalls: [{ id: 'tc1', name: 'calculator', input: {} }], usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'tool_use' });
      mockLLM.complete.mockResolvedValueOnce({ content: 'Notiz gespeichert.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
      const skill = { metadata: { name: 'calculator', description: 'c', riskLevel: 'read' as const, version: '1', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn() };
      const pipeline = new MessagePipeline({
        llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
        skillRegistry: { get: vi.fn(() => skill), getAll: vi.fn(() => [skill]), has: vi.fn(), toToolDefinitions: vi.fn() } as any,
        skillSandbox: { execute: vi.fn().mockResolvedValue({ success: true, display: 'ok' }) } as any,
      });
      const r = await pipeline.process(makeMessage({ metadata: fall.metadata }));
      expect(r.text).not.toContain('alte Meldung aus dem Faden');
      expect(r.text.includes('## Bericht')).toBe(fall.erwartetBericht);
      expect(r.text).toContain('Notiz gespeichert.');
    });
  }

  // ---- v1483: interne Nachrichten (metadata.scheduled) lernen keine Korrekturen ----
  for (const fall of [
    { name: 'Owner-Nachricht wird ausgewertet', metadata: undefined, erwartet: 1 },
    { name: 'Fortsetzung nach Freigabe wird nicht ausgewertet', metadata: { scheduled: true }, erwartet: 0 },
  ]) {
    it(`v1483 ${fall.name}`, async () => {
      mockLLM.complete.mockResolvedValueOnce({ content: 'Erledigt.', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
      const activeLearning = { onMessageProcessed: vi.fn() };
      const pipeline = new MessagePipeline({
        llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any,
        activeLearning: activeLearning as any,
      });
      await pipeline.process(makeMessage({ text: 'Die von mir freigegebene Aktion wurde gerade ausgeführt.', metadata: fall.metadata }));
      expect(activeLearning.onMessageProcessed).toHaveBeenCalledTimes(fall.erwartet);
    });
  }

  // ---- v1964: unbeaufsichtigte Runde — nur erlaubte Skills, auch wenn das Modell einen anderen nennt ----
  it('v1964 unbeaufsichtigt: nicht erlaubter Skill wird beim Aufruf abgewiesen, erlaubter läuft', async () => {
    mockLLM.complete.mockResolvedValueOnce({
      content: '', toolCalls: [{ id: 'tc1', name: 'calculator', input: {} }, { id: 'tc2', name: 'infrastruktur', input: { action: 'bestand' } }],
      usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'tool_use',
    });
    mockLLM.complete.mockResolvedValueOnce({ content: 'fertig', usage: { inputTokens: 20, outputTokens: 10 }, stopReason: 'end_turn' });
    const skill = (name: string) => ({ metadata: { name, description: name, riskLevel: 'read' as const, version: '1.0.0', inputSchema: { type: 'object', properties: {} } }, execute: vi.fn(async () => ({ success: true, display: 'ok' })) });
    const calc = skill('calculator'); const infra = skill('infrastruktur');
    const reg = { get: vi.fn((n: string) => (n === 'calculator' ? calc : n === 'infrastruktur' ? infra : undefined)), getAll: vi.fn(() => [calc, infra]), has: vi.fn(() => true), toToolDefinitions: vi.fn() };
    const pipeline = new MessagePipeline({ llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any, skillRegistry: reg as any });
    await pipeline.process(makeMessage({ metadata: { scheduled: true, unbeaufsichtigt: true, allowedSkills: ['infrastruktur'] } }));
    expect(calc.execute).not.toHaveBeenCalled();
    expect(infra.execute).toHaveBeenCalledTimes(1);
    expect((infra.execute.mock.calls[0] as unknown[])[1]).toMatchObject({ unbeaufsichtigt: true, erlaubteSkills: ['infrastruktur'] });
  });

  // ---- Test 3: Security deny ----
  it('should deny tool execution when security manager denies', async () => {
    // First LLM call returns a tool call
    mockLLM.complete.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        { id: 'tc1', name: 'calculator', input: { expression: '2+2' } },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: 'tool_use',
    });

    // Second LLM call returns text after receiving the access denied error
    mockLLM.complete.mockResolvedValueOnce({
      content: 'Sorry, access was denied.',
      usage: { inputTokens: 20, outputTokens: 10 },
      stopReason: 'end_turn',
    });

    const mockSkill = {
      metadata: {
        name: 'calculator',
        description: 'Calculator',
        riskLevel: 'read' as const,
        version: '1.0.0',
        inputSchema: { type: 'object', properties: {} },
      },
      execute: vi.fn(),
    };

    const mockSkillRegistry = {
      get: vi.fn((name: string) => (name === 'calculator' ? mockSkill : undefined)),
      getAll: vi.fn(() => [mockSkill]),
      has: vi.fn(),
      toToolDefinitions: vi.fn(),
    };

    const mockSecurityManager = {
      evaluate: vi.fn(() => ({
        allowed: false,
        reason: 'Denied by rule',
        matchedRule: { id: 'deny-all' },
        timestamp: new Date(),
      })),
    };

    const pipeline = new MessagePipeline({
      llm: mockLLM as any,
      conversationManager: mockConversationManager as any,
      users: mockUsers as any,
      logger: mockLogger as any,
      skillRegistry: mockSkillRegistry as any,
      securityManager: mockSecurityManager as any,
    });

    const result = await pipeline.process(makeMessage());

    // The LLM gets an "Access denied" tool result and responds accordingly
    // Verify that the second LLM call received a tool_result with the access denied message
    const secondCallMessages = mockLLM.complete.mock.calls[1][0].messages;
    const toolResultMessage = secondCallMessages[secondCallMessages.length - 1];
    const toolResultBlock = toolResultMessage.content[0];
    expect(toolResultBlock.content).toContain('Access denied');
    expect(toolResultBlock.is_error).toBe(true);
  });

  // ---- Test 4: Unknown tool ----
  it('should handle unknown tool calls gracefully', async () => {
    // First LLM call returns a tool call for a skill that does not exist
    mockLLM.complete.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        { id: 'tc1', name: 'nonexistent_skill', input: {} },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: 'tool_use',
    });

    // Second LLM call returns text after processing the error
    mockLLM.complete.mockResolvedValueOnce({
      content: 'I could not find that tool. Let me help you another way.',
      usage: { inputTokens: 20, outputTokens: 10 },
      stopReason: 'end_turn',
    });

    const mockSkillRegistry = {
      get: vi.fn(() => undefined), // skill not found
      getAll: vi.fn(() => []),
      has: vi.fn(() => false),
      toToolDefinitions: vi.fn(() => []),
    };

    const pipeline = new MessagePipeline({
      llm: mockLLM as any,
      conversationManager: mockConversationManager as any,
      users: mockUsers as any,
      logger: mockLogger as any,
      skillRegistry: mockSkillRegistry as any,
    });

    const result = await pipeline.process(makeMessage());

    expect(result.text).toBe('I could not find that tool. Let me help you another way.');
    expect(mockLLM.complete).toHaveBeenCalledTimes(2);

    // Verify the error was passed back to the LLM as a tool result
    const secondCallMessages = mockLLM.complete.mock.calls[1][0].messages;
    const toolResultMessage = secondCallMessages[secondCallMessages.length - 1];
    const toolResultBlock = toolResultMessage.content[0];
    expect(toolResultBlock.content).toContain('Unknown tool');
    expect(toolResultBlock.is_error).toBe(true);
  });

  // ---- Test 5: Attachments from skill are propagated through pipeline ----
  it('should propagate attachments from skill results', async () => {
    // First LLM call returns a tool call
    mockLLM.complete.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        { id: 'tc1', name: 'code_sandbox', input: { action: 'run', code: 'print("hi")', language: 'python' } },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
      stopReason: 'tool_use',
    });

    // Second LLM call returns text after processing tool result
    mockLLM.complete.mockResolvedValueOnce({
      content: 'Here is your chart.',
      usage: { inputTokens: 20, outputTokens: 10 },
      stopReason: 'end_turn',
    });

    const mockSkill = {
      metadata: {
        name: 'code_sandbox',
        description: 'Run code',
        riskLevel: 'destructive' as const,
        version: '1.0.0',
        inputSchema: { type: 'object', properties: {} },
      },
      execute: vi.fn(),
    };

    const mockSkillRegistry = {
      get: vi.fn((name: string) => (name === 'code_sandbox' ? mockSkill : undefined)),
      getAll: vi.fn(() => [mockSkill]),
      has: vi.fn(),
      toToolDefinitions: vi.fn(),
    };

    const pdfBuffer = Buffer.from('fake-pdf-data');
    const pngBuffer = Buffer.from('fake-png-data');

    const mockSkillSandbox = {
      execute: vi.fn().mockResolvedValueOnce({
        success: true,
        data: { exitCode: 0 },
        display: 'Output:\nDone\n\nExit code: 0',
        attachments: [
          { fileName: 'report.pdf', data: pdfBuffer, mimeType: 'application/pdf' },
          { fileName: 'chart.png', data: pngBuffer, mimeType: 'image/png' },
        ],
      }),
    };

    const pipeline = new MessagePipeline({
      llm: mockLLM as any,
      conversationManager: mockConversationManager as any,
      users: mockUsers as any,
      logger: mockLogger as any,
      skillRegistry: mockSkillRegistry as any,
      skillSandbox: mockSkillSandbox as any,
    });

    const result = await pipeline.process(makeMessage());

    expect(result.text).toBe('Here is your chart.');
    expect(result.attachments).toHaveLength(2);
    expect(result.attachments![0].fileName).toBe('report.pdf');
    expect(result.attachments![0].data).toBe(pdfBuffer);
    expect(result.attachments![1].fileName).toBe('chart.png');
    expect(result.attachments![1].mimeType).toBe('image/png');

    // Verify the LLM was informed about the attachments in the tool_result
    const secondCallMessages = mockLLM.complete.mock.calls[1][0].messages;
    const toolResultMessage = secondCallMessages[secondCallMessages.length - 1];
    const toolResultBlock = toolResultMessage.content[0];
    expect(toolResultBlock.content).toContain('Datei(en) werden dem User gesendet');
    expect(toolResultBlock.content).toContain('report.pdf');
  });
});

describe('v2028 Stufe ultra nur nach Zustimmung', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const bau = (kosten?: () => Promise<number[]>) => {
    mockLLM.complete.mockResolvedValue({ content: 'Antwort', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn' });
    const register = new UltraEskalation();
    const pipeline = new MessagePipeline({ llm: mockLLM as any, conversationManager: mockConversationManager as any, users: mockUsers as any, logger: mockLogger as any });
    pipeline.setUltraEskalation({ register, gilt: () => true, angehalten: async () => ['3af9930c-1111-2222-3333-444455556666'], ...(kosten ? { kosten } : {}) });
    const stufe = () => (mockLLM.complete.mock.calls.at(-1)![0] as { tier?: string }).tier;
    return { pipeline, register, stufe };
  };

  it('zwei Ablehnungen: Frage mit Kosten unter der Antwort, „ok weitermachen“ bleibt normal, „ultra ja“ schaltet um', async () => {
    const { pipeline, register, stufe } = bau(async () => [16.68, 29.69]);
    register.planAbgelehnt('chat-1'); register.planAbgelehnt('chat-1');
    const r1 = await pipeline.process(makeMessage({ text: 'Bitte planen' }) as any);
    expect(stufe()).not.toBe('ultra');
    expect(r1.text).toContain('16,68 $ und 29,69 $');
    expect(mockConversationManager.addMessage.mock.calls.at(-1)![2]).toContain('ultra ja'); // auch im Verlauf
    const r2 = await pipeline.process(makeMessage({ text: 'ok weitermachen' }) as any);
    expect(stufe()).not.toBe('ultra');
    expect(r2.text).toBe('Antwort'); // nicht erneut gefragt
    const r3 = await pipeline.process(makeMessage({ text: 'ultra ja' }) as any);
    expect(stufe()).toBe('ultra');
    expect(r3.text).toMatch(/^↗ Auf ultra gewechselt/);
    await pipeline.process(makeMessage({ text: 'ohne ultra' }) as any);
    expect(stufe()).not.toBe('ultra');
  });

  it('angehaltener Change: fragt statt zu wechseln; Zustimmung in derselben Nachricht gilt; Kostenabfrage darf ausfallen', async () => {
    const { pipeline, stufe } = bau(async () => { throw new Error('DB weg'); });
    const r = await pipeline.process(makeMessage({ text: 'Korrigiere 3af9930c ab Schritt 4' }) as any);
    expect(stufe()).not.toBe('ultra');
    expect(r.text).toContain('noch keine Erfahrungswerte');
    const b = bau();
    await b.pipeline.process(makeMessage({ text: 'Korrigiere 3af9930c ab Schritt 4. Mit ultra.' }) as any);
    expect(b.stufe()).toBe('ultra');
  });

  it('interne Nachrichten lösen weder Frage noch Wechsel aus', async () => {
    const { pipeline, register, stufe } = bau();
    register.setze('chat-1', 'einwand');
    const r = await pipeline.process(makeMessage({ text: 'ultra ja', metadata: { scheduled: true } }) as any);
    expect(stufe()).not.toBe('ultra');
    expect(r.text).toBe('Antwort');
    expect(register.frageFaellig('chat-1')).toBe('einwand');
  });
});
