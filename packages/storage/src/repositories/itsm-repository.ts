import type { AsyncDbAdapter, DbRow } from '../db-adapter.js';
import { randomUUID } from 'node:crypto';
import type {
  CmdbIncident, CmdbService, CmdbChangeRequest,
  IncidentSeverity, IncidentStatus,
  ServiceCategory, ServiceHealthStatus, ServiceCriticality,
  ChangeRequestType, ChangeRequestStatus,
  CmdbEnvironment, SlaEvent, SlaDefinition,
} from '@alfred/types';

// ── Helpers ──────────────────────────────────────────────────

function fmtLocalTime(isoUtc: string, tz?: string): string {
  try {
    return new Date(isoUtc).toLocaleString('de-AT', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
      ...(tz ? { timeZone: tz } : {}),
    });
  } catch { return isoUtc.slice(0, 16); }
}

// ── Row → Domain Mappers ─────────────────────────────────────

function parseJsonArray(val: unknown): string[] {
  if (!val) return [];
  try { return JSON.parse(val as string); } catch { return []; }
}

function rowToIncident(r: DbRow): CmdbIncident {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    title: r.title as string,
    description: r.description as string | undefined,
    severity: r.severity as IncidentSeverity,
    status: r.status as IncidentStatus,
    priority: r.priority as number,
    affectedAssetIds: parseJsonArray(r.affected_asset_ids),
    affectedServiceIds: parseJsonArray(r.affected_service_ids),
    symptoms: r.symptoms as string | undefined,
    investigationNotes: r.investigation_notes as string | undefined,
    rootCause: r.root_cause as string | undefined,
    resolution: r.resolution as string | undefined,
    workaround: r.workaround as string | undefined,
    lessonsLearned: r.lessons_learned as string | undefined,
    actionItems: r.action_items as string | undefined,
    postmortem: r.postmortem as string | undefined,
    detectedBy: r.detected_by as string | undefined,
    relatedIncidentId: r.related_incident_id as string | undefined,
    problemId: r.problem_id as string | undefined,
    openedAt: r.opened_at as string,
    acknowledgedAt: r.acknowledged_at as string | undefined,
    resolvedAt: r.resolved_at as string | undefined,
    closedAt: r.closed_at as string | undefined,
    recurrenceCount: r.recurrence_count != null ? Number(r.recurrence_count) : 0,
    lastRecurrenceAt: r.last_recurrence_at as string | undefined,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

function rowToService(r: DbRow): CmdbService {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    name: r.name as string,
    description: r.description as string | undefined,
    category: r.category as ServiceCategory | undefined,
    environment: r.environment as CmdbEnvironment | undefined,
    url: r.url as string | undefined,
    healthCheckUrl: r.health_check_url as string | undefined,
    healthStatus: r.health_status as ServiceHealthStatus,
    healthReason: r.health_reason as string | undefined,
    lastHealthCheck: r.last_health_check as string | undefined,
    criticality: r.criticality as ServiceCriticality | undefined,
    dependencies: parseJsonArray(r.dependencies),
    assetIds: parseJsonArray(r.asset_ids),
    components: (() => { try { return JSON.parse((r.components as string) || '[]'); } catch { return []; } })(),
    owner: r.owner as string | undefined,
    documentation: r.documentation as string | undefined,
    slaNotes: r.sla_notes as string | undefined,
    maintenanceWindow: r.maintenance_window as string | undefined,
    tags: r.tags as string | undefined,
    failureModes: JSON.parse((r.failure_modes as string) ?? '[]'),
    sla: (() => { try { return r.sla ? JSON.parse(r.sla as string) : undefined; } catch { return undefined; } })(),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

function rowToSlaEvent(r: DbRow): SlaEvent {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    targetType: r.target_type as 'service' | 'asset',
    targetId: r.target_id as string,
    eventType: r.event_type as SlaEvent['eventType'],
    startedAt: r.started_at as string,
    endedAt: r.ended_at as string | undefined,
    durationMinutes: r.duration_minutes as number | undefined,
    details: r.details as string | undefined,
    createdAt: r.created_at as string,
  };
}

function rowToChangeRequest(r: DbRow): CmdbChangeRequest {
  return {
    id: r.id as string,
    userId: r.user_id as string,
    title: r.title as string,
    description: r.description as string | undefined,
    type: r.type as ChangeRequestType,
    status: r.status as ChangeRequestStatus,
    riskLevel: r.risk_level as IncidentSeverity,
    affectedAssetIds: parseJsonArray(r.affected_asset_ids),
    affectedServiceIds: parseJsonArray(r.affected_service_ids),
    implementationPlan: r.implementation_plan as string | undefined,
    rollbackPlan: r.rollback_plan as string | undefined,
    testPlan: r.test_plan as string | undefined,
    scheduledAt: r.scheduled_at as string | undefined,
    startedAt: r.started_at as string | undefined,
    completedAt: r.completed_at as string | undefined,
    result: r.result as string | undefined,
    linkedIncidentId: r.linked_incident_id as string | undefined,
    linkedProblemId: r.linked_problem_id as string | undefined,
    prUrl: r.pr_url as string | undefined,
    ...(r.schritte ? { schritte: parseJsonArray(r.schritte) } : {}),
    ...(r.vorhaben_id ? { vorhabenId: r.vorhaben_id as string } : {}),
    ...(r.abhaengig_von ? { abhaengigVon: parseJsonArray(r.abhaengig_von) } : {}),
    ...(r.ausfall_minuten !== null && r.ausfall_minuten !== undefined ? { ausfallMinuten: Number(r.ausfall_minuten) } : {}),
    ...(r.auswirkung ? { auswirkung: jsonOder(r.auswirkung) } : {}),
    ...(r.pruefung ? { pruefung: jsonOder(r.pruefung) as CmdbChangeRequest['pruefung'] } : {}),
    ...(r.fingerabdruck ? { fingerabdruck: r.fingerabdruck as string } : {}),
    ...(r.freigabe_fingerabdruck ? { freigabeFingerabdruck: r.freigabe_fingerabdruck as string } : {}),
    ...(r.freigegeben_at ? { freigegebenAt: r.freigegeben_at as string } : {}),
    ...(r.freigegeben_ueber ? { freigegebenUeber: r.freigegeben_ueber as string } : {}),
    ...(r.freigabe_anfrage ? { freigabeAnfrage: jsonOder(r.freigabe_anfrage) as CmdbChangeRequest['freigabeAnfrage'] } : {}),
    ...(r.lauf ? { lauf: jsonOder(r.lauf) } : {}),
    ...(r.ankuendigung ? { ankuendigung: jsonOder(r.ankuendigung) as CmdbChangeRequest['ankuendigung'] } : {}),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

function jsonOder(v: unknown): unknown { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { return undefined; } }

/** I3 — Status, die ein Change mit Schritten nur über die Owner-Freigabe bzw. den Ausführungsmotor (I4) erreicht. */
const SCHRITT_GESCHUETZTE_STATUS = new Set(['approved', 'in_progress', 'completed', 'failed', 'rolled_back']);
export const SCHRITT_CHANGE_GESPERRT = 'Change mit Schritten: Freigabe nur durch den Owner (Freigabe-Frage in App/Telegram oder Web), Ausführung nur über den Ausführungsmotor';

/** I3 — Felder eines Changes mit Schritten, die bei jeder Planänderung gemeinsam gesetzt werden. */
export interface ChangeSchrittDaten {
  title: string; description?: string; type: ChangeRequestType; riskLevel: IncidentSeverity;
  affectedAssetIds: string[]; affectedServiceIds: string[];
  implementationPlan: string; rollbackPlan: string; testPlan: string; scheduledAt?: string;
  schritte: unknown[]; vorhabenId?: string; abhaengigVon: string[]; ausfallMinuten?: number;
  auswirkung?: unknown; pruefung: { fehler: string[]; hinweise: string[]; zeit: string }; fingerabdruck: string;
}

// ── Repository ───────────────────────────────────────────────

/**
 * v1183 — EINE Treffer-Regel für Dedupe UND Re-Open. Realfall 05.10.: der Re-Open-
 * Pfad (findRecentResolvedDuplicate) brauchte nur EIN gemeinsames Wort — „battery:"
 * (mit Doppelpunkt, daher nicht in der Generic-Liste) hängte „Temp Terrasse
 * Batterie 0 %" dreimal am Tag wieder an den soeben auto-resolved Incident
 * „settings ess batterylife soclimit" (06.04.) — Flap zwischen Auto-Recovery
 * 11:00/12:31 und Re-Open 11:30/13:00, Terrasse-Incident blieb ohne Symptome.
 * Treffer braucht ≥2 gemeinsame Schlüsselwörter bei Quellen-Übereinstimmung,
 * sonst ≥3 (wie findOpenIncidentForAsset seit v1174).
 */
/**
 * v1547 (Owner 22.10. „B1–B3“, B2) — Schreibvarianten gleich behandeln: Realfall 22.10. 00:36 „Home Assistant Latenzanomalie“
 * und „Latenz-Anomalie homeassistant/selbstupdate“ hatten kein einziges gleich geschriebenes Wort → zweites Ticket. Verglichen wird
 * jetzt ohne Leerzeichen, Bindestriche, Schrägstriche und Satzzeichen.
 */
export function titelNormal(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '');
}

/** v1547 — Schlüsselwörter eines neuen Tickettitels (bisher nur im ITSM-Skill; jetzt auch für den Denk-Durchlauf). */
export function incidentSchluessel(title: string): { sourceLabel: string; keywords: string[] } {
  const afterColon = title.includes(':') ? title.split(':').slice(1).join(':').trim() : title;
  const GENERIC_KEYWORDS = new Set(['device', 'state', 'status', 'check', 'alert', 'monitor', 'connected', 'failed', 'error', 'down', 'unavailable']);
  const keywords = afterColon.split(/\s+/).filter(w => w.length >= 4 && !GENERIC_KEYWORDS.has(w.toLowerCase())).map(w => w.toLowerCase());
  return { sourceLabel: title.split(':')[0]?.trim() || '', keywords };
}

export function passtZuIncidentTitel(title: string, sourceLabel: string, titleKeywords: string[]): boolean {
  const titleNorm = titelNormal(title);
  const quelle = sourceLabel ? titelNormal(sourceLabel) : '';
  const sourceMatch = quelle ? titleNorm.includes(quelle) : false;
  const woerter = [...new Set(titleKeywords.map(titelNormal).filter(w => w.length >= 3))];
  const matchCount = woerter.filter(kw => titleNorm.includes(kw)).length;
  titleKeywords = woerter;
  if (titleKeywords.length === 0) return false;
  if (sourceMatch && matchCount >= Math.min(2, titleKeywords.length)) return true;
  return matchCount >= Math.min(3, titleKeywords.length);
}

/**
 * v2011 — Notiz stammt nur vom Change-Motor („Möglicherweise durch Change …“), nicht von einer Bearbeitung. Realfall 23.12.: diese
 * Notiz galt als Nutzer-Eingriff, deshalb blieben 14 Monitor-Incidents wochenlang offen, obwohl die Bedingung längst vorbei war.
 * Jeder andere Abschnitt (auch unbekannter Form) blockiert die Selbstheilung weiterhin.
 */
export function nurMotorNotizen(notizen: string | undefined | null): boolean {
  if (!notizen?.trim()) return true;
  return notizen.split('\n---\n').every(n => /^(?:\d{1,2}\.\d{1,2}\.\d{4}, \d{2}:\d{2}(?::\d{2})? )?(?:Möglicherweise durch Change [0-9a-f]{8} „|Change-Ergebnis [0-9a-f]{8} „|Nächster Schritt nötig \[)/.test(n.trim()));
}

/**
 * v2013 — Realfall 23.12. (9e87eb4f, authProxy): der Change 3af12e8a nannte den Incident im Titel, war aber nicht mit ihm verknüpft; im
 * Incident stand nichts von der Maßnahme. Liefert die nach „Incident“ genannten Kurz-IDs (auch Listen und volle IDs). Ob es sie als
 * Incident gibt, prüft der Aufrufer — eine dort mitgenannte Change-ID findet keinen Incident und fällt so weg.
 */
export function genannteIncidentIds(...texte: Array<string | undefined | null>): string[] {
  const out = new Set<string>();
  for (const t of texte) {
    for (const m of (t ?? '').matchAll(/\bIncidents?\b([^\n;()]{0,160})/gi)) {
      for (const id of m[1]!.matchAll(/(?<![\w-])([0-9a-f]{8})(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{12})?(?![\w-])/gi)) out.add(id[1]!.toLowerCase());
    }
  }
  return [...out];
}

export class ItsmRepository {
  /** User timezone for human-readable timestamps (e.g. 'Europe/Vienna'). */
  timezone?: string;

  constructor(private readonly db: AsyncDbAdapter) {}

  // ── Incidents ──────────────────────────────────────────────

  async createIncident(userId: string, data: {
    title: string; description?: string; severity?: IncidentSeverity; priority?: number;
    affectedAssetIds?: string[]; affectedServiceIds?: string[];
    symptoms?: string; detectedBy?: string; relatedIncidentId?: string;
  }): Promise<CmdbIncident> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await this.db.execute(
      `INSERT INTO cmdb_incidents (
        id, user_id, title, description, severity, status, priority,
        affected_asset_ids, affected_service_ids, symptoms, detected_by,
        related_incident_id, opened_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, userId, data.title, data.description ?? null,
        data.severity ?? 'medium', data.priority ?? 3,
        JSON.stringify(data.affectedAssetIds ?? []),
        JSON.stringify(data.affectedServiceIds ?? []),
        data.symptoms ?? null, data.detectedBy ?? null,
        data.relatedIncidentId ?? null, now, now, now,
      ],
    );
    return (await this.getIncidentById(userId, id))!;
  }

  async getIncidentById(userId: string, id: string): Promise<CmdbIncident | null> {
    // Exact match first
    let row = await this.db.queryOne(
      `SELECT * FROM cmdb_incidents WHERE id = ? AND user_id = ?`, [id, userId],
    );
    // Prefix match fallback (8-char short IDs like Git)
    if (!row && id.length >= 6 && id.length <= 12 && /^[0-9a-f]+$/i.test(id)) {
      row = await this.db.queryOne(
        `SELECT * FROM cmdb_incidents WHERE id LIKE ? AND user_id = ?`, [id + '%', userId],
      );
    }
    return row ? rowToIncident(row) : null;
  }

  async listIncidents(userId: string, filters?: {
    status?: IncidentStatus; severity?: IncidentSeverity; since?: string; limit?: number;
  }): Promise<CmdbIncident[]> {
    let sql = `SELECT * FROM cmdb_incidents WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (filters?.status) { sql += ` AND status = ?`; params.push(filters.status); }
    if (filters?.severity) { sql += ` AND severity = ?`; params.push(filters.severity); }
    if (filters?.since) { sql += ` AND created_at >= ?`; params.push(filters.since); }
    sql += ` ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, created_at DESC LIMIT ?`;
    params.push(filters?.limit ?? 100);
    const rows = await this.db.query(sql, params);
    return rows.map(rowToIncident);
  }

  async updateIncident(userId: string, id: string, updates: Partial<{
    title: string; description: string; severity: IncidentSeverity; status: IncidentStatus;
    priority: number; affectedAssetIds: string[]; affectedServiceIds: string[];
    symptoms: string; investigationNotes: string; rootCause: string; resolution: string; workaround: string;
    lessonsLearned: string; actionItems: string; postmortem: string; relatedIncidentId: string;
  }>): Promise<CmdbIncident | null> {
    const existing = await this.getIncidentById(userId, id);
    if (!existing) return null;

    const fields: string[] = [];
    const params: unknown[] = [];
    const now = new Date().toISOString();

    const simple: Record<string, string> = {
      title: 'title', description: 'description', severity: 'severity',
      priority: 'priority', rootCause: 'root_cause',
      resolution: 'resolution', workaround: 'workaround',
      lessonsLearned: 'lessons_learned', actionItems: 'action_items', postmortem: 'postmortem',
      relatedIncidentId: 'related_incident_id',
    };

    for (const [key, col] of Object.entries(simple)) {
      if (key in updates) { fields.push(`${col} = ?`); params.push((updates as any)[key] ?? null); }
    }

    // Append-only fields (chronological log)
    const localTs = fmtLocalTime(now, this.timezone);
    for (const [key, col] of [['symptoms', 'symptoms'], ['investigationNotes', 'investigation_notes']] as const) {
      if (key in updates && (updates as any)[key]) {
        const prev = (existing as any)[key] as string | undefined;
        const newVal = prev ? `${prev}\n---\n${localTs} ${(updates as any)[key]}` : `${localTs} ${(updates as any)[key]}`;
        fields.push(`${col} = ?`); params.push(newVal);
      }
    }

    if (updates.affectedAssetIds) { fields.push(`affected_asset_ids = ?`); params.push(JSON.stringify(updates.affectedAssetIds)); }
    if (updates.affectedServiceIds) { fields.push(`affected_service_ids = ?`); params.push(JSON.stringify(updates.affectedServiceIds)); }

    // Status transitions with timestamps
    if (updates.status && updates.status !== existing.status) {
      fields.push(`status = ?`); params.push(updates.status);
      if (updates.status === 'acknowledged' && !existing.acknowledgedAt) { fields.push(`acknowledged_at = ?`); params.push(now); }
      if (updates.status === 'resolved' && !existing.resolvedAt) { fields.push(`resolved_at = ?`); params.push(now); }
      if (updates.status === 'closed' && !existing.closedAt) { fields.push(`closed_at = ?`); params.push(now); }
    }

    if (fields.length === 0) return existing;
    fields.push(`updated_at = ?`); params.push(now);
    // CRITICAL: use existing.id (full UUID from DB), NOT the caller's short ID.
    // getIncidentById uses LIKE prefix match to find, but UPDATE needs exact match.
    params.push(existing.id, userId);

    await this.db.execute(`UPDATE cmdb_incidents SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, params);
    return this.getIncidentById(userId, id);
  }

  async closeIncident(userId: string, id: string, resolution: string): Promise<CmdbIncident | null> {
    return this.updateIncident(userId, id, { status: 'closed', resolution });
  }

  async findOpenIncidentForAsset(userId: string, sourceLabel: string, titleKeywords: string[], gleicherTitel?: (titel: string) => boolean): Promise<CmdbIncident | null> {
    // Single query for all active statuses (replaces 4 separate queries)
    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents WHERE user_id = ? AND status IN ('open', 'investigating', 'acknowledged', 'mitigating') ORDER BY created_at DESC LIMIT 100`,
      [userId],
    );
    const all = (rows as any[]).map(rowToIncident);

    // v1174 — Realfall 05.10.: „Low battery: Temp Terrasse Batterie at 0%" wurde
    // über das einzige gemeinsame Wort „battery:" dem offenen Incident „Low
    // battery: settings ess batterylife soclimit at 15%" (06.04.) zugeordnet —
    // 180 Symptomzeilen am falschen Incident, der dadurch nie auto-resolven
    // konnte. Ein Treffer braucht jetzt mindestens zwei gemeinsame Schlüssel-
    // wörter (bei Quellen-Übereinstimmung) bzw. drei ohne.
    // v2011 — kennt der Aufrufer den Gegenstand genau, entscheidet nur dieser Vergleich.
    for (const inc of all) {
      if (gleicherTitel ? gleicherTitel(inc.title) : passtZuIncidentTitel(inc.title, sourceLabel, titleKeywords)) return inc;
    }
    return null;
  }

  /** Find any open incident from the same source within a time window. */
  async findRecentIncidentForSource(userId: string, sourceLabel: string, withinHours = 4): Promise<CmdbIncident | null> {
    const cutoff = new Date(Date.now() - withinHours * 3_600_000).toISOString();
    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents WHERE user_id = ? AND status NOT IN ('closed', 'cancelled', 'resolved') AND opened_at >= ? ORDER BY opened_at DESC`,
      [userId, cutoff],
    );
    const incidents = rows.map(rowToIncident);
    const srcLower = sourceLabel.toLowerCase();
    return incidents.find(inc => inc.title.toLowerCase().includes(srcLower)) ?? null;
  }

  /**
   * Find auto-recovery candidates: monitor-created incidents that are still 'open',
   * have no user-authored fields filled (v2011: notes written by the change motor do not count),
   * are not linked to a problem (v2011: except automatically detected patterns), and whose
   * updated_at is older than minAgeMinutes.
   *
   * Source-based filtering (by title prefix) must be done in the caller after fetch,
   * since incidents don't have an explicit source column.
   */
  async findRecoveryCandidates(userId: string, minAgeMinutes: number): Promise<CmdbIncident[]> {
    const cutoffIso = new Date(Date.now() - minAgeMinutes * 60_000).toISOString();
    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents
       WHERE user_id = ?
         AND status = 'open'
         AND detected_by = 'monitor'
         AND updated_at <= ?
         AND (lessons_learned IS NULL OR lessons_learned = '')
         AND (action_items IS NULL OR action_items = '')
         AND (postmortem IS NULL OR postmortem = '')
         AND (problem_id IS NULL OR problem_id = '' OR problem_id IN (SELECT id FROM cmdb_problems WHERE detected_by = 'pattern_detection'))
       ORDER BY updated_at ASC
       LIMIT 200`,
      [userId, cutoffIso],
    );
    return rows.map(rowToIncident).filter(i => nurMotorNotizen(i.investigationNotes));
  }

  /** Append a new alert message to an existing incident's symptoms. */
  async appendSymptoms(userId: string, id: string, newSymptom: string): Promise<void> {
    const existing = await this.getIncidentById(userId, id);
    if (!existing) return;
    const now = new Date().toISOString();
    const localTs = fmtLocalTime(now, this.timezone);
    const entry = `${localTs} ${newSymptom}`;
    const updated = existing.symptoms
      ? `${existing.symptoms}\n---\n${entry}`
      : entry;
    await this.db.execute(
      `UPDATE cmdb_incidents SET symptoms = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
      [updated, now, id, userId],
    );
  }

  /**
   * v633 T3.5 — Find a recently-resolved/closed incident that matches the same root cause
   * (same source-prefix + ≥1 shared distinguishing keyword) within the last `withinHours`
   * window. Used to prefer "re-open + recurrence_count++" over creating a fresh duplicate
   * incident every time the same flapping condition fires.
   */
  async findRecentResolvedDuplicate(userId: string, sourceLabel: string, titleKeywords: string[], withinHours = 24, gleicherTitel?: (titel: string) => boolean): Promise<CmdbIncident | null> {
    const cutoffIso = new Date(Date.now() - withinHours * 3_600_000).toISOString();
    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents
       WHERE user_id = ? AND status IN ('resolved', 'closed') AND (resolved_at >= ? OR closed_at >= ? OR updated_at >= ?)
       ORDER BY updated_at DESC LIMIT 50`,
      [userId, cutoffIso, cutoffIso, cutoffIso],
    );
    const all = (rows as any[]).map(rowToIncident);
    // v1183 — gleiche Regel wie findOpenIncidentForAsset (vorher: EIN Wort reichte).
    for (const inc of all) {
      if (gleicherTitel ? gleicherTitel(inc.title) : passtZuIncidentTitel(inc.title, sourceLabel, titleKeywords)) return inc;
    }
    return null;
  }

  /**
   * v633 T3.5 — Re-open a resolved/closed incident, bump recurrence_count, append a re-open
   * note to symptoms with the new alert text. Keeps a single incident over multiple flap
   * cycles instead of N duplicates.
   */
  async reopenIncident(userId: string, id: string, newSymptom: string): Promise<CmdbIncident | null> {
    const existing = await this.getIncidentById(userId, id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const localTs = fmtLocalTime(now, this.timezone);
    const newCount = (existing.recurrenceCount ?? 0) + 1;
    const entry = `${localTs} [Re-Open #${newCount}] ${newSymptom}`;
    const newSymptoms = existing.symptoms ? `${existing.symptoms}\n---\n${entry}` : entry;
    await this.db.execute(
      `UPDATE cmdb_incidents SET
         status = 'open',
         symptoms = ?,
         recurrence_count = ?,
         last_recurrence_at = ?,
         resolved_at = NULL,
         closed_at = NULL,
         updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [newSymptoms, newCount, now, now, id, userId],
    );
    return this.getIncidentById(userId, id);
  }

  /**
   * v633 T3.3 — MTTR aggregation: returns mean/median time-to-resolve per asset (or overall).
   * Filters to incidents that have both `opened_at` and `resolved_at` within `windowDays`.
   */
  async mttrReport(userId: string, opts?: { windowDays?: number }): Promise<Array<{
    scope: string; assetId?: string; count: number; meanMinutes: number; medianMinutes: number;
    p95Minutes: number; recurrenceTotal: number;
  }>> {
    const windowDays = opts?.windowDays ?? 30;
    const cutoffIso = new Date(Date.now() - windowDays * 86400_000).toISOString();
    const rows = await this.db.query(
      `SELECT affected_asset_ids, opened_at, resolved_at, recurrence_count FROM cmdb_incidents
       WHERE user_id = ? AND resolved_at IS NOT NULL AND opened_at >= ?`,
      [userId, cutoffIso],
    ) as Array<{ affected_asset_ids: string; opened_at: string; resolved_at: string; recurrence_count: number | null }>;

    interface Bucket { durations: number[]; recurrences: number }
    const byAsset = new Map<string, Bucket>();
    const overall: Bucket = { durations: [], recurrences: 0 };
    for (const r of rows) {
      const durMin = (new Date(r.resolved_at).getTime() - new Date(r.opened_at).getTime()) / 60_000;
      if (!isFinite(durMin) || durMin < 0) continue;
      overall.durations.push(durMin);
      overall.recurrences += Number(r.recurrence_count ?? 0);
      const assetIds = parseJsonArray(r.affected_asset_ids);
      for (const aid of assetIds) {
        const b = byAsset.get(aid) ?? { durations: [], recurrences: 0 };
        b.durations.push(durMin);
        b.recurrences += Number(r.recurrence_count ?? 0);
        byAsset.set(aid, b);
      }
    }

    function summarize(b: Bucket, scope: string, assetId?: string) {
      const sorted = [...b.durations].sort((x, y) => x - y);
      const n = sorted.length;
      if (n === 0) return null;
      const mean = sorted.reduce((s, x) => s + x, 0) / n;
      const median = sorted[Math.floor(n / 2)];
      const p95 = sorted[Math.floor(n * 0.95)] ?? sorted[n - 1];
      return { scope, assetId, count: n, meanMinutes: Math.round(mean), medianMinutes: Math.round(median), p95Minutes: Math.round(p95), recurrenceTotal: b.recurrences };
    }

    const results: Array<{ scope: string; assetId?: string; count: number; meanMinutes: number; medianMinutes: number; p95Minutes: number; recurrenceTotal: number }> = [];
    const allRow = summarize(overall, 'all');
    if (allRow) results.push(allRow);
    for (const [aid, b] of byAsset) {
      const row = summarize(b, 'asset', aid);
      if (row) results.push(row);
    }
    return results.sort((a, b) => b.meanMinutes - a.meanMinutes);
  }

  /**
   * v634 T4.1 — Service-Health-Score (0-100, higher = better) je Service.
   *
   * Aggregiert über die letzten `windowDays` (default 30):
   *   - 30 Punkte: Incident-Last (Anzahl × Severity-Gewicht; critical=5/high=3/medium=1)
   *   - 30 Punkte: Recurrence-Burden (Summe recurrence_count)
   *   - 20 Punkte: Component-Health (down/degraded/unknown counts)
   *   - 20 Punkte: Aktuelle health_status des Service (down → 0, degraded → 10, unknown → 14, healthy → 20)
   *
   * Reine Heuristik — Ziel ist ein vergleichbarer Indikator pro Service, nicht eine wissenschaftliche Metrik.
   */
  async serviceHealthScore(userId: string, opts?: { windowDays?: number; serviceId?: string }): Promise<Array<{
    serviceId: string; serviceName: string; score: number; incidentCount: number; severityWeight: number;
    recurrenceTotal: number; componentDown: number; componentDegraded: number; currentHealth: string;
  }>> {
    const windowDays = opts?.windowDays ?? 30;
    const cutoffIso = new Date(Date.now() - windowDays * 86400_000).toISOString();
    const services = await this.listServices(userId, opts?.serviceId ? undefined : undefined);
    const filtered = opts?.serviceId ? services.filter(s => s.id === opts.serviceId) : services;

    // Bulk-fetch all incidents in window
    const incidentRows = await this.db.query(
      `SELECT affected_service_ids, severity, recurrence_count FROM cmdb_incidents
       WHERE user_id = ? AND opened_at >= ?`,
      [userId, cutoffIso],
    ) as Array<{ affected_service_ids: string; severity: string; recurrence_count: number | null }>;

    const SEV_WEIGHT: Record<string, number> = { critical: 5, high: 3, medium: 1, low: 0.5 };
    const HEALTH_SCORE: Record<string, number> = { healthy: 20, unknown: 14, degraded: 10, down: 0 };

    const results: Array<{ serviceId: string; serviceName: string; score: number; incidentCount: number; severityWeight: number; recurrenceTotal: number; componentDown: number; componentDegraded: number; currentHealth: string }> = [];

    for (const svc of filtered) {
      let incidentCount = 0;
      let severityWeight = 0;
      let recurrenceTotal = 0;
      for (const inc of incidentRows) {
        const services = parseJsonArray(inc.affected_service_ids);
        if (!services.includes(svc.id)) continue;
        incidentCount++;
        severityWeight += SEV_WEIGHT[inc.severity] ?? 1;
        recurrenceTotal += Number(inc.recurrence_count ?? 0);
      }
      // Component-Health
      const components = svc.components ?? [];
      const componentDown = components.filter((c: any) => c.healthStatus === 'down').length;
      const componentDegraded = components.filter((c: any) => c.healthStatus === 'degraded' || c.healthStatus === 'unknown').length;

      const incidentPenalty = Math.min(30, severityWeight * 2);              // up to 30 lost
      const recurrencePenalty = Math.min(30, recurrenceTotal * 3);            // up to 30 lost
      const componentPenalty = Math.min(20, componentDown * 5 + componentDegraded * 2); // up to 20 lost
      const healthPoints = HEALTH_SCORE[svc.healthStatus] ?? 14;              // 0..20

      const score = Math.max(0, Math.round(100 - incidentPenalty - recurrencePenalty - componentPenalty - (20 - healthPoints)));
      results.push({
        serviceId: svc.id, serviceName: svc.name, score,
        incidentCount, severityWeight, recurrenceTotal,
        componentDown, componentDegraded, currentHealth: svc.healthStatus,
      });
    }

    return results.sort((a, b) => a.score - b.score); // worst first
  }

  /**
   * v634 T4.2 — Observe a service-to-service cascade. Called when a new incident is
   * created shortly after a different-service incident — we just upsert the (source,target)
   * pair and incrementally average the delay.
   */
  async observeCascade(userId: string, sourceServiceId: string, targetServiceId: string, delayMinutes: number): Promise<void> {
    if (sourceServiceId === targetServiceId) return;
    const existing = await this.db.queryOne(
      `SELECT * FROM cmdb_service_cascades WHERE user_id = ? AND source_service_id = ? AND target_service_id = ?`,
      [userId, sourceServiceId, targetServiceId],
    ) as Record<string, unknown> | undefined;
    const now = new Date().toISOString();
    if (existing) {
      const oldCount = Number(existing.observed_count);
      const oldAvg = Number(existing.avg_delay_minutes);
      const newAvg = (oldAvg * oldCount + delayMinutes) / (oldCount + 1);
      await this.db.execute(
        `UPDATE cmdb_service_cascades SET observed_count = ?, last_observed_at = ?, avg_delay_minutes = ?
         WHERE user_id = ? AND source_service_id = ? AND target_service_id = ?`,
        [oldCount + 1, now, newAvg, userId, sourceServiceId, targetServiceId],
      );
    } else {
      await this.db.execute(
        `INSERT INTO cmdb_service_cascades (id, user_id, source_service_id, target_service_id, observed_count, first_observed_at, last_observed_at, avg_delay_minutes)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        [randomUUID(), userId, sourceServiceId, targetServiceId, now, now, delayMinutes],
      );
    }
  }

  async listCascades(userId: string, opts?: { minObservations?: number; limit?: number }): Promise<Array<{
    sourceServiceId: string; targetServiceId: string; observedCount: number;
    firstObservedAt: string; lastObservedAt: string; avgDelayMinutes: number;
  }>> {
    const minObs = opts?.minObservations ?? 2;
    const limit = opts?.limit ?? 50;
    const rows = await this.db.query(
      `SELECT * FROM cmdb_service_cascades WHERE user_id = ? AND observed_count >= ?
       ORDER BY observed_count DESC, last_observed_at DESC LIMIT ?`,
      [userId, minObs, limit],
    ) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      sourceServiceId: r.source_service_id as string,
      targetServiceId: r.target_service_id as string,
      observedCount: Number(r.observed_count),
      firstObservedAt: r.first_observed_at as string,
      lastObservedAt: r.last_observed_at as string,
      avgDelayMinutes: Number(r.avg_delay_minutes),
    }));
  }

  /**
   * v634 T4.3 — Find recently-closed incidents (last `withinHours`) that have no
   * `lessons_learned` / `postmortem` filled. Used by the post-incident-review job to
   * ask the user "Was war die Root-Cause?" once per closed incident.
   */
  async findClosedIncidentsWithoutPir(userId: string, withinHours = 24): Promise<CmdbIncident[]> {
    const cutoffIso = new Date(Date.now() - withinHours * 3_600_000).toISOString();
    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents
       WHERE user_id = ? AND status = 'closed' AND closed_at >= ?
         AND (lessons_learned IS NULL OR lessons_learned = '')
         AND (postmortem IS NULL OR postmortem = '')
       ORDER BY closed_at DESC LIMIT 20`,
      [userId, cutoffIso],
    );
    return (rows as any[]).map(rowToIncident);
  }

  /**
   * v634 T4.4 — Find active incidents that risk SLA-breach. For each open/investigating
   * incident on an asset/service with an `sla.mttrMinutes` target, compute projected
   * resolution time (`opened_at + mttr_median_for_asset`) and flag if it would exceed SLA.
   *
   * Returns a flat list of risk-records that the caller can deliver as escalation reminders.
   */
  async slaBreachRisk(userId: string): Promise<Array<{
    incidentId: string; incidentTitle: string; assetId?: string; serviceId?: string;
    slaMttrMinutes: number; openedAt: string; minutesSinceOpened: number; minutesUntilBreach: number;
  }>> {
    const services = await this.listServices(userId);
    const mttrByAsset = new Map<string, number>();
    const mttrReport = await this.mttrReport(userId, { windowDays: 30 });
    for (const r of mttrReport) {
      if (r.scope === 'asset' && r.assetId) mttrByAsset.set(r.assetId, r.medianMinutes);
    }

    const rows = await this.db.query(
      `SELECT * FROM cmdb_incidents
       WHERE user_id = ? AND status IN ('open', 'investigating', 'acknowledged', 'mitigating')
       ORDER BY opened_at ASC LIMIT 100`,
      [userId],
    );
    const activeIncidents = (rows as any[]).map(rowToIncident);

    const results: Array<{ incidentId: string; incidentTitle: string; assetId?: string; serviceId?: string; slaMttrMinutes: number; openedAt: string; minutesSinceOpened: number; minutesUntilBreach: number }> = [];
    for (const inc of activeIncidents) {
      // Resolve SLA via service.sla.mttrMinutes
      let slaMttr: number | undefined;
      let svcId: string | undefined;
      for (const sid of inc.affectedServiceIds) {
        const s = services.find(x => x.id === sid);
        const m = (s?.sla as any)?.targets?.mttrMinutes;
        if (typeof m === 'number') { slaMttr = m; svcId = sid; break; }
      }
      if (!slaMttr) continue;

      const minutesSinceOpened = Math.round((Date.now() - new Date(inc.openedAt).getTime()) / 60_000);
      const minutesUntilBreach = slaMttr - minutesSinceOpened;
      // Use historical median to predict if we'll make it
      const aid = inc.affectedAssetIds[0];
      const expectedMinutes = aid ? mttrByAsset.get(aid) : undefined;
      const projectedMinutes = expectedMinutes ?? slaMttr / 2;
      // Risk = projected MTTR exceeds remaining budget
      if (projectedMinutes > minutesUntilBreach || minutesUntilBreach < 0) {
        results.push({
          incidentId: inc.id, incidentTitle: inc.title,
          assetId: aid, serviceId: svcId,
          slaMttrMinutes: slaMttr, openedAt: inc.openedAt,
          minutesSinceOpened, minutesUntilBreach,
        });
      }
    }
    return results.sort((a, b) => a.minutesUntilBreach - b.minutesUntilBreach);
  }

  // ── Services ───────────────────────────────────────────────

  async createService(userId: string, data: {
    name: string; description?: string; category?: ServiceCategory;
    environment?: CmdbEnvironment; url?: string; healthCheckUrl?: string;
    criticality?: ServiceCriticality; dependencies?: string[]; assetIds?: string[];
    owner?: string; documentation?: string; slaNotes?: string;
    maintenanceWindow?: string; tags?: string;
  }): Promise<CmdbService> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await this.db.execute(
      `INSERT INTO cmdb_services (
        id, user_id, name, description, category, environment, url, health_check_url,
        health_status, criticality, dependencies, asset_ids, owner, documentation,
        sla_notes, maintenance_window, tags, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, userId, data.name, data.description ?? null,
        data.category ?? null, data.environment ?? null,
        data.url ?? null, data.healthCheckUrl ?? null,
        data.criticality ?? 'medium',
        JSON.stringify(data.dependencies ?? []),
        JSON.stringify(data.assetIds ?? []),
        data.owner ?? null, data.documentation ?? null,
        data.slaNotes ?? null, data.maintenanceWindow ?? null,
        data.tags ?? null, now, now,
      ],
    );
    return (await this.getServiceById(userId, id))!;
  }

  async getServiceById(userId: string, id: string): Promise<CmdbService | null> {
    const row = await this.db.queryOne(`SELECT * FROM cmdb_services WHERE id = ? AND user_id = ?`, [id, userId]);
    return row ? rowToService(row) : null;
  }

  async listServices(userId: string, filters?: {
    category?: ServiceCategory; healthStatus?: ServiceHealthStatus; environment?: CmdbEnvironment;
  }): Promise<CmdbService[]> {
    let sql = `SELECT * FROM cmdb_services WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (filters?.category) { sql += ` AND category = ?`; params.push(filters.category); }
    if (filters?.healthStatus) { sql += ` AND health_status = ?`; params.push(filters.healthStatus); }
    if (filters?.environment) { sql += ` AND environment = ?`; params.push(filters.environment); }
    sql += ` ORDER BY CASE criticality WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, name`;
    const rows = await this.db.query(sql, params);
    return rows.map(rowToService);
  }

  async updateService(userId: string, id: string, updates: Partial<CmdbService>): Promise<CmdbService | null> {
    const existing = await this.getServiceById(userId, id);
    if (!existing) return null;

    const fields: string[] = [];
    const params: unknown[] = [];

    const simple: Record<string, string> = {
      name: 'name', description: 'description', category: 'category',
      environment: 'environment', url: 'url', healthCheckUrl: 'health_check_url',
      healthStatus: 'health_status', healthReason: 'health_reason', criticality: 'criticality',
      owner: 'owner', documentation: 'documentation', slaNotes: 'sla_notes',
      maintenanceWindow: 'maintenance_window', tags: 'tags',
    };

    for (const [key, col] of Object.entries(simple)) {
      if (key in updates) { fields.push(`${col} = ?`); params.push((updates as any)[key] ?? null); }
    }

    if (updates.dependencies) { fields.push(`dependencies = ?`); params.push(JSON.stringify(updates.dependencies)); }
    if (updates.assetIds) { fields.push(`asset_ids = ?`); params.push(JSON.stringify(updates.assetIds)); }
    if ((updates as any).components) { fields.push(`components = ?`); params.push(JSON.stringify((updates as any).components)); }
    if (updates.failureModes !== undefined) { fields.push('failure_modes = ?'); params.push(JSON.stringify(updates.failureModes)); }
    if ((updates as any).sla !== undefined) { fields.push('sla = ?'); params.push(JSON.stringify((updates as any).sla)); }
    if (updates.lastHealthCheck) { fields.push(`last_health_check = ?`); params.push(updates.lastHealthCheck); }

    if (fields.length === 0) return existing;
    fields.push(`updated_at = ?`); params.push(new Date().toISOString());
    params.push(existing.id, userId);  // Use full UUID, not caller's short ID

    await this.db.execute(`UPDATE cmdb_services SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, params);
    return this.getServiceById(userId, id);
  }

  async updateServiceHealth(userId: string, id: string, status: ServiceHealthStatus, reason?: string, components?: import('@alfred/types').ServiceComponent[]): Promise<void> {
    const now = new Date().toISOString();
    const fields = ['health_status = ?', 'last_health_check = ?', 'updated_at = ?'];
    const params: unknown[] = [status, now, now];
    if (reason !== undefined) { fields.push('health_reason = ?'); params.push(reason); }
    if (components) { fields.push('components = ?'); params.push(JSON.stringify(components)); }
    params.push(id, userId);
    await this.db.execute(`UPDATE cmdb_services SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, params);
  }

  /** Find all services that reference a given asset (via asset_ids or components). */
  async getServicesForAsset(userId: string, assetId: string): Promise<CmdbService[]> {
    // JSON scan: check both asset_ids array and components[].assetId
    const rows = await this.db.query(
      `SELECT * FROM cmdb_services WHERE user_id = ? AND (asset_ids LIKE ? OR components LIKE ?)`,
      [userId, `%${assetId}%`, `%${assetId}%`],
    );
    return rows.map(rowToService).filter(s =>
      s.assetIds.includes(assetId) || s.components.some(c => c.assetId === assetId),
    );
  }

  async deleteService(userId: string, id: string): Promise<boolean> {
    const result = await this.db.execute('DELETE FROM cmdb_services WHERE id = ? AND user_id = ?', [id, userId]);
    return result.changes > 0;
  }

  // ── Change Requests ────────────────────────────────────────

  async createChangeRequest(userId: string, data: {
    title: string; description?: string; type?: ChangeRequestType;
    riskLevel?: IncidentSeverity; affectedAssetIds?: string[]; affectedServiceIds?: string[];
    implementationPlan?: string; rollbackPlan?: string; testPlan?: string;
    scheduledAt?: string; linkedIncidentId?: string;
  }): Promise<CmdbChangeRequest> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await this.db.execute(
      `INSERT INTO cmdb_change_requests (
        id, user_id, title, description, type, status, risk_level,
        affected_asset_ids, affected_service_ids, implementation_plan, rollback_plan,
        test_plan, scheduled_at, linked_incident_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, userId, data.title, data.description ?? null,
        data.type ?? 'normal', data.riskLevel ?? 'medium',
        JSON.stringify(data.affectedAssetIds ?? []),
        JSON.stringify(data.affectedServiceIds ?? []),
        data.implementationPlan ?? null, data.rollbackPlan ?? null,
        data.testPlan ?? null, data.scheduledAt ?? null,
        data.linkedIncidentId ?? null, now, now,
      ],
    );
    return (await this.getChangeRequestById(userId, id))!;
  }

  async getChangeRequestById(userId: string, id: string): Promise<CmdbChangeRequest | null> {
    const row = await this.db.queryOne(`SELECT * FROM cmdb_change_requests WHERE id = ? AND user_id = ?`, [id, userId]);
    if (row) return rowToChangeRequest(row);
    // v1729 — Kurz-ID (Realfall 01.11.: Entwurf 4bc22637 lesbar, update/complete meldeten „nicht gefunden“); nur bei genau einem Treffer
    if (id.length >= 6 && id.length <= 12 && /^[0-9a-f]+$/i.test(id)) {
      const rows = await this.db.query(`SELECT * FROM cmdb_change_requests WHERE id LIKE ? AND user_id = ? LIMIT 2`, [id.toLowerCase() + '%', userId]);
      if (rows.length === 1) return rowToChangeRequest(rows[0]!);
    }
    return null;
  }

  async listChangeRequests(userId: string, filters?: {
    status?: ChangeRequestStatus; type?: ChangeRequestType; limit?: number;
  }): Promise<CmdbChangeRequest[]> {
    let sql = `SELECT * FROM cmdb_change_requests WHERE user_id = ?`;
    const params: unknown[] = [userId];
    if (filters?.status) { sql += ` AND status = ?`; params.push(filters.status); }
    if (filters?.type) { sql += ` AND type = ?`; params.push(filters.type); }
    sql += ` ORDER BY created_at DESC LIMIT ?`;
    params.push(filters?.limit ?? 100);
    const rows = await this.db.query(sql, params);
    return rows.map(rowToChangeRequest);
  }

  async updateChangeRequest(userId: string, id: string, updates: Partial<{
    title: string; description: string; type: ChangeRequestType;
    status: ChangeRequestStatus; riskLevel: IncidentSeverity;
    affectedAssetIds: string[]; affectedServiceIds: string[];
    implementationPlan: string; rollbackPlan: string; testPlan: string;
    scheduledAt: string; result: string; prUrl: string;
  }>): Promise<CmdbChangeRequest | null> {
    const existing = await this.getChangeRequestById(userId, id);
    if (!existing) return null;
    // I3 — bei Changes mit Schritten führt kein allgemeiner Weg (ITSM-Skill, Web-PATCH, Sammelaktion) zu Freigabe oder Ausführung;
    // Titel/Typ/Risiko/Pläne/Termin/betroffene Assets ändern nur über setzeSchritte (neue Prüfung, Freigabe verfällt).
    if (existing.schritte?.length) {
      if (updates.status && SCHRITT_GESCHUETZTE_STATUS.has(updates.status)) throw new Error(SCHRITT_CHANGE_GESPERRT);
      const erlaubt = new Set(['status', 'description', 'result', 'prUrl']);
      if (Object.keys(updates).some(k => !erlaubt.has(k))) throw new Error('Change mit Schritten: Plan, Termin, Risiko und betroffene Assets nur über die Infrastruktur-Planung ändern (neue Prüfung, Freigabe verfällt)');
    }

    const fields: string[] = [];
    const params: unknown[] = [];
    const now = new Date().toISOString();

    const simple: Record<string, string> = {
      title: 'title', description: 'description', type: 'type',
      riskLevel: 'risk_level', implementationPlan: 'implementation_plan',
      rollbackPlan: 'rollback_plan', testPlan: 'test_plan',
      scheduledAt: 'scheduled_at', result: 'result',
      prUrl: 'pr_url',
    };

    for (const [key, col] of Object.entries(simple)) {
      if (key in updates) { fields.push(`${col} = ?`); params.push((updates as any)[key] ?? null); }
    }

    if (updates.affectedAssetIds) { fields.push(`affected_asset_ids = ?`); params.push(JSON.stringify(updates.affectedAssetIds)); }
    if (updates.affectedServiceIds) { fields.push(`affected_service_ids = ?`); params.push(JSON.stringify(updates.affectedServiceIds)); }

    if (updates.status && updates.status !== existing.status) {
      fields.push(`status = ?`); params.push(updates.status);
      if (updates.status === 'in_progress' && !existing.startedAt) { fields.push(`started_at = ?`); params.push(now); }
      if (['completed', 'failed', 'rolled_back'].includes(updates.status) && !existing.completedAt) { fields.push(`completed_at = ?`); params.push(now); }
    }

    if (fields.length === 0) return existing;
    fields.push(`updated_at = ?`); params.push(now);
    params.push(existing.id, userId);  // Use full UUID, not caller's short ID

    await this.db.execute(`UPDATE cmdb_change_requests SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, params);
    return this.getChangeRequestById(userId, existing.id);
  }

  /** I3 — Change mit Schritten anlegen (Status submitted, wenn die Prüfung ohne Fehler war, sonst draft). */
  async legeSchrittChangeAn(userId: string, d: ChangeSchrittDaten): Promise<CmdbChangeRequest> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await this.db.execute(
      `INSERT INTO cmdb_change_requests (
        id, user_id, title, description, type, status, risk_level, affected_asset_ids, affected_service_ids,
        implementation_plan, rollback_plan, test_plan, scheduled_at, schritte, vorhaben_id, abhaengig_von, ausfall_minuten,
        auswirkung, pruefung, fingerabdruck, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, d.title, d.description ?? null, d.type, d.pruefung.fehler.length ? 'draft' : 'submitted', d.riskLevel,
        JSON.stringify(d.affectedAssetIds), JSON.stringify(d.affectedServiceIds), d.implementationPlan, d.rollbackPlan, d.testPlan,
        d.scheduledAt ?? null, JSON.stringify(d.schritte), d.vorhabenId ?? null, JSON.stringify(d.abhaengigVon), d.ausfallMinuten ?? null,
        d.auswirkung === undefined ? null : JSON.stringify(d.auswirkung), JSON.stringify(d.pruefung), d.fingerabdruck, now, now],
    );
    return this.verknuepfeAnlass(userId, (await this.getChangeRequestById(userId, id))!);
  }

  /** v2013 — Incident, dessentwegen der Change geplant ist (in Titel oder Begründung genannt); Halt-Incidents des Motors zählen nicht */
  async anlassIncidents(userId: string, c: Pick<CmdbChangeRequest, 'title' | 'description' | 'linkedIncidentId'>): Promise<CmdbIncident[]> {
    const out = new Map<string, CmdbIncident>();
    for (const id of [...genannteIncidentIds(c.title, c.description), ...(c.linkedIncidentId ? [c.linkedIncidentId] : [])]) {
      const i = await this.getIncidentById(userId, id);
      if (i && i.detectedBy !== 'change-motor') out.set(i.id, i);
    }
    return [...out.values()];
  }

  /** v2013 — Change mit seinem Anlass verknüpfen; eine bestehende Verknüpfung (z. B. Halt-Incident) bleibt */
  async verknuepfeAnlass(userId: string, c: CmdbChangeRequest): Promise<CmdbChangeRequest> {
    if (c.linkedIncidentId) return c;
    const i = (await this.anlassIncidents(userId, c))[0];
    if (!i) return c;
    await this.db.execute('UPDATE cmdb_change_requests SET linked_incident_id = ? WHERE id = ? AND user_id = ?', [i.id, c.id, userId]);
    return { ...c, linkedIncidentId: i.id };
  }

  /**
   * I3 — Plan eines Changes mit Schritten ersetzen. Ändert sich der Fingerabdruck, verfällt eine Freigabe (Status zurück auf
   * submitted bzw. draft bei Prüffehlern). Laufende oder abgeschlossene Changes bleiben unverändert.
   */
  async setzeSchritte(userId: string, id: string, d: ChangeSchrittDaten, o: { haltOhneWirkung?: boolean; korrekturAb?: number } = {}): Promise<CmdbChangeRequest> {
    const e = await this.getChangeRequestById(userId, id);
    if (!e) throw new Error(`Change ${id} nicht gefunden`);
    const angehalten = e.status === 'in_progress' && (e.lauf as { phase?: string } | undefined)?.phase === 'angehalten';
    // v1661 — angehalten MIT Wirkung, korrigiert ab dem Haltepunkt (der Aufrufer übernimmt die gelaufenen Schritte unverändert):
    // Plan und Fingerabdruck neu, Lauf und Status bleiben, die Freigabe verfällt
    if (o.korrekturAb !== undefined) {
      // v1685 — Realfall 26.10. (Matrix J wartete bei Schritt 19 auf den Owner und belegte die UDM, die nötige Korrektur J1 wartete auf J):
      // auch ein Change, der bei einem Owner-Schritt wartet, ist ab dort korrigierbar; die offene Owner-Frage verfällt, er gilt als angehalten
      const wartetOwner = e.status === 'in_progress' && (e.lauf as { phase?: string } | undefined)?.phase === 'wartet_owner';
      if (!angehalten && !wartetOwner) throw new Error(`Change ist ${e.status} — Korrektur ab Haltepunkt nur bei einem angehaltenen oder auf den Owner wartenden Change`);
      const alt = { ...(e.lauf as Record<string, unknown>) };
      if (wartetOwner) { delete alt.frage; alt.phase = 'angehalten'; alt.grund = `Plan ab Schritt ${o.korrekturAb} korrigiert (wartete auf den Owner)`; }
      // v1759 — Realfall 03.11. (25958184): wurde die AKTION des Haltepunkts korrigiert, darf das Wiederholen nicht nur die Prüfung
      // laufen lassen — die alte, gelungene Aktion ist nicht die neue (deren Beleg fehlte)
      const aktionTeil = (s: unknown) => { const x = (s ?? {}) as Record<string, unknown>; return JSON.stringify([x.art, x.skill, x.aktion, x.parameter]); };
      const amHalt = (l: unknown) => ((l ?? []) as Array<{ nr?: number }>).find(s => s.nr === o.korrekturAb);
      const aktionGeaendert = aktionTeil(amHalt(e.schritte)) !== aktionTeil(amHalt(d.schritte));
      const lauf = { ...alt, korrektur: { abSchritt: o.korrekturAb, zeit: new Date().toISOString(), ...(aktionGeaendert ? { aktionGeaendert: true } : {}) } };
      await this.db.execute(
        // v1662 — alle Plan-Felder wie beim normalen Ändern (Titel, Typ, Risiko, Assets, Abhängigkeiten gehen in den Fingerabdruck ein)
        `UPDATE cmdb_change_requests SET title = ?, description = ?, type = ?, risk_level = ?, affected_asset_ids = ?, affected_service_ids = ?, implementation_plan = ?, rollback_plan = ?, test_plan = ?,
          scheduled_at = ?, schritte = ?, vorhaben_id = ?, abhaengig_von = ?, ausfall_minuten = ?, auswirkung = ?, pruefung = ?,
          fingerabdruck = ?, freigabe_fingerabdruck = NULL, freigegeben_at = NULL, freigegeben_ueber = NULL, freigabe_anfrage = NULL, lauf = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'in_progress'`,
        [d.title, d.description ?? null, d.type, d.riskLevel, JSON.stringify(d.affectedAssetIds), JSON.stringify(d.affectedServiceIds), d.implementationPlan, d.rollbackPlan, d.testPlan,
          d.scheduledAt ?? null, JSON.stringify(d.schritte), d.vorhabenId ?? null, JSON.stringify(d.abhaengigVon), d.ausfallMinuten ?? null, d.auswirkung === undefined ? null : JSON.stringify(d.auswirkung),
          JSON.stringify(d.pruefung), d.fingerabdruck, JSON.stringify(lauf), new Date().toISOString(), e.id, userId],
      );
      return (await this.getChangeRequestById(userId, e.id))!;
    }
    // v1644 — angehalten, aber noch ohne Wirkung (der Aufrufer prüft das): Plan überarbeiten, Lauf verwerfen, neue Freigabe nötig
    // v1787 — Realfall 10.11. (bc771a88 wartete bei Schritt 2 auf den Owner, nur Schritt 1 hatte gelesen): auch ein wartender Change ohne Wirkung
    const wartetOhneWirkung = e.status === 'in_progress' && (e.lauf as { phase?: string } | undefined)?.phase === 'wartet_owner';
    const haltNeu = o.haltOhneWirkung === true && (angehalten || wartetOhneWirkung);
    if (!haltNeu && !['draft', 'submitted', 'approved'].includes(e.status)) throw new Error(`Change ist ${e.status} — Plan nicht mehr änderbar`);
    if (haltNeu) await this.db.execute('UPDATE cmdb_change_requests SET lauf = NULL, started_at = NULL, completed_at = NULL, status = ? WHERE id = ? AND user_id = ?', ['submitted', e.id, userId]);
    const freigabeBleibt = e.status === 'approved' && e.freigabeFingerabdruck === d.fingerabdruck && !d.pruefung.fehler.length;
    const status = freigabeBleibt ? 'approved' : d.pruefung.fehler.length ? 'draft' : 'submitted';
    await this.db.execute(
      `UPDATE cmdb_change_requests SET title = ?, description = ?, type = ?, status = ?, risk_level = ?, affected_asset_ids = ?, affected_service_ids = ?,
        implementation_plan = ?, rollback_plan = ?, test_plan = ?, scheduled_at = ?, schritte = ?, vorhaben_id = ?, abhaengig_von = ?, ausfall_minuten = ?,
        auswirkung = ?, pruefung = ?, fingerabdruck = ?, freigabe_fingerabdruck = ?, freigegeben_at = ?, freigegeben_ueber = ?, freigabe_anfrage = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [d.title, d.description ?? null, d.type, status, d.riskLevel, JSON.stringify(d.affectedAssetIds), JSON.stringify(d.affectedServiceIds),
        d.implementationPlan, d.rollbackPlan, d.testPlan, d.scheduledAt ?? null, JSON.stringify(d.schritte), d.vorhabenId ?? null,
        JSON.stringify(d.abhaengigVon), d.ausfallMinuten ?? null, d.auswirkung === undefined ? null : JSON.stringify(d.auswirkung),
        JSON.stringify(d.pruefung), d.fingerabdruck, freigabeBleibt ? e.freigabeFingerabdruck! : null, freigabeBleibt ? e.freigegebenAt ?? null : null,
        freigabeBleibt ? e.freigegebenUeber ?? null : null, new Date().toISOString(), e.id, userId],
    );
    return (await this.getChangeRequestById(userId, e.id))!;
  }

  /**
   * I4 — Statuswechsel und Laufzustand durch den Ausführungsmotor (einziger Weg zu in_progress/completed/failed/rolled_back für
   * Changes mit Schritten). Start nur aus approved und nur, wenn die Freigabe genau den aktuellen Plan deckt.
   */
  /**
   * v1640 — Owner 24.10. („was soll man mit den 4 in Planung machen?“): einen nie gestarteten Change verwerfen (Entwurf, eingereicht
   * oder freigegeben, ohne Lauf) → cancelled mit Grund. Gestartete Changes laufen weiter über den Motor (abbrechen/Rückweg).
   */
  async verwerfen(userId: string, id: string, grund: string): Promise<CmdbChangeRequest> {
    const e = await this.getChangeRequestById(userId, id);
    if (!e) throw new Error(`Change ${id} nicht gefunden`);
    if (!['draft', 'submitted', 'approved'].includes(e.status) || (e.lauf && (e.lauf as { start?: string }).start)) throw new Error(`Change ${e.id.slice(0, 8)} ist ${e.status}${e.lauf ? ' und schon gestartet' : ''} — verwerfen geht nur vor dem Start`);
    const now = new Date().toISOString();
    await this.db.execute(`UPDATE cmdb_change_requests SET status = ?, result = ?, completed_at = ?, freigabe_fingerabdruck = NULL, updated_at = ? WHERE id = ? AND user_id = ?`, ['cancelled', `Verworfen vor dem Start: ${grund}`.slice(0, 2000), now, now, e.id, userId]);
    return (await this.getChangeRequestById(userId, e.id))!;
  }

  async motorSetze(userId: string, id: string, d: { status?: 'in_progress' | 'completed' | 'failed' | 'rolled_back' | 'cancelled'; lauf: unknown; result?: string; linkedIncidentId?: string }): Promise<CmdbChangeRequest> {
    const e = await this.getChangeRequestById(userId, id);
    if (!e?.schritte?.length) throw new Error(`Change ${id} nicht gefunden oder ohne Schritte`);
    // I4b — nach Abschluss: Rückweg nach einer vom Change verursachten Störung (nur nach Owner-Ja, siehe Motor)
    const erlaubt: Record<string, string[]> = { approved: ['in_progress'], in_progress: ['completed', 'failed', 'rolled_back', 'cancelled'], completed: ['rolled_back', 'failed'], cancelled: [] };
    if (d.status && d.status !== e.status) {
      if (!(erlaubt[e.status] ?? []).includes(d.status)) throw new Error(`Motor: Wechsel ${e.status} → ${d.status} nicht erlaubt`);
      if (d.status === 'in_progress' && (!e.freigabeFingerabdruck || e.freigabeFingerabdruck !== e.fingerabdruck)) throw new Error('Motor: Freigabe deckt den aktuellen Plan nicht');
    }
    const now = new Date().toISOString();
    const felder = ['lauf = ?', 'updated_at = ?'];
    const werte: unknown[] = [JSON.stringify(d.lauf), now];
    if (d.status && d.status !== e.status) {
      felder.push('status = ?'); werte.push(d.status);
      if (d.status === 'in_progress' && !e.startedAt) { felder.push('started_at = ?'); werte.push(now); }
      if (['completed', 'failed', 'rolled_back', 'cancelled'].includes(d.status)) { felder.push('completed_at = ?'); werte.push(now); }
    }
    if (d.result !== undefined) { felder.push('result = ?'); werte.push(d.result); }
    // v1651 — auch der Incident eines Halts sofort (steht im Lauf): ein Neuplanen nach Halt ohne Wirkung verwirft den Lauf
    const incidentId = d.linkedIncidentId ?? (d.lauf as { incidentId?: string } | null | undefined)?.incidentId;
    // v2013 — der Halt-Incident verdrängt den Anlass: er muss ein Neuplanen überstehen, der Anlass steht auch in Titel/Begründung
    if (incidentId && incidentId !== e.linkedIncidentId) { felder.push('linked_incident_id = ?'); werte.push(incidentId); }
    werte.push(e.id, userId);
    await this.db.execute(`UPDATE cmdb_change_requests SET ${felder.join(', ')} WHERE id = ? AND user_id = ?`, werte);
    return (await this.getChangeRequestById(userId, e.id))!;
  }

  /**
   * I4b Teil 4 — Change aus einer vom Owner vorab freigegebenen Standard-Vorlage: Typ standard, sofort freigegeben für genau seinen
   * Fingerabdruck (freigegeben_ueber = standard:<vorlage>). Der Aufrufer prüft Vorlagen-Freigabe, Grenzen und Planprüfung.
   */
  async legeStandardChangeAn(userId: string, d: ChangeSchrittDaten, vorlage: string): Promise<CmdbChangeRequest> {
    if (d.pruefung.fehler.length) throw new Error('Standard-Change mit Prüffehlern');
    const c = await this.legeSchrittChangeAn(userId, { ...d, type: 'standard' });
    const now = new Date().toISOString();
    await this.db.execute(`UPDATE cmdb_change_requests SET status = 'approved', freigabe_fingerabdruck = fingerabdruck, freigegeben_at = ?, freigegeben_ueber = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'submitted'`,
      [now, `standard:${vorlage}`, now, c.id, userId]);
    return (await this.getChangeRequestById(userId, c.id))!;
  }

  /** Einwand des Owners: ein noch nicht gestarteter Change mit Schritten fällt in den Entwurf zurück (Freigabe und Freigabe-Frage verfallen). */
  async sperreDurchEinwand(userId: string, id: string): Promise<string> {
    const e = await this.getChangeRequestById(userId, id);
    if (!e?.schritte?.length) throw new Error(`Change ${id} nicht gefunden oder ohne Schritte`);
    if (!['draft', 'submitted', 'approved'].includes(e.status)) return e.status;
    await this.db.execute("UPDATE cmdb_change_requests SET status = 'draft', freigabe_fingerabdruck = NULL, freigegeben_at = NULL, freigegeben_ueber = NULL, freigabe_anfrage = NULL, ankuendigung = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
      [new Date().toISOString(), e.id, userId]);
    return 'draft';
  }

  /** I4b — angekündigten Start und gesendete Benachrichtigungen am Change festhalten (Plan und Freigabe bleiben unberührt). */
  async setzeAnkuendigung(userId: string, id: string, a: { start?: string; gesendet: string[] }): Promise<void> {
    await this.db.execute('UPDATE cmdb_change_requests SET ankuendigung = ?, updated_at = ? WHERE id = ? AND user_id = ?', [JSON.stringify(a), new Date().toISOString(), id, userId]);
  }

  /** I3 — offene Freigabe-Frage am Change vermerken (nur Hash der Einmal-Freigabe, Gültigkeit, Fingerabdruck). */
  async setzeFreigabeAnfrage(userId: string, id: string, a: { hash: string; bis: string; fingerabdruck: string } | null): Promise<void> {
    await this.db.execute('UPDATE cmdb_change_requests SET freigabe_anfrage = ?, updated_at = ? WHERE id = ? AND user_id = ?', [a ? JSON.stringify(a) : null, new Date().toISOString(), id, userId]);
  }

  /**
   * I3 — Owner-Freigabe eines Changes mit Schritten: nur, wenn die gespeicherte Prüfung fehlerfrei ist und der freigegebene
   * Fingerabdruck dem aktuellen Plan entspricht. Der Aufrufer stellt sicher, dass die Freigabe vom Owner kommt.
   */
  async freigebeSchrittChange(userId: string, id: string, fingerabdruck: string, ueber: 'frage' | 'web' | 'app'): Promise<CmdbChangeRequest> {
    const e = await this.getChangeRequestById(userId, id);
    if (!e?.schritte?.length) throw new Error(`Change ${id} nicht gefunden oder ohne Schritte`);
    // v1661 — korrigierter angehaltener Change: Freigabe des neuen Plans, Status bleibt in_progress (der Motor macht am Haltepunkt weiter)
    const korrigiert = e.status === 'in_progress' && !!(e.lauf as { korrektur?: unknown; phase?: string } | undefined)?.korrektur && (e.lauf as { phase?: string }).phase === 'angehalten';
    if (e.status !== 'submitted' && !korrigiert) throw new Error(`Freigabe nur im Status submitted (ist ${e.status})`);
    if (e.pruefung?.fehler.length) throw new Error(`Prüfung nicht bestanden (${e.pruefung.fehler.length} Punkte)`);
    if (!e.fingerabdruck || e.fingerabdruck !== fingerabdruck) throw new Error('Der Plan hat sich seit der Freigabe-Frage geändert — Freigabe ungültig');
    const now = new Date().toISOString();
    if (korrigiert) {
      await this.db.execute(
        `UPDATE cmdb_change_requests SET freigabe_fingerabdruck = ?, freigegeben_at = ?, freigegeben_ueber = ?, freigabe_anfrage = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'in_progress' AND fingerabdruck = ?`,
        [fingerabdruck, now, ueber, now, e.id, userId, fingerabdruck],
      );
      const k = (await this.getChangeRequestById(userId, e.id))!;
      if (k.freigabeFingerabdruck !== fingerabdruck) throw new Error('Freigabe nicht gesetzt (Change hat sich parallel geändert)');
      return k;
    }
    await this.db.execute(
      `UPDATE cmdb_change_requests SET status = 'approved', freigabe_fingerabdruck = ?, freigegeben_at = ?, freigegeben_ueber = ?, freigabe_anfrage = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'submitted' AND fingerabdruck = ?`,
      [fingerabdruck, now, ueber, now, e.id, userId, fingerabdruck],
    );
    const neu = (await this.getChangeRequestById(userId, e.id))!;
    if (neu.status !== 'approved') throw new Error('Freigabe nicht gesetzt (Change hat sich parallel geändert)');
    return neu;
  }

  // ── SLA Events ────────────────────────────────────────────

  async createSlaEvent(userId: string, data: {
    targetType: 'service' | 'asset';
    targetId: string;
    eventType: SlaEvent['eventType'];
    details?: string;
  }): Promise<SlaEvent> {
    const id = randomUUID();
    const now = new Date().toISOString();
    await this.db.execute(
      `INSERT INTO sla_events (id, user_id, target_type, target_id, event_type, started_at, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, data.targetType, data.targetId, data.eventType, now, data.details ?? null, now],
    );
    return { id, userId, targetType: data.targetType, targetId: data.targetId, eventType: data.eventType, startedAt: now, details: data.details, createdAt: now };
  }

  async closeSlaEvent(userId: string, targetType: string, targetId: string, eventType: string): Promise<void> {
    const now = new Date().toISOString();
    const open = await this.db.queryOne(
      `SELECT id, started_at FROM sla_events WHERE user_id = ? AND target_type = ? AND target_id = ? AND event_type = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
      [userId, targetType, targetId, eventType],
    );
    if (open) {
      const startMs = new Date(open.started_at as string).getTime();
      const durationMinutes = (Date.now() - startMs) / 60_000;
      await this.db.execute(
        `UPDATE sla_events SET ended_at = ?, duration_minutes = ? WHERE id = ?`,
        [now, Math.round(durationMinutes * 100) / 100, open.id],
      );
    }
  }

  async getOpenSlaEvent(userId: string, targetType: string, targetId: string): Promise<SlaEvent | null> {
    const row = await this.db.queryOne(
      `SELECT * FROM sla_events WHERE user_id = ? AND target_type = ? AND target_id = ? AND event_type IN ('up', 'down', 'degraded') AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
      [userId, targetType, targetId],
    );
    return row ? rowToSlaEvent(row) : null;
  }

  async getSlaEvents(userId: string, targetType: string, targetId: string, since?: string, until?: string): Promise<SlaEvent[]> {
    let sql = `SELECT * FROM sla_events WHERE user_id = ? AND target_type = ? AND target_id = ?`;
    const params: unknown[] = [userId, targetType, targetId];
    if (since) { sql += ` AND started_at >= ?`; params.push(since); }
    if (until) { sql += ` AND (started_at <= ? OR ended_at IS NULL)`; params.push(until); }
    sql += ` ORDER BY started_at DESC`;
    const rows = await this.db.query(sql, params);
    return rows.map(rowToSlaEvent);
  }

  async getSlaBreaches(userId: string, since?: string): Promise<SlaEvent[]> {
    let sql = `SELECT * FROM sla_events WHERE user_id = ? AND event_type IN ('breach', 'warning')`;
    const params: unknown[] = [userId];
    if (since) { sql += ` AND started_at >= ?`; params.push(since); }
    sql += ` ORDER BY started_at DESC LIMIT 50`;
    const rows = await this.db.query(sql, params);
    return rows.map(rowToSlaEvent);
  }

  async calculateAvailability(userId: string, targetType: string, targetId: string, periodStart: string, periodEnd: string): Promise<{
    uptimePercent: number; downtimeMinutes: number; totalMinutes: number;
  }> {
    const startMs = new Date(periodStart).getTime();
    const endMs = new Date(periodEnd).getTime();
    const totalMinutes = (endMs - startMs) / 60_000;
    if (totalMinutes <= 0) return { uptimePercent: 100, downtimeMinutes: 0, totalMinutes: 0 };

    const rows = await this.db.query(
      `SELECT started_at, ended_at, duration_minutes FROM sla_events
       WHERE user_id = ? AND target_type = ? AND target_id = ? AND event_type = 'down'
       AND started_at <= ? AND (ended_at >= ? OR ended_at IS NULL)
       ORDER BY started_at`,
      [userId, targetType, targetId, periodEnd, periodStart],
    );

    let downtimeMinutes = 0;
    for (const r of rows) {
      const evStart = Math.max(new Date(r.started_at as string).getTime(), startMs);
      const evEnd = r.ended_at ? Math.min(new Date(r.ended_at as string).getTime(), endMs) : endMs;
      downtimeMinutes += Math.max(0, (evEnd - evStart) / 60_000);
    }

    const uptimePercent = totalMinutes > 0 ? ((totalMinutes - downtimeMinutes) / totalMinutes) * 100 : 100;
    return {
      uptimePercent: Math.round(uptimePercent * 1000) / 1000,
      downtimeMinutes: Math.round(downtimeMinutes * 100) / 100,
      totalMinutes: Math.round(totalMinutes),
    };
  }

  // ── Dashboard ──────────────────────────────────────────────

  async getDashboard(userId: string): Promise<{
    openIncidents: number; criticalIncidents: number;
    pendingChanges: number; scheduledChanges: number;
    servicesHealthy: number; servicesDegraded: number; servicesDown: number;
  }> {
    const incRows = await this.db.query(
      `SELECT status, severity, COUNT(*) as cnt FROM cmdb_incidents WHERE user_id = ? AND status NOT IN ('closed', 'cancelled', 'resolved') GROUP BY status, severity`,
      [userId],
    );
    let openIncidents = 0, criticalIncidents = 0;
    for (const r of incRows) {
      openIncidents += Number(r.cnt);
      if (r.severity === 'critical') criticalIncidents += Number(r.cnt);
    }

    const crRows = await this.db.query(
      `SELECT status, COUNT(*) as cnt FROM cmdb_change_requests WHERE user_id = ? AND status IN ('draft', 'submitted', 'approved', 'in_progress') GROUP BY status`,
      [userId],
    );
    let pendingChanges = 0, scheduledChanges = 0;
    for (const r of crRows) {
      pendingChanges += Number(r.cnt);
      if (r.status === 'approved') scheduledChanges += Number(r.cnt);
    }

    const svcRows = await this.db.query(
      `SELECT health_status, COUNT(*) as cnt FROM cmdb_services WHERE user_id = ? GROUP BY health_status`,
      [userId],
    );
    let servicesHealthy = 0, servicesDegraded = 0, servicesDown = 0;
    for (const r of svcRows) {
      if (r.health_status === 'healthy') servicesHealthy = Number(r.cnt);
      else if (r.health_status === 'degraded') servicesDegraded = Number(r.cnt);
      else if (r.health_status === 'down') servicesDown = Number(r.cnt);
    }

    return { openIncidents, criticalIncidents, pendingChanges, scheduledChanges, servicesHealthy, servicesDegraded, servicesDown };
  }
}
