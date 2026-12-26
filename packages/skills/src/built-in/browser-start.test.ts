import { describe, it, expect, vi } from 'vitest';
import { starteBrowser } from './browser-start.js';

const fehlt = new Error('Could not find Chrome (ver. 160.0.8195.19). This can occur if either …');
describe('v2045 — passender Chrome wird nachgeladen', () => {
  it('lädt genau die verlangte Version und startet dann; gleichzeitige Starts teilen den Download', async () => {
    let da = false; const install = vi.fn(async () => { await new Promise(r => setTimeout(r, 5)); da = true; });
    const launch = async () => { if (!da) throw fehlt; return 'ok'; };
    expect(await Promise.all([starteBrowser(launch, async () => ({ install })), starteBrowser(launch, async () => ({ install }))])).toEqual(['ok', 'ok']);
    expect(install).toHaveBeenCalledTimes(1); expect(install.mock.calls[0]).toEqual([expect.objectContaining({ browser: 'chrome', buildId: '160.0.8195.19' })]);
  });
  it('andere Fehler bleiben unverändert; gescheiterter Download nennt Version und Grund', async () => {
    const install = vi.fn(async () => { throw new Error('ENOSPC'); });
    await expect(starteBrowser(async () => { throw new Error('Failed to launch'); }, async () => ({ install }))).rejects.toThrow('Failed to launch'); expect(install).not.toHaveBeenCalled();
    await expect(starteBrowser(async () => { throw fehlt; }, async () => ({ install }))).rejects.toThrow(/160\.0\.8195\.19 fehlt.*ENOSPC/);
  });
});
