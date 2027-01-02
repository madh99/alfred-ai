import { z } from 'zod';

export const TelegramConfigSchema = z.object({
  token: z.string().optional(),
  enabled: z.boolean(),
});

export const DiscordConfigSchema = z.object({
  token: z.string().optional(),
  enabled: z.boolean(),
});

export const WhatsAppConfigSchema = z.object({
  enabled: z.boolean(),
  dataPath: z.string(),
});

export const MatrixConfigSchema = z.object({
  homeserverUrl: z.string(),
  accessToken: z.string().optional(),
  userId: z.string().optional(),
  enabled: z.boolean(),
});

export const SignalConfigSchema = z.object({
  apiUrl: z.string(),
  phoneNumber: z.string().optional(),
  enabled: z.boolean(),
});

export const StorageConfigSchema = z.object({
  path: z.string(),
  backend: z.enum(['sqlite', 'postgres']).optional(),
  connectionString: z.string().optional(),
});

export const LogFileConfigSchema = z.object({
  enabled: z.coerce.boolean().optional(),
  path: z.string().optional(),
  maxSize: z.string().optional(),
  maxFiles: z.coerce.number().optional(),
  frequency: z.enum(['daily', 'hourly']).nullable().optional(),
});

export const LoggerConfigSchema = z.object({
  level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  pretty: z.boolean(),
  auditLogPath: z.string().optional(),
  file: LogFileConfigSchema.optional(),
});

export const ModerationConfigSchema = z.object({
  enabled: z.boolean().optional(),
  provider: z.enum(['mistral', 'openai']).optional(),
  model: z.string().optional(),
});

export const SecurityConfigSchema = z.object({
  rulesPath: z.string(),
  defaultEffect: z.enum(['allow', 'deny']),
  ownerUserId: z.string().optional(),
  envEncryptionKey: z.string().optional(),
  moderation: ModerationConfigSchema.optional(),
});

export const LLMProviderConfigSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'openrouter', 'ollama', 'openwebui', 'google', 'mistral']),
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string(),
  temperature: z.number().optional(),
  maxTokens: z.number().optional(),
});

export const MultiModelConfigSchema = z.object({
  default: LLMProviderConfigSchema,
  strong: LLMProviderConfigSchema.optional(),
  // v1922 (Spec Stufe ultra) — oberhalb von strong, nur auf Auslöser; nicht konfiguriert → strong
  ultra: LLMProviderConfigSchema.optional(),
  // v2008 — Ersatz für ultra (anderer Anbieter); nur in der Ausfallkette, nie direkt geroutet
  ultra_fallback: LLMProviderConfigSchema.optional(),
  // v979 — hochwertige Serienproduktion (Studio-Texte u.ä.): Qualität über
  // fast, Kosten unter strong; nicht konfiguriert → Router nutzt default
  medium: LLMProviderConfigSchema.optional(),
  fast: LLMProviderConfigSchema.optional(),
  embeddings: LLMProviderConfigSchema.optional(),
  local: LLMProviderConfigSchema.optional(),
  // v868 — Notfall-Provider ans Ende der Fallback-Kette (z.B. Mistral)
  fallback: LLMProviderConfigSchema.optional(),
  // v1205 — Kostenwächter: Tagesbudget in USD (ENV ALFRED_LLM_TAGESBUDGET_USD)
  tagesbudgetUsd: z.number().positive().optional(),
}).passthrough();

export const LLMConfigSchema = z.union([LLMProviderConfigSchema, MultiModelConfigSchema]);

export const SearchConfigSchema = z.object({
  provider: z.enum(['brave', 'searxng', 'tavily', 'duckduckgo']),
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
});

export const EmailAccountConfigSchema = z.object({
  name: z.string().optional(),
  provider: z.enum(['imap-smtp', 'microsoft']).optional(),
  imap: z.object({
    host: z.string(),
    port: z.number(),
    secure: z.boolean(),
  }).optional(),
  smtp: z.object({
    host: z.string(),
    port: z.number(),
    secure: z.boolean(),
  }).optional(),
  auth: z.object({
    user: z.string(),
    pass: z.string(),
  }).optional(),
  microsoft: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    tenantId: z.string(),
    refreshToken: z.string(),
  }).optional(),
});

