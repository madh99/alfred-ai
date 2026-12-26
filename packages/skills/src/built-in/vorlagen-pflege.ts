/**
 * v2046 (Owner 26.12.2026: „sollten doch auch die vm vorlagen also alle für windows und linux regelmässig upgedated werden bzw bei
 * kirtischen lücken“; Spec Infrastruktur-Vorhaben E4-V) — Pflege der VM-Vorlagen, reine Logik ohne Netz.
 *
 * Bestand aus Beschreibung und Konfiguration der Vorlagen, Familien (was ersetzt was), Marken nach bestandener Probe-VM und die Auswahl,
 * welche alten Vorlagen entfallen. Alfred fasst nur Vorlagen an, die er selbst gebaut hat (feste Texte „Vorlage von Alfred (I5)“ bzw.
 * „Windows-Vorlage von Alfred (I8a)“ am Anfang der Beschreibung).
 */
import { distroAusImage, type Distro } from './proxmox-fabrik.js';
import { MEDIEN_MARKE, medienAusBeschreibung, varianteAusBeschreibung, type WinVariante } from './windows-fabrik.js';

export interface VmVorlage {
  vmid: number; name: string; node: string; art: 'linux' | 'windows' | 'fremd';
  /** Was einander ersetzt: Linux die Distribution, Windows Ausprägung und Sprache; fehlt bei fremden Vorlagen */
  familie?: string;
  distro?: Distro; variante?: WinVariante; sprache?: string;
  /** Linux: Stand des Herausgebers (aus dem Image-Namen), Windows: Build mit Update-Stand */
  stand?: string;
  /** Import-Volume bzw. ISO, aus dem gebaut wurde */
  image?: string; iso?: string; virtioIso?: string;
  /** Tag des Baus (JJJJ-MM-TT) */
  gebaut?: string;
  storage?: string; memory?: number; cores?: number; diskGb?: number; bridge?: string; vlan?: number;
  /** Tag der bestandenen Probe-VM */
  probe?: string;
  /** VMIDs, die diese Vorlage ersetzt (auch über mehrere Bauten) */
  ersetzt: number[];
  geschuetzt?: boolean;
}

export const PROBE_MARKE = 'PROBE ';
export const ERSETZT_MARKE = 'ERSETZT ';
/** Beschreibung der Probe-VM — nur eine VM mit genau diesem Anfang räumt Alfred als Rest einer früheren Probe weg */
export const PROBE_VM_TEXT = 'Probe-VM von Alfred (Vorlagenpflege)';
export const probeVmName = (vorlage: number) => `alfred-probe-${vorlage}`;
/** Eigener Nummernkreis: „nächste freie VMID“ könnte auf einem gemeinsamen Speicher Platten einer VM außerhalb des Clusters tragen */
export const PROBE_VMID = { von: 9950, bis: 9989 } as const;

const zahl = (v: unknown): number | undefined => { const n = Number(v); return v !== undefined && Number.isFinite(n) ? n : undefined; };

