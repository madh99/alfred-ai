import { spawn, spawnSync } from 'node:child_process';

/**
 * v1410 — R3c (Owner 13.10.: „Quellen vollumfänglich"): Werkzeug installieren als feste Geräteaktion statt freiem Befehl. Quelle und
 * Paketname werden geprüft, der Aufruf läuft ohne Shell (keine Einschleusung). apt braucht sudo ohne Passwort (sonst klarer Fehler),
 * winget-system kann eine Windows-Rückfrage auslösen.
 * v2034 — brew-cask (Programme wie Blender, Unity Hub) und apple (nur Rosetta 2). Bei brew wird vorher nachgesehen, ob es das Paket
 * bei Homebrew gibt und ob es eine Formel oder ein Programm (Cask) ist; fremde Quellen (Name mit „/“ = Tap) nimmt brew hier nie.
 */
export type InstallQuelle = 'apt' | 'brew' | 'brew-cask' | 'apple' | 'winget' | 'winget-system' | 'npm' | 'pip';
export const INSTALL_QUELLEN: InstallQuelle[] = ['apt', 'brew', 'brew-cask', 'apple', 'winget', 'winget-system', 'npm', 'pip'];

/** Paketname: ohne Leerzeichen, nicht mit „-" beginnend (keine Optionen), übliche Zeichen (npm @scope/name, winget Hersteller.Name, apt name=version). */
export const PAKET_MUSTER = /^[A-Za-z0-9@][A-Za-z0-9@._+/:=-]{0,99}$/;

/** Große Programme (Blender ≈ 400 MB) brauchen länger als ein Kommandozeilenwerkzeug. */
export const INSTALL_TIMEOUT_MS = 30 * 60_000;