export const EmailConfigSchema = z.union([
  z.object({
    accounts: z.array(EmailAccountConfigSchema),
    // v861 — expliziter Default-Account für nicht-account-qualifizierte
    // Operationen. Vorher implizit accounts[0] (Insertion-Order) — was beim
    // Hinzufügen eines Accounts VOR dem bisherigen den "Default" still
    // verschob (aWATTar-Vorfall 10.06.: GmailMarkus rutschte vor outlook).
    defaultAccount: z.string().optional(),
  }),
  EmailAccountConfigSchema,
]);

export const SpeechConfigSchema = z.object({
  provider: z.enum(['openai', 'groq', 'google']),
  apiKey: z.string(),
  baseUrl: z.string().optional(),
  ttsEnabled: z.boolean().optional(),
  ttsModel: z.string().optional(),
  sttModel: z.string().optional(),
  ttsVoice: z.string().optional(),
  sttProvider: z.enum(['openai', 'groq', 'mistral']).optional(),
  ttsProvider: z.enum(['openai', 'mistral']).optional(),
  sttApiKey: z.string().optional(),
  ttsApiKey: z.string().optional(),
  voiceManagement: z.boolean().optional(),
  defaultVoiceId: z.string().optional(),
});

export const CalDAVConfigSchema = z.object({
  serverUrl: z.string(),
  username: z.string(),
  password: z.string(),
});

export const GoogleCalendarConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  refreshToken: z.string(),
});

export const MicrosoftCalendarConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  tenantId: z.string(),
  refreshToken: z.string(),
});

export const CalendarConfigSchema = z.object({
  provider: z.enum(['caldav', 'google', 'microsoft']),
  caldav: CalDAVConfigSchema.optional(),
  google: GoogleCalendarConfigSchema.optional(),
  microsoft: MicrosoftCalendarConfigSchema.optional(),
  vorlauf: z.object({
    enabled: z.boolean(),
    minutesBefore: z.coerce.number().min(1).max(120).default(15),
    enrichWithRoute: z.boolean().optional(),
    enrichWithMemories: z.boolean().optional(),
  }).optional(),
});

export const MCPServerConfigSchema = z.object({
  name: z.string(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string()).optional(),
  url: z.string().optional(),
});

export const MCPConfigSchema = z.object({
  servers: z.array(MCPServerConfigSchema),
});

export const CodeSandboxConfigSchema = z.object({
  enabled: z.boolean(),
  allowedLanguages: z.array(z.enum(['javascript', 'python'])).optional(),
  maxTimeoutMs: z.number().optional(),
  allowNetwork: z.boolean().optional(),
});

export const ActiveLearningConfigSchema = z.object({
  enabled: z.boolean().optional(),
  minMessageLength: z.number().optional(),
  minConfidence: z.number().min(0).max(1).optional(),
  maxExtractionsPerMinute: z.number().optional(),
});

export const ApiTlsConfigSchema = z.object({
  enabled: z.boolean().optional(),
  cert: z.string().optional(),
  key: z.string().optional(),
});

export const ApiConfigSchema = z.object({
  enabled: z.boolean(),
  port: z.coerce.number().int().min(1).max(65535),
  host: z.string(),
  token: z.string().optional(),
  corsOrigin: z.string().optional(),
  publicUrl: z.string().optional(),
  webUi: z.boolean().optional(),
  tls: ApiTlsConfigSchema.optional(),
});

export const CodeAgentDefinitionSchema = z.object({
  name: z.string(),
  command: z.string(),
  argsTemplate: z.array(z.string()),
  promptVia: z.enum(['arg', 'stdin']).default('arg'),
  env: z.record(z.string()).optional(),
  cwd: z.string().optional(),
  timeoutMs: z.number().max(900_000).optional(),
  // v844 — Stream-Output-Mode + Heartbeat-Pfade. Optional; default 'text' und
  // keine zusätzlichen Pfade halten Backwards-Compat zu pre-v844 Configs.
  outputFormat: z.enum(['text', 'claude-stream-json', 'codex-jsonl', 'vibe-streaming']).optional(),
  additionalHeartbeatPaths: z.array(z.string()).optional(),
});

