const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const script = path.resolve(__dirname, '../template/framework/scripts/run-mcp-remote.sh');

test('OMB passes the configured mise key path to MCP launchers without sharing secret values', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omb env '));
  try {
    const scripts = path.join(dir, 'framework/scripts');
    fs.mkdirSync(scripts, {recursive:true});
    for (const file of ['run-omb.sh','lib.sh']) fs.copyFileSync(path.join(path.dirname(script),file), path.join(scripts,file));
    fs.writeFileSync(path.join(dir,'node'), '#!/bin/bash\nexit 0\n', {mode:0o755});
    fs.writeFileSync(path.join(dir,'openmausbot'), '#!/bin/bash\n/usr/bin/env\n', {mode:0o755});
    const env = {HOME:dir, PATH:`${dir}:/usr/bin:/bin`, FYSO_ROOT:dir, FYSO_DATA:path.join(dir,'.data'),
      FYSO_HTTP_PORT:'34740', FYSO_WEB_DOMAIN:'test.localhost', FYSO_WEB_SCHEME:'http', FYSO_OMB_PORT:'34744',
      FYSO_OMB_WEBHOOK_PORT:'34745', FYSO_DAGU_PORT:'34741', FYSO_ADMIN_USER:'test', FYSO_ADMIN_PASSWORD:'fixture',
      MISE_SOPS_AGE_KEY_FILE:path.join(dir,'project key'), SOPS_AGE_KEY_FILE:'other', SOPS_AGE_KEY:'private'};
    const result = spawnSync('/bin/bash', [path.join(scripts,'run-omb.sh')], {env, encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.ok(result.stdout.split('\n').includes('MISE_SOPS_AGE_KEY_FILE='+env.MISE_SOPS_AGE_KEY_FILE));
    assert.doesNotMatch(result.stdout,/^(SOPS_AGE_KEY|SOPS_AGE_KEY_FILE|FYSO_ADMIN_PASSWORD)=/m);
    // The engine's limit on MCP instructions (D121): raised by default, an operator's own value kept.
    const limit = output => output.split('\n').find(line => line.startsWith('CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH='));
    assert.equal(limit(result.stdout), 'CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH=10000');
    const own = spawnSync('/bin/bash', [path.join(scripts,'run-omb.sh')], {env:{...env, CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH:'6000'}, encoding:'utf8'});
    assert.equal(limit(own.stdout), 'CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH=6000');
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('remote MCP passes configured key and store paths to its child without leaking unrelated variables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-env-'));
  try {
    fs.writeFileSync(path.join(dir, 'mise'), '#!/bin/bash\n/usr/bin/env\n', { mode: 0o755 });
    for (const values of [{}, { MISE_SOPS_AGE_KEY_FILE: '/fixture/key with space', SOPS_AGE_KEY_FILE: '/fixture/other key', MISE_DATA_DIR: '/fixture/tools dir' }]) {
      const env = { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, FYSO_HTTP_PORT: '34740', FYSO_CANARY_SECRET: 'excluded', ...values };
      const result = spawnSync('/bin/bash', [script], { env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const lines = result.stdout.split('\n');
      for (const name of ['MISE_SOPS_AGE_KEY_FILE', 'SOPS_AGE_KEY_FILE', 'MISE_DATA_DIR']) {
        const line = lines.find(item => item.startsWith(`${name}=`));
        assert.equal(line, values[name] === undefined ? undefined : `${name}=${values[name]}`);
      }
      assert.equal(lines.some(line => line.startsWith('FYSO_CANARY_SECRET=')), false);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
