// Download and verify assets from the versioned Fyso release.
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');

const repository = 'fyso-dev/agentic-framework';

async function download(version, directory, ...assets) {
  if (!/^\d+\.\d+\.\d+$/.test(version || '') || !directory || !assets.length ||
      assets.some(asset => !/^[A-Za-z0-9._-]+$/.test(asset) || asset === '.' || asset === '..')) {
    throw Error('Expected a Tinyauth version, staging directory and release asset names.');
  }

  const tag = `tinyauth-v${version}`;
  const base = `https://github.com/${repository}/releases/download/${tag}`;
  const request = asset => fetch(`${base}/${asset}`, {signal: AbortSignal.timeout(120000)});
  async function save(response, asset) {
    if (!response.ok || !response.body) throw Error(`Cannot download ${asset} from ${base} (HTTP ${response.status}).`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(path.join(directory, asset), {flags: 'wx'}));
  }

  await save(await request('SHA256SUMS'), 'SHA256SUMS');
  await Promise.all(assets.map(async asset => save(await request(asset), asset)));

  for (const asset of assets) {
    const expected = releaseChecksum(path.join(directory, 'SHA256SUMS'), asset);
    if (await sha256(path.join(directory, asset)) !== expected) throw Error(`Tinyauth checksum mismatch: ${asset}.`);
  }
}

function releaseChecksum(file, asset) {
  const entries = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.slice(64) === `  ${asset}`);
  const expected = entries.length === 1 ? entries[0].slice(0, 64) : '';
  if (!/^[a-f0-9]{64}$/.test(expected)) throw Error(`Missing or invalid checksum for ${asset}.`);
  return expected;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

module.exports = {releaseChecksum, sha256};

if (require.main === module) download(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
