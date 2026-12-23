import { describe, expect, it } from 'vitest';
import { authResultsAusRoh, pruefeEchtheit } from './echtheit.js';

const von = 'Anthropic <no-reply@mail.anthropic.com>';
const ms = (dmarc: string, d = 'mail.anthropic.com') => `spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=x.example; dkim=pass (signature was verified) header.d=${d};dmarc=${dmarc} action=none header.from=${d};compauth=pass reason=100`;

describe('v2018 — Echtheit des Absenders', () => {
  it('bestätigt nur dmarc=pass für genau die Absenderdomain', () => {
    expect(pruefeEchtheit(von, [ms('pass')])).toBe('bestaetigt');
    expect(pruefeEchtheit(von, [ms('pass', 'evil.example')])).toBe('abgelehnt');
    expect(pruefeEchtheit(von, [ms('fail')])).toBe('abgelehnt');
    for (const x of [ms('none'), ms('bestguesspass'), 'spf=pass smtp.mailfrom=x']) expect(pruefeEchtheit(von, [x])).toBe('unbekannt');
    expect(pruefeEchtheit(von, [])).toBe('unbekannt');
  });
  it('wertet nur die oberste Kopfzeile und keine eingeschleusten Angaben', () => {
    expect(pruefeEchtheit(von, [ms('fail'), ms('pass')])).toBe('abgelehnt');
    expect(pruefeEchtheit(von, ['spf=fail (x; dmarc=pass header.from=mail.anthropic.com) smtp.mailfrom=x; dmarc=fail header.from=mail.anthropic.com'])).toBe('abgelehnt');
    expect(pruefeEchtheit(von, [`${ms('fail')};${ms('pass')}`])).toBe('abgelehnt');
  });
  it('liest die Kopfzeilen aus dem Rohtext, nie aus dem Mailtext', () => {
    const roh = 'Received: x\r\nAuthentication-Results: mx.example;\r\n dmarc=pass header.from=mail.anthropic.com\r\nSubject: y\r\n\r\nAuthentication-Results: dmarc=pass';
    expect(authResultsAusRoh(roh)).toEqual(['mx.example; dmarc=pass header.from=mail.anthropic.com']);
    expect(pruefeEchtheit(von, authResultsAusRoh(roh))).toBe('bestaetigt');
  });
});
