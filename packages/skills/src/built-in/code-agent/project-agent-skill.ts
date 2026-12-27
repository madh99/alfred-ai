import type { SkillMetadata, SkillContext, SkillResult, CodeAgentDefinitionConfig, ProjectAgentsConfig } from '@alfred/types';
import { Skill } from '../../skill.js';
import type { ProjectAgentSessionRepository, ProjectAgentInterjectionRepository } from '@alfred/storage';
import type { LLMProvider } from '@alfred/llm';

/**
 * v607 D5 — strip LLM-introduced boilerplate prefixes from the goal-text.
 *
 * The v605 PromptBuilder tells the LLM "always use action='start' with a fresh
 * goal", which the LLM tends to take literally and prepend phrases like
 * "Starte einen NEUEN Projekt-Agent-Lauf für ..." to the actual project
 * description. This pollutes project-names and runbook-titles downstream.
 *
 * Strips repeatedly to handle layered prefixes. Returns the cleaned goal.
 */
export function stripGoalPrefix(goal: string): string {
  const prefixes = [
    /^Starte\s+(einen\s+)?(NEUE[NRS]?\s+)?Projekt-Agent-Lauf\s+(für|fuer)\s+/i,
    /^Bitte\s+(starte|erstelle|baue)\s+/i,
    /^Starte\s+(einen\s+)?(neuen\s+)?Project[-\s]Agent[-\s]Lauf\s+/i,
    /^Erstelle\s+(ein\s+)?(neues\s+)?Projekt\s+(für|für\s+|fuer\s+)?/i,
    /^Bitte\s+/i,
  ];
  let result = goal.trim();
  let changed = true;
  let iters = 0;
  while (changed && iters++ < 4) {
    changed = false;
    for (const re of prefixes) {
      if (re.test(result)) {
        result = result.replace(re, '').trim();
        // Strip leading quotes around the project name if any
        result = result.replace(/^["'"„"](.+?)["'"""]/, '$1').trim();
        changed = true;
      }
    }
  }
  return result.length > 0 ? result : goal.trim();
}

/** Fallback in-memory inbox (used when no DB repository is available). */
const interjectionInboxFallback = new Map<string, string[]>();

/** DB-backed interjection repository — set via setInterjectionRepo(). */
let interjectionRepo: ProjectAgentInterjectionRepository | undefined;

export function setInterjectionRepo(repo: ProjectAgentInterjectionRepository): void {
  interjectionRepo = repo;
}

/** Active runner abort controllers keyed by session ID. */
const activeAbortControllers = new Map<string, AbortController>();

/**
 * v651 — Per-Session Output-Ring-Buffer für Live-Streaming. Hält die letzten ~500
 * Output-Lines pro aktiver Session + Liste der SSE-Subscriber. Wird bei Session-Ende
 * 5min lang behalten damit Spät-Connector noch das Ende sieht, dann gelöscht.
 */
/** v782 — Strukturierter Agent-Event parallel zu Text-Lines. Frontend kann beide konsumieren. */
export interface AgentEventEntry {
  ts: number;
  /** Diskriminator für Frontend-Rendering. Common-Types: session_id, text, thinking, tool_call, tool_result, edit, shell, usage, error, progress */
  type: string;
  /** AgentEvent-Payload (alfred-skills/agent-session AgentEvent). Frontend kennt die Shape per type. */
  data: unknown;
}

interface OutputBuffer {
  lines: Array<{ ts: number; source: 'stdout' | 'stderr' | 'system'; text: string }>;
  /** v782 — strukturierte AgentEvents für Card-Rendering im Frontend. */
  events: AgentEventEntry[];
  subscribers: Set<(line: { ts: number; source: string; text: string }) => void>;
  /** v782 — separater Subscriber-Stream für AgentEvents. */
  eventSubscribers: Set<(entry: AgentEventEntry) => void>;
  endedAt?: number;
}
const outputBuffers = new Map<string, OutputBuffer>();
const OUTPUT_BUFFER_MAX_LINES = 500;
const OUTPUT_BUFFER_MAX_EVENTS = 500;
const OUTPUT_BUFFER_RETAIN_MS = 5 * 60_000;

function ensureBuffer(taskId: string): OutputBuffer {
  let buf = outputBuffers.get(taskId);
  if (!buf) {
    buf = { lines: [], events: [], subscribers: new Set(), eventSubscribers: new Set() };
    outputBuffers.set(taskId, buf);
  }
  return buf;
}

export function appendOutputLine(taskId: string, source: 'stdout' | 'stderr' | 'system', text: string): void {
  const buf = ensureBuffer(taskId);
  const entry = { ts: Date.now(), source, text: text.slice(0, 4000) };
  buf.lines.push(entry);
  if (buf.lines.length > OUTPUT_BUFFER_MAX_LINES) buf.lines.splice(0, buf.lines.length - OUTPUT_BUFFER_MAX_LINES);
  for (const sub of buf.subscribers) {
    try { sub(entry); } catch { /* dropped */ }
  }
}

/** v782 — Push einen strukturierten AgentEvent in den Buffer + an Subscriber. */
export function appendOutputEvent(taskId: string, eventType: string, data: unknown): void {
  const buf = ensureBuffer(taskId);
  const entry: AgentEventEntry = { ts: Date.now(), type: eventType, data };
  buf.events.push(entry);
  if (buf.events.length > OUTPUT_BUFFER_MAX_EVENTS) buf.events.splice(0, buf.events.length - OUTPUT_BUFFER_MAX_EVENTS);
  for (const sub of buf.eventSubscribers) {
    try { sub(entry); } catch { /* dropped */ }
  }
}

export function subscribeOutput(taskId: string, cb: (line: { ts: number; source: string; text: string }) => void): { history: Array<{ ts: number; source: string; text: string }>; unsubscribe: () => void } {
  const buf = ensureBuffer(taskId);
  buf.subscribers.add(cb);
  return {
    history: [...buf.lines],
    unsubscribe: () => { buf.subscribers.delete(cb); },
  };
}

/** v782 — Event-Stream-Subscriber. Returnt history der bisherigen Events + unsub-callback. */
export function subscribeOutputEvents(taskId: string, cb: (entry: AgentEventEntry) => void): { history: AgentEventEntry[]; unsubscribe: () => void } {
  const buf = ensureBuffer(taskId);
  buf.eventSubscribers.add(cb);
  return {
    history: [...buf.events],
    unsubscribe: () => { buf.eventSubscribers.delete(cb); },
  };
}

export function markOutputEnded(taskId: string): void {
  const buf = outputBuffers.get(taskId);
  if (!buf) return;
  buf.endedAt = Date.now();
  setTimeout(() => {
    const b = outputBuffers.get(taskId);
    if (b && b.endedAt && Date.now() - b.endedAt > OUTPUT_BUFFER_RETAIN_MS - 100) {
      outputBuffers.delete(taskId);
    }
  }, OUTPUT_BUFFER_RETAIN_MS);
}

export async function pushInterjection(taskId: string, message: string): Promise<void> {
  if (interjectionRepo) {
    await interjectionRepo.push(taskId, message);
  } else {
    const inbox = interjectionInboxFallback.get(taskId) ?? [];
    inbox.push(message);
    interjectionInboxFallback.set(taskId, inbox);
  }
}

export async function drainInterjections(taskId: string): Promise<string[]> {
  if (interjectionRepo) {
    return interjectionRepo.drain(taskId);
  }
  const messages = interjectionInboxFallback.get(taskId) ?? [];
  interjectionInboxFallback.delete(taskId);
  return messages;
}

export function registerAbortController(sessionId: string, controller: AbortController): void {
  activeAbortControllers.set(sessionId, controller);
}

export function removeAbortController(sessionId: string): void {
  activeAbortControllers.delete(sessionId);
}

/**
 * v649 — Auto-Detect für Build/Test-Commands aus dem cwd.
 * Liest package.json/Cargo.toml/pyproject.toml und mappt sinnvolle Scripts.
 * Gracefully degrades wenn nichts erkennbar.
 */
// v809 — exportiert für Unit-Tests der dev-safe Build-Command-Wahl.
export async function autoDetectBuildCommands(
  cwd: string,
  opts?: { runningSandbox?: { hostPort: number }; devSafe?: boolean },
): Promise<{ build: string[]; test: string[] } | null> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  try {
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const raw = fs.readFileSync(pkgPath, 'utf8');
      const pkg = JSON.parse(raw);
      const scripts = pkg.scripts ?? {};
      const build: string[] = [];
      const test: string[] = [];
      // v727 — Bei laufender Sandbox: NICHT `npm run build` ausführen weil das den
      // .next/-Cache des dev-servers überschreibt → dev-server crashed mit ENOENT
      // build-manifest. Stattdessen typecheck + lint + Live-HTTP-Check der Sandbox-URL
      // (200 = code rendert, 500 = code kaputt). Die Page selbst ist die Validation.
      // v809 — devSafe gilt auch bei pausierter Sandbox: der Worktree teilt
      // node_modules/.next mit dem Container, daher kein npm install + kein build.
      const sb = opts?.runningSandbox;
      const devSafe = opts?.devSafe || !!sb;
      // Install first — im Sandbox-Worktree überspringen (Container hat deps schon)
      if (!devSafe) {
        if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) build.push('pnpm install');
        else if (fs.existsSync(path.join(cwd, 'yarn.lock'))) build.push('yarn install');
        else build.push('npm install');
      }
      if (scripts.build && !devSafe) build.push('npm run build');
      if (scripts.typecheck) build.push('npm run typecheck');
      else if (scripts['type-check']) build.push('npm run type-check');
      // v810 — lint NUR im Nicht-devSafe-Pfad. `eslint --max-warnings 0` failt auf
      // pre-existing Lint-Debt → der Agent "fixt" fremde Dateien (Scope-Creep) und
      // satisfied exhaustive-deps teils mit instabilen Deps → Render-Loops/Crashes.
      // Lint ist Code-Qualität, kein "läuft die App"-Signal → nicht per-Phase blockend.
      if (scripts.lint && !devSafe) build.push('npm run lint');
      // v811 — KEIN curl-Health-Check mehr im devSafe-Pfad. Der Check hing an der
      // dev-server-Liveness (Port-Reachability), die fragil ist: next-dev crasht/
      // rekompiliert/wird neu gestartet → curl failt → Fix-Versuch, den der Agent
      // NICHT per Code-Edit beheben kann (Infra ≠ Code). typecheck ist das
      // zuverlässige per-Phase-Signal; Runtime-Validierung passiert über die Live-
      // Preview (HMR) durch den User — analog zum funktionierenden Quick-Modus.
      // (sb wird hier bewusst nicht mehr verwendet — bleibt im Signatur-Typ für
      //  Abwärtskompatibilität / explizite buildCommands-Overrides.)
      // Test commands
      // v816 — Tests wieder per-Phase aktiv, AUCH im devSafe-Pfad. Der Runner
      // führt sie via `docker exec` IM Container aus (musl-ABI passt, keine
      // Konflikte mit dem dev-server). v813 hatte sie wegen Host-ABI-Konflikt
      // ausgeschlossen → Plan-Agent sah Test-Failures nie → Merge-Gate failte
      // erst am Ende → User musste neu starten. Mit Container-Exec sieht der
      // Agent die Failures per-Phase und kann sie im Fix-Versuch-Loop beheben.
      if (scripts.test && !/^echo\s/.test(scripts.test)) test.push('npm test');
      return { build, test };
    }
    const cargoPath = path.join(cwd, 'Cargo.toml');
    if (fs.existsSync(cargoPath)) {
      return { build: ['cargo build'], test: ['cargo test'] };
    }
    const pyprojectPath = path.join(cwd, 'pyproject.toml');
    if (fs.existsSync(pyprojectPath)) {
      const raw = fs.readFileSync(pyprojectPath, 'utf8');
      const build: string[] = ['pip install -e .'];
      const test: string[] = [];
      if (/pytest/.test(raw)) test.push('pytest');
      return { build, test };
    }
    const gomod = path.join(cwd, 'go.mod');
    if (fs.existsSync(gomod)) {
      return { build: ['go build ./...'], test: ['go test ./...'] };
    }
    return null;
  } catch { return null; }
}

