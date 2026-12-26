/** v2046 — Vergleich von Debian-/Ubuntu-Paketversionen nach deb-version(7): Epoche, Hauptversion, Revision; „~“ sortiert vor dem Ende */
const ordnung = (c: string | undefined): number => (c === undefined ? 0 : c === '~' ? -1 : /\d/.test(c) ? 0 : /[A-Za-z]/.test(c) ? c.charCodeAt(0) : c.charCodeAt(0) + 256);

function teil(a: string, b: string): number {
  let i = 0; let j = 0;
  while (i < a.length || j < b.length) {
    while ((i < a.length && !/\d/.test(a[i]!)) || (j < b.length && !/\d/.test(b[j]!))) {
      const d = ordnung(a[i]) - ordnung(b[j]); if (d) return d;
      i++; j++;
    }
    const x = /^\d*/.exec(a.slice(i))![0]; const y = /^\d*/.exec(b.slice(j))![0];
    i += x.length; j += y.length;
    const n = x.replace(/^0+/, ''); const m = y.replace(/^0+/, '');
    if (n.length !== m.length) return n.length - m.length;
    if (n !== m) return n < m ? -1 : 1;
  }
  return 0;
}

const zerlege = (v: string) => {
  const e = /^(\d+):(.*)$/.exec(v.trim()); const rest = e ? e[2]! : v.trim(); const i = rest.lastIndexOf('-');
  return { epoche: e ? Number(e[1]) : 0, haupt: i < 0 ? rest : rest.slice(0, i), revision: i < 0 ? '' : rest.slice(i + 1) };
};

/** < 0: a älter, 0: gleich, > 0: a neuer */
export function vergleicheDeb(a: string, b: string): number {
  const x = zerlege(a); const y = zerlege(b);
  return x.epoche - y.epoche || teil(x.haupt, y.haupt) || teil(x.revision, y.revision);
}
