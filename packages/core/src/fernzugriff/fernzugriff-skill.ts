import { Skill } from '@alfred/skills';
import type { SkillMetadata, SkillContext, SkillResult } from '@alfred/types';
import type { Fernzugang } from '@alfred/storage';
import { Freigaben } from '../geraete/freigaben.js';
import { befehlsklasse, windowsBefehlsklasse, windowsKaefigBefehl, kuerzeMitte, fernBefehl, leseKeyscan, knownHostsZeilen, gueltigerHost, gueltigerBenutzer, einrichtungsBefehle, normalisiereBefehl, ausfuehrbarerBefehl } from './regeln.js';
import type { SshErgebnis, SshZiel } from './ssh.js';
import { betroffeneVmids } from './wiederherstellbarkeit.js';
import { leseSbomAusgabe, sbomAblegeBefehl, sbomAufraeumBefehl, sbomSkript, type SbomAuftrag, type SbomErgebnis } from '../infrastruktur/schwachstellen/sbom.js';
import { exitGrund, geheimnisGrund, nurMetadaten, kaefigBefehl, KAEFIG_SELBSTTEST, KAEFIG_STUFEN, werteSelbsttest, kaefigGrenze, schwaerze, type KaefigModus } from './kaefig.js';
import { randomBytes } from 'node:crypto';
import { ausKodiertemBefehl, skriptDatei, EINGABE_DATEI_AB } from './windows-skriptdatei.js';
import { linuxBausteinSkript } from './linux-bausteine.js';
import { Codesignierer, SIGNATUR_STATUS, SIGNATUR_ABBRUCH } from '../infrastruktur/windows-codesignatur.js';
import { ABWAEGUNG } from './weg-wahl.js';
import { zielReferenz, holReferenz, lokaleReferenz, hochladenBefehl, holenBefehl, ausgabeWert, type RegistryZugang } from './registry.js';
import { kopiere, kopiereDatenbank, datenbankInventar, sqliteInventar, volumePfad, pruefePfad, gueltigerName, type Wege, type StromErgebnis } from './uebertragung.js';

/**
 * v1539 (Owner 21.10. „ssh über cmdb plus skill fernzugriff, benutzer alfred mit sudo-rechten, er soll auch etwas machen können“).
 * Realfall 21.10.: „Hast du keinen SSH-Zugang auf den Host?“ — Alfred konnte `zpool status` auf pve nicht ausführen.
 *
 * Zugänge liegen in `fernzugaenge` (verknüpft mit dem CMDB-Eintrag); der private Schlüssel bleibt eine Datei auf dem Server.
 * Lesende Befehle (feste Liste) laufen ohne Rückfrage, alles andere nur nach dem Ja des Owners (Einmal-Freigabe, gebunden an
 * Zugang + Befehl), Zerstörerisches nie. Der Host-Schlüssel wird beim Anlegen gelesen und erst nach Bestätigung verwendet;
 * ändert er sich, wird der Zugang gesperrt.
 */
export interface FernzugriffRepo {
  liste(userId: string): Promise<Fernzugang[]>;
  finde(userId: string, nameOderHost: string): Promise<Fernzugang | null>;
  hole(userId: string, id: string): Promise<Fernzugang | null>;
  speichere(userId: string, e: { name: string; host: string; port: number; benutzer: string; schluesselPfad: string; hostSchluessel?: string; fingerabdruck?: string; cmdbAssetId?: string; status: Fernzugang['status']; system?: 'linux' | 'windows' }): Promise<Fernzugang>;
  setzeStatus(userId: string, id: string, status: Fernzugang['status']): Promise<void>;
  merkeErgebnis(userId: string, id: string, ok: boolean, fehler?: string): Promise<void>;
  entferne(userId: string, id: string): Promise<boolean>;
  /** v1549 — Lese-Käfig je Zugang */
  setzeKaefig?(userId: string, id: string, kaefig: NonNullable<Fernzugang['kaefig']>): Promise<void>;
}

export interface FernzugriffDeps {
  repo: FernzugriffRepo;
  owner: () => string | undefined;
  istOwner: (ctx: SkillContext) => boolean;
  /** CMDB-Eintrag zum Namen (Host aus IP/Hostname) und Rückverweis auf den Zugang */
  cmdbFinde?: (name: string) => Promise<{ id: string; name: string; host?: string } | null>;
  cmdbMarkiere?: (assetId: string, zugang: { name: string; benutzer: string; port: number } | null) => Promise<void>;
  bestaetigung: (frage: { description: string; params: Record<string, unknown> }, herkunft?: { chatId: string; platform: string; userId?: string }) => Promise<boolean>;
  ssh: (ziel: SshZiel, befehl: string, timeoutMs?: number) => Promise<SshErgebnis>;
  /** I4c — SSH mit Eingabe über stdin (Geheimnisse nie in der Befehlszeile); I6: `max` für große Dateilisten */
  sshEingabe?: (ziel: SshZiel, befehl: string, eingabe: string, timeoutMs?: number, max?: number) => Promise<SshErgebnis>;
  /** v1823 — Datei per SFTP ablegen (Windows-Bausteine als Skriptdatei statt -EncodedCommand) */
  sftp?: (ziel: SshZiel, inhalt: string, entfernterPfad: string, timeoutMs?: number) => Promise<SshErgebnis>;
  /** v1865 — große Datei vom Zugang holen (lokale Zwischendatei im Datenordner) und als Standardeingabe an einen Befehl streamen */
  sftpHolen?: (ziel: SshZiel, entfernterPfad: string, timeoutMs?: number) => Promise<SshErgebnis & { lokal: string }>;
  dateiSenden?: (ziel: SshZiel, befehl: string, lokal: string, timeoutMs?: number) => Promise<SshErgebnis>;
  /** v2003 — fester Übergabeordner des Servers für datei_ablegen (<Datenordner>/uebergabe) */
  uebergabeOrdner?: string;
  /** I6 — Strom Quelle → Server → Ziel (tar, pg_dump) */
  sshStrom?: (q: SshZiel, qBefehl: string, qEingabe: string, z: SshZiel, zBefehl: string, o: { timeoutMs: number; kbps?: number; fortschritt?: (bytes: number) => void }) => Promise<StromErgebnis & { hostSchluesselGeaendert: boolean }>;
  /** I6 (E4-G) — Geheimnis vom Quell-Host direkt in den Tresor (Wert erreicht nie das Modell) */
  tresorSetzen?: (name: string, wert: string, herkunft: string, zweck?: string) => Promise<void>;
  /** v1658 — Container-Registry des eigenen GitLab (Server, Benutzer, Token aus forge.gitlab) */
  registry?: () => Promise<RegistryZugang>;
  keyscan: (host: string, port: number) => Promise<string>;
  schluessel: () => Promise<{ pfad: string; oeffentlich: string; neu: boolean }>;
  melde?: (text: string) => void;
  protokoll?: (msg: string, daten: Record<string, unknown>) => void;
  /** PKI Etappe 3a — Skriptdateien vor dem Hochladen signieren (null = aus) und den vor dem Start gelesenen Status bewerten */
  codesignatur?: { signiere: (inhalt: string, erzwingen?: boolean) => Promise<string | null>; bewerte: (status: string, wo: string) => string };
  /** v1543 (F4) — Sicherungen betroffener VMs aus allen Quellen (Proxmox-Speicher, Commvault) als Textabschnitt */
  wiederherstellbarkeit?: (vmids: number[]) => Promise<string | undefined>;
  /** v1550 (S4c) — was Fachskills zum selben Host zusätzlich können (Hinweis im Ergebnis) */
  fachskillHinweis?: (z: Fernzugang) => Promise<string | undefined>;
  /** v1550 (S4a) — Zugänge geändert (Namensmuster für den Skill-Filter neu bilden) */
  beiAenderung?: () => void;
}

/** v1542 (F3) — so viel geht ans Modell; vorher 6000 → SMART-Werte fehlten. v1548 (K1, Realfall 22.10.: `docker ps` mit 40 Containern
 *  ≈ 14 600 Zeichen, 2 673 fehlten in der Mitte) → 30 000; die Pipeline lässt für diesen Skill ebenso viel durch (FERNZUGRIFF_MAX). */
export const ANZEIGE_MAX = 30_000;
/** v1964 — Aktionen ohne Wirkung auf Hosts (unbeaufsichtigte Runde) */
const NUR_LESEND = new Set(['liste', 'lesen', 'pruefen', 'seite', 'datenbank_inventar']); // datenbank_inventar: Version, Datenbanken, Tabellenzahlen (Realfall A2 26.11. Guacamole/PG 9.6)
const AKTIONEN = ['liste', 'schluessel', 'anlegen', 'pruefen', 'lesen', 'ausfuehren', 'entfernen', 'seite', 'kaefig', 'zugang_bestaetigen', 'kaefig_bestaetigen', 'kopieren', 'datenbank_kopieren', 'geheim_uebernehmen', 'datenbank_inventar', 'image_hochladen', 'image_holen', 'iso_ablegen', 'datei_ablegen'] as const;
/** I6 — Datenübertragung und Geheimnis-Übernahme nur als Schritte freigegebener Changes */
const NUR_IM_CHANGE = new Set(['kopieren', 'datenbank_kopieren', 'geheim_uebernehmen', 'image_hochladen', 'image_holen', 'iso_ablegen', 'datei_ablegen']); // v1658 Registry

/** v1549 (S3) — vollständige lange Ausgaben bleiben 2 h abrufbar (höchstens 30, je 5 MB), seitenweise oder per Suche. */
const SEITEN_GUELTIG_MS = 2 * 3_600_000;
const SEITEN_MAX = 30;
const SEITE_ZEICHEN = 25_000;

/** v1548 (K1) — bei einer Kürzung sagt die Ausgabe selbst, wie es kompakter geht (Modell fragt sonst dieselbe lange Ausgabe erneut). */
export const KUERZUNG_HINWEIS = '[Ausgabe gekürzt — kompakter abfragen: z. B. docker ps --format \'{{.Names}}\\t{{.Status}}\', | head -n N, | tail -n +N, | grep <muster>; das sind Lesebefehle ohne Rückfrage]';

function kuerze(t: string, max = ANZEIGE_MAX): string {
  return t.length <= max ? t : `${kuerzeMitte(t, max - KUERZUNG_HINWEIS.length - 1)}\n${KUERZUNG_HINWEIS}`;
}

/** v1695 (K3) — Lesebündel: Grenzen */
export const LESEBUENDEL_MAX = 12;
const LESEBUENDEL_JE = 6_000;
const LESEBUENDEL_GESAMT = 40_000;
/** v1865 — iso_ablegen: fester Zielordner (ISO-Speicher „local“ eines Proxmox-Knotens) */
const ISO_ORDNER = '/var/lib/vz/template/iso';
const ISO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.iso$/;
export function isoAblegenFehler(input: Record<string, unknown>): string | undefined {
  if (!(typeof input.quelle === 'string' && input.quelle.trim() && typeof input.ziel === 'string' && input.ziel.trim())) return 'iso_ablegen braucht quelle (Windows-Zugang) und ziel (Proxmox-Knoten)';
  const p = typeof input.quelle_pfad === 'string' ? input.quelle_pfad : '';
  if (!/^[A-Za-z]:\\[A-Za-z0-9 ._\\-]{1,200}\.iso$/i.test(p) || p.includes('..')) return 'iso_ablegen braucht quelle_pfad = Windows-Pfad einer .iso-Datei (z. B. C:\\SQLMedia\\iso\\x.iso)';
  if (input.dateiname !== undefined && !(typeof input.dateiname === 'string' && ISO_NAME.test(input.dateiname))) return 'dateiname: nur Buchstaben, Ziffern, . _ -; Endung .iso';
  if (input.sha256 !== undefined && !(typeof input.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(input.sha256))) return 'sha256: 64 Hex-Zeichen';
  return undefined;
}

/**
 * v2003 — datei_ablegen (Owner 15.12., Realfall linoraOS 581e0985: die Website-ZIP lag auf alfred1, „kopieren“ kennt nur Zugang → Zugang,
 * für alfred1 gibt es keinen — der Plan musste das Bereitstellen dem Owner übergeben): eine Datei aus dem festen Übergabeordner des
 * Servers (<Datenordner>/uebergabe, nur der Dateiname, keine Unterordner) hashgeprüft auf einen Linux-Zugang. Ziel nur in Daten-Bereichen
 * wie bei „kopieren“; der erwartete SHA-256 ist Pflicht (gebunden an den freigegebenen Fingerabdruck).
 */
export const UEBERGABE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export function dateiAblegenFehler(input: Record<string, unknown>): string | undefined {
  if (!(typeof input.ziel === 'string' && input.ziel.trim())) return 'datei_ablegen braucht ziel (Linux-Zugang)';
  if (!(typeof input.datei === 'string' && UEBERGABE_NAME.test(input.datei))) return 'datei_ablegen braucht datei = Dateiname im Übergabeordner (Buchstaben, Ziffern, . _ -; kein Pfad)';
  if (!(typeof input.sha256 === 'string' && /^[0-9a-fA-F]{64}$/.test(input.sha256))) return 'datei_ablegen braucht sha256 (64 Hex-Zeichen) der Datei';
  return pruefePfad(input.ziel_pfad, 'ziel');
}

export function lesebuendelFehler(befehle: unknown): string | undefined {
  if (!Array.isArray(befehle) || befehle.length === 0) return 'befehle: Liste mit mindestens einem Befehl';
  if (befehle.length > LESEBUENDEL_MAX) return `befehle: höchstens ${LESEBUENDEL_MAX} je Aufruf`;
  if (befehle.some(b => typeof b !== 'string' || !b.trim())) return 'befehle: nur nicht-leere Texte';
  return undefined;
}

/** v2056 — so lange gilt ein gescheiterter Selbsttest des Lese-Käfigs */
const KAEFIG_NEUTEST_MS = 24 * 3_600_000;
/** ssh selbst kam nicht durch (Exit 255) — der Befehl lief nie */
const SSH_OHNE_VERBINDUNG = /^ssh: |Connection (?:refused|timed out|closed|reset)|No route to host|kex_exchange_identification/im;

