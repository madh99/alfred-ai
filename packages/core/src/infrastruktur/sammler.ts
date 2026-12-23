/**
 * Spec Infrastruktur-Vorhaben, I1 (Owner 22.10.2026 „I1 wie vorgeschlagen umsetzen“) — Bestandsaufnahme, nur lesend.
 *
 * Feste Sammler je Plattform statt freier Befehle: dieselben Lesebefehle für jeden Linux-Host (alle auf der Leseliste des
 * Fernzugriffs oder im Lese-Käfig), Parser ohne Modell. Ergebnis ist ein strukturierter Host-Bestand für CMDB und Bericht.
 */

export interface ContainerBestand {
  name: string; image: string; zustand: string; status: string; gesundheit?: 'healthy' | 'unhealthy' | 'starting';
  ports: string; netze: string[]; mounts: string[]; composeProjekt?: string; composeDienst?: string;
  /** I2 — Momentaufnahme aus docker stats (nur laufende Container) */
  cpuProzent?: number; ramBytes?: number;
}
export interface HostBestand {
  zugang: string; host: string;
  os?: { name: string; id?: string; version?: string };
  kernel?: string; cpus?: number;
  ram?: { gesamt: number; belegt: number; verfuegbar?: number };
  dateisysteme: Array<{ mount: string; groesse: string; belegt: string; prozent: number; typ?: string }>;
  dienste: string[];
  ports: Array<{ adresse: string; port: number; prozess?: string }>;
  updates?: { anzahl: number; sicherheit: number };
  container: ContainerBestand[];
  compose: Array<{ name: string; status: string; dateien: string }>;
  /** v1989 — installierte Compose-Version und ihre langen Optionen je Unterbefehl (aus „docker compose <befehl> --help“) */
  composeVersion?: string;
  composeOptionen?: Record<string, string[]>;
  volumes: Array<{ name: string; groesse: string }>;
  fehler: string[];
  /** I2 — Zeitpunkt der Erfassung (ISO) */
  erfasst?: string;
}

/** v1989 — Unterbefehle, deren Optionen die Plan-Prüfung kennt (dieselben wie auf der Leseliste des Fernzugriffs) */
export const COMPOSE_UNTERBEFEHLE = ['up', 'create', 'run', 'pull', 'config', 'down', 'rm', 'stop', 'start', 'restart', 'build', 'exec'] as const;

/**
 * v1989 — Hilfe-Ausgaben „docker compose <befehl> --help“ (hintereinander) → lange Optionen je Unterbefehl. Abschnitte beginnen mit
 * „Usage:  docker compose <befehl>“; Optionen stehen als „  -d, --detach …“ bzw. „      --pull string …“. Ohne erkannten Abschnitt: leer.
 */
export function leseComposeHilfe(t: string): Record<string, string[]> {
  const aus: Record<string, string[]> = {};
  let akt: string | undefined;
  for (const z of t.split(/\r?\n/)) {
    const u = /^Usage:\s+docker compose (?:\[OPTIONS\]\s+)?([a-z]+)\b/.exec(z.trim());
    if (u) { akt = u[1]!; aus[akt] ??= []; continue; }
    const o = /^\s+(?:-[A-Za-z],\s+)?--([a-z0-9][a-z0-9-]*)\b/.exec(z);
    if (akt && o && !aus[akt]!.includes(o[1]!)) aus[akt]!.push(o[1]!);
  }
  for (const k of Object.keys(aus)) if (!aus[k]!.length) delete aus[k];
  return aus;
}

/** v1989 — Ausgabe eines fremden Hosts: nur eine vollständig passende, kurze Versionsangabe (fließt in Fehlertexte für das Modell) */
export function leseComposeVersion(t: string): string | undefined {
  const v = t.trim();
  return v.length <= 48 && /^v?\d{1,3}\.\d{1,3}(\.\d{1,4})?([-+][\w.~+-]{1,40})?$/.test(v) ? v.replace(/^v/, '') : undefined;
}

