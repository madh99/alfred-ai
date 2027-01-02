import type { AsyncDbAdapter } from '../db-adapter.js';
import { randomUUID } from 'node:crypto';

export type InsightStatus = 'pending' | 'acted' | 'dismissed' | 'snoozed' | 'expired';

/** v1343 — Ruhezeit, nach der ein erledigter oder abgelaufener Schlüssel als neue Episode wiederkommen darf. */
export const EPISODE_TAGE = 7;

/** v1343 — neue Episode: erledigt (acted) oder abgelaufen (expired) und seit EPISODE_TAGE unverändert. Verworfen, offen, später: nein. */
export function istNeueEpisode(z: { status: InsightStatus; updated_at?: string | null; acted_at?: string | null }, jetzt: number): boolean {
  if (z.status !== 'acted' && z.status !== 'expired') return false;
  const seit = Date.parse((z.status === 'acted' ? z.acted_at : null) ?? z.updated_at ?? '');
  return Number.isFinite(seit) && jetzt - seit >= EPISODE_TAGE * 86_400_000;
}

export type InsightCategory =
  | 'infra-forecast'
  | 'calendar-mismatch'
  | 'kg-gap'
  | 'cross-source-mention'
  | 'open-loop'
  | 'goal-drift'
  | 'skill-workflow'
  | 'finance'
  | 'meta'
  // v927 — Notification-Router legt still zugestellte Meldungen unter ihrer Quelle ab
  | 'reasoning'
  | 'itsm-reflection'
  | 'automation'
  | (string & {});

export interface Insight {
  id: string;
  userId: string;
  category: InsightCategory;
  title: string;
  body: string;
  confidence: number; // 0..1
  sourceData?: Record<string, unknown>;
  actionSkill?: string;
  actionParams?: Record<string, unknown>;
  status: InsightStatus;
  snoozedUntil?: string;
  dedupeKey?: string;
  createdAt: string;
  updatedAt: string;
  actedAt?: string;
  dismissedAt?: string;
  /** v1364 — Reaktion des Owners (nuetzlich, gelesen, nicht_nuetzlich, bekannt, falsch, kein_interesse, zu_oft, besprochen). */
  reaktion?: string;
  reaktionAm?: string;
}

export interface InsightCandidate {
  category: InsightCategory;
  title: string;
  body: string;
  confidence?: number;
  sourceData?: Record<string, unknown>;
  actionSkill?: string;
  actionParams?: Record<string, unknown>;
  /** Stable key for dedup — same key = same insight, won't be inserted twice while pending. */
  dedupeKey?: string;
}

export class InsightsRepository {
  constructor(private readonly db: AsyncDbAdapter) {}

