const assert = require('node:assert/strict');
const {once} = require('node:events');
const net = require('node:net');
const {test} = require('node:test');
const {serveHttp} = require('../template/framework/scripts/fyso-mcp.cjs');

test('MCP loopback keeps the gateway proof separate from the client bearer', async () => {
  const proxy = 'p'.repeat(43);
  const bearer = 'b'.repeat(43);
  assert.throws(() => serveHttp(49120, {}), /private MCP proxy token/);
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));

  const server = serveHttp(port, {
    FYSO_WEB_SCHEME: 'https', FYSO_MCP_PROXY_TOKEN: proxy, FYSO_MCP_TOKEN: bearer,
  });
  await once(server, 'listening');
  const batch = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'ping'});
  const send = headers => fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers, body: batch, signal: AbortSignal.timeout(2000),
  });
  try {
    const authorization = {Authorization: `Bearer ${bearer}`};
    const gateway = {'X-Fyso-Private-Mcp': proxy};
    assert.equal((await send(authorization)).status, 401);
    assert.equal((await send(gateway)).status, 401);
    assert.equal((await send({...authorization, ...gateway, Origin: 'https://panel.example.invalid'})).status, 403);
    const response = await send({...authorization, ...gateway});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {jsonrpc: '2.0', id: 1, result: {}});
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
