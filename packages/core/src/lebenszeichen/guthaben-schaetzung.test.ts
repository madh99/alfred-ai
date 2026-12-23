import { describe, expect, it } from 'vitest';
import { leseLadung, schaetze, warnen, warnText, anbieterVonModell, neuerFaktor, guthabenEingabe, leseEzbKurs, bruttoEur, istGuthabenLeerMail, werteMailsAus, MAX_LESEVERSUCHE, type Schaetzung, type Ladung } from './guthaben-schaetzung.js';

const openaiMail = { id: 'm1', from: 'OpenAI <noreply@tm.openai.com>', subject: 'Your OpenAI API account has been funded', body: 'Hi, We charged $24.00 to your credit card ending in 1234 to fund your OpenAI API credit balance.', date: '2026-10-31T08:20:10Z' };
const anthropicMail = { id: 'm2', from: 'invoice+statements+acct_1REyrSBNUnCSzfs9@stripe.com', subject: 'Your receipt from Anthropic Ireland, Limited #2795-4841-5882', body: 'One-time credit purchase\n Qty 1\n $20.00\nVAT - Austria (20%) $4.00\nAmount paid $24.00', date: '2026-10-30T10:44:27Z' };
const maxAbo = { id: 'm3', from: 'invoice+statements@mail.anthropic.com', subject: 'Your receipt from Anthropic, PBC #2552-0722-0291', body: 'Max plan - 20x Qty 1 €180.00 VAT - Austria (20%) €36.00 Amount paid €216.00', date: '2026-10-28T00:48:54Z' };
const s = (x: Partial<Schaetzung>): Schaetzung => ({ anbieter: 'openai', rest: 10, geladen: 20, verbraucht: 10, seit: 'x', grundlage: 'leer-ereignis', start: 0, faktor: 1, ...x });

describe('v2017 — keine Guthaben-Mail geht still verloren (Realfall 23.12.)', () => {
  const jetzt = Date.parse('2026-12-23T10:00:00Z');
  const kopf = { id: 'a', from: 'Anthropic <no-reply@mail.anthropic.com>', subject: '$200 USD an API-Guthaben wurde hinzugefügt', date: '2026-12-23T07:35:06Z' };
  const zustand = () => ({ gesehen: new Set<string>(), versuche: {} as Record<string, number>, ladungen: [] as Ladung[] });
  const merke = async () => undefined;
  const echt = (body: string, m: Omit<typeof kopf, 'id'> = kopf) => async () => ({ from: m.from, subject: m.subject, date: m.date, body, echtheit: 'bestaetigt', aussortiert: false });
  it('versucht es nach einem Lesefehler erneut und meldet nach mehreren Versuchen', async () => {
    const z = zustand();
    expect(await werteMailsAus([kopf], z, async () => undefined, merke, jetzt)).toMatchObject({ lesefehler: 1, unklar: [] });
    expect(z.gesehen.size).toBe(0);
    expect((await werteMailsAus([kopf], z, echt('Text'), merke, jetzt)).neu[0]?.guthaben).toBe(200);
    const y = zustand(); let letzte;
    for (let i = 0; i < MAX_LESEVERSUCHE; i++) letzte = await werteMailsAus([kopf], y, async () => { throw new Error('x'); }, merke, jetzt);
    expect(letzte?.unklar).toHaveLength(1); expect(y.gesehen.has('a')).toBe(true);
  });
  it('zählt dieselbe Ladung nach dem Verschieben der Mail nur einmal', async () => {
    const z = zustand();
    await werteMailsAus([kopf, { ...kopf, id: 'b' }], z, echt('Text'), merke, jetzt);
    expect(z.ladungen).toHaveLength(1);
  });
  it('meldet unbekannten Wortlaut, aber weder Abo-Belege noch alte oder fremde Mails', async () => {
    const m = { ...kopf, subject: 'Your API credits have changed' };
    const lauf = async (x: typeof kopf, body = 'neuer Wortlaut') => (await werteMailsAus([x], zustand(), echt(body, x), merke, jetzt)).unklar.length;
    expect(await lauf(m)).toBe(1);
    expect(await lauf({ ...m, date: '2026-12-01T00:00:00Z' })).toBe(0);
    expect(await lauf({ ...m, from: '"a@mail.anthropic.com" <x@evil.example>' })).toBe(0);
    expect(await lauf(maxAbo, maxAbo.body)).toBe(0);
  });
  it('v2018 gefälschte oder aussortierte Mails ändern nichts', async () => {
    const lauf = async (x: object) => { const z = zustand(); const e = await werteMailsAus([kopf], z, async () => ({ ...kopf, body: 'Text', echtheit: 'bestaetigt', aussortiert: false, ...x }), merke, jetzt); return { n: z.ladungen.length, unecht: e.unecht, unklar: e.unklar.length, lesefehler: e.lesefehler }; };
    expect(await lauf({})).toEqual({ n: 1, unecht: 0, unklar: 0, lesefehler: 0 });
    expect(await lauf({ aussortiert: true })).toEqual({ n: 0, unecht: 1, unklar: 0, lesefehler: 0 });
    expect(await lauf({ echtheit: 'abgelehnt' })).toEqual({ n: 0, unecht: 1, unklar: 0, lesefehler: 0 });
    expect(await lauf({ echtheit: 'unbekannt' })).toEqual({ n: 0, unecht: 0, unklar: 1, lesefehler: 0 });
    for (const x of [{ from: 'x@evil.example' }, { subject: 'anderes' }, { date: '2020-01-01T00:00:00Z' }]) expect(await lauf(x)).toEqual({ n: 0, unecht: 0, unklar: 0, lesefehler: 1 });
    expect(await lauf({ aussortiert: undefined })).toEqual({ n: 0, unecht: 0, unklar: 0, lesefehler: 1 });
  });
  it('erkennt die Abschalt-Mail', async () => {
    const m = { ...kopf, subject: 'Dein Claude API Zugang ist deaktiviert' };
    expect((await werteMailsAus([m], zustand(), echt('Org hat kein Nutzungsguthaben mehr', m), merke, jetzt)).leer).toEqual([m.date]);
  });
});

