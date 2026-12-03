/**
 * v1998 — Owner 03.12. (Realfall LiveKit ff1e67b1, 20:58: Schritt 7 brach mit LK_UNEXPECTED_RUNTIME_OVERRIDES ab — der laufende
 * Container hatte eigene Laufzeit-Einstellungen, die die Planung nicht kannte; die Leseliste sperrt Config.Env bewusst).
 *
 * 1) Feste Lesung ohne Werte (Linux-Baustein, nur aus dem Kern): welche Umgebungsvariablen, Felder und Host-Einstellungen des
 *    laufenden Containers vom Image abweichen — nur NAMEN (User/WorkingDir/StopSignal/StopTimeout mit harmlosem Wert).
 * 2) Übernahme ohne Modell: ein fester Befehl legt am Host ein Hilfsskript ab und schreibt genau die abweichenden Variablen in eine
 *    env-Datei (root, 0600) für Compose `env_file`; ein zweiter vergleicht alten und neuen Container (Abweichung je gegen das eigene
 *    Image) und bricht bei Unterschied ab. Werte erscheinen nie in Plan, Ausgabe oder Protokoll.
 */

export const LAUFZEIT_BAUSTEIN = 'docker.laufzeit_abweichung';

const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const containerGueltig = (c: unknown): c is string => typeof c === 'string' && CONTAINER.test(c);

/** Hilfsskript (Python, nur Standardbibliothek). Modi: abweichung C · envdatei C DATEI · gleich ALT NEU */
export const LAUFZEIT_PY = String.raw`import json,os,re,subprocess,sys
H=("Privileged","CapAdd","CapDrop","SecurityOpt","Devices","DeviceRequests","IpcMode","PidMode","UTSMode","UsernsMode","CgroupnsMode","Runtime","ShmSize","LogConfig","ReadonlyRootfs","ExtraHosts","Dns","DnsSearch","DnsOptions","GroupAdd","Tmpfs","Ulimits","Sysctls","Memory","MemorySwap","NanoCpus","CpuShares","CpuQuota","CpusetCpus","PidsLimit","OomKillDisable","VolumesFrom","Links","Init")
STD={"IpcMode":("private","shareable"),"CgroupnsMode":("private","host"),"Runtime":("runc",),"ShmSize":(67108864,)}
F=("User","WorkingDir","StopSignal","StopTimeout","Healthcheck","Entrypoint","Cmd")
OFFEN=("User","WorkingDir","StopSignal","StopTimeout")
N=re.compile(r"[A-Za-z_][A-Za-z0-9_.-]{0,63}")
def nm(k): return k if N.fullmatch(k) else "?"
def ins(*a):
 r=subprocess.run(["docker",*a],capture_output=True,text=True,timeout=30)
 if r.returncode: print("FEHLT "+a[0]); sys.exit(3)
 return json.loads(r.stdout)[0]
def env(x):
 d={}
 for v in x.get("Env") or []:
  k,s,w=v.partition("=")
  d[k]=w if s else None
 return d
def gesetzt(k,v):
 if v in (None,False,0,"",[],{}): return False
 if k in STD and v in STD[k]: return False
 if k=="LogConfig": return bool(v.get("Config")) or v.get("Type") not in ("json-file","local","journald","")
 return True
def lauf(n):
 c=ins("container","inspect",n); i=ins("image","inspect",c["Image"]); cc=c.get("Config") or {}; ic=i.get("Config") or {}
 a,b=env(cc),env(ic)
 e={k:v for k,v in a.items() if k not in b or b[k]!=v}
 f={k:cc.get(k) for k in F if cc.get(k) not in (None,"",[]) and cc.get(k)!=ic.get(k)}
 h=c.get("HostConfig") or {}
 g={k:h.get(k) for k in H if gesetzt(k,h.get(k))}
 return b,e,f,g
m=sys.argv[1] if len(sys.argv)>1 else ""
if m=="abweichung" and len(sys.argv)==3:
 b,e,f,g=lauf(sys.argv[2])
 for k in sorted(e): print(("ENV_NUR_CONTAINER " if k not in b else "ENV_ANDERS ")+nm(k))
 for k,v in f.items():
  w=str(v)
  print("FELD "+k+(" "+w if k in OFFEN and re.fullmatch(r"[\w@:./+-]{1,64}",w) else ""))
 for k in g: print("HOST "+k)
 print("ENDE")
elif m=="envdatei" and len(sys.argv)==4:
 b,e,f,g=lauf(sys.argv[2]); p=sys.argv[3]
 if not re.fullmatch(r"/[\w./-]{1,200}",p) or ".." in p.split("/"): sys.exit("ENV_DATEI_PFAD")
 z=[]
 for k in sorted(e):
  v=e[k]
  if v is None or not N.fullmatch(k) or "'" in v or "\n" in v or "\r" in v: print("ENV_NICHT_UEBERTRAGBAR "+nm(k)); sys.exit(4)
  z.append(k+"='"+v+"'\n")
 os.makedirs(os.path.dirname(p),0o700,exist_ok=True)
 fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_TRUNC|os.O_NOFOLLOW,0o600); os.fchmod(fd,0o600); os.write(fd,"".join(z).encode()); os.fsync(fd); os.close(fd)
 print("ENV_DATEI "+str(len(z)))
elif m=="gleich" and len(sys.argv)==4:
 b1,e1,f1,g1=lauf(sys.argv[2]); b2,e2,f2,g2=lauf(sys.argv[3]); u=[]
 for k in sorted(set(e1)|set(e2)):
  if e1.get(k)!=e2.get(k): u.append("ENV "+nm(k))
 for k in F:
  if f1.get(k)!=f2.get(k): u.append("FELD "+k)
 for k in H:
  if g1.get(k)!=g2.get(k): u.append("HOST "+k)
 for x in u: print("UNTERSCHIED "+x)
 print("UNGLEICH" if u else "GLEICH"); sys.exit(1 if u else 0)
else: sys.exit("AUFRUF")
`;

