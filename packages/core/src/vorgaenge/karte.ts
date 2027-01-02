/**
 * v2032 — Spec „Vom Signal zur Handlung" V2/E3: Entscheidungskarte je Befund-Vorgang. Lage, Frage, Optionen und Vorschlag
 * kommen aus festen Vorlagen je Befundart, ohne Modell. Vorher stand in jedem Vorgang nur „Owner entscheidet".
 *
 * - Eine Diagnose des Nachforschens ergänzt nur Lage und Belege, und nur ab Sicherheit „mittel" (25.12.: 91 von 149
 *   Diagnosen waren „niedrig"). Frage, Optionen und Vorschlag bleiben immer die der Vorlage.
 * - Die Frage enthält keine Messwerte: sie steht als „nächster Schritt" am Vorgang und ist Teil der Hinweis-Signatur —
 *   ein wechselnder Wert würde denselben Hinweis erneut zustellen.
 * - v2033 — eine gewählte Option wirkt, und `folge` sagt vorher wie: Abschluss (`art`, dazu `kuenftig`), Zurückstellen
 *   (`spaeterStunden`) oder ein fertiger Auftrag für den Chat (`auftrag`). Den Auftrag schickt der Owner selbst ab; alles, was
 *   Geräte oder Server verändert, läuft dort weiter über die gewohnte Bestätigung. Optionen ohne Wirkung sind reine Hinweise.
 */
import { befundSchluesselAus, nieStummschaltbar, standardErlaubt, vorgangGegenstand, ABWESENHEIT_GEGENSTAND, STUMM_STANDARD_TAGE, type BefundSchluessel } from './regeln.js';
import { quelleZuKategorie } from '../ereignisse/befunde.js';
import type { Untersuchung } from '../nachforschen/deutung.js';

export interface KarteOption { text: string; art?: 'behoben' | 'entschieden' | 'kein_problem' | 'anders'; kuenftig?: 'stumm'; spaeterStunden?: 24 | 72 | 168; auftrag?: string; /** v2039 — Auftrag liest nur */ lesend?: boolean; /** v2039 — darf Standardreaktion werden */ standard?: boolean; folge?: string }
export interface Karte { lage: string; frage: string; optionen: KarteOption[]; vorschlag: string; diagnose?: { text: string; sicherheit: 'mittel' | 'hoch'; belege: string[] } }
export interface KarteBefund { quelle: string; gegenstand: string; titel: string; detail?: string | null; entstanden?: string }

interface Vorlage { titel?: string; lage?: string; frage: string; optionen: KarteOption[]; vorschlag: string }

const BEHOBEN = (text: string): KarteOption => ({ text, art: 'behoben' });
const BEWUSST = (text: string): KarteOption => ({ text, art: 'kein_problem', kuenftig: 'stumm' });
const OK = (text: string): KarteOption => ({ text, art: 'kein_problem' });
const SPAETER = (text: string, spaeterStunden: 24 | 72 | 168): KarteOption => ({ text, spaeterStunden });
const AUFTRAG = (text: string, auftrag: string): KarteOption => ({ text, auftrag });
/** Titel stammen teils aus fremden Quellen (Gerätenamen, Meldungen): einzeilig, gekürzt und als Zitat in den Auftrag. */
const zitat = (s: string): string => `„${s.replace(/[\s„“"]+/g, ' ').trim().slice(0, 160)}“`;
const UNTERSUCHEN = (b: KarteBefund, text = 'Alfred die Ursache untersuchen lassen'): KarteOption =>
  ({ ...AUFTRAG(text, `Untersuche bitte die Ursache, nur lesend: ${zitat(b.titel)}. Ändere nichts und sag mir, was du gefunden hast und was du vorschlägst.`), lesend: true });

/** Was die Wahl bewirkt, in einem Satz; steht vor dem Ausführen in App und Web. */
export function folgeText(o: KarteOption): string | undefined {
  if (o.art) return o.kuenftig === 'stumm' ? `Schließt den Vorgang und meldet das ${STUMM_STANDARD_TAGE} Tage nicht mehr.` : 'Schließt den Vorgang.';
  if (o.spaeterStunden) return `Stellt den Vorgang ${o.spaeterStunden === 24 ? 'einen Tag' : o.spaeterStunden === 72 ? '3 Tage' : 'eine Woche'} zurück.`;
  if (o.auftrag) return 'Übernimmt den Auftrag in den Chat. Du schickst ihn selbst ab.';
  return undefined;
}

