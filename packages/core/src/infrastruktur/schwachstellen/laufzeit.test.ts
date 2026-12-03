import { describe, it, expect } from 'vitest';
import { LAUFZEIT_BAUSTEIN, LAUFZEIT_PY, laufzeitLeseSkript, uebernahmeBefehl, gleichheitsBefehl, leseLaufzeit, laufzeitZeile, laufzeitAnweisung, containerGueltig } from './laufzeit.js';
import './laufzeit-baustein.js';
import { linuxBausteinBekannt, linuxBausteinSkript } from '../../fernzugriff/linux-bausteine.js';
import { planungsAuftrag } from './planung.js';

describe('v1998 Owner 03.12.: Laufzeit-Abweichungen ohne Werte (Realfall LiveKit ff1e67b1 LK_UNEXPECTED_RUNTIME_OVERRIDES)', () => {
  it('Baustein registriert, Containername geprüft, Skript liest nur', () => {
    expect(linuxBausteinBekannt(LAUFZEIT_BAUSTEIN)).toBe(true);
    const s = linuxBausteinSkript(LAUFZEIT_BAUSTEIN, { container: 'matrix-element-call-livekit' });
    expect(s).toBe(laufzeitLeseSkript({ container: 'matrix-element-call-livekit' }));
    expect(s).toContain("python3 -I - abweichung 'matrix-element-call-livekit' <<'ALFRED_PY'");
    expect(s).not.toMatch(/envdatei '|docker (rm|stop|update|rename)/);
    for (const c of ["x'; id", '$(id)', '-rm', '', 'a b']) expect(() => laufzeitLeseSkript({ container: c })).toThrow(/ungültiger Containername/);
    expect(containerGueltig('pg-app_dev.1')).toBe(true);
    expect(containerGueltig('../x')).toBe(false);
  });

  it('Hilfsskript gibt nur Namen aus — Werte nur in die env-Datei (0600) und nur einfach gequotet', () => {
    expect(LAUFZEIT_PY).toContain('print(("ENV_NUR_CONTAINER " if k not in b else "ENV_ANDERS ")+nm(k))');
    expect(LAUFZEIT_PY).toContain('os.O_NOFOLLOW,0o600');
    expect(LAUFZEIT_PY).toContain(`"'" in v`); // Wert mit ' → nicht übertragbar (Compose liest '…' wörtlich, ohne $-Ersetzung)
    // jede Ausgabe des Skripts ist hier aufgezählt — eine neue print-Zeile muss bewusst geprüft und eingetragen werden
    // (Werte nur für User/WorkingDir/StopSignal/StopTimeout und nur in harmloser Form)
    expect(LAUFZEIT_PY.split('\n').filter(z => /print\(|sys\.exit\("/.test(z)).map(z => z.trim())).toEqual([
      'if r.returncode: print("FEHLT "+a[0]); sys.exit(3)',
      'for k in sorted(e): print(("ENV_NUR_CONTAINER " if k not in b else "ENV_ANDERS ")+nm(k))',
      'print("FELD "+k+(" "+w if k in OFFEN and re.fullmatch(r"[\\w@:./+-]{1,64}",w) else ""))',
      'for k in g: print("HOST "+k)',
      'print("ENDE")',
      'if not re.fullmatch(r"/[\\w./-]{1,200}",p) or ".." in p.split("/"): sys.exit("ENV_DATEI_PFAD")',
      `if v is None or not N.fullmatch(k) or "'" in v or "\\n" in v or "\\r" in v: print("ENV_NICHT_UEBERTRAGBAR "+nm(k)); sys.exit(4)`,
      'print("ENV_DATEI "+str(len(z)))',
      'for x in u: print("UNTERSCHIED "+x)',
      'print("UNGLEICH" if u else "GLEICH"); sys.exit(1 if u else 0)',
      'else: sys.exit("AUFRUF")',
    ]);
  });

  it('feste Change-Befehle: Verzeichnis je Container, ohne Platzhalter', () => {
    const u = uebernahmeBefehl('matrix-element-call-livekit');
    expect(u).toContain('install -d -m 700 /var/lib/alfred-a2/matrix-element-call-livekit');
    expect(u).toContain("python3 -I /var/lib/alfred-a2/matrix-element-call-livekit/laufzeit.py envdatei 'matrix-element-call-livekit' /var/lib/alfred-a2/matrix-element-call-livekit/laufzeit.env");
    expect(gleichheitsBefehl('matrix-element-call-livekit')).toBe("python3 -I /var/lib/alfred-a2/matrix-element-call-livekit/laufzeit.py gleich 'matrix-element-call-livekit' 'NEUER_CONTAINER'");
    expect(gleichheitsBefehl('a', 'a-neu')).toContain("gleich 'a' 'a-neu'");
    expect(() => gleichheitsBefehl('a', '$(id)')).toThrow(/neu: ungültiger Containername/);
    for (const b of [u, gleichheitsBefehl('x')]) { expect(b).not.toMatch(/<[A-Za-zÄÖÜäöüß_][^<>\n]{1,39}>/); expect(b).not.toContain('{{'); }
  });

  it('Ausgabe lesen: Realfall .92 (alpbyte-games-web-1), abgebrochen oder fremd → nicht gelesen', () => {
    expect(leseLaufzeit('ENV_NUR_CONTAINER NODE_ENV\nENV_NUR_CONTAINER PORT\nENV_NUR_CONTAINER SESSION_SECRET\nENDE\n')).toEqual({ envNurContainer: ['NODE_ENV', 'PORT', 'SESSION_SECRET'], envAnders: [], felder: [], host: [] });
    const l = leseLaufzeit('ENV_ANDERS PATH\nFELD User 1000:1000\nFELD Healthcheck\nHOST CapAdd\nHOST LogConfig\nENDE')!;
    expect(l.felder).toEqual([{ name: 'User', wert: '1000:1000' }, { name: 'Healthcheck' }]);
    expect(laufzeitZeile('lk', l)).toBe('Laufzeit-Einstellungen des laufenden Containers lk gegenüber seinem Image (Host-Lesung, nur Namen, ohne Modell): Umgebungsvariablen mit anderem Wert als im Image: PATH · Felder abweichend vom Image: User=1000:1000, Healthcheck · gesetzte Host-Einstellungen: CapAdd, LogConfig');
    expect(leseLaufzeit('ENV_NUR_CONTAINER A')).toBeUndefined();
    expect(leseLaufzeit('ENV_NUR_CONTAINER A=geheim\nENDE')).toBeUndefined();
    expect(leseLaufzeit('FELD Cmd --password x\nENDE')).toBeUndefined();
    expect(laufzeitZeile('lk', leseLaufzeit('ENDE')!)).toContain(': keine Abweichung');
    expect(laufzeitZeile('lk', { fehlt: 'Exit 5 (OHNE_PYTHON)' })).toContain(': nicht lesbar — Exit 5 (OHNE_PYTHON)');
  });

  it('Planungsauftrag: Namen im Datenblock, Übernahme und Gleichheitsprüfung als Pflichtschritte außerhalb', () => {
    const k = { schluessel: 's', problemId: 'b0e66881-x', host: 'docker-com-01', name: 'matrix-element-call-livekit', kritisch: false, kev: false, erreichbar: true, kritischeIds: 0, befund: 'b' };
    const z = laufzeitZeile(k.name, { envNurContainer: ['LIVEKIT_KEYS'], envAnders: [], felder: [], host: [] });
    const a = planungsAuftrag(k, 'livekit/livekit-server:v1.9.8', 'Ziel', { laufzeit: z });
    const [daten, rest] = a.split('DATEN>>>');
    expect(daten).toContain('Umgebungsvariablen nur im Container: LIVEKIT_KEYS');
    for (const t of laufzeitAnweisung(k.name)) expect(rest).toContain(t);
    expect(rest).toContain('als env_file einbinden');
    expect(rest).toContain("gleich 'matrix-element-call-livekit' 'NEUER_CONTAINER'");
    expect(rest).not.toContain('docker inspect (Config.Env');
    // v2000 — Realfall 03.12. 22:38: „Werte NIE lesen“ widersprach dem vorgeschriebenen Skript → Ablehnung; die festen Befehle sind die Ausnahme
    expect(rest).not.toMatch(/NIE lesen/);
    expect(rest).toContain('vorgesehene, vom Owner freigegebene Ausnahme');
    expect(rest).toContain('KEIN Ablehnungsgrund');
    const ohne = planungsAuftrag(k, 'livekit/livekit-server:v1.9.8', 'Ziel');
    expect(ohne).not.toContain('laufzeit.py');
  });
});
