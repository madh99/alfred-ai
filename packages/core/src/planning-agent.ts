/**
 * PlanningAgent — mehrstufige Pläne des Reasonings: vorschlagen, freigeben, ausführen.
 *
 * v2070 — Bis hierher wurde ein Plan zwar vorgeschlagen, nach dem „Ja“ aber nie ausgeführt (es gab keinen Skill `__plan__`). Vor dem
 * Anschließen wurden die Regeln modellunabhängig gemacht:
 * - Was ein Schritt darf, entscheidet die Autonomie-Klasse aus Skill und Aktion, nicht das `riskLevel` des Modells. Klasse „nie“
 *   (Löschen, Zahlen …) macht den ganzen Plan ungültig.
 * - Der Owner gibt den Plan mit sichtbaren Parametern frei. Hängt ein Schritt mit Wirkung von früheren Ergebnissen ab, fragt Alfred vor
 *   diesem Schritt mit den echten Werten noch einmal.
 * - Bedingungen sind reine Vergleiche (`step_0.soc < 70`); nichts wird als Programmcode ausgewertet.
 * - Fehlt ein Wert aus einem früheren Schritt, läuft der Schritt nicht.
 * - Ein Neustart bricht laufende Pläne ab (nie doppelt ausführen), der Owner erfährt es.
 */
import type { Logger } from 'pino';
import type { Plan, PlanStep } from '@alfred/types';
import type { PlanRepository } from '@alfred/storage';
import type { Autonomie } from './vorgaenge/autonomie.js';

export interface PlanAusfuehrer {
  execute(skillName: string, params: Record<string, unknown>, userId: string): Promise<{ success: boolean; data?: unknown; display?: string; error?: string }>;
}
export interface PlanRegeln {
  bekannt: (skillName: string) => boolean;
  /** Fehlertext, wenn es die Aktion im Skill nicht gibt */
  aktionFehler: (skillName: string, params: Record<string, unknown>) => string | undefined;
  klasse: (skillName: string, params: Record<string, unknown>) => Autonomie;
}
export interface PlanKanal {
  /** Bestätigung stellen: ohne `schritt` für den ganzen Plan, mit `schritt` für einen Haltepunkt */
  frage: (plan: Plan, text: string, schritt?: number) => Promise<void>;
  melde: (text: string) => Promise<void>;
}

const MAX_STEPS = 10;
const VERFALL_STUNDEN = 24;

const MUSTER_PLATZHALTER = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Wert unter `step_0.a.b[1]` (auch `step_0.result.a`) oder undefined. */
export function planWert(pfad: string, context: Record<string, unknown>): unknown {
  const m = /^(step_\d+)((?:\.\w+|\[\d+\])*)$/.exec(pfad.trim());
  if (!m) return undefined;
  const lies = (start: unknown, teile: string[]): unknown => {
    let w = start;
    for (const t of teile) {
      if (w === null || typeof w !== 'object' || !Object.prototype.hasOwnProperty.call(w, t)) return undefined;
      w = (w as Record<string, unknown>)[t];
    }
    return w;
  };
  const teile = m[2]!.match(/\w+/g) ?? [];
  const schritt = Object.prototype.hasOwnProperty.call(context, m[1]!) ? context[m[1]!] : undefined;
  const wert = lies(schritt, teile);
  return wert === undefined && teile[0] === 'result' ? lies(schritt, teile.slice(1)) : wert;
}

const VERGLEICH = /^(step_\d+(?:\.\w+|\[\d+\])*)\s*(<=|>=|===?|!==?|<|>)\s*(-?\d+(?:\.\d+)?|true|false|"[^"]*"|'[^']*')$/;

