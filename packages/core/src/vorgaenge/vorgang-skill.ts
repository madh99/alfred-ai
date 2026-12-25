import { Skill } from '@alfred/skills';
import type { SkillMetadata, SkillContext, SkillResult } from '@alfred/types';
import { Freigaben } from '../geraete/freigaben.js';

export interface VorgangSkillDeps {
  istOwner(ctx: SkillContext): boolean;
  /** Text zum Vorgang (Kurzkennung), undefined = unbekannt */
  zeigen(id8: string): Promise<string | undefined>;
  hole(id8: string): Promise<{ id: string; titel: string; status: string } | null>;
  notiz(id: string, text: string): Promise<void>;
  /** gleicher Weg wie der Abschluss-Dialog in App und Web */
  abschliessen(id: string, body: Record<string, unknown>): Promise<{ titel: string; ergebnis?: string; regel?: string } | null>;
  bestaetigung(frage: { description: string; params: Record<string, unknown> }, herkunft?: { chatId: string; platform: string; userId?: string }): Promise<boolean>;
}

const ARTEN = ['behoben', 'entschieden', 'kein_problem', 'anders'] as const;
const ART_TEXT: Record<string, string> = { behoben: 'Behoben', entschieden: 'Entschieden', kein_problem: 'Kein Problem', anders: 'Anders' };

/**
 * v2039 — Vorgang im Gespräch: zeigen, Notiz, Abschluss vorschlagen. Schließen kann nur der Owner: `abschluss_vorschlagen` stellt
 * eine Bestätigung, deren Einmal-Freigabe an genau diesen Abschluss gebunden ist (das Modell kann sie nicht erfinden).
 */
export class VorgangSkill extends Skill {
  private readonly freigaben = new Freigaben();
  readonly metadata: SkillMetadata = {
    name: 'vorgang',
    category: 'automation',
    description: 'Vorgänge des Owners (offene Punkte mit Entscheidung). action=zeigen: Lage, Frage, Schritte · notiz: Ursache oder Beobachtung am Vorgang festhalten (text) · ' +
      'abschluss_vorschlagen: Abschluss zur Bestätigung vorlegen (ergebnis = behoben | entschieden | kein_problem | anders, text = was war es bzw. was wurde getan). vorgang = 8-stellige Kennung. Schließen kann nur der Owner.',
    riskLevel: 'write',
    version: '1.0.0',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['zeigen', 'notiz', 'abschluss_vorschlagen'] },
        vorgang: { type: 'string', description: '8-stellige Kennung des Vorgangs' },
        text: { type: 'string' },
        ergebnis: { type: 'string', enum: [...ARTEN] },
      },
      required: ['action', 'vorgang'],
    },
  };

  constructor(private readonly d: VorgangSkillDeps) { super(); }

  async execute(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    if (!this.d.istOwner(context)) return { success: false, error: 'Vorgänge kann nur der Owner bearbeiten' };
    const action = String(input.action ?? '');
    const id8 = String(input.vorgang ?? '').trim().toLowerCase().slice(0, 8);
    const text = typeof input.text === 'string' ? input.text.trim().slice(0, 500) : '';
    const v = await this.d.hole(id8);
    if (!v) return { success: false, error: `Kein Vorgang ${id8 || '(Kennung fehlt)'}` };
    if (action === 'zeigen') { const t = await this.d.zeigen(id8); return t ? { success: true, display: t } : { success: false, error: 'Vorgang nicht lesbar' }; }
    if (action === 'notiz') {
      if (!text) return { success: false, error: 'text fehlt' };
      await this.d.notiz(v.id, text);
      return { success: true, display: `Notiz am Vorgang „${v.titel}“ gespeichert.` };
    }
    if (action !== 'abschluss_vorschlagen' && action !== 'abschliessen') return { success: false, error: 'action: zeigen | notiz | abschluss_vorschlagen' };

    if (context.unbeaufsichtigt === true) return { success: false, error: 'Abschließen geht nicht ohne den Owner' };
    if (v.status !== 'offen' && v.status !== 'wartet') return { success: false, error: 'Der Vorgang ist schon abgeschlossen' };
    const art = String(input.ergebnis ?? '');
    if (!(ARTEN as readonly string[]).includes(art)) return { success: false, error: `ergebnis: ${ARTEN.join(' | ')}` };
    if (!text) return { success: false, error: 'text fehlt: was war es bzw. was wurde getan?' };
    const gebunden = { action: 'abschliessen', vorgang: id8, ergebnis: art, text };
    if (action === 'abschliessen') {
      if (!this.freigaben.verbrauche(input.freigabe, 'vorgang', 'abschliessen', gebunden)) return { success: false, error: 'Ohne gültige Bestätigung des Owners wird kein Vorgang geschlossen' };
      const feld = art === 'behoben' ? 'massnahme' : art === 'entschieden' ? 'entscheidung' : 'text';
      const r = await this.d.abschliessen(v.id, { ergebnis: { art, [feld]: text } });
      return r ? { success: true, display: `📋 Abgeschlossen: ${r.titel} — ${r.ergebnis ?? ART_TEXT[art]}` } : { success: false, error: 'Vorgang nicht gefunden' };
    }
    const freigabe = this.freigaben.erzeuge('vorgang', 'abschliessen', gebunden);
    const herkunft = context.chatId ? { chatId: context.chatId, platform: context.platform, ...(context.userId ? { userId: context.userId } : {}) } : undefined;
    const gestellt = await this.d.bestaetigung({ description: `📋 Vorgang abschließen?\n„${v.titel}“\n${ART_TEXT[art]}: ${text}`, params: { ...gebunden, freigabe } }, herkunft);
    return gestellt
      ? { success: true, display: 'Der Abschluss liegt dem Owner zur Bestätigung vor. Der Vorgang ist noch offen.' }
      : { success: false, error: 'Die Bestätigung konnte nicht gestellt werden, der Vorgang bleibt offen' };
  }
}
