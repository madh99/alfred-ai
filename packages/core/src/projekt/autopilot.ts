/**
 * v2034 — Autopilot je Projektlauf (Owner 25.12.: „bis zum App bereitstellen in TestFlight alles selbst, ohne meine dauernden
 * Bestätigungen“). Realfall eRolla: 43 Bestätigungen an einem Nachmittag, alle mit Ja beantwortet, und am Ende kein Build bei Apple.
 * Ein Ja zur Startkarte gibt den Lauf bis zum Ziel frei. Hier stehen nur feste Regeln und Texte ohne Modell; den Ablauf macht
 * satellit-projekt.ts.
 */

/** Fix-Versuche je Etappe im Autopilot (ohne: 3). Danach fragt Alfred, statt blind weiterzubauen. */
export const AUTOPILOT_FIX_VERSUCHE = 5;
/** Höchstens so viele Werkzeuge installiert ein Lauf ohne Rückfrage. */
export const AUTOPILOT_MAX_INSTALLATIONEN = 12;
/** Höchstens so viele Planänderungen übernimmt ein Lauf ohne Rückfrage; danach bleibt der Plan, wie er ist. */
export const AUTOPILOT_MAX_PLANAENDERUNGEN = 5;
/** Obergrenze der Etappen nach Planänderungen (Schutz vor einem Plan, der sich endlos verlängert). */
export const AUTOPILOT_MAX_ETAPPEN = 16;

const eineZeile = (t: string, max: number): string => t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ── Freigabe im Gespräch ─────────────────────────────────────

/**
 * „Du hast alle Freigaben“ ist eine Freigabe, kein Projektziel (Realfall 25.12. 12:28: der Satz wurde wörtlich zum Ziel eines Laufs).
 * Liefert das Ziel ohne solche Sätze; `freigabe` = es war einer dabei, `leer` = sonst stand nichts Verwertbares da.
 */
export function zielBereinigen(roh: string): { ziel: string; freigabe: boolean; leer: boolean } {
  const re = /(?:^|(?<=[.!?\n,;–-]))\s*(?:und\s+|also\s+|ja,?\s+)?(?:du\s+hast|alfred\s+hat|hiermit\s+(?:hast\s+du|erteile\s+ich(?:\s+dir)?))\s+(?:dafür\s+|dazu\s+|hiermit\s+|von\s+mir\s+|jetzt\s+)*(?:alle|sämtliche|volle|jede)\w*\s+(?:meine\w*\s+|nötigen\s+|notwendigen\s+|erforderlichen\s+)?(?:freigaben?|genehmigung(?:en)?|erlaubnis(?:se)?|rechte)\b[^.!?\n,;]*[.!?,;]?/giu;
  let freigabe = false;
  const ziel = roh.replace(re, () => { freigabe = true; return ' '; }).replace(/[ \t]{2,}/g, ' ').replace(/^[\s,;.–-]+/, '').trim();
  return freigabe ? { ziel, freigabe, leer: ziel.replace(/[^\p{L}]/gu, '').length < 12 } : { ziel: roh, freigabe, leer: !roh.trim() };
}

// ── Meldungen aus dem Ergebnis von Claude Code ───────────────

/** Zeilen „OWNER: <Handgriff>“ — nur, was ein Mensch tun muss (Anmeldung, Lizenz, Konto). Fremder Text: eine Zeile, gekürzt. */
export function ownerSchritte(ergebnis: string): string[] {
  const nein = /^(nichts|keine?r?|none|-|–|entfällt)\b/i;
  return [...new Set([...ergebnis.matchAll(/^[\s>*_-]*OWNER:[*_\s]*(.+)$/gm)].map(m => eineZeile(m[1]!.replace(/\*\*/g, ''), 240)).filter(t => t && !nein.test(t)))].slice(0, 6);
}

/**
 * v2037 — Handgriffe zu Signatur, Xcode-Konto oder Upload entfallen, wenn Alfred den Upload selbst macht (Realfall 25.12. 19:50: dreimal
 * „Xcode → Settings → Accounts prüfen“ in Etappe 1, danach lief der Upload ohne Xcode-Konto). Lizenzen, Installation, Käufe bleiben.
 */