export class FernzugriffSkill extends Skill {
  readonly metadata: SkillMetadata = {
    name: 'fernzugriff',
    category: 'infrastructure',
    description:
      'SSH auf Hosts, die Alfred nicht selbst angelegt hat (z. B. Proxmox-Knoten pve, NAS), über hinterlegte Zugänge. ' +
      'liste: Zugänge. lesen: lesender Befehl — mehrere auf einmal mit befehle=[…] (Erhebungen bündeln: ein Aufruf je Host statt Befehl für Befehl) — läuft sofort (zpool status/list/events, zfs list, pvecm status, pvesm status/list, qm list/config/listsnapshot, df -h, free -h, journalctl -u …, systemctl status …, smartctl -a /dev/… oder /dev/disk/by-id/…, smartctl --scan, nvme smart-log, lsblk -o …, ls -l /dev/disk/by-id; Docker: docker ps, docker logs --tail N <container>, docker stats --no-stream, docker inspect --format "{{…}}" <container> (auch .HostConfig.PortBindings/Binds/Links, index .Config.Labels "com.docker.compose.…"; nie Env/Cmd/Labels), docker ps --filter name=…, docker network inspect <netz>, docker volume inspect --format "{{.Mountpoint}}" <volume>, docker images, docker system df, docker compose ls; in Formatvorlagen als Trenner Leerzeichen, / oder = — nie | oder ;, die zerlegen den Befehl). Mehrere Lesebefehle mit ; oder && und Pipes zu grep/head/tail/wc/sort/uniq/cut und sed mit reinen Ersetzungen (s/…/…/g, z. B. Adressen schwärzen) sowie 2>&1 gehen ebenfalls mit lesen — für Diagnosen immer lesen versuchen. ' +
      'ausfuehren: jeder andere Befehl (Neustart eines Dienstes, zpool scrub, apt …) — fragt den Owner, läuft nach seinem Ja als root (sudo). Zerstörerisches (mkfs, zpool destroy, dd auf Datenträger …) nie. ' +
      'pruefen: Verbindung und sudo testen. anlegen: neuen Zugang (name, host oder CMDB-Name, benutzer alfred) — Host-Schlüssel wird gelesen und vom Owner bestätigt. ' +
      'schluessel: Alfreds öffentlichen Schlüssel und die Einrichtung auf dem Host zeigen. entfernen: Zugang löschen (mit Bestätigung). ' +
      'LESE-KÄFIG: Jeder andere Befehl mit action=lesen (cat/less von Konfigs, tail/grep von Logs unter /var/log, find, du, ls, ss, sed -n, awk …) läuft ebenfalls ohne Rückfrage — in einem Käfig auf dem Host: Dateisystem schreibgeschützt, kein Docker/D-Bus/Netz. Für ALLE Analysen action=lesen nehmen; nur echte Änderungen mit ausfuehren. Ausnahme: Geheimnisse (Schlüssel, .env, Passwort-Dateien) nur mit Bestätigung. ' +
      'iso_ablegen (NUR in Changes; quelle = Windows-Zugang, quelle_pfad = C:\\…\\x.iso, ziel = Proxmox-Knoten-Zugang, dateiname optional, sha256 optional): ISO hashgeprüft (Quelle, Server, Ziel) in den ISO-Speicher local des Knotens; Ergebnis „ISO_STORED … Volume local:iso/<name>“; Rückweg proxmox delete_iso. ' +
      'datei_ablegen (NUR in Changes; datei = Dateiname im Übergabeordner von Alfreds Server, ziel = Linux-Zugang, ziel_pfad = Ordner wie bei kopieren, sha256 Pflicht): eine Datei, die der Owner Alfred übergeben hat (z. B. Website-ZIP), hashgeprüft auf den Host; nie überschrieben; Ergebnis „DATEI_ABGELEGT“ mit {{schrittN.pfad}}; Rückweg fernzugriff ausfuehren „rm -f <pfad>“. Statt einen Owner-Schritt „Datei kopieren“ zu planen, diese Aktion nehmen. ' +
      `${ABWAEGUNG} ` +
      'seite: lange Ausgaben sind vollständig gespeichert — weitere Seiten (id, seite) oder Suche darin (id, suche=<regex>) ohne den Befehl erneut auszuführen. kaefig: Lese-Käfig eines Zugangs an/aus (an=false sofort, an=true nur mit Bestätigung). ' +
      'datenbank_inventar (name, container — PostgreSQL nativ auf dem Host: container=host —, art=postgres|mysql|redis, optional datenbank = nur diese zählen — oder art=sqlite mit pfad = Datei auf dem Host, gezählt auf einer Kopie als root, auch bei beschädigten Seiten): festes, nur lesendes Inventar ohne Rückfrage — Version, Datenbanken mit Größe, Tabellen und Zeilenzahl, Rollennamen, Fingerabdruck; in Changes als Vorher/Nachher-Nachweis (Prüfung erwartet {{schrittN.fingerabdruck}}). ' +
      'REGISTRY (nur in Changes): image_hochladen (name, image = lokales Image auf dem Host, registry_ziel = <registry>/<gitlab-projekt>/<name>:<tag>) lädt ein lokal gebautes Image unverändert in die Registry des eigenen GitLab und liefert {{schrittN.digest}}; image_holen (name, image = <registry>/<pfad>@sha256:<digest> oder ein öffentliches Image wie nginx@sha256:<digest>) holt genau dieses Image am Ziel und liefert {{schrittN.image_id}}. Anmeldung jeweils nur für den einen Aufruf (Token über stdin, temporäre Docker-Konfiguration).',
    riskLevel: 'write',
    version: '1.0.0',
    timeoutMs: 15 * 60_000,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...AKTIONEN], description: 'liste | lesen | ausfuehren | pruefen | anlegen | schluessel | entfernen' },
        name: { type: 'string', description: 'Name des Zugangs (z. B. pve) oder sein Host' },
        befehl: { type: 'string', description: 'Shell-Befehl auf dem Host (lesen/ausfuehren)' },
        befehle: { type: 'array', items: { type: 'string' }, description: 'lesen: mehrere lesende Befehle auf demselben Host in EINEM Aufruf (höchstens 12, nacheinander, jede Ausgabe mit Überschrift) — für Erhebungen statt vieler Einzelaufrufe' },
        als_root: { type: 'boolean', description: 'ausfuehren: über sudo als root (Standard ja)' },
        host: { type: 'string', description: 'anlegen: IP oder Hostname (sonst aus dem CMDB-Eintrag)' },
        port: { type: 'number', description: 'anlegen: SSH-Port (Standard 22)' },
        benutzer: { type: 'string', description: 'anlegen: Benutzer auf dem Host (Standard alfred)' },
        timeout_s: { type: 'number', description: 'Zeitlimit in Sekunden (Standard 60, höchstens 900)' },
        id: { type: 'string', description: 'seite: Kennung der gespeicherten Ausgabe' },
        seite: { type: 'number', description: 'seite: Seitennummer (ab 1)' },
        suche: { type: 'string', description: 'seite: Suchmuster (Regex, ohne Groß/Klein) in der gespeicherten Ausgabe' },
        an: { type: 'boolean', description: 'kaefig: an (true) oder aus (false)' },
        // I6 — Datenübertragung (nur in Changes)
        quelle: { type: 'string', description: 'kopieren/datenbank_kopieren/iso_ablegen: Zugang der Quelle' },
        ziel: { type: 'string', description: 'kopieren/datenbank_kopieren: Zugang des Ziels; iso_ablegen: Proxmox-Knoten (z. B. pve)' },
        dateiname: { type: 'string', description: 'iso_ablegen: Name im ISO-Speicher (Standard: Name der Quelldatei)' },
        sha256: { type: 'string', description: 'iso_ablegen: erwarteter SHA-256 der Quelldatei (optional); datei_ablegen: Pflicht' },
        datei: { type: 'string', description: 'datei_ablegen: Dateiname im Übergabeordner des Servers (kein Pfad)' },
        quelle_pfad: { type: 'string', description: 'kopieren: Ordner an der Quelle (absolut); iso_ablegen: Windows-Pfad der .iso-Datei' },
        ziel_pfad: { type: 'string', description: 'kopieren/datei_ablegen: Ordner am Ziel (/srv/…, /opt/…, /data/…, /mnt/…, /home/<b>/…)' },
        quelle_volume: { type: 'string', description: 'kopieren: Docker-Volume an der Quelle statt quelle_pfad' },
        ziel_volume: { type: 'string', description: 'kopieren: Docker-Volume am Ziel (wird angelegt) statt ziel_pfad' },
        loeschen: { type: 'boolean', description: 'kopieren: am Ziel entfernen, was es an der Quelle nicht gibt (Abgleich nach dem Stoppen)' },
        pruefsumme: { type: 'boolean', description: 'kopieren: SHA-256 über alle Dateien beider Seiten vergleichen (Standard ja). Bei einer VORKOPIE mit laufender Quelle (z. B. Datenbank) immer false — die Dateien ändern sich währenddessen; die Prüfsumme gehört zur kalten Endkopie nach dem Stopp (Realfall e3adf356, 24.10.)' },
        kbps: { type: 'number', description: 'kopieren/datenbank_kopieren: Bandbreitengrenze in KB/s' },
        quelle_container: { type: 'string', description: 'datenbank_kopieren: PostgreSQL-Container an der Quelle' },
        ziel_container: { type: 'string', description: 'datenbank_kopieren: PostgreSQL-Container am Ziel (Datenbank muss existieren)' },
        datenbank: { type: 'string', description: 'datenbank_kopieren: Datenbankname; datenbank_inventar (postgres): nur diese Datenbank zählen — auf gemeinsam genutzten DB-Hosts' },
        container: { type: 'string', description: 'datenbank_inventar: Container der Datenbank; "host" = PostgreSQL läuft nativ auf dem Host (Systembenutzer postgres)' },        image: { type: 'string', description: 'image_hochladen: lokales Image auf dem Host (Name:Tag oder sha256:…); image_holen: <registry>/<pfad>@sha256:<digest>' },
        registry_ziel: { type: 'string', description: 'image_hochladen: <registry>/<gitlab-projekt>/<name>:<tag> (eigene GitLab-Registry, Pfad aus gitlab projekte)' },
        art: { type: 'string', enum: ['postgres', 'mysql', 'mariadb', 'redis', 'sqlite'], description: 'datenbank_inventar: postgres, mysql/mariadb, redis (mit container) oder sqlite (mit pfad = Datei auf dem Host)' },
        db_benutzer: { type: 'string', description: 'datenbank_kopieren: Datenbank-Benutzer' },
        pfad: { type: 'string', description: 'geheim_uebernehmen: Datei mit Geheimnissen an der Quelle (z. B. /opt/app/.env)' },
        tresor_name: { type: 'string', description: 'geheim_uebernehmen: Name des Tresor-Eintrags (danach {{geheimdatei:name}} am Ziel)' },
        zweck: { type: 'string', description: 'geheim_uebernehmen: wofür' },
        quelle_entfernen: { type: 'boolean', description: 'geheim_uebernehmen: Datei danach entfernen — nur für eigene Export-Dateien unter /root/ oder /tmp/' },
      },
      required: ['action'],
    },
  };

  private readonly freigaben = new Freigaben();
  private readonly seiten = new Map<string, { name: string; befehl: string; text: string; zeit: number }>();
  /** v1551 — Käfig je Zugang nach jedem Start einmal neu prüfen (geänderte Eigenschaften, geänderter Host) */
  private readonly kaefigGeprueft = new Set<string>();
  /** v1632 — beim Selbsttest ermittelte Stufe je Zugang */
  private readonly kaefigStufe = new Map<string, KaefigModus>();

  constructor(private readonly deps: FernzugriffDeps) { super(); }

  /** v1537 — Vorschläge vor „Ausführen“ prüfen: Zugang und Befehl müssen angegeben sein. */
  pruefeEingabe(input: Record<string, unknown>): string | undefined {
    const a = String(input.action ?? '');
    // v1638 — Realfall 24.10. (026a0768 Schritt 3: geheim_uebernehmen mit „quelle“ statt „name“ hielt erst im Lauf an): auch diese Aktionen prüfen
    const zugangName = typeof input.name === 'string' && input.name.trim() ? input.name : a === 'geheim_uebernehmen' && typeof input.quelle === 'string' && input.quelle.trim() ? input.quelle : '';
    if (a === 'image_hochladen' && !(typeof input.image === 'string' && input.image.trim() && typeof input.registry_ziel === 'string' && input.registry_ziel.trim())) return 'image_hochladen braucht image (lokal) und registry_ziel';
    // v1659 — Realfall 25.10.: beim Planen steht der Digest oft noch als Verweis auf den Hochlade-Schritt da (@{{schrittN.digest}}); geprüft wird nach dem Auflösen
    if (a === 'image_holen' && !(typeof input.image === 'string' && /@(sha256:[0-9a-f]{64}|\{\{\s*schritt\d+\.digest\s*\}\})$/.test(input.image))) return 'image_holen braucht image mit @sha256-Digest oder @{{schrittN.digest}}';
    if (['lesen', 'ausfuehren', 'pruefen', 'entfernen', 'geheim_uebernehmen', 'datenbank_inventar', 'image_hochladen', 'image_holen'].includes(a) && !zugangName) return `${a} braucht name (Zugang)`;
    if (a === 'iso_ablegen') return isoAblegenFehler(input);
    if (a === 'datei_ablegen') return dateiAblegenFehler(input);
    if (['kopieren', 'datenbank_kopieren'].includes(a) && !(typeof input.quelle === 'string' && input.quelle.trim() && typeof input.ziel === 'string' && input.ziel.trim())) return `${a} braucht quelle und ziel (Zugänge)`;
    if (a === 'datenbank_inventar' && input.art === 'sqlite' && !(typeof input.pfad === 'string' && input.pfad.startsWith('/'))) return 'datenbank_inventar mit art=sqlite braucht pfad (Datei der Datenbank)'; // v1663
    if (a === 'datenbank_inventar' && input.art !== 'sqlite' && !(typeof input.container === 'string' && input.container.trim())) return 'datenbank_inventar braucht container';
    // v1695 (K3) — lesen auch mit befehle=[…]
    if (a === 'lesen' && Array.isArray(input.befehle)) return lesebuendelFehler(input.befehle);
    if (['lesen', 'ausfuehren'].includes(a) && !(typeof input.befehl === 'string' && input.befehl.trim())) return `${a} braucht befehl`;
    return undefined;
  }

  async execute(input: Record<string, unknown>, context: SkillContext): Promise<SkillResult> {
    if (!this.deps.istOwner(context)) return { success: false, error: 'Fernzugriff ist nur für den Owner.' };
    const owner = this.deps.owner();
    if (!owner) return { success: false, error: 'Kein Owner bekannt.' };
    const action = String(input.action ?? 'liste');
    // v1660 — mit userId: sonst landet die Fortsetzung nach dem Ja im Owner-Hauptgespräch statt im Faden/in der App, aus der die Frage kam (Realfall 25.10.)
    const herkunft = context.chatId && context.platform ? { chatId: context.chatId, platform: String(context.platform), ...(context.userId ? { userId: context.userId } : {}) } : undefined;
    // v1964 — unbeaufsichtigte Runde (Schwachstellen A2): nur lesend (Ist-Stand für die Planung), nichts Ausführendes
    if (context.unbeaufsichtigt === true && !NUR_LESEND.has(action)) return { success: false, error: `${action} ist in der automatischen Planungsrunde gesperrt — nur liste, lesen, pruefen, seite, datenbank_inventar.` };
    if (NUR_IM_CHANGE.has(action) && context.ausChange !== true) return { success: false, error: `${action} läuft nur als Schritt eines freigegebenen Changes — mit infrastruktur changes_planen planen` };
    try {
      switch (action) {
        case 'liste': return await this.liste(owner);
        case 'schluessel': return await this.schluesselZeigen();
        case 'anlegen': return await this.anlegen(owner, input, herkunft);
        case 'zugang_bestaetigen': return await this.zugangBestaetigen(owner, input, context);
        case 'pruefen': return await this.pruefen(owner, input, context);
        case 'lesen': return Array.isArray(input.befehle) ? await this.lesebuendel(owner, input, context) : await this.lesen(owner, input, context);
        case 'ausfuehren': return await this.ausfuehren(owner, input, herkunft, context);
        case 'entfernen': return await this.entfernen(owner, input, herkunft);
        case 'seite': return this.seite(input);
        case 'kaefig': return await this.kaefigSchalter(owner, input, herkunft);
        case 'kaefig_bestaetigen': return await this.kaefigBestaetigen(owner, input);
        case 'kopieren': return await this.kopieren(owner, input);
        case 'datenbank_kopieren': return await this.datenbankKopieren(owner, input);
        case 'datenbank_inventar': return await this.datenbankInventarAktion(owner, input);
        case 'geheim_uebernehmen': return await this.geheimUebernehmen(owner, input);
        case 'image_hochladen': return await this.imageHochladen(owner, input);
        case 'image_holen': return await this.imageHolen(owner, input);
        case 'iso_ablegen': return await this.isoAblegen(owner, input);
        case 'datei_ablegen': return await this.dateiAblegen(owner, input);
        default: return { success: false, error: `Unbekannte Aktion „${action}“ (${AKTIONEN.filter(a => !a.endsWith('_bestaetigen')).join(', ')})` };
      }
    } catch (err) {
      return { success: false, error: (err as Error).message.slice(0, 500) };
    }
  }

  private async liste(owner: string): Promise<SkillResult> {
    const l = await this.deps.repo.liste(owner);
    if (!l.length) return { success: true, data: [], display: 'Noch kein Fernzugang hinterlegt. Mit `schluessel` zeige ich meinen öffentlichen Schlüssel und die Einrichtung auf dem Host, danach `anlegen`.' };
    const zeilen = l.map(z => `- **${z.name}** ${z.benutzer}@${z.host}${z.port !== 22 ? `:${z.port}` : ''} · ${z.status === 'aktiv' ? 'aktiv' : z.status === 'wartet' ? 'wartet auf Bestätigung des Host-Schlüssels' : 'gesperrt'}${z.kaefig ? ` · Lese-Käfig ${z.kaefig}` : ''}${z.zuletztOk ? ` · zuletzt ok ${z.zuletztOk.slice(0, 16).replace('T', ' ')}` : ''}${z.zuletztFehler ? ` · Fehler: ${z.zuletztFehler.slice(0, 120)}` : ''}`);
    return { success: true, data: l.map(({ hostSchluessel: _h, ...rest }) => rest), display: zeilen.join('\n') };
  }

  private async schluesselZeigen(): Promise<SkillResult> {
    const k = await this.deps.schluessel();
    this.deps.protokoll?.('v1539 Fernzugriff-Schlüssel angezeigt', { neu: k.neu });
    return {
      success: true, data: { oeffentlich: k.oeffentlich, neu: k.neu },
      display: `${k.neu ? 'Neuen Schlüssel erzeugt. ' : ''}Mein öffentlicher Schlüssel für den Fernzugriff:\n\n\`\`\`\n${k.oeffentlich}\n\`\`\`\n\nEinrichtung auf dem Host (als root):\n\n\`\`\`\n${einrichtungsBefehle(k.oeffentlich)}\n\`\`\`\n\nDanach: „lege den Fernzugang <name> an“.`,
    };
  }

  private async anlegen(owner: string, input: Record<string, unknown>, herkunft?: { chatId: string; platform: string; userId?: string }): Promise<SkillResult> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || !/^[\w.-]{1,64}$/.test(name)) return { success: false, error: 'anlegen braucht einen Namen (Buchstaben, Ziffern, . _ -)' };
    const cmdb = await this.deps.cmdbFinde?.(name).catch(() => null) ?? null;
    const host = (typeof input.host === 'string' && input.host.trim()) || cmdb?.host || '';
    if (!host) return { success: false, error: `Kein Host für „${name}“: weder angegeben noch im CMDB-Eintrag (IP/Hostname).` };
    if (!gueltigerHost(host)) return { success: false, error: `Ungültiger Host „${host}“` };
    const port = typeof input.port === 'number' && input.port > 0 && input.port < 65536 ? Math.floor(input.port) : 22;
    const benutzer = typeof input.benutzer === 'string' && input.benutzer.trim() ? input.benutzer.trim() : 'alfred';
    if (!gueltigerBenutzer(benutzer)) return { success: false, error: `Ungültiger Benutzer „${benutzer}“` };
    const k = await this.deps.schluessel();
    const schluessel = leseKeyscan(await this.deps.keyscan(host, port));
    if (!schluessel.length) return { success: false, error: `Von ${host}:${port} kam kein Host-Schlüssel (SSH nicht erreichbar?).` };
    const z = await this.deps.repo.speichere(owner, { name, host, port, benutzer, schluesselPfad: k.pfad, hostSchluessel: knownHostsZeilen(host, port, schluessel), fingerabdruck: schluessel.map(s => `${s.typ} ${s.fingerabdruck}`).join(', '), cmdbAssetId: cmdb?.id, status: 'wartet' });
    const params = { action: 'zugang_bestaetigen', name: z.name, id: z.id, fingerabdruck: z.fingerabdruck };
    const nonce = this.freigaben.erzeuge('fernzugriff', 'zugang_bestaetigen', params);
    const ed = schluessel.find(s => s.typ === 'ssh-ed25519') ?? schluessel[0]!;
    const frage = [
      `🔑 Fernzugang „${z.name}“ anlegen: ${benutzer}@${host}${port !== 22 ? `:${port}` : ''}${cmdb ? ` (CMDB: ${cmdb.name})` : ''}.`,
      `Host-Schlüssel ${ed.typ}: ${ed.fingerabdruck}`,
      `Vergleichen auf dem Host: ssh-keygen -lf /etc/ssh/ssh_host_${ed.typ === 'ssh-ed25519' ? 'ed25519' : ed.typ.startsWith('ecdsa') ? 'ecdsa' : 'rsa'}_key.pub`,
      'Nach dem Ja gilt nur dieser Schlüssel; ändert er sich, sperre ich den Zugang.',
    ].join('\n');
    const gestellt = await this.deps.bestaetigung({ description: frage, params: { ...params, freigabe: nonce } }, herkunft);
    this.deps.protokoll?.('v1539 Fernzugang angelegt, Host-Schlüssel zur Bestätigung', { name: z.name, host, port, benutzer, fingerabdruck: ed.fingerabdruck, cmdb: cmdb?.id });
    return gestellt
      ? { success: true, data: { zurBestaetigung: true, name: z.name, fingerabdruck: ed.fingerabdruck }, display: `Zugang „${z.name}“ angelegt. Den Host-Schlüssel (${ed.fingerabdruck}) habe ich dir zur Bestätigung gestellt — erst danach verbinde ich mich.` }
      : { success: false, error: 'Bestätigung konnte nicht gestellt werden' };
  }

  private async zugangBestaetigen(owner: string, input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const { freigabe, ...params } = input;
    if (!this.freigaben.verbrauche(freigabe, 'fernzugriff', 'zugang_bestaetigen', params)) return { success: false, error: 'Diese Bestätigung ist ungültig oder abgelaufen — Zugang neu anlegen.' };
    const z = await this.deps.repo.hole(owner, String(params.id ?? ''));
    if (!z || z.fingerabdruck !== params.fingerabdruck) return { success: false, error: 'Zugang nicht gefunden oder inzwischen verändert.' };
    await this.deps.repo.setzeStatus(owner, z.id, 'aktiv');
    if (z.cmdbAssetId) await this.deps.cmdbMarkiere?.(z.cmdbAssetId, { name: z.name, benutzer: z.benutzer, port: z.port }).catch(() => undefined);
    this.deps.protokoll?.('v1539 Fernzugang bestätigt', { name: z.name, host: z.host });
    this.deps.beiAenderung?.();
    const p = await this.pruefen(owner, { name: z.name }, context);
    return { success: true, display: `✅ Fernzugang „${z.name}“ ist aktiv.\n${p.display ?? p.error ?? ''}` };
  }

  private async zugang(owner: string, input: Record<string, unknown>): Promise<Fernzugang> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) throw new Error('Welcher Zugang? (name)');
    const z = await this.deps.repo.finde(owner, name);
    if (!z) {
      const l = await this.deps.repo.liste(owner);
      throw new Error(`Kein Fernzugang „${name}“. ${l.length ? `Vorhanden: ${l.map(x => x.name).join(', ')}.` : 'Noch keiner hinterlegt — erst `schluessel`, dann `anlegen`.'}`);
    }
    if (z.status === 'wartet') throw new Error(`Der Host-Schlüssel von „${z.name}“ ist noch nicht bestätigt (offene Frage beim Owner).`);
    if (z.status === 'gesperrt') throw new Error(`Fernzugang „${z.name}“ ist gesperrt${z.zuletztFehler ? ` (${z.zuletztFehler.slice(0, 160)})` : ''} — neu anlegen, um den Host-Schlüssel erneut zu bestätigen.`);
    return z;
  }

  private async lauf(owner: string, z: Fernzugang, befehl: string, timeoutMs: number): Promise<SshErgebnis> {
    const r = await this.deps.ssh({ id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel }, befehl, timeoutMs);
    if (r.hostSchluesselGeaendert) {
      await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt');
      await this.deps.repo.merkeErgebnis(owner, z.id, false, 'Host-Schlüssel hat sich geändert');
      this.deps.protokoll?.('v1539 Host-Schlüssel geändert — Zugang gesperrt', { name: z.name, host: z.host });
      this.deps.melde?.(`⚠️ Fernzugang „${z.name}“ (${z.host}) gesperrt: Der Host-Schlüssel hat sich geändert. Wenn der Host neu installiert wurde, den Zugang neu anlegen und den neuen Schlüssel bestätigen.`);
    } else {
      await this.deps.repo.merkeErgebnis(owner, z.id, r.code === 0, r.code === 0 ? undefined : r.stderr.trim().split('\n').slice(-2).join(' '));
    }
    return r;
  }

  private timeout(input: Record<string, unknown>): number {
    const s = typeof input.timeout_s === 'number' ? input.timeout_s : 60;
    return Math.min(Math.max(s, 5), 900) * 1000;
  }

  private ergebnis(z: Fernzugang, befehl: string, r0: SshErgebnis, zusatz = ''): SkillResult {
    // v1551 — Geheimnisse schwärzen, bevor irgendetwas davon das Modell oder die Seiten-Ablage erreicht
    const so = schwaerze(r0.stdout), se = schwaerze(r0.stderr);
    const r: SshErgebnis = { ...r0, stdout: so.text, stderr: se.text };
    if (so.anzahl + se.anzahl) { zusatz += `  [${so.anzahl + se.anzahl} Geheimnis(se) geschwärzt]`; this.deps.protokoll?.('v1551 Geheimnisse in Ausgabe geschwärzt', { name: z.name, befehl: befehl.slice(0, 120), anzahl: so.anzahl + se.anzahl }); }
    const aus = [r.stdout.trimEnd(), r.stderr.trim() ? `[stderr]\n${r.stderr.trim()}` : ''].filter(Boolean).join('\n');
    const kopf = `${z.name}$ ${befehl}${zusatz}${r.code !== 0 ? `  (Exit ${r.code})` : ''}`;
    const voll = `${kopf}\n${aus || '(keine Ausgabe)'}`;
    // v1549 (S3) — zu lang: vollständig ablegen, erste Fassung mit Anfang/Ende, Rest über action=seite (ohne erneuten Lauf)
    let text = kuerze(voll);
    if (voll.length > ANZEIGE_MAX) {
      const id = this.legeAb(z.name, befehl, voll);
      const zeilen = voll.split('\n').length, seiten = Math.ceil(voll.length / SEITE_ZEICHEN);
      const hinweis = `[Vollständig gespeichert: ${zeilen} Zeilen, ${voll.length} Zeichen, ${seiten} Seiten — action=seite, id=${id}, seite=1…${seiten}, oder suche=<regex>; kein erneuter Lauf nötig]`;
      text = `${kuerzeMitte(voll, ANZEIGE_MAX - hinweis.length - 1)}\n${hinweis}`;
    }
    const display = `\`\`\`\n${text}\n\`\`\``;
    // v1542 (F3) — Exit ≠ 0 mit Ausgabe ist ein Ergebnis, kein Fehlschlag: smartctl meldet z. B. eine Platte mit Fehlern über eine
    // Bitmaske im Exit-Code, die Werte stehen trotzdem in der Ausgabe. Ohne Ausgabe (oder bei Verbindungs-/Schlüsselproblemen) Fehler.
    const nurFehler = r.hostSchluesselGeaendert || (r.code !== 0 && !r.stdout.trim());
    return {
      success: !nurFehler, display,
      data: { name: z.name, befehl, code: r.code, stdout: r.stdout.slice(0, 200_000), stderr: r.stderr.slice(0, 20_000) },
      ...(nurFehler ? { error: r.hostSchluesselGeaendert ? 'Host-Schlüssel geändert — Zugang gesperrt' : `Exit ${r.code}: ${exitGrund(r.stdout, r.stderr, 1500)}` } : {}),
    };
  }

  /**
   * v1543 (F4) — feste Regel: nennt `zpool status` dauerhafte Datenfehler in VM-Volumes, werden die Sicherungen dieser VMs aus allen
   * Quellen geprüft und an das Ergebnis gehängt (das Modell muss nicht daran denken). Fehler der Prüfung brechen das Ergebnis nicht.
   */
  private async mitWiederherstellbarkeit(befehl: string, r: SshErgebnis, e: SkillResult, context?: SkillContext): Promise<SkillResult> {
    if (!this.deps.wiederherstellbarkeit || !/\bzpool status\b/.test(befehl)) return e;
    const vmids = betroffeneVmids(r.stdout);
    if (!vmids.length) return e;
    try {
      const text = await this.deps.wiederherstellbarkeit(vmids);
      if (!text) return e;
      this.deps.protokoll?.('v1543 Wiederherstellbarkeit angehängt', { vmids });
      // v1544 — der Abschnitt erreicht den Owner sicher: die Pipeline hängt ihn an, wenn das Modell ihn weglässt
      if (context?.antwortZusatz) (context.antwortZusatz.nachsaetze ??= []).push(text);
      return { ...e, display: `${e.display ?? ''}\n\n${text}`, data: { ...(e.data as Record<string, unknown>), wiederherstellbarkeit: text } };
    } catch (err) {
      return { ...e, display: `${e.display ?? ''}\n\n(Wiederherstellbarkeit nicht prüfbar: ${(err as Error).message.slice(0, 160)})` };
    }
  }

  private async pruefen(owner: string, input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const z = await this.zugang(owner, input);
    const a = await this.lauf(owner, z, 'hostname', 20_000);
    if (a.code !== 0) {
      // v1671 — Owner 25.10.: bei pgsql-p01 sah er nur „Anmeldung blockiert, mit den oben gezeigten Befehlen einrichten“ —
      // die Befehle selbst gehören in die Meldung und erreichen den Owner sicher (Nachsatz), auch wenn das Modell sie weglässt.
      let einrichtung = '';
      if (/Permission denied/i.test(a.stderr)) {
        const k = await this.deps.schluessel().catch(() => undefined);
        einrichtung = k ? `Einrichtung auf ${z.host} (als root):\n\n\`\`\`\n${einrichtungsBefehle(k.oeffentlich, z.benutzer)}\n\`\`\`` : '';
        if (einrichtung && context?.antwortZusatz) (context.antwortZusatz.nachsaetze ??= []).push(einrichtung);
      }
      return { success: false, error: `Verbindung zu ${z.benutzer}@${z.host} fehlgeschlagen: ${a.stderr.trim().slice(-300)}${einrichtung ? `\n\nSchlüssel auf dem Host noch nicht eingetragen. ${einrichtung}` : ''}` };
    }
    if (z.system === 'windows') return { success: true, data: { hostname: a.stdout.trim(), system: 'windows' }, display: `Verbindung ok: ${a.stdout.trim()} (${z.benutzer}@${z.host}, Windows/PowerShell). Lesen über die feste Windows-Leseliste, alles andere mit Bestätigung.` };
    const s = await this.lauf(owner, z, 'sudo -n true', 20_000);
    // v1549 — Käfig mitprüfen (außer der Owner hat ihn abgeschaltet); ein früheres „fehlt“ wird neu getestet
    if (s.code === 0 && z.kaefig === 'fehlt' && this.deps.repo.setzeKaefig) { await this.deps.repo.setzeKaefig(owner, z.id, 'ungeprueft'); z.kaefig = 'ungeprueft'; }
    // v1634 — „pruefen“ testet den Käfig immer neu (geänderter Host, z. B. SELinux-Modul) und nennt die erreichte Stufe
    if (z.kaefig !== 'aus') this.kaefigGeprueft.delete(z.id);
    const k = s.code === 0 ? await this.kaefigBereit(owner, z) : { ok: false, grund: 'braucht sudo ohne Passwort' };
    return { success: true, data: { hostname: a.stdout.trim(), sudo: s.code === 0, kaefig: k, kaefigStufe: this.kaefigStufe.get(z.id) }, display: `Verbindung ok: ${a.stdout.trim()} (${z.benutzer}@${z.host}). sudo ohne Passwort: ${s.code === 0 ? 'ja' : 'nein — Befehle laufen dann ohne root'}. Lese-Käfig: ${k.ok ? `aktiv (${k.grund})` : `nicht verfügbar (${k.grund})`}.` };
  }

  /**
   * v1695 (K3, Spec 2026-10-27-kosten-infra-planung) — Lesebündel: Erhebungen brauchten 40–70 Werkzeugrunden je Nachricht, jede
   * schickte den wachsenden Kontext erneut. Mehrere Befehle laufen nacheinander über denselben Weg wie `lesen` (Leseliste, Käfig,
   * Geheimnis- und Nie-Sperre je Befehl); jede Ausgabe gekürzt mit Überschrift, gesamt begrenzt.
   */
  private async lesebuendel(owner: string, input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const f = lesebuendelFehler(input.befehle);
    if (f) return { success: false, error: f };
    const befehle = (input.befehle as unknown[]).map(b => String(b));
    const teile: string[] = [];
    const daten: Array<{ befehl: string; ok: boolean }> = [];
    for (const [i, befehl] of befehle.entries()) {
      const { befehle: _b, ...rest } = input;
      const r = await this.lesen(owner, { ...rest, befehl }, context).catch((err: Error) => ({ success: false, error: err.message } as SkillResult));
      const text = String((r.success ? r.display : r.error ?? r.display) ?? '').trim();
      daten.push({ befehl, ok: r.success });
      teile.push(`### ${i + 1}/${befehle.length} ${r.success ? '' : '✗ '}${befehl.slice(0, 160)}\n${text.length > LESEBUENDEL_JE ? `${text.slice(0, LESEBUENDEL_JE)}\n[… gekürzt — einzeln mit action=lesen und seite weiterlesen]` : text}`);
    }
    let display = teile.join('\n\n');
    if (display.length > LESEBUENDEL_GESAMT) display = `${display.slice(0, LESEBUENDEL_GESAMT)}\n[… Gesamtausgabe gekürzt — weniger Befehle je Aufruf]`;
    return { success: daten.some(d => d.ok), data: { befehle: daten }, display, ...(daten.every(d => !d.ok) ? { error: display } : {}) };
  }

  /** Lesender Befehl: als root, wenn sudo ohne Passwort geht, sonst als Benutzer. */
  private async lesen(owner: string, input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const befehl = typeof input.befehl === 'string' ? normalisiereBefehl(input.befehl) : '';
    const zw = await this.zugang(owner, input);
    if (zw.system === 'windows') {
      const k = windowsBefehlsklasse(befehl);
      if (k === 'nie') return { success: false, abgewiesen: true, error: `„${befehl.slice(0, 120)}“ ist nie erlaubt.` };
      // I8b — nicht auf der festen Liste: im Windows-Lese-Käfig (eingeschränkter Runspace, NoLanguage, nur lesende Cmdlets)
      const kaefig = k !== 'lesen';
      let wirklich = befehl;
      if (kaefig) { try { wirklich = windowsKaefigBefehl(befehl); } catch (err) { return { success: false, abgewiesen: true, error: `„${befehl.slice(0, 120)}“: ${(err as Error).message} — mit action=ausfuehren stelle ich ihn dem Owner zur Bestätigung.` }; } }
      const r = await this.lauf(owner, zw, wirklich, this.timeout(input));
      this.deps.protokoll?.(kaefig ? 'I8b Fernzugriff im Windows-Lese-Käfig' : 'I8a Fernzugriff lesen (Windows)', { name: zw.name, befehl: befehl.slice(0, 200), code: r.code });
      const e = this.ergebnis(zw, befehl, r, kaefig ? '  (Windows-Lese-Käfig)' : undefined);
      if (kaefig && r.code === 4) {
        // v1744 — Exit 4 = Abweisung durch die Käfig-Hülle selbst (Befehl/Wert/Pipeline nicht erlaubt), kein Ausfall
        return { ...e, success: false, abgewiesen: true, error: e.error ?? e.display ?? 'im Windows-Lese-Käfig abgewiesen' };
      }
      if (kaefig && r.code !== 0 && /KAEFIG:.*(is not recognized|nicht erkannt|CommandNotFound|language mode|Sprachmodus|not allowed|nicht zulässig)/i.test(r.stderr)) {
        const hinweis = '\n[Der Befehl lief im Windows-Lese-Käfig: nur lesende Get-Cmdlets (Dienste, Prozesse, Ereignisse, Netz, Firewall, Datenträger, Rollen, Updates, lokale Konten, Freigaben) mit Select-Object/Where-Object Name -eq Wert/Sort-Object/Format-*/ConvertTo-Json — keine Variablen, Skriptblöcke, Programme oder Dateiinhalte. Für eine gewollte Änderung: action=ausfuehren — das fragt den Owner.]';
        return { ...e, display: `${e.display ?? ''}${hinweis}`, ...(e.error ? { error: `${e.error}${hinweis}` } : {}) };
      }
      return e;
    }
    const klasse = befehlsklasse(befehl);
    if (klasse === 'nie') return { success: false, abgewiesen: true, error: `„${befehl.slice(0, 120)}“ ist nie erlaubt.` };
    // v1549 (S2) — Geheimnisse nie ohne Rückfrage (die Ausgabe ginge an das Modell), auch nicht im Käfig
    const geheim = nurMetadaten(befehl) ? undefined : geheimnisGrund(befehl); // v1665 — ls/test/stat zeigen keine Inhalte
    if (geheim) return { success: false, abgewiesen: true, error: `„${befehl.slice(0, 120)}“ berührt ${geheim} — das läuft nur mit Bestätigung des Owners (action=ausfuehren).` };
    // v1668 — Realfall 6193af12 Schritt 2: test -x im Käfig fragte den Käfig-Benutzer; reine Metadaten-Befehle (streng geprüft) laufen als root
    // v1722 — Realfall 31.10. (a4c1b1e8 Schritt 36, vorher 8a26aed6 Schritt 79): normalisiereBefehl fasst auch Zeilenumbrüche zusammen;
    // ein Heredoc (python3 - <<'PY' …) wurde zu einer Zeile, /bin/sh brach mit „Syntax error: "(" unexpected“ ab. Eingeordnet wird die
    // normalisierte Form; im Lese-Käfig (dort ist der Käfig die Grenze) läuft der Befehl mit seinen Zeilenumbrüchen.
    if (klasse !== 'lesen' && !nurMetadaten(befehl)) return this.imKaefig(owner, kaefigText(input.befehl, befehl), input, context);
    const z = await this.zugang(owner, input);
    let r = await this.lauf(owner, z, fernBefehl(befehl, true), this.timeout(input));
    if (r.code !== 0 && /sudo: (a password is required|.*not allowed|.*may not run)/i.test(r.stderr)) r = await this.lauf(owner, z, befehl, this.timeout(input));
    this.deps.protokoll?.('v1539 Fernzugriff lesen', { name: z.name, befehl: befehl.slice(0, 200), code: r.code });
    return this.mitWiederherstellbarkeit(befehl, r, await this.mitFachskill(z, this.ergebnis(z, befehl, r)), context);
  }

  /**
   * v1549 (S1) — unbekannter Befehl ohne Rückfrage im Lese-Käfig. Erst nach bestandenem Selbsttest des Käfigs auf diesem Host; ist der
   * Käfig aus oder fehlt er, bleibt es bei der Rückfrage (ausfuehren).
   */
  private async imKaefig(owner: string, befehl: string, input: Record<string, unknown>, context?: SkillContext): Promise<SkillResult> {
    const z = await this.zugang(owner, input);
    const k = await this.kaefigBereit(owner, z);
    if (!k.ok) return { success: false, error: `„${befehl.slice(0, 120)}“ ist kein Befehl der festen Leseliste, und der Lese-Käfig ist auf ${z.name} nicht verfügbar (${k.grund}) — mit action=ausfuehren stelle ich ihn dem Owner zur Bestätigung.` };
    const sek = this.timeout(input) / 1000;
    const r = await this.lauf(owner, z, kaefigBefehl(befehl, z.benutzer, sek, this.kaefigStufe.get(z.id)), (sek + 15) * 1000);
    this.deps.protokoll?.('v1549 Fernzugriff im Lese-Käfig', { name: z.name, befehl: befehl.slice(0, 200), code: r.code });
    const e = await this.mitFachskill(z, this.ergebnis(z, befehl, r, '  (Lese-Käfig)'));
    if (r.code !== 0 && kaefigGrenze(r.stderr)) {
      // v1625 — Realfall 23.10. (Erhebung Web/Tresor): „Cannot connect to the Docker daemon“ las das Modell als Sperre des ganzen Docker-Zugriffs
      const docker = /^\s*(sudo\s+)?docker\s/.test(befehl) && /Cannot connect to the Docker daemon/i.test(r.stderr);
      const hinweis = docker
        ? '\n[Dieser Docker-Befehl steht nicht auf der Docker-Leseliste und lief deshalb im Käfig ohne Docker-Socket. Ohne Rückfrage gehen: docker ps/inspect --format mit einzelnen Feldern (State, State.Health, Mounts, HostConfig.RestartPolicy/PortBindings/Binds, NetworkSettings.Networks, Config.Image/ExposedPorts/Volumes, Labels nur com.docker.compose.*), docker images --digests, docker image inspect --format mit Id/RepoTags/RepoDigests/Created/Size, docker logs --tail N. Umgebungsvariablen, Healthcheck-Befehle und andere Labels nur mit action=ausfuehren (Owner-Bestätigung), weil sie Zugangsdaten tragen können.]'
        : '\n[Der Befehl stieß an den Lese-Käfig (schreibt, spricht einen Dienst/Socket an oder braucht Netz). Für eine gewollte Änderung: action=ausfuehren — das fragt den Owner.]';
      return { ...e, display: `${e.display ?? ''}${hinweis}`, ...(e.error ? { error: `${e.error}${hinweis}` } : {}) };
    }
    return this.mitWiederherstellbarkeit(befehl, r, e, context);
  }

  /**
   * I1 (Spec Infrastruktur-Vorhaben) — für feste Sammler ohne Modell: derselbe Weg wie `lesen` (Leseliste als root mit Rückfall,
   * sonst Lese-Käfig; Geheimnisse und Nie-Befehle abgewiesen; Ausgabe geschwärzt). Liefert stdout oder wirft.
   */
  /**
   * v1652 — Realfall 25.10. (7d873ad4 Schritt 7): Datei-Prüfungen brauchen nur Metadaten. Fester Befehl `stat` (Typ und Größe, nie Inhalt),
   * daher auch für Pfade, die die Geheimnis-Sperre sonst abweist (…/vaultwarden-…/x.tar.enc). Der Pfad muss einfach und absolut sein.
   */
  async dateiMetadaten(name: string, pfad: string, timeoutMs = 30_000): Promise<string> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    if (!/^\/[\w./-]+$/.test(pfad) || pfad.split('/').includes('..')) throw new Error('pfad muss ein einfacher absoluter Pfad sein');
    const z = await this.zugang(owner, { name });
    const r = await this.lauf(owner, z, fernBefehl(`stat -c '%F %s' -- ${pfad}`, true), timeoutMs);
    if (r.code !== 0) throw new Error(/No such file/i.test(r.stderr) ? 'nicht vorhanden' : `Exit ${r.code}: ${schwaerze(r.stderr).text.trim().slice(-200)}`);
    return r.stdout.trim();
  }

  async lesenIntern(name: string, befehl: string, timeoutMs = 60_000, streng = false): Promise<string> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    const b = normalisiereBefehl(befehl);
    const zw = await this.zugang(owner, { name });
    if (zw.system === 'windows') {
      const kl = windowsBefehlsklasse(b);
      if (kl === 'nie') throw new Error('nie erlaubt');
      const r = await this.lauf(owner, zw, kl === 'lesen' ? b : windowsKaefigBefehl(b), timeoutMs);
      if (r.code !== 0 && (streng || !r.stdout.trim())) throw new Error(`Exit ${r.code}: ${schwaerze(`${r.stdout}\n${r.stderr}`).text.trim().slice(-300)}`);
      return schwaerze(r.stdout).text;
    }
    const klasse = befehlsklasse(b);
    if (klasse === 'nie') throw new Error('nie erlaubt');
    if (!nurMetadaten(b) && geheimnisGrund(b)) throw new Error('berührt Geheimnisse'); // v1665
    const z = await this.zugang(owner, { name });
    let r: SshErgebnis;
    if (klasse === 'lesen' || nurMetadaten(b)) { // v1668 — Metadaten als root (test -x prüft sonst den Käfig-Benutzer)
      r = await this.lauf(owner, z, fernBefehl(b, true), timeoutMs);
      if (r.code !== 0 && /sudo: (a password is required|.*not allowed|.*may not run)/i.test(r.stderr)) r = await this.lauf(owner, z, b, timeoutMs);
    } else {
      const k = await this.kaefigBereit(owner, z);
      if (!k.ok) throw new Error(`nicht auf der Leseliste, Lese-Käfig nicht verfügbar (${k.grund})`);
      r = await this.lauf(owner, z, kaefigBefehl(kaefigText(befehl, b), z.benutzer, timeoutMs / 1000, this.kaefigStufe.get(z.id)), timeoutMs + 15_000); // v1722
    }
    if (r.code !== 0 && !r.stdout.trim()) throw new Error(`Exit ${r.code}: ${exitGrund('', schwaerze(r.stderr).text, 200)}`);
    // v1723 — streng (Change-Aktionen): Exit ≠ 0 ist ein Fehler, auch wenn Ausgabe kam (der Käfig mischt stderr in die Ausgabe)
    if (streng && r.code !== 0) throw new Error(`Exit ${r.code}: ${schwaerze(`${r.stdout}\n${r.stderr}`).text.trim().slice(-300)}`);
    return schwaerze(r.stdout).text;
  }

  /**
   * I4 (Spec Infrastruktur-Vorhaben) — Ausführung für den Change-Motor: die Owner-Freigabe des ganzen Changes (Fingerabdruck über
   * genau diesen Befehl) ersetzt die Einzelrückfrage. Nie-Befehle bleiben gesperrt; die Ausgabe wird geschwärzt. Nur aus dem Kern
   * aufrufbar, nicht als Skill-Aktion.
   */
  async ausfuehrenIntern(name: string, befehl: string, alsRoot: boolean, timeoutMs = 300_000): Promise<{ code: number; stdout: string; stderr: string }> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    const b = ausfuehrbarerBefehl(befehl);
    const z = await this.zugang(owner, { name });
    if (this.klasseFuer(z, b) === 'nie') throw new Error(`„${b.slice(0, 120)}“ ist nie erlaubt`);
    const r = await this.lauf(owner, z, this.befehlFuer(z, b, alsRoot), timeoutMs);
    this.deps.protokoll?.('I4 Fernzugriff ausgeführt (Change)', { name: z.name, befehl: b.slice(0, 200), code: r.code, root: alsRoot });
    return { code: r.code, stdout: schwaerze(r.stdout).text, stderr: schwaerze(r.stderr).text };
  }

  /**
   * I8c — festes PowerShell-Skript eines Kern-Bausteins (Active Directory) auf einem Windows-Zugang, Geheimnisse nur über die
   * Standardeingabe (nie in Befehlszeile oder Protokoll). Nur aus dem Kern aufrufbar; die Freigabe des Changes deckt den Baustein.
   */
  /**
   * PKI Etappe 3a — Selbsttest der Codesignatur auf einem Windows-Zugang (signiert auch bei ausgeschaltetem Schalter):
   * 1) signierte Probe hochladen, Status von außen lesen, ausführen (Marke in der Ausgabe);
   * 2) dieselbe Probe nach dem Signieren um ein Zeichen verändert hochladen: Status muss HashMismatch/NotSigned sein, die Datei wird
   *    entfernt und nicht ausgeführt. Die Probe gibt nur eine Marke aus.
   */
  async signaturSelbsttest(name: string): Promise<{ rechner: string; unveraendert: { status: string; ausgefuehrt: boolean }; veraendert: { status: string; abgewiesen: boolean; ausgefuehrt: boolean; entfernt: boolean } }> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    if (!this.deps.codesignatur || !this.deps.sftp) throw new Error('Codesignatur oder SFTP nicht verfügbar');
    const z = await this.zugang(owner, { name });
    if (z.system !== 'windows') throw new Error(`${name} ist kein Windows-Zugang`);
    const ziel = { id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel };
    const marke = `ALFRED-SIGNATUR-PROBE-${randomBytes(4).toString('hex')}`;
    const lauf = async (veraendern: boolean) => {
      const d = skriptDatei(`Write-Output '${marke}'; Write-Output $env:COMPUTERNAME`, randomBytes(8).toString('hex'));
      let s = await this.deps.codesignatur!.signiere(d.inhalt, true);
      if (s === null) throw new Error('Signieren lieferte nichts');
      if (veraendern) s = s.replace(marke, marke.replace('PROBE', 'PR0BE'));
      const h = await this.deps.sftp!(ziel, s, d.pfadSftp, 60_000);
      if (h.code !== 0) throw new Error(`Probe auf ${z.name} nicht abgelegt (SFTP Exit ${h.code})`);
      const pr = await this.lauf(owner, z, Codesignierer.pruefAusdruck(d.pfadWindows), 60_000);
      // nicht über bewerte(): der Test soll die Zähler des Betriebs nicht verfälschen
      const roh = pr.stdout.trim().split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop() ?? '';
      const status = SIGNATUR_STATUS.has(roh) ? roh : 'unbekannt';
      const abgewiesen = SIGNATUR_ABBRUCH.has(status);
      let ausgefuehrt = false; let rechner = '';
      if (!abgewiesen) { const r = await this.lauf(owner, z, d.befehl, 60_000); ausgefuehrt = r.stdout.includes(marke); rechner = r.stdout.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop() ?? ''; }
      else await this.lauf(owner, z, `Remove-Item -LiteralPath ${d.pfadWindows} -Force -ErrorAction SilentlyContinue`, 30_000);
      const rest = await this.lauf(owner, z, `Test-Path -LiteralPath ${d.pfadWindows}`, 30_000);
      return { status, abgewiesen, ausgefuehrt, entfernt: /False/i.test(rest.stdout), rechner };
    };
    const a = await lauf(false);
    const b = await lauf(true);
    this.deps.protokoll?.('Codesignatur-Selbsttest', { name: z.name, unveraendert: a.status, veraendert: b.status, abgewiesen: b.abgewiesen });
    return { rechner: a.rechner || z.name, unveraendert: { status: a.status, ausgefuehrt: a.ausgefuehrt }, veraendert: { status: b.status, abgewiesen: b.abgewiesen, ausgefuehrt: b.ausgefuehrt, entfernt: b.entfernt } };
  }

  async windowsSkript(name: string, befehl: string, eingabe: string | undefined, timeoutMs: number, zweck: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    const z = await this.zugang(owner, { name });
    if (z.system !== 'windows') throw new Error(`${name} ist kein Windows-Zugang`);
    let r: SshErgebnis;
    // v1823 — als Skriptdatei statt langer -EncodedCommand-Befehlszeile (Defender-Fehlalarm „ClickFix“, Owner-Entscheidung 12.11.)
    const skript = ausKodiertemBefehl(befehl);
    let datei: string | undefined;
    let sigStatus: string | undefined;
    if (skript !== null) {
      if (!this.deps.sftp) throw new Error('Skriptdatei-Übertragung (SFTP) nicht verfügbar');
      const gross = eingabe !== undefined && Buffer.byteLength(eingabe, 'utf8') > EINGABE_DATEI_AB;
      const d = skriptDatei(skript, randomBytes(8).toString('hex'), gross);
      const ziel = { id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel };
      if (gross && d.eingabe) {
        const he = await this.deps.sftp(ziel, eingabe!, d.eingabe.pfadSftp, Math.max(60_000, Math.min(timeoutMs, 600_000)));
        if (he.code !== 0) throw new Error(`Eingabe-Datei auf ${z.name} nicht abgelegt (SFTP Exit ${he.code}: ${schwaerze(he.stderr).text.trim().slice(-200)})`);
        eingabe = undefined;
      }
      // PKI Etappe 3a — signieren (Schalter aus: unverändert wie bisher)
      const signiert = this.deps.codesignatur ? await this.deps.codesignatur.signiere(d.inhalt) : null;
      const h = await this.deps.sftp(ziel, signiert ?? d.inhalt, d.pfadSftp, 60_000);
      if (h.hostSchluesselGeaendert) { await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt'); throw new Error(`Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt`); }
      if (h.code !== 0) throw new Error(`Skriptdatei auf ${z.name} nicht abgelegt (SFTP Exit ${h.code}: ${schwaerze(h.stderr).text.trim().slice(-200)})`);
      if (signiert !== null && this.deps.codesignatur) {
        // von außen prüfen, bevor das Skript startet (eine Prüfung im Skript selbst würde mit ausgetauscht)
        const pr = await this.lauf(owner, z, Codesignierer.pruefAusdruck(d.pfadWindows), 60_000);
        try { sigStatus = this.deps.codesignatur.bewerte(`${pr.stdout}`, z.name); }
        catch (err) {
          await this.lauf(owner, z, `Remove-Item -LiteralPath ${[d.pfadWindows, ...(d.eingabe ? [d.eingabe.pfadWindows] : [])].join(',')} -Force -ErrorAction SilentlyContinue`, 30_000).catch(() => undefined);
          throw err;
        }
      }
      befehl = d.befehl; datei = d.name;
    }
    if (eingabe !== undefined) {
      if (!this.deps.sshEingabe) throw new Error('Übergabe per Standardeingabe nicht verfügbar');
      // v1835 — Endmarke anhängen: Windows-OpenSSH reicht das Eingabeende nicht zuverlässig weiter (siehe kopf in windows-ad.ts)
      r = await this.deps.sshEingabe({ id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel }, befehl, `${eingabe}\nALFRED-ENDE\n`, timeoutMs);
    } else r = await this.lauf(owner, z, befehl, timeoutMs);
    this.deps.protokoll?.('I8c Windows-Baustein ausgeführt', { name: z.name, zweck, code: r.code, mitGeheimnis: eingabe !== undefined, ...(datei ? { skriptdatei: datei } : {}), ...(sigStatus ? { signatur: sigStatus } : {}) });
    return { code: r.code, stdout: schwaerze(r.stdout).text, stderr: schwaerze(r.stderr).text };
  }

  /** I4c — Pfad einer Geheimnis-Datei am Ziel-Host (tmpfs, nur root) */
  static readonly GEHEIM_PFAD = /^\/run\/alfred-g-[0-9a-f]{16}$/;

  /** I4c — Geheimnis per stdin in eine Datei (600, root) am Host schreiben; der Wert erscheint nie in einer Befehlszeile oder im Log. */
  async geheimDateiSchreiben(name: string, pfad: string, wert: string): Promise<void> {
    const owner = this.deps.owner();
    if (!owner || !this.deps.sshEingabe) throw new Error('Geheimnis-Übergabe nicht verfügbar');
    if (!FernzugriffSkill.GEHEIM_PFAD.test(pfad)) throw new Error('ungültiger Geheimnis-Pfad');
    const z = await this.zugang(owner, { name });
    const r = await this.deps.sshEingabe({ id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel }, fernBefehl(`sh -c 'umask 077; cat > ${pfad}'`, true), wert, 30_000);
    if (r.code !== 0) throw new Error(`Geheimnis-Datei nicht geschrieben (Exit ${r.code}: ${schwaerze(r.stderr).text.slice(-160)})`);
    this.deps.protokoll?.('I4c Geheimnis-Datei geschrieben', { name: z.name, pfad });
  }

  /**
   * v2059 — festes Skript eines Kern-Bausteins (Zertifikatsablage) als root auf einem Linux-Zugang; `eingabe` (z. B. ein privater
   * Schlüssel) nur über die Standardeingabe, nie in Befehlszeile oder Protokoll. Nur aus dem Kern aufrufbar, nicht als Skill-Aktion.
   */
  async rootBaustein(name: string, skript: string, zweck: string, eingabe?: string, timeoutMs = 60_000): Promise<{ code: number; stdout: string; stderr: string }> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    const z = await this.zugang(owner, { name });
    if (z.system === 'windows') throw new Error(`${z.name} ist kein Linux-Zugang`);
    const befehl = fernBefehl(skript, true);
    let r: SshErgebnis;
    if (eingabe === undefined) r = await this.lauf(owner, z, befehl, timeoutMs);
    else {
      if (!this.deps.sshEingabe) throw new Error('Übergabe per Standardeingabe nicht verfügbar');
      r = await this.deps.sshEingabe(this.sshZiel(z), befehl, eingabe, timeoutMs);
    }
    this.deps.protokoll?.('v2059 Baustein ausgeführt', { name: z.name, zweck, code: r.code, mitEingabe: eingabe !== undefined });
    return { code: r.code, stdout: r.stdout, stderr: schwaerze(r.stderr).text };
  }

  /** I4c — Geheimnis-Datei nach dem Schritt entfernen (Fehler werden gemeldet, nicht verschluckt). */
  async geheimDateiEntfernen(name: string, pfad: string): Promise<boolean> {
    const owner = this.deps.owner();
    if (!owner || !FernzugriffSkill.GEHEIM_PFAD.test(pfad)) return false;
    const z = await this.zugang(owner, { name });
    const r = await this.lauf(owner, z, fernBefehl(`rm -f ${pfad}`, true), 30_000);
    this.deps.protokoll?.('I4c Geheimnis-Datei entfernt', { name: z.name, pfad, ok: r.code === 0 });
    return r.code === 0;
  }

  /** Dokument-Vorlagen — Zielpfad der Dokumentablage (fester Wurzelordner, Segmente nur [\w.-], nie „.“/„..“) */
  static readonly ABLAGE_PFAD = /^\/srv\/alfred-dokumente(\/(?!\.+(\/|$))[\w.-]{1,120}){1,6}$/;

  /**
   * Dokument-Vorlagen — eine lokale Datei (Abnahme-/Testprotokoll, Rohlauf, PRUEFUNG.txt) in die Dokumentablage eines Linux-Zugangs
   * kopieren. Nur unter /srv/alfred-dokumente/; der Zugang muss aktiv sein (wartend/gesperrt → Fehler wie bei jedem Aufruf), Windows-Zugänge
   * nie. Fehler kommen als Ergebnis zurück, nie als Ausnahme — das Dokument selbst bleibt davon unberührt.
   */
  async ablageSenden(zugangName: string, zielPfad: string, lokalPfad: string): Promise<{ ok: boolean; fehler?: string }> {
    const owner = this.deps.owner();
    if (!owner) return { ok: false, fehler: 'Kein Owner bekannt.' };
    if (!this.deps.dateiSenden) return { ok: false, fehler: 'Dateiübertragung nicht verfügbar' };
    if (!FernzugriffSkill.ABLAGE_PFAD.test(zielPfad)) return { ok: false, fehler: `ungültiger Ablage-Pfad ${zielPfad}` };
    try {
      const z = await this.zugang(owner, { name: zugangName });
      if (z.system === 'windows') return { ok: false, fehler: `${z.name} ist kein Linux-Zugang` };
      const ordner = zielPfad.slice(0, zielPfad.lastIndexOf('/'));
      const r = await this.deps.dateiSenden(this.sshZiel(z), fernBefehl(`umask 077; mkdir -p ${ordner} && cat > ${zielPfad}`, true), lokalPfad, 300_000);
      if (r.hostSchluesselGeaendert) {
        await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt');
        await this.deps.repo.merkeErgebnis(owner, z.id, false, 'Host-Schlüssel hat sich geändert');
        this.deps.protokoll?.('v1539 Host-Schlüssel geändert — Zugang gesperrt', { name: z.name, host: z.host });
        return { ok: false, fehler: `Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt` };
      }
      await this.deps.repo.merkeErgebnis(owner, z.id, r.code === 0, r.code === 0 ? undefined : schwaerze(r.stderr).text.trim().split('\n').slice(-2).join(' '));
      this.deps.protokoll?.('Dokumentablage geschrieben', { name: z.name, pfad: zielPfad, code: r.code });
      return r.code === 0 ? { ok: true } : { ok: false, fehler: `Exit ${r.code}: ${schwaerze(r.stderr).text.trim().slice(-200)}` };
    } catch (err) {
      return { ok: false, fehler: (err as Error).message };
    }
  }

  // ── I6 — Daten übertragen ───────────────────────────────────────────────────────────────────────────────────
  private wege(owner: string): Wege<Fernzugang> {
    const ziel = (z: Fernzugang): SshZiel => ({ id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel });
    return {
      lauf: async (z, befehl, eingabe, timeoutMs, max) => {
        if (!this.deps.sshEingabe) throw new Error('SSH mit Eingabe nicht verfügbar');
        const r = await this.deps.sshEingabe(ziel(z), befehl, eingabe, timeoutMs, max);
        if (r.hostSchluesselGeaendert) { await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt'); throw new Error(`Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt`); }
        return { code: r.code, stdout: r.stdout, stderr: schwaerze(r.stderr).text };
      },
      strom: async (q, qb, qe, z, zb, o) => {
        if (!this.deps.sshStrom) throw new Error('Übertragung nicht verfügbar');
        const r = await this.deps.sshStrom(ziel(q), qb, qe, ziel(z), zb, o);
        if (r.hostSchluesselGeaendert) throw new Error('Host-Schlüssel hat sich geändert — Übertragung abgebrochen');
        return { ...r, stderrQuelle: schwaerze(r.stderrQuelle).text, stderrZiel: schwaerze(r.stderrZiel).text };
      },
      protokoll: (m, d) => this.deps.protokoll?.(m, d),
    };
  }

  private async kopieren(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    const q = await this.zugang(owner, { name: input.quelle });
    const z = await this.zugang(owner, { name: input.ziel });
    const w = this.wege(owner);
    const qPfad = typeof input.quelle_volume === 'string' && input.quelle_volume ? await volumePfad(w, q, input.quelle_volume, false) : input.quelle_pfad;
    const zPfad = typeof input.ziel_volume === 'string' && input.ziel_volume ? await volumePfad(w, z, input.ziel_volume, true) : input.ziel_pfad;
    const f = pruefePfad(qPfad, 'quelle') ?? pruefePfad(zPfad, 'ziel');
    if (f) return { success: false, error: f };
    if (q.id === z.id && (qPfad === zPfad || String(zPfad).startsWith(`${String(qPfad)}/`) || String(qPfad).startsWith(`${String(zPfad)}/`))) return { success: false, error: 'Quelle und Ziel überlappen' };
    const kbps = typeof input.kbps === 'number' && input.kbps > 0 ? input.kbps : undefined;
    const e = await kopiere(w, q, qPfad as string, z, zPfad as string, { loeschen: input.loeschen === true, pruefsumme: input.pruefsumme !== false, timeoutMs: this.timeoutLang(input), ...(kbps ? { kbps } : {}) });
    this.deps.protokoll?.('I6 kopiert', { quelle: `${q.name}:${String(qPfad)}`, ziel: `${z.name}:${String(zPfad)}`, ...e });
    const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
    const zeilen = [
      `${q.name}:${String(qPfad)} → ${z.name}:${String(zPfad)} in ${e.sekunden} s: ${e.neu} neu, ${e.geaendert} geändert, ${e.geloescht} am Ziel entfernt, ${mb(e.bytes)} übertragen${e.uebersprungen ? `, ${e.uebersprungen} Sonderdateien übersprungen` : ''}.`,
      `Danach noch abweichend: ${e.restUnterschiede}${e.restUnterschiede ? ' (bei laufendem Dienst normal — nach dem Stoppen erneut abgleichen)' : ''}.`,
      ...(e.summe ? [`Prüfsumme (${e.summe.dateien} Dateien): ${e.summe.gleich ? 'gleich' : `VERSCHIEDEN (Quelle ${e.summe.quelle.slice(0, 12)}…, Ziel ${e.summe.ziel.slice(0, 12)}…) — läuft die Quelle noch (Vorkopie), ist das zu erwarten: Vorkopie mit pruefsumme=false planen, die Prüfsumme gehört zur kalten Endkopie`}.`] : []),
    ];
    const ok = !e.summe || e.summe.gleich;
    return { success: ok, data: { ...e, quelle_pfad: qPfad, ziel_pfad: zPfad, gleich: e.summe?.gleich ?? null }, display: zeilen.join('\n'), ...(ok ? {} : { error: zeilen.join('\n') }) };
  }

  /**
   * v1865 — PKI-Lab (Owner 14.11.: vorhandene SQL-ISO kopieren): eine ISO-Datei von einem Windows-Zugang in den ISO-Speicher eines
   * Proxmox-Knotens (fest /var/lib/vz/template/iso). SHA-256 an der Quelle, nach dem Holen auf dem Server und am Ziel — erst bei
   * Gleichheit wird die Teildatei umbenannt. Gibt es die Datei mit gleichem Inhalt schon, nur Abnahme. Rückweg: proxmox delete_iso.
   */
  private async isoAblegen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.deps.sftpHolen || !this.deps.dateiSenden) return { success: false, error: 'Dateiübertragung (SFTP) nicht verfügbar' };
    const q = await this.zugang(owner, { name: input.quelle });
    const z = await this.zugang(owner, { name: input.ziel });
    if (q.system !== 'windows') return { success: false, error: `${q.name} ist kein Windows-Zugang` };
    if (z.system === 'windows') return { success: false, error: `${z.name} ist kein Linux-Zugang (Proxmox-Knoten)` };
    const qPfad = String(input.quelle_pfad);
    const name = typeof input.dateiname === 'string' && input.dateiname.trim() ? input.dateiname.trim() : qPfad.split('\\').pop()!;
    if (!ISO_NAME.test(name)) return { success: false, error: `ungültiger Dateiname „${name}“ (nur Buchstaben, Ziffern, . _ -; Endung .iso)` };
    const zielPfad = `${ISO_ORDNER}/${name}`, teil = `${ISO_ORDNER}/.alfred-${randomBytes(6).toString('hex')}.part`;
    const zz = (x: Fernzugang): SshZiel => ({ id: x.id, host: x.host, port: x.port, benutzer: x.benutzer, schluesselPfad: x.schluesselPfad, hostSchluessel: x.hostSchluessel });
    const t0 = Date.now();
    // 1. Quelle: Größe und SHA-256
    const qh = await this.lauf(owner, q, `$f = Get-Item -LiteralPath '${qPfad.replace(/'/g, "''")}' -ErrorAction Stop; [string]$f.Length + ' ' + (Get-FileHash -Algorithm SHA256 -LiteralPath $f.FullName).Hash`, 900_000);
    const qm = /(\d+)\s+([0-9A-Fa-f]{64})/.exec(qh.stdout);
    if (qh.code !== 0 || !qm) return { success: false, error: `Quelle ${q.name}:${qPfad} nicht lesbar (Exit ${qh.code}: ${schwaerze(qh.stderr).text.trim().slice(-200)})` };
    const bytes = Number(qm[1]), hash = qm[2]!.toLowerCase();
    const erwartet = typeof input.sha256 === 'string' && input.sha256.trim() ? input.sha256.trim().toLowerCase() : '';
    if (erwartet && erwartet !== hash) return { success: false, error: `SHA-256 der Quelle ${hash} statt erwartet ${erwartet}` };
    // 2. Ziel: schon da? Platz?
    const vor = await this.lauf(owner, z, fernBefehl(`sh -c 'test -e ${zielPfad} && sha256sum ${zielPfad} | cut -c1-64; df -B1 --output=avail ${ISO_ORDNER} | tail -1'`, true), 300_000);
    const zeilen = vor.stdout.trim().split('\n').map(x => x.trim()).filter(Boolean);
    const frei = Number(zeilen.at(-1) ?? 0), schon = zeilen.length > 1 ? zeilen[0]!.toLowerCase() : '';
    if (vor.code !== 0 || !Number.isFinite(frei) || frei <= 0) return { success: false, error: `Ziel ${z.name}:${ISO_ORDNER} nicht prüfbar (Exit ${vor.code}: ${schwaerze(vor.stderr).text.trim().slice(-200)})` };
    if (schon && schon !== hash) return { success: false, error: `${z.name}:${zielPfad} gibt es schon mit anderem Inhalt (${schon.slice(0, 16)}…) — nicht überschrieben` };
    if (schon === hash) return { success: true, data: { zustand: 'schon vorhanden', ziel: zielPfad, volid: `local:iso/${name}`, bytes, sha256: hash }, display: `✅ ISO_STORED ${z.name}:${zielPfad} (schon vorhanden, SHA-256 ${hash} = Quelle ${q.name}:${qPfad}, ${bytes} Bytes) — Volume local:iso/${name}` };
    if (frei < bytes * 1.1 + 1_073_741_824) return { success: false, error: `zu wenig Platz in ${z.name}:${ISO_ORDNER}: frei ${(frei / 1e9).toFixed(1)} GB, nötig ${(bytes / 1e9).toFixed(1)} GB + Reserve` };
    // 3. holen (Zwischendatei auf dem Server), prüfen
    const h = await this.deps.sftpHolen(zz(q), `/${qPfad.replace(/\\/g, '/')}`, this.timeoutLang(input));
    try {
      if (h.code !== 0) throw new Error(`Holen von ${q.name} gescheitert (SFTP Exit ${h.code}: ${schwaerze(h.stderr).text.trim().slice(-200)})`);
      const { createReadStream } = await import('node:fs');
      const { stat } = await import('node:fs/promises');
      const { createHash } = await import('node:crypto');
      const lokalBytes = (await stat(h.lokal)).size;
      const lokalHash = await new Promise<string>((ok, nein) => { const x = createHash('sha256'); createReadStream(h.lokal).on('data', d => x.update(d)).on('end', () => ok(x.digest('hex'))).on('error', nein); });
      if (lokalBytes !== bytes || lokalHash !== hash) throw new Error(`nach dem Holen abweichend: ${lokalBytes} Bytes / ${lokalHash.slice(0, 16)}… statt ${bytes} / ${hash.slice(0, 16)}…`);
      // 4. ans Ziel streamen, prüfen, erst dann umbenennen
      const s = await this.deps.dateiSenden(zz(z), fernBefehl(`sh -c 'umask 022; cat > ${teil}'`, true), h.lokal, this.timeoutLang(input));
      if (s.code !== 0) { await this.lauf(owner, z, fernBefehl(`rm -f ${teil}`, true), 60_000).catch(() => undefined); throw new Error(`Übertragung zu ${z.name} gescheitert (Exit ${s.code}: ${schwaerze(s.stderr).text.trim().slice(-200)})`); }
      const nach = await this.lauf(owner, z, fernBefehl(`sh -c 'stat -c %s ${teil}; sha256sum ${teil} | cut -c1-64'`, true), 900_000);
      const [zb, zh] = nach.stdout.trim().split('\n').map(x => x.trim());
      if (nach.code !== 0 || Number(zb) !== bytes || zh?.toLowerCase() !== hash) {
        await this.lauf(owner, z, fernBefehl(`rm -f ${teil}`, true), 60_000).catch(() => undefined);
        throw new Error(`am Ziel abweichend (${zb ?? '—'} Bytes / ${(zh ?? '—').slice(0, 16)}…) — Teildatei entfernt`);
      }
      const mv = await this.lauf(owner, z, fernBefehl(`mv -n ${teil} ${zielPfad}`, true), 60_000);
      if (mv.code !== 0) { await this.lauf(owner, z, fernBefehl(`rm -f ${teil}`, true), 60_000).catch(() => undefined); throw new Error(`Umbenennen gescheitert (Exit ${mv.code}: ${schwaerze(mv.stderr).text.trim().slice(-200)})`); }
    } finally {
      const { rm } = await import('node:fs/promises');
      await rm(h.lokal, { force: true }).catch(() => undefined);
    }
    const sek = Math.round((Date.now() - t0) / 1000);
    this.deps.protokoll?.('v1865 ISO abgelegt', { quelle: `${q.name}:${qPfad}`, ziel: `${z.name}:${zielPfad}`, bytes, sha256: hash, sekunden: sek });
    return { success: true, data: { zustand: 'abgelegt', ziel: zielPfad, volid: `local:iso/${name}`, bytes, sha256: hash, sekunden: sek }, display: `✅ ISO_STORED ${q.name}:${qPfad} → ${z.name}:${zielPfad} in ${sek} s (${bytes} Bytes, SHA-256 ${hash} an Quelle, Server und Ziel gleich) — Volume local:iso/${name}; Rückweg proxmox delete_iso` };
  }

  /**
   * v2003 — Datei aus dem Übergabeordner des Servers auf einen Linux-Zugang: lokal nur eine reguläre Datei direkt im Ordner (kein Link),
   * SHA-256 lokal = erwartet, dann in eine Teildatei im Zielordner streamen, Größe + SHA-256 am Ziel nachlesen, erst danach umbenennen
   * (mv -n, nie überschreiben). Gibt es die Datei mit gleichem Inhalt schon, nur Abnahme; mit anderem Inhalt Abbruch.
   * Rückweg: fernzugriff ausfuehren „rm -f <pfad>“.
   */
  private async dateiAblegen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.deps.dateiSenden || !this.deps.uebergabeOrdner) return { success: false, error: 'Dateiübertragung (Übergabeordner) nicht verfügbar' };
    const fehler = dateiAblegenFehler(input);
    if (fehler) return { success: false, error: fehler };
    const z = await this.zugang(owner, { name: input.ziel });
    if (z.system === 'windows') return { success: false, error: `${z.name} ist kein Linux-Zugang` };
    const name = String(input.datei), ordner = String(input.ziel_pfad), erwartet = String(input.sha256).toLowerCase();
    const zielPfad = `${ordner}/${name}`, teil = `${ordner}/.alfred-${randomBytes(6).toString('hex')}.part`;
    const { lstat, realpath } = await import('node:fs/promises');
    const { createReadStream } = await import('node:fs');
    const { createHash } = await import('node:crypto');
    const pfad = await import('node:path');
    const lokal = pfad.join(this.deps.uebergabeOrdner, name);
    // 1. lokal: reguläre Datei direkt im Übergabeordner, Hash wie erwartet
    const st = await lstat(lokal).catch(() => null);
    if (!st || !st.isFile()) return { success: false, error: `${name} liegt nicht als reguläre Datei im Übergabeordner ${this.deps.uebergabeOrdner}` };
    if (pfad.dirname(await realpath(lokal)) !== await realpath(this.deps.uebergabeOrdner)) return { success: false, error: `${name} liegt nicht direkt im Übergabeordner` };
    const bytes = st.size;
    const hash = await new Promise<string>((ok, nein) => { const x = createHash('sha256'); createReadStream(lokal).on('data', d => x.update(d)).on('end', () => ok(x.digest('hex'))).on('error', nein); });
    if (hash !== erwartet) return { success: false, error: `SHA-256 von ${name} ist ${hash} statt erwartet ${erwartet} — nichts übertragen` };
    const t0 = Date.now();
    // 2. Ziel: Ordner anlegen, schon da? Platz?
    const vor = await this.lauf(owner, z, fernBefehl(`sh -c 'umask 022; mkdir -p ${ordner} && { test -e ${zielPfad} && sha256sum ${zielPfad} | cut -c1-64; df -B1 --output=avail ${ordner} | tail -1; }'`, true), 300_000);
    const zeilen = vor.stdout.trim().split('\n').map(x => x.trim()).filter(Boolean);
    const frei = Number(zeilen.at(-1) ?? 0), schon = zeilen.length > 1 ? zeilen[0]!.toLowerCase() : '';
    if (vor.code !== 0 || !Number.isFinite(frei) || frei <= 0) return { success: false, error: `Ziel ${z.name}:${ordner} nicht prüfbar (Exit ${vor.code}: ${schwaerze(vor.stderr).text.trim().slice(-200)})` };
    if (schon && schon !== hash) return { success: false, error: `${z.name}:${zielPfad} gibt es schon mit anderem Inhalt (${schon.slice(0, 16)}…) — nicht überschrieben` };
    if (schon === hash) return { success: true, data: { zustand: 'schon vorhanden', pfad: zielPfad, bytes, sha256: hash }, display: `✅ DATEI_ABGELEGT ${z.name}:${zielPfad} (schon vorhanden, SHA-256 ${hash}, ${bytes} Bytes)` };
    if (frei < bytes * 1.1 + 104_857_600) return { success: false, error: `zu wenig Platz in ${z.name}:${ordner}: frei ${(frei / 1e6).toFixed(0)} MB, nötig ${(bytes / 1e6).toFixed(0)} MB + Reserve` };
    // 3. in eine Teildatei streamen, nachlesen, erst dann umbenennen
    const weg = () => this.lauf(owner, z, fernBefehl(`rm -f ${teil}`, true), 60_000).catch(() => undefined);
    const s = await this.deps.dateiSenden(this.sshZiel(z), fernBefehl(`sh -c 'umask 022; cat > ${teil}'`, true), lokal, this.timeoutLang(input));
    if (s.hostSchluesselGeaendert) { await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt'); return { success: false, error: `Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt` }; }
    if (s.code !== 0) { await weg(); return { success: false, error: `Übertragung zu ${z.name} gescheitert (Exit ${s.code}: ${schwaerze(s.stderr).text.trim().slice(-200)})` }; }
    const nach = await this.lauf(owner, z, fernBefehl(`sh -c 'stat -c %s ${teil}; sha256sum ${teil} | cut -c1-64'`, true), 300_000);
    const [zb, zh] = nach.stdout.trim().split('\n').map(x => x.trim());
    if (nach.code !== 0 || Number(zb) !== bytes || zh?.toLowerCase() !== hash) { await weg(); return { success: false, error: `am Ziel abweichend (${zb ?? '—'} Bytes / ${(zh ?? '—').slice(0, 16)}…) — Teildatei entfernt` }; }
    const mv = await this.lauf(owner, z, fernBefehl(`mv -n ${teil} ${zielPfad}`, true), 60_000);
    const pr = await this.lauf(owner, z, fernBefehl(`sh -c 'test ! -e ${teil} && sha256sum ${zielPfad} | cut -c1-64'`, true), 300_000);
    if (mv.code !== 0 || pr.code !== 0 || pr.stdout.trim().toLowerCase() !== hash) { await weg(); return { success: false, error: `Umbenennen nach ${zielPfad} nicht belegt (Exit ${mv.code}/${pr.code}) — Teildatei entfernt` }; }
    const sek = Math.round((Date.now() - t0) / 1000);
    this.deps.protokoll?.('v2003 Datei abgelegt', { datei: name, ziel: `${z.name}:${zielPfad}`, bytes, sha256: hash, sekunden: sek });
    return { success: true, data: { zustand: 'abgelegt', pfad: zielPfad, bytes, sha256: hash, sekunden: sek }, display: `✅ DATEI_ABGELEGT ${name} → ${z.name}:${zielPfad} in ${sek} s (${bytes} Bytes, SHA-256 ${hash} lokal und am Ziel gleich); Rückweg fernzugriff ausfuehren „rm -f ${zielPfad}“` };
  }

  private async datenbankKopieren(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    const q = await this.zugang(owner, { name: input.quelle });
    const z = await this.zugang(owner, { name: input.ziel });
    const kbps = typeof input.kbps === 'number' && input.kbps > 0 ? input.kbps : undefined;
    const e = await kopiereDatenbank(this.wege(owner), q, String(input.quelle_container ?? ''), z, String(input.ziel_container ?? ''), String(input.datenbank ?? ''), String(input.db_benutzer ?? ''), { timeoutMs: this.timeoutLang(input), ...(kbps ? { kbps } : {}) });
    this.deps.protokoll?.('I6 Datenbank kopiert', { quelle: q.name, ziel: z.name, datenbank: input.datenbank, bytes: e.bytes, tabellen: e.tabellen, zeilen: e.zeilen, abweichungen: e.abweichungen.length });
    const text = `PostgreSQL ${String(input.datenbank)}: ${q.name}/${String(input.quelle_container)} → ${z.name}/${String(input.ziel_container)} in ${e.sekunden} s (${(e.bytes / 1024 / 1024).toFixed(1)} MB Dump). ${e.tabellen} Tabellen, ${e.zeilen} Zeilen; ${e.abweichungen.length ? `Abweichungen: ${e.abweichungen.slice(0, 10).join('; ')}` : 'Zeilenzahl je Tabelle gleich'}.`;
    return { success: e.abweichungen.length === 0, data: e, display: text, ...(e.abweichungen.length ? { error: text } : {}) };
  }

  /** v1636 — festes, nur lesendes Inventar einer Datenbank im Container (PostgreSQL/Redis) mit Fingerabdruck für Vorher/Nachher */
  /** v1658 — lokal gebautes Image unverändert in die eigene Registry (Token nur über stdin, temporäre Docker-Konfiguration) */
  private async imageHochladen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.deps.registry || !this.deps.sshEingabe) return { success: false, error: 'Registry nicht eingerichtet (forge.gitlab fehlt)' };
    const lokal = String(input.image ?? '').trim(), ziel = String(input.registry_ziel ?? '').trim();
    if (!lokaleReferenz(lokal)) return { success: false, error: 'image: lokales Image als Name[:Tag] oder sha256:… angeben' };
    const reg = await this.deps.registry();
    const zr = zielReferenz(reg.server, ziel);
    if ('fehler' in zr) return { success: false, error: zr.fehler };
    const z = await this.zugang(owner, { name: input.name });
    const r = await this.deps.sshEingabe(this.sshZiel(z), fernBefehl(hochladenBefehl(reg, lokal, ziel), true), reg.token, this.timeoutLang(input));
    const digest = ausgabeWert(r.stdout, 'DIGEST');
    this.deps.protokoll?.('v1658 Image hochgeladen', { name: z.name, image: lokal, ziel, code: r.code, digest });
    if (r.code !== 0 || !digest) return { success: false, error: `Hochladen gescheitert (Exit ${r.code}): ${schwaerze(r.stderr || r.stdout).text.trim().slice(-300)}` };
    return { success: true, data: { digest, referenz: `${ziel.slice(0, ziel.lastIndexOf(':'))}@${digest}`, ziel }, display: `${lokal} von ${z.name} unverändert hochgeladen: ${ziel} → ${digest}` };
  }

  /** v1658 — genau das Image mit diesem Digest am Host holen und den Digest prüfen */
  private async imageHolen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.deps.registry || !this.deps.sshEingabe) return { success: false, error: 'Registry nicht eingerichtet (forge.gitlab fehlt)' };
    const ref = String(input.image ?? '').trim();
    const reg = await this.deps.registry();
    const hr = holReferenz(reg.server, ref);
    if ('fehler' in hr) return { success: false, error: hr.fehler };
    const z = await this.zugang(owner, { name: input.name });
    // v1660 — öffentliche Images ohne Anmeldung: der Token geht dann gar nicht erst zum Host
    const r = await this.deps.sshEingabe(this.sshZiel(z), fernBefehl(holenBefehl(reg, ref, hr.digest, hr.eigene), true), hr.eigene ? reg.token : '', this.timeoutLang(input));
    const imageId = ausgabeWert(r.stdout, 'IMAGE_ID');
    this.deps.protokoll?.('v1658 Image geholt', { name: z.name, image: ref, code: r.code, imageId });
    if (r.code !== 0 || !imageId) return { success: false, error: `Holen gescheitert (Exit ${r.code}): ${schwaerze(r.stderr || r.stdout).text.trim().slice(-300)}` };
    return { success: true, data: { image_id: imageId, digest: hr.digest, image: ref }, display: `${ref} auf ${z.name} geholt, Digest geprüft (Image ${imageId.slice(0, 19)}…)` };
  }

  private sshZiel(z: Fernzugang): SshZiel {
    return { id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel };
  }

  private async datenbankInventarAktion(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    const z = await this.zugang(owner, { name: input.name });
    const art = input.art === 'redis' ? 'redis' : input.art === 'postgres' ? 'postgres' : input.art === 'mysql' || input.art === 'mariadb' ? 'mysql' : input.art === 'sqlite' ? 'sqlite' : undefined;
    if (!art) return { success: false, error: 'art: postgres, mysql (auch MariaDB), redis oder sqlite' };
    // v1663 — SQLite: Datei auf dem Host (pfad) statt Container
    const inv = art === 'sqlite' ? await sqliteInventar(this.wege(owner), z, String(input.pfad ?? '')) : await datenbankInventar(this.wege(owner), z, String(input.container ?? ''), art, art === 'postgres' && typeof input.datenbank === 'string' && input.datenbank.trim() ? input.datenbank.trim() : undefined);
    this.deps.protokoll?.('v1636 Datenbank-Inventar', { zugang: z.name, container: input.container, art, version: inv.version, datenbanken: inv.datenbanken.length, fingerabdruck: inv.fingerabdruck.slice(0, 16) });
    const zeilen = inv.datenbanken.map(d => `- ${d.name}${d.bytes !== undefined ? ` ${(d.bytes / 1024 / 1024).toFixed(1)} MB` : ''}${d.tabellen !== undefined ? `, ${d.tabellen} Tabellen, ${d.zeilen} Zeilen` : ''}${d.schluessel !== undefined ? `, ${d.schluessel} Schlüssel` : ''}${d.encoding ? `, ${d.encoding} collate=${d.collate} ctype=${d.ctype}` : ''}`);
    const display = [`${art === 'postgres' ? 'PostgreSQL' : art === 'mysql' ? 'MySQL/MariaDB' : art === 'sqlite' ? 'SQLite' : 'Redis'} ${inv.version} in ${art === 'sqlite' ? String(input.pfad) : String(input.container)} auf ${z.name}`, ...(inv.hinweis ? [`- ${inv.hinweis}`] : []), ...(inv.integritaet ? [`- Integrität: ${inv.integritaet}`] : []), ...(zeilen.length ? zeilen : ['- keine Datenbanken/Schlüssel']), ...(inv.rollen.length ? [`Rollen: ${inv.rollen.join(', ')}`] : []), `Fingerabdruck: ${inv.fingerabdruck}`].join('\n');
    return { success: true, data: inv, display };
  }

  /** E4-G — Datei mit Geheimnissen (.env o. ä.) als root lesen und direkt in den Tresor legen; Antwort nur Name und Größe */
  private async geheimUebernehmen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    if (!this.deps.tresorSetzen) return { success: false, error: 'Tresor nicht verfügbar' };
    // v1638 — „quelle“ wie bei kopieren als Zugang zulassen
    const z = await this.zugang(owner, { name: input.name ?? input.quelle });
    const pfad = input.pfad;
    if (typeof pfad !== 'string' || !/^\/[A-Za-z0-9._@+\/-]+$/.test(pfad) || pfad.split('/').includes('..')) return { success: false, error: 'pfad: absoluter Dateipfad' };
    if (!gueltigerName(input.tresor_name) || !/^[a-z0-9][\w.-]{1,60}$/.test(input.tresor_name)) return { success: false, error: 'tresor_name: Kleinbuchstaben, Ziffern, . _ - (2–61 Zeichen)' };
    const r = await this.wege(owner).lauf(z, fernBefehl(`cat -- '${pfad}'`, true), '', 30_000, 64 * 1024);
    if (r.code !== 0) return { success: false, error: `${pfad} auf ${z.name} nicht lesbar (Exit ${r.code})` };
    if (!r.stdout.length) return { success: false, error: `${pfad} ist leer` };
    // v1645 — nie abgeschnitten speichern: das Einlesen endet bei 64 KiB
    if (Buffer.byteLength(r.stdout) >= 64 * 1024 - 1) return { success: false, error: `${pfad} ist zu groß für den Tresor (höchstens 64 KiB) — nicht übernommen` };
    await this.deps.tresorSetzen(input.tresor_name, r.stdout, `${z.name}:${pfad}`, typeof input.zweck === 'string' ? input.zweck.slice(0, 200) : undefined);
    this.deps.protokoll?.('I6 Geheimnis in den Tresor übernommen', { zugang: z.name, pfad, tresor: input.tresor_name, bytes: Buffer.byteLength(r.stdout) });
    // Pilot cf82f3f2: eine eigens exportierte Datei (z. B. Umgebung eines Containers) gleich wieder entfernen — nur unter /root/ oder /tmp/
    if (input.quelle_entfernen === true) {
      if (!/^\/(root|tmp)\/[A-Za-z0-9._@+-]+$/.test(pfad)) return { success: false, error: `quelle_entfernen nur für Dateien direkt unter /root/ oder /tmp/ — ${pfad} bleibt (Tresor-Eintrag ist angelegt)` };
      const rm = await this.wege(owner).lauf(z, fernBefehl(`rm -f -- '${pfad}' && test ! -e '${pfad}'`, true), '', 30_000);
      if (rm.code !== 0) return { success: false, error: `Tresor-Eintrag angelegt, aber ${pfad} auf ${z.name} nicht entfernt (Exit ${rm.code})` };
    }
    return { success: true, data: { tresor_name: input.tresor_name, bytes: Buffer.byteLength(r.stdout), herkunft: `${z.name}:${pfad}` }, display: `${pfad} von ${z.name} als Tresor-Eintrag „${input.tresor_name}“ übernommen (${Buffer.byteLength(r.stdout)} Bytes; Inhalt bleibt am Server)${input.quelle_entfernen === true ? '; Datei an der Quelle entfernt' : ''}.` };
  }

  /** I6 — Übertragungen dürfen lange dauern (Standard 1 h, höchstens 4 h) */
  private timeoutLang(input: Record<string, unknown>): number {
    const s = typeof input.timeout_s === 'number' ? input.timeout_s : 3600;
    return Math.min(Math.max(s, 60), 4 * 3600) * 1000;
  }

  /** I5 — Snippet-Pfad am Proxmox-Knoten (nur Cloud-Init-Snippets von Alfred) */
  static readonly SNIPPET_PFAD = /^\/(var\/lib\/vz|mnt\/pve\/[\w-]+)\/snippets\/alfred-\d{3,9}-user\.yaml$/;

  /** I5 — Cloud-Init-Snippet (enthält den privaten Host-Schlüssel der neuen VM) per stdin als root mit Rechten 600 schreiben */
  async snippetSchreiben(knoten: string, pfad: string, inhalt: string): Promise<void> {
    const owner = this.deps.owner();
    if (!FernzugriffSkill.SNIPPET_PFAD.test(pfad)) throw new Error('ungültiger Snippet-Pfad');
    if (!owner || !this.deps.sshEingabe) throw new Error('Snippet-Übergabe nicht verfügbar');
    const z = await this.zugang(owner, { name: knoten });
    const r = await this.deps.sshEingabe({ id: z.id, host: z.host, port: z.port, benutzer: z.benutzer, schluesselPfad: z.schluesselPfad, hostSchluessel: z.hostSchluessel }, fernBefehl(`sh -c 'umask 077; cat > ${pfad}'`, true), inhalt, 30_000);
    if (r.code !== 0) throw new Error(`Snippet nicht geschrieben (Exit ${r.code}: ${schwaerze(r.stderr).text.slice(-160)})`);
    this.deps.protokoll?.('I5 Snippet geschrieben', { name: z.name, pfad });
  }

  /**
   * I8a — festes Skript der Windows-Fabrik als root am Proxmox-Knoten, Eingabe (JSON) über stdin. Nur Skripte aus dem Code
   * (die Verdrahtung wählt sie über einen Namen aus), nie Modelltext; gilt nur für Knoten mit Fernzugang.
   */
  async knotenSkript(knoten: string, skript: string, eingabe: string, timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
    const owner = this.deps.owner();
    if (!owner || !this.deps.sshEingabe) throw new Error('Knoten-Skript nicht verfügbar');
    const z = await this.zugang(owner, { name: knoten });
    const r = await this.deps.sshEingabe(this.sshZiel(z), fernBefehl(skript, true), eingabe, timeoutMs);
    this.deps.protokoll?.('I8a Knoten-Skript', { name: z.name, code: r.code });
    return { code: r.code, stdout: r.stdout, stderr: schwaerze(r.stderr).text };
  }

  /**
   * I8e Paket 1 — Bausteinskript als root auf einem Linux-Zugang. Nur registrierte Bausteine (linux-bausteine.ts): der Aufrufer nennt
   * Schlüssel und typisierte Parameter, das Skript baut der registrierte Erzeuger — nie freier Text. Weder Skripttext noch Eingabe stehen
   * je in einer Befehlszeile (ps, sudo-Log, Protokoll):
   *  1) `sudo -n sh -c 'umask 077; cat > /run/alfred-s-<16hex>.sh'` — Skript über stdin, Datei root:root 0600 auf tmpfs. Gleiches
   *     Muster wie geheimDateiSchreiben (I4c, live erprobt); `install /dev/stdin` hängt vom Zeichengerät-Verhalten unter sudo ab und
   *     bringt nichts dazu (ausgeführt wird per `bash <datei>`, ein Ausführrecht ist nicht nötig).
   *  2) `sudo -n timeout --kill-after=15s <N>s bash /run/alfred-s-<hex>.sh` — Zeitgrenze am Host (N = Gesamtzeit − 20 s, mind. 30 s),
   *     damit ein abgerissener Lauf nicht weiterläuft; `eingabe` (eine Zeile, meist JSON mit Geheimnissen) über stdin.
   * Fester Kopf: Selbstlöschung (trap EXIT und sofortiges rm — bash liest die geöffnete Datei weiter), erste stdin-Zeile in die nicht
   * exportierte Variable ALFRED_EINGABE, danach `exec </dev/null` (kein Kindprozess liest die Eingabe). Bei Fehler, Zeitüberschreitung
   * oder Abbruch wird die Datei zusätzlich von außen entfernt. Jeder Wert der Eingabe (≥ 6 Zeichen) wird in stdout, stderr und im
   * gemerkten Fehlertext wörtlich geschwärzt, danach die allgemeine Schwärzung.
   */
  async linuxSkript(name: string, baustein: string, parameter: unknown, eingabe: string | undefined, timeoutMs: number, zweck: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    if (!this.deps.sshEingabe) throw new Error('Übergabe per Standardeingabe nicht verfügbar');
    const skript = linuxBausteinSkript(baustein, parameter);
    if (eingabe !== undefined && /[\r\n]/.test(eingabe)) throw new Error('Eingabe eines Linux-Bausteins muss eine Zeile sein (JSON)');
    const z = await this.zugang(owner, { name });
    if (z.system === 'windows') throw new Error(`${name} ist kein Linux-Zugang`);
    const datei = `/run/alfred-s-${randomBytes(8).toString('hex')}.sh`;
    const ziel = this.sshZiel(z);
    const werte = eingabeWerte(eingabe);
    const sauber = (t: string) => schwaerze(werte.reduce((a, w) => a.split(w).join('[geschwärzt]'), t)).text;
    const pruefeSchluessel = async (r: SshErgebnis) => {
      if (!r.hostSchluesselGeaendert) return;
      await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt');
      await this.deps.repo.merkeErgebnis(owner, z.id, false, 'Host-Schlüssel hat sich geändert');
      this.deps.protokoll?.('v1539 Host-Schlüssel geändert — Zugang gesperrt', { name: z.name, host: z.host });
      throw new Error(`Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt`);
    };
    const aufraeumen = async () => { await this.deps.ssh(ziel, fernBefehl(`rm -f -- ${datei}`, true), 30_000).catch(() => undefined); };
    const inhalt = `#!/bin/bash\ntrap 'rm -f -- ${datei}' EXIT\nrm -f -- ${datei}\nALFRED_EINGABE=''\nIFS= read -r ALFRED_EINGABE || true\nexec </dev/null\n${skript}`;
    const grenze = Math.max(30, Math.floor(timeoutMs / 1000) - 20);
    let r: SshErgebnis;
    try {
      const h = await this.deps.sshEingabe(ziel, fernBefehl(`umask 077; cat > ${datei}`, true), inhalt, 60_000);
      await pruefeSchluessel(h);
      if (h.code !== 0) throw new Error(`Skriptdatei auf ${z.name} nicht abgelegt (Exit ${h.code}: ${schwaerze(h.stderr).text.trim().slice(-200)})`);
      r = await this.deps.sshEingabe(ziel, fernBefehl(`timeout --kill-after=15s ${grenze}s bash ${datei}`, true), eingabe === undefined ? '' : `${eingabe}\n`, timeoutMs);
      await pruefeSchluessel(r);
    } catch (err) {
      if (!/Zugang gesperrt/.test((err as Error).message)) await aufraeumen();
      throw new Error(sauber((err as Error).message));
    }
    if (r.code !== 0) await aufraeumen();
    const stdout = sauber(r.stdout), stderr = sauber(r.stderr);
    await this.deps.repo.merkeErgebnis(owner, z.id, r.code === 0, r.code === 0 ? undefined : stderr.trim().split('\n').slice(-2).join(' '));
    this.deps.protokoll?.('I8e Linux-Baustein ausgeführt', { name: z.name, baustein, zweck, code: r.code, mitGeheimnis: eingabe !== undefined, skriptdatei: datei });
    return { code: r.code, stdout, stderr };
  }

  /**
   * v2040 — Stückliste (SBOM) am Host erzeugen: Trivy-Programm in einen Wegwerf-Ordner streamen, festes Skript ausführen (sbom.ts prüft
   * dort Prüfsumme, Platz und Arbeitsspeicher), Ordner in jedem Fall entfernen. Nur aus dem Kern aufrufbar, kein freier Text. Die
   * Ausgabe geht nicht an das Modell; sie ist per Prüfsumme gesichert und wird deshalb nicht geschwärzt.
   */
  async sbomErzeugen(name: string, programm: string, auftrag: SbomAuftrag): Promise<SbomErgebnis> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    if (!this.deps.sshEingabe || !this.deps.dateiSenden) throw new Error('Übertragung nicht verfügbar');
    const z = await this.zugang(owner, { name });
    if (z.system === 'windows') throw new Error(`${name} ist kein Linux-Zugang`);
    const ordner = `/var/tmp/alfred-trivy-${randomBytes(8).toString('hex')}`;
    const ziel = this.sshZiel(z);
    const skript = sbomSkript(ordner, auftrag);
    const pruefe = async (r: SshErgebnis) => {
      if (!r.hostSchluesselGeaendert) return;
      await this.deps.repo.setzeStatus(owner, z.id, 'gesperrt');
      await this.deps.repo.merkeErgebnis(owner, z.id, false, 'Host-Schlüssel hat sich geändert');
      throw new Error(`Host-Schlüssel von ${z.name} hat sich geändert — Zugang gesperrt`);
    };
    let gesperrt = false;
    try {
      const s = await this.deps.dateiSenden(ziel, fernBefehl(sbomAblegeBefehl(ordner), true), programm, 600_000);
      await pruefe(s).catch(e => { gesperrt = true; throw e; });
      if (s.code !== 0) throw new Error(`Scan-Programm nicht übertragen (Exit ${s.code}: ${schwaerze(s.stderr).text.trim().slice(-160)})`);
      const r = await this.deps.sshEingabe(ziel, fernBefehl('timeout --kill-after=15s 1800s bash -s', true), skript, 1_830_000, 64 * 1024 * 1024);
      await pruefe(r).catch(e => { gesperrt = true; throw e; });
      this.deps.protokoll?.('v2040 Stückliste am Host', { name: z.name, art: auftrag.art, ...(auftrag.art === 'image' ? { container: auftrag.container } : {}), code: r.code, bytes: r.stdout.length });
      if (r.code !== 0 && !/^FEHLER /m.test(r.stdout)) throw new Error(`Exit ${r.code}: ${schwaerze(r.stderr).text.trim().slice(-160)}`);
      return leseSbomAusgabe(r.stdout);
    } finally {
      if (!gesperrt) await this.deps.ssh(ziel, fernBefehl(sbomAufraeumBefehl(ordner), true), 30_000).catch(() => undefined);
    }
  }

  async snippetEntfernen(knoten: string, pfad: string): Promise<boolean> {
    const owner = this.deps.owner();
    if (!owner || !FernzugriffSkill.SNIPPET_PFAD.test(pfad)) return false;
    const z = await this.zugang(owner, { name: knoten });
    const r = await this.lauf(owner, z, fernBefehl(`rm -f ${pfad}`, true), 30_000);
    this.deps.protokoll?.('I5 Snippet entfernt', { name: z.name, pfad, ok: r.code === 0 });
    if (r.code !== 0) throw new Error(`Snippet ${pfad} auf ${knoten} nicht entfernt (Exit ${r.code})`);
    return true;
  }

  /** I5 — Zugang einer von Alfred angelegten VM: Host-Schlüssel ist bekannt (selbst erzeugt), daher ohne Keyscan und ohne Rückfrage aktiv. */
  async zugangBereitstellen(e: { name: string; host: string; hostSchluessel: string; cmdbAssetId?: string; benutzer?: string; system?: 'linux' | 'windows' }): Promise<Fernzugang> {
    const owner = this.deps.owner();
    if (!owner) throw new Error('Kein Owner bekannt.');
    if (!/^[\w.-]{1,64}$/.test(e.name) || !gueltigerHost(e.host)) throw new Error('ungültiger Name oder Host');
    const benutzer = e.benutzer ?? 'alfred';
    if (!gueltigerBenutzer(benutzer)) throw new Error('ungültiger Benutzer');
    if (await this.deps.repo.finde(owner, e.name)) throw new Error(`Fernzugang „${e.name}“ gibt es schon`);
    const schluessel = leseKeyscan(`${e.host} ${e.hostSchluessel}`);
    if (schluessel.length !== 1) throw new Error('Host-Schlüssel nicht lesbar');
    const k = await this.deps.schluessel();
    const z = await this.deps.repo.speichere(owner, { name: e.name, host: e.host, port: 22, benutzer, schluesselPfad: k.pfad, hostSchluessel: knownHostsZeilen(e.host, 22, schluessel), fingerabdruck: `${schluessel[0]!.typ} ${schluessel[0]!.fingerabdruck}`, ...(e.cmdbAssetId ? { cmdbAssetId: e.cmdbAssetId } : {}), status: 'aktiv', ...(e.system === 'windows' ? { system: 'windows' as const } : {}) });
    if (this.deps.repo.setzeKaefig) { const k = e.system === 'windows' ? 'aus' : 'ungeprueft'; await this.deps.repo.setzeKaefig(owner, z.id, k); z.kaefig = k; }
    if (e.cmdbAssetId) await this.deps.cmdbMarkiere?.(e.cmdbAssetId, { name: z.name, benutzer, port: 22 }).catch(() => undefined);
    this.deps.protokoll?.('I5 Fernzugang mit eigenem Host-Schlüssel angelegt', { name: z.name, host: e.host, fingerabdruck: z.fingerabdruck });
    this.deps.beiAenderung?.();
    return z;
  }

  /** I5 — Käfig des Zugangs prüfen (Selbsttest) — nach der Bereitstellung, damit Lesebefehle ohne Rückfrage gekapselt laufen */
  async kaefigVorbereiten(name: string): Promise<{ ok: boolean; grund: string }> {
    const owner = this.deps.owner();
    if (!owner) return { ok: false, grund: 'kein Owner' };
    return this.kaefigBereit(owner, await this.zugang(owner, { name }));
  }

  /** I5 — Zugang einer entfernten VM abmelden (nur wenn Name und Host passen) */
  async zugangAbmelden(name: string, host?: string): Promise<boolean> {
    const owner = this.deps.owner();
    if (!owner) return false;
    const z = await this.deps.repo.finde(owner, name);
    if (!z || (host && z.host !== host)) return false;
    if (z.cmdbAssetId) await this.deps.cmdbMarkiere?.(z.cmdbAssetId, null).catch(() => undefined);
    const ok = await this.deps.repo.entferne(owner, z.id);
    this.deps.protokoll?.('I5 Fernzugang abgemeldet', { name, host: z.host, ok });
    this.deps.beiAenderung?.();
    return ok;
  }

  /** I1 — aktive Zugänge (Name, Host, CMDB-Verweis) für die Sammler. */
  async aktiveZugaenge(): Promise<Array<{ name: string; host: string; cmdbAssetId?: string; system?: 'linux' | 'windows' }>> {
    const owner = this.deps.owner();
    if (!owner) return [];
    return (await this.deps.repo.liste(owner)).filter(z => z.status === 'aktiv').map(z => ({ name: z.name, host: z.host, ...(z.cmdbAssetId ? { cmdbAssetId: z.cmdbAssetId } : {}), ...(z.system === 'windows' ? { system: 'windows' as const } : {}) }));
  }

  /** v1550 (S4c) — Hinweis, was Fachskills zum selben Host zusätzlich können (nur fürs Modell; Fehler stören das Ergebnis nicht). */
  private async mitFachskill(z: Fernzugang, e: SkillResult): Promise<SkillResult> {
    const h = await this.deps.fachskillHinweis?.(z).catch(() => undefined);
    if (!h) return e;
    return { ...e, display: `${e.display ?? ''}\n${h}`, ...(e.error ? { error: `${e.error}\n${h}` } : {}) };
  }

  /** v1549 — Käfig bereit? Beim ersten Mal (oder nach „an“) Selbsttest mit echten Schreib-, Kill-, Docker-, D-Bus- und Netzversuchen. */
  /** I8a — Windows: PowerShell über OpenSSH, ohne sudo-Hülle; Einordnung über die Windows-Leseliste */
  private befehlFuer(z: Fernzugang, b: string, alsRoot: boolean): string { return z.system === 'windows' ? b : fernBefehl(b, alsRoot); }
  private klasseFuer(z: Fernzugang, b: string) { return z.system === 'windows' ? windowsBefehlsklasse(b) : befehlsklasse(b); }

  private async kaefigBereit(owner: string, z: Fernzugang): Promise<{ ok: boolean; grund: string }> {
    if (z.system === 'windows') return { ok: true, grund: 'Windows-Lese-Käfig (eingeschränkter Runspace, NoLanguage)' };
    if (z.kaefig === 'aktiv' && this.kaefigGeprueft.has(z.id)) return { ok: true, grund: 'aktiv' };
    if (z.kaefig === 'aus') return { ok: false, grund: 'vom Owner abgeschaltet' };
    // v2056 — Realfall pve: am 15.12. gescheitert, danach nie wieder geprüft, am 28.12. im ersten Versuch aktiv. Höchstens ein neuer Test je Tag.
    if (z.kaefig === 'fehlt' && !(Date.now() - Date.parse(z.geaendert) > KAEFIG_NEUTEST_MS)) return { ok: false, grund: 'Selbsttest gescheitert' };
    if (!this.deps.repo.setzeKaefig) return { ok: false, grund: 'nicht eingerichtet' };
    // v1632 — stärkste Stufe zuerst; die erste, deren Selbsttest besteht, gilt (Realfall 24.10.: SELinux, Fedora ohne --pipe)
    let w = { ok: false, grund: 'kein Selbsttest' }; let r = { code: -1, stdout: '', stderr: '' } as SshErgebnis; const versucht: string[] = [];
    for (const stufe of KAEFIG_STUFEN) {
      r = await this.lauf(owner, z, kaefigBefehl(KAEFIG_SELBSTTEST, z.benutzer, 30, stufe), 45_000);
      // v2069 — Realfall 01.01. (32b27208): Die VM startete gerade, ssh wurde abgelehnt. Das sagt nichts über den Käfig. Gespeicherter Stand bleibt, der nächste Aufruf prüft neu.
      if (r.code === 255 && !/PROBE_/.test(r.stdout) && SSH_OHNE_VERBINDUNG.test(r.stderr)) return { ok: false, grund: `Host nicht erreichbar: ${r.stderr.trim().slice(-150)}` };
      w = werteSelbsttest(`${r.stdout}\n${r.stderr}`, r.code, stufe);
      if (w.ok) { this.kaefigStufe.set(z.id, stufe); break; }
      versucht.push(`${stufe.lesen}/${stufe.ausgabe}: ${w.grund}`);
      // Verstöße (Käfig hält nicht) nie mit einer schwächeren Stufe überspielen
      if (/Käfig hält nicht/.test(w.grund)) break;
    }
    if (!w.ok && versucht.length > 1) w = { ok: false, grund: versucht.join('; ').slice(0, 400) };
    await this.deps.repo.setzeKaefig(owner, z.id, w.ok ? 'aktiv' : 'fehlt');
    z.kaefig = w.ok ? 'aktiv' : 'fehlt';
    if (w.ok) this.kaefigGeprueft.add(z.id); else this.kaefigGeprueft.delete(z.id);
    this.deps.protokoll?.(w.ok ? 'v1549 Lese-Käfig geprüft — aktiv' : 'v1549 Lese-Käfig geprüft — nicht verfügbar', { name: z.name, grund: w.grund, code: r.code, stderr: r.stderr.trim().slice(-200) });
    return w;
  }

  private async kaefigSchalter(owner: string, input: Record<string, unknown>, herkunft?: { chatId: string; platform: string; userId?: string }): Promise<SkillResult> {
    const z = await this.zugang(owner, input);
    if (!this.deps.repo.setzeKaefig) return { success: false, error: 'Lese-Käfig nicht verfügbar' };
    if (input.an === false) {
      await this.deps.repo.setzeKaefig(owner, z.id, 'aus');
      this.deps.protokoll?.('v1549 Lese-Käfig abgeschaltet', { name: z.name });
      return { success: true, display: `Lese-Käfig auf ${z.name} ist aus: unbekannte Befehle fragen wieder den Owner.` };
    }
    const gebunden = { action: 'kaefig_bestaetigen', name: z.name };
    const nonce = this.freigaben.erzeuge('fernzugriff', 'kaefig_bestaetigen', gebunden);
    const gestellt = await this.deps.bestaetigung({ description: `🔒 Lese-Käfig auf ${z.name} (${z.host}) einschalten? Unbekannte lesende Befehle laufen dann ohne Rückfrage, schreibgeschützt und ohne Netz/Docker/D-Bus. Vorher prüfe ich ihn mit echten Schreibversuchen.`, params: { ...gebunden, freigabe: nonce } }, herkunft);
    return gestellt ? { success: true, data: { zurBestaetigung: true }, display: `Einschalten des Lese-Käfigs auf ${z.name} zur Bestätigung gestellt.` } : { success: false, error: 'Bestätigung konnte nicht gestellt werden' };
  }

  private async kaefigBestaetigen(owner: string, input: Record<string, unknown>): Promise<SkillResult> {
    const { freigabe, ...params } = input;
    if (!this.freigaben.verbrauche(freigabe, 'fernzugriff', 'kaefig_bestaetigen', params)) return { success: false, error: 'Diese Freigabe ist ungültig oder abgelaufen.' };
    const z = await this.zugang(owner, params);
    await this.deps.repo.setzeKaefig!(owner, z.id, 'ungeprueft');
    z.kaefig = 'ungeprueft';
    const k = await this.kaefigBereit(owner, z);
    return k.ok ? { success: true, display: `✅ Lese-Käfig auf ${z.name} ist an (${k.grund}).` } : { success: false, error: `Lese-Käfig auf ${z.name} nicht verfügbar: ${k.grund}` };
  }

  private legeAb(name: string, befehl: string, text: string): string {
    const jetzt = Date.now();
    for (const [k, v] of this.seiten) if (jetzt - v.zeit > SEITEN_GUELTIG_MS) this.seiten.delete(k);
    while (this.seiten.size >= SEITEN_MAX) this.seiten.delete(this.seiten.keys().next().value!);
    const id = randomBytes(4).toString('hex');
    this.seiten.set(id, { name, befehl, text: text.slice(0, 5 * 1024 * 1024), zeit: jetzt });
    return id;
  }

  /** v1549 (S3) — gespeicherte Ausgabe: Seite N (≈ 25 000 Zeichen, an Zeilengrenzen) oder Treffer einer Suche mit Zeilennummern. */
  private seite(input: Record<string, unknown>): SkillResult {
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    const a = this.seiten.get(id);
    if (!a || Date.now() - a.zeit > SEITEN_GUELTIG_MS) return { success: false, error: `Keine gespeicherte Ausgabe „${id}“ (gelten 2 Stunden) — Befehl erneut ausführen.` };
    const zeilen = a.text.split('\n');
    if (typeof input.suche === 'string' && input.suche.trim()) {
      let re: RegExp;
      try { re = new RegExp(input.suche.slice(0, 200), 'i'); } catch { return { success: false, error: 'Ungültiges Suchmuster' }; }
      const treffer: string[] = [];
      let laenge = 0;
      for (let i = 0; i < zeilen.length && laenge < SEITE_ZEICHEN; i++) {
        if (re.test(zeilen[i]!)) { const t = `${i + 1}: ${zeilen[i]}`; treffer.push(t); laenge += t.length + 1; }
      }
      return { success: true, data: { id, treffer: treffer.length }, display: `\`\`\`\n${a.name}$ ${a.befehl}  — Suche „${input.suche.slice(0, 80)}“: ${treffer.length} Treffer${laenge >= SEITE_ZEICHEN ? ' (weitere — Muster enger fassen)' : ''}\n${treffer.join('\n') || '(keine)'}\n\`\`\`` };
    }
    const seiten: string[] = [];
    let akt = '';
    for (const z of zeilen) { if (akt.length + z.length + 1 > SEITE_ZEICHEN && akt) { seiten.push(akt); akt = ''; } akt += `${z}\n`; }
    if (akt) seiten.push(akt);
    const n = Math.min(Math.max(Math.floor(Number(input.seite) || 1), 1), seiten.length);
    return { success: true, data: { id, seite: n, seiten: seiten.length }, display: `\`\`\`\n[${a.name}$ ${a.befehl} — Seite ${n}/${seiten.length}]\n${seiten[n - 1]!.slice(0, SEITE_ZEICHEN + 2000)}\`\`\`` };
  }

  private async ausfuehren(owner: string, input: Record<string, unknown>, herkunft?: { chatId: string; platform: string; userId?: string }, context?: SkillContext): Promise<SkillResult> {
    const { freigabe, ...params } = input;
    const befehl = typeof params.befehl === 'string' ? ausfuehrbarerBefehl(params.befehl) : '';
    if (!befehl) return { success: false, error: 'ausfuehren braucht befehl' };
    const zk = await this.zugang(owner, params);
    const klasse = this.klasseFuer(zk, befehl);
    if (klasse === 'nie') {
      this.deps.protokoll?.('v1539 Fernzugriff abgewiesen (nie)', { name: params.name, befehl: befehl.slice(0, 200) });
      return { success: false, error: `„${befehl.slice(0, 120)}“ ist nie erlaubt (zerstört Datenträger, Pools oder das System). Das muss der Owner selbst am Host tun.` };
    }
    if (klasse === 'lesen') return this.lesen(owner, params, context);
    const z = await this.zugang(owner, params);
    const alsRoot = params.als_root !== false;
    const gebunden = { action: 'ausfuehren', name: z.name, befehl, als_root: alsRoot, ...(typeof params.timeout_s === 'number' ? { timeout_s: params.timeout_s } : {}) };
    if (freigabe !== undefined) {
      if (!this.freigaben.verbrauche(freigabe, 'fernzugriff', 'ausfuehren', gebunden)) return { success: false, error: 'Diese Freigabe ist ungültig, abgelaufen oder gehört zu einem anderen Befehl.' };
      const r = await this.lauf(owner, z, this.befehlFuer(z, befehl, alsRoot), this.timeout(params));
      this.deps.protokoll?.('v1539 Fernzugriff ausgeführt (bestätigt)', { name: z.name, befehl: befehl.slice(0, 200), code: r.code, root: alsRoot });
      return this.mitWiederherstellbarkeit(befehl, r, this.ergebnis(z, befehl, r), context);
    }
    const nonce = this.freigaben.erzeuge('fernzugriff', 'ausfuehren', gebunden);
    const frage = `🖥 Auf ${z.name} (${z.host}) ${alsRoot ? 'als root ' : ''}ausführen?\n\n${befehl.slice(0, 1500)}`;
    const gestellt = await this.deps.bestaetigung({ description: frage, params: { ...gebunden, freigabe: nonce } }, herkunft);
    this.deps.protokoll?.('v1539 Fernzugriff zur Bestätigung', { name: z.name, befehl: befehl.slice(0, 200), root: alsRoot });
    return gestellt
      ? { success: true, data: { zurBestaetigung: true, name: z.name, befehl }, display: `Zur Bestätigung an den Owner gestellt: \`${befehl.slice(0, 200)}\` auf ${z.name}. Nach dem Ja führe ich es aus und melde das Ergebnis.` }
      : { success: false, error: 'Bestätigung konnte nicht gestellt werden' };
  }

  private async entfernen(owner: string, input: Record<string, unknown>, herkunft?: { chatId: string; platform: string; userId?: string }): Promise<SkillResult> {
    const { freigabe, ...params } = input;
    const name = typeof params.name === 'string' ? params.name.trim() : '';
    const z = name ? await this.deps.repo.finde(owner, name) : null;
    if (!z) return { success: false, error: `Kein Fernzugang „${name}“.` };
    const gebunden = { action: 'entfernen', name: z.name };
    if (freigabe !== undefined) {
      if (!this.freigaben.verbrauche(freigabe, 'fernzugriff', 'entfernen', gebunden)) return { success: false, error: 'Diese Freigabe ist ungültig oder abgelaufen.' };
      await this.deps.repo.entferne(owner, z.id);
      if (z.cmdbAssetId) await this.deps.cmdbMarkiere?.(z.cmdbAssetId, null).catch(() => undefined);
      this.deps.protokoll?.('v1539 Fernzugang entfernt', { name: z.name });
      this.deps.beiAenderung?.();
      return { success: true, display: `Fernzugang „${z.name}“ entfernt. Auf dem Host bleibt der Benutzer ${z.benutzer} samt Schlüssel, bis du ihn dort löschst.` };
    }
    const nonce = this.freigaben.erzeuge('fernzugriff', 'entfernen', gebunden);
    const gestellt = await this.deps.bestaetigung({ description: `Fernzugang „${z.name}“ (${z.benutzer}@${z.host}) entfernen?`, params: { ...gebunden, freigabe: nonce } }, herkunft);
    return gestellt ? { success: true, data: { zurBestaetigung: true }, display: `Entfernen von „${z.name}“ zur Bestätigung gestellt.` } : { success: false, error: 'Bestätigung konnte nicht gestellt werden' };
  }
}

