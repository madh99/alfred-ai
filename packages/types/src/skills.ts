import type { RiskLevel } from './security.js';

export type SkillCategory =
  | 'core'           // memory, profile, configure, delegate — always included
  | 'productivity'   // todo, note, reminder, calendar, contacts, email
  | 'information'    // web_search, weather, calculator, system_info
  | 'media'          // tts, screenshot, clipboard, browser
  | 'automation'     // background_task, scheduled_task, shell, code_sandbox, code_agent
  | 'files'          // file, document, http
  | 'infrastructure' // proxmox, unifi, homeassistant, docker
  | 'identity'       // cross_platform
  | 'mcp';           // MCP-based skills

export interface SkillMetadata {
  name: string;
  description: string;
  riskLevel: RiskLevel;
  version: string;
  inputSchema: Record<string, unknown>;
  /** Custom timeout in ms. Skills that make LLM calls (e.g. delegate) need more time. */
  timeoutMs?: number;
  /**
   * v848 — Inactivity-Threshold (ms) für SkillSandbox.executeWithTracker.
   *
   * Default 120_000 (2 min): wenn der ActivityTracker 2 Min keinen ping vom
   * Skill bekommt, wird der Skill als hängend betrachtet und abgebrochen.
   *
   * Long-running CLI-Agents (code_agent, project_agent) können intern
   * minutenlange Operationen haben (LLM-Generierung, npm install, Test-Suite)
   * ohne stdout. Der 2-min-Default brach diese Skills unfair ab obwohl sie
   * weiter aktiv arbeiten. Empirisch: 640 s Lauf wurde nach 2:10 idle
   * gekillt, aber claude-code completed 2 Min später erfolgreich (zu spät —
   * Promise war schon mit failure resolved).
   *
   * Long-running Skills setzen 600_000 (10 min); andere bleiben beim Default.
   */
  inactivityThresholdMs?: number;
  /**
   * v853 — Optionaler absoluter Hard-Cap (ms) für SkillSandbox.executeWithTracker.
   *
   * **Default: undefined → kein Hard-Cap.** Activity-Tracking (inactivityThresholdMs)
   * ist die primäre Schutzlinie. Solange der Skill aktiv ist, läuft er weiter.
   *
   * Hintergrund: bis v852 lag hier ein hart-codierter 20-min-`safetyTimer`
   * über der activity-aware Logik der mit deren "extending"-Verhalten in
   * Konflikt stand. Bei code_agent/project_agent-Runs > 20 min wurde der
   * Skill abgewürgt OBWOHL er fleißig pingte. Default ist jetzt: kein Cap.
   *
   * Setze nur dann einen Wert, wenn der Skill explizit nach X Zeit abgebrochen
   * werden soll (z.B. teure External-API-Skills mit Cost-Ceiling). Bei CLI-
   * Agents (code_agent, project_agent) bleibt undefined — die haben interne
   * Process-Spawn-Caps in agent-executor.ts (`ABSOLUTE_CAP_MS`).
   */
  maxTotalTimeMs?: number;
  /** Skill category for context-based filtering. Defaults to 'core' if omitted. */
  category?: SkillCategory;
}

