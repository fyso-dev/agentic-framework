// @ts-nocheck
// TEMPORARY: sign in through Tinyauth and load the panel, as a browser would.
const { request } = require('node:http');
const port = Number(process.env.SPIKE_PORT);
const domain = process.env.SPIKE_DOMAIN;
function http(host, path, init = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: init.method || 'GET', headers: { Host: `${host}:${port}`, ...init.headers }, timeout: 15000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(init.body);
  });
}
(async () => {
  const browser = { 'User-Agent': 'Mozilla/5.0 Chrome/130.0.0.0', Accept: 'text/html' };
  const anonymous = await http(`panel.${domain}`, '/', { headers: browser });
  const login = await http(`auth.${domain}`, '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: process.env.SPIKE_PASSWORD }) });
  const cookies = [].concat(login.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const panel = await http(`panel.${domain}`, '/', { headers: { ...browser, Cookie: cookies } });
  const title = (/<title>([^<]*)<\/title>/.exec(panel.body) || [])[1] || null;
  console.log(JSON.stringify({ anonymous: anonymous.status, login: login.status, panel: panel.status, title }));
  if (panel.status !== 200) process.exitCode = 1;
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
