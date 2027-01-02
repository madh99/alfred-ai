<p align="center">
  <img src="https://img.shields.io/badge/version-0.19.0--jarvis.2077-blue" alt="Version">
  <img src="https://img.shields.io/badge/node-%3E%3D20-green" alt="Node">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
  <img src="https://img.shields.io/badge/typescript-5.7+-blue" alt="TypeScript">
</p>

<pre align="center">
 █████╗ ██╗     ███████╗██████╗ ███████╗██████╗
██╔══██╗██║     ██╔════╝██╔══██╗██╔════╝██╔══██╗
███████║██║     █████╗  ██████╔╝█████╗  ██║  ██║
██╔══██║██║     ██╔══╝  ██╔══██╗██╔══╝  ██║  ██║
██║  ██║███████╗██║     ██║  ██║███████╗██████╔╝
╚═╝  ╚═╝╚══════╝╚═╝     ╚═╝  ╚═╝╚══════╝╚═════╝
</pre>

<p align="center">
  <strong>Self-hosted AI assistant and infrastructure operator — chat apps, desktop & iPhone app, HTTP API</strong>
</p>

<p align="center">
  Alfred is a self-hosted AI assistant that connects to Telegram, Discord, WhatsApp, Matrix, Signal, and Microsoft Teams simultaneously — plus native apps for Windows, macOS, Linux and iOS, a web admin UI and an HTTP API. It remembers who you are across platforms, learns from every conversation, thinks proactively about your life, and executes real-world tasks through 90+ skills — from managing your BMW to controlling your smart home to planning your week. For your infrastructure it works like a careful operator: every change is planned as explicit steps, independently reviewed, approved by you, executed deterministically and rolled back on request.
</p>

---

## Why Alfred?

I built Alfred because I wanted a single AI assistant I could reach from any messaging app — without losing context when switching between them.

- **Cross-Platform Identity** — Link your accounts across Telegram, Matrix, Discord, WhatsApp, and Signal. Alfred recognizes you as the same person. Memories, preferences, and conversation context carry over.
- **Persistent Memory + Knowledge Graph** — Automatically extracts and stores facts, preferences, and context from conversations. Builds a Knowledge Graph with entities, relations, and cross-domain connections. Semantic search via pgvector embeddings. Memory consolidation via LLM-based dreaming.
- **Proactive Reasoning** — Thinks autonomously every 30 minutes. Analyzes 20+ data sources (calendar, email, BMW, smart home, weather, energy prices, CMDB). Proposes actions, creates multi-step plans, detects conflicts.
- **Autonomous Planning** — Recognizes complex scenarios (trip + charging + weather + logistics) and creates executable multi-step plans. You approve the plan with its concrete steps, Alfred runs it and asks again at checkpoints.
- **90+ Skills** — Goes beyond chat. Manages infrastructure (Proxmox, UniFi, MikroTik, Home Assistant, Docker), vehicles (BMW CarData + MQTT), backup systems (Commvault, System Backup), CMDB/ITSM, emails, calendars, code agents, and more.
- **Safe Infrastructure Operations** — ITSM with incidents, problems and change requests. Changes are step plans with checks and rollback paths, reviewed by a second model for high-risk work, bound to your approval by fingerprint, and executed without an LLM in the loop. Remote access, Windows/AD/SQL Server/PKI building blocks and vulnerability scanning all feed into the same change process.
- **Apps & Devices** — Desktop app (Windows, macOS, Linux) and iPhone app with threads, voice and custom wake word. A satellite service on each PC lets Alfred see and operate the device through signed commands and run Claude Code jobs locally.
- **Any LLM** — Works with Claude, GPT-6, Gemini, Mistral, Ollama, or any OpenAI-compatible endpoint. Different models can be assigned to different task tiers. Runs fully local if needed.
- **Self-Hosted** — All data stays on your machine. SQLite for single-instance, PostgreSQL + Redis + MinIO for HA cluster. No cloud dependency, no telemetry.

---

## Features

### Messaging Platforms

| Platform | Library | Features |
|----------|---------|----------|
| **Telegram** | grammy | Text, voice, images, files, inline keyboards, message editing |
| **Discord** | discord.js | Text, embeds, files, reactions |
| **WhatsApp** | baileys | Text, images, files, voice |
| **Matrix** | matrix-bot-sdk | Text, images, files, voice, end-to-end encryption capable |
| **Signal** | signal-cli REST | Text, attachments |
| **Microsoft Teams** | Bot Framework | Text, adaptive cards, proactive messaging, cluster-aware |
| **HTTP API** | built-in | REST + SSE streaming, CORS-ready for web UIs |
| **CLI** | built-in | Interactive terminal, auto-connects to running server |

### LLM Providers

| Provider | Models | API Key Required |
|----------|--------|:---:|
| **Anthropic** | Claude Fable 5.2, Opus 5.6, Sonnet 5.6, Haiku 5.5 (and earlier generations) | Yes |
| **OpenAI** | GPT-6.3 Astra, GPT-6.2 Sol/Astra, GPT-6.1 Terra, GPT-6 Luna, GPT-5.x | Yes |
| **Google** | Gemini 3.8 Flash, Gemini 3.1 Pro, Gemini 3.5 Flash-Lite | Yes |
| **Mistral** | Mistral 5 Flash/Nano, Large 4, Medium 3.5, Small, Magistral, Codestral | Yes |
| **OpenRouter** | 200+ models via unified API | Yes |
| **Ollama** | Llama, Mistral, Phi, any local model | No |
| **Open WebUI** | Any OpenAI-compatible endpoint | Configurable |

**Multi-Model Routing** — Configure different models for different tasks:

```yaml
llm:
  default:
    provider: anthropic
    model: claude-sonnet-5-6
  strong:
    provider: anthropic
    model: claude-opus-5-6
  fast:
    provider: anthropic
    model: claude-haiku-5-5
  ultra:                 # only on explicit request, change cross-checks or after you confirm an offered escalation
    provider: anthropic
    model: claude-fable-5-2
  ultra_fallback:        # optional: takes over when ultra fails or is not configured
    provider: openai
    model: gpt-6.3-astra
  fallback:              # emergency provider, used only when the regular tiers fail
    provider: mistral
    model: mistral-large-latest
  local:
    provider: ollama
    model: llama3.2
```

Failover is automatic: `ultra` → `ultra_fallback` → `strong` → `default` → … → `fallback`. Every request that did not run on `ultra` is reported. If a provider rejects a request on usage-policy grounds, one other provider gets the same request; if that one declines too, Alfred stops. Each tier can also be set via environment variables (`ALFRED_LLM_<TIER>_PROVIDER`, `_MODEL`, `_API_KEY`, e.g. `ALFRED_LLM_ULTRA_FALLBACK_MODEL`).

### Mistral AI Dienste (optional)

Alfred kann Mistral AI Dienste unabhängig vom Haupt-LLM-Provider nutzen — z.B. Claude als Haupt-LLM + Mistral für OCR und Moderation:

| Dienst | Modell | ENV-Variable | Beschreibung |
|---|---|---|---|
| API-Key | — | `ALFRED_MISTRAL_API_KEY` | Eigenständiger Key für alle Mistral-Dienste |
| Embeddings | `mistral-embed` | `ALFRED_LLM_EMBEDDINGS_PROVIDER=mistral` | Semantic Memory Search |
| OCR | `mistral-ocr-latest` | Automatisch bei Mistral-Key | PDF/Bild → strukturierter Markdown (Handschrift, Tabellen, Rechnungen) |
| STT | `voxtral-small-transcribe-3-1` | `ALFRED_STT_PROVIDER=mistral`, optional `ALFRED_STT_MODEL` | Voice-Messages → Text |
| TTS | `voxtral-mini-tts-3-1` | `ALFRED_TTS_PROVIDER=mistral`, optional `ALFRED_TTS_MODEL` | Text → Sprache, Voice Cloning |
| Voice Cloning | `voxtral-mini-tts-3-1` | `ALFRED_VOICE_MANAGEMENT=true` | Eigene Stimmen aus Audio-Samples erstellen |
| Moderation | `mistral-moderation-latest` | `ALFRED_MODERATION_ENABLED=true` | Content-Safety für Input + Output |
| Sonos-Durchsagen | TTS + Sonos | `ALFRED_TTS_VOICE_ID=<voice-id>` | TTS-Audio direkt auf Sonos abspielen |

Kein Dienst ist eine Pflicht-Abhängigkeit. Alfred funktioniert ohne Mistral-Key wie bisher. Der Key wird automatisch an alle Dienste weitergereicht wenn deren Provider auf `mistral` steht.

### Built-in Skills (90+)

Alfred exposes capabilities as **skills** — tools the LLM can call autonomously based on your request.

