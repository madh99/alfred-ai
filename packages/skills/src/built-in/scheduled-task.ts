import type { SkillMetadata, SkillContext, SkillResult } from '@alfred/types';
import { Skill } from '../skill.js';
import type { ScheduledActionRepository } from '@alfred/storage';
import { effectiveUserId, allUserIds } from '../user-utils.js';

type ScheduledTaskAction = 'create' | 'list' | 'enable' | 'disable' | 'delete';

export class ScheduledTaskSkill extends Skill {
  /** v1447 — App-Faden des Owners (`sitzung:<Gerät>:<Faden>`) als Faden merken (`owner:faden:<Faden>`), damit Ergebnisse im Gespräch landen */
  private chatNormalisierer?: (chatId: string) => Promise<string>;
  setChatNormalisierer(f: (chatId: string) => Promise<string>): void { this.chatNormalisierer = f; }
  readonly metadata: SkillMetadata = {
    name: 'scheduled_task',
    category: 'automation',
    description:
      'Create, list, enable, disable, or delete scheduled actions that run automatically on a recurring basis. ' +
      'Supports cron expressions (e.g. "0 9 * * *" for daily at 9 AM), intervals (in minutes), and one-time schedules. ' +
      'Each scheduled action executes a skill or sends a prompt to the LLM at the configured time. ' +
      'Use this for time-based tasks (reports, periodic checks, reminders). ' +
      'For condition-based alerts ("notify me WHEN X happens"), use the watch tool instead. ' +
      'v1449 — WIEDERKEHRENDE PRÜFUNG MIT VERGLEICH (z. B. „prüfe diese Angebote täglich“, Preise/Status/neue Treffer): prompt_template = was geprüft wird und die Kriterien; ausgangsstand = der KONKRETE aktuelle Stand aus diesem Gespräch, eine Zeile je Eintrag mit Kennung, Link und den zu vergleichenden Werten (z. B. „789898944 | https://www.willhaben.at/iad/object?adId=789898944 | Mac mini M4 Pro 64/512 | 2400 EUR | online“) — die Links aus dem Gespräch übernehmen, damit der Bericht jedes Mal verlinkt ist. Den Vergleich, die Fortschreibung des Stands und die Zustellung bei jedem Lauf übernimmt Alfred; im Prompt KEINE Notizen für den Vergleich verlangen.',
    riskLevel: 'write',
    version: '1.0.0',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'list', 'enable', 'disable', 'delete'],
          description: 'The scheduled task action to perform',
        },
        name: {
          type: 'string',
          description: 'Name for the scheduled action (for create)',
        },
        description: {
          type: 'string',
          description: 'What the scheduled action does (for create)',
        },
        schedule_type: {
          type: 'string',
          enum: ['cron', 'interval', 'once', 'mail'],
          description: 'Type of schedule: cron expression, interval in minutes, one-time ISO date, or "mail" = triggered by new e-mail matching schedule_value JSON {"account":"outlook","from":"service@awattar.com","subject":"Rechnung","skills":["email","memory"]} (for create). Prefer "mail" over polling crons when the task reacts to incoming e-mail.',
        },
        schedule_value: {
          type: 'string',
          description: 'Schedule value: cron expression, minutes as string, ISO date, or for "mail" a JSON string with account/from/subject (at least from or subject) and optional skills (for create)',
        },
        skill_name: {
          type: 'string',
          description: 'The skill to execute on schedule (for create)',
        },
        skill_input: {
          type: 'object',
          description: 'Input to pass to the skill (for create)',
        },
        ausgangsstand: {
          type: 'string',
          description: 'v1449 — Für Prüfungen mit Vergleich: konkreter aktueller Stand aus dem Gespräch, eine Zeile je Eintrag (Kennung | Werte). Wird vom Auftrag geführt und bei jedem Lauf fortgeschrieben.',
        },
        prompt_template: {
          type: 'string',
          description: 'Optional LLM prompt to run instead of a skill (for create)',
        },
        action_id: {
          type: 'string',
          description: 'Scheduled action ID (for enable, disable, delete)',
        },
      },
      required: ['action'],
    },
  };

  constructor(
    private readonly actionRepo: ScheduledActionRepository,
    private readonly skillRegistry?: import('../skill-registry.js').SkillRegistry,
  ) {
    super();
  }

  /** Get scheduled actions for all linked user IDs. */
  private async getAllActions(context: SkillContext): Promise<import('@alfred/types').ScheduledAction[]> {
    const seen = new Set<string>();
    const results: import('@alfred/types').ScheduledAction[] = [];
    for (const uid of allUserIds(context)) {
      for (const a of await this.actionRepo.getByUser(uid)) {
        if (!seen.has(a.id)) {
          seen.add(a.id);
          results.push(a);
        }
      }
    }
    return results;
  }

  async execute(
    input: Record<string, unknown>,
    context: SkillContext,
  ): Promise<SkillResult> {
    const action = input.action as ScheduledTaskAction;

    switch (action) {
      case 'create':
        return this.createAction(input, context);
      case 'list':
        return this.listActions(context);
      case 'enable':
        return this.toggleAction(input, true, context);
      case 'disable':
        return this.toggleAction(input, false, context);
      case 'delete':
        return this.deleteAction(input, context);
      default:
        return {
          success: false,
          error: `Unknown action: "${String(action)}". Valid actions: create, list, enable, disable, delete`,
        };
    }
  }

  /**
   * v2059 — Realfälle 30.12. (21b635e8: Termin in der Vergangenheit, 35d571ed: description fehlte): beides fiel erst beim Ausführen auf und
   * hielt den Change an. Dieselben Prüfungen laufen jetzt schon bei der Planung (eingabeFehler) und unverändert beim Anlegen.
   */
  pruefeEingabe(input: Record<string, unknown>): string | undefined {
    const action = input.action as ScheduledTaskAction;
    if (action === 'enable' || action === 'disable' || action === 'delete') return typeof input.action_id === 'string' && input.action_id.trim() ? undefined : `Missing required field "action_id" for ${action} action`;
    if (action !== 'create') return undefined;
    const name = input.name, description = input.description, skillName = input.skill_name, promptTemplate = input.prompt_template;
    const scheduleType = input.schedule_type as string | undefined, scheduleValue = input.schedule_value as string | undefined;

    if (!name || typeof name !== 'string') {
      return 'Missing required field "name" for create action';
    }
    if (!description || typeof description !== 'string') {
      return 'Missing required field "description" for create action';
    }
    if (!scheduleType || !['cron', 'interval', 'once', 'mail'].includes(scheduleType)) {
      return 'Missing or invalid "schedule_type". Must be "cron", "interval", "once", or "mail"';
    }
    if (!scheduleValue || typeof scheduleValue !== 'string') {
      return 'Missing required field "schedule_value" for create action';
    }
    if ((!skillName || typeof skillName !== 'string') && !promptTemplate) {
      return 'Missing required field "skill_name" (or "prompt_template") for create action';
    }

    // Validate schedule_value based on type
    if (scheduleType === 'interval') {
      const minutes = parseInt(scheduleValue, 10);
      if (isNaN(minutes) || minutes <= 0) {
        return 'For interval schedule, value must be a positive number of minutes';
      }
    }
    if (scheduleType === 'cron') {
      const parts = scheduleValue.trim().split(/\s+/);
      if (parts.length !== 5) {
        return 'Cron expression must have 5 fields: minute hour dayOfMonth month dayOfWeek';
      }
    }
    if (scheduleType === 'mail') {
      // v1211 — Mail-Auslöser: JSON mit account/from/subject, mindestens from oder subject
      let regel: Record<string, unknown> | undefined;
      try { regel = JSON.parse(scheduleValue); } catch { regel = undefined; }
      const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
      if (!regel || typeof regel !== 'object' || Array.isArray(regel) || (!text(regel.from) && !text(regel.subject))) {
        return 'For mail schedule, value must be a JSON string like {"account":"outlook","from":"service@awattar.com","subject":"Rechnung"} with at least "from" or "subject"';
      }
      if (!promptTemplate) {
        return 'For mail schedule, "prompt_template" is required — it runs once per matching new e-mail with the message reference attached';
      }
    }
    if (scheduleType === 'once') {
      const date = new Date(scheduleValue);
      if (isNaN(date.getTime())) {
        return 'For once schedule, value must be a valid ISO date string';
      }
      if (date.getTime() <= Date.now()) {
        return 'The scheduled time is in the past. Please specify a future time.';
      }
    }
    return undefined;
  }

  private async createAction(
    input: Record<string, unknown>,
    context: SkillContext,
  ): Promise<SkillResult> {
    const name = input.name as string | undefined;
    const description = input.description as string | undefined;
    const scheduleType = input.schedule_type as string | undefined;
    const scheduleValue = input.schedule_value as string | undefined;
    const skillName = input.skill_name as string | undefined;
    const skillInput = input.skill_input as Record<string, unknown> | undefined;
    const promptTemplate = input.prompt_template as string | undefined;

    const fehler = this.pruefeEingabe({ ...input, action: 'create' });
    if (fehler) return { success: false, error: fehler };
    if (!name || !description || !scheduleType || !scheduleValue) return { success: false, error: 'Missing required field' }; // für die Typen; oben geprüft

    // v595: validate skill_input.action against target skill's enum (prevents hallucinated actions)
    if (skillName && skillInput && this.skillRegistry) {
      const { validateSkillAction } = await import('../validate-skill-action.js');
      // v861 — heal:true: eindeutige Synonym-Halluzinationen korrigieren statt ablehnen.
      const check = validateSkillAction(this.skillRegistry, skillName, skillInput, { heal: true });
      if (!check.ok) return { success: false, error: check.error };
    }

    // v1147 — L4: Generationen ERSETZEN statt danebenlegen. Umbauten hinterließen
    // Leichen (die aWATTar- und Spond-Crons existierten je doppelt als komplette
    // deaktivierte Vierergruppen). Gleiche Identität = gleicher Name (case-
    // insensitiv) ODER gleicher Skill mit gleichem Zeitplan → alte Generation
    // wird deaktiviert und im Ergebnis benannt.
    const ersetzt: string[] = [];
    try {
      const bestehende = await this.actionRepo.getByUser(effectiveUserId(context));
      for (const alt of bestehende) {
        if (!alt.enabled) continue;
        const gleicherName = alt.name.trim().toLowerCase() === name.trim().toLowerCase();
        const gleicherPlan = alt.skillName === (skillName ?? 'llm_prompt')
          && alt.scheduleType === scheduleType && alt.scheduleValue === scheduleValue;
        if (gleicherName || gleicherPlan) {
          await this.actionRepo.setEnabled(alt.id, false);
          ersetzt.push(alt.name);
        }
      }
    } catch { /* Ersetzen best-effort */ }

    const entry = await this.actionRepo.create({
      userId: effectiveUserId(context),
      platform: context.platform,
      chatId: this.chatNormalisierer ? await this.chatNormalisierer(context.chatId).catch(() => context.chatId) : context.chatId, // v1447
      name,
      description,
      scheduleType: scheduleType as 'cron' | 'interval' | 'once',
      scheduleValue,
      skillName: skillName ?? 'llm_prompt',
      skillInput: JSON.stringify(skillInput ?? {}),
      promptTemplate,
      ...(typeof input.ausgangsstand === 'string' && input.ausgangsstand.trim() ? { stand: input.ausgangsstand.trim().slice(0, 12_000) } : {}), // v1449
    });

    // v1451 — Realfall 14.10.: „2× täglich 9:00 und 19:30“ ergab zwei Aufträge mit zwei Ständen, die auseinanderliefen. Prüfaufträge,
    // die kurz hintereinander im selben Gespräch angelegt werden, teilen sich einen Stand (Stand-Gruppe).
    if (typeof input.ausgangsstand === 'string' && input.ausgangsstand.trim()) {
      try {
        const alle = await this.actionRepo.getByUser(effectiveUserId(context));
        const jetzt = Date.now();
        const geschwister = alle.filter(a => a.id !== entry.id && a.enabled && a.chatId === entry.chatId && !!a.promptTemplate && jetzt - Date.parse(a.createdAt) < 30 * 60_000);
        if (geschwister.length) {
          const gruppe = geschwister.find(a => a.standGruppe)?.standGruppe ?? geschwister[0]!.id;
          await this.actionRepo.setzeStandGruppe([entry.id, ...geschwister.map(a => a.id)], gruppe);
        }
      } catch { /* Gruppe optional */ }
    }

    const scheduleLabel = scheduleType === 'cron'
      ? `cron: ${scheduleValue}`
      : scheduleType === 'interval'
        ? `every ${scheduleValue} minutes`
        : `once at ${scheduleValue}`;

    return {
      success: true,
      data: { actionId: entry.id, name, scheduleType, scheduleValue, skillName },
      display: `Scheduled action created (${entry.id}): "${name}" — ${scheduleLabel}, running "${skillName}"${entry.nextRunAt ? `. Next run: ${entry.nextRunAt}` : ''}${ersetzt.length > 0 ? `\n♻️ Alte Generation deaktiviert: ${ersetzt.join(', ')}` : ''}`,
    };
  }

  private async listActions(context: SkillContext): Promise<SkillResult> {
    const actions = await this.getAllActions(context);

    if (actions.length === 0) {
      return {
        success: true,
        data: [],
        display: 'No scheduled actions.',
      };
    }

    const lines = actions.map((a) => {
      const status = a.enabled ? '\u2705' : '\u23F8\uFE0F';
      const scheduleLabel = a.scheduleType === 'cron'
        ? `cron: ${a.scheduleValue}`
        : a.scheduleType === 'interval'
          ? `every ${a.scheduleValue} min`
          : `once: ${a.scheduleValue}`;
      const nextRun = a.nextRunAt ? ` | next: ${a.nextRunAt}` : '';
      return `- ${status} ${a.id}: "${a.name}" [${scheduleLabel}] → ${a.skillName}${nextRun}`;
    });

    return {
      success: true,
      data: actions.map((a) => ({
        actionId: a.id,
        name: a.name,
        scheduleType: a.scheduleType,
        scheduleValue: a.scheduleValue,
        skillName: a.skillName,
        enabled: a.enabled,
        nextRunAt: a.nextRunAt,
        lastRunAt: a.lastRunAt,
      })),
      display: `Scheduled actions:\n${lines.join('\n')}`,
    };
  }

  private async toggleAction(input: Record<string, unknown>, enabled: boolean, context: SkillContext): Promise<SkillResult> {
    const actionId = input.action_id as string | undefined;

    if (!actionId || typeof actionId !== 'string') {
      return { success: false, error: `Missing required field "action_id" for ${enabled ? 'enable' : 'disable'} action` };
    }

    // Verify ownership before toggling
    const action = await this.actionRepo.findById(actionId);
    const userIds = allUserIds(context);
    if (!action || !userIds.includes(action.userId)) {
      return { success: false, error: `Scheduled action "${actionId}" not found` };
    }

    const updated = await this.actionRepo.setEnabled(actionId, enabled);

    if (!updated) {
      return { success: false, error: `Scheduled action "${actionId}" not found` };
    }

    return {
      success: true,
      data: { actionId, enabled },
      display: `Scheduled action "${actionId}" ${enabled ? 'enabled' : 'disabled'}.`,
    };
  }

  private async deleteAction(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    const actionId = input.action_id as string | undefined;

    if (!actionId || typeof actionId !== 'string') {
      return { success: false, error: 'Missing required field "action_id" for delete action' };
    }

    // Verify ownership before deleting
    const action = await this.actionRepo.findById(actionId);
    const deleteUserIds = allUserIds(context);
    if (!action || !deleteUserIds.includes(action.userId)) {
      return { success: false, error: `Scheduled action "${actionId}" not found` };
    }

    const deleted = await this.actionRepo.delete(actionId);

    if (!deleted) {
      return { success: false, error: `Scheduled action "${actionId}" not found` };
    }

    return {
      success: true,
      data: { actionId },
      display: `Scheduled action "${actionId}" deleted.`,
    };
  }
}