/** Die festen Lesebefehle (Schlüssel → Befehl). Docker nur, wenn vorhanden; Updates je Paketverwaltung. */
export const LINUX_BEFEHLE = {
  os: 'cat /etc/os-release',
  kernel: 'uname -r',
  cpus: 'nproc',
  ram: 'free -b',
  df: 'df -hT',
  dienste: 'systemctl list-units --type=service --state=running --no-pager',
  ports: 'ss -tlnp',
  updatesApt: 'apt list --upgradable',
  docker: "docker ps -a --no-trunc --format '{{.Names}}\\t{{.Image}}\\t{{.State}}\\t{{.Status}}\\t{{.Ports}}\\t{{.Networks}}\\t{{.Mounts}}'",
  compose: 'docker compose ls -a',
  // v1989 — welche Optionen die installierte Compose-Version kennt (Plan-Prüfung; Realfall 30.11.: v2.5.0 kannte up --pull nicht)
  composeVersion: 'docker compose version --short',
  composeHilfe: COMPOSE_UNTERBEFEHLE.map(u => `docker compose ${u} --help`).join('; '),
  volumes: 'docker system df -v',
  // I2 — Verbrauch je Container für die Größenplanung der Ziel-VMs
  stats: 'docker stats --no-stream --format "{{.Name}},{{.CPUPerc}},{{.MemUsage}}"',
} as const;

/** Compose-Zuordnung je Container (nur diese beiden Labels, keine Umgebung). */
export function composeBefehl(namen: string[]): string {
  return `docker inspect --format '{{.Name}},{{index .Config.Labels "com.docker.compose.project"}},{{index .Config.Labels "com.docker.compose.service"}}' ${namen.join(' ')}`;
}

