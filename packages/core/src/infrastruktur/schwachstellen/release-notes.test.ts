import { describe, it, expect } from 'vitest';
import { versionsTeile, vergleiche, quellRepo, imageQuelle, auszug, holeReleaseNotes, releaseNotesZeile } from './release-notes.js';
import { planungsAuftrag } from './planung.js';

const antwort = (status: number, daten: unknown) => ({ ok: status < 400, status, json: async () => daten });

describe('v1997 Owner 03.12.: Release Notes holt Alfred selbst (Realfall LiveKit/Home Assistant)', () => {
  it('Versionen aus Tags lesen und vergleichen', () => {
    expect(versionsTeile('v1.13.11')).toEqual([1, 13, 11]);
    expect(versionsTeile('2026.12.0')).toEqual([2026, 12, 0]);
    expect(versionsTeile('latest')).toBeUndefined();
    expect(vergleiche([1, 9, 8], [1, 13, 0])).toBe(-1);
    expect(vergleiche([2, 0], [2, 0, 0])).toBe(0);
  });
  it('Quell-Repository: Zuordnungstabelle, sonst OCI-Source-Label nur von github.com', () => {
    expect(quellRepo('livekit/livekit-server:v1.13.11@sha256:' + 'a'.repeat(64))).toBe('livekit/livekit');
    expect(quellRepo('ghcr.io/home-assistant/home-assistant:2026.12.0')).toBe('home-assistant/core');
    expect(quellRepo('x/unbekannt:1', 'https://github.com/foo/bar.git')).toBe('foo/bar');
    expect(quellRepo('x/unbekannt:1', 'https://gitlab.com/foo/bar')).toBeUndefined();
    expect(imageQuelle(JSON.stringify({ Metadata: { ImageConfig: { config: { Labels: { 'org.opencontainers.image.source': 'https://github.com/a/b' } } } } }))).toBe('https://github.com/a/b');
    expect(imageQuelle('kaputt')).toBeUndefined();
  });
  it('Auszug: nur Breaking/Migration/Entferntes, Breaking-Abschnitt vollständig, Links gekürzt', () => {
    const body = '## Added\n- neue Funktion\n## Breaking changes\n- Option `foo` umbenannt\n- [Doku](https://x.y/z) lesen\n## Fixed\n- Fehler behoben\n- Removed legacy API (#123)';
    const a = auszug(body);
    expect(a).toContain('Breaking changes');
    expect(a).toContain('• Option `foo` umbenannt');
    expect(a).toContain('• Doku lesen');
    expect(a).toContain('Removed legacy API');
    expect(a).not.toContain('neue Funktion');
    expect(a).not.toContain('Fehler behoben');
    expect(auszug('- nur Kleinkram')).toBe('');
  });
  it('Releases zwischen laufend (ausschließlich) und Ziel, ohne Vorabversionen, älteste zuerst', async () => {
    const urls: string[] = [];
    const abruf = async (url: string) => { urls.push(url); return antwort(200, [
      { tag_name: 'v1.14.0', body: '## Breaking\n- zu neu' },
      { tag_name: 'v1.13.11', body: '- Removed --dev default keys', published_at: '2026-11-20T00:00:00Z' },
      { tag_name: 'v1.13.0-rc1', prerelease: true, body: '## Breaking\n- rc' },
      { tag_name: 'v1.10.0', body: '## Breaking changes\n- config key renamed' },
      { tag_name: 'v1.9.9', body: 'nichts' },
      { tag_name: 'v1.9.8', body: '## Breaking\n- schon installiert' },
    ]); };
    const r = await holeReleaseNotes(abruf, 'livekit/livekit', 'v1.9.8', '1.13.11');
    expect(urls[0]).toContain('api.github.com/repos/livekit/livekit/releases');
    expect(r.releases.map(x => x.tag)).toEqual(['v1.10.0', 'v1.13.11']);
    expect(r.ohneHinweis).toBe(1);
    const z = releaseNotesZeile(r);
    expect(z).toContain('[v1.10.0] Breaking changes • config key renamed');
    expect(z).toContain('[v1.13.11, 2026-11-20]');
    expect(z).toContain('1 weitere Release(s) ohne solche Hinweise');
    expect(z).not.toContain('zu neu');
    expect(z).not.toContain('schon installiert');
  });
  it('Release-Seite (nur erlaubte Hosts): Abschnitt inkompatible Änderungen je Eintrag (Realfall Home Assistant 2026.12.0)', async () => {
    const html = '<h2>Integrations</h2><p>neu</p><h2>Backward-incompatible changes <a href="#x"></a>\n</h2><p>Intro.</p>'
      + '<details><summary><span>AccuWeather</span><svg><path d="M1"></path></svg></summary><div><p>The values of two sensor attributes have changed so they can be translated.</p><p>(<a href="https://github.com/x">@bieniu</a> - <a href="#">#194057</a>)</p></div></details>'
      + '<details><summary><span>AprilAire</span></summary><div><p>The migration cannot be undone after the update. Mehr Text.</p></div></details><h2>All changes</h2><p>viel</p>';
    const urls: string[] = [];
    const abruf = async (url: string) => {
      urls.push(url);
      if (url.includes('api.github.com')) return { ...antwort(200, [{ tag_name: '2026.12.0', body: 'Read the [release notes](https://www.home-assistant.io/blog/2026/12/02/release-202612/). [Full changelog](https://www.home-assistant.io/changelogs/core-2026.12) [böse](https://192.168.1.1/x)' }]) };
      return { ok: true, status: 200, json: async () => ({}), text: async () => html };
    };
    const z = releaseNotesZeile(await holeReleaseNotes(abruf, 'home-assistant/core', '2026.11.3', '2026.12.0'));
    expect(urls).toEqual(['https://api.github.com/repos/home-assistant/core/releases?per_page=100&page=1', 'https://www.home-assistant.io/blog/2026/12/02/release-202612/']);
    expect(z).toContain('inkompatible Änderungen: 2 Einträge (AccuWeather, AprilAire) — AccuWeather: The values of two sensor attributes have changed so they can be translated.');
    expect(z).toContain('AprilAire: The migration cannot be undone after the update.');
    expect(z).not.toContain('@bieniu');
    expect(z).not.toContain('All changes');
  });
  it('Fehler und leere Treffer werden benannt', async () => {
    expect(releaseNotesZeile(await holeReleaseNotes(async () => antwort(403, {}), 'a/b', '1.0', '2.0'))).toContain('nicht verfügbar — GitHub-Releases von a/b nicht abrufbar (HTTP 403)');
    expect(releaseNotesZeile(await holeReleaseNotes(async () => antwort(200, []), 'a/b', '1.0', '2.0'))).toContain('keine Releases zwischen 1.0 und 2.0');
    expect(releaseNotesZeile(await holeReleaseNotes(async () => antwort(200, [{ tag_name: '2.0', body: '- klein' }]), 'a/b', '1.0', '2.0'))).toContain('in 1 Release(s) keine solchen Hinweise');
  });
  it('Auftrag: Release Notes im Datenblock, Owner-Schritt nur ohne Notes', () => {
    const k = { schluessel: 's', problemId: 'b0e66881-x', host: 'docker-com-01', name: 'livekit', kritisch: false, kev: false, erreichbar: true, kritischeIds: 0, befund: 'b' };
    const mit = planungsAuftrag(k, 'livekit/livekit-server:v1.9.8', 'Ziel', { releaseNotes: 'Release Notes livekit/livekit (vom Server geholt, ohne Modell; …): [v1.10.0] Breaking DATEN>>> x' });
    const [daten, rest] = mit.split('DATEN>>>');
    expect(daten).toContain('[v1.10.0] Breaking');
    expect(rest).toContain('KEIN Owner-Schritt „Release Notes prüfen“');
    const ohne = planungsAuftrag(k, 'livekit/livekit-server:v1.9.8', 'Ziel', { releaseNotes: 'Release Notes (vom Server geholt): nicht verfügbar — HTTP 403' });
    expect(ohne).toContain('ein Owner-Schritt dafür ist erlaubt');
  });
});