/** Das ⚠️-Segment zu einem Laufwerk aus dem Abschnitt („⚠️ F: 371 GB frei von 3815"). */
function laufwerkWert(name: string, text: string): string | undefined {
  for (const seg of text.split(/\s·\s|\n/)) {
    const t = seg.replace(/^[\s⚠️-]+/u, '').trim();
    if (t.startsWith(`${name}:`)) return t.slice(name.length + 1).trim();
  }
  return undefined;
}

function vorlage(b: KarteBefund): Vorlage {
  const g = vorgangGegenstand(b.quelle, b.gegenstand);
  let t: RegExpMatchArray | null;

  if (b.quelle === 'haus') {
    if (g === ABWESENHEIT_GEGENSTAND) return {
      titel: 'Bewegung oder offene Tür bei Abwesenheit',
      lage: 'Alle Handys sind außer Haus, aber im Haus wurde Bewegung oder eine offene Tür gemeldet. Weitere Meldungen dieser Abwesenheit stehen in den Schritten; der Vorgang schließt sich, sobald jemand zurück ist.',
      frage: 'Ist jemand im Haus, dessen Handy das nicht meldet?',
      optionen: [
        { text: 'Ja, Besuch oder jemand ohne Handy: nichts tun, der Vorgang schließt sich bei der Rückkehr' },
        { text: 'Nein oder unklar: Kamera ansehen oder nachsehen lassen' },
        BEHOBEN('Die Anwesenheit war falsch gemeldet: Ortung des Handys prüfen'),
      ],
      vorschlag: 'Kurz klären, wer zu Hause ist. Weiß es niemand, sofort nachsehen.',
    };
    if (/^haus:rauch:/.test(g)) return { frage: 'Brennt es, oder ist es ein Fehlalarm?', optionen: [{ text: 'Sofort nachsehen, im Zweifel 122 rufen' }, BEHOBEN('Fehlalarm: Melder reinigen oder tauschen')], vorschlag: 'Sofort nachsehen.' };
    if (/^haus:co:/.test(g)) return { frage: 'Ist Kohlenmonoxid im Raum?', optionen: [{ text: 'Raum verlassen, lüften, im Zweifel 122 rufen' }, BEHOBEN('Fehlalarm: Melder prüfen oder tauschen')], vorschlag: 'Raum sofort verlassen und lüften.' };
    if (/^haus:wasser:/.test(g)) return { frage: 'Tritt Wasser aus?', optionen: [{ text: 'Nachsehen und bei Austritt das Wasser abdrehen' }, BEHOBEN('Kein Wasser: Sensor trocknen')], vorschlag: 'Sofort nachsehen.' };
    if (/^haus:alarm:/.test(g)) return { frage: 'Ist der Alarm echt?', optionen: [{ text: 'Kamera ansehen, im Zweifel 133 rufen' }, OK('Selbst ausgelöst: Alarm zurücksetzen')], vorschlag: 'Zuerst die Kamera ansehen.' };
  }

  if (/^sensorbatterie:.*:(leer|niedrig)$/.test(g)) return {
    frage: 'Wann wird die Batterie getauscht?',
    optionen: [BEHOBEN('Batterie getauscht'), SPAETER('In einer Woche wieder erinnern', 168), BEWUSST('Der Sensor wird nicht mehr gebraucht')],
    vorschlag: g.endsWith(':leer') ? 'Batterie jetzt tauschen, der Sensor fällt sonst aus.' : 'Beim nächsten Rundgang tauschen.',
  };
  if (/^sensorbatterie:.*:offline$/.test(g)) return {
    frage: 'Ist der Sensor defekt, leer oder nicht mehr in Betrieb?',
    optionen: [BEHOBEN('Batterie getauscht oder Sensor neu verbunden'), BEWUSST('Der Sensor ist bewusst weg')],
    vorschlag: 'Zuerst die Batterie tauschen, das ist die häufigste Ursache.',
  };

  if (b.quelle === 'energie') {
    if (g === 'hausbatterie:niedrig') return {
      frage: 'Soll die Batterie aus dem Netz geladen werden, oder auf Sonne warten?',
      optionen: [OK('Auf Sonne warten'), AUFTRAG('Aus dem Netz laden, wenn der Strom günstig ist', 'Die Hausbatterie ist niedrig. Such bitte das günstigste Zeitfenster zum Laden aus dem Netz und schlag es mir vor. Lade erst, wenn ich zustimme.'), BEWUSST('Im Winter normal: nicht mehr melden')],
      vorschlag: 'Auf Sonne warten, solange kein Stromausfall zu überbrücken ist.',
    };
    if (g === 'hausbatterie:vollladung') return {
      frage: 'Soll die Batterie einmal voll geladen werden?',
      optionen: [AUFTRAG('Voll laden, im günstigsten Zeitfenster', 'Die Hausbatterie braucht eine Vollladung. Such bitte das günstigste Zeitfenster und schlag es mir vor. Lade erst, wenn ich zustimme.'), OK('Auf den nächsten sonnigen Tag warten')],
      vorschlag: 'Voll laden. Ohne Vollladung wird die Ladestandsanzeige ungenau.',
    };
    if (/:baseline$/.test(g)) return {
      frage: 'Gibt es eine bekannte Erklärung für den ungewöhnlichen Wert?',
      optionen: [OK('Ja, der Wert ist erklärbar'), BEWUSST('Das ist ab jetzt normal'), UNTERSUCHEN(b, 'Nein: Alfred die Ursache untersuchen lassen')],
      vorschlag: 'Prüfen, ob Wetter oder geänderte Nutzung den Wert erklärt.',
    };
  }

  if (b.quelle === 'bmw') {
    if (/offen|unverriegelt/.test(g)) return { frage: 'Steht das Auto absichtlich offen?', optionen: [BEHOBEN('Geschlossen und verriegelt'), OK('Absichtlich, wird gerade benutzt')], vorschlag: 'Nachsehen und verriegeln.' };
    if (/reifendruck/.test(g)) return { frage: 'Wird der Reifendruck angepasst?', optionen: [BEHOBEN('Druck angepasst'), OK('Die Abweichung ist unkritisch')], vorschlag: 'Beim nächsten Tanken oder Laden anpassen.' };
    if (/soc/.test(g)) return { frage: 'Reicht die Ladung für die nächste Fahrt?', optionen: [OK('Ja, reicht'), BEHOBEN('Auto ist angesteckt')], vorschlag: 'Heute noch anstecken.' };
    if (/rest|stream|mqtt|oauth|token/.test(g)) return { frage: 'Soll die Verbindung zu BMW erneuert werden?', optionen: [AUFTRAG('Ja, Anmeldung erneuern', 'Bitte starte die BMW-Anmeldung neu und gib mir den Link zum Bestätigen.'), BEWUSST('Vorerst ohne BMW-Daten')], vorschlag: 'Erneuern. Bis dahin sind alle BMW-Angaben veraltet.' };
  }

  if ((t = g.match(/^geraet:(.+):getrennt$/))) return { frage: `Soll ${t[1]} verbunden sein?`, optionen: [OK('Ist ausgeschaltet oder unterwegs'), BEHOBEN('Alfred-App dort wieder gestartet'), BEWUSST('Wird selten benutzt: nicht mehr melden')], vorschlag: 'Nichts tun, wenn das Gerät aus ist. Sonst die Alfred-App dort starten.' };
  if ((t = g.match(/^geraet:(.+):laufwerk:(.+)$/))) {
    const wert = laufwerkWert(t[2], b.detail ?? '');
    return { titel: `${t[1]}: Laufwerk ${t[2]} wird voll`, lage: `${t[1]}: Laufwerk ${t[2]} wird voll${wert ? ` (${wert})` : ''}.`, frage: 'Platz schaffen, oder reicht es so?', optionen: [AUFTRAG('Alfred große und alte Dateien suchen lassen', `Such bitte auf ${zitat(t[1])}, Laufwerk ${t[2]}, die größten und ältesten Dateien und Ordner. Nur auflisten, nichts löschen.`), BEHOBEN('Platz geschafft'), BEWUSST('Der Platz reicht')], vorschlag: 'Große und alte Dateien auf dem Laufwerk ansehen.' };
  }
  if ((t = g.match(/^geraet:(.+):akku$/))) return { frage: `Wird ${t[1]} bald angesteckt?`, optionen: [BEHOBEN('Angesteckt'), OK('Wird gerade nicht gebraucht')], vorschlag: 'Anstecken.' };
  if ((t = g.match(/^geraet:(.+):verbindungsschleife$/))) return { frage: `Soll die Alfred-App auf ${t[1]} neu gestartet werden?`, optionen: [BEHOBEN('App neu gestartet'), UNTERSUCHEN(b)], vorschlag: 'App auf dem Gerät beenden und neu starten.' };

  if (/^mikrotik:.*:neu-down$/.test(g)) return { frage: 'Wurde dort ein Kabel oder Gerät absichtlich entfernt?', optionen: [OK('Ja, absichtlich'), BEHOBEN('Kabel oder Gerät wieder angeschlossen')], vorschlag: 'Kabel und Gegenstelle prüfen.' };
  if ((t = g.match(/^(?:proxmox|arbeitsspeicher):(.+?)(?::ram)?$/)) && (/:ram$/.test(g) || g.startsWith('arbeitsspeicher:'))) return {
    frage: `Braucht ${t[1]} mehr Arbeitsspeicher?`,
    optionen: [AUFTRAG('Alfred einen Change für mehr Arbeitsspeicher planen lassen', `Prüf bitte den Arbeitsspeicher von ${zitat(t[1])} im Gast. Wenn er wirklich knapp ist, plane einen Change für mehr. Nur planen, nichts ausführen.`), SPAETER('Drei Tage weiter beobachten', 72), BEWUSST('Die Auslastung ist dort normal')],
    vorschlag: 'Zuerst die Auslastung im Gast ansehen. Proxmox zählt bei vielen Gästen auch den Zwischenspeicher mit.',
  };
  // v2077 — Inhalt des Sicherungsservers und Replikation (infrastruktur/sicherungsserver.ts)
  if ((t = g.match(/^sicherungsserver:(.+)$/))) return {
    frage: `Soll Alfred die Stände auf ${t[1]} untersuchen?`,
    optionen: [
      AUFTRAG('Ja, Alfred die Behebung planen lassen', `Der Sicherungsserver ${zitat(t[1]!)} meldet: ${zitat(b.titel)}. Ermittle lesend, welche Stände betroffen sind und ob es geprüfte neuere gibt, und plane die Behebung. Nur planen, nichts ausführen und keine Sicherung löschen.`),
      UNTERSUCHEN(b, 'Zuerst nur die Ursache untersuchen lassen'), BEWUSST('Ein neuerer geprüfter Stand genügt'),
    ],
    vorschlag: 'Zuerst sicherstellen, dass jeder Gast einen geprüften neueren Stand hat. Sicherungen werden nie automatisch gelöscht.',
  };
  if (/^replikation:/.test(g)) return {
    frage: 'Soll Alfred die Replikation zwischen den Nodes wieder in Gang bringen?',
    optionen: [
      AUFTRAG('Ja, Alfred die Behebung planen lassen', `Die Replikation zwischen den Proxmox-Nodes ist gestört: ${zitat(b.titel)}. Ermittle lesend die Ursache und plane die Behebung. Nur planen, nichts ausführen.`),
      UNTERSUCHEN(b, 'Zuerst nur die Ursache untersuchen lassen'), BEHOBEN('Läuft wieder'),
    ],
    vorschlag: 'Fällt ein Node aus, startet der Gast am Ziel mit dem letzten abgeglichenen Stand. Je älter der ist, desto mehr Daten fehlen.',
  };
  // v2076 — Sicherungsläufe (infrastruktur/sicherungslauf.ts)
  if ((t = g.match(/^sicherung:(.+)$/))) return {
    frage: `Soll Alfred die Sicherung auf ${t[1]} wieder in Gang bringen?`,
    optionen: [
      AUFTRAG('Ja, Alfred die Behebung planen lassen', `Die Proxmox-Sicherungen auf ${zitat(t[1]!)} sind gestört: ${zitat(b.titel)}. Ermittle lesend die Ursache und plane die Behebung. Nur planen, nichts ausführen.`),
      UNTERSUCHEN(b, 'Zuerst nur die Ursache untersuchen lassen'), BEHOBEN('Läuft wieder'),
    ],
    vorschlag: 'Hängende Läufe zuerst beenden, sie können VMs einfrieren. Danach den Sicherungsserver prüfen.',
  };
  if ((t = g.match(/^(?:proxmox:(.+):disk|speicher:([^:]+):(.+))$/))) {
    const wo = t[1] ?? `${t[2]} ${t[3]}`;
    return { frage: `Aufräumen oder vergrößern: ${wo}?`, optionen: [AUFTRAG('Alfred aufschlüsseln lassen, was den Platz belegt', `Schlüssle bitte auf, was den Platz auf ${zitat(wo)} belegt. Nur lesend, nichts löschen.`), AUFTRAG('Alfred das Vergrößern planen lassen', `Plane bitte einen Change, um ${zitat(wo)} zu vergrößern. Nur planen, nichts ausführen.`), BEWUSST('Der Platz reicht')], vorschlag: 'Zuerst aufschlüsseln lassen, was den Platz belegt.' };
  }
  if ((t = g.match(/^proxmox:(.+):offline$/))) return { frage: `Ist ${t[1]} absichtlich ausgeschaltet?`, optionen: [OK('Ja, absichtlich'), UNTERSUCHEN(b, 'Nein: Alfred Host und Netz prüfen lassen')], vorschlag: 'Sofort prüfen, ob der Host erreichbar ist.' };
  if ((t = g.match(/^unifi:device:(.+)$/))) return { frage: `Soll ${t[1]} in Betrieb sein?`, optionen: [BEHOBEN('Strom oder Netzwerkkabel wieder angeschlossen'), BEWUSST('Gerät ist bewusst aus')], vorschlag: 'Stromversorgung und Netzwerkkabel prüfen.' };
  if (/^unifi:/.test(g)) return { frage: 'Gibt es gerade Probleme mit Internet oder WLAN?', optionen: [OK('Nein, läuft'), UNTERSUCHEN(b, 'Ja: Alfred die UniFi-Protokolle ansehen lassen')], vorschlag: 'Die offene Meldung in UniFi ansehen.' };
  if (/health-check-failed/.test(g)) return { frage: 'Ist der Dienst selbst gestört oder nur die Abfrage?', optionen: [BEHOBEN('Dienst läuft wieder'), OK('Einzelner Aussetzer')], vorschlag: 'Oberfläche des Dienstes öffnen. Lädt sie, ist es nur die Abfrage.' };
  if (/^homeassistant:.*unavailable/.test(g)) return { frage: 'Sind diese Geräte ausgeschaltet oder gestört?', optionen: [OK('Absichtlich aus'), BEHOBEN('Integration neu geladen oder Gerät wieder verbunden'), BEWUSST('Bleibt so')], vorschlag: 'Prüfen, ob alle betroffenen Entitäten zu einer Integration gehören.' };

  if (b.quelle === 'haus-check') {
    const r = g.slice(0, 2);
    if (r === 'A1') return { frage: 'Automation anpassen oder löschen?', optionen: [BEHOBEN('Auf das neue Gerät umgestellt'), BEHOBEN('Automation gelöscht'), BEWUSST('Bleibt so')], vorschlag: 'Ist das Gerät ersetzt, umstellen. Sonst löschen.' };
    if (r === 'A2' || r === 'A3') return { frage: 'Wird die Automation noch gebraucht?', optionen: [BEHOBEN('Automation gelöscht'), BEWUSST('Bewusst behalten')], vorschlag: r === 'A3' ? 'Löschen, wenn sie niemand vermisst.' : 'Zuerst prüfen, ob der Auslöser noch lebt.' };
    if (r === 'B1' || r === 'B2') return { frage: 'Ist das Gerät noch in Betrieb?', optionen: [BEHOBEN('Wieder verbunden'), BEHOBEN('In Home Assistant entfernt'), BEWUSST('Bewusst aus')], vorschlag: 'Gibt es das Gerät nicht mehr, in Home Assistant entfernen.' };
  }
  if (b.quelle === 'licht') return { frage: 'Ist die geänderte Einschaltdauer gewollt?', optionen: [BEWUSST('Ja, so gewollt'), UNTERSUCHEN(b, 'Nein: Alfred Automation und Melder prüfen lassen')], vorschlag: 'Prüfen, ob sich die Nutzung des Raums geändert hat.' };
  if (b.quelle === 'lebenszeichen') return { frage: 'Behindert dich dieser Ausfall gerade?', optionen: [UNTERSUCHEN(b), BEHOBEN('Läuft wieder')], vorschlag: 'Die Ursache untersuchen lassen.' };

  return { frage: 'Ist das ein Problem?', optionen: [BEHOBEN('Ja, und es ist behoben'), UNTERSUCHEN(b), BEWUSST('Nein, das ist normal')], vorschlag: 'Die Ursache untersuchen lassen, wenn es nicht erklärbar ist.' };
}