| Category | Skills | Description |
|----------|--------|-------------|
| **Memory** | `memory`, `note`, `profile` | Persistent storage, recall, semantic search (pgvector). Memory consolidation (LLM-based dreaming), temporal decay, embedding cleanup. Entity/fact protection, connection-memories, insight-preference learning |
| **Communication** | `email`, `cross_platform`, `delegate` | Send/read/forward emails (IMAP/SMTP or Microsoft 365 Graph API, multi-account), reply drafts, PDF/DOCX attachment reading, cross-platform messaging, autonomous sub-agents with task-filtered tool sets |
| **Contacts** | `contacts` | CardDAV, Google People API, Microsoft Graph — search, create, update, delete contacts |
| **Scheduling & Automation** | `reminder`, `scheduled_task`, `background_task`, `todo`, `microsoft_todo`, `watch`, `workflow`, `briefing` | Timed reminders, cron jobs, long-running tasks (persistent checkpoint/resume), local todo lists, Microsoft To Do (Graph API), condition-based alerts with actions, watch chains, quiet-hours, workflow chains (multi-step skill pipelines with if/else branching), Morgenbriefing, self-healing, learning feedback loop |
| **Information** | `web_search`, `weather`, `system_info`, `calculator`, `feed_reader`, `youtube`, `recipe` | Brave/Tavily/SearXNG/DuckDuckGo search, weather, RSS/Atom feeds, YouTube (Suche, Transkripte, Channel-Monitoring), Rezeptsuche (Spoonacular/Edamam/Open Food Facts) |
| **Documents** | `document` | PDF, DOCX, TXT, CSV, Markdown — RAG with semantic search. OCR via Mistral |
| **Code** | `code_sandbox`, `code_agent`, `project_agent` | Sandboxed JS/Python execution, CLI coding agent orchestration, autonomous project agent |
| **Infrastructure** | `proxmox`, `unifi`, `homeassistant`, `docker`, `bmw`, `monitor`, `database`, `mqtt`, `mikrotik`, `commvault` | Proxmox VE cluster, UniFi network, Home Assistant smart home, Docker containers, BMW CarData (REST + MQTT Streaming + Reifendiagnose + Fahrzeugbild), health checks, MQTT pub/sub, **MikroTik RouterOS** (34 Actions: Monitoring, Firewall, NAT, DHCP, Routing, Troubleshooting, Multi-Router), **Commvault** (15 Actions: Jobs, Clients, Storage, Alerts, SLA Reports, LLM-Analyse, Auto-Retry, ITSM-Integration) |
| **Infra Pipeline** | `cloudflare_dns`, `nginx_proxy_manager`, `pfsense`, `deploy` | Cloudflare DNS (Zonen, Records, Multi-Level TLD), Nginx Proxy Manager (Hosts incl. HTTP/2, WebSocket and exploit-block switches, SSL via Let's Encrypt or reuse of an existing certificate), pfSense Firewall (Rules, VLANs, Gateways), SSH-basiertes Deployment mit Full Orchestrator (VM/LXC erstellen → Deploy → DNS → Proxy → Firewall) |
| **CMDB & ITSM** | `cmdb`, `itsm`, `infra_docs` | Configuration Management Database (Auto-Discovery aus 8 Infra-Skills inkl. MikroTik), Incident/Change/Service Management, Impact-Analysis, InfraDocs (Inventar, Topologie, Runbooks) |
| **Backup** | `system_backup`, `database` (backup/restore) | System-Backup (Alfred DB + Tokens + Config, Zeitplan, Retention, S3/MinIO), Database-Backup für alle 7 Provider (PG, MySQL, MS SQL mit Backup-Ketten, SQLite, MongoDB, Redis, InfluxDB) |
| **Navigation & Travel** | `routing`, `transit_search`, `travel` | Google Routes API (Live-Traffic), Öffentlicher Nahverkehr Österreich (HAFAS), Flugsuche & Reiseplanung (Kiwi/Booking.com) |
| **Energy** | `energy_price`, `goe_charger` | Echtzeit-Strompreise (aWATTar HOURLY, EPEX Spot AT), go-e Charger Wallbox-Steuerung |
| **Finance** | `crypto_price`, `bitpanda`, `trading` | CoinGecko Preise, Bitpanda Portfolio/Trades, Crypto-Trading auf 110+ Exchanges (CCXT) |
| **Marketplace & Shopping** | `marketplace`, `shopping` | willhaben.at + eBay Suche, Preisvergleich, Watch-Alerts, Geizhals |
| **Files & System** | `file`, `clipboard`, `screenshot`, `shell`, `http` | Read/write files, clipboard, screenshots, shell commands, HTTP requests |
| **Media** | `browser`, `tts`, `image_generate`, `spotify`, `sonos`, `voice` | Puppeteer browsing, TTS, AI image generation, Spotify (OAuth PKCE), Sonos (UPnP + Cloud), Voice Cloning (Mistral Voxtral) |
| **Calendar** | `calendar` | CalDAV, Google Calendar, Microsoft Calendar — find_free_slot, check_conflicts, Duplikat-Prävention |
| **Productivity** | `onedrive`, `brainstorming` | Microsoft OneDrive (Graph API), KG-gestütztes Brainstorming mit persistenten Sessions |
| **Admin** | `configure`, `onboarding` | Service-Konfiguration per Chat, geführte Ersteinrichtung für neue User |
| **Multi-User** | `user_management`, `sharing`, `help` | Roles (admin/user/family/guest/service), invite codes, platform linking, per-user service config, sharing |

### Code Agent Orchestration

Delegate coding tasks to external CLI agents — Alfred plans, splits, parallelizes, and validates.

```
You: "Refactor the auth module to use JWT instead of sessions"
Alfred → code_agent orchestrate:
  1. Planning: LLM splits task into subtasks
  2. Execution: Parallel agent runs (Claude Code, Codex, Aider, Gemini CLI)
  3. Validation: LLM reviews results, retries if needed
  4. Git: Auto-branch, commit, push, and create PR/MR
```

Supported agents are auto-detected during setup: **Claude Code**, **Codex**, **Aider**, **Gemini CLI**, or any custom CLI tool. Auto-creates working directories and handles permission management for non-root execution.

**Forge Integration** — Automatically creates branches, commits, pushes, and opens Pull Requests (GitHub) or Merge Requests (GitLab). Owner/repo is detected from `git remote` at runtime — no manual config needed.

**Secret Check Before Push** — Projects on your own devices are scanned before anything leaves the device: provider tokens, private keys, key files and credentials, including commits that were later cleaned up. A hit stops the push and asks you; only the location is shown, never the value.

### Project Agent (Autonomous Software Development)

Build entire software projects via chat. Alfred plans, codes, validates, fixes, and commits — autonomously.

```
You: "Erstelle eine REST API für Todo-Items mit Express und TypeScript in ~/projects/api"
Alfred: "🚀 Project Agent gestartet."
Alfred: "📋 Plan: 1) Setup 2) Models+Routes 3) Auth 4) Tests"
Alfred: "🔨 Phase 1: claude-code arbeitet..."
Alfred: "✅ Build passed. 4 Dateien. Commit: a3f21b7"
Alfred: "🔨 Phase 2..."
You: "Füge JWT Auth hinzu"
Alfred: "📝 Eingereiht. Wird in der nächsten Phase berücksichtigt."
You: "Stopp"
Alfred: "⏹ Gestoppt. 12 Dateien, 5 Commits, Build: passing."
```

**How it works:**
1. LLM decomposes the goal into ordered build phases
2. For each phase: code agent (Claude Code/Codex) implements, build validator checks (`npm install && build && test`)
3. On failure: error output fed back to code agent for automatic fix (up to 3 attempts)
4. On success: auto-commit + progress update via Telegram
5. User can interject requirements mid-execution or stop at any time
6. Survives process restarts via checkpoint/resume

```yaml
projectAgents:
  enabled: true
  defaultMaxDurationHours: 8
  maxFixAttemptsPerIteration: 3
  templates:
    - name: nextjs
      buildCommands: ["npm install", "npm run build"]
      testCommands: ["npm test"]
```

### Apps & Devices

#### Alfred App (Flutter — Windows, macOS, Linux, iOS)

Native client in `apps/flutter`, one code base for desktop and iPhone:

- **Chat & threads** — one conversation across all channels plus named threads; pin, archive, group by project, export as Markdown. Replies go back to the channel the question came from.
- **Voice** — push-to-talk and a custom on-device wake word (ONNX model).
- **Inbox** — confirmations, tracked cases, tasks and notices in one place; live view of what Alfred is currently doing for requests from other channels.
- **Cases you decide once** — a case shows the situation, the question and the options with their consequence. For harmless options you can tick "Alfred does this himself next time"; he checks a day later and asks again if the finding is still there. Safety findings, switching devices, money and infrastructure changes always need your yes. "Ask back" opens a conversation about exactly that case.
- **Files** — drag & drop, attachments, clipboard, file transfer between device and server.
- **Projects** — dev / deploy / environment views for Claude Code projects (per-stage settings stored encrypted).
- **Desktop extras** — tray, global hotkeys, quick-ask window (Ctrl+Alt+A), native notifications. Admin pages (CMDB, ITSM, changes, devices …) open the web UI instead of being duplicated.
- **iPhone** — pairing by code or QR with key fingerprint pinning (SPKI SHA-256), credentials in the Keychain, APNs push, share extension ("Share to Alfred") and widgets.
- **Auto-update** — checks `/api/app/update` at start and every 6 hours, verifies the checksum and installs silently (signed Inno Setup on Windows, notarized DMG on macOS, `.deb` on Linux).

#### Satellite (device service)

Every PC runs a windowless satellite (`alfred` CLI) that holds a single outbound WebSocket to the server — the device opens no ports. The desktop app attaches to it locally; the app itself holds no API token.

```bash
alfred pair --server https://alfred.example:3420 --code 12345678   # one-time code from the web "Devices" page
```

- **Pairing** — 8-digit code, valid 5 minutes, single use; exchanged for a revocable device token.
- **Signed commands** — every action is signed with the server's Ed25519 key, bound to the target device, time (10 min tolerance) and command ID — no redirect, no replay.
- **Permissions** — scopes per device; every action has an autonomy class (`auto` / `confirm` / `never`).
- **Capabilities** — screenshot, camera, window list, start/stop programs, clipboard, notifications, keyboard & mouse control (Windows, macOS, Linux incl. Wayland via `ydotool` + `wl-copy`), browser, git, Office, watchers, self-update, system-service mode.
- **Claude Code jobs** — Alfred can run `claude -p` jobs detached in a project directory on a device (spec as `AUFTRAG.md`, logs per job, completion reported back). New projects are kept out of cloud-synced folders (iCloud, OneDrive, Dropbox). The project agent plans stages, asks once for approval, runs one job per stage, verifies with check commands and deploys to `dev` / `test` / `prod` targets (pm2, systemd or docker compose) with confirmed deploy and rollback.
- **Blocked runs and attachments** — if a stage cannot be done without you (missing file, detail or access), the run stops and asks once instead of being accepted because the tests are green; send the file in the project chat and it is placed on the device. Attachments up to 50 MB reach the project folder; if one does not arrive, no run starts. The final message lists the open points from the stage reports, and follow-up runs know which builds are already in TestFlight.
- **Project autopilot** — one approval of the start card covers a device project up to its goal: stages, repairs, test commands, plan changes within the goal and missing tools (Homebrew incl. casks, apt, winget, Rosetta). Alfred still asks for costs, new accounts or licences, deletion outside the project and public releases. iOS archives are signed and uploaded to TestFlight by the satellite with the App Store Connect API key stored on that Mac, and the run only finishes once Apple has processed the build. Short requests are enough: Alfred derives measurable criteria and shows them on the start card, installs tools the goal names (e.g. Blender) before the first stage, passes standing project rules to the planner and every stage, and accepts visible changes by comparing before/after pictures, which it posts to the project chat. `You: "Build the iOS game on the MacBook and get it into TestFlight"`

#### Web Admin UI

`apps/web` (Next.js 15 / React 19): chat, dashboard, devices, cases, findings, health signals, CMDB, ITSM, knowledge, memories, projects, sandboxes, runbooks, vault, security and maintenance pages.

### Multi-User

Alfred supports multiple users with role-based access control. Each user's data (notes, todos, memories, conversations, documents) is fully isolated.

| Role | Access |
|------|--------|
| **admin** | All skills, user management, service sharing |
| **user** | 30+ skills incl. file, code_sandbox, document, scheduled_task, sharing |
| **family** | Productivity skills incl. file, document, scheduled_task |
| **guest** | Basic skills (weather, search, calculator, routing) — no data access |
| **service** | Minimal (calculator, weather, search) |

**Data Isolation** — Non-admin users cannot access admin's Email, Calendar, Contacts, BMW, or Microsoft Todo. Each user must configure their own services.

**Per-User Service Config** — Each user configures their own Email, Calendar, Contacts, BMW, Microsoft Todo via chat (`setup_service`). Known email providers (GMX, Gmail, Yahoo, Outlook, iCloud, web.de, etc.) are auto-configured — only email + password needed. Microsoft 365 via Device Code Flow (`auth_microsoft`) — user signs in at microsoft.com/devicelogin, all services auto-configured. No server access required.

**Sharing** — Share notes, todo lists, documents, or service configs between users. MS 365 shared mailboxes/calendars supported via Graph API delegated access.

### High Availability (optional)

Active-Active cluster — all nodes are equal, work is split automatically via PostgreSQL atomic claims. No single point of failure.

```yaml
storage:
  backend: postgres
  connectionString: postgres://alfred:pass@db:5432/alfred
cluster:
  enabled: true
  nodeId: node-1
  redisUrl: redis://redis:6379
fileStore:
  backend: s3
  s3Endpoint: http://minio:9000
  s3Bucket: alfred-files
```

- **Active-Active** — All nodes run schedulers. `FOR UPDATE SKIP LOCKED` splits work atomically. No duplicates.
- **Adapter Claims** — Messaging adapters (Telegram, Discord, etc.) claimed by one node. Automatic failover on death.
- **Message Dedup** — Every inbound message processed exactly once via `processed_messages` table.
- **PostgreSQL** — Shared database, atomic coordination (replaces Redis locks). SQLite remains default for single-instance.
- **Redis** — Heartbeat, pub/sub, cross-node messaging (optional supplement — PG heartbeat as fallback).
- **S3/MinIO** — Shared file storage for uploads, documents, and generated files. File Skill supports `read_store`/`write_store`/`list_store` for S3 access. Code Sandbox auto-saves generated files (PDF, DOCX, Excel) to S3. Email attachments can be sent directly from S3.
- **`alfred migrate-db`** — Migrate existing SQLite data to PostgreSQL.

### Infrastructure Operations (ITSM & Change Management)

Alfred does not just call infrastructure APIs — it runs them through an ITSM process with explicit approval. The guiding rule: **the LLM plans, deterministic code executes.**

#### ITSM

Incidents, problems (known errors, linked incidents, pattern detection), change requests (standard / normal / emergency, risk low → critical), services and components, failure modes, SLA reports, MTTR, capacity forecast, post-implementation reviews and impact analysis — backed by an auto-discovered CMDB.

#### Change Engine

- **Step plans** — a change is a list of typed steps: `action` (skill call with a mandatory check afterwards and a mandatory rollback path if it modifies anything), `check` (http, port, dns, ping, container health, file, command, skill), `wait` and `owner` (manual step). Plans are validated deterministically and saved all-or-nothing; later steps can reference earlier results (`{{stepN.field}}`).
- **Independent review** — high and critical changes are read by a second, stronger model tier before you are asked. Its findings become objections the planner must answer; the answers are shown in the approval request. You can raise objections the same way.
- **Fingerprinted approval** — your approval is bound to a fingerprint of steps, parameters, rollback paths, dependencies and affected assets. Any edit voids it.
- **Deterministic execution** — runs step by step without an LLM, survives restarts, at most one running change per asset. On failure a step either halts, rolls back (only if pre-approved in the plan) or continues.
- **Halt handling** — a halt opens an incident and sends a message with commands to retry, skip a read-only step, abort or run the rollback. Rollbacks never run automatically after a halt.
- **Restart guarantee** — VMs and containers that were running before a change are started again after a rollback, even if the rollback itself fails. If a start could damage data (locked VM, disks touched), Alfred raises an alert instead. Works with Proxmox HA.
- **Rehearsal requirement** — a change that can power off an existing VM can only be approved after its rollback has been proven on a test VM under Proxmox HA (valid for 180 days). Emergency changes show a warning instead.
- **Website watchdog** — every published proxy domain is requested through its public address once a minute, independent of any change. Outages are reported within minutes, with reminders and an all-clear including the duration.
- **Scheduling** — maintenance windows, blackout periods and announcement rules (e.g. 24 h / 1 h before); checked before every start.
- **Standard changes** — reusable templates with one approval per template (bound to its fingerprint, revocable), entry checks, and series across several hosts. Blueprints bundle several changes under one approval.
- **Certificates for internal services** — publicly trusted Let's Encrypt certificates for services that are only reachable on the LAN, issued through a DNS challenge (Cloudflare). The DNS token stays on the Alfred server; certificate and key are placed on the target, verified there and renewed automatically.
- **Vault** — secrets encrypted with AES-256-GCM, never shown to the model or written to logs, released only inside approved changes.
- **Evidence** — before/after comparison of containers, ports and services, per-asset check profiles, and an acceptance document (PDF/DOCX) at the end of each change.

```
You: "Deploy the website from the upload folder to the web host and point example.org at it"
Alfred: "Planned change (risk high, 13 steps, no downtime): snapshot → copy file (hash-checked)
         → container → firewall rule → DNS → proxy host + Let's Encrypt → checks.
         Review: no objections. Approve?"
```

#### Remote Access

SSH "accesses" to Linux and Windows hosts, linked to CMDB entries. Host keys are pinned after confirmation; a changed key locks the access.

- **Read** — inventory, file reads and checks need no approval. Known read-only commands run directly; unknown ones run in a sandbox (`systemd-run`, read-only, no network).
- **Execute** — other commands need a one-time approval bound to access and command; commands touching secrets always ask; destructive commands are never allowed.
- **Change-only actions** — copying files and databases between hosts, placing a hash-checked file from the upload folder (`datei_ablegen`), container images, ISOs and secret transfers only run inside an approved change.

#### Windows, Active Directory, SQL Server & PKI

Fixed, tested PowerShell/Bash building blocks over SSH (secrets via stdin only, one result line per script, code-signed):

- **Active Directory** — forest setup, Kerberos SPNs, computer accounts; Linux hosts joined to AD. Domain controller system-state backups are checked for age and failures, and a crashed backup catalog can be rebuilt inside an approved change.
- **Failover cluster** — including gMSA and file-share witness.
- **SQL Server** — install, availability groups with listener, planned failover (never with data loss), backups and restore tests with `DBCC CHECKDB`; SQL Server 2025 on Ubuntu with TLS, AD login and Pacemaker/SBD, including rolling OS updates node by node, a watchdog check before every reboot and a data comparison before any replica takes the lead.
- **PKI** — offline root + enterprise issuing CA, daily read-only check of certificate expiry (90/60/30/14 days), CRL availability and CA backup age.
- **Standard templates** — Windows Updates and a security baseline (SMB signing, TLS 1.0/1.1 off).
- **VM templates kept current** — approve once, then Alfred rebuilds its own Linux and Windows templates monthly, or right away when a critical vulnerability is fixed upstream. Windows builds include all updates. A test VM without network must boot cleanly before new VMs use the new template; the previous one stays as a fallback.

#### Vulnerability Management

- Scans containers (GitHub advisories, NVD CPE, OSV, Trivy image scan) and Linux/Proxmox hosts (pending security updates), enriched with EPSS and the CISA KEV list.
- Covers Windows and SQL Server by build number (Microsoft Security Response Center), network devices (MikroTik RouterOS, UniFi OS consoles, pfSense via NVD) and Alfred itself (installed npm packages and the app's Dart packages via OSV).
- Covers self-managed GitLab as a product of its own, separating Community and Enterprise Edition.
- A `mail` task with `"aktion":"schwachstellen"` starts a scan as soon as a vendor's security mail arrives, without an LLM.
- VM templates get their own rows: Debian and Ubuntu images by the publisher's package list, Windows templates by build number.
- Software outside the package manager (`/opt`, `/usr/local`, `/srv`) and self-built images are covered through a software bill of materials that is created on the host and evaluated centrally.
- Warns when the signing key of an active apt repository has expired or is about to, because pending updates from that source stay invisible.
- Anything that could not be checked is listed with a reason: VMs without remote access, hosts that are switched off, results that are out of date.
- From severity *high* upward Alfred plans one change per component — critical and actively exploited first. Nothing runs without your approval.
- Read-only update report for apt packages, major versions and container images.

#### Health & Capacity

- **Health signals** — job register, LLM provider pulse, synthetic probes, degradation watcher (one message per state change), red/yellow/green status.
- **Storage warnings** — per host and file system (85 % warning, 95 % critical), opens an incident with a cleanup proposal.
- **Backup monitoring** — every 30 minutes Alfred checks the scheduled Proxmox backup jobs: guests that failed or have no recent complete backup, runs without progress, and a backup server that stopped answering. One incident per backup storage lists every affected guest grouped by cause, adds kernel errors and blocked processes read from the backup server, and closes only once every guest has a complete backup again.
- **Backups you can trust** — a read-only account on Proxmox Backup Server lets Alfred report stored backups that failed verification, and verification or garbage collection runs that stopped. Every quarter it restores one VM from its latest backup as a throwaway copy without network, boots it, checks the guest and deletes the copy. Replication between nodes is watched as well
- **Memory warnings** — measured inside the guest during the inventory run (page cache excluded; 90 % warning, 97 % critical), because the hypervisor view counts the guest's cache as used.
- **Self-update** — update from a checksummed tarball or npm after confirmation; start probe, waits for idle (no running change, project task or voice session), restarts, and the new version confirms itself after two minutes of healthy signals — otherwise the starter falls back to the previous version.
- **Prometheus** — metrics at `GET /api/metrics`.

### Infrastructure Management

#### Proxmox VE

Full Proxmox API integration — manage your hypervisor cluster through natural language:

- Cluster status, nodes, storage overview
- List, start, stop, shutdown, reboot VMs and containers
- Snapshots: create, restore, delete
- Backup (vzdump) and backup jobs (create, delete, exclude), migration between nodes
- **Proxmox Backup Server** — PBS reachability monitoring; restore from vzdump or PBS as a new, isolated VM (change-only)
- Task monitoring

```
You: "Show me all running VMs"
You: "Snapshot vm 101 before the update"
You: "Migrate container 200 to node pve2"
```

#### UniFi Network

Full UniFi controller integration — manage your network infrastructure:

- Devices, clients, WLANs, networks overview
- Adopt, restart, upgrade devices
- Block/unblock clients, reconnect clients
- DPI statistics, alerts, events
- Create guest WiFi vouchers

Supports **API Key** (UniFi OS 4.x+) and **Username/Password** authentication with auto-detection of UniFi OS vs. Classic Controller.

```
You: "How many clients are online?"
You: "Create 5 guest vouchers for 24 hours"
You: "Block the device with MAC aa:bb:cc:dd:ee:ff"
```

#### Home Assistant

Smart home control via the Home Assistant REST API — 27 actions:

- List all entities or filter by domain (lights, sensors, switches)
- Turn on, turn off, toggle devices
- Call any service with custom parameters
- View entity state history and logbook
- List available services and system config
- **Areas** — List rooms/zones and their entities (via Jinja2 templates)
- **Presence** — Who is home? Person entity status at a glance
- **Scenes & Automations** — Activate scenes, trigger/enable/disable automations, run scripts
- **Config API** — Create, update, and delete automations, scripts, and scenes directly via chat
- **Notifications** — Send notifications to mobile apps or other targets
- **Calendar Events** — Query HA calendar entities with time range
- **Templates** — Execute arbitrary Jinja2 queries for maximum flexibility
- **Briefing Summary** — Kompakte Übersicht für Morgenbriefing: offene Kontakte, Lichter an, Batterie/SoC, Energie, Klima, Anwesenheit. Konfigurierbar per Entity-/Domain-Filter
- **Energy Stats** — Energieverbrauch-Statistiken: Auto-Discovery aller Energie-Sensoren, Verbrauchsberechnung über History-API, freundliche Zeiträume (heute, gestern, diese/letzte Woche/Monat)
- **Error Log** — View the Home Assistant error log

Uses **Long-Lived Access Tokens** for authentication (Settings → Security → Long-Lived Access Tokens).

```
You: "Show me all lights"
You: "Turn off light.wohnzimmer"
You: "Who is home?"
You: "What's going on in the living room?"
You: "Activate movie night scene"
You: "Create an automation that turns on the porch light at sunset"
You: "Show me calendar events for tomorrow"
```

#### Contacts

Manage contacts from CardDAV, Google People API, or Microsoft Graph:

```
You: "Search for John in my contacts"
You: "Add a new contact: Jane Doe, jane@example.com, +1-555-0123"
You: "Show me the details for contact abc123"
You: "Delete contact abc123"
```

Supports CardDAV (Nextcloud, Radicale, etc.), Google Contacts, and Microsoft 365.

#### Todo Lists

**Local** — Persistent todo lists stored in SQLite, always available without external service.

**Microsoft To Do** — Full Graph API integration for Microsoft To Do. Lists and tasks sync with the Microsoft To Do app across all devices. List resolution by display name — say *"füge Milch zur Einkaufsliste hinzu"* and Alfred finds the right list automatically. Configured automatically via `alfred auth microsoft`.

```
You: "Add a todo: Buy groceries"
You: "Füge Milch zur Einkaufsliste hinzu"
You: "Show my Microsoft To Do lists"
You: "Complete todo abc123"
```

#### Docker

Full Docker Engine API integration — manage containers, images, volumes, and networks:

```
You: "Show all running containers"
You: "Show logs for container myapp"
You: "Pull the latest nginx image"
You: "Restart container myapp"
You: "Show Docker system info"
You: "Prune unused images and containers"
```

Connects via Unix socket (default) or TCP. Supports Docker Compose operations.

#### BMW CarData

Vehicle data from your BMW via the BMW CarData Customer API — REST + MQTT Streaming:

- **Status:** SoC, Reichweite, SoH, Kilometerstand, GPS-Position (Reverse Geocoding), Türen/Fenster/Kofferraum, Verriegelung
- **Charging:** Ladestatus, Leistung (kW), Restzeit, Ziel-SoC, Plug/Flap, AC Volt/Ampere
- **History:** Ladehistorie (chunked für lange Zeiträume), Verbrauchsstatistik (kWh/100km)
- **Reifendiagnose:** Smart Maintenance Tyre Diagnosis — Dimension, Verschleiß, Defekte, Montage-Datum für alle 4 Räder + eingelagerte Reifen
- **Fahrzeugbild:** PNG-Bild vom Fahrzeug
- **Basisdaten:** Modell, Farbe, Baujahr, Antrieb, SA-Codes
- **MQTT Streaming:** Echtzeit-Daten über MQTT (68+ Datenpunkte: GPS, Türen, Fenster, Reifendruck, Alarm, Preconditioning). Cluster-aware mit HA-Failover

OAuth Device Authorization Flow mit PKCE (S256). Container-basierter Telematik-Zugriff. 3-Tier Lookup: RAM → DB → REST. MQTT Token-Refresh alle 60s. Rate-Limit-Handling (CU-429). Graceful Degradation bei API-Ausfällen.

```
You: "BMW Status"
You: "Zeig mir den Ladestatus"
You: "BMW Reifendiagnose"
You: "Zeig mir die letzten Ladevorgänge"
You: "Zeig mir die Fahrzeugdaten"
```

#### Routing (Google Routes API)

Route calculation with live traffic data:

- Distance, duration, traffic delay
- Departure time recommendation for a desired arrival time
- Supports addresses and lat/lng coordinates
- Travel modes: DRIVE, BICYCLE, WALK, TRANSIT
- Address aliases ("zuhause", "Büro") are resolved by the LLM from memory — no config needed

```
You: "Wie weit ist es von Altlengbach nach Wien?"
You: "Wann muss ich losfahren um um 9 Uhr im Büro zu sein?"
```

The LLM combines BMW + Routing skills intelligently for questions like *"Schaffe ich es mit dem Auto ins Büro ohne Laden?"*

#### Public Transit (Austria)

Public transit routing for all of Austria via hafas-client (ÖBB profile). No API key needed — auto-registered on startup.

- Stop search, journey planning, departure boards
- Covers ÖBB trains, Wiener Linien (U-Bahn, Tram, Bus), S-Bahn, Postbus, regional transit
- Real-time delay information

```
You: "Wann fährt die nächste U-Bahn von Stephansplatz?"
You: "Wie komme ich von Altlengbach nach Wien Hauptbahnhof?"
You: "Zeig mir die Abfahrten am Westbahnhof in den nächsten 20 Minuten"
```

#### Energy Prices (aWATTar HOURLY)

Real-time electricity prices based on EPEX Spot AT market data via aWATTar API. No API key needed.

- Current price with full breakdown (market price, grid fees, taxes)
- Hourly prices for today/tomorrow, cheapest hours, daily averages
- 9 Austrian grid areas with default rates (configurable via `ALFRED_ENERGY_GRID_AREA`)
- Automatic 3% surcharge handling (drops after 01.04.2026 per ElWG §21)

```
You: "Was kostet Strom gerade?"
You: "Wann ist Strom heute am günstigsten?"
You: "Zeig mir die Strompreise für morgen"
```

#### Marketplace (willhaben.at + eBay)

Structured marketplace search on willhaben.at and eBay. willhaben works without credentials (parses `__NEXT_DATA__` from HTML), eBay requires API keys (Browse API, OAuth Client Credentials).

- **search**: Lists matching listings with structured JSON data (watch-compatible) + Markdown display
- **compare**: Price statistics (min, max, median, avg) + cheapest 5 listings
- **detail**: Single listing deep-dive — description, photos, seller info, attributes
- **Filters**: `sort` (price_asc/price_desc/date_desc), `condition` (new/used), `postcode`
- **Watch-kompatibel**: `search→"count"/"minPrice"`, `compare→"minPrice"/"avgPrice"` — Alerts bei neuen Inseraten oder Preisdrops

```
You: "Zeig mir alle RTX 5090 auf willhaben"
You: "Vergleich RTX 5090 Preise auf willhaben"
You: "Suche iPhone 16 Pro auf eBay und willhaben"
You: "Zeig mir Details zum Inserat 123456"
You: "Beobachte RTX 4070 unter 400€ auf Willhaben"
```

#### YouTube

YouTube video search, transcripts, and channel monitoring via YouTube Data API v3.

- **search**: Suche nach Videos (Top N Ergebnisse mit Titel, Channel, Datum)
- **info**: Video-Details (Titel, Dauer, Views, Likes, Beschreibung)
- **transcript**: Transkript-Extraktion mit Timestamps (self-hosted via `youtube-transcript` npm, Supadata als optionaler Fallback)
- **channel**: Letzte Videos eines Channels (Watch-kompatibel: `newCount`)

```
You: "Suche YouTube Videos über TypeScript Patterns"
You: "Fasse dieses Video zusammen: https://youtube.com/watch?v=abc123"
You: "Zeig mir die neuesten Videos von Fireship"
You: "Erstelle einen Watch: Prüfe den YouTube Channel Fireship alle 2 Stunden auf neue Videos"
```

Requires a YouTube Data API v3 key (free, 10,000 units/day). Transcripts are extracted locally without API key. Optional Supadata fallback for AI-generated transcripts.

#### Daily Briefing

Parallel morning briefing that gathers data from all available skills in a single call. Auto-detects which modules are available based on your configuration.

- Calendar, weather, todos, emails, energy prices, BMW status, smart home (kompakte Übersicht), infrastructure
- All data fetched in parallel (~5s instead of ~30s with sequential tool calls)
- **LLM-frei als Scheduled Task** — Briefing wird direkt ausgeführt ohne LLM-Overhead ($0.00 statt ~$0.016 pro Ausführung)
- Regelbasierte Actionable Highlights (BMW-Akku, Infrastruktur, Strompreise, Termine)
- **Mo–Fr automatic commute check**: Routes home → office, checks BMW battery, warns if low
- Skips commute routing when calendar shows an external appointment (physical location)
- Virtual meetings (Teams, Zoom, Meet) are not treated as external appointments

```
You: "Morgenbriefing"
You: "Erstelle ein tägliches Briefing um 7 Uhr"
You: "Briefing nur mit Kalender, Wetter und Todos"
```

#### Homepage Editorial Drafts (optional)
Connects to a self-hosted homepage editor that offers a proposal API. Alfred reads the published projects, compares them with README and recent commits in your GitLab, and submits text proposals, news items and blog posts, optionally per language. A person reviews and publishes them in the editor; Alfred cannot publish.

- **Off by default**; switch it on or off, change the address after a move, and map projects to repositories (and branches) in chat
- **Access key only from the vault**, sent only over HTTPS to addresses in your own network

```
You: "Update the description of FamHub on the homepage"
You: "Write a news item about the new sounds in our game for the homepage"
You: "Switch off the homepage connection"
```

### Autonomous Automation

Alfred doesn't just alert — it acts. Watches monitor conditions and execute skills automatically.

**Watch-Actions** — "If X then do Y" without LLM involvement:
```
You: "Wenn Strompreis unter 15ct, schalte Wallbox ein"
Alfred → watch:
  - Polls energy_prices every 15 min
  - Condition: bruttoCt < 15
  - Action: home_assistant turn_on switch.wallbox
  - Mode: alert_and_action (notify + execute)
```

**Composite Conditions** — AND/OR logic over multiple fields:
```
You: "Wenn Strom günstig UND Auto unter 80%, lade"
Alfred → watch with conditions:
  - AND(energy.bruttoCt < 15, bmw.soc < 80)
  - Action: home_assistant turn_on switch.wallbox
```

**Human-in-the-Loop** — Confirmation before risky actions (Telegram: Inline Buttons):
```
Alfred: "⚡ Strompreis unter 15ct. Soll ich die Wallbox einschalten?"
       [✅ Approve] [❌ Reject]
You: *clicks Approve*
Alfred: "✅ Aktion ausgeführt: Wallbox eingeschaltet"
```

**Watch Chains** — Multi-step automations by chaining watches:
```
You: "Wenn Strom günstig, prüfe BMW Akku — wenn unter 80%, Wallbox ein"
Alfred → Watch A (energy check) triggers Watch B (BMW check):
  - Watch A: energy_prices bruttoCt < 10 → trigger_watch → Watch B
  - Watch B: bmw battery < 80 → action: turn_on switch.wallbox
  - Each watch keeps its own cooldown
  - Chain depth limited to 5 (prevents cycles)
```

**Workflow Branching** — If/else logic in multi-step workflows:
```
You: "Erstelle Workflow: Wetter prüfen, wenn Regen → Schirm-Erinnerung, sonst → Fahrradroute"
Alfred → workflow with condition step:
  - Step 0: weather (get conditions)
  - Step 1: condition (prev.rain eq "true") → then: 2, else: 3
  - Step 2: reminder ("Regenschirm!") → jumpTo: end
  - Step 3: routing (mode: bike) → jumpTo: end
```

**Inbound Webhooks** — Trigger watches in real-time via HTTP:
```yaml
webhooks:
  - name: github-deploy
    secret: "your-hmac-secret"
    watchId: "watch-id-to-trigger"
```
External systems send `POST /api/webhook/github-deploy` with HMAC-SHA256 signature → watch executes immediately.

**Calendar Lead-Time** — Proactive reminders before events:
```yaml
calendar:
  vorlauf:
    enabled: true
    minutesBefore: 15
```

**Reasoning Engine** — Cross-domain analysis with proactive insights AND actions:
```
Alfred: "💡 Strompreis ist bis 15:00 unter 5 ct/kWh — BMW laden wäre jetzt
günstig (Akku war beim letzten Check bei 45%).
Soll ich die Wallbox einschalten?"
       [✅ Approve] [❌ Reject]
```
Aggregates calendar, todos, watches, memories, weather, energy prices, activity, and user feedback.
Runs 3x/day (configurable), one LLM call per pass (~$0.80/month with Haiku).
Can propose structured actions (skill execution, reminders) — always with human confirmation.

**Learning Feedback Loop** — Alfred learns from corrections and rejections:
```
User rejects "Wallbox einschalten" 3x → Alfred stores behavioral feedback:
  "Watch 'Wallbox' wurde 3× abgelehnt. Schwellenwert überprüfen."
  → Feedback appears in LLM system prompt as "Behavior Feedback"
  → Reasoning Engine considers feedback in future passes

User: "Nein, nicht so — beim nächsten Mal nur benachrichtigen"
  → Correction detected → stored as feedback memory
```

### Knowledge Graph

Alfred builds and maintains a Knowledge Graph from all data sources — entities, relations, cross-domain connections:

- **Entities:** Persons, locations, organizations, vehicles, items, metrics, events — with attributes, confidence scores, sources
- **Relations:** family, works_at, owns, plays_at, lives_at, monitors, etc. — with strength, context, bidirectional aliases
- **Sources:** 15+ extractors (chat, email, calendar, BMW, SmartHome, crypto, feeds, CMDB, memories, documents)
- **LLM Entity Linker:** Daily + weekly analysis (Mistral) — finds semantic connections, proposes new entities/relations, enriches attributes
- **Family Inference:** Transitive relations (spouse+parent→parent, parent+parent→sibling, grandparent, aunt/uncle)
- **CMDB Sync:** Infrastructure assets as KG entities with cross-domain relations
- **WebUI Visualization:** Force-directed graph with node selection, editing, filtering by type
- **Maintenance:** Automatic dedup, decay, phantom detection, org-variant merging

```
You: "Zeig mir den Knowledge Graph"
You: "Wer ist mit wem verwandt?"
You: "Analysiere den Knowledge Graph"
```

### Proactive Reasoning

Alfred thinks autonomously every 30 minutes — analyzing 20+ data sources and proposing actions:

- **Context:** Calendar, email, BMW, SmartHome, weather, energy prices, crypto, CMDB, ITSM, MikroTik, Commvault, feeds, memories, KG connections, active plans, trends
- **Two-Pass Architecture:** Quick scan (512 tokens) → enrichment topics → detailed analysis (1536 tokens)
- **Actions:** execute_skill, create_reminder, workflow/watch create, delegate, ITSM incidents, CMDB discovery, **multi-step plans**
- **Autonomy Levels:** `confirm_all` (default), `proactive`, `autonomous` — configurable, learned from feedback
- **BMW Ladeplanung:** Automatische SoC-Berechnung vor Fahrten, Wallbox-Ladefenster-Vorschlag, Schnelllader-Fallback
- **Delivery Scheduling:** Activity-profil-basiert, Deferred Queue für Nachtruhe
- **Quiet by design:** one message per topic (device + problem) within seven days, at most six hints per day (`notifications.maxProTag`, safety and urgent exempt), outdated hints expire, and each hint shows what became of its proposed action
- **Event-Triggered:** Watches, Kalender-Events, externe Webhooks können Reasoning-Passes auslösen

### Autonomous Multi-Step Planning

Alfred's killer feature — recognizes complex scenarios and creates executable plans:

```
Scenario: Friday appointment in Weinburg + Thursday Noah pickup from Kapfenberg

Alfred creates a Plan:
📋 Plan: Weinburg-Gutachten vorbereiten

1. Route Do: Altlengbach → Kapfenberg berechnen
2. Route Fr: Altlengbach → Weinburg berechnen
3. BMW SoC prüfen — reicht Reichweite?
4. Ladefenster heute Nacht einstellen ⏸️ vorher frage ich noch einmal
5. Wetter Fr prüfen
6. Reminder "Noah abholen" erstellen
7. Reminder "Abfahrt Weinburg" erstellen

Soll ich den Plan ausführen?
```

- **You approve concrete steps:** The approval shows skill, action and parameters of every step. Steps with an effect that depend on earlier results ask again with the real values
- **Fixed limits:** What a step may do is decided by rules, not by the model. Deletions, purchases and payments are rejected in plans
- **Conditions:** Steps can depend on earlier results (`step_2.soc < 70`); conditions that can't be checked lead to a question
- **Reports back:** Result of every step at the end. A plan interrupted by a restart is stopped and reported, never run twice
- **Template Resolution:** Steps can reference results from previous steps: `{{step_0.distance_km}}`

### Backup & Restore

Two components — Database Skill extension + System Backup Skill:

- **System Backup:** Alfred DB (PG/SQLite) + Token files + Config. Scheduled (cron), configurable retention, S3/MinIO upload, labels, permanent backups
- **Database Backup:** All 7 providers — PostgreSQL (`pg_dump`), MySQL, MS SQL (Backup-Ketten: copy_only/full/differential/log), SQLite, MongoDB, Redis, InfluxDB
- **Restore:** Configurable — default CLI-only, optionally per Chat with Confirmation Queue
- **Chat Interface:** `mach ein backup`, `backup liste`, `backup status`, `setze retention auf 14 tage`

### Cross-Platform Identity

Link your identity across platforms so Alfred treats you as one person:

```
# On Telegram:
You: "Link my account"
Alfred: "Your code is: 847291. Enter it on your other platform."

# On Matrix:
You: "Link with code 847291"
Alfred: "Linked! Your memories and preferences are now shared."
```

After linking:
- Memories saved on Telegram are accessible from Matrix
- Reminders set on Discord arrive on all your platforms
- Your profile and preferences sync everywhere
- Notes, documents, and context follow you

### Speech

- **Speech-to-Text** — Send voice messages on any platform. Alfred transcribes via OpenAI Whisper, Groq, Google STT, or Mistral Voxtral.
- **Text-to-Speech** — Ask Alfred to respond with a voice message. Uses OpenAI TTS or Mistral Voxtral TTS with multiple voice options.
- **Voice Cloning** — Create custom voices from audio samples (min. 2-3 Sek). Use your own voice for TTS and Sonos announcements.
- **Sonos-Durchsagen** — TTS-Audio direkt auf Sonos-Speaker abspielen. Auto-Fallback auf Telegram-Attachment wenn Sonos nicht verfügbar.

### Active Learning

Alfred picks up on things you mention in conversation and stores them as memories:

- Extracts facts, preferences, and context automatically
- Detects patterns like names, dates, goals, opinions
- Consolidates related memories over time
- Runs asynchronously, rate-limited per user
- **Cross-Context Connection-Memories** — Erkennt Verbindungen zwischen neuen Aussagen und bestehenden Memories (z.B. "User fährt morgen nach Wien" + "RTX 5090 Watch aktiv" = "Abholung bei Cyberport Wien möglich")
- **Regel-Lernsystem (MetaClaw-inspiriert)** — Lernt aus Fehlern und User-Korrekturen. Korrekturen werden zu generalisierbaren Verhaltensregeln destilliert. Skill-Fehler werden zu Vermeidungsregeln. Confidence-basiertes Lifecycle-Management (0.7 Start, auto-boost/decay, Cleanup < 0.3). Pro Prompt die 10 relevantesten Regeln via Hybrid-Retrieval.
- **Memory-Schutz** — Entity/Fact-Memories (Personen, Adressen, Arbeitgeber) sind vor automatischem Merge, Überschreiben und Löschen geschützt. 4-Ebenen-Schutz: UPSERT-Guard, Consolidator-Guard, Delete-Confirm, Type-Klassifikation.
- **Insight-Preference Learning** — Trackt User-Reaktionen auf proaktive Hinweise (positiv/negativ/ignoriert). Erlernte Präferenzen steuern zukünftige Insight-Priorisierung.

### Document Intelligence (RAG)

```
You: *sends a PDF*
Alfred: "I've processed 'contract.pdf' (47 pages, 12 chunks). What would you like to know?"

You: "What's the termination clause?"
Alfred: "According to section 8.2..."
```

Supported formats: PDF, DOCX, TXT, CSV, Markdown. Additional formats (XLSX, HTML, JSON) can be processed via the code sandbox. **OCR** via Mistral erkennt Handschrift, Tabellen und Rechnungen in PDFs und Bildern — automatisch aktiv wenn Mistral-Key vorhanden, Fallback auf bisheriges pdf-parse.

### MCP (Model Context Protocol)

Extend Alfred with any MCP-compatible server:

```yaml
mcp:
  - name: "filesystem"
    command: "npx"
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/home/user"]
  - name: "github"
    command: "npx"
    args: ["-y", "@modelcontextprotocol/server-github"]
```

MCP tools are automatically registered as Alfred skills.

### Security

YAML-based rule engine with fine-grained access control:

```yaml
rules:
  - id: block_shell_for_guests
    priority: 10
    effect: deny
    conditions:
      action: shell
      riskLevel: admin
    scope: global

  - id: rate_limit_web_search
    priority: 20
    effect: allow
    conditions:
      action: web_search
    rateLimit:
      period: 60000
      limit: 10
    scope: user
```

Risk levels: `read`, `write`, `admin`. Scopes: `global`, `user`, `conversation`, `platform`.

---

## Quick Start

### Prerequisites

- **Node.js** >= 20
- **pnpm** >= 9 (recommended) or npm

### Install from npm

```bash
npm install -g @madh-io/alfred-ai
```

### Setup

```bash
alfred setup
```

The interactive wizard guides you through:

1. **Platform selection** — Enable Telegram, Discord, WhatsApp, Matrix, and/or Signal
2. **API tokens** — Enter bot tokens for each platform
3. **LLM provider** — Choose your AI provider and model (available models are fetched dynamically from the provider API)
4. **Optional features** — Speech, email, calendar, web search, code sandbox
5. **Code Agents** — Auto-detects installed CLI tools (Claude Code, Codex, Aider, Gemini CLI)
6. **Forge Integration** — GitHub or GitLab token for automatic PR/MR creation
7. **Web Chat UI** — Enable/disable the built-in browser chat interface
8. **YouTube** — YouTube Data API v3 key for search, video info, transcripts
9. **Infrastructure** — Proxmox VE, UniFi Network, Home Assistant, Contacts, Docker, BMW CarData, Google Routing

This generates `config.yaml` and `.env` in your working directory. Model lists are cached locally (`~/.alfred/model-cache.json`, TTL 24h) for fast subsequent runs.

### Start

```bash
alfred start
```

Alfred connects to all configured platforms and starts the HTTP API server.

### CLI Chat Mode

Talk to Alfred directly in your terminal:

```bash
alfred chat
alfred chat --model gpt-4o        # use a specific model
alfred chat --tier strong          # use the strong tier
```

If `alfred start` is running, `alfred chat` automatically connects to the server via HTTP API. Your CLI user is linked with your main account — shared memories, context, and preferences. If no server is running, it falls back to standalone mode.

### HTTP API

`alfred start` exposes an HTTP API on port 3420 (localhost only by default):

```bash
# Health check (includes DB status, uptime, adapter status)
curl http://localhost:3420/api/health
# → {"status":"ok","db":true,"uptime":3600,"adapters":{"telegram":"connected"},"timestamp":"..."}

# Send a message (returns SSE stream)
curl -N -X POST http://localhost:3420/api/message \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -d '{"text": "Hello Alfred", "chatId": "my-chat", "userId": "my-user"}'
```

SSE events: `status` (progress), `response` (final answer), `attachment` (files/images), `done` (stream end), `error`.

```bash
# Dashboard data (watches, scheduled tasks, skill health)
curl http://localhost:3420/api/dashboard \
  -H "Authorization: Bearer YOUR_TOKEN"
```

Configure in `config.yaml`:

```yaml
api:
  enabled: true
  port: 3420
  host: 127.0.0.1    # localhost only; use 0.0.0.0 to expose
  token: my-secret    # optional — enables Bearer token auth
  corsOrigin: http://localhost:3000  # optional — restricts CORS origin
  webUi: true         # serves web chat UI at /alfred/ (default: true)
```

### Web Chat UI

Alfred includes a browser-based chat interface with dashboard, served automatically at `http://host:3420/alfred/`.

**Features:**
- **Chat** — SSE streaming, Markdown rendering, code blocks, attachment preview (images, files, voice)
- **Dashboard** — Active watches with last value/trigger, scheduled tasks with next run, skill health grid (green/amber/red)
- **Settings** — API URL + token configuration, connection test

**Configuration:**
```yaml
api:
  enabled: true
  port: 3420
  host: 127.0.0.1
  webUi: true          # set to false to disable built-in web UI
```

The web UI can also be deployed externally (nginx, CDN, Vercel) — it's a pure static site. Set `api.corsOrigin` to the external URL in that case.

### Other Commands

```bash
alfred status           # Show connection status and loaded skills
alfred config           # Display current configuration (keys redacted)
alfred auth microsoft   # Automatic OAuth token flow for Microsoft 365
alfred rules            # List active security rules
alfred logs             # Show recent audit log entries
alfred --version        # Show version
```

---

## Configuration

Alfred loads configuration from multiple sources (in priority order):

1. **Environment variables** (`ALFRED_*`)
2. **`.env` file** in the working directory
3. **`config.yaml`** in the working directory

### Example `config.yaml`

```yaml
telegram:
  enabled: true

matrix:
  enabled: true
  homeserverUrl: https://matrix.example.com

llm:
  default:
    provider: anthropic
    model: claude-sonnet-4-6-20260320

storage:
  path: ./data/alfred.db

logger:
  level: info
  pretty: true

security:
  rulesPath: ./rules
  defaultEffect: allow

speech:
  provider: openai
  ttsEnabled: true
  ttsVoice: nova

search:
  provider: brave

email:
  accounts:
    - name: default
      # provider: imap-smtp (default) or microsoft
      imap:
        host: imap.gmail.com
        port: 993
        secure: true
      smtp:
        host: smtp.gmail.com
        port: 587
    # Additional accounts (optional):
    # - name: work
    #   provider: microsoft
    #   microsoft:
    #     clientId: ...
    #     tenantId: ...
    #     # clientSecret + refreshToken via ENV
  # Legacy flat format (single account) is also supported

api:
  enabled: true
  port: 3420
  host: 127.0.0.1
  webUi: true           # serves web chat UI at /alfred/

conversation:
  maxHistoryMessages: 30    # 10–500, default 30

codeAgents:
  agents:
    - name: claude-code
      command: claude
      args: ["--print"]
  forge:
    provider: github   # or gitlab
    # token via ALFRED_GITHUB_TOKEN or ALFRED_GITLAB_TOKEN

proxmox:
  baseUrl: https://pve.local:8006
  # tokenId/tokenSecret via ENV

unifi:
  baseUrl: https://unifi.local
  # apiKey or username/password via ENV

homeassistant:
  baseUrl: http://homeassistant.local:8123
  # accessToken via ALFRED_HOMEASSISTANT_TOKEN

contacts:
  provider: carddav  # or google, microsoft
  carddav:
    serverUrl: https://cloud.example.com/remote.php/dav
    # username/password via ENV

docker:
  socketPath: /var/run/docker.sock
  # or host: http://192.168.1.10:2375

bmw:
  # clientId via ALFRED_BMW_CLIENT_ID

routing:
  # apiKey via ALFRED_ROUTING_API_KEY

youtube:
  # apiKey via ALFRED_YOUTUBE_API_KEY
  # supadata:
  #   enabled: true
  #   apiKey: via ALFRED_SUPADATA_API_KEY

energy:
  # Grid fees from your electricity bill (set via `alfred setup` or ENV)
  # gridName via ALFRED_ENERGY_GRID_NAME
  # gridUsageCt via ALFRED_ENERGY_GRID_USAGE_CT
  # gridLossCt via ALFRED_ENERGY_GRID_LOSS_CT
  # gridCapacityFee via ALFRED_ENERGY_GRID_CAPACITY_FEE
  # gridMeterFee via ALFRED_ENERGY_GRID_METER_FEE

mcp: []
```

### Environment Variables

```bash
# Platform tokens (set ENABLED=true to activate without config.yaml)
ALFRED_TELEGRAM_TOKEN=
ALFRED_TELEGRAM_ENABLED=true
ALFRED_DISCORD_TOKEN=
ALFRED_DISCORD_ENABLED=true
ALFRED_MATRIX_ACCESS_TOKEN=
ALFRED_MATRIX_ENABLED=true
ALFRED_SIGNAL_PHONE_NUMBER=
ALFRED_SIGNAL_ENABLED=true

# LLM API keys
ALFRED_ANTHROPIC_API_KEY=
ALFRED_OPENAI_API_KEY=
ALFRED_GOOGLE_API_KEY=
ALFRED_MISTRAL_API_KEY=              # also enables OCR, moderation, STT, TTS independently
ALFRED_OPENROUTER_API_KEY=

# Mistral AI Dienste (optional, unabhängig vom Haupt-LLM-Provider)
ALFRED_MODERATION_ENABLED=false      # Content-Safety für Input + Output
ALFRED_MODERATION_PROVIDER=mistral   # mistral oder openai
ALFRED_MODERATION_MODEL=             # Default: mistral-moderation-latest
ALFRED_STT_PROVIDER=openai           # openai oder mistral (voxtral-small-transcribe-3-1)
ALFRED_TTS_PROVIDER=openai           # openai oder mistral (voxtral-mini-tts-3-1)
ALFRED_STT_MODEL=                    # optional: anderes Modell für die Spracherkennung
ALFRED_TTS_MODEL=                    # optional: anderes Modell für die Sprachausgabe
ALFRED_VOICE_MANAGEMENT=true         # Voice Cloning + Sonos-Durchsagen (auto wenn Mistral TTS)
ALFRED_TTS_VOICE_ID=                 # Default-Stimme für TTS (Voice-ID aus create_voice)

# Forge (GitHub / GitLab)
ALFRED_GITHUB_TOKEN=
ALFRED_GITLAB_TOKEN=
ALFRED_GITLAB_BASE_URL=          # for self-hosted GitLab

# Proxmox VE
ALFRED_PROXMOX_BASE_URL=         # e.g. https://pve.local:8006
ALFRED_PROXMOX_TOKEN_ID=         # user@realm!tokenname
ALFRED_PROXMOX_TOKEN_SECRET=
ALFRED_PROXMOX_VERIFY_TLS=true

# UniFi Network
ALFRED_UNIFI_BASE_URL=           # e.g. https://unifi.local
ALFRED_UNIFI_API_KEY=            # preferred (UniFi OS 4.x+)
ALFRED_UNIFI_USERNAME=           # alternative: username/password
ALFRED_UNIFI_PASSWORD=
ALFRED_UNIFI_SITE=default
ALFRED_UNIFI_VERIFY_TLS=true

# Home Assistant
ALFRED_HOMEASSISTANT_URL=         # e.g. http://homeassistant.local:8123
ALFRED_HOMEASSISTANT_TOKEN=       # Long-Lived Access Token

# Email (Microsoft 365 — alternative to IMAP/SMTP)
ALFRED_EMAIL_PROVIDER=              # microsoft (default: imap-smtp)
ALFRED_MICROSOFT_EMAIL_CLIENT_ID=
ALFRED_MICROSOFT_EMAIL_CLIENT_SECRET=
ALFRED_MICROSOFT_EMAIL_TENANT_ID=
ALFRED_MICROSOFT_EMAIL_REFRESH_TOKEN=

# Contacts
ALFRED_CONTACTS_PROVIDER=           # carddav, google, or microsoft
ALFRED_CARDDAV_CONTACTS_SERVER_URL=
ALFRED_CARDDAV_CONTACTS_USERNAME=
ALFRED_CARDDAV_CONTACTS_PASSWORD=
ALFRED_GOOGLE_CONTACTS_CLIENT_ID=
ALFRED_GOOGLE_CONTACTS_CLIENT_SECRET=
ALFRED_GOOGLE_CONTACTS_REFRESH_TOKEN=
ALFRED_MICROSOFT_CONTACTS_CLIENT_ID=
ALFRED_MICROSOFT_CONTACTS_CLIENT_SECRET=
ALFRED_MICROSOFT_CONTACTS_TENANT_ID=
ALFRED_MICROSOFT_CONTACTS_REFRESH_TOKEN=

# Docker
ALFRED_DOCKER_SOCKET_PATH=          # e.g. /var/run/docker.sock
ALFRED_DOCKER_HOST=                 # e.g. http://192.168.1.10:2375

# BMW CarData
ALFRED_BMW_CLIENT_ID=               # from bmw-cardata.bmwgroup.com/customer

# Google Routing
ALFRED_ROUTING_API_KEY=             # Google Routes API key

# YouTube
ALFRED_YOUTUBE_API_KEY=             # YouTube Data API v3 key (free, 10K units/day)
ALFRED_SUPADATA_API_KEY=            # optional — Supadata transcript fallback (100 free/month)

# Energy / aWATTar (optional — grid fees from your electricity bill)
ALFRED_ENERGY_GRID_NAME=            # e.g. "Netz Niederösterreich"
ALFRED_ENERGY_GRID_USAGE_CT=        # Netznutzungsentgelt ct/kWh netto (e.g. 8.79)
ALFRED_ENERGY_GRID_LOSS_CT=         # Netzverlustentgelt ct/kWh netto (e.g. 0.38)
ALFRED_ENERGY_GRID_CAPACITY_FEE=    # Leistungspauschale €/Monat netto (e.g. 4.59)
ALFRED_ENERGY_GRID_METER_FEE=       # Messentgelt €/Monat netto (e.g. 2.22)

# Marketplace / eBay (optional — willhaben works without credentials)
ALFRED_EBAY_APP_ID=                 # eBay Developer App ID (Client ID)
ALFRED_EBAY_CERT_ID=                # eBay Developer Cert ID (Client Secret)

# Briefing (optional)
ALFRED_BRIEFING_LOCATION=           # Default weather location (e.g. "Altlengbach")
ALFRED_BRIEFING_HOME_ADDRESS=       # Home address for commute routing (e.g. "Altlengbach 42")
ALFRED_BRIEFING_OFFICE_ADDRESS=     # Office address for commute routing (e.g. "Mariahilfer Straße 1, Wien")

# Reasoning Engine (optional, enabled by default)
ALFRED_REASONING_ENABLED=true       # true/false (default: true)
ALFRED_REASONING_SCHEDULE=morning_noon_evening  # morning_noon_evening | hourly | half_hourly
ALFRED_REASONING_TIER=fast          # fast (Haiku, ~$0.80/mo) | default (Sonnet, ~$2.40/mo)

# Microsoft To Do (set automatically by `alfred auth microsoft`)
ALFRED_MICROSOFT_TODO_CLIENT_ID=
ALFRED_MICROSOFT_TODO_CLIENT_SECRET=
ALFRED_MICROSOFT_TODO_TENANT_ID=
ALFRED_MICROSOFT_TODO_REFRESH_TOKEN=

# Personality (optional)
ALFRED_PERSONALITY_TONE=freundlich, direkt, informell
ALFRED_PERSONALITY_HUMOR=trocken, gelegentlich
ALFRED_PERSONALITY_DIRECTNESS=sehr direkt, keine Umschweife
ALFRED_PERSONALITY_LANGUAGE=Deutsch

# Backup (optional)
ALFRED_BACKUP_ENABLED=true
ALFRED_BACKUP_STORAGE=both          # local | s3 | both | none
ALFRED_BACKUP_LOCAL_PATH=/root/alfred/backups
ALFRED_BACKUP_S3_BUCKET=alfred-backups
ALFRED_BACKUP_SCHEDULE=0 3 * * *    # daily at 03:00
ALFRED_BACKUP_RETENTION_DAYS=30

# MikroTik (optional)
ALFRED_MIKROTIK_ENABLED=true
ALFRED_MIKROTIK_HOST=192.168.1.1
ALFRED_MIKROTIK_USERNAME=alfred-api
ALFRED_MIKROTIK_PASSWORD=...
ALFRED_MIKROTIK_PORT=443
ALFRED_MIKROTIK_SSL=true

# Commvault (optional)
ALFRED_COMMVAULT_ENABLED=true
ALFRED_COMMVAULT_BASE_URL=https://commserve.example.com/api/v2
ALFRED_COMMVAULT_API_TOKEN=...

# Optional
ALFRED_STORAGE_PATH=./data/alfred.db
ALFRED_LOG_LEVEL=info
ALFRED_OWNER_USER_ID=
```

---

## Architecture

Alfred is a TypeScript monorepo built with pnpm and Turborepo.

```
alfred/
├── packages/
│   ├── types/        # Shared TypeScript types
│   ├── config/       # YAML + env configuration with Zod validation
│   ├── logger/       # Structured logging (pino)
│   ├── storage/      # SQLite + PostgreSQL adapters, repositories, migrations
│   ├── security/     # Rule engine, rate limiting, audit logging
│   ├── llm/          # LLM providers, multi-model router, prompt builder
│   ├── messaging/    # Platform adapters (Telegram, Discord, Matrix, HTTP API, ...)
│   ├── skills/       # Skill system, built-in skills, MCP integration
│   ├── core/         # Orchestration: pipeline, scheduler, speech, learning,
│   │                 #   infrastructure (CMDB/changes/Windows/SQL/PKI/vulnerabilities),
│   │                 #   remote access, devices, health signals, cases
│   ├── mcp-server/   # MCP server for spawned code agents (memory, KG, projects, runbooks)
│   └── cli/          # CLI commands, setup wizard, satellite, bundled entry point
└── apps/
    ├── alfred/       # Standalone application entry point
    ├── web/          # Web admin UI (Next.js)
    └── flutter/      # Desktop & iPhone app, release scripts in release/
```

Since autumn 2026 the internal architecture follows a five-layer model (spec: `docs/specs/2026-10-04-jarvis-architektur.md`): **0 health signals** (jobs, providers, probes, watchdogs) → **1 world model** (master data and normal states per source) → **2 event-driven perception** (react in seconds, not on a timer) → **3 cases** instead of loose insights (situation, question, options and a suggestion per finding type; choosing an option closes, mutes or snoozes the case, or hands Alfred a ready-made task in the chat; linked to the ITSM incident that covers the same subject) → **4 measure & learn** (signals → metrics → consequences), with one interaction layer on top (voice, presence, one thread across platforms).

### Message Pipeline

```
User Message (Telegram, Discord, Matrix, Signal, WhatsApp, HTTP API, CLI)
    │
    ├── Normalize → Unified message format
    ├── User Lookup → Cross-platform identity resolution
    ├── Context Load → Conversation history + running summary
    ├── Running Summary → Replaces old history with ~200-token structured summary
    ├── Tool Result Trimming → Old large results → short summaries
    ├── Memory Retrieval → Semantic search on stored memories
    ├── Active Learning → Extract new memories (async)
    │
    ├── Skill Filtering → Category-based tool selection per message
    ├── LLM Request → System prompt + context + filtered tools
    │
    ├── Tool Loop (up to 50 iterations)
    │   ├── Security Check → Rule engine evaluation
    │   ├── Skill Execution → Sandboxed skill runner
    │   └── Result → Feed back to LLM
    │
    ├── Response Formatting → Platform-specific (Markdown/HTML)
    ├── Attachment Routing → Images, voice, files
    └── Save → Conversation history + audit log
```

### Tech Stack

| Component | Technology |
|-----------|-----------|
| Runtime | Node.js >= 20 |
| Language | TypeScript 5.7+ |
| Database | better-sqlite3 (single instance), PostgreSQL + pgvector (cluster) |
| Cluster | Redis, S3/MinIO |
| Apps | Flutter (Windows, macOS, Linux, iOS) |
| Web UI | Next.js 15, React 19 |
| Logging | pino |
| Validation | zod |
| Config | js-yaml + dotenv |
| Build | Turborepo + esbuild |
| Tests | Vitest |
| Package Manager | pnpm |

---

## Development

### From Source

```bash
git clone https://github.com/madh-io/alfred.git
cd alfred
pnpm install
pnpm build
```

### Commands

```bash
pnpm build          # Compile all packages
pnpm test           # Run test suite
pnpm dev            # Watch mode
pnpm lint           # Lint all packages
pnpm clean          # Clean build artifacts

# Bundle for distribution
pnpm --filter @madh-io/alfred-ai bundle
```

Run the full test suite sequentially to avoid memory pressure in the core package:

```bash
pnpm turbo run test --concurrency=1
```

### Releases

- **Server** — bump `packages/cli/package.json`, update `CHANGELOG.md` and this README (version badge *and* feature sections), `pnpm build`, run the tests, `node scripts/bundle.mjs`, `npm pack` plus a `.sha256` file. The tarball is installed through Alfred's self-update inbox, which verifies the checksum, runs a start probe and falls back automatically if the new version does not confirm itself.
- **Apps** — version `X.Y.Z+N` in `apps/flutter/pubspec.yaml` (N increases with every TestFlight upload), commit first (remote builds use the committed state), then:

| Platform | Script | Result |
|----------|--------|--------|
| Windows | `node apps/flutter/release/windows.cjs` | signed app + signed Inno Setup installer, uploaded to the server |
| macOS | `bash apps/flutter/release/macos-fern.sh` | signed, notarized DMG built on the Mac, uploaded via the PC |
| Linux | `apps/flutter/release/linux.sh` | `.deb` package built on Ubuntu |
| iOS | `bash apps/flutter/release/ios-testflight-fern.sh` | build, sign and upload to TestFlight on the Mac |

Released apps are picked up by the built-in auto-update (`/api/app/update`).

The step-by-step procedures (including deploy and change handling) live as project skills in `.claude/skills/` (`alfred-release`, `alfred-deploy`, `alfred-app-release`, `alfred-change`, `alfred-auftrag`).

### Adding a Skill

Create a new file in `packages/skills/src/built-in/`:

```typescript
import type { SkillMetadata, SkillContext, SkillResult } from '@alfred/types';
import { Skill } from '../skill.js';

export class MySkill extends Skill {
  readonly metadata: SkillMetadata = {
    name: 'my_skill',
    category: 'information',  // core | productivity | information | media | automation | files | infrastructure | identity | mcp
    description: 'What this skill does — the LLM reads this to decide when to use it.',
    riskLevel: 'read',
    version: '1.0.0',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The input' },
      },
      required: ['query'],
    },
  };

  async execute(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const query = input.query as string;
    // Your logic here
    return {
      success: true,
      data: { result: '...' },
      display: 'Human-readable response shown to the user.',
    };
  }
}
```

Register it in `packages/core/src/alfred.ts` and export from `packages/skills/src/index.ts`.

---

## Deployment

### Systemd (Linux)

```ini
[Unit]
Description=Alfred AI Assistant
After=network.target

[Service]
Type=simple
User=alfred
WorkingDirectory=/opt/alfred
ExecStart=/usr/bin/node /opt/alfred/bundle/index.js start
Restart=always
RestartSec=10
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

### Docker

A `Dockerfile` and `docker-compose.yml` are included:

```bash
# Build and start
docker compose up -d

# View logs
docker compose logs -f alfred

# Health check is built into the container
docker inspect --format='{{.State.Health.Status}}' alfred-alfred-1
```

The container mounts `config.yaml` and `.env` as read-only and persists data in a named volume.

### macOS (launchd)

```bash
alfred start > /tmp/alfred.log 2>&1 &
```

---

## Roadmap

- [x] Web Chat UI + Dashboard + Knowledge Graph Visualisierung + CMDB/ITSM/InfraDocs WebUI
- [x] Multi-user household support with role-based access
- [x] Knowledge Graph with LLM Entity-Linker, Family Inference, CMDB Sync
- [x] Proactive Reasoning Engine (cross-domain insights, actions, autonomous planning)
- [x] Autonomous Multi-Step Planning (PlanningAgent + PlanExecutor)
- [x] BMW CarData MQTT Streaming + Reifendiagnose + Fahrzeugbild + HA-Failover
- [x] MikroTik RouterOS Management (34 Actions, Multi-Router, CMDB Discovery)
- [x] Commvault Backup Management (15 Actions, LLM-Analyse, Auto-Retry, ITSM-Integration)
- [x] Infrastructure Pipeline (Cloudflare DNS, Nginx Proxy Manager, pfSense, Deploy Orchestrator)
- [x] CMDB + ITSM + InfraDocs (Auto-Discovery aus 8 Infra-Skills)
- [x] Backup & Restore (System Backup + Database Skill für 7 DB-Provider inkl. MS SQL Ketten)
- [x] Memory: pgvector Semantic Search, Temporal Decay, Embedding Cleanup, Consolidation
- [x] Personality Config (Ton, Humor, Direktheit, Sprache)
- [x] Delegate Prompt-Modes (task-filtered tool sets for sub-agents)
- [x] Guided Onboarding Skill
- [x] Microsoft Teams Adapter (Bot Framework, cluster-aware)
- [x] Five-layer architecture (health signals, world model, event-driven perception, cases, measure & learn)
- [x] Satellite system — device service with pairing, signed commands, device control and Claude Code jobs
- [x] Desktop app (Windows, macOS, Linux) and iPhone app with auto-update, wake word and share extension
- [x] One conversation across channels with threads
- [x] Change engine — step plans, independent review, fingerprinted approval, deterministic execution, rollback
- [x] Remote access with pinned host keys, sandboxed reads and change-only write actions
- [x] Windows / Active Directory / SQL Server (incl. Linux + Pacemaker) / PKI building blocks
- [x] Vulnerability management (containers + hosts, EPSS/KEV, automatic change planning)
- [x] Self-update with start probe and automatic fallback
- [ ] SharePoint Skill (Sites, Document Libraries, Listen, Search)
- [ ] Slack Adapter
- [ ] n8n/Node-RED Skill
- [ ] Android app
- [ ] Budget/Einkaufs-Skill (OCR Kassenzettel → Ausgaben tracken)
- [ ] Self-Skill-Creation
- [ ] Plugin marketplace

---

## License

Alfred is licensed under the **MIT License**.

See [LICENSE](LICENSE) for the full text.

---

## Contributing

Contributions are welcome! Please:

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Make your changes
4. Run `pnpm build && pnpm test` to verify
5. Submit a pull request

All contributions are subject to the MIT license.

---

## Author

**Markus Dohnal** — [@madh-io](https://github.com/madh-io)

---

<p align="center">
  <sub>Made in Altlengbach.</sub>
</p>
