/** v2046 — CVSS-3.x-Grundwert aus dem Vektor (Formel der Spezifikation, FIRST CVSS v3.1 §7.1). OSV liefert für Debian/Ubuntu nur den Vektor. */
const AV: Record<string, number> = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 };
const AC: Record<string, number> = { L: 0.77, H: 0.44 };
const PR_U: Record<string, number> = { N: 0.85, L: 0.62, H: 0.27 };
const PR_C: Record<string, number> = { N: 0.85, L: 0.68, H: 0.5 };
const UI: Record<string, number> = { N: 0.85, R: 0.62 };
const CIA: Record<string, number> = { H: 0.56, L: 0.22, N: 0 };

const aufrunden = (x: number): number => { const i = Math.round(x * 100_000); return i % 10_000 === 0 ? i / 100_000 : (Math.floor(i / 10_000) + 1) / 10; };

/** Grundwert 0–10; kein (vollständiger) 3.x-Vektor → undefined */
export function cvss3Wert(vektor: string | undefined): number | undefined {
  if (!vektor || !/^CVSS:3\.[01]\//.test(vektor)) return undefined;
  const m = Object.fromEntries(vektor.split('/').slice(1).map(x => x.split(':') as [string, string]));
  const geaendert = m['S'] === 'C';
  const w = [AV[m['AV']!], AC[m['AC']!], (geaendert ? PR_C : PR_U)[m['PR']!], UI[m['UI']!], CIA[m['C']!], CIA[m['I']!], CIA[m['A']!]];
  if (w.some(x => x === undefined) || (m['S'] !== 'C' && m['S'] !== 'U')) return undefined;
  const [av, ac, pr, ui, c, i, a] = w as number[];
  const iss = 1 - (1 - c!) * (1 - i!) * (1 - a!);
  const wirkung = geaendert ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (wirkung <= 0) return 0;
  const ausnutzung = 8.22 * av! * ac! * pr! * ui!;
  return aufrunden(Math.min(geaendert ? 1.08 * (wirkung + ausnutzung) : wirkung + ausnutzung, 10));
}