/** Karte zu einem Befund; `u` ist das Ergebnis des Nachforschens zu DIESEM Auftreten. */
export function karteFuer(b: KarteBefund, u?: Pick<Untersuchung, 'hypothese' | 'sicherheit' | 'belege'>): Karte {
  const v = vorlage(b);
  // Was nie stummgeschaltet werden darf, bekommt auch keine Option dazu
  const s = { quelle: b.quelle, gegenstand: vorgangGegenstand(b.quelle, b.gegenstand) };
  const nie = nieStummschaltbar(s);
  const optionen = v.optionen.map(o => (nie && o.kuenftig === 'stumm' ? { text: o.text, art: o.art } : o))
    .map(o => { const folge = folgeText(o); return { ...o, ...(folge ? { folge } : {}), ...(standardErlaubt(s, o) ? { standard: true } : {}) }; });
  const mitDiagnose = u && u.sicherheit !== 'niedrig' && u.hypothese.trim() && u.belege.length > 0;
  return {
    lage: v.lage ?? b.titel, frage: v.frage, optionen, vorschlag: v.vorschlag,
    ...(mitDiagnose ? { diagnose: { text: u.hypothese.trim(), sicherheit: u.sicherheit as 'mittel' | 'hoch', belege: u.belege.slice(0, 4).map(x => x.text) } } : {}),
  };
}

