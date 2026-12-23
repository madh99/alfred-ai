/**
 * v2018 — gespeicherten Zustand (JSON) lesen. Nur ein fehlender oder unlesbar geschriebener Wert gilt als leer. Ein Fehler beim
 * Zugriff wird weitergereicht: Als „leer“ behandelt, schriebe der Aufrufer den leeren Stand zurück und löschte damit den echten.
 */
export async function leseZustand<T>(hole: () => Promise<string | undefined>, leer: T): Promise<T> {
  const roh = await hole();
  if (roh === undefined) return leer;
  try { return (JSON.parse(roh) as T | null) ?? leer; } catch { return leer; }
}