/** Vorlage aus Name, Knoten und Konfiguration lesen; unbekannte Herkunft → „fremd“ */
export function vorlageAus(vm: { vmid: number; name?: string; node: string }, cfg: Record<string, unknown>): VmVorlage {
  const text = String(cfg.description ?? '');
  const zeilen = text.split(/\r?\n/);
  const kopf = zeilen[0] ?? '';
  const scsi0 = String(cfg.scsi0 ?? '');
  const groesse = /(?:^|,)size=(\d+)([GT])(?:,|$)/.exec(scsi0);
  const net0 = String(cfg.net0 ?? '');
  const memory = zahl(cfg.memory), cores = zahl(cfg.cores), vlan = zahl(/(?:^|,)tag=(\d+)/.exec(net0)?.[1]);
  const gemeinsam = {
    vmid: vm.vmid, name: vm.name ?? String(cfg.name ?? vm.vmid), node: vm.node,
    ...(/^([\w-]+):/.exec(scsi0) ? { storage: /^([\w-]+):/.exec(scsi0)![1]! } : {}),
    ...(memory ? { memory } : {}), ...(cores ? { cores } : {}),
    ...(groesse ? { diskGb: Number(groesse[1]) * (groesse[2] === 'T' ? 1024 : 1) } : {}),
    ...(/(?:^|,)bridge=([\w.-]+)/.exec(net0) ? { bridge: /(?:^|,)bridge=([\w.-]+)/.exec(net0)![1]! } : {}), ...(vlan ? { vlan } : {}),
    ...(cfg.protection ? { geschuetzt: true } : {}),
  };
  const probe = /^PROBE (\d{4}-\d{2}-\d{2}) bestanden/.exec(zeilen.find(z => z.startsWith(PROBE_MARKE)) ?? '')?.[1];
  const ersetzt = [...new Set((zeilen.find(z => z.startsWith(ERSETZT_MARKE)) ?? '').slice(ERSETZT_MARKE.length).split(/[\s,]+/).filter(x => /^\d+$/.test(x)).map(Number))];
  const linux = /^Vorlage von Alfred \(I5\) aus (\S+), angelegt (\d{4}-\d{2}-\d{2})/.exec(kopf);
  if (linux) {
    const image = linux[1]!; const distro = distroAusImage(image);
    if (distro) {
      const stand = image.split('/').pop()!.slice(distro.length + 1).replace(/\.qcow2$/, '');
      return { ...gemeinsam, art: 'linux', familie: distro, distro, stand, image, gebaut: linux[2]!, ...(probe ? { probe } : {}), ersetzt };
    }
  }
  const variante = /^Windows-Vorlage von Alfred \(I8a\): /.test(kopf) ? varianteAusBeschreibung(kopf) : undefined;
  if (variante) {
    const iso = /, ISO (\S+), VirtIO (\S+) /.exec(kopf);
    const sprache = /-([a-z]{2}-[a-z]{2})\.iso$/.exec(iso?.[1] ?? '')?.[1];
    // Bau mit Updates: die Medienprüfung nennt den Stand nach den Updates; ältere Bauten nur den Build des ISO
    let mitUpdates: string | undefined;
    try { mitUpdates = /^\d{5}\.\d+$/.exec(String((JSON.parse(medienAusBeschreibung(text) ?? '{}') as { build?: unknown }).build ?? ''))?.[0]; } catch { /* unlesbar → Build des ISO */ }
    const stand = mitUpdates ?? /(\d{5}\.\d+)/.exec(iso?.[1] ?? '')?.[1] ?? /Build [\d.]*?(\d{5}\.\d+)/.exec(kopf)?.[1];
    const gebaut = /, gebaut (\d{4}-\d{2}-\d{2})/.exec(kopf)?.[1];
    return {
      ...gemeinsam, art: 'windows', variante, ...(sprache ? { sprache, familie: `${variante} ${sprache}` } : {}), ...(stand ? { stand } : {}),
      ...(iso ? { iso: iso[1]!, virtioIso: iso[2]! } : {}), ...(gebaut ? { gebaut } : {}), ...(probe ? { probe } : {}), ersetzt,
    };
  }
  return { ...gemeinsam, art: 'fremd', ersetzt: [] };
}

/** Marken nach bestandener Probe; vor der Zeile der Medienprüfung, weil diese die letzte bleiben muss (Ruling R35) */
export function mitProbeMarken(beschreibung: string, datum: string, wie: string, ersetzt: number[]): string {
  const zeilen = beschreibung.split(/\r?\n/).filter(z => z.trim() !== '' && !z.startsWith(PROBE_MARKE) && !z.startsWith(ERSETZT_MARKE));
  const marken = [`${PROBE_MARKE}${datum} bestanden: ${wie.replace(/\s+/g, ' ')}`, ...(ersetzt.length ? [`${ERSETZT_MARKE}${[...new Set(ersetzt)].join(', ')}`] : [])];
  const i = zeilen.findIndex(z => z.startsWith(MEDIEN_MARKE));
  if (i < 0) return [...zeilen, ...marken].join('\n');
  return [...zeilen.slice(0, i), ...marken, ...zeilen.slice(i)].join('\n');
}

/** Erprobte Nachfolgerin einer Vorlage (neueste zuerst); undefined = die angefragte selbst verwenden */
export function nachfolgerin(vorlagen: VmVorlage[], vmid: number): VmVorlage | undefined {
  return vorlagen.filter(v => v.vmid !== vmid && v.probe && v.ersetzt.includes(vmid)).sort(neuesteZuerst)[0];
}