/** v1722 — Text für den Lese-Käfig: mehrzeilige Befehle (Heredoc) unverändert bis auf ein vorangestelltes sudo, sonst die normalisierte Form. */
export function kaefigText(roh: unknown, normalisiert: string): string {
  if (typeof roh !== 'string' || !roh.includes('\n')) return normalisiert;
  return roh.trim().replace(/^sudo\s+(-n\s+)?/, '');
}

/** I8e — wörtlich zu schwärzende Werte einer Baustein-Eingabe: je Zeile JSON → alle Zeichenketten ≥ 6 Zeichen, sonst die Zeile selbst (≥ 6). */
export function eingabeWerte(eingabe: string | undefined): string[] {
  if (!eingabe) return [];
  const out = new Set<string>();
  const sammle = (v: unknown): void => {
    if (typeof v === 'string') { if (v.length >= 6) out.add(v); }
    else if (Array.isArray(v)) v.forEach(sammle);
    else if (v && typeof v === 'object') Object.values(v).forEach(sammle);
  };
  for (const zeile of eingabe.split(/\r?\n/)) {
    const t = zeile.trim();
    if (!t) continue;
    let j: unknown; let istJson = false;
    try { j = JSON.parse(t); istJson = true; } catch { /* keine JSON-Zeile */ }
    if (istJson && j !== null && typeof j === 'object' && !Array.isArray(j)) {
      // I8e Folge-Etappe (Realfall N1 22.11.): das oberste Feld `login` mit einem der festen SQL-Login-Namen ist kein Geheimnis — sonst
      // schwärzt der Transport den Namen in jeder Ausgabe (Status „Alfred-Logins [geschwärzt], …“). Jeder andere Wert bleibt geschwärzt.
      for (const [k, v] of Object.entries(j)) { if (!(k === 'login' && typeof v === 'string' && OEFFENTLICHE_LOGINS.has(v))) sammle(v); }
    } else if (istJson && ((j !== null && typeof j === 'object') || typeof j === 'string')) sammle(j);
    else if (t.length >= 6) out.add(t);
  }
  return [...out].sort((a, b) => b.length - a.length);
}
/** feste SQL-Login-Namen der Linux-SQL-Bausteine (Feld `login` der Eingabe) — öffentlich, nie geschwärzt */
const OEFFENTLICHE_LOGINS = new Set(['sa', 'alfred_admin', 'alfred_status']);