export function ohneUploadSchritte(schritte: string[]): string[] {
  return schritte.filter(t => /lizenz|licen[sc]e|unity|install|kauf|kosten|vertr(a|ä)g/i.test(t)
    || !/xcode.{0,80}(account|konto|anmeld|team)|signier|signatur|signing|zertifikat|provisioning|schl(ü|ue)sselbund|keychain|transporter|app[- ]store[- ]connect.{0,20}(api|schl(ü|ue)ssel|key)|test\s?flight/i.test(t));
}

/** Zeile „TESTFLIGHT: <Pfad>.xcarchive“ (die letzte zählt). */
export function testflightArchiv(ergebnis: string): string | undefined {
  const l = [...ergebnis.matchAll(/^[\s>*_-]*TESTFLIGHT:[*_\s]*[`"„]?([^\n`"“]+?\.xcarchive)\/?[`"“*\s.]*$/gm)];
  const p = l.at(-1)?.[1]?.trim();
  return p && !/[\u0000-\u001f]/.test(p) && p.length < 300 ? p : undefined;
}

/** Ist ein Build in TestFlight Teil des Ziels? „ohne/kein/nicht … TestFlight“ zählt nicht. */
export function testflightZiel(ziel: string): boolean {
  if (!/test\s?flight/i.test(ziel)) return false;
  return !/\b(kein\w*|ohne|nicht)\b[^.!?\n]{0,25}test\s?flight/i.test(ziel);
}

// ── Fehlende Werkzeuge einordnen ─────────────────────────────

type Quelle = 'npm' | 'apt' | 'brew' | 'brew-cask' | 'apple' | 'winget' | 'pip';
/** Paket je Werkzeug und Plattform. */
const PAKETE: Record<string, Partial<Record<Quelle, string>>> = {
  pnpm: { npm: 'pnpm' }, yarn: { npm: 'yarn' }, tsc: { npm: 'typescript' }, typescript: { npm: 'typescript' }, tsx: { npm: 'tsx' }, 'ts-node': { npm: 'ts-node' },
  python: { apt: 'python3', brew: 'python', winget: 'Python.Python.3.12' }, python3: { apt: 'python3', brew: 'python', winget: 'Python.Python.3.12' },
  pip: { apt: 'python3-pip', brew: 'python' }, pip3: { apt: 'python3-pip', brew: 'python' }, pipx: { apt: 'pipx', brew: 'pipx' },
  docker: { apt: 'docker.io', brew: 'docker', winget: 'Docker.DockerDesktop' }, git: { apt: 'git', brew: 'git', winget: 'Git.Git' },
  java: { apt: 'default-jdk', brew: 'openjdk', winget: 'EclipseAdoptium.Temurin.21.JDK' }, javac: { apt: 'default-jdk', brew: 'openjdk', winget: 'EclipseAdoptium.Temurin.21.JDK' },
  go: { apt: 'golang-go', brew: 'go', winget: 'GoLang.Go' }, cargo: { apt: 'cargo', brew: 'rust', winget: 'Rustlang.Rustup' }, rustc: { apt: 'rustc', brew: 'rust', winget: 'Rustlang.Rustup' },
  psql: { apt: 'postgresql-client', brew: 'libpq' }, sqlite3: { apt: 'sqlite3', brew: 'sqlite' }, ffmpeg: { apt: 'ffmpeg', brew: 'ffmpeg', winget: 'Gyan.FFmpeg' },
  make: { apt: 'build-essential', brew: 'make' }, gcc: { apt: 'build-essential', brew: 'gcc' }, 'g++': { apt: 'build-essential', brew: 'gcc' }, curl: { apt: 'curl', brew: 'curl' }, jq: { apt: 'jq', brew: 'jq', winget: 'jqlang.jq' },
  node: { apt: 'nodejs', brew: 'node', winget: 'OpenJS.NodeJS.LTS' }, chromium: { apt: 'chromium-browser', 'brew-cask': 'chromium' },
  cmake: { apt: 'cmake', brew: 'cmake', winget: 'Kitware.CMake' }, ninja: { apt: 'ninja-build', brew: 'ninja', winget: 'Ninja-build.Ninja' },
  pod: { brew: 'cocoapods' }, cocoapods: { brew: 'cocoapods' }, magick: { apt: 'imagemagick', brew: 'imagemagick', winget: 'ImageMagick.ImageMagick' }, imagemagick: { apt: 'imagemagick', brew: 'imagemagick', winget: 'ImageMagick.ImageMagick' },
  dotnet: { 'brew-cask': 'dotnet-sdk', winget: 'Microsoft.DotNet.SDK.9' },
  // Gestaltung und Spiele
  blender: { apt: 'blender', 'brew-cask': 'blender', winget: 'BlenderFoundation.Blender' }, gimp: { apt: 'gimp', 'brew-cask': 'gimp', winget: 'GIMP.GIMP' },
  inkscape: { apt: 'inkscape', 'brew-cask': 'inkscape', winget: 'Inkscape.Inkscape' }, godot: { 'brew-cask': 'godot', winget: 'GodotEngine.GodotEngine' },
  unity: { 'brew-cask': 'unity-hub', winget: 'Unity.UnityHub' }, 'unity-hub': { 'brew-cask': 'unity-hub', winget: 'Unity.UnityHub' }, unityhub: { 'brew-cask': 'unity-hub', winget: 'Unity.UnityHub' }, 'unity-editor': { 'brew-cask': 'unity-hub', winget: 'Unity.UnityHub' },
  rosetta: { apple: 'rosetta' }, rosetta2: { apple: 'rosetta' }, 'rosetta-2': { apple: 'rosetta' },
};