/**
 * v649 — Erweiterter Pre-Flight-Check: prüft Agent-Binary, Git-Identity, Disk-Space,
 * Build-Tools (npm/cargo/python). Liefert eine Liste klarer Diagnose-Strings.
 * Empty array = alles ok.
 */
export async function extendedPreflight(cwd: string, agentCommand: string): Promise<string[]> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const issues: string[] = [];

  // Agent-Binary
  try {
    const probe = spawnSync(agentCommand, ['--version'], { timeout: 3000, encoding: 'utf8' });
    if (probe.status !== 0 && !probe.stdout?.trim()) {
      issues.push(`Agent-Binary "${agentCommand}" antwortet nicht auf --version (status=${probe.status}). Vermutlich nicht installiert oder nicht im PATH.`);
    }
  } catch { issues.push(`Agent-Binary "${agentCommand}" konnte nicht ausgeführt werden.`); }

  // Git-Identity (wird vom Runner injected, hier nur Hinweis falls fehlt)
  try {
    const userName = spawnSync('git', ['-C', cwd, 'config', 'user.name'], { timeout: 2000, encoding: 'utf8' });
    if (!userName.stdout?.trim()) issues.push('Git-Identity (user.name) fehlt — Runner setzt Default "Alfred", aber globale Identity wäre besser.');
  } catch { /* skip */ }

  // Disk-Space (best effort: nur Warnung)
  try {
    const stat = fs.statfsSync(cwd);
    const freeGB = (stat.bavail * stat.bsize) / (1024 ** 3);
    if (freeGB < 0.5) issues.push(`Wenig Disk-Space im cwd: ${freeGB.toFixed(2)} GB frei. Build kann scheitern.`);
  } catch { /* statfs not always available */ }

  // Build-Tools je nach erkanntem Projekt-Typ
  if (fs.existsSync(path.join(cwd, 'package.json'))) {
    try {
      const probe = spawnSync('npm', ['--version'], { timeout: 3000, encoding: 'utf8' });
      if (probe.status !== 0) issues.push('npm nicht im PATH — kann package.json nicht installieren.');
    } catch { issues.push('npm nicht ausführbar.'); }
  }
  if (fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
    try {
      const probe = spawnSync('cargo', ['--version'], { timeout: 3000, encoding: 'utf8' });
      if (probe.status !== 0) issues.push('cargo nicht im PATH — Rust-Project kann nicht gebaut werden.');
    } catch { issues.push('cargo nicht ausführbar.'); }
  }

  return issues;
}