export const GitHubForgeConfigSchema = z.object({
  token: z.string(),
  baseUrl: z.string().optional(),
});

export const GitLabForgeConfigSchema = z.object({
  token: z.string(),
  baseUrl: z.string().optional(),
});

export const ForgeConfigSchema = z.object({
  provider: z.enum(['github', 'gitlab']),
  baseBranch: z.string().optional(),
  github: GitHubForgeConfigSchema.optional(),
  gitlab: GitLabForgeConfigSchema.optional(),
});

export const CodeAgentsConfigSchema = z.object({
  enabled: z.boolean(),
  agents: z.array(CodeAgentDefinitionSchema),
  forge: ForgeConfigSchema.optional(),
  // v850 — MCP-Integration für CLI-Agents. Strict opt-in.
  mcp: z.object({
    enabled: z.boolean(),
    tokenTtlSeconds: z.number().int().positive().optional(),
    alfredCommand: z.string().optional(),
    alfredArgs: z.array(z.string()).optional(),
  }).optional(),
  // v862 — Self-Healing-Pipeline: Code-Agents die auf Alfreds EIGENE
  // Installation zielen werden auf einen Repo-Checkout umgeleitet und
  // liefern MR/PR statt Live-Patches (Vorfall 10.06.: claude-code patchte
  // /usr/lib/node_modules/@madh-io/alfred-ai/bundle/index.js — flüchtig,
  // unreviewt, beim nächsten npm install überschrieben).
  selfHealing: z.object({
    repoUrl: z.string(),
    checkoutPath: z.string(),
    baseBranch: z.string(),
    /** Optionales zweites Remote (z.B. GitHub) für den Branch-Push. */
    secondaryRemoteUrl: z.string().optional(),
  }).optional(),
});

export const ProjectAgentTemplateSchema = z.object({
  name: z.string(),
  buildCommands: z.array(z.string()),
  testCommands: z.array(z.string()),
  description: z.string().optional(),
});

export const ProjectAgentsConfigSchema = z.object({
  enabled: z.boolean(),
  templates: z.array(ProjectAgentTemplateSchema).optional(),
  defaultMaxDurationHours: z.number().optional(),
  defaultProgressEveryN: z.number().optional(),
  maxFixAttemptsPerIteration: z.number().optional(),
  buildCommandTimeoutMs: z.number().optional(),
});

export const DatabaseConnectionConfigSchema = z.object({
  name: z.string(),
  type: z.enum(['postgres', 'mysql', 'mssql', 'mongodb', 'influx', 'sqlite', 'redis']),
  host: z.string(),
  port: z.coerce.number().optional(),
  database: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  options: z.object({
    ssl: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    timeoutMs: z.number().optional(),
    rowLimit: z.number().optional(),
  }).optional(),
});

export const FileStoreConfigSchema = z.object({
  backend: z.enum(['local', 'nfs', 's3']),
  basePath: z.string().optional(),
  s3Endpoint: z.string().optional(),
  s3Bucket: z.string().optional(),
  s3Region: z.string().optional(),
  s3AccessKey: z.string().optional(),
  s3SecretKey: z.string().optional(),
});

export const ClusterNodeConfigSchema = z.object({
  id: z.string(),
  host: z.string(),
  port: z.coerce.number(),
  priority: z.number(),
});

export const ClusterConfigSchema = z.object({
  enabled: z.boolean(),
  nodeId: z.string(),
  role: z.enum(['primary', 'secondary']).optional(),
  redisUrl: z.string(),
  token: z.string().optional(),
  nodes: z.array(ClusterNodeConfigSchema).optional(),
  heartbeatIntervalMs: z.number().optional(),
  failoverAfterMs: z.number().optional(),
  adapters: z.array(z.string()).optional(),
});

export const DatabaseConfigSchema = z.object({
  enabled: z.boolean(),
  defaultRowLimit: z.number().optional(),
  defaultTimeoutMs: z.number().optional(),
  allowWrite: z.boolean().optional(),
  connections: z.array(DatabaseConnectionConfigSchema).optional(),
});

