const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFile} = require('node:child_process');
const {createHash} = require('node:crypto');
const {promisify} = require('node:util');

test('two projects share the verified cache, including after a corrupt binary is replaced',
  {skip: !['linux', 'darwin'].includes(process.platform)}, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fyso-auth-cache-'));
    try {
      const version = '5.2.0';
      const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
      const asset = `tinyauth-v${version}-${process.platform}-${arch}`;
      const source = path.join(root, 'release');
      const cache = path.join(root, 'cache');
      const bytes = 'verified release fixture';
      const checksum = createHash('sha256').update(bytes).digest('hex');
      await fs.mkdir(source);
      await fs.writeFile(path.join(source, asset), bytes);
      await fs.writeFile(path.join(source, 'SHA256SUMS'), `${checksum}  ${asset}\n`);
      const script = path.resolve(__dirname, '../template/framework/scripts/cache-tinyauth.cjs');
      const install = (project, packaged = source) => promisify(execFile)(process.execPath, [script], {
        env: {...process.env, FYSO_DATA: path.join(root, project), XDG_CACHE_HOME: cache,
          FYSO_TINYAUTH_VERSION: version, FYSO_TINYAUTH_PACKAGED_DIR: packaged,
          FYSO_TINYAUTH_BUNDLED_BIN: ''},
      });
      const binary = project => path.join(root, project, 'web-auth/bin/tinyauth');
      await Promise.all([install('one'), install('two')]);
      const shared = await fs.realpath(binary('one'));
      assert.equal(await fs.realpath(binary('two')), shared);
      assert.equal(await fs.readFile(shared, 'utf8'), bytes);

      await install('three', path.join(root, 'missing-release'));
      assert.equal(await fs.realpath(binary('three')), shared);
      await fs.writeFile(shared, 'corrupt');
      await install('two');
      assert.equal(await fs.readFile(binary('one'), 'utf8'), bytes);

      await fs.writeFile(shared, 'corrupt again');
      await fs.writeFile(path.join(source, asset), 'incorrect download');
      await assert.rejects(install('two'), /Tinyauth checksum mismatch/);
      assert.equal(await fs.readFile(shared, 'utf8'), 'corrupt again');
    } finally {
      await fs.rm(root, {recursive: true, force: true});
    }
  });