export function leseOs(t: string): HostBestand['os'] | undefined {
  const w: Record<string, string> = {};
  for (const z of t.split(/\r?\n/)) { const m = /^([A-Z_]+)=("?)(.*)\2$/.exec(z.trim()); if (m) w[m[1]!] = m[3]!; }
  if (!w.PRETTY_NAME && !w.NAME) return undefined;
  return { name: w.PRETTY_NAME ?? w.NAME!, id: w.ID, version: w.VERSION_ID };
}

export function leseRam(t: string): HostBestand['ram'] | undefined {
  const z = t.split(/\r?\n/).find(l => /^Mem:/i.test(l.trim()));
  if (!z) return undefined;
  const n = z.trim().split(/\s+/);
  // v2011 — Spalte „available“ (procps ≥ 3.3.10): rechnet den freigebbaren Cache heraus
  const verfuegbar = n[6] !== undefined ? Number(n[6]) : NaN;
  return { gesamt: Number(n[1]) || 0, belegt: Number(n[2]) || 0, ...(Number.isFinite(verfuegbar) ? { verfuegbar } : {}) };
}

export function leseDf(t: string): HostBestand['dateisysteme'] {
  const aus: HostBestand['dateisysteme'] = [];
  for (const z of t.split(/\r?\n/).slice(1)) {
    const n = z.trim().split(/\s+/);
    if (n.length < 7) continue;
    const [, typ, groesse, belegt, , pro, mount] = n;
    if (/^(tmpfs|devtmpfs|overlay|squashfs|efivarfs|fuse\.lxcfs|nsfs)$/.test(typ!) || mount!.startsWith('/run') || mount!.startsWith('/dev')) continue;
    aus.push({ mount: mount!, groesse: groesse!, belegt: belegt!, prozent: Number(pro!.replace('%', '')) || 0, typ });
  }
  return aus;
}

export function leseDienste(t: string): string[] {
  return t.split(/\r?\n/).map(z => /^\s*●?\s*([\w@.-]+)\.service\s+loaded\s+active\s+running/.exec(z)?.[1]).filter((x): x is string => !!x);
}

export function lesePorts(t: string): HostBestand['ports'] {
  const aus: HostBestand['ports'] = [];
  for (const z of t.split(/\r?\n/).slice(1)) {
    const n = z.trim().split(/\s+/);
    if (n[0] !== 'LISTEN' || !n[3]) continue;
    const m = /^(.*):(\d+)$/.exec(n[3]);
    if (!m) continue;
    const prozess = /users:\(\("([^"]+)"/.exec(z)?.[1];
    const port = Number(m[2]);
    if (!aus.some(p => p.port === port && p.adresse === m[1])) aus.push({ adresse: m[1]!, port, ...(prozess ? { prozess } : {}) });
  }
  return aus.sort((a, b) => a.port - b.port);
}

export function leseAptUpdates(t: string): HostBestand['updates'] {
  const zeilen = t.split(/\r?\n/).filter(z => /\/\S+\s+\S+\s+\S+\s+\[upgradable from/.test(z));
  return { anzahl: zeilen.length, sicherheit: zeilen.filter(z => /-security\b/.test(z)).length };
}

export function leseDocker(t: string): ContainerBestand[] {
  const aus: ContainerBestand[] = [];
  for (const z of t.split(/\r?\n/)) {
    const n = z.split('\t');
    if (n.length < 7 || !n[0]) continue;
    const status = n[3] ?? '';
    const gesundheit = /\(healthy\)/.test(status) ? 'healthy' : /\(unhealthy\)/.test(status) ? 'unhealthy' : /health: starting/.test(status) ? 'starting' : undefined;
    aus.push({
      name: n[0], image: n[1] ?? '', zustand: n[2] ?? '', status, ...(gesundheit ? { gesundheit } : {}),
      ports: n[4] ?? '', netze: (n[5] ?? '').split(',').map(s => s.trim()).filter(Boolean), mounts: (n[6] ?? '').split(',').map(s => s.trim()).filter(Boolean),
    });
  }
  return aus;
}

export function leseComposeZuordnung(t: string): Map<string, { projekt?: string; dienst?: string }> {
  const m = new Map<string, { projekt?: string; dienst?: string }>();
  for (const z of t.split(/\r?\n/)) {
    const [name, projekt, dienst] = z.split(',');
    if (!name) continue;
    m.set(name.replace(/^\//, '').trim(), { ...(projekt?.trim() && projekt.trim() !== '<no value>' ? { projekt: projekt.trim() } : {}), ...(dienst?.trim() && dienst.trim() !== '<no value>' ? { dienst: dienst.trim() } : {}) });
  }
  return m;
}

export function leseComposeLs(t: string): HostBestand['compose'] {
  const aus: HostBestand['compose'] = [];
  for (const z of t.split(/\r?\n/).slice(1)) {
    const n = z.trim().split(/\s+/);
    if (n.length < 3) continue;
    const dateien = n[n.length - 1]!; // Pfade ohne Leerzeichen, mehrere mit Komma
    aus.push({ name: n[0]!, status: n.slice(1, -1).join(' '), dateien });
  }
  return aus;
}

export function leseVolumes(t: string): HostBestand['volumes'] {
  const aus: HostBestand['volumes'] = [];
  const i = t.search(/Local Volumes space usage:/i);
  if (i < 0) return aus;
  const zeilen = t.slice(i).split(/\r?\n/).slice(1);
  let inTabelle = false;
  for (const z of zeilen) {
    if (!z.trim()) { if (inTabelle) break; continue; } // Leerzeile vor der Tabelle überspringen, nach ihr Ende
    if (/^VOLUME NAME/i.test(z.trim())) { inTabelle = true; continue; }
    const n = z.trim().split(/\s+/);
    if (inTabelle && n.length >= 3) aus.push({ name: n[0]!, groesse: n[n.length - 1]! });
  }
  return aus;
}

const EINHEIT: Record<string, number> = { b: 1, kb: 1e3, kib: 1024, mb: 1e6, mib: 1024 ** 2, gb: 1e9, gib: 1024 ** 3, tb: 1e12, tib: 1024 ** 4 };

/** „1.2GiB“, „350MB“, „0B“ → Bytes (undefined, wenn nicht lesbar). */
export function groesseBytes(t: string): number | undefined {
  const m = /^\s*([\d.]+)\s*([kmgt]i?b|b)\s*$/i.exec(t);
  if (!m) return undefined;
  return Math.round(Number(m[1]) * (EINHEIT[m[2]!.toLowerCase()] ?? NaN)) || 0;
}

export function leseStats(t: string): Map<string, { cpuProzent: number; ramBytes: number }> {
  const m = new Map<string, { cpuProzent: number; ramBytes: number }>();
  for (const z of t.split(/\r?\n/)) {
    const [name, cpu, mem] = z.split(',');
    if (!name?.trim() || !cpu || !mem) continue;
    const ram = groesseBytes(mem.split('/')[0] ?? '');
    m.set(name.trim(), { cpuProzent: Number.parseFloat(cpu) || 0, ramBytes: ram ?? 0 });
  }
  return m;
}

/** Sammelt den Bestand eines Linux-Hosts mit den festen Lesebefehlen. `lesen` liefert stdout (geschwärzt) oder wirft. */
export async function sammleLinux(zugang: string, host: string, lesen: (befehl: string) => Promise<string>): Promise<HostBestand> {
  const b: HostBestand = { zugang, host, dateisysteme: [], dienste: [], ports: [], container: [], compose: [], volumes: [], fehler: [], erfasst: new Date().toISOString() };
  const versuch = async <T>(schluessel: string, befehl: string, f: (t: string) => T): Promise<T | undefined> => {
    try { return f(await lesen(befehl)); } catch (err) { b.fehler.push(`${schluessel}: ${(err as Error).message.slice(0, 160)}`); return undefined; }
  };
  b.os = await versuch('os', LINUX_BEFEHLE.os, leseOs);
  b.kernel = (await versuch('kernel', LINUX_BEFEHLE.kernel, t => t.trim())) || undefined;
  b.cpus = await versuch('cpus', LINUX_BEFEHLE.cpus, t => Number(t.trim()) || undefined);
  b.ram = await versuch('ram', LINUX_BEFEHLE.ram, leseRam);
  b.dateisysteme = (await versuch('df', LINUX_BEFEHLE.df, leseDf)) ?? [];
  b.dienste = (await versuch('dienste', LINUX_BEFEHLE.dienste, leseDienste)) ?? [];
  b.ports = (await versuch('ports', LINUX_BEFEHLE.ports, lesePorts)) ?? [];
  if (/debian|ubuntu/i.test(`${b.os?.id ?? ''} ${b.os?.name ?? ''}`)) b.updates = await versuch('updates', LINUX_BEFEHLE.updatesApt, leseAptUpdates);
  const hatDocker = b.dienste.some(d => /^(docker|containerd)$/.test(d));
  if (hatDocker) {
    b.container = (await versuch('docker', LINUX_BEFEHLE.docker, leseDocker)) ?? [];
    if (b.container.length) {
      const zuordnung = await versuch('compose-zuordnung', composeBefehl(b.container.map(c => c.name)), leseComposeZuordnung);
      for (const c of b.container) { const z = zuordnung?.get(c.name); if (z?.projekt) c.composeProjekt = z.projekt; if (z?.dienst) c.composeDienst = z.dienst; }
    }
    b.compose = (await versuch('compose', LINUX_BEFEHLE.compose, leseComposeLs)) ?? [];
    // v1989 — Compose-Version und Optionen (fehlt Compose, bleibt beides leer; kein Fehler im Bestand)
    // Ausgabe eines fremden Hosts: nur eine vollständig passende, kurze Versionsangabe übernehmen (landet in Fehlertexten für das Modell)
    try { const v = leseComposeVersion(await lesen(LINUX_BEFEHLE.composeVersion)); if (v) b.composeVersion = v; } catch { /* kein Compose */ }
    if (b.composeVersion) { const o = await versuch('compose-hilfe', LINUX_BEFEHLE.composeHilfe, leseComposeHilfe); if (o && Object.keys(o).length) b.composeOptionen = o; }
    b.volumes = (await versuch('volumes', LINUX_BEFEHLE.volumes, leseVolumes)) ?? [];
    if (b.container.some(c => c.zustand === 'running')) {
      const stats = await versuch('stats', LINUX_BEFEHLE.stats, leseStats);
      for (const c of b.container) { const st = stats?.get(c.name); if (st) { c.cpuProzent = st.cpuProzent; c.ramBytes = st.ramBytes; } }
    }
  }
  return b;
}