/** v1387 (R2) — Projekte auf einem Satelliten; Umsetzung im Gehirn (core/projekt/satellit-projekt.ts). */
export interface SatellitProjektHandler {
  start: (input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  status: (id: string) => SkillResult | Promise<SkillResult>; // v1392 mit Live-Schritten vom Gerät
  /** v1512 P2 — grund: „von Alfred gestoppt: …“ oder „vom Owner gestoppt“ (nur bei direktem Owner-Aufruf) */
  stop: (id: string, grund?: string) => Promise<SkillResult>;
  /** v1512 P1 — Folgeaufträge eines Projekts: liste, entfernen (folge_id), hoch/runter (folge_id), auto an/aus */
  folge?: (ref: string, input: Record<string, unknown>) => Promise<SkillResult>;
  /** v2034 — Autopilot eines laufenden Laufs (an: mit Owner-Bestätigung, bestaetigt = Einmal-Kennung daraus) */
  autopilot?: (ref: string, an: boolean, bestaetigt?: string) => Promise<SkillResult>;
  antwort: (id: string, nonce: string) => Promise<SkillResult>;
  weiter: (id: string) => Promise<SkillResult>;
  /** v1391 — angehaltenes Projekt fortsetzen */
  fortsetzen?: (id: string) => Promise<SkillResult>;
  /** v1398 — Projektakten: Liste, Detail, Weiterarbeiten (nur Wunschtext), Umbenennen, Archivieren */
  projekte?: () => Promise<SkillResult>;
  akte?: (ref: string) => Promise<SkillResult>;
  projektWeiter?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  umbenennen?: (ref: string, name: string) => Promise<SkillResult>;
  archivieren?: (ref: string) => Promise<SkillResult>;
  /** v2053 — Projektordner auf dem Gerät hat gewechselt (Kopie ist schon da) */
  umziehen?: (ref: string, cwd: string) => Promise<SkillResult>;
  /** v1409 R3b — Projekt-Option sudo-Sperre */
  sudoSperre?: (ref: string, an: boolean) => Promise<SkillResult>;
  /** v1455 — Etappen über Branch und Merge Request (an/aus je Projekt) */
  mergeRequests?: (ref: string, an: boolean | undefined, auto?: boolean, bestaetigt?: string) => Promise<SkillResult>; // v1514 bestaetigt = Einmal-Kennung aus der Owner-Bestätigung
  /** v1458 — Merge Request nach dem Ja des Owners zusammenführen (nur aus der Bestätigung) */
  mrZusammenfuehren?: (ref: string, input: Record<string, unknown>) => Promise<SkillResult>;
  /** v1460 — dev am Gerät (stand, einschalten, ausschalten, art, erkennen, setzen, neustart, stoppen) */
  dev?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  /** v1457 — Projekt endgültig löschen (erst Owner-Bestätigung; bestaetigt = Kennung aus der Bestätigung) */
  loeschen?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  /** v1426 — Konventionen des Projekts lesen/ändern (CHANGELOG, README, Commits, eigene Regeln) */
  konventionen?: (ref: string, input: Record<string, unknown>) => Promise<SkillResult>;
  /** v1404 — Frage zum Projekt (Claude Code nur lesend) */
  frage?: (ref: string, frage: string, context: SkillContext, anhaenge?: unknown, budgetUsd?: number) => Promise<SkillResult>; // v1498 budgetUsd nur auf Wunsch
  /** v1434 B13 — Projekt von GitLab (o. ä.) aufs Gerät holen */
  holen?: (input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  /** v1437 B14 — Deploy-Ziel, Deploy und Rollback (beide immer mit Bestätigung) */
  deployZiel?: (ref: string, input: Record<string, unknown>) => Promise<SkillResult>;
  deploy?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  rollback?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  /** v1443 B15 — Stand einer Stufe in die nächste (dev → test → prod), mit Bestätigung */
  hochstufen?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
  /** v1444 — Remote eines Geräte-Projekts setzen/anlegen/entfernen (mit Bestätigung) */
  remote?: (ref: string, input: Record<string, unknown>, context: SkillContext) => Promise<SkillResult>;
}

export class ProjectAgentSkill extends Skill {
  readonly metadata: SkillMetadata;

  private readonly agents: Map<string, CodeAgentDefinitionConfig>;
  private readonly config: ProjectAgentsConfig;
  /** Set by alfred.ts after construction — the runner that executes the loop. */
  private runner?: { run(sessionId: string, config: Record<string, unknown>, platform: string, chatId: string): Promise<void> };
  /** v615 M1 — set via alfred.ts after construction to enable project-name lookups */
  /** v856 — findByCwdAnyOwner für verifyTaskAccess Owner-Check ergänzt. */
  private projectRepo?: {
    findByCwd?(userId: string, cwd: string): Promise<{ id: string; name: string; cwd?: string } | null>;
    findByCwdAnyOwner?(cwd: string): Promise<{ id: string; name: string; userId: string; cwd?: string } | null>;
    list(userId: string, opts?: { status?: string; limit?: number }): Promise<Array<{ id: string; name: string; slug: string; cwd?: string }>>;
  };
  // v807 — UserUUID statt string. Compiler erkennt jetzt wenn ein Caller
  // ein non-UUID-Format (z.B. Telegram-ID) durchreicht — der war v798/v800/v803
  // Bug-Quelle. Branded Type aus @alfred/types/identity.
  private ownerUserId?: import('@alfred/types').UserUUID;

  /**
   * v615 M1 — wire from alfred.ts after Skill construction.
   * v807 — Type-strengthening: ownerUserId muss UserUUID sein (kein raw string).
   * Caller in alfred.ts ruft via `this.requireOwner()` / `this.tryOwner()` —
   * beide returnen garantiert UserUUID (oder werfen / undefined).
   */
  setProjectLookup(repo: typeof this.projectRepo, ownerUserId: import('@alfred/types').UserUUID | undefined): void {
    this.projectRepo = repo;
    this.ownerUserId = ownerUserId;
  }

  /** v862 — Self-Healing-Konfiguration (codeAgents.selfHealing), via setSelfHealing aus alfred.ts. */
  private selfHealingConfig?: import('./self-healing.js').SelfHealingConfig;
  setSelfHealing(cfg: import('./self-healing.js').SelfHealingConfig | undefined): void {
    this.selfHealingConfig = cfg;
  }

  /** v727 — Sandbox-Repo damit der Skill running Sandboxes erkennen + Build entsprechend anpassen kann. */
  private sandboxRepo?: {
    listByProject(projectId: string, statuses?: string[]): Promise<Array<{ id: string; worktreePath: string; hostPort: number | null; status: string; projectId: string }>>;
    getById(id: string): Promise<{ id: string; worktreePath: string; hostPort: number | null; status: string; projectId: string } | null>;
  };
  setSandboxRepo(repo: typeof this.sandboxRepo): void {
    this.sandboxRepo = repo;
  }

  constructor(
    config: ProjectAgentsConfig & { agents: CodeAgentDefinitionConfig[] },
    private readonly llm: LLMProvider,
    private readonly sessionRepo: ProjectAgentSessionRepository,
  ) {
    super();
    this.config = config;
    this.agents = new Map(config.agents.map(a => [a.name, a]));

    // v611 — Build metadata at construction so the agent-enum reflects the actually
    // configured code agents instead of hardcoded "claude-code". Before this fix the
    // LLM had no way to know other agents existed and the input-schema rejected nothing,
    // so a typoed name only failed deep in the runner with 'Unknown agent'.
    const agentNames = [...this.agents.keys()];
    const defaultAgent = agentNames[0] ?? '';
    const agentList = agentNames.length > 0 ? agentNames.join(', ') : '(none configured)';
    this.metadata = {
      name: 'project_agent',
      category: 'automation',
      description: `Autonomous MULTI-PHASE coding agent for COMPLEX work that needs a plan. Creates and develops software projects end-to-end with planning, build-validation, and commit-per-phase.

WANN DIESEN SKILL NUTZEN:
- Neues Projekt von Grund auf
- Mehrere zusammenhängende Features (3+ Schritte)
- Komplexe Refactorings über mehrere Dateien/Module
- Migrations mit Schema+Code+Tests
- Wenn der User explizit "Project-Agent" / "build a project" sagt
- Bugs in ALFRED SELBST: cwd auf die Alfred-Installation setzen — der
  Self-Healing-Redirect (v862) arbeitet automatisch im Repo-Checkout,
  erstellt einen Hotfix-Branch und liefert MR/PR zur Review. NIEMALS
  versuchen die installierte Kopie (bundle/index.js) direkt zu patchen.

WANN NICHT NUTZEN — stattdessen code_agent.run:
- Einzelner Bug-Fix in einer Datei
- Kleine Anpassung wo offensichtlich ist was zu tun ist
- Read-only Tasks (Code-Review, Dependency-Liste, Fragen beantworten)
- Wenn der Plan trivial wäre (1-2 Schritte)
- "Fix typo in X", "rename Y to Z", "increase timeout in Z" etc.

Faustregel: Wenn du selbst sagen würdest "das sind 1-2 Edits" → code_agent. Sonst project_agent.

Actions:
- start: Start a NEW project agent session. Use this whenever the user requests a new project or wants to retry after a previous session ended. Params: goal (what to build), cwd (directory), agent (which code agent to use — available: ${agentList}; default: ${defaultAgent}), buildCommands (optional, e.g. ["npm install", "npm run build"]), testCommands (optional), template (optional, e.g. "nextjs"). WICHTIG zur cwd: das ist der LOKALE Entwicklungs-Pfad auf der Alfred-Node (z.B. /home/madh/projects/<projektname>), NICHT der Deploy-Target-Pfad auf einem Remote-Host. Wenn die Deploy-Memory sagt "Projekt X läuft auf 192.168.1.96 als ubuntu" ist das der Deploy-Target, NICHT der Workspace. Für Continue-Sessions desselben Projekts: gleichen cwd wie der letzte erfolgreiche Lauf benutzen (siehe project_workspace_<projektname> Memory falls vorhanden). v1387 — Soll das Projekt auf einem GERÄT des Owners entstehen (z. B. „auf der Ubuntu-VM"): zusätzlich geraet=<Gerätename>; cwd ist dann ein freigegebenes Verzeichnis auf dem Gerät, buildCommands/testCommands sind die Abnahme je Etappe (ohne sie richtet der Lauf sie selbst ein). Status/Stopp mit der task_id sat-…. v2034 — AUTOPILOT: Ein Lauf auf einem Gerät arbeitet nach dem einen Ja zur Startkarte ohne weitere Rückfragen bis zum Ziel; fehlende Programme (Blender, Unity Hub, Rosetta …) installiert er selbst, iOS-Archive lädt Alfred ohne Xcode-Klicks zu TestFlight hoch. Nennt der Owner TestFlight, gehört es ins goal. Sagt er „du hast alle Freigaben“, „mach alles selbst“ o. ä.: NICHT ins goal schreiben, keinen neuen Lauf starten, sondern projekt_autopilot projekt=<Name> autopilot=true (stellt eine Bestätigung). Während ein Lauf arbeitet, dessen Werkzeuge nicht selbst über shell/installieren nachrüsten und keine Xcode-Fenster bedienen. v1398 — PROJEKTE AUF GERÄTEN SIND AKTEN mit Namen (z. B. „Supermarkt-Angebote“): projekte = Liste aller Projekte; projekt_akte projekt=<Name oder prj-…> = Läufe, Etappen, Commits; projekt_weiter projekt=<Name> goal=<NUR was der Owner jetzt will> = am bestehenden Projekt weiterarbeiten — Gerät, Verzeichnis, Prüfbefehle und Bestand kennt Alfred aus der Akte, NICHT nachfragen und NICHT start verwenden; projekt_umbenennen projekt=<alt> name=<neu>; projekt_umziehen projekt=<Name> cwd=<neuer Ordner> = v2053: das Projekt wurde auf dem Gerät in einen anderen Ordner KOPIERT, ab jetzt dort arbeiten (prüft den letzten Commit, kopiert und löscht selbst nichts); neue Projekte nie unter iCloud, OneDrive oder ähnlich abgeglichenen Ordnern (Mac: „Documents“, „Desktop“) anlegen, sondern im freigegebenen Ordner „Projekte“; projekt_archivieren projekt=<Name>; projekt_sudo_sperre projekt=<Name> sudo_sperre=true|false = sudo in den Claude-Code-Aufträgen des Projekts sperren/erlauben; projekt_deploy_ziel projekt=<Name> host=<Ziel> [user] [process_manager pm2|systemd|docker-compose] [runtime] [app_port] [branch] [env_stage] [stufe dev|test|prod] [auto_dev] = v1437: wohin das Projekt deployt wird (ohne Parameter anzeigen; entfernen=true löscht). projekt_deploy projekt=<Name> = Deploy auf das Ziel — IMMER mit Bestätigung des Owners, danach Nachkontrolle (Status, HTTP, Logs); bei Rot bietet Alfred den Rollback an. projekt_rollback projekt=<Name> stufe=<…> = auf den Stand vor dem letzten Deploy zurück (mit Bestätigung). v1443: je Stufe dev/test/prod ein eigenes Ziel (stufe=…); die Projektumgebung der Stufe geht als .env mit; projekt_hochstufen projekt=<Name> von=dev [nach=test] = genau den in dev grünen Stand in die nächste Stufe (mit Bestätigung). Umgebungen (ENV-Werte je Stufe) verwaltet der Skill environments (project=<Projektname>). v1444: projekt_remote projekt=<Name> repo=<https://…> | anlegen=true [name] | entfernen=true = Remote eines Geräte-Projekts ohne Remote einrichten (mit Bestätigung; danach erster Push, Push je Etappe, Deploy). Ohne Deploy-Ziel bleibt alles wie bisher. projekt_holen repo=<URL oder Server-Projekt> geraet=<Gerät> cwd=<neuer Zielordner auf dem Gerät> [name] [buildCommands/testCommands] = v1434: ein Projekt, das auf GitLab liegt, aufs Gerät holen (Remote bleibt; Token: GIT_TOKEN aus der Projektumgebung, sonst das vorhandene GitLab-Token — nur für Repos auf dessen Server); danach ein Geräte-Projekt wie jedes andere, und nach jeder abgenommenen Etappe pusht Alfred zum Remote (Projekt-Tag push-aus schaltet ab). projekt_frage projekt=<Name> frage=<Frage> = Frage zum Code/Stand an Claude Code im Nur-Lese-Modus (ändert nichts, ohne Bestätigung). v1432 — Alfred wartet auf die Antwort (bis ≈2 min) und bekommt sie als Ergebnis: erst dann antworten, nie vorher eine eigene Vermutung; Folgefragen laufen in derselben Claude-Code-Sitzung weiter. v1426 — projekt_konventionen projekt=<Name> [changelog=true|false] [readme=…] [conventional_commits=…] [regel=<neue Regel>] [regel_entfernen=<Text|Nr>] = Projektregeln für jede Etappe (ohne Parameter: anzeigen), z. B. „merk dir für X: immer Changelog führen“. Nennt der Owner beim Start einen Projektnamen, name=<Name> mitgeben.
- status: Check current status of a project agent session. Params: task_id. Returns currentPhase — if 'done' or 'failed', the session has ENDED and interject will not work; start a fresh one instead.
- interject: Send a message to a CURRENTLY RUNNING project agent (e.g. "add feature X"). Params: task_id, message. DO NOT use interject if the session is already finished/done/failed — start a new session with action='start' instead. The skill will reject interject on terminated sessions with a clear error.
- stop: Stop a running project agent. Params: task_id
- import_feature: v851.1 — Importiert ein bekanntes Feature aus einem anderen Projekt als Code-Snapshot ins target-Projekt. Params: feature_id (UUID aus Features-Library), target_cwd (wohin importieren). Snapshot landet in target_cwd/.alfred/feature-imports/<feature_id>/ mit README für den Code-Agent. Nutze diese Action wenn der Goal-Matcher Cross-Project-Treffer geliefert hat und User "übernehmen" sagt.`,
      riskLevel: 'admin',
      version: '1.0.0',
      timeoutMs: 30_000,
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['start', 'status', 'interject', 'stop', 'resume', 'import_feature', 'satellit_antwort', 'satellit_weiter', 'projekte', 'projekt_akte', 'projekt_weiter', 'projekt_umbenennen', 'projekt_archivieren', 'projekt_frage', 'projekt_sudo_sperre', 'projekt_konventionen', 'projekt_holen', 'projekt_deploy_ziel', 'projekt_deploy', 'projekt_rollback', 'projekt_hochstufen', 'projekt_remote', 'projekt_merge_requests', 'projekt_loeschen', 'projekt_mr_zusammenfuehren', 'projekt_dev', 'projekt_folgeauftraege', 'projekt_autopilot', 'projekt_umziehen'],
            description: 'Project agent action',
          },
          goal: { type: 'string', description: 'What to build (for start)' },
          cwd: { type: 'string', description: 'Working directory for the project (for start)' },
          // v1387 (R2) — Ausführungsziel Satellit
          geraet: { type: 'string', description: 'Nur wenn das Projekt auf einem GERÄT des Owners gebaut werden soll (z. B. "Ubuntu-VM"): Name des gekoppelten Geräts. Dann ist cwd ein Verzeichnis auf diesem Gerät (freigegeben, mit Schreibrecht), Claude Code baut dort Etappe für Etappe, buildCommands/testCommands sind die Abnahme je Etappe. Leer = Server (bisheriges Verhalten).' },
          budget_usd: { type: 'number', description: 'Nur wenn der Owner ein Budget nennt (beim start mit geraet oder bei projekt_frage): Kostengrenze in USD — ohne Angabe keine Grenze' },
          autopilot: { type: 'boolean', description: 'v2034 — start mit geraet und projekt_weiter: Standard true (ein Ja des Owners zur Startkarte gilt bis zum Ziel); false nur, wenn der Owner Schritt für Schritt will. Für projekt_autopilot: an (true) oder aus (false)' },
          max_stunden: { type: 'number', description: 'Nur mit geraet und nur wenn der Owner eine Zeitgrenze nennt: Stunden — ohne Angabe keine Grenze' },
          freigabe: { type: 'string', description: 'Nur intern (Bestätigung des Owners) — nie selbst setzen' },
          // v1398 — Projektakten
          projekt: { type: 'string', description: 'Für projekt_akte/projekt_weiter/projekt_umbenennen/projekt_archivieren: Projektname, wie der Owner ihn nennt, oder Kennung prj-…' },
          name: { type: 'string', description: 'Projektname: beim start mit geraet, wenn der Owner einen nennt; bei projekt_umbenennen der neue Name' },
          frage: { type: 'string', description: 'Für projekt_frage: die Frage zum Projekt' },
          host: { type: 'string', description: 'v1437 — Für projekt_deploy_ziel: Zielrechner (IP oder Name)' },
          user: { type: 'string', description: 'v1437 — Für projekt_deploy_ziel: SSH-Benutzer am Ziel (Standard root)' },
          process_manager: { type: 'string', enum: ['pm2', 'systemd', 'docker-compose'], description: 'v1437 — Für projekt_deploy_ziel' },
          runtime: { type: 'string', enum: ['node', 'python', 'static'], description: 'v1437 — Für projekt_deploy_ziel' },
          app_port: { type: 'number', description: 'v1437 — Für projekt_deploy_ziel: Port der App am Ziel (für die HTTP-Nachkontrolle)' },
          branch: { type: 'string', description: 'v1437 — Für projekt_deploy_ziel: Zweig' },
          env_stage: { type: 'string', description: 'v1437 — Für projekt_deploy_ziel: Stage der Projektumgebung, die als .env aufs Ziel geht' },
          stufe: { type: 'string', enum: ['dev', 'test', 'prod'], description: 'v1443 — Stufe für projekt_deploy_ziel/projekt_deploy/projekt_rollback (je Stufe ein eigenes Ziel)' },
          anlegen: { type: 'boolean', description: 'v1444 — Für projekt_remote: neues privates Repo auf der eigenen GitLab-Instanz anlegen (statt repo=)' },
          von: { type: 'string', enum: ['dev', 'test'], description: 'v1443 — Für projekt_hochstufen: Stufe, deren grüner Stand weitergegeben wird' },
          nach: { type: 'string', enum: ['test', 'prod'], description: 'v1443 — Für projekt_hochstufen: Zielstufe (Standard: die nächste)' },
          auto_dev: { type: 'boolean', description: 'v1437 — Für projekt_deploy_ziel: nach grüner Abnahme aller Etappen automatisch deployen (nur Stufe dev)' },
          entfernen: { type: 'boolean', description: 'v1437 — Für projekt_deploy_ziel: Ziel entfernen' },
          bestaetigt: { type: 'string', description: 'Nur intern (Bestätigung des Owners) — nie selbst setzen' },
          repo: { type: 'string', description: 'v1434 — Für projekt_holen: Repo-Adresse (https://git…/gruppe/projekt.git) oder Name eines Server-Projekts mit Repo' },
          changelog: { type: 'boolean', description: 'v1426 — Für projekt_konventionen: CHANGELOG.md bei jeder Etappe pflegen (an/aus)' },
          readme: { type: 'boolean', description: 'v1426 — Für projekt_konventionen: README.md pflegen (an/aus)' },
          conventional_commits: { type: 'boolean', description: 'v1426 — Für projekt_konventionen: Conventional Commits (an/aus)' },
          regel: { type: 'string', description: 'v1426 — Für projekt_konventionen: eigene Regel hinzufügen (z. B. „Commits auf Deutsch“)' },
          regel_entfernen: { type: 'string', description: 'v1426 — Für projekt_konventionen: Regel entfernen (Text oder Nummer)' },
          anhaenge: { type: 'array', items: { type: 'string' }, description: 'v1424 — Für projekt_frage/projekt_weiter: Dateispeicher-Schlüssel der Dateien, die der Owner mitgeschickt hat (Screenshots, Dokumente). Alfred legt sie für Claude Code ins Projekt' },
          dev_aktion: { type: 'string', enum: ['stand', 'einschalten', 'ausschalten', 'art', 'erkennen', 'setzen', 'neustart', 'stoppen', 'test_einschalten', 'test_ausschalten', 'test_aktualisieren', 'test_stoppen'], description: 'v1460 — Für projekt_dev: dev am Gerät — stand, einschalten (erkennt den Start und fragt), ausschalten, art (mit dev_art), erkennen, setzen (start/port/pruefung oder kein_dienst), neustart, stoppen; v1462 test am Gerät — test_einschalten (fragt; optional test_ordner/test_port/test_zweig), test_ausschalten, test_aktualisieren, test_stoppen' },
          test_ordner: { type: 'string', description: 'v1462 — Für test_einschalten: Ordner für test (Standard: <Projektordner>-test)' },
          test_port: { type: 'number', description: 'v1462 — Für test_einschalten: Port für test (Standard: dev-Port + 1000)' },
          test_zweig: { type: 'string', description: 'v1462 — Für test_einschalten: Zweig, aus dem test läuft (Standard: Hauptzweig)' },
          dev_art: { type: 'string', enum: ['geraet', 'host'], description: 'v1460 — Für projekt_dev art: dev am Gerät oder auf dem eigenen dev-Host' },
          start: { type: 'string', description: 'v1460 — Für projekt_dev setzen: Startbefehl im Projektordner' },
          port: { type: 'number', description: 'v1460 — Für projekt_dev setzen: Port' },
          pruefung: { type: 'string', description: 'v1460 — Für projekt_dev setzen: Prüfadresse (Pfad, z. B. /api/status)' },
          einrichten: { type: 'array', items: { type: 'string' }, description: 'v1464 — Für projekt_dev setzen: einmalige Einrichtungsbefehle für einen frischen Ordner (test), z. B. npm run browser:einrichten' },
          kein_dienst: { type: 'boolean', description: 'v1460 — Für projekt_dev setzen: das Projekt ist kein Dienst' },
          auto_zusammenfuehren: { type: 'boolean', description: 'v1458 — Für projekt_merge_requests: bei grünem Lauf automatisch zusammenführen (true) oder vorher den Owner fragen (false, Standard).' },
          lauf: { type: 'string', description: 'Nur intern (Bestätigung „zusammenführen“) — nie selbst setzen' },
          merge_requests: { type: 'boolean', description: 'v1455 — Für projekt_merge_requests: Etappen über einen eigenen Zweig und Merge Request in GitLab (true = an, false = aus). Kommentare des Owners im MR gehen in die nächste Etappe; sind alle Etappen grün, fragt Alfred vor dem Zusammenführen (außer auto_zusammenfuehren).' },
          sudo_sperre: { type: 'boolean', description: 'start mit geraet bzw. projekt_sudo_sperre: Claude Code darf in den Aufträgen dieses Projekts kein sudo verwenden (true) bzw. wieder erlauben (false). Nur, wenn der Owner es sagt.' },
          // v851.1 — import_feature params
          feature_id: { type: 'string', description: 'Feature-UUID aus Features-Library (für import_feature)' },
          target_cwd: { type: 'string', description: 'Target-Projekt-cwd wohin der Snapshot importiert wird (für import_feature)' },
          agent: agentNames.length > 0 ? {
            type: 'string',
            enum: agentNames,
            description: `Code agent to use (for start). Available: ${agentList}. Default: ${defaultAgent}. Omit to use default.`,
          } : {
            type: 'string',
            description: 'Code agent to use (for start). No agents configured.',
          },
          buildCommands: {
            type: 'array', items: { type: 'string' },
            description: 'Commands to validate build (for start). Default: ["npm install", "npm run build"]',
          },
          testCommands: {
            type: 'array', items: { type: 'string' },
            description: 'Commands to run tests (for start). Optional — wenn leer wird automatisch aus package.json detected ' +
              '(npm test für Node, cargo test für Rust, pytest für Python). NICHT überschreiben mit erfundenen Test-Runner-Flags ' +
              '(z.B. --runInBand ist Jest-only, --no-threads/--pool ist Vitest-only) wenn du den Test-Runner des Projekts nicht ' +
              'eindeutig kennst. Im Zweifel leer lassen und Auto-Detection vertrauen.',
          },
          template: { type: 'string', description: 'Project template name (for start, optional)' },
          task_id: { type: 'string', description: 'Task ID (for status/interject/stop)' },
          grund: { type: 'string', description: 'stop bei sat-Läufen: kurzer Grund (erscheint als „von Alfred gestoppt: <Grund>“).' },
          folge: { type: 'string', enum: ['liste', 'entfernen', 'hoch', 'runter', 'auto_an', 'auto_aus'], description: 'projekt_folgeauftraege: liste (Standard) zeigt die Warteschlange; entfernen/hoch/runter mit folge_id; auto_an/auto_aus = Schalter „Folgeaufträge ohne Rückfrage starten“ (Standard aus). Neue Folgeaufträge entstehen von selbst: projekt_weiter/start, während im Verzeichnis ein Lauf läuft, reiht ein.' },
          folge_id: { type: 'string', description: 'projekt_folgeauftraege: Kennung folge-… des Eintrags' },
          message: { type: 'string', description: 'Message to inject (for interject)' },
        },
        required: ['action'],
      },
    };
  }

  /** v1387 (R2) — Projekte auf einem Satelliten (eigener Ablauf im Gehirn; der Server-Runner bleibt unberührt). */
  private satellit?: SatellitProjektHandler;
  setSatellit(h: SatellitProjektHandler): void { this.satellit = h; }

  setRunner(runner: { run(sessionId: string, config: Record<string, unknown>, platform: string, chatId: string): Promise<void> }): void {
    this.runner = runner;
  }

  async execute(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const action = input.action as string;

    // v1387 (R2) — Satelliten-Projekte: nur mit geraet bzw. sat-Kennung; alles andere unverändert zum Server-Runner
    const satId = String(input.task_id ?? '');
    if (action === 'start' && typeof input.geraet === 'string' && input.geraet.trim()) {
      if (!this.satellit) return { success: false, error: 'Projekte auf Geräten sind nicht verfügbar (Geräte-Gateway fehlt)' };
      return this.satellit.start(input, context);
    }
    // v1434 B13 — Projekt von GitLab aufs Gerät holen (danach ein Geräte-Projekt wie jedes andere)
    if (action === 'projekt_holen') return this.satellit?.holen ? this.satellit.holen(input, context) : { success: false, error: 'Projekte holen ist nicht verfügbar (Geräte-Gateway fehlt)' };
    // v1398 — Projektakten
    if (['projekte', 'projekt_akte', 'projekt_weiter', 'projekt_umbenennen', 'projekt_archivieren', 'projekt_frage', 'projekt_sudo_sperre', 'projekt_konventionen', 'projekt_deploy_ziel', 'projekt_deploy', 'projekt_rollback', 'projekt_hochstufen', 'projekt_remote', 'projekt_merge_requests', 'projekt_loeschen', 'projekt_mr_zusammenfuehren', 'projekt_dev', 'projekt_folgeauftraege', 'projekt_autopilot', 'projekt_umziehen'].includes(action) || satId.startsWith('prj-')) {
      if (!this.satellit?.projekte) return { success: false, error: 'Projektakten sind nicht verfügbar' };
      const ref = String(input.projekt ?? input.task_id ?? '').trim();
      if (action === 'projekte') return this.satellit.projekte();
      if (!ref) return { success: false, error: 'projekt fehlt (Name oder prj-Kennung)' };
      if (action === 'projekt_weiter') return this.satellit.projektWeiter!(ref, input, context);
      if (action === 'projekt_umbenennen') return this.satellit.umbenennen!(ref, String(input.name ?? '').trim());
      if (action === 'projekt_umziehen') return this.satellit.umziehen ? this.satellit.umziehen(ref, String(input.cwd ?? '')) : { success: false, error: 'nicht verfügbar' }; // v2053
      if (action === 'projekt_archivieren') return this.satellit.archivieren!(ref);
      if (action === 'projekt_deploy_ziel') return this.satellit.deployZiel ? this.satellit.deployZiel(ref, input) : { success: false, error: 'nicht verfügbar' }; // v1437
      if (action === 'projekt_deploy') return this.satellit.deploy ? this.satellit.deploy(ref, input, context) : { success: false, error: 'nicht verfügbar' };
      if (action === 'projekt_remote') return this.satellit.remote ? this.satellit.remote(ref, input, context) : { success: false, error: 'nicht verfügbar' }; // v1444
      if (action === 'projekt_hochstufen') return this.satellit.hochstufen ? this.satellit.hochstufen(ref, input, context) : { success: false, error: 'nicht verfügbar' }; // v1443
      if (action === 'projekt_rollback') return this.satellit.rollback ? this.satellit.rollback(ref, input, context) : { success: false, error: 'nicht verfügbar' };
      if (action === 'projekt_konventionen') return this.satellit.konventionen ? this.satellit.konventionen(ref, input) : { success: false, error: 'nicht verfügbar' }; // v1426
      if (action === 'projekt_loeschen') return this.satellit.loeschen ? this.satellit.loeschen(ref, input, context) : { success: false, error: 'nicht verfügbar' }; // v1457
      if (action === 'projekt_merge_requests') { // v1455, v1458 auto_zusammenfuehren
        const auto = typeof input.auto_zusammenfuehren === 'boolean' ? input.auto_zusammenfuehren : undefined;
        const an = typeof input.merge_requests === 'boolean' ? input.merge_requests : auto !== undefined ? undefined : true;
        return this.satellit.mergeRequests ? this.satellit.mergeRequests(ref, an, auto, typeof input.bestaetigt === 'string' ? input.bestaetigt : undefined) : { success: false, error: 'nicht verfügbar' };
      }
      if (action === 'projekt_dev') return this.satellit.dev ? this.satellit.dev(ref, input, context) : { success: false, error: 'nicht verfügbar' }; // v1460
      if (action === 'projekt_autopilot') return this.satellit.autopilot ? this.satellit.autopilot(ref, input.autopilot !== false, typeof input.bestaetigt === 'string' ? input.bestaetigt : undefined) : { success: false, error: 'nicht verfügbar' }; // v2034
      if (action === 'projekt_folgeauftraege') return this.satellit.folge ? this.satellit.folge(ref, input) : { success: false, error: 'nicht verfügbar' }; // v1512
      if (action === 'projekt_mr_zusammenfuehren') return this.satellit.mrZusammenfuehren ? this.satellit.mrZusammenfuehren(ref, input) : { success: false, error: 'nicht verfügbar' }; // v1458 — nur aus der Bestätigung
      if (action === 'projekt_sudo_sperre') return this.satellit.sudoSperre ? this.satellit.sudoSperre(ref, input.sudo_sperre !== false) : { success: false, error: 'nicht verfügbar' };
      if (action === 'projekt_frage') return this.satellit.frage ? this.satellit.frage(ref, String(input.frage ?? input.goal ?? '').trim(), context, input.anhaenge, typeof input.budget_usd === 'number' ? input.budget_usd : undefined) : { success: false, error: 'Fragen zum Projekt sind nicht verfügbar' };
      return this.satellit.akte!(ref);
    }
    if (satId.startsWith('sat-') || action === 'satellit_antwort' || action === 'satellit_weiter') {
      if (!this.satellit) return { success: false, error: 'Projekte auf Geräten sind nicht verfügbar' };
      if (action === 'status') return this.satellit.status(satId);
      // v1512 P2 — wer stoppt: direkter Owner-Aufruf (Web-Knopf) setzt ownerDirekt; sonst hat Alfred entschieden (Grund optional)
      if (action === 'stop') return this.satellit.stop(satId, (context as { ownerDirekt?: boolean }).ownerDirekt ? 'vom Owner gestoppt' : `von Alfred gestoppt${typeof input.grund === 'string' && input.grund.trim() ? `: ${input.grund.trim().slice(0, 200)}` : ''}`);
      if (action === 'satellit_antwort') return this.satellit.antwort(satId, String(input.freigabe ?? ''));
      if (action === 'satellit_weiter') return this.satellit.weiter(satId);
      if (action === 'resume' && this.satellit.fortsetzen) return this.satellit.fortsetzen(satId); // v1391
      return { success: false, error: `Aktion ${action} gibt es für Projekte auf Geräten nicht (status, stop, resume, satellit_weiter)` };
    }

    switch (action) {
      case 'start':
        return this.startProject(input, context);
      case 'status':
        return this.getStatus(input, context);
      case 'interject':
        return this.interject(input, context);
      case 'stop':
        return this.stopProject(input, context);
      case 'resume':
        return this.resumeProject(input, context);
      case 'import_feature':
        return this.importFeature(input, context);
      default:
        return { success: false, error: `Unknown action "${action}". Use start, status, interject, stop, resume, or import_feature.` };
    }
  }

  /**
   * v851.1 — Importiert ein Feature aus der Library als Snapshot in ein
   * Target-Projekt. Nutzt den core snapshot-importer.
   */
  private async importFeature(input: Record<string, unknown>, _context: SkillContext): Promise<SkillResult> {
    const featureId = typeof input.feature_id === 'string' ? input.feature_id : '';
    const targetCwd = typeof input.target_cwd === 'string' ? input.target_cwd : '';
    if (!featureId || !targetCwd) {
      return { success: false, error: 'import_feature requires feature_id + target_cwd' };
    }
    if (!this.featuresImportProvider) {
      return { success: false, error: 'feature-import not configured (alfred startup)' };
    }
    try {
      const result = await this.featuresImportProvider(featureId, targetCwd);
      if (!result.ok) return { success: false, error: result.error ?? 'import failed' };
      const imported = result.importedFiles ?? [];
      const skipped = result.skippedPatterns ?? [];
      return {
        success: true,
        data: { snapshotDir: result.snapshotDir, importedFiles: imported, skippedPatterns: skipped },
        display: [
          `✓ Snapshot importiert: ${result.snapshotDir ?? '(unknown)'}`,
          `  ${imported.length} Files`,
          skipped.length > 0 ? `  ${skipped.length} Pattern übersprungen (no match)` : '',
          '',
          'Der Code-Agent kann nun den Snapshot lesen und an den Target-Stack adaptieren.',
        ].filter(Boolean).join('\n'),
      };
    } catch (err) {
      return { success: false, error: (err as Error).message };
    }
  }

  /** v851.1 — Wird vom Alfred-Startup verdrahtet, ruft features-repo + snapshot-importer. */
  private featuresImportProvider?: (featureId: string, targetCwd: string) => Promise<{
    ok: boolean;
    error?: string;
    snapshotDir?: string;
    importedFiles?: string[];
    skippedPatterns?: string[];
  }>;
  setFeaturesImportProvider(p: typeof this.featuresImportProvider): void { this.featuresImportProvider = p; }

  /**
   * v648 — Resume eines fehlgeschlagenen Project-Agent-Laufs.
   * Liest persisted Plan + Commits + Milestones, baut Continuation-Goal, startet neu.
   */
  private async resumeProject(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const failedTaskId = input.failed_task_id as string | undefined;
    if (!failedTaskId) return { success: false, error: 'Missing required field "failed_task_id"' };
    if (!this.runner) return { success: false, error: 'Project agent runner not configured' };

    const failed = await this.sessionRepo.getByTaskId(failedTaskId);
    if (!failed) return { success: false, error: `Session ${failedTaskId} not found` };

    // Erlaube Resume bei failed/awaiting_user/done (für "more work please")
    if (failed.currentPhase !== 'failed' && failed.currentPhase !== 'awaiting_user' && failed.currentPhase !== 'done') {
      return { success: false, error: `Session ${failedTaskId} ist in Phase '${failed.currentPhase}' — Resume nur bei failed/awaiting_user/done.` };
    }

    // Diagnose-Hint aus dem letzten Build-Output (Auth/Inactivity/etc.)
    let diagHint = '';
    if (typeof (this.sessionRepo as any).getByTaskIdWithOutput === 'function') {
      // not implemented today; leave for future
    }

    // Load persisted plan if available
    const plansRepo = (this as { plansRepoRef?: any }).plansRepoRef;
    let planSummary = '';
    if (plansRepo) {
      try {
        const phases = await plansRepo.listBySession(failed.id);
        if (phases.length > 0) {
          const done = phases.filter((p: any) => p.status === 'done').length;
          const lines = phases.map((p: any) => {
            const icon = p.status === 'done' ? '✓' : p.status === 'failed' ? '✗' : p.status === 'running' ? '◐' : '○';
            return `  ${icon} P${p.phaseIdx}: ${p.description.slice(0, 100)}`;
          }).join('\n');
          planSummary = `\n**Ursprünglicher Plan (${done}/${phases.length} erledigt)**:\n${lines}\n`;
        }
      } catch { /* skip */ }
    }

    const commits = failed.milestones.length > 0
      ? `\n**Erreichte Milestones**:\n${failed.milestones.slice(-10).map(m => `  ✓ ${m}`).join('\n')}\n`
      : '';

    const lastCommit = failed.lastCommitSha
      ? `\n**Letzter Commit**: ${failed.lastCommitSha.slice(0, 12)}`
      : '';

    const userNotes = input.notes ? `\n**User-Hinweis**: ${String(input.notes).slice(0, 800)}\n` : '';

    const continuationGoal = `FORTSETZUNG der abgebrochenen Session ${failedTaskId.slice(0, 8)}.

**Original-Ziel**:
${failed.goal.slice(0, 3000)}

**Status zum Abbruch**:
- Phase ${failed.currentIteration} (von vermutlich mehr)
- ${failed.totalFilesChanged} Dateien geändert
- Build-Status: ${failed.lastBuildPassed ? 'zuletzt grün' : 'zuletzt rot'}${lastCommit}
${planSummary}${commits}${userNotes}

**ERSTE PHASE deines neuen Plans**:
1. Untersuche den aktuellen Repo-Stand (\`git log --oneline -20\`, \`ls\`, relevante Source-Files)
2. Matched gegen das ursprüngliche Ziel: was ist bereits umgesetzt, was fehlt?
3. Wenn unklar: kurzes Audit als Markdown.

**Danach**: nur die fehlenden Teile umsetzen. Bestehende Arbeit NICHT überschreiben, KEIN Force-Push, KEIN revert von Commits. Build grün bekommen, normal committen+pushen.
`;

    // Start fresh with same cwd + agent
    // v877.2 — mentioned_item_ids der Quell-Session vererben: vorher verlor der
    // Resume die Item-Bindung → der v731-Auto-Done lief nach erfolgreichem Resume
    // ins Leere (Vorfall 12.06.: 5 P1-Items blieben open trotz Fixes+Push; Session
    // 6338c02a hatte mentioned_item_ids=NULL, Quelle 0abe8271 trug sie).
    const startInput = {
      cwd: failed.cwd,
      goal: continuationGoal,
      agent: failed.agentName,
      mentioned_item_ids: failed.mentionedItemIds,
      _resumedFromTaskId: failedTaskId, // internal marker
    };
    const result = await this.startProject(startInput, context);
    if (result.success && result.data) {
      (result.data as Record<string, unknown>).resumedFromTaskId = failedTaskId;
      result.display = `▶ Resume gestartet: neue Session ${(result.data as any).taskId?.slice(0, 8)} fortsetzend von ${failedTaskId.slice(0, 8)}.\n\n` + (result.display ?? '');
    }
    return result;
  }

  private async startProject(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const rawGoal = input.goal as string | undefined;
    let cwd = input.cwd as string | undefined;
    // v890 — Projekt-Chat-CLI-Override gewinnt über die LLM-Vermutung (input.agent).
    // Ändert NUR welche CLI läuft, nicht ob ein Project-Agent-Run das Richtige ist
    // (diese Entscheidung trifft weiterhin das LLM, indem es diese action wählt).
    const agentName = context.forcedCodeAgent || (input.agent as string) || [...this.agents.keys()][0];

    if (!rawGoal) return { success: false, error: 'Missing required field "goal"' };
    if (!cwd) return { success: false, error: 'Missing required field "cwd"' };
    if (!this.runner) return { success: false, error: 'Project agent runner not configured' };

    // v607 D5 — strip boilerplate prefixes the LLM tends to prepend (driven by
    // the v605 PromptBuilder rule "use action='start' with fresh goal"). Without
    // this, project-names + runbook-titles look like
    // "Starte einen NEUEN Projekt-Agent-Lauf für 'X' unter ..."
    // instead of just the project description.
    const goal = stripGoalPrefix(rawGoal);

    const agentDef = this.agents.get(agentName);
    if (!agentDef) {
      return { success: false, error: `Unknown agent "${agentName}". Available: ${[...this.agents.keys()].join(', ')}` };
    }

    // L4 (v604) — Smart cwd-Default: when the chosen agent runs as a different
    // (non-root) user via `sudo -u X`, a cwd under /root/ creates an unreachable
    // path (parent /root is drwx------ → traversal blocked → constant EACCES).
    // We auto-rewrite to /home/X/projects/<last-segment> and surface a hint.
    const runAsUser = (agentDef.command === 'sudo' && agentDef.argsTemplate[0] === '-u' && agentDef.argsTemplate[1])
      ? agentDef.argsTemplate[1]
      : undefined;
    let cwdRewriteHint: string | undefined;
    if (runAsUser && runAsUser !== 'root' && /^\/root(\/|$)/.test(cwd)) {
      const lastSegment = cwd.replace(/\/+$/, '').split('/').pop() || 'project';
      const newCwd = `/home/${runAsUser}/projects/${lastSegment}`;
      cwdRewriteHint = `Hinweis: cwd \`${cwd}\` wurde automatisch auf \`${newCwd}\` umgeleitet, weil Agent "${agentName}" als User "${runAsUser}" läuft und /root nicht traversierbar ist.`;
      cwd = newCwd;
    }

    // v862 — Self-Healing-Redirect: zeigt das cwd auf Alfreds EIGENE
    // Installation, wird auf den Repo-Checkout umgeleitet. Der Run arbeitet
    // dann im Source (mit Tests), pusht einen Hotfix-Branch und erstellt
    // MR/PR — statt die installierte Kopie zu patchen (flüchtig, unreviewt,
    // beim nächsten npm install überschrieben; Vorfall 10.06.2026).
    let selfHeal = false;
    let selfHealReleaseLock: (() => void) | undefined;
    let selfHealHint: string | undefined;
    {
      const { isSelfInstallPath, prepareSelfHealCheckout } = await import('./self-healing.js');
      if (isSelfInstallPath(cwd)) {
        if (!this.selfHealingConfig) {
          return {
            success: false,
            error: `cwd "${cwd}" zeigt auf Alfreds eigene Installation — dort darf nicht gearbeitet werden ` +
              `(Patches sind flüchtig und unreviewt). Self-Healing ist nicht konfiguriert: ` +
              `codeAgents.selfHealing (repoUrl, checkoutPath, baseBranch) in der Config setzen, ` +
              `dann wird automatisch im Repo-Checkout gearbeitet und ein MR/PR erstellt.`,
          };
        }
        const prep = await prepareSelfHealCheckout(this.selfHealingConfig);
        if (!prep.ok) return { success: false, error: prep.reason };
        selfHeal = true;
        selfHealReleaseLock = prep.releaseLock;
        selfHealHint = `Self-Healing-Modus: cwd \`${cwd}\` → Repo-Checkout \`${prep.checkoutPath}\` ` +
          `(Basis: origin/${prep.baseBranch}, frisch resettet). Hotfix-Branch wird erstellt, ` +
          `nach Erfolg: Push + MR/PR zur Review — KEIN Live-Patch auf die Installation.`;
        cwd = prep.checkoutPath;
      }
    }

    // v617 — Wenn ein Projekt mit GENAU diesem cwd schon existiert, ist auto-bind
    // explizit gewollt. M1 + M2 dürfen dann NICHT blocken (sonst wird der korrekte
    // Continue-Pfad blockiert nur weil irgendwo ein anderes Projekt mit ähnlichem
    // Namen existiert). Genau dieser Bug wäre bei dir aufgetreten weil 3a407ced
    // (cwd=/home/madh/projects/alpbyte-games) UND ef6f549a (cwd=/home/ubuntu/...)
    // beide existieren — ein Start mit dem korrekten /home/madh/...-cwd hätte
    // M1 fälschlich getriggert weil basename gleich.
    let exactProjectMatch: { id: string; name: string; cwd?: string } | null = null;
    if (this.projectRepo && this.ownerUserId) {
      try {
        const list = await this.projectRepo.list(this.ownerUserId, { limit: 200 });
        exactProjectMatch = list.find(p => p.cwd === cwd) ?? null;
      } catch { /* fall through */ }
    }

    // v615 M2 — Workspace-Sanity-Check: lehne cwd ab das auf ein /home/<X>/ verweist
    // wo X nicht der runAsUser ist (außer 'projects'-Subpath). Verhindert dass das LLM
    // einen Deploy-Target-Pfad wie /home/ubuntu/<project> als Workspace ansetzt
    // und der Agent damit ein paralleles, isoliertes Verzeichnis auf der Alfred-Node
    // anlegt (so passiert am 2026-05-20 mit alpbyte-games auf /home/ubuntu/...).
    // v617: skip wenn ein bestehendes Projekt diesen cwd schon registriert hat
    // (= war offensichtlich gewollt, blockieren wäre Regression).
    if (!exactProjectMatch && runAsUser && /^\/home\/([^/]+)\//.test(cwd)) {
      const m = cwd.match(/^\/home\/([^/]+)\//);
      const cwdHomeUser = m?.[1];
      if (cwdHomeUser && cwdHomeUser !== runAsUser) {
        return {
          success: false,
          error: `cwd "${cwd}" verweist auf das Home-Verzeichnis von User "${cwdHomeUser}", aber Agent "${agentName}" läuft als "${runAsUser}". ` +
            `Das ist meistens eine Verwechslung von Deploy-Target-Pfad mit lokalem Dev-Workspace. ` +
            `Wahrscheinlich gemeint: /home/${runAsUser}/projects/${cwd.split('/').pop() || 'project'} ` +
            `(oder explizit bestätigen falls wirklich gewollt).`,
        };
      }
    }

    // v615 M1 — Project-Name-Lookup BEFORE accepting the supplied cwd: if a Project
    // with a similar name already exists at a DIFFERENT cwd, reject this start.
    // v617: skip wenn ein Projekt mit EXAKT diesem cwd existiert (auto-bind nimmt es)
    // Catches the alpbyte-games / /home/ubuntu/ vs /home/madh/projects/ confusion
    // from 2026-05-20 where the LLM picked the deploy-target path as workspace.
    if (!exactProjectMatch && this.projectRepo && this.ownerUserId) {
      try {
        const lastSegment = cwd.replace(/\/+$/, '').split('/').pop() ?? '';
        const lastSegmentNorm = lastSegment.toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (lastSegmentNorm.length >= 3) {
          const allProjects = await this.projectRepo.list(this.ownerUserId, { status: 'active', limit: 100 });
          const conflict = allProjects.find(p => {
            if (!p.cwd) return false;
            if (p.cwd === cwd) return false; // exact match → not a conflict (defensive double-check)
            const projLast = p.cwd.replace(/\/+$/, '').split('/').pop() ?? '';
            return projLast.toLowerCase().replace(/[^a-z0-9-]/g, '') === lastSegmentNorm
              || p.name.toLowerCase().replace(/[^a-z0-9-]/g, '').includes(lastSegmentNorm)
              || p.slug.toLowerCase().includes(lastSegmentNorm);
          });
          if (conflict && conflict.cwd) {
            return {
              success: false,
              error: `Es gibt bereits ein Projekt "${conflict.name.slice(0, 80)}" mit cwd \`${conflict.cwd}\`. ` +
                `Du hast cwd \`${cwd}\` angegeben — meintest du den bestehenden Pfad? ` +
                `Falls ja: action=start nochmal mit cwd=\`${conflict.cwd}\`. ` +
                `Falls wirklich neuer Workspace gewünscht: rename des cwd-Basenames (z.B. ${lastSegment}-v2) und erneut versuchen.`,
              data: { existing_project_cwd: conflict.cwd, supplied_cwd: cwd, existing_project_name: conflict.name },
            };
          }
        }
      } catch { /* non-critical — fall through to existing checks */ }
    }

    // Check if a session is already running for this cwd
    const existing = await this.sessionRepo.findActiveByCwd(cwd);
    if (existing) {
      return {
        success: false,
        error: `In "${cwd}" läuft bereits ein Project Agent (Task: ${existing.taskId}, Phase: ${existing.currentPhase}). ` +
          `Stoppe ihn zuerst mit action=stop, task_id=${existing.taskId}.`,
      };
    }

    // v605 M6 / v608 F7 — surface any previous (completed/failed) sessions for
    // the same cwd as informational hint. Not a blocker — but the new attempt
    // SHOULD know whether the last build passed, what milestones were reached
    // and which commit was the last good state.
    let previousAttemptHint: string | undefined;
    try {
      const history = await this.sessionRepo.getHistoryByCwd(cwd);
      if (history.length > 0) {
        const lines = history.slice(0, 3).map((h, i) => {
          const buildIcon = h.lastBuildPassed ? '✅ build ok' : '🔴 build broken';
          const phaseIcon = h.phase === 'done' ? '✓ done' : '✗ failed';
          const sha = h.lastCommitSha ? ` @ ${h.lastCommitSha.slice(0, 8)}` : '';
          const ms = h.milestones.length > 0 ? ` — ${h.milestones.slice(-2).join(' · ')}` : '';
          return `  ${i + 1}. [${phaseIcon}, ${buildIcon}${sha}] ${h.goal.slice(0, 80)}${ms}`;
        });
        previousAttemptHint = `Vorherige Versuche in diesem Verzeichnis:\n${lines.join('\n')}\n\nDie neue Session läuft frisch. Build-Status der letzten Sessions bitte beachten.`;
      }
    } catch { /* non-critical */ }

    // v649 — Extended Pre-Flight (Agent-Binary, Git-Identity, Disk-Space, Build-Tools)
    let preflightWarnings: string[] = [];
    try {
      // Resolve binary from agentDef (sudo wrapper aside)
      let probeCmd = agentDef.command;
      if (agentDef.command === 'sudo' && Array.isArray(agentDef.argsTemplate)) {
        const sudoArgs = [...agentDef.argsTemplate];
        let i = 0;
        while (i < sudoArgs.length && sudoArgs[i].startsWith('-')) {
          if (sudoArgs[i] === '-u' || sudoArgs[i] === '--user') { i += 2; continue; }
          i += 1;
        }
        if (i < sudoArgs.length) probeCmd = sudoArgs[i];
      }
      preflightWarnings = await extendedPreflight(cwd, probeCmd);
    } catch { /* non-critical */ }

    // Resolve build/test commands from input, template, or defaults
    const template = this.config.templates?.find(t => t.name === input.template);

    // v727 — Wenn eine running Sandbox für dieses Project existiert: Build-Detection so
    // anpassen dass `npm run build` (next build) NICHT ausgeführt wird (würde den
    // .next/-Cache des dev-servers killen → page rendert 500). Stattdessen HTTP-200-Check
    // gegen die Sandbox-URL als runtime-Validation.
    let runningSandbox: { hostPort: number } | undefined;
    let inSandboxWorktree = false; // v809 — true wenn der Run in einer Sandbox läuft (running ODER paused)
    let sandboxValidationHint: string | undefined;

    // v809 — Primär: präziser Lookup via sandbox_id (der Sandbox-Chat übergibt sie).
    // Vorher scheiterte die cwd-startsWith-Heuristik weil der Worktree-Pfad
    // (/mnt/cluster-projects/sandbox-worktrees/...) NIE mit project.cwd
    // (/home/madh/projects/...) matcht → v727-Schutz feuerte nicht → destruktiver
    // `npm run build` killte das .next des Container-dev-servers → Fix-Versuch.
    const sandboxIdForDetect = (input.sandbox_id as string | undefined) ?? (input.sandboxId as string | undefined);
    if (this.sandboxRepo && sandboxIdForDetect) {
      try {
        const sb = await this.sandboxRepo.getById(sandboxIdForDetect);
        if (sb) {
          inSandboxWorktree = true;
          if (sb.status === 'running' && typeof sb.hostPort === 'number' && sb.hostPort > 0) {
            runningSandbox = { hostPort: sb.hostPort };
            sandboxValidationHint = `Sandbox läuft (port ${sb.hostPort}) — Build durch HTTP-Health-Check ersetzt, dev-server bleibt intakt.`;
          } else {
            sandboxValidationHint = `Sandbox-Worktree erkannt (status=${sb.status}) — destruktiver \`npm run build\` übersprungen (nur typecheck/lint).`;
          }
        }
      } catch { /* non-critical */ }
    }

    // Fallback: cwd-Heuristik (für ProjectChat/Telegram OHNE sandbox_id — dort korrekt).
    if (!inSandboxWorktree && this.sandboxRepo && this.projectRepo && this.ownerUserId) {
      try {
        // cwd ist entweder Original-Project-cwd ODER worktree-path einer Sandbox
        const projects = await this.projectRepo.list(this.ownerUserId);
        const proj = projects.find(p => p.cwd === cwd) ?? projects.find(p => p.cwd && cwd.startsWith(p.cwd));
        if (proj) {
          const running = await this.sandboxRepo.listByProject(proj.id, ['running']);
          const live = running.find(s => typeof s.hostPort === 'number' && s.hostPort > 0);
          if (live && typeof live.hostPort === 'number') {
            runningSandbox = { hostPort: live.hostPort };
            inSandboxWorktree = true;
            sandboxValidationHint = `Live-Sandbox erkannt (port ${live.hostPort}) — Build-Step durch HTTP-Health-Check ersetzt damit der dev-server intakt bleibt.`;
          }
        }
      } catch { /* non-critical */ }
    }

    // v649 — Auto-Test-Discovery aus package.json/Cargo.toml/pyproject.toml
    // v727 — runningSandbox-info weiterreichen für dev-safe Command-Wahl
    const autoDetected = await autoDetectBuildCommands(cwd, { runningSandbox, devSafe: inSandboxWorktree }).catch(() => null);
    const buildCommands = (input.buildCommands as string[])
      ?? template?.buildCommands
      ?? autoDetected?.build
      ?? ['npm install', 'npm run build'];
    let testCommands = (input.testCommands as string[])
      ?? template?.testCommands
      ?? autoDetected?.test
      ?? [];

    // v854 — Test-Runner-Sanitization: Pipeline-LLMs erfanden Jest-Flags
    // (--runInBand) für Vitest-Projekte. testCommands sind in der Session-Config
    // frozen — der Fix-Loop-Agent kann sie nicht korrigieren. Wir strippen
    // inkompatible Cross-Runner-Flags hier einmal beim Start mit silent-strip
    // + Log-Eintrag. Wenn der Runner nicht erkennbar ist: durchlassen.
    let testCommandSanitizationHint: string | undefined;
    if (testCommands.length > 0) {
      try {
        const { detectTestRunner, sanitizeTestCommands } = await import('./test-runner-detect.js');
        const runner = await detectTestRunner(cwd);
        const sanit = sanitizeTestCommands(testCommands, runner);
        if (sanit.strippedFlags.length > 0) {
          const stripped = sanit.strippedFlags.flatMap(s => s.flags);
          testCommands = sanit.testCommands;
          testCommandSanitizationHint =
            `Test-Runner "${runner}" erkannt. Inkompatible Cross-Runner-Flags entfernt: ${stripped.join(', ')}. ` +
            `Falls diese Flags absichtlich gesetzt waren, korrigiere testCommands in der nächsten start-Anfrage.`;
          console.warn('[project-agent] v854 test-runner sanitization:', {
            runner,
            stripped: sanit.strippedFlags,
          });
        }
      } catch (err) {
        // Detection oder Sanitization fehlgeschlagen → bestehendes Verhalten
        // (unveränderte testCommands durchlassen). Niemals den Start blockieren
        // weil die Validation kaputt ist.
        console.warn('[project-agent] v854 test-runner detect failed (non-critical):', err);
      }
    }

    // Create session tracking
    // v721 — sandbox_id durchreichen damit Interactive-Chat-Tasks zum Original-Project binden
    // v731 — mentioned_item_ids persistieren für Auto-Done-Mark im Completion-Callback
    const mentionedItemIds = Array.isArray(input.mentioned_item_ids)
      ? (input.mentioned_item_ids as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 50)
      : undefined;
    const session = await this.sessionRepo.create({
      taskId: crypto.randomUUID(),
      goal,
      cwd,
      agentName,
      resumedFromTaskId: input._resumedFromTaskId as string | undefined,
      sandboxId: (input.sandbox_id as string | undefined) ?? (input.sandboxId as string | undefined),
      mentionedItemIds,
    });

    const config = {
      goal, cwd, agentName, buildCommands, testCommands,
      maxDurationHours: this.config.defaultMaxDurationHours ?? 8,
      maxFixAttempts: this.config.maxFixAttemptsPerIteration ?? 3,
      buildTimeoutMs: this.config.buildCommandTimeoutMs ?? 600_000, // v877.1
      // v650 — opt-in flags
      // v862 — selfHeal erzwingt branchPerSession (Hotfix-Branch ist Pflicht im Self-Healing)
      branchPerSession: selfHeal || input.branchPerSession === true || input.branch_per_session === true,
      confirmPlan: input.confirmPlan === true || input.confirm_plan === true,
      // v652 — Auto-Resume opt-in
      autoResume: input.autoResume === true || input.auto_resume === true,
      // v862 — Self-Healing: Runner erstellt nach Erfolg MR/PR + released den Checkout-Lock.
      // selfHealBaseBranch ist das MR-Ziel — NICHT forge.baseBranch (das zeigt bei
      // Multi-Projekt-Setups auf den Default-Branch der USER-Projekte, z.B. master).
      selfHeal,
      selfHealReleaseLock,
      selfHealBaseBranch: selfHeal ? this.selfHealingConfig?.baseBranch : undefined,
      // v866 — auslösender User für CLI-Usage-Tracking + Session-Start-Attach
      // (masterUserId bevorzugt — cli_agent_runs.user_id ist die users.id)
      userId: context.masterUserId ?? context.userId,
    };

    // v890 — Vermerk zur CLI-Auflösung (Ausweichen/auto) sichtbar machen, sobald
    // der Lauf wirklich startet (nicht eager, sonst Hinweis ohne Run).
    if (context.forcedCodeAgent && context.forcedCodeAgentNote) {
      try { context.onProgress?.(`🔀 CLI: ${agentName} — ${context.forcedCodeAgentNote}`); } catch { /* best effort */ }
    }

    // Fire-and-forget: start the runner loop asynchronously
    this.runner.run(session.taskId, config, context.platform, context.chatId).catch((err) => {
      console.error('[project-agent] Runner failed:', err);
      // v862 — Lock auch bei Runner-Crash freigeben
      try { selfHealReleaseLock?.(); } catch { /* best effort */ }
    });

    return {
      success: true,
      data: { taskId: session.taskId, goal, cwd, agentName, buildCommands, testCommands, cwdRewriteHint, previousAttemptHint, preflightWarnings, sandboxValidationHint, testCommandSanitizationHint, selfHeal },
      display: `🚀 Project Agent gestartet (${session.taskId})\n` +
        `Ziel: ${goal}\n` +
        `Verzeichnis: ${cwd}\n` +
        `Agent: ${agentName}\n` +
        `Build: ${buildCommands.join(' && ')}\n` +
        (selfHealHint ? `\n🩺 ${selfHealHint}\n` : '') +
        (autoDetected ? `🔎 Auto-Detect: ${autoDetected.build.length} Build- + ${autoDetected.test.length} Test-Commands erkannt.\n` : '') +
        (testCommandSanitizationHint ? `\n🧹 ${testCommandSanitizationHint}\n` : '') +
        (sandboxValidationHint ? `\n🌐 ${sandboxValidationHint}\n` : '') +
        (cwdRewriteHint ? `\n⚠️ ${cwdRewriteHint}\n` : '') +
        (previousAttemptHint ? `\nℹ️ ${previousAttemptHint}\n` : '') +
        (preflightWarnings.length > 0 ? `\n⚠️ Pre-Flight-Warnungen:\n${preflightWarnings.map(w => `  - ${w}`).join('\n')}\n` : '') +
        `Fortschritt wird via Chat gemeldet.`,
    };
  }

  /**
   * Verify the caller owns or is admin for this task.
   *
   * v856 — bisheriger chatId-Check war broken:
   * `(session as any).chatId` war IMMER undefined weil das DB-Schema von
   * `project_agent_sessions` nie eine chat_id-Spalte hatte (auch keine Migration
   * je dazu gemacht). Der `as any`-Cast hat den Compiler stumm gehalten, zur
   * Laufzeit war die Prüfung immer `undefined !== "project:XXX"` → false →
   * nur noch userRole==='admin' rettete den Aufruf. Bei Non-Admin-Ownern wurde
   * jeder `status`/`interject`/`stop`-Call mit "Task ... nicht gefunden oder
   * keine Berechtigung." abgewiesen, obwohl die Session existiert UND der
   * Caller der Projekt-Eigentümer ist. Logs vom 08.06. zeigen 4× exakt diesen
   * Pattern (LLM ruft status → fail → fallback auf start → unnötige Plan-LLM-Calls).
   *
   * Neuer Pfad (3 Erlaubnis-Quellen, in Reihenfolge geprüft):
   *   1. Admin-Bypass: context.userRole === 'admin' → access granted
   *   2. Owner-Match via session.cwd → projectRepo.findByCwdAnyOwner →
   *      project.userId === context.masterUserId → access granted
   *   3. Single-User-Setup-Fallback: context.masterUserId === ownerUserId
   *      (this.ownerUserId stammt aus alfred.ts setProjectLookup-Injection)
   *
   * Verweigert (returnt null) bei:
   *   - Session existiert nicht
   *   - User ist nicht Admin, nicht Projekt-Owner, nicht Single-User-Owner
   *   - context.masterUserId fehlt UND kein Admin (z.B. unauthenticated)
   */
  private async verifyTaskAccess(taskId: string, context: SkillContext): Promise<import('@alfred/storage').ProjectAgentSession | null> {
    const session = await this.sessionRepo.getByTaskId(taskId);
    if (!session) return null;

    // 1. Admin: immer erlaubt
    if (context.userRole === 'admin') return session;

    const callerMasterId = context.masterUserId;

    // 2. Owner-Match via cwd → project → owner-user_id
    if (callerMasterId && this.projectRepo?.findByCwdAnyOwner && session.cwd) {
      try {
        const proj = await this.projectRepo.findByCwdAnyOwner(session.cwd);
        if (proj?.userId === callerMasterId) return session;
      } catch { /* DB-Fehler darf den Access-Check nicht silent verbieten — fall through */ }
    }

    // 3. Single-User-Setup Fallback: ownerUserId wurde via setProjectLookup gesetzt
    if (callerMasterId && this.ownerUserId && callerMasterId === (this.ownerUserId as unknown as string)) {
      return session;
    }

    return null;
  }

  private async getStatus(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const taskId = input.task_id as string | undefined;
    if (!taskId) return { success: false, error: 'Missing "task_id"' };

    const session = await this.verifyTaskAccess(taskId, context);
    if (!session) return { success: false, error: `Task "${taskId}" nicht gefunden oder keine Berechtigung.` };

    // v605 M4 — explicit "session ended" hint when phase is terminal
    const isTerminal = session.currentPhase === 'done' || session.currentPhase === 'failed';
    const terminalHint = isTerminal
      ? `\n\n⚠️ **Diese Session ist ABGESCHLOSSEN** (phase: ${session.currentPhase}). ` +
        `Interject hat hier keine Wirkung. Für neue Arbeit: \`project_agent action='start'\` mit neuem Goal.`
      : '';
    return {
      success: true,
      data: { ...session, terminated: isTerminal },
      display: `📊 Project Agent Status (${taskId})\n` +
        `Phase: ${session.currentPhase}${isTerminal ? ' (TERMINATED)' : ''}\n` +
        `Iteration: ${session.currentIteration}\n` +
        `Dateien geändert: ${session.totalFilesChanged}\n` +
        `Letzter Build: ${session.lastBuildPassed ? '✅ passed' : '❌ failed'}\n` +
        `Letzter Commit: ${session.lastCommitSha ?? '—'}\n` +
        (session.milestones.length > 0 ? `Milestones: ${session.milestones.join(', ')}` : '') +
        terminalHint,
    };
  }

  private async interject(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const taskId = input.task_id as string | undefined;
    const message = input.message as string | undefined;
    if (!taskId) return { success: false, error: 'Missing "task_id"' };
    if (!message) return { success: false, error: 'Missing "message"' };

    const session = await this.verifyTaskAccess(taskId, context);
    if (!session) return { success: false, error: `Task "${taskId}" nicht gefunden oder keine Berechtigung.` };

    // v605 M1 — reject interjections to terminated sessions. Previously the
    // alfred-hallucination "ich habe nachgereicht" happened because interject
    // returned success on completed sessions, leaving messages in an
    // orphan-inbox that no runner ever drained.
    const terminal = session.currentPhase === 'done' || session.currentPhase === 'failed';
    if (terminal) {
      return {
        success: false,
        error: `Project-Agent-Session ${taskId} ist bereits beendet (phase: ${session.currentPhase}). ` +
          `Interject geht nur an LAUFENDE Sessions. Starte eine NEUE Session mit action='start' und neuem Goal.`,
        data: { taskId, sessionPhase: session.currentPhase, terminated: true },
      };
    }

    await pushInterjection(taskId, message);
    return {
      success: true,
      data: { taskId, message },
      display: `📝 Nachricht eingereiht für Project Agent (${taskId}). Wird in der nächsten Iteration berücksichtigt.`,
    };
  }

  private async stopProject(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const taskId = input.task_id as string | undefined;
    if (!taskId) return { success: false, error: 'Missing "task_id"' };

    const session = await this.verifyTaskAccess(taskId, context);
    if (!session) return { success: false, error: `Task "${taskId}" nicht gefunden oder keine Berechtigung.` };

    // Push stop signal to inbox
    await pushInterjection(taskId, '__STOP__');
    // Also abort via controller if available
    const controller = activeAbortControllers.get(taskId);
    if (controller) controller.abort();

    return {
      success: true,
      data: { taskId, stopped: true },
      display: `⏹ Stop-Signal gesendet an Project Agent (${taskId}). Agent wird nach dem aktuellen Schritt sauber beendet.`,
    };
  }
}