/** Namen, hinter denen ein Mensch steckt: Anmeldung, Lizenz, Konto, Zertifikat (Realfall: „brew install unity-lizenz“). */
const NUR_OWNER = /(lizenz|licen[sc]e|konto|account|anmeld|login|signin|sign-in|zertifikat|certificate|passwor|2fa|abonnement|subscription|apple-?id|profil|provisioning|freigabe|berechtigung|schl(ü|ue)ssel|api-?key)/i;
/** Programme, die sich nur mit einem Konto des Owners laden lassen. */
const NUR_MIT_KONTO: Record<string, string> = {
  xcode: 'Xcode aus dem App Store installieren und einmal öffnen', xcodebuild: 'Xcode aus dem App Store installieren und einmal öffnen',
};

export type Einordnung = { art: 'paket'; quelle: Quelle; paket: string } | { art: 'owner'; text: string } | { art: 'unbekannt' };

/**
 * Was ist „FEHLT: x“? Ein Paket mit fester Quelle, ein Handgriff des Owners oder unbekannt. Unbekannte Namen gehen nur an apt und
 * Homebrew (geprüfte Verzeichnisse; der Satellit sieht vorher nach, ob es das Paket gibt), nie an npm, pip oder winget.
 */
export function werkzeugEinordnen(werkzeug: string, umgebung?: string): Einordnung {
  const w = werkzeug.toLowerCase();
  const plattform = /windows/i.test(umgebung ?? '') ? 'win' : /macos|darwin/i.test(umgebung ?? '') ? 'mac' : 'linux';
  const e = Object.hasOwn(PAKETE, w) ? PAKETE[w]! : undefined;
  if (e) {
    const reihe: Quelle[] = ['npm', ...(plattform === 'mac' ? ['brew', 'brew-cask', 'apple'] as const : plattform === 'win' ? ['winget'] as const : ['apt'] as const), 'pip'];
    for (const q of reihe) if (e[q]) return { art: 'paket', quelle: q, paket: e[q]! };
    return { art: 'unbekannt' };
  }
  if (Object.hasOwn(NUR_MIT_KONTO, w)) return { art: 'owner', text: NUR_MIT_KONTO[w]! };
  if (NUR_OWNER.test(w)) return { art: 'owner', text: w.startsWith('unity') ? 'Im Unity Hub anmelden und die Lizenz (Personal) aktivieren' : `Anmeldung, Konto oder Lizenz einrichten: ${eineZeile(werkzeug, 60)}` };
  if (plattform === 'win') return { art: 'unbekannt' };
  // kein Punkt (apt liest unbekannte Namen damit als Suchmuster) und kein „-“/„+“ am Ende (apt: entfernen/installieren)
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(w)) return { art: 'unbekannt' };
  return { art: 'paket', quelle: plattform === 'mac' ? 'brew' : 'apt', paket: werkzeug };
}