export const YouTubeConfigSchema = z.object({
  apiKey: z.string(),
  supadata: z.object({
    enabled: z.boolean().optional(),
    apiKey: z.string().optional(),
  }).optional(),
});

export const ProxmoxConfigSchema = z.object({
  baseUrl: z.string(),
  tokenId: z.string(),
  tokenSecret: z.string(),
  verifyTls: z.boolean().optional(),
  defaultNode: z.string().optional(),
});

export const UniFiConfigSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  site: z.string().optional(),
  verifyTls: z.boolean().optional(),
});

export const HomeAssistantConfigSchema = z.object({
  baseUrl: z.string(),
  accessToken: z.string(),
  verifyTls: z.boolean().optional(),
});

export const CardDAVContactsConfigSchema = z.object({
  serverUrl: z.string(),
  username: z.string(),
  password: z.string(),
  addressBookPath: z.string().optional(),
});

export const GoogleContactsConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  refreshToken: z.string(),
});

export const MicrosoftContactsConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  tenantId: z.string(),
  refreshToken: z.string(),
});

export const ContactsConfigSchema = z.object({
  provider: z.enum(['carddav', 'google', 'microsoft']),
  carddav: CardDAVContactsConfigSchema.optional(),
  google: GoogleContactsConfigSchema.optional(),
  microsoft: MicrosoftContactsConfigSchema.optional(),
});

export const DockerConfigSchema = z.object({
  socketPath: z.string().optional(),
  host: z.string().optional(),
  verifyTls: z.boolean().optional(),
});

export const GoeChargerConfigSchema = z.object({
  host: z.string(),
}).optional();

export const BMWCarDataConfigSchema = z.object({
  clientId: z.string(),
  streaming: z.object({
    username: z.string(),
    topic: z.string(),
    enabled: z.boolean().optional(),
    host: z.string().optional(),
    port: z.coerce.number().optional(),
  }).optional(),
});

export const RoutingConfigSchema = z.object({
  apiKey: z.string(),
});

export const BitpandaConfigSchema = z.object({
  apiKey: z.string().optional(),
});

export const TradingConfigSchema = z.object({
  exchanges: z.record(z.object({
    apiKey: z.string(),
    secret: z.string(),
  })).optional(),
  defaultExchange: z.string().optional(),
  defaultQuote: z.string().optional(),
  maxOrderEur: z.coerce.number().optional(),
  sandbox: z.boolean().optional(),
});

export const EnergyPriceConfigSchema = z.object({
  gridName: z.string().optional(),
  gridUsageCt: z.coerce.number().optional(),
  gridLossCt: z.coerce.number().optional(),
  gridCapacityFee: z.coerce.number().optional(),
  gridMeterFee: z.coerce.number().optional(),
});

export const MicrosoftTodoConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string(),
  tenantId: z.string(),
  refreshToken: z.string(),
});

export const ConversationConfigSchema = z.object({
  maxHistoryMessages: z.number().min(10).max(500).optional(),
  /** v1347 — Tage, die zugestellte Anhänge (Fotos, Dateien) im Verlauf abrufbar bleiben (Standard 30). */
  anhangAufbewahrungTage: z.coerce.number().int().min(1).max(3650).optional(),
}).optional();

export const WebhookConfigSchema = z.object({
  name: z.string(),
  secret: z.string(),
  watchId: z.string().optional(),
  chatId: z.string().optional(),
  platform: z.string().optional(),
});

export const MarketplaceConfigSchema = z.object({
  ebay: z.object({
    appId: z.string(),
    certId: z.string(),
  }).optional(),
});

export const BriefingConfigSchema = z.object({
  location: z.string().optional(),
  homeAddress: z.string().optional(),
  officeAddress: z.string().optional(),
  homeAssistant: z.object({
    entities: z.array(z.string()).optional(),
    domains: z.array(z.string()).optional(),
  }).optional(),
});

export const LLMLinkingConfigSchema = z.object({
  enabled: z.boolean().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  schedule: z.enum(['daily', 'weekly', 'manual']).optional(),
  maxEntitiesPerPass: z.number().optional(),
});

