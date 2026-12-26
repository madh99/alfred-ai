import { pruefeSchritt } from './nachforschen/rezepte.js'; // v2039
import fs from 'node:fs';
import path from 'node:path';
import { bildBloeckeAusAnhaengen, ohneBilder, zuzustellen, WERKZEUG_BILD_MAX_BYTES } from './interaktion/werkzeug-bilder.js'; // v1268, v1470
import { bildFuersModell } from './interaktion/bild-verkleinern.js'; // v1470
import type {
  NormalizedMessage,
  LLMResponse,
  LLMMessage,
  LLMContentBlock,
  ToolCall,
  SkillContext,
  SkillResultAttachment,
  Attachment,
} from '@alfred/types';
import type { Logger } from 'pino';
import type { LLMProvider } from '@alfred/llm';
import { PromptBuilder, estimateTokens, estimateMessageTokens, trimOldToolResults, calculateCost, mitUltraAusloeser } from '@alfred/llm';
import type { UserRepository, MemoryRepository } from '@alfred/storage';
import type { SecurityManager } from '@alfred/security';
import type { SkillRegistry, SkillSandbox } from '@alfred/skills';
import { ConversationManager } from './conversation-manager.js';
import type { SpeechTranscriber } from './speech-transcriber.js';
import type { EmbeddingService } from './embedding-service.js';
import type { ActiveLearningService } from './active-learning/active-learning-service.js';
import type { MemoryRetriever } from './active-learning/memory-retriever.js';
import { altersFaktor } from './active-learning/memory-retriever.js';
import { buildSkillContext } from './context-factory.js';
import { werkzeugeFuerNachricht, zuletztBenutzteWerkzeuge, type WerkzeugwahlGrund } from './skill-filter.js'; // v1300, v1472
import { geraetSkillName } from './geraete/protokoll.js'; // v1421
import { gespraechsZiel, fadenBefehl, verlaufBefehl, spiegelBefehl, type GespraechsOptionen, type GespraechsZiel, type FadenDeps } from './gespraeche.js'; // v1330, v1334, v1335
import { randomUUID as arbeitsId } from 'node:crypto';
import { arbeitsMelder, type ArbeitsEreignis, type ArbeitsMeta } from './geraete/arbeits-melder.js'; // v1354, v1975
import type { Platform } from '@alfred/types';
import { istProtokollAnfrage, werkzeugeAus } from './lernen/anfrage-protokoll.js'; // v1374
import { absichtenAus } from './skill-filter.js'; // v1374
import { dossierThemaFuer, dossierAuszug } from './interessen/dossier-auszug.js'; // v1377
import { mitKostenZweckWennLeer } from './kosten-zweck.js'; // v1506 D5
import { korrekturZiel, eskalationsZeile, angebotsZeile, ultraAntwort, type UltraEskalation } from './ultra-eskalation.js'; // Spec Stufe ultra U2.3
import { ausloeserText } from './ultra-bericht.js'; // Spec Stufe ultra U4

/** Skills whose output is specific to the executing node (filesystem, OS, local processes). */
const NODE_LOCAL_SKILLS = new Set([
  'shell', 'file', 'system_info', 'screenshot', 'clipboard',
  'docker', 'code_sandbox', 'code_agent', 'project_agent', 'browser',
]);

/** Skills whose successful execution triggers a focused reasoning pass.
 *  EMPTY: Watch/Calendar/Todo events are triggered via dedicated watchers in alfred.ts.
 *  User-initiated chat skill calls (email read, calendar list) should NOT trigger reasoning
 *  — that causes spam insights like "E-Mail-Leseoperation konsistent mit Abend-Muster". */
const REASONING_TRIGGER_SKILLS = new Set<string>([]);

/**
 * v607 D7 — classify a raw error message into a short class label suitable for
 * dedup + UI ("EACCES", "ENOTFOUND", "COMMAND_NOT_FOUND", "TIMEOUT", "AUTH_FAIL", "OTHER").
 */
function classifyErrorMessage(err: string): string {
  const s = err.toLowerCase();
  if (/command not found/.test(s)) return 'COMMAND_NOT_FOUND';
  if (/eacces|permission denied/.test(s)) return 'EACCES';
  if (/enoent|no such file/.test(s)) return 'ENOENT';
  if (/enospc|no space left/.test(s)) return 'ENOSPC';
  if (/etimedout|timeout/.test(s)) return 'TIMEOUT';
  if (/ehostunreach|enetunreach|econnrefused/.test(s)) return 'NETWORK';
  if (/auth|unauthorized|forbidden|401|403/.test(s)) return 'AUTH_FAIL';
  if (/notfound|not found|404/.test(s)) return 'NOT_FOUND';
  return 'OTHER';
}

const MAX_TOOL_DURATION_MS = 15 * 60 * 1000; // 15 minutes timeout for tool loop
/**
 * v2014 — Realfall 23.12. 08:11 (Docker-Probe, Fable 5.2): Runden von 4–6 Minuten, nach drei Runden griff das Zeitlimit und der Auftrag
 * endete ohne Ergebnis. Die Stufe ultra denkt länger und bekommt deshalb 45 Minuten; alle übrigen Stufen bleiben bei 15.
 */
export function werkzeugZeitlimitMs(tier: string | undefined): number {
  return tier === 'ultra' ? 45 * 60 * 1000 : MAX_TOOL_DURATION_MS;
}
/** v2014 — fester Vorspann, wenn die Werkzeugschleife abgebrochen wurde: nie als Ergebnis lesbar, unabhängig vom Modelltext */
export function abbruchVorspann(grund: string, offeneAufrufe: number): string {
  return `⏱ Der Auftrag ist NICHT fertig: ${grund}${offeneAufrufe ? ` ${offeneAufrufe} geplante Werkzeugaufrufe wurden nicht ausgeführt.` : ''} Zum Fortsetzen „weitermachen“ schreiben.`;
}
const MAX_TOOL_ITERATIONS = 50; // Abort tool loop after N iterations
const MAX_REPEATED_ERRORS = 2; // Abort tool loop after N identical consecutive errors
const MAX_TOOL_RESULT_CHARS = 12_000; // Truncate tool results exceeding this length
const FERNZUGRIFF_MAX_CHARS = 30_000; // v1548 (K1) — Fernzugriff-Ausgaben (Owner 22.10.: K1–K3)


/** Sensitive field names to redact from tool results before sending to LLM. */
const SECRET_PATTERNS = [
  /("(?:refreshToken|refresh_token|accessToken|access_token|clientSecret|client_secret|apiKey|api_key|password|idToken|id_token|secret|token_secret|app_key|appKey)"\s*:\s*")([^"]{8,})(")/gi,
  // Also catch long Bearer/JWT tokens that might appear inline
  /\b(eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/g,
];

/**
 * Redact sensitive secrets from tool result content.
 * Replaces token values with [REDACTED] while preserving the key name
 * so the LLM knows a value EXISTS but cannot see or leak it.
 */
export function redactSecrets(content: string): string {
  let result = content;
  // Redact JSON key-value patterns
  result = result.replace(SECRET_PATTERNS[0], '$1[REDACTED]$3');
  // Redact inline JWT tokens
  result = result.replace(SECRET_PATTERNS[1], '[REDACTED_TOKEN]');
  return result;
}

/**
 * v610 G7 — redact secret-shaped keys from a structured skill-input record
 * before persisting it to activity_log.details. Mirrors the redaction list
 * in skill-sandbox.ts. Returns a shallow-copied object; nested values are
 * stringified only if they are objects whose JSON contains secret patterns.
 */
const SECRET_KEY_NAMES = new Set([
  'password', 'secret', 'token', 'apiKey', 'api_key', 'accessToken',
  'refreshToken', 'clientSecret', 'access_token', 'refresh_token',
  'client_secret', 'private_key', 'privateKey',
]);
function redactInputSecrets(input: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object') return input;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SECRET_KEY_NAMES.has(k)) { out[k] = '[REDACTED]'; continue; }
    out[k] = v;
  }
  return out;
}
const MAX_CONTINUATION_ROUNDS = 3; // Max continuation rounds when LLM hits max_tokens
const MAX_ABGESCHNITTEN_RUNDEN = 2; // v1650 — so oft darf ein abgeschnittener Werkzeugaufruf neu angefordert werden
export const ABGESCHNITTEN_HINWEIS = 'Dein letzter Werkzeugaufruf wurde am Ausgabelimit abgeschnitten und NICHT ausgeführt. Teile ihn in mehrere kleinere Aufrufe auf (z. B. einen Change je Aufruf, Begründungen und Befehle knapp) und fahre dann fort.';
/** v1650 — Ausgabelimit für die Wiederholung eines abgeschnittenen Werkzeugaufrufs: 16 384, nie über dem Modell-Maximum. */
export function abgeschnittenGroesseresLimit(modellMax: number | undefined): number {
  // v1935 — 48.000 statt 16.384: Realfall 23.11. (Fable 5.2 verbrauchte auch 16.384 im Denken); große Limits streamt der Provider seit v1934
  return Math.max(1024, Math.min(48_000, modellMax && modellMax > 0 ? modellMax : 48_000));
}
/**
 * v1985 — Ersatz für „(no response)“ (Owner-Notiz 28.11.: Ausgabelimit-Pfad endete still trotz Kosten). Nennt, was in dieser Runde
 * schon gelaufen ist, damit der Owner sieht, welche Arbeit getan wurde und dass nur die Schlussantwort fehlt.
 */
export function leereAntwortText(werkzeuge: Array<{ name: string; input?: unknown }>, amAusgabelimit: boolean): string {
  if (!werkzeuge.length && !amAusgabelimit) return '(no response)';
  const je = new Map<string, number>();
  for (const w of werkzeuge) {
    const aktion = w.input && typeof w.input === 'object' && typeof (w.input as { action?: unknown }).action === 'string' ? `.${(w.input as { action: string }).action}` : '';
    const k = `${w.name}${aktion}`; je.set(k, (je.get(k) ?? 0) + 1);
  }
  const liste = [...je].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).join(', ');
  const grund = amAusgabelimit ? 'Die Schlussantwort ist am Ausgabelimit des Modells leer geblieben (auch mit größerem Limit).' : 'Das Modell hat keine Schlussantwort geliefert.';
  return `⚠️ ${grund}${liste ? ` Bereits ausgeführt: ${liste}.` : ' Es wurde nichts ausgeführt.'} Frag nach dem Stand oder teile den Auftrag in kleinere Schritte.`;
}
/**
 * v1986 — Fortschrittsgrenze für Change-Korrekturen, für jedes Modell gleich (kein Modell-Gate). Realfall 28.11. 05:00 UTC: im
 * Fallback scheiterte change_aendern an 3fa56c38 sechsmal hintereinander („Änderung nicht gespeichert“, jedes Mal anderer
 * Suchtext, dazwischen erfolgreiche change_zeigen) — die Gleich-Fehler-Erkennung griff nie, die Schleife lief 16 min bis zum
 * Zeitlimit ($10). Gezählt wird je Change; nur ein gespeichertes change_aendern am selben Change setzt zurück.
 * Legitime Läufe 27.–29.11.: höchstens 2 Fehlschläge in Folge.
 */
