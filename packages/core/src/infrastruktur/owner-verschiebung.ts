/**
 * v2056 — Realfall 28.12.2026 (unbound-Change 34783317): Der erste Plan wurde wegen Formfehlern abgewiesen (mehrdeutige Hostnamen,
 * fehlende pruefung/rueckweg). Statt sie zu beheben, kam er mit sechs von elf Schritten als Owner-Handarbeit zurück und wurde angenommen.
 * Der Wächter merkt sich die abgewiesene Fassung und weist die Neufassung EINMAL ab, wenn Aktionen zu Owner-Schritten geworden sind.
 * Beim zweiten Mal geht sie durch (es kann echte Gründe geben), der Owner bekommt aber einen deutlichen Hinweis — nie eine Sackgasse.
 */
interface Merker { zeit: number; owner: number; aktionen: number; assets: Set<string>; gemahnt: boolean }

const GILT_MS = 60 * 60_000;

/** Zählt über alle Pläne eines Aufrufs; unbekannte Formen zählen als leer. */
export function zaehleSchritte(plaene: unknown): { owner: number; aktionen: number; assets: Set<string> } {
  const aus = { owner: 0, aktionen: 0, assets: new Set<string>() };
  for (const p of Array.isArray(plaene) ? plaene : [plaene]) {
    const r = p && typeof p === 'object' ? p as Record<string, unknown> : {};
    for (const b of Array.isArray(r.betroffen) ? r.betroffen : []) if (typeof b === 'string') aus.assets.add(b.trim().toLowerCase());
    for (const s of Array.isArray(r.schritte) ? r.schritte : []) {
      const art = String((s as Record<string, unknown> | null)?.art ?? '').trim().toLowerCase();
      if (art === 'owner') aus.owner++; else if (art === 'aktion') aus.aktionen++;
    }
  }
  return aus;
}

export class OwnerVerschiebung {
  private readonly merker = new Map<string, Merker>();
  constructor(private readonly jetzt: () => number = Date.now) {}

  /** Nach einer Abweisung: die ERSTE Fassung bleibt der Maßstab, damit schrittweises Verschieben auch auffällt. */
  abgewiesen(key: string, plaene: unknown): void {
    const alt = this.gueltig(key); const z = zaehleSchritte(plaene);
    if (alt && this.gleichesVorhaben(alt, z.assets)) { alt.zeit = this.jetzt(); return; }
    this.merker.set(key, { zeit: this.jetzt(), ...z, gemahnt: false });
  }

  angenommen(key: string): void { this.merker.delete(key); }

  /** `mahnung` = abweisen; `hinweis` = annehmen und dem Owner sagen. */
  pruefe(key: string, plaene: unknown): { mahnung?: string; hinweis?: string } {
    const alt = this.gueltig(key); if (!alt) return {};
    const neu = zaehleSchritte(plaene);
    if (!this.gleichesVorhaben(alt, neu.assets) || neu.owner <= alt.owner || neu.aktionen >= alt.aktionen) return {};
    const mehr = neu.owner - alt.owner;
    const was = `${mehr} ${mehr === 1 ? 'Schritt ist' : 'Schritte sind'} nach der Abweisung zu Handarbeit des Owners geworden`;
    if (alt.gemahnt) return { hinweis: `${was} — vorher waren es Aktionen. Bitte prüfen, ob das wirklich nötig ist.` };
    alt.gemahnt = true;
    return { mahnung: `${was}. Formfehler behebst du selbst: volle Asset-ID, pruefung und rueckweg ergänzen, Schritt als aktion belassen. owner ist nur für Dinge, die kein Skill kann (Hardware, fremde Konten, Entscheidungen)` };
  }

  private gueltig(key: string): Merker | undefined {
    const m = this.merker.get(key);
    if (m && this.jetzt() - m.zeit > GILT_MS) { this.merker.delete(key); return undefined; }
    return m;
  }

  /** Die Neufassung nennt oft volle IDs statt Namen — ohne gemeinsamen Eintrag gilt sie trotzdem als dasselbe, wenn eine Seite IDs nutzt. */
  private gleichesVorhaben(alt: Merker, neu: Set<string>): boolean {
    if (!alt.assets.size || !neu.size) return true;
    if ([...neu].some(a => alt.assets.has(a))) return true;
    const istId = (a: string) => /^[0-9a-f]{8}(-|$)/.test(a) || a.includes(':');
    return [...neu].some(istId) !== [...alt.assets].some(istId);
  }
}