/** Untersuchung aus dem Zustand des Nachforschens; Ergebnisse eines früheren Auftretens desselben Befunds gelten nicht. */
export function untersuchungAus(json: string | null | undefined, entstanden: string): Pick<Untersuchung, 'hypothese' | 'sicherheit' | 'belege'> | undefined {
  if (!json) return undefined;
  try {
    const e = JSON.parse(json) as Partial<Untersuchung> & { zeit?: string };
    if (!e.zeit || !(Date.parse(e.zeit) >= Date.parse(entstanden))) return undefined;
    if (typeof e.hypothese !== 'string' || !e.sicherheit || !Array.isArray(e.belege)) return undefined;
    return { hypothese: e.hypothese, sicherheit: e.sicherheit, belege: e.belege };
  } catch { return undefined; }
}

/** Offener Befund zu einem Vorgang: der gleiche Schlüssel zuerst, sonst einer, der daran hängt. */
export function befundZuVorgang<T extends { quelle: string; gegenstand: string; vorgangId?: string }>(v: { id: string; dedupeKey?: string }, offene: readonly T[]): T | undefined {
  const s = befundSchluesselAus(v.dedupeKey);
  return (s && offene.find(b => b.quelle === s.quelle && b.gegenstand === s.gegenstand)) ?? offene.find(b => b.vorgangId === v.id);
}