const ReflectionWatchesSchema = z.object({
  staleAfterDays: z.coerce.number().optional(),
  deleteAfterDays: z.coerce.number().optional(),
  maxTriggersPerDay: z.coerce.number().optional(),
  ignoredAlertsBeforePause: z.coerce.number().optional(),
  failedActionsBeforeDisable: z.coerce.number().optional(),
});

const ReflectionAutonomySchema = z.object({
  adjustParams: z.enum(['auto', 'proactive', 'confirm']).optional(),
  deleteWatch: z.enum(['auto', 'proactive', 'confirm']).optional(),
  createAutomation: z.enum(['auto', 'proactive', 'confirm']).optional(),
  deactivate: z.enum(['auto', 'proactive', 'confirm']).optional(),
});

export const ReflectionConfigSchema = z.object({
  enabled: z.coerce.boolean().optional(),
  schedule: z.string().optional(),
  watches: ReflectionWatchesSchema.optional(),
  workflows: z.object({
    staleAfterDays: z.coerce.number().optional(),
    failedStepsBeforeSuggest: z.coerce.number().optional(),
  }).optional(),
  reminders: z.object({
    repeatPatternDays: z.coerce.number().optional(),
    quickDismissSeconds: z.coerce.number().optional(),
  }).optional(),
  conversation: z.object({
    repeatQueryThreshold: z.coerce.number().optional(),
    repeatSequenceThreshold: z.coerce.number().optional(),
    analysisWindowDays: z.coerce.number().optional(),
  }).optional(),
  autonomy: ReflectionAutonomySchema.optional(),
});

export const ReasoningConfigSchema = z.object({
  enabled: z.boolean().optional(),
  schedule: z.enum(['morning_noon_evening', 'hourly', 'half_hourly']).optional(),
  tier: z.enum(['fast', 'default']).optional(),
  deduplicationHours: z.number().optional(),
  quietHours: z.union([z.tuple([z.number(), z.number()]), z.literal(false)]).optional(),
  llmLinking: LLMLinkingConfigSchema.optional(),
});

export const ProxmoxBackupConfigSchema = z.object({
  baseUrl: z.string(),
  tokenId: z.string(),
  tokenSecret: z.string(),
  maxAgeHours: z.coerce.number().optional(),
  verifyTls: z.boolean().optional(),
});

export const RecipeConfigSchema = z.object({
  spoonacular: z.object({ apiKey: z.string() }).optional(),
  edamam: z.object({ appId: z.string(), appKey: z.string() }).optional(),
}).optional();

export const SpotifyConfigSchema = z.object({
  clientId: z.string(),
  clientSecret: z.string().optional(),
  refreshToken: z.string().optional(),
}).optional();

export const SonosConfigSchema = z.object({
  cloud: z.object({
    clientId: z.string(),
    clientSecret: z.string(),
    refreshToken: z.string().optional(),
  }).optional(),
}).optional();

export const TravelConfigSchema = z.object({
  kiwi: z.object({ apiKey: z.string() }).optional(),
  booking: z.object({ rapidApiKey: z.string() }).optional(),
  amadeus: z.object({ clientId: z.string(), clientSecret: z.string() }).optional(),
  defaultCurrency: z.string().optional(),
  defaultOrigin: z.string().optional(),
}).optional();

export const CloudflareConfigSchema = z.object({
  apiToken: z.string(),
});

export const NginxProxyManagerConfigSchema = z.object({
  baseUrl: z.string(),
  email: z.string(),
  password: z.string(),
});

export const PfSenseConfigSchema = z.object({
  baseUrl: z.string(),
  authMethod: z.enum(['apikey', 'jwt', 'basic']).optional(),
  apiKey: z.string().optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  verifyTls: z.boolean().optional(),
});

/**
 * v665a — Cluster-Share: ein gemeinsamer Mount-Pfad (NFS/SMB/CephFS/virtiofs/local-shared)
 * der auf allen Nodes am selben Pfad eingehängt ist. Projekte mit storage_type='shared'
 * verweisen via share_id auf einen dieser Einträge.
 *
 * Wichtig: der mountPath muss auf ALLEN Cluster-Nodes identisch sein, damit Projekt-cwds
 * absolut funktionieren. Wir prüfen das beim Startup (Module 1).
 */