export interface SkillContext {
  userId: string;
  chatId: string;
  chatType?: string;
  platform: string;
  conversationId: string;
  /** Resolved cross-platform master user ID (internal DB UUID of the linked master).
   *  Falls back to userId when accounts are not linked. Use this for data storage
   *  (memories, notes, embeddings) so linked accounts share data. */
  masterUserId?: string;
  /** All platform user IDs for linked accounts (e.g. ["5060785419", "@user:matrix.org"]).
   *  Used to find data stored under any linked platform ID (backward compat). */
  linkedPlatformUserIds?: string[];
  /** User timezone (from profile) or server timezone as fallback. */
  timezone?: string;
  /** Alfred user role (admin/user/family/guest). Undefined = unregistered. */
  userRole?: string;
  /** Rolle, nach der die Pipeline die Werkzeugliste gefiltert hat (inkl. Owner-Fallback „admin“). Nur für die Anzeige der
   *  Hilfe — Zugriffsprüfungen in Skills bleiben bei userRole/alfredUserId. */
  werkzeugRolle?: string;
  /** Alfred user ID (internal UUID from alfred_users table). */
  alfredUserId?: string;
  /** Resolver for per-user service configs (email, bmw, calendar etc.). */
  userServiceResolver?: {
    getServiceConfig(alfredUserId: string | undefined, serviceType: string, serviceName?: string): Promise<Record<string, unknown> | null>;
    getUserServices(alfredUserId: string | undefined, serviceType?: string): Promise<Array<{ serviceType: string; serviceName: string; config: Record<string, unknown> }>>;
    saveServiceConfig(alfredUserId: string, serviceType: string, serviceName: string, config: Record<string, unknown>): Promise<void>;
    removeServiceConfig(alfredUserId: string, serviceType: string, serviceName: string): Promise<boolean>;
    /** v1315 — Skill meldet, dass ein eingerichteter Dienst nicht nutzbar ist (grund) oder wieder geht (null); wird Befund im Lebenszeichen. */
    meldeStoerung?(serviceType: string, serviceName: string, grund: string | null): void;
  };
  /** HA cluster node ID (set when cluster.enabled). */
  nodeId?: string;
  /** I5 — Aufruf als Schritt eines freigegebenen Changes (nur der Change-Motor setzt das) */
  ausChange?: boolean;
  /** v1695 (K5) — Aufruf aus einem Unteragenten (delegate): Skills können Aktionen dem Hauptgespräch vorbehalten */
  unteragent?: boolean;
  /** v1964 (Schwachstellen A2) — unbeaufsichtigte Runde ohne Owner-Nachricht: Skills erlauben nur Lesen und Planen, nichts Ausführendes */
  unbeaufsichtigt?: boolean;
  /** v1964 — in einer unbeaufsichtigten Runde die einzigen ausführbaren Skills (Pipeline prüft beim Aufruf, deny by default) */
  erlaubteSkills?: string[];
  /** v2039 — nur Leseaktionen aus dem Lese-Katalog (Pipeline prüft jeden Aufruf, deny by default) */
  nurLesen?: boolean;
  /** Whether HA cluster mode is active. */
  clusterEnabled?: boolean;
  /** Audio/image attachments from the current message (e.g. voice messages, photos). */
  messageAttachments?: Array<{ type: string; mimeType: string; data: Buffer }>;
  /** ActivityTracker instance (avoid circular dep with skills package). */
  tracker?: unknown;
  /** Progress callback for reporting status updates. */
  onProgress?: (status: string) => void;
  /** Iteration callback for checkpoint support in persistent agents.
   *  Called by DelegateSkill after each tool-use iteration. */
  onIteration?: (data: { iteration: number; maxIterations: number; messages: unknown[]; dataStore?: Record<string, string> }) => void;
  /** Saved checkpoint state for resuming a persistent agent from where it left off.
   *  When set, DelegateSkill restores conversation history, iteration counter, and data store. */
  resumeState?: {
    conversationHistory: unknown[];
    currentIteration: number;
    totalIterations: number;
    dataStore?: Record<string, string>;
  };
  /** AbortSignal for cooperative cancellation (e.g. pause). */
  abortSignal?: AbortSignal;
  /** v1432 — Zusatz zur Antwort dieses Zugs (Pipeline): Quellenzeilen darunter; `ausstehend` ersetzt die Antwort durch einen festen Satz */
  antwortZusatz?: { quellen: string[]; ausstehend?: string; /** v1544 — ganze Abschnitte (erste Zeile = Überschrift), wörtlich angehängt, wenn die Antwort sie nicht enthält */ nachsaetze?: string[]; /** v1971 — erst am Ende der Runde ausgewertet (z. B. Change-Status, der sich während der Runde geändert hat); undefined = nichts anhängen */ endstand?: Array<() => Promise<string | undefined>> };
  /** v1498 — Wortlaut der Nachricht, auf die das Modell gerade antwortet (z. B. Titel einer Projektfrage in den Worten des Owners). */
  anfrageText?: string;
  /** v1490 — nach der Freigabe: die Sitzung, aus der die Anfrage kam (die Ausführung selbst läuft im Chat der Bestätigung) */
  herkunftNachFreigabe?: { chatId: string; platform: string; userId?: string };
  /** v890 — Per-Turn-CLI-Override aus dem Projekt-Chat-Picker. Wenn gesetzt,
   *  nutzen project_agent/code_agent DIESE CLI statt input.agent/agents[0].
   *  Nur der Projekt-Chat setzt ihn (er kennt das Projekt + dessen agentStrategy);
   *  bei allgemeinen code_agent-Aufrufen ohne Projekt bleibt er undefined → altes
   *  Verhalten. Überschreibt AUSSCHLIESSLICH die CLI-Wahl, nie ob/welcher Run-Typ
   *  (project_agent vs. code_agent) gestartet wird — das entscheidet weiterhin das LLM. */
  forcedCodeAgent?: string;
  /** v890 — Menschlicher Vermerk zur CLI-Auflösung (z.B. Ausweichen bei Busy), den
   *  die Skill beim tatsächlichen Start in den Live-Output/Progress schreibt. */
  forcedCodeAgentNote?: string;
  /** FileStore for cloud-backed file operations (S3/NFS). Undefined in single-instance local mode. */
  fileStore?: {
    readonly backend: string;
    read(key: string, requestingUserId?: string): Promise<Buffer>;
    save(userId: string, fileName: string, data: Buffer): Promise<{ key: string; fileName: string; userId: string; size: number; createdAt: string }>;
    list(userId: string): Promise<Array<{ key: string; fileName: string; userId: string; size: number; createdAt: string }>>;
    delete(key: string, requestingUserId?: string): Promise<boolean>;
    exists(key: string): Promise<boolean>;
  };
}

export interface SkillResultAttachment {
  fileName: string;
  data: Buffer;
  mimeType: string;
  /** v1470 — nur fürs Modell (z. B. read_store-Bild): wird nicht zugestellt und nicht abgelegt. */
  nurModell?: boolean;
}

export interface SkillResult {
  success: boolean;
  data?: unknown;
  error?: string;
  /** v1744 — bewusste Abweisung durch Regeln (Leseliste, Käfig, nie erlaubt) — kein Ausfall: zählt nicht für den Schutzschalter */
  abgewiesen?: boolean;
  display?: string;
  attachments?: SkillResultAttachment[];
}

export interface SkillHealth {
  skillName: string;
  successCount: number;
  failCount: number;
  consecutiveFails: number;
  lastError?: string;
  lastErrorAt?: string;
  disabledUntil?: string;
  updatedAt: string;
}
