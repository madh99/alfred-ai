import { ultraAntwort } from './ultra-eskalation.js';
import type { Logger } from 'pino';
import type { ConfirmationRepository, ConversationRepository, ProjectRepository, MemoryRepository } from '@alfred/storage';
import { themenGleich } from '@alfred/storage'; // v1344 — Themenvergleich für die Rückfrage-Sperre
import type { SkillRegistry, SkillSandbox } from '@alfred/skills';
import type { MessagingAdapter } from '@alfred/messaging';
import type { Platform, SkillContext, PendingConfirmation, ConfirmationExtraAction } from '@alfred/types';
import type { ActivityLogger } from './activity-logger.js';
import type { FeedbackService } from './feedback/feedback-service.js';

/**
 * Compute a canonical "topic key" for a pending confirmation.
 * Two confirmations are considered the SAME TOPIC iff their topic keys match.
 *
 * Per-skill rules use skill_params (the most reliable signal):
 * - itsm.create_incident / create_problem → params.title
 * - itsm.create_change_request → params.title
 * - workflow.create / watch.create → params.name
 * - reminder.set → first 8 words of params.message
 * - Generic fallback → first 8 lowercase words ≥4 chars from description
 *
 * Returns null when no usable signal is available (caller should NOT auto-dedup).
 */
/**
 * v884 — Klassifiziert eine Freitext-Antwort als Bestätigung/Ablehnung.
 *
 * Strenge Wortliste (exakte Tokens) gilt IMMER. Breitere Phrasen
 * ("ok mach es so", "ja passt") NUR bei eindeutigem Reply-Bezug (`hasReplyContext`):
 * ohne Reply würde freies Geplauder sonst blind die neueste Confirmation auslösen
 * (gefährlich). Mit Reply hat der User explizit auf genau diese Frage geantwortet.
 * Gemischte Signale (ja+nein) → 'none' (kein Raten).
 */
export function classifyConfirmationReply(normalized: string, hasReplyContext: boolean): 'yes' | 'no' | 'none' {
  const STRICT_YES = ['ja', 'ok', 'yes', 'bestätigen', 'j'];
  const STRICT_NO = ['nein', 'no', 'abbrechen', 'n', 'nö'];
  if (STRICT_YES.includes(normalized)) return 'yes';
  if (STRICT_NO.includes(normalized)) return 'no';
  if (!hasReplyContext) return 'none';
  // v2028 — „ultra ja“ / „ohne ultra“ beantwortet die Frage nach der Modellstufe, nie eine offene Bestätigung
  if (ultraAntwort(normalized)) return 'none';
  // Eine Rückfrage ist keine Bestätigung (z.B. "was genau?", "ist das ok?").
  if (normalized.includes('?')) return 'none';
  // Bewusst KONSERVATIV: nur eindeutig affirmative Kommando-/Zustimmungswörter.
  // Mehrdeutige Wörter (genau/richtig) sind raus — sie kommen oft in Rückfragen vor.
  const LOOSE_YES_RE = /\b(ok|okay|ja|jo|jup|jep|passt|mach|machs|los|approve|freigabe|freigeben)\b/;
  const LOOSE_NO_RE = /\b(nein|nicht|stop|stopp|abbrechen|lass|verwerfen|niemals)\b/;
  const yes = LOOSE_YES_RE.test(normalized);
  const no = LOOSE_NO_RE.test(normalized);
  if (yes && !no) return 'yes';
  if (no && !yes) return 'no';
  return 'none';
}

export function computeTopicKey(c: PendingConfirmation): string | null {
  const skill = c.skillName;
  const action = (c.skillParams?.action as string | undefined) ?? '';
  const params = c.skillParams ?? {};

  // Skill-specific reliable signals
  if (skill === 'itsm' && (action === 'create_incident' || action === 'create_problem' || action === 'create_change_request')) {
    const title = (params.title as string | undefined)?.trim().toLowerCase();
    if (title) return `${skill}:${action}:${title}`;
  }
  if ((skill === 'workflow' || skill === 'watch') && action === 'create') {
    const name = (params.name as string | undefined)?.trim().toLowerCase();
    if (name) return `${skill}:${action}:${name}`;
  }
  if (skill === 'reminder' && action === 'set') {
    const msg = (params.message as string | undefined)?.trim().toLowerCase() ?? '';
    const sig = msg.split(/\s+/).slice(0, 8).join(' ');
    if (sig.length >= 5) return `${skill}:${action}:${sig}`;
  }

  // Generic fallback: description signature
  const descSig = c.description.toLowerCase().split(/\s+/).filter(w => w.length >= 4).slice(0, 8).sort().join(' ');
  if (descSig.length >= 5) return `${skill}:${action}:desc:${descSig}`;
  return null;
}

/**
 * v1142 — H2: Beschreibungs-Ähnlichkeit als Zweitprüfung neben computeTopicKey.
 * Das LLM formuliert dieselbe Rückfrage jedes Mal minimal anders („BMW API-Token
 * erneuern (OAuth-Flow starten)." in ≥4 Varianten, 25× seit 01.08.) — wortgleicher
 * Text-Match griff daher nie. Token-Jaccard auf Wörter ≥4 Zeichen fängt die
 * Umformulierungen, ohne echte verschiedene Anliegen zu verschmelzen.
 */
