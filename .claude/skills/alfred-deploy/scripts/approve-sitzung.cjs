// Gibt GENAU die offene Selbstupdate-Bestätigung für die übergebene Version frei.
// Abgleich über strukturierte Felder (skillName/skillParams), nie über den Beschreibungstext.
// Fail-closed: keine oder mehrere Treffer → nichts freigeben.
const fs = require('fs'); const https = require('https');
const version = process.argv[2] || '';
if (!/^0\.19\.0-jarvis\.[0-9]+$/.test(version)) { console.log('ungültige Version, Abbruch'); process.exit(2); }
const env = Object.fromEntries(fs.readFileSync('/root/alfred/.env', 'utf8').split('\n').filter(l => /^[A-Z_]+=/.test(l)).map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, '').replace(/\r$/, '')]; }));
const req = (method, path) => new Promise((resolve, reject) => {
  const r = https.request({ host: '127.0.0.1', port: 3420, path, method, headers: { Authorization: `Bearer ${env.ALFRED_API_TOKEN}` }, rejectUnauthorized: false }, (res) => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  r.on('error', reject); r.end();
});
const passt = (c) => c && c.status !== 'approved' && c.skillName === 'selbstupdate'
  && c.skillParams && c.skillParams.action === 'aktualisieren'
  && c.skillParams.quelle === 'datei' && c.skillParams.version === version;
(async () => {
  for (let i = 0; i < 12; i++) {
    const { body } = await req('GET', '/api/confirmations/pending');
    let j; try { j = JSON.parse(body); } catch { j = {}; }
    const liste = Array.isArray(j) ? j : (j.confirmations || []);
    const treffer = liste.filter(passt);
    if (treffer.length > 1) { console.log(`nicht eindeutig: ${treffer.length} passende Bestätigungen, nichts freigegeben`); process.exit(3); }
    if (treffer.length === 1) {
      const t = treffer[0];
      console.log('gefunden', t.id, t.platform, t.chatId, String(t.description).slice(0, 80));
      const a = await req('POST', `/api/confirmations/${encodeURIComponent(t.id)}/approve`);
      console.log('approve', a.status, a.body.slice(0, 80));
      return;
    }
    await new Promise(r => setTimeout(r, 2500));
  }
  console.log('keine passende Bestätigung gefunden');
  process.exit(4);
})().catch(e => { console.log('fehler', e.message); process.exit(1); });