/** Name mit festem Paket? Nur solche installiert der Autopilot auch dann, wenn sie bloß in einer Prüfausgabe stehen („x: not found“). */
export const bekanntesWerkzeug = (w: string): boolean => Object.hasOwn(PAKETE, w.toLowerCase());

// ── Grenzen ──────────────────────────────────────────────────

/** Betrifft eine neue Etappe etwas, das auch im Autopilot beim Owner bleibt (Kosten, Konten, Veröffentlichung, Löschen außerhalb)? */
export function brauchtOwner(etappe: string): boolean {
  // reine TestFlight-Wendungen und Baubegriffe zählen nicht; sonst lieber einmal zu oft fragen
  const t = etappe.replace(/(\b(in|zu|für|bei|nach)\s+)?test\s?flight([- ]?(veröffentlich\w*|release\w*|freigabe|einreich\w*|publiz\w*))?/gi, '').replace(/app\s?store\s?connect/gi, '').replace(/release[- ]?(build|konfiguration|modus|variante|notes?|notizen|archiv)\w*/gi, '');
  return /\b(kauf(en|t|e)?\b|gekauft\w*|kostenpflichtig\w*|abonnier\w*|abo\b|bezahl\w*|kreditkarte)/i.test(t)
    || /\b(konto|account|benutzerkonto)\b.{0,30}\b(anlegen|erstellen|registrier\w*|eröffnen)|\bregistrier\w* .{0,20}\b(konto|account)/i.test(t)
    || /veröffentlich|publish|publizier|release|einreich|app[- ]?store|play[- ]?store|(öffentlich|public)\w*\s+(\w+\s+)?repo/i.test(t)
    || /(lösch|entfern).{0,40}(außerhalb|server|datenbank|konto|cloud|andere[ns]? projekt)|(außerhalb|server|datenbank|konto|cloud|andere[ns]? projekt).{0,40}(lösch|entfern)/i.test(t);
}

const IMMER_FRAGEN = 'Kosten oder Käufe, neue Konten oder Lizenzen, Löschen außerhalb des Projekts, öffentliche Veröffentlichung (App Store, Paketverzeichnis, öffentliches Repository)';

/** Zeilen der Startkarte: was das Ja umfasst und was trotzdem gefragt wird. */
export function autopilotKarte(o: { testflight?: 'bereit' | 'fehlt' }): string[] {
  return [
    `Autopilot: Mit deinem Ja arbeite ich ohne weitere Rückfragen bis zum Ziel. Das umfasst alle Etappen, Reparaturen, Prüfbefehle, Planänderungen innerhalb des Ziels, Prüf- und Leseschritte im Projektordner und fehlende Werkzeuge aus Homebrew, apt, winget oder von Apple (Rosetta)${o.testflight === 'bereit' ? ', dazu das Signieren und Hochladen zu TestFlight mit dem Apple-API-Schlüssel dieses Geräts und die Verschlüsselungsangabe wie beim vorigen Build der App' : ''}.`,
    ...(o.testflight === 'fehlt' ? ['TestFlight: Auf diesem Gerät fehlt der Apple-API-Schlüssel (~/.config/alfred/asc.env) — bauen geht, hochladen erst danach.'] : []),
    `Gefragt wirst du weiterhin bei: ${IMMER_FRAGEN}. Anmeldungen, die nur du machen kannst, kommen gesammelt.`,
    'Lieber Schritt für Schritt? Dann Nein und „ohne Autopilot“ dazusagen.',
  ];
}

