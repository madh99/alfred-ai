/**
 * Spec Schwachstellen-Überwachung §3.2 / Owner-Entscheidung 4 (Trivy ja) — Image-Scan zentral auf dem Alfred-Server: Trivy läuft als
 * Container in fester Version (Digest gepinnt), mit eigenem Cache-Volume, nur lesend gegen die Registry. Images aus der eigenen Registry
 * oder lokal gebaute sind von hier nicht abrufbar → „nicht geprüft“ mit Grund (nie still übergangen).
 */
import { schwereAusScore, type Advisory, type Schwere } from './quellen.js';

/** aquasec/trivy 0.76.2 (05.11.2026), Index-Digest */
export const TRIVY_IMAGE = 'aquasec/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb';
const REF = /^[a-z0-9]([a-z0-9._/-]{0,250})(:[\w.-]{1,128})?(@sha256:[0-9a-f]{64})?$/;

/** Argumente für `docker` (ohne Shell) */
export function trivyArgumente(image: string): string[] {
  if (!REF.test(image)) throw new Error(`ungültige Image-Referenz ${image.slice(0, 80)}`);
  return ['run', '--rm', '-v', 'alfred-trivy-cache:/root/.cache/', TRIVY_IMAGE, 'image', '--quiet', '--format', 'json', '--scanners', 'vuln', '--timeout', '15m', '--skip-version-check', image];
}

export interface TrivyTreffer extends Advisory { paket: string; installiert: string; status: string;
  /** Fundort innerhalb des Ziels (Programm bzw. Paketdatei) — nur mit `jeOrt` */
  ort?: string }

const schwereTrivy = (s: unknown): Schwere => {
  const x = String(s ?? '').toUpperCase();
  return x === 'CRITICAL' ? 'kritisch' : x === 'HIGH' ? 'hoch' : x === 'MEDIUM' ? 'mittel' : x === 'LOW' ? 'niedrig' : 'unbekannt';
};

/** Trivy-JSON → Treffer je (Kennung, Paket), mit `jeOrt` je Fundort; Score bevorzugt NVD, sonst GHSA, sonst Hersteller */
const KERNEL_KOPFDATEIEN = /^(linux-libc-dev|linux-headers(-.*)?|kernel-headers)$/;
export function leseTrivy(json: string, ref?: string, jeOrt = false): { treffer: TrivyTreffer[]; os?: string; digest?: string } {
  const j = JSON.parse(json) as { Metadata?: { OS?: { Family?: string; Name?: string }; RepoDigests?: string[] }; Results?: Array<{ Target?: string; Class?: string; Vulnerabilities?: Array<{ VulnerabilityID: string; PkgName: string; PkgPath?: string; InstalledVersion?: string; FixedVersion?: string; Status?: string; Severity?: string; Title?: string; PrimaryURL?: string; CVSS?: Record<string, { V3Score?: number; V3Vector?: string; V40Score?: number; V40Vector?: string }> }> }> };
  const treffer: TrivyTreffer[] = []; const gesehen = new Set<string>();
  for (const r of j.Results ?? []) {
    for (const v of r.Vulnerabilities ?? []) {
      // v2041 — Kernel-Kopfdateien im Image sind nur Text zum Übersetzen; es läuft der Kernel des Hosts, den dessen Paketliste abdeckt
      // (Realfall 26.12.: über 10.000 der Treffer eines Images)
      if (r.Class === 'os-pkgs' && KERNEL_KOPFDATEIEN.test(v.PkgName)) continue;
      const k = `${v.VulnerabilityID}|${v.PkgName}|${v.InstalledVersion ?? ''}${jeOrt ? `|${v.PkgPath || r.Target || ''}` : ''}`;
      if (gesehen.has(k)) continue; gesehen.add(k);
      const c = v.CVSS ?? {};
      const quelle = c.nvd ?? c.ghsa ?? Object.values(c)[0];
      const score = quelle?.V3Score ?? quelle?.V40Score;
      const vektor = quelle?.V3Vector ?? quelle?.V40Vector;
      const s = schwereTrivy(v.Severity);
      treffer.push({ id: v.VulnerabilityID, aliase: [v.VulnerabilityID], titel: (v.Title ?? '').slice(0, 300), ...(typeof score === 'number' ? { cvss: score } : {}), ...(vektor ? { vektor } : {}),
        schwere: s !== 'unbekannt' ? s : schwereAusScore(score), ...(v.FixedVersion ? { behoben: v.FixedVersion } : {}), link: v.PrimaryURL ?? `https://avd.aquasec.com/nvd/${v.VulnerabilityID.toLowerCase()}`,
        quellen: ['trivy'], paket: v.PkgName, installiert: v.InstalledVersion ?? '', status: v.Status ?? '', ...(jeOrt && (v.PkgPath || r.Target) ? { ort: String(v.PkgPath || r.Target).slice(0, 160) } : {}) });
    }
  }
  const os = j.Metadata?.OS ? `${j.Metadata.OS.Family ?? ''} ${j.Metadata.OS.Name ?? ''}`.trim() : undefined;
  // v1966 — Digest des gescannten Images (Zielprüfung A2: Ziel-Image genau benennen)
  // nur ein Digest desselben Repositorys wie die gescannte Referenz — sonst keiner (kein Festlegen auf ein anderes Artefakt)
  const digest = ref ? j.Metadata?.RepoDigests?.map(d => /^(.+)@(sha256:[0-9a-f]{64})$/.exec(d)).find(m => !!m && repoVon(m[1]!) === repoVon(ref))?.[2] : undefined;
  return { treffer, ...(os ? { os } : {}), ...(digest ? { digest } : {}) };
}