/** true/false, oder undefined, wenn sich die Bedingung nicht sicher auswerten lässt. */
export function planBedingung(bedingung: string, context: Record<string, unknown>): boolean | undefined {
  const oder = bedingung.split('||').map(o => o.split('&&').map((t) => {
    const m = VERGLEICH.exec(t.trim());
    if (!m) return undefined;
    const ist = planWert(m[1]!, context); const roh = m[3]!;
    if (ist === undefined || ist === null) return undefined;
    const soll: string | number | boolean = /^["']/.test(roh) ? roh.slice(1, -1) : roh === 'true' ? true : roh === 'false' ? false : Number(roh);
    const wert = typeof soll === 'number' && typeof ist === 'string' && ist.trim() !== '' ? Number(ist) : ist;
    if (typeof soll === 'number' && (typeof wert !== 'number' || Number.isNaN(wert))) return undefined;
    switch (m[2]) {
      case '<': return typeof soll === 'number' ? (wert as number) < soll : undefined;
      case '>': return typeof soll === 'number' ? (wert as number) > soll : undefined;
      case '<=': return typeof soll === 'number' ? (wert as number) <= soll : undefined;
      case '>=': return typeof soll === 'number' ? (wert as number) >= soll : undefined;
      case '==': case '===': return wert === soll;
      default: return wert !== soll;
    }
  }));
  if (oder.some(u => u.some(x => x === undefined))) return undefined;
  return oder.some(u => u.every(x => x === true));
}

/** Platzhalter einsetzen (auch verschachtelt). `fehlend` nennt Pfade ohne Wert. */
export function planParameter(params: Record<string, unknown>, context: Record<string, unknown>): { params: Record<string, unknown>; fehlend: string[] } {
  const fehlend: string[] = [];
  const setze = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const ganz = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(v);
      if (ganz) { const w = planWert(ganz[1]!, context); if (w === undefined || w === null) fehlend.push(ganz[1]!); return w; } // Typ bleibt erhalten
      return v.replace(MUSTER_PLATZHALTER, (_m, p: string) => { const w = planWert(p, context); if (w === undefined || w === null) { fehlend.push(p); return ''; } return typeof w === 'object' ? JSON.stringify(w) : String(w); });
    }
    if (Array.isArray(v)) return v.map(setze);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, setze(x)]));
    return v;
  };
  return { params: setze(params) as Record<string, unknown>, fehlend };
}

const hatPlatzhalter = (params: Record<string, unknown>): boolean => JSON.stringify(params).includes('{{');