export const MAX_CHANGE_KORREKTUR_FEHLSCHLAEGE = 3;
export interface ChangeKorrekturHalt { change: string; versuche: number; letzterFehler: string }
export class ChangeKorrekturZaehler {
  private readonly fehl = new Map<string, number>();
  /** Verbucht eine Runde; liefert den Halt, sobald ein Change die Grenze erreicht. */
  verbuche(aufrufe: Array<{ id: string; name: string; input?: unknown }>, ergebnisse: LLMContentBlock[]): ChangeKorrekturHalt | undefined {
    const je = new Map(aufrufe.map(a => [a.id, a]));
    let halt: ChangeKorrekturHalt | undefined;
    for (const b of ergebnisse) {
      if (b.type !== 'tool_result') continue;
      const a = je.get(b.tool_use_id);
      const inp = a?.input as { action?: unknown; change?: unknown } | undefined;
      if (a?.name !== 'infrastruktur' || inp?.action !== 'change_aendern' || typeof inp.change !== 'string' || !inp.change) continue;
      const change = inp.change;
      if (!b.is_error) { this.fehl.delete(change); continue; }
      const n = (this.fehl.get(change) ?? 0) + 1;
      this.fehl.set(change, n);
      if (n >= MAX_CHANGE_KORREKTUR_FEHLSCHLAEGE && !halt) halt = { change, versuche: n, letzterFehler: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) };
    }
    return halt;
  }
}
/** v1986 — feste Meldung im Faden (nicht vom Modell formuliert). */
export function changeKorrekturHaltText(h: ChangeKorrekturHalt): string {
  const fehler = h.letzterFehler.replace(/^Error:\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return `⛔ Korrektur an Change ${h.change} angehalten: ${h.versuche} Änderungsversuche hintereinander nicht gespeichert. Letzter Prüffehler: „${fehler}“. Der Change ist unverändert — bitte einen Hinweis geben oder einen neuen Auftrag.`;
}
const TOKEN_BUDGET_RATIO = 0.85; // Use at most 85% of input window for context

/**
 * Truncate large tool results to keep LLM input manageable.
 * Preserves the beginning and end of the content so the LLM sees the structure
 * and knows how many entries were omitted.
 */
function truncateToolResult(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  const lines = content.split('\n');
  if (lines.length <= 10) {
    // Few lines but very long — just hard-truncate
    return content.slice(0, maxChars) + '\n\n[... truncated, total ' + content.length + ' chars]';
  }
  // Keep ~70% head, ~20% tail, omit middle
  const headCount = Math.floor(lines.length * 0.7);
  const tailCount = Math.max(Math.floor(lines.length * 0.2), 5);
  const omitted = lines.length - headCount - tailCount;
  // Check if head+tail already fits
  const headLines = lines.slice(0, headCount);
  const tailLines = lines.slice(lines.length - tailCount);
  const marker = `\n[... ${omitted} Zeilen ausgelassen, insgesamt ${lines.length} Zeilen ...]\n`;
  const result = headLines.join('\n') + marker + tailLines.join('\n');
  // If still too long, reduce head
  if (result.length > maxChars) {
    const halfMax = Math.floor(maxChars * 0.7);
    return content.slice(0, halfMax) + '\n\n[... truncated, total ' + content.length + ' chars]\n\n' + content.slice(content.length - Math.floor(maxChars * 0.2));
  }
  return result;
}
const MAX_INLINE_FILE_SIZE = 100_000; // Include text file content inline up to 100KB
const MEMORY_TOKEN_BUDGET = 2000; // Max tokens for all memories in system prompt
const MIN_MEMORY_SCORE = 0.1; // Minimum relevance score for memory inclusion
const TOOL_LOOP_KEEP_RECENT = 3; // Keep last N tool pairs uncompressed during re-trimming
const HISTORY_WITH_SUMMARY = 10; // When summary exists, load 10 recent messages (tool pairs consume 2 slots each)

/**
 * v847 — Strukturierter Progress-Callback.
 *
 * Pre-v847 war `ProgressCallback = (status: string) => void` und das UI
 * konnte nur "Thinking..." anzeigen (Status wurde ständig überschrieben,
 * Tool-Calls blitzten nur kurz auf). Mit kind kann der Client jetzt eine
 * Timeline rendern: thinking | tool_call | tool_done | tool_error | status.
 *
 * Backwards-kompatibel: kind ist optional. Alte Callsites die nur `(text)`
 * übergeben werden als `kind='status'` interpretiert.
 */
export interface ProgressEvent {
  /** v1248 — 'delta': ein Textstück der entstehenden Antwort (nur bei metadata.stream). */
  kind: 'thinking' | 'tool_call' | 'tool_done' | 'tool_error' | 'status' | 'delta';
  text: string;
  /** Bei tool_call/tool_done/tool_error: Skill-Name */
  tool?: string;
  /** Bei tool_call: zusammenfassende Beschreibung des Inputs */
  toolInput?: string;
  /** Bei tool_done/tool_error: Dauer */
  durationMs?: number;
}
export type ProgressCallback = (status: string | ProgressEvent) => void;

export interface PipelineResult {
  text: string;
  attachments?: SkillResultAttachment[];
  /** Names of skills that were executed during this pipeline run. */
  usedSkills?: string[];
}

export interface PipelineMetrics {
  requestsTotal: number;
  requestsSuccess: number;
  requestsFailed: number;
  avgDurationMs: number;
  lastRequestAt?: string;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
}

export interface PipelineOptions {
  llm: LLMProvider;
  conversationManager: ConversationManager;
  users: UserRepository;
  logger: Logger;
  skillRegistry?: SkillRegistry;
  skillSandbox?: SkillSandbox;
  securityManager?: SecurityManager;
  memoryRepo?: MemoryRepository;
  speechTranscriber?: SpeechTranscriber;
  inboxPath?: string;
  fileStore?: import('@alfred/storage').FileStore;
  processedMessageRepo?: import('@alfred/storage').ProcessedMessageRepository;
  nodeId?: string;
  embeddingService?: EmbeddingService;
  activeLearning?: ActiveLearningService;
  memoryRetriever?: MemoryRetriever;
  maxHistoryMessages?: number;
  documentProcessor?: import('./document-processor.js').DocumentProcessor;
  conversationSummarizer?: import('./conversation-summarizer.js').ConversationSummarizer;
  personality?: { tone?: string; humor?: string; directness?: string; language?: string; custom?: string };
}

/** Tracks a running delegate agent so other messages can query its status. */
interface ActiveAgent {
  chatId: string;
  task: string;
  tracker: import('@alfred/skills').ActivityTracker;
  startedAt: number;
}

/** v1470 — Grenze je Bild in der Nachricht ans Modell (nach dem Verkleinern). */
const NACHRICHT_BILD_MAX_BYTES = 5 * 1024 * 1024;

/**
 * v1702 (K1-Messung, Spec 2026-10-27-kosten-infra-planung) — Realfall 28.10.: zwei Nachrichten im Minutenabstand, gleiche 86 Werkzeuge,
 * erste Runde 0 Token aus dem Cache → der Prompt weicht schon am Anfang ab. Vergleicht Werkzeuge (Reihenfolge, je Werkzeug Beschreibung
 * und Schema) und Systemprompt mit der vorigen Nachricht desselben Gesprächs; protokolliert nur Position und Namen, keinen Inhalt.
 */
export function promptAbweichung(vorher: Map<string, { system: string; werkzeuge: string[] }>, chatId: string, system: string, tools: Array<{ name: string; description?: string; inputSchema?: unknown }> | undefined): Record<string, unknown> {
  const werkzeuge = (tools ?? []).map(t => `${t.name}\u0000${t.description ?? ''}\u0000${JSON.stringify(t.inputSchema ?? null)}`);
  const alt = vorher.get(chatId);
  vorher.delete(chatId); vorher.set(chatId, { system, werkzeuge });
  if (vorher.size > 100) vorher.delete(vorher.keys().next().value!);
  if (!alt) return {};
  const ersteWerkzeug = werkzeuge.findIndex((w, i) => w !== alt.werkzeuge[i]);
  const wIdx = ersteWerkzeug === -1 && werkzeuge.length !== alt.werkzeuge.length ? Math.min(werkzeuge.length, alt.werkzeuge.length) : ersteWerkzeug;
  let sIdx = 0; while (sIdx < system.length && sIdx < alt.system.length && system[sIdx] === alt.system[sIdx]) sIdx++;
  const name = (w?: string) => w?.split('\u0000')[0];
  const art = (i: number) => (alt.werkzeuge[i] === undefined || werkzeuge[i] === undefined ? 'Liste' : name(alt.werkzeuge[i]) !== name(werkzeuge[i]) ? 'Reihenfolge' : 'Inhalt');
  // Abschnitt (letzte Überschrift vor der Abweichung), damit sichtbar wird, WELCHER Teil wechselt — ohne Inhalt
  const abschnitt = sIdx < system.length || sIdx < alt.system.length ? (system.slice(0, sIdx).match(/\n##? [^\n]{0,60}/g) ?? []).pop()?.trim() : undefined;
  return {
    promptVergleich: {
      werkzeugeGleich: wIdx === -1,
      ...(wIdx !== -1 ? { ersteAbweichungWerkzeug: wIdx, werkzeugName: name(werkzeuge[wIdx]) ?? name(alt.werkzeuge[wIdx]), werkzeugArt: art(wIdx) } : {}),
      systemGleichBis: sIdx, systemLaenge: system.length,
      ...(abschnitt ? { systemAbschnitt: abschnitt } : {}),
    },
  };
}

export class MessagePipeline {
  /** v1702 — Prompt der vorigen Nachricht je Gespräch (nur für die Abweichungs-Messung, höchstens 100) */
  private readonly promptVorher = new Map<string, { system: string; werkzeuge: string[] }>();
  private readonly promptBuilder: PromptBuilder;
  private readonly llm: LLMProvider;
  private readonly conversationManager: ConversationManager;
  private readonly users: UserRepository;
  private readonly logger: Logger;
  /** v1510 D6b — Modell und Stufe der letzten Antwort je Gespräch (Anzeige „zuletzt“ in der App; begrenzt auf 200). */
  private readonly letzteModelle = new Map<string, { modell: string; stufe: string; zeit: number; grund?: string; grundText?: string }>();
  private readonly skillRegistry?: SkillRegistry;
  private readonly skillSandbox?: SkillSandbox;
  private readonly securityManager?: SecurityManager;
  private readonly memoryRepo?: MemoryRepository;
  private readonly speechTranscriber?: SpeechTranscriber;
  private readonly inboxPath?: string;
  private readonly fileStore?: import('@alfred/storage').FileStore;
  private readonly processedMessageRepo?: import('@alfred/storage').ProcessedMessageRepository;
  private readonly nodeId: string;
  private readonly embeddingService?: EmbeddingService;
  private readonly activeLearning?: ActiveLearningService;
  private readonly memoryRetriever?: MemoryRetriever;
  private readonly maxHistoryMessages: number;
  private readonly documentProcessor?: import('./document-processor.js').DocumentProcessor;
  private readonly conversationSummarizer?: import('./conversation-summarizer.js').ConversationSummarizer;
  private readonly personality?: { tone?: string; humor?: string; directness?: string; language?: string; custom?: string };

  private confirmationQueue?: import('./confirmation-queue.js').ConfirmationQueue;
  /** v924 — Quick-Actions (todo:/reminder:-Callbacks) vor dem LLM. */
  private quickActions?: import('./quick-actions.js').QuickActionHandler;
  private activityLogger?: import('./activity-logger.js').ActivityLogger;
  private skillHealthTracker?: import('./skill-health-tracker.js').SkillHealthTracker;
  /** v607 D7 — direct access to skill-health-repo for prompt enrichment with host-failure history. */
  private skillHealthRepo?: import('@alfred/storage').SkillHealthRepository;
  /** v929 — Interessen-Radar (Themen-Namen für den System-Prompt). */
  private interestsRepo?: import('@alfred/storage').InterestsRepository;
  private insightTracker?: import('./insight-tracker.js').InsightTracker;
  private moderationService?: import('@alfred/security').ModerationService;
  private reasoningEngine?: import('./reasoning-engine.js').ReasoningEngine;
  private kgService?: import('./knowledge-graph.js').KnowledgeGraphService;
  private runbookRepo?: import('@alfred/storage').RunbookRepository;
  /** v658 — Projekt-Chat: für System-Prompt-Injection des Projekt-Kontextes */
  private projectRepo?: import('@alfred/storage').ProjectRepository;
  private projectAgentSessionRepo?: import('@alfred/storage').ProjectAgentSessionRepository;
  /** v890 — Projekt-Chat-CLI-Auflösung (zeigt auf alfred.resolveCliAgent): liefert
   *  zur projectId + (optionaler) gewählter CLI die effektive CLI + Vermerk. */
  private resolveProjectAgentFn?: (projectId: string, requestedAgent: string | undefined) => Promise<{ agent: string; note?: string }>;
  setProjectAgentResolver(fn: (projectId: string, requestedAgent: string | undefined) => Promise<{ agent: string; note?: string }>): void { this.resolveProjectAgentFn = fn; }
  /** v847 — Project-Chat-Action-Tracking: persistiert Chat-getriggerte Skill-Arbeit. */
  private chatActionsRepo?: import('@alfred/storage').ChatActionsRepository;
  setChatActionsRepo(r: import('@alfred/storage').ChatActionsRepository | undefined): void { this.chatActionsRepo = r; }
  /** v722 — Self-Learning: matchende LearnedRecipes als Hinweise in den System-Prompt injizieren. */
  private learnedRecipeRepo?: import('@alfred/storage').LearnedRecipeRepository;
  private alfredUserRepo?: import('@alfred/storage').AlfredUserRepository;
  private roleSkillAccess?: Record<string, string[] | '*'>;
  // v685 — Owner-Master-User-ID (vom alfred.ts gesetzt). Wenn die Pipeline-Message
  // für diesen Master-User läuft UND kein expliziter alfred_users-Eintrag existiert,
  // erbt der User die Owner-Role ('admin') statt auf 'guest' zurückzufallen.
  private ownerMasterUserId?: string;
  setOwnerMasterUserId(id: string | undefined): void { this.ownerMasterUserId = id; }
  // v1330 — Gespräche des Owners kanalunabhängig: Schlüssel-Auflösung, Faden-Befehl, Änderungs-Push
  private gespraechsOptionen?: GespraechsOptionen;
  private fadenDeps?: FadenDeps; // v1335 — ein Typ für Pipeline und Befehle
  private beiGespraech?: (e: { platform: Platform; chatId: string; faden: string | null; von: { platform: Platform; chatId: string }; frage: string; antwort: string; anhaenge?: SkillResultAttachment[]; intern?: boolean }) => void; // v1336 Anhänge, intern
  /** v1347 — Ablage zugestellter Anhänge: die Antwort trägt Verweise, der Verlauf zeigt Fotos auch nach dem Neuladen. */
  private anhangAblage?: { lege(a: SkillResultAttachment[], gespraech: string): Array<{ id: string; name: string; mime: string; groesse: number }> };
  setAnhangAblage(a: NonNullable<MessagePipeline['anhangAblage']>): void { this.anhangAblage = a; }
  /** v1432 — eigene Daten zu einem Geräte-Projekt (Etappenberichte, Commits, frühere Antworten von Claude Code) für den Projektfaden */
  private geraeteProjektWissen?: (projektId: string) => string | undefined;
  setGeraeteProjektWissen(f: (projektId: string) => string | undefined): void { this.geraeteProjektWissen = f; }

  /** v2039 (V5) — Gespräch zu einem Vorgang (Faden `v-<id8>`): Karte, Lage und Schritte als Kontext, dazu passende Werkzeuge */
  private vorgangKontext?: (id8: string) => Promise<{ text: string; werkzeuge: string[] } | undefined>;
  setVorgangKontext(f: NonNullable<MessagePipeline['vorgangKontext']>): void { this.vorgangKontext = f; }

  /** v1354 — „Alfred arbeitet" an die Geräte des Owners (start/status/ende je Anfrage in einem Owner-Gespräch). */
  private beiArbeit?: (e: ArbeitsEreignis) => void;
  /** v1354 — laufende Owner-Anfragen: Arbeits-ID → Schlüssel in activeRequests (Abbruch von einem Owner-Gerät). */
  private readonly ownerArbeit = new Map<string, string>();
  /** v1975 — Modell/Kosten/Runde einer laufenden Owner-Anfrage (Schlüssel wie activeRequests) an ihren Arbeits-Melder */
  private readonly arbeitMeta = new Map<string, (m: ArbeitsMeta) => void>();
  setArbeit(cb: (e: ArbeitsEreignis) => void): void { this.beiArbeit = cb; }
  /** v1354 — Anfrage eines Owner-Gesprächs abbrechen (gleiche Wirkung wie /stop im anfragenden Kanal). */
  cancelArbeit(id: string): boolean {
    const key = this.ownerArbeit.get(id);
    const controller = key ? this.activeRequests.get(key) : undefined;
    if (!key || !controller) return false;
    controller.abort();
    this.activeRequests.delete(key);
    return true;
  }

  setGespraeche(o: GespraechsOptionen, fadenDeps: FadenDeps, beiGespraech: NonNullable<MessagePipeline['beiGespraech']>): void {
    this.gespraechsOptionen = o; this.fadenDeps = fadenDeps; this.beiGespraech = beiGespraech;
  }
  private usageRepo?: import('@alfred/storage').UsageRepository;
  private userServiceResolver?: { getServiceConfig: Function; getUserServices: Function; saveServiceConfig: Function; removeServiceConfig: Function };

  /** Registry of currently running delegate agents, keyed by a unique agent ID. */
  private readonly activeAgents = new Map<string, ActiveAgent>();
  private agentIdCounter = 0;

  /** Active request AbortControllers, keyed by chatId:userId */
  private readonly activeRequests = new Map<string, AbortController>();

  /** Cancel the active request for a specific chat+user. Returns true if something was cancelled. */
  cancelRequest(chatId: string, userId: string): boolean {
    const key = `${chatId}:${userId}`;
    const controller = this.activeRequests.get(key);
    if (controller) {
      controller.abort();
      this.activeRequests.delete(key);
      return true;
    }
    return false;
  }

  private readonly metrics: PipelineMetrics = {
    requestsTotal: 0,
    requestsSuccess: 0,
    requestsFailed: 0,
    avgDurationMs: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCostUsd: 0,
  };

  getMetrics(): PipelineMetrics { return { ...this.metrics }; }

  setConfirmationQueue(queue: import('./confirmation-queue.js').ConfirmationQueue): void {
    this.confirmationQueue = queue;
  }

  /** v924 — Quick-Actions (todo:/reminder:-Callbacks) vor dem LLM abfangen. */
  /** v1207 — Jarvis Schleife 3: Lernbedarf als Vorgang, wenn Alfred absagt. */
  private vorgaengeRepo?: import('@alfred/storage').VorgaengeRepository;
  setVorgaengeRepo(repo: import('@alfred/storage').VorgaengeRepository): void { this.vorgaengeRepo = repo; }

  /** v1206 — Weltmodell-Zusammenfassung für den Chat (lazy, aus dem Reasoning-Kollektor). */
  private weltmodellQuelle?: () => string | undefined;
  setWeltmodellQuelle(fn: () => string | undefined): void { this.weltmodellQuelle = fn; }
  /** v1550 (S4c) — Zusatz an ein Werkzeugergebnis, nur für das Modell (z. B. „für Host-Ursachen gibt es Fernzugang …“) */
  private werkzeugHinweis?: (skillName: string) => string | undefined;
  setWerkzeugHinweis(fn: (skillName: string) => string | undefined): void { this.werkzeugHinweis = fn; }
  /** v1550 (S4d) — Werkzeugaufrufe eines Zugs (Name, Eingabe, Fehler, Inhalt) zur Auswertung „welcher Weg half“ */
  private werkzeugErfahrung?: (aufrufe: Array<{ name: string; input: Record<string, unknown>; isError: boolean; inhalt: string }>, frage: string) => Promise<void>;
  setWerkzeugErfahrung(fn: NonNullable<MessagePipeline['werkzeugErfahrung']>): void { this.werkzeugErfahrung = fn; }

  /** v1374 — Lernende Helfer L0: Anfrage-Protokoll (von alfred.ts gesetzt; Fehler dort bleiben folgenlos). */
  private anfrageProtokoll?: (e: { chatId: string; kanal: string; userId?: string; text: string; absicht: string[]; werkzeuge: Array<{ skill: string; aktion?: string; ok: boolean }>; stufe?: string; modell?: string; dauerMs: number; kostenUsd: number; runden: number; abgebrochen?: boolean }) => Promise<void>;
  setAnfrageProtokoll(fn: NonNullable<MessagePipeline['anfrageProtokoll']>): void { this.anfrageProtokoll = fn; }
  private protokolliere(message: NormalizedMessage, d: { userId?: string; werkzeuge: Array<{ skill: string; aktion?: string; ok: boolean }>; modell?: string; dauerMs: number; kostenUsd: number; runden: number; abgebrochen?: boolean }): void {
    if (!this.anfrageProtokoll || !istProtokollAnfrage(message.text, message.chatId, message.metadata as Record<string, unknown> | undefined)) return;
    void this.anfrageProtokoll({ chatId: message.chatId, kanal: message.platform, text: message.text, absicht: absichtenAus(message.text), stufe: (message.metadata?.tier as string | undefined) ?? 'default', ...d }).catch(() => undefined);
  }

  /** v1727 — Kontostand-Eingabe (OpenAI/Anthropic) → Antworttext; istOwnerChat beschränkt auf Owner-Kanäle */
  private guthabenStand?: (anbieter: string, betrag: number) => Promise<string>;
  private istOwnerChat?: (chatId: string) => boolean;
  setGuthabenStand(fn: (anbieter: string, betrag: number) => Promise<string>, istOwnerChat: (chatId: string) => boolean): void { this.guthabenStand = fn; this.istOwnerChat = istOwnerChat; }
  /** v1937 — L1: Change-Befehle ohne Modell (nutzt istOwnerChat aus setGuthabenStand) */
  private changeSchnell?: (b: import('./interaktion/change-schnell.js').ChangeBefehl) => Promise<string>;
  setChangeSchnell(fn: (b: import('./interaktion/change-schnell.js').ChangeBefehl) => Promise<string>): void { this.changeSchnell = fn; }

  setQuickActions(handler: import('./quick-actions.js').QuickActionHandler): void {
    this.quickActions = handler;
  }

  setActivityLogger(logger: import('./activity-logger.js').ActivityLogger): void {
    this.activityLogger = logger;
  }

  setSkillHealthTracker(tracker: import('./skill-health-tracker.js').SkillHealthTracker): void {
    this.skillHealthTracker = tracker;
  }

  /** v607 D7 — also accept a direct repo ref for prompt enrichment. */
  setSkillHealthRepo(repo: import('@alfred/storage').SkillHealthRepository): void {
    this.skillHealthRepo = repo;
  }

  /** v929 — Interessen-Radar: aktive Themen-Namen in den System-Prompt. */
  setInterestsRepo(repo: import('@alfred/storage').InterestsRepository): void {
    this.interestsRepo = repo;
  }

  setInsightTracker(tracker: import('./insight-tracker.js').InsightTracker): void {
    this.insightTracker = tracker;
  }

  setReasoningEngine(engine: import('./reasoning-engine.js').ReasoningEngine): void {
    this.reasoningEngine = engine;
  }

  setKnowledgeGraphService(service: import('./knowledge-graph.js').KnowledgeGraphService): void {
    this.kgService = service;
  }

  setRunbookRepo(repo: import('@alfred/storage').RunbookRepository): void {
    this.runbookRepo = repo;
  }

  /** v658 — Projekt-Repo für Projekt-Chat-Kontext-Injection */
  setProjectRepo(repo: import('@alfred/storage').ProjectRepository): void {
    this.projectRepo = repo;
  }

  /** v605 M7 — feed the project-agent session repo so we can list currently
   *  running sessions in the system prompt (scopes valid interject targets). */
  setProjectAgentSessionRepo(repo: import('@alfred/storage').ProjectAgentSessionRepository): void {
    this.projectAgentSessionRepo = repo;
  }

  /** v722 — LearnedRecipeRepo für Pre-Hook (Recipe-Match → System-Prompt-Augmentation). */
  setLearnedRecipeRepo(repo: import('@alfred/storage').LearnedRecipeRepository): void {
    this.learnedRecipeRepo = repo;
  }

  /**
   * v729a — Public Audio-Transkription für externe Caller (z.B. Sandbox-Chat).
   * Returns undefined wenn kein Transcriber konfiguriert ist oder Audio leer.
   */
  async transcribeAudioBuffer(buffer: Buffer, mimeType: string): Promise<string | undefined> {
    if (!this.speechTranscriber) return undefined;
    try {
      return await this.speechTranscriber.transcribe(buffer, mimeType);
    } catch (err) {
      this.logger.warn({ err, mimeType }, 'v729a transcribeAudioBuffer failed');
      return undefined;
    }
  }

  setModerationService(service: import('@alfred/security').ModerationService): void {
    this.moderationService = service;
  }

  setAlfredUserRepo(
    repo: import('@alfred/storage').AlfredUserRepository,
    roleAccess: Record<string, string[] | '*'>,
    usageRepo?: import('@alfred/storage').UsageRepository,
    serviceResolver?: { getServiceConfig: Function; getUserServices: Function; saveServiceConfig: Function; removeServiceConfig: Function },
  ): void {
    this.alfredUserRepo = repo;
    this.roleSkillAccess = roleAccess;
    this.usageRepo = usageRepo;
    this.userServiceResolver = serviceResolver;
  }

  private recordMetric(success: boolean, durationMs: number, tokenData?: { input: number; output: number; costUsd: number }): void {
    this.metrics.requestsTotal++;
    if (success) {
      this.metrics.requestsSuccess++;
    } else {
      this.metrics.requestsFailed++;
    }
    // Running average
    this.metrics.avgDurationMs = Math.round(
      this.metrics.avgDurationMs + (durationMs - this.metrics.avgDurationMs) / this.metrics.requestsTotal,
    );
    this.metrics.lastRequestAt = new Date().toISOString();
    if (tokenData) {
      this.metrics.totalInputTokens += tokenData.input;
      this.metrics.totalOutputTokens += tokenData.output;
      this.metrics.totalCostUsd += tokenData.costUsd;
    }
  }

  constructor(options: PipelineOptions) {
    this.llm = options.llm;
    this.conversationManager = options.conversationManager;
    this.users = options.users;
    this.logger = options.logger;
    this.skillRegistry = options.skillRegistry;
    this.skillSandbox = options.skillSandbox;
    this.securityManager = options.securityManager;
    this.memoryRepo = options.memoryRepo;
    this.speechTranscriber = options.speechTranscriber;
    this.inboxPath = options.inboxPath;
    this.fileStore = options.fileStore;
    this.processedMessageRepo = options.processedMessageRepo;
    this.nodeId = options.nodeId ?? 'single';
    this.embeddingService = options.embeddingService;
    this.activeLearning = options.activeLearning;
    this.memoryRetriever = options.memoryRetriever;
    this.maxHistoryMessages = options.maxHistoryMessages ?? 30;
    this.documentProcessor = options.documentProcessor;
    this.conversationSummarizer = options.conversationSummarizer;
    this.personality = options.personality;
    this.promptBuilder = new PromptBuilder();
  }

  /**
   * v1248 — Modellaufruf als Stream: Textstücke sofort nach außen, Ergebnis wie complete().
   * Scheitert der Stream vor dem ersten Stück, läuft der normale Aufruf (Fallback-Kette des Routers greift dort).
   */
  private async llmGestreamt(anfrage: Parameters<LLMProvider['complete']>[0], onDelta: (t: string) => void): Promise<Awaited<ReturnType<LLMProvider['complete']>>> {
    let text = '';
    let fertig: Awaited<ReturnType<LLMProvider['complete']>> | undefined;
    let geliefert = false;
    try {
      for await (const ev of this.llm.stream(anfrage)) {
        if (ev.type === 'text_delta' && ev.text) { text += ev.text; geliefert = true; try { onDelta(ev.text); } catch { /* Anzeige optional */ } }
        else if (ev.type === 'message_complete' && ev.response) fertig = ev.response;
      }
    } catch (err) {
      if (geliefert) throw err;
      this.logger.warn({ err: (err as Error).message }, 'v1248 Stream vor dem ersten Stück gescheitert — normaler Aufruf');
      return this.llm.complete(anfrage);
    }
    if (!fertig) return { content: text, stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } } as Awaited<ReturnType<LLMProvider['complete']>>;
    if (!fertig.content && text) fertig = { ...fertig, content: text };
    return fertig;
  }

  /** v1510 D6b — jüngste Antwort unter den Gesprächen, deren chatId [teil] enthält oder gleich [genau] ist. */
  letztesModell(teil: string, genau?: string): { modell: string; stufe: string; zeit: number; grund?: string; grundText?: string } | undefined {
    let best: { modell: string; stufe: string; zeit: number; grund?: string; grundText?: string } | undefined;
    for (const [k, v] of this.letzteModelle) if ((k.includes(teil) || k === genau) && (!best || v.zeit > best.zeit)) best = v;
    return best;
  }

  /** v1724 K1b — je Gespräch die bisherige Werkzeugreihenfolge; nach WERKZEUG_RUHE_MS ohne Nachricht beginnt sie neu (Cache ist dann ohnehin abgelaufen) */
  private werkzeugReihen = new Map<string, { namen: string[]; zuletzt: number }>();
  /** v2029 — Reihen überleben einen Neustart (sonst beginnt der Faden mit einer anderen Liste und der ganze Prompt wird neu bezahlt) */
  private werkzeugReihenSpeicher?: { lade: (userId: string, chatId: string) => Promise<string | undefined>; speichere: (userId: string, chatId: string, wert: string) => Promise<void> };
  private readonly werkzeugReihenGespeichert = new Map<string, { namen: string; zeit: number }>();
  setWerkzeugReihenSpeicher(s: NonNullable<MessagePipeline['werkzeugReihenSpeicher']>): void { this.werkzeugReihenSpeicher = s; }
  private async stabileWerkzeugliste<T extends { name: string }>(chatId: string, userId: string, gewaehlt: T[], zulaessig: T[]): Promise<T[]> {
    if (this.werkzeugReihenSpeicher && !this.werkzeugReihen.has(chatId)) {
      const alt = werkzeugReiheAusText(await this.werkzeugReihenSpeicher.lade(userId, chatId).catch(() => undefined));
      if (alt && !this.werkzeugReihen.has(chatId)) this.werkzeugReihen.set(chatId, alt);
    }
    const r = stabileReihe(this.werkzeugReihen.get(chatId), gewaehlt, zulaessig, Date.now());
    if (this.werkzeugReihenSpeicher) {
      const namen = r.map(m => m.name); const text = namen.join(','); const g = this.werkzeugReihenGespeichert.get(chatId);
      if (!g || g.namen !== text || Date.now() - g.zeit > 5 * 60_000) {
        this.werkzeugReihenGespeichert.delete(chatId); this.werkzeugReihenGespeichert.set(chatId, { namen: text, zeit: Date.now() });
        if (this.werkzeugReihenGespeichert.size > 500) this.werkzeugReihenGespeichert.delete(this.werkzeugReihenGespeichert.keys().next().value!);
        void this.werkzeugReihenSpeicher.speichere(userId, chatId, JSON.stringify({ namen, zuletzt: Date.now() })).catch(err => this.logger.debug({ err: (err as Error).message }, 'v2029 Werkzeugreihe nicht gespeichert'));
      }
    }
    this.werkzeugReihen.set(chatId, { namen: r.map(m => m.name), zuletzt: Date.now() });
    if (this.werkzeugReihen.size > 500) { const alt = [...this.werkzeugReihen.entries()].sort((a, b) => a[1].zuletzt - b[1].zuletzt).slice(0, 100); for (const [k] of alt) this.werkzeugReihen.delete(k); }
    return r;
  }

  /** Spec Stufe ultra U2.3 — Eskalation nach objektivem Fehlschlag (Register und angehaltene Changes kommen aus alfred.ts) */
  private ultraEskalation?: { register: UltraEskalation; gilt: (m: NormalizedMessage) => boolean; angehalten: () => Promise<string[]>; kosten?: () => Promise<number[]> };
  setUltraEskalation(e: { register: UltraEskalation; gilt: (m: NormalizedMessage) => boolean; angehalten: () => Promise<string[]>; kosten?: () => Promise<number[]> }): void { this.ultraEskalation = e; }

  /** Spec Stufe ultra U2.3 — Stufe ultra setzen, wenn ein Auslöser für diesen Faden gilt UND der Owner zugestimmt hat (v2028);
   *  ausdrücklich gewählte Stufe oder eine Absage beendet ihn. */
  private async mitEskalation(message: NormalizedMessage): Promise<NormalizedMessage> {
    const e = this.ultraEskalation;
    if (!e || message.metadata?.scheduled || !e.gilt(message)) return message;
    const tier = message.metadata?.tier;
    if (tier) { if (tier !== 'ultra') e.register.beende(message.chatId); return message; }
    const antwort = ultraAntwort(message.text ?? '');
    if (antwort === 'nein') { e.register.beende(message.chatId); return message; }
    // angehaltene Changes nur nachschlagen, wenn die Nachricht überhaupt eine Change-ID (8 Hex-Zeichen) enthält
    if (!e.register.aktiv(message.chatId) && /\b[0-9a-f]{8}\b/i.test(message.text ?? '')) {
      const ziel = korrekturZiel(message.text ?? '', await e.angehalten().catch(() => [] as string[]));
      if (ziel) e.register.setze(message.chatId, `korrektur:${ziel}`);
    }
    if (antwort === 'ja') e.register.stimmeZu(message.chatId);
    const grund = e.register.aktiv(message.chatId);
    if (!grund) return message;
    this.logger.info({ chatId: message.chatId, grund }, 'Spec ultra U2.3: Eskalation auf ultra');
    return { ...message, metadata: { ...message.metadata, tier: 'ultra', ultraGrund: `eskalation:${grund}`, ultraEskalationZeile: eskalationsZeile(grund) } };
  }

  /** v2028 — liegt ein neuer Auslöser vor, steht die Frage nach ultra mit den Kosten der letzten Läufe unter der Antwort. */
  private async mitUltraFrage(message: NormalizedMessage, text: string): Promise<string> {
    const e = this.ultraEskalation;
    if (!e || !text || message.metadata?.scheduled || message.metadata?.tier === 'ultra' || !e.gilt(message)) return text;
    const grund = e.register.frageFaellig(message.chatId);
    if (!grund) return text;
    const kosten = await (e.kosten?.() ?? Promise.resolve([])).catch(() => [] as number[]);
    this.logger.info({ chatId: message.chatId, grund, kosten: kosten.slice(0, 3) }, 'v2028 Frage nach Stufe ultra gestellt');
    return `${text}\n\n${angebotsZeile(grund, kosten)}`;
  }

  async process(message0: NormalizedMessage, onProgress?: ProgressCallback): Promise<PipelineResult> {
    const lauf = async () => {
      // Spec Stufe ultra U2.3 — erst innerhalb der Faden-Sperre: Auslöser aus dem vorherigen Durchgang desselben Fadens sind gesetzt
      const message = await this.mitEskalation(message0);
      // v1506 D5 — Kostenherkunft „chat“; eine Aufgabe oder ein Hintergrund-Job, der hier durchläuft, behält seinen Zweck
      // Spec Stufe ultra U3 — Auslöser der Stufe ultra: ausdrücklich gewählt (App, CLI, HTTP-tier) oder vom Einstiegspunkt gesetzt (metadata.ultraGrund)
      const intern = message.metadata?.tier === 'ultra'
        ? () => mitUltraAusloeser({ grund: typeof message.metadata?.ultraGrund === 'string' && message.metadata.ultraGrund ? message.metadata.ultraGrund : 'ausdrücklich', ort: message.chatId }, () => this.processIntern(message, onProgress))
        : () => this.processIntern(message, onProgress);
      return mitKostenZweckWennLeer('chat', intern);
    };
    if (!fadenSperrePflicht(message0.chatId)) return lauf();
    return this.nacheinander(message0.chatId, lauf);
  }

  /**
   * v1723 — Realfall 31.10. (Change a4c1b1e8): Nach einer Bestätigung setzte Alfred das Gespräch fort, während eine neue Nachricht im
   * selben Owner-Faden schon lief — zwei Durchgänge änderten denselben Change, der Plan enthielt danach zwei vermischte Fassungen.
   * Durchgänge eines Owner-Fadens laufen deshalb nacheinander; ein hängender Vorgänger hält höchstens FADEN_WARTE_MS auf.
   */
  private fadenLaeufe = new Map<string, Promise<unknown>>();
  private async nacheinander<T>(chatId: string, f: () => Promise<T>): Promise<T> {
    const vorher = this.fadenLaeufe.get(chatId) ?? Promise.resolve();
    let freigeben!: () => void;
    const meins = new Promise<void>(r => { freigeben = r; });
    const kette = vorher.then(() => meins, () => meins);
    this.fadenLaeufe.set(chatId, kette);
    const warten = Promise.race([vorher.catch(() => undefined), new Promise(r => setTimeout(r, FADEN_WARTE_MS).unref?.())]);
    const t0 = Date.now();
    await warten;
    if (Date.now() - t0 > 1000) this.logger.info({ chatId, gewartetMs: Date.now() - t0 }, 'v1723 Faden-Durchgang wartete auf den vorherigen');
    try { return await f(); } finally {
      freigeben();
      if (this.fadenLaeufe.get(chatId) === kette) this.fadenLaeufe.delete(chatId);
    }
  }

  private async processIntern(message: NormalizedMessage, onProgress?: ProgressCallback): Promise<PipelineResult> {
    const startTime = Date.now();
    this.logger.info({ platform: message.platform, userId: message.userId, chatId: message.chatId }, 'Processing message');

    // v667 — Phasen-Tracing: nach jeder Pipeline-Phase ein info-log mit Dauer.
    // Damit ist bei Hängern sofort lokalisierbar in welcher Phase blockiert wurde.
    let phaseStart = startTime;
    const tracePhase = (phase: string, extra?: Record<string, unknown>) => {
      const ms = Date.now() - phaseStart;
      this.logger.info({ phase, ms, totalMs: Date.now() - startTime, chatId: message.chatId, ...(extra ?? {}) }, 'pipeline.phase');
      phaseStart = Date.now();
    };

    // Register AbortController for this request (keyed by chatId:userId)
    const requestKey = `${message.chatId}:${message.userId}`;
    const abortController = new AbortController();
    this.activeRequests.set(requestKey, abortController);

    // v847 — Show status immediately so user knows Alfred is working
    onProgress?.({ kind: 'thinking', text: 'Alfred denkt nach…' });

    // v1727 — „OpenAI Guthaben 2,07“: Kontostand ohne Modell übernehmen (nur Owner-Chats: Telegram-Owner, Owner-Fäden, App-Sitzungen)
    if (this.guthabenStand && message.text && this.istOwnerChat?.(message.chatId)) {
      const { guthabenEingabe } = await import('./lebenszeichen/guthaben-schaetzung.js');
      const g = guthabenEingabe(message.text);
      if (g) {
        this.logger.info({ anbieter: g.anbieter, betrag: g.betrag }, 'v1727 Kontostand-Eingabe erkannt');
        return { text: await this.guthabenStand(g.anbieter, g.betrag).catch(err => `Kontostand nicht übernommen: ${(err as Error).message}`) };
      }
    }

    // v1937 — L1: „change <id> schritt wiederholen“ / „status change <id>“ ohne Modell (nur Owner-Kanäle)
    if (this.changeSchnell && message.text && this.istOwnerChat?.(message.chatId)) {
      const { changeBefehl } = await import('./interaktion/change-schnell.js');
      const b = changeBefehl(message.text);
      if (b) {
        this.logger.info({ art: b.art, change: b.id }, 'v1937 L1 Change-Befehl ohne Modell');
        return { text: await this.changeSchnell(b).catch(err => `Change ${b.id}: ${(err as Error).message}`) };
      }
    }

    // v924 — Quick-Action-Callbacks (todo:<id>:done etc.) VOR allem anderen:
    // das sind Button-Klicks, nie LLM-Input.
    if (this.quickActions && message.text) {
      const handledQuick = await this.quickActions.handle(message.chatId, message.platform, message.text);
      if (handledQuick) return { text: '' }; // Antwort kam bereits via Adapter
    }

    // Check for pending confirmation response
    if (this.confirmationQueue && message.text) {
      const { context: confContext } = await buildSkillContext(this.users, {
        platformUserId: message.userId,
        platform: message.platform,
        chatId: message.chatId,
        chatType: message.chatType,
        userName: message.userName,
        displayName: message.displayName,
      });
      const handled = await this.confirmationQueue.checkForConfirmation(
        message.chatId, message.platform, message.text, confContext,
        message.replyToMessageId, // v884 — Reply auf eine bestimmte Bestätigungs-Nachricht trifft genau die
      );
      if (handled) return { text: '' }; // confirmation queue already sent its response via adapter
    }
    tracePhase('confirmation_check');

    // v847 — declared outside try so catch can reach it
    let chatActionId: string | null = null;
    let arbeitEnde: (() => void) | undefined; // v1354 — „Alfred arbeitet" beenden, auf jedem Weg aus der Anfrage

    try {
      // 0b. HA Message dedup — ensure each message is processed by exactly one node
      if (this.processedMessageRepo) {
        const msgId = message.id ?? `${message.chatId}:${message.userId}:${Date.now()}`;
        const messageKey = `${message.platform}:${msgId}`;
        const claimed = await this.processedMessageRepo.markProcessed(messageKey, this.nodeId);
        if (!claimed) {
          this.logger.debug({ messageKey }, 'Message already processed by another node, skipping');
          return { text: '' };
        }
      }
      tracePhase('ha_dedup');

      // 1. Resolve user, master ID, and linked platform IDs via central factory
      // For scheduled tasks, use the real user chatId for skill context (reminders, etc.)
      // but keep the isolated chatId for conversation management.
      const skillChatId = (message.metadata?.originalChatId as string) ?? message.chatId;

      const { user, masterUserId: resolvedMasterUserId, linkedPlatformUserIds, context: baseContext } = await buildSkillContext(
        this.users,
        {
          platformUserId: message.userId,
          platform: message.platform,
          chatId: skillChatId,
          chatType: message.chatType,
          userName: message.userName,
          displayName: message.displayName,
        },
      );
      // v1964 — unbeaufsichtigte Runde (Schwachstellen A2): nur vom Code gesetzt, nie aus Nutzereingaben
      if (message.metadata?.unbeaufsichtigt === true) { baseContext.unbeaufsichtigt = true; baseContext.erlaubteSkills = Array.isArray(message.metadata.allowedSkills) ? [...message.metadata.allowedSkills] : []; }
      if (message.metadata?.nurLesen === true) baseContext.nurLesen = true; // v2039 — Standardreaktion „untersuchen“
      // v667 — masterUserId mutable: bei Project-Chat überschreiben wir es auf den project-owner.
      let masterUserId = resolvedMasterUserId;
      // v1330 — Owner-Gespräche kanalunabhängig: Hauptgespräch/Faden statt Kanal-Chat; `/faden` ohne Modell
      const istOwnerGespraech = !!this.ownerMasterUserId && masterUserId === this.ownerMasterUserId && !!this.gespraechsOptionen;
      const gespraech: GespraechsZiel | undefined = istOwnerGespraech ? gespraechsZiel(message, this.gespraechsOptionen!) : undefined;
      // v1354 — Owner 11.10.: in Telegram arbeitete Alfred, die App sah nichts bis zur fertigen Antwort. Jetzt erfahren alle
      // Geräte des Owners Beginn, Status (dieselben Texte wie der anfragende Kanal) und Ende; geplante/interne Läufe nicht.
      if (gespraech && this.beiArbeit && !message.metadata?.scheduled && !/^\/(faden|stop)\b/i.test(message.text.trim())) {
        const id = arbeitsId();
        this.ownerArbeit.set(id, requestKey);
        const melder = arbeitsMelder({ arbeit: id, faden: gespraech.faden, von: { platform: message.platform, chatId: message.chatId } }, this.beiArbeit);
        melder.start(message.text);
        const kanal = onProgress;
        onProgress = (p) => { kanal?.(p); melder.status(p); };
        this.arbeitMeta.set(requestKey, (m) => melder.meta(m)); // v1975
        arbeitEnde = () => { melder.ende(); this.ownerArbeit.delete(id); this.arbeitMeta.delete(requestKey); };
      }
      if (istOwnerGespraech && this.fadenDeps && /^\/faden\b/i.test(message.text.trim())) {
        const antwort = await fadenBefehl(message.text.trim(), message.platform, message.chatId, this.fadenDeps);
        return { text: antwort };
      }
      // v1334 — `/verlauf [n]` und `/spiegel an|aus` ebenfalls ohne Modell
      if (istOwnerGespraech && this.fadenDeps && /^\/spiegel\b/i.test(message.text.trim())) {
        return { text: spiegelBefehl(message.text.trim(), this.fadenDeps.store) };
      }
      if (istOwnerGespraech && this.fadenDeps && gespraech && /^\/verlauf\b/i.test(message.text.trim())) {
        const deps = this.fadenDeps;
        const antwort = await verlaufBefehl(message.text.trim(), async (n) => {
          const c = await this.conversationManager.getOrCreateConversation(gespraech.platform, gespraech.chatId, user.id);
          const m = await this.conversationManager.getHistory(c.id, n * 3);
          return m.filter(x => (x.role === 'user' || x.role === 'assistant') && x.content.trim()).slice(-n).map(x => ({ rolle: (x.role === 'user' && x.herkunft?.startsWith('intern:') ? 'system' : x.role) as 'user' | 'assistant' | 'system', text: x.content, zeit: x.createdAt, herkunft: x.herkunft }));
        }, deps.geraetName, `${message.platform}:${message.chatId}`);
        return { text: antwort };
      }
      tracePhase('skill_context', { masterUserId, linkedCount: linkedPlatformUserIds.length });

      // 1a. Track insight reactions (non-blocking, fire-and-forget)
      if (this.insightTracker && message.text) {
        this.insightTracker.onUserMessage(masterUserId, message.text).catch(() => {});
      }

      // 1b. Resolve Alfred user + role for multi-user support
      let alfredUser: { id: string; role: string; active: boolean; username: string } | undefined;
      try {
        alfredUser = await this.alfredUserRepo?.getUserByPlatform(message.platform, message.userId) as typeof alfredUser;
      } catch (err) {
        this.logger.debug({ err }, 'Alfred user lookup failed (table may not exist yet)');
      }
      if (alfredUser) {
        if (!alfredUser.active) {
          return { text: 'Dein Account ist deaktiviert. Bitte kontaktiere den Admin.' };
        }
        baseContext.userRole = alfredUser.role;
        baseContext.alfredUserId = alfredUser.id;
        if (this.userServiceResolver) {
          baseContext.userServiceResolver = this.userServiceResolver as SkillContext['userServiceResolver'];
        }
      }
      tracePhase('alfred_user', { hasRole: !!alfredUser });

      // HA context
      baseContext.antwortZusatz = { quellen: [] }; // v1432; v1544 — auch ohne Cluster (Nachsätze der Skills)
      if (this.nodeId !== 'single') {
        baseContext.nodeId = this.nodeId;
        baseContext.clusterEnabled = true;
      }

      // FileStore context — enables skills to access S3/NFS stored files
      if (this.fileStore) {
        baseContext.fileStore = this.fileStore as SkillContext['fileStore'];
      }

      // Pass message attachments to skill context (e.g. voice audio for VoiceSkill)
      if (message.attachments && message.attachments.length > 0) {
        baseContext.messageAttachments = message.attachments
          .filter(a => a.data)
          .map(a => ({ type: a.type, mimeType: a.mimeType ?? 'application/octet-stream', data: a.data! }));
      }

      // 1c. Group conversation isolation: use chatId:userId as conversation key in groups
      const conversationChatId = message.chatType === 'group'
        ? `${message.chatId}:${message.userId}`
        : message.chatId;

      // v667 — Fix C: Project-Chat-Owner-Resolution.
      // Wenn das WebUI eine Projekt-Chat-Message schickt (metadata.projectId gesetzt),
      // ist der WebUI-User (api) eventuell nicht der Projekt-Owner. Damit Memory/KG/Project-
      // Kontext-Loading mit der RICHTIGEN Identität läuft, holen wir den Project ohne
      // Owner-Filter und überschreiben masterUserId temporär auf den project.userId.
      // Sonst lädt die Pipeline Daten für einen FREMDEN User (genau dieser Fall hat in
      // v666 den Hang verursacht: api-User wurde an matrix:@alex1979 auto-gelinkt, das
      // Memory-Loading für den falschen master_user_id hat geblockt).
      const projectIdHint = message.metadata?.projectId as string | undefined;
      let projectOwnerOverride: { id: string; userId: string } | undefined;
      if (projectIdHint && this.projectRepo) {
        try {
          const projAny = await (this.projectRepo as { getByIdAnyOwner?: (id: string) => Promise<{ id: string; userId: string } | null> }).getByIdAnyOwner?.(projectIdHint);
          if (projAny && projAny.userId !== masterUserId) {
            this.logger.info(
              { projectId: projectIdHint, fromUser: masterUserId, toUser: projAny.userId },
              'project-chat: masterUserId overridden to project owner',
            );
            masterUserId = projAny.userId;
            projectOwnerOverride = projAny;
          }
        } catch (err) {
          this.logger.debug({ err, projectId: projectIdHint }, 'project-chat: any-owner lookup failed');
        }
      }
      tracePhase('project_owner_resolve', { override: !!projectOwnerOverride });

      // v890 — Projekt-Chat-CLI-Wahl: der Chat-Picker bestimmt die CLI, nicht das LLM.
      // 'auto' (oder kein Choice) → Projekt-Strategie (preferred + Ausweichen bei Busy);
      // konkrete CLI → diese (über den Resolver validiert). Ergebnis als per-Turn-Override
      // in den Skill-Context — project_agent/code_agent nutzen ihn statt input.agent.
      // Setzt AUSSCHLIESSLICH die CLI; ob/welcher Run-Typ läuft, entscheidet weiter das LLM.
      if (projectIdHint && this.resolveProjectAgentFn) {
        const choiceRaw = message.metadata?.agentChoice as string | undefined;
        const choice = (choiceRaw ?? '').trim();
        const requested = (choice && choice !== 'auto') ? choice : undefined;
        try {
          const r = await this.resolveProjectAgentFn(projectIdHint, requested);
          if (r.agent) {
            baseContext.forcedCodeAgent = r.agent;
            if (r.note) baseContext.forcedCodeAgentNote = r.note;
          }
        } catch (err) {
          this.logger.debug({ err, projectId: projectIdHint, choice: choiceRaw }, 'v890 Projekt-Chat-CLI-Auflösung fehlgeschlagen — Default-Verhalten');
        }
      }

      // 2. Find or create conversation
      const conversation = await this.conversationManager.getOrCreateConversation(
        gespraech?.platform ?? message.platform, // v1330 — Owner: Hauptgespräch/Faden statt Kanal-Chat
        gespraech?.chatId ?? conversationChatId,
        user.id,
      );

      // 3. Load conversation summary & history
      const summary = (!message.metadata?.skipHistory && this.conversationSummarizer)
        ? await this.conversationSummarizer.getSummary(conversation.id)
        : undefined;
      const historyLimit = summary ? HISTORY_WITH_SUMMARY : this.maxHistoryMessages;
      const history = message.metadata?.skipHistory
        ? []
        : await this.conversationManager.getHistory(conversation.id, historyLimit);

      // 4. Save user message (v1334 — mit Herkunft: Kanal und Chat, für /verlauf und Spiegelung;
      // v1336 — synthetische Nachrichten (Fortsetzung nach Freigabe/Vorhaben, geplante Aufgaben) als „intern", damit die
      // Oberflächen sie als Hinweis zeigen und nicht als Worte des Owners — Owner-Befund 09.10. 19:16)
      const herkunft = `${message.metadata?.scheduled ? 'intern:' : ''}${message.platform}:${message.chatId}`;
      // v1467 — eingehende Bilder (Telegram & Co.) in den Dateispeicher und den Schlüssel im Verlauf vermerken: Folgefragen sehen sie wieder
      let gespeicherterText = message.text;
      const bilderGespraech = await import('./interaktion/bilder-im-gespraech.js');
      const eingehendeBilder = (message.attachments ?? []).filter(a => a.type === 'image' && a.data && a.data.length <= bilderGespraech.BILD_LESEN_MAX_BYTES); // v1470 — Verkleinern erst fürs Modell
      if (eingehendeBilder.length && this.fileStore && masterUserId) {
        const keys: string[] = [];
        for (const [i, a] of eingehendeBilder.slice(0, bilderGespraech.BILDER_MAX).entries()) {
          try {
            const endung = a.mimeType === 'image/png' ? 'png' : a.mimeType === 'image/webp' ? 'webp' : a.mimeType === 'image/gif' ? 'gif' : 'jpg';
            const name = a.fileName && bilderGespraech.istBild(a.fileName) ? a.fileName : `bild-${i + 1}.${endung}`;
            keys.push((await this.fileStore.save(masterUserId, name, a.data!)).key);
          } catch (err) { this.logger.debug({ err }, 'v1467 Bild nicht im Dateispeicher abgelegt'); }
        }
        gespeicherterText = `${message.text ?? ''}${bilderGespraech.bildVermerk(keys)}`;
      }
      await this.conversationManager.addMessage(conversation.id, 'user', gespeicherterText, undefined, herkunft);
      tracePhase('conversation', { convId: conversation.id, historyLen: history.length, hasSummary: !!summary, ...(gespraech ? { gespraech: gespraech.chatId, faden: gespraech.faden } : {}) });

      // 5. Kontext laden — v1210: PARALLEL statt nacheinander.
      //    Realfall 06.10. (Telegram 07:51): Memories 1,7 s → Regeln 1,9 s → Kalender 2,0 s →
      //    Wissensgraph 1 s, alles sequentiell = 5,7 s von 11 s Antwortzeit, bevor das Modell
      //    überhaupt arbeitete. Die Lader sind voneinander unabhängig; jeder bleibt in seinem
      //    eigenen try/catch, Ergebnisse und Reihenfolge im Prompt sind unverändert.
      let memories: { key: string; value: string; category: string; type?: string; score?: number; updatedAt?: string }[] | undefined;
      const { istInterneMemory } = await import('./active-learning/interne-memories.js'); // v1216
      const { istAbgeleiteterVorbehalt } = await import('./projekt/autopilot.js'); // v2047
      const syntheticInput = this.isSyntheticLabel(message.text);
      const hasAudioAttachment = message.attachments?.some(a => a.type === 'audio') ?? false;
      const skipMemories = syntheticInput && !hasAudioAttachment;
      const kontextUserIds = [masterUserId, ...(linkedPlatformUserIds ?? []).filter(id => id !== masterUserId)];
      const dauer: Record<string, number> = {};
      const gemessen = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
        const t0 = Date.now();
        try { return await fn(); } finally { dauer[name] = Date.now() - t0; }
      };

      // 5a. Memories (hybrid retrieval oder Fallback)
      const ladeMemories = async (): Promise<typeof memories> => {
        if (skipMemories || !message.text) return undefined;
        let mem: typeof memories;
        if (this.memoryRetriever) {
          try {
            mem = await this.memoryRetriever.retrieve(masterUserId, message.text, 15, linkedPlatformUserIds);
          } catch (err) { this.logger.debug({ err }, 'Hybrid memory retrieval failed'); }
        }
        if (!mem && this.memoryRepo) {
          try {
            if (this.embeddingService && this.llm.supportsEmbeddings()) {
              // Use semantic search: top-10 relevant + 5 newest across all linked IDs
              const seen = new Set<string>();
              mem = [];
              for (const uid of kontextUserIds) {
                for (const m of await this.embeddingService.semanticSearch(uid, message.text, 10)) {
                  if (!istInterneMemory(m.key) && !istAbgeleiteterVorbehalt(m) && !seen.has(m.key)) { seen.add(m.key); mem.push(m); }
                }
              }
              for (const uid of kontextUserIds) {
                for (const m of await this.memoryRepo.getRecentForPrompt(uid, 5)) {
                  if (!istInterneMemory(m.key) && !istAbgeleiteterVorbehalt(m) && !seen.has(m.key)) { seen.add(m.key); mem.push(m); }
                }
              }
            } else {
              const seen = new Set<string>();
              mem = [];
              for (const uid of kontextUserIds) {
                for (const m of await this.memoryRepo.getRecentForPrompt(uid, 20)) {
                  if (!istInterneMemory(m.key) && !istAbgeleiteterVorbehalt(m) && !seen.has(m.key)) { seen.add(m.key); mem.push(m); }
                }
              }
            }
          } catch (err) { this.logger.debug({ err }, 'Memory loading failed'); }

          // Apply temporal decay to fallback results (MemoryRetriever does this internally, fallback paths don't)
          if (mem && mem.length > 0) {
            const now = Date.now();
            mem = mem
              .map(m => {
                const decay = altersFaktor((m as any).updatedAt ?? (m as any).createdAt, now); // v1496 — wie im MemoryRetriever
                const conf = (m as any).confidence ?? 1;
                return { ...m, score: (m.score ?? 1) * conf * decay };
              })
              .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
          }
        }
        return mem;
      };

      // 5a2. pattern/connection/correction — immer dabei, unabhängig von der Relevanz
      const ladeMuster = async (): Promise<Array<{ key: string; value: string; category: string; type?: string; updatedAt?: string }>> => {
        const out: Array<{ key: string; value: string; category: string; type?: string; updatedAt?: string }> = [];
        if (!this.memoryRepo || skipMemories) return out;
        try {
          for (const uid of kontextUserIds) {
            for (const type of ['pattern', 'connection', 'correction'] as const) {
              for (const m of await this.memoryRepo.getByType(uid, type, 5)) if (!istInterneMemory(m.key) && !istAbgeleiteterVorbehalt(m)) out.push({ key: m.key, value: m.value, category: m.category, type: m.type, updatedAt: m.updatedAt });
            }
          }
        } catch { /* non-critical */ }
        return out;
      };

      // 5a3. Regeln: alle rule-Memories + Relevanz-Treffer des Retrievers (für den Boost)
      const ladeRegelnRoh = async (): Promise<{ key: string; value: string; confidence: number; score?: number }[]> => {
        const allRules: { key: string; value: string; confidence: number; score?: number }[] = [];
        if (!this.memoryRepo || skipMemories) return allRules;
        try {
          const seenRuleKeys = new Set<string>();
          for (const uid of kontextUserIds) {
            for (const m of await this.memoryRepo.getByType(uid, 'rule', 50)) {
              if (!seenRuleKeys.has(m.key)) { seenRuleKeys.add(m.key); allRules.push({ key: m.key, value: m.value, confidence: m.confidence }); }
            }
          }
        } catch { /* non-critical */ }
        return allRules;
      };
      const ladeRegelTreffer = async (): Promise<Set<string> | undefined> => {
        if (!this.memoryRepo || skipMemories || !this.memoryRetriever || !message.text) return undefined;
        try {
          const retrieved = await this.memoryRetriever.retrieve(masterUserId, message.text, 50, linkedPlatformUserIds);
          return new Set(retrieved.filter(m => m.type === 'rule').map(m => m.key));
        } catch { return undefined; }
      };

      // 5b. Profil
      const ladeProfil = async (): Promise<import('@alfred/llm').UserProfile | undefined> => {
        let userProfile: import('@alfred/llm').UserProfile | undefined;
        try {
          if ('getProfile' in this.users) {
            userProfile = await (this.users as { getProfile(id: string): Promise<import('@alfred/llm').UserProfile | undefined> }).getProfile(masterUserId);
            if (userProfile && !userProfile.displayName) {
              userProfile.displayName = user.displayName ?? user.username;
            }
            if (userProfile && alfredUser?.username) {
              userProfile.alfredUsername = alfredUser.username;
            }
          }
        } catch (err) { this.logger.debug({ err }, 'Profile loading failed'); }
        return userProfile;
      };

      // Kalender: alle Konten, je Konto 5 s Zeitlimit
      const ladeKalender = async (): Promise<Array<{ title: string; start: Date; end: Date; location?: string; allDay?: boolean }> | undefined> => {
        let upcomingEvents: Array<{ title: string; start: Date; end: Date; location?: string; allDay?: boolean }> | undefined;
        if (!this.skillRegistry || !this.skillSandbox) return undefined;
        try {
          const calSkill = this.skillRegistry.get('calendar');
          if (calSkill) {
            const now = new Date();
            const weekEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
            const allEvents: Array<{ title: string; start: Date; end: Date; location?: string; allDay?: boolean }> = [];

            // Get all calendar accounts
            const accountsResult = await this.skillSandbox.execute(calSkill, { action: 'list_accounts' }, baseContext);
            const accounts: string[] = [];
            if (accountsResult.success && accountsResult.data) {
              // data is { accounts: string[], default: string } — not a direct array
              const raw = (accountsResult.data as any).accounts ?? accountsResult.data;
              const list = Array.isArray(raw) ? raw : [];
              for (const a of list) {
                const name = typeof a === 'string' ? a : a?.name ?? a?.account;
                if (name) accounts.push(name);
              }
            }
            if (accounts.length === 0) accounts.push(''); // fallback: default account

            // v1210 — Konten parallel abfragen, je Konto 5 s Zeitlimit
            const CALENDAR_ACCOUNT_TIMEOUT = 5_000;
            await Promise.all(accounts.map(async (account) => {
              try {
                const fetchPromise = this.skillSandbox!.execute(calSkill, {
                  action: 'list_events',
                  start: now.toISOString(),
                  end: weekEnd.toISOString(),
                  ...(account ? { account } : {}),
                }, baseContext);
                const timeoutPromise = new Promise<never>((_, reject) =>
                  setTimeout(() => reject(new Error(`Calendar account "${account}" timed out after ${CALENDAR_ACCOUNT_TIMEOUT}ms`)), CALENDAR_ACCOUNT_TIMEOUT),
                );
                const result = await Promise.race([fetchPromise, timeoutPromise]);
                if (result.success && Array.isArray(result.data)) {
                  for (const e of result.data as any[]) {
                    allEvents.push({
                      title: e.title ?? e.subject ?? '',
                      start: new Date(e.start),
                      end: new Date(e.end),
                      location: e.location,
                      allDay: e.allDay,
                    });
                  }
                }
              } catch (accountErr) {
                this.logger.warn({ account, err: accountErr instanceof Error ? accountErr.message : String(accountErr) }, 'Calendar account skipped (timeout or error)');
              }
            }));

            this.logger.info({ totalEvents: allEvents.length, accounts: accounts.join(',') }, 'Calendar events loaded for system prompt');
            if (allEvents.length > 0) {
              // Sort by start time, deduplicate by title+start
              allEvents.sort((a, b) => a.start.getTime() - b.start.getTime());
              const seen = new Set<string>();
              upcomingEvents = allEvents.filter(e => {
                const key = `${e.title}:${e.start.toISOString().slice(0, 16)}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
              });
            }
          }
        } catch (calErr) { this.logger.warn({ err: calErr instanceof Error ? calErr.message : String(calErr) }, 'Calendar loading for system prompt failed'); }
        return upcomingEvents;
      };

      // Wissensgraph: Tier 1 (Personen, Orte, Geräte), dann Tier 2 abhängig von Tier 1
      const ladeKg = async (): Promise<{ personalContext?: string; queryContext?: string }> => {
        let personalContext: string | undefined;
        let queryContext: string | undefined;
        if (!this.kgService) return {};
        try {
          personalContext = await this.kgService.buildPersonalContext(masterUserId) || undefined;
          if (personalContext) this.logger.info({ chars: personalContext.length }, 'KG Tier 1: personalContext loaded');
        } catch { /* skip, not critical */ }
        try {
          queryContext = await this.kgService.queryRelevantContext(masterUserId, message.text, personalContext) || undefined;
          if (queryContext) this.logger.info({ chars: queryContext.length, preview: queryContext.slice(0, 120) }, 'KG Tier 2: queryContext loaded');
        } catch { /* skip, not critical */ }
        return { personalContext, queryContext };
      };

      // v605 M7 — laufende project-agent Sessions (interject-Ziele)
      const ladeSessions = async () => {
        if (!this.projectAgentSessionRepo) return undefined;
        try {
          const running = await this.projectAgentSessionRepo.listRunning();
          return running.map(s => ({ taskId: s.taskId, goal: s.goal, currentPhase: s.currentPhase, cwd: s.cwd, lastProgressAt: s.lastProgressAt }));
        } catch { return undefined; }
      };
      // v607 D7 — bekannte (skill, host)-Fehlerkombinationen
      const ladeHostFehler = async () => {
        if (!this.skillHealthRepo) return undefined;
        try { return await this.skillHealthRepo.listRecentHostFailures(10); } catch { return undefined; }
      };
      // v929 — aktive Interessen-Themen
      let interestDossier: { thema: string; stand?: string; text: string } | undefined; // v1377 — I2
      const ladeInteressen = async () => {
        if (!this.interestsRepo) return undefined;
        try {
          const topics = await this.interestsRepo.listTopics(masterUserId, 'active');
          // v1377 — I2: passt die Frage zu einem Thema, kommt ein Auszug seines Dossiers in den Kontext (nur lesen)
          try {
            const thema = dossierThemaFuer(message.text ?? '', topics);
            const dig = thema ? await this.interestsRepo.getDigest(thema.id) : null;
            if (thema && dig?.summary) {
              interestDossier = { thema: thema.name, stand: new Date(dig.updatedAt).toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit' }), text: dossierAuszug(dig.summary) };
              this.logger.info({ thema: thema.name }, 'v1377 Dossier-Auszug im Gespräch');
            }
          } catch { /* ohne Dossier weiter */ }
          return topics.length > 0 ? topics.map(t => t.name) : undefined;
        } catch { return undefined; }
      };

      const [memRoh, muster, regelnRoh, regelTreffer, userProfile, upcomingEvents, kg, runningProjectAgentSessions, recentHostFailures, interestTopics] = await Promise.all([
        gemessen('memories', ladeMemories),
        gemessen('muster', ladeMuster),
        gemessen('regeln', ladeRegelnRoh),
        gemessen('regelTreffer', ladeRegelTreffer),
        gemessen('profil', ladeProfil),
        gemessen('kalender', ladeKalender),
        gemessen('kg', ladeKg),
        gemessen('sessions', ladeSessions),
        gemessen('hostFehler', ladeHostFehler),
        gemessen('interessen', ladeInteressen),
      ]);
      const { personalContext, queryContext } = kg;
      memories = memRoh;
      tracePhase('kontext_parallel', { ...dauer, embeddingCache: this.embeddingService?.abfrageCacheStatistik?.() });

      // 5a. Memory-Budget (Relevanz + Token-Deckel) — unverändert
      if (memories && memories.length > 0) {
        memories = this.applyMemoryBudget(memories);
      }
      tracePhase('memories_load', { count: memories?.length ?? 0, skipped: skipMemories });

      // 5a2. pattern/connection/correction anhängen, falls nicht schon enthalten
      if (muster.length > 0) {
        const existingKeys = new Set((memories ?? []).map(m => m.key));
        for (const m of muster) {
          if (!existingKeys.has(m.key)) { existingKeys.add(m.key); (memories ??= []).push(m); }
        }
      }

      // 5a3. Regeln: Retriever-Treffer bekommen den Boost, sonst nach Konfidenz
      let rules: string[] | undefined;
      if (regelnRoh.length > 0) {
        if (regelTreffer) {
          for (const r of regelnRoh) r.score = regelTreffer.has(r.key) ? r.confidence + 0.5 : r.confidence;
          regelnRoh.sort((a, b) => (b.score ?? b.confidence) - (a.score ?? a.confidence));
        } else {
          regelnRoh.sort((a, b) => b.confidence - a.confidence);
        }
        rules = regelnRoh.slice(0, 10).map(r => r.value);
      }
      tracePhase('rules_load', { count: rules?.length ?? 0 });
      tracePhase('profile_load', { hasProfile: !!userProfile });

      // 5c. Timezone already resolved by buildSkillContext
      const resolvedTimezone = baseContext.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

      // 6. Build tools and LLM request with token-aware context trimming
      //    Filter skills by category keywords in the user message to avoid
      //    sending all 30+ tool schemas in every request.
      const allSkillMetas = this.skillRegistry
        ? this.skillRegistry.getAll().map(s => s.metadata)
        : undefined;
      let skillMetas = allSkillMetas;
      const vorgangKurz = /^v-([0-9a-f]{8})$/.exec(gespraech?.faden ?? '')?.[1]; // v2039 — nur Owner-Gespräche haben einen Faden
      const vorgangFaden = vorgangKurz ? await this.vorgangKontext?.(vorgangKurz).catch((err: Error) => { this.logger.warn({ err: err.message, vorgang: vorgangKurz }, 'v2039 Vorgangskontext nicht geladen'); return undefined; }) : undefined;
      let werkzeugwahl: WerkzeugwahlGrund | 'alle' | 'erlaubt' | 'projekt' | 'projektfaden' | 'vorgangsfaden' = 'alle'; // v1300 — Messgröße im llm_request_prep
      // v683 — Project-Chat (metadata.projectId gesetzt — NUR vom WebUI ProjectChat-
      // Komponente via HTTP-Adapter, NICHT von Telegram/Matrix/Discord/normalem Web-Chat)
      // bekommt eine kuratierte Whitelist statt der Keyword-basierten selectCategories-
      // Heuristik. Sonst filtert die Heuristik project_agent/code_agent/shell bei
      // Bug-Report-artigem Wortlaut weg und Alfred behauptet „kein Tool zur Verfügung".
      // Wichtig: 18 Skills statt aller 76 — spart ~12k input-tokens pro Message und
      // hält den LLM fokussiert auf Project-Arbeit.
      const isProjectChat = !!message.metadata?.projectId;
      const PROJECT_CHAT_WHITELIST = new Set([
        'project_agent', 'code_agent', 'shell', 'deploy', 'file',
        'git', 'brainstorming', 'memory', 'note', 'todo', 'reminder',
        'document', 'project', 'knowledge', 'watch',
        // Infra-Kontext kommt im Deploy oft mit
        'homeassistant', 'monitor', 'cmdb',
      ]);
      if (allSkillMetas && message.text) {
        if (hasAudioAttachment) {
          // Voice messages: skip skill filter — text is not yet transcribed
          skillMetas = allSkillMetas;
        } else if (Array.isArray(message.metadata?.allowedSkills) && message.metadata.allowedSkills.length > 0) {
          // v1211 — deterministische Werkzeugliste des Aufrufers (Mail-Ereignisquelle): kein Raten per Keyword
          const erlaubt = new Set(message.metadata.allowedSkills);
          skillMetas = allSkillMetas.filter(s => erlaubt.has(s.name));
          werkzeugwahl = 'erlaubt';
        } else if (isProjectChat) {
          // Project-Chat: Whitelist statt Keyword-Filter
          skillMetas = allSkillMetas.filter(s => PROJECT_CHAT_WHITELIST.has(s.name));
          werkzeugwahl = 'projekt';
        } else {
          // Default (alle anderen Chats: Telegram, Matrix, Web, Signal, …)
          // v1300 — Gerät genannt → nur Geräte-Werkzeuge; sonst Kategorien aus der Nachricht, Verlauf nur als Rückfall
          const recentUserTexts = history.filter(m => m.role === 'user').slice(-3).map(m => m.content);
          const benutzt = zuletztBenutzteWerkzeuge(history, new Date()); // v1472 — zuletzt aufgerufene Werkzeuge bleiben verfügbar
          const wahl = werkzeugeFuerNachricht(message.text, recentUserTexts, allSkillMetas, benutzt);
          if (benutzt.length) tracePhase('werkzeuge_benutzt', { benutzt });
          skillMetas = wahl.metas;
          werkzeugwahl = wahl.grund;
          // v1421 — Projektfaden (owner:faden:projekt-<id8>): die Stichwort-Auswahl kennt das Projekt nicht und ließ
          // project_agent weg (Realfall 13.10.: „App neu starten“ → „kein Zugriff auf das Projekt“). Deterministisch
          // dazu: Projekt-Werkzeuge und der Skill des Geräts, auf dem das Projekt liegt.
          // v1499 D1 — auch ein dem Projekt zugeordneter Faden (conversations.project_id) bekommt die Projekt-Werkzeuge
          const fadenProjekt = /^projekt-([0-9a-f]{8})$/.exec(gespraech?.faden ?? '')?.[1] ?? (gespraech ? conversation.projectId : undefined);
          if (fadenProjekt && this.projectRepo) {
            const proj = await this.projectRepo.getById(masterUserId, fadenProjekt).catch(() => undefined) as { geraet?: string } | undefined;
            if (proj) {
              const dazu = new Set(['project_agent', 'project']);
              if (proj.geraet) dazu.add(geraetSkillName(proj.geraet));
              const schon = new Set(skillMetas.map(s => s.name));
              skillMetas = [...skillMetas, ...allSkillMetas.filter(s => dazu.has(s.name) && !schon.has(s.name))];
              werkzeugwahl = 'projektfaden';
            }
          }
          // v2039 — im Vorgangsfaden sagt „warum?“ allein nichts über das Werkzeug: die zum Vorgang passenden kommen immer dazu
          if (vorgangFaden) {
            const schon = new Set(skillMetas.map(s => s.name));
            skillMetas = [...skillMetas, ...allSkillMetas.filter(s => vorgangFaden.werkzeuge.includes(s.name) && !schon.has(s.name))];
            werkzeugwahl = 'vorgangsfaden';
          }
        }
      }

      let rollenErlaubt: Set<string> | undefined; // v1724 K1b
      // 6b. Role-based skill filtering (multi-user)
      // v685 — Owner-Fallback: wenn kein expliziter alfred_users-Eintrag existiert
      // und die Message vom Owner kommt (masterUserId == ownerMasterUserId), erbt
      // der User die admin-Role. Vorher: fallback auf 'guest' → Owner verlor seine
      // eigenen Project-Agent-/Shell-Tools im WebUI (während Telegram-Owner ok war,
      // weil Telegram-User explizit als admin in alfred_users registriert ist).
      if (skillMetas && this.roleSkillAccess) {
        let role: string | undefined = alfredUser?.role;
        if (!role && this.alfredUserRepo) {
          // Fallback-Cascade: Owner → admin, sonst guest
          if (this.ownerMasterUserId && masterUserId === this.ownerMasterUserId) {
            role = 'admin';
            this.logger.debug({ masterUserId }, 'role-fallback: owner-master detected, granting admin');
          } else {
            role = 'guest';
          }
        }
        if (role) {
          baseContext.werkzeugRolle = role; // Hilfe zeigt dieselbe Rolle wie dieser Filter (help.ts hilfeRolle)
          const allowed = this.roleSkillAccess[role];
          if (allowed && allowed !== '*') {
            const allowedSet = new Set(allowed);
            skillMetas = skillMetas.filter(s => allowedSet.has(s.name));
            rollenErlaubt = allowedSet;
          }
        }
      }

      // v1724 K1b (Spec 2026-10-27-kosten-infra-planung, Messung 01.11.: erste Runde im Infra-Faden nur 10 % aus dem Cache, weil der
      // Skill-Filter je Nachricht eine andere Werkzeugliste lieferte — Werkzeuge stehen vorne im Prompt): Die Liste eines Gesprächs wird
      // nur noch ERWEITERT, nie umsortiert oder gekürzt. Erlaubt bleibt nur, was für diese Nachricht zulässig ist (Rolle, Projekt-Chat);
      // eine vom Aufrufer festgelegte Liste (allowedSkills) und Sprachnachrichten bleiben unberührt.
      if (skillMetas && allSkillMetas && werkzeugwahl !== 'erlaubt' && !hasAudioAttachment) {
        const zulaessig = allSkillMetas.filter(s => (!rollenErlaubt || rollenErlaubt.has(s.name)) && (!isProjectChat || PROJECT_CHAT_WHITELIST.has(s.name)));
        const vorher = skillMetas.length;
        skillMetas = await this.stabileWerkzeugliste(message.chatId, masterUserId, skillMetas, zulaessig);
        if (skillMetas.length !== vorher) tracePhase('werkzeuge_stabil', { gewaehlt: vorher, gesamt: skillMetas.length });
      }

      const tools = skillMetas
        ? this.promptBuilder.buildTools(skillMetas)
        : undefined;
      tracePhase('skill_filter', { count: skillMetas?.length ?? 0 });

      let system = this.promptBuilder.buildSystemPrompt({
        memories,
        skills: skillMetas,
        userProfile,
        todayEvents: upcomingEvents,
        conversationSummary: summary?.summary,
        rules,
        personalContext,
        queryContext,
        personality: this.personality,
        runningProjectAgentSessions,
        recentHostFailures,
        interestTopics,
        interestDossier, // v1377
        weltmodell: (() => {
          let welt: string | undefined;
          try { welt = this.weltmodellQuelle?.(); } catch { welt = undefined; }
          // v1245 — Gesprächskanal: Terminal-Sitzung auf einem Gerät des Owners (deterministisch, ohne Werkzeug)
          const sitzungGeraet = message.metadata?.sitzungGeraet;
          if (sitzungGeraet) {
            const kanal = `Gesprächskanal: Terminal-Sitzung (alfred sitzung) auf dem Gerät „${sitzungGeraet}" des Owners — er sitzt gerade an diesem Gerät und schreibt von dort.`;
            welt = welt ? `${welt}\n\n${kanal}` : `## Weltmodell (automatisch erhoben)\n\n${kanal}`;
          }
          return welt;
        })(), // v1206, v1245
      });

      tracePhase('system_prompt_built', { chars: system.length });

      // v722 — Self-Learning Pre-Hook: matchende LearnedRecipes in den System-Prompt
      // injizieren, damit der LLM einen direkten "so geht es"-Hint vor sich hat statt
      // mit "kann ich nicht" zu antworten. Best-effort — Fehler darf nicht den Chat brechen.
      if (this.learnedRecipeRepo && message.text) {
        try {
          const matched = await this.learnedRecipeRepo.findMatching(masterUserId, message.text, 3);
          if (matched.length > 0) {
            const lines: string[] = ['', '## Bekannte Rezepte (Self-Learning)'];
            lines.push('Du hast diese Aufgaben in der Vergangenheit bereits erfolgreich gelöst.');
            lines.push('Wenn die User-Anfrage dazu passt: führe die action_sequence direkt aus statt zu sagen "kann ich nicht".');
            for (const r of matched) {
              const conf = (r.confidence * 100).toFixed(0);
              lines.push(`\n### "${r.triggerPhrase.slice(0, 80)}" (confidence=${conf}%, success=${r.successCount}/${r.successCount + r.failCount})`);
              if (r.contextHint) lines.push(`- Kontext: ${r.contextHint}`);
              lines.push(`- action_sequence: \`\`\`json`);
              lines.push(JSON.stringify(r.actionSequence, null, 2));
              lines.push(`\`\`\``);
              lines.push(`- recipe_id: \`${r.id}\``);
            }
            system += '\n' + lines.join('\n');
            this.logger.debug({ userId: masterUserId, matched: matched.length, recipeIds: matched.map(r => r.id) }, 'v722 learned recipes injected into prompt');
          }
        } catch (err) {
          this.logger.debug({ err }, 'v722 recipe pre-hook failed (continuing)');
        }
      }

      // v658 — Projekt-Chat: bei projectId in metadata den Projekt-Kontext laden
      // und in den System-Prompt injizieren. So weiß der LLM cwd, repo, aktive Sessions,
      // offene Items, letzte Decisions etc. ohne dass der User sie tippen muss.
      // v1419 G3 — im Projektfaden (Owner-Faden projekt-<id8>) gilt der Projekt-Kontext wie im Web-Projekt-Chat
      // v1499 D1 — Owner-Entscheidung 19.10.: Fäden unter einem Projekt bekommen dessen Kontext wie der Projektfaden
      const projectIdForChat = message.metadata?.projectId ?? /^projekt-([0-9a-f]{8})$/.exec(gespraech?.faden ?? '')?.[1] ?? (gespraech ? conversation.projectId : undefined);
      if (projectIdForChat && this.projectRepo) {
        try {
          // v667 — masterUserId ist hier bereits auf project-owner überschrieben (Fix C oben)
          const proj = await this.projectRepo.getById(masterUserId, projectIdForChat);
          if (proj) {
            const [sessionsRecent, openItems, decisionsRecent] = await Promise.all([
              this.projectRepo.listSessions(proj.id, 5).catch(() => []),
              this.projectRepo.listOpenItemsForProject(proj.id, ['open', 'in_progress']).catch(() => []),
              this.projectRepo.listDecisions(proj.id, 5).catch(() => []),
            ]);
            const lines: string[] = [];
            lines.push(`## Aktiver Projekt-Kontext: **${proj.name}**`);
            if (proj.cwd) lines.push(`- cwd: \`${proj.cwd}\``);
            if (proj.repoUrl) lines.push(`- Repo: ${proj.repoUrl}`);
            if (proj.status) lines.push(`- Status: ${proj.status}`);
            if (proj.description) lines.push(`- Beschreibung: ${proj.description.slice(0, 200)}`);
            if (openItems.length > 0) {
              lines.push(`\n### Offene Punkte (${openItems.length})`);
              for (const it of openItems.slice(0, 10)) {
                const icon = it.priority === 'high' ? '🔴' : it.priority === 'low' ? '⚪' : '🟡';
                lines.push(`- ${icon} [${it.id.slice(0, 8)}] ${it.title.slice(0, 100)}${it.status === 'in_progress' ? ' (in Arbeit)' : ''}`);
              }
              if (openItems.length > 10) lines.push(`- … +${openItems.length - 10} weitere`);
            }
            if (sessionsRecent.length > 0) {
              lines.push(`\n### Letzte Sessions`);
              for (const s of sessionsRecent.slice(0, 5)) {
                const end = s.endedAt ? new Date(s.endedAt).toLocaleDateString('de-DE') : 'läuft';
                lines.push(`- ${s.sessionType} (${end})`);
              }
            }
            if (decisionsRecent.length > 0) {
              lines.push(`\n### Letzte Entscheidungen`);
              for (const d of decisionsRecent.slice(0, 5)) {
                lines.push(`- **${d.title}**: ${d.choice.slice(0, 120)}`);
              }
            }
            lines.push(`\n### Anweisungen für diesen Projekt-Chat`);
            lines.push(`- Du arbeitest gerade an diesem Projekt — nutze cwd, repo und Kontext automatisch.`);
            // v863 — Ziel-Bindung: verhindert stilles Projekt-Hopping (Vorfall 11.06.:
            // Auftrag im alfred-ai-Chat → Guard blockte → LLM suchte per Shell alle
            // Projekte ab und arbeitete eigenmächtig auf alpbyte-games weiter).
            lines.push(`- **ZIEL-BINDUNG**: Arbeite NUR am Projekt dieses Chats. Wenn ein Tool-Aufruf geblockt wird oder das Ziel unklar ist: folge dem Hinweis in der Fehlermeldung ODER frage den User. Wechsle NIEMALS eigenmächtig auf ein anderes Projekt/Verzeichnis — auch nicht, wenn eine Suche dort etwas Passendes findet.`);
            lines.push(`- **ALLE Tools** sind verfügbar: project_agent, code_agent, shell, deploy, file, git, brainstorming. Behaupte NIEMALS „kein Tool zur Verfügung" — wenn du eine Aufgabe nicht direkt erledigen kannst, ruf das passende Tool auf.`);
            lines.push(`- "baue X ein" / "fix Y" / "implementiere Z" → project_agent.start mit dem Projekt-cwd. Direkter Code-Eingriff geht via code_agent + shell.`);
            lines.push(`- UI-/Code-Bugs werden ebenfalls über project_agent oder code_agent gefixt — kein Tool fehlt.`);
            lines.push(`- "deploy auf …" → deploy-Skill mit projekt-cwd vorbelegt.`);
            // v1119 — Realfall 15.07.: Push lief authentifiziert (Token aus der
            // Projekt-ENV), die anschließende ls-remote-Verifikation aber nackt
            // → verwirrende „Verifikation scheiterte"-Meldung an den User.
            lines.push(`- git-REMOTE-Operationen (push/fetch/ls-remote): Der Server verlangt Auth, es ist KEIN Credential-Helper konfiguriert (bewusst — kein Token auf Platte). Nutze für JEDEN Remote-Zugriff dieselbe authentifizierte URL (Token aus der Projekt-ENV), auch für Verifikationen. Nach erfolgreichem Push genügen die lokalen origin/*-Refs als Beleg — keine nackten ls-remote-Aufrufe, die nur scheitern.`);
            lines.push(`- "füge … zur Liste" → project.add_open_item.`);
            lines.push(`- Brainstorming-Anfragen ("lass uns über X nachdenken") → brainstorming.start.`);
            lines.push(`- Bei Brainstorming-Erkenntnissen: schlage vor sie als Open-Items zu übernehmen.`);
            // v1399 — Geräte-Projekt: der Ordner liegt auf einem Satelliten, nicht auf dem Server — eigene Anweisungen statt der Server-Werkzeuge
            const geraetP = proj as { geraetId?: string; geraet?: string; pruefBefehle?: string[] };
            if (geraetP.geraetId) {
              const ab = lines.findIndex(l => l.includes('### Anweisungen für diesen Projekt-Chat'));
              if (ab >= 0) lines.splice(ab);
              lines.push(`- Gerät: ${geraetP.geraet ?? 'Satellit'} (Verzeichnis liegt AUF DEM GERÄT, nicht auf dem Server)`);
              if (geraetP.pruefBefehle?.length) lines.push(`- Abnahme je Etappe: ${geraetP.pruefBefehle.join(' ; ')}`);
              // v1432 — eigene Daten zuerst (Realfall 13.10.: Alfred riet, statt Etappenberichte und frühere Antworten zu nutzen)
              const wissen = (() => { try { return this.geraeteProjektWissen?.(proj.id); } catch { return undefined; } })();
              if (wissen) lines.push(`\n### Was Alfred zu diesem Projekt schon weiß (eigene Daten)\n${wissen}`);
              lines.push(`\n### Anweisungen für diesen Projekt-Chat (Projekt auf einem Gerät)`);
              lines.push(`- **ZIEL-BINDUNG**: Arbeite NUR an diesem Projekt.`);
              lines.push(`- Bauen/Erweitern/Fixen ("baue X ein", "fix Y") → project_agent action=projekt_weiter projekt="${proj.name}" goal=<NUR der Wunsch des Owners>. Gerät, Verzeichnis, Prüfbefehle und Bestand kennt Alfred — nicht nachfragen.`);
              // v2047 — Realfall eRolla 26.12.: erfundene Freigabeschritte und eine Rückfrage als Projektziel
              lines.push(`- Freigaben: Der Owner bestätigt einen Lauf genau einmal mit der Startkarte. Push, Signieren, Upload zu TestFlight und die Abfrage bei Apple sind damit erledigt. NIE Sätze wie „vor dem Upload gesondert freigeben lassen“ in goal schreiben und dem Owner nie sagen, das brauche noch eine eigene Freigabe, außer er verlangt es selbst.`);
              lines.push(`- Eine Rückfrage des Owners („warum …?“, „nicht fortgesetzt?“) ist KEIN Auftrag: aus dem Abschnitt oben oder mit projekt_akte beantworten. Einen angehaltenen Lauf mit project_agent action=resume task_id=<sat-…> fortsetzen, keinen neuen starten.`);
              lines.push(`- Was dort über Builds in TestFlight steht, hat Alfred selbst bei Apple abgefragt. Es gilt und wird nicht als „unbestätigt“ bezeichnet.`);
              lines.push(`- Stand, Läufe, Etappen, Commits → project_agent action=projekt_akte projekt="${proj.name}".`);
              lines.push(`- Fragen zum Code, Stand oder Inhalt ("wie funktioniert …", "woher kommen …"): ZUERST im Abschnitt „Was Alfred zu diesem Projekt schon weiß“ nachsehen. Steht die Antwort dort, direkt antworten und sagen, worauf sie beruht (Etappenbericht, Commit oder frühere Antwort von Claude Code mit Datum). Sonst project_agent action=projekt_frage projekt="${proj.name}" frage=<Frage>: Claude Code liest nur, Alfred wartet auf die Antwort (bis ≈2 min) und bekommt sie als Ergebnis — erst DANN antworten, auf Basis dieser Antwort. Vor dem Ergebnis NIE eine eigene Vermutung als Antwort schreiben.`);
              lines.push(`- Projektregeln ("immer Changelog führen", "Commits auf Deutsch", "README pflegen") → project_agent action=projekt_konventionen projekt="${proj.name}" mit changelog/readme/conventional_commits=true|false oder regel=<Text>; ohne Parameter anzeigen. Ebenso dauerhafte Vorgaben des Owners zu Vorbild, Stil oder Grenzen („Vorbild ist immer …“, „nie …“): je Vorgabe eine regel, möglichst in seinen Worten. Sie gelten dann für jeden Lauf.`);
              lines.push(`- Kurze Wünsche („mach die Grafik besser“) direkt starten, nicht ausfragen: Alfred leitet daraus Kriterien ab und zeigt sie auf der Startkarte. In goal nichts dazuerfinden.`); // v2048
              lines.push(`- Hat der Owner Dateien angehängt (Upload-Zeile „Schlüssel: …“): bei projekt_frage und projekt_weiter anhaenge=[Schlüssel] mitgeben — Alfred legt sie für Claude Code ins Projekt. Nie behaupten, Claude Code könne Anhänge nicht sehen.`);
              lines.push(`- Starten, Neustarten, Status oder einzelne Befehle im Projektordner ("starte die App", "läuft der Server?") → Geräte-Skill ${geraetP.geraet ? geraetSkillName(geraetP.geraet) : 'geraet_<name>'} (action=shell, cwd=${proj.cwd ?? 'Projektordner'}; Dauerprozesse mit nohup … & im Hintergrund starten, Ausgabe in eine Logdatei; der Owner bestätigt). Code ändern → projekt_weiter.`);
              // v1443 B15 — Deploy je Stufe und Umgebungen
              lines.push(`- Deploy (je Stufe dev/test/prod ein eigenes Ziel, alles mit Bestätigung des Owners): Ziel → project_agent action=projekt_deploy_ziel projekt="${proj.name}" stufe=<dev|test|prod> host=… (ohne host: anzeigen); Deploy → action=projekt_deploy stufe=…; in die nächste Stufe → action=projekt_hochstufen von=dev; zurück → action=projekt_rollback stufe=…. Die Projektumgebung der Stufe geht als .env mit.`);
              lines.push(`- Umgebungen (ENV-Werte je Stufe) → Skill environments mit project="${proj.name}" (set/list/delete/copy_stage; scan_repo erkennt die Schlüssel am Gerät). Werte nie in den Chat schreiben, nie aufs Entwicklungsgerät.`);
              lines.push(`- Remote (GitLab) für ein Projekt ohne Remote → project_agent action=projekt_remote projekt="${proj.name}" repo=<https://…> oder anlegen=true (neues privates Repo); entfernen=true. Mit Bestätigung, danach erster Push.`); // v1444
              lines.push(`- NIE project_agent.start ohne geraet, NIE code_agent, shell, den deploy-Skill direkt oder git auf dem Server mit diesem Verzeichnis — es existiert dort nicht.`);
              lines.push(`- "füge … zur Liste" → project.add_open_item.`);
            }
            system += `\n\n${lines.join('\n')}`;
          }
        } catch (err) {
          this.logger.debug({ err, projectId: projectIdForChat }, 'project-chat: context injection failed (non-critical)');
        }
      }
      if (vorgangFaden) system += `\n\n${vorgangFaden.text}`; // v2039
      tracePhase('project_chat_context', { hadProject: !!projectIdForChat });

      // v687 — Project-Chat: Context-Refs auflösen (Open-Items, Notes, Attachments).
      // User hat im WebUI explizit Refs angefügt — die zugehörigen Inhalte werden hier
      // als strukturierter Markdown-Block in die User-Message eingefügt, damit der LLM
      // den Kontext sieht ohne dass der User ihn kopieren/tippen muss.
      const contextRefs = message.metadata?.contextRefs as Array<{ kind: string; refId: string; label?: string }> | undefined;
      const textVorRefs = message.text ?? ''; // v1467 — Bild-Schlüssel nur aus dem Text des Owners, nicht aus dem Ref-Block
      if (Array.isArray(contextRefs) && contextRefs.length > 0 && message.text != null) {
        try {
          const refBlocks: string[] = [];
          for (const ref of contextRefs.slice(0, 20)) {
            try {
              if (ref.kind === 'open_item' && this.projectRepo) {
                const item = await (this.projectRepo as { getOpenItemById?: (id: string) => Promise<{ id: string; title: string; description?: string; status: string; priority: string } | null> }).getOpenItemById?.(ref.refId);
                if (item) {
                  refBlocks.push(`### 📌 Open-Item: ${item.title}\n- Status: \`${item.status}\` · Priority: \`${item.priority}\`\n${item.description ? '\n' + item.description.slice(0, 1500) : ''}`);
                }
              } else if (ref.kind === 'note' && (this as { noteRepo?: { getById: (id: string) => Promise<{ id: string; title: string; content: string } | undefined> } }).noteRepo) {
                const note = await ((this as unknown as { noteRepo: { getById: (id: string) => Promise<{ id: string; title: string; content: string } | undefined> } }).noteRepo).getById(ref.refId);
                if (note) {
                  refBlocks.push(`### 🔖 Notiz: ${note.title}\n${note.content.slice(0, 2000)}`);
                }
              } else if (ref.kind === 'document') {
                refBlocks.push(`### 📄 Document: ${ref.label ?? ref.refId}\n- document-id: \`${ref.refId}\` (RAG-indexiert, frage explizit nach Inhalten falls relevant)`);
              } else if (ref.kind === 'file' || ref.kind === 'upload') {
                // v877 — Bild-Refs als ECHTES Bild anhängen (Vision) statt nur als
                // file-key-Text. Vorher konnte das Chat-LLM hochgeladene Screenshots
                // prinzipiell nicht sehen ("kann den Screenshot nicht ansehen").
                // Deterministische Schichten: nur Bild-Endungen, 5-MB-Kappe, max 3
                // Bilder pro Nachricht; alles andere bleibt exakt der Text-Hinweis.
                const imgMatch = (ref.label ?? ref.refId).match(/\.(png|jpe?g|gif|webp)$/i);
                const imagesSoFar = (message.attachments ?? []).filter(a => a.type === 'image').length;
                let attachedAsImage = false;
                if (imgMatch && this.fileStore && imagesSoFar < 3) {
                  try {
                    const buf = await this.fileStore.read(ref.refId, baseContext.masterUserId);
                    if (buf.length > 0 && buf.length <= 25 * 1024 * 1024) { // v1470 — verkleinert wird in buildUserContent
                      const ext = imgMatch[1].toLowerCase();
                      const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
                      message.attachments = [...(message.attachments ?? []), {
                        type: 'image',
                        mimeType: mime,
                        fileName: ref.label ?? ref.refId,
                        size: buf.length,
                        data: buf,
                      }];
                      refBlocks.push(`### 🖼 Bild: ${ref.label ?? ref.refId}\n(als Bild angehängt — du kannst es direkt sehen; FileStore-Key für Weitergabe an Agents: \`${ref.refId}\`)`);
                      attachedAsImage = true;
                      this.logger.info({ key: ref.refId, size: buf.length }, 'v877 upload-ref als Vision-Bild angehängt');
                    }
                  } catch (imgErr) {
                    this.logger.debug({ imgErr, key: ref.refId }, 'v877 image-ref read failed — Fallback Text-Hinweis');
                  }
                }
                if (!attachedAsImage) {
                  refBlocks.push(`### 📎 Datei: ${ref.label ?? ref.refId}\n- file-key: \`${ref.refId}\` (im FileStore, frage falls Inhalt benötigt)`);
                }
              } else if (ref.kind === 'url') {
                refBlocks.push(`### 🔗 URL: ${ref.label ?? ref.refId}\n${ref.refId}`);
              }
            } catch (refErr) {
              this.logger.debug({ refErr, ref }, 'context-ref resolution failed');
            }
          }
          if (refBlocks.length > 0) {
            const contextBlock = `\n\n## Mitgegebener Kontext (${refBlocks.length} Ref${refBlocks.length === 1 ? '' : 's'})\n\n${refBlocks.join('\n\n')}`;
            // user message text is later used as-is — wir hängen den Block an.
            message.text = (message.text ?? '') + contextBlock;
          }
        } catch (err) {
          this.logger.debug({ err }, 'context-refs resolution failed');
        }
      }
      tracePhase('context_refs_resolved', { count: contextRefs?.length ?? 0 });

      // v1467 — Bilder aus Dateispeicher-Schlüsseln im Text (Upload-Zeile der App) und für Folgefragen aus den letzten Nachrichten
      // als echte Bilder anhängen (Realfall 15.10.: vier Screenshots „angekommen“, aber nie angesehen; dann read_store → „Binary file“).
      if (this.fileStore && masterUserId && message.text != null) {
        try {
          const schon = new Set((contextRefs ?? []).map(r => r.refId));
          const vorhanden = (message.attachments ?? []).filter(a => a.type === 'image' && a.data).length;
          let keys = bilderGespraech.bildSchluessel(textVorRefs, masterUserId).filter(k => !schon.has(k));
          let nachfass = false;
          if (!keys.length && vorhanden === 0 && !message.metadata?.scheduled) {
            keys = bilderGespraech.nachfassSchluessel({ text: textVorRefs, owner: masterUserId, verlauf: history, jetzt: new Date() });
            nachfass = keys.length > 0;
          }
          const angehaengt: string[] = [];
          const zuGross: string[] = [];
          for (const k of keys.slice(0, Math.max(0, bilderGespraech.BILDER_MAX - vorhanden))) {
            try {
              const buf = await this.fileStore.read(k, masterUserId);
              if (buf.length === 0) continue;
              if (buf.length > bilderGespraech.BILD_LESEN_MAX_BYTES) { zuGross.push(k); continue; } // v1470 — darunter verkleinert buildUserContent
              message.attachments = [...(message.attachments ?? []), { type: 'image', mimeType: bilderGespraech.bildMime(k), fileName: k.split('/').pop(), size: buf.length, data: buf }];
              angehaengt.push(k);
            } catch (err) { this.logger.debug({ err, key: k }, 'v1467 Bild nicht lesbar'); }
          }
          const hinweise: string[] = [];
          if (angehaengt.length) hinweise.push(`[${angehaengt.length === 1 ? 'Ein Bild' : `${angehaengt.length} Bilder`} ${nachfass ? 'aus den letzten Nachrichten erneut' : 'aus dem Dateispeicher'} angehängt — du siehst sie direkt. Nicht per Datei- oder Shell-Werkzeug lesen.]`);
          if (zuGross.length) hinweise.push(`[Zu groß zum Ansehen (über 25 MB): ${zuGross.join(', ')}]`);
          if (hinweise.length) message.text = `${message.text}\n\n${hinweise.join('\n')}`;
          if (angehaengt.length || zuGross.length) this.logger.info({ angehaengt: angehaengt.length, zuGross: zuGross.length, nachfass }, 'v1467 Bilder aus dem Dateispeicher angehängt');
        } catch (err) {
          this.logger.debug({ err }, 'v1467 Bilder anhängen fehlgeschlagen (nicht kritisch)');
        }
      }

      // Inject active ITSM incidents into system prompt so the LLM can reference
      // correct incident IDs when updating. Without this, the LLM guesses IDs and fails.
      if (this.skillRegistry?.has('itsm') && this.skillSandbox) {
        try {
          const itsmSkill = this.skillRegistry.get('itsm')!;
          // v667 — Timeout: list_incidents kann bei DB-Problem hängen und blockiert die ganze Pipeline.
          const itsmTimeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('ITSM list_incidents timeout (3s)')), 3000),
          );
          const listResult = await Promise.race([
            this.skillSandbox.execute(itsmSkill, { action: 'list_incidents' }, baseContext),
            itsmTimeoutPromise,
          ]);
          if (listResult.success && Array.isArray(listResult.data)) {
            const activeStatuses = new Set(['open', 'acknowledged', 'investigating', 'mitigating']);
            const active = (listResult.data as Array<{ id: string; title: string; severity: string; status: string }>)
              .filter(i => activeStatuses.has(i.status))
              .slice(0, 10);
            if (active.length > 0) {
              const lines = active.map(i => `- [${i.id.slice(0, 8)}] [${i.severity}] ${i.title} (${i.status})`);
              system += `\n\n## Aktive ITSM-Incidents\nNutze die 8-stellige ID in eckigen Klammern für update_incident.\n${lines.join('\n')}`;
            }
          }
        } catch (err) {
          this.logger.debug({ err: err instanceof Error ? err.message : String(err) }, 'ITSM incident injection skipped');
        }
      }
      tracePhase('itsm_inject');

      // Inject matching Runbooks (Hermes-style experience memory) — find runbooks whose
      // title/symptom/tags match keywords in the current user message. Lets the LLM
      // reference past solutions instead of re-deriving them every time.
      if (this.runbookRepo && message.text && baseContext.masterUserId) {
        try {
          const rbs = await this.runbookRepo.findMatching(baseContext.masterUserId, message.text, 4);
          if (rbs.length > 0) {
            const lines = rbs.map(rb => {
              const tag = rb.status === 'verified' ? '✓ verified' : '· draft';
              const tagsSuffix = rb.tags.length > 0 ? ` [${rb.tags.slice(0, 3).join(', ')}]` : '';
              return `- ${tag} [${rb.id.slice(0, 8)}] **${rb.title}**${tagsSuffix} (${rb.usageCount}× verwendet)`;
            });
            system += `\n\n## Passende Runbooks (frühere Erfahrungen)\nWenn die User-Anfrage thematisch zu einem dieser Runbooks passt, referenziere es konkret. Volltext via \`runbook get\` mit der 8-stelligen ID. ✓ verifizierte bevorzugen.\n${lines.join('\n')}`;
          }
        } catch { /* non-critical */ }
      }
      tracePhase('runbook_inject');

      // Inject active agent status so the LLM can answer "what is the agent doing?"
      const agentStatusBlock = this.buildActiveAgentStatus();
      if (agentStatusBlock) {
        system += '\n\n' + agentStatusBlock;
      }
      const rawMessages: LLMMessage[] = this.promptBuilder.buildMessages(history);

      // Collapse repeated tool-error loops (e.g. 68x the same file.write failure)
      // into a single representative pair + a note, to avoid wasting the context window.
      const collapsed = this.collapseRepeatedToolErrors(rawMessages);

      // Trim old, large tool results to short summaries (keeps last 3 pairs full)
      const allMessages = trimOldToolResults(collapsed);
      const savedTokens = collapsed.reduce((s, m) => s + estimateMessageTokens(m), 0)
        - allMessages.reduce((s, m) => s + estimateMessageTokens(m), 0);
      if (savedTokens > 100) {
        this.logger.debug(`Tool result trimming saved ~${savedTokens} tokens`);
      }

      // Build user message with attachments (images, transcribed audio)
      const userContent = await this.buildUserContent(message, onProgress, masterUserId); // v1473 — Ablage unter der Master-UUID
      allMessages.push({ role: 'user', content: userContent });

      // Estimate tokens consumed by tool definitions (skill schemas)
      const toolTokens = tools
        ? estimateTokens(JSON.stringify(tools))
        : 0;

      // Trim with retry: if the API rejects as "prompt is too long",
      // re-trim with a tighter budget and retry (up to 3 times).
      let budgetMultiplier = 1.0;
      let messages = this.trimToContextWindow(system, allMessages, toolTokens, budgetMultiplier);

      // 6b. Input moderation (optional — skipped when no moderationService configured)
      if (this.moderationService && message.text) {
        try {
          const modResult = await this.moderationService.moderate(message.text);
          if (modResult?.flagged) {
            const flaggedCats = Object.entries(modResult.categories)
              .filter(([, v]) => v)
              .map(([k]) => k)
              .join(', ');
            this.logger.warn({ flaggedCats }, 'User input flagged by moderation');
            this.activeRequests.delete(requestKey);
            return { text: 'Deine Nachricht wurde vom Content-Filter abgelehnt. Bitte formuliere deine Anfrage anders.' };
          }
        } catch {
          // Moderation failure must not block the pipeline
        }
      }

      // v1209 — Messgrundlage für die Prompt-Zusammensetzung (Freigabe Owner 06.10.: erst messen, dann entscheiden)
      tracePhase('llm_request_prep', {
        systemChars: system.length, toolCount: tools?.length ?? 0, werkzeugwahl,
        systemTokens: estimateTokens(system), toolTokens,
        historyMsgs: messages.length - 1, historyTokens: messages.slice(0, -1).reduce((s, m) => s + estimateMessageTokens(m), 0),
        // v1702 (K1-Messung) — wo weicht der Prompt-Anfang von der vorigen Nachricht DESSELBEN Gesprächs ab? (Cache der ersten Runde 0 %)
        ...promptAbweichung(this.promptVorher, message.chatId, system, tools),
      });

      // 7. Agentic tool-use loop (timeout-based + repeated-error detection)
      let response: LLMResponse;
      let iteration = 0;
      const rundenTexte: string[] = []; // v1450 — Texte der Runden DIESER Anfrage (nie aus dem geladenen Verlauf)
      const toolLoopStart = Date.now();
      let lastErrorSignature = '';
      let consecutiveErrors = 0;
      const changeKorrektur = new ChangeKorrekturZaehler(); // v1986
      let changeHalt: ChangeKorrekturHalt | undefined;
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      // v1659 — echte Kosten je Aufruf (vom Router, Cache berücksichtigt); fehlt ein Wert, gilt die alte Schätzung
      let kostenSumme = 0, kostenVollstaendig = true;
      const verbuche = (r: LLMResponse): void => {
        if (typeof r.kostenUsd === 'number') kostenSumme += r.kostenUsd; else kostenVollstaendig = false;
        // v1975 — Live-Anzeige: Modell, bisherige Kosten und Runde dieser Anfrage an die Geräte des Owners
        this.arbeitMeta.get(requestKey)?.({ ...(r.model ? { modell: r.model } : {}), kostenUsd: kostenSumme, runde: iteration + 1 });
      };
      let lastModel: string | undefined;
      // v1099 (Etappe 2) — Responses-API-Kontinuität innerhalb der Tool-Schleife
      let previousResponseId: string | undefined;
      let abgeschnittenRunden = 0; // v1650
      let amAusgabelimit = false;
      // v2014 — ultra beginnt mit dem großen Limit, andere Stufen behalten es ab dem ersten Bedarf: vorher lief jede Runde erst bei 4096
      // Tokens leer und wurde dann ein zweites Mal bezahlt (Realfall 23.12.: fünf von zehn Aufrufen umsonst)
      let groesseresLimit: number | undefined = message.metadata?.tier === 'ultra' ? abgeschnittenGroesseresLimit(this.llm.getContextWindow().maxOutputTokens) : undefined; // v1985
      let schleifenAbbruch: string | undefined; // v2014
      const pendingAttachments: SkillResultAttachment[] = [];
      const usedSkillNames = new Set<string>();
      const accumulatedToolCalls: ToolCall[] = [];
      const accumulatedToolResults: LLMContentBlock[] = [];
      onProgress?.({ kind: 'thinking', text: 'plant nächsten Schritt…' });

      // v847 — ChatActions-Tracking für Project-Chats:
      // Wenn die Message aus einem Project-Chat kommt, erstelle einen ChatAction-
      // Record und sammle pro Skill-Call die Daten. Am Ende wird der Record mit
      // response_text und status completed/error abgeschlossen.
      if (projectIdForChat && this.chatActionsRepo) {
        try {
          chatActionId = await this.chatActionsRepo.create({
            projectId: projectIdForChat,
            conversationId: conversation.id,
            userId: message.userId,
            requestText: message.text ?? '',
          });
        } catch (err) {
          this.logger.debug({ err, projectId: projectIdForChat }, 'v847 chat-action create failed (non-critical)');
        }
      }
      const chatActionRecorder = chatActionId && this.chatActionsRepo
        ? (call: import('@alfred/storage').ChatActionSkillCall, result?: { content: string; isError?: boolean }) => {
            const repo = this.chatActionsRepo!;
            const aid = chatActionId!;
            repo.appendSkillCall(aid, call).catch(() => { /* non-critical */ });
            // Extract commit-shas und modifiedFiles aus dem Skill-Result wenn verfügbar
            if (result && !result.isError && typeof result.content === 'string') {
              const text = result.content;
              const shaMatch = text.match(/\b([0-9a-f]{7,40})\b\s*(?:\(commit\)|·|·\s*Commit|—\s*commit|✓\s*commit)/gi);
              const shas: string[] = [];
              if (shaMatch) {
                for (const m of shaMatch) {
                  const s = m.match(/[0-9a-f]{7,40}/);
                  if (s) shas.push(s[0]);
                }
              }
              // Strukturiertes commit-sha pattern für code_agent.push output
              const pushShaMatch = text.match(/(?:commit|sha)[:\s]+([0-9a-f]{7,40})/i);
              if (pushShaMatch) shas.push(pushShaMatch[1]);
              if (shas.length > 0) repo.appendCommits(aid, shas).catch(() => { /* */ });
              // Modified-files pattern: "- src/foo.ts\n- src/bar.ts" oder JSON modifiedFiles
              const filesMatch = text.match(/(?:modified|geändert|Files?:)\s*[\n:]+((?:[-·•*]\s+\S+\n?)+)/i);
              if (filesMatch) {
                const files = filesMatch[1].split('\n')
                  .map(l => l.replace(/^[-·•*\s]+/, '').trim())
                  .filter(l => l.length > 0 && l.length < 200 && /[\w/.]/.test(l));
                if (files.length > 0) repo.appendModifiedFiles(aid, files).catch(() => { /* */ });
              }
            }
          }
        : undefined;

      while (true) {
        // Check for abort before each LLM call
        if (abortController.signal.aborted) {
          // Save dummy assistant response to prevent orphaned user message
          await this.conversationManager.addMessage(conversation.id, 'assistant', '⏹ Abgebrochen.');
          this.activeRequests.delete(requestKey);
          this.protokolliere(message, { werkzeuge: [], dauerMs: Date.now() - startTime, kostenUsd: 0, runden: 0, abgebrochen: true }); return { text: '⏹ Anfrage abgebrochen.' }; // v1374
        }

        // Re-trim if tool loop has grown beyond the context budget
        if (iteration > 0) {
          this.compressToolLoop(messages, system, toolTokens);
        }

        // v2029 — Messung 24.12. (10 Tage): Wiederholungen am Ausgabelimit gingen ohne Kette und ohne Gesprächsschlüssel hinaus. Der ganze
        // Prompt (~180k Tokens) wurde neu bezahlt, und ab GPT-6.2 hängt OpenAI `instructions` hinter den Input und berechnet sie in JEDER
        // Folgerunde voll (~55k Tokens je Runde, rund 11 $). Die Wiederholung ist jetzt dieselbe Anfrage mit größerem Limit.
        let anfrage: Parameters<LLMProvider['complete']>[0] | undefined;
        try {
          anfrage = {
            messages,
            system,
            tools: tools && tools.length > 0 ? tools : undefined,
            tier: message.metadata?.tier,
            // v1099 (Etappe 2) — Responses-API-Kontinuität: innerhalb DIESER
            // Tool-Schleife lebt das Reasoning serverseitig weiter (der
            // OpenAI-Provider sendet dann nur die neuen Tool-Ergebnisse);
            // andere Provider ignorieren das Feld, messages bleiben komplett.
            ...(previousResponseId ? { previousResponseId } : {}),
            ...(groesseresLimit ? { maxTokens: groesseresLimit } : {}), // v2014
            cacheDiagnose: message.chatId, // v1693 (K2) — Cache-Diagnose je Gespräch, nur Messung
            gespraech: message.chatId, // v1694 (K1) — fester Cache-Schlüssel je Gespräch
          };
          // v1248 — Streaming-Pfad: Textstücke gehen als Progress-Ereignis (kind=delta) nach außen,
          // die Antwort selbst bleibt dieselbe Struktur wie bei complete().
          response = message.metadata?.stream && onProgress
            ? await this.llmGestreamt(anfrage, (t) => onProgress?.({ kind: 'delta', text: t }))
            : await this.llm.complete(anfrage);
          previousResponseId = response.toolCalls?.length ? response.responseId : undefined;
          if (response.model) { this.letzteModelle.delete(message.chatId); this.letzteModelle.set(message.chatId, { modell: response.model, stufe: String(message.metadata?.tier ?? 'automatisch'), zeit: Date.now(), ...ultraAnzeige(message.metadata) }); if (this.letzteModelle.size > 200) this.letzteModelle.delete(this.letzteModelle.keys().next().value!); } // v1510 D6b
          totalInputTokens += response.usage?.inputTokens ?? 0;
          totalOutputTokens += response.usage?.outputTokens ?? 0;
          verbuche(response);
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          if (errMsg.includes('prompt is too long') && budgetMultiplier > 0.3) {
            budgetMultiplier *= 0.5;
            this.logger.warn({ budgetMultiplier }, 'Prompt too long, retrimming with reduced budget');
            messages = this.trimToContextWindow(system, allMessages, toolTokens, budgetMultiplier);
            continue;
          }
          throw err;
        }

        // v1674 — Realfall 26.10. 00:43 (data2-Change, Opus 5.5 mit immer aktivem Denken): viermal stop_reason max_tokens bei
        // 4096 Tokens ohne Text und ohne Werkzeugaufruf — das Limit ging im Denkblock bzw. im verworfenen tool_use auf. Die
        // Text-Fortsetzung schickte dreimal dieselbe Anfrage mit demselben Limit, am Ende „(no response)“. Jetzt: einmal dieselbe
        // Anfrage mit größerem Limit; ein danach abgeschnittener Werkzeugaufruf geht ohne erneute Vergrößerung in den v1650-Pfad.
        let schonVergroessert = groesseresLimit !== undefined; // v2014 — diese Anfrage lief schon mit dem großen Limit
        if (response.stopReason === 'max_tokens') amAusgabelimit = true; // v1985
        if (response.stopReason === 'max_tokens' && !response.toolCalls?.length && !(response.content ?? '').trim() && !schonVergroessert) {
          const groesser = abgeschnittenGroesseresLimit(this.llm.getContextWindow().maxOutputTokens);
          groesseresLimit = groesser; // v1985 — gilt auch für die Fortsetzungen unten
          this.logger.warn({ groesser, outputTokens: response.usage?.outputTokens }, 'v1674 leere Antwort am Ausgabelimit — Wiederholung mit größerem Limit');
          onProgress?.({ kind: 'status', text: 'Antwort am Ausgabelimit – Wiederholung mit größerem Limit (kann Minuten dauern)' }); // v1975
          try {
            const zweiter = await this.llm.complete({ ...anfrage!, maxTokens: groesser }); // v2029 — dieselbe Anfrage, Kette und Cache bleiben
            totalInputTokens += zweiter.usage?.inputTokens ?? 0;
            totalOutputTokens += zweiter.usage?.outputTokens ?? 0;
            verbuche(zweiter);
            response = zweiter;
            previousResponseId = response.toolCalls?.length ? response.responseId : undefined;
            schonVergroessert = true;
          } catch (err) {
            this.logger.warn({ err: (err as Error).message }, 'v1674 Wiederholung mit größerem Limit gescheitert');
          }
        }

        // v1650 — ein am Ausgabelimit abgeschnittener Werkzeugaufruf (Argumente unvollständig, kamen als {} an)
        // wird einmal mit größerem Limit wiederholt; bleibt er abgeschnitten, wird er verworfen und das Modell
        // aufgefordert, ihn aufzuteilen (Realfall 25.10.: changes_planen bei 4096 Tokens zweimal „Unbekannte Aktion“).
        if (response.stopReason === 'max_tokens' && response.toolCalls?.length && !schonVergroessert) {
          const groesser = abgeschnittenGroesseresLimit(this.llm.getContextWindow().maxOutputTokens);
          groesseresLimit = groesser; // v2014
          this.logger.warn({ toolCallCount: response.toolCalls.length, groesser }, 'v1650 Werkzeugaufruf am Ausgabelimit abgeschnitten — Wiederholung mit größerem Limit');
          onProgress?.({ kind: 'status', text: 'Werkzeugaufruf am Ausgabelimit abgeschnitten – Wiederholung mit größerem Limit' }); // v1975
          try {
            const zweiter = await this.llm.complete({ ...anfrage!, maxTokens: groesser }); // v2029 — dieselbe Anfrage, Kette und Cache bleiben
            totalInputTokens += zweiter.usage?.inputTokens ?? 0;
            totalOutputTokens += zweiter.usage?.outputTokens ?? 0;
            verbuche(zweiter);
            response = zweiter;
            previousResponseId = response.toolCalls?.length ? response.responseId : undefined;
          } catch (err) {
            this.logger.warn({ err: (err as Error).message }, 'v1650 Wiederholung mit größerem Limit gescheitert');
          }
        }
        if (response.stopReason === 'max_tokens' && response.toolCalls?.length) {
          this.logger.warn({ toolCallCount: response.toolCalls.length }, 'Discarding truncated tool calls due to max_tokens');
          previousResponseId = undefined;
          if (++abgeschnittenRunden > MAX_ABGESCHNITTEN_RUNDEN) { response = { ...response, toolCalls: [] }; break; }
          if (response.content) messages.push({ role: 'assistant', content: response.content });
          messages.push({ role: 'user', content: ABGESCHNITTEN_HINWEIS });
          iteration++;
          continue;
        }

        // If no tool calls, check if output was truncated by max_tokens
        if (!response.toolCalls || response.toolCalls.length === 0) {
          if (response.stopReason === 'max_tokens') {
            // Output was truncated — ask LLM to continue
            let continuationRounds = 0;
            let fullText = response.content ?? '';
            while (response.stopReason === 'max_tokens' && continuationRounds < MAX_CONTINUATION_ROUNDS) {
              continuationRounds++;
              this.logger.info({ continuationRounds, textLength: fullText.length }, 'Output truncated, requesting continuation');
              onProgress?.({ kind: 'status', text: `Antwort abgeschnitten – Fortsetzung ${continuationRounds}/${MAX_CONTINUATION_ROUNDS}` }); // v1975
              if (fullText) {
                messages.push({ role: 'assistant', content: fullText });
                messages.push({ role: 'user', content: 'Fahre exakt dort fort wo du aufgehört hast. Keine Wiederholung, nur der Rest.' });
              } else {
                // Content was empty despite max_tokens — ask for a shorter answer
                messages.push({ role: 'user', content: 'Deine Antwort war zu lang und wurde abgeschnitten. Bitte antworte kürzer und kompakter. Fasse zusammen statt alles aufzulisten.' });
              }
              try {
                response = await this.llm.complete({
                  messages,
                  system,
                  tools: tools && tools.length > 0 ? tools : undefined,
                  tier: message.metadata?.tier,
                  gespraech: message.chatId, // v2029 — sonst ohne Haltepunkte und Folgerunden mit instructions
                  // v1985 — blieb schon die vergrößerte Wiederholung leer (Denken verbraucht das Limit), scheitert jede Fortsetzung
                  // mit dem Standardlimit sicher; ohne bisherigen Text deshalb mit dem größeren Limit
                  ...(!fullText && groesseresLimit ? { maxTokens: groesseresLimit } : {}),
                });
                totalInputTokens += response.usage?.inputTokens ?? 0;
                totalOutputTokens += response.usage?.outputTokens ?? 0;
                verbuche(response);
                if (response.content) {
                  fullText += response.content;
                }
                if (response.toolCalls?.length) { previousResponseId = response.responseId; break; } // v1674 — die Fortsetzung will ein Werkzeug: ausführen statt verwerfen
              } catch {
                break;
              }
            }
            // v1674 — vollständige Werkzeugaufrufe aus der Fortsetzung laufen weiter durch die Schleife
            response = response.toolCalls?.length && response.stopReason !== 'max_tokens'
              ? { ...response, content: fullText }
              : { ...response, content: fullText, stopReason: 'end_turn', toolCalls: undefined };
          }
          if (!response.toolCalls?.length) break;
        }

        // Timeout check
        const elapsed = Date.now() - toolLoopStart;
        if (elapsed >= werkzeugZeitlimitMs(message.metadata?.tier)) {
          const elapsedMin = Math.round(elapsed / 60_000);
          this.logger.warn({ iteration, elapsedMin, pendingToolCalls: response.toolCalls.length }, 'Tool loop timeout reached');
          schleifenAbbruch = abbruchVorspann(`Das Zeitlimit wurde nach ${elapsedMin} Minuten erreicht.`, response.toolCalls.length);
          response = await this.abortToolLoop(
            messages, response, conversation.id, system,
            `Das Zeitlimit für Tool-Aufrufe wurde nach ${elapsedMin} Minuten erreicht.`,
            false, message.metadata?.tier, groesseresLimit,
          );
          break;
        }

        // Iteration cap check
        if (iteration >= MAX_TOOL_ITERATIONS) {
          this.logger.warn({ iteration, pendingToolCalls: response.toolCalls.length }, 'Tool loop iteration cap reached');
          schleifenAbbruch = abbruchVorspann(`Das Limit von ${MAX_TOOL_ITERATIONS} Runden wurde erreicht.`, response.toolCalls.length);
          response = await this.abortToolLoop(
            messages, response, conversation.id, system,
            `Das Iterationslimit von ${MAX_TOOL_ITERATIONS} Tool-Aufrufen wurde erreicht.`,
            false, message.metadata?.tier, groesseresLimit,
          );
          break;
        }

        iteration++;
        this.logger.info({ iteration, toolCalls: response.toolCalls.length }, 'Processing tool calls');

        // Check for abort before tool execution
        if (abortController.signal.aborted) {
          await this.conversationManager.addMessage(conversation.id, 'assistant', '⏹ Abgebrochen.');
          this.activeRequests.delete(requestKey);
          this.protokolliere(message, { werkzeuge: [], dauerMs: Date.now() - startTime, kostenUsd: 0, runden: 0, abgebrochen: true }); return { text: '⏹ Anfrage abgebrochen.' }; // v1374
        }

        // Build assistant message with text + tool_use blocks
        const assistantContent: LLMContentBlock[] = [];
        if (response.content) {
          assistantContent.push({ type: 'text', text: response.content });
          rundenTexte.push(response.content);
        }
        for (const tc of response.toolCalls) {
          assistantContent.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.input,
          });
        }
        messages.push({ role: 'assistant', content: assistantContent });

        // Execute tool calls in parallel
        const toolExecResult = await this.executeToolCallsParallel(
          response.toolCalls,
          { ...baseContext, conversationId: conversation.id, timezone: resolvedTimezone, anfrageText: message.text }, // v1498 anfrageText
          onProgress,
          chatActionRecorder,
        );
        const toolResultBlocks = toolExecResult.blocks;
        if (toolExecResult.attachments.length > 0) {
          pendingAttachments.push(...toolExecResult.attachments);
        }
        // Track which skills were used
        for (const tc of response.toolCalls) {
          usedSkillNames.add(tc.name);
        }

        // Accumulate tool interactions — saved as a single consolidated pair after the loop
        // to avoid bloating the DB with 2 messages per iteration (which quickly exhausts
        // the history window, especially with HISTORY_WITH_SUMMARY = 6).
        accumulatedToolCalls.push(...response.toolCalls);
        accumulatedToolResults.push(...ohneBilder(toolResultBlocks)); // v1268 — Bildblöcke nicht in die Historie

        // Detect repeated identical errors: build a signature from error results
        const errorSignature = this.buildErrorSignature(toolResultBlocks, response.toolCalls);
        if (errorSignature) {
          if (errorSignature === lastErrorSignature) {
            consecutiveErrors++;
          } else {
            consecutiveErrors = 1;
            lastErrorSignature = errorSignature;
          }

          if (consecutiveErrors >= MAX_REPEATED_ERRORS) {
            this.logger.warn(
              { iteration, consecutiveErrors, errorSignature },
              'Tool loop aborted: same error repeated consecutively',
            );
            response = await this.abortToolLoop(
              messages, response, conversation.id, system,
              `Der gleiche Tool-Fehler ist ${consecutiveErrors}x hintereinander aufgetreten: "${lastErrorSignature.slice(0, 200)}". Erkläre dem User kurz was nicht funktioniert hat und schlage eine Alternative vor.`,
              true, message.metadata?.tier, groesseresLimit,
            );
            break;
          }
        } else {
          // Successful tool call — reset error tracking
          consecutiveErrors = 0;
          lastErrorSignature = '';
        }

        // v1986 — Fortschrittsgrenze für Change-Korrekturen (modellunabhängig)
        changeHalt = changeKorrektur.verbuche(response.toolCalls, toolResultBlocks);
        if (changeHalt) {
          this.logger.warn({ iteration, ...changeHalt, letzterFehler: changeHalt.letzterFehler.slice(0, 300), model: response.model }, 'v1986 Change-Korrektur angehalten — kein Fortschritt');
          response = await this.abortToolLoop(
            messages, response, conversation.id, system,
            `change_aendern an Change ${changeHalt.change} ist ${changeHalt.versuche}x hintereinander nicht gespeichert worden (letzter Prüffehler: "${changeHalt.letzterFehler.slice(0, 300)}"). Korrektur angehalten — versuche es NICHT erneut. Sage dem User knapp, was die Prüfung bemängelt und welcher Hinweis fehlt.`,
            true, message.metadata?.tier, groesseresLimit,
          );
          break;
        }

        // Add tool results as user message
        messages.push({ role: 'user', content: toolResultBlocks });
        onProgress?.({ kind: 'thinking', text: 'verarbeitet Tool-Ergebnisse…' });
      }

      // v1352 — Abbruch während der letzten Antwort (App-Knopf „Stopp"): die fertig gewordene Antwort nicht mehr zustellen
      // (sonst käme sie der App als Push nach, obwohl der Owner abgebrochen hat); im Verlauf als abgebrochen vermerkt.
      if (abortController.signal.aborted) {
        await this.conversationManager.addMessage(conversation.id, 'assistant', '⏹ Abgebrochen.');
        this.activeRequests.delete(requestKey);
        this.protokolliere(message, { werkzeuge: [], dauerMs: Date.now() - startTime, kostenUsd: 0, runden: 0, abgebrochen: true }); return { text: '⏹ Anfrage abgebrochen.' }; // v1374
      }

      // Use the final response content, or fall back to the last assistant text
      // from a previous tool iteration (the LLM may have already answered inline
      // with a tool_use and then returned empty content after the tool_result).
      let responseText = response.content;
      if (!responseText) {
        for (let i = messages.length - 1; i >= 0; i--) {
          const msg = messages[i];
          if (msg.role === 'assistant' && Array.isArray(msg.content)) {
            const textBlock = msg.content.find(b => b.type === 'text');
            if (textBlock && 'text' in textBlock && textBlock.text) {
              responseText = textBlock.text;
              break;
            }
          }
        }
      }
      if (!responseText) { responseText = leereAntwortText(accumulatedToolCalls, amAusgabelimit); if (responseText !== '(no response)') this.logger.warn({ amAusgabelimit, werkzeuge: accumulatedToolCalls.length }, 'v1985 leere Schlussantwort — Ersatztext mit gelaufenen Werkzeugen'); }
      if (schleifenAbbruch) responseText = responseText && responseText !== '(no response)' ? `${schleifenAbbruch}\n\n${responseText}` : schleifenAbbruch; // v2014
      if (changeHalt) { const z = changeKorrekturHaltText(changeHalt); responseText = responseText === '(no response)' ? z : `${responseText}\n\n${z}`; } // v1986
      // v1449 — geplante Aufgaben: längere Textblöcke früherer Runden mitliefern (Realfall 14.10. 19:30: Bericht in Runde 1 neben
      // einem Werkzeugaufruf, Schluss nur „Notiz gespeichert“ — geliefert wurde nur der Schluss)
      // v1450 — Realfall 14.10. 22:27: die Fortsetzung nach einer Freigabe ist auch „scheduled“, lädt aber den Verlauf; die Schleife über
      // `messages` lieferte alte Faden-Meldungen ein zweites Mal. Jetzt NUR echte geplante Aufgaben (ohne Verlauf) und NUR Runden dieser Anfrage.
      if (message.metadata?.scheduled && message.metadata?.skipHistory) {
        const frueher: string[] = [];
        for (const t0 of rundenTexte) { const t = t0.trim(); if (t.length >= 200 && !responseText.includes(t) && !frueher.includes(t)) frueher.push(t); }
        if (frueher.length) responseText = [...frueher, responseText].join('\n\n');
      }
      // v1432 — Frage zum Projekt: Antwort von Claude Code steht noch aus → fester Satz statt eigener Vermutung; sonst Quellenzeile darunter
      const zusatz = baseContext.antwortZusatz;
      if (zusatz?.ausstehend && zusatz.quellen.length === 0) responseText = zusatz.ausstehend;
      else if (zusatz?.quellen.length) for (const q of new Set(zusatz.quellen)) if (!responseText.includes(q)) responseText += `\n\n🔎 ${q}`;
      // v1544 — feste Abschnitte der Skills (z. B. „Wiederherstellbarkeit“, Realfall 22.10.: das Modell ließ den angehängten Abschnitt weg)
      for (const n of new Set(zusatz?.nachsaetze ?? [])) {
        const kopf = n.split('\n')[0]!.replace(/^#+\s*/, '').trim();
        if (kopf && !responseText.includes(kopf)) responseText += `\n\n${n}`;
      }
      // v1971 — Stand am Ende der Runde (Realfall 26.11. 20:26: „Keiner der drei Changes wurde ausgeführt“, Open WebUI war seit 20:22 fertig)
      for (const f of zusatz?.endstand ?? []) {
        try { const z = await f(); if (z && !responseText.includes(z)) responseText += `\n\n${z}`; } catch (err) { this.logger.warn({ err: String(err) }, 'v1971 Endstand nicht lesbar'); }
      }

      // 7b. Output moderation (optional — skipped when no moderationService configured)
      if (this.moderationService && responseText && responseText !== '(no response)') {
        try {
          const outMod = await this.moderationService.moderate(responseText);
          if (outMod?.flagged) {
            this.logger.warn({ }, 'LLM output flagged by moderation, replacing with safe message');
            responseText = 'Die generierte Antwort wurde vom Content-Filter blockiert. Bitte versuche es mit einer anderen Formulierung.';
          }
        } catch {
          // Moderation failure must not block the pipeline
        }
      }

      // v1550 (S4d) — welcher Weg (Fachskill oder Fernzugriff) hat in diesem Zug versagt bzw. geholfen
      if (this.werkzeugErfahrung && accumulatedToolCalls.length > 1) {
        const ergebnisse = new Map<string, { content: unknown; is_error?: boolean }>();
        for (const b of accumulatedToolResults as Array<{ type?: string; tool_use_id?: string; content?: unknown; is_error?: boolean }>) if (b.type === 'tool_result' && b.tool_use_id) ergebnisse.set(b.tool_use_id, { content: b.content, is_error: b.is_error });
        const aufrufe = accumulatedToolCalls.map(c => { const e = ergebnisse.get(c.id); return { name: c.name, input: (c.input ?? {}) as Record<string, unknown>, isError: !!e?.is_error, inhalt: typeof e?.content === 'string' ? e.content.slice(0, 2000) : '' }; });
        void this.werkzeugErfahrung(aufrufe, message.text ?? '').catch(() => undefined);
      }
      // 8. Save accumulated tool interactions as a single consolidated pair
      //    (instead of 2 messages per iteration, this stores at most 2 total)
      if (accumulatedToolCalls.length > 0) {
        await this.conversationManager.addMessage(
          conversation.id, 'assistant', '', JSON.stringify(accumulatedToolCalls),
        );
        await this.conversationManager.addMessage(
          conversation.id, 'user', '', JSON.stringify(accumulatedToolResults),
        );
      }

      // 9. Save final assistant response (redact any secrets that may have leaked into the response)
      // v1347 — Anhänge dieser Antwort ablegen; dazu die einer vorausgegangenen Freigabe (Foto nach „Ja"), die schon zugestellt sind
      let anhangVerweise: string | undefined;
      const abzulegen = [...pendingAttachments, ...(message.metadata?.ablageAnhaenge ?? [])];
      if (abzulegen.length > 0 && this.anhangAblage) {
        try {
          const v = this.anhangAblage.lege(abzulegen, `${conversation.platform}:${conversation.chatId}`);
          if (v.length > 0) anhangVerweise = JSON.stringify(v);
        } catch (err) { this.logger.warn({ err: (err as Error).message }, 'v1347 Anhänge nicht abgelegt'); }
      }
      // Spec Stufe ultra U2.3 — Zeile „auf ultra gewechselt, weil …“ vor der Antwort (Faden und Rückgabe)
      if (message.metadata?.ultraEskalationZeile && responseText) responseText = `${message.metadata.ultraEskalationZeile}\n\n${responseText}`;
      responseText = await this.mitUltraFrage(message, responseText);
      await this.conversationManager.addMessage(
        conversation.id,
        'assistant',
        redactSecrets(responseText),
        undefined,
        herkunft, // v1334 — die Antwort ging in denselben Kanal
        anhangVerweise,
      );
      // v1330 — andere Oberflächen des Owners laden das Gespräch nach (App zeigt, was in Telegram lief, und umgekehrt);
      // v1334 — mit Frage und Antwort für die optionale Spiegelung in den Owner-Chat
      if (gespraech) { try { this.beiGespraech?.({ platform: gespraech.platform, chatId: gespraech.chatId, faden: gespraech.faden, von: { platform: message.platform, chatId: message.chatId }, frage: message.text, antwort: responseText, anhaenge: pendingAttachments, intern: !!message.metadata?.scheduled }); } catch { /* Push ist Komfort */ } }

      // v1207 — Jarvis Schleife 3: Absage → Vorgang „Lernbedarf" (Lücke → Fähigkeit)
      // v1257 — nicht bei synthetischen Nachrichten (Fortsetzung nach Freigabe/Vorhaben, geplante Aufgaben): das ist
      // keine Frage des Owners, ein vermeintlicher „Lernbedarf" daraus war ein Fehlalarm (Realfall 07.10. 07:14).
      if (this.vorgaengeRepo && message.text && responseText && !message.metadata?.scheduled) {
        try {
          const { lernbedarfAusAbsage } = await import('./vorgaenge/lernbedarf.js');
          const lb = lernbedarfAusAbsage(message.text, responseText);
          if (lb) {
            const v = await this.vorgaengeRepo.anlegen({
              userId: masterUserId, titel: lb.titel, ziel: lb.ziel, besitzer: 'alfred', status: 'offen', naechsterSchritt: lb.naechsterSchritt,
              frist: new Date(Date.now() + 14 * 86_400_000).toISOString(), quelle: 'lernbedarf', autonomie: 'bestaetigen',
              dedupeKey: lb.dedupeKey, kategorie: lb.kategorie, begruendung: lb.begruendung,
            });
            if (v.erstellt === v.aktualisiert) this.logger.info({ titel: lb.titel, kategorie: lb.kategorie }, 'v1207 Lernbedarf angelegt (Absage im Chat)');
          }
        } catch (err) { this.logger.debug({ err: (err as Error).message }, 'v1207 Lernbedarf nicht angelegt'); }
      }

      // 9. Active learning: extract memories from conversation (fire-and-forget)
      // v1483 — interne Nachrichten (Fortsetzung nach Freigabe, geplante Aufgaben: metadata.scheduled) sind keine Worte des Owners
      // (Realfall 12.–16.10.: „Die von mir freigegebene Aktion wurde gerade ausgeführt …" 5× als Nutzer-Korrektur gespeichert)
      if (this.activeLearning && !message.metadata?.scheduled) {
        this.activeLearning.onMessageProcessed(masterUserId, message.text, responseText);
      }

      // 9b. KG entity extraction from chat (fire-and-forget)
      if (this.kgService && masterUserId) {
        const chatText = `${message.text}\n${responseText}`;
        this.kgService.extractFromChat(masterUserId, chatText).catch(() => {});
      }

      // 9c-0. v1148 — Unterdrückungs-Korrekturen erfassen: Sagt der User „das
      // ist normal / kein Fehler / nicht mehr melden / sendet nur wenn …",
      // wird das eine ECHTE Korrektur (type correction, manuell, ohne Verfall),
      // die das Zustell-Gate dauerhaft durchsetzt. Realfall: „MQTT sendet nur,
      // wenn das Fahrzeug aktiv ist" wurde mehrfach gesagt, aber nie erfasst —
      // der insight_resolved-Pfad unten greift nur bei kurzen Danke-Antworten
      // auf Insight-Nachrichten, die gar nicht in der Chat-History landen.
      if (this.memoryRepo && masterUserId && message.text.length <= 300) {
        try {
          const { istUnterdrueckungsAussage, kernwoerterAusKorrektur } = await import('./reasoning-engine.js');
          if (istUnterdrueckungsAussage(message.text)) {
            const kern = kernwoerterAusKorrektur(message.text).slice(0, 3).join('_') || 'allgemein';
            const key = `unterdruecke_${kern}`.slice(0, 60);
            await this.memoryRepo.saveWithMetadata(masterUserId, key,
              message.text.slice(0, 300), 'general', 'correction', 0.95, 'manual');
            this.logger.info({ key }, 'v1148 Unterdrückungs-Korrektur erfasst — Meldungen dieser Art werden dauerhaft unterdrückt');
          }
        } catch { /* Erfassung best-effort */ }
      }

      // 9c. Insight-response detection: if user replies briefly with acknowledgment words,
      //     mark the most recent insight_delivered as resolved (fire-and-forget)
      if (this.memoryRepo && masterUserId && message.text.length <= 80) {
        const msgLower = message.text.toLowerCase();
        const ACK_WORDS = /\b(danke|ok|erledigt|gemacht|bestellt|done|passt|gut|alles klar|check|gekauft|gebucht|fertig|ja|thx|thanks|bezahlt|erneuert|aktualisiert|gefixt|gelöst|behoben)\b/;
        if (ACK_WORDS.test(msgLower)) {
          // Check if the previous bot message was an insight (reasoning-generated messages)
          const lastBotMsg = history.filter(m => m.role === 'assistant').pop();
          if (lastBotMsg?.content && (lastBotMsg.content.includes('💡') || lastBotMsg.content.includes('⚡') || lastBotMsg.content.includes('📋'))) {
            const topicWords = lastBotMsg.content.slice(0, 100).toLowerCase().replace(/[^a-zäöüß\s]/g, '').split(/\s+/)
              .filter((w: string) => w.length >= 4).slice(0, 3).sort().join('_');
            if (topicWords) {
              this.memoryRepo.saveWithMetadata(masterUserId, `insight_resolved:${topicWords}`,
                `User: ${message.text.slice(0, 100)}`, 'general', 'feedback', 0.8, 'auto').catch(() => {});
              // Feed into InsightTracker preference learning (System B → System A bridge)
              if (this.insightTracker) {
                const category = (await import('./insight-tracker.js')).InsightTracker.categorizeInsight(lastBotMsg.content);
                this.insightTracker.onInsightResolved(masterUserId, category).catch(() => {});
              }
            }
          }
        }
      }

      // 10. Update conversation summary (fire-and-forget)
      if (this.conversationSummarizer && !message.metadata?.skipHistory) {
        const summaryHistory = history.slice(-8).map(m => ({
          role: m.role,
          content: m.content,
        }));
        this.conversationSummarizer.onMessageProcessed(
          conversation.id,
          history.length + 2,
          message.text,
          responseText,
          summaryHistory,
        );
      }

      const duration = Date.now() - startTime;
      const model = response.model ?? lastModel ?? 'unknown';
      lastModel = model;
      // v1659 — Realfall 25.10.: die Schätzung aus der Token-Summe rechnete jede Werkzeugrunde ohne Cache (16,39 $ statt ≈ 0,60 $)
      const requestCostUsd = kostenVollstaendig ? kostenSumme : calculateCost(model, { inputTokens: totalInputTokens, outputTokens: totalOutputTokens });
      this.logger.info(
        {
          duration, model,
          tokens: response.usage,
          totalTokens: { inputTokens: totalInputTokens, outputTokens: totalOutputTokens },
          costUsd: Math.round(requestCostUsd * 1_000_000) / 1_000_000,
          stopReason: response.stopReason,
          toolIterations: iteration,
          chatId: message.chatId, platform: message.platform, // v1345 — Antwortzeit je Gespräch auswertbar
        },
        'Message processed',
      );
      this.protokolliere(message, { userId: alfredUser?.id, werkzeuge: werkzeugeAus(accumulatedToolCalls, accumulatedToolResults as Array<{ type?: string; tool_use_id?: string; is_error?: boolean }>), modell: model, dauerMs: duration, kostenUsd: requestCostUsd, runden: iteration }); // v1374

      this.recordMetric(true, Date.now() - startTime, {
        input: totalInputTokens, output: totalOutputTokens, costUsd: requestCostUsd,
      });

      // Record per-user LLM usage (separate from global tracking)
      if (alfredUser && this.usageRepo && requestCostUsd > 0) {
        try {
          await this.usageRepo.record(lastModel ?? 'unknown', totalInputTokens, totalOutputTokens, 0, 0, requestCostUsd, alfredUser.id);
        } catch { /* non-critical */ }
      }
      // v847 — ChatAction abschließen
      if (chatActionId && this.chatActionsRepo) {
        try { await this.chatActionsRepo.complete(chatActionId, responseText, 'completed'); }
        catch (err) { this.logger.debug({ err, chatActionId }, 'v847 chat-action complete failed'); }
      }
      this.activeRequests.delete(requestKey);
      return {
        text: responseText,
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        usedSkills: usedSkillNames.size > 0 ? [...usedSkillNames] : undefined,
      };
    } catch (error) {
      this.activeRequests.delete(requestKey);
      this.recordMetric(false, Date.now() - startTime);
      this.logger.error({ err: error }, 'Failed to process message');
      // v847 — ChatAction mit Fehler abschließen
      if (chatActionId && this.chatActionsRepo) {
        try { await this.chatActionsRepo.complete(chatActionId, error instanceof Error ? error.message : String(error), 'error'); }
        catch { /* non-critical */ }
      }

      // Save error response to prevent orphaned user messages in history
      // (an orphaned user message without an assistant reply corrupts the
      // conversation for ALL subsequent requests in this chat)
      try {
        const convChatId = message.chatType === 'group'
          ? `${message.chatId}:${message.userId}`
          : message.chatId;
        const conv = await this.conversationManager.getOrCreateConversation(
          message.platform, convChatId, message.userId,
        );
        await this.conversationManager.addMessage(
          conv.id, 'assistant',
          'Sorry, I encountered an error processing your message. Please try again.',
        );
      } catch { /* best effort — don't mask the original error */ }

      throw error;
    } finally {
      arbeitEnde?.(); // v1354
    }
  }

  /**
   * Abort the tool loop: inject synthetic tool_results for pending calls,
   * persist to DB, and ask the LLM to produce a user-facing summary.
   */
  private async abortToolLoop(
    messages: LLMMessage[],
    response: LLMResponse,
    conversationId: string,
    system: string,
    reason: string,
    assistantAlreadyPushed = false,
    tier?: import('@alfred/types').ModelTier,
    maxTokens?: number,
  ): Promise<LLMResponse> {
    if (!assistantAlreadyPushed) {
      const assistantContent: LLMContentBlock[] = [];
      if (response.content) {
        assistantContent.push({ type: 'text', text: response.content });
      }
      for (const tc of response.toolCalls!) {
        assistantContent.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      messages.push({ role: 'assistant', content: assistantContent });
    }

    const syntheticResults: LLMContentBlock[] = response.toolCalls!.map(tc => ({
      type: 'tool_result' as const,
      tool_use_id: tc.id,
      content: `Error: tool loop aborted — ${reason}`,
      is_error: true,
    }));
    messages.push({ role: 'user', content: syntheticResults });

    // Persist to DB so the pair is complete.
    // Only save the assistant message if it wasn't already saved by the main loop.
    if (!assistantAlreadyPushed) {
      await this.conversationManager.addMessage(
        conversationId, 'assistant', response.content ?? '', JSON.stringify(response.toolCalls),
      );
    }
    await this.conversationManager.addMessage(
      conversationId, 'user', '', JSON.stringify(syntheticResults),
    );

    // Ask the LLM to summarize for the user.
    // Append the system instruction to the last user message (which contains
    // synthetic tool_results) instead of pushing a second consecutive 'user'
    // message — Gemini rejects two consecutive same-role turns.
    const lastMsg = messages[messages.length - 1];
    if (lastMsg && lastMsg.role === 'user' && Array.isArray(lastMsg.content)) {
      lastMsg.content.push({
        type: 'text' as const,
        text: `[System: ${reason} Fasse dem User kurz zusammen was du bisher geschafft hast und was noch offen ist.]`,
      } as LLMContentBlock);
    } else {
      messages.push({
        role: 'user',
        content: `[System: ${reason} Fasse dem User kurz zusammen was du bisher geschafft hast und was noch offen ist.]`,
      });
    }
    return await this.llm.complete({ messages, system, tier, ...(maxTokens ? { maxTokens } : {}) });
  }

  /**
   * Build a signature string from error tool_result blocks.
   * Returns empty string if no errors (= all tools succeeded).
   */
  /**
   * v1477 — Signatur = Werkzeug + Eingabe + Fehler. Vorher nur der Fehlertext: Realfall 16.10. 09:00 — zwei verschiedene Inserate
   * mit derselben Parser-Meldung galten als „gleicher Fehler 2×“, die Schleife brach ab, der Prüflauf lieferte keinen Stand.
   * Abgebrochen wird nur noch, wenn derselbe Aufruf mit denselben Eingaben wiederholt scheitert.
   */
  private buildErrorSignature(toolResultBlocks: LLMContentBlock[], toolCalls?: Array<{ id: string; name: string; input?: unknown }>): string {
    const aufrufe = new Map((toolCalls ?? []).map(tc => [tc.id, tc]));
    const errors: string[] = [];
    for (const block of toolResultBlocks) {
      if (block.type === 'tool_result' && block.is_error) {
        const tc = aufrufe.get(block.tool_use_id);
        let eingabe = '';
        try { eingabe = tc ? JSON.stringify(tc.input ?? {}).slice(0, 300) : ''; } catch { /* nicht serialisierbar */ }
        errors.push(tc ? `${tc.name}(${eingabe}): ${block.content}` : block.content);
      }
    }
    return errors.length > 0 ? errors.sort().join('|') : '';
  }

  /**
   * Collapse runs of identical tool-error pairs into a single representative pair.
   * When the LLM called the same tool with the same broken input N times in a row,
   * keep only the first pair and replace the rest with a short note.
   * This prevents old error loops from filling the entire context window.
   */
  private collapseRepeatedToolErrors(messages: LLMMessage[]): LLMMessage[] {
    const result: LLMMessage[] = [];
    let i = 0;
    while (i < messages.length) {
      const msg = messages[i];

      // Detect assistant tool_use message
      if (msg.role === 'assistant' && Array.isArray(msg.content) &&
          msg.content.some(b => b.type === 'tool_use')) {
        // Check if next message is a user tool_result with errors
        const next = i + 1 < messages.length ? messages[i + 1] : null;
        if (next && next.role === 'user' && Array.isArray(next.content) &&
            next.content.every(b => b.type === 'tool_result' && b.is_error)) {

          // Build a signature for this error pair
          const sig = this.toolPairSignature(msg, next);

          // Count how many consecutive identical error pairs follow
          let runLength = 1;
          let j = i + 2;
          while (j + 1 < messages.length) {
            const nextAssistant = messages[j];
            const nextUser = messages[j + 1];
            if (nextAssistant.role === 'assistant' && nextUser?.role === 'user' &&
                this.toolPairSignature(nextAssistant, nextUser) === sig) {
              runLength++;
              j += 2;
            } else {
              break;
            }
          }

          if (runLength > 1) {
            // Keep only the first pair + a note about the repetitions.
            // The note is a 'user' message so that we don't create two
            // consecutive 'assistant' turns (Gemini rejects that).
            result.push(msg);
            result.push(next);
            result.push({
              role: 'user',
              content: `[System: The above tool error repeated ${runLength} times with identical input. The loop was aborted.]`,
            });
            i = j; // Skip all repeated pairs
            continue;
          }
        }
      }

      result.push(msg);
      i++;
    }
    return result;
  }

  /**
   * Build a stable signature for a tool_use + tool_result pair for deduplication.
   */
  private toolPairSignature(assistant: LLMMessage, user: LLMMessage): string {
    const toolUses = Array.isArray(assistant.content)
      ? assistant.content.filter(b => b.type === 'tool_use').map(b => `${b.name}:${JSON.stringify(b.input)}`).join(',')
      : '';
    const toolResults = Array.isArray(user.content)
      ? user.content.filter(b => b.type === 'tool_result').map(b => b.content).join(',')
      : '';
    return `${toolUses}|${toolResults}`;
  }

  private async executeToolCallsParallel(
    toolCalls: ToolCall[],
    context: SkillContext,
    onProgress?: ProgressCallback,
    /** v847 — Per-call recording for ChatActions tracking. */
    chatActionRecorder?: (call: import('@alfred/storage').ChatActionSkillCall, result?: { content: string; isError?: boolean }) => void,
  ): Promise<{ blocks: LLMContentBlock[]; attachments: SkillResultAttachment[] }> {
    const allAttachments: SkillResultAttachment[] = [];

    const buildBlock = (
      tc: ToolCall,
      result: { content: string; isError?: boolean; attachments?: SkillResultAttachment[] },
    ): LLMContentBlock => {
      let content = result.content;
      if (result.attachments && result.attachments.length > 0) {
        allAttachments.push(...result.attachments);
        const raus = zuzustellen(result.attachments); // v1470 — „nur fürs Modell“ geht nicht an den User
        if (raus.length) content += `\n\n[${raus.length} Datei(en) werden dem User gesendet: ${raus.map(a => a.fileName).join(', ')}]`;
        const intern = result.attachments.filter(a => a.nurModell);
        if (intern.length) content += `\n\n[Nur für dich, NICHT an den User gesendet: ${intern.map(a => a.fileName).join(', ')} — Bilder siehst du direkt nach den Werkzeugergebnissen]`;
      }
      // Redact sensitive secrets from tool results before sending to LLM
      content = redactSecrets(content);
      content = truncateToolResult(content, tc.name === 'fernzugriff' ? FERNZUGRIFF_MAX_CHARS : MAX_TOOL_RESULT_CHARS); // v1548 (K1) — Fernzugriff: lange Ausgaben (docker ps, smartctl) ganz
      const hinweis = this.werkzeugHinweis?.(tc.name); // v1550 (S4c)
      if (hinweis) content += `\n\n${hinweis}`;
      return {
        type: 'tool_result' as const,
        tool_use_id: tc.id,
        content,
        is_error: result.isError,
      };
    };

    // For single tool call, run directly (no overhead)
    if (toolCalls.length === 1) {
      const tc = toolCalls[0];
      const toolLabel = this.getToolLabel(tc.name, tc.input);
      // v847 — strukturierter Event: tool_call → UI rendert "🔧 Tool: input"
      onProgress?.({ kind: 'tool_call', text: toolLabel, tool: tc.name, toolInput: toolLabel });
      // v847 — track skill-call duration + result for ChatActions
      const callStart = Date.now();
      const result = await this.executeToolCall(tc, context, onProgress);
      if (chatActionRecorder) {
        const action = typeof tc.input === 'object' && tc.input !== null
          ? (tc.input as Record<string, unknown>).action
          : undefined;
        chatActionRecorder({
          skill: tc.name,
          action: typeof action === 'string' ? action : undefined,
          durationMs: Date.now() - callStart,
          success: !result.isError,
          error: result.isError ? result.content.slice(0, 300) : undefined,
          startedAt: callStart,
        }, result);
      }
      // v847 — tool_done/tool_error event nach Skill-Done
      const durationMs = Date.now() - callStart;
      onProgress?.(result.isError
        ? { kind: 'tool_error', text: `${tc.name} fehlgeschlagen`, tool: tc.name, durationMs }
        : { kind: 'tool_done',  text: `${tc.name} fertig`, tool: tc.name, durationMs });
      const block = buildBlock(tc, result);
      return { blocks: [block, ...bildBloeckeAusAnhaengen(await this.werkzeugBilderFuersModell(allAttachments))], attachments: zuzustellen(allAttachments) }; // v1268 — Bilder sieht das Modell; v1470 verkleinert, „nur fürs Modell“ nicht zustellen
    }

    // Multiple tool calls: execute with per-skill concurrency limit
    // This prevents rate-limiting (429) when the LLM fires many calls to the same API
    const MAX_CONCURRENT_PER_SKILL = 3;
    onProgress?.({ kind: 'tool_call', text: `${toolCalls.length} Tools parallel`, toolInput: toolCalls.map(t => t.name).join(', ') });

    // Group by skill name to detect skills that need throttling
    const skillGroups = new Map<string, number[]>();
    for (let i = 0; i < toolCalls.length; i++) {
      const name = toolCalls[i].name;
      let group = skillGroups.get(name);
      if (!group) {
        group = [];
        skillGroups.set(name, group);
      }
      group.push(i);
    }

    // Check if any skill exceeds the concurrency limit
    const needsThrottling = [...skillGroups.values()].some(g => g.length > MAX_CONCURRENT_PER_SKILL);

    let resultMap: Map<number, PromiseSettledResult<{ content: string; isError?: boolean; attachments?: SkillResultAttachment[] }>>;

    // v847 — track each call's duration + result for ChatActions recorder + progress events
    const trackedCall = async (tc: ToolCall) => {
      const callStart = Date.now();
      const toolLabel = this.getToolLabel(tc.name, tc.input);
      onProgress?.({ kind: 'tool_call', text: toolLabel, tool: tc.name, toolInput: toolLabel });
      const result = await this.executeToolCall(tc, context, onProgress);
      const durationMs = Date.now() - callStart;
      if (chatActionRecorder) {
        const action = typeof tc.input === 'object' && tc.input !== null
          ? (tc.input as Record<string, unknown>).action
          : undefined;
        chatActionRecorder({
          skill: tc.name,
          action: typeof action === 'string' ? action : undefined,
          durationMs,
          success: !result.isError,
          error: result.isError ? result.content.slice(0, 300) : undefined,
          startedAt: callStart,
        }, result);
      }
      onProgress?.(result.isError
        ? { kind: 'tool_error', text: `${tc.name} fehlgeschlagen`, tool: tc.name, durationMs }
        : { kind: 'tool_done',  text: `${tc.name} fertig`, tool: tc.name, durationMs });
      return result;
    };

    if (!needsThrottling) {
      // All skills within limit — run everything in parallel
      const settled = await Promise.allSettled(toolCalls.map(trackedCall));
      resultMap = new Map(settled.map((r, i) => [i, r]));
    } else {
      // Throttle: run each skill's calls in batches of MAX_CONCURRENT_PER_SKILL
      // Different skills still run in parallel with each other
      resultMap = new Map();
      const skillPromises = [...skillGroups.entries()].map(async ([_name, indices]) => {
        for (let batch = 0; batch < indices.length; batch += MAX_CONCURRENT_PER_SKILL) {
          const batchIndices = indices.slice(batch, batch + MAX_CONCURRENT_PER_SKILL);
          const settled = await Promise.allSettled(batchIndices.map(idx => trackedCall(toolCalls[idx])));
          for (let j = 0; j < batchIndices.length; j++) {
            resultMap.set(batchIndices[j], settled[j]);
          }
        }
      });
      await Promise.all(skillPromises);
    }

    const blocks = toolCalls.map((tc, i) => {
      const settled = resultMap.get(i)!;
      if (settled.status === 'fulfilled') {
        return buildBlock(tc, settled.value);
      } else {
        return {
          type: 'tool_result' as const,
          tool_use_id: tc.id,
          content: `Tool execution failed: ${settled.reason}`,
          is_error: true,
        };
      }
    });

    return { blocks: [...blocks, ...bildBloeckeAusAnhaengen(await this.werkzeugBilderFuersModell(allAttachments))], attachments: zuzustellen(allAttachments) }; // v1268, v1470
  }

  private async executeToolCall(
    toolCall: ToolCall,
    context: SkillContext,
    onProgress?: ProgressCallback,
  ): Promise<{ content: string; isError?: boolean; attachments?: SkillResultAttachment[] }> {
    // v1964 — unbeaufsichtigte Runde: nur die vom Aufrufer erlaubten Skills, auch wenn das Modell einen anderen Namen nennt (deny by default)
    if (context.unbeaufsichtigt === true && !(context.erlaubteSkills ?? []).includes(toolCall.name)) {
      this.logger.warn({ tool: toolCall.name }, 'v1964 Werkzeug in unbeaufsichtigter Runde gesperrt');
      return { content: `Error: ${toolCall.name} ist in der automatischen Planungsrunde nicht erlaubt`, isError: true };
    }
    // v2039 — Nur-Lese-Runde: auch ein erlaubter Skill darf nur Aktionen aus dem Lese-Katalog (Home Assistant kann sonst schalten)
    if (context.nurLesen === true) {
      const verboten = leseSperre(toolCall.name, toolCall.input);
      if (verboten) {
        this.logger.warn({ tool: toolCall.name, grund: verboten }, 'v2039 Aufruf in der Nur-Lese-Runde gesperrt');
        return { content: `Error: hier ist nur Lesen erlaubt — ${verboten}`, isError: true };
      }
    }
    const skill = this.skillRegistry?.get(toolCall.name);
    if (!skill) {
      this.logger.warn({ tool: toolCall.name }, 'Unknown skill requested');
      return { content: `Error: Unknown tool "${toolCall.name}"`, isError: true };
    }

    // Skill health check — auto-disabled skills are blocked
    if (this.skillHealthTracker) {
      const disabled = await this.skillHealthTracker.isDisabled(toolCall.name);
      if (disabled) {
        const until = disabled.disabledUntil ? new Date(disabled.disabledUntil).toISOString() : 'unknown';
        this.logger.warn(
          { tool: toolCall.name, disabledUntil: until, consecutiveFails: disabled.consecutiveFails },
          'Skill is auto-disabled due to repeated failures',
        );
        return {
          content: `Skill "${toolCall.name}" is temporarily disabled due to repeated failures (${disabled.consecutiveFails} consecutive). Re-enabled at ${until}.`,
          isError: true,
        };
      }
    }

    // Security check
    if (this.securityManager) {
      const evaluation = this.securityManager.evaluate({
        userId: context.userId,
        action: toolCall.name,
        riskLevel: skill.metadata.riskLevel,
        platform: context.platform,
        chatId: context.chatId,
        chatType: context.chatType,
      });

      if (!evaluation.allowed) {
        this.logger.warn(
          { tool: toolCall.name, reason: evaluation.reason, rule: evaluation.matchedRule?.id },
          'Skill execution denied by security rules',
        );
        this.activityLogger?.logSkillExec({
          userId: context.masterUserId ?? context.userId, platform: context.platform, chatId: context.chatId, // v1159 — Activity unter der Master-UUID (Aliase sind nur Logins)
          skillName: toolCall.name, outcome: 'denied', error: evaluation.reason,
          details: redactInputSecrets(toolCall.input as Record<string, unknown>),
        });
        return {
          content: `Access denied: ${evaluation.reason}`,
          isError: true,
        };
      }
    }

    // Execute via sandbox
    if (this.skillSandbox) {
      // For delegate skill: create per-invocation tracker and pass via context
      let tracker: import('@alfred/skills').ActivityTracker | undefined;
      let agentId: string | undefined;
      if (['delegate', 'code_agent'].includes(toolCall.name)) {
        const { ActivityTracker } = await import('@alfred/skills');
        tracker = new ActivityTracker(onProgress);

        // Register so other messages can query the agent's status
        agentId = `agent-${++this.agentIdCounter}`;
        this.activeAgents.set(agentId, {
          chatId: context.chatId,
          task: String(toolCall.input.task ?? '').slice(0, 200),
          tracker,
          startedAt: Date.now(),
        });
      }

      // Pass tracker and onProgress via context
      const execContext = toolCall.name === 'delegate'
        ? { ...context, tracker, onProgress }
        : onProgress
          ? { ...context, onProgress }
          : context;

      const execStart = Date.now();
      try {
        // v1432 — Frage zum Projekt wartet bis ≈2 min auf Claude Code (project_agent sonst 30 s)
        const zeitLimit = toolCall.name === 'project_agent' && (toolCall.input as { action?: unknown }).action === 'projekt_frage' ? 150_000 : undefined;
        const result = await this.skillSandbox.execute(skill, toolCall.input, execContext, zeitLimit, tracker);
        // v610 G7 — persist skill input as activity-log details so downstream
        // reasoning sources (v608 F8 "Recent Deploys", SkillFailureReflector)
        // can actually find host/project/cwd. Secrets are redacted up-front.
        const safeDetails = redactInputSecrets(toolCall.input as Record<string, unknown>);
        this.activityLogger?.logSkillExec({
          userId: context.masterUserId ?? context.userId, platform: context.platform, chatId: context.chatId, // v1159 — Activity unter der Master-UUID (Aliase sind nur Logins)
          skillName: toolCall.name, outcome: result.success ? 'success' : 'error',
          durationMs: Date.now() - execStart, error: result.error,
          details: safeDetails,
        });
        // Record skill health
        if (this.skillHealthTracker) {
          if (result.success) {
            await this.skillHealthTracker.recordSuccess(toolCall.name);
          } else if (result.abgewiesen) {
            // v1744 — Realfall 01.11. (I8b-Beweis): fünf gewollte Abweisungen im Windows-Lese-Käfig schalteten den ganzen Fernzugriff ab
          } else {
            await this.skillHealthTracker.recordFailure(toolCall.name, result.error ?? 'Unknown error');
            // v607 D7 — additionally record per-host failure when the skill
            // operates on a remote host (extracted from common input fields).
            const host = (toolCall.input as Record<string, unknown>)?.host
              ?? (toolCall.input as Record<string, unknown>)?.target_host;
            if (typeof host === 'string' && host.length > 0) {
              const errClass = classifyErrorMessage(result.error ?? 'unknown');
              this.skillHealthTracker.recordHostFailure(
                toolCall.name, host, errClass, (result.error ?? '').slice(0, 200),
              ).catch(() => {});
            }
          }
        }
        // Post-skill reasoning trigger (fire-and-forget)
        if (result.success && this.reasoningEngine && REASONING_TRIGGER_SKILLS.has(toolCall.name)) {
          this.reasoningEngine.triggerOnEvent(
            'skill_completed',
            `Skill "${toolCall.name}" ausgeführt: ${JSON.stringify(toolCall.input).slice(0, 200)}`,
            { skillName: toolCall.name, input: toolCall.input },
          ).catch(() => {});
        }
        let content = result.display ?? (result.success ? JSON.stringify(result.data) : result.error ?? 'Unknown error');
        // HA: annotate node-local skill results with nodeId
        if (this.nodeId !== 'single' && NODE_LOCAL_SKILLS.has(toolCall.name) && result.success) {
          content = `[${this.nodeId}] ${content}`;
        }
        return {
          content,
          isError: !result.success,
          attachments: result.attachments,
        };
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.activityLogger?.logSkillExec({
          userId: context.masterUserId ?? context.userId, platform: context.platform, chatId: context.chatId, // v1159 — Activity unter der Master-UUID (Aliase sind nur Logins)
          skillName: toolCall.name, outcome: 'error',
          durationMs: Date.now() - execStart, error: errorMsg,
          details: redactInputSecrets(toolCall.input as Record<string, unknown>),
        });
        this.skillHealthTracker?.recordFailure(toolCall.name, errorMsg);
        throw err;
      } finally {
        if (agentId) {
          this.activeAgents.delete(agentId);
        }
      }
    }

    // Fallback: direct execution without sandbox
    try {
      const result = await skill.execute(toolCall.input, context);
      if (result.success) {
        this.skillHealthTracker?.recordSuccess(toolCall.name);
      } else {
        this.skillHealthTracker?.recordFailure(toolCall.name, result.error ?? 'Unknown error');
      }
      return {
        content: result.display ?? (result.success ? JSON.stringify(result.data) : result.error ?? 'Unknown error'),
        isError: !result.success,
        attachments: result.attachments,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.skillHealthTracker?.recordFailure(toolCall.name, msg);
      return { content: `Skill execution failed: ${msg}`, isError: true };
    }
  }

  private getToolLabel(toolName: string, input: Record<string, unknown>): string {
    switch (toolName) {
      case 'shell': return `Running: ${String(input.command ?? '').slice(0, 60)}`;
      case 'web_search': return `Searching: ${String(input.query ?? '')}`;
      case 'email': return `Email: ${String(input.action ?? '')}`;
      case 'memory': return `Memory: ${String(input.action ?? '')}`;
      case 'reminder': return `Reminder: ${String(input.action ?? '')}`;
      case 'calculator': return `Calculating...`;
      case 'system_info': return `Getting system info...`;
      case 'delegate': return `Delegating sub-task...`;
      case 'http': return `Fetching: ${String(input.url ?? '').slice(0, 60)}`;
      case 'file': return `File: ${String(input.action ?? '')} ${String(input.path ?? '').slice(0, 50)}`;
      case 'clipboard': return `Clipboard: ${String(input.action ?? '')}`;
      case 'screenshot': return `Taking screenshot...`;
      case 'browser': return `Browser: ${String(input.action ?? '')} ${String(input.url ?? '').slice(0, 50)}`;
      case 'weather': return `Weather: ${String(input.location ?? '')}`;
      case 'note': return `Note: ${String(input.action ?? '')}`;
      case 'profile': return `Profile: ${String(input.action ?? '')}`;
      case 'calendar': return `Calendar: ${String(input.action ?? '')}`;
      case 'background_task': return `Background task: ${String(input.action ?? '')}`;
      case 'scheduled_task': return `Scheduled task: ${String(input.action ?? '')}`;
      case 'cross_platform': return `Cross-platform: ${String(input.action ?? '')}`;
      case 'code_sandbox': return `Running code...`;
      case 'document': return `Document: ${String(input.action ?? '')}`;
      default: return `Using ${toolName}...`;
    }
  }

  /**
   * Build a status block describing currently running delegate agents.
   * Injected into the system prompt so the LLM can answer user questions
   * like "What is the agent doing right now?".
   */
  private buildActiveAgentStatus(): string | undefined {
    if (this.activeAgents.size === 0) return undefined;

    const lines: string[] = ['## Currently running sub-agents'];
    for (const [id, agent] of this.activeAgents) {
      const snapshot = agent.tracker.getSnapshot();
      const elapsedSec = Math.round(snapshot.totalElapsedMs / 1000);
      lines.push(
        `- **${id}**: "${agent.task}"`,
        `  Status: ${agent.tracker.formatStatus()}`,
        `  Running for ${elapsedSec}s | Last activity ${Math.round(snapshot.idleMs / 1000)}s ago`,
      );
    }
    lines.push('');
    lines.push('If the user asks what you or the agent is doing, describe the above status in natural language.');

    return lines.join('\n');
  }

  /**
   * Filter memories by relevance score and cap total token usage.
   * Memories are already sorted by score (highest first) from the retriever.
   */
  private applyMemoryBudget(
    memories: { key: string; value: string; category: string; type?: string; score?: number }[],
  ): typeof memories {
    // Filter by minimum relevance score (only when scores are present)
    const hasScores = memories.some(m => m.score != null && m.score > 0);
    let filtered = memories;
    if (hasScores) {
      filtered = memories.filter(m => (m.score ?? 1) >= MIN_MEMORY_SCORE);
    }

    // Apply token budget: keep highest-scored memories until budget exhausted
    let tokenCount = 0;
    const budgeted: typeof memories = [];
    for (const m of filtered) {
      const memTokens = estimateTokens(`[${m.category}] ${m.key}: ${m.value}`);
      if (tokenCount + memTokens > MEMORY_TOKEN_BUDGET) break;
      tokenCount += memTokens;
      budgeted.push(m);
    }

    if (budgeted.length < memories.length) {
      this.logger.info(
        { original: memories.length, kept: budgeted.length, tokenCount, droppedByScore: memories.length - filtered.length },
        'Memory budget applied',
      );
    }

    return budgeted;
  }

  /**
   * Compress older tool interactions when the tool loop exceeds the context budget.
   * Keeps the last TOOL_LOOP_KEEP_RECENT tool pairs intact and summarizes the rest.
   * Modifies the messages array in-place.
   */
  private compressToolLoop(messages: LLMMessage[], system: string, toolTokens = 0): void {
    const contextWindow = this.llm.getContextWindow();
    const maxInputTokens = Math.floor(contextWindow.maxInputTokens * TOKEN_BUDGET_RATIO);
    const systemTokens = estimateTokens(system) + toolTokens;
    const totalTokens = systemTokens + messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);

    if (totalTokens <= maxInputTokens) return;

    // Find all tool pairs (assistant with tool_use + user with tool_result)
    const toolPairs: { start: number; end: number }[] = [];
    for (let i = 0; i < messages.length - 1; i++) {
      const msg = messages[i];
      const next = messages[i + 1];
      if (msg.role === 'assistant' && Array.isArray(msg.content) &&
          msg.content.some(b => b.type === 'tool_use') &&
          next.role === 'user' && Array.isArray(next.content) &&
          next.content.some(b => b.type === 'tool_result')) {
        toolPairs.push({ start: i, end: i + 1 });
      }
    }

    if (toolPairs.length <= TOOL_LOOP_KEEP_RECENT) return;

    // Compress all but the last TOOL_LOOP_KEEP_RECENT pairs
    const compressUpTo = toolPairs.length - TOOL_LOOP_KEEP_RECENT;
    const toCompress = toolPairs.slice(0, compressUpTo);

    const summaryLines: string[] = [];
    for (const pair of toCompress) {
      const assistantMsg = messages[pair.start];
      const toolNames: string[] = [];
      if (Array.isArray(assistantMsg.content)) {
        for (const block of assistantMsg.content) {
          if (block.type === 'tool_use') toolNames.push(block.name);
        }
      }
      const resultMsg = messages[pair.end];
      let status = 'ok';
      if (Array.isArray(resultMsg.content)) {
        const hasError = resultMsg.content.some(b => b.type === 'tool_result' && b.is_error);
        if (hasError) status = 'error';
      }
      summaryLines.push(`- ${toolNames.join(', ')}: ${status}`);
    }

    // Replace compressed pairs with an assistant+user pair to maintain alternation
    const firstIdx = toCompress[0].start;
    const lastIdx = toCompress[toCompress.length - 1].end;
    const removeCount = lastIdx - firstIdx + 1;

    messages.splice(firstIdx, removeCount,
      { role: 'assistant', content: `[Earlier tool interactions compressed (${toCompress.length} pairs):\n${summaryLines.join('\n')}\n]` },
      { role: 'user', content: '[Context compressed to fit context window. Continue with the current task.]' },
    );

    this.logger.info(
      { compressedPairs: toCompress.length, removedMessages: removeCount - 2 },
      'Compressed tool loop to fit context window',
    );
  }

  /**
   * Trim messages to fit within the LLM's context window.
   * Groups tool_use/tool_result pairs as atomic units so they are never
   * split during trimming. Drops oldest groups first.
   * When messages are trimmed, builds a compact summary of the dropped
   * messages so the LLM retains conversational context.
   */
  private trimToContextWindow(system: string, messages: LLMMessage[], toolTokens = 0, budgetMultiplier = 1.0): LLMMessage[] {
    const contextWindow = this.llm.getContextWindow();
    const maxInputTokens = Math.floor(contextWindow.maxInputTokens * TOKEN_BUDGET_RATIO * budgetMultiplier);

    const systemTokens = estimateTokens(system) + toolTokens;
    // Always keep the latest message (current user input)
    const latestMsg = messages[messages.length - 1];
    const latestTokens = estimateMessageTokens(latestMsg);

    // Reserve tokens for system + latest message + output buffer + summary
    const summaryBudget = 500; // tokens reserved for the trimmed-context summary
    const reservedTokens = systemTokens + latestTokens + 200 + summaryBudget;
    let availableTokens = maxInputTokens - reservedTokens;

    if (availableTokens <= 0) {
      // Even a single message barely fits — just send the latest
      this.logger.warn({ maxInputTokens, systemTokens, latestTokens }, 'Context window very tight, sending only latest message');
      return [latestMsg];
    }

    // Group history into atomic units (tool_use + tool_result stay together)
    const history = messages.slice(0, -1);
    const groups = this.groupToolPairs(history);

    // Walk backwards through groups, keeping the most recent that fit
    const keptGroups: LLMMessage[][] = [];
    for (let i = groups.length - 1; i >= 0; i--) {
      const groupTokens = groups[i].reduce((sum, msg) => sum + estimateMessageTokens(msg), 0);
      if (groupTokens > availableTokens) break;
      availableTokens -= groupTokens;
      keptGroups.unshift(groups[i]);
    }

    const keptMessages = keptGroups.flat();
    const trimmedCount = history.length - keptMessages.length;

    if (trimmedCount > 0) {
      this.logger.info(
        { trimmedCount, totalMessages: messages.length, maxInputTokens },
        'Trimmed conversation history to fit context window',
      );

      // Build a compact summary of the trimmed (dropped) messages
      const droppedMessages = history.slice(0, history.length - keptMessages.length);
      const summary = this.summarizeTrimmedMessages(droppedMessages);

      // Use 'user' role for the summary so it never creates consecutive
      // same-role turns with the first kept message (which may be 'assistant').
      keptMessages.unshift({
        role: 'user',
        content: `[Earlier conversation summary — ${trimmedCount} messages were trimmed to fit the context window:\n${summary}\n\nThe conversation continues below with the most recent messages.]`,
      });
    }

    keptMessages.push(latestMsg);

    // Final sanitization pass: trimming can skip groups and create new orphaned
    // tool_use/tool_result blocks. Re-sanitize to ensure sequential pairing.
    return this.promptBuilder.sanitizeToolMessages(keptMessages);
  }

  /**
   * Build a compact text summary of messages that were trimmed from history.
   * Extracts the key topics, user requests, and assistant actions so the LLM
   * retains conversational context without needing the full messages.
   */
  private summarizeTrimmedMessages(messages: LLMMessage[]): string {
    const lines: string[] = [];
    for (const msg of messages) {
      const text = this.extractMessageText(msg);
      if (!text) continue;

      // Truncate long messages to keep the summary compact
      const truncated = text.length > 150 ? text.slice(0, 150) + '...' : text;
      const prefix = msg.role === 'user' ? 'User' : 'Assistant';
      lines.push(`- ${prefix}: ${truncated}`);

      // Also note tool usage without the full result
      if (msg.role === 'assistant' && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block.type === 'tool_use') {
            const inputSummary = JSON.stringify(block.input).slice(0, 80);
            lines.push(`  → Tool: ${block.name}(${inputSummary})`);
          }
        }
      }
    }

    // Cap the summary to avoid using too many tokens itself
    const MAX_SUMMARY_LINES = 40;
    if (lines.length > MAX_SUMMARY_LINES) {
      const kept = lines.slice(0, MAX_SUMMARY_LINES);
      kept.push(`  ... and ${lines.length - MAX_SUMMARY_LINES} more interactions`);
      return kept.join('\n');
    }
    return lines.join('\n');
  }

  /**
   * Extract the plain text content from an LLM message, ignoring tool blocks.
   */
  private extractMessageText(msg: LLMMessage): string {
    if (typeof msg.content === 'string') return msg.content;
    if (!Array.isArray(msg.content)) return '';
    const texts: string[] = [];
    for (const block of msg.content) {
      if (block.type === 'text' && block.text) {
        texts.push(block.text);
      }
    }
    return texts.join(' ');
  }

  /**
   * Group messages so that tool_use (assistant) + tool_result (user) pairs
   * are treated as atomic units that are never split during trimming.
   */
  private groupToolPairs(messages: LLMMessage[]): LLMMessage[][] {
    const groups: LLMMessage[][] = [];
    let i = 0;
    while (i < messages.length) {
      const msg = messages[i];
      if (msg.role === 'assistant' && Array.isArray(msg.content) && msg.content.some(b => b.type === 'tool_use')) {
        const group = [msg];
        // Look ahead for the matching tool_result user message
        if (i + 1 < messages.length && messages[i + 1].role === 'user') {
          const next = messages[i + 1];
          if (Array.isArray(next.content) && next.content.some(b => b.type === 'tool_result')) {
            group.push(next);
            i += 2;
            groups.push(group);
            continue;
          }
        }
        // Orphaned tool_use with no matching tool_result: include the next user message in the group if present
        if (group.length === 1 && i + 1 < messages.length && messages[i + 1].role === 'user') {
          group.push(messages[i + 1]);
          i += 2;
          groups.push(group);
          continue;
        }
        groups.push(group);
        i++;
      } else {
        groups.push([msg]);
        i++;
      }
    }
    return groups;
  }

  /**
   * Build the user content for the LLM request.
   * Handles images (as vision blocks), audio (transcribed via Whisper),
   * documents/files (saved to inbox), and plain text.
   */
  /**
   * v657 — Baut einen kurzen Reply-Kontext-Prefix für den User-Prompt.
   * Wenn die Eingabe ein Reply auf eine andere Nachricht ist (Telegram, später WebUI),
   * sieht der LLM die Vorgängernachricht damit er kontextkohärent antwortet.
   * Format:
   *   [User antwortet auf Nachricht von <Name>: "<Text auf 300 Chars geclipt>"]
   *   <eigentlicher User-Text>
   */
  private buildReplyContextPrefix(message: NormalizedMessage): string {
    if (!message.replyToText || message.replyToText.trim().length === 0) return '';
    const from = message.replyToFrom?.trim() || 'vorherige Nachricht';
    // v884 — Kappe 300 → 1500: bei 300 wurden lange Bot-Nachrichten (z.B.
    // Options-/Frage-Listen "1… 2… 3…") abgeschnitten, sodass der LLM den Bezug
    // einer Antwort wie "ok mach es so" nicht auflösen konnte. Newlines erhalten,
    // damit nummerierte Optionen lesbar bleiben.
    const CAP = 1500;
    const raw = message.replyToText.slice(0, CAP).replace(/[ \t]+/g, ' ').trim();
    if (raw.length === 0) return '';
    return `[Der User ANTWORTET DIREKT auf folgende vorherige Nachricht von ${from} — beziehe dich konkret darauf:\n"${raw}${message.replyToText.length > CAP ? '…' : ''}"]\n\n`;
  }

  /** v1470 — Werkzeugbilder auf die Grenze verkleinern (vorher fielen Bilder über 2 MB weg). Andere Anhänge bleiben unverändert. */
  private async werkzeugBilderFuersModell(anhaenge: SkillResultAttachment[]): Promise<SkillResultAttachment[]> {
    const aus: SkillResultAttachment[] = [];
    for (const a of anhaenge) {
      if (!/^image\//i.test(a.mimeType ?? '') || !a.data) { aus.push(a); continue; }
      const b = await bildFuersModell(a.data, a.mimeType, WERKZEUG_BILD_MAX_BYTES);
      if (b) aus.push({ ...a, data: b.data, mimeType: b.mimeType });
      else this.logger.info({ fileName: a.fileName, size: a.data.length }, 'v1470 Werkzeugbild nicht verwendbar (zu groß)');
    }
    return aus;
  }

  private async buildUserContent(
    message: NormalizedMessage,
    onProgress?: ProgressCallback,
    ablageUserId?: string,
  ): Promise<string | LLMContentBlock[]> {
    const attachments = message.attachments?.filter(a => a.data) ?? [];

    // v657 — Reply-Kontext (z.B. Telegram-reply): den User-Prompt mit dem
    // referenzierten Text annotieren damit der LLM versteht worauf der User reagiert.
    const replyPrefix = this.buildReplyContextPrefix(message);

    if (attachments.length === 0) {
      return replyPrefix + message.text;
    }

    const blocks: LLMContentBlock[] = [];

    // Process attachments
    for (const attachment of attachments) {
      if (attachment.type === 'image' && attachment.data) {
        // v1470 — auf lange Kante 2000 px / 5 MB verkleinern statt große Bilder wegfallen zu lassen
        const bild = await bildFuersModell(attachment.data, attachment.mimeType ?? 'image/jpeg', NACHRICHT_BILD_MAX_BYTES);
        if (!bild) {
          blocks.push({ type: 'text', text: `[Bild „${attachment.fileName ?? 'Bild'}“ (${this.formatBytes(attachment.data.length)}) konnte nicht für dich aufbereitet werden — zu groß.]` });
          this.logger.info({ size: attachment.data.length }, 'v1470 Nachrichtenbild nicht verwendbar');
          continue;
        }
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: bild.mimeType,
            data: bild.data.toString('base64'),
          },
        });
        this.logger.info({ mimeType: bild.mimeType, size: attachment.data.length, gesendet: bild.data.length, verkleinert: bild.verkleinert }, 'Image attached to LLM request');
      } else if (attachment.type === 'audio' && attachment.data) {
        // Transcribe audio via Whisper
        if (this.speechTranscriber) {
          onProgress?.('Transcribing voice...');
          try {
            const transcript = await this.speechTranscriber.transcribe(
              attachment.data,
              attachment.mimeType ?? 'audio/ogg',
            );
            const label = message.text === '[Voice message]' ? '' : `${message.text}\n\n`;
            blocks.push({
              type: 'text',
              text: `${label}[Voice transcript]: ${transcript}\n[Note: The original audio file is available as attachment for skills that need it, e.g. voice.create_voice]`,
            });
            this.logger.info({ transcriptLength: transcript.length }, 'Voice message transcribed');
            if (attachments.length === 1) {
              return blocks.length === 1 ? blocks[0].type === 'text' ? (blocks[0] as { type: 'text'; text: string }).text : blocks : blocks;
            }
          } catch (err) {
            this.logger.error({ err }, 'Voice transcription failed');
            blocks.push({
              type: 'text',
              text: '[Voice message could not be transcribed]',
            });
          }
        } else {
          blocks.push({
            type: 'text',
            text: '[Voice message received but speech-to-text is not configured. Add speech config to enable transcription.]',
          });
        }
      } else if ((attachment.type === 'document' || attachment.type === 'video' || attachment.type === 'other') && attachment.data) {
        // Save file to inbox and tell the LLM about it
        // v1473 — Dokumente unter der Master-UUID ablegen (vorher Plattform-ID, z. B. Telegram-Chat: read_store/send des Owners fanden sie nicht)
        const savedPath = await this.saveToInbox(attachment, ablageUserId ?? message.userId);
        if (savedPath) {
          const isTextFile = this.isTextMimeType(attachment.mimeType);
          const storageBackend = this.fileStore?.backend ?? 'local';
          const isCloudStore = storageBackend === 's3' || storageBackend === 'nfs';
          const savedToLabel = isCloudStore
            ? `[Saved to FileStore (${storageBackend}): key="${savedPath}". Use file skill with action "read_store" or "send" to access it. Do NOT use local file paths.]`
            : `[Saved to: ${savedPath}]`;
          let fileNote = `[File received: "${attachment.fileName ?? 'unknown'}" (${this.formatBytes(attachment.data.length)}, ${attachment.mimeType ?? 'unknown type'})]\n${savedToLabel}`;

          // For text-based files, include the content inline
          if (isTextFile && attachment.data.length <= MAX_INLINE_FILE_SIZE) {
            const textContent = attachment.data.toString('utf-8');
            fileNote += `\n[File content]:\n${textContent}`;
          }

          // Auto-ingest documents for RAG search
          if (this.documentProcessor && this.isIngestable(attachment.mimeType)) {
            try {
              const result = await this.documentProcessor.ingest(
                ablageUserId ?? message.userId, // v1475 — Master-UUID (vorher Plattform-ID: Dokument in Liste/Lesen/Web unsichtbar)
                savedPath,
                attachment.fileName ?? 'unknown',
                attachment.mimeType ?? 'application/octet-stream',
                attachment.data, // Pass raw data so DocumentProcessor doesn't need local fs access
              );
              if (result.existing) {
                // Remove duplicate file from inbox
                if (this.fileStore) {
                  this.fileStore.delete(savedPath).catch(() => {});
                } else {
                  try { fs.unlinkSync(savedPath); } catch { /* ignore */ }
                }
                fileNote = `[File received: "${attachment.fileName ?? 'unknown'}" (duplicate, not saved again)]\n[IMPORTANT: This document is already indexed (${result.chunkCount} chunks). To read or answer questions about it, use the "document" skill with action "search" and a relevant query. Do NOT use shell/file tools to read the PDF.]`;
              } else {
                fileNote += `\n[IMPORTANT: Document has been indexed (${result.chunkCount} chunks). To read or answer questions about it, use the "document" skill with action "search" and a relevant query. Do NOT use shell/file tools to read the PDF.]`;
              }
            } catch (err) {
              this.logger.warn({ err, fileName: attachment.fileName }, 'Auto-ingest failed');
            }
          }

          blocks.push({ type: 'text', text: fileNote });
          this.logger.info({ fileName: attachment.fileName, savedPath, size: attachment.data.length }, 'File saved to inbox');
        }
      }
    }

    // Add the text content — skip synthetic platform labels (e.g. "[Document: file.pdf]", "[Photo]")
    const isSynthetic = this.isSyntheticLabel(message.text);
    if (message.text && !isSynthetic) {
      // v657 — Reply-Kontext auch hier voranstellen falls vorhanden
      blocks.push({ type: 'text', text: replyPrefix + message.text });
    }

    // Fallbacks when no real user text is present
    const hasTextBlock = blocks.some(b => b.type === 'text');
    if (blocks.some(b => b.type === 'image') && !hasTextBlock) {
      blocks.push({ type: 'text', text: 'Der Owner hat ein Bild ohne Text geschickt. Beschreibe kurz auf Deutsch, was darauf zu sehen ist, und beziehe dich auf das bisherige Gespräch, falls es dazu passt.' }); // v1467 — Deutsch statt englischer Vorgabe
    } else if (isSynthetic && blocks.some(b => b.type === 'text' && (b as { text: string }).text.startsWith('[File received:'))) {
      // File sent without any accompanying text.
      const hasIndexedDoc = blocks.some(b => b.type === 'text' && (b as { text: string }).text.includes('document is already indexed'));
      const hasNewDoc = blocks.some(b => b.type === 'text' && (b as { text: string }).text.includes('Document has been indexed'));
      if (hasIndexedDoc || hasNewDoc) {
        // Document was auto-ingested — tell the LLM it's ready for search
        blocks.push({ type: 'text', text: 'The user sent this document. It has been automatically indexed. Acknowledge receipt and tell the user the document is ready — they can ask questions about its content anytime.' });
      } else {
        // Non-ingestable file — ask the user what they want.
        blocks.push({ type: 'text', text: 'The user sent this file without any instructions. Ask them what they would like you to do with it. Do NOT take any other actions, do NOT use any tools, and do NOT act on conversation history or memories. ONLY ask what the user wants.' });
      }
    } else if (blocks.length === 0) {
      blocks.push({ type: 'text', text: message.text || '(empty message)' });
    }

    return blocks;
  }

  /**
   * Check if a message text is a synthetic platform label (e.g. "[Document: file.pdf]", "[Photo]")
   * rather than real user-typed text. These labels are generated by messaging adapters
   * when the user sends media without a caption.
   */
  private isSyntheticLabel(text: string | undefined): boolean {
    if (!text) return true;
    const prefixes = ['[Photo', '[Voice message', '[Video', '[Document', '[File', '[Sticker', '[Audio', '[Album', '[Foto', '[Sprachnachricht', '[Dokument', '[Datei'];
    return prefixes.some(p => text.startsWith(p));
  }

  /**
   * Save an attachment to the inbox directory.
   * Returns the saved file path, or undefined on failure.
   */
  private async saveToInbox(attachment: Attachment, userId?: string): Promise<string | undefined> {
    if (!attachment.data) return undefined;

    const safeUserId = (userId ?? 'default').replace(/[<>:"/\\|?*]/g, '_').slice(0, 50);
    const originalName = attachment.fileName ?? `file_${new Date().toISOString().replace(/[:.]/g, '-')}`;

    // Use FileStore if available (supports S3/NFS for HA)
    if (this.fileStore) {
      try {
        const stored = await this.fileStore.save(safeUserId, originalName, attachment.data);
        return stored.key;
      } catch (err) {
        this.logger.error({ err }, 'Failed to save file via FileStore');
        return undefined;
      }
    }

    // Fallback: local filesystem (single-instance)
    const baseInbox = this.inboxPath ?? path.resolve('./data/inbox');
    const inboxDir = path.join(baseInbox, safeUserId);
    try {
      fs.mkdirSync(inboxDir, { recursive: true });
    } catch {
      this.logger.error({ inboxDir }, 'Cannot create inbox directory');
      return undefined;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeName = originalName.replace(/[<>:"/\\|?*]/g, '_');
    const fileName = `${timestamp}_${safeName}`;
    const filePath = path.join(inboxDir, fileName);

    try {
      fs.writeFileSync(filePath, attachment.data);
      return filePath;
    } catch (err) {
      this.logger.error({ err, filePath }, 'Failed to save file to inbox');
      return undefined;
    }
  }

  private isIngestable(mimeType?: string): boolean {
    if (!mimeType) return false;
    const ingestable = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/msword',
      'text/plain', 'text/csv', 'text/markdown', 'text/html',
      'application/json', 'application/xml',
    ];
    return ingestable.includes(mimeType) || mimeType.startsWith('text/');
  }

  private isTextMimeType(mimeType?: string): boolean {
    if (!mimeType) return false;
    const textTypes = [
      'text/', 'application/json', 'application/xml', 'application/javascript',
      'application/typescript', 'application/x-yaml', 'application/yaml',
      'application/toml', 'application/x-sh', 'application/sql',
      'application/csv', 'application/x-csv',
    ];
    return textTypes.some(t => mimeType.startsWith(t));
  }

  private formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}

/** v2039 — Grund, warum ein Aufruf in der Nur-Lese-Runde gesperrt ist, sonst null; unbekannte Skills und Aktionen sind gesperrt */
export function leseSperre(werkzeug: string, eingabe: unknown): string | null {
  const p = (eingabe && typeof eingabe === 'object' ? eingabe : {}) as Record<string, unknown>;
  return pruefeSchritt(werkzeug, typeof p.action === 'string' ? p.action : werkzeug === 'weather' ? 'aktuell' : '', p);
}

/** v1723 — nur Owner-Fäden werden serialisiert (dort arbeiten Bestätigungs-Fortsetzungen und neue Aufträge am selben Gegenstand) */
export const FADEN_WARTE_MS = 15 * 60_000;
export function fadenSperrePflicht(chatId: string | undefined): boolean {
  return typeof chatId === 'string' && chatId.startsWith('owner:faden:');
}

/** Spec Stufe ultra U4 — Auslöser der letzten Antwort für die App-Anzeige „Modell · Gründlichkeit · Auslöser“ (nur bei ultra). */
export function ultraAnzeige(metadata: Record<string, unknown> | undefined): { grund?: string; grundText?: string } {
  if (metadata?.tier !== 'ultra') return {};
  const grund = typeof metadata.ultraGrund === 'string' && metadata.ultraGrund ? metadata.ultraGrund : 'ausdrücklich';
  return { grund, grundText: ausloeserText(grund) };
}

/** v1724 K1b — Werkzeugreihe eines Gesprächs: bisherige (noch zulässige) in alter Reihenfolge, neue gewählte hinten angehängt */
export const WERKZEUG_RUHE_MS = 2 * 3_600_000;
/** v2029 — gespeicherte Reihe lesen; Unlesbares zählt als keine */
export function werkzeugReiheAusText(t: string | undefined): { namen: string[]; zuletzt: number } | undefined {
  if (!t) return undefined;
  try {
    const j = JSON.parse(t) as { namen?: unknown; zuletzt?: unknown };
    if (!Array.isArray(j.namen) || !j.namen.every(n => typeof n === 'string') || typeof j.zuletzt !== 'number') return undefined;
    return { namen: j.namen as string[], zuletzt: j.zuletzt };
  } catch { return undefined; }
}
/**
 * v2029 — ab diesem Anteil aller zulässigen Werkzeuge holt eine Erweiterung gleich alle übrigen dazu. Messung 24.12.: der Infra-Faden wuchs
 * nach jeder Pause in Einzelschritten (43, 52, 57, 59, 60, 63 … 100 Werkzeuge); jede Erweiterung verwarf den ganzen Cache (~0,35 $).
 */
export const WERKZEUG_VOLL_AB = 1 / 3;
export function stabileReihe<T extends { name: string }>(vorher: { namen: string[]; zuletzt: number } | undefined, gewaehlt: T[], zulaessig: T[], jetzt: number): T[] {
  if (!vorher || jetzt - vorher.zuletzt > WERKZEUG_RUHE_MS) return gewaehlt;
  const nachName = new Map(zulaessig.map(m => [m.name, m] as const));
  for (const m of gewaehlt) if (!nachName.has(m.name)) nachName.set(m.name, m);
  const aus: T[] = []; const drin = new Set<string>();
  for (const n of vorher.namen) { const m = nachName.get(n); if (m && !drin.has(n)) { aus.push(m); drin.add(n); } }
  const bisher = aus.length;
  for (const m of gewaehlt) if (!drin.has(m.name)) { aus.push(m); drin.add(m.name); }
  if (aus.length > bisher && bisher >= zulaessig.length * WERKZEUG_VOLL_AB) for (const m of zulaessig) if (!drin.has(m.name)) { aus.push(m); drin.add(m.name); }
  return aus;
}
