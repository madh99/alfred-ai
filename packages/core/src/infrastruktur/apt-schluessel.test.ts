import { describe, it, expect } from 'vitest';
import { APT_SCHLUESSEL_BEFEHL, aptSchluesselHinweise } from './apt-schluessel.js';
import { exitGrund, kaefigBefehl } from '../fernzugriff/kaefig.js';
import { pruefbefehlFehler } from './change-schritte.js';

const jetzt = new Date('2026-12-30T10:00:00Z');
const pub = (ende: string) => `pub:-:4096:1:3F01618A51312F3F:1583148226:${ende}::-:::scSC::::::23::0:`;
const sek = (d: string) => String(Date.parse(d) / 1000);

describe('v2060 — Schlüssel der Paketquellen', () => {
  it('Realfall git-server: abgelaufener GitLab-Schlüssel wird genannt', () => {
    const h = aptSchluesselHinweise(`DATEI /usr/share/keyrings/gitlab_gitlab-ce-archive-keyring.gpg\n${pub(sek('2026-02-27T00:00:00Z'))}\nENDE`, jetzt);
    expect(h).toHaveLength(1);
    expect(h[0]).toContain('abgelaufen am 2026-02-27');
    expect(h[0]).toContain('gitlab_gitlab-ce');
  });
  it('gültig, unbegrenzt oder ein gültiger von mehreren → kein Hinweis; bald ablaufend → Vorwarnung', () => {
    expect(aptSchluesselHinweise(`DATEI /a.gpg\n${pub(sek('2028-02-06T00:00:00Z'))}\nDATEI /b.gpg\n${pub('')}\nDATEI /c.gpg\n${pub(sek('2020-01-01T00:00:00Z'))}\n${pub('')}\nENDE`, jetzt)).toEqual([]);
    expect(aptSchluesselHinweise(`DATEI /a.gpg\n${pub(sek('2027-01-15T00:00:00Z'))}\nENDE`, jetzt)[0]).toContain('läuft am 2027-01-15 ab');
  });
  it('nicht prüfbar wird gesagt statt verschwiegen; fremde Dateinamen werden nicht übernommen', () => {
    expect(aptSchluesselHinweise('KEIN_GPG', jetzt)[0]).toContain('nicht prüfbar');
    expect(aptSchluesselHinweise('', jetzt)[0]).toContain('nicht prüfbar');
    expect(aptSchluesselHinweise(`DATEI /a b[x](http://y)\n${pub(sek('2020-01-01T00:00:00Z'))}\nENDE`, jetzt)).toEqual([]);
  });
  it('Befehl ist einzeilig', () => { expect(APT_SCHLUESSEL_BEFEHL).not.toMatch(/[\r\n]/); });
});

describe('v2060 — Lese-Käfig: systemd ersetzt keine Shell-Variablen mehr', () => {
  it('jedes $ im Befehl ist verdoppelt, die eigene Hülle nicht', () => {
    for (const ausgabe of ['pipe', 'datei'] as const) {
      const b = kaefigBefehl(`x=1; echo "\${x}" $$ '\${distro_id}'`, 'alfred', 30, { lesen: 'voll', ausgabe });
      expect(b).toContain('echo "$${x}" $$$$ ');
      expect(b).toContain('$${distro_id}');
    }
    expect(kaefigBefehl('id', 'alfred', 30, { lesen: 'voll', ausgabe: 'datei' })).toMatch(/rc=\$\?; sudo -n cat -- "\$f"/);
  });
});

describe('v2060 — Exit ≠ 0 ohne Fehlermeldung', () => {
  it('nennt stderr, sonst die letzte Ausgabe, sonst die wahrscheinliche Ursache', () => {
    expect(exitGrund('viel', ' kaputt \n')).toBe('kaputt');
    expect(exitGrund('PV zu klein\n', '')).toContain('letzte Ausgabe: PV zu klein');
    expect(exitGrund('', '')).toContain('Bedingung im Befehl nicht erfüllt');
  });
});

describe('v2060 — apt-config/apt-cache sind Lesebefehle', () => {
  it('Realfall 0a8938c8: „apt-config dump | awk …“ wird angenommen, ändernde apt-Aufrufe nicht', () => {
    expect(pruefbefehlFehler(`apt-config dump | awk '/^Unattended-Upgrade::/{n++} END{print n}'`)).toBeUndefined();
    expect(pruefbefehlFehler('apt-cache policy gitlab-ce | head -3')).toBeUndefined();
    for (const nein of ['apt install x', 'apt-get update', 'apt-key add x', 'apt-mark hold x', 'id; apt upgrade']) expect(pruefbefehlFehler(nein), nein).toBeDefined();
  });
});
