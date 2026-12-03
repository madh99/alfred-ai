/**
 * v1998 — Registrierung des Lese-Bausteins „docker.laufzeit_abweichung“. Eigenes Modul, beim Start geladen (alfred.ts, vor der ersten
 * Verwendung eines Linux-Bausteins — das Register friert danach ein); laufzeit.ts selbst bleibt ohne Seiteneffekt.
 */
import { registriereLinuxBaustein } from '../../fernzugriff/linux-bausteine.js';
import { LAUFZEIT_BAUSTEIN, laufzeitLeseSkript } from './laufzeit.js';

registriereLinuxBaustein<{ container?: unknown }>(LAUFZEIT_BAUSTEIN, laufzeitLeseSkript);