const VORAUS = 'command -v python3 >/dev/null 2>&1 || { echo OHNE_PYTHON; exit 5; }\ncommand -v docker >/dev/null 2>&1 || { echo OHNE_DOCKER; exit 5; }\n';
const pruefeContainer = (c: unknown, feld = 'container'): string => {
  if (typeof c !== 'string' || !CONTAINER.test(c)) throw new Error(`${feld}: ungültiger Containername`);
  return c;
};

/** Baustein-Skript: nur lesen, nur Namen ausgeben */
export function laufzeitLeseSkript(p: { container?: unknown }): string {
  const c = pruefeContainer(p?.container);
  return `${VORAUS}python3 -I - abweichung '${c}' <<'ALFRED_PY'\n${LAUFZEIT_PY}ALFRED_PY\n`;
}

/** Verzeichnis der Übernahme am Host — je Container und dauerhaft: Compose liest die env-Datei bei jedem Neuanlegen */
export const laufzeitVerzeichnis = (container: string): string => `/var/lib/alfred-a2/${pruefeContainer(container)}`;

/** Fester Change-Befehl: Hilfsskript ablegen und die abweichenden Variablen des laufenden Containers in DIR/laufzeit.env schreiben */
export function uebernahmeBefehl(container: string): string {
  const c = pruefeContainer(container), d = laufzeitVerzeichnis(c);
  return `set -eu
umask 077
${VORAUS}install -d -m 700 ${d}
cat > ${d}/laufzeit.py <<'ALFRED_PY'
${LAUFZEIT_PY}ALFRED_PY
chmod 600 ${d}/laufzeit.py
python3 -I ${d}/laufzeit.py envdatei '${c}' ${d}/laufzeit.env`;
}

/** Fester Change-Befehl (nach uebernahmeBefehl): alter und neuer Container weichen gleich von ihrem Image ab, sonst Exit 1 */
export function gleichheitsBefehl(alt: string, neu = 'NEUER_CONTAINER'): string {
  const a = pruefeContainer(alt, 'alt');
  if (neu !== 'NEUER_CONTAINER') pruefeContainer(neu, 'neu');
  return `python3 -I ${laufzeitVerzeichnis(a)}/laufzeit.py gleich '${a}' '${neu}'`;
}

export interface Laufzeit {
  envNurContainer: string[];
  envAnders: string[];
  felder: Array<{ name: string; wert?: string }>;
  host: string[];
}

/** Ausgabe des Bausteins → Abweichungen; ohne „ENDE“ (abgebrochen) oder mit fremden Zeilen: undefined (nie halb gelesen) */
export function leseLaufzeit(t: string): Laufzeit | undefined {
  const z = t.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (z[z.length - 1] !== 'ENDE') return undefined;
  const r: Laufzeit = { envNurContainer: [], envAnders: [], felder: [], host: [] };
  for (const s of z.slice(0, -1)) {
    let m: RegExpExecArray | null;
    if ((m = /^ENV_NUR_CONTAINER ([A-Za-z_][A-Za-z0-9_.-]{0,63}|\?)$/.exec(s))) r.envNurContainer.push(m[1]!);
    else if ((m = /^ENV_ANDERS ([A-Za-z_][A-Za-z0-9_.-]{0,63}|\?)$/.exec(s))) r.envAnders.push(m[1]!);
    else if ((m = /^FELD (User|WorkingDir|StopSignal|StopTimeout|Healthcheck|Entrypoint|Cmd)(?: ([\w@:./+-]{1,64}))?$/.exec(s))) r.felder.push({ name: m[1]!, ...(m[2] ? { wert: m[2] } : {}) });
    else if ((m = /^HOST ([A-Za-z]{2,20})$/.exec(s))) r.host.push(m[1]!);
    else return undefined;
  }
  return r;
}