/** Hinweise zu Programmen mit Oberfläche: über Skripte statt Klicks. */
export function werkzeugHinweise(text: string): string[] {
  const z: string[] = [];
  if (/\bunity\b/i.test(text)) z.push('Unity nur ohne Oberfläche bedienen: Editor im Batchmode (-batchmode -nographics -quit -projectPath … -executeMethod … bzw. -runTests), Szenen, Einstellungen und Builds über Editor-Skripte im Projekt. Eine fehlende Editor-Version projektlokal oder über den Unity Hub ohne Oberfläche laden (Unity Hub -- --headless install …). Unitys Exit-Code allein genügt nicht: im Log und am Ergebnis prüfen.');
  if (/\bblender\b|3d-?(modell|objekt|asset|figur|welt)/i.test(text)) z.push('Blender nur ohne Oberfläche bedienen: Modelle, Materialien und Exporte als Python-Skripte im Projekt (blender --background --python tools/blender/<name>.py -- …), damit jedes Modell wiederholbar entsteht. Ergebnis mit einem gerenderten Vorschaubild prüfen. Fehlt Blender, gehört es als „FEHLT: blender“ gemeldet.');
  if (z.length) z.push('Keine Bildschirm- oder Mausbedienung und keine MCP-Verbindung zu diesen Programmen; alles muss über Skripte im Repository nachvollziehbar sein.');
  return z;
}

/** Zusätzliche Regeln im Auftrag an Claude Code (Etappe und Fix). */
export function autopilotRegeln(o: { ersteEtappe?: boolean; windows?: boolean; ohnePruefung?: boolean; testflight?: boolean; text: string; hinweise?: string[] }): string[] {
  return [
    'Autopilot: Der Owner hat diesen Lauf bis zum Ziel freigegeben. Triff übliche Entscheidungen selbst, behebe Fehler selbst und warte auf keine Bestätigung.',
    ...(o.ersteEtappe ? ['Erste Etappe: Stell zuerst fest, was das GANZE Projekt bis zum Ziel braucht (Programme, Versionen, Anmeldungen, Lizenzen), und melde am Ende alles Fehlende auf einmal mit den Zeilen FEHLT und OWNER, nicht erst in der Etappe, die es braucht.'] : []),
    'Fehlt ein Programm systemweit, installiere es nicht selbst, sondern schreib am Ende je Programm eine eigene Zeile „FEHLT: <name>“ (nur der Name, z. B. blender, unity, rosetta, ffmpeg). Alfred installiert es und startet die Etappe neu. Projekt-lokale Abhängigkeiten installierst du selbst.',
    'Kann etwas wirklich nur ein Mensch tun und du kommst ohne es nicht weiter (Anmeldung, Lizenz, Konto), schreib am Ende je Punkt eine eigene Zeile „OWNER: <genauer Handgriff in einem Satz>“. Anmeldungen und Lizenzen sind nie ein „FEHLT“.',
    `Nie ohne den Owner: ${IMMER_FRAGEN}. Dafür gilt ebenfalls die Zeile OWNER.`,
    ...(o.ohnePruefung ? [`Das Projekt hat noch keine Prüfbefehle. Lege jetzt ${o.windows ? 'tools/pruefen.ps1' : 'tools/pruefen.sh'} an (oder ergänze es): ohne Oberfläche, unter 9 Minuten, prüft Bauen und Tests, soweit sie schon möglich sind, und endet nur mit Exit 0, wenn wirklich alles in Ordnung ist. Was noch nicht prüfbar ist, gibt es als Hinweis aus. Alfred nimmt damit jede Etappe ab.`] : []),
    ...(o.testflight ? ['TestFlight: Baue nur das Archiv (xcodebuild archive … CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO) in einen Ordner des Projekts; braucht die App Entitlements, signiere sie danach ad hoc (codesign --sign - --entitlements …). Nicht signieren, exportieren oder hochladen, kein Xcode-Fenster, keinen Schlüsselbund anfassen: Das macht Alfred mit eigenem Zugang; Xcode-Konto, Zertifikate, API-Schlüssel und Stand bei Apple brauchst du nicht zu prüfen, und sie sind nie ein Grund für eine Zeile OWNER. Die Buildnummer muss höher sein als bei jedem früheren Upload. Ist das Archiv fertig und geprüft, schreib am Ende eine eigene Zeile „TESTFLIGHT: <Pfad im Projekt>.xcarchive“.'] : []),
    ...werkzeugHinweise(o.text),
    ...(o.hinweise?.length ? ['Seit dem letzten Versuch:', ...o.hinweise.map(h => `- ${eineZeile(h, 600)}`)] : []),
  ];
}

export const TESTFLIGHT_ETAPPE = 'iOS-Archiv mit neuer Buildnummer bauen, prüfen und für TestFlight melden';