const kuerze = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n)}…` : t);
function parameterText(params: Record<string, unknown>, n = 1500): string {
  return kuerze(Object.entries(params).map(([k, v]) => `${k}: ${(typeof v === 'string' ? v : JSON.stringify(v) ?? '').replace(/\s+/g, ' ')}`).join(', '), n);
}

export class PlanningAgent {
  constructor(
    private readonly planRepo: PlanRepository,
    private readonly ausfuehrer: PlanAusfuehrer,
    private readonly regeln: PlanRegeln,
    private readonly kanal: PlanKanal,
    private readonly logger: Logger,
  ) {}

  /** Vorschlag des Reasonings prüfen und ablegen. Ungültige Pläne werden abgewiesen, nie zurechtgebogen. */
  async createPlan(userId: string, goal: string, steps: PlanStep[], triggerSource: Plan['triggerSource'] = 'reasoning'): Promise<Plan> {
    if (!userId) throw new Error('Plan ohne Besitzer');
    if (!Array.isArray(steps) || steps.length === 0) throw new Error('Plan ohne Schritte');
    if (steps.length > MAX_STEPS) throw new Error(`Plan mit ${steps.length} Schritten (höchstens ${MAX_STEPS})`);
    const geprueft = steps.map((s, i): PlanStep => {
      if (!s || typeof s.skillName !== 'string' || !s.skillName) throw new Error(`Schritt ${i + 1}: kein Skill`);
      const skillParams = s.skillParams && typeof s.skillParams === 'object' && !Array.isArray(s.skillParams) ? s.skillParams : {};
      if (!this.regeln.bekannt(s.skillName)) throw new Error(`Schritt ${i + 1}: Skill "${s.skillName}" gibt es nicht`);
      const fehler = this.regeln.aktionFehler(s.skillName, skillParams);
      if (fehler) throw new Error(`Schritt ${i + 1}: ${fehler}`);
      const klasse = this.regeln.klasse(s.skillName, skillParams);
      if (klasse === 'nie') throw new Error(`Schritt ${i + 1}: ${s.skillName} ${String(skillParams.action ?? '')} ist in Plänen nicht erlaubt`);
      const wartet = s.riskLevel === 'checkpoint' || (klasse === 'bestaetigen' && hatPlatzhalter(skillParams));
      return {
        index: i, description: String(s.description ?? s.skillName).slice(0, 120), skillName: s.skillName, skillParams, status: 'pending',
        riskLevel: wartet ? 'checkpoint' : klasse === 'auto' ? 'auto' : 'proactive',
        onFailure: s.onFailure === 'skip' || s.onFailure === 'retry' ? s.onFailure : 'stop',
        ...(typeof s.condition === 'string' && s.condition.trim() ? { condition: s.condition.trim().slice(0, 300) } : {}),
        ...(Array.isArray(s.dependsOn) ? { dependsOn: s.dependsOn.filter(d => Number.isInteger(d) && d >= 0 && d < i) } : {}),
      };
    });
    await this.planRepo.cancelExpired(VERFALL_STUNDEN);
    const gleich = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if ((await this.planRepo.getActiveByUser(userId)).some(p => gleich(p.goal) === gleich(goal))) throw new Error('Für dieses Ziel läuft oder wartet schon ein Plan');
    const plan = await this.planRepo.create({ userId, goal: goal.slice(0, 300), status: 'pending_approval', steps: geprueft, currentStepIndex: 0, context: {}, triggerSource });
    this.logger.info({ planId: plan.id, goal, steps: geprueft.length }, 'v2070 Plan angelegt');
    return plan;
  }

  /** Text der Freigabefrage: jeder Schritt mit Skill, Aktion und Parametern — der Owner gibt genau das frei. */
  freigabeText(plan: Plan): string {
    const platz = Math.floor(2400 / Math.max(1, plan.steps.length)); // Telegram-Grenze 4096; Gekürztes ist am „…“ erkennbar
    const zeilen = plan.steps.map((s) => {
      const halt = s.riskLevel === 'checkpoint' ? ' ⏸️ vorher frage ich noch einmal' : '';
      return `${s.index + 1}. ${s.description}${halt}\n   ${s.skillName}${Object.keys(s.skillParams).length ? ` (${parameterText(s.skillParams, platz)})` : ''}${s.condition ? `\n   nur wenn ${s.condition}` : ''}`;
    });
    return `📋 Plan: ${plan.goal}\n\n${zeilen.join('\n')}\n\nSoll ich den Plan ausführen?`;
  }

  /** „Ja“ zum Plan (ohne `schritt`) oder zu einem Haltepunkt. Läuft im Hintergrund weiter; jede Freigabe gilt genau einmal. */
  async freigegeben(planId: string, schritt?: number): Promise<{ success: boolean; display?: string; error?: string }> {
    const plan = await this.planRepo.getById(planId);
    if (!plan) return { success: false, error: 'Plan nicht gefunden' };
    const von = schritt === undefined ? 'pending_approval' : 'paused_at_checkpoint';
    if (schritt !== undefined && plan.currentStepIndex !== schritt) return { success: false, error: 'Diese Freigabe gehört zu einem früheren Schritt' };
    if (!(await this.planRepo.uebernehme(planId, von))) return { success: false, error: `Der Plan ist nicht mehr offen (${plan.status})` };
    plan.status = 'running';
    void this.laufe(plan, schritt).catch(async (err) => {
      this.logger.error({ planId, err: (err as Error).message }, 'v2070 Plan abgebrochen');
      plan.status = 'failed';
      await this.planRepo.update(plan).catch(() => undefined);
      await this.sage(`❌ Plan „${plan.goal}“ abgebrochen: ${(err as Error).message}`);
    });
    return { success: true, display: schritt === undefined ? 'Plan gestartet. Ich melde mich mit dem Ergebnis.' : 'Ich mache mit diesem Schritt weiter.' };
  }

  /** „Nein“ oder keine Antwort: der Rest des Plans entfällt. */
  async nichtFreigegeben(planId: string, wie: 'abgelehnt' | 'abgelaufen'): Promise<void> {
    const plan = await this.planRepo.getById(planId);
    if (!plan || (plan.status !== 'pending_approval' && plan.status !== 'paused_at_checkpoint')) return;
    const angefangen = plan.status === 'paused_at_checkpoint';
    plan.status = 'cancelled'; plan.completedAt = new Date().toISOString();
    await this.planRepo.update(plan);
    this.logger.info({ planId, wie }, 'v2070 Plan nicht freigegeben');
    if (angefangen) await this.sage(`⏹️ Plan „${plan.goal}“ beendet (${wie}).\n${this.stand(plan)}`);
  }

  /** Nach einem Neustart: laufende Pläne nicht fortsetzen (ein Schritt könnte doppelt laufen), sondern melden. */
  async nachNeustart(): Promise<void> {
    await this.planRepo.cancelExpired(VERFALL_STUNDEN);
    for (const plan of await this.planRepo.getByStatus('running')) {
      const s = plan.steps[plan.currentStepIndex];
      if (s && s.status === 'running') { s.status = 'failed'; s.error = 'durch einen Neustart unterbrochen, Ergebnis unbekannt'; }
      plan.status = 'failed'; plan.completedAt = new Date().toISOString();
      await this.planRepo.update(plan);
      await this.sage(`⚠️ Plan „${plan.goal}“ wurde durch einen Neustart unterbrochen.\n${this.stand(plan)}`);
    }
  }

  private async laufe(plan: Plan, freigegebenerSchritt?: number): Promise<void> {
    while (plan.currentStepIndex < plan.steps.length) {
      const step = plan.steps[plan.currentStepIndex]!;
      const freigegeben = step.index === freigegebenerSchritt;
      const fehltVorher = (step.dependsOn ?? []).some(d => plan.steps[d]?.status !== 'completed');
      const erfuellt = fehltVorher ? false : step.condition ? planBedingung(step.condition, plan.context) : true;
      if (erfuellt === false) { step.status = 'skipped'; await this.weiter(plan); continue; }
      const { params, fehlend } = planParameter(step.skillParams, plan.context);
      if (fehlend.length) {
        if (await this.gescheitert(plan, step, `Wert aus einem früheren Schritt fehlt: ${fehlend.join(', ')}`)) return;
        continue;
      }
      // Klasse mit den echten Werten neu bestimmen: ein Ergebnis kann aus einem harmlosen Schritt einen anderen machen
      const klasse = this.regeln.klasse(step.skillName, params);
      if (klasse === 'nie') { if (await this.gescheitert(plan, step, 'mit diesen Werten nicht erlaubt')) return; continue; }
      if (!freigegeben && (step.riskLevel === 'checkpoint' || erfuellt === undefined)) {
        step.status = 'waiting_approval'; plan.status = 'paused_at_checkpoint';
        await this.planRepo.update(plan);
        const unklar = erfuellt === undefined ? `\nDie Bedingung „${step.condition}“ konnte ich nicht prüfen.` : '';
        await this.kanal.frage(plan, `⏸️ Plan „${plan.goal}“, Schritt ${step.index + 1} von ${plan.steps.length}: ${step.description}\n${step.skillName}${Object.keys(params).length ? ` (${parameterText(params)})` : ''}${unklar}\n\n${this.stand(plan)}\n\nDiesen Schritt ausführen? Bei „Nein“ endet der Plan.`, step.index);
        return;
      }
      step.status = 'running';
      await this.planRepo.update(plan);
      let fehler = '';
      // Wiederholt wird nur, was nichts verändert: ein Schritt mit Wirkung könnte trotz Fehlermeldung gelaufen sein
      const versuche = step.onFailure === 'retry' && klasse === 'auto' && step.riskLevel === 'auto' ? 2 : 1;
      for (let v = 0; v < versuche && step.status === 'running'; v++) {
        try {
          const r = await this.ausfuehrer.execute(step.skillName, params, plan.userId);
          if (!r.success) { fehler = r.error ?? 'ohne Fehlertext gescheitert'; continue; }
          const daten = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data as Record<string, unknown> : r.data !== undefined ? { wert: r.data } : {};
          step.result = { ...daten, ...(r.display ? { display: r.display } : {}) };
          plan.context[`step_${step.index}`] = step.result;
          step.status = 'completed';
        } catch (err) { fehler = (err as Error).message; }
      }
      if (step.status === 'running') { if (await this.gescheitert(plan, step, fehler)) return; continue; }
      this.logger.info({ planId: plan.id, schritt: step.index, skill: step.skillName }, 'v2070 Plan-Schritt fertig');
      await this.weiter(plan);
    }
    plan.status = 'completed'; plan.completedAt = new Date().toISOString();
    await this.planRepo.update(plan);
    this.logger.info({ planId: plan.id, goal: plan.goal }, 'v2070 Plan fertig');
    await this.sage(`✅ Plan „${plan.goal}“ ist fertig.\n${this.stand(plan)}`);
  }

  private async weiter(plan: Plan): Promise<void> { plan.currentStepIndex++; await this.planRepo.update(plan); }

  /** true = der Plan endet hier. Ohne ausdrückliches „skip“/„retry“ bricht ein Fehler den Plan ab. */
  private async gescheitert(plan: Plan, step: PlanStep, fehler: string): Promise<boolean> {
    step.status = 'failed'; step.error = fehler.slice(0, 500);
    this.logger.warn({ planId: plan.id, schritt: step.index, fehler: step.error }, 'v2070 Plan-Schritt gescheitert');
    if (step.onFailure !== 'stop') { await this.weiter(plan); return false; }
    plan.status = 'failed'; plan.completedAt = new Date().toISOString();
    await this.planRepo.update(plan);
    await this.sage(`❌ Plan „${plan.goal}“ ist an Schritt ${step.index + 1} gescheitert.\n${this.stand(plan)}`);
    return true;
  }

  private async sage(text: string): Promise<void> {
    await this.kanal.melde(text).catch(err => this.logger.warn({ err: (err as Error).message }, 'v2070 Plan-Meldung nicht zugestellt'));
  }

  /** Stand je Schritt für Meldungen. */
  stand(plan: Plan): string {
    const zeichen: Record<PlanStep['status'], string> = { completed: '✅', failed: '❌', skipped: '⏭️', running: '🔄', waiting_approval: '⏸️', pending: '⬜' };
    return plan.steps.map((s) => {
      const text = s.error ?? (typeof s.result?.display === 'string' ? s.result.display : '');
      return `${zeichen[s.status]} ${s.index + 1}. ${s.description}${text ? `\n   ${text.replace(/\s+/g, ' ').slice(0, 150)}` : ''}`;
    }).join('\n');
  }

  /** Aktive Pläne für den Kontext des Reasonings. */
  async getContextSummary(userId: string): Promise<string> {
    return (await this.planRepo.getActiveByUser(userId)).map((p) => {
      const fertig = p.steps.filter(s => s.status === 'completed').length;
      const wo = p.status === 'pending_approval' ? 'wartet auf Freigabe' : p.status === 'paused_at_checkpoint' ? `wartet vor "${p.steps[p.currentStepIndex]?.description}"` : `Schritt ${p.currentStepIndex + 1}/${p.steps.length}`;
      return `- "${p.goal}" (${wo}, ${fertig}/${p.steps.length} erledigt)`;
    }).join('\n');
  }
}