export const hatAbweichung = (l: Laufzeit): boolean => !!(l.envNurContainer.length || l.envAnders.length || l.felder.length || l.host.length);

/** Zeile für den Datenblock der Planung */
export function laufzeitZeile(container: string, l: Laufzeit | { fehlt: string }): string {
  const kopf = `Laufzeit-Einstellungen des laufenden Containers ${container} gegenüber seinem Image (Host-Lesung, nur Namen, ohne Modell)`;
  if ('fehlt' in l) return `${kopf}: nicht lesbar — ${l.fehlt}`;
  if (!hatAbweichung(l)) return `${kopf}: keine Abweichung — keine eigenen Umgebungsvariablen, Felder oder Host-Einstellungen`;
  return `${kopf}: ${[
    l.envNurContainer.length ? `Umgebungsvariablen nur im Container: ${l.envNurContainer.join(', ')}` : '',
    l.envAnders.length ? `Umgebungsvariablen mit anderem Wert als im Image: ${l.envAnders.join(', ')}` : '',
    l.felder.length ? `Felder abweichend vom Image: ${l.felder.map(f => f.wert ? `${f.name}=${f.wert}` : f.name).join(', ')}` : '',
    l.host.length ? `gesetzte Host-Einstellungen: ${l.host.join(', ')}` : '',
  ].filter(Boolean).join(' · ')}`;
}

/** Anweisungen an die Planung (außerhalb des Datenblocks, aus dem Code): Übernahme ohne Werte, Gleichheitsprüfung vor dem Umschalten — immer, ohne Sonderfall */
export function laufzeitAnweisung(container: string): string[] {
  const d = laufzeitVerzeichnis(container);
  return [
    // v2000 — Realfall 03.12. 22:38 (LiveKit): „Werte NIE lesen“ widersprach dem vorgeschriebenen Skript, die Planung lehnte deshalb ab
    `- Laufzeit-Einstellungen (Datenblock): der neue Container MUSS die Abweichungen des alten vom Image genau übernehmen. Werte von Umgebungsvariablen gelangen NIE zu dir, in den Plan, in die Compose-Datei, in eine Ausgabe oder ins Protokoll; lies sie nicht selbst (Config.Env steht bewusst nicht auf der Leseliste).`,
    `- Die beiden festen Befehle unten sind dafür die vorgesehene, vom Owner freigegebene Ausnahme (Owner 03.12.): sie lesen die Werte NUR auf dem Host, geben nur Namen bzw. Zähler aus und legen die Werte root-only (0600) ab — gleichwertig dazu, wie Docker sie ohnehin in seiner Container-Konfiguration auf demselben Host speichert. Sie sind KEIN Ablehnungsgrund; auch bei „keine Abweichung“ im Datenblock gehören sie in den Plan (die Datei ist dann leer).`,
    `- Übernahme (Pflichtschritt vor dem Anlegen des neuen Containers, als root, Befehl GENAU so, ohne Änderung): legt ${d}/laufzeit.py ab und schreibt die abweichenden Umgebungsvariablen nach ${d}/laufzeit.env (0600; die Werte sieht kein Modell; Exit 4 = Variable nicht übertragbar → Abbruch):
${uebernahmeBefehl(container)}`,
    `- im Compose-Dienst ${d}/laufzeit.env als env_file einbinden (auch wenn sie leer ist) und für diese Variablen KEINE environment-Einträge setzen; Felder (User, WorkingDir, StopSignal, StopTimeout mit den Werten aus dem Datenblock) und Host-Einstellungen im Compose-Dienst nachbilden; Healthcheck, Entrypoint, Cmd und Host-Einstellungen gezielt per docker inspect --format lesen, soweit die Leseliste es erlaubt, sonst genau diese Felder als Owner-Schritt nennen;`,
    `- Gleichheitsprüfung (Pflichtschritt nach dem Anlegen des neuen Containers mit „up --no-start“ bzw. „create“ und VOR dem Stoppen des alten; als root; nur NEUER_CONTAINER durch den Namen des neu angelegten Containers ersetzen; Exit ≠ 0 → Abbruch und Rückweg):
${gleichheitsBefehl(container)}`,
    `- ${d} bleibt nach dem Abschluss bestehen (Compose liest laufzeit.env bei jedem Neuanlegen des Containers), auch beim Rückweg nicht löschen.`,
  ];
}
