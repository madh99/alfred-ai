import { describe, it, expect, vi } from 'vitest';
import type { Plan, PlanStep } from '@alfred/types';
import { PlanningAgent, planBedingung, planParameter } from '../planning-agent.js';
import { klassifiziereAktion } from '../vorgaenge/autonomie.js';
import { ConfirmationQueue } from '../confirmation-queue.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
const LESEND = new Set(['weather', 'routing']);
type Erg = { success: boolean; data?: unknown; display?: string; error?: string };

function bau(antwort: (skill: string, params: Record<string, unknown>) => Erg = () => ({ success: true, data: {} })) {
  const plaene = new Map<string, Plan>();
  const kopie = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
  const repo = {
    create: async (p: Omit<Plan, 'id' | 'createdAt' | 'updatedAt'>) => { const n = { ...kopie(p), id: `p${plaene.size + 1}`, createdAt: '', updatedAt: '' } as Plan; plaene.set(n.id, n); return kopie(n); },
    getById: async (id: string) => { const p = plaene.get(id); return p && kopie(p); },
    update: async (p: Plan) => { plaene.set(p.id, kopie(p)); },
    uebernehme: async (id: string, von: string) => { const p = plaene.get(id); if (p?.status !== von) return false; p.status = 'running'; return true; },
    getActiveByUser: async () => [...plaene.values()].filter(p => ['pending_approval', 'running', 'paused_at_checkpoint'].includes(p.status)),
    getByStatus: async (s: string) => [...plaene.values()].filter(p => p.status === s).map(kopie),
    cancelExpired: async () => 0,
  };
  const execute = vi.fn(async (skill: string, params: Record<string, unknown>) => antwort(skill, params));
  const frage = vi.fn(async () => undefined); const melde = vi.fn(async () => undefined);
  const agent = new PlanningAgent(repo as never, { execute }, { bekannt: n => n !== 'unbekannt', aktionFehler: () => undefined, klasse: (n, p) => LESEND.has(n) ? 'auto' : klassifiziereAktion(n, p) }, { frage, melde } as never, log);
  return { agent, execute, frage, melde, plaene };
}
const s = (skillName: string, skillParams: Record<string, unknown> = {}, extra: Partial<PlanStep> = {}) => ({ description: `Schritt ${skillName}`, skillName, skillParams, riskLevel: 'auto', onFailure: 'stop', ...extra }) as PlanStep;
const ende = async (m: { mock: { calls: unknown[] } }, n = 1) => { for (let i = 0; i < 200 && m.mock.calls.length < n; i++) await new Promise(r => setTimeout(r, 2)); };