describe('v2015 — Anthropic-Guthaben aus dem Abo und Abschalt-Mail (Realfall 23.12.)', () => {
  const von = 'Anthropic <no-reply-RH5rx34cxpgm@mail.anthropic.com>'; const date = '2026-12-23T07:35:06Z';
  const mail = (subject: string, body = '') => ({ id: 'x', from: von, subject, body, date });
  it('erkennt die Gutschrift aus Betreff oder Text', () => {
    expect(leseLadung(mail('$200 USD an API-Guthaben wurde hinzugefügt', 'Org, die mit deinem Ultra-Plan verknüpfte API-Organisation, hat $200 USD an API-Guthaben erhalten.'))).toEqual({ anbieter: 'anthropic', guthaben: 200, zeit: date, mailId: 'x' });
    expect(leseLadung(mail('API-Guthaben hinzugefügt', 'Deine Organisation hat $1.000,50 USD an API-Guthaben erhalten.'))?.guthaben).toBe(1000.5);
    expect(leseLadung(mail('$1,000 USD in API credits added'))?.guthaben).toBe(1000);
  });
  it('zählt weder Angebote noch die Abschalt-Mail noch fremde Absender', () => {
    expect(leseLadung(mail('Get $50 in API credits', 'Upgrade now to get $50 in API credits.'))).toBeUndefined();
    expect(leseLadung({ ...mail('$200 USD an API-Guthaben wurde hinzugefügt'), from: 'x@anthropic.com.example.org' })).toBeUndefined();
    expect(leseLadung(mail('[Handlung erforderlich] Dein Claude API Zugang ist deaktiviert', 'kein Nutzungsguthaben mehr hat'))).toBeUndefined();
  });
  it('v2016 zählt die Adresse, nie der Anzeigename; unplausible Angaben ändern nichts', () => {
    const s0 = '$200 USD an API-Guthaben wurde hinzugefügt';
    for (const from of ['"no-reply@mail.anthropic.com" <x@evil.example>', 'no-reply@mail.anthropic.com <x@evil.example>', '<a@anthropic.com> <x@evil.example>', 'x@notanthropic.com', 'anthropic.com']) {
      expect(leseLadung({ ...mail(s0), from })).toBeUndefined();
      expect(istGuthabenLeerMail({ from, subject: 'Dein Claude API Zugang ist deaktiviert', body: 'kein Nutzungsguthaben mehr' })).toBe(false);
    }
    expect(leseLadung({ ...mail(s0), from: 'no-reply@mail.anthropic.com' })?.guthaben).toBe(200);
    expect(leseLadung(mail('$999,999,999 USD an API-Guthaben wurde hinzugefügt'))).toBeUndefined();
    expect(leseLadung({ ...mail(s0), date: new Date(Date.now() + 86_400_000).toISOString() })).toBeUndefined();
  });
  it('v2016 gilt auch für Stripe- und OpenAI-Belege', () => {
    expect(leseLadung({ ...anthropicMail, from: '"billing@stripe.com" <x@evil.example>' })).toBeUndefined();
    expect(leseLadung({ ...openaiMail, from: 'noreply@tm.openai.com <x@evil.example>' })).toBeUndefined();
  });
  it('v2017 Grenzen für Betrag und Datum gelten für alle Anbieter', () => {
    const bereit = { ...openaiMail, subject: 'Your API credits are ready', body: 'You received $9 in API credits' };
    const faelle: Array<[typeof openaiMail, string]> = [[openaiMail, '24.00'], [bereit, '9'], [anthropicMail, '20.00']];
    for (const [m, betrag] of faelle) {
      expect(leseLadung(m)?.guthaben).toBeGreaterThan(0);
      expect(leseLadung({ ...m, date: new Date(Date.now() + 86_400_000).toISOString() })).toBeUndefined();
      expect(leseLadung({ ...m, date: 'kein Datum' })).toBeUndefined();
      for (const b of ['999,999,999', '.', ',,,', '0']) expect(leseLadung({ ...m, body: m.body.replace(`$${betrag}`, () => `$${b}`) })).toBeUndefined();
    }
  });
  it('v2016 lange Ziffernfolgen bleiben schnell', () => {
    const t = performance.now();
    leseLadung(mail('API credits added', '1'.repeat(500_000))); leseLadung(mail('API credits added', `$${'1,'.repeat(250_000)}`));
    expect(performance.now() - t).toBeLessThan(500);
  });
  it('Abschalt-Mail setzt den Stand auf 0', () => {
    expect(istGuthabenLeerMail(mail('[Handlung erforderlich] Dein Claude API Zugang ist deaktiviert', 'weil deine Organisation „X“ kein Nutzungsguthaben mehr hat.'))).toBe(true);
    expect(istGuthabenLeerMail(mail('Dein API Schlüssel wurde deaktiviert', 'Der Schlüssel wurde 90 Tage nicht benutzt.'))).toBe(false);
    const l = leseLadung(mail('$200 USD an API-Guthaben wurde hinzugefügt'))!;
    expect(schaetze('anthropic', [l], { art: 'leer', betrag: 0, zeit: '2026-12-23T07:32:24Z' }, () => 0, 0)?.rest).toBe(200);
  });
});

