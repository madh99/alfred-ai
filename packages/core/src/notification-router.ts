import type { Logger } from 'pino';
import type { Platform } from '@alfred/types';
import type { MessagingAdapter } from '@alfred/messaging';
import type { InsightsRepository } from '@alfred/storage';
import { HINWEISE_PRO_TAG, themenAus, ueberholteHinweise, type GemeldetesThema } from './insights/hinweis-thema.js'; // v2075
import type { HinweisAktion } from './insights/aktion-stand.js';

export type NotificationUrgency = 'urgent' | 'high' | 'normal' | 'low';

export interface RouterConfig {
  /** Ab dieser Dringlichkeit wird gesendet; darunter still ins Wissen. Default 'high'. */
  minUrgency?: NotificationUrgency;
  /** Schwellen-Override je Quelle (z.B. { reasoning: 'urgent' }). */
  perSource?: Record<string, NotificationUrgency>;
  /** true = Dev-Mode: alles senden wie früher (Router nur Durchreicher). */
  devMode?: boolean;
  /** v2075 — höchstens so viele Hinweise je Tag zustellen, weitere still sammeln; 0 = keine Grenze. Default 6. */
  maxProTag?: number;
}

/** Beginn des heutigen Tages in Ortszeit des Servers als ISO-Zeit. */
function tagesbeginn(jetzt = new Date()): string { const d = new Date(jetzt); d.setHours(0, 0, 0, 0); return d.toISOString(); }

export interface RoutedNotification {
  source: string; // 'reasoning' | 'itsm-reflection' | 'automation' | …
  urgency: NotificationUrgency;
  title: string;
  body: string;
  /** Begründung der Wichtigkeits-Einstufung (Score v1) — wird sichtbar gespeichert. */
  reasons?: string[];
  chatId: string;
  platform: Platform;
  actionSkill?: string;
  actionParams?: Record<string, unknown>;
  dedupeKey?: string;
  confidence?: number;
  /** v1343 — schon im Gespräch zugestellt (sofort/aufgeschoben): nur für die Sammlung „Hinweise" ablegen, NICHT als
   *  still gesammelt markieren (router:false), sonst bringt die stille Zusammenfassung sie ein zweites Mal. */
  zugestellt?: 'sofort' | 'aufgeschoben';
}

const URGENCY_RANK: Record<NotificationUrgency, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

/**
 * v927 — Zentraler Notification-Router (Paket 1, „Stiller Modus").
 *
 * Vorher sendeten ~14 Komponenten direkt an Telegram (Reasoning alle ~30 Min,
 * Reflexionen, Reports …) — ohne gemeinsame Schwelle. Der Router entscheidet:
 * Dringlichkeit ≥ Schwelle → senden wie bisher; darunter → STILL als Insight in
 * alfred_insights ablegen (erscheint in der Insights-UI, ist per silent_digest
 * abrufbar, geht NIE verloren). Alfred arbeitet unverändert weiter — nur der
 * Ausgang wechselt von „Nachricht" zu „internes Wissen".
 */
export class NotificationRouter {
  constructor(
    private readonly insightsRepo: InsightsRepository | undefined,
    private readonly adapters: Map<Platform, MessagingAdapter>,
    private config: RouterConfig,
    private readonly logger: Logger,
    private readonly ownerUserId: string,
  ) {}

  /** v930 — aktuelle Einstellungen (für die UI). */
  getConfig(): RouterConfig {
    return {
      minUrgency: this.config.minUrgency ?? 'high',
      perSource: { ...(this.config.perSource ?? {}) },
      devMode: this.config.devMode === true,
      maxProTag: this.config.maxProTag ?? HINWEISE_PRO_TAG,
    };
  }

  /** v930 — Laufzeit-Update aus der UI (Persistenz macht der Aufrufer). */
  updateConfig(patch: Partial<RouterConfig>): RouterConfig {
    this.config = {
      minUrgency: patch.minUrgency ?? this.config.minUrgency,
      perSource: patch.perSource !== undefined ? patch.perSource : this.config.perSource,
      devMode: patch.devMode !== undefined ? patch.devMode : this.config.devMode,
      maxProTag: patch.maxProTag !== undefined ? patch.maxProTag : this.config.maxProTag,
    };
    this.logger.info(this.getConfig(), 'v930 notification router config updated');
    return this.getConfig();
  }

  /** Entscheidung ohne Seiteneffekt (für Aufrufer, die den Sendepfad selbst besitzen). */
  shouldSend(source: string, urgency: NotificationUrgency): boolean {
    if (this.config.devMode === true) return true;
    if (!this.insightsRepo) return true; // ohne Ablage nichts verschlucken
    const threshold = this.config.perSource?.[source] ?? this.config.minUrgency ?? 'high';
    return URGENCY_RANK[urgency] >= URGENCY_RANK[threshold];
  }

  /** v2075 — Themen der zugestellten Hinweise der letzten `tage` Tage, unabhängig vom Status (auch gelesene zählen). */
  async gemeldeteThemen(tage: number): Promise<GemeldetesThema[]> {
    if (!this.insightsRepo) return [];
    const l = await this.insightsRepo.seit(this.ownerUserId, 'reasoning', new Date(Date.now() - tage * 86_400_000).toISOString());
    return l.filter(i => i.sourceData?.zugestellt).flatMap(i => themenAus(i.body, Date.parse(i.createdAt)));
  }

