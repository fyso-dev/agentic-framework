const fs = require('node:fs');
const path = require('node:path');
const {loopbackPort} = require('./private-loopback.cjs');

async function request(port, route, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${loopbackPort(port)}${route}`, {
    headers, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return response.json();
}

async function check(service, env = process.env) {
  switch (service) {
    case 'dagu': {
      if (!env.FYSO_ADMIN_USER || !env.FYSO_ADMIN_PASSWORD) throw Error('Dagu credentials are unavailable.');
      const proof = Buffer.from(`${env.FYSO_ADMIN_USER}:${env.FYSO_ADMIN_PASSWORD}`).toString('base64');
      await request(env.FYSO_DAGU_PORT, '/api/v1/health', {Authorization: `Basic ${proof}`});
      break;
    }
    case 'omb': {
      await request(env.FYSO_OMB_WEBHOOK_PORT, '/health');
      const expected = fs.readFileSync(path.join(env.FYSO_DATA, 'omb/environment-id'), 'utf8').trim();
      const result = await request(env.FYSO_OMB_PORT, '/.well-known/openmausbot/environment');
      if (!expected || result.environmentId !== expected) throw Error('OpenMausBot environment ID does not match this project.');
      break;
    }
    case 'web-auth': {
      const address = env.FYSO_AUTH_UPSTREAM || `127.0.0.1:${env.FYSO_AUTH_PORT}`;
      const match = /^(?:localhost|127\.0\.0\.1):(\d+)$/.exec(address);
      if (!match) throw Error('Windows web auth requires an explicit loopback address.');
      await request(match[1], '/api/healthz');
      break;
    }
    case 'connector-setup':
      await request(env.FYSO_CONNECTOR_SETUP_PORT, '/health');
      break;
    default:
      throw Error('Unknown Windows health check.');
  }
}

if (require.main === module) {
  check(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = {check};