/** Werkzeug-Versionen im Image, die nichts über die Anwendung sagen (Basis-Images setzen sie für Laufzeit und Hilfsprogramme) */
/** v1997 — Basis-Betriebssysteme, deren OCI-Labels in abgeleitete Images vererbt werden */
const BASIS_OS = /^(ubuntu|debian|alpine|centos|rockylinux|almalinux|fedora|oraclelinux|redhat|ubi\d*|busybox|amazonlinux)$/;
const WERKZEUG_VERSION = /^(GOSU|TINI|NODE|NPM|YARN|PYTHON|PIP|PYTHON_PIP|PYTHON_SETUPTOOLS|PYTHON_GET_PIP|JAVA|JDK|JRE|GOLANG|GO|RUBY|RUBYGEMS|BUNDLER|PHP|COMPOSER|DOTNET|ASPNET|ASPNETCORE|S6_OVERLAY|S6|ALPINE|DEBIAN|UBUNTU|JSYAML|SU_EXEC|DUMB_INIT|NGINX_NJS|PKG_RELEASE|DYNPKG_RELEASE)$/;

/**
 * v1994 — Anwendungsversion eines Images aus seinen Metadaten, ohne Modell (Realfall 02.12. mongodb: „mongo:latest“, keine Compose-Datei —
 * die Planungsrunde konnte nicht belegen, ob das Ziel ein Hauptversionssprung ist, obwohl das Image MONGO_VERSION trägt).
 * Reihenfolge: OCI-Label org.opencontainers.image.version (nur echte Versionsnummern), dann ENV <NAME>_VERSION, deren Name zum
 * Repository passt (mongo → MONGO_VERSION, postgres → PG_VERSION), sonst genau eine übrige *_VERSION ohne Werkzeuge. Sonst nichts.
 */
export function imageVersion(json: string | Record<string, unknown>, ref?: string): { version: string; quelle: string } | undefined {
  let j: { Metadata?: { ImageConfig?: { config?: { Labels?: Record<string, string> | null; Env?: string[] | null } } } };
  try { j = typeof json === 'string' ? JSON.parse(json) : json; } catch { return undefined; }
  const cfg = j.Metadata?.ImageConfig?.config ?? {};
  const istVersion = (v: unknown): v is string => typeof v === 'string' && /^v?\d+(\.\d+)+([-+.][\w.+-]*)?$/.test(v.trim()) && v.length <= 64;
  const env = (cfg.Env ?? []).map(e => /^([A-Z][A-Z0-9_]*)_VERSION=(.+)$/.exec(e)).filter((m): m is RegExpExecArray => !!m && istVersion(m[2]))
    .map(m => ({ name: m[1]!, wert: m[2]!.trim() })).filter(e => !WERKZEUG_VERSION.test(e.name));
  const repo = ref ? repoVon(ref).split('/').pop()!.toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
  const passt = (n: string) => { const x = n.replace(/_/g, ''); return !!repo && x.length >= 2 && (repo.startsWith(x) || x.startsWith(repo) || (repo === 'POSTGRES' && x === 'PG')); };
  // v1997 — Realfall 03.12. mongo:latest: das OCI-Label stammt vom Basis-Image (ref.name ubuntu, version 22.04 → 26.04) und verdrängte
  // MONGO_VERSION. Die zum Repository passende ENV gewinnt; ein Label des Basis-Betriebssystems zählt nicht als Anwendungsversion.
  const eigene = env.find(e => passt(e.name));
  if (eigene) return { version: eigene.wert, quelle: `ENV ${eigene.name}_VERSION` };
  const label = cfg.Labels?.['org.opencontainers.image.version'];
  const basis = (cfg.Labels?.['org.opencontainers.image.ref.name'] ?? '').toLowerCase();
  const vomBasisOs = BASIS_OS.test(basis) && !BASIS_OS.test(repo.toLowerCase());
  if (istVersion(label) && !vomBasisOs) return { version: label.trim(), quelle: 'Label org.opencontainers.image.version' };
  const treffer = env.length === 1 ? env[0] : undefined;
  return treffer ? { version: treffer.wert, quelle: `ENV ${treffer.name}_VERSION` } : undefined;
}

/** Repository einer Image-Referenz ohne Tag, Digest und Docker-Hub-Präfixe (docker.io/, library/) */
export function repoVon(ref: string): string {
  const ohne = ref.replace(/@sha256:[0-9a-f]{64}$/, '');
  const teile = ohne.split('/'); const letzter = teile.pop()!.split(':')[0]!;
  return [...teile, letzter].join('/').replace(/^(docker\.io\/|index\.docker\.io\/|registry-1\.docker\.io\/)/, '').replace(/^library\//, '');
}