/** Befehl je Quelle — null, wenn die Quelle auf dieser Plattform nicht gilt. */
export function installBefehl(quelle: InstallQuelle, paket: string, plattform: NodeJS.Platform = process.platform, pipx = false): { cmd: string; args: string[] } | null {
  switch (quelle) {
    case 'apt': return plattform === 'linux' ? { cmd: 'sudo', args: ['-n', 'apt-get', 'install', '-y', '--no-remove', '--', paket] } : null;
    case 'brew': return plattform === 'darwin' || plattform === 'linux' ? { cmd: 'brew', args: ['install', paket] } : null;
    case 'brew-cask': return plattform === 'darwin' ? { cmd: 'brew', args: ['install', '--cask', paket] } : null;
    case 'apple': return plattform === 'darwin' && paket === 'rosetta' ? { cmd: '/usr/sbin/softwareupdate', args: ['--install-rosetta', '--agree-to-license'] } : null;
    case 'winget': return plattform === 'win32' ? { cmd: 'winget', args: ['install', '--id', paket, '-e', '--scope', 'user', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'] } : null;
    case 'winget-system': return plattform === 'win32' ? { cmd: 'winget', args: ['install', '--id', paket, '-e', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'] } : null;
    case 'npm': return { cmd: plattform === 'win32' ? 'npm.cmd' : 'npm', args: ['install', '-g', '--', paket] };
    case 'pip': return pipx ? { cmd: 'pipx', args: ['install', paket] } : { cmd: plattform === 'win32' ? 'python' : 'python3', args: ['-m', 'pip', 'install', '--user', '--', paket] };
  }
}

export function pruefeInstallation(quelle: unknown, paket: unknown): { quelle: InstallQuelle; paket: string } | string {
  const q = String(quelle ?? '').trim().toLowerCase() as InstallQuelle;
  const p = String(paket ?? '').trim();
  if (!INSTALL_QUELLEN.includes(q)) return `quelle muss ${INSTALL_QUELLEN.join(' | ')} sein`;
  if (!PAKET_MUSTER.test(p)) return `Paketname ungültig: ${p.slice(0, 60)} (keine Leerzeichen, nicht mit „-" beginnen)`;
  if (q === 'apt' && p.endsWith('-')) return `Paketname ungültig: ${p.slice(0, 60)} („-“ am Ende hieße bei apt entfernen)`;
  if (q === 'apple' && p !== 'rosetta') return 'quelle apple kennt nur das Paket rosetta';
  if ((q === 'brew' || q === 'brew-cask') && p.includes('/')) return `Homebrew nur aus den eigenen Verzeichnissen, keine fremden Quellen: ${p.slice(0, 60)}`;
  return { quelle: q, paket: p };
}

/** Antwort von `brew info --json=v2` → Formel, Programm (Cask) oder unbekannt. */
export function brewArt(json: string): 'brew' | 'brew-cask' | undefined {
  try {
    const d = JSON.parse(json) as { formulae?: unknown[]; casks?: unknown[] };
    return d.formulae?.length ? 'brew' : d.casks?.length ? 'brew-cask' : undefined;
  } catch { return undefined; }
}

type Ergebnis = { ok: boolean; exit: number | null; ausgabe: string; befehl: string };

/** Ausführen (ohne Shell, außer npm.cmd unter Windows), Ausgabe gekürzt. */
export function installieren(quelle: InstallQuelle, paket: string, o: { pipx?: boolean; timeoutMs?: number; brewInfo?: (paket: string) => string } = {}): Promise<Ergebnis> {
  let q = quelle;
  if ((q === 'brew' || q === 'brew-cask') && installBefehl(q, paket)) {
    const info = o.brewInfo ?? ((p: string) => { const r = spawnSync('brew', ['info', '--json=v2', p], { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }); if (r.error) throw r.error; return r.stdout ?? ''; });
    let art: 'brew' | 'brew-cask' | undefined;
    try { art = brewArt(info(paket)); }
    catch (err) { return Promise.resolve({ ok: false, exit: null, ausgabe: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'Homebrew ist auf diesem Gerät nicht installiert (https://brew.sh)' : (err as Error).message, befehl: 'brew info' }); }
    if (!art) return Promise.resolve({ ok: false, exit: null, ausgabe: `Bei Homebrew gibt es kein Paket „${paket}“`, befehl: 'brew info' });
    // ausdrücklich verlangtes Programm bleibt Programm; sonst entscheidet Homebrew
    if (q === 'brew') q = art;
  }
  // apt liest unbekannte Namen als Suchmuster: nur Pakete, die es genau so gibt
  if (q === 'apt' && installBefehl(q, paket)) {
    const r = spawnSync('apt-cache', ['show', '--no-all-versions', '--', paket.replace(/=.*$/, '')], { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    if (!r.error && (r.status !== 0 || !/^Package: /m.test(r.stdout ?? ''))) return Promise.resolve({ ok: false, exit: null, ausgabe: `Bei apt gibt es kein Paket „${paket}“`, befehl: 'apt-cache show' });
  }
  const b = installBefehl(q, paket, process.platform, o.pipx);
  if (!b) return Promise.resolve({ ok: false, exit: null, ausgabe: `Quelle ${q} gibt es auf ${process.platform} nicht`, befehl: '' });
  const befehl = `${b.cmd} ${b.args.join(' ')}`;
  return new Promise((resolve) => {
    let aus = '';
    const kind = spawn(b.cmd, b.args, { shell: b.cmd.endsWith('.cmd'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive', HOMEBREW_NO_ENV_HINTS: '1' } });
    const timer = setTimeout(() => { try { kind.kill(); } catch { /* weg */ } }, o.timeoutMs ?? INSTALL_TIMEOUT_MS);
    const sammle = (d: Buffer) => { aus = (aus + d.toString('utf8')).slice(-6000); };
    kind.stdout?.on('data', sammle); kind.stderr?.on('data', sammle);
    kind.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, exit: null, ausgabe: err.message, befehl }); });
    kind.on('close', (code) => {
      clearTimeout(timer);
      const passwort = /a password is required|a terminal is required|ein Passwort ist notwendig/i.test(aus);
      resolve({ ok: code === 0, exit: code, ausgabe: passwort ? `Die Installation verlangt ein Administrator-Passwort — bitte auf diesem Gerät selbst ausführen (${befehl}).\n${aus}` : aus, befehl });
    });
  });
}
