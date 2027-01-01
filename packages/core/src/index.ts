export { Alfred } from './alfred.js';
export { MessagePipeline } from './message-pipeline.js';
export type { ProgressCallback, PipelineOptions, PipelineResult } from './message-pipeline.js';
export { ConversationManager } from './conversation-manager.js';
export { ReminderScheduler } from './reminder-scheduler.js';
export { SpeechTranscriber } from './speech-transcriber.js';
export { SpeechSynthesizer } from './speech-synthesizer.js';
export { ResponseFormatter } from './response-formatter.js';
export type { FormattedResponse } from './response-formatter.js';
export { EmbeddingService } from './embedding-service.js';
export { BackgroundTaskRunner } from './background-task-runner.js';
export { PersistentAgentRunner } from './persistent-agent-runner.js';
export { ProactiveScheduler } from './proactive-scheduler.js';
export { buildSkillContext } from './context-factory.js';
export { istPfadErlaubt, PULS_INTERVALL_MS, SHELL_TIMEOUT_MS, pruefeManifest, geraetSkillName } from './geraete/protokoll.js'; // v1224
export { GeraeteGateway } from './geraete/gateway.js'; // v1224
export { istGesperrteUrl, istGesperrteBeschriftung, formatiereSeite } from './geraete/browser-regeln.js'; // v1229
export { schwaerze as schwaerzeGeheimnisse } from './fernzugriff/kaefig.js'; // v1885 — eine Schwärzung für Fernzugriff und Satelliten-Aufträge
export { registriereLinuxBaustein, linuxBausteinBekannt, type LinuxBausteinErzeuger } from './fernzugriff/linux-bausteine.js'; // I8e — Register der Linux-Bausteinskripte
export { LINUX_SQL_BAUSTEINE, LINUX_SQL_ZEIT_MS, sqlErgebnis as linuxSqlErgebnis } from './infrastruktur/linux-sql.js'; // I8e — SQL Server 2025 auf Linux (Laden meldet die Bausteine an)
export { LINUX_HA_BAUSTEINE, LINUX_HA_ZEIT_MS, haErgebnis as linuxHaErgebnis } from './infrastruktur/linux-ha.js'; // I8e Paket 2 — HA-Bausteine (Laden meldet sie an)
export { TRANSFER_MAX_BYTES, TRANSFER_GROSS_MAX_BYTES, TRANSFER_BLOCK_BYTES, sha256Hex, mimeAusName, eindeutigerName, sichererDateiname } from './geraete/protokoll.js'; // v1235, v1249
export { kanonisch, signiereBefehl, pruefeBefehl, spkiHex, ladeOderErzeugeBefehlsSchluessel, SIGNIERTE_TYPEN, BEFEHL_ZEIT_TOLERANZ_MS, type BefehlPruefung, type BefehlsSchluessel } from './geraete/befehl-signatur.js'; // v1531
export { sprachfassung, audioMimeAusBytes, sprachBloecke, schneideSaetze } from './interaktion/sprache.js'; // v1241, v1247, v1248
export { SatzendeErkenner, rms16, pcm16ZuWav } from './interaktion/satzende.js'; // v1250
export { HoerRelais, HOEREN_MODELL } from './geraete/hoeren.js'; // v1251
export { Releases, vergleicheVersion, signiere, pruefeSignatur, sha256Datei } from './geraete/releases.js'; // v1258
export { NEUSTART_CODE, PROBE_MINUTEN, PAKET_NAME, cliOrdner, einstiegVon, ladeAktuell, speichereAktuell, bestaetigeAktuell, beginneProbe, markiereGescheitert, startbareVersion, imPassFenster, tarballInfo, pruefeTarball, installiereTarball, startprobe, raeumeVersionen, npmBefehl } from './geraete/aktualisierung.js'; // v1266
export type { AktuellEintrag } from './geraete/aktualisierung.js';
export { Selbstupdate } from './geraete/selbstupdate.js'; // v1266
export type { UpdateQuelle, UpdateLauf, UpdateUebersicht } from './geraete/selbstupdate.js';
export { SelbstupdateSkill } from './geraete/selbstupdate-skill.js'; // v1266
export { pruefeAktivierung, STOPPWOERTER } from './interaktion/aktivierung.js'; // v1252
export { bildBloeckeAusAnhaengen, ohneBilder } from './interaktion/werkzeug-bilder.js'; // v1268
export type { SatzendeEreignis, SatzendeOptionen } from './interaktion/satzende.js';
export type { BrowserElement } from './geraete/browser-regeln.js';
export type { ContextSource, ContextResult } from './context-factory.js';
export { DocumentProcessor } from './document-processor.js';
export type { OcrServiceInterface } from './document-processor.js';
export { ImageGenerator } from './image-generator.js';
export { TransitClient } from './transit-client.js';
export { ActiveLearningService } from './active-learning/active-learning-service.js';
export type { ActiveLearningOptions } from './active-learning/active-learning-service.js';
export { MemoryRetriever } from './active-learning/memory-retriever.js';
export type { RetrievedMemory } from './active-learning/memory-retriever.js';
export { MemoryExtractor } from './active-learning/memory-extractor.js';
export { MemoryConsolidator } from './active-learning/memory-consolidator.js';
export { scanSignal } from './active-learning/signal-scanner.js';
export type { SignalResult } from './active-learning/signal-scanner.js';
export { ConversationSummarizer } from './conversation-summarizer.js';
export { evaluateCondition, evaluateCompositeCondition, extractField } from './condition-evaluator.js';
export { evaluateWorkflowCondition } from './workflow-condition-evaluator.js';
export { ConfirmationQueue } from './confirmation-queue.js';
export { FeedbackService } from './feedback/index.js';
export { ProjectAgentRunner } from './project-agent-runner.js';
export { ClusterManager } from './cluster/index.js';
export { UserServiceResolver } from './user-service-resolver.js';
export type { ClusterConfig, ClusterNode } from './cluster/index.js';
export { scanCorrectionSignal } from './feedback/index.js';
export { CalendarWatcher } from './calendar-watcher.js';
export { TodoWatcher } from './todo-watcher.js';
export { ActivityLogger } from './activity-logger.js';
export { resolveTemplates, resolveTemplatesInObject } from './template-resolver.js';
export { SkillHealthTracker } from './skill-health-tracker.js';
export { WorkflowRunner } from './workflow-runner.js';
export type { WorkflowRunResult } from './workflow-runner.js';
export { TriggerManager } from './workflow/trigger-manager.js';
export { GuardEvaluator } from './workflow/guard-evaluator.js';
export { ScriptExecutor } from './workflow/script-executor.js';
export { DbQueryExecutor } from './workflow/db-query-executor.js';
export { PromptParser } from './workflow/prompt-parser.js';
export { ReasoningEngine } from './reasoning-engine.js';
export { ReasoningContextCollector } from './reasoning-context-collector.js';
export type { ReasoningSection, CollectedContext } from './reasoning-context-collector.js';
export { InsightTracker } from './insight-tracker.js';
export { KnowledgeGraphService } from './knowledge-graph.js';
export { ActionFeedbackTracker } from './action-feedback-tracker.js';
export { TemporalAnalyzer } from './active-learning/temporal-analyzer.js';
export type { Trend, Anomaly, TemporalReport } from './active-learning/temporal-analyzer.js';
export { ReflectionEngine } from './reflection-engine.js';
export {
  WatchReflector,
  WorkflowReflector,
  ReminderReflector,
  ConversationReflector,
  ActionExecutor,
  resolveReflectionConfig,
} from './reflection/index.js';
export type { ReflectionResult, ReflectionConfig, ReflectorDeps } from './reflection/index.js';
export { sucheGeheimnisse, geheimeDatei, fundZeile, type GeheimnisFund } from './projekt/geheimnis-suche.js'; // v2070
