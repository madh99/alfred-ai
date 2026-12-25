import http from 'node:http';
import { istSitzungsPfad, zerlegeSitzungsChat, sitzungsChatErlaubt, istFaden } from '../sitzung-pfade.js'; // v1232, v1328 Fäden
import https from 'node:https';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { Platform, NormalizedMessage, SendMessageOptions } from '@alfred/types';
import { WEB_OWNER_QUELLE } from '@alfred/types'; // v1487
/** v1364 Reaktionen auf Hinweise; erledigt/verwerfen = App bis 1.13 (App und Web, v1487) */
const HINWEIS_AKTIONEN = ['nuetzlich', 'gelesen', 'nicht_nuetzlich', 'bekannt', 'falsch', 'kein_interesse', 'zu_oft', 'besprochen', 'spaeter', 'ausfuehren', 'erledigt', 'verwerfen'];
import { MessagingAdapter } from '../adapter.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export interface WebhookHandler {
  name: string;
  secret: string;
  callback: (payload: Record<string, unknown>) => Promise<void>;
}

export interface TlsOptions {
  enabled?: boolean;
  cert?: string;  // path to cert.pem
  key?: string;   // path to key.pem
}

export interface CmdbCallbacks {
  listAssets: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  getAsset: (userId: string, id: string) => Promise<any>;
  createAsset: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateAsset: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  deleteAsset: (userId: string, id: string) => Promise<boolean>;
  listRelations: (userId: string) => Promise<any[]>;
  createRelation: (userId: string, data: Record<string, unknown>) => Promise<any>;
  deleteRelation: (userId: string, id: string) => Promise<boolean>;
  discover: (userId: string) => Promise<any>;
  getStats: (userId: string) => Promise<any>;
  getChanges: (userId: string, assetId: string) => Promise<any[]>;
  listDocuments: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  getDocument: (userId: string, id: string) => Promise<any>;
  getDocumentTree: (userId: string) => Promise<any>;
  saveDocument: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateDocument: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  deleteDocument: (userId: string, id: string) => Promise<boolean>;
  getDocumentVersions: (userId: string, entityType: string, entityId: string, docType: string) => Promise<any[]>;
  searchDocuments: (userId: string, query: string, filters?: Record<string, unknown>) => Promise<any[]>;
}

export interface ItsmCallbacks {
  listIncidents: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  getIncident: (userId: string, id: string) => Promise<any>;
  createIncident: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateIncident: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  listChanges: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  createChange: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateChange: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  listServices: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  createService: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateService: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  healthCheck: (userId: string) => Promise<any>;
  getDashboard: (userId: string) => Promise<any>;
  // Problem Management
  listProblems: (userId: string, filters?: Record<string, unknown>) => Promise<any[]>;
  getProblem: (userId: string, id: string) => Promise<any>;
  createProblem: (userId: string, data: Record<string, unknown>) => Promise<any>;
  updateProblem: (userId: string, id: string, data: Record<string, unknown>) => Promise<any>;
  linkIncidentToProblem: (userId: string, problemId: string, incidentId: string) => Promise<any>;
  unlinkIncidentFromProblem: (userId: string, problemId: string, incidentId: string) => Promise<any>;
  createFixChange: (userId: string, problemId: string, data: Record<string, unknown>) => Promise<any>;
  detectPatterns: (userId: string, data: Record<string, unknown>) => Promise<any>;
  getProblemDashboard: (userId: string) => Promise<any>;
  // v632 — Bulk-Merge + Backfill (WebUI)
  bulkLinkToProblem: (userId: string, problemId: string, incidentIds: string[]) => Promise<{ linked: number; failed: string[] }>;
  promoteIncidentsToProblem: (userId: string, data: { title: string; priority?: string; incidentIds: string[] }) => Promise<any>;
  backfillAssets: (userId: string) => Promise<{ updated: number; skipped: number; unmatched: number; total: number }>;
  // v645 — Generic Bulk-Actions
  bulkIncidents: (userId: string, data: { ids: string[]; action: string; params?: Record<string, unknown> }) => Promise<{ ok: number; failed: string[] }>;
  bulkChanges: (userId: string, data: { ids: string[]; action: string; params?: Record<string, unknown> }) => Promise<{ ok: number; failed: string[] }>;
  bulkProblems: (userId: string, data: { ids: string[]; action: string; params?: Record<string, unknown> }) => Promise<{ ok: number; failed: string[] }>;
  bulkServices: (userId: string, data: { ids: string[]; action: string; params?: Record<string, unknown> }) => Promise<{ ok: number; failed: string[] }>;
  // Service Management
  getService: (userId: string, id: string) => Promise<any>;
  deleteService: (userId: string, id: string) => Promise<boolean>;
  getServicesForAsset: (userId: string, assetId: string) => Promise<any[]>;
  generateDocs: (userId: string, serviceId: string) => Promise<any>;
  // SLA Management
  setSla: (userId: string, targetType: string, targetId: string, sla: Record<string, unknown>) => Promise<any>;
  getSlaReport: (userId: string, targetType: string, targetId: string, period?: string) => Promise<any>;
  checkSlaCompliance: (userId: string) => Promise<any>;
  getSlaBreaches: (userId: string, period?: string) => Promise<any[]>;
  /** v922 — generischer ITSM-Skill-Durchgriff für Analytics (mttr_report, capacity_forecast, …). Aktion wird in der Route gewhitelistet. */
  skillAction?: (userId: string, action: string, params?: Record<string, unknown>) => Promise<any>;
}

export interface DocsCallbacks {
  generate: (userId: string, type: string, params?: Record<string, unknown>) => Promise<any>;
  exportData: (userId: string, format?: string) => Promise<any>;
}

export interface HttpAdapterOptions {
  port: number;
  host: string;
  apiToken?: string;
  corsOrigin?: string;
  healthCheck?: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  metricsCallback?: () => string | Promise<string>;
  webhooks?: WebhookHandler[];
  // v622 — optionaler `opts` mit `range`-Query-Param wird vom dashboardCallback
  // genutzt um den Zeitraum (today/week/month/year/all) zu wählen.
  dashboardCallback?: (opts?: { range?: string; granularity?: string; date?: string }) => Record<string, unknown> | Promise<Record<string, unknown>>;
  webUiPath?: string;
  tls?: TlsOptions;
  authCallback?: {
    loginWithCode: (code: string) => Promise<{ success: boolean; userId?: string; username?: string; role?: string; token?: string; error?: string }>;
    getUserByToken: (token: string) => Promise<{ userId: string; username: string; role: string; masterUserId?: string } | null>;
  };
  oauthCallbacks?: Map<string, (code: string, state: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>>;
  publicUrl?: string;
}

const MAX_BODY_SIZE = 1_048_576; // 1 MB

/** v728 — Wire-Up-Interface für Environments-CRUD-API. */
export interface EnvironmentsCallbacks {
  listStages: (projectId: string) => Promise<Array<{ stage: string; keyCount: number; updatedAt: string }>>;
  getVars: (projectId: string, stage: string, reveal: boolean) => Promise<Record<string, string>>;
  setVars: (projectId: string, stage: string, vars: Record<string, string>, replace: boolean) => Promise<{ ok: boolean; count: number; reason?: string }>;
  deleteStage: (projectId: string, stage: string) => Promise<void>;
  /** v732 — Repo-Scan: liefert Liste benötigter ENV-Keys aus .env.example + Quelltext. */
  scanRepo?: (projectId: string) => Promise<{ ok: boolean; keys?: Array<{ key: string; sources: string[] }>; reason?: string }>;
}

/** v751 — Wire-Up für Sandbox-Templates-CRUD. */
export interface SandboxTemplatesCallbacks {
  list: (projectId?: string | null) => Promise<Array<{
    id: string; projectId?: string; name: string; description?: string;
    mode: string; envStage?: string; dbSeedId?: string; initialGoal?: string;
    tags: string[]; createdAt: string; updatedAt: string;
  }>>;
  create: (input: {
    projectId?: string | null; name: string; description?: string;
    mode: 'sandbox' | 'sandbox-preview' | 'interactive-chat';
    envStage?: string; dbSeedId?: string; initialGoal?: string; tags?: string[];
  }) => Promise<{ ok: boolean; id?: string; reason?: string }>;
  update: (id: string, patch: Record<string, unknown>) => Promise<{ ok: boolean; reason?: string }>;
  delete: (id: string) => Promise<{ ok: boolean; reason?: string }>;
}

/** v764 — Project-Wizard: LLM-gestützte Bootstrap-Vorschläge. */
export interface ProjectWizardSuggestStackResult {
  frontend: string;
  backend: string;
  database: string;
  extras: string[];
  rationale: string;
}

export interface ProjectWizardPlanItem {
  title: string;
  description?: string;
  priority: 'low' | 'normal' | 'high';
  roadmapMilestone: string;
  roadmapOrder: number;
}

export interface ProjectWizardDecision {
  choice: string;
  rationale: string;
}

export interface ProjectWizardGeneratePlanResult {
  items: ProjectWizardPlanItem[];
  decisions: ProjectWizardDecision[];
}

export interface ProjectWizardValidateResult {
  ok: boolean;
  issues: string[];
  suggestions: string[];
}

export interface ProjectWizardCreateInput {
  name: string;
  slug?: string;
  description: string;
  stack: ProjectWizardSuggestStackResult;
  items: ProjectWizardPlanItem[];
  decisions: ProjectWizardDecision[];
  tags?: string[];
  /** v766 — Repo-Mode für Auto-Erstellung im Forge. */
  repoMode?: 'gitlab' | 'github' | 'local';
  /** v766 — Scaffold-Mode für Initial-Files. */
  scaffoldMode?: 'template' | 'agent' | 'none';
  /** v766 — Visibility für Remote-Repo (default private). */
  repoVisibility?: 'private' | 'public';
  /** v900 — Runtime (node/python/php/ruby/go/static) — informiert Scaffold + spätere Sandbox-Detection. */
  runtime?: string;
  /** v900 — Deploy-Ziel; 'compose' (oder DB≠SQLite) ⇒ Compose-Sandbox + Container-Fundament. */
  deployTarget?: 'static' | 'single' | 'docker' | 'compose' | 'serverless';
}

export interface ProjectWizardCallbacks {
  suggestStack: (description: string) => Promise<ProjectWizardSuggestStackResult>;
  generatePlan: (description: string, stack: ProjectWizardSuggestStackResult) => Promise<ProjectWizardGeneratePlanResult>;
  validate: (description: string, stack: ProjectWizardSuggestStackResult, items: ProjectWizardPlanItem[]) => Promise<ProjectWizardValidateResult>;
  create: (input: ProjectWizardCreateInput) => Promise<{ ok: boolean; projectId?: string; reason?: string }>;
}

/** v732 — Wire-Up-Interface für DB-Seeds-CRUD-API. */
export interface DbSeedsCallbacks {
  list: (projectId: string) => Promise<Array<{ id: string; name: string; kind: string; storageRef: string; sizeBytes: number; createdAt: string }>>;
  upload: (projectId: string, name: string, dataBase64: string) => Promise<{ ok: boolean; seedId?: string; reason?: string }>;
  registerRepoPath: (projectId: string, name: string, repoPath: string) => Promise<{ ok: boolean; seedId?: string; reason?: string }>;
  delete: (projectId: string, seedId: string) => Promise<{ ok: boolean; reason?: string }>;
  setDefault: (projectId: string, seedId: string | null) => Promise<{ ok: boolean; reason?: string }>;
}

/**
 * HTTP API adapter — exposes Alfred as an HTTP server with SSE streaming.
 * Accepts POST /api/message and streams responses back via Server-Sent Events.
 */
/** v1325 — MIME-Typ aus der Dateiendung für Anhänge an Gerätesitzungen (klein, ohne Paket). */
function mimeAusDateiname(name: string): string {
  const e = (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '').toLowerCase();
  const m: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', zip: 'application/zip', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  return m[e] ?? 'application/octet-stream';
}

/** v1353 — Form der nativen Ansichten aus dem Kern (geraete/owner-ansichten.ts), strukturell, ohne Abhängigkeit auf core. */
export interface GeraetOwnerAnsichten {
  aufgaben(): Promise<unknown>;
  aufgabeNeu(e: Record<string, unknown>): Promise<unknown>;
  aufgabeAendern(id: string, e: Record<string, unknown>): Promise<unknown | null>;
  erinnerungLoeschen(id: string): Promise<boolean>;
  gedaechtnis(o: { typ?: string; q?: string }): Promise<unknown>;
  gedaechtnisAendern(id: string, text: unknown): Promise<boolean>;
  gedaechtnisLoeschen(id: string): Promise<boolean>;
  gedaechtnisAnlegen?(text: unknown): Promise<{ id: string }>; // v1510 D6a
  vorgangEntscheiden(id: string, status: unknown, notiz: unknown): Promise<{ titel: string } | null>;
  befunde(): Promise<unknown>; // v1359
  befundAktion?(id: string, body: Record<string, unknown>): Promise<unknown | null>; // v1481
  projekte?(): Promise<unknown>; // v1401
  projekt?(id: string): Promise<unknown | null>;
  projektAktion?(id: string, aktion: unknown, text: unknown, lauf?: unknown, extra?: { konventionen?: unknown; deploy?: unknown }): Promise<unknown>; // v1426 extra, v1439 deploy
  vorgangAbschliessen(id: string, body: Record<string, unknown>): Promise<unknown | null>; // v1362
  vorgangAusfuehren?(id: string): Promise<unknown | null>; // v1480
  vorgangSpaeter?(id: string, body: Record<string, unknown>): Promise<unknown | null>; // v1480
  vorgangOption?(id: string, body: Record<string, unknown>): Promise<unknown | null>; // v2033
  vorgangGespraech?(id: string): Promise<unknown | null>; // v2039
  regeln(): Promise<unknown>; // v1362
  regelAendern(id: string, aktion: unknown): Promise<unknown | null>; // v1362
  beobachter?(): Promise<unknown>; // v1429 R4a
  beobachterAnlegen?(b: unknown): Promise<unknown>;
  beobachterAendern?(id: string, b: unknown): Promise<unknown>;
  /** v1536 (Owner 20.10. „1–5 wie vorgeschlagen“) — weitere Ansichten der Apps: Notizen (lesen, suchen, anlegen), Wissen,
   *  Interessen und Ziele (lesend), Kosten je Tag und Modell. */
  notizen?(q?: string, limit?: number): Promise<unknown>;
  notizAnlegen?(body: Record<string, unknown>): Promise<unknown>;
  wissen?(q?: string): Promise<unknown>;
  interessen?(): Promise<unknown>;
  interessenEintraege?(id: string, limit?: number): Promise<unknown>;
  ziele?(): Promise<unknown>;
  ziel?(id: string): Promise<unknown>;
  nutzung?(tage?: number): Promise<unknown>;
  /** v1540 — Lage kurz (Widget) und Token der Live-Aktivität */
  lageKurz?(): Promise<unknown>;
  /** v1601 (Owner 22.10.: „eigene Changes-Ansicht in der App“) — Vorhaben und Changes mit Laufstand, wie die Web-Seite Vorhaben */
  changes?(): Promise<unknown>;
  /** v1657 — vorgeschlagene Architektur-Fassung mit Unterschied zur zuletzt angenommenen (Karte „Architektur wartet auf dich“) */
  architekturFassung?(vorhabenId: string): Promise<unknown>;
  /** v1979 — Owner-Freigabe eines Changes aus der App (gleiche Prüfung wie der Web-Knopf, gebunden an den angezeigten Fingerabdruck) */
  changeFreigeben?(id: string, fingerabdruck: string): Promise<unknown>;
  /** v1980 — Spec Schwachstellen-Überwachung Etappe B/C: Übersicht (Kennzahlen, Komponenten) und Detail einer Komponente, nur lesend */
  sicherheit?(): Promise<unknown>;
  sicherheitDetail?(id: string): Promise<unknown>;
  sicherheitPruefen?(): Promise<unknown>; // v1981 — Lauf anstoßen
  sicherheitKurz?(): Promise<unknown>; // v1982 — Lage-Kachel
  sicherheitAktion?(id: string, body: Record<string, unknown>): Promise<{ ok: boolean; text: string } | null>; // v1982 — akzeptieren, aufheben, change_vorschlagen
  liveMerken?(body: Record<string, unknown>): Promise<unknown>;
}

/** v1696 — Eingaben zu einem Hinweis (Owner 27.10.: Adresse in App/Web nicht eintragbar): nur Text, höchstens 20 Felder à 2 000 Zeichen */
export function hinweisWerte(roh: unknown): Record<string, string> | undefined {
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return undefined;
  const aus: Record<string, string> = {};
  for (const [k, v] of Object.entries(roh as Record<string, unknown>).slice(0, 20)) {
    if (/^[\w-]{1,40}$/.test(k) && (typeof v === 'string' || typeof v === 'number')) aus[k] = String(v).slice(0, 2_000);
  }
  return Object.keys(aus).length ? aus : undefined;
}

export class HttpAdapter extends MessagingAdapter {
  readonly platform: Platform = 'api';
  private server: http.Server | https.Server | null = null;
  private httpFallbackServer: http.Server | null = null;
  private readonly streams = new Map<string, http.ServerResponse>();
  private messageCounter = 0;
  private readonly port: number;
  private readonly host: string;
  private readonly apiToken?: string;
  private readonly corsOrigin: string;
  private readonly healthCheckFn?: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  private readonly metricsFn?: () => string | Promise<string>;
  private readonly dashboardFn?: (opts?: { range?: string }) => Record<string, unknown> | Promise<Record<string, unknown>>;
  private knowledgeGraphFn?: (userId?: string) => Promise<{ entities: any[]; relations: any[] }>;
  private knowledgeGraphDeleteEntityFn?: (entityId: string) => Promise<boolean>;
  private knowledgeGraphDeleteRelationFn?: (relationId: string) => Promise<boolean>;
  private knowledgeGraphUpdateEntityFn?: (entityId: string, data: Record<string, unknown>) => Promise<boolean>;
  private knowledgeGraphUpdateRelationFn?: (relationId: string, data: Record<string, unknown>) => Promise<boolean>;
  private memoriesListFn?: (filter?: { type?: string }) => Promise<any[]>;
  private memoriesDeleteFn?: (memoryId: string) => Promise<boolean>;
  /** v606 K6 — patch the memory type (for UI-driven reclassification). */
  private memoriesUpdateTypeFn?: (memoryId: string, type: string) => Promise<boolean>;
  private cmdbCallbacks?: CmdbCallbacks;
  private itsmCallbacks?: ItsmCallbacks;
  private docsCallbacks?: DocsCallbacks;
  private readonly webUiPath?: string;
  private readonly tls?: TlsOptions;
  private readonly authCb?: HttpAdapterOptions['authCallback'];
  private readonly webhooks: Map<string, WebhookHandler> = new Map();
  private readonly oauthCallbacks: Map<string, (code: string, state: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>> = new Map();
  private readonly publicUrl?: string;
  /** Phase 5 H1 — SHA-256 des Server-Schlüssels (SPKI, hex); die Handy-App pinnt genau diesen Wert. */
  private tlsFingerabdruck?: string;

  constructor(port: number, host: string, options?: Omit<HttpAdapterOptions, 'port' | 'host'>) {
    super();
    this.port = port;
    this.host = host;
    this.apiToken = options?.apiToken;
    this.corsOrigin = options?.corsOrigin ?? 'http://localhost:3420';
    this.healthCheckFn = options?.healthCheck;
    this.metricsFn = options?.metricsCallback;
    this.dashboardFn = options?.dashboardCallback;
    this.webUiPath = options?.webUiPath;
    this.tls = options?.tls;
    this.publicUrl = options?.publicUrl;
    this.authCb = options?.authCallback;
    if (options?.webhooks) {
      for (const wh of options.webhooks) {
        this.webhooks.set(wh.name, wh);
      }
    }
    if (options?.oauthCallbacks) {
      for (const [name, cb] of options.oauthCallbacks) {
        this.oauthCallbacks.set(name, cb);
      }
    }
  }

  addWebhook(handler: WebhookHandler): void {
    this.webhooks.set(handler.name, handler);
  }

  registerOAuthCallback(service: string, handler: (code: string, state: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>): void {
    this.oauthCallbacks.set(service, handler);
  }

  setKnowledgeGraphCallbacks(opts: {
    getGraph: (userId?: string) => Promise<{ entities: any[]; relations: any[] }>;
    deleteEntity: (entityId: string) => Promise<boolean>;
    deleteRelation: (relationId: string) => Promise<boolean>;
    updateEntity?: (entityId: string, data: Record<string, unknown>) => Promise<boolean>;
    updateRelation?: (relationId: string, data: Record<string, unknown>) => Promise<boolean>;
  }): void {
    this.knowledgeGraphFn = opts.getGraph;
    this.knowledgeGraphDeleteEntityFn = opts.deleteEntity;
    this.knowledgeGraphDeleteRelationFn = opts.deleteRelation;
    this.knowledgeGraphUpdateEntityFn = opts.updateEntity;
    this.knowledgeGraphUpdateRelationFn = opts.updateRelation;
  }

  setMemoryCallbacks(opts: {
    list: (filter?: { type?: string }) => Promise<any[]>;
    delete: (memoryId: string) => Promise<boolean>;
    /** v606 K6 — optional type-update callback (e.g. UI reclassification). */
    updateType?: (memoryId: string, type: string) => Promise<boolean>;
  }): void {
    this.memoriesListFn = opts.list;
    this.memoriesDeleteFn = opts.delete;
    this.memoriesUpdateTypeFn = opts.updateType;
  }

  private runbooksListFn?: (filter?: { status?: string; sourceType?: string }) => Promise<any[]>;
  private runbooksGetFn?: (id: string) => Promise<any | null>;
  private runbooksUpdateFn?: (id: string, patch: Record<string, unknown>) => Promise<any | null>;
  private runbooksDeleteFn?: (id: string) => Promise<boolean>;

  setRunbookCallbacks(opts: {
    list: (filter?: { status?: string; sourceType?: string }) => Promise<any[]>;
    get: (id: string) => Promise<any | null>;
    update: (id: string, patch: Record<string, unknown>) => Promise<any | null>;
    delete: (id: string) => Promise<boolean>;
  }): void {
    this.runbooksListFn = opts.list;
    this.runbooksGetFn = opts.get;
    this.runbooksUpdateFn = opts.update;
    this.runbooksDeleteFn = opts.delete;
  }

  // v609 — Project-Agent-Sessions API (WebUI list/inspect/stop)
  private projectAgentsListFn?: (filter?: { phase?: string }) => Promise<any[]>;
  private projectAgentsGetFn?: (taskId: string) => Promise<any | null>;
  private projectAgentsStopFn?: (taskId: string) => Promise<boolean>;
  private projectAgentsResumeFn?: (taskId: string, notes?: string) => Promise<{ ok: boolean; taskId?: string; error?: string }>;
  private projectAgentsPlanFn?: (taskId: string) => Promise<any[]>;
  // v651 — Live-Output-Stream + Live-Interjection
  private projectAgentsSubscribeOutputFn?: (taskId: string, cb: (line: { ts: number; source: string; text: string }) => void) => { history: Array<{ ts: number; source: string; text: string }>; unsubscribe: () => void } | null;
  // v782 — Strukturierter AgentEvent-Subscribe-Stream parallel zu Text-Lines
  private projectAgentsSubscribeEventsFn?: (taskId: string, cb: (entry: { ts: number; type: string; data: unknown }) => void) => { history: Array<{ ts: number; type: string; data: unknown }>; unsubscribe: () => void } | null;
  private projectAgentsInterjectFn?: (taskId: string, text: string) => Promise<{ ok: boolean; error?: string }>;

  setProjectAgentCallbacks(opts: {
    list: (filter?: { phase?: string }) => Promise<any[]>;
    get: (taskId: string) => Promise<any | null>;
    stop: (taskId: string) => Promise<boolean>;
    resume?: (taskId: string, notes?: string) => Promise<{ ok: boolean; taskId?: string; error?: string }>;
    plan?: (taskId: string) => Promise<any[]>;
    subscribeOutput?: (taskId: string, cb: (line: { ts: number; source: string; text: string }) => void) => { history: Array<{ ts: number; source: string; text: string }>; unsubscribe: () => void } | null;
    /** v782 — strukturierte AgentEvents (für Card-Rendering). */
    subscribeEvents?: (taskId: string, cb: (entry: { ts: number; type: string; data: unknown }) => void) => { history: Array<{ ts: number; type: string; data: unknown }>; unsubscribe: () => void } | null;
    interject?: (taskId: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  }): void {
    this.projectAgentsListFn = opts.list;
    this.projectAgentsGetFn = opts.get;
    this.projectAgentsStopFn = opts.stop;
    this.projectAgentsResumeFn = opts.resume;
    this.projectAgentsPlanFn = opts.plan;
    this.projectAgentsSubscribeOutputFn = opts.subscribeOutput;
    this.projectAgentsSubscribeEventsFn = opts.subscribeEvents;
    this.projectAgentsInterjectFn = opts.interject;
  }

  // v623 — Background-Tasks API (WebUI list/inspect/cancel)
  private backgroundTasksListFn?: (filter?: { status?: string }) => Promise<any[]>;
  private backgroundTasksGetFn?: (id: string) => Promise<any | null>;
  private backgroundTasksCancelFn?: (id: string) => Promise<boolean>;

  setBackgroundTaskCallbacks(opts: {
    list: (filter?: { status?: string }) => Promise<any[]>;
    get: (id: string) => Promise<any | null>;
    cancel: (id: string) => Promise<boolean>;
  }): void {
    this.backgroundTasksListFn = opts.list;
    this.backgroundTasksGetFn = opts.get;
    this.backgroundTasksCancelFn = opts.cancel;
  }

  // v627 — Conversation-History API (WebUI viewer)
  /** v1330 — Gespräche des Owners (Hauptgespräch + Fäden) für die Web-Oberfläche. */
  private gespraecheFn?: {
    liste: () => Promise<Array<{ faden: string | null; titel: string; zeit: string; anzahl: number; archiv?: string; angeheftet?: boolean; archiviert?: boolean; projekt?: { id: string; name: string } }>>;
    verlauf: (faden: string | undefined, limit: number) => Promise<Array<{ rolle: 'user' | 'assistant' | 'system'; text: string; zeit: string; insight?: boolean }>>;
    loeschen: (faden: string) => Promise<boolean>;
    /** v1331 — nur der Owner sieht und löscht seine Gespräche (Web-Sitzungen von Familie/Gästen nicht). */
    istOwner: (webUserId: string) => Promise<boolean>;
    /** v1335 — Faden umbenennen. */
    umbenennen?: (faden: string, titel: string) => Promise<boolean>;
    /** v1497 — Faden anheften/lösen, archivieren/zurückholen. */
    setzen?: (faden: string, aenderung: { angeheftet?: boolean; archiviert?: boolean; projekt?: string | null }) => Promise<boolean>;
    /** v1499 — aktive Projekte für Seitenleiste und Zuordnen-Dialog. */
    projekte?: () => Promise<Array<{ id: string; name: string; aktualisiert: string; geraet?: string }>>;
    /** v1500 — Faden abzweigen (quelle null = Hauptgespräch), Verlauf bis einschließlich `bis`. */
    abzweigen?: (quelle: string | null, bis?: string) => Promise<{ faden: string; titel: string; kopiert: number } | undefined>;
    /** v1975 — was Alfred gerade macht: laufende Anfragen der Owner-Gespräche und Changes in Arbeit */
    arbeit?: () => Promise<{ anfragen: unknown[]; changes: unknown[] }>;
  };
  setGespraeche(fn: NonNullable<HttpAdapter['gespraecheFn']>): void { this.gespraecheFn = fn; }

  /** v1331 — Ist die Anfrage vom Owner? API-Token = Owner; Web-Sitzung nur, wenn ihre Master-Identität der Owner ist. */
  private async istOwnerAnfrage(req: http.IncomingMessage): Promise<boolean> {
    const authHeader = req.headers['authorization'];
    let token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token && req.method === 'GET' && req.url) { try { token = new URL(req.url, 'http://x').searchParams.get('token'); } catch { token = null; } }
    if (!token) return false;
    if (this.apiToken && token.length === this.apiToken.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.apiToken))) return true;
    if (this.authCb && this.gespraecheFn) {
      const user = await this.authCb.getUserByToken(token).catch(() => null);
      if (user?.userId) return this.gespraecheFn.istOwner(user.userId).catch(() => false);
    }
    return false;
  }
  private conversationsListFn?: (filter?: { platform?: string; limit?: number; offset?: number; sortBy?: string; sinceIso?: string; untilIso?: string; includeDeleted?: boolean }) => Promise<any[]>;
  private conversationsMessagesFn?: (id: string, opts?: { beforeIso?: string; limit?: number }) => Promise<any[]>;
  private conversationsSummaryFn?: (id: string) => Promise<any | null>;
  private conversationsSearchFn?: (query: string, opts?: { limit?: number }) => Promise<any[]>;
  // v644 — Lifecycle
  private conversationsPatchFn?: (id: string, patch: { customLabel?: string | null; pinned?: boolean }) => Promise<void>;
  private conversationsDeleteFn?: (id: string, hard?: boolean) => Promise<void>;
  private conversationsBranchFn?: (id: string, atMessageId: string) => Promise<{ newConversationId: string }>;
  private conversationsExportFn?: (ids: string[]) => Promise<{ format: 'markdown'; entries: Array<{ id: string; filename: string; content: string }> }>;
  private conversationsReplayFn?: (conversationId: string, messageId: string) => Promise<{ ok: boolean; reason?: string; result?: any }>;
  private transcribeFn?: (audioBuffer: Buffer, mimeType: string) => Promise<string>;

  setTranscribeCallback(fn: (audioBuffer: Buffer, mimeType: string) => Promise<string>): void {
    this.transcribeFn = fn;
  }
  /** v1241 — Sprachsynthese für die Sitzung: Text → Audio (mp3/ogg je Anbieter). */
  private sprichFn?: (text: string, knapp: boolean) => Promise<{ data: Buffer; mimeType: string }>;
  setSprichCallback(fn: NonNullable<HttpAdapter['sprichFn']>): void { this.sprichFn = fn; }

  setConversationCallbacks(opts: {
    list: (filter?: { platform?: string; limit?: number; offset?: number; sortBy?: string; sinceIso?: string; untilIso?: string; includeDeleted?: boolean }) => Promise<any[]>;
    messages: (id: string, opts?: { beforeIso?: string; limit?: number }) => Promise<any[]>;
    summary: (id: string) => Promise<any | null>;
    search: (query: string, opts?: { limit?: number }) => Promise<any[]>;
    patch?: (id: string, patch: { customLabel?: string | null; pinned?: boolean }) => Promise<void>;
    deleteConv?: (id: string, hard?: boolean) => Promise<void>;
    branch?: (id: string, atMessageId: string) => Promise<{ newConversationId: string }>;
    exportConv?: (ids: string[]) => Promise<{ format: 'markdown'; entries: Array<{ id: string; filename: string; content: string }> }>;
    replay?: (conversationId: string, messageId: string) => Promise<{ ok: boolean; reason?: string; result?: any }>;
  }): void {
    this.conversationsListFn = opts.list;
    this.conversationsMessagesFn = opts.messages;
    this.conversationsSummaryFn = opts.summary;
    this.conversationsSearchFn = opts.search;
    this.conversationsPatchFn = opts.patch;
    this.conversationsDeleteFn = opts.deleteConv;
    this.conversationsBranchFn = opts.branch;
    this.conversationsExportFn = opts.exportConv;
    this.conversationsReplayFn = opts.replay;
  }

  // v629 — Confirmations + Reminders Side-Panel API
  private confirmationsListFn?: () => Promise<any[]>;
  private confirmationsDecideFn?: (id: string, decision: 'approve' | 'reject' | string, von?: { geraetId: string }, grund?: string) => Promise<{ ok: boolean; reason?: string; fehler?: string }>;
  private remindersListFn?: () => Promise<any[]>;

  setConfirmationCallbacks(opts: {
    list: () => Promise<any[]>;
    decide: (id: string, decision: 'approve' | 'reject' | string, von?: { geraetId: string }, grund?: string) => Promise<{ ok: boolean; reason?: string; fehler?: string }>;
  }): void {
    this.confirmationsListFn = opts.list;
    this.confirmationsDecideFn = opts.decide;
  }

  setRemindersCallback(list: () => Promise<any[]>): void {
    this.remindersListFn = list;
  }

  // v661 — Todos + Notes API
  private todosCallbacks?: {
    list: (opts?: { list?: string; includeCompleted?: boolean }) => Promise<any[]>;
    // v671 — projectId optional für Spiegel-Open-Item beim Anlegen
    add: (input: { title: string; description?: string; priority?: string; dueDate?: string; list?: string; projectId?: string }) => Promise<any>;
    update: (id: string, input: Record<string, unknown>) => Promise<any | null>;
    complete: (id: string) => Promise<boolean>;
    delete: (id: string) => Promise<boolean>;
    // v670 — Arbeitsnotizen / Fortschritte pro Todo
    listNotes?: (todoId: string) => Promise<any[]>;
    addNote?: (todoId: string, content: string) => Promise<any | null>;
    deleteNote?: (noteId: string) => Promise<boolean>;
    // v672 — M:N-Verknüpfung Todo ↔ User-Note (gibt aufgelöste Note-Objekte zurück)
    listLinkedNotes?: (todoId: string) => Promise<any[]>;
    linkNote?: (todoId: string, noteId: string) => Promise<boolean>;
    unlinkNote?: (todoId: string, noteId: string) => Promise<boolean>;
    listLinkedTodos?: (noteId: string) => Promise<any[]>;
  };
  private notesCallbacks?: {
    list: (opts?: { query?: string; limit?: number }) => Promise<any[]>;
    add: (input: { title: string; content: string }) => Promise<any>;
    update: (id: string, input: { title?: string; content?: string }) => Promise<any | null>;
    delete: (id: string) => Promise<boolean>;
  };

  setTodosCallbacks(cbs: typeof HttpAdapter.prototype.todosCallbacks): void {
    this.todosCallbacks = cbs;
  }
  // v673 — Attachments (Documents/Files/URLs/Uploads für Todos + Notes)
  private attachmentsCallbacks?: {
    list: (entityType: 'todo' | 'note', entityId: string) => Promise<any[]>;
    add: (input: { entityType: 'todo' | 'note'; entityId: string; sourceKind: string; sourceRef: string; label?: string; mimeType?: string; sizeBytes?: number }) => Promise<any | null>;
    delete: (id: string) => Promise<boolean>;
    listDocuments?: () => Promise<any[]>;
    listFiles?: () => Promise<any[]>;
    uploadFile?: (input: { filename: string; mimeType: string; base64Data: string }) => Promise<any | null>;
    // v674 — Download eines FileStore-Files (User-Scope-Check inside)
    readFile?: (key: string) => Promise<{ data: Buffer; fileName: string; mimeType?: string } | null>;
  };
  setAttachmentsCallbacks(cbs: typeof HttpAdapter.prototype.attachmentsCallbacks): void {
    this.attachmentsCallbacks = cbs;
  }

  setNotesCallbacks(cbs: typeof HttpAdapter.prototype.notesCallbacks): void {
    this.notesCallbacks = cbs;
  }

  // v638 — Insights API
  private insightsListFn?: (filter?: { category?: string; status?: string; limit?: number }) => Promise<any[]>;
  private insightsDismissFn?: (id: string) => Promise<void>;
  private insightsSnoozeFn?: (id: string, hours: number) => Promise<void>;
  private insightsActFn?: (id: string, params?: Record<string, unknown>) => Promise<{ ok: boolean; result?: any; reason?: string }>;
  private insightsMuteCategoryFn?: (category: string, muted: boolean) => Promise<void>;
  private insightsListMutedFn?: () => Promise<string[]>;
  private insightsSweepFn?: () => Promise<{ inserted: number; refreshed: number; perAdapter: Record<string, number>; errors: string[] }>;
  private insightsStatsFn?: () => Promise<Record<string, number>>;
  // v695 — Bulk-Dismiss aller offenen Insights einer Kategorie (für „kg-gap"-Cleanup nach v695)
  private insightsDismissCategoryFn?: (category: string) => Promise<number>;

  // v698 — Sandbox-Proxy: löst sandboxId+token → upstreamPort + ownership
  private sandboxProxyResolve?: (sandboxId: string, token: string | null) => Promise<
    | { ok: true; hostPort: number; userId: string }
    | { ok: false; status: number; message: string }
  >;

  // v699 — Sandbox-CRUD-Callbacks (Wire-Up von alfred.ts → SandboxManager)
  // v703 — sessionId optional + chat-message + chat-list + listAll
  // v728 — restart + logs + stats
  private sandboxCallbacks?: {
    status: () => Promise<Record<string, unknown>>;
    list: (filter: { projectId?: string; sessionId?: string; userId?: string }) => Promise<unknown[]>;
    listAll: (userId: string) => Promise<unknown[]>;
    getById: (sandboxId: string) => Promise<unknown | null>;
    create: (input: { projectId: string; sessionId?: string | null; mode: string; slug?: string; requestUserId?: string; envStage?: string; dbSeedId?: string | null }) => Promise<unknown>;
    pause: (sandboxId: string) => Promise<void>;
    resume: (sandboxId: string) => Promise<void>;
    discard: (sandboxId: string) => Promise<void>;
    merge: (sandboxId: string, opts: { strategy?: string; commitMessage?: string; prTitle?: string; prBody?: string; confirmDirect?: boolean }) => Promise<{ ok: boolean; prUrl?: string; reason?: string }>;
    diff: (sandboxId: string) => Promise<string>;
    chatList: (sandboxId: string) => Promise<unknown[]>;
    chatSendMessage: (
      sandboxId: string,
      message: string,
      attachments?: Array<{ name: string; mime: string; dataUrl: string; dropInWorktree: boolean }>,
      mentions?: Array<{ id: string; type: 'open_item' | 'decision'; title: string; priority?: string; status?: string }>,
      /** v760 — Engine-Wahl: 'project-agent' (default, heavy 14-phase planner) | 'code-agent' (light, iterativ pro Iteration einen Commit). */
      engine?: 'project-agent' | 'code-agent' | 'discuss',
      /** v787 — Optional override: welcher CLI-Agent (claude-code/vibe/codex/generic) für diesen Run. */
      agentName?: string,
    ) => Promise<{ ok: boolean; userMessageId?: string; taskId?: string; reason?: string }>;
    /** v762 — Laufenden Code-Agent-Run via taskId abbrechen. */
    chatStopTask?: (sandboxId: string, taskId: string) => Promise<{ ok: boolean; reason?: string }>;
    /** v771 — Failed/stopped Project-Agent-Task resumen. */
    chatResumeTask?: (sandboxId: string, failedTaskId: string) => Promise<{ ok: boolean; taskId?: string; reason?: string }>;
    restart?: (sandboxId: string) => Promise<{ ok: boolean; reason?: string }>;
    getLogs?: (sandboxId: string, tail: number) => Promise<{ ok: boolean; logs?: string; reason?: string }>;
    getStats?: (sandboxId: string) => Promise<{ ok: boolean; stats?: Record<string, unknown>; reason?: string }>;
    forceFail?: (sandboxId: string, reason?: string) => Promise<{ ok: boolean; reason?: string }>;
  };

  /** v728 — Environments-CRUD-Callbacks (Wire-Up von alfred.ts → EnvironmentRepository + Crypto). */
  private environmentsCallbacks?: EnvironmentsCallbacks;
  setEnvironmentsCallbacks(cb: EnvironmentsCallbacks): void {
    this.environmentsCallbacks = cb;
  }

  /** v732 — DB-Seeds-CRUD-Callbacks. */
  private dbSeedsCallbacks?: DbSeedsCallbacks;
  setDbSeedsCallbacks(cb: DbSeedsCallbacks): void {
    this.dbSeedsCallbacks = cb;
  }

  /** v751 — Sandbox-Templates-CRUD-Callbacks. */
  private sandboxTemplatesCallbacks?: SandboxTemplatesCallbacks;
  setSandboxTemplatesCallbacks(cb: SandboxTemplatesCallbacks): void {
    this.sandboxTemplatesCallbacks = cb;
  }

  /** v764 — Project-Wizard-Callbacks (LLM-Suggest + Plan-Gen + Validator + Create). */
  private projectWizardCallbacks?: ProjectWizardCallbacks;
  setProjectWizardCallbacks(cb: ProjectWizardCallbacks): void {
    this.projectWizardCallbacks = cb;
  }

  // v639 — Goals API
  private goalsListFn?: (filter?: { status?: string; category?: string }) => Promise<any[]>;
  private goalsGetFn?: (id: string) => Promise<{ goal: any; checkpoints: any[] } | null>;
  private goalsAddFn?: (data: Record<string, unknown>) => Promise<any>;
  private goalsUpdateFn?: (id: string, data: Record<string, unknown>) => Promise<any>;
  private goalsCheckFn?: (id: string, status: string, notes?: string) => Promise<void>;

  setGoalsCallbacks(opts: {
    list: (filter?: { status?: string; category?: string }) => Promise<any[]>;
    get: (id: string) => Promise<{ goal: any; checkpoints: any[] } | null>;
    add: (data: Record<string, unknown>) => Promise<any>;
    update: (id: string, data: Record<string, unknown>) => Promise<any>;
    check: (id: string, status: string, notes?: string) => Promise<void>;
  }): void {
    this.goalsListFn = opts.list;
    this.goalsGetFn = opts.get;
    this.goalsAddFn = opts.add;
    this.goalsUpdateFn = opts.update;
    this.goalsCheckFn = opts.check;
  }

  // v698 — Sandbox-Proxy: aus alfred.ts gerufen, validiert sandboxId + Token gegen DB
  setSandboxProxyResolver(
    resolve: (sandboxId: string, token: string | null) => Promise<
      | { ok: true; hostPort: number; userId: string }
      | { ok: false; status: number; message: string }
    >,
  ): void {
    this.sandboxProxyResolve = resolve;
  }

  // v699 — Sandbox-CRUD-Callbacks (alle laufen mit checkAuth)
  // v703 — erweitert: chatList + chatSendMessage + listAll + sessionId optional
  setSandboxCallbacks(cb: {
    status: () => Promise<Record<string, unknown>>;
    list: (filter: { projectId?: string; sessionId?: string; userId?: string }) => Promise<unknown[]>;
    listAll: (userId: string) => Promise<unknown[]>;
    getById: (sandboxId: string) => Promise<unknown | null>;
    create: (input: { projectId: string; sessionId?: string | null; mode: string; slug?: string; requestUserId?: string; envStage?: string; dbSeedId?: string | null }) => Promise<unknown>;
    pause: (sandboxId: string) => Promise<void>;
    resume: (sandboxId: string) => Promise<void>;
    discard: (sandboxId: string) => Promise<void>;
    merge: (sandboxId: string, opts: { strategy?: string; commitMessage?: string; prTitle?: string; prBody?: string; confirmDirect?: boolean }) => Promise<{ ok: boolean; prUrl?: string; reason?: string }>;
    diff: (sandboxId: string) => Promise<string>;
    chatList: (sandboxId: string) => Promise<unknown[]>;
    chatSendMessage: (
      sandboxId: string,
      message: string,
      attachments?: Array<{ name: string; mime: string; dataUrl: string; dropInWorktree: boolean }>,
      mentions?: Array<{ id: string; type: 'open_item' | 'decision'; title: string; priority?: string; status?: string }>,
      /** v760 — Engine-Wahl: 'project-agent' (default, heavy planner) | 'code-agent' (light, iterativ). */
      engine?: 'project-agent' | 'code-agent' | 'discuss',
      /** v787 — Optional override: welcher CLI-Agent (claude-code/vibe/codex/generic) für diesen Run. */
      agentName?: string,
    ) => Promise<{ ok: boolean; userMessageId?: string; taskId?: string; reason?: string }>;
    /** v762 — Laufenden Code-Agent-Run via taskId abbrechen. */
    chatStopTask?: (sandboxId: string, taskId: string) => Promise<{ ok: boolean; reason?: string }>;
    /** v771 — Failed/stopped Project-Agent-Task resumen. */
    chatResumeTask?: (sandboxId: string, failedTaskId: string) => Promise<{ ok: boolean; taskId?: string; reason?: string }>;
    restart?: (sandboxId: string) => Promise<{ ok: boolean; reason?: string }>;
    getLogs?: (sandboxId: string, tail: number) => Promise<{ ok: boolean; logs?: string; reason?: string }>;
    getStats?: (sandboxId: string) => Promise<{ ok: boolean; stats?: Record<string, unknown>; reason?: string }>;
    forceFail?: (sandboxId: string, reason?: string) => Promise<{ ok: boolean; reason?: string }>;
  }): void {
    this.sandboxCallbacks = cb;
  }

  /** v787/v788/v789/v791 — Agent-Session-Adapter-Liste + Session-Stats + Reset + Event-Replay. */
  private agentSessionCallbacks?: {
    listAvailable: () => Array<{ name: string; capabilities: Record<string, unknown> }>;
    /** v788 — Stats für alle Sessions einer Sandbox (für UI-Anzeige). */
    listSessionsForSandbox?: (sandboxId: string) => Promise<Array<Record<string, unknown>>>;
    /** v789 — Session-Reset: CLI-State löschen + DB-Eintrag entfernen. */
    resetSession?: (sandboxId: string, agentName: string) => Promise<{ ok: boolean; reason?: string }>;
    /** v791 — Alle Events einer Session für Replay-UI. */
    listEventsForSession?: (sessionId: string, limit?: number) => Promise<Array<Record<string, unknown>>>;
  };
  setAgentSessionCallbacks(cb: {
    listAvailable: () => Array<{ name: string; capabilities: Record<string, unknown> }>;
    listSessionsForSandbox?: (sandboxId: string) => Promise<Array<Record<string, unknown>>>;
    resetSession?: (sandboxId: string, agentName: string) => Promise<{ ok: boolean; reason?: string }>;
    listEventsForSession?: (sessionId: string, limit?: number) => Promise<Array<Record<string, unknown>>>;
  }): void {
    this.agentSessionCallbacks = cb;
  }

  setInsightsCallbacks(opts: {
    list: (filter?: { category?: string; status?: string; limit?: number }) => Promise<any[]>;
    dismiss: (id: string) => Promise<void>;
    snooze: (id: string, hours: number) => Promise<void>;
    /** v928 — params: User-Eingaben für Aktionen mit inputFields ({{key}}-Platzhalter). */
    act: (id: string, params?: Record<string, unknown>) => Promise<{ ok: boolean; result?: any; reason?: string }>;
    sweep: () => Promise<{ inserted: number; refreshed: number; perAdapter: Record<string, number>; errors: string[] }>;
    stats: () => Promise<Record<string, number>>;
    dismissCategory?: (category: string) => Promise<number>;
    /** v928 — Kategorie-Mute („solche nicht mehr"). */
    muteCategory?: (category: string, muted: boolean) => Promise<void>;
    listMutedCategories?: () => Promise<string[]>;
  }): void {
    this.insightsListFn = opts.list;
    this.insightsDismissFn = opts.dismiss;
    this.insightsSnoozeFn = opts.snooze;
    this.insightsActFn = opts.act;
    this.insightsSweepFn = opts.sweep;
    this.insightsStatsFn = opts.stats;
    this.insightsDismissCategoryFn = opts.dismissCategory;
    this.insightsMuteCategoryFn = opts.muteCategory;
    this.insightsListMutedFn = opts.listMutedCategories;
  }

  // v930 — Interessen-Radar-API (Themen/Quellen/Items) + Router-Einstellungen
  private interestsCallbacks?: {
    listTopics: () => Promise<any[]>;
    createTopic: (data: { name: string; keywords?: string[] }) => Promise<any>;
    updateTopic: (id: string, patch: { status?: string; notifyThreshold?: string; keywords?: string[] }) => Promise<{ ok: boolean; reason?: string }>;
    addSource: (topicId: string, data: { kind: string; url?: string; query?: string; channel?: string }) => Promise<{ ok: boolean; source?: any; reason?: string }>;
    removeSource: (topicId: string, sourceId: string) => Promise<boolean>;
    listItems: (topicId: string, limit?: number) => Promise<any[]>;
    collectNow: (topicId?: string) => Promise<number>;
    getNotificationSettings: () => Promise<Record<string, unknown>>;
    setNotificationSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };

  setInterestsCallbacks(cb: NonNullable<HttpAdapter['interestsCallbacks']>): void {
    this.interestsCallbacks = cb;
  }

  // v934/v937 — Social: Kanäle, Content-Kalender, Items, Aktionen, Metriken
  private socialCallbacks?: {
    listChannels: () => Promise<any[]>;
    calendar: (fromIso: string, toIso: string) => Promise<any[]>;
    /** v937 */
    updateChannel?: (id: string, patch: Record<string, unknown>) => Promise<{ success: boolean; error?: string }>;
    pauseAll?: () => Promise<number>;
    listItems?: (filter: { channelId?: string; status?: string; limit?: number }) => Promise<any[]>;
    itemAction?: (id: string, action: 'approve' | 'reject' | 'publish' | 'schedule' | 'edit' | 'delete' | 'remove' | 'revise' | 'regenerate-image', extra?: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string }>;
    /** v965 — Kanal-Aktionen (Studio-Lauf, Umplanung, Auth-Check, Themen verknüpfen). */
    channelAction?: (id: string, action: 'generate' | 'replan' | 'validate-auth' | 'link-topic' | 'unlink-topic', extra?: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string }>;
    /** v966 — Beitrag aus der UI anlegen (Composer; optional terminieren/sofort posten). */
    createItem?: (payload: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string }>;
    /** v966 — Beitrag auf andere Kanäle übernehmen (formatgerecht umgeschrieben). */
    crosspost?: (id: string, channels: string[]) => Promise<{ success: boolean; display?: string; error?: string }>;
    /** v1024 — Ad-hoc-Story auf User-Zuruf: Stoff → Beiträge auf allen Familien-Kanälen. */
    planStory?: (body: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>;
    /** v1026 — Overlays unveröffentlichter Beiträge aus Basis-Assets neu anwenden. */
    refreshOverlays?: (body: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>;
    /** v1039 — Fast-Duplikate der Bild-Bibliothek aufräumen. */
    dedupLibrary?: () => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>;
    /** v1040 — alle Bibliotheks-Beschreibungen per Vision-LLM richtigstellen. */
    describeAssets?: () => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>;
    /** v1041 — Bild (Base64) als gepinntes Bibliotheks-Asset hochladen (Termin-Vorlage). */
    uploadAsset?: (body: Record<string, unknown>) => Promise<{ success: boolean; error?: string; data?: unknown }>;
    /** v1087 — Beitrag aus einem Bibliotheks-Video (Alfred textet je Ziel-Kanal). */
    assetPost?: (assetId: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    /** v1088 — Basis-Schnitt (Trim + Crossfade + Titel), Ergebnis in die Bibliothek. */
    assetEdit?: (body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    /** v1089 — „Bild beleben": Image-to-Video-Clip aus einem Bibliotheks-Bild. */
    assetAnimate?: (assetId: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    /** v1094 — Auto-Highlights: beste Momente eines Bibliotheks-Videos schneiden. */
    assetHighlights?: (assetId: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    channelMetrics?: (channelId: string) => Promise<any[]>;
    /** v948 — liefert eine generierte Mediendatei (nur Basename, kein Pfad-Traversal). */
    mediaFile?: (basename: string, width?: number) => Promise<{ data: Buffer; mimeType: string } | null>;
    /** v992 — Kommentare listen + Aktionen (reply geht LIVE auf die Plattform). */
    listComments?: (opts: { channelId?: string; status?: string }) => Promise<any[]>;
    commentAction?: (id: string, action: 'reply' | 'ignore' | 'suggest', extra?: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>;
    /** v1014 — Bild-Bibliothek: Assets listen + sperren/löschen; v1017: Motiv ändern/neu beschreiben. */
    listAssets?: () => Promise<any[]>;
    // v1078 — Sprecherstimmen (Mistral-Custom-Voices) fürs Reel-Voiceover
    listVoices?: () => Promise<any[]>;
    voiceAction?: (action: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
    assetAction?: (id: string, action: 'block' | 'unblock' | 'delete' | 'motif' | 'describe' | 'pin' | 'unpin', extra?: Record<string, unknown>) => Promise<{ success: boolean; error?: string; motif?: string }>;
    /** v1015 — Kanal-Wizard: neuen Kanal anlegen (läuft durch den Skill). */
    createChannel?: (payload: Record<string, unknown>) => Promise<{ success: boolean; display?: string; error?: string }>;
  };

  setSocialCallbacks(cb: NonNullable<HttpAdapter['socialCallbacks']>): void {
    this.socialCallbacks = cb;
  }

  /**
   * v1399 — Geräte-Projekte (cwd liegt auf einem Satelliten): Routen, die auf dem Server im Projektordner arbeiten (Git, Build,
   * Deploy, Agenten, Umgebungen …), antworten für sie mit 409. Erlaubt bleibt, was nur Projekt-Daten liest oder ändert.
   */
  private geraeteProjektIds = new Set<string>();
  setGeraeteProjektIds(ids: Set<string>): void { this.geraeteProjektIds = ids; }
  /** v1399 — Geräte-Projekt im Web: Stand (Akte mit Commits vom Gerät) und Weiterarbeiten (Plan → Owner-Bestätigung) */
  private geraeteProjektCallbacks?: { einrichtung?: (id: string, was: string, befehle?: string[]) => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>; stand: (id: string) => Promise<{ success: boolean; display?: string; error?: string }>; weiter: (id: string, text: string) => Promise<{ success: boolean; display?: string; error?: string }>; entscheiden?: (id: string, lauf: string, entscheidung: string) => Promise<{ success: boolean; display?: string; error?: string }>; frage?: (id: string, text: string) => Promise<{ success: boolean; display?: string; error?: string }>; fortsetzen?: (id: string, lauf: string) => Promise<{ success: boolean; display?: string; error?: string }>; diff?: (id: string, commit: string, datei?: string) => Promise<{ success: boolean; display?: string; error?: string }>; folge?: (id: string, was: string, folgeId?: string) => Promise<{ success: boolean; display?: string; error?: string; data?: unknown }>; mrAuto?: (id: string, an: boolean) => Promise<{ success: boolean; display?: string; error?: string }>; mergeRequests?: (id: string, an: boolean) => Promise<{ success: boolean; display?: string; error?: string }>; protokoll?: (id: string, an: boolean) => Promise<{ success: boolean; display?: string; error?: string }>; /** v1439 */ deployInfo?: (id: string) => Promise<unknown>; deploy?: (id: string, aktion: string, felder: Record<string, unknown>) => Promise<unknown> };
  setGeraeteProjektCallbacks(cb: HttpAdapter['geraeteProjektCallbacks']): void { this.geraeteProjektCallbacks = cb; }
  /** v1457 — Projekt endgültig löschen (jedes Projekt; stellt nur die Owner-Bestätigung, gelöscht wird nach dem Ja) */
  private projektLoeschenFn?: (id: string) => Promise<{ success: boolean; display?: string; error?: string }>;
  setProjektLoeschen(fn: (id: string) => Promise<{ success: boolean; display?: string; error?: string }>): void { this.projektLoeschenFn = fn; }
  private async handleProjektLoeschen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    if (!this.projektLoeschenFn) { antwort(404, { error: 'nicht verfügbar' }); return; }
    antwort(200, await this.projektLoeschenFn(decodeURIComponent(url.pathname.split('/')[3] ?? '')));
  }
  private async handleGeraeteProjekt(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.geraeteProjektCallbacks;
    const id = decodeURIComponent(url.pathname.split('/')[3] ?? '');
    if (!cb || !this.geraeteProjektIds.has(id)) { antwort(404, { error: 'kein Geräte-Projekt' }); return; }
    // v1439 — Deploy im Web: GET Stand, POST {aktion: ziel|ziel_entfernen|deploy|rollback, …Felder} (Bestätigung beim Owner)
    if (url.pathname.endsWith('/deploy')) {
      if (!cb.deployInfo || !cb.deploy) { antwort(503, { error: 'Deploy nicht verfügbar' }); return; }
      if (req.method === 'GET') { antwort(200, await cb.deployInfo(id)); return; }
      let jd: Record<string, unknown> = {};
      try { jd = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
      const aktion = String(jd.aktion ?? '');
      if (!['ziel', 'ziel_entfernen', 'deploy', 'rollback', 'hochstufen', 'remote', 'dev'].includes(aktion)) { antwort(400, { error: 'aktion muss ziel, ziel_entfernen, deploy, rollback, hochstufen, remote oder dev sein' }); return; }
      const felder = Object.fromEntries(['host', 'user', 'process_manager', 'runtime', 'app_port', 'branch', 'env_stage', 'stufe', 'auto_dev', 'name', 'von', 'nach', 'repo', 'anlegen', 'entfernen', 'dev_aktion', 'start', 'port', 'pruefung', 'kein_dienst', 'art', 'mit_claude', 'test_ordner', 'test_port', 'test_zweig', 'einrichten'].filter(k => jd[k] !== undefined && jd[k] !== '').map(k => [k, jd[k]]));
      antwort(200, await cb.deploy(id, aktion, felder));
      return;
    }
    if (req.method === 'GET') { antwort(200, await cb.stand(id)); return; }
    let text = '';
    let j: { text?: unknown; lauf?: unknown; entscheidung?: unknown } = {};
    try { j = JSON.parse((await this.readBody(req)) || '{}') as typeof j; text = typeof j.text === 'string' ? j.text.trim().slice(0, 4000) : ''; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    if (url.pathname.endsWith('/diff')) { const jd = j as { commit?: unknown; datei?: unknown }; antwort(200, cb.diff && typeof jd.commit === 'string' ? await cb.diff(id, jd.commit, typeof jd.datei === 'string' ? jd.datei : undefined) : { success: false, error: 'commit fehlt' }); return; } // v1417
    if (url.pathname.endsWith('/einrichtung')) { // v1487 — Einrichtung im Web (wie App: ok:<schritt>, pruefung_vorschlag, pruefung_setzen)
      const je = j as { befehle?: unknown };
      const befehle = Array.isArray(je.befehle) ? je.befehle.filter((b): b is string => typeof b === 'string').map(b => b.trim()).filter(Boolean) : undefined;
      antwort(200, cb.einrichtung && /^(ok:(repo|pruefung|mr|regeln|protokoll)|pruefung_vorschlag|pruefung_setzen)$/.test(text) ? await cb.einrichtung(id, text, befehle) : { success: false, error: 'text muss ok:<schritt>, pruefung_vorschlag oder pruefung_setzen sein' });
      return;
    }
    // v1512 P1 — Folgeaufträge im Web: /folge-auto {an}, /folge {aktion: liste|entfernen|hoch|runter, lauf: folge-…}
    if (url.pathname.endsWith('/folge-auto')) { const jp = j as { an?: unknown }; antwort(200, cb.folge && typeof jp.an === 'boolean' ? await cb.folge(id, jp.an ? 'auto_an' : 'auto_aus') : { success: false, error: 'an (true|false) nötig' }); return; }
    if (url.pathname.endsWith('/folge')) { const jp = j as { aktion?: unknown; lauf?: unknown }; const a = typeof jp.aktion === 'string' ? jp.aktion : 'liste'; antwort(200, cb.folge && ['liste', 'entfernen', 'hoch', 'runter'].includes(a) ? await cb.folge(id, a, typeof jp.lauf === 'string' ? jp.lauf : undefined) : { success: false, error: 'aktion muss liste, entfernen, hoch oder runter sein' }); return; }
    if (url.pathname.endsWith('/mr-auto')) { const jp = j as { an?: unknown }; antwort(200, cb.mrAuto && typeof jp.an === 'boolean' ? await cb.mrAuto(id, jp.an) : { success: false, error: 'an (true|false) nötig' }); return; } // v1458
    if (url.pathname.endsWith('/merge-requests')) { const jp = j as { an?: unknown }; antwort(200, cb.mergeRequests && typeof jp.an === 'boolean' ? await cb.mergeRequests(id, jp.an) : { success: false, error: 'an (true|false) nötig' }); return; } // v1455
    if (url.pathname.endsWith('/protokoll')) { const jp = j as { an?: unknown }; antwort(200, cb.protokoll && typeof jp.an === 'boolean' ? await cb.protokoll(id, jp.an) : { success: false, error: 'an (true|false) nötig' }); return; } // v1425
    if (url.pathname.endsWith('/fortsetzen')) { antwort(200, cb.fortsetzen && typeof j.lauf === 'string' ? await cb.fortsetzen(id, j.lauf) : { success: false, error: 'lauf fehlt' }); return; } // v1415
    if (url.pathname.endsWith('/frage')) { antwort(200, cb.frage && text ? await cb.frage(id, text) : { success: false, error: 'text fehlt (die Frage)' }); return; } // v1404
    if (url.pathname.endsWith('/entscheiden')) { antwort(200, cb.entscheiden && typeof j.lauf === 'string' && typeof j.entscheidung === 'string' ? await cb.entscheiden(id, j.lauf, j.entscheidung) : { success: false, error: 'lauf und entscheidung (freigeben|ablehnen) nötig' }); return; } // v1403
    if (!text) { antwort(400, { error: 'text fehlt (was soll als Nächstes passieren?)' }); return; }
    antwort(200, await cb.weiter(id, text));
  }
  /** I4b — Wartungsfenster, Sperrzeiten, Benachrichtigungsregeln fürs Web (dieselben Aktionen und Prüfungen wie im Gespräch) */
  private wartungCallbacks?: { aktion: (userId: string, body: Record<string, unknown>) => Promise<unknown> };
  setWartungCallbacks(cb: HttpAdapter['wartungCallbacks']): void { this.wartungCallbacks = cb; }
  private async handleWartung(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.wartungCallbacks;
    if (!cb) { antwort(503, { error: 'Wartung nicht verfügbar' }); return; }
    const userId = await this.ownerAnfrage(req);
    if (userId === null) { antwort(403, { error: 'Nur für den Owner' }); return; }
    if (req.method === 'GET') { antwort(200, await cb.aktion(userId, { action: 'wartung_liste' })); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    if (!['fenster_anlegen', 'sperre_anlegen', 'benachrichtigung_anlegen', 'wartung_entfernen'].includes(String(body.action))) { antwort(400, { error: 'unbekannte Aktion' }); return; }
    antwort(200, await cb.aktion(userId, body));
  }

  /** Vorhaben-Übersicht im Web (Owner 22.10.: „ich sehe die Changes nirgends — was ist geplant?“): Vorhaben, Architektur, Changes, Einwände, Soll/Ist */
  private vorhabenCallbacks?: { liste: (uid: string) => Promise<unknown>; detail: (uid: string, id: string) => Promise<unknown>; sollIst: (uid: string, id: string) => Promise<unknown> };
  setVorhabenCallbacks(cb: HttpAdapter['vorhabenCallbacks']): void { this.vorhabenCallbacks = cb; }
  private async handleVorhaben(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.vorhabenCallbacks;
    if (!cb) { antwort(503, { error: 'Vorhaben nicht verfügbar' }); return; }
    const uid = await this.ownerAnfrage(req);
    if (uid === null) { antwort(403, { error: 'Nur für den Owner' }); return; }
    const teile = url.pathname.split('/').filter(Boolean); // api, vorhaben, <id>, [soll-ist]
    try {
      if (teile.length === 2 && req.method === 'GET') { antwort(200, await cb.liste(uid)); return; }
      if (teile.length === 3 && req.method === 'GET') { antwort(200, await cb.detail(uid, teile[2]!)); return; }
      if (teile.length === 4 && teile[3] === 'soll-ist' && req.method === 'POST') { antwort(200, await cb.sollIst(uid, teile[2]!)); return; }
      antwort(404, { error: 'unbekannt' });
    } catch (err) { antwort((err as { status?: number }).status ?? 400, { error: (err as Error).message.slice(0, 200) }); }
  }

  /** I4c — Tresor im Web: Werte gehen direkt an den Server, nie über das Modell; Antworten enthalten nie Werte */
  private tresorCallbacks?: { liste: (uid: string) => Promise<unknown>; setze: (uid: string, b: Record<string, unknown>) => Promise<unknown>; entferne: (uid: string, name: string) => Promise<unknown>; zeige?: (uid: string, name: string) => Promise<unknown> };
  setTresorCallbacks(cb: HttpAdapter['tresorCallbacks']): void { this.tresorCallbacks = cb; }
  private async handleTresor(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.tresorCallbacks;
    if (!cb) { antwort(503, { error: 'Tresor nicht verfügbar' }); return; }
    const uid = await this.ownerAnfrage(req);
    if (uid === null) { antwort(403, { error: 'Nur für den Owner' }); return; }
    try {
      if (req.method === 'GET') { antwort(200, await cb.liste(uid)); return; }
      let body: Record<string, unknown> = {};
      try { body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
      if (body.action === 'setzen') { antwort(200, await cb.setze(uid, body)); return; }
      if (body.action === 'entfernen') { antwort(200, await cb.entferne(uid, String(body.name ?? ''))); return; }
      // v1745 (Owner 01.11.: Zugangsdaten zum manuellen Verbinden ansehen) — nur mit der Web-Anmeldung des Owners, nie mit dem API-Token
      // (das liegt am Server und wird auch von Automatik benutzt); der Wert geht nur an diese Antwort, jeder Abruf steht im Protokoll
      if (body.action === 'anzeigen') {
        if (!uid) { antwort(403, { error: 'Anzeigen nur mit der Web-Anmeldung des Owners, nicht mit dem API-Token' }); return; }
        if (!cb.zeige) { antwort(503, { error: 'nicht verfügbar' }); return; }
        antwort(200, await cb.zeige(uid, String(body.name ?? ''))); return;
      }
      antwort(400, { error: 'unbekannte Aktion' });
    } catch (err) { antwort((err as { status?: number }).status ?? 400, { error: (err as Error).message.slice(0, 200) }); }
  }

  /** Einwand (Owner 22.10.) — Einwände zu Changes im Web erfassen/lesen (dieselbe Skill-Aktion wie im Gespräch, nur Owner) */
  private async handleEinwand(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.wartungCallbacks;
    if (!cb) { antwort(503, { error: 'nicht verfügbar' }); return; }
    const userId = await this.ownerAnfrage(req);
    if (userId === null) { antwort(403, { error: 'Nur für den Owner' }); return; }
    if (req.method === 'GET') { antwort(200, await cb.aktion(userId, { action: 'einwaende', change: url.searchParams.get('change') ?? '' })); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    antwort(200, await cb.aktion(userId, { action: 'einwand', change: String(body.change ?? ''), bezug: String(body.bezug ?? 'gesamt'), text: String(body.text ?? ''), quelle: 'web' }));
  }

  /** v1429 R4a — Beobachter-Regeln fürs Web (dieselben wie App und Gespräch) */
  private beobachterCallbacks?: { liste: () => Promise<unknown>; anlegen: (b: Record<string, unknown>) => Promise<unknown>; aendern: (id: string, b: Record<string, unknown>) => Promise<unknown> };
  setBeobachterCallbacks(cb: HttpAdapter['beobachterCallbacks']): void { this.beobachterCallbacks = cb; }
  private async handleBeobachter(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    const cb = this.beobachterCallbacks;
    if (!cb) { antwort(503, { error: 'Beobachter nicht verfügbar' }); return; }
    const id = url.pathname.split('/')[3];
    if (req.method === 'GET') { antwort(200, await cb.liste()); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    antwort(200, id ? await cb.aendern(id, body) : await cb.anlegen(body));
  }

  /** @internal v1399 — gesperrte Route eines Geräte-Projekts? (exportiert über die Klasse für Tests) */
  geraeteProjektGesperrt(pathname: string): boolean {
    const m = /^\/api\/projects\/([^/]+)\/([^/]+)/.exec(pathname);
    if (!m || !this.geraeteProjektIds.has(decodeURIComponent(m[1]!))) return false;
    return !GERAETE_PROJEKT_ERLAUBT.has(m[2]!);
  }

  private projectsCallbacks?: {
    list: (filter?: { status?: string }) => Promise<any[]>;
    get: (id: string) => Promise<{ project: any; sessions: any[]; openItems: any[]; decisions: any[]; health: Record<string, any> } | null>;
    /** v658 — Work-Stats Aggregation pro Projekt */
    workStats?: (id: string) => Promise<{
      total: { count: number; totalSeconds: number; runningCount: number };
      byType: Array<{ sessionType: string; count: number; totalSeconds: number; completedCount: number }>;
      byAgent: Array<{ agent: string; count: number; totalSeconds: number }>;
    } | null>;
    /** v658 — Chat-History für Projekt-Conversation */
    chatHistory?: (id: string, limit: number) => Promise<{ conversationId: string; messages: Array<{ id: string; role: string; content: string; createdAt: string }> } | null>;
    /** v847 — Chat-Action-Tracking: Liste pro Projekt */
    listChatActions?: (id: string, limit: number) => Promise<Array<Record<string, unknown>>>;
    /** v847 — Chat-Action-Detail */
    getChatAction?: (actionId: string) => Promise<Record<string, unknown> | null>;
    /** v851 — Liste der Features pro Projekt (status-filterbar). */
    listProjectFeatures?: (projectId: string, opts?: { status?: string }) => Promise<Array<Record<string, unknown>>>;
    /** v851 — Cross-Project-Suche im Feature-Library (visibility-respektiert). */
    searchFeatures?: (query: string, limit: number) => Promise<Array<Record<string, unknown>>>;
    /** v851 — Visibility eines Features ändern (manuell role-shared aktivieren). */
    setFeatureVisibility?: (featureId: string, visibility: string) => Promise<boolean>;
    /** v851 — Pending Feature confirmen (status=confirmed) oder rejecten. */
    confirmFeature?: (featureId: string, action: 'confirm' | 'reject') => Promise<boolean>;
    /** v851 — Feature retiren. */
    retireFeature?: (featureId: string, reason?: string) => Promise<boolean>;
    /** v659 — Letzte Deploys aus Memory parsed + auto-detected runtime aus cwd */
    lastDeploys?: (id: string) => Promise<{
      deploys: Array<{ host: string; user: string; runtime?: string; processManager?: string; composeVariant?: string; port?: number; verified?: boolean; date?: string }>;
      detectedRuntime?: string;
      detectionReason?: string;
    }>;
    /** v659 — Deploy-Trigger mit Form-Params (process_manager, host, user, port, runtime, branch) */
    triggerDeploy?: (id: string, input: Record<string, unknown>) => Promise<{ success: boolean; data?: unknown; error?: string; display?: string }>;
    /** v663a — Roadmap-Items eines Projekts (grouped by milestone) */
    listRoadmap?: (id: string) => Promise<Record<string, any[]>>;
    /** v663a — Roadmap-Felder eines Open-Items setzen (milestone/order/estimated) */
    updateOpenItemRoadmap?: (itemId: string, patch: { milestone?: string | null; order?: number | null; estimatedHours?: number | null }) => Promise<boolean>;
    /** v663a — Alle open Items eines Milestones zu einem Project-Agent-Goal aggregieren und starten */
    implementMilestone?: (id: string, milestone: string) => Promise<{ ok: boolean; taskId?: string; itemCount?: number; error?: string }>;
    /** v663b — Automations CRUD + Templates-Liste + Run-Now */
    listAutomations?: (projectId: string) => Promise<any[]>;
    listAutomationTemplates?: () => Promise<any[]>;
    addAutomation?: (projectId: string, input: Record<string, unknown>) => Promise<any | null>;
    updateAutomation?: (id: string, patch: Record<string, unknown>) => Promise<boolean>;
    deleteAutomation?: (id: string) => Promise<boolean>;
    runAutomationNow?: (id: string) => Promise<{ ok: boolean; output?: string; error?: string }>;
    /** v665b — Cluster-Move: Shares listen + Move preflight + execute */
    listClusterShares?: () => Promise<Array<{ id: string; name?: string; mountPath: string; type: string; readOnly: boolean; available: boolean; writable: boolean; reason?: string }>>;
    moveProjectPreflight?: (projectId: string, target: { storageType: string; shareId?: string; nodeId?: string }) => Promise<any>;
    moveProject?: (projectId: string, target: { storageType: string; shareId?: string; nodeId?: string }, opts: { excludes?: string[]; keepSource?: boolean }) => Promise<{ ok: boolean; sourceCwd?: string; targetCwd?: string; durationMs?: number; error?: string }>;
    create: (input: Record<string, unknown>) => Promise<any>;
    update: (id: string, patch: Record<string, unknown>) => Promise<any | null>;
    archive: (id: string) => Promise<boolean>;
    addOpenItem: (projectId: string, input: Record<string, unknown>) => Promise<any | null>;
    /** v704 — Erweitert: status + title + description. Status-only bleibt rückwärtskompatibel.
     *  v875 — depends_on: Item-Abhängigkeiten (Array von Item-IDs; null/[] löscht). */
    updateOpenItem: (itemId: string, patch: { status?: string; title?: string; description?: string | null; depends_on?: string[] | null }) => Promise<boolean>;
    /** v815 P1 — manuelle Decision-Erstellung (vorher nur via Session-Summary). */
    addDecision?: (projectId: string, input: { title: string; choice: string; rationale?: string }) => Promise<any | null>;
    listHealthLog: (id: string, limit: number) => Promise<any[]>;
    // v641 — Bulk-Work + Audit
    workOnOpenItems?: (projectId: string, itemIds: string[], maxItems: number) => Promise<{ ok: boolean; taskId?: string; mode?: string; liveTaskId?: string; reason?: string }>;
    /** v870 — Deep-Verify: read-only Codebase-Prüfung markierter/aller Items. */
    deepVerifyItems?: (projectId: string, itemIds: string[] | undefined, maxItems: number) => Promise<{ ok: boolean; liveTaskId?: string; itemCount?: number; skippedForCap?: number; reason?: string }>;
    deepVerifyResult?: (taskId: string) => Promise<Record<string, unknown> | null>;
    /** v872 — Repo-Status-Karte: frischer Git-Zustand (branch/sha/dirty/ahead/behind) on-demand. */
    repoStatus?: (projectId: string) => Promise<Record<string, unknown>>;
    /** v872 — CI-Pipeline-Status des aktuellen Branches je konfiguriertem Forge-Provider. */
    pipelineStatus?: (projectId: string) => Promise<{ pipelines: Array<{ provider: string; state: string; url?: string; ref: string }>; reason?: string }>;
    /** v874 — offene MRs/PRs des Projekts je konfiguriertem Forge-Provider. */
    listMergeRequests?: (projectId: string) => Promise<{ mergeRequests: Array<Record<string, unknown>>; reason?: string }>;
    /** v875 — Wochen-Budget-Status (Soft-Budget + CLI-Kosten der letzten 7 Tage). */
    budgetStatus?: (projectId: string) => Promise<{ budgetWeeklyUsd: number | null; spent7dUsd: number; error?: string }>;
    /** v873 — Docs-Tab: Markdown-Dateien des Projekt-CWDs auflisten/lesen (traversal-sicher). */
    listDocs?: (projectId: string) => Promise<{ files: Array<{ path: string; sizeBytes: number; modifiedAt: string }>; error?: string }>;
    readDoc?: (projectId: string, relPath: string) => Promise<Record<string, unknown>>;
    /** v873 — Dependency-Panel: strukturierte Outdated-Liste + Update-Lauf (async Code-Agent). */
    depsStatus?: (projectId: string) => Promise<Record<string, unknown>>;
    updateDependencies?: (projectId: string, packages?: string[]) => Promise<{ ok: boolean; liveTaskId?: string; reason?: string }>;
    /** v879 — Codebase-Review (read-only, optional Gegenprüfung durch andere CLI-Agents). */
    reviewCodebase?: (projectId: string, opts?: { scope?: string; reviewAgent?: string; crossCheckAgents?: string[] }) => Promise<{ ok: boolean; liveTaskId?: string; reason?: string }>;
    reviewResult?: (taskId: string) => Promise<Record<string, unknown> | null>;
    listCodeAgents?: () => Promise<{ agents: string[] }>;
    /** v889b — laufende CLI-Agents (für Busy-Badge). */
    agentBusy?: () => Promise<{ busy: Array<{ cli: string; projectId: string; kind: string }> }>;
    /** v880 — Feature-Discovery: Vorschläge generieren, Entscheidung pro Vorschlag (reject→Library, accept→Plan-Lauf). */
    suggestFeatures?: (projectId: string, opts?: { focus?: string; agents?: string[] }) => Promise<{ ok: boolean; liveTaskId?: string; reason?: string }>;
    suggestResult?: (taskId: string) => Promise<Record<string, unknown> | null>;
    featureDecision?: (projectId: string, opts: { title: string; description?: string; decision: 'accept' | 'reject'; agent?: string }) => Promise<{ ok: boolean; liveTaskId?: string; reason?: string }>;
    // v897 — mehrere Facetten zu EINEM konsolidierten Plan/Milestone
    planFeaturesCombined?: (projectId: string, opts: { features: Array<{ title: string; description?: string }>; name?: string; agent?: string }) => Promise<{ ok: boolean; liveTaskId?: string; reason?: string }>;
    // v898 — bestehende Roadmap-Milestones nachträglich zu EINEM Feature zusammenführen (Re-Tag)
    consolidateMilestones?: (projectId: string, opts: { milestones: string[]; name?: string; agent?: string; withPlan?: boolean }) => Promise<{ ok: boolean; liveTaskId?: string; milestone?: string; retagged?: number; planned?: boolean; reason?: string }>;
    auditOpenItems?: (projectId: string) => Promise<{ data?: any; display?: string }>;
    // v642 — Bulk-Close
    bulkCloseItems?: (projectId: string, itemIds: string[]) => Promise<{ closed: number; failed: string[] }>;
    // v643 — Commits per Project + per Session
    listProjectCommits?: (projectId: string, limit: number) => Promise<any[]>;
    listSessionCommits?: (sessionId: string) => Promise<any[]>;
    // v742 — Re-Match Open-Items gegen letzten Session-Lauf
    reMatchOpenItems?: (projectId: string) => Promise<{ ok: boolean; matched?: number; resolved?: number; considered?: number; candidates?: number; filesUsed?: number; reason?: string }>;
    // v824 — Agent-Conventions (CLAUDE.md/AGENTS.md) Phase 1 vollständig
    conventionsStatus?: (projectId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsGenerate?: (projectId: string, opts: { packagePath?: string; language?: 'de' | 'en'; tier?: 'fast' | 'default' | 'strong' }) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsApply?: (projectId: string, opts: { packagePath?: string; content?: string; commitToGit?: boolean; outputs?: string[] }) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsRefresh?: (projectId: string, opts: { packagePath?: string; language?: 'de' | 'en' }) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsDriftCheck?: (projectId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsHistory?: (projectId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsRollback?: (projectId: string, historyId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsListLessons?: (projectId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsConsolidateLessons?: (projectId: string, packagePath?: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsListPackages?: (projectId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsGenerateAllPackages?: (projectId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsEffectiveness?: (projectId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsSectionHealth?: (projectId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsGlobalPatterns?: () => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsGetConfigOverrides?: (projectId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    conventionsSetConfigOverrides?: (projectId: string, overrides: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
    // v797 — Manueller Health-Check-Trigger statt 6h-Schedule warten
    triggerHealthCheck?: (projectId: string) => Promise<{ ok: boolean; probes?: Array<{ probe: string; status: string; details?: string }>; reason?: string }>;
  };

  setProjectsCallbacks(cbs: typeof HttpAdapter.prototype.projectsCallbacks): void {
    this.projectsCallbacks = cbs;
  }

  setCmdbCallbacks(cbs: CmdbCallbacks): void { this.cmdbCallbacks = cbs; }
  setItsmCallbacks(cbs: ItsmCallbacks): void { this.itsmCallbacks = cbs; }
  setDocsCallbacks(cbs: DocsCallbacks): void { this.docsCallbacks = cbs; }

  // ── Log Viewer + Cluster Operations ────────────────────────
  private logCallbacks?: {
    // v681 — since (Unix-ms cutoff) + offset (skip N newest, dann lines davor)
    readAppLog: (lines: number, level?: string, filter?: string, fileIndex?: number, since?: number, offsetFromTail?: number) => Promise<{ lines: Array<Record<string, unknown>>; total: number; file: string; files?: Array<{ name: string; size: number; modified: string }> }>;
    readAuditLog: (lines: number, level?: string, filter?: string, fileIndex?: number) => Promise<{ lines: Array<Record<string, unknown>>; total: number; file: string; files?: Array<{ name: string; size: number; modified: string }> }>;
    streamAppLog: (res: http.ServerResponse, level?: string, filter?: string) => () => void;
  };
  private clusterCallbacks?: {
    getHealth: () => Promise<Record<string, unknown>>;
  };
  /** v866 — CLI-Agent-Usage-Übersicht (eigene Subscriptions/Keys, getrennt von llm_usage). */
  private cliUsageCallback?: (days?: number) => Promise<Record<string, unknown> | null>;

  setLogCallbacks(cbs: typeof HttpAdapter.prototype.logCallbacks): void { this.logCallbacks = cbs; }
  setClusterCallbacks(cbs: typeof HttpAdapter.prototype.clusterCallbacks): void { this.clusterCallbacks = cbs; }
  setCliUsageCallback(cb: typeof HttpAdapter.prototype.cliUsageCallback): void { this.cliUsageCallback = cb; }
  /** v1162 — Jarvis Schicht 0: Lebenszeichen-Kachel (Jobs, Provider-Puls, Proben, offene Meldungen). */
  private lebenszeichenCallback?: () => Promise<Record<string, unknown>>;
  /** v1224 — Geräte (Satelliten): Pairing, Liste, Widerruf, WebSocket-Upgrade. */
  private geraeteCallbacks?: {
    pairingCode(): Promise<{ code: string; gueltigBis: string } | { fehler: string }> | { code: string; gueltigBis: string } | { fehler: string };
    /** v1535 — Kopplungscode aus der App (Gerätetoken eines Owner-Geräts); undefined = kein Owner-Gerät */
    kopplungsCode?(geraetId: string): Promise<{ code: string; gueltigBis: string } | { fehler: string } | undefined>;
    paare(body: Record<string, unknown>, remote: string): Promise<{ ok: true; id: string; token: string; name: string; skillName: string } | { ok: false; grund: string }>;
    liste(): Promise<unknown[]>;
    widerrufe(id: string): Promise<boolean>;
    upgrade(req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void;
    /** v1232 — Gerätetoken → Identität des Geräts für die Sitzung (userId = Plattform-Kennung des Alias, an den Owner gebunden). */
    authentifiziere?(token: string): Promise<{ userId: string; geraetId: string; name: string } | undefined>;
    /** v1258 — Satelliten-Autoupdate: Info und Tarball des aktuellen Releases. */
    updateInfo?(): { version: string; sha256: string; groesse: number; signatur: string; datei: string } | undefined;
    updateStream?(): import('node:fs').ReadStream | undefined;
    /** v1322 — Desktop-App-Releases je Plattform (M6): Info und Installer-Datei. */
    appUpdateInfo?(plattform: string): { plattform: string; version: string; datei: string; sha256: string; groesse: number; zeit: string } | undefined;
    appUpdateStream?(plattform: string, datei: string): import('node:fs').ReadStream | undefined;
    /** v1251 — Hör-Relais (Echtzeit-Transkription) für die Sitzung. */
    hoerenUpgrade?(req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void;
    /** v1318 — Nachricht an die Sitzung eines Geräts ohne offenen SSE-Strom (Ergebnis einer Freigabe, Fortsetzung). */
    nachricht?(geraetId: string, text: string, anhang?: { name: string; mime: string; base64: string }, faden?: string): boolean; // v1325 Anhang, v1328 Faden
    /** v1314 — letzte Nachrichten der Sitzung dieses Geräts (Desktop-App zeigt den Verlauf beim Start); v1328 je Faden. */
    /** v1352 — laufende Anfrage einer Sitzung abbrechen (App-Knopf „Stopp"); true = es lief etwas. */
    abbrechen?(chatId: string, userId: string): boolean;
    /** v1354 — Anfrage eines anderen Kanals (Arbeits-ID) abbrechen; undefined = kein Owner-Gerät (403). */
    arbeitAbbrechen?(geraetId: string, arbeit: string): Promise<boolean | undefined>;
    /** v1975 — laufende Anfragen + Changes in Arbeit; undefined = kein Owner-Gerät */
    arbeitLaufend?(geraetId: string): Promise<{ anfragen: unknown[]; changes: unknown[] } | undefined>;
    /** v1351 — Fehlermeldung der Desktop-App ins Log; false = Grenze erreicht (429). */
    appMeldung?(geraetId: string, name: string, m: { art: string; text: string; version: string; plattform: string }): boolean;
    verlauf?(geraetId: string, limit: number, faden?: string, archiv?: string, um?: string, vor?: string): Promise<Array<{ rolle: 'user' | 'assistant' | 'system'; text: string; zeit: string; insight?: boolean; anhaenge?: Array<{ id: string; name: string; mime: string; groesse: number }> }>>; // v1350 um = Fundstelle
    /** v1350 — Suche im Verlauf der Gespräche, die das Gerät lesen darf. */
    suche?(geraetId: string, text: string, limit: number): Promise<Array<{ rolle: 'user' | 'assistant'; text: string; zeit: string; faden: string | null; gespraech: string }>>;
    /** v1350 — Übersicht abgelegter Anhänge (neueste zuerst). */
    anhaenge?(geraetId: string, limit: number): Promise<Array<{ id: string; name: string; mime: string; groesse: number; zeit: string; faden: string | null }>>;
    /** v1347 — abgelegten Anhang einer Nachricht abrufen (undefined = unbekannt, abgelaufen oder nicht erlaubt). */
    anhang?(geraetId: string, id: string): Promise<{ daten: Buffer; name: string; mime: string } | undefined>; // v1336 system = interne Fortsetzung
    /** v1505 — eigene hochgeladene Datei aus dem Dateispeicher (Vorschau im Verlauf); nur Owner-Geräte, nur Owner-Schlüssel. */
    datei?(geraetId: string, key: string): Promise<{ daten: Buffer; name: string; mime: string } | undefined>;
    /** v1506 D5 — Kontomenü der App (Kosten, Herkunft, Budget nur als Anzeige, Geräte); undefined = kein Owner-Gerät. */
    konto?(geraetId: string): Promise<unknown | undefined>;
    /** v1518 Phase 5 H2 — Push: GET Stand, POST {art, token, umgebung} (Token-Meldung) oder {telegramStumm} (Schalter, nur Owner-Geräte) */
    push?(geraetId: string, body?: Record<string, unknown>): Promise<{ status: number; antwort: unknown }>;
    /** v1519 H2 — Antwort einer Gerätesitzung fertig (Push, wenn die App nicht mehr vorne ist) */
    antwortFertig?(geraetId: string, faden?: string): void;
    /** v1520 — Zwischenablage-Ablage des Handys: ohne id Liste, mit id abgeholt */
    ablage?(geraetId: string, id?: string): Promise<{ status: number; antwort: unknown }>;
    /** v1522 — Standortzone des Handys melden; Vorschlag „Zuhause“ aus Home Assistant */
    zone?(geraetId: string, body: Record<string, unknown>): Promise<{ status: number; antwort: unknown }>;
    zonenVorschlag?(geraetId: string): Promise<{ status: number; antwort: unknown }>;
    /** v1528 — iOS-Fokus des Handys (Fokusfilter) */
    fokus?(geraetId: string, body: Record<string, unknown>): Promise<{ status: number; antwort: unknown }>;
    /** v1521 — Inhalt einer abgelegten Datei (nur das eigene Gerät) */
    ablageDatei?(geraetId: string, id: string): Promise<{ name: string; data: Buffer } | undefined>;
    /** v1328 — Gesprächsfäden der Sitzung (Redesign Stufe 2): Liste und Löschen; v1330 kanalunabhängig, mit Archiv alter Sitzungen. */
    faeden?(geraetId: string): Promise<Array<{ faden: string | null; titel: string; zeit: string; anzahl: number; archiv?: string }>>;
    fadenLoeschen?(geraetId: string, faden: string): Promise<boolean>;
    /** v1334 — Spiegel-Schalter des Owners lesen/setzen (nur Geräte des Owners; sonst undefined = 403). */
    spiegelung?(geraetId: string, setzen?: boolean): Promise<boolean | undefined>;
    /** v1335 — Faden umbenennen (nur Geräte des Owners). */
    fadenUmbenennen?(geraetId: string, faden: string, titel: string): Promise<boolean>;
    fadenSetzen?(geraetId: string, faden: string, aenderung: { angeheftet?: boolean; archiviert?: boolean; projekt?: string | null }): Promise<boolean>; // v1497, v1499 projekt
    fadenProjekte?(geraetId: string): Promise<Array<{ id: string; name: string; aktualisiert: string; geraet?: string }> | undefined>; // v1499
    fadenAbzweigen?(geraetId: string, quelle: string | null, bis?: string): Promise<{ faden: string; titel: string; kopiert: number } | undefined>; // v1500
    fadenAufgabe?(geraetId: string, faden: string | null, a: { name: string; auftrag: string; art: string; wert: string }): Promise<{ ok: boolean; text: string }>; // v1500
    fadenZusammenfassung?(geraetId: string, faden: string | null, neu: boolean): Promise<Record<string, unknown> | undefined>; // v1501
    fadenLesezeichen?(geraetId: string, faden: string | null, setzen?: { schluessel: string; text: string; an: boolean }): Promise<Array<{ schluessel: string; text: string; zeit: string }> | undefined>; // v1504
    /** v1510 D6a — 👍/👎 je Antwort: GET Liste, POST {schluessel, wert 1|-1|0, grund?, frage?, antwort?} */
    fadenBewertung?(geraetId: string, faden: string | null, setzen?: { schluessel: string; wert: number; grund?: string; frage?: string; antwort?: string }): Promise<{ bewertungen: Array<{ schluessel: string; wert: number; grund?: string }>; korrektur?: string } | undefined>;
    /** v1510 D6b — Stufen (Modell, Gründlichkeit) und Modell der letzten Antwort */
    stufen?(geraetId: string, faden: string | null): Promise<unknown | undefined>;
    /** v1343 — Sammlung „Hinweise" (Insights mit Status): Liste und Entscheidung; undefined = kein Owner-Gerät (403). */
    hinweise?(geraetId: string): Promise<unknown[] | undefined>;
    /** v1696 — werte: Eingaben zu den Feldern des Hinweises (z. B. Adresse, Geburtstag) */
    hinweisEntscheiden?(geraetId: string, id: string, aktion: string, werte?: Record<string, string>): Promise<{ ok: boolean; grund?: string } | undefined>;
    /** v1353 — native Ansichten der Desktop-App (Aufgaben, Erinnerungen, Gedächtnis, Vorgänge); undefined = kein Owner-Gerät (403). */
    ownerAnsichten?(geraetId: string): Promise<GeraetOwnerAnsichten | undefined>;
    /** v1249 — blockweiser Dateitransfer. */
    transfer?(art: 'start' | 'block' | 'status' | 'fertig' | 'lesen', p: { id?: string; geraetId?: string; body?: unknown; offset?: number; laenge?: number; data?: Buffer }): Promise<unknown> | unknown;
  };
  /** v1232 — Identität des Geräts je Anfrage, wenn der Ausweis ein Gerätetoken war. */
  private readonly geraetIdentitaet = new WeakMap<http.IncomingMessage, { userId: string; geraetId: string; name: string }>();
  setGeraeteCallbacks(cb: NonNullable<HttpAdapter['geraeteCallbacks']>): void { this.geraeteCallbacks = cb; }
  setLebenszeichenCallback(cb: typeof HttpAdapter.prototype.lebenszeichenCallback): void { this.lebenszeichenCallback = cb; }
  /** v1185 — Kachel Vorgänge */
  private vorgaengeCallback?: () => Promise<Record<string, unknown>>;
  setVorgaengeCallback(cb: typeof HttpAdapter.prototype.vorgaengeCallback): void { this.vorgaengeCallback = cb; }
  /** v1186 — Entscheidung des Owners zu einem Vorgang */
  private vorgangEntscheidungCallback?: (id: string, status: 'erledigt' | 'verworfen', notiz?: string) => Promise<unknown>;
  setVorgangEntscheidungCallback(cb: typeof HttpAdapter.prototype.vorgangEntscheidungCallback): void { this.vorgangEntscheidungCallback = cb; }

  async connect(): Promise<void> {
    this.status = 'connecting';

    const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
      this.handleRequest(req, res);
    };

    const tlsOpts = await this.resolveTls();
    if (tlsOpts) {
      // Phase 5 H1 (Spec Geräte §20.5 Punkt 6) — Fingerabdruck des öffentlichen Schlüssels (SPKI, SHA-256) für den Kopplungs-QR
      try { this.tlsFingerabdruck = spkiFingerabdruck(tlsOpts.cert); } catch { this.tlsFingerabdruck = undefined; }
      this.server = https.createServer(tlsOpts, handler);
      // Also start a plain HTTP server for Sonos TTS file serving
      // Sonos speakers cannot access HTTPS with self-signed certs
      const httpPort = this.port + 2; // e.g., 3422 if main port is 3420 (port+1 is used by cluster discovery)
      const httpHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
        // Only serve /files/tts/ on the plain HTTP port — reject everything else
        if (req.url?.startsWith('/files/tts/')) {
          this.handleRequest(req, res);
        } else {
          res.writeHead(403, { 'Content-Type': 'text/plain' });
          res.end('Use HTTPS for API access');
        }
      };
      this.httpFallbackServer = http.createServer(httpHandler);
      this.httpFallbackServer.listen(httpPort, this.host, () => {
        console.log(`[HttpAdapter] HTTP fallback for Sonos TTS file serving on port ${httpPort}`);
      });
    } else {
      this.server = http.createServer(handler);
    }

    // v698 — WebSocket-Upgrade-Handler für Sandbox-Preview (HMR via WebSocket)
    this.server.on('upgrade', (req, socket, head) => {
      try {
        const u = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        const m = u.pathname.match(/^\/preview\/([a-zA-Z0-9-]{8,})(\/.*)?$/);
        if (m) {
          this.handleSandboxProxyUpgrade(req, socket, head, u, m[1], m[2] ?? '/').catch(err => {
            try { socket.write(`HTTP/1.1 500 Internal Server Error\r\n\r\nUpgrade failed: ${(err as Error).message}\n`); socket.destroy(); } catch { /* */ }
          });
          return;
        }
        // v715 — Referer-basiertes Routing für HMR-WebSocket (Next.js verwendet absolute
        // Pfade wie /_next/webpack-hmr ohne /preview/-Prefix)
        const referer = req.headers.referer ?? req.headers.origin ?? '';
        const refererMatch = referer.match(/\/preview\/([a-zA-Z0-9-]{8,})\//);
        if (refererMatch && !u.pathname.startsWith('/api') && !u.pathname.startsWith('/alfred')) {
          this.handleSandboxProxyUpgrade(req, socket, head, u, refererMatch[1], u.pathname).catch(err => {
            try { socket.write(`HTTP/1.1 500 Internal Server Error\r\n\r\nUpgrade failed: ${(err as Error).message}\n`); socket.destroy(); } catch { /* */ }
          });
          return;
        }
        // v1251 — Hör-Relais: Gerätetoken im Authorization-Header, Audio als Binärrahmen
        if (u.pathname === '/api/geraete/hoeren' && this.geraeteCallbacks?.hoerenUpgrade) {
          this.geraeteCallbacks.hoerenUpgrade(req, socket, head);
          return;
        }
        // v1224 — Geräte-Satelliten (Token-Prüfung im Gateway nach dem hallo)
        if (u.pathname === '/api/geraete/ws' && this.geraeteCallbacks) {
          this.geraeteCallbacks.upgrade(req, socket, head);
          return;
        }
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
      } catch {
        try { socket.destroy(); } catch { /* */ }
      }
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.listen(this.port, this.host, () => {
        resolve();
      });
      this.server!.once('error', reject);
    });

    this.status = 'connected';
    this.emit('connected');
  }

  async disconnect(): Promise<void> {
    // Close all active SSE streams
    for (const [chatId, res] of this.streams) {
      this.writeSseEvent(res, 'done', { type: 'done' });
      res.end();
      this.streams.delete(chatId);
    }

    // Close the servers
    if (this.httpFallbackServer) {
      this.httpFallbackServer.close();
      this.httpFallbackServer = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => {
        this.server!.close(() => resolve());
      });
      this.server = null;
    }

    this.status = 'disconnected';
    this.emit('disconnected');
  }

  async sendMessage(chatId: string, text: string, _options?: SendMessageOptions): Promise<string> {
    const id = `api-resp-${++this.messageCounter}`;
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'response', { type: 'response', text });
    } else if (chatId.startsWith('sitzung:') && this.geraeteCallbacks?.nachricht) {
      // v1318 — Realfall Mac 09.10.: Ergebnis der freigegebenen Aktion („✅ datei_ablegen …") ging ins Leere, weil der
      // SSE-Strom der Frage längst zu war; die Sitzung sah nur „Noch ist nichts übertragen". Jetzt über das Gerät gepusht.
      const z = zerlegeSitzungsChat(chatId); // v1328 — Faden mitgeben, die App ordnet die Antwort dem Gespräch zu
      if (z) this.geraeteCallbacks.nachricht(z.geraetId, text, undefined, z.faden); // false = Gerät gerade nicht verbunden; die Zeile steht im Verlauf (v1314)
    }
    return id;
  }

  async editMessage(chatId: string, _messageId: string, text: string, _options?: SendMessageOptions): Promise<void> {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'status', { type: 'status', text });
    }
  }

  /**
   * v847 — strukturiertes Progress-Event mit kind/tool/durationMs.
   * Die UI kann damit eine richtige Timeline rendern statt der pre-v847
   * "Thinking..."-Überschreibung. Adapter exposed via writeProgressEvent
   * weil Alfred via duck-typing prüft ob diese Methode existiert.
   */
  async writeProgressEvent(chatId: string, evt: unknown): Promise<void> {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'progress', { type: 'progress', ...(typeof evt === 'object' && evt !== null ? evt : {}) });
    }
  }

  async deleteMessage(_chatId: string, _messageId: string): Promise<void> {
    // No-op for HTTP API
  }

  async sendPhoto(chatId: string, photo: Buffer, caption?: string): Promise<string | undefined> {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'attachment', {
        type: 'attachment',
        attachmentType: 'image',
        data: photo.toString('base64'),
        caption,
      });
    } else this.anGeraet(chatId, caption, caption && /\.\w{2,5}$/.test(caption) ? caption : 'bild.jpg', 'image/jpeg', photo); // v1325
    return `api-photo-${++this.messageCounter}`;
  }

  async sendFile(chatId: string, file: Buffer, fileName: string, caption?: string): Promise<string | undefined> {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'attachment', {
        type: 'attachment',
        attachmentType: 'file',
        data: file.toString('base64'),
        fileName,
        caption,
      });
    } else this.anGeraet(chatId, caption, fileName, mimeAusDateiname(fileName), file); // v1325
    return `api-file-${++this.messageCounter}`;
  }

  /** v1325 — Anhang ohne SSE-Strom an die Gerätesitzung pushen (Realfall 09.10.: Kamerafoto kam nur in Telegram an). Bis 8 MB. */
  private anGeraet(chatId: string, text: string | undefined, name: string, mime: string, daten: Buffer): void {
    const z = zerlegeSitzungsChat(chatId);
    if (!z || !this.geraeteCallbacks?.nachricht) return;
    if (daten.length > 8 * 1024 * 1024) { this.geraeteCallbacks.nachricht(z.geraetId, `📎 ${name} (${Math.round(daten.length / 1024 / 1024)} MB) — zu groß für die Sitzung, liegt im Dateispeicher.`, undefined, z.faden); return; }
    this.geraeteCallbacks.nachricht(z.geraetId, text && text !== name ? text : '', { name, mime, base64: daten.toString('base64') }, z.faden);
  }

  async sendVoice(chatId: string, audio: Buffer, caption?: string): Promise<string | undefined> {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'attachment', {
        type: 'attachment',
        attachmentType: 'voice',
        data: audio.toString('base64'),
        caption,
      });
    } else { // v1350 — Sprachnachricht ohne SSE-Strom ging an Geräte verloren; Format am Inhalt (OpenAI: Opus/Ogg, Mistral: MP3)
      const ogg = audio.subarray(0, 4).toString('latin1') === 'OggS';
      this.anGeraet(chatId, caption, ogg ? 'sprachnachricht.ogg' : 'sprachnachricht.mp3', ogg ? 'audio/ogg' : 'audio/mpeg', audio);
    }
    return `api-voice-${++this.messageCounter}`;
  }

  endStream(chatId: string): void {
    const res = this.streams.get(chatId);
    if (res) {
      this.writeSseEvent(res, 'done', { type: 'done' });
      res.end();
      this.streams.delete(chatId);
    }
    // v1519 H2 — Antwort einer Gerätesitzung fertig: der Server prüft, ob die App noch vorne ist (WSS), sonst Push.
    // Der SSE-Strom taugt dafür nicht: iOS hält ihn im Hintergrund noch offen (Realfall 19.10. 22:12, kein Push).
    const z = zerlegeSitzungsChat(chatId);
    if (z) this.geraeteCallbacks?.antwortFertig?.(z.geraetId, z.faden);
  }

  private async resolveTls(): Promise<{ cert: string | Buffer; key: string | Buffer } | null> {
    if (!this.tls?.enabled) return null;

    // User-provided cert
    if (this.tls.cert && this.tls.key) {
      try {
        return {
          cert: fs.readFileSync(this.tls.cert),
          key: fs.readFileSync(this.tls.key),
        };
      } catch (err) {
        throw new Error(`TLS cert/key read failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Auto-generate self-signed cert
    const tlsDir = path.join(process.env.HOME ?? process.env.USERPROFILE ?? '.', '.alfred', 'tls');
    const certPath = path.join(tlsDir, 'cert.pem');
    const keyPath = path.join(tlsDir, 'key.pem');

    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
    }

    // Generate self-signed cert using openssl CLI
    try {
      const { execFileSync } = await import('node:child_process');
      const { generateKeyPairSync } = await import('node:crypto');

      const { privateKey } = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });

      fs.mkdirSync(tlsDir, { recursive: true });
      fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });

      // Build SAN with all relevant IPs/hostnames
      const sanEntries = new Set(['IP:127.0.0.1', 'IP:0.0.0.0', 'DNS:localhost']);
      // Add configured host if it's a real IP (not 0.0.0.0/127.0.0.1)
      if (this.host && this.host !== '0.0.0.0' && this.host !== '127.0.0.1' && this.host !== '::') {
        sanEntries.add(/^\d+\.\d+\.\d+\.\d+$/.test(this.host) ? `IP:${this.host}` : `DNS:${this.host}`);
      }
      // Extract IP/hostname from publicUrl if configured
      if (this.publicUrl) {
        try {
          const pubHost = new URL(this.publicUrl).hostname;
          if (pubHost && pubHost !== 'localhost') {
            sanEntries.add(/^\d+\.\d+\.\d+\.\d+$/.test(pubHost) ? `IP:${pubHost}` : `DNS:${pubHost}`);
          }
        } catch { /* ignore invalid URL */ }
      }

      execFileSync('openssl', [
        'req', '-new', '-x509',
        '-key', keyPath,
        '-out', certPath,
        '-days', '365',
        '-subj', '/CN=Alfred AI/O=Alfred',
        '-addext', `subjectAltName=${[...sanEntries].join(',')}`,
      ], { stdio: 'pipe' });

      return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
    } catch (err) {
      console.warn(`[HttpAdapter] Self-signed TLS cert generation failed: ${err instanceof Error ? err.message : String(err)}. Running without TLS.`);
      return null;
    }
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');

    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', this.corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // v698 — Sandbox-Preview-Proxy: matched ALLES unter /preview/<sandboxId>/...
    // (HTTP-Methoden + Pfade transparent zum Upstream-Dev-Server)
    const previewMatch = url.pathname.match(/^\/preview\/([a-zA-Z0-9-]{8,})(\/.*)?$/);
    if (previewMatch) {
      this.handleSandboxProxyHttp(req, res, url, previewMatch[1], previewMatch[2] ?? '/').catch(err => {
        try { if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(`Preview proxy error: ${(err as Error).message}`); } catch { /* */ }
      });
      return;
    }

    // v1399 — Geräte-Projekte: VOR allen Projekt-Routen (Realfall Live-Test: /environments lag weiter oben in der Kette und lief durch)
    if (/^\/api\/projects\/[^/]+\/geraet(\/weiter|\/entscheiden|\/frage|\/fortsetzen|\/diff|\/protokoll|\/merge-requests|\/mr-auto|\/folge-auto|\/folge|\/deploy|\/einrichtung)?$/.test(url.pathname) && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraeteProjekt(req, res, url).catch(err => this.safeError(res, err));
      return;
    }
    if (this.geraeteProjektGesperrt(url.pathname)) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Projekt auf einem Gerät — diese Funktion arbeitet auf dem Server und gilt dafür nicht. Weiterarbeiten über Alfred (project_agent projekt_weiter).', geraeteProjekt: true }));
      return;
    }
    if (url.pathname === '/api/health' && req.method === 'GET') {
      this.handleHealth(res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/auth/required' && req.method === 'GET') {
      // Public: tells the frontend whether auth is needed
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ authRequired: !!(this.apiToken || this.authCb) }));
    } else if (url.pathname === '/api/metrics' && req.method === 'GET') {
      this.handleMetricsAuth(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/message' && req.method === 'POST') {
      this.handleMessage(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/dashboard' && req.method === 'GET') {
      this.handleDashboard(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/knowledge-graph' && req.method === 'GET') {
      this.handleKnowledgeGraph(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/knowledge-graph/entity/') && req.method === 'DELETE') {
      this.handleKgDeleteEntity(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/knowledge-graph/relation/') && req.method === 'DELETE') {
      this.handleKgDeleteRelation(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/knowledge-graph/entity/') && req.method === 'PATCH') {
      this.handleKgUpdateEntity(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/knowledge-graph/relation/') && req.method === 'PATCH') {
      this.handleKgUpdateRelation(req, res, url).catch(err => this.safeError(res, err));
    // ── Memories API (corrections viewer) ──
    } else if (url.pathname === '/api/memories' && req.method === 'GET') {
      this.handleMemoriesList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/memories/') && req.method === 'DELETE') {
      this.handleMemoriesDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/memories/') && req.method === 'PATCH') {
      this.handleMemoriesUpdateType(req, res, url).catch(err => this.safeError(res, err));
    // ── Runbooks API (browse drafts + manage) ──
    } else if (url.pathname === '/api/runbooks' && req.method === 'GET') {
      this.handleRunbooksList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/runbooks/') && req.method === 'GET') {
      this.handleRunbooksGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/runbooks/') && req.method === 'PATCH') {
      this.handleRunbooksUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.startsWith('/api/runbooks/') && req.method === 'DELETE') {
      this.handleRunbooksDelete(req, res, url).catch(err => this.safeError(res, err));
    // ── Project-Agent-Sessions API (v609) ──
    } else if (url.pathname === '/api/project-agents' && req.method === 'GET') {
      this.handleProjectAgentsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+$/) && req.method === 'GET') {
      this.handleProjectAgentsGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+\/stop$/) && req.method === 'POST') {
      this.handleProjectAgentsStop(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+\/resume$/) && req.method === 'POST') {
      this.handleProjectAgentsResume(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+\/plan$/) && req.method === 'GET') {
      this.handleProjectAgentsPlan(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+\/output$/) && req.method === 'GET') {
      this.handleProjectAgentsOutputStream(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/project-agents\/[^/]+\/interject$/) && req.method === 'POST') {
      this.handleProjectAgentsInterject(req, res, url).catch(err => this.safeError(res, err));
    // ── Background-Tasks API (v623) ──
    } else if (url.pathname === '/api/background-tasks' && req.method === 'GET') {
      this.handleBackgroundTasksList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/background-tasks\/[^/]+$/) && req.method === 'GET') {
      this.handleBackgroundTasksGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/background-tasks\/[^/]+\/cancel$/) && req.method === 'POST') {
      this.handleBackgroundTasksCancel(req, res, url).catch(err => this.safeError(res, err));
    // ── Conversation-History API (v627) ──
    } else if (url.pathname === '/api/gespraeche' && req.method === 'GET') {
      this.handleGespraeche(req, res, url, 'liste').catch(err => this.safeError(res, err)); // v1330
    } else if (url.pathname === '/api/gespraeche/arbeit' && req.method === 'GET') {
      this.handleGespraecheArbeit(req, res).catch(err => this.safeError(res, err)); // v1975
    } else if (url.pathname === '/api/gespraeche/verlauf' && req.method === 'GET') {
      this.handleGespraeche(req, res, url, 'verlauf').catch(err => this.safeError(res, err)); // v1330
    } else if (/^\/api\/gespraeche\/[a-z0-9-]{1,40}\/abzweigen$/.test(url.pathname) && req.method === 'POST') {
      this.handleGespraecheAbzweigen(req, res, url).catch(err => this.safeError(res, err)); // v1500 D2
    } else if (/^\/api\/gespraeche\/[a-z0-9-]{1,40}$/.test(url.pathname) && req.method === 'DELETE') {
      this.handleGespraeche(req, res, url, 'loeschen').catch(err => this.safeError(res, err)); // v1330
    } else if (/^\/api\/gespraeche\/[a-z0-9-]{1,40}$/.test(url.pathname) && req.method === 'PATCH') {
      this.handleGespraeche(req, res, url, 'umbenennen').catch(err => this.safeError(res, err)); // v1335
    } else if (url.pathname === '/api/conversations' && req.method === 'GET') {
      this.handleConversationsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/conversations/search' && req.method === 'GET') {
      this.handleConversationsSearch(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+\/messages$/) && req.method === 'GET') {
      this.handleConversationsMessages(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+\/summary$/) && req.method === 'GET') {
      this.handleConversationsSummary(req, res, url).catch(err => this.safeError(res, err));
    // ── Conversation Lifecycle (v644) ──
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+$/) && req.method === 'PATCH') {
      this.handleConversationsPatch(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+$/) && req.method === 'DELETE') {
      this.handleConversationsDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+\/branch$/) && req.method === 'POST') {
      this.handleConversationsBranch(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/conversations/export' && req.method === 'POST') {
      this.handleConversationsExport(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/conversations\/[^/]+\/replay$/) && req.method === 'POST') {
      this.handleConversationsReplay(req, res, url).catch(err => this.safeError(res, err));
    // ── Chat multi-modal (v644) ──
    } else if (url.pathname === '/api/sprich' && req.method === 'POST') {
      this.handleSprich(req, res).catch(err => this.safeError(res, err)); // v1241
    } else if (url.pathname === '/api/transcribe' && req.method === 'POST') {
      this.handleTranscribe(req, res).catch(err => this.safeError(res, err));
    // ── Confirmations + Reminders Side-Panel (v629) ──
    } else if (url.pathname === '/api/confirmations/pending' && req.method === 'GET') {
      this.handleConfirmationsList(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/confirmations\/[^/]+\/approve$/) && req.method === 'POST') {
      this.handleConfirmationDecide(req, res, url, 'approve').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/confirmations\/[^/]+\/reject$/) && req.method === 'POST') {
      this.handleConfirmationDecide(req, res, url, 'reject').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/confirmations\/[^/]+\/[a-z0-9_-]+$/i) && req.method === 'POST') {
      // v657 — custom extraAction key (z.B. cancel_item, snooze_24h)
      const parts = url.pathname.split('/');
      const customKey = parts[parts.length - 1];
      this.handleConfirmationDecide(req, res, url, customKey).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/reminders' && req.method === 'GET') {
      this.handleRemindersList(req, res).catch(err => this.safeError(res, err));
    // ── Todos + Notes API (v661) ──
    } else if (url.pathname === '/api/todos' && req.method === 'GET') {
      this.handleTodosList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/todos' && req.method === 'POST') {
      this.handleTodosAdd(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+$/) && req.method === 'PATCH') {
      this.handleTodosUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/complete$/) && req.method === 'POST') {
      this.handleTodosComplete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+$/) && req.method === 'DELETE') {
      this.handleTodosDelete(req, res, url).catch(err => this.safeError(res, err));
    // v670 — Todo-Notes (Arbeitsnotizen / Fortschritte)
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/notes$/) && req.method === 'GET') {
      this.handleTodoNotesList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/notes$/) && req.method === 'POST') {
      this.handleTodoNotesAdd(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/notes\/[^/]+$/) && req.method === 'DELETE') {
      this.handleTodoNotesDelete(req, res, url).catch(err => this.safeError(res, err));
    // v672 — Todo ↔ Note Cross-Link (M:N)
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/linked-notes$/) && req.method === 'GET') {
      this.handleTodoLinkedNotes(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/note-links\/[^/]+$/) && req.method === 'POST') {
      this.handleTodoNoteLinkAdd(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/todos\/[^/]+\/note-links\/[^/]+$/) && req.method === 'DELETE') {
      this.handleTodoNoteLinkRemove(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/notes\/[^/]+\/linked-todos$/) && req.method === 'GET') {
      this.handleNoteLinkedTodos(req, res, url).catch(err => this.safeError(res, err));
    // v673 — Attachments (Documents, Files, URLs, Uploads)
    } else if (url.pathname === '/api/documents' && req.method === 'GET') {
      this.handleDocumentsList(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/files' && req.method === 'GET') {
      this.handleStoredFilesList(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/files/download' && req.method === 'GET') {
      this.handleFileDownload(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/uploads' && req.method === 'POST') {
      this.handleBase64Upload(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/(todos|notes)\/[^/]+\/attachments$/) && req.method === 'GET') {
      this.handleAttachmentsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/(todos|notes)\/[^/]+\/attachments$/) && req.method === 'POST') {
      this.handleAttachmentsAdd(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/attachments\/[^/]+$/) && req.method === 'DELETE') {
      this.handleAttachmentDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/notes' && req.method === 'GET') {
      this.handleNotesList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/notes' && req.method === 'POST') {
      this.handleNotesAdd(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/notes\/[^/]+$/) && req.method === 'PATCH') {
      this.handleNotesUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/notes\/[^/]+$/) && req.method === 'DELETE') {
      this.handleNotesDelete(req, res, url).catch(err => this.safeError(res, err));
    // ── Insights API (v638) ──
    } else if (url.pathname === '/api/insights' && req.method === 'GET') {
      this.handleInsightsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/insights/stats' && req.method === 'GET') {
      this.handleInsightsStats(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/insights/sweep' && req.method === 'POST') {
      this.handleInsightsSweep(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/insights/dismiss-category' && req.method === 'POST') {
      this.handleInsightsDismissCategory(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/insights/mute-category' && req.method === 'POST') {
      this.handleInsightsMuteCategory(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/insights/muted' && req.method === 'GET') {
      this.handleInsightsListMuted(req, res).catch(err => this.safeError(res, err));
    // ── v930 — Interessen-Radar ──
    } else if (url.pathname === '/api/interests/topics' && req.method === 'GET') {
      this.handleInterests(req, res, () => this.interestsCallbacks!.listTopics().then(topics => ({ topics }))).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/interests/topics' && req.method === 'POST') {
      this.handleInterestsCreateTopic(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/interests\/topics\/[^/]+$/) && req.method === 'PATCH') {
      this.handleInterestsUpdateTopic(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/interests\/topics\/[^/]+\/sources$/) && req.method === 'POST') {
      this.handleInterestsAddSource(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/interests\/topics\/[^/]+\/sources\/[^/]+$/) && req.method === 'DELETE') {
      this.handleInterestsRemoveSource(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/interests\/topics\/[^/]+\/items$/) && req.method === 'GET') {
      this.handleInterestsListItems(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/interests/collect' && req.method === 'POST') {
      this.handleInterestsCollect(req, res).catch(err => this.safeError(res, err));
    // ── v934/v937 — Social ──
    } else if (url.pathname === '/api/social/channels' && req.method === 'GET') {
      this.handleSocial(req, res, () => this.socialCallbacks!.listChannels().then(channels => ({ channels }))).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/calendar' && req.method === 'GET') {
      this.handleSocial(req, res, () => {
        const from = url.searchParams.get('from') ?? new Date().toISOString();
        const to = url.searchParams.get('to') ?? new Date(Date.now() + 14 * 24 * 3_600_000).toISOString();
        return this.socialCallbacks!.calendar(from, to).then(items => ({ items, from, to }));
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/channels\/[^/]+$/) && req.method === 'PATCH') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.updateChannel) return { error: 'not supported' };
        return this.socialCallbacks.updateChannel(url.pathname.split('/')[4], body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/pause-all' && req.method === 'POST') {
      this.handleSocial(req, res, async () => ({ paused: await this.socialCallbacks!.pauseAll?.() ?? 0 })).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/items' && req.method === 'GET') {
      this.handleSocial(req, res, async () => ({
        items: await this.socialCallbacks!.listItems?.({
          channelId: url.searchParams.get('channel') ?? undefined,
          status: url.searchParams.get('status') ?? undefined,
          limit: Number(url.searchParams.get('limit') ?? 100),
        }) ?? [],
      })).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/items\/[^/]+\/(approve|reject|publish|schedule|edit|delete|remove|revise|regenerate-image)$/) && req.method === 'POST') {
      // v987 — 'remove' = lokal löschen (ohne Story-Sperre), 'delete' = auf der Plattform löschen
      // v991 — 'revise' = LLM-Überarbeitung per Anweisung, 'regenerate-image' = Bild neu (optional hint)
      this.handleSocialBody(req, res, async (body) => {
        const parts = url.pathname.split('/');
        if (!this.socialCallbacks?.itemAction) return { error: 'not supported' };
        return this.socialCallbacks.itemAction(parts[4], parts[5] as 'approve' | 'reject' | 'publish' | 'schedule' | 'edit' | 'delete' | 'remove' | 'revise' | 'regenerate-image', body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/items' && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.createItem) return { error: 'not supported' };
        return this.socialCallbacks.createItem(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/items\/[^/]+\/crosspost$/) && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.crosspost) return { error: 'not supported' };
        const channels = Array.isArray((body as { channels?: unknown }).channels) ? (body as { channels: unknown[] }).channels.map(String) : [];
        return this.socialCallbacks.crosspost(url.pathname.split('/')[4], channels);
      }).catch(err => this.safeError(res, err));
    // v992 — Kommentare: Liste + Aktionen (reply geht LIVE, suggest = LLM-Entwurf)
    } else if (url.pathname === '/api/social/comments' && req.method === 'GET') {
      this.handleSocial(req, res, async () => ({
        comments: await this.socialCallbacks!.listComments?.({
          channelId: url.searchParams.get('channel') ?? undefined,
          status: url.searchParams.get('status') ?? undefined,
        }) ?? [],
      })).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/plan-story' && req.method === 'POST') {
      // v1024 — Ad-hoc-Story auf User-Zuruf
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.planStory) return { error: 'not supported' };
        return this.socialCallbacks.planStory(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/refresh-overlays' && req.method === 'POST') {
      // v1026 — Overlays neu anwenden (nach Look-/Logo-Änderungen)
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.refreshOverlays) return { error: 'not supported' };
        return this.socialCallbacks.refreshOverlays(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/dedup-library' && req.method === 'POST') {
      // v1039 — Fast-Duplikate der Bild-Bibliothek aufräumen
      this.handleSocialBody(req, res, async () => {
        if (!this.socialCallbacks?.dedupLibrary) return { error: 'not supported' };
        return this.socialCallbacks.dedupLibrary();
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/describe-assets' && req.method === 'POST') {
      // v1040 — alle Bibliotheks-Beschreibungen richtigstellen (Vision-LLM)
      this.handleSocialBody(req, res, async () => {
        if (!this.socialCallbacks?.describeAssets) return { error: 'not supported' };
        return this.socialCallbacks.describeAssets();
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/assets/upload' && req.method === 'POST') {
      // v1041 — Termin-Vorlage hochladen (gepinntes Bibliotheks-Asset)
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.uploadAsset) return { error: 'not supported' };
        return this.socialCallbacks.uploadAsset(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/channels' && req.method === 'POST') {
      // v1015 — Kanal-Wizard
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.createChannel) return { error: 'not supported' };
        return this.socialCallbacks.createChannel(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/voices' && req.method === 'GET') {
      // v1078 — Sprecherstimmen fuer die Reel-Konfiguration
      this.handleSocial(req, res, async () => ({ voices: await this.socialCallbacks!.listVoices?.() ?? [] })).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/voices' && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.voiceAction) return { error: 'not supported' };
        return this.socialCallbacks.voiceAction('create', body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/voices\/[^/]+\/delete$/) && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.voiceAction) return { error: 'not supported' };
        return this.socialCallbacks.voiceAction('delete', { ...body, voice_id: url.pathname.split('/')[4] });
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/assets' && req.method === 'GET') {
      // v1014 — Bild-Bibliothek
      this.handleSocial(req, res, async () => ({ assets: await this.socialCallbacks!.listAssets?.() ?? [] })).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/assets\/[^/]+\/post$/) && req.method === 'POST') {
      // v1087 — Beitrag aus einem Bibliotheks-Video (Alfred textet je Kanal)
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.assetPost) return { error: 'not supported' };
        return this.socialCallbacks.assetPost(url.pathname.split('/')[4], body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/social/assets/edit' && req.method === 'POST') {
      // v1088 — Basis-Schnitt: Clips trimmen + verketten, Ergebnis in die Bibliothek
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.assetEdit) return { error: 'not supported' };
        return this.socialCallbacks.assetEdit(body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/assets\/[^/]+\/highlights$/) && req.method === 'POST') {
      // v1094 — Auto-Highlights: beste Momente eines Bibliotheks-Videos schneiden
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.assetHighlights) return { error: 'not supported' };
        return this.socialCallbacks.assetHighlights(url.pathname.split('/')[4], body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/assets\/[^/]+\/animate$/) && req.method === 'POST') {
      // v1089 — „Bild beleben": Image-to-Video-Clip aus einem Bibliotheks-Bild
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.assetAnimate) return { error: 'not supported' };
        return this.socialCallbacks.assetAnimate(url.pathname.split('/')[4], body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/assets\/[^/]+\/(block|unblock|delete|motif|describe|pin|unpin)$/) && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        if (!this.socialCallbacks?.assetAction) return { error: 'not supported' };
        const parts = url.pathname.split('/');
        return this.socialCallbacks.assetAction(parts[4], parts[5] as 'block' | 'unblock' | 'delete' | 'motif' | 'describe' | 'pin' | 'unpin', body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/comments\/[^/]+\/(reply|ignore|suggest)$/) && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        const parts = url.pathname.split('/');
        if (!this.socialCallbacks?.commentAction) return { error: 'not supported' };
        return this.socialCallbacks.commentAction(parts[4], parts[5] as 'reply' | 'ignore' | 'suggest', body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/channels\/[^/]+\/(generate|replan|validate-auth|link-topic|unlink-topic)$/) && req.method === 'POST') {
      this.handleSocialBody(req, res, async (body) => {
        const parts = url.pathname.split('/');
        if (!this.socialCallbacks?.channelAction) return { error: 'not supported' };
        return this.socialCallbacks.channelAction(parts[4], parts[5] as 'generate' | 'replan' | 'validate-auth' | 'link-topic' | 'unlink-topic', body);
      }).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/channels\/[^/]+\/metrics$/) && req.method === 'GET') {
      this.handleSocial(req, res, async () => ({
        metrics: await this.socialCallbacks!.channelMetrics?.(url.pathname.split('/')[4]) ?? [],
      })).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/social\/media\/[^/]+$/) && req.method === 'GET') {
      this.handleSocialMedia(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/notifications/settings' && req.method === 'GET') {
      this.handleInterests(req, res, () => this.interestsCallbacks!.getNotificationSettings()).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/notifications/settings' && req.method === 'POST') {
      this.handleNotificationSettingsUpdate(req, res).catch(err => this.safeError(res, err));
    // v699 — Sandbox-CRUD-API
    } else if (url.pathname === '/api/sandbox/status' && req.method === 'GET') {
      this.handleSandboxStatus(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/sandbox/list' && req.method === 'GET') {
      this.handleSandboxList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/sandbox/create' && req.method === 'POST') {
      this.handleSandboxCreate(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/pause$/) && req.method === 'POST') {
      this.handleSandboxAction(req, res, url, 'pause').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/resume$/) && req.method === 'POST') {
      this.handleSandboxAction(req, res, url, 'resume').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/discard$/) && req.method === 'POST') {
      this.handleSandboxAction(req, res, url, 'discard').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/merge$/) && req.method === 'POST') {
      this.handleSandboxMerge(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/diff$/) && req.method === 'GET') {
      this.handleSandboxDiff(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/chat$/) && req.method === 'GET') {
      this.handleSandboxChatList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/chat$/) && req.method === 'POST') {
      this.handleSandboxChatSend(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/chat\/stop$/) && req.method === 'POST') {
      this.handleSandboxChatStop(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/chat\/resume$/) && req.method === 'POST') {
      this.handleSandboxChatResume(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/agent-session/adapters' && req.method === 'GET') {
      this.handleAgentSessionAdapters(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/agent-session\/sessions\/[^/]+$/) && req.method === 'GET') {
      this.handleAgentSessionStats(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/agent-session\/sessions\/[^/]+\/[^/]+$/) && req.method === 'DELETE') {
      this.handleAgentSessionReset(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/agent-session\/events\/[^/]+$/) && req.method === 'GET') {
      this.handleAgentSessionEvents(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/environments$/) && req.method === 'GET') {
      this.handleEnvironmentsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/environments\/scan$/) && req.method === 'GET') {
      this.handleEnvironmentsScan(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/environments\/[^/]+$/) && req.method === 'GET') {
      this.handleEnvironmentsGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/environments\/[^/]+$/) && req.method === 'PUT') {
      this.handleEnvironmentsPut(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/environments\/[^/]+$/) && req.method === 'DELETE') {
      this.handleEnvironmentsDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/db-seeds$/) && req.method === 'GET') {
      this.handleDbSeedsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/db-seeds$/) && req.method === 'POST') {
      this.handleDbSeedsUpload(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/db-seeds\/repo-path$/) && req.method === 'POST') {
      this.handleDbSeedsRegisterRepoPath(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/db-seeds\/default$/) && req.method === 'PUT') {
      this.handleDbSeedsSetDefault(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/db-seeds\/[^/]+$/) && req.method === 'DELETE') {
      this.handleDbSeedsDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/re-match-open-items$/) && req.method === 'POST') {
      this.handleProjectsReMatchOpenItems(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/health-check$/) && req.method === 'POST') {
      this.handleProjectsHealthCheck(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/status$/) && req.method === 'GET') {
      this.handleConventionsStatus(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/generate$/) && req.method === 'POST') {
      this.handleConventionsGenerate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/apply$/) && req.method === 'POST') {
      this.handleConventionsApply(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/refresh$/) && req.method === 'POST') {
      this.handleConventionsRefresh(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/drift-check$/) && req.method === 'POST') {
      this.handleConventionsDriftCheck(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/history$/) && req.method === 'GET') {
      this.handleConventionsHistory(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/rollback$/) && req.method === 'POST') {
      this.handleConventionsRollback(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/lessons$/) && req.method === 'GET') {
      this.handleConventionsListLessons(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/consolidate-lessons$/) && req.method === 'POST') {
      this.handleConventionsConsolidateLessons(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/packages$/) && req.method === 'GET') {
      this.handleConventionsListPackages(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/generate-all-packages$/) && req.method === 'POST') {
      this.handleConventionsGenerateAllPackages(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/effectiveness$/) && req.method === 'GET') {
      this.handleConventionsEffectiveness(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/section-health$/) && req.method === 'GET') {
      this.handleConventionsSectionHealth(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/conventions/patterns' && req.method === 'GET') {
      this.handleConventionsGlobalPatterns(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/config-overrides$/) && req.method === 'GET') {
      this.handleConventionsGetConfigOverrides(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/conventions\/config-overrides$/) && req.method === 'PUT') {
      this.handleConventionsSetConfigOverrides(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/sandbox-templates' && req.method === 'GET') {
      this.handleSandboxTemplatesList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/sandbox-templates' && req.method === 'POST') {
      this.handleSandboxTemplatesCreate(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox-templates\/[^/]+$/) && req.method === 'PATCH') {
      this.handleSandboxTemplatesUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox-templates\/[^/]+$/) && req.method === 'DELETE') {
      this.handleSandboxTemplatesDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/restart$/) && req.method === 'POST') {
      this.handleSandboxRestart(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/force-fail$/) && req.method === 'POST') {
      this.handleSandboxForceFail(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/logs$/) && req.method === 'GET') {
      this.handleSandboxLogs(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+\/stats$/) && req.method === 'GET') {
      this.handleSandboxStats(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/sandbox/list-all' && req.method === 'GET') {
      this.handleSandboxListAll(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/sandbox\/[^/]+$/) && req.method === 'GET') {
      this.handleSandboxGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/insights\/[^/]+\/dismiss$/) && req.method === 'POST') {
      this.handleInsightsDismiss(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/insights\/[^/]+\/snooze$/) && req.method === 'POST') {
      this.handleInsightsSnooze(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/insights\/[^/]+\/act$/) && req.method === 'POST') {
      this.handleInsightsAct(req, res, url).catch(err => this.safeError(res, err));
    // ── Goals API (v639) ──
    } else if (url.pathname === '/api/goals' && req.method === 'GET') {
      this.handleGoalsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/goals' && req.method === 'POST') {
      this.handleGoalsAdd(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/goals\/[^/]+$/) && req.method === 'GET') {
      this.handleGoalsGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/goals\/[^/]+$/) && req.method === 'PATCH') {
      this.handleGoalsUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/goals\/[^/]+\/check$/) && req.method === 'POST') {
      this.handleGoalsCheck(req, res, url).catch(err => this.safeError(res, err));
    // ── Projects API ──
    } else if (url.pathname === '/api/projects' && req.method === 'GET') {
      this.handleProjectsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects' && req.method === 'POST') {
      this.handleProjectsCreate(req, res).catch(err => this.safeError(res, err));
    // v764 — Project-Wizard (Bootstrap-LLM-Hilfe)
    } else if (url.pathname === '/api/projects/wizard/suggest-stack' && req.method === 'POST') {
      this.handleProjectWizardSuggestStack(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects/wizard/generate-plan' && req.method === 'POST') {
      this.handleProjectWizardGeneratePlan(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects/wizard/validate' && req.method === 'POST') {
      this.handleProjectWizardValidate(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects/wizard/create' && req.method === 'POST') {
      this.handleProjectWizardCreate(req, res).catch(err => this.safeError(res, err));
    // v675 — Spezifische Routes MÜSSEN vor der generic /api/projects/:id Route stehen,
    // sonst matched die generic Route und interpretiert z.B. "automation-templates" als Projekt-ID.
    } else if (url.pathname === '/api/projects/automation-templates' && req.method === 'GET') {
      this.handleAutomationTemplates(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects/agent-busy' && req.method === 'GET') {
      // v889b — laufende CLI-Agents (Busy-Badge). Vor generic :id-Route.
      this.handleProjectsAgentBusy(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/projects/code-agents' && req.method === 'GET') {
      // v879 — verfügbare CLI-Agents (für Agent-Auswahl im Review-Dialog).
      // MUSS vor der generic :id-Route stehen (sonst "code-agents" = Projekt-ID).
      this.handleProjectsCodeAgents(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === 'GET') {
      this.handleProjectsGet(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === 'PATCH') {
      this.handleProjectsUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (/^\/api\/projects\/[^/]+\/endgueltig-loeschen$/.test(url.pathname) && req.method === 'POST') { // v1457
      this.handleProjektLoeschen(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+$/) && req.method === 'DELETE') {
      this.handleProjectsArchive(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/open-items$/) && req.method === 'POST') {
      this.handleProjectsAddOpenItem(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/open-items\/[^/]+$/) && req.method === 'PATCH') {
      this.handleProjectsUpdateOpenItem(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/decisions$/) && req.method === 'POST') {
      // v815 P1 — manuelle Decision-Erstellung
      this.handleProjectsAddDecision(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/health-log$/) && req.method === 'GET') {
      this.handleProjectsHealthLog(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/repo-status$/) && req.method === 'GET') {
      // v872 — Repo-Status-Karte (on-demand, nicht 6h-Health-Cache)
      this.handleProjectsRepoStatus(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/pipeline-status$/) && req.method === 'GET') {
      // v872 — CI-Pipeline-Badge (Forge-API)
      this.handleProjectsPipelineStatus(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/merge-requests$/) && req.method === 'GET') {
      // v874 — offene MRs/PRs (Forge-API)
      this.handleProjectsMergeRequests(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/budget$/) && req.method === 'GET') {
      // v875 — Wochen-Budget-Status (Soft-Budget)
      this.handleProjectsBudget(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/docs$/) && req.method === 'GET') {
      // v873 — Docs-Tab: Markdown-Liste
      this.handleProjectsListDocs(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/docs\/content$/) && req.method === 'GET') {
      // v873 — Docs-Tab: Datei-Inhalt (?path=…)
      this.handleProjectsReadDoc(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/deps-status$/) && req.method === 'GET') {
      // v873 — Dependency-Panel: strukturierte Outdated-Liste
      this.handleProjectsDepsStatus(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/update-deps$/) && req.method === 'POST') {
      // v873 — Dependency-Update-Lauf (async Code-Agent)
      this.handleProjectsUpdateDeps(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/review$/) && req.method === 'POST') {
      // v879 — Codebase-Review (async, optional Gegenprüfung)
      this.handleProjectsReview(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/review\/[^/]+\/result$/) && req.method === 'GET') {
      this.handleProjectsReviewResult(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/suggest-features$/) && req.method === 'POST') {
      // v880 — Feature-Discovery (async)
      this.handleProjectsSuggestFeatures(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/suggest\/[^/]+\/result$/) && req.method === 'GET') {
      this.handleProjectsSuggestResult(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/feature-decision$/) && req.method === 'POST') {
      // v880 — Annehmen (→ Plan-Lauf) / Ablehnen (→ Library rejected)
      this.handleProjectsFeatureDecision(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/plan-features-combined$/) && req.method === 'POST') {
      // v897 — mehrere Facetten → EIN konsolidierter Plan
      this.handleProjectsPlanFeaturesCombined(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/consolidate-milestones$/) && req.method === 'POST') {
      // v898 — bestehende Milestones → EIN Feature (Re-Tag)
      this.handleProjectsConsolidateMilestones(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/work-on-items$/) && req.method === 'POST') {
      this.handleProjectsWorkOnItems(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/deep-verify$/) && req.method === 'POST') {
      // v870 — read-only Codebase-Prüfung offener Items
      this.handleProjectsDeepVerify(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/deep-verify\/[^/]+\/result$/) && req.method === 'GET') {
      this.handleProjectsDeepVerifyResult(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/audit-items$/) && req.method === 'POST') {
      this.handleProjectsAuditItems(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/bulk-close-items$/) && req.method === 'POST') {
      this.handleProjectsBulkCloseItems(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/commits$/) && req.method === 'GET') {
      this.handleProjectsCommits(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/sessions\/[^/]+\/commits$/) && req.method === 'GET') {
      this.handleProjectsSessionCommits(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/work-stats$/) && req.method === 'GET') {
      this.handleProjectsWorkStats(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/chat-actions$/) && req.method === 'GET') {
      this.handleProjectsChatActions(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/chat-actions\/[^/]+$/) && req.method === 'GET') {
      this.handleChatActionDetail(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/features$/) && req.method === 'GET') {
      this.handleProjectFeaturesList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/features/search' && req.method === 'GET') {
      this.handleFeaturesSearch(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/features\/[^/]+\/visibility$/) && req.method === 'PATCH') {
      this.handleFeatureVisibility(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/features\/[^/]+\/confirm$/) && req.method === 'POST') {
      this.handleFeatureConfirm(req, res, url, 'confirm').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/features\/[^/]+\/reject$/) && req.method === 'POST') {
      this.handleFeatureConfirm(req, res, url, 'reject').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/features\/[^/]+$/) && req.method === 'DELETE') {
      this.handleFeatureRetire(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/chat-history$/) && req.method === 'GET') {
      this.handleProjectsChatHistory(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/last-deploys$/) && req.method === 'GET') {
      this.handleProjectsLastDeploys(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/deploy$/) && req.method === 'POST') {
      this.handleProjectsDeploy(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/roadmap$/) && req.method === 'GET') {
      this.handleProjectsRoadmap(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/open-items\/[^/]+\/roadmap$/) && req.method === 'PATCH') {
      this.handleProjectsUpdateOpenItemRoadmap(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/implement-milestone$/) && req.method === 'POST') {
      this.handleProjectsImplementMilestone(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/automations$/) && req.method === 'GET') {
      this.handleAutomationsList(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/automations$/) && req.method === 'POST') {
      this.handleAutomationsAdd(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/automations\/[^/]+$/) && req.method === 'PATCH') {
      this.handleAutomationsUpdate(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/automations\/[^/]+$/) && req.method === 'DELETE') {
      this.handleAutomationsDelete(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/automations\/[^/]+\/run$/) && req.method === 'POST') {
      this.handleAutomationsRun(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/cluster/shares' && req.method === 'GET') {
      this.handleClusterShares(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/move\/preflight$/) && req.method === 'POST') {
      this.handleProjectMovePreflight(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/projects\/[^/]+\/move$/) && req.method === 'POST') {
      this.handleProjectMove(req, res, url).catch(err => this.safeError(res, err));
    // ── Log Viewer API ──
    } else if (url.pathname === '/api/logs/app' && req.method === 'GET') {
      this.handleLogApp(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/logs/app/stream' && req.method === 'GET') {
      this.handleLogStream(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/logs/audit' && req.method === 'GET') {
      this.handleLogAudit(req, res, url).catch(err => this.safeError(res, err));
    // ── Cluster / HA Operations API ──
    } else if (url.pathname === '/api/cluster/health' && req.method === 'GET') {
      this.handleClusterHealth(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/lebenszeichen' && req.method === 'GET') {
      this.handleLebenszeichen(req, res).catch(err => this.safeError(res, err));
    // ── v1224 Geräte ──
    } else if (url.pathname === '/api/geraete/kopplungscode' && req.method === 'POST') {
      this.handleGeraetKopplungscode(req, res).catch(err => this.safeError(res, err)); // v1535
    } else if (url.pathname === '/api/geraete/pairing-code' && req.method === 'POST') {
      this.handleGeraetePairingCode(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/geraete/pair' && req.method === 'POST') {
      this.handleGeraetePair(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/geraete' && req.method === 'GET') {
      this.handleGeraeteListe(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/geraete/update' && req.method === 'GET') {
      this.handleUpdate(req, res, false).catch(err => this.safeError(res, err)); // v1258
    } else if (url.pathname === '/api/geraete/update/datei' && req.method === 'GET') {
      this.handleUpdate(req, res, true).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/geraete/dateien' && req.method === 'POST') {
      this.handleTransfer(req, res, url, 'start').catch(err => this.safeError(res, err)); // v1249
    } else if (url.pathname.match(/^\/api\/geraete\/dateien\/[^/]+\/fertig$/) && req.method === 'POST') {
      this.handleTransfer(req, res, url, 'fertig').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/geraete\/dateien\/[^/]+$/) && req.method === 'PUT') {
      this.handleTransfer(req, res, url, 'block').catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/geraete\/dateien\/[^/]+$/) && req.method === 'GET') {
      this.handleTransfer(req, res, url, req.headers.range ? 'lesen' : 'status').catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/geraete/abmelden' && req.method === 'POST') {
      this.handleGeraetAbmelden(req, res).catch(err => this.safeError(res, err)); // v1274
    } else if (/^\/api\/geraete\/anhang\/[0-9a-f]{32}$/.test(url.pathname) && req.method === 'GET') {
      this.handleGeraetAnhang(req, res, url.pathname.slice('/api/geraete/anhang/'.length)).catch(err => this.safeError(res, err)); // v1347
    } else if (url.pathname === '/api/geraete/ablage' && req.method === 'GET' || /^\/api\/geraete\/ablage\/[0-9a-f-]{36}$/.test(url.pathname) && req.method === 'DELETE' || /^\/api\/geraete\/ablage\/[0-9a-f-]{36}\/datei$/.test(url.pathname) && req.method === 'GET') {
      this.handleGeraetAblage(req, res, url).catch(err => this.safeError(res, err)); // v1520
    } else if (url.pathname === '/api/geraete/fokus' && req.method === 'POST') {
      this.handleGeraetFokus(req, res).catch(err => this.safeError(res, err)); // v1528
    } else if ((url.pathname === '/api/geraete/zone' && req.method === 'POST') || (url.pathname === '/api/geraete/zonen/vorschlag' && req.method === 'GET')) {
      this.handleGeraetZone(req, res, url).catch(err => this.safeError(res, err)); // v1522
    } else if (url.pathname === '/api/geraete/push' && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraetPush(req, res).catch(err => this.safeError(res, err)); // v1518 H2
    } else if (url.pathname === '/api/geraete/konto' && req.method === 'GET') {
      this.handleGeraetKonto(req, res).catch(err => this.safeError(res, err)); // v1506 D5
    } else if (url.pathname === '/api/geraete/datei' && req.method === 'GET') {
      this.handleGeraetDatei(req, res, url).catch(err => this.safeError(res, err)); // v1505
    } else if (url.pathname === '/api/geraete/verlauf' && req.method === 'GET') {
      this.handleGeraetVerlauf(req, res, url).catch(err => this.safeError(res, err)); // v1314
    } else if (url.pathname === '/api/geraete/arbeit' && req.method === 'GET') {
      this.handleGespraecheArbeit(req, res).catch(err => this.safeError(res, err)); // v1975
    } else if (url.pathname === '/api/geraete/abbrechen' && req.method === 'POST') {
      this.handleGeraetAbbrechen(req, res).catch(err => this.safeError(res, err)); // v1352
    } else if (url.pathname === '/api/geraete/meldung' && req.method === 'POST') {
      this.handleGeraetMeldung(req, res).catch(err => this.safeError(res, err)); // v1351
    } else if ((url.pathname === '/api/geraete/suche' || url.pathname === '/api/geraete/anhaenge') && req.method === 'GET') {
      this.handleGeraetSucheAnhaenge(req, res, url).catch(err => this.safeError(res, err)); // v1350
    } else if (url.pathname === '/api/geraete/faeden' && req.method === 'GET') {
      this.handleGeraetFaeden(req, res).catch(err => this.safeError(res, err)); // v1328
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}\/bewertung$/.test(url.pathname) && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraetFadenBewertung(req, res, url).catch(err => this.safeError(res, err)); // v1510 D6a
    } else if (url.pathname === '/api/geraete/stufen' && req.method === 'GET') {
      this.handleGeraetStufen(req, res, url).catch(err => this.safeError(res, err)); // v1510 D6b
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}\/lesezeichen$/.test(url.pathname) && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraetFadenLesezeichen(req, res, url).catch(err => this.safeError(res, err)); // v1504 D4
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}\/zusammenfassung$/.test(url.pathname) && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraetFadenZusammenfassung(req, res, url).catch(err => this.safeError(res, err)); // v1501 D3
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}\/(abzweigen|aufgabe)$/.test(url.pathname) && req.method === 'POST') {
      this.handleGeraetFadenAktion(req, res, url).catch(err => this.safeError(res, err)); // v1500 D2
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}$/.test(url.pathname) && req.method === 'DELETE') {
      this.handleGeraetFadenLoeschen(req, res, url).catch(err => this.safeError(res, err)); // v1328
    } else if (/^\/api\/geraete\/faeden\/[a-z0-9-]{1,40}$/.test(url.pathname) && req.method === 'PATCH') {
      this.handleGeraetFadenUmbenennen(req, res, url).catch(err => this.safeError(res, err)); // v1335
    } else if (url.pathname === '/api/geraete/spiegelung' && (req.method === 'GET' || req.method === 'POST')) {
      this.handleGeraetSpiegelung(req, res).catch(err => this.safeError(res, err)); // v1334
    } else if (url.pathname === '/api/geraete/hinweise' && req.method === 'GET') {
      this.handleGeraetHinweise(req, res).catch(err => this.safeError(res, err)); // v1343
    } else if (/^\/api\/geraete\/hinweise\/[A-Za-z0-9-]{1,64}$/.test(url.pathname) && req.method === 'POST') {
      this.handleGeraetHinweisEntscheiden(req, res, url).catch(err => this.safeError(res, err)); // v1343
    } else if (/^\/api\/owner\/(aufgaben|erinnerungen|gedaechtnis|vorgaenge|befunde|regeln|hinweise|sicherheit)(\/[A-Za-z0-9_-]{1,64})?$/.test(url.pathname)) {
      this.handleWebOwnerAnsicht(req, res, url).catch(err => this.safeError(res, err)); // v1487
    } else if (/^\/api\/geraete\/(aufgaben|erinnerungen|gedaechtnis|vorgaenge|befunde|regeln|projekte|beobachter|notizen|wissen|interessen|ziele|nutzung|lage|live|changes|vorhaben|sicherheit)(\/[A-Za-z0-9_-]{1,64})?$/.test(url.pathname)) { // v1401 projekte, v1429 beobachter, v1536 notizen/wissen/interessen/ziele/nutzung
      this.handleGeraetOwnerAnsicht(req, res, url).catch(err => this.safeError(res, err)); // v1353
    } else if ((url.pathname === '/api/app/update' || url.pathname === '/api/app/update/datei') && req.method === 'GET') {
      this.handleAppUpdate(req, res, url, url.pathname.endsWith('/datei')).catch(err => this.safeError(res, err)); // v1322
    } else if (url.pathname.match(/^\/api\/geraete\/[^/]+$/) && req.method === 'DELETE') {
      this.handleGeraetWiderruf(req, res, url).catch(err => this.safeError(res, err));
    } else if (/^\/api\/vorhaben(\/[A-Za-z0-9-]{6,64}(\/soll-ist)?)?$/.test(url.pathname)) { // Vorhaben-Übersicht
      this.handleVorhaben(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/tresor' && (req.method === 'GET' || req.method === 'POST')) { // I4c
      this.handleTresor(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/einwand' && (req.method === 'GET' || req.method === 'POST')) { // Einwand
      this.handleEinwand(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/wartung' && (req.method === 'GET' || req.method === 'POST')) { // I4b
      this.handleWartung(req, res).catch(err => this.safeError(res, err));
    } else if (/^\/api\/beobachter(\/[A-Za-z0-9_-]{1,64})?$/.test(url.pathname) && (req.method === 'GET' || req.method === 'POST')) {
      this.handleBeobachter(req, res, url).catch(err => this.safeError(res, err)); // v1429 R4a
    } else if (url.pathname === '/api/vorgaenge' && req.method === 'GET') {
      this.handleVorgaenge(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname.match(/^\/api\/vorgaenge\/[^/]+\/entscheidung$/) && req.method === 'POST') {
      this.handleVorgangEntscheidung(req, res, url).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/cli-usage' && req.method === 'GET') {
      // v866 — CLI-Agent-Usage (eigene Subscriptions/Keys, getrennt von llm_usage)
      this.handleCliUsage(req, res, url).catch(err => this.safeError(res, err));
    // ── CMDB API ──
    } else if (url.pathname === '/api/cmdb/assets' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, async (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listAssets(userId, filters);
      });
    } else if (url.pathname === '/api/cmdb/assets' && req.method === 'POST') {
      this.handleCmdbBodyRoute(req, res, (cbs, userId, body) => cbs.createAsset(userId, body));
    } else if (url.pathname.startsWith('/api/cmdb/assets/') && req.method === 'GET') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.getAsset(userId, id));
    } else if (url.pathname.startsWith('/api/cmdb/assets/') && req.method === 'PATCH') {
      const id = url.pathname.split('/api/cmdb/assets/')[1];
      this.handleCmdbBodyRoute(req, res, (cbs, userId, body) => cbs.updateAsset(userId, id, body));
    } else if (url.pathname.startsWith('/api/cmdb/assets/') && req.method === 'DELETE') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.deleteAsset(userId, id));
    } else if (url.pathname === '/api/cmdb/relations' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.listRelations(userId));
    } else if (url.pathname === '/api/cmdb/relations' && req.method === 'POST') {
      this.handleCmdbBodyRoute(req, res, (cbs, userId, body) => cbs.createRelation(userId, body));
    } else if (url.pathname.startsWith('/api/cmdb/relations/') && req.method === 'DELETE') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.deleteRelation(userId, id));
    } else if (url.pathname === '/api/cmdb/discover' && req.method === 'POST') {
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.discover(userId));
    } else if (url.pathname === '/api/cmdb/stats' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.getStats(userId));
    // ── Services API ──
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/failure-modes\/[^/]+$/) && req.method === 'DELETE') {
      const parts = url.pathname.split('/');
      const svcId = parts[3];
      const fmName = decodeURIComponent(parts[5]);
      this.handleItsmRoute(req, res, async (cbs, userId) => {
        const svc = await cbs.getService(userId, svcId);
        if (!svc) return { error: 'Service not found' };
        svc.failureModes = (svc.failureModes || []).filter((fm: any) => fm.name !== fmName);
        return cbs.updateService(userId, svcId, { failure_modes: svc.failureModes });
      });
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/failure-modes$/) && req.method === 'POST') {
      const svcId = url.pathname.split('/')[3];
      this.handleItsmBodyRoute(req, res, async (cbs, userId, body) => {
        const svc = await cbs.getService(userId, svcId);
        if (!svc) return { error: 'Service not found' };
        const modes = svc.failureModes || [];
        modes.push(body);
        return cbs.updateService(userId, svcId, { failure_modes: modes });
      });
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/impact$/) && req.method === 'GET') {
      const svcId = url.pathname.split('/')[3];
      this.handleItsmRoute(req, res, async (cbs, userId) => {
        const svc = await cbs.getService(userId, svcId);
        if (!svc) return { error: 'Service not found' };
        // v922 — vorher Stub: las svc.dependencyMap.downstream, ein Feld das nie
        // befüllt wurde → Impact war immer leer. Downstream-Dependents werden jetzt
        // real berechnet: alle Services, deren dependencies diesen Service referenzieren.
        const all = await cbs.listServices(userId);
        const dependents = (all || []).filter((s: any) =>
          s.id !== svc.id && Array.isArray(s.dependencies) &&
          s.dependencies.some((d: string) => d === svc.id || d?.toLowerCase?.() === String(svc.name).toLowerCase()),
        ).map((s: any) => ({ id: s.id, name: s.name, criticality: s.criticality }));
        return { service: svc.name, impact: dependents, failureModes: svc.failureModes || [] };
      });
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/components\/[^/]+$/) && req.method === 'DELETE') {
      // v922 — Components per UI editierbar (gleiches Muster wie failure-modes)
      const cparts = url.pathname.split('/');
      const csvcId = cparts[3];
      const compName = decodeURIComponent(cparts[5]);
      this.handleItsmRoute(req, res, async (cbs, userId) => {
        const svc = await cbs.getService(userId, csvcId);
        if (!svc) return { error: 'Service not found' };
        svc.components = (svc.components || []).filter((c: any) => c.name !== compName);
        return cbs.updateService(userId, csvcId, { components: svc.components });
      });
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/components$/) && req.method === 'POST') {
      const csvcId = url.pathname.split('/')[3];
      this.handleItsmBodyRoute(req, res, async (cbs, userId, body) => {
        const svc = await cbs.getService(userId, csvcId);
        if (!svc) return { error: 'Service not found' };
        const comps = svc.components || [];
        comps.push(body);
        return cbs.updateService(userId, csvcId, { components: comps });
      });
    } else if (url.pathname.match(/^\/api\/services\/[^/]+\/generate-docs$/) && req.method === 'POST') {
      const svcId = url.pathname.split('/')[3];
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.generateDocs(userId, svcId));
    } else if (url.pathname === '/api/services' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listServices(userId, filters);
      });
    } else if (url.pathname === '/api/services' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createService(userId, body));
    } else if (url.pathname.match(/^\/api\/services\/[^/]+$/) && req.method === 'GET') {
      const id = url.pathname.split('/').pop()!;
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getService(userId, id));
    } else if (url.pathname.match(/^\/api\/services\/[^/]+$/) && req.method === 'PATCH') {
      const id = url.pathname.split('/').pop()!;
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.updateService(userId, id, body));
    } else if (url.pathname.match(/^\/api\/services\/[^/]+$/) && req.method === 'DELETE') {
      const id = url.pathname.split('/').pop()!;
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.deleteService(userId, id));
    } else if (url.pathname === '/api/sla/compliance' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.checkSlaCompliance(userId));
    } else if (url.pathname === '/api/sla/breaches' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getSlaBreaches(userId, url.searchParams.get('period') ?? undefined));
    } else if (url.pathname.match(/^\/api\/sla\/report\/(service|asset)\/[^/]+$/) && req.method === 'GET') {
      const parts = url.pathname.split('/');
      const targetType = parts[4];
      const targetId = parts[5];
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getSlaReport(userId, targetType, targetId, url.searchParams.get('period') ?? undefined));
    } else if (url.pathname === '/api/sla/set' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.setSla(userId, body.targetType as string, body.targetId as string, body.sla as Record<string, unknown>));
    } else if (url.pathname === '/api/itsm/analytics' && req.method === 'GET') {
      // v922 — Analytics-Aktionen des ITSM-Skills für die Web-UI (vorher chat-only).
      // Whitelist-Map: nur diese read-only Aktionen sind über HTTP erreichbar.
      const ANALYTICS_KINDS: Record<string, string> = {
        mttr: 'mttr_report', capacity: 'capacity_forecast', health: 'service_health_score',
        cascades: 'list_cascades', breach_risk: 'sla_breach_risk', pir: 'pir_pending',
      };
      const kind = url.searchParams.get('kind') ?? '';
      const action = ANALYTICS_KINDS[kind];
      if (!action) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unknown analytics kind: ${kind}. Valid: ${Object.keys(ANALYTICS_KINDS).join(', ')}` }));
      } else {
        this.handleItsmRoute(req, res, (cbs, userId) => {
          if (!cbs.skillAction) return Promise.resolve({ error: 'analytics not wired' });
          return cbs.skillAction(userId, action, {});
        });
      }
    // ── ITSM API ──
    } else if (url.pathname === '/api/itsm/incidents' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listIncidents(userId, filters);
      });
    } else if (url.pathname === '/api/itsm/incidents' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createIncident(userId, body));
    } else if (url.pathname.startsWith('/api/itsm/incidents/') && req.method === 'GET') {
      const id = url.pathname.split('/').pop()!;
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getIncident(userId, id));
    } else if (url.pathname.startsWith('/api/itsm/incidents/') && req.method === 'PATCH') {
      const id = url.pathname.split('/api/itsm/incidents/')[1];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.updateIncident(userId, id, body));
    } else if (url.pathname === '/api/itsm/changes' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listChanges(userId, filters);
      });
    } else if (url.pathname === '/api/itsm/changes' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createChange(userId, body));
    } else if (url.pathname.startsWith('/api/itsm/changes/') && req.method === 'PATCH') {
      const id = url.pathname.split('/api/itsm/changes/')[1];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.updateChange(userId, id, body));
    } else if (url.pathname === '/api/itsm/services' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listServices(userId, filters);
      });
    } else if (url.pathname === '/api/itsm/services' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createService(userId, body));
    } else if (url.pathname.startsWith('/api/itsm/services/health-check') && req.method === 'POST') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.healthCheck(userId));
    } else if (url.pathname.startsWith('/api/itsm/services/') && req.method === 'PATCH') {
      const id = url.pathname.split('/api/itsm/services/')[1];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.updateService(userId, id, body));
    } else if (url.pathname === '/api/itsm/dashboard' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getDashboard(userId));
    // ── Problem Management API ──
    } else if (url.pathname === '/api/itsm/problems/detect-patterns' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.detectPatterns(userId, body));
    // v632 — Bulk-Merge + Promote + Backfill
    } else if (url.pathname.match(/^\/api\/itsm\/problems\/[^/]+\/bulk-link$/) && req.method === 'POST') {
      const id = url.pathname.split('/api/itsm/problems/')[1].split('/bulk-link')[0];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.bulkLinkToProblem(userId, id, (body.incident_ids as string[]) ?? []));
    } else if (url.pathname === '/api/itsm/problems/promote' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.promoteIncidentsToProblem(userId, {
        title: body.title as string,
        priority: body.priority as string | undefined,
        incidentIds: (body.incident_ids as string[]) ?? [],
      }));
    } else if (url.pathname === '/api/itsm/incidents/backfill-assets' && req.method === 'POST') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.backfillAssets(userId));
    // v645 — Generic Bulk-Actions
    } else if (url.pathname === '/api/itsm/incidents/bulk' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.bulkIncidents(userId, body as any));
    } else if (url.pathname === '/api/itsm/changes/bulk' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.bulkChanges(userId, body as any));
    } else if (url.pathname === '/api/itsm/problems/bulk' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.bulkProblems(userId, body as any));
    } else if (url.pathname === '/api/itsm/services/bulk' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.bulkServices(userId, body as any));
    } else if (url.pathname === '/api/itsm/problems/dashboard' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getProblemDashboard(userId));
    } else if (url.pathname === '/api/itsm/problems' && req.method === 'GET') {
      this.handleItsmRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listProblems(userId, filters);
      });
    } else if (url.pathname === '/api/itsm/problems' && req.method === 'POST') {
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createProblem(userId, body));
    } else if (url.pathname.match(/^\/api\/itsm\/problems\/[^/]+\/link-incident$/) && req.method === 'POST') {
      const id = url.pathname.split('/api/itsm/problems/')[1].split('/link-incident')[0];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.linkIncidentToProblem(userId, id, body.incident_id as string));
    } else if (url.pathname.match(/^\/api\/itsm\/problems\/[^/]+\/link-incident\/[^/]+$/) && req.method === 'DELETE') {
      const parts = url.pathname.split('/');
      const problemId = parts[4];
      const incidentId = parts[6];
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.unlinkIncidentFromProblem(userId, problemId, incidentId));
    } else if (url.pathname.match(/^\/api\/itsm\/problems\/[^/]+\/fix-change$/) && req.method === 'POST') {
      const id = url.pathname.split('/api/itsm/problems/')[1].split('/fix-change')[0];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.createFixChange(userId, id, body));
    } else if (url.pathname.startsWith('/api/itsm/problems/') && req.method === 'GET') {
      const id = url.pathname.split('/api/itsm/problems/')[1];
      this.handleItsmRoute(req, res, (cbs, userId) => cbs.getProblem(userId, id));
    } else if (url.pathname.startsWith('/api/itsm/problems/') && req.method === 'PATCH') {
      const id = url.pathname.split('/api/itsm/problems/')[1];
      this.handleItsmBodyRoute(req, res, (cbs, userId, body) => cbs.updateProblem(userId, id, body));
    // ── Docs API ──
    } else if (url.pathname === '/api/docs/generate' && req.method === 'POST') {
      this.handleDocsBodyRoute(req, res, (cbs, userId, body) => cbs.generate(userId, body.type as string, body));
    } else if (url.pathname === '/api/docs/export' && req.method === 'GET') {
      this.handleDocsRoute(req, res, (cbs, userId) => cbs.exportData(userId, url.searchParams.get('format') ?? undefined));
    // ── Extended Docs API ──
    } else if (url.pathname === '/api/docs/list' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listDocuments(userId, filters);
      });
    } else if (url.pathname === '/api/docs/tree' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.getDocumentTree(userId));
    } else if (url.pathname === '/api/docs/search' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => {
        const query = url.searchParams.get('q') ?? '';
        const filters = Object.fromEntries(url.searchParams.entries());
        delete filters.q;
        return cbs.searchDocuments(userId, query, filters);
      });
    } else if (url.pathname === '/api/docs' && req.method === 'POST') {
      this.handleCmdbBodyRoute(req, res, (cbs, userId, body) => cbs.saveDocument(userId, body));
    } else if (url.pathname.match(/^\/api\/docs\/[^/]+\/versions$/) && req.method === 'GET') {
      const parts = url.pathname.split('/');
      const id = parts[3];
      this.handleCmdbRoute(req, res, async (cbs, userId) => {
        const doc = await cbs.getDocument(userId, id);
        if (!doc) return { error: 'Document not found' };
        return cbs.getDocumentVersions(userId, doc.linkedEntityType ?? '', doc.linkedEntityId ?? '', doc.docType);
      });
    } else if (url.pathname.startsWith('/api/docs/') && req.method === 'GET') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.getDocument(userId, id));
    } else if (url.pathname.startsWith('/api/docs/') && req.method === 'PATCH') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbBodyRoute(req, res, (cbs, userId, body) => cbs.updateDocument(userId, id, body));
    } else if (url.pathname.startsWith('/api/docs/') && req.method === 'DELETE') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.deleteDocument(userId, id));
    // ── Documents Archive API ──
    } else if (url.pathname === '/api/cmdb/documents' && req.method === 'GET') {
      this.handleCmdbRoute(req, res, (cbs, userId) => {
        const filters = Object.fromEntries(url.searchParams.entries());
        return cbs.listDocuments(userId, filters);
      });
    } else if (url.pathname.startsWith('/api/cmdb/documents/') && req.method === 'GET') {
      const id = url.pathname.split('/').pop()!;
      this.handleCmdbRoute(req, res, (cbs, userId) => cbs.getDocument(userId, id));
    } else if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      this.handleAuthLogin(req, res);
    } else if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      this.handleAuthMeProtected(req, res).catch(err => this.safeError(res, err));
    } else if (url.pathname === '/api/oauth/callback' && req.method === 'GET') {
      this.handleOAuthCallback(url, res);
    } else if (url.pathname.startsWith('/api/webhook/') && req.method === 'POST') {
      const name = url.pathname.slice('/api/webhook/'.length);
      this.handleWebhook(req, res, name);
    } else if (this.webUiPath && url.pathname.startsWith('/alfred/') && req.method === 'GET') {
      this.serveStaticFile(url.pathname, res);
    } else if (this.webUiPath && url.pathname === '/alfred' && req.method === 'GET') {
      res.writeHead(302, { Location: '/alfred/' });
      res.end();
    } else if (url.pathname.startsWith('/files/tts/') && req.method === 'GET') {
      this.serveTtsFile(url.pathname, res);
    } else {
      // v716 — Referer-basiertes Sandbox-Routing als LETZTER Fallback vor 404.
      // Wenn keine Alfred-Route matched aber Referer auf /preview/<sid>/ zeigt:
      // → der Browser hat eine absolute URL aus dem iframe-Content angefragt
      //   (z.B. /_next/static/foo.css, /api/likes für Sandbox-App, etc.)
      // → transparent zur richtigen Sandbox routen.
      // Damit fallen ALLE nicht-Alfred-spezifischen Pfade durch zur Sandbox.
      const referer = req.headers.referer ?? '';
      const refererMatch = referer.match(/\/preview\/([a-zA-Z0-9-]{8,})\//);
      if (refererMatch) {
        this.handleSandboxProxyHttp(req, res, url, refererMatch[1], url.pathname).catch(err => {
          try { if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(`Preview proxy error: ${(err as Error).message}`); } } catch { /* */ }
        });
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  }

  private async checkAuth(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
    if (!this.apiToken && !this.authCb) return true;
    const authHeader = req.headers['authorization'];
    let token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

    // v651 — EventSource kann keinen Authorization-Header setzen, daher Token via
    // ?token=… aus der Query als Fallback akzeptieren. Nur für GET (SSE).
    if (!token && req.method === 'GET' && req.url) {
      try {
        const u = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
        const qsToken = u.searchParams.get('token');
        if (qsToken) token = qsToken;
      } catch { /* ignore */ }
    }

    // Check static API token
    if (this.apiToken && token) {
      const expected = this.apiToken;
      if (token.length === expected.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
        return true;
      }
    }

    // Check user session token
    if (this.authCb && token) {
      const user = await this.authCb.getUserByToken(token);
      if (user) return true;
    }

    // v1232 — Gerätetoken (Sitzung): nur für Chat, Bestätigungen, Lebenszeichen, Geräteliste
    if (this.geraeteCallbacks?.authentifiziere && token && istSitzungsPfad(req.url)) {
      const g = await this.geraeteCallbacks.authentifiziere(token).catch(() => undefined);
      if (g) { this.geraetIdentitaet.set(req, g); return true; }
    }

    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return false;
  }

  private handleAuthLogin(req: http.IncomingMessage, res: http.ServerResponse): void {
    if (!this.authCb) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Auth not configured' })); return; }

    let body = '';
    req.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    req.on('end', async () => {
      try {
        const { code } = JSON.parse(body) as { code?: string };
        if (!code) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Missing code' })); return; }

        const result = await this.authCb!.loginWithCode(code);
        if (result.success) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, userId: result.userId, username: result.username, role: result.role, token: result.token }));
        } else {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: result.error ?? 'Invalid code' }));
        }
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
  }

  private async handleAuthMeProtected(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    return this.handleAuthMe(req, res);
  }

  private async handleMetricsAuth(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    return this.handleMetrics(res);
  }

  private async handleAuthMe(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.authCb) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Auth not configured' })); return; }

    const authHeader = req.headers['authorization'];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'No token' })); return; }

    const user = await this.authCb.getUserByToken(token);
    if (!user) { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid token' })); return; }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(user));
  }

  private async handleDashboard(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dashboardFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Dashboard not configured' }));
      return;
    }
    try {
      // v622 — Range-Param aus Query-String extrahieren und an Callback weiterreichen.
      // v656 — Zusätzlich granularity=hour + date=YYYY-MM-DD für stundenweise Darstellung.
      const url = new URL(req.url ?? '', `http://${req.headers.host ?? 'localhost'}`);
      const rangeParam = url.searchParams.get('range') ?? undefined;
      const allowed = ['today', 'week', 'month', 'year', 'all'];
      const range = rangeParam && allowed.includes(rangeParam) ? rangeParam : undefined;
      const granularityParam = url.searchParams.get('granularity') ?? undefined;
      const granularity = granularityParam === 'hour' ? 'hour' : undefined;
      const dateParam = url.searchParams.get('date') ?? undefined;
      const date = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : undefined;
      const opts: Record<string, string> = {};
      if (range) opts.range = range;
      if (granularity) opts.granularity = granularity;
      if (date) opts.date = date;
      const data = await this.dashboardFn(Object.keys(opts).length ? opts : undefined) as Record<string, unknown>;

      // Strip admin-only data for non-admin users
      const authHeader = req.headers['authorization'];
      const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
      const user = token && this.authCb ? await this.authCb.getUserByToken(token) : null;
      if (user && user.role !== 'admin') {
        delete data.userUsage;
        delete data.userSkillUsage;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Dashboard data fetch failed' }));
    }
  }

  private serveStaticFile(pathname: string, res: http.ServerResponse): void {
    if (!this.webUiPath) { res.writeHead(404); res.end(); return; }

    // Strip basePath prefix
    let filePath = pathname.replace(/^\/alfred/, '');
    if (!filePath || filePath === '/') filePath = '/index.html';

    // Security: prevent directory traversal
    const resolved = path.resolve(this.webUiPath, '.' + filePath);
    if (!resolved.startsWith(path.resolve(this.webUiPath))) {
      res.writeHead(403); res.end(); return;
    }

    // Try exact file, then with .html, then index.html in directory
    let target = resolved;
    if (!fs.existsSync(target)) {
      if (fs.existsSync(target + '.html')) target = target + '.html';
      else if (fs.existsSync(path.join(target, 'index.html'))) target = path.join(target, 'index.html');
      else { res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('Not found'); return; }
    }

    // Resolve directories to index.html
    try {
      const initialStat = fs.statSync(target);
      if (initialStat.isDirectory()) {
        const indexPath = path.join(target, 'index.html');
        if (fs.existsSync(indexPath)) target = indexPath;
        else { res.writeHead(404); res.end(); return; }
      }
    } catch { res.writeHead(404); res.end(); return; }

    // Get final stat AFTER resolving directory → index.html
    const stat = fs.statSync(target);
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
    });
    fs.createReadStream(target).pipe(res);
  }

  private serveTtsFile(pathname: string, res: http.ServerResponse): void {
    const TTS_MIME: Record<string, string> = {
      '.mp3': 'audio/mpeg',
      '.opus': 'audio/ogg',
      '.wav': 'audio/wav',
      '.flac': 'audio/flac',
      '.aac': 'audio/aac',
      '.ogg': 'audio/ogg',
    };

    const filename = pathname.slice('/files/tts/'.length);

    // Security: prevent path traversal
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid filename' }));
      return;
    }

    const ttsDir = path.join(os.tmpdir(), 'alfred-tts');
    const filePath = path.join(ttsDir, filename);

    // Double-check resolved path stays inside ttsDir
    if (!path.resolve(filePath).startsWith(path.resolve(ttsDir))) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden' }));
      return;
    }

    // Auto-cleanup: remove files older than 5 minutes
    try {
      if (fs.existsSync(ttsDir)) {
        const now = Date.now();
        for (const entry of fs.readdirSync(ttsDir)) {
          try {
            const entryPath = path.join(ttsDir, entry);
            const stat = fs.statSync(entryPath);
            if (now - stat.mtimeMs > 5 * 60 * 1000) {
              fs.unlinkSync(entryPath);
            }
          } catch { /* ignore cleanup errors for individual files */ }
        }
      }
    } catch { /* ignore cleanup errors */ }

    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'File not found' }));
      return;
    }

    const stat = fs.statSync(filePath);
    const ext = path.extname(filename).toLowerCase();
    const contentType = TTS_MIME[ext] ?? 'audio/mpeg';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  }

  // ── Knowledge Graph API ─────────────────────────────────

  private async handleKnowledgeGraph(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.knowledgeGraphFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Knowledge graph not configured' })); return;
    }
    try {
      // Admin can pass ?userId= to view other users' KGs
      const url = new URL(req.url!, `http://${req.headers.host}`);
      const requestedUserId = url.searchParams.get('userId') ?? undefined;
      const data = await this.knowledgeGraphFn(requestedUserId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Knowledge graph fetch failed' }));
    }
  }

  private async handleKgDeleteEntity(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.knowledgeGraphDeleteEntityFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const entityId = url.pathname.split('/').pop()!;
    const ok = await this.knowledgeGraphDeleteEntityFn(entityId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleKgDeleteRelation(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.knowledgeGraphDeleteRelationFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const relationId = url.pathname.split('/').pop()!;
    const ok = await this.knowledgeGraphDeleteRelationFn(relationId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleKgUpdateEntity(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.knowledgeGraphUpdateEntityFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const entityId = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    const data = JSON.parse(body);
    const ok = await this.knowledgeGraphUpdateEntityFn(entityId, data);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleKgUpdateRelation(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.knowledgeGraphUpdateRelationFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const relationId = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    const data = JSON.parse(body);
    const ok = await this.knowledgeGraphUpdateRelationFn(relationId, data);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleMemoriesList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.memoriesListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const type = url.searchParams.get('type') ?? undefined;
    const list = await this.memoriesListFn(type ? { type } : undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ memories: list }));
  }

  private async handleMemoriesDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.memoriesDeleteFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const memoryId = url.pathname.split('/').pop()!;
    const ok = await this.memoriesDeleteFn(memoryId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleMemoriesUpdateType(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.memoriesUpdateTypeFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const memoryId = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let parsed: { type?: string };
    try { parsed = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!parsed.type || typeof parsed.type !== 'string') {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'type required' })); return;
    }
    const allowedTypes = new Set(['correction', 'preference', 'fact', 'entity', 'general', 'pattern']);
    if (!allowedTypes.has(parsed.type)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `invalid type, allowed: ${[...allowedTypes].join(', ')}` }));
      return;
    }
    const ok = await this.memoriesUpdateTypeFn(memoryId, parsed.type);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // ── Runbooks API handlers ──
  private async handleRunbooksList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.runbooksListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const status = url.searchParams.get('status') ?? undefined;
    const sourceType = url.searchParams.get('source_type') ?? undefined;
    const list = await this.runbooksListFn({ status, sourceType });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ runbooks: list }));
  }

  private async handleRunbooksGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.runbooksGetFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const id = url.pathname.split('/').pop()!;
    const rb = await this.runbooksGetFn(id);
    if (!rb) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ runbook: rb }));
  }

  private async handleRunbooksUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.runbooksUpdateFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let patch: Record<string, unknown>;
    try { patch = JSON.parse(body); }
    catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    const updated = await this.runbooksUpdateFn(id, patch);
    if (!updated) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ runbook: updated }));
  }

  private async handleRunbooksDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.runbooksDeleteFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.runbooksDeleteFn(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // ── Project-Agent-Sessions API handlers (v609) ──
  private async handleProjectAgentsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const phase = url.searchParams.get('phase') ?? undefined;
    const list = await this.projectAgentsListFn({ phase });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sessions: list }));
  }

  private async handleProjectAgentsGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsGetFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const taskId = url.pathname.split('/').pop()!;
    const session = await this.projectAgentsGetFn(taskId);
    if (!session) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ session }));
  }

  private async handleProjectAgentsStop(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsStopFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const taskId = segments[segments.length - 2]; // .../{taskId}/stop
    const ok = await this.projectAgentsStopFn(taskId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // v649 — Resume + Plan
  private async handleProjectAgentsResume(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsResumeFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Resume not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const taskId = segments[segments.length - 2];
    const body = await this.readBody(req);
    let notes: string | undefined;
    try { notes = JSON.parse(body).notes; } catch { /* skip */ }
    const result = await this.projectAgentsResumeFn(taskId, notes);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleProjectAgentsPlan(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsPlanFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const taskId = segments[segments.length - 2];
    const phases = await this.projectAgentsPlanFn(taskId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ phases }));
  }

  // v651 — SSE-Stream der laufenden Project-Agent-Session Output-Buffer-Zeilen
  private async handleProjectAgentsOutputStream(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsSubscribeOutputFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Output stream not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const taskId = segments[segments.length - 2];

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // disable Nginx buffering
    });

    const send = (event: string, data: unknown) => {
      try {
        res.write(`event: ${event}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      } catch { /* client gone */ }
    };

    const sub = this.projectAgentsSubscribeOutputFn(taskId, (line) => send('line', line));
    if (!sub) {
      send('error', { message: 'no active session' });
      res.end();
      return;
    }

    // v782 — Falls Event-Subscriber verfügbar: zusätzlich strukturierte AgentEvents streamen
    let eventSub: { history: Array<{ ts: number; type: string; data: unknown }>; unsubscribe: () => void } | null = null;
    if (this.projectAgentsSubscribeEventsFn) {
      try {
        eventSub = this.projectAgentsSubscribeEventsFn(taskId, (entry) => send('event', entry));
      } catch { /* */ }
    }

    // Replay history first (lines + events)
    send('history', { lines: sub.history });
    if (eventSub) {
      send('history-events', { events: eventSub.history });
    }

    // Heartbeat every 25s so proxies don't close the connection
    const heartbeat = setInterval(() => {
      try { res.write(`:hb\n\n`); } catch { /* gone */ }
    }, 25_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      try { sub.unsubscribe(); } catch { /* ignore */ }
      if (eventSub) try { eventSub.unsubscribe(); } catch { /* ignore */ }
      try { res.end(); } catch { /* ignore */ }
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
  }

  // v651 — Live-Interjection für laufende Session
  private async handleProjectAgentsInterject(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectAgentsInterjectFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Interject not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const taskId = segments[segments.length - 2];
    const body = await this.readBody(req);
    let text: string | undefined;
    try { text = JSON.parse(body).text; } catch { /* skip */ }
    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'text required' })); return;
    }
    const result = await this.projectAgentsInterjectFn(taskId, text.trim());
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // ── Background-Tasks API handlers (v623) ──
  private async handleBackgroundTasksList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.backgroundTasksListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const status = url.searchParams.get('status') ?? undefined;
    const list = await this.backgroundTasksListFn({ status });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ tasks: list }));
  }

  private async handleBackgroundTasksGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.backgroundTasksGetFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const id = url.pathname.split('/').pop()!;
    const task = await this.backgroundTasksGetFn(id);
    if (!task) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ task }));
  }

  private async handleBackgroundTasksCancel(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.backgroundTasksCancelFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const id = segments[segments.length - 2]; // .../{id}/cancel
    const ok = await this.backgroundTasksCancelFn(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // ── Conversation-History API handlers (v627) ──
  private async handleConversationsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const list = await this.conversationsListFn({
      platform: url.searchParams.get('platform') ?? undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : undefined,
      sortBy: url.searchParams.get('sort') ?? undefined,
      sinceIso: url.searchParams.get('since') ?? undefined,
      untilIso: url.searchParams.get('until') ?? undefined,
      includeDeleted: url.searchParams.get('include_deleted') === '1',
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ conversations: list }));
  }

  /** v1330 — Gespräche des Owners für die Web-Oberfläche: Liste, Verlauf je Faden, Löschen (API-Token / Web-Sitzung). */
  private async handleGespraeche(req: http.IncomingMessage, res: http.ServerResponse, url: URL, art: 'liste' | 'verlauf' | 'loeschen' | 'umbenennen'): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.gespraecheFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    // v1331 — Sicherheitsreview zu v1330: Gespräche des Owners nur für den Owner (IDOR über fremde Web-Sitzungen)
    if (!(await this.istOwnerAnfrage(req))) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; }
    if (art === 'liste') {
      const faeden = (await this.gespraecheFn.liste()).filter(f => !f.archiv);
      const projekte = this.gespraecheFn.projekte ? await this.gespraecheFn.projekte().catch(() => []) : []; // v1499
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ faeden, projekte })); return;
    }
    if (art === 'verlauf') {
      const faden = url.searchParams.get('faden');
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
      const nachrichten = await this.gespraecheFn.verlauf(istFaden(faden) ? faden : undefined, limit);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ faden: istFaden(faden) ? faden : null, nachrichten })); return;
    }
    const faden = url.pathname.split('/').pop() ?? '';
    if (art === 'umbenennen') { // v1335, v1497 auch angeheftet/archiviert
      const a = fadenAenderungLesen(await this.readBody(req).catch(() => ''));
      if (!istFaden(faden) || !a) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'titel, angeheftet oder archiviert nötig' })); return; }
      const fn = this.gespraecheFn;
      let ok = true;
      if (a.titel) ok = fn.umbenennen ? await fn.umbenennen(faden, a.titel) : false;
      if (ok && a.aenderung) ok = fn.setzen ? await fn.setzen(faden, a.aenderung) : false;
      res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok })); return;
    }
    const ok = istFaden(faden) ? await this.gespraecheFn.loeschen(faden) : false;
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok }));
  }

  // v644 — Lifecycle handlers
  private async handleConversationsPatch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsPatchFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let patch: { customLabel?: string | null; pinned?: boolean };
    try { patch = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    await this.conversationsPatchFn(id, patch);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  }

  private async handleConversationsDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsDeleteFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const hard = url.searchParams.get('hard') === '1';
    await this.conversationsDeleteFn(id, hard);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  }

  private async handleConversationsBranch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsBranchFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const id = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { at_message_id?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.at_message_id) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'at_message_id required' })); return; }
    const result = await this.conversationsBranchFn(id, data.at_message_id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleConversationsExport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsExportFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let data: { conversation_ids?: string[] };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.conversation_ids || data.conversation_ids.length === 0) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'conversation_ids required' })); return; }
    const result = await this.conversationsExportFn(data.conversation_ids);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v1241 — Sprachsynthese für die Sitzung (Gerätetoken erlaubt)
  private async handleSprich(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sprichFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sprachsynthese nicht eingerichtet' })); return; }
    const body = await this.readBody(req);
    let data: { text?: string; knapp?: boolean };
    try { data = JSON.parse(body); } catch { data = {}; }
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'text fehlt' })); return; }
    if (text.length > 4000) { res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'text zu lang (max 4000 Zeichen)' })); return; }
    try {
      const audio = await this.sprichFn(text, data.knapp !== false);
      res.writeHead(200, { 'Content-Type': audio.mimeType, 'Content-Length': audio.data.length, 'Cache-Control': 'no-store' });
      res.end(audio.data);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  // v644 — Audio-Transcription für Chat-Voice-Input
  private async handleTranscribe(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.transcribeFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Transcribe not configured' })); return; }
    const contentType = req.headers['content-type'] ?? 'application/octet-stream';
    const chunks: Buffer[] = [];
    let total = 0;
    const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
    for await (const chunk of req) {
      const buf = chunk as Buffer;
      total += buf.length;
      if (total > MAX_AUDIO_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Audio too large (>25MB)' })); return;
      }
      chunks.push(buf);
    }
    try {
      const audio = Buffer.concat(chunks);
      const text = await this.transcribeFn(audio, contentType);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleConversationsReplay(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsReplayFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const conversationId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { message_id?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.message_id) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'message_id required' })); return; }
    const result = await this.conversationsReplayFn(conversationId, data.message_id);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleConversationsMessages(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsMessagesFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const id = segments[segments.length - 2]; // .../{id}/messages
    const beforeIso = url.searchParams.get('before') ?? undefined;
    const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined;
    const messages = await this.conversationsMessagesFn(id, { beforeIso, limit });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messages }));
  }

  private async handleConversationsSummary(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsSummaryFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const id = segments[segments.length - 2]; // .../{id}/summary
    const summary = await this.conversationsSummaryFn(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ summary }));
  }

  private async handleConversationsSearch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.conversationsSearchFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const query = url.searchParams.get('q') ?? '';
    if (!query.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'q query parameter required' })); return;
    }
    const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined;
    const results = await this.conversationsSearchFn(query, { limit });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ results }));
  }

  // ── Confirmations + Reminders Side-Panel handlers (v629) ──
  private async handleConfirmationsList(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.confirmationsListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const list = await this.confirmationsListFn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ confirmations: list }));
  }

  private async handleConfirmationDecide(req: http.IncomingMessage, res: http.ServerResponse, url: URL, decision: 'approve' | 'reject' | string): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.confirmationsDecideFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const segments = url.pathname.split('/');
    const id = segments[segments.length - 2]; // .../{id}/approve|reject
    // v1547 (B3) — bestätigt ein Gerät (App), bekommt seine Sitzung das Ergebnis auch (bisher nur Telegram)
    const geraet = this.geraetIdentitaet.get(req);
    // Einwand — „Nein, weil …“ aus App/Web: optionaler JSON-Körper { grund }
    let grund: string | undefined;
    if (decision === 'reject') { try { const b = JSON.parse((await this.readBody(req)) || '{}') as { grund?: unknown }; if (typeof b.grund === 'string' && b.grund.trim()) grund = b.grund.trim().slice(0, 2000); } catch { /* ohne Grund */ } }
    const result = await this.confirmationsDecideFn(id, decision, geraet ? { geraetId: geraet.geraetId } : undefined, grund);
    if (!result.ok) {
      res.writeHead(result.reason?.startsWith('already-') ? 409 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: result.reason ?? 'Failed' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, ...(result.fehler ? { fehler: result.fehler } : {}) })); // v1512 P3 — Aktion gescheitert
  }

  private async handleRemindersList(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.remindersListFn) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const list = await this.remindersListFn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ reminders: list }));
  }

  // ── Todos + Notes handlers (v661) ──
  private async handleTodosList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const list = url.searchParams.get('list') ?? undefined;
    const includeCompleted = url.searchParams.get('includeCompleted') === '1';
    const todos = await this.todosCallbacks.list({ list, includeCompleted });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ todos }));
  }

  private async handleTodosAdd(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let data: { title?: string; description?: string; priority?: string; dueDate?: string; list?: string; projectId?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.title?.trim()) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'title erforderlich' })); return; }
    const todo = await this.todosCallbacks.add({
      title: data.title.trim(),
      description: data.description,
      priority: data.priority,
      dueDate: data.dueDate,
      list: data.list,
      // v671 — optional Projekt-Verknüpfung beim Anlegen
      projectId: data.projectId,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ todo }));
  }

  private async handleTodosUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { data = {}; }
    const todo = await this.todosCallbacks.update(id, data);
    res.writeHead(todo ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(todo ? { todo } : { error: 'not-found' }));
  }

  private async handleTodosComplete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const id = parts[parts.length - 2];
    const ok = await this.todosCallbacks.complete(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleTodosDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.todosCallbacks.delete(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // v670 — Todo-Notes (Arbeitsnotizen / Fortschritts-Verlauf)
  private async handleTodoNotesList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.listNotes) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const todoId = parts[parts.length - 2];
    const notes = await this.todosCallbacks.listNotes(todoId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ notes }));
  }
  private async handleTodoNotesAdd(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.addNote) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const todoId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { content?: unknown };
    try { data = JSON.parse(body); }
    catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    const content = typeof data?.content === 'string' ? data.content.trim() : '';
    if (!content) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'content required' })); return; }
    const note = await this.todosCallbacks.addNote(todoId, content);
    res.writeHead(note ? 201 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(note ? { note } : { error: 'todo-not-found' }));
  }
  private async handleTodoNotesDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.deleteNote) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const noteId = url.pathname.split('/').pop()!;
    const ok = await this.todosCallbacks.deleteNote(noteId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // v672 — Todo ↔ Note M:N Verknüpfung
  private async handleTodoLinkedNotes(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.listLinkedNotes) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const todoId = parts[parts.length - 2];
    const notes = await this.todosCallbacks.listLinkedNotes(todoId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ notes }));
  }
  private async handleTodoNoteLinkAdd(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.linkNote) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const noteId = parts[parts.length - 1];
    const todoId = parts[parts.length - 3];
    const ok = await this.todosCallbacks.linkNote(todoId, noteId);
    res.writeHead(ok ? 201 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, created: ok }));
  }
  private async handleTodoNoteLinkRemove(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.unlinkNote) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const noteId = parts[parts.length - 1];
    const todoId = parts[parts.length - 3];
    const ok = await this.todosCallbacks.unlinkNote(todoId, noteId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }
  private async handleNoteLinkedTodos(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.todosCallbacks?.listLinkedTodos) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const noteId = parts[parts.length - 2];
    const todos = await this.todosCallbacks.listLinkedTodos(noteId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ todos }));
  }

  // v673 — Attachment-Handler (Documents, FileStore, URLs, Base64-Upload)
  private async handleDocumentsList(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks?.listDocuments) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const documents = await this.attachmentsCallbacks.listDocuments();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ documents }));
  }
  private async handleStoredFilesList(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks?.listFiles) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const files = await this.attachmentsCallbacks.listFiles();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ files }));
  }

  // v674 — Download eines im FileStore gespeicherten Files
  private async handleFileDownload(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks?.readFile) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const key = url.searchParams.get('key');
    if (!key) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'key required' })); return; }
    const result = await this.attachmentsCallbacks.readFile(key);
    if (!result) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'File not found or access denied' })); return; }
    // Sicheres Content-Disposition: RFC 5987 UTF-8 + ASCII-Fallback ohne CR/LF (Header-Injection-Schutz)
    const safeName = result.fileName.replace(/[^\w.\-]/g, '_').replace(/_{2,}/g, '_');
    const utf8Name = encodeURIComponent(result.fileName);
    res.writeHead(200, {
      'Content-Type': result.mimeType ?? 'application/octet-stream',
      'Content-Length': String(result.data.length),
      'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${utf8Name}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=0, no-cache',
    });
    res.end(result.data);
  }
  private async handleBase64Upload(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks?.uploadFile) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured (FileStore disabled)' })); return; }
    const body = await this.readBody(req);
    let data: { filename?: string; mimeType?: string; base64Data?: string };
    try { data = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!data.filename || !data.base64Data) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'filename + base64Data erforderlich' })); return; }
    const result = await this.attachmentsCallbacks.uploadFile({
      filename: data.filename, mimeType: data.mimeType ?? 'application/octet-stream', base64Data: data.base64Data,
    });
    res.writeHead(result ? 201 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result ? { file: result } : { error: 'upload failed' }));
  }
  private async handleAttachmentsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const entityType = parts[2] === 'todos' ? 'todo' : 'note';
    const entityId = parts[3];
    const attachments = await this.attachmentsCallbacks.list(entityType, entityId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ attachments }));
  }
  private async handleAttachmentsAdd(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const entityType = parts[2] === 'todos' ? 'todo' : 'note';
    const entityId = parts[3];
    const body = await this.readBody(req);
    let data: { sourceKind?: string; sourceRef?: string; label?: string; mimeType?: string; sizeBytes?: number };
    try { data = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!data.sourceKind || !data.sourceRef) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'sourceKind + sourceRef erforderlich' })); return; }
    if (!['document', 'file', 'url', 'upload'].includes(data.sourceKind)) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid sourceKind' })); return; }
    const att = await this.attachmentsCallbacks.add({
      entityType, entityId, sourceKind: data.sourceKind, sourceRef: data.sourceRef,
      label: data.label, mimeType: data.mimeType, sizeBytes: data.sizeBytes,
    });
    res.writeHead(att ? 201 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(att ? { attachment: att } : { error: 'entity not found' }));
  }
  private async handleAttachmentDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.attachmentsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.attachmentsCallbacks.delete(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleNotesList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.notesCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const query = url.searchParams.get('q') ?? undefined;
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    const notes = await this.notesCallbacks.list({ query, limit });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ notes }));
  }

  private async handleNotesAdd(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.notesCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let data: { title?: string; content?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.title?.trim() || !data.content?.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'title + content erforderlich' })); return;
    }
    const note = await this.notesCallbacks.add({ title: data.title.trim(), content: data.content });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ note }));
  }

  private async handleNotesUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.notesCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let data: { title?: string; content?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    const note = await this.notesCallbacks.update(id, data);
    res.writeHead(note ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(note ? { note } : { error: 'not-found' }));
  }

  private async handleNotesDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.notesCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.notesCallbacks.delete(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  // ── Insights handlers (v638) ──
  private async handleInsightsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsListFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const filter = {
      category: url.searchParams.get('category') ?? undefined,
      status: url.searchParams.get('status') ?? undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
    };
    const list = await this.insightsListFn(filter);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ insights: list }));
  }

  private async handleInsightsStats(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsStatsFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const stats = await this.insightsStatsFn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ stats }));
  }

  private async handleInsightsSweep(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsSweepFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const result = await this.insightsSweepFn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleInsightsDismiss(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsDismissFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    await this.insightsDismissFn(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  }

  // v695 — Bulk-Dismiss: alle pending/snoozed Insights einer Kategorie auf einen Schlag erledigen.
  private async handleInsightsDismissCategory(req: http.IncomingMessage, res: http.ServerResponse, _url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsDismissCategoryFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let category = '';
    try { category = String(JSON.parse(body).category ?? ''); } catch { /* invalid */ }
    if (!category) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'category required' })); return; }
    const dismissed = await this.insightsDismissCategoryFn(category);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, dismissed }));
  }

  private async handleInsightsSnooze(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsSnoozeFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let hours = 24;
    try { hours = Number(JSON.parse(body).hours ?? 24); } catch { /* default */ }
    await this.insightsSnoozeFn(id, hours);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  }

  private async handleInsightsAct(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsActFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    // v928 — optionaler Body {params: {...}} mit User-Eingaben für inputFields
    let params: Record<string, unknown> | undefined;
    const body = await this.readBody(req);
    if (body) {
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed.params === 'object' && parsed.params !== null) params = parsed.params;
      } catch { /* kein/kaputter Body → wie bisher ohne params */ }
    }
    const result = await this.insightsActFn(id, params);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v928 — Kategorie-Mute („solche Insights nicht mehr")
  private async handleInsightsMuteCategory(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsMuteCategoryFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let category = ''; let muted = true;
    try {
      const parsed = JSON.parse(body);
      category = String(parsed.category ?? '');
      muted = parsed.muted !== false;
    } catch { /* invalid */ }
    if (!category) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'category required' })); return; }
    await this.insightsMuteCategoryFn(category, muted);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, category, muted }));
  }

  private async handleInsightsListMuted(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.insightsListMutedFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const muted = await this.insightsListMutedFn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ muted }));
  }

  // ── v930 — Interessen-Radar-Handler ──────────────────────────────────

  /** Gemeinsamer Wrapper: Auth + Callback-Check + JSON-Antwort. */
  private async handleInterests(req: http.IncomingMessage, res: http.ServerResponse, fn: () => Promise<unknown>): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const result = await fn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v934 — Social-Wrapper (gleiches Muster). */
  private async handleSocial(req: http.IncomingMessage, res: http.ServerResponse, fn: () => Promise<unknown>): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.socialCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const result = await fn();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v948 — generierte Social-Medien (Bilder) für die UI ausliefern. */
  private async handleSocialMedia(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.socialCallbacks?.mediaFile) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const basename = decodeURIComponent(url.pathname.split('/')[4] ?? '');
    // v1026 — ?w=320 liefert ein verkleinertes Thumbnail (Bibliothek-Galerie)
    const w = Number(url.searchParams.get('w'));
    const file = await this.socialCallbacks.mediaFile(basename, Number.isFinite(w) && w > 0 ? w : undefined);
    if (!file) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': file.mimeType, 'Content-Length': String(file.data.byteLength), 'Cache-Control': 'private, max-age=3600' });
    res.end(file.data);
  }

  /** v937 — Social-Wrapper mit JSON-Body; success:false → HTTP 400. */
  private async handleSocialBody(req: http.IncomingMessage, res: http.ServerResponse, fn: (body: Record<string, unknown>) => Promise<Record<string, unknown>>): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.socialCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    let body: Record<string, unknown> = {};
    try { const raw = await this.readBody(req); if (raw) body = JSON.parse(raw); } catch { /* leerer Body ok */ }
    const result = await fn(body);
    const failed = result.success === false || typeof result.error === 'string';
    res.writeHead(failed ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleInterestsCreateTopic(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let data: { name?: string; keywords?: string[] } = {};
    try { data = JSON.parse(body); } catch { /* invalid */ }
    if (!data.name || typeof data.name !== 'string') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'name required' })); return; }
    const topic = await this.interestsCallbacks.createTopic({ name: data.name, keywords: Array.isArray(data.keywords) ? data.keywords.map(String) : undefined });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ topic }));
  }

  private async handleInterestsUpdateTopic(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[4];
    const body = await this.readBody(req);
    let patch: Record<string, unknown> = {};
    try { patch = JSON.parse(body); } catch { /* invalid */ }
    const r = await this.interestsCallbacks.updateTopic(id, {
      status: typeof patch.status === 'string' ? patch.status : undefined,
      notifyThreshold: typeof patch.notifyThreshold === 'string' ? patch.notifyThreshold : undefined,
      keywords: Array.isArray(patch.keywords) ? patch.keywords.map(String) : undefined,
    });
    res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r));
  }

  private async handleInterestsAddSource(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const topicId = url.pathname.split('/')[4];
    const body = await this.readBody(req);
    let data: { kind?: string; url?: string; query?: string; channel?: string } = {};
    try { data = JSON.parse(body); } catch { /* invalid */ }
    // v1053 — youtube: neueste Kanal-Videos als Themen-Quelle
    if (data.kind !== 'rss' && data.kind !== 'web_search' && data.kind !== 'youtube') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'kind must be rss|web_search|youtube' })); return; }
    const r = await this.interestsCallbacks.addSource(topicId, { kind: data.kind, url: data.url, query: data.query, channel: data.channel });
    res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r));
  }

  private async handleInterestsRemoveSource(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const removed = await this.interestsCallbacks.removeSource(parts[4], parts[6]);
    res.writeHead(removed ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: removed }));
  }

  private async handleInterestsListItems(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const topicId = url.pathname.split('/')[4];
    const limit = Number(url.searchParams.get('limit') ?? 30);
    const items = await this.interestsCallbacks.listItems(topicId, Number.isFinite(limit) ? limit : 30);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items }));
  }

  private async handleInterestsCollect(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let topicId: string | undefined;
    try { const p = JSON.parse(body); if (typeof p.topicId === 'string') topicId = p.topicId; } catch { /* alle */ }
    const newItems = await this.interestsCallbacks.collectNow(topicId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, newItems }));
  }

  private async handleNotificationSettingsUpdate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.interestsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let patch: Record<string, unknown> = {};
    try { patch = JSON.parse(body); } catch { /* invalid */ }
    const settings = await this.interestsCallbacks.setNotificationSettings(patch);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(settings));
  }

  // ── Goals handlers (v639) ──
  private async handleGoalsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.goalsListFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const list = await this.goalsListFn({
      status: url.searchParams.get('status') ?? undefined,
      category: url.searchParams.get('category') ?? undefined,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ goals: list }));
  }
  private async handleGoalsGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.goalsGetFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    const detail = await this.goalsGetFn(id);
    if (!detail) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(detail));
  }
  private async handleGoalsAdd(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.goalsAddFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!data.title) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'title required' })); return; }
    const goal = await this.goalsAddFn(data);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ goal }));
  }
  private async handleGoalsUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.goalsUpdateFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    const goal = await this.goalsUpdateFn(id, data);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ goal }));
  }
  private async handleGoalsCheck(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.goalsCheckFn) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let data: { status?: string; notes?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    await this.goalsCheckFn(id, data.status ?? 'on-track', data.notes);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
  }

  // ── Projects API handlers ──
  private async handleProjectsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const status = url.searchParams.get('status') ?? undefined;
    const list = await this.projectsCallbacks.list({ status });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ projects: list }));
  }

  private async handleProjectsGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const detail = await this.projectsCallbacks.get(id);
    if (!detail) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(detail));
  }

  private async handleProjectsCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const body = await this.readBody(req);
    let input: Record<string, unknown>;
    try { input = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!input.name) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'name required' })); return; }
    const project = await this.projectsCallbacks.create(input);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ project }));
  }

  // v764 — Project-Wizard Endpoints
  private async handleProjectWizardSuggestStack(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectWizardCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Wizard nicht konfiguriert' })); return; }
    const body = await this.readBody(req);
    let description = '';
    try { description = String((JSON.parse(body) as Record<string, unknown>).description ?? ''); } catch { /* */ }
    if (!description.trim()) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'description required' })); return; }
    try {
      const result = await this.projectWizardCallbacks.suggestStack(description);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleProjectWizardGeneratePlan(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectWizardCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Wizard nicht konfiguriert' })); return; }
    const body = await this.readBody(req);
    let description = ''; let stack: ProjectWizardSuggestStackResult | null = null;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      description = String(parsed.description ?? '');
      stack = (parsed.stack ?? null) as ProjectWizardSuggestStackResult | null;
    } catch { /* */ }
    if (!description.trim() || !stack) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'description + stack required' })); return; }
    try {
      const result = await this.projectWizardCallbacks.generatePlan(description, stack);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleProjectWizardValidate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectWizardCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Wizard nicht konfiguriert' })); return; }
    const body = await this.readBody(req);
    let description = ''; let stack: ProjectWizardSuggestStackResult | null = null; let items: ProjectWizardPlanItem[] = [];
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      description = String(parsed.description ?? '');
      stack = (parsed.stack ?? null) as ProjectWizardSuggestStackResult | null;
      items = Array.isArray(parsed.items) ? parsed.items as ProjectWizardPlanItem[] : [];
    } catch { /* */ }
    if (!description.trim() || !stack || items.length === 0) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'description + stack + items required' })); return; }
    try {
      const result = await this.projectWizardCallbacks.validate(description, stack, items);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleProjectWizardCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectWizardCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Wizard nicht konfiguriert' })); return; }
    const body = await this.readBody(req);
    let input: ProjectWizardCreateInput | null = null;
    try { input = JSON.parse(body) as ProjectWizardCreateInput; } catch { /* */ }
    if (!input || !input.name || !input.description || !input.stack || !Array.isArray(input.items)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'name + description + stack + items required' }));
      return;
    }
    try {
      const result = await this.projectWizardCallbacks.create(input);
      res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleProjectsUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let patch: Record<string, unknown>;
    try { patch = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    const project = await this.projectsCallbacks.update(id, patch);
    if (!project) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ project }));
  }

  private async handleProjectsArchive(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.projectsCallbacks.archive(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleProjectsAddOpenItem(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let input: Record<string, unknown>;
    try { input = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!input.title) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'title required' })); return; }
    const item = await this.projectsCallbacks.addOpenItem(projectId, input);
    if (!item) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ item }));
  }

  /** v815 P1 — manuelle Decision-Erstellung. POST /api/projects/:id/decisions */
  private async handleProjectsAddDecision(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.addDecision) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let input: { title?: string; choice?: string; rationale?: string };
    try { input = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!input.title || !input.choice) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'title + choice required' })); return; }
    const decision = await this.projectsCallbacks.addDecision(projectId, { title: input.title, choice: input.choice, rationale: input.rationale });
    if (!decision) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ decision }));
  }

  private async handleProjectsUpdateOpenItem(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const itemId = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let patch: { status?: string; title?: string; description?: string | null; depends_on?: string[] | null };
    try { patch = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
    if (!patch.status && patch.title == null && patch.description === undefined && patch.depends_on === undefined) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'status, title, description oder depends_on required' }));
      return;
    }
    const ok = await this.projectsCallbacks.updateOpenItem(itemId, patch);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleProjectsHealthLog(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const limit = Number(url.searchParams.get('limit') ?? '100');
    const entries = await this.projectsCallbacks.listHealthLog(projectId, limit);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ entries }));
  }

  /** v872 — GET /api/projects/:id/repo-status — frischer Git-Zustand für die Repo-Status-Karte. */
  private async handleProjectsRepoStatus(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.repoStatus) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.repoStatus(projectId);
    res.writeHead('error' in result ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v872 — GET /api/projects/:id/pipeline-status — CI-Status des aktuellen Branches. */
  private async handleProjectsPipelineStatus(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.pipelineStatus) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.pipelineStatus(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v875 — GET /api/projects/:id/budget — Wochen-Soft-Budget + CLI-Kosten 7d. */
  private async handleProjectsBudget(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.budgetStatus) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.budgetStatus(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v874 — GET /api/projects/:id/merge-requests — offene MRs/PRs je Forge-Provider. */
  private async handleProjectsMergeRequests(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listMergeRequests) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.listMergeRequests(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v873 — GET /api/projects/:id/docs — Markdown-Dateien des Projekt-CWDs. */
  private async handleProjectsListDocs(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listDocs) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.listDocs(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v873 — GET /api/projects/:id/docs/content?path=… — Markdown-Inhalt (traversal-sicher im Callback). */
  private async handleProjectsReadDoc(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.readDoc) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 3];
    const relPath = url.searchParams.get('path') ?? '';
    const result = await this.projectsCallbacks.readDoc(projectId, relPath);
    res.writeHead('error' in result ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v873 — GET /api/projects/:id/deps-status — strukturierte Outdated-Dependency-Liste. */
  private async handleProjectsDepsStatus(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.depsStatus) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.depsStatus(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v879 — POST /api/projects/:id/review {scope?, review_agent?, cross_check_agents?} — async Codebase-Review. */
  private async handleProjectsReview(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.reviewCodebase) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { scope?: string; review_agent?: string; cross_check_agents?: string[] };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.reviewCodebase(projectId, {
      scope: data.scope, reviewAgent: data.review_agent, crossCheckAgents: data.cross_check_agents,
    });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v879 — GET /api/projects/review/:taskId/result */
  private async handleProjectsReviewResult(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.reviewResult) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const taskId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.reviewResult(taskId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result ?? { status: 'unknown' }));
  }

  /** v879 — GET /api/projects/code-agents — Namen der konfigurierten CLI-Agents. */
  private async handleProjectsCodeAgents(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listCodeAgents) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const result = await this.projectsCallbacks.listCodeAgents();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v889b — GET /api/projects/agent-busy — laufende CLI-Agents (Busy-Badge). */
  private async handleProjectsAgentBusy(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.agentBusy) {
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ busy: [] })); return;
    }
    const result = await this.projectsCallbacks.agentBusy();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v880 — POST /api/projects/:id/suggest-features {focus?, agents?} — async Feature-Discovery. */
  private async handleProjectsSuggestFeatures(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.suggestFeatures) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { focus?: string; agents?: string[] };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.suggestFeatures(projectId, { focus: data.focus, agents: data.agents });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v880 — GET /api/projects/suggest/:taskId/result */
  private async handleProjectsSuggestResult(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.suggestResult) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const taskId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.suggestResult(taskId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result ?? { status: 'unknown' }));
  }

  /** v880 — POST /api/projects/:id/feature-decision {title, description?, decision, agent?} */
  private async handleProjectsFeatureDecision(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.featureDecision) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { title?: string; description?: string; decision?: 'accept' | 'reject'; agent?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.title || (data.decision !== 'accept' && data.decision !== 'reject')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'title und decision (accept|reject) erforderlich' }));
      return;
    }
    const result = await this.projectsCallbacks.featureDecision(projectId, {
      title: data.title, description: data.description, decision: data.decision, agent: data.agent,
    });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v897 — POST /api/projects/:id/plan-features-combined {features:[{title,description}], name?, agent?} */
  private async handleProjectsPlanFeaturesCombined(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.planFeaturesCombined) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { features?: Array<{ title?: string; description?: string }>; name?: string; agent?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    const features = Array.isArray(data.features)
      ? data.features.filter(f => f && typeof f.title === 'string' && f.title.trim().length > 0).map(f => ({ title: f.title!.trim(), description: f.description }))
      : [];
    if (features.length < 2) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'mindestens 2 Facetten (features[]) erforderlich' }));
      return;
    }
    const result = await this.projectsCallbacks.planFeaturesCombined(projectId, {
      features, name: data.name, agent: data.agent,
    });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v898 — POST /api/projects/:id/consolidate-milestones {milestones:[string], name?, agent?, withPlan?} */
  private async handleProjectsConsolidateMilestones(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.consolidateMilestones) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { milestones?: unknown; name?: string; agent?: string; withPlan?: boolean };
    try { data = JSON.parse(body); } catch { data = {}; }
    const milestones = Array.isArray(data.milestones)
      ? data.milestones.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map(m => m.trim())
      : [];
    if (milestones.length < 1) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'mindestens 1 Milestone erforderlich' }));
      return;
    }
    const result = await this.projectsCallbacks.consolidateMilestones(projectId, {
      milestones, name: data.name, agent: data.agent, withPlan: data.withPlan,
    });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v873 — POST /api/projects/:id/update-deps {packages?} — async Dependency-Update-Lauf. */
  private async handleProjectsUpdateDeps(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.updateDependencies) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { packages?: string[] };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.updateDependencies(projectId, data.packages);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v641 — Bulk-Work + Audit handlers
  private async handleProjectsWorkOnItems(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.workOnOpenItems) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { item_ids?: string[]; max_items?: number };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.workOnOpenItems(projectId, data.item_ids ?? [], data.max_items ?? 10);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v870 — POST /api/projects/:id/deep-verify {item_ids?, max_items?} */
  private async handleProjectsDeepVerify(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.deepVerifyItems) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { item_ids?: string[]; max_items?: number };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.deepVerifyItems(projectId, data.item_ids, data.max_items ?? 15);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  /** v870 — GET /api/projects/deep-verify/:taskId/result */
  private async handleProjectsDeepVerifyResult(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.deepVerifyResult) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const taskId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.deepVerifyResult(taskId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result ?? { status: 'unknown' }));
  }

  private async handleProjectsAuditItems(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.auditOpenItems) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.auditOpenItems(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v643 — Commits handlers
  private async handleProjectsCommits(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listProjectCommits) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const limit = Number(url.searchParams.get('limit') ?? '100');
    const commits = await this.projectsCallbacks.listProjectCommits(projectId, limit);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ commits }));
  }

  private async handleProjectsSessionCommits(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listSessionCommits) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const sessionId = parts[parts.length - 2];
    const commits = await this.projectsCallbacks.listSessionCommits(sessionId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ commits }));
  }

  // v658 — Work-Stats: Aggregation der Arbeitszeit pro Projekt (byType + byAgent)
  private async handleProjectsWorkStats(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.workStats) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const stats = await this.projectsCallbacks.workStats(projectId);
    res.writeHead(stats ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats ?? { error: 'not-found' }));
  }

  // v851 — Feature-Library API
  private async handleProjectFeaturesList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listProjectFeatures) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const status = url.searchParams.get('status') ?? undefined;
    const features = await this.projectsCallbacks.listProjectFeatures(projectId, status ? { status } : undefined);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ features }));
  }
  private async handleFeaturesSearch(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.searchFeatures) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const query = url.searchParams.get('q') ?? '';
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    const features = await this.projectsCallbacks.searchFeatures(query, limit);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ features }));
  }
  private async handleFeatureVisibility(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.setFeatureVisibility) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const featureId = parts[parts.length - 2];
    const body = await this.readBody(req).then(b => { try { return JSON.parse(b); } catch { return {}; } });
    const visibility = String((body as Record<string, unknown>)?.visibility ?? '');
    if (!['private', 'role-shared', 'global'].includes(visibility)) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'invalid visibility' })); return;
    }
    const ok = await this.projectsCallbacks.setFeatureVisibility(featureId, visibility);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }
  private async handleFeatureConfirm(req: http.IncomingMessage, res: http.ServerResponse, url: URL, action: 'confirm' | 'reject'): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.confirmFeature) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const featureId = parts[parts.length - 2];
    const ok = await this.projectsCallbacks.confirmFeature(featureId, action);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }
  private async handleFeatureRetire(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.retireFeature) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const featureId = parts[parts.length - 1];
    const body = await this.readBody(req).then(b => { try { return JSON.parse(b); } catch { return {}; } }).catch(() => ({}));
    const reason = typeof (body as Record<string, unknown>)?.reason === 'string'
      ? String((body as Record<string, unknown>).reason)
      : undefined;
    const ok = await this.projectsCallbacks.retireFeature(featureId, reason);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }

  // v847 — Chat-Actions Liste pro Projekt (Tracking der Chat-getriggerten Skill-Arbeit)
  private async handleProjectsChatActions(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listChatActions) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    const actions = await this.projectsCallbacks.listChatActions(projectId, limit);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ actions }));
  }

  // v847 — Chat-Action-Detail
  private async handleChatActionDetail(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.getChatAction) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const actionId = parts[parts.length - 1];
    const action = await this.projectsCallbacks.getChatAction(actionId);
    res.writeHead(action ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(action ?? { error: 'not-found' }));
  }

  // v658 — Chat-History für die Projekt-Conversation
  private async handleProjectsChatHistory(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.chatHistory) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const limitParam = url.searchParams.get('limit');
    const limit = Math.min(200, Math.max(1, Number(limitParam) || 50));
    const history = await this.projectsCallbacks.chatHistory(projectId, limit);
    res.writeHead(history ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(history ?? { error: 'not-found' }));
  }

  // v659 — Letzte Deploys aus deploy_*-Memories parsen + auto-detected Runtime
  private async handleProjectsLastDeploys(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.lastDeploys) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const result = await this.projectsCallbacks.lastDeploys(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v659 — Deploy-Trigger mit Form-Params
  private async handleProjectsDeploy(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.triggerDeploy) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Deploy nicht konfiguriert' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.triggerDeploy(projectId, data);
    res.writeHead(result.success ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v663a — Roadmap-Handler
  private async handleProjectsRoadmap(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listRoadmap) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const milestones = await this.projectsCallbacks.listRoadmap(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ milestones }));
  }

  private async handleProjectsUpdateOpenItemRoadmap(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.updateOpenItemRoadmap) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const itemId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { milestone?: string | null; order?: number | null; estimatedHours?: number | null };
    try { data = JSON.parse(body); } catch { data = {}; }
    const ok = await this.projectsCallbacks.updateOpenItemRoadmap(itemId, data);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleProjectsImplementMilestone(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.implementMilestone) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { milestone?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.milestone?.trim()) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'milestone required' })); return; }
    const result = await this.projectsCallbacks.implementMilestone(projectId, data.milestone.trim());
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v663b — Automations Handlers
  private async handleAutomationTemplates(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listAutomationTemplates) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const templates = await this.projectsCallbacks.listAutomationTemplates();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ templates }));
  }

  private async handleAutomationsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listAutomations) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const automations = await this.projectsCallbacks.listAutomations(projectId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ automations }));
  }

  private async handleAutomationsAdd(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.addAutomation) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { data = {}; }
    const automation = await this.projectsCallbacks.addAutomation(projectId, data);
    res.writeHead(automation ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(automation ? { automation } : { error: 'add failed' }));
  }

  private async handleAutomationsUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.updateAutomation) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const body = await this.readBody(req);
    let data: Record<string, unknown>;
    try { data = JSON.parse(body); } catch { data = {}; }
    const ok = await this.projectsCallbacks.updateAutomation(id, data);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleAutomationsDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.deleteAutomation) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const id = url.pathname.split('/').pop()!;
    const ok = await this.projectsCallbacks.deleteAutomation(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: ok }));
  }

  private async handleAutomationsRun(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.runAutomationNow) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const id = parts[parts.length - 2];
    const result = await this.projectsCallbacks.runAutomationNow(id);
    res.writeHead(result.ok ? 200 : 500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v665b — Cluster-Shares + Project-Move
  private async handleClusterShares(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.listClusterShares) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const shares = await this.projectsCallbacks.listClusterShares();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ shares }));
  }

  private async handleProjectMovePreflight(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.moveProjectPreflight) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 3]; // /api/projects/:id/move/preflight
    const body = await this.readBody(req);
    let data: { storageType?: string; shareId?: string; nodeId?: string };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.storageType) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'storageType required' })); return; }
    const result = await this.projectsCallbacks.moveProjectPreflight(projectId, data as { storageType: string; shareId?: string; nodeId?: string });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleProjectMove(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.moveProject) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { storageType?: string; shareId?: string; nodeId?: string; excludes?: string[]; keepSource?: boolean };
    try { data = JSON.parse(body); } catch { data = {}; }
    if (!data.storageType) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'storageType required' })); return; }
    const result = await this.projectsCallbacks.moveProject(
      projectId,
      { storageType: data.storageType, shareId: data.shareId, nodeId: data.nodeId },
      { excludes: data.excludes, keepSource: data.keepSource },
    );
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // v642 — Bulk-Close handler
  private async handleProjectsBulkCloseItems(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.bulkCloseItems) {
      res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[parts.length - 2];
    const body = await this.readBody(req);
    let data: { item_ids?: string[] };
    try { data = JSON.parse(body); } catch { data = {}; }
    const result = await this.projectsCallbacks.bulkCloseItems(projectId, data.item_ids ?? []);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // ── CMDB/ITSM/Docs generic handlers ──

  /**
   * Sicherheitsbefund 22.10. (fail-open) — für Owner-Routen (Tresor, Wartung, Einwand): Benutzer-ID aus dem Benutzer-Token, oder ''
   * NUR wenn ausdrücklich der globale API-Token im Authorization-Header steht. Sonst null → 403.
   */
  private async ownerAnfrage(req: http.IncomingMessage): Promise<string | null> {
    const token = req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].slice(7) : null;
    // v1598 — Realfall 22.10.: Die Web-Anmeldung lieferte nie eine Benutzer-ID (getUserByToken gibt userId, nicht id) → der Owner sah
    // „Nur für den Owner“. Jetzt zählt der Master aus den Plattform-Verknüpfungen; eine Sitzung ohne eindeutigen Master bekommt nichts.
    if (this.authCb && token) {
      const user = await this.authCb.getUserByToken(token).catch(() => null);
      if (user) return user.masterUserId ?? null;
    }
    if (this.apiToken && token && token.length === this.apiToken.length && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.apiToken))) return '';
    return null;
  }

  private async resolveUserId(req: http.IncomingMessage): Promise<string> {
    const token = req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].slice(7) : null;
    if (this.authCb && token) {
      const user = await this.authCb.getUserByToken(token);
      // v1600 — vorher immer '' (getUserByToken liefert userId, nicht id) → CMDB/ITSM/Doku fielen für JEDE Web-Anmeldung auf den Owner zurück.
      // Jetzt der eigene Master; ohne eindeutigen Master die eigene Kennung (sieht nur eigene, also keine fremden Daten). '' nur beim API-Token.
      if (user) return user.masterUserId ?? user.userId;
    }
    return '';
  }

  private handleCmdbRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: CmdbCallbacks, userId: string) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.cmdbCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'CMDB not configured' })); return; }
      const userId = await this.resolveUserId(req);
      const result = await fn(this.cmdbCallbacks, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => this.safeError(res, err));
  }

  private handleCmdbBodyRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: CmdbCallbacks, userId: string, body: Record<string, unknown>) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.cmdbCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'CMDB not configured' })); return; }
      const userId = await this.resolveUserId(req);
      let body: Record<string, unknown>;
      try { body = JSON.parse(await this.readBody(req)); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
      const result = await fn(this.cmdbCallbacks, userId, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => this.safeError(res, err));
  }

  private handleItsmRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: ItsmCallbacks, userId: string) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.itsmCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'ITSM not configured' })); return; }
      const userId = await this.resolveUserId(req);
      const result = await fn(this.itsmCallbacks, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => this.safeError(res, err));
  }

  private handleItsmBodyRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: ItsmCallbacks, userId: string, body: Record<string, unknown>) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.itsmCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'ITSM not configured' })); return; }
      const userId = await this.resolveUserId(req);
      let body: Record<string, unknown>;
      try { body = JSON.parse(await this.readBody(req)); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
      const result = await fn(this.itsmCallbacks, userId, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => {
      // Einwand/I3 — fachliche Ablehnung (z. B. Freigabe trotz offenem Einwand) mit Grund statt „Internal server error“
      if (err instanceof Error && (err as { status?: number }).status === 400 && !res.headersSent) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: err.message })); return; }
      this.safeError(res, err);
    });
  }

  private handleDocsRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: DocsCallbacks, userId: string) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.docsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Docs not configured' })); return; }
      const userId = await this.resolveUserId(req);
      const result = await fn(this.docsCallbacks, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => this.safeError(res, err));
  }

  private handleDocsBodyRoute(req: http.IncomingMessage, res: http.ServerResponse, fn: (cbs: DocsCallbacks, userId: string, body: Record<string, unknown>) => Promise<any>): void {
    (async () => {
      if (!(await this.checkAuth(req, res))) return;
      if (!this.docsCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Docs not configured' })); return; }
      const userId = await this.resolveUserId(req);
      let body: Record<string, unknown>;
      try { body = JSON.parse(await this.readBody(req)); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
      const result = await fn(this.docsCallbacks, userId, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    })().catch(err => this.safeError(res, err));
  }

  private readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => resolve(body));
      req.on('error', reject);
    });
  }

  private safeError(res: http.ServerResponse, err: unknown): void {
    try {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
      }
      res.end(JSON.stringify({ error: 'Internal server error' }));
    } catch { /* response already closed */ }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // v698 — Sandbox-Preview-Proxy (HTTP + WebSocket)
  // ─────────────────────────────────────────────────────────────────────────

  /** Cookie-Name für preview-token. Path-scoped damit nicht in andere Pfade leakt. */
  private readonly PREVIEW_COOKIE = '__alfred_preview_token';

  /** Liest preview-token aus Cookie ODER aus ?_alfred_auth=... (initial-load). */
  /**
   * v757 — Filtert alfred-eigene Cookies aus dem Cookie-Header bevor er upstream
   * weitergereicht wird. Die App im Sandbox-Container soll nur SEINE eigenen
   * Cookies sehen (z.B. Session-Cookies für Channels/Chat-Features), nicht
   * Alfred-Auth. Vorher: `delete headers['cookie']` hat ALLES gelöscht und damit
   * Apps zerschossen, die auf eigene Session-Cookies angewiesen sind.
   */
  private filterUpstreamCookies(cookieHeader: string | string[] | undefined): string | undefined {
    if (!cookieHeader) return undefined;
    const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : cookieHeader;
    const kept = raw.split(';')
      .map(s => s.trim())
      .filter(c => {
        const name = c.split('=')[0].trim();
        return name && !name.startsWith('__alfred_') && name !== this.PREVIEW_COOKIE;
      });
    return kept.length > 0 ? kept.join('; ') : undefined;
  }

  private extractPreviewToken(req: http.IncomingMessage, url: URL): { token: string | null; viaQuery: boolean } {
    const queryToken = url.searchParams.get('_alfred_auth');
    if (queryToken) return { token: queryToken, viaQuery: true };
    const cookieHeader = req.headers['cookie'] ?? '';
    for (const c of cookieHeader.split(';')) {
      const [name, ...rest] = c.trim().split('=');
      if (name === this.PREVIEW_COOKIE) return { token: rest.join('='), viaQuery: false };
    }
    return { token: null, viaQuery: false };
  }

  /**
   * Beim ersten Hit mit `?_alfred_auth=TOKEN`: setzt path-scoped Cookie und
   * 302-redirected auf dieselbe URL ohne Query — danach trägt der Browser
   * den Cookie automatisch zu allen sub-resources (inkl. WebSocket-HMR).
   */
  private writePreviewCookieAndRedirect(
    res: http.ServerResponse,
    sandboxId: string,
    token: string,
    pathInsideSandbox: string,
    url: URL,
  ): void {
    const target = new URL(url.toString());
    target.searchParams.delete('_alfred_auth');
    // v715 — Cookie path=/ (statt /preview/<sid>/) damit der Browser ihn auch bei
    // Sub-Resource-Requests wie /_next/static/* mitschickt (Next.js erzeugt absolute
    // Pfade die nicht den /preview/-Prefix tragen → würden ohne Cookie 401-en).
    // Sicher weil ownership-check pro sandboxId+token im Proxy-Resolver erfolgt.
    const cookieParts = [
      `${this.PREVIEW_COOKIE}=${encodeURIComponent(token)}`,
      `Path=/`,
      `HttpOnly`,
      `SameSite=Strict`,
    ];
    // Secure-Flag wenn TLS aktiv (https-Server hat setSecureContext)
    if (this.server && typeof (this.server as { setSecureContext?: unknown }).setSecureContext === 'function') cookieParts.push('Secure');
    void pathInsideSandbox;
    res.writeHead(302, {
      'Set-Cookie': cookieParts.join('; '),
      'Location': target.pathname + target.search,
      'Cache-Control': 'no-store',
    });
    res.end();
  }

  private writePreviewError(res: http.ServerResponse, status: number, title: string, message: string): void {
    // v716 — defensive guard: never crash if headers already sent
    if (res.headersSent || res.writableEnded) {
      try { res.destroy(); } catch { /* */ }
      return;
    }
    try {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!DOCTYPE html><html><head><title>${title}</title><meta charset="utf-8"></head>
<body style="font-family:system-ui;padding:2rem;background:#111;color:#ddd">
<h1 style="margin-top:0">${title}</h1>
<p>${message.replace(/</g, '&lt;')}</p>
<p style="opacity:0.6;font-size:0.9em">Alfred Sandbox-Preview</p>
</body></html>`);
    } catch { try { res.destroy(); } catch { /* */ } }
  }

  private async handleSandboxProxyHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    sandboxId: string,
    upstreamPath: string,
  ): Promise<void> {
    // v713 — Alfred setzt X-Frame-Options: DENY als Default am Anfang von handleRequest
    // für ALLE Responses (Sicherheit). Für /preview/-Routes wollen wir iframe-Embed erlauben
    // — daher Default-Header EXPLIZIT entfernen bevor wir die Response schreiben.
    res.removeHeader('X-Frame-Options');
    if (!this.sandboxProxyResolve) {
      return this.writePreviewError(res, 503, 'Sandbox-Proxy nicht aktiv', 'Das Sandbox-Feature ist auf diesem Alfred-Node nicht aktiv.');
    }
    const { token, viaQuery } = this.extractPreviewToken(req, url);
    if (!token) {
      return this.writePreviewError(res, 401, 'Nicht angemeldet', 'Bitte öffne die Preview aus dem Alfred-WebUI heraus.');
    }

    const r = await this.sandboxProxyResolve(sandboxId, token);
    if (!r.ok) {
      return this.writePreviewError(res, r.status, `Preview nicht verfügbar (${r.status})`, r.message);
    }

    // Wenn token via Query kam: Cookie setzen + redirect auf clean-URL
    if (viaQuery) {
      this.writePreviewCookieAndRedirect(res, sandboxId, token, upstreamPath, url);
      return;
    }

    // Proxy-Request an Upstream
    const upstreamUrl = new URL(upstreamPath + (url.search ? url.search.replace(/[?&]_alfred_auth=[^&]*/g, '') : ''), `http://127.0.0.1:${r.hostPort}`);
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) { if (v != null) headers[k] = v; }
    // v757 — Cookie filtern: nur alfred-eigene strippen, App-Cookies durchreichen
    // (Channels/Chat im iframe brauchen ihre eigenen Session-Cookies)
    const filteredCookies = this.filterUpstreamCookies(headers['cookie']);
    delete headers['cookie'];
    if (filteredCookies) headers['cookie'] = filteredCookies;
    delete headers['authorization'];
    headers['host'] = `127.0.0.1:${r.hostPort}`;
    headers['x-forwarded-host'] = String(req.headers['host'] ?? '');
    headers['x-forwarded-proto'] = this.server instanceof https.Server ? 'https' : 'http';
    headers['x-forwarded-prefix'] = `/preview/${sandboxId}`;
    // v724 — Accept-Encoding auf identity zwingen damit wir bei HTML-Responses den Body
    // ungekomprimiert buffern und <base href> + history-API-Patch injizieren können.
    // Upstream ist 127.0.0.1, compression bringt hier eh nichts.
    headers['accept-encoding'] = 'identity';

    const upstreamReq = http.request({
      host: '127.0.0.1',
      port: r.hostPort,
      method: req.method,
      path: upstreamUrl.pathname + upstreamUrl.search,
      headers,
      timeout: 60_000,
    }, upstreamRes => {
      // Status + Headers durchreichen
      const respHeaders: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(upstreamRes.headers)) {
        if (v == null) continue;
        const lk = k.toLowerCase();
        // Hop-by-hop-Headers verwerfen
        if (lk === 'connection' || lk === 'keep-alive' || lk === 'transfer-encoding' || lk === 'upgrade') continue;
        // v712 — iframe-Blocker entfernen: x-frame-options DENY + CSP frame-ancestors blockieren
        // sonst das Live-Preview. Da das iframe nur über unseren auth-gated Proxy lädt,
        // ist same-origin-Embed sicher.
        if (lk === 'x-frame-options') continue;
        if (lk === 'content-security-policy' || lk === 'content-security-policy-report-only') {
          // Strip frame-ancestors-Directive (kann iframe-Embedding blocken)
          const csp = Array.isArray(v) ? v.join('; ') : String(v);
          const cleaned = csp
            .split(';')
            .map(s => s.trim())
            .filter(s => !s.toLowerCase().startsWith('frame-ancestors'))
            .join('; ');
          if (cleaned) respHeaders[k] = cleaned;
          continue;
        }
        respHeaders[k] = v as string | string[];
      }

      // v757 — Set-Cookie Path-Rewriting: Upstream setzt z.B. `Path=/api`, aber
      // Requests vom iframe kommen unter `/preview/<sb>/api/...` → ohne Rewrite
      // verschickt der Browser App-Session-Cookies nie an die richtigen Routen.
      const setCookies = respHeaders['set-cookie'];
      if (setCookies) {
        const safeIdForCookie = sandboxId.replace(/[^a-zA-Z0-9-]/g, '');
        const cookiePrefix = `/preview/${safeIdForCookie}`;
        const rewriteCookie = (cookieStr: string) => {
          return cookieStr.split(';').map(part => {
            const trimmed = part.trim();
            const eq = trimmed.indexOf('=');
            const attrName = (eq === -1 ? trimmed : trimmed.slice(0, eq)).toLowerCase();
            if (attrName !== 'path') return part;
            const pathVal = trimmed.slice(eq + 1).trim();
            if (!pathVal.startsWith('/')) return ` Path=${cookiePrefix}/`;
            if (pathVal === cookiePrefix || pathVal.startsWith(`${cookiePrefix}/`)) return part;
            return ` Path=${cookiePrefix}${pathVal === '/' ? '/' : pathVal}`;
          }).join(';');
        };
        respHeaders['set-cookie'] = Array.isArray(setCookies)
          ? setCookies.map(rewriteCookie)
          : rewriteCookie(setCookies);
      }

      // v913 — Location-Header (Redirects) auf den /preview/<id>/-Pfad umschreiben.
      // Apps leiten oft um (z.B. / → /setup beim First-Run-Wizard, oder zu /login).
      // Ohne Rewrite folgt der iframe-Browser dem root-relativen Pfad und VERLÄSST
      // /preview/<id>/ → landet auf Alfred selbst (404) → iframe zeigt 🚫. Root-
      // relative Locations und absolute auf den Upstream (127.0.0.1) bekommen den
      // Prefix; externe Absolut-URLs (z.B. echte Auth-URL) bleiben unangetastet.
      const loc = respHeaders['location'];
      if (typeof loc === 'string' && loc.length > 0) {
        const safeIdForLoc = sandboxId.replace(/[^a-zA-Z0-9-]/g, '');
        const locPrefix = `/preview/${safeIdForLoc}`;
        let rewritten: string | null = null;
        if (loc.startsWith('/') && !loc.startsWith('/preview/')) {
          rewritten = `${locPrefix}${loc}`;
        } else if (/^https?:\/\//i.test(loc)) {
          try {
            const u = new URL(loc);
            if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
              rewritten = `${locPrefix}${u.pathname}${u.search}${u.hash}`;
            }
          } catch { /* kein parsebarer URL → unverändert lassen */ }
        }
        if (rewritten) respHeaders['location'] = rewritten;
      }

      // v725 — Link-Header rewriten (Server-Push-Hints für preload):</path>; rel=preload
      // wird vom Browser als preload-fetch mit ABSOLUTE path getriggert → braucht prefix.
      const linkHeader = respHeaders['link'];
      if (linkHeader) {
        const safeId = sandboxId.replace(/[^a-zA-Z0-9-]/g, '');
        const prefix = `/preview/${safeId}`;
        const rewrite = (s: string) => s.replace(/<(\/[^>]*)>/g, (full, path: string) => {
          // path enthält das führende '/'. Skip: zu kurz, protokoll-relativ (//), oder bereits prefixed.
          if (path.length < 2) return full;
          if (path.charAt(1) === '/') return full;
          if (path === prefix || path.startsWith(`${prefix}/`)) return full;
          return `<${prefix}${path}>`;
        });
        respHeaders['link'] = Array.isArray(linkHeader) ? linkHeader.map(rewrite) : rewrite(linkHeader);
      }

      // v724 — Bei HTML-Responses Body buffern, <base href> + history-API-Patch injizieren.
      // So bleibt der iframe-URL nach client-side Next.js-Navigation im /preview/<sid>/-Prefix
      // → Subresources (CSS, JS, API, _next/data) finden ihr Routing wieder.
      // NICHT für Streaming-RSC (text/x-component) oder SSE (text/event-stream).
      const ctRaw = upstreamRes.headers['content-type'];
      const ct = Array.isArray(ctRaw) ? ctRaw[0] : (ctRaw ?? '');
      const isHtmlResponse = /^text\/html\b/i.test(ct);
      if (isHtmlResponse) {
        const chunks: Buffer[] = [];
        upstreamRes.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        upstreamRes.on('end', () => {
          try {
            let body = Buffer.concat(chunks).toString('utf8');
            // v725 — URL-Rewriting in HTML-Attributen: alle absoluten Pfade /foo werden
            // zu /preview/<sb>/foo prefixed. Browser fetcht damit DIREKT unter preview-prefix,
            // braucht keine Referer-Magie. Konservativ: nur quoted attribute values
            // (href="/..", src="/..", srcset="/..", action="/.."). Ignoriert:
            //  - bereits prefixed (/preview/<sb>/...)
            //  - protokoll-relative (//host/...)
            //  - protokoll-absolute (http://, https://, data:, blob:, mailto:, etc.)
            //  - hash-only (#foo)
            //  - relative ohne / (foo/bar)
            body = this.rewriteSandboxHtmlUrls(body, sandboxId);
            const inject = this.buildSandboxHtmlInjection(sandboxId);
            // Versuche nach <head ...> einzufügen (kann Attribute haben).
            // Fallback: nach <html ...>. Letzter Fallback: einfach voranstellen.
            const headMatch = body.match(/<head\b[^>]*>/i);
            if (headMatch && typeof headMatch.index === 'number') {
              const at = headMatch.index + headMatch[0].length;
              body = body.slice(0, at) + inject + body.slice(at);
            } else {
              const htmlMatch = body.match(/<html\b[^>]*>/i);
              if (htmlMatch && typeof htmlMatch.index === 'number') {
                const at = htmlMatch.index + htmlMatch[0].length;
                body = body.slice(0, at) + '<head>' + inject + '</head>' + body.slice(at);
              } else {
                body = inject + body;
              }
            }
            const out = Buffer.from(body, 'utf8');
            // Content-Length anpassen, falls vorher gesetzt war (war es bei identity oft)
            respHeaders['content-length'] = String(out.length);
            // Eigene Content-Encoding-Header entfernen (sicher ist sicher — wir senden identity)
            delete respHeaders['content-encoding'];
            res.writeHead(upstreamRes.statusCode ?? 502, respHeaders);
            res.end(out);
          } catch (err) {
            process.stderr.write(`[sandbox-proxy] html-inject failed sandbox=${sandboxId} err=${(err as Error).message}\n`);
            try {
              if (!res.headersSent) {
                res.writeHead(upstreamRes.statusCode ?? 502, respHeaders);
                res.end(Buffer.concat(chunks));
              }
            } catch { /* swallow */ }
          }
        });
        upstreamRes.on('error', err => {
          if (res.headersSent || res.writableEnded) { try { res.destroy(); } catch { /* */ } return; }
          try { this.writePreviewError(res, 502, 'Dev-Server-Stream abgebrochen', `Upstream-Fehler: ${(err as Error).message}`); } catch { /* */ }
        });
      } else {
        res.writeHead(upstreamRes.statusCode ?? 502, respHeaders);
        upstreamRes.pipe(res);
      }
    });

    upstreamReq.on('error', err => {
      // v716/v719 — Guard gegen ERR_HTTP_HEADERS_SENT: wenn response schon begann zu streamen
      // (z.B. 200 OK + Body) und der Upstream stirbt, würde writeHead crashen.
      const errMsg = (err as Error).message ?? String(err);
      if (res.headersSent || res.writableEnded) {
        try { res.destroy(); } catch { /* */ }
        return;
      }
      // v719 — Diagnose-Log für socket-hang-up + ähnliche Upstream-Fehler. Hilft beim
      // Debuggen ob Browser- oder Container-Seite den connection-close verursacht.
      try {
        // best-effort log via direct stderr (kein logger im scope hier)
        process.stderr.write(`[sandbox-proxy] upstream error sandbox=${sandboxId} path=${upstreamPath} method=${req.method} err=${errMsg}\n`);
      } catch { /* */ }
      try { this.writePreviewError(res, 502, 'Dev-Server nicht erreichbar', `Upstream-Fehler: ${errMsg}`); } catch { /* swallow */ }
    });
    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Timeout to upstream dev-server'));
    });
    // v719 — req.on('close') handler komplett ENTFERNT. War in v716 als "Cleanup" gedacht
    // wenn Browser disconnectet, aber feuerte ZU OFT (auch bei normalem keep-alive-end)
    // → socket-hang-up race. Node GC räumt orphan-streams auch ohne explicit destroy auf.
    // Trade-off: minimaler memory-leak-Risiko vs. korrekte Funktionalität. Wir wählen Funktion.

    req.pipe(upstreamReq);
  }

  /**
   * v724 — HTML-Inject-Snippet für Sandbox-Preview-Responses.
   * v725 — `<base href>` ENTFERNT weil CSP `base-uri 'self'` ihn in manchen Browsern
   * blockierte und er für absolute Pfade ohnehin nichts brachte. Statt dessen werden
   * absolute href/src-Attribute im HTML direkt rewriten (siehe rewriteSandboxHtmlUrls).
   * Behält nur den history-API-Patch der Next.js Client-Router-Navigates prefixt.
   */
  private buildSandboxHtmlInjection(sandboxId: string): string {
    // sandboxId ist UUID/Slug-Form — safe-by-construction für JS-Literal, kein User-Input.
    const safeId = sandboxId.replace(/[^a-zA-Z0-9-]/g, '');
    const prefix = `/preview/${safeId}`;
    return [
      `<script>`,
      `(function(){`,
      `var P=${JSON.stringify(prefix)};`,
      `function fix(u){`,
      `  if(typeof u==='string'&&u.charAt(0)==='/'&&u.indexOf(P+'/')!==0&&u!==P){return P+u;}`,
      `  return u;`,
      `}`,
      `try{`,
      `  var op=history.pushState.bind(history);`,
      `  var or=history.replaceState.bind(history);`,
      `  history.pushState=function(s,t,u){return op(s,t,fix(u));};`,
      `  history.replaceState=function(s,t,u){return or(s,t,fix(u));};`,
      `}catch(e){}`,
      `})();`,
      `</script>`,
    ].join('');
  }

  /**
   * v725 — Rewriting absoluter URL-Pfade in HTML-Attributen auf den preview-prefix.
   *
   * Browser fetcht absolute Pfade (/foo) relativ zur Origin, nicht zur base-href.
   * Vorher: `<link href="/_next/static/foo.css">` → Browser fragt `/foo.css` → 404
   * Nachher: `<link href="/preview/<sb>/_next/static/foo.css">` → 200
   *
   * Konservativ implementiert:
   *  - Nur quoted attribute values (double oder single quotes)
   *  - Nur href, src, srcset, action, formaction, poster, data
   *  - Skip wenn bereits prefixed, protokoll-absolute, protokoll-relativ, data:, blob:, mailto:, javascript:, oder hash-only
   *
   * srcset (Multi-URL with descriptors): jedes URL-Token einzeln verarbeiten.
   */
  private rewriteSandboxHtmlUrls(html: string, sandboxId: string): string {
    const safeId = sandboxId.replace(/[^a-zA-Z0-9-]/g, '');
    const prefix = `/preview/${safeId}`;

    const isAbsolutePath = (val: string): boolean => {
      if (val.length === 0) return false;
      if (val.charAt(0) !== '/') return false;
      if (val.charAt(1) === '/') return false; // protokoll-relativ //host/...
      if (val.indexOf(`${prefix}/`) === 0 || val === prefix) return false; // bereits prefixed
      return true;
    };

    // Standard-Attribute: href, src, action, formaction, poster, data, ping
    const attrRe = /\b(href|src|action|formaction|poster|data|ping)\s*=\s*(["'])([^"']*)\2/gi;
    html = html.replace(attrRe, (full, attr: string, quote: string, val: string) => {
      if (!isAbsolutePath(val)) return full;
      return `${attr}=${quote}${prefix}${val}${quote}`;
    });

    // srcset ist Multi-Value: "url1 1x, url2 2x" — jedes URL-Token einzeln behandeln
    const srcsetRe = /\bsrcset\s*=\s*(["'])([^"']*)\1/gi;
    html = html.replace(srcsetRe, (full, quote: string, val: string) => {
      const rewritten = val.split(',').map(entry => {
        const trimmed = entry.trim();
        if (!trimmed) return entry;
        // entry = "URL DESCRIPTOR" (DESCRIPTOR optional)
        const spaceIdx = trimmed.search(/\s/);
        const urlPart = spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed;
        const descriptorPart = spaceIdx >= 0 ? trimmed.slice(spaceIdx) : '';
        if (!isAbsolutePath(urlPart)) return entry;
        return `${prefix}${urlPart}${descriptorPart}`;
      }).join(', ');
      return `srcset=${quote}${rewritten}${quote}`;
    });

    return html;
  }

  private async handleSandboxProxyUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL,
    sandboxId: string,
    upstreamPath: string,
  ): Promise<void> {
    if (!this.sandboxProxyResolve) { socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n'); socket.destroy(); return; }
    const { token } = this.extractPreviewToken(req, url);
    if (!token) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
    const r = await this.sandboxProxyResolve(sandboxId, token);
    if (!r.ok) { socket.write(`HTTP/1.1 ${r.status} ${r.message}\r\n\r\n`); socket.destroy(); return; }

    const upstream = net.connect({ host: '127.0.0.1', port: r.hostPort }, () => {
      // Original-Request rebuilden für upstream — bereinigt um alfred-cookies
      const headers = { ...req.headers };
      // v757 — Nur alfred-Cookies strippen, App-Session-Cookies durchreichen
      // (WebSocket-Upgrade für Channels/Chat braucht App-Auth via Cookie)
      const filteredCookies = this.filterUpstreamCookies(headers['cookie']);
      delete headers['cookie'];
      if (filteredCookies) headers['cookie'] = filteredCookies;
      delete headers['authorization'];
      headers['host'] = `127.0.0.1:${r.hostPort}`;
      const cleanQuery = (url.search ?? '').replace(/[?&]_alfred_auth=[^&]*/g, '');
      const upstreamUrl = upstreamPath + cleanQuery;
      const lines: string[] = [`${req.method ?? 'GET'} ${upstreamUrl} HTTP/${req.httpVersion}`];
      for (const [k, v] of Object.entries(headers)) {
        if (v == null) continue;
        if (Array.isArray(v)) {
          for (const vv of v) lines.push(`${k}: ${vv}`);
        } else {
          lines.push(`${k}: ${v}`);
        }
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length > 0) upstream.write(head);
      // Duplex-pipe
      socket.pipe(upstream);
      upstream.pipe(socket);
    });

    upstream.on('error', err => {
      try { socket.write(`HTTP/1.1 502 Bad Gateway\r\n\r\nUpstream socket error: ${(err as Error).message}\n`); } catch { /* */ }
      try { socket.destroy(); } catch { /* */ }
    });
    socket.on('error', () => { try { upstream.destroy(); } catch { /* */ } });
    socket.on('close', () => { try { upstream.destroy(); } catch { /* */ } });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // v699 — Sandbox CRUD API
  // ─────────────────────────────────────────────────────────────────────────

  private async handleSandboxStatus(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: false, available: false, reason: 'feature-disabled' }));
      return;
    }
    const s = await this.sandboxCallbacks.status();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(s));
  }

  private async handleSandboxList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const projectId = url.searchParams.get('projectId') ?? undefined;
    const sessionId = url.searchParams.get('sessionId') ?? undefined;
    const sandboxes = await this.sandboxCallbacks.list({ projectId, sessionId });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sandboxes }));
  }

  private async handleSandboxGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    const sb = await this.sandboxCallbacks.getById(sandboxId);
    if (!sb) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sandbox: sb }));
  }

  private async handleSandboxCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    // v714 — extract requesting user-id from token, damit sandbox.user_id = web-user (admin)
    // statt project.userId (kann Legacy-UID sein und blockt späteren Preview-Access mit 403)
    const authHeader = req.headers['authorization'];
    const tokenForUser = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    let requestUserId = '';
    if (tokenForUser && this.authCb) {
      const u = await this.authCb.getUserByToken(tokenForUser);
      if (u) requestUserId = u.userId;
    }
    const body = await this.readBody(req);
    let input: { projectId: string; sessionId?: string | null; mode: string; slug?: string; requestUserId?: string; envStage?: string; dbSeedId?: string | null };
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      // v705 — sessionId ist optional seit v703 (Standalone-Sandboxes via "🚀 Interactive Sandbox")
      if (typeof parsed.projectId !== 'string' || typeof parsed.mode !== 'string') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'projectId, mode required' }));
        return;
      }
      input = {
        projectId: parsed.projectId,
        sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId.length > 0 ? parsed.sessionId : null,
        mode: parsed.mode,
        slug: typeof parsed.slug === 'string' ? parsed.slug : undefined,
        requestUserId, // v714 — wird im callback als sandbox.user_id verwendet
        // v733 — envStage + dbSeedId override
        envStage: typeof parsed.envStage === 'string' && /^[a-z][a-z0-9_-]{0,30}$/.test(parsed.envStage) ? parsed.envStage : undefined,
        dbSeedId: parsed.dbSeedId === null ? null : (typeof parsed.dbSeedId === 'string' && parsed.dbSeedId.length > 0 ? parsed.dbSeedId : undefined),
      };
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }
    try {
      const sb = await this.sandboxCallbacks.create(input);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sandbox: sb }));
    } catch (err) {
      // v745 — Quota-Errors als 429 (Too Many Requests / Quota Exceeded) statt 500
      const msg = (err as Error).message;
      const isQuota = /Max parallele Sandboxes|Disk-Quota/.test(msg);
      const isNotGitRepo = /not a git repo/.test(msg);
      const status = isQuota ? 429 : isNotGitRepo ? 400 : 500;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: msg, code: isQuota ? 'QUOTA_EXCEEDED' : isNotGitRepo ? 'NOT_A_REPO' : 'UNKNOWN' }));
    }
  }

  private async handleSandboxAction(req: http.IncomingMessage, res: http.ServerResponse, url: URL, action: 'pause' | 'resume' | 'discard'): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    try {
      if (action === 'pause') await this.sandboxCallbacks.pause(sandboxId);
      else if (action === 'resume') await this.sandboxCallbacks.resume(sandboxId);
      else if (action === 'discard') await this.sandboxCallbacks.discard(sandboxId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v748 — POST /api/sandbox/:id/force-fail — Stuck-Sandbox (creating > 10min) manuell auf failed setzen. */
  private async handleSandboxForceFail(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.forceFail) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Force-Fail-Action nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let reason: string | undefined;
    try { reason = (JSON.parse(body) as Record<string, unknown>).reason as string | undefined; } catch { /* */ }
    try {
      const r = await this.sandboxCallbacks.forceFail(sandboxId, reason);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v728 — POST /api/sandbox/:id/restart — Container stop + .next/ clear + start. */
  private async handleSandboxRestart(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.restart) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Restart-Action nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    try {
      const r = await this.sandboxCallbacks.restart(sandboxId);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v728 — GET /api/sandbox/:id/logs?tail=N — Container-Logs. */
  private async handleSandboxLogs(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.getLogs) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Logs-Action nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    const tailRaw = url.searchParams.get('tail');
    const tail = tailRaw ? Math.max(1, Math.min(2000, parseInt(tailRaw, 10) || 200)) : 200;
    try {
      const r = await this.sandboxCallbacks.getLogs(sandboxId, tail);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v728 — GET /api/sandbox/:id/stats — Container-Stats (CPU, RAM, Uptime). */
  private async handleSandboxStats(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.getStats) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Stats-Action nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    try {
      const r = await this.sandboxCallbacks.getStats(sandboxId);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v728 — GET /api/projects/:id/environments → Liste aller Stages mit Key-Count. */
  private async handleEnvironmentsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.environmentsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Environments-Feature nicht aktiv' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const stages = await this.environmentsCallbacks.listStages(projectId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stages }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v728 — GET /api/projects/:id/environments/:stage?reveal=1 → vars. */
  private async handleEnvironmentsGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.environmentsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Environments-Feature nicht aktiv' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    const stage = decodeURIComponent(parts[5] ?? '');
    const reveal = url.searchParams.get('reveal') === '1';
    try {
      const vars = await this.environmentsCallbacks.getVars(projectId, stage, reveal);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stage, vars, reveal }));
    } catch (err) {
      // v907 — Daten mit früherem/flüchtigem Schlüssel verschlüsselt → kein harter
      // 500, sondern 422 mit klarer, umsetzbarer Meldung. Reset via „Stage löschen".
      if ((err as Error).message === 'ENV_UNREADABLE') {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          unreadable: true,
          error: `Stage „${stage}" wurde mit einem früheren Verschlüsselungs-Schlüssel gespeichert und ist nicht mehr lesbar ` +
            `(der Schlüssel hat sich bei einem Neustart geändert). Bitte die Stage löschen und die Keys neu setzen. ` +
            `Dauerhaft beheben: security.envEncryptionKey in der Config setzen (stabiler 32-Byte-Key), dann überleben ENVs Neustarts.`,
        }));
        return;
      }
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v728 — PUT /api/projects/:id/environments/:stage → bulk-set (body: {vars, replace?}). */
  private async handleEnvironmentsPut(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.environmentsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Environments-Feature nicht aktiv' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    const stage = decodeURIComponent(parts[5] ?? '');
    const body = await this.readBody(req);
    let payload: { vars?: Record<string, string>; replace?: boolean } = {};
    try { payload = JSON.parse(body) as typeof payload; } catch { /* */ }
    const vars = payload.vars ?? {};
    if (typeof vars !== 'object' || Array.isArray(vars)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'vars muss ein Objekt sein' }));
      return;
    }
    try {
      const r = await this.environmentsCallbacks.setVars(projectId, stage, vars, payload.replace === true);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v732 — GET /api/projects/:id/environments/scan → benötigte ENV-Keys aus Repo scannen. */
  private async handleEnvironmentsScan(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.environmentsCallbacks?.scanRepo) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Scan-Action nicht verfügbar' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.environmentsCallbacks.scanRepo(projectId);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v732 — GET /api/projects/:id/db-seeds → Liste hochgeladener + repo-path Seeds. */
  private async handleDbSeedsList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dbSeedsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DB-Seeds-Feature nicht aktiv' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const seeds = await this.dbSeedsCallbacks.list(projectId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ seeds }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v732 — POST /api/projects/:id/db-seeds → upload (body: {name, dataUrl}). */
  private async handleDbSeedsUpload(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dbSeedsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DB-Seeds-Feature nicht aktiv' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let payload: { name?: string; dataUrl?: string } = {};
    try { payload = JSON.parse(body) as typeof payload; } catch { /* */ }
    const name = (payload.name ?? '').trim();
    const dataUrl = payload.dataUrl ?? '';
    if (!name || !dataUrl || !dataUrl.startsWith('data:')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'name + dataUrl required (dataUrl must start with data:)' }));
      return;
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'invalid dataUrl' }));
      return;
    }
    try {
      const r = await this.dbSeedsCallbacks.upload(projectId, name.slice(0, 200), dataUrl.slice(commaIdx + 1));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v732 — POST /api/projects/:id/db-seeds/repo-path → registriert seed der im Repo liegt. */
  private async handleDbSeedsRegisterRepoPath(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dbSeedsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DB-Seeds-Feature nicht aktiv' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let payload: { name?: string; repoPath?: string } = {};
    try { payload = JSON.parse(body) as typeof payload; } catch { /* */ }
    const name = (payload.name ?? '').trim();
    const repoPath = (payload.repoPath ?? '').trim();
    if (!name || !repoPath) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'name + repoPath required' }));
      return;
    }
    if (repoPath.includes('..') || repoPath.startsWith('/')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'repoPath muss relativ zum project-cwd sein (kein .. und kein /-Prefix)' }));
      return;
    }
    try {
      const r = await this.dbSeedsCallbacks.registerRepoPath(projectId, name.slice(0, 200), repoPath.slice(0, 500));
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v732 — PUT /api/projects/:id/db-seeds/default — Default-Seed setzen (body: {seedId|null}). */
  private async handleDbSeedsSetDefault(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dbSeedsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DB-Seeds-Feature nicht aktiv' }));
      return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let payload: { seedId?: string | null } = {};
    try { payload = JSON.parse(body) as typeof payload; } catch { /* */ }
    const seedId = payload.seedId === null || payload.seedId === '' ? null : (payload.seedId ?? null);
    try {
      const r = await this.dbSeedsCallbacks.setDefault(projectId, seedId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v732 — DELETE /api/projects/:id/db-seeds/:seedId. */
  private async handleDbSeedsDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.dbSeedsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'DB-Seeds-Feature nicht aktiv' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    const seedId = parts[5];
    try {
      const r = await this.dbSeedsCallbacks.delete(projectId, seedId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v728 — DELETE /api/projects/:id/environments/:stage → ganze Stage löschen. */
  private async handleEnvironmentsDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.environmentsCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Environments-Feature nicht aktiv' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    const stage = decodeURIComponent(parts[5] ?? '');
    try {
      await this.environmentsCallbacks.deleteStage(projectId, stage);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v751 — GET /api/sandbox-templates?projectId=X → liste Templates (global + project-scoped). */
  private async handleSandboxTemplatesList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxTemplatesCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Sandbox-Templates nicht verfügbar' }));
      return;
    }
    const projectIdParam = url.searchParams.get('projectId');
    const projectId = projectIdParam === null ? undefined : (projectIdParam === '' ? null : projectIdParam);
    try {
      const templates = await this.sandboxTemplatesCallbacks.list(projectId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ templates }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  /** v751 — POST /api/sandbox-templates → create */
  private async handleSandboxTemplatesCreate(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxTemplatesCallbacks) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Sandbox-Templates nicht verfügbar' }));
      return;
    }
    const body = await this.readBody(req);
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(body) as Record<string, unknown>; } catch { /* */ }
    const name = String(payload.name ?? '').trim();
    const mode = payload.mode;
    if (!name || (mode !== 'sandbox' && mode !== 'sandbox-preview' && mode !== 'interactive-chat')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'name + mode (sandbox|sandbox-preview|interactive-chat) required' }));
      return;
    }
    try {
      const r = await this.sandboxTemplatesCallbacks.create({
        projectId: payload.projectId === null ? null : (typeof payload.projectId === 'string' ? payload.projectId : undefined),
        name,
        description: typeof payload.description === 'string' ? payload.description : undefined,
        mode,
        envStage: typeof payload.envStage === 'string' ? payload.envStage : undefined,
        dbSeedId: typeof payload.dbSeedId === 'string' ? payload.dbSeedId : undefined,
        initialGoal: typeof payload.initialGoal === 'string' ? payload.initialGoal : undefined,
        tags: Array.isArray(payload.tags) ? payload.tags.filter((t): t is string => typeof t === 'string') : undefined,
      });
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v751 — PATCH /api/sandbox-templates/:id */
  private async handleSandboxTemplatesUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxTemplatesCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nicht verfügbar' })); return; }
    const id = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let patch: Record<string, unknown> = {};
    try { patch = JSON.parse(body) as Record<string, unknown>; } catch { /* */ }
    try {
      const r = await this.sandboxTemplatesCallbacks.update(id, patch);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v751 — DELETE /api/sandbox-templates/:id */
  private async handleSandboxTemplatesDelete(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxTemplatesCallbacks) { res.writeHead(501, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nicht verfügbar' })); return; }
    const id = url.pathname.split('/')[3];
    try {
      const r = await this.sandboxTemplatesCallbacks.delete(id);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v742 — POST /api/projects/:id/re-match-open-items → manuell OpenItemMatcher gegen letzten Session-Lauf. */
  private async handleProjectsReMatchOpenItems(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.reMatchOpenItems) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Re-Match nicht verfügbar' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    try {
      const r = await this.projectsCallbacks.reMatchOpenItems(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  /** v797 — POST /api/projects/:id/health-check → sofortiger Health-Check (statt 6h-Schedule warten). */
  private async handleProjectsHealthCheck(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.triggerHealthCheck) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Health-Check nicht verfügbar' }));
      return;
    }
    const parts = url.pathname.split('/');
    const projectId = parts[3];
    try {
      const r = await this.projectsCallbacks.triggerHealthCheck(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  // v824 — Agent-Conventions Phase 1 endpoints. Alle 7 Routes implementiert.
  private async handleConventionsStatus(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsStatus) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const packagePath = url.searchParams.get('package_path') ?? undefined;
    try {
      const r = await this.projectsCallbacks.conventionsStatus(projectId, packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsGenerate(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsGenerate) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { packagePath?: string; language?: 'de' | 'en'; tier?: 'fast' | 'default' | 'strong' } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    try {
      const r = await this.projectsCallbacks.conventionsGenerate(projectId, opts);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsApply(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsApply) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { packagePath?: string; content?: string; commitToGit?: boolean; outputs?: string[] } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    try {
      const r = await this.projectsCallbacks.conventionsApply(projectId, opts);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsRefresh(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsRefresh) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { packagePath?: string; language?: 'de' | 'en' } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    try {
      const r = await this.projectsCallbacks.conventionsRefresh(projectId, opts);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsDriftCheck(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsDriftCheck) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const packagePath = url.searchParams.get('package_path') ?? undefined;
    try {
      const r = await this.projectsCallbacks.conventionsDriftCheck(projectId, packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsHistory(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsHistory) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const packagePath = url.searchParams.get('package_path') ?? undefined;
    try {
      const r = await this.projectsCallbacks.conventionsHistory(projectId, packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsRollback(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsRollback) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { historyId?: string; packagePath?: string } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    if (!opts.historyId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'historyId required' })); return;
    }
    try {
      const r = await this.projectsCallbacks.conventionsRollback(projectId, opts.historyId, opts.packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsListLessons(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsListLessons) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const packagePath = url.searchParams.get('package_path') ?? undefined;
    try {
      const r = await this.projectsCallbacks.conventionsListLessons(projectId, packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsConsolidateLessons(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsConsolidateLessons) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { packagePath?: string } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    try {
      const r = await this.projectsCallbacks.conventionsConsolidateLessons(projectId, opts.packagePath);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsGetConfigOverrides(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsGetConfigOverrides) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.projectsCallbacks.conventionsGetConfigOverrides(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsSetConfigOverrides(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsSetConfigOverrides) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { overrides?: Record<string, unknown> } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default */ }
    if (!opts.overrides || typeof opts.overrides !== 'object') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'overrides object required' })); return;
    }
    try {
      const r = await this.projectsCallbacks.conventionsSetConfigOverrides(projectId, opts.overrides);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsEffectiveness(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsEffectiveness) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.projectsCallbacks.conventionsEffectiveness(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsSectionHealth(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsSectionHealth) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.projectsCallbacks.conventionsSectionHealth(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsGlobalPatterns(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsGlobalPatterns) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    try {
      const r = await this.projectsCallbacks.conventionsGlobalPatterns();
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsListPackages(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsListPackages) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.projectsCallbacks.conventionsListPackages(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleConventionsGenerateAllPackages(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.projectsCallbacks?.conventionsGenerateAllPackages) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Conventions not available' })); return;
    }
    const projectId = url.pathname.split('/')[3];
    try {
      const r = await this.projectsCallbacks.conventionsGenerateAllPackages(projectId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleSandboxMerge(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let opts: { strategy?: string; commitMessage?: string; prTitle?: string; prBody?: string } = {};
    try { opts = JSON.parse(body) as typeof opts; } catch { /* default empty */ }
    try {
      const r = await this.sandboxCallbacks.merge(sandboxId, opts);
      res.writeHead(r.ok ? 200 : 409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleSandboxDiff(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    try {
      const diff = await this.sandboxCallbacks.diff(sandboxId);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(diff);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  // v787 — Liste aller AgentSession-Adapter (für Picker im Frontend)
  private async handleAgentSessionAdapters(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.agentSessionCallbacks) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ adapters: [] }));
      return;
    }
    try {
      const adapters = this.agentSessionCallbacks.listAvailable();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ adapters }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  // v788 — Session-Stats für eine Sandbox (alle aktiven Agents)
  private async handleAgentSessionStats(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.agentSessionCallbacks?.listSessionsForSandbox) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions: [] }));
      return;
    }
    const sandboxId = url.pathname.split('/')[4];
    try {
      const sessions = await this.agentSessionCallbacks.listSessionsForSandbox(sandboxId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  // v791 — Event-Replay: alle Events einer Session chronologisch
  private async handleAgentSessionEvents(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.agentSessionCallbacks?.listEventsForSession) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ events: [] }));
      return;
    }
    const sessionId = url.pathname.split('/')[4];
    const limitParam = url.searchParams.get('limit');
    const limit = limitParam ? Math.min(parseInt(limitParam, 10) || 500, 2000) : 500;
    if (!sessionId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'sessionId required' }));
      return;
    }
    try {
      const events = await this.agentSessionCallbacks.listEventsForSession(sessionId, limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ events }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  // v789 — Session-Reset: CLI-State löschen + DB-Eintrag entfernen
  private async handleAgentSessionReset(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.agentSessionCallbacks?.resetSession) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Reset nicht verfügbar' }));
      return;
    }
    const parts = url.pathname.split('/');
    const sandboxId = parts[4];
    const agentName = decodeURIComponent(parts[5] ?? '');
    if (!sandboxId || !agentName) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'sandboxId + agentName required' }));
      return;
    }
    try {
      const r = await this.agentSessionCallbacks.resetSession(sandboxId, agentName);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  // v703 — Sandbox-Chat (Interactive-Mode)
  private async handleSandboxChatList(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    try {
      const messages = await this.sandboxCallbacks.chatList(sandboxId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ messages }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleSandboxChatSend(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    const sandboxId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let message = '';
    let attachments: Array<{ name: string; mime: string; dataUrl: string; dropInWorktree: boolean }> | undefined;
    let mentions: Array<{ id: string; type: 'open_item' | 'decision'; title: string; priority?: string; status?: string }> | undefined;
    let engine: 'project-agent' | 'code-agent' | 'discuss' | undefined;
    let agentName: string | undefined;
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      message = String(parsed.message ?? '');
      // v760/v769 — Engine-Wahl (default: project-agent für Backward-Compat)
      if (parsed.engine === 'code-agent' || parsed.engine === 'project-agent' || parsed.engine === 'discuss') engine = parsed.engine;
      // v787 — Optional CLI-Agent-Override (Picker im Frontend)
      if (typeof parsed.agentName === 'string' && parsed.agentName.length > 0 && parsed.agentName.length < 80) {
        agentName = parsed.agentName;
      }
      // v729a — Attachments aus dem Body validieren
      if (Array.isArray(parsed.attachments)) {
        attachments = [];
        for (const att of parsed.attachments) {
          if (!att || typeof att !== 'object') continue;
          const a = att as Record<string, unknown>;
          if (typeof a.name !== 'string' || typeof a.mime !== 'string' || typeof a.dataUrl !== 'string') continue;
          if (!a.dataUrl.startsWith('data:')) continue;
          attachments.push({
            name: a.name.slice(0, 200),
            mime: a.mime.slice(0, 100),
            dataUrl: a.dataUrl,
            dropInWorktree: a.dropInWorktree === true,
          });
        }
        if (attachments.length === 0) attachments = undefined;
      }
      // v730 — Mentions validieren
      if (Array.isArray(parsed.mentions)) {
        mentions = [];
        for (const m of parsed.mentions) {
          if (!m || typeof m !== 'object') continue;
          const mm = m as Record<string, unknown>;
          if (typeof mm.id !== 'string' || typeof mm.title !== 'string') continue;
          if (mm.type !== 'open_item' && mm.type !== 'decision') continue;
          mentions.push({
            id: mm.id.slice(0, 64),
            type: mm.type,
            title: mm.title.slice(0, 300),
            priority: typeof mm.priority === 'string' ? mm.priority.slice(0, 20) : undefined,
            status: typeof mm.status === 'string' ? mm.status.slice(0, 20) : undefined,
          });
        }
        if (mentions.length === 0) mentions = undefined;
      }
    } catch { /* */ }
    if (!message.trim() && (!attachments || attachments.length === 0) && (!mentions || mentions.length === 0)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'message, attachments or mentions required' }));
      return;
    }
    try {
      const r = await this.sandboxCallbacks.chatSendMessage(sandboxId, message.trim(), attachments, mentions, engine, agentName);
      res.writeHead(r.ok ? 200 : 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  // v771 — Resume einen failed/stopped Project-Agent-Task per taskId
  private async handleSandboxChatResume(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.chatResumeTask) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Resume nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let taskId = '';
    try { taskId = String((JSON.parse(body) as Record<string, unknown>).taskId ?? ''); } catch { /* */ }
    if (!taskId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'taskId required' }));
      return;
    }
    try {
      const r = await this.sandboxCallbacks.chatResumeTask(sandboxId, taskId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  // v762 — Stop einen laufenden Code-Agent-Task per taskId
  private async handleSandboxChatStop(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks?.chatStopTask) {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Stop nicht verfügbar' }));
      return;
    }
    const sandboxId = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let taskId = '';
    try { taskId = String((JSON.parse(body) as Record<string, unknown>).taskId ?? ''); } catch { /* */ }
    if (!taskId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'taskId required' }));
      return;
    }
    try {
      const r = await this.sandboxCallbacks.chatStopTask(sandboxId, taskId);
      res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: (err as Error).message }));
    }
  }

  private async handleSandboxListAll(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.sandboxCallbacks) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Sandbox-Feature disabled' })); return; }
    try {
      // Auth-Check via Bearer-Token → wir nehmen einfach den ersten authentifizierten User
      // (für Multi-User: müsste hier userId aus checkAuth zurückgegeben werden — Phase-C-Polish)
      const authHeader = req.headers['authorization'];
      const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
      let userId = '';
      if (token && this.authCb) {
        const u = await this.authCb.getUserByToken(token);
        if (u) userId = u.userId;
      }
      const sandboxes = await this.sandboxCallbacks.listAll(userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sandboxes }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: (err as Error).message }));
    }
  }

  private async handleHealth(res: http.ServerResponse): Promise<void> {
    const health = await this.healthCheckFn?.() ?? {};
    const status = (health.db !== false) ? 'ok' : 'degraded';
    const code = status === 'ok' ? 200 : 503;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status, ...health, timestamp: new Date().toISOString() }));
  }

  private async handleMetrics(res: http.ServerResponse): Promise<void> {
    if (this.metricsFn) {
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(await this.metricsFn());
    } else {
      // Fallback: return health as JSON
      await this.handleHealth(res);
    }
  }

  private async handleMessage(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Auth check
    if (!(await this.checkAuth(req, res))) return;

    let body = '';
    let bodySize = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      bodySize += chunk.length;
      if (bodySize > MAX_BODY_SIZE) {
        aborted = true;
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Payload too large' }));
        req.destroy();
        return;
      }
      body += chunk.toString();
    });

    req.on('end', () => {
      if (aborted) return;
      try {
        const parsed = JSON.parse(body) as { text?: string; chatId?: string; userId?: string; replyToText?: string; replyToFrom?: string; replyToMessageId?: string; projectId?: string;
          // v1248 — Sitzung: Antwort stückweise (stream) und Modellstufe (tier) je Nachricht
          stream?: boolean; tier?: string;
          // v687 — Project-Chat: optionale Context-Refs für In-Chat-Attachments/@-Mentions
          contextRefs?: Array<{ kind: string; refId: string; label?: string }>;
          // v890 — Project-Chat: CLI-Wahl des Pickers ('auto' = Projekt-Strategie, sonst konkrete CLI)
          agentChoice?: string;
        };
        const text = parsed.text;
        if (!text || typeof text !== 'string') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing or invalid "text" field' }));
          return;
        }

        // v658 — Projekt-Chat: wenn projectId gesetzt, chatId = `project:<id>` damit
        // die ConversationRepo.findOrCreateForProject() trifft. Pipeline injiziert
        // den Projekt-Kontext basierend auf der projectId.
        const projectId = typeof parsed.projectId === 'string' && parsed.projectId.length > 0 ? parsed.projectId : undefined;
        // v1232 — Sitzung eines gekoppelten Geräts: spricht als dessen Owner, eigener Chat je Gerät
        const geraet = this.geraetIdentitaet.get(req);
        // v1328 — Gerätetoken: nur Chats der eigenen Sitzung (`sitzung:<id>` oder `sitzung:<id>:<faden>`); vorher ungeprüft.
        // Strikt (Sicherheitsreview 09.10.): jede mitgeschickte chatId, die keine Zeichenkette der eigenen Sitzung ist,
        // und jeder Projekt-Chat werden abgewiesen — kein Durchrutschen über andere Typen.
        if (geraet && (projectId || (parsed.chatId !== undefined && parsed.chatId !== null && (typeof parsed.chatId !== 'string' || !sitzungsChatErlaubt(parsed.chatId, geraet.geraetId))))) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Gerätetoken: nur Chats der eigenen Sitzung' }));
          return;
        }
        const chatId = projectId ? `project:${projectId}` : (parsed.chatId ?? (geraet ? `sitzung:${geraet.geraetId}` : `api-chat-${crypto.randomUUID()}`));
        const userId = geraet ? geraet.userId : (parsed.userId ?? 'api-user');

        // Close any existing stream for this chatId
        const existingStream = this.streams.get(chatId);
        if (existingStream) {
          this.writeSseEvent(existingStream, 'done', { type: 'done' });
          existingStream.end();
        }

        // Set up SSE response (include CORS + security headers since writeHead replaces setHeader)
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'Access-Control-Allow-Origin': this.corsOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'X-Content-Type-Options': 'nosniff',
        });
        res.flushHeaders();

        this.streams.set(chatId, res);

        // Clean up on client disconnect (use res, not req — req closes after body is read)
        res.on('close', () => {
          this.streams.delete(chatId);
        });

        // Emit normalized message for processing
        // v680 — UUID statt Counter: Counter startet bei jedem Alfred-Restart bei 1.
        // `api-1` ist dann im processed_messages-Cluster-Store als bereits-verarbeitet
        // markiert → HA-Dedup verwirft die Message → Pipeline returnt leer (kein Feedback im UI).
        // UUID macht jede Message global eindeutig über Restarts hinweg.
        this.messageCounter++;
        const message: NormalizedMessage = {
          id: `api-${crypto.randomUUID()}`,
          platform: 'api',
          chatId,
          chatType: 'dm',
          userId,
          userName: geraet ? `sitzung:${geraet.name}` : userId,
          displayName: geraet ? `Sitzung ${geraet.name}` : 'API User',
          text,
          timestamp: new Date(),
          // v657 — Reply-Kontext aus dem WebUI durchreichen
          replyToText: typeof parsed.replyToText === 'string' ? parsed.replyToText : undefined,
          replyToFrom: typeof parsed.replyToFrom === 'string' ? parsed.replyToFrom : undefined,
          replyToMessageId: typeof parsed.replyToMessageId === 'string' ? parsed.replyToMessageId : undefined,
          // v658 — Projekt-Chat: projectId in metadata damit message-pipeline den Kontext laden kann
          // v687 — contextRefs (Open-Items / Attachments / Notes) ebenfalls über metadata
          ...((projectId || (Array.isArray(parsed.contextRefs) && parsed.contextRefs.length > 0))
            ? { metadata: {
                ...(projectId ? { projectId } : {}),
                ...(Array.isArray(parsed.contextRefs) && parsed.contextRefs.length > 0 ? { contextRefs: parsed.contextRefs } : {}),
                // v890 — CLI-Wahl des Projekt-Chat-Pickers (nur bei projectId relevant)
                ...(projectId && typeof parsed.agentChoice === 'string' && parsed.agentChoice.length > 0 ? { agentChoice: parsed.agentChoice } : {}),
              } }
            : {}),
        };
        // v1245 — Gerät der Sitzung mitgeben: der Prompt nennt es, „von welchem Gerät schreibe ich?" beantwortet sich daraus
        if (geraet) message.metadata = { ...(message.metadata ?? {}), sitzungGeraet: geraet.name };
        // v1248 — stückweise Antwort und Modellstufe (nur erlaubte Stufen; 'fallback' bleibt Notfall-Kette)
        if (parsed.stream === true) message.metadata = { ...(message.metadata ?? {}), stream: true };
        if (typeof parsed.tier === 'string' && ['default', 'strong', 'ultra', 'medium', 'fast'].includes(parsed.tier)) message.metadata = { ...(message.metadata ?? {}), tier: parsed.tier as import('@alfred/types').ModelTier };

        this.emit('message', message);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      }
    });
  }

  private handleWebhook(req: http.IncomingMessage, res: http.ServerResponse, name: string): void {
    const handler = this.webhooks.get(name);
    if (!handler) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Webhook "${name}" not found` }));
      return;
    }

    let body = '';
    let bodySize = 0;
    let aborted = false;

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      bodySize += chunk.length;
      if (bodySize > MAX_BODY_SIZE) {
        aborted = true;
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Payload too large' }));
        req.destroy();
        return;
      }
      body += chunk.toString();
    });

    req.on('end', async () => {
      if (aborted) return;

      // HMAC-SHA256 signature validation
      const signature = req.headers['x-webhook-signature'] as string | undefined;
      if (!signature) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing X-Webhook-Signature header' }));
        return;
      }

      const expectedBuf = crypto.createHmac('sha256', handler.secret).update(body).digest();
      const signatureBuf = Buffer.from(signature, 'hex');
      if (signatureBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(signatureBuf, expectedBuf)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid signature' }));
        return;
      }

      try {
        const payload = JSON.parse(body) as Record<string, unknown>;
        await handler.callback(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error' }));
      }
    });
  }

  private async handleOAuthCallback(url: URL, res: http.ServerResponse): Promise<void> {
    const code = url.searchParams.get('code');
    const stateParam = url.searchParams.get('state');
    const error = url.searchParams.get('error');

    if (error) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body><h2>Autorisierung abgelehnt</h2><p>${error}</p><p>Du kannst dieses Fenster schließen.</p></body></html>`);
      return;
    }

    if (!code || !stateParam) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h2>Fehler</h2><p>Code oder State fehlt.</p></body></html>');
      return;
    }

    let state: Record<string, unknown>;
    try {
      state = JSON.parse(Buffer.from(stateParam, 'base64url').toString());
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h2>Fehler</h2><p>Ung\u00fcltiger State-Parameter.</p></body></html>');
      return;
    }

    const service = state.service as string;
    const handler = this.oauthCallbacks.get(service);
    if (!handler) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body><h2>Fehler</h2><p>Kein OAuth-Handler f\u00fcr "${service}" registriert.</p></body></html>`);
      return;
    }

    try {
      const result = await handler(code, state);
      if (result.success) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h2>Erfolgreich verbunden!</h2><p>Du kannst dieses Fenster schlie\u00dfen und zu Alfred zur\u00fcckkehren.</p></body></html>');
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<html><body><h2>Fehler</h2><p>${result.error ?? 'Unbekannter Fehler'}</p></body></html>`);
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body><h2>Fehler</h2><p>${err instanceof Error ? err.message : 'Interner Fehler'}</p></body></html>`);
    }
  }

  private writeSseEvent(res: http.ServerResponse, event: string, data: Record<string, unknown>): void {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  // ── Log Viewer Handlers ────────────────────────────────────

  private async handleLogApp(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.logCallbacks) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Log viewer not configured' }));
      return;
    }
    // v681 — Caps deutlich erhöht: tägliche Logs haben oft 5000+ Zeilen, alte 500 zeigten
    // nur die letzte Stunde. Neue Defaults: 5000 Zeilen, hartes Cap 100k.
    const lines = Math.min(parseInt(url.searchParams.get('lines') ?? '5000', 10) || 5000, 100000);
    const level = url.searchParams.get('level') ?? undefined;
    const filter = url.searchParams.get('filter') ?? undefined;
    const fileIndex = url.searchParams.has('file') ? parseInt(url.searchParams.get('file')!, 10) || 0 : undefined;
    // v681 — since=<unixMs>: nur Log-Einträge ab dieser Zeit. Erlaubt Time-Range im UI.
    const since = url.searchParams.has('since') ? parseInt(url.searchParams.get('since')!, 10) || undefined : undefined;
    // v681 — beforeLines=<n>: skippe die letzten N Zeilen, dann nimm `lines` Zeilen DAVOR
    // (Pagination "ältere laden"). 0 = newest, >0 = ältere blättern.
    const offsetFromTail = url.searchParams.has('offset') ? parseInt(url.searchParams.get('offset')!, 10) || 0 : 0;
    const result = await this.logCallbacks.readAppLog(lines, level, filter, fileIndex, since, offsetFromTail);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  private async handleLogStream(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.logCallbacks) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Log streaming not configured' }));
      return;
    }
    const level = url.searchParams.get('level') ?? undefined;
    const filter = url.searchParams.get('filter') ?? undefined;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': this.corsOrigin,
      'X-Content-Type-Options': 'nosniff',
    });
    res.flushHeaders();

    const cleanup = this.logCallbacks.streamAppLog(res, level, filter);
    res.on('close', cleanup);
  }

  private async handleLogAudit(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.logCallbacks) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Log viewer not configured' }));
      return;
    }
    const lines = Math.min(parseInt(url.searchParams.get('lines') ?? '100', 10) || 100, 2000);
    const fileIndex = url.searchParams.has('file') ? parseInt(url.searchParams.get('file')!, 10) || 0 : undefined;
    const result = await this.logCallbacks.readAuditLog(lines, undefined, undefined, fileIndex);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }

  // ── Cluster Health Handler ─────────────────────────────────

  private async handleClusterHealth(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.clusterCallbacks) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ clusterEnabled: false, thisNodeId: 'single', nodes: [], claims: [], recentReasoningSlots: [], operations: {} }));
      return;
    }
    const data = await this.clusterCallbacks.getHealth();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  /** v866 — CLI-Agent-Usage-Übersicht: ?days=30 (0/fehlend = alles). */
  /** v1186 — POST /api/vorgaenge/:id/entscheidung { status: 'erledigt' | 'verworfen', notiz? } */
  private async handleVorgangEntscheidung(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.vorgangEntscheidungCallback) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'vorgaenge not available' })); return; }
    const id = url.pathname.split('/')[3];
    const body = await this.readBody(req);
    let status = ''; let notiz: string | undefined;
    try { const j = JSON.parse(body); status = String(j.status ?? ''); notiz = typeof j.notiz === 'string' && j.notiz.trim() ? j.notiz.trim().slice(0, 500) : undefined; } catch { /* invalid */ }
    if (status !== 'erledigt' && status !== 'verworfen') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'status erledigt|verworfen required' })); return; }
    const v = await this.vorgangEntscheidungCallback(id, status, notiz);
    if (!v) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'vorgang not found' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, vorgang: v }));
  }

  /** v1185 — Vorgänge (offen, abgeschlossen 7 d, Schritte 14 d). */
  private async handleVorgaenge(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.vorgaengeCallback) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'vorgaenge not available' }));
      return;
    }
    const data = await this.vorgaengeCallback();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  // ── v1224 Geräte-Routen ──
  private async handleGeraetePairingCode(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    // Phase 5 H1 — Kopplungscode und Geräteliste nur für den Owner (gekoppelte Geräte gehören dem Owner; vorher reichte jede Web-Sitzung)
    if (!(await this.istOwnerAnfrage(req))) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; }
    if (!this.geraeteCallbacks) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'geraete not available' })); return; }
    const r = await this.geraeteCallbacks.pairingCode();
    res.writeHead('fehler' in r ? 409 : 200, { 'Content-Type': 'application/json' });
    if ('fehler' in r) { res.end(JSON.stringify(r)); return; }
    // Phase 5 H1 (Spec Geräte §20.4/§20.5 Punkt 6) — QR-Inhalt {server, code, fingerabdruck} für die Handy-App
    const server = (this.publicUrl ?? `https://${req.headers.host ?? `${this.host}:${this.port}`}`).replace(/\/+$/, '');
    const fingerabdruck = this.tlsFingerabdruck;
    res.end(JSON.stringify({ ...r, server, ...(fingerabdruck ? { fingerabdruck, qr: JSON.stringify({ server, code: r.code, fingerabdruck }) } : {}) }));
  }

  /** v1535 (Owner 20.10.: „1–5 wie vorgeschlagen“) — Kopplungscode aus Desktop- oder Handy-App: wie im Web (Server, Schlüssel, QR),
   *  aber mit dem Gerätetoken eines Owner-Geräts. Der Owner bekommt bei jedem Code eine Meldung (wer hat ihn angefordert). */
  private async handleGeraetKopplungscode(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.kopplungsCode) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const r = await this.geraeteCallbacks.kopplungsCode(geraet.geraetId);
    if (!r) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Geräte des Owners' })); return; }
    res.writeHead('fehler' in r ? 409 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    if ('fehler' in r) { res.end(JSON.stringify(r)); return; }
    const server = (this.publicUrl ?? `https://${req.headers.host ?? `${this.host}:${this.port}`}`).replace(/\/+$/, '');
    const fingerabdruck = this.tlsFingerabdruck;
    res.end(JSON.stringify({ ...r, server, ...(fingerabdruck ? { fingerabdruck, qr: JSON.stringify({ server, code: r.code, fingerabdruck }) } : {}) }));
  }

  /** Ohne Bearer-Auth: der kurzlebige Pairing-Code IST die Berechtigung (5 min, einmalig). */
  private async handleGeraetePair(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.geraeteCallbacks) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'geraete not available' })); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(await this.readBody(req)) as Record<string, unknown>; } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, grund: 'kein JSON' })); return; }
    const r = await this.geraeteCallbacks.paare(body, req.socket.remoteAddress ?? '?');
    res.writeHead(r.ok ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r));
  }

  private async handleGeraeteListe(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    // Phase 5 H1 — Kopplungscode und Geräteliste nur für den Owner (gekoppelte Geräte gehören dem Owner; vorher reichte jede Web-Sitzung)
    if (!(await this.istOwnerAnfrage(req))) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; }
    if (!this.geraeteCallbacks) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'geraete not available' })); return; }
    const liste = await this.geraeteCallbacks.liste();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ geraete: liste }));
  }

  // v1258 — Satelliten-Autoupdate: Info (JSON) oder Tarball (Stream)
  private async handleUpdate(req: http.IncomingMessage, res: http.ServerResponse, datei: boolean): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const info = this.geraeteCallbacks?.updateInfo?.();
    if (!info) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'kein Release bereit' })); return; }
    if (!datei) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ...info, datei: '/api/geraete/update/datei' })); return; }
    const s = this.geraeteCallbacks?.updateStream?.();
    if (!s) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Tarball fehlt' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': info.groesse, 'Content-Disposition': `attachment; filename="alfred-${info.version}.tgz"` });
    s.pipe(res);
  }

  // v1322 — Desktop-App-Update (M6): Info (JSON) oder Installer (Stream), je Plattform; Gerätetoken oder API-Token
  private async handleAppUpdate(req: http.IncomingMessage, res: http.ServerResponse, url: URL, datei: boolean): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const plattform = url.searchParams.get('plattform') ?? '';
    const info = this.geraeteCallbacks?.appUpdateInfo?.(plattform);
    if (!info) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: `kein App-Release für ${plattform || '?'}` })); return; }
    // v1405 — die Adresse nennt die angekündigte Datei. Realfall 13.10. 00:11: die App bekam 1.15.1 samt Prüfsumme angekündigt,
    // dazwischen kam 1.15.2 auf den Server, der Download lieferte „die neueste" → Prüfsumme stimmt nicht, bei jeder Wiederholung.
    if (!datei) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ...info, url: `/api/app/update/datei?plattform=${encodeURIComponent(info.plattform)}&datei=${encodeURIComponent(info.datei)}` })); return; }
    const gewuenscht = url.searchParams.get('datei') || info.datei;
    const s = this.geraeteCallbacks?.appUpdateStream?.(info.plattform, gewuenscht); // prüft das Namensmuster (keine Pfade)
    if (!s) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Installer fehlt' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', ...(gewuenscht === info.datei ? { 'Content-Length': info.groesse } : {}), 'Content-Disposition': `attachment; filename="${gewuenscht}"` });
    s.pipe(res);
  }

  // v1249 — blockweiser Dateitransfer: Ausweis Gerätetoken (Transfers des Geräts) oder API-Token
  private async handleTransfer(req: http.IncomingMessage, res: http.ServerResponse, url: URL, art: 'start' | 'block' | 'status' | 'fertig' | 'lesen'): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const cb = this.geraeteCallbacks?.transfer;
    if (!cb) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'transfer not available' })); return; }
    const geraetId = this.geraetIdentitaet.get(req)?.geraetId;
    const segmente = url.pathname.split('/');
    const id = art === 'start' ? undefined : segmente[4];
    const json = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      if (art === 'start') {
        let body: unknown; try { body = JSON.parse(await this.readBody(req)); } catch { body = {}; }
        json(200, await cb('start', { geraetId, body })); return;
      }
      if (art === 'block') {
        const offset = Number(url.searchParams.get('offset') ?? '-1');
        const teile: Buffer[] = []; let total = 0;
        for await (const chunk of req) { const b = chunk as Buffer; total += b.length; if (total > 4 * 1024 * 1024 + 1024) { json(413, { error: 'Block zu groß' }); return; } teile.push(b); }
        const r = await cb('block', { id, geraetId, offset, data: Buffer.concat(teile) }) as { offsetFehler?: boolean };
        json(r?.offsetFehler ? 409 : 200, r); return;
      }
      if (art === 'status') { json(200, await cb('status', { id, geraetId })); return; }
      if (art === 'fertig') { json(200, await cb('fertig', { id, geraetId })); return; }
      // lesen: Range: bytes=a-b
      const m = /^bytes=(\d+)-(\d+)?$/.exec(String(req.headers.range ?? ''));
      if (!m) { json(400, { error: 'Range bytes=a-b erwartet' }); return; }
      const a = Number(m[1]); const b = m[2] !== undefined ? Number(m[2]) : a + 4 * 1024 * 1024 - 1;
      const data = await cb('lesen', { id, geraetId, offset: a, laenge: b - a + 1 }) as Buffer;
      res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length, 'Content-Range': `bytes ${a}-${a + data.length - 1}/*` });
      res.end(data);
    } catch (err) {
      json(400, { error: (err as Error).message });
    }
  }

  /** v1274 — Entkoppeln vom Gerät aus (`alfred satellit --entkoppeln`): das Gerät widerruft mit seinem eigenen Token. */
  private async handleGeraetAbmelden(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const ok = await this.geraeteCallbacks.widerrufe(geraet.geraetId);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok, name: geraet.name }));
  }

  /** v1314 — Verlauf der eigenen Sitzung (chatId sitzung:<geraetId>), nur mit Gerätetoken; nie fremde Gespräche. */
  private async handleGeraetVerlauf(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.verlauf) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 30));
    const faden = url.searchParams.get('faden'); // v1328
    const archiv = url.searchParams.get('archiv'); // v1330 — alte Kanal-Sitzung dieses Geräts, nur lesen
    const archivOk = archiv && archiv.startsWith(`sitzung:${geraet.geraetId}`) ? archiv : undefined;
    const zeitParam = (n: string) => { const v = url.searchParams.get(n); return v && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : undefined; };
    const um = zeitParam('um'); // v1350 — Fundstelle der Suche (Zeitpunkt der gefundenen Nachricht)
    const vor = um ? undefined : zeitParam('vor'); // v1351 — ältere Nachrichten nachladen (strikt vor diesem Zeitpunkt)
    const nachrichten = await this.geraeteCallbacks.verlauf(geraet.geraetId, limit, istFaden(faden) ? faden : undefined, archivOk, um, vor);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ geraet: geraet.name, faden: istFaden(faden) ? faden : null, ...(archivOk ? { archiv: archivOk } : {}), ...(um ? { um } : {}), ...(vor ? { vor } : {}), nachrichten }));
  }

  /**
   * v1352 — laufende Antwort abbrechen (Owner-Freigabe 11.10., Punkt 5): {chatId} der eigenen Sitzung. Bricht zwischen
   * Modellaufrufen und Werkzeugrunden ab (wie /stop in Telegram); eine gerade fertig werdende Antwort wird nicht mehr zugestellt.
   * Eigener Weg statt „/stop" über /api/message, weil ein zweiter Aufruf auf derselben chatId den laufenden Strom schließt.
   */
  private async handleGeraetAbbrechen(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.abbrechen) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    let chatId = ''; let arbeit = '';
    try { const j = JSON.parse((await this.readBody(req)).slice(0, 2048) || '{}') as { chatId?: unknown; arbeit?: unknown }; if (typeof j.chatId === 'string') chatId = j.chatId; if (typeof j.arbeit === 'string') arbeit = j.arbeit; } catch { /* leer */ }
    if (arbeit) { // v1354 — Anfrage aus Telegram/anderer App, nur Owner-Geräte
      const ok = /^[0-9a-f-]{36}$/.test(arbeit) && this.geraeteCallbacks.arbeitAbbrechen ? await this.geraeteCallbacks.arbeitAbbrechen(geraet.geraetId, arbeit) : undefined;
      if (ok === undefined) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Geräte des Owners' })); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ abgebrochen: ok })); return;
    }
    if (!sitzungsChatErlaubt(chatId, geraet.geraetId)) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Chats der eigenen Sitzung' })); return; }
    const abgebrochen = this.geraeteCallbacks.abbrechen(chatId, geraet.userId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ abgebrochen }));
  }

  /** v1351 — Fehlermeldung der Desktop-App ins Server-Log (Owner-Freigabe 11.10., Punkt 8): {art, text, version, plattform}. */
  private async handleGeraetMeldung(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.appMeldung) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    if (Number(req.headers['content-length'] ?? 0) > 16_384) { res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'zu groß' })); req.resume(); return; }
    let j: Record<string, unknown> = {};
    try { j = JSON.parse((await this.readBody(req)).slice(0, 16_384) || '{}') as Record<string, unknown>; } catch { /* leer */ }
    const s = (v: unknown, n: number) => (typeof v === 'string' ? v : '').replace(/[\r\n]+/g, ' ').slice(0, n);
    const text = s(j.text, 1000);
    if (!text) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'text fehlt' })); return; }
    const angenommen = this.geraeteCallbacks.appMeldung(geraet.geraetId, geraet.name, { art: s(j.art, 20) || 'fehler', text, version: s(j.version, 20), plattform: s(j.plattform, 20) });
    res.writeHead(angenommen ? 200 : 429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: angenommen }));
  }

  /** v1350 — Suche im Verlauf (`?q=`) und Übersicht der Anhänge, nur mit Gerätetoken; Grenzen setzt der Callback je Gerät. */
  private async handleGeraetSucheAnhaenge(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    const suche = url.pathname.endsWith('/suche');
    const fn = suche ? this.geraeteCallbacks?.suche : this.geraeteCallbacks?.anhaenge;
    if (!geraet || !fn) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    if (suche) {
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
      if (q.length < 2) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Suchtext zu kurz (mindestens 2 Zeichen)' })); return; }
      const treffer = await this.geraeteCallbacks!.suche!(geraet.geraetId, q, limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ q, treffer }));
      return;
    }
    const anhaenge = await this.geraeteCallbacks!.anhaenge!(geraet.geraetId, limit);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ anhaenge }));
  }

  /** v1347 — abgelegter Anhang aus dem Verlauf (Foto, Datei), nur mit Gerätetoken. */
  private async handleGeraetAnhang(req: http.IncomingMessage, res: http.ServerResponse, id: string): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.anhang) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const a = await this.geraeteCallbacks.anhang(geraet.geraetId, id);
    if (!a) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Anhang nicht (mehr) vorhanden' })); return; }
    // v1348 — Sicherheitsreview: gespeicherter Typ/Inhalt stammt aus Skill-Ergebnissen; inline nur Rasterbilder, alles andere
    // (auch SVG/HTML) als Download mit neutralem Typ; nosniff + abgeschottete CSP gegen Ausführung im Server-Ursprung.
    const inline = /^image\/(jpeg|png|gif|webp)$/i.test(a.mime);
    res.writeHead(200, {
      'Content-Type': inline ? a.mime : 'application/octet-stream',
      'Content-Length': a.daten.length,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    });
    res.end(a.daten);
  }

  /** v1506 D5 — Kontomenü der App: Kosten mit Herkunft, Tagesbudget (nur Anzeige), verbundene Geräte. */
  /** v1528 — iOS-Fokus des Handys (nur Gerätetoken). */
  private async handleGeraetFokus(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fokus) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(await this.readBody(req)) as Record<string, unknown>; } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'kein JSON' })); return; }
    const r = await this.geraeteCallbacks.fokus(geraet.geraetId, body);
    res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(r.antwort));
  }

  /** v1522 — Standortzone des Handys (nur Gerätetoken). */
  private async handleGeraetZone(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.zone || !this.geraeteCallbacks.zonenVorschlag) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    let r: { status: number; antwort: unknown };
    if (url.pathname.endsWith('/vorschlag')) r = await this.geraeteCallbacks.zonenVorschlag(geraet.geraetId);
    else {
      let body: Record<string, unknown> = {};
      try { body = JSON.parse(await this.readBody(req)) as Record<string, unknown>; } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'kein JSON' })); return; }
      r = await this.geraeteCallbacks.zone(geraet.geraetId, body);
    }
    res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(r.antwort));
  }

  /** v1520 — Zwischenablage-Ablage des Handys abholen; nur mit Gerätetoken, nur die eigenen Einträge. */
  private async handleGeraetAblage(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.ablage) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    if (url.pathname.endsWith('/datei')) { // v1521 — Datei-Inhalt, neutral ausgeliefert (kein Inline-Rendern)
      const d = await this.geraeteCallbacks.ablageDatei?.(geraet.geraetId, url.pathname.split('/')[4] ?? '');
      if (!d) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nicht (mehr) vorhanden' })); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(d.data.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}` });
      res.end(d.data); return;
    }
    const id = req.method === 'DELETE' ? url.pathname.split('/').pop() : undefined;
    const r = await this.geraeteCallbacks.ablage(geraet.geraetId, id);
    res.writeHead(r.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(r.antwort));
  }

  /** v1518 Phase 5 H2 (Spec Geräte §20.5 Punkt 3) — Push-Token des Handys und Schalter „Telegram stumm“; nur mit Gerätetoken. */
  private async handleGeraetPush(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.push) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    let body: Record<string, unknown> | undefined;
    if (req.method === 'POST') {
      try { body = JSON.parse(await this.readBody(req)) as Record<string, unknown>; } catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, grund: 'kein JSON' })); return; }
    }
    const r = await this.geraeteCallbacks.push(geraet.geraetId, body);
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r.antwort));
  }

  private async handleGeraetKonto(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.konto) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const k = await this.geraeteCallbacks.konto(geraet.geraetId);
    res.writeHead(k ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(k ?? { error: 'nur Geräte des Owners' }));
  }

  /** v1505 — eigene hochgeladene Datei (FileStore-Schlüssel aus der Upload-Zeile) für die Vorschau im Verlauf der App.
   *  Gleiche Abschottung wie beim Anhang: inline nur Rasterbilder, sonst Download mit neutralem Typ. */
  private async handleGeraetDatei(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.datei) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const key = url.searchParams.get('key') ?? '';
    if (!key || key.length > 400 || key.includes('..') || key.startsWith('/')) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'key ungültig' })); return; }
    const a = await this.geraeteCallbacks.datei(geraet.geraetId, key);
    if (!a) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Datei nicht vorhanden oder nicht erlaubt' })); return; }
    const inline = /^image\/(jpeg|png|gif|webp)$/i.test(a.mime);
    res.writeHead(200, {
      'Content-Type': inline ? a.mime : 'application/octet-stream',
      'Content-Length': a.daten.length,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, max-age=86400',
    });
    res.end(a.daten);
  }

  /** v1328 — Gesprächsfäden der eigenen Sitzung (Desktop-App, Seitenleiste). */
  private async handleGeraetFaeden(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.faeden) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const faeden = await this.geraeteCallbacks.faeden(geraet.geraetId);
    const projekte = this.geraeteCallbacks.fadenProjekte ? await this.geraeteCallbacks.fadenProjekte(geraet.geraetId).catch(() => undefined) : undefined; // v1499
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ geraet: geraet.name, faeden, ...(projekte ? { projekte } : {}) }));
  }

  /** v1334 — Spiegel-Schalter aus der Desktop-App (GET liest, POST {"an": true|false} setzt). */
  private async handleGeraetSpiegelung(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.spiegelung) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    let setzen: boolean | undefined;
    if (req.method === 'POST') {
      const body = await this.readBody(req).catch(() => '');
      try { const j = JSON.parse(body || '{}') as { an?: unknown }; if (typeof j.an === 'boolean') setzen = j.an; } catch { /* ohne Wert = lesen */ }
    }
    const an = await this.geraeteCallbacks.spiegelung(geraet.geraetId, setzen);
    if (an === undefined) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Geräte des Owners' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ an }));
  }

  /** v1343 — Sammlung „Hinweise": GET Liste (nur Geräte des Owners). */
  private async handleGeraetHinweise(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.hinweise) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const l = await this.geraeteCallbacks.hinweise(geraet.geraetId);
    if (l === undefined) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Geräte des Owners' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ hinweise: l }));
  }

  /** v1343 — Hinweis entscheiden: POST {"aktion": "erledigt"|"verwerfen"|"spaeter"|"ausfuehren"} */
  private async handleGeraetHinweisEntscheiden(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.hinweisEntscheiden) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const id = url.pathname.split('/').pop() ?? '';
    const body = await this.readBody(req).catch(() => '');
    let aktion = ''; let werte: Record<string, string> | undefined;
    try { const j = JSON.parse(body || '{}') as { aktion?: unknown; werte?: unknown }; aktion = String(j.aktion ?? ''); werte = hinweisWerte(j.werte); } catch { /* leer */ }
    const AKTIONEN = HINWEIS_AKTIONEN;
    if (!AKTIONEN.includes(aktion)) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: `aktion: ${AKTIONEN.join(' | ')}` })); return; }
    const r = await this.geraeteCallbacks.hinweisEntscheiden(geraet.geraetId, id, aktion, werte);
    if (r === undefined) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur Geräte des Owners' })); return; }
    res.writeHead(r.ok ? 200 : 409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(r));
  }

  /**
   * v1353 — native Ansichten der Desktop-App (Owner-Freigabe 11.10., A1/A3/A4). Nur Geräte des Owners.
   *   GET    /api/geraete/aufgaben              offene Aufgaben + kommende Erinnerungen
   *   POST   /api/geraete/aufgaben              { titel, faellig?, prioritaet?, liste? }
   *   POST   /api/geraete/aufgaben/:id          { erledigt?, faellig?, titel?, prioritaet? }
   *   DELETE /api/geraete/erinnerungen/:id
   *   GET    /api/geraete/gedaechtnis?typ=&q=
   *   POST   /api/geraete/gedaechtnis           { text }  (v1510 Merken)
   *   POST   /api/geraete/gedaechtnis/:id       { text }
   *   DELETE /api/geraete/gedaechtnis/:id
   *   POST   /api/geraete/vorgaenge/:id         { status: erledigt | verworfen, notiz? }
   */
  private async handleGeraetOwnerAnsicht(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.ownerAnsichten) { antwort(403, { error: 'nur mit Gerätetoken' }); return; }
    const a = await this.geraeteCallbacks.ownerAnsichten(geraet.geraetId);
    if (!a) { antwort(403, { error: 'nur Geräte des Owners' }); return; }
    const [, , , bereich, id] = url.pathname.split('/');
    const m = req.method;
    let body: Record<string, unknown> = {};
    if (m === 'POST') {
      const roh = await this.readBody(req).catch(() => '');
      if (roh.length > 20_000) { antwort(413, { error: 'zu groß' }); return; }
      try { const j = JSON.parse(roh || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) body = j as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    }
    await this.ownerAnsichtBedienen(a, bereich ?? '', id, m, body, url, antwort);
  }

  /** v1487 — gemeinsamer Teil der Owner-Ansichten für App (/api/geraete/*) und Web (/api/owner/*). */
  private async ownerAnsichtBedienen(a: GeraetOwnerAnsichten, bereich: string, id: string | undefined, m: string | undefined, body: Record<string, unknown>, url: URL, antwort: (code: number, body: unknown) => void): Promise<void> {
    try {
      if (bereich === 'aufgaben' && !id && m === 'GET') { antwort(200, await a.aufgaben()); return; }
      if (bereich === 'aufgaben' && !id && m === 'POST') { antwort(200, { aufgabe: await a.aufgabeNeu(body) }); return; }
      if (bereich === 'aufgaben' && id && m === 'POST') { const t = await a.aufgabeAendern(id, body); antwort(t ? 200 : 404, t ? { aufgabe: t } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'erinnerungen' && id && m === 'DELETE') { const ok = await a.erinnerungLoeschen(id); antwort(ok ? 200 : 404, { ok }); return; }
      if (bereich === 'gedaechtnis' && !id && m === 'GET') { antwort(200, await a.gedaechtnis({ typ: url.searchParams.get('typ') || undefined, q: url.searchParams.get('q')?.slice(0, 200) || undefined })); return; }
      if (bereich === 'gedaechtnis' && !id && m === 'POST' && a.gedaechtnisAnlegen) { antwort(200, await a.gedaechtnisAnlegen(body.text)); return; } // v1510 D6a Merken
      if (bereich === 'gedaechtnis' && id && m === 'POST') { const ok = await a.gedaechtnisAendern(id, body.text); antwort(ok ? 200 : 404, { ok }); return; }
      if (bereich === 'gedaechtnis' && id && m === 'DELETE') { const ok = await a.gedaechtnisLoeschen(id); antwort(ok ? 200 : 404, { ok }); return; }
      if (bereich === 'befunde' && !id && m === 'GET') { antwort(200, await a.befunde()); return; } // v1359
      if (bereich === 'befunde' && id && m === 'POST' && a.befundAktion) { const x = await a.befundAktion(id, body); antwort(x ? 200 : 404, x ? { ok: true, ...(x as object) } : { error: 'nicht gefunden' }); return; } // v1481
      // v1401 — Geräte-Projekte in der App
      if (bereich === 'projekte' && !id && m === 'GET' && a.projekte) { antwort(200, await a.projekte()); return; }
      if (bereich === 'projekte' && id && m === 'GET' && a.projekt) { const p = await a.projekt(id); antwort(p ? 200 : 404, p ?? { error: 'nicht gefunden' }); return; }
      if (bereich === 'projekte' && id && m === 'POST' && a.projektAktion) { antwort(200, await a.projektAktion(id, body.aktion, body.text, body.lauf, { deploy: body.deploy, konventionen: body.konventionen })); return; } // v1426 konventionen
      // v1362 — Abschluss mit Ergebnis (neu) bzw. Erledigt/Verwerfen (bisherige Clients); Regeln
      // v1480 — Ausführen (vorgeschlagene Aktion) und Später (zurückstellen)
      if (bereich === 'vorgaenge' && id && m === 'POST' && body.aktion === 'ausfuehren' && a.vorgangAusfuehren) { const v = await a.vorgangAusfuehren(id); antwort(v ? 200 : 404, v ? { ok: true, ...(v as object) } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'vorgaenge' && id && m === 'POST' && body.aktion === 'spaeter' && a.vorgangSpaeter) { const v = await a.vorgangSpaeter(id, body); antwort(v ? 200 : 404, v ? { ok: true, ...(v as object) } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'vorgaenge' && id && m === 'POST' && body.aktion === 'gespraech' && a.vorgangGespraech) { const v = await a.vorgangGespraech(id); antwort(v ? 200 : 404, v ? { ok: true, ...(v as object) } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'vorgaenge' && id && m === 'POST' && body.aktion === 'option' && a.vorgangOption) { const v = await a.vorgangOption(id, body); antwort(v ? 200 : 404, v ? { ok: true, ...(v as object) } : { error: 'nicht gefunden' }); return; } // v2033
      if (bereich === 'vorgaenge' && id && m === 'POST' && body.ergebnis) { const v = await a.vorgangAbschliessen(id, body); antwort(v ? 200 : 404, v ? { ok: true, ...(v as object) } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'beobachter' && !id && m === 'GET' && a.beobachter) { antwort(200, await a.beobachter()); return; } // v1429
      if (bereich === 'beobachter' && !id && m === 'POST' && a.beobachterAnlegen) { antwort(200, await a.beobachterAnlegen(body)); return; }
      if (bereich === 'beobachter' && id && m === 'POST' && a.beobachterAendern) { antwort(200, await a.beobachterAendern(id, body)); return; }
      // v1536 — Notizen, Wissen, Interessen, Ziele, Nutzung
      if (bereich === 'notizen' && !id && m === 'GET' && a.notizen) { antwort(200, await a.notizen(url.searchParams.get('q')?.slice(0, 200) || undefined, Number(url.searchParams.get('limit')) || undefined)); return; }
      if (bereich === 'notizen' && !id && m === 'POST' && a.notizAnlegen) { antwort(200, await a.notizAnlegen(body)); return; }
      if (bereich === 'wissen' && !id && m === 'GET' && a.wissen) { antwort(200, await a.wissen(url.searchParams.get('q')?.slice(0, 100) || undefined)); return; }
      if (bereich === 'interessen' && !id && m === 'GET' && a.interessen) { antwort(200, await a.interessen()); return; }
      if (bereich === 'interessen' && id && m === 'GET' && a.interessenEintraege) { const x = await a.interessenEintraege(id, Number(url.searchParams.get('limit')) || undefined); antwort(x ? 200 : 404, x ?? { error: 'nicht gefunden' }); return; }
      if (bereich === 'ziele' && !id && m === 'GET' && a.ziele) { antwort(200, await a.ziele()); return; }
      if (bereich === 'ziele' && id && m === 'GET' && a.ziel) { const x = await a.ziel(id); antwort(x ? 200 : 404, x ?? { error: 'nicht gefunden' }); return; }
      if (bereich === 'lage' && !id && m === 'GET' && a.lageKurz) { antwort(200, await a.lageKurz()); return; } // v1540
      if (bereich === 'changes' && !id && m === 'GET' && a.changes) { antwort(200, await a.changes()); return; } // v1601
      if (bereich === 'changes' && id && m === 'POST' && body.aktion === 'freigeben' && a.changeFreigeben) { // v1979
        if (typeof body.fingerabdruck !== 'string' || !body.fingerabdruck) { antwort(400, { error: 'fingerabdruck fehlt' }); return; }
        antwort(200, { ok: true, ...(await a.changeFreigeben(id, body.fingerabdruck) as object) }); return;
      }
      if (bereich === 'sicherheit' && !id && m === 'GET' && url.searchParams.get('kurz') === '1' && a.sicherheitKurz) { antwort(200, await a.sicherheitKurz()); return; } // v1982
      if (bereich === 'sicherheit' && id && id !== 'pruefen' && m === 'POST' && a.sicherheitAktion) { const x = await a.sicherheitAktion(id, body); antwort(x ? (x.ok ? 200 : 400) : 404, x ?? { error: 'nicht gefunden' }); return; } // v1982
      if (bereich === 'sicherheit' && !id && m === 'GET' && a.sicherheit) { antwort(200, await a.sicherheit()); return; } // v1980
      if (bereich === 'sicherheit' && id === 'pruefen' && m === 'POST' && a.sicherheitPruefen) { antwort(200, await a.sicherheitPruefen()); return; } // v1981
      if (bereich === 'sicherheit' && id && m === 'GET' && a.sicherheitDetail) { const x = await a.sicherheitDetail(id); antwort(x ? 200 : 404, x ?? { error: 'nicht gefunden' }); return; }
      if (bereich === 'vorhaben' && id && m === 'GET' && a.architekturFassung) { const x = await a.architekturFassung(id); antwort(x ? 200 : 404, x ?? { error: 'nicht gefunden' }); return; } // v1657
      if (bereich === 'live' && !id && m === 'POST' && a.liveMerken) { antwort(200, await a.liveMerken(body)); return; } // v1540
      if (bereich === 'nutzung' && !id && m === 'GET' && a.nutzung) { antwort(200, await a.nutzung(Number(url.searchParams.get('tage')) || undefined)); return; }
      if (bereich === 'regeln' && !id && m === 'GET') { antwort(200, await a.regeln()); return; }
      if (bereich === 'regeln' && id && m === 'POST') { const x = await a.regelAendern(id, body.aktion); antwort(x ? 200 : 404, x ? { ok: true, ...(x as object) } : { error: 'nicht gefunden' }); return; }
      if (bereich === 'vorgaenge' && id && m === 'POST') { const v = await a.vorgangEntscheiden(id, body.status, body.notiz); antwort(v ? 200 : 404, v ? { ok: true, titel: v.titel } : { error: 'nicht gefunden' }); return; }
    } catch (err) { antwort(400, { error: (err as Error).message }); return; }
    antwort(405, { error: 'Methode nicht erlaubt' });
  }

  /**
   * v1487 — Owner-Ansichten für die Web-App (gleiche Logik wie die App): nur die Web-Anmeldung des Owners bzw. das API-Token,
   * nie ein Gerätetoken (die Geräte haben /api/geraete/*). Projekte bleiben bei /api/projects/*.
   */
  private async handleWebOwnerAnsicht(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const antwort = (code: number, body: unknown) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (!(await this.checkAuth(req, res))) return;
    if (this.geraetIdentitaet.get(req)) { antwort(403, { error: 'nicht mit Gerätetoken' }); return; }
    if (!(await this.istOwnerAnfrage(req))) { antwort(403, { error: 'nur für den Owner' }); return; }
    const [, , , bereich, id] = url.pathname.split('/');
    const m = req.method;
    let body: Record<string, unknown> = {};
    if (m === 'POST') {
      const roh = await this.readBody(req).catch(() => '');
      if (roh.length > 20_000) { antwort(413, { error: 'zu groß' }); return; }
      try { const j = JSON.parse(roh || '{}'); if (j && typeof j === 'object' && !Array.isArray(j)) body = j as Record<string, unknown>; } catch { antwort(400, { error: 'JSON erwartet' }); return; }
    }
    if (bereich === 'hinweise') {
      if (!id && m === 'GET' && this.geraeteCallbacks?.hinweise) { const l = await this.geraeteCallbacks.hinweise(WEB_OWNER_QUELLE); antwort(l ? 200 : 503, l ? { hinweise: l } : { error: 'nicht verfügbar' }); return; }
      if (id && m === 'POST' && this.geraeteCallbacks?.hinweisEntscheiden) {
        const aktion = String(body.aktion ?? '');
        if (!HINWEIS_AKTIONEN.includes(aktion)) { antwort(400, { error: `aktion: ${HINWEIS_AKTIONEN.join(' | ')}` }); return; }
        const r = await this.geraeteCallbacks.hinweisEntscheiden(WEB_OWNER_QUELLE, id, aktion, hinweisWerte(body.werte));
        antwort(r ? (r.ok ? 200 : 409) : 503, r ?? { error: 'nicht verfügbar' }); return;
      }
      antwort(405, { error: 'Methode nicht erlaubt' }); return;
    }
    const a = await this.geraeteCallbacks?.ownerAnsichten?.(WEB_OWNER_QUELLE);
    if (!a) { antwort(503, { error: 'nicht verfügbar' }); return; }
    await this.ownerAnsichtBedienen(a, bereich ?? '', id, m, body, url, antwort);
  }

  /**
   * v1500 (D2) — Faden-Aktionen der App: POST …/abzweigen {bis?} (neuer Faden mit dem Verlauf bis dahin) und
   * POST …/aufgabe {name, auftrag, art: cron|once, wert} (geplante Aufgabe, Ergebnis in diesen Faden). Kennung `haupt` = Hauptgespräch.
   */
  private async handleGeraetFadenAktion(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const teile = url.pathname.split('/');
    const aktion = teile.pop() ?? '';
    const id = teile.pop() ?? '';
    const faden = id === 'haupt' ? null : id;
    let j: Record<string, unknown> = {};
    try { j = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { j = {}; }
    if (aktion === 'abzweigen') {
      if (!this.geraeteCallbacks?.fadenAbzweigen) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nicht verfügbar' })); return; }
      const bis = typeof j.bis === 'string' && j.bis.length <= 40 && !Number.isNaN(Date.parse(j.bis)) ? j.bis : undefined;
      const r = await this.geraeteCallbacks.fadenAbzweigen(geraet.geraetId, faden, bis);
      res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { error: 'Faden nicht gefunden' })); return;
    }
    if (!this.geraeteCallbacks?.fadenAufgabe) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nicht verfügbar' })); return; }
    const a = { name: String(j.name ?? '').trim().slice(0, 80), auftrag: String(j.auftrag ?? '').trim().slice(0, 4000), art: String(j.art ?? ''), wert: String(j.wert ?? '').trim().slice(0, 60) };
    if (!a.name || !a.auftrag || !['cron', 'once'].includes(a.art) || !a.wert) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'name, auftrag, art (cron|once) und wert nötig' })); return; }
    const r = await this.geraeteCallbacks.fadenAufgabe(geraet.geraetId, faden, a);
    res.writeHead(r.ok ? 200 : 400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r));
  }

  /**
   * v1501 (D3) — Zusammenfassung eines Fadens für die Karte der App: GET liefert die gespeicherte (mit Stand) und die offenen
   * Bestätigungen des Fadens, POST fasst neu zusammen (günstiges Modell, nur auf Klick). Kennung `haupt` = Hauptgespräch.
   */
  private async handleGeraetFadenZusammenfassung(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fadenZusammenfassung) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const id = url.pathname.split('/').slice(-2)[0] ?? '';
    const r = await this.geraeteCallbacks.fadenZusammenfassung(geraet.geraetId, id === 'haupt' ? null : id, req.method === 'POST');
    res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { error: 'Faden nicht gefunden' }));
  }

  /** v1510 (D6a) — Bewertung einer Antwort: GET Liste, POST {schluessel, wert 1|-1|0, grund?, frage?, antwort?}. */
  private async handleGeraetFadenBewertung(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fadenBewertung) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const id = url.pathname.split('/').slice(-2)[0] ?? '';
    let setzen: { schluessel: string; wert: number; grund?: string; frage?: string; antwort?: string } | undefined;
    if (req.method === 'POST') {
      let j: Record<string, unknown> = {};
      try { j = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { j = {}; }
      const schluessel = String(j.schluessel ?? '');
      if (!/^[0-9a-f]{8,64}$/.test(schluessel) || ![1, -1, 0].includes(Number(j.wert))) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'schluessel (hex) und wert (1, -1 oder 0) nötig' })); return; }
      const text = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
      setzen = { schluessel, wert: Number(j.wert), ...(text(j.grund, 600) ? { grund: text(j.grund, 600) } : {}), ...(text(j.frage, 400) ? { frage: text(j.frage, 400) } : {}), ...(text(j.antwort, 1200) ? { antwort: text(j.antwort, 1200) } : {}) };
    }
    const r = await this.geraeteCallbacks.fadenBewertung(geraet.geraetId, id === 'haupt' ? null : id, setzen);
    res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { error: 'Faden nicht gefunden' }));
  }

  /** v1510 (D6b) — Stufen mit Modell und Gründlichkeit, dazu das Modell der letzten Antwort (?faden=). */
  private async handleGeraetStufen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.stufen) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const f = url.searchParams.get('faden');
    const r = await this.geraeteCallbacks.stufen(geraet.geraetId, f && /^[a-z0-9-]{1,40}$/.test(f) ? f : null);
    res.writeHead(r ? 200 : 403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { error: 'nur Geräte des Owners' }));
  }

  /** v1504 (D4) — Lesezeichen eines Fadens: GET Liste, POST {schluessel, text, an} setzt oder entfernt eines. */
  private async handleGeraetFadenLesezeichen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fadenLesezeichen) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const id = url.pathname.split('/').slice(-2)[0] ?? '';
    let setzen: { schluessel: string; text: string; an: boolean } | undefined;
    if (req.method === 'POST') {
      let j: Record<string, unknown> = {};
      try { j = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>; } catch { j = {}; }
      const schluessel = String(j.schluessel ?? '');
      if (!/^[0-9a-f]{8,64}$/.test(schluessel) || typeof j.an !== 'boolean') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'schluessel (hex) und an (boolean) nötig' })); return; }
      setzen = { schluessel, text: String(j.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), an: j.an };
    }
    const r = await this.geraeteCallbacks.fadenLesezeichen(geraet.geraetId, id === 'haupt' ? null : id, setzen);
    res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ? { lesezeichen: r } : { error: 'Faden nicht gefunden' }));
  }

  /** v1500 (D2) — Web: Faden des Owners abzweigen (POST /api/gespraeche/:f/abzweigen {bis?}). */
  /** v1975 — Live-Zeile (Owner 28.11.): laufende Anfragen der Owner-Gespräche und Changes in Arbeit — Web (Owner) und Owner-Geräte */
  private async handleGespraecheArbeit(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    let r: { anfragen: unknown[]; changes: unknown[] } | undefined;
    if (geraet) {
      // Gerätetoken: nur Geräte des Owners (der Fragetext ist privat)
      r = this.geraeteCallbacks?.arbeitLaufend ? await this.geraeteCallbacks.arbeitLaufend(geraet.geraetId) : undefined;
    } else {
      if (!this.gespraecheFn?.arbeit) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
      r = (await this.istOwnerAnfrage(req)) ? await this.gespraecheFn.arbeit() : undefined;
    }
    if (!r) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ jetzt: new Date().toISOString(), ...r }));
  }

  private async handleGespraecheAbzweigen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.gespraecheFn?.abzweigen) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not configured' })); return; }
    if (!(await this.istOwnerAnfrage(req))) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; }
    const id = url.pathname.split('/').slice(-2)[0] ?? '';
    let bis: string | undefined;
    try { const j = JSON.parse((await this.readBody(req)) || '{}') as { bis?: unknown }; if (typeof j.bis === 'string' && !Number.isNaN(Date.parse(j.bis))) bis = j.bis; } catch { /* ohne Grenze */ }
    const r = await this.gespraecheFn.abzweigen(id === 'haupt' ? null : id, bis);
    res.writeHead(r ? 200 : 404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { error: 'Faden nicht gefunden' }));
  }

  /** v1335 — Faden umbenennen: PATCH {"titel": "…"} */
  private async handleGeraetFadenUmbenennen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fadenUmbenennen) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const faden = url.pathname.split('/').pop() ?? '';
    // v1497 — neben dem Titel auch angeheftet/archiviert
    const a = fadenAenderungLesen(await this.readBody(req).catch(() => ''));
    if (!istFaden(faden) || !a) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'faden und titel, angeheftet oder archiviert nötig' })); return; }
    const cb = this.geraeteCallbacks;
    let ok = true;
    if (a.titel) ok = await cb.fadenUmbenennen!(geraet.geraetId, faden, a.titel);
    if (ok && a.aenderung) ok = cb.fadenSetzen ? await cb.fadenSetzen(geraet.geraetId, faden, a.aenderung) : false;
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }

  private async handleGeraetFadenLoeschen(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    const geraet = this.geraetIdentitaet.get(req);
    if (!geraet || !this.geraeteCallbacks?.fadenLoeschen) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur mit Gerätetoken' })); return; }
    const faden = url.pathname.split('/').pop() ?? '';
    const ok = istFaden(faden) ? await this.geraeteCallbacks.fadenLoeschen(geraet.geraetId, faden) : false;
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }

  private async handleGeraetWiderruf(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!(await this.istOwnerAnfrage(req))) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nur der Owner' })); return; } // Phase 5 H1
    if (!this.geraeteCallbacks) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'geraete not available' })); return; }
    const id = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const ok = await this.geraeteCallbacks.widerrufe(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
  }

  private async handleLebenszeichen(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.lebenszeichenCallback) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'lebenszeichen not available' }));
      return;
    }
    const data = await this.lebenszeichenCallback();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private async handleCliUsage(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    if (!(await this.checkAuth(req, res))) return;
    if (!this.cliUsageCallback) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'cli-usage not available' }));
      return;
    }
    const daysRaw = Number(url.searchParams.get('days') ?? 0);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(daysRaw, 3650) : undefined;
    const data = await this.cliUsageCallback(days);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data ?? { totals: null }));
  }
}

/** v1399 — Unterrouten, die für Geräte-Projekte erlaubt sind (nur Projekt-Daten, nichts im Projektordner auf dem Server). */
const GERAETE_PROJEKT_ERLAUBT = new Set(['chat-history', 'open-items', 'decisions', 'health-log', 'work-stats', 'chat-actions', 'geraet', 'environments']); // v1443 B15 — Umgebungen sind Daten am Server

/**
 * v1497 — PATCH-Körper eines Fadens: {"titel"?: string, "angeheftet"?: boolean, "archiviert"?: boolean}.
 * Liefert undefined, wenn nichts Gültiges darin steht.
 */
export function fadenAenderungLesen(body: string): { titel?: string; aenderung?: { angeheftet?: boolean; archiviert?: boolean; projekt?: string | null } } | undefined {
  let j: Record<string, unknown>;
  try { j = JSON.parse(body || '{}') as Record<string, unknown>; } catch { return undefined; }
  if (!j || typeof j !== 'object') return undefined;
  const titel = typeof j.titel === 'string' && j.titel.trim() ? j.titel.trim().slice(0, 80) : undefined;
  const aenderung: { angeheftet?: boolean; archiviert?: boolean; projekt?: string | null } = {};
  if (typeof j.angeheftet === 'boolean') aenderung.angeheftet = j.angeheftet;
  if (typeof j.archiviert === 'boolean') aenderung.archiviert = j.archiviert;
  if (j.projekt === null || (typeof j.projekt === 'string' && j.projekt.trim())) aenderung.projekt = j.projekt === null ? null : String(j.projekt).trim().slice(0, 80); // v1499
  const mitAenderung = Object.keys(aenderung).length > 0;
  if (!titel && !mitAenderung) return undefined;
  return { ...(titel ? { titel } : {}), ...(mitAenderung ? { aenderung } : {}) };
}

/** Phase 5 H1 — SHA-256 (hex) des SubjectPublicKeyInfo im ersten Zertifikat einer PEM-Kette; gleiche Rechnung wie lib/spki.dart der App. */
export function spkiFingerabdruck(pem: string | Buffer): string {
  const spki = new crypto.X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(spki).digest('hex');
}