export function beschreibungsAehnlichkeit(a: string, b: string): number {
  const tok = (s: string) => new Set(s.toLowerCase().replace(/[^a-zäöüß0-9\s]/g, ' ').split(/\s+/).filter(w => w.length >= 4));
  const ta = tok(a); const tb = tok(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0; for (const t of ta) if (tb.has(t)) inter++;
  const uni = ta.size + tb.size - inter;
  return uni === 0 ? 0 : inter / uni;
}

/** v1142 — H2: gleiche Anfrage-Identität? Topic-Key exakt ODER Beschreibung ≥0.6 ähnlich. */
export function istGleicheConfirmationsIdentitaet(
  neu: Pick<PendingConfirmation, 'description' | 'skillName' | 'skillParams'>,
  alt: Pick<PendingConfirmation, 'description' | 'skillName' | 'skillParams'>,
): boolean {
  const keyNeu = computeTopicKey(neu as PendingConfirmation);
  const keyAlt = computeTopicKey(alt as PendingConfirmation);
  // v1344 — Ist-Aufnahme 10.10.: 107 Reasoning-Rückfragen in 35 Tagen unbeantwortet abgelaufen, dieselben Themen in neuem
  // Wortlaut (MikroTik-Incident 7×, Proxmox-Muster 9×). Gleicher Skill + gleiche Aktion + gleiches Thema (Anker-Vergleich wie
  // bei den Vorgangs-Dubletten, v1317) = gleiche Frage. Deterministisch, modellunabhängig.
  const themaGleich = gleicherAuftrag(neu, alt) && themenGleich(titelOderBeschreibung(neu), titelOderBeschreibung(alt));
  if (keyNeu && keyAlt) {
    if (keyNeu === keyAlt) return true;
    // Beide Keys stammen aus VERLÄSSLICHEN Skill-Signalen (Titel/Name — kein
    // ':desc:'-Fallback) und unterscheiden sich → verschiedene Anliegen,
    // auch wenn die Beschreibungen sich ähneln („Incident anlegen" ×2) — außer das Thema ist dasselbe (v1344).
    if (!keyNeu.includes(':desc:') && !keyAlt.includes(':desc:')) return themaGleich;
  }
  return beschreibungsAehnlichkeit(neu.description, alt.description) >= 0.6 || themaGleich;
}

/** v1344 — gleicher Skill und gleiche Aktion (ohne Aktion: nur Skill). */
function gleicherAuftrag(a: Pick<PendingConfirmation, 'skillName' | 'skillParams'>, b: Pick<PendingConfirmation, 'skillName' | 'skillParams'>): boolean {
  return !!a.skillName && a.skillName === b.skillName && String(a.skillParams?.action ?? '') === String(b.skillParams?.action ?? '');
}

/** v1344 — Titel aus den Parametern (ITSM, Workflow-Name) samt Beschreibung: mehr Anker für den Themenvergleich. */
function titelOderBeschreibung(c: Pick<PendingConfirmation, 'description' | 'skillParams'>): string {
  const p = c.skillParams ?? {};
  const t = [p.title, p.name].filter(x => typeof x === 'string').join(' ');
  return `${t} ${c.description ?? ''}`.trim();
}

/** Einwand (Owner 22.10.) — aus „nein, weil Schritt 4 …“ den Grund; ein bloßes „nein“ hat keinen. */
export function neinGrund(text: string): string | undefined {
  const g = text.trim().replace(/^(nein|nö|no|abbrechen|n)(?![a-zäöüß])[\s,.:;!\-—–]*/i, '').replace(/^(weil|denn|da)(?![a-zäöüß])\s*/i, '').trim();
  return g.length >= 3 ? g.slice(0, 2000) : undefined;
}

export class ConfirmationQueue {
  private expireTimer: ReturnType<typeof setInterval> | null = null;
  private feedbackService?: FeedbackService;
  /** v1319 — Herkunft je Bestätigung (nur im Prozess): Chat der Anfrage, wenn er nicht der Zustell-Chat ist. */
  private readonly herkuenfte = new Map<string, { chatId: string; platform: string; userId?: string }>();

  /** v1319 — Ergebnis einer Entscheidung zusätzlich an den anfragenden Chat (z. B. Gerätesitzung in App oder Terminal). */
  private async anHerkunft(confirmationId: string, text: string, attachments?: Array<{ fileName?: string; mimeType?: string; data: Buffer }>): Promise<void> {
    const h = this.herkuenfte.get(confirmationId);
    this.herkuenfte.delete(confirmationId);
    if (!h) return;
    const a = this.adapters.get(h.platform as Platform);
    if (!a) return;
    try { await a.sendMessage(h.chatId, text); } catch (err) { this.logger.debug({ err: (err as Error).message, chatId: h.chatId }, 'v1319 Ergebnis an Herkunft nicht zustellbar'); return; }
    if (attachments?.length) await this.sendeAnhaenge(a, h.chatId, attachments); // v1325 — Foto/Datei auch in die anfragende Sitzung
  }

  constructor(
    private readonly confirmRepo: ConfirmationRepository,
    private readonly skillRegistry: SkillRegistry,
    private readonly skillSandbox: SkillSandbox,
    private readonly adapters: Map<Platform, MessagingAdapter>,
    private readonly logger: Logger,
    private readonly activityLogger?: ActivityLogger,
  ) {}

  /** v1302 — Hörer für neue Bestätigungen (Geräte-Gateway schickt sie an verbundene Satelliten; Sitzungen zeigen sie sofort). */
  private readonly neuHoerer: Array<(b: { id: string; chatId: string; platform: string; description: string; source: string; skillName: string; createdAt: string; expiresAt: string }) => void> = [];
  beiNeu(cb: (typeof this.neuHoerer)[number]): void { this.neuHoerer.push(cb); }

  /** v1518 Phase 5 H2 — Push an die Handys vor der Chat-Nachricht; `true` = Telegram stumm (Schalter an und Push zugestellt). */
  private pushVorChat?: (b: { id: string; chatId: string; skillName: string; skillParams: Record<string, unknown> }) => Promise<boolean>;
  setPushVorChat(fn: NonNullable<ConfirmationQueue['pushVorChat']>): void { this.pushVorChat = fn; }

  setFeedbackService(service: FeedbackService): void {
    this.feedbackService = service;
  }

  // v657 — optionale Repos für die extra-Action-Handler (cancel-item / defer)
  private projectRepo?: ProjectRepository;
  private memoryRepo?: MemoryRepository;
  setProjectRepo(repo: ProjectRepository): void { this.projectRepo = repo; }
  setMemoryRepo(repo: MemoryRepository): void { this.memoryRepo = repo; }

  start(): void {
    // Check for expired confirmations every 60s
    this.expireTimer = setInterval(() => this.expireTick(), 60_000);
  }

  stop(): void {
    if (this.expireTimer) {
      clearInterval(this.expireTimer);
      this.expireTimer = null;
    }
  }

  async enqueue(opts: {
    chatId: string;
    platform: string;
    source: 'watch' | 'scheduled' | 'reasoning' | 'geraet';
    sourceId: string;
    description: string;
    skillName: string;
    skillParams: Record<string, unknown>;
    timeoutMinutes?: number;
    /** v2070 — Frage in jedem Fall stellen (Haltepunkt eines laufenden Plans) */
    ohneDedup?: boolean;
    /** v657 \u2014 zus\u00E4tzliche Buttons neben approve/reject (z.B. Open-Item-Eskalation: Ablehnen/Zur\u00FCckstellen) */
    extraActions?: ConfirmationExtraAction[];
    /** v1319 \u2014 Chat, aus dem die Anfrage kam (z. B. Ger\u00E4tesitzung); Ergebnis geht nach der Entscheidung auch dorthin. */
    herkunft?: { chatId: string; platform: string; userId?: string };
  }): Promise<boolean> {
    // v1226 — Rückgabe: true = eingereiht, false = per Dedup übersprungen (Aufrufer können ehrlich melden).
    // v1142 — H2: Enqueue-Dedup über Anfrage-IDENTITÄT statt wortgleichem Text.
    // Gleiche Frage noch pending → nicht doppelt stellen; gleiche Frage in den
    // letzten 7 Tagen abgelaufen/abgelehnt → User hat entschieden bzw. ignoriert,
    // Cooldown statt Dauerschleife (Realfall: „BMW-Token erneuern" 25×, MikroTik-
    // Incident ~20×, 308 von 329 August-Confirmations liefen unbeantwortet ab).
    // approved blockiert bewusst NICHT — eine erneute Anfrage kann legitim sein.
    // v1226 — Geräteaktionen stellt der Owner selbst im Gespräch; jede trägt eine neue Einmal-Freigabe.
    // Die 7-Tage-Sperre für ignorierte/abgelehnte Vorschläge des Reasonings gilt für sie nicht
    // (Realfall 19:30: zweite Anfrage „Downloads öffnen" wurde stumm verworfen, kein Button beim Owner).
    const dedupPruefen = opts.source !== 'geraet' && !opts.ohneDedup;
    try {
      if (!dedupPruefen) throw new Error('kein Dedup für Geräteaktionen');
      const seit = new Date(Date.now() - 7 * 86_400_000).toISOString();
      const juengste = await this.confirmRepo.findRecent(opts.chatId, seit, 100);
      const doppel = juengste.find(r =>
        r.status !== 'approved'
        && istGleicheConfirmationsIdentitaet({ description: opts.description, skillName: opts.skillName, skillParams: opts.skillParams }, r));
      if (doppel) {
        this.logger.info({ description: opts.description.slice(0, 80), vorgaenger: doppel.id, vorgaengerStatus: doppel.status },
          'v1142 confirmation dedup — gleiche Anfrage übersprungen');
        return false;
      }
    } catch (err) {
      if (dedupPruefen) this.logger.debug({ err }, 'v1142 confirmation dedup check failed — enqueue läuft weiter');
    }

    const expiresAt = new Date(Date.now() + (opts.timeoutMinutes ?? 30) * 60_000).toISOString();

    const confirmation = await this.confirmRepo.create({
      chatId: opts.chatId,
      platform: opts.platform,
      source: opts.source,
      sourceId: opts.sourceId,
      description: opts.description,
      skillName: opts.skillName,
      skillParams: opts.skillParams,
      extraActions: opts.extraActions,
      expiresAt,
    });

    // v1319 — Herkunft merken, wenn die Anfrage aus einem anderen Chat kam als dem Zustell-Chat (Gerätesitzung)
    if (opts.herkunft && (opts.herkunft.chatId !== opts.chatId || opts.herkunft.platform !== opts.platform)) this.herkuenfte.set(confirmation.id, opts.herkunft);
    // v1302 — sofort an die Geräte des Owners (Sitzungen), bevor die Chat-Nachricht rausgeht
    for (const h of this.neuHoerer) {
      try { h({ id: confirmation.id, chatId: opts.chatId, platform: opts.platform, description: opts.description, source: opts.source, skillName: opts.skillName, createdAt: new Date().toISOString(), expiresAt }); } catch { /* Hörer dürfen nichts brechen */ }
    }

    let stumm = false;
    try { stumm = (await this.pushVorChat?.({ id: confirmation.id, chatId: opts.chatId, skillName: opts.skillName, skillParams: opts.skillParams })) === true; }
    catch (err) { this.logger.warn({ err: (err as Error).message }, 'v1518 Push zur Bestätigung fehlgeschlagen'); }
    const adapter = stumm ? undefined : this.adapters.get(opts.platform as Platform);
    if (adapter) {
      const confirmId = confirmation.id;
      const msg = `\u2753 Best\u00E4tigung erforderlich:\n${opts.description}\n\nAntworte "ja" oder "nein".`;
      try {
        // Use inline buttons for Telegram
        if (opts.platform === 'telegram' && confirmId) {
          // v657 \u2014 Standard-Buttons + extra Actions (max 3 pro Zeile)
          const standardRow = [
            { text: '\u2705 Ja', callbackData: `confirm:${confirmId}:approve` },
            { text: '\u274C Nein', callbackData: `confirm:${confirmId}:reject` },
          ];
          const inlineKeyboard: Array<Array<{ text: string; callbackData: string }>> = [standardRow];
          if (opts.extraActions && opts.extraActions.length > 0) {
            // extra actions in eigener Row (oder mehrere wenn viele)
            let currentRow: Array<{ text: string; callbackData: string }> = [];
            for (const ea of opts.extraActions) {
              currentRow.push({ text: ea.label, callbackData: `confirm:${confirmId}:${ea.key}` });
              if (currentRow.length === 3) { inlineKeyboard.push(currentRow); currentRow = []; }
            }
            if (currentRow.length > 0) inlineKeyboard.push(currentRow);
          }
          const sentId = await adapter.sendMessage(opts.chatId, msg, {
            replyMarkup: { inlineKeyboard },
          });
          // v884 — message_id persistieren: ein Reply darauf löst GENAU diese
          // Confirmation auf (statt blind "neueste pending").
          if (sentId) { try { await this.confirmRepo.setSentMessageId(confirmId, sentId); } catch { /* best-effort */ } }
        } else {
          const sentId = await adapter.sendMessage(opts.chatId, msg);
          if (sentId && confirmId) { try { await this.confirmRepo.setSentMessageId(confirmId, sentId); } catch { /* best-effort */ } }
        }
      } catch (err) {
        this.logger.error({ err }, 'Failed to send confirmation request');
      }
    }
    return true;
  }

  /**
   * Enqueue a plan for user approval. On approval, the plan executor starts.
   */
  private defaultChatId?: string;
  private defaultPlatform?: string;

  /** Set default chat/platform for plan notifications (called from ReasoningEngine). */
  setDefaultTarget(chatId: string, platform: string): void {
    this.defaultChatId = chatId;
    this.defaultPlatform = platform;
  }

  /**
   * v1236 — Anhänge des nach Freigabe ausgeführten Skills (geholte Datei, Screenshot, Sprachnachricht) zustellen.
   * Vorher kam nur der Text; derselbe Fehler wie bei delegate (v1234): ein Wrapper verwarf attachments.
   */
  private async sendeAnhaenge(adapter: MessagingAdapter, chatId: string, attachments?: Array<{ fileName?: string; mimeType?: string; data: Buffer; nurModell?: boolean }>): Promise<void> {
    for (const att of (attachments ?? []).filter(a => !a.nurModell)) { // v1470
      try {
        const mime = att.mimeType ?? '';
        if (mime.startsWith('image/')) await adapter.sendPhoto(chatId, att.data, att.fileName);
        else if (mime.startsWith('audio/')) await adapter.sendVoice(chatId, att.data);
        else await adapter.sendFile(chatId, att.data, att.fileName ?? 'datei');
      } catch (err) {
        this.logger.warn({ err: (err as Error).message, fileName: att.fileName, chatId }, 'v1236 Anhang nach Freigabe nicht zugestellt');
      }
    }
  }

  /** v1239 — nach einer freigegebenen Ausführung: liefert true, wenn der Aufrufer die Antwort selbst zustellt (Fortsetzung durch die Pipeline). */
  /** true = Fortsetzung übernimmt die Antwort; { meldung } = kurze feste Meldung statt der wiederholten Frage (v1600) */
  private nachAusfuehrung?: (pending: { id: string; source: string; skillName: string; skillParams: Record<string, unknown>; description: string }, result: { success: boolean; display?: string; data?: unknown; error?: string; attachments?: import('@alfred/types').SkillResultAttachment[] } | undefined, ziel: { platform: string; chatId: string; herkunft?: { chatId: string; platform: string; userId?: string } }) => Promise<boolean | { meldung: string }>;
  setNachAusfuehrung(fn: NonNullable<ConfirmationQueue['nachAusfuehrung']>): void { this.nachAusfuehrung = fn; }
  /** v1512 P3 — Fehler der zuletzt freigegebenen, aber gescheiterten Aktion je Bestätigung (für die Antwort an App/Web). */
  private readonly fehlgeschlagen = new Map<string, string>();

  /**
   * v1616 — Realfall 23.10. (Change ba552725): nach einer Überarbeitung stand die alte Freigabe-Frage weiter da; der Owner bestätigte sie
   * („keine gültige Freigabe“), und die gültige neue lief dabei als Geschwister mit ab. Offene Bestätigungen nach Bedingung zurückziehen.
   */
  async zurueckziehenWenn(chatId: string, platform: string, passt: (p: PendingConfirmation) => boolean, grund: string): Promise<number> {
    const offen = await this.confirmRepo.findAllPending(chatId, platform as never).catch(() => [] as PendingConfirmation[]);
    return this.zurueckziehen(offen.filter(passt).map(p => p.id), grund);
  }

  /** v1688 — offene Bestätigungen eines Chats (für Prüfungen, die vor dem Zurückziehen asynchron nachladen müssen) */
  async offeneFuer(chatId: string, platform: string): Promise<PendingConfirmation[]> {
    return this.confirmRepo.findAllPending(chatId, platform as never).catch(() => [] as PendingConfirmation[]);
  }

  /** v1512 P3 — offene Bestätigungen zurückziehen (z. B. Projekt beendet): nicht mehr anklickbar, verschwinden in App und Web. */
  async zurueckziehen(ids: string[], grund: string): Promise<number> {
    let n = 0;
    for (const id of ids) {
      const p = await this.confirmRepo.getById(id).catch(() => undefined);
      if (!p) continue;
      await this.confirmRepo.resolve(id, 'expired');
      this.herkuenfte.delete(id);
      this.activityLogger?.logConfirmation({ confirmationId: id, skillName: p.skillName, description: p.description, source: p.source, sourceId: p.sourceId, outcome: 'expired', userId: p.chatId, platform: p.platform, chatId: p.chatId, error: `zurückgezogen: ${grund}` });
      n++;
    }
    return n;
  }

  /** v1454 — Bestätigung abgelehnt oder abgelaufen: der Auftraggeber (z. B. ein Geräte-Projekt) erfährt es, egal über welchen Kanal. */
  private nachOhneAusfuehrung?: (pending: { id: string; source: string; skillName: string; skillParams: Record<string, unknown> }, wie: 'abgelehnt' | 'abgelaufen', grund?: string) => Promise<void>;
  /** Einwand (Owner 22.10.) — Grund eines Neins aus Web/App (bis zur Verarbeitung im Ablehnungszweig) */
  private readonly grundFuerWeb = new Map<string, string>();
  setNachOhneAusfuehrung(fn: NonNullable<ConfirmationQueue['nachOhneAusfuehrung']>): void { this.nachOhneAusfuehrung = fn; }
  private meldeOhneAusfuehrung(p: { id: string; source: string; skillName: string; skillParams?: Record<string, unknown> }, wie: 'abgelehnt' | 'abgelaufen', grund?: string): void {
    const intern = this.interneAblehnung.get(p.skillName);
    if (intern) { void intern(p.skillParams ?? {}, wie).catch(err => this.logger.warn({ err: (err as Error).message, id: p.id, wie }, 'v2070 Ablehnung einer internen Aktion fehlgeschlagen')); return; }
    if (!this.nachOhneAusfuehrung) return;
    void this.nachOhneAusfuehrung({ id: p.id, source: p.source, skillName: p.skillName, skillParams: p.skillParams ?? {} }, wie, grund)
      .catch(err => this.logger.warn({ err: (err as Error).message, id: p.id, wie }, 'v1454 Nachlauf nach Ablehnung/Ablauf fehlgeschlagen'));
  }

  /**
   * v2070 — Interne Aktionen (Name mit `__`): Bestätigungen, hinter denen kein Skill steht (Plan, Push-Freigabe). Sie sind nicht in der
   * Skill-Liste und damit für kein Modell aufrufbar. Bisher endete ein bestätigter Plan mit „Skill "__plan__" nicht gefunden“.
   */
  private readonly interne = new Map<string, (params: Record<string, unknown>) => Promise<import('@alfred/types').SkillResult>>();
  private readonly interneAblehnung = new Map<string, (params: Record<string, unknown>, wie: 'abgelehnt' | 'abgelaufen') => Promise<void>>();
  setInterneAktion(name: string, fn: (params: Record<string, unknown>) => Promise<import('@alfred/types').SkillResult>): void { this.interne.set(name, fn); }
  setInterneAblehnung(name: string, fn: (params: Record<string, unknown>, wie: 'abgelehnt' | 'abgelaufen') => Promise<void>): void { this.interneAblehnung.set(name, fn); }

  async enqueuePlan(plan: import('@alfred/types').Plan, display: string, schritt?: number): Promise<boolean> {
    if (!this.defaultChatId || !this.defaultPlatform) return false;
    return this.enqueue({
      ohneDedup: schritt !== undefined, // Haltepunkt eines laufenden Plans: die Frage muss gestellt werden
      chatId: this.defaultChatId,
      platform: this.defaultPlatform,
      source: 'reasoning',
      sourceId: `plan:${plan.id}${schritt !== undefined ? `:${schritt}` : ''}`,
      description: display,
      skillName: '__plan__',
      skillParams: { planId: plan.id, action: schritt !== undefined ? `schritt-${schritt}` : 'start', ...(schritt !== undefined ? { schritt } : {}) },
      timeoutMinutes: 240,
    });
  }

  /**
   * Check if an incoming message is a confirmation response.
   * Returns true if the message was handled (consumed), false if it should proceed normally.
   */
  async checkForConfirmation(chatId: string, platform: string, text: string, context: SkillContext, replyToMessageId?: string): Promise<boolean> {
    const normalized = text.trim().toLowerCase();

    // Handle inline keyboard callback data: confirm:<id>:<key>
    // <key> kann 'approve' / 'reject' / oder ein custom extraAction-key sein
    const callbackMatch = /^confirm:([^:]+):([a-z0-9_-]+)$/i.exec(text.trim());
    const callbackKey = callbackMatch?.[2]?.toLowerCase();

    // v884 \u2014 Reply-Bezug: hat der User per Reply auf eine BESTIMMTE
    // Best\u00E4tigungs-Nachricht geantwortet? Dann ist eindeutig, welche Confirmation
    // gemeint ist \u2014 unabh\u00E4ngig davon, welche die neueste ist.
    let replyPending: PendingConfirmation | undefined;
    if (!callbackMatch && replyToMessageId) {
      replyPending = await this.confirmRepo.findPendingBySentMessageId(chatId, platform, replyToMessageId);
    }

    // v884 \u2014 Affirmativ-Klassifikation in pure Funktion ausgelagert (deterministisch,
    // getestet). Bei Reply-Bezug greifen breitere Phrasen ("ok mach es so").
    const verdict = classifyConfirmationReply(normalized, !!replyPending);
    const isYes = callbackKey === 'approve' || (!callbackMatch && verdict === 'yes');
    const isNo = callbackKey === 'reject' || (!callbackMatch && verdict === 'no');
    const isExtraAction = callbackMatch && !!callbackKey && callbackKey !== 'approve' && callbackKey !== 'reject';

    if (!isYes && !isNo && !isExtraAction) return false;

    // Priorit\u00E4t: Callback-ID > Reply-referenzierte Confirmation > neueste pending
    const pending = callbackMatch
      ? await this.confirmRepo.getById(callbackMatch[1])
      : (replyPending ?? await this.confirmRepo.findPending(chatId, platform));

    const adapter = this.adapters.get(platform as Platform);

    // Fix B — Better fallback when callback ID exists but isn't pending anymore.
    // Look up the confirmation regardless of status and tell the user explicitly what
    // happened, instead of falling through to the LLM with a confusing "no matching action".
    if (!pending && callbackMatch) {
      const stale = await this.confirmRepo.getByIdAnyStatus(callbackMatch[1]);
      if (stale && adapter) {
        const statusLabel: Record<string, string> = {
          approved: 'bereits freigegeben',
          rejected: 'bereits abgelehnt',
          expired: 'inzwischen abgelaufen oder durch eine andere Bestätigung erledigt',
        };
        const label = statusLabel[stale.status] ?? `bereits abgeschlossen (${stale.status})`;
        const when = stale.resolvedAt ? ` (${stale.resolvedAt.slice(0, 16).replace('T', ' ')})` : '';
        await adapter.sendMessage(chatId, `ℹ️ Diese Aktion wurde ${label}${when}: ${stale.description}`);
        return true; // consumed — don't fall through to LLM
      }
      return false;
    }
    if (!pending) return false;

    // v657 — Extra-Action: nicht approve/reject, sondern eine custom-action aus extraActions
    if (isExtraAction && callbackKey) {
      const ea = pending.extraActions?.find(a => a.key === callbackKey);
      if (!ea) {
        if (adapter) await adapter.sendMessage(chatId, `⚠️ Aktion "${callbackKey}" ist nicht mehr verfügbar.`);
        return true;
      }
      try {
        switch (ea.kind) {
          case 'skill': {
            // führe die spezifizierte Skill-Aktion aus, markiere als 'approved'
            await this.confirmRepo.resolve(pending.id, 'approved');
            if (ea.skillName) {
              const skill = this.skillRegistry.get(ea.skillName);
              if (skill) {
                const result = await this.skillSandbox.execute(skill, ea.skillParams ?? {}, context);
                if (adapter) {
                  const display = result?.display ?? (result?.data ? JSON.stringify(result.data) : '');
                  const msg = result?.success
                    ? (display ? `✅ **${ea.label}**\n\n${display}` : `✅ ${ea.label}`)
                    : `❌ ${ea.label} fehlgeschlagen: ${result?.error ?? 'unknown'}`;
                  await adapter.sendMessage(chatId, msg);
                  await this.sendeAnhaenge(adapter, chatId, result?.attachments); // v1236
                }
              } else if (adapter) {
                await adapter.sendMessage(chatId, `❌ Skill "${ea.skillName}" nicht registriert.`);
              }
            }
            break;
          }
          case 'dismiss': {
            await this.confirmRepo.resolve(pending.id, 'rejected');
            if (adapter) await adapter.sendMessage(chatId, `🙅 ${ea.label}: Aktion verworfen — keine weitere Eskalation.`);
            break;
          }
          case 'cancel-item': {
            await this.confirmRepo.resolve(pending.id, 'rejected');
            if (this.projectRepo && ea.openItemId) {
              try {
                await this.projectRepo.updateOpenItemStatus(ea.openItemId, 'cancelled');
                if (adapter) await adapter.sendMessage(chatId, `🗑 Open-Item geschlossen (cancelled).`);
              } catch (err) {
                if (adapter) await adapter.sendMessage(chatId, `⚠️ Konnte Item nicht schließen: ${(err as Error).message}`);
              }
            } else if (adapter) {
              await adapter.sendMessage(chatId, `⚠️ ${ea.label}: kein Projekt-Repo verkabelt.`);
            }
            break;
          }
          case 'defer': {
            // löscht den Eskalations-Marker → Item wird nach Wartezeit erneut eskaliert
            await this.confirmRepo.resolve(pending.id, 'expired');
            const deferHours = ea.deferHours ?? 24;
            if (this.memoryRepo && ea.openItemId) {
              try {
                // Marker-Key Pattern: open_item_escalated:<itemId> (siehe open-items-reflector)
                // Wir schreiben einen "snooze"-Marker der erst nach deferHours abläuft.
                // Implementation: existing Marker auf "snoozed_until" mit Zeitstempel updaten.
                const snoozeUntil = new Date(Date.now() + deferHours * 3600_000).toISOString();
                await this.memoryRepo.saveWithMetadata(
                  context.masterUserId || context.userId,
                  `open_item_snoozed:${ea.openItemId}`,
                  `Snoozed bis ${snoozeUntil}`,
                  'general', 'feedback', 1.0, 'auto',
                );
                if (adapter) await adapter.sendMessage(chatId, `⏰ Zurückgestellt — Erinnerung in ${deferHours}h.`);
              } catch (err) {
                if (adapter) await adapter.sendMessage(chatId, `⚠️ Defer fehlgeschlagen: ${(err as Error).message}`);
              }
            } else if (adapter) {
              await adapter.sendMessage(chatId, `⏰ Zurückgestellt.`);
            }
            break;
          }
        }
        this.activityLogger?.logConfirmation({
          confirmationId: pending.id, skillName: pending.skillName, description: pending.description,
          source: pending.source, sourceId: pending.sourceId, outcome: 'approved',
          userId: context.userId, platform, chatId,
        });
      } catch (err) {
        this.logger.error({ err, confirmationId: pending.id, key: callbackKey }, 'Extra-Action fehlgeschlagen');
        if (adapter) await adapter.sendMessage(chatId, `❌ ${ea.label} fehlgeschlagen: ${(err as Error).message}`);
      }
      return true;
    }

    if (isYes) {
      await this.confirmRepo.resolve(pending.id, 'approved');

      // Fix A + C — Auto-resolve other pending confirmations only when the TOPIC KEY matches
      // exactly. The topic key is computed from skill_params (title/name/message) where
      // available, with a strict description-signature fallback. This prevents
      // "ITSM Incident A" and "ITSM Incident B" (different incidents) from collapsing
      // into one just because their descriptions share generic words like "ITSM" and
      // "dokumentieren".
      try {
        const approvedTopic = computeTopicKey(pending);
        if (approvedTopic) {
          const allPending = await this.confirmRepo.findAllPending(chatId, platform);
          for (const other of allPending) {
            if (other.id === pending.id) continue;
            const otherTopic = computeTopicKey(other);
            if (otherTopic && otherTopic === approvedTopic) {
              await this.confirmRepo.resolve(other.id, 'expired');
              this.logger.info({ resolved: other.id, by: pending.id, topic: approvedTopic },
                'Auto-resolved sibling confirmation (same topic key)');
            }
          }
        }
      } catch { /* best effort */ }

      // Execute the action
      const intern = this.interne.get(pending.skillName);
      const skill = intern ? undefined : this.skillRegistry.get(pending.skillName);
      if (skill || intern) {
        try {
          // v1490 — Realfall 16.10. 22:01: Auftrag aus dem App-Faden, „Ja“ in Telegram → das Auftragsende ging nur nach Telegram.
          // Die Herkunft der Anfrage geht mit in die Ausführung (Geräte merken sich so die richtige Sitzung für spätere Meldungen).
          const herkunftAnfrage = this.herkuenfte.get(pending.id);
          const result = intern ? await intern(pending.skillParams) : await this.skillSandbox.execute(skill!, pending.skillParams, herkunftAnfrage ? { ...context, herkunftNachFreigabe: herkunftAnfrage } : context);
          if (result && !result.success) {
            throw new Error(result.error ?? 'Skill returned success=false');
          }
          if (adapter) await this.sendeAnhaenge(adapter, chatId, result?.attachments); // v1236
          // v1239 — Fortsetzung: Alfred arbeitet mit dem Ergebnis weiter (Owner-Beobachtung: Rohergebnis statt Antwort)
          let uebernommen = false;
          let meldung: string | undefined;
          if (this.nachAusfuehrung && !intern) {
            // v1341 — Realfall 09.10. 23:29: Frage aus der Gerätesitzung, „Ja" in Telegram → die Fortsetzung lief im Telegram-Chat und
            // die Antwort stand nur dort. Mit der Herkunft läuft sie in der anfragenden Sitzung (Push an die App), Telegram bekommt die Kopie.
            try { const r = await this.nachAusfuehrung(pending as unknown as { id: string; source: string; skillName: string; skillParams: Record<string, unknown>; description: string }, result ?? undefined, { platform: String(platform), chatId, herkunft: this.herkuenfte.get(pending.id) }); if (typeof r === 'object') meldung = r.meldung; else uebernommen = r; }
            catch (err) { this.logger.warn({ err: (err as Error).message, confirmationId: pending.id }, 'v1239 Fortsetzung nach Bestätigung fehlgeschlagen'); }
          }
          // Show full skill result (like a normal chat interaction), not just "Ausgeführt"
          const display = result?.display ?? result?.data ? String(result.display ?? JSON.stringify(result.data)) : '';
          const msg = meldung ?? (display
            ? `\u2705 **${pending.description}**\n\n${display}`
            : `\u2705 Aktion ausgef\u00FChrt: ${pending.description}`);
          if (adapter && !uebernommen) await adapter.sendMessage(chatId, msg);
          await this.anHerkunft(pending.id, msg, result?.attachments); // v1319 — auch an die anfragende Sitzung (App, Terminal); v1325 mit Anhängen (Foto)
          this.activityLogger?.logConfirmation({
            confirmationId: pending.id, skillName: pending.skillName, description: pending.description,
            source: pending.source, sourceId: pending.sourceId, outcome: 'approved',
            userId: context.userId, platform, chatId,
          });
        } catch (err) {
          this.logger.error({ err, confirmationId: pending.id }, 'Confirmed action failed');
          this.fehlgeschlagen.set(pending.id, err instanceof Error ? err.message : String(err)); // v1512 P3
          if (adapter) {
            await adapter.sendMessage(chatId, `\u274C Aktion fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`);
          }
          await this.anHerkunft(pending.id, `\u274C Aktion fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`); // v1319
          // v1450 — Realfall 14.10. 22:27: nach dem Fehlschlag kam nichts mehr (Neustart war in Wahrheit gelungen). Alfred stellt den
          // tatsächlichen Stand fest und meldet ihn — dieselbe Fortsetzung wie bei Erfolg, mit dem Fehler als Ergebnis.
          if (this.nachAusfuehrung && !intern) {
            try { await this.nachAusfuehrung(pending as unknown as { id: string; source: string; skillName: string; skillParams: Record<string, unknown>; description: string }, { success: false, error: err instanceof Error ? err.message : String(err) }, { platform: String(platform), chatId, herkunft: this.herkuenfte.get(pending.id) }); }
            catch (e) { this.logger.warn({ err: (e as Error).message, confirmationId: pending.id }, 'v1450 Fortsetzung nach Fehlschlag fehlgeschlagen'); }
          }
          this.activityLogger?.logConfirmation({
            confirmationId: pending.id, skillName: pending.skillName, description: pending.description,
            source: pending.source, sourceId: pending.sourceId, outcome: 'error',
            userId: context.userId, platform, chatId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      } else {
        if (adapter) {
          await adapter.sendMessage(chatId, `\u274C Skill "${pending.skillName}" nicht gefunden.`);
        }
      }
    } else {
      await this.confirmRepo.resolve(pending.id, 'rejected');
      // Einwand — „nein, weil …“ im Chat bzw. Grund aus Web/App geht an den Auftraggeber
      const grund = this.grundFuerWeb.get(pending.id) ?? (callbackMatch ? undefined : neinGrund(text));
      this.grundFuerWeb.delete(pending.id);
      this.meldeOhneAusfuehrung(pending as never, 'abgelehnt', grund);
      if (adapter) {
        await adapter.sendMessage(chatId, `\u274C Aktion abgelehnt: ${pending.description}`);
      }
      this.activityLogger?.logConfirmation({
        confirmationId: pending.id, skillName: pending.skillName, description: pending.description,
        source: pending.source, sourceId: pending.sourceId, outcome: 'rejected',
        userId: context.userId, platform, chatId,
      });
      // Fire-and-forget feedback capture
      this.feedbackService?.onWatchRejected({
        userId: context.userId,
        watchId: pending.sourceId,
        watchName: pending.description,
        skillName: pending.skillName,
        skillParams: (pending as unknown as Record<string, unknown>).skillParams as Record<string, unknown> ?? {},
        description: pending.description,
      });
    }

    return true;
  }

  private convRepo?: ConversationRepository;
  setConversationRepository(repo: ConversationRepository): void {
    this.convRepo = repo;
  }

  /**
   * v629 — Web-UI helper: approve or reject by confirmation-ID without going through
   * the chat-message-pipeline. Returns `{ok:false, reason}` if the confirmation is
   * no longer pending so the HTTP layer can return 409/404.
   */
  async handleWebDecision(opts: {
    id: string;
    /** v657 — kann auch ein custom extra-action key sein (z.B. 'cancel_item', 'snooze_24h') */
    decision: 'approve' | 'reject' | string;
    userId: string;
    /** v1547 (B3) — Sitzung, aus der entschieden wurde (App): bekommt das Ergebnis zusätzlich, falls die Anfrage keine eigene Herkunft hat */
    herkunft?: { chatId: string; platform: string };
    /** Einwand — Begründung eines Neins */
    grund?: string;
  }): Promise<{ ok: boolean; reason?: string; fehler?: string }> {
    const pending = await this.confirmRepo.getById(opts.id);
    if (pending && opts.decision === 'reject' && opts.grund?.trim()) this.grundFuerWeb.set(pending.id, opts.grund.trim().slice(0, 2000));
    if (!pending) {
      const stale = await this.confirmRepo.getByIdAnyStatus(opts.id);
      if (stale) return { ok: false, reason: `already-${stale.status}` };
      return { ok: false, reason: 'not-found' };
    }

    let conversationId = '';
    if (this.convRepo) {
      try {
        const conv = await this.convRepo.findByPlatformChat(pending.platform as Platform, pending.chatId);
        if (conv) conversationId = conv.id;
      } catch { /* best effort */ }
    }

    const context: SkillContext = {
      userId: opts.userId,
      chatId: pending.chatId,
      platform: pending.platform,
      conversationId,
      masterUserId: opts.userId,
    };

    if (opts.herkunft && !this.herkuenfte.has(pending.id) && opts.herkunft.chatId !== pending.chatId) this.herkuenfte.set(pending.id, opts.herkunft); // v1547 (B3)
    // Re-use the chat-flow handler — pass synthetic callback so auto-sibling-cleanup,
    // adapter notifications, and feedback hooks run exactly like a Telegram button press.
    const handled = await this.checkForConfirmation(
      pending.chatId,
      pending.platform,
      `confirm:${pending.id}:${opts.decision}`,
      context,
    );
    // v1512 P3 — Realfall 19.10. 15:53: App zeigte „✅ Freigegeben“, obwohl die Aktion scheiterte → Fehler mitliefern
    const fehler = this.fehlgeschlagen.get(pending.id);
    this.fehlgeschlagen.delete(pending.id);
    return handled ? { ok: true, ...(fehler ? { fehler } : {}) } : { ok: false, reason: 'not-handled' };
  }

  async listPendingForUser(userId: string | string[], limit = 50): Promise<PendingConfirmation[]> {
    if (typeof (this.confirmRepo as unknown as { findAllPendingForUser?: unknown }).findAllPendingForUser !== 'function') {
      return [];
    }
    return (this.confirmRepo as unknown as { findAllPendingForUser: (u: string | string[], l: number) => Promise<PendingConfirmation[]> }).findAllPendingForUser(userId, limit);
  }

  private async expireTick(): Promise<void> {
    try {
      const expired = await this.confirmRepo.expireOld();
      for (const conf of expired) {
        this.meldeOhneAusfuehrung(conf as never, 'abgelaufen');
        this.activityLogger?.logConfirmation({
          confirmationId: conf.id, skillName: conf.skillName, description: conf.description,
          source: conf.source, sourceId: conf.sourceId, outcome: 'expired',
          platform: conf.platform, chatId: conf.chatId,
        });
        const adapter = this.adapters.get(conf.platform as Platform);
        if (adapter) {
          try {
            await adapter.sendMessage(conf.chatId, `\u23F0 Best\u00E4tigung abgelaufen: ${conf.description}`);
          } catch { /* best effort */ }
        }
      }
    } catch (err) {
      this.logger.error({ err }, 'Confirmation expire tick failed');
    }
  }
}