export const InfraShareConfigSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  mountPath: z.string(),
  type: z.enum(['nfs', 'smb', 'virtiofs', 'cephfs', 'local-shared']),
  readOnly: z.boolean().optional(),
  preflightCheck: z.boolean().optional(),
});

export const InfraDefaultsConfigSchema = z.object({
  network: z.string().optional(),
  proxmoxNode: z.string().optional(),
  sshUser: z.string().optional(),
  sshKeyPath: z.string().optional(),
  processManager: z.enum(['pm2', 'systemd', 'docker-compose']).optional(),
  runtime: z.enum(['node', 'python', 'static']).optional(),
  /** v665a — Cluster-Shares für Projekte. Liste oder map-Form. */
  shares: z.array(InfraShareConfigSchema).optional(),
});

export const ProjectsConfigSchema = z.object({
  enabled: z.boolean().optional(),
  summarizerLlmTier: z.enum(['default', 'strong']).optional(),
  autoBindByCwd: z.boolean().optional(),
  orphanDelegateThresholdToolCalls: z.number().optional(),
  orphanDelegateThresholdMinutes: z.number().optional(),
  healthCheckEnabled: z.boolean().optional(),
  healthCheckIntervalHours: z.number().optional(),
  healthProbeTimeoutMs: z.number().optional(),
  /** v665a — Default-Basis für 'local' storage_type (z.B. '/home/alfred/projects') */
  localBase: z.string().optional(),
  /** v665a — Default storage_type für neue Projekte (default: 'local') */
  defaultStorage: z.enum(['local', 'shared']).optional(),
  /** v665a — Default share_id falls defaultStorage='shared' */
  defaultShareId: z.string().optional(),
  /** v665a — rsync-Excludes beim Move (Default-Liste). Pro-Move überschreibbar. */
  rsyncExcludes: z.array(z.string()).optional(),
  /**
   * v838 — Host-Node-V8-Heap für Subprocesses die Alfred spawnt (build-probe,
   * Plan-Mode validateBuild, canonical-tasks). Default 4096 (4 GB).
   * Verhindert V8 SIGABRT bei tsc/vitest auf großen Monorepos.
   * NULL = nicht setzen (default Node-Behavior ~1.4 GB).
   */
  hostNodeMaxOldSpaceSizeMb: z.coerce.number().int().positive().optional(),
});

export const CmdbConfigSchema = z.object({
  enabled: z.boolean().optional(),
  autoDiscoveryIntervalHours: z.number().optional(),
  staleThresholdDays: z.number().optional(),
  autoIncidentFromMonitor: z.boolean().optional(),
  kgSync: z.boolean().optional(),
  healthCheckIntervalMinutes: z.number().optional(),
});

// v828 — Agent-Conventions (CLAUDE.md/AGENTS.md Verwaltung). Opt-in.
export const AgentConventionsConfigSchema = z.object({
  enabled: z.coerce.boolean().optional(),
  generateMode: z.enum(['single', 'quorum-2', 'quorum-3', 'quorum-first-time']).optional(),
  generateTier: z.enum(['fast', 'default', 'strong']).optional(),
  language: z.enum(['de', 'en']).optional(),
  outputs: z.array(z.enum(['claude.md', 'agents.md', 'cursor.rules', 'copilot.md', 'codex.md'])).optional(),
  primaryOutput: z.enum(['claude.md', 'agents.md', 'cursor.rules', 'copilot.md', 'codex.md']).optional(),
  translateTo: z.enum(['de', 'en']).optional(),
  autoApplyMode: z.enum(['off', 'minor', 'confident', 'aggressive', 'auto-pr']).optional(),
  driftCheckIntervalHours: z.coerce.number().positive().optional(),
  driftRefreshAuto: z.coerce.boolean().optional(),
  lessonsAggressiveLearning: z.coerce.boolean().optional(),
  crossProjectPool: z.enum(['on', 'off', 'per-project-optin']).optional(),
  selfModifyAgent: z.object({
    enabled: z.coerce.boolean().optional(),
    intervalDays: z.coerce.number().positive().optional(),
    sessionThreshold: z.coerce.number().positive().optional(),
  }).optional(),
  embeddingInjection: z.coerce.boolean().optional(),
  inverseLearning: z.coerce.boolean().optional(),
  testHarness: z.object({
    enabled: z.coerce.boolean().optional(),
    runsPerVersion: z.coerce.number().positive().optional(),
  }).optional(),
  budget: z.object({
    monthlyUsdCap: z.coerce.number().nonnegative().optional(),
    alertAt: z.coerce.number().min(0).max(1).optional(),
  }).optional(),
  autoApplyAllowedSections: z.array(z.enum(['stack', 'commands', 'testSetup', 'architecture', 'style', 'gotchas', 'doNotTouch'])).optional(),
  allowedSkillContributions: z.union([z.literal('*'), z.array(z.string())]).optional(),
});