  /**
   * Upsert an insight candidate. If a `dedupeKey` exists with status='pending' or 'snoozed',
   * we update the existing row's body/confidence/sourceData (in case the underlying signal
   * changed) rather than inserting a duplicate. If it exists with 'dismissed'/'acted'/'expired'
   * we still skip — the user already decided about this topic, don't re-surface immediately.
   *
   * v928: Gemutete Kategorien („solche nicht mehr") werden hier zentral abgefangen —
   * gilt für ALLE Erzeuger (Insight-Engine-Sweep, Notification-Router, künftige Quellen).
   */
  async upsertCandidate(userId: string, candidate: InsightCandidate): Promise<{ inserted: boolean; id: string; muted?: boolean }> {
    const now = new Date().toISOString();
    if (await this.isCategoryMuted(userId, candidate.category)) {
      return { inserted: false, id: '', muted: true };
    }
    if (candidate.dedupeKey) {
      const existing = await this.db.queryOne(
        `SELECT id, status, updated_at, acted_at FROM alfred_insights WHERE user_id = ? AND dedupe_key = ?`,
        [userId, candidate.dedupeKey],
      ) as { id: string; status: InsightStatus; updated_at?: string | null; acted_at?: string | null } | undefined;
      // v1343 — Episoden statt „für immer blockiert": eine als erledigt markierte oder abgelaufene Meldung blockierte
      // ihren Schlüssel dauerhaft (z. B. „Wallbox nicht erreichbar" erledigt → der nächste echte Ausfall kam nie).
      // Nach EPISODE_TAGE ohne Änderung darf derselbe Schlüssel als neue Episode wiederkommen. „Verworfen" bleibt
      // dauerhaft (bewusstes Nein des Owners).
      if (existing && istNeueEpisode(existing, Date.now())) {
        await this.db.execute(
          `UPDATE alfred_insights SET title = ?, body = ?, confidence = ?, source_data = ?, action_skill = ?, action_params = ?, status = 'pending', snoozed_until = NULL, acted_at = NULL, dismissed_at = NULL, reaktion = NULL, reaktion_am = NULL, created_at = ?, updated_at = ? WHERE id = ?`,
          [candidate.title, candidate.body, candidate.confidence ?? 0.5,
           candidate.sourceData ? JSON.stringify(candidate.sourceData) : null,
           candidate.actionSkill ?? null,
           candidate.actionParams ? JSON.stringify(candidate.actionParams) : null,
           now, now, existing.id],
        );
        return { inserted: true, id: existing.id };
      }
      if (existing) {
        // Skip if user already decided. Only refresh active rows.
        if (existing.status === 'pending' || existing.status === 'snoozed') {
          await this.db.execute(
            `UPDATE alfred_insights SET title = ?, body = ?, confidence = ?, source_data = ?, action_skill = ?, action_params = ?, updated_at = ? WHERE id = ?`,
            [candidate.title, candidate.body, candidate.confidence ?? 0.5,
             candidate.sourceData ? JSON.stringify(candidate.sourceData) : null,
             candidate.actionSkill ?? null,
             candidate.actionParams ? JSON.stringify(candidate.actionParams) : null,
             now, existing.id],
          );
        }
        return { inserted: false, id: existing.id };
      }
    }

    const id = randomUUID();
    await this.db.execute(
      `INSERT INTO alfred_insights (id, user_id, category, title, body, confidence, source_data, action_skill, action_params, status, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [id, userId, candidate.category, candidate.title, candidate.body,
       candidate.confidence ?? 0.5,
       candidate.sourceData ? JSON.stringify(candidate.sourceData) : null,
       candidate.actionSkill ?? null,
       candidate.actionParams ? JSON.stringify(candidate.actionParams) : null,
       candidate.dedupeKey ?? null,
       now, now],
    );
    return { inserted: true, id };
  }

  // ── v928 — Kategorie-Präferenzen („solche Insights nicht mehr") ──────────

  async setCategoryMuted(userId: string, category: string, muted: boolean): Promise<void> {
    const now = new Date().toISOString();
    const existing = await this.db.queryOne(
      `SELECT category FROM insight_category_prefs WHERE user_id = ? AND category = ?`,
      [userId, category],
    );
    if (existing) {
      await this.db.execute(
        `UPDATE insight_category_prefs SET muted = ?, updated_at = ? WHERE user_id = ? AND category = ?`,
        [muted ? 1 : 0, now, userId, category],
      );
    } else {
      await this.db.execute(
        `INSERT INTO insight_category_prefs (user_id, category, muted, updated_at) VALUES (?, ?, ?, ?)`,
        [userId, category, muted ? 1 : 0, now],
      );
    }
  }

  async isCategoryMuted(userId: string, category: string): Promise<boolean> {
    try {
      const row = await this.db.queryOne(
        `SELECT muted FROM insight_category_prefs WHERE user_id = ? AND category = ?`,
        [userId, category],
      ) as { muted: number | boolean } | undefined;
      return row ? (row.muted === 1 || row.muted === true) : false;
    } catch {
      return false; // Tabelle fehlt (Migration noch nicht gelaufen) → nichts muten
    }
  }

  async listMutedCategories(userId: string): Promise<string[]> {
    try {
      const rows = await this.db.query(
        `SELECT category FROM insight_category_prefs WHERE user_id = ? AND muted = 1`,
        [userId],
      ) as Array<{ category: string }>;
      return rows.map(r => r.category);
    } catch {
      return [];
    }
  }

  async list(userId: string, opts?: { status?: InsightStatus | InsightStatus[]; category?: InsightCategory; limit?: number; includeExpiredSnoozes?: boolean }): Promise<Insight[]> {
    const where: string[] = ['user_id = ?'];
    const params: unknown[] = [userId];

    const statuses = opts?.status
      ? (Array.isArray(opts.status) ? opts.status : [opts.status])
      : ['pending', 'snoozed']; // default visible

    if (statuses.length === 1) { where.push('status = ?'); params.push(statuses[0]); }
    else { where.push(`status IN (${statuses.map(() => '?').join(',')})`); params.push(...statuses); }

    if (opts?.category) { where.push('category = ?'); params.push(opts.category); }
    if (!opts?.includeExpiredSnoozes) {
      where.push(`(status != 'snoozed' OR snoozed_until IS NULL OR snoozed_until <= ?)`);
      params.push(new Date().toISOString());
    }
    params.push(opts?.limit ?? 100);
    const rows = await this.db.query(
      `SELECT * FROM alfred_insights WHERE ${where.join(' AND ')}
       ORDER BY confidence DESC, created_at DESC LIMIT ?`,
      params,
    ) as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }

  async getById(userId: string, id: string): Promise<Insight | null> {
    const row = await this.db.queryOne(`SELECT * FROM alfred_insights WHERE id = ? AND user_id = ?`, [id, userId]) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  /**
   * v805 — Owner-Filter umgehen. Für System-internal-Lookups (z.B.
   * cross-user-confirmation oder admin-actions).
   */
  async getByIdAnyOwner(id: string): Promise<Insight | null> {
    const row = await this.db.queryOne(`SELECT * FROM alfred_insights WHERE id = ?`, [id]) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  async dismiss(userId: string, id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(`UPDATE alfred_insights SET status = 'dismissed', dismissed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [now, now, id, userId]);
  }

