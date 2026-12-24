const https = require('https');
require('dotenv').config();
const PORT = process.env.PORT || 3000;
function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const r = https.request({ method, hostname: '127.0.0.1', port: PORT, path: p, rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, res => { let d=''; res.on('data', c=>d+=c); res.on('end', ()=>{ try{resolve(JSON.parse(d));}catch{resolve(d);} }); });
    r.on('error', reject); if(body) r.write(JSON.stringify(body)); r.end();
  });
}
async function main() {
  const login = await req('POST', '/api/auth/admin/login', { username:'admin', password: process.env.CBT_ADMIN_PASSWORD });
  console.log('login keys:', Object.keys(login));
  const r = await req('GET', '/api/meta/classes', null, login.token);
  console.log('classes response:', JSON.stringify(r).substring(0, 300));
}
main().catch(e => console.error(e.message));