  /** v2075 — Tagesgrenze und heute schon Zugestelltes. Dev-Mode: keine Grenze. */
  async tagesstand(): Promise<{ heute: number; grenze: number }> {
    const grenze = this.config.devMode === true || !this.insightsRepo ? 0 : this.config.maxProTag ?? HINWEISE_PRO_TAG;
    if (grenze <= 0) return { heute: 0, grenze: 0 };
    const l = await this.insightsRepo!.seit(this.ownerUserId, 'reasoning', tagesbeginn());
    return { heute: l.filter(i => i.sourceData?.zugestellt).length, grenze };
  }

  /** v2075 — zugestellte Hinweise der letzten 24 h (für die Zuordnung aufgeschobener Aktionen). */
  async letzteHinweise(): Promise<Array<{ id: string; text: string }>> {
    if (!this.insightsRepo) return [];
    return (await this.insightsRepo.seit(this.ownerUserId, 'reasoning', new Date(Date.now() - 86_400_000).toISOString())).filter(i => i.sourceData?.zugestellt).map(i => ({ id: i.id, text: i.body }));
  }

  /** v2075 — Aktionen am Hinweis vermerken (Anzeige ihres Stands). */
  async vermerkeAktionen(id: string, aktionen: HinweisAktion[]): Promise<void> {
    const i = await this.insightsRepo?.getById(this.ownerUserId, id);
    if (!i) return;
    const bisher = Array.isArray(i.sourceData?.aktionen) ? i.sourceData.aktionen as HinweisAktion[] : [];
    const neu = aktionen.filter(a => !bisher.some(b => b.vorgang === a.vorgang && b.text === a.text));
    if (neu.length) await this.insightsRepo!.ergaenzeQuelldaten(this.ownerUserId, id, { aktionen: [...bisher, ...neu].slice(-10) });
  }

  /** v2075 — überholte offene Hinweise ablaufen lassen: der jüngste Stand je Thema bleibt. */
  async raeumeHinweiseAuf(): Promise<{ ohneInhalt: number; neuererStand: number; offen: number }> {
    if (!this.insightsRepo) return { ohneInhalt: 0, neuererStand: 0, offen: 0 };
    const offene = await this.insightsRepo.list(this.ownerUserId, { status: 'pending', category: 'reasoning', limit: 2000 });
    const weg = ueberholteHinweise(offene.map(i => ({ id: i.id, text: i.body || i.title, am: Date.parse(i.createdAt) })));
    if (weg.length) await this.insightsRepo.laufAb(this.ownerUserId, weg.map(w => w.id));
    const ohneInhalt = weg.filter(w => w.grund === 'ohne_inhalt').length;
    const e = { ohneInhalt, neuererStand: weg.length - ohneInhalt, offen: offene.length - weg.length };
    if (weg.length) this.logger.info(e, 'v2075 Überholte Hinweise abgelaufen');
    return e;
  }

  /** Routet: sendet ODER legt still als Insight ab. @returns was passiert ist. */
  async route(n: RoutedNotification): Promise<'sent' | 'stored' | 'dropped'> {
    if (this.shouldSend(n.source, n.urgency)) {
      const adapter = this.adapters.get(n.platform);
      if (adapter) {
        await adapter.sendMessage(n.chatId, n.body);
        return 'sent';
      }
      // kein Adapter → wenigstens ablegen
    }
    return this.store(n);
  }

  /** Stille Ablage in alfred_insights (Insights-UI + silent_digest). */
  async store(n: RoutedNotification): Promise<'stored' | 'dropped'> {
    return (await this.storeMitId(n)).ergebnis;
  }

  /** v1364 — wie store, liefert zusätzlich die ID des Hinweises (Telegram-Knöpfe 👍/👎 verweisen darauf). */
  async storeMitId(n: RoutedNotification): Promise<{ ergebnis: 'stored' | 'dropped'; id?: string }> {
    if (!this.insightsRepo) return { ergebnis: 'dropped' };
    try {
      const reasonsSuffix = n.reasons && n.reasons.length > 0
        ? `\n\n_Einstufung (${n.urgency}): ${n.reasons.join(' · ')}_`
        : '';
      const r = await this.insightsRepo.upsertCandidate(this.ownerUserId, {
        category: n.source,
        title: n.title.slice(0, 200),
        body: `${n.body}${reasonsSuffix}`,
        confidence: n.confidence ?? 0.6,
        sourceData: { router: !n.zugestellt, urgency: n.urgency, storedAt: new Date().toISOString(), ...(n.zugestellt ? { zugestellt: n.zugestellt } : {}) },
        actionSkill: n.actionSkill,
        actionParams: n.actionParams,
        dedupeKey: n.dedupeKey,
      });
      this.logger.debug({ source: n.source, urgency: n.urgency, title: n.title.slice(0, 60) }, 'v927 router: stored silently');
      return { ergebnis: 'stored', id: r.id || undefined };
    } catch (err) {
      this.logger.warn({ err, source: n.source }, 'v927 router: store failed');
      return { ergebnis: 'dropped' };
    }
  }
}