  /**
   * v695 — Bulk-Dismiss aller offenen Insights einer Kategorie. Verwendet vom WebUI
   * um nach v695-Sweep alte Noise-Karten (kg-gap) in einem Schritt loszuwerden.
   * Returnt Anzahl betroffener Zeilen.
   */
  async dismissCategory(userId: string, category: InsightCategory): Promise<number> {
    const now = new Date().toISOString();
    const result = await this.db.execute(
      `UPDATE alfred_insights SET status = 'dismissed', dismissed_at = ?, updated_at = ? WHERE user_id = ? AND category = ? AND status IN ('pending', 'snoozed')`,
      [now, now, userId, category],
    );
    return result.changes ?? 0;
  }

  async snooze(userId: string, id: string, hours: number): Promise<void> {
    const now = new Date().toISOString();
    const until = new Date(Date.now() + hours * 3_600_000).toISOString();
    await this.db.execute(`UPDATE alfred_insights SET status = 'snoozed', snoozed_until = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [until, now, id, userId]);
  }

  async markActed(userId: string, id: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(`UPDATE alfred_insights SET status = 'acted', acted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [now, now, id, userId]);
  }

  /** v1364 — Reaktion des Owners festhalten (Status setzt der Aufrufer getrennt). */
  async setzeReaktion(userId: string, id: string, reaktion: string): Promise<void> {
    const now = new Date().toISOString();
    await this.db.execute(`UPDATE alfred_insights SET reaktion = ?, reaktion_am = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [reaktion, now, now, id, userId]);
  }

  /** v2075 — alle Einträge einer Kategorie seit `seit`, jeder Status (Themen-Sperre, Tagesgrenze). Neueste zuerst. */
  async seit(userId: string, kategorie: string, seit: string, limit = 500): Promise<Insight[]> {
    const rows = await this.db.query(
      `SELECT * FROM alfred_insights WHERE user_id = ? AND category = ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?`,
      [userId, kategorie, seit, limit],
    ) as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }

  /** v2075 — Quelldaten ergänzen (Aktionen am Hinweis); Status und Text bleiben. */
  async ergaenzeQuelldaten(userId: string, id: string, patch: Record<string, unknown>): Promise<void> {
    const i = await this.getById(userId, id);
    if (!i) return;
    await this.db.execute(`UPDATE alfred_insights SET source_data = ? WHERE id = ? AND user_id = ?`, [JSON.stringify({ ...(i.sourceData ?? {}), ...patch }), id, userId]);
  }

  /** v2075 — einzelne offene Hinweise ablaufen lassen (überholt); entschiedene bleiben unberührt. */
  async laufAb(userId: string, ids: string[]): Promise<number> {
    const now = new Date().toISOString();
    let n = 0;
    for (const id of ids) n += (await this.db.execute(`UPDATE alfred_insights SET status = 'expired', updated_at = ? WHERE id = ? AND user_id = ? AND status = 'pending'`, [now, id, userId])).changes ?? 0;
    return n;
  }

  /** v1364 — Hinweise mit einer der Reaktionen seit `seit` (Beobachtung „bekannt", Präzision). */
  async mitReaktion(userId: string, reaktionen: string[], seit: string): Promise<Insight[]> {
    if (reaktionen.length === 0) return [];
    const rows = await this.db.query(
      `SELECT * FROM alfred_insights WHERE user_id = ? AND reaktion IN (${reaktionen.map(() => '?').join(',')}) AND reaktion_am >= ? ORDER BY reaktion_am DESC LIMIT 200`,
      [userId, ...reaktionen, seit],
    ) as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * v1343 — Sammlung „Hinweise" für Apps und Web: alles ab `seit` (Einführung, kein Altbestand), offen und später zuerst,
   * entschiedene der letzten 7 Tage dahinter; abgelaufene nicht. Neueste zuerst.
   */
  async listSammlung(userId: string, seit: string, limit = 150): Promise<Insight[]> {
    const grenze = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const rows = await this.db.query(
      `SELECT * FROM alfred_insights WHERE user_id = ? AND created_at >= ? AND (status IN ('pending', 'snoozed') OR (status IN ('acted', 'dismissed') AND updated_at >= ?)) ORDER BY created_at DESC LIMIT ?`,
      [userId, seit, grenze, limit],
    ) as Record<string, unknown>[];
    return rows.map(r => this.mapRow(r));
  }

  /** Reactivate snoozes whose snoozed_until is past. */
  async expireSnoozes(userId: string): Promise<number> {
    const now = new Date().toISOString();
    const result = await this.db.execute(
      `UPDATE alfred_insights SET status = 'pending', snoozed_until = NULL, updated_at = ? WHERE user_id = ? AND status = 'snoozed' AND snoozed_until <= ?`,
      [now, userId, now],
    );
    return result.changes ?? 0;
  }

  /** Soft-expire long-pending insights after `maxAgeDays` — v1197: optional nur eine Kategorie. */
  async expireStale(userId: string, maxAgeDays = 21, category?: string): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeDays * 86400_000).toISOString();
    const now = new Date().toISOString();
    const result = await this.db.execute(
      `UPDATE alfred_insights SET status = 'expired', updated_at = ? WHERE user_id = ? AND status = 'pending' AND created_at <= ?${category ? ' AND category = ?' : ''}`,
      category ? [now, userId, cutoff, category] : [now, userId, cutoff],
    );
    return result.changes ?? 0;
  }

  async stats(userId: string): Promise<{ pending: number; snoozed: number; dismissed: number; acted: number; expired: number }> {
    const rows = await this.db.query(
      `SELECT status, COUNT(*) AS c FROM alfred_insights WHERE user_id = ? GROUP BY status`,
      [userId],
    ) as Array<{ status: string; c: number | string }>;
    const out = { pending: 0, snoozed: 0, dismissed: 0, acted: 0, expired: 0 };
    for (const r of rows) (out as any)[r.status] = Number(r.c);
    return out;
  }

  private mapRow(r: Record<string, unknown>): Insight {
    return {
      id: r.id as string,
      userId: r.user_id as string,
      category: r.category as InsightCategory,
      title: r.title as string,
      body: r.body as string,
      confidence: Number(r.confidence ?? 0.5),
      sourceData: r.source_data ? safeJson(r.source_data as string) : undefined,
      actionSkill: r.action_skill as string | undefined,
      actionParams: r.action_params ? safeJson(r.action_params as string) : undefined,
      status: r.status as InsightStatus,
      snoozedUntil: r.snoozed_until as string | undefined,
      dedupeKey: r.dedupe_key as string | undefined,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      actedAt: r.acted_at as string | undefined,
      dismissedAt: r.dismissed_at as string | undefined,
      reaktion: (r.reaktion as string | null) ?? undefined,
      reaktionAm: (r.reaktion_am as string | null) ?? undefined,
    };
  }
}

function safeJson(s: string): Record<string, unknown> | undefined {
  try { return JSON.parse(s); } catch { return undefined; }
}
