const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { createFirewall, firewallOptionsFromEnv } = require('../dist/firewall');

let checks = 0;
function ok(value, message) { assert.ok(value, message); checks += 1; }

function start(options = {}) {
  const app = express();
  app.set('trust proxy', true);
  const firewall = createFirewall(options);
  app.use(firewall.middleware);
  app.use((_req, res) => res.status(200).json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  return new Promise((resolve) => server.once('listening', () => resolve({ server, firewall })));
}

function request(server, path, options = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const req = http.request({
      host: '127.0.0.1', port: address.port, path, method: options.method || 'GET',
      headers: { 'X-Forwarded-For': options.ip || '198.51.100.10', ...(options.headers || {}) },
      agent: options.agent === undefined ? false : options.agent,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function close(server) { await new Promise((resolve) => server.close(resolve)); }

(async () => {
  ok(firewallOptionsFromEnv({ FIREWALL_ENABLED: '0' }).enabled === false, 'FIREWALL_ENABLED=0 disables firewall');
  assert.throws(() => createFirewall({ blocklist: ['10.0.0.1/33'] }), /Invalid firewall IP\/CIDR/);
  checks += 1;

  let item = await start({ blocklist: ['203.0.113.7', '198.51.100.0/24'] });
  ok((await request(item.server, '/ok', { ip: '203.0.113.7' })).status === 403, 'blocklist IP');
  ok((await request(item.server, '/ok', { ip: '198.51.100.44' })).status === 403, 'blocklist CIDR');
  await close(item.server);

  item = await start({ waf: true, banThreshold: 100 });
  const blocked = [
    '/api/%2e%2e%2fsecret', '/api/%252e%252e%252fsecret', '/api/a%27%20or%20%271%27=%271',
    '/api/<script>alert(1)</script>', '/api/a;%20cat%20/etc/passwd', '/api/.env', '/api/.git/config', '/api/employees?q=%3Cscript%3E',
  ];
  for (const path of blocked) ok((await request(item.server, path)).status === 403, `WAF blocks ${path}`);
  ok((await request(item.server, '/api/employees', { headers: { 'User-Agent': 'sqlmap/1.8' } })).status === 403, 'WAF blocks scanner User-Agent');
  const valid = await request(item.server, '/api/list?search=Nguy%E1%BB%85n&month=2026-12&q=select');
  ok(valid.status === 200, 'WAF does not block valid query values');
  ok((await request(item.server, '/api/list', { method: 'TRACE' })).status === 405, 'TRACE is rejected');
  ok((await request(item.server, '/' + 'a'.repeat(2050))).status === 414, 'long URL is rejected');
  ok((await request(item.server, '/api/data', { headers: { 'Content-Length': String(1024 * 1024 + 1) }, agent: false })).status === 413, 'large body header is rejected');
  ok((await request(item.server, '/api/kiosk', { method: 'POST', headers: { 'Content-Length': String(1024 * 1024 + 1) }, agent: false })).status === 200, 'kiosk allows up to 2MB');
  await close(item.server);

  item = await start({ waf: false });
  ok((await request(item.server, '/api/.env')).status === 200, 'WAF can be disabled');
  await close(item.server);

  item = await start({ rateMax: 2, authRateMax: 1 });
  ok((await request(item.server, '/api/a', { ip: '198.51.100.20' })).status === 200, 'normal request passes');
  ok((await request(item.server, '/api/a', { ip: '198.51.100.20' })).status === 200, 'second request passes');
  const rateLimited = await request(item.server, '/api/a', { ip: '198.51.100.20' });
  ok(rateLimited.status === 429 && rateLimited.headers['retry-after'], 'general rate limit returns 429 and Retry-After');
  ok((await request(item.server, '/api/a', { ip: '198.51.100.21' })).status === 200, 'rate limit is isolated per IP');
  ok((await request(item.server, '/health', { ip: '198.51.100.20' })).status === 200, 'health bypasses rate limit');
  ok((await request(item.server, '/api/auth/login', { method: 'POST', ip: '198.51.100.22' })).status === 200, 'auth request passes');
  const authLimited = await request(item.server, '/api/auth/login', { method: 'POST', ip: '198.51.100.22' });
  ok(authLimited.status === 429, 'auth route has separate rate limit');
  ok((await request(item.server, '/api/a', { ip: '198.51.100.23' })).headers['ratelimit-limit'] === '2', 'rate limit headers are attached');
  await close(item.server);

  item = await start({ rateMax: 1, allowlist: ['198.51.100.30'] });
  ok((await request(item.server, '/api/a', { ip: '198.51.100.30' })).status === 200 && (await request(item.server, '/api/a', { ip: '198.51.100.30' })).status === 200, 'allowlist bypasses rate limit');
  ok((await request(item.server, '/api/../secret', { ip: '198.51.100.30' })).status === 403, 'allowlist still goes through WAF');
  ok(item.firewall.snapshot().bans.length === 0, 'allowlist IP is not auto-banned');
  await close(item.server);

  item = await start({ waf: false, rateMax: 100, banThreshold: 2 });
  await request(item.server, '/api/a', { method: 'TRACE', ip: '198.51.100.40' });
  await request(item.server, '/api/a', { method: 'TRACE', ip: '198.51.100.40' });
  const banned = await request(item.server, '/api/a', { ip: '198.51.100.40' });
  ok(banned.status === 403 && banned.headers['retry-after'], 'repeated violations auto-ban IP');
  ok(item.firewall.unban('::ffff:198.51.100.40') === true, 'unban normalizes IPv4-mapped IP');
  ok((await request(item.server, '/api/a', { ip: '198.51.100.40' })).status === 200, 'unban restores access');
  ok(!banned.body.includes('method') && !banned.body.includes('automatic_ban'), 'response does not reveal rule name');
  item.firewall.dispose();
  await close(item.server);

  item = await start({ enabled: false, blocklist: ['198.51.100.50'], waf: true, rateMax: 1 });
  ok((await request(item.server, '/api/.env', { ip: '198.51.100.50' })).status === 200, 'FIREWALL_ENABLED=0 behavior disables all checks');
  await close(item.server);

  console.log(`firewall checks passed: ${checks}`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