describe('v1726/v1727 — Guthaben-Schätzung', () => {
  it('erkennt Ladungen (OpenAI ohne MwSt., Anthropic Einmal-Guthaben), nicht das Max-Abo', () => {
    expect(leseLadung(openaiMail)).toMatchObject({ anbieter: 'openai', guthaben: 20 });
    expect(leseLadung(anthropicMail)).toMatchObject({ anbieter: 'anthropic', guthaben: 20 });
    expect(leseLadung(maxAbo)).toBeUndefined();
    expect(leseLadung({ ...openaiMail, from: 'phish@example.com' })).toBeUndefined();
    const gratis = { id: 'm4', from: 'OpenAI <noreply@tm.openai.com>', subject: 'Your API credits are ready', body: 'You’ve successfully linked your ChatGPT account to your API organization: “Mach Personal”.\nToday, you received $9 in API credits.', date: '2026-11-01T12:13:56Z' };
    expect(leseLadung(gratis)).toMatchObject({ anbieter: 'openai', guthaben: 9 });
    expect(leseLadung({ ...gratis, from: 'noreply@openai.example.com' })).toBeUndefined();
  });

  it('schätzt ab leerem Stand, genanntem Kontostand oder vorsichtig ab der letzten Ladung; Faktor wirkt auf den Verbrauch', () => {
    const l = [leseLadung(openaiMail)!, { anbieter: 'openai' as const, guthaben: 10, zeit: '2026-10-29T17:17:46Z', mailId: 'x' }];
    const kosten = (iso: string) => (Date.parse(iso) < Date.parse('2026-10-30T00:00:00Z') ? 25 : 12);
    expect(schaetze('openai', l, { art: 'leer', betrag: 0, zeit: '2026-10-29T17:00:00Z' }, kosten, 1)).toMatchObject({ geladen: 30, verbraucht: 25, rest: 5, grundlage: 'leer-ereignis' });
    expect(schaetze('openai', l, undefined, kosten, 1)).toMatchObject({ geladen: 20, verbraucht: 12, rest: 8, grundlage: 'letzte-ladung' });
    expect(schaetze('openai', l, { art: 'leer', betrag: 0, zeit: '2026-11-01T00:00:00Z' }, kosten, 1)).toBeUndefined();
    const stand = schaetze('openai', [...l, { anbieter: 'openai', guthaben: 33.33, zeit: '2026-11-01T12:30:00Z', mailId: 'y' }], { art: 'stand', betrag: 2.07, zeit: '2026-11-01T12:09:00Z' }, () => 1, 1, 1.15);
    expect(stand).toMatchObject({ start: 2.07, geladen: 33.33, verbraucht: 1.15, rest: 34.25, grundlage: 'kontostand', faktor: 1.15 });
  });

  it('Korrekturfaktor aus zwei bekannten Ständen (Realfall 01.11.: OpenAI 20 $ geladen, 15,61 $ gemessen, Stand 2,07 $)', () => {
    const l = [leseLadung(openaiMail)!];
    expect(neuerFaktor({ art: 'leer', betrag: 0, zeit: '2026-10-31T08:09:00Z' }, { betrag: 2.07, zeit: '2026-11-01T12:09:00Z' }, l, 'openai', 15.61)).toBeCloseTo(1.149, 2);
    expect(neuerFaktor({ art: 'leer', betrag: 0, zeit: '2026-10-31T08:09:00Z' }, { betrag: 2.07, zeit: '2026-11-01T12:09:00Z' }, l, 'openai', 1)).toBe(1); // zu wenig gemessen
    expect(neuerFaktor({ art: 'leer', betrag: 0, zeit: '2026-10-31T08:09:00Z' }, { betrag: 2.07, zeit: '2026-11-01T12:09:00Z' }, l, 'openai', 5)).toBe(2); // gedeckelt
  });

  it('warnt bei weniger als 12 h Reichweite oder unter 3 $; Text mit Euro und Eingabe-Hinweis', () => {
    expect(warnen(s({ stundenRest: 6 }))).toBe(true);
    expect(warnen(s({ stundenRest: 20 }))).toBe(false);
    expect(warnen(s({ anbieter: 'anthropic', rest: 2, grundlage: 'letzte-ladung' }))).toBe(true);
    const t = warnText(s({ rest: 4.5, verbraucht: 15.5, stundenRest: 3, faktor: 1.15 }), 1.16);
    expect(t).toContain('OpenAI-Guthaben geschätzt noch 4.50 $');
    expect(t).toContain('×1.15');
    expect(t).toContain('€ brutto');
    expect(t).toContain('„OpenAI Guthaben 12,34“');
  });

  it('Kontostand-Eingabe ohne Modell', () => {
    expect(guthabenEingabe('OpenAI Guthaben 2,07')).toEqual({ anbieter: 'openai', betrag: 2.07 });
    expect(guthabenEingabe('Guthaben Anthropic: 13.94 $')).toEqual({ anbieter: 'anthropic', betrag: 13.94 });
    expect(guthabenEingabe('anthropic-guthaben $13,94')).toEqual({ anbieter: 'anthropic', betrag: 13.94 });
    expect(guthabenEingabe('Wie hoch ist das OpenAI Guthaben?')).toBeUndefined();
    expect(guthabenEingabe('OpenAI 2,07')).toBeUndefined();
  });

  it('EZB-Kurs und Euro brutto', () => {
    expect(leseEzbKurs("<Cube currency='USD' rate='1.1612'/>")).toBe(1.1612);
    expect(leseEzbKurs('<Cube/>')).toBeUndefined();
    expect(bruttoEur(50, 1.16)).toBeCloseTo(51.72, 2);
  });

  it('ordnet Modelle Anbietern zu', () => {
    expect(anbieterVonModell('gpt-6.1-sol')).toBe('openai');
    expect(anbieterVonModell('claude-opus-5-5')).toBe('anthropic');
    expect(anbieterVonModell('mistral-large-latest')).toBeUndefined();
  });
});
