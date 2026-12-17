// Sucht die offene Bestätigung einer Gerätesitzung (chatId sitzung:…) mit einem Suchwort in der Beschreibung und gibt sie frei.
const fs = require('fs'); const https = require('https');
const env = Object.fromEntries(fs.readFileSync('/root/alfred/.env', 'utf8').split('\n').filter(l => /^[A-Z_]+=/.test(l)).map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, '').replace(/\r$/, '')]; }));
const suche = (process.argv[2] || '').toLowerCase();
const req = (method, path) => new Promise((resolve, reject) => {
  const r = https.request({ host: '127.0.0.1', port: 3420, path, method, headers: { Authorization: `Bearer ${env.ALFRED_API_TOKEN}` }, rejectUnauthorized: false }, (res) => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  r.on('error', reject); r.end();
});
(async () => {
  for (let i = 0; i < 12; i++) {
    const { body } = await req('GET', '/api/confirmations/pending');
    let j; try { j = JSON.parse(body); } catch { j = {}; }
    const liste = Array.isArray(j) ? j : (j.confirmations || j.pending || []);
    const treffer = liste.find(c => { const d = String(c.description || '').toLowerCase(); return d.includes('aktualisieren') && d.includes(suche); });
    if (treffer) {
      console.log('gefunden', treffer.id, treffer.platform, treffer.chatId, String(treffer.description).slice(0, 80));
      const a = await req('POST', `/api/confirmations/${encodeURIComponent(treffer.id)}/approve`);
      console.log('approve', a.status, a.body.slice(0, 80));
      return;
    }
    await new Promise(r => setTimeout(r, 2500));
  }
  console.log('keine passende Bestätigung gefunden');
})().catch(e => console.log('fehler', e.message));