// v696 — Project-Agent Sandbox + Live-Preview (opt-in)
export const SandboxConfigSchema = z.object({
  enabled: z.coerce.boolean().optional(),
  defaultMode: z.enum(['classic', 'sandbox', 'sandbox-preview', 'interactive-chat']).optional(),
  defaultMergeStrategy: z.enum(['direct', 'pr']).optional(),
  maxParallelPerUser: z.coerce.number().int().positive().optional(),
  diskQuotaPerUserMb: z.coerce.number().int().positive().optional(),
  diskQuotaPerSandboxMb: z.coerce.number().int().positive().optional(),
  hostPortRangeStart: z.coerce.number().int().min(1024).max(65535).optional(),
  hostPortRangeEnd: z.coerce.number().int().min(1024).max(65535).optional(),
  idleTimeoutMin: z.coerce.number().int().positive().optional(),
  cleanupAfterHours: z.coerce.number().int().positive().optional(),
  worktreeBasePath: z.string().optional(),
  containerImage: z.string().optional(),
  pnpmStorePath: z.string().nullable().optional(),
  uploadSeedsPath: z.string().optional(),
  // v837 — Container-Resource-Limits + Node-Heap-Tuning + Merge-Gate-Container-Mode
  memoryMb: z.coerce.number().int().positive().optional(),
  cpus: z.coerce.number().positive().optional(),
  nodeMaxOldSpaceSizeMb: z.coerce.number().int().positive().optional(),
  mergeGateRunInContainer: z.coerce.boolean().optional(),
  stuckThresholdMinutes: z.coerce.number().int().positive().optional(),
  stuckCleanupIntervalMinutes: z.coerce.number().int().positive().optional(),
});

export const MqttConfigSchema = z.object({
  brokerUrl: z.string(),
  username: z.string().optional(),
  password: z.string().optional(),
  clientId: z.string().optional(),
  topicPrefix: z.string().optional(),
});

