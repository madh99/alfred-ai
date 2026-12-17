const fs=require('fs'),https=require('https');
const env=Object.fromEntries(fs.readFileSync('/root/alfred/.env','utf8').split('\n').filter(l=>/^[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf('=');return[l.slice(0,i),l.slice(i+1).trim().replace(/^["']|["']$/g,'')]}));
const id=process.argv[2];
const r=https.request({host:'127.0.0.1',port:3420,path:'/api/confirmations/'+encodeURIComponent(id)+'/approve',method:'POST',headers:{Authorization:'Bearer '+env.ALFRED_API_TOKEN},rejectUnauthorized:false},s=>{let b='';s.on('data',d=>b+=d);s.on('end',()=>console.log(s.statusCode,b.slice(0,300)))});r.end();