/** Neueste zuerst: Tag des Baus, bei gleichem Tag die höhere VMID nur, wenn keine die andere ersetzt */
export function neuesteZuerst(a: VmVorlage, b: VmVorlage): number {
  if (a.ersetzt.includes(b.vmid)) return -1;
  if (b.ersetzt.includes(a.vmid)) return 1;
  return (b.gebaut ?? '').localeCompare(a.gebaut ?? '') || b.vmid - a.vmid;
}

/**
 * Welche Vorlagen nach einer erprobten neuen entfallen: von denen, die sie ersetzt, bleibt die jüngste als Rückfall stehen. Gelöscht wird
 * nur Eigenes derselben Familie, nichts Geschütztes und nichts, dessen Platte ein verknüpfter Klon noch braucht.
 */
export function ueberzaehlige(vorlagen: VmVorlage[], neu: VmVorlage, verknuepft: ReadonlySet<number>): { weg: VmVorlage[]; behalten: Array<{ v: VmVorlage; grund: string }> } {
  const alte = vorlagen.filter(v => v.vmid !== neu.vmid && v.familie && v.familie === neu.familie && neu.ersetzt.includes(v.vmid)).sort(neuesteZuerst);
  const weg: VmVorlage[] = []; const behalten: Array<{ v: VmVorlage; grund: string }> = [];
  alte.forEach((v, i) => {
    if (i === 0) behalten.push({ v, grund: 'letzte Vorgängerin, bleibt als Rückfall' });
    else if (v.geschuetzt) behalten.push({ v, grund: 'geschützt (protection)' });
    else if (verknuepft.has(v.vmid)) behalten.push({ v, grund: 'verknüpfter Klon hängt an ihrer Platte' });
    else weg.push(v);
  });
  return { weg, behalten };
}

/** VMIDs von Vorlagen, auf deren Platte (base-<vmid>-disk-…) eine andere VM aufsetzt */
export function verknuepfteVorlagen(konfigs: Array<{ vmid: number; cfg: Record<string, unknown> }>): Set<number> {
  const aus = new Set<number>();
  for (const { vmid, cfg } of konfigs) for (const w of Object.values(cfg)) for (const m of String(w).matchAll(/\bbase-(\d+)-disk/g)) if (Number(m[1]) !== vmid) aus.add(Number(m[1]));
  return aus;
}

/** Nächste freie VMID einer neuen Vorlage: eigener Nummernkreis, nie eine schon einmal ersetzte (Verweise zeigten sonst auf eine fremde VM) */
export function freieVorlagenVmid(art: 'linux' | 'windows', belegt: Iterable<number>, vorlagen: VmVorlage[]): number {
  const zu = new Set<number>([...belegt, ...vorlagen.flatMap(v => v.ersetzt)]);
  let n = art === 'linux' ? 9020 : 9110;
  while (zu.has(n)) n++;
  return n;
}

/** Benutzerdaten der Linux-Probe: Cloud-Init läuft bis zum Ende durch und schaltet dann aus — „aus“ beweist Start und Einrichtung */
export const PROBE_CLOUD_INIT = ['#cloud-config', 'power_state:', '  mode: poweroff', '  delay: now', '  condition: true', ''].join('\n');

/** Windows-Probe: Einrichtung abgeschlossen und Build (über den Gast-Agenten, nur lesend) */
export const PROBE_WIN_BEFEHL = '$s = Get-ItemProperty HKLM:\\SYSTEM\\Setup; $v = Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"; "PROBE setup=$([int]$s.SystemSetupInProgress) oobe=$([int]$s.OOBEInProgress) build=$($v.CurrentBuild).$($v.UBR) sshd=$((Get-Service sshd -ErrorAction SilentlyContinue).Status)"';
export function probeWinErgebnis(aus: string): { fertig: boolean; build?: string; text: string } {
  const m = /PROBE setup=(\d+) oobe=(\d+) build=(\d{5}\.\d+) sshd=(\w*)/.exec(aus);
  if (!m) return { fertig: false, text: 'keine Antwort des Gastes' };
  const text = `Windows-Build ${m[3]}, Einrichtung ${m[1] === '0' && m[2] === '0' ? 'abgeschlossen' : 'läuft'}, SSH-Dienst ${m[4] || 'fehlt'}`;
  return { fertig: m[1] === '0' && m[2] === '0' && m[4] === 'Running', build: m[3]!, text };
}