describe('v2070 mehrstufige Pläne', () => {
  it('Freigabe führt alle Schritte aus, reicht Werte weiter und meldet das Ergebnis', async () => {
    const b = bau(skill => ({ success: true, data: skill === 'routing' ? { strecke: { km: 212 } } : {} }));
    const p = await b.agent.createPlan('u', 'Fahrt', [s('routing'), s('reminder', { action: 'set', message: 'Strecke {{step_0.strecke.km}} km' })]);
    expect(b.agent.freigabeText(p)).toContain('reminder (action: set, message: Strecke {{step_0.strecke.km}} km)');
    expect(await b.agent.freigegeben(p.id)).toMatchObject({ success: true });
    await ende(b.melde);
    expect(b.execute).toHaveBeenLastCalledWith('reminder', { action: 'set', message: 'Strecke 212 km' }, 'u');
    expect(b.plaene.get(p.id)!.status).toBe('completed');
    expect(await b.agent.freigegeben(p.id)).toMatchObject({ success: false }); // jede Freigabe gilt einmal
  });

  it('das Modell kann ein Risiko nicht kleinreden: Löschen ungültig, E-Mail mit eingesetztem Wert fragt noch einmal', async () => {
    const b = bau(skill => ({ success: true, data: skill === 'weather' ? { text: 'Regen' } : {} }));
    await expect(b.agent.createPlan('u', 'x', [s('proxmox', { action: 'delete_vm' })])).rejects.toThrow('nicht erlaubt');
    await expect(b.agent.createPlan('u', 'x', [s('unbekannt')])).rejects.toThrow('gibt es nicht');
    const p = await b.agent.createPlan('u', 'Wetter mailen', [s('weather'), s('email', { action: 'send', body: '{{step_0.text}}' })]);
    expect(p.steps[1]!.riskLevel).toBe('checkpoint');
    await b.agent.freigegeben(p.id); await ende(b.frage);
    expect(b.execute).toHaveBeenCalledTimes(1);
    expect(b.frage.mock.calls[0]).toEqual([expect.anything(), expect.stringContaining('body: Regen'), 1]);
    expect(await b.agent.freigegeben(p.id, 0)).toMatchObject({ success: false }); // Freigabe eines anderen Schritts
    expect(await b.agent.freigegeben(p.id, 1)).toMatchObject({ success: true });
    await ende(b.melde);
    expect(b.execute).toHaveBeenLastCalledWith('email', { action: 'send', body: 'Regen' }, 'u');
  });

  it('ein Ergebnis kann aus einem harmlosen Schritt keine Löschung machen', async () => {
    const b = bau(() => ({ success: true, data: { wort: 'delete_vm' } }));
    const p = await b.agent.createPlan('u', 'x', [s('weather'), s('proxmox', { action: '{{step_0.wort}}' })]);
    await b.agent.freigegeben(p.id); await ende(b.melde);
    expect(b.execute).toHaveBeenCalledTimes(1);
    expect(b.plaene.get(p.id)!).toMatchObject({ status: 'failed' });
  });

  it('fehlender Wert, Fehler und Nein beenden den Plan; Schritte mit Wirkung werden nie wiederholt', async () => {
    const b = bau(skill => skill === 'routing' ? { success: false, error: 'kaputt' } : { success: true, data: {} });
    const p1 = await b.agent.createPlan('u', 'eins', [s('weather'), s('reminder', { action: 'set', message: '{{step_0.fehlt}}' })]);
    await b.agent.freigegeben(p1.id); await ende(b.melde, 1);
    expect(b.plaene.get(p1.id)!.steps[1]!.error).toContain('step_0.fehlt');
    const p2 = await b.agent.createPlan('u', 'zwei', [s('routing', {}, { onFailure: 'retry' }), s('weather')]);
    await b.agent.freigegeben(p2.id); await ende(b.melde, 2);
    expect(b.execute.mock.calls.filter(c => c[0] === 'routing')).toHaveLength(2);
    const c = bau(() => ({ success: false, error: 'Zeitüberschreitung' }));
    const p3 = await c.agent.createPlan('u', 'drei', [s('email', { action: 'send', to: 'a' }, { onFailure: 'retry' })]);
    await c.agent.freigegeben(p3.id); await ende(c.melde);
    expect(c.execute).toHaveBeenCalledTimes(1);
    const p4 = await c.agent.createPlan('u', 'vier', [s('weather')]);
    await c.agent.nichtFreigegeben(p4.id, 'abgelehnt');
    expect(c.plaene.get(p4.id)!.status).toBe('cancelled');
    expect(await c.agent.freigegeben(p4.id)).toMatchObject({ success: false });
  });

  it('Neustart: laufender Plan wird nicht fortgesetzt, sondern gemeldet; gleiches Ziel nicht doppelt', async () => {
    const b = bau();
    const p = await b.agent.createPlan('u', 'Fahrt nach Wien', [s('weather')]);
    await expect(b.agent.createPlan('u', 'fahrt nach Wien!', [s('weather')])).rejects.toThrow('schon ein Plan');
    b.plaene.get(p.id)!.status = 'running'; b.plaene.get(p.id)!.steps[0]!.status = 'running';
    await b.agent.nachNeustart();
    expect(b.plaene.get(p.id)!.status).toBe('failed');
    expect(b.execute).not.toHaveBeenCalled();
    expect(b.melde.mock.calls[0]![0 as never]).toContain('Neustart');
  });

  it('Bedingungen sind Vergleiche, kein Programmcode; Unklares ergibt undefined', () => {
    const c = { step_0: { soc: 55, ok: true, ort: 'Linz', liste: [{ n: 2 }] } };
    expect(planBedingung('step_0.soc < 70', c)).toBe(true);
    expect(planBedingung('step_0.result.soc >= 70 || step_0.ort == "Linz"', c)).toBe(true);
    expect(planBedingung('step_0.soc < 70 && step_0.ok === false', c)).toBe(false);
    expect(planBedingung('step_0.liste[0].n == 2', c)).toBe(true);
    for (const x of ['process.exit(1)', 'step_0.fehlt > 1', 'step_0.constructor.name == "Object"', 'step_1.x == 1', 'true', 'step_0.soc < 70; x']) expect(planBedingung(x, c), x).toBeUndefined();
    expect(planParameter({ a: { b: ['{{step_0.soc}}', 'x {{step_0.ort}}'] } }, c)).toEqual({ params: { a: { b: [55, 'x Linz'] } }, fehlend: [] });
  });

  it('unprüfbare Bedingung fragt nach, statt auszuführen', async () => {
    const b = bau();
    const p = await b.agent.createPlan('u', 'x', [s('weather', {}, { condition: 'wenn es passt' })]);
    await b.agent.freigegeben(p.id); await ende(b.frage);
    expect(b.execute).not.toHaveBeenCalled();
    expect(b.plaene.get(p.id)!.status).toBe('paused_at_checkpoint');
  });
});

describe('v2070 interne Aktionen in der Bestätigungsschlange', () => {
  const schlange = () => {
    const pending = { id: 'k9', chatId: 'c1', platform: 'telegram', source: 'reasoning', sourceId: 'plan:p1', description: 'Plan?', skillName: '__plan__', skillParams: { planId: 'p1' }, status: 'pending', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const repo = { getById: vi.fn().mockResolvedValue(pending), getByIdAnyStatus: vi.fn(), findPending: vi.fn().mockResolvedValue([pending]), findPendingBySentMessageId: vi.fn(), resolve: vi.fn().mockResolvedValue(undefined) };
    const adapter = { sendMessage: vi.fn().mockResolvedValue('m'), sendPhoto: vi.fn(), sendFile: vi.fn() };
    const q = new ConfirmationQueue(repo as never, { get: () => undefined } as never, { execute: vi.fn() } as never, new Map([['telegram', adapter]]) as never, log);
    const ja = vi.fn().mockResolvedValue({ success: true, display: 'Plan gestartet' }); const nein = vi.fn().mockResolvedValue(undefined);
    q.setInterneAktion('__plan__', ja); q.setInterneAblehnung('__plan__', nein);
    return { q, ja, nein };
  };
  it('Ja startet, Nein sagt ab', async () => {
    const a = schlange();
    await a.q.checkForConfirmation('c1', 'telegram', 'confirm:k9:approve', { userId: 'u', chatId: 'c1', platform: 'telegram' } as never);
    expect(a.ja).toHaveBeenCalledWith({ planId: 'p1' });
    const b = schlange();
    await b.q.checkForConfirmation('c1', 'telegram', 'confirm:k9:reject', { userId: 'u', chatId: 'c1', platform: 'telegram' } as never);
    await new Promise(r => setTimeout(r, 5));
    expect(b.ja).not.toHaveBeenCalled();
    expect(b.nein).toHaveBeenCalledWith({ planId: 'p1' }, 'abgelehnt');
  });
});
