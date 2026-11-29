const fs = require('node:fs');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');

async function download(version, destination) {
  if (!/^\d+\.\d+\.\d+$/.test(version || '') || !destination) {
    throw Error('Expected a pinned Tinyauth version and archive path.');
  }
  const url = `https://codeload.github.com/tinyauthapp/tinyauth/tar.gz/refs/tags/v${version}`;
  const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(120000)});
  if (!response.ok || !response.body) throw Error(`Tinyauth download failed (HTTP ${response.status}).`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(destination, {flags: 'wx'}));
}

download(...process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
