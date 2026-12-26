import os from 'node:os';
import path from 'node:path';

/**
 * v2045 — das Selbstupdate installiert ohne Browser-Download (PUPPETEER_SKIP_DOWNLOAD). Braucht eine neue Puppeteer-Version einen
 * neueren Chrome als den vorhandenen, scheiterte jeder Start. Jetzt wird genau die verlangte Version einmal nachgeladen.
 */
export interface BrowserLader { install(o: { browser: string; buildId: string; cacheDir: string }): Promise<unknown> }

export const verlangteVersion = (fehler: string): string | undefined => /Could not find Chrome \(ver\. (\d+(?:\.\d+){3})\)/.exec(fehler)?.[1];

let laeuft: Promise<unknown> | undefined;

export async function starteBrowser<T>(launch: () => Promise<T>, ladeLader: () => Promise<BrowserLader> = async () => (await (Function('return import("@puppeteer/browsers")')() as Promise<BrowserLader>))): Promise<T> {
  try { return await launch(); } catch (e) {
    const buildId = verlangteVersion((e as Error).message); if (!buildId) throw e;
    try {
      // gleichzeitige Starts (Browser und Einkauf) teilen sich einen Download
      laeuft ??= ladeLader().then(l => l.install({ browser: 'chrome', buildId, cacheDir: process.env.PUPPETEER_CACHE_DIR ?? path.join(os.homedir(), '.cache', 'puppeteer') })).finally(() => { laeuft = undefined; });
      await laeuft;
    } catch (f) { throw new Error(`Chrome ${buildId} fehlt und ließ sich nicht laden: ${(f as Error).message}`); }
    return launch();
  }
}
