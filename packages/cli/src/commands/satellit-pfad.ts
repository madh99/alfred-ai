import os from 'node:os';
import path from 'node:path';

/**
 * v1303 — Tilde im Pfad (Owner-Freigabe 08.10.): das Modell übergibt gern `~/Downloads`; die Freigaben stehen absolut.
 * `~` und `~/…` bzw. `~\…` werden auf das Home-Verzeichnis des angemeldeten Benutzers abgebildet, sonst bleibt der Pfad.
 */
export function heim(p: string, home: string = os.homedir()): string {
  if (p === '~') return home;
  if (/^~[\\/]/.test(p)) return path.join(home, p.slice(2));
  return p;
}

/** Pfad-Parameter einer Aktion an Ort und Stelle auflösen (path, pfad, datei, cwd). */
export function heimInParams(params: Record<string, unknown>, home: string = os.homedir()): void {
  for (const key of ['path', 'pfad', 'datei', 'cwd']) {
    const v = params[key];
    if (typeof v === 'string' && v.startsWith('~')) params[key] = heim(v, home);
  }
}

/**
 * v2034 — Realfall eRolla 25.12.: Der Satellit läuft am Mac als LaunchAgent mit PATH=/usr/bin:/bin:/usr/sbin:/sbin. Homebrew lag seit
 * Wochen unter /opt/homebrew/bin, alle sieben Installationen scheiterten trotzdem mit „spawn brew ENOENT“. Übliche Werkzeugordner
 * kommen deshalb beim Start hinten an den Suchpfad (nie davor: ein beschreibbarer Ordner darf Systemwerkzeuge nicht verdecken).
 */
export function werkzeugOrdner(home: string = os.homedir(), plattform: NodeJS.Platform = process.platform): string[] {
  if (plattform === 'win32') return [];
  const posix = path.posix;
  return [
    ...(plattform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : ['/home/linuxbrew/.linuxbrew/bin', '/snap/bin']),
    '/usr/local/bin', posix.join(home, '.local', 'bin'), posix.join(home, 'bin'),
  ];
}

/** Suchpfad mit den vorhandenen Werkzeugordnern (ohne Doppel, vorhandene Reihenfolge bleibt). */
export function ergaenzterPfad(pfad: string | undefined, o: { home?: string; plattform?: NodeJS.Platform; existiert: (p: string) => boolean }): string {
  const plattform = o.plattform ?? process.platform;
  const trenner = plattform === 'win32' ? ';' : ':';
  const teile = (pfad ?? '').split(trenner).filter(Boolean);
  for (const d of werkzeugOrdner(o.home, plattform)) if (!teile.includes(d) && o.existiert(d)) teile.push(d);
  return teile.join(trenner);
}