export const AlfredConfigSchema = z.object({
  name: z.string(),
  mistralApiKey: z.string().optional(),
  telegram: TelegramConfigSchema,
  discord: DiscordConfigSchema.optional(),
  whatsapp: WhatsAppConfigSchema.optional(),
  matrix: MatrixConfigSchema.optional(),
  signal: SignalConfigSchema.optional(),
  llm: LLMConfigSchema,
  storage: StorageConfigSchema,
  logger: LoggerConfigSchema,
  security: SecurityConfigSchema,
  search: SearchConfigSchema.optional(),
  email: EmailConfigSchema.optional(),
  speech: SpeechConfigSchema.optional(),
  calendar: CalendarConfigSchema.optional(),
  mcp: MCPConfigSchema.optional(),
  codeSandbox: CodeSandboxConfigSchema.optional(),
  activeLearning: ActiveLearningConfigSchema.optional(),
  api: ApiConfigSchema.optional(),
  codeAgents: CodeAgentsConfigSchema.optional(),
  projectAgents: ProjectAgentsConfigSchema.optional(),
  youtube: YouTubeConfigSchema.optional(),
  database: DatabaseConfigSchema.optional(),
  cluster: ClusterConfigSchema.optional(),
  fileStore: FileStoreConfigSchema.optional(),
  proxmox: ProxmoxConfigSchema.optional(),
  unifi: UniFiConfigSchema.optional(),
  homeassistant: HomeAssistantConfigSchema.optional(),
  contacts: ContactsConfigSchema.optional(),
  docker: DockerConfigSchema.optional(),
  goeCharger: GoeChargerConfigSchema,
  bmw: BMWCarDataConfigSchema.optional(),
  routing: RoutingConfigSchema.optional(),
  todo: MicrosoftTodoConfigSchema.optional(),
  energy: EnergyPriceConfigSchema.optional(),
  bitpanda: BitpandaConfigSchema.optional(),
  trading: TradingConfigSchema.optional(),
  recipe: RecipeConfigSchema,
  spotify: SpotifyConfigSchema,
  sonos: SonosConfigSchema,
  travel: TravelConfigSchema,
  marketplace: MarketplaceConfigSchema.optional(),
  briefing: BriefingConfigSchema.optional(),
  reasoning: ReasoningConfigSchema.optional(),
  // v927 — Stiller Modus / Notification-Router
  notifications: z.object({
    minUrgency: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    perSource: z.record(z.string(), z.enum(['low', 'normal', 'high', 'urgent'])).optional(),
    devMode: z.boolean().optional(),
    maxProTag: z.number().int().min(0).max(100).optional(),
  }).optional(),
  // v939 — Social-Media-Modul (enabled=false schaltet Skill+Engine+Studio+API ab)
  social: z.object({
    enabled: z.boolean().optional(),
  }).optional(),
  reflection: ReflectionConfigSchema.optional(),
  webhooks: z.array(WebhookConfigSchema).optional(),
  proxmoxBackup: ProxmoxBackupConfigSchema.optional(),
  mqtt: MqttConfigSchema.optional(),
  cloudflare: CloudflareConfigSchema.optional(),
  nginxProxyManager: NginxProxyManagerConfigSchema.optional(),
  pfsense: PfSenseConfigSchema.optional(),
  infra: InfraDefaultsConfigSchema.optional(),
  cmdb: CmdbConfigSchema.optional(),
  agentConventions: AgentConventionsConfigSchema.optional(),
  sandbox: SandboxConfigSchema.optional(),
  projects: ProjectsConfigSchema.optional(),
  backup: z.object({
    enabled: z.coerce.boolean().default(false),
    schedule: z.string().default('0 3 * * *'),
    retention_days: z.coerce.number().default(30),
    storage: z.enum(['local', 's3', 'both', 'none']).default('local'),
    local_path: z.string().default('/root/alfred/backups'),
    s3_bucket: z.string().optional(),
    restore_via_chat: z.coerce.boolean().default(false),
    include_tokens: z.coerce.boolean().default(true),
    include_config: z.coerce.boolean().default(true),
    include_minio: z.coerce.boolean().default(false),
  }).optional(),
  personality: z.object({
    tone: z.string().optional(),
    humor: z.string().optional(),
    directness: z.string().optional(),
    language: z.string().optional(),
    custom: z.string().optional(),
  }).optional(),
  mikrotik: z.object({
    enabled: z.coerce.boolean().default(false),
    confirmation_mode: z.coerce.boolean().default(false),
    polling_interval: z.coerce.number().default(5),
    auto_incident: z.coerce.boolean().default(true),
    cpu_warning_pct: z.coerce.number().default(80),
    ram_warning_pct: z.coerce.number().default(85),
    host: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    port: z.coerce.number().optional(),
    ssl: z.coerce.boolean().optional(),
    tls_fingerprint: z.string().optional(),
    routers: z.array(z.object({
      name: z.string(),
      host: z.string(),
      username: z.string(),
      password: z.string(),
      port: z.coerce.number().optional(),
      ssl: z.coerce.boolean().optional(),
      tls_fingerprint: z.string().optional(),
      default: z.coerce.boolean().optional(),
    })).optional(),
  }).optional(),
  commvault: z.object({
    enabled: z.coerce.boolean().default(false),
    baseUrl: z.string(),
    apiToken: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    verifyTls: z.coerce.boolean().default(true),
    confirmation_mode: z.coerce.boolean().default(false),
    polling_interval: z.coerce.number().default(30),
    auto_retry_failed: z.coerce.boolean().default(true),
    auto_incident: z.coerce.boolean().default(true),
    storage_warning_pct: z.coerce.number().default(85),
    sla_rpo_hours: z.coerce.number().default(24),
  }).optional(),
  conversation: ConversationConfigSchema,
});