/** Karte für einen offenen Befund-Vorgang; ohne offenen Befund aus Schlüssel und Titel des Vorgangs. */
export function karteZuVorgang(
  v: { id: string; titel: string; ziel?: string; dedupeKey?: string }, befund: (KarteBefund & { vorgangId?: string }) | undefined,
  u?: Pick<Untersuchung, 'hypothese' | 'sicherheit' | 'belege'>,
): Karte | undefined {
  const s: BefundSchluessel | null = befundSchluesselAus(v.dedupeKey);
  if (!s) return undefined;
  return karteFuer(befund ?? { ...s, titel: v.titel, detail: v.ziel }, u);
}

/** Felder eines neuen Befund-Vorgangs — eine Stelle für Weltmodell-Abgleich und „als Vorgang anlegen" aus der App. */
export function befundVorgangFelder(userId: string, b: KarteBefund, herkunft: string, jetzt = Date.now()): {
  userId: string; titel: string; ziel: string; besitzer: 'user'; status: 'offen'; naechsterSchritt: string; frist: string; quelle: 'befund';
  autonomie: 'bestaetigen'; dedupeKey: string; kategorie: string; begruendung: string;
} {
  const v = vorlage(b);
  return {
    userId, titel: (v.titel ?? b.titel).slice(0, 200),
    ziel: v.lage ?? b.detail?.split('\n')[0] ?? `Befund ${b.quelle}/${b.gegenstand}`, // v1380 — Ziel = betroffene Zeile, nicht der ganze Abschnitt
    besitzer: 'user', status: 'offen', naechsterSchritt: v.frage, frist: new Date(jetzt + 14 * 86_400_000).toISOString(), quelle: 'befund', autonomie: 'bestaetigen',
    dedupeKey: `befund:${b.quelle}:${vorgangGegenstand(b.quelle, b.gegenstand)}`, kategorie: quelleZuKategorie(b.quelle), begruendung: `Befund ${b.quelle}/${b.gegenstand} ${herkunft}`,
  };
}
