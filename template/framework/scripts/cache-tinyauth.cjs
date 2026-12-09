// Publish verified Tinyauth binaries in a per-user cache, shared by projects.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {releaseChecksum, sha256} = require('./download-tinyauth.cjs');

const windows = process.platform === 'win32';
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
const validHash = hash => /^[a-f0-9]{64}$/.test(hash);

function checkMachine(file, arch) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    const machine = arch === 'arm64' ? 0xaa64 : 0x8664;
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.readUInt16LE(0) !== 0x5a4d || header.readUInt32LE(60) < 64 ||
        fs.readSync(fd, pe, 0, pe.length, header.readUInt32LE(60)) !== pe.length ||
        pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== machine) {
      throw Error('The Tinyauth executable does not match the host architecture.');
    }
  } finally {
    fs.closeSync(fd);
  }
}

async function install(env) {
  const {FYSO_DATA: data, FYSO_TINYAUTH_VERSION: version, FYSO_TINYAUTH_SHA256: sourceHash,
    FYSO_TINYAUTH_BUNDLED_BIN: bundled, FYSO_TINYAUTH_BUNDLED_META: meta,
    FYSO_TINYAUTH_PACKAGED_DIR: packaged} = env;
  if (!data || !/^\d+\.\d+\.\d+$/.test(version || '')) throw Error('Run the Tinyauth installer with the project’s mise environment.');
  const platform = windows ? 'windows' : process.platform;
  const arch = {x64: 'amd64', arm64: 'arm64'}[windows ? process.argv[2] : process.arch];
  if (!arch || !['linux', 'darwin', 'windows'].includes(platform)) throw Error('No Tinyauth binary for this host.');
  const filename = windows ? 'tinyauth.exe' : 'tinyauth';
  const asset = `tinyauth-v${version}-${platform}-${arch}${windows ? '.exe' : ''}`;
  const cacheRoot = windows ? path.join(env.LOCALAPPDATA, 'Fyso') : path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'fyso');
  const cache = path.resolve(cacheRoot, 'tinyauth', version, `${platform}-${arch}`);
  const appBundle = platform === 'darwin' && bundled && fs.existsSync(bundled) && meta &&
    read(path.join(meta, 'version')) === version && validHash(sourceHash) &&
    read(path.join(meta, 'source.sha256')) === sourceHash;
  const expectedBundleHash = appBundle ? read(path.join(meta, 'tinyauth.sha256')) : null;
  if (appBundle && !validHash(expectedBundleHash)) throw Error('Invalid bundled Tinyauth checksum.');
  const current = path.join(cache, windows ? 'verified.sha256' : filename);
  const cacheFile = hash => path.join(cache, hash, filename);
  const matches = async (file, hash) => fs.existsSync(file) && await sha256(file) === hash;
  fs.mkdirSync(cache, {recursive: true, mode: 0o700});

  let expected;
  if (windows) expected = read(current);
  else {
    try {
      const target = fs.readlinkSync(current);
      const hash = target.split('/')[0];
      if (target === path.join(hash, filename)) expected = hash;
    }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (!validHash(expected) || !await matches(cacheFile(expected), expected)) {
    const stage = fs.mkdtempSync(path.join(cache, '.stage-'));
    try {
      const candidate = path.join(stage, filename);
      if (appBundle || packaged) {
        expected = appBundle ? expectedBundleHash : releaseChecksum(path.join(packaged, 'SHA256SUMS'), asset);
        fs.copyFileSync(appBundle ? bundled : path.join(packaged, asset), candidate);
      } else {
        execFileSync(process.execPath, [require.resolve('./download-tinyauth.cjs'), version, stage, asset], {stdio: 'inherit'});
        expected = releaseChecksum(path.join(stage, 'SHA256SUMS'), asset);
        fs.renameSync(path.join(stage, asset), candidate);
      }
      if (!await matches(candidate, expected)) throw Error('Tinyauth checksum mismatch.');
      if (windows) checkMachine(candidate, arch);
      fs.chmodSync(candidate, 0o700);
      const binary = cacheFile(expected);
      fs.mkdirSync(path.dirname(binary), {recursive: true, mode: 0o700});
      // Each candidate has the same verified bytes for this path. A racing installer
      // can publish its copy without exposing a partial file or mismatched checksum.
      if (!await matches(binary, expected)) fs.renameSync(candidate, binary);
      const pointer = path.join(stage, 'current');
      if (windows) fs.writeFileSync(pointer, expected + '\n', {mode: 0o600});
      else fs.symlinkSync(path.join(expected, filename), pointer);
      fs.renameSync(pointer, current);
    } finally {
      fs.rmSync(stage, {recursive: true, force: true});
    }
  }

  const binary = cacheFile(expected);
  const destination = path.resolve(data, 'web-auth', 'bin');
  fs.mkdirSync(destination, {recursive: true, mode: 0o700});
  const projectBinary = path.join(destination, filename);
  if (windows) {
    checkMachine(binary, arch);
    if (await matches(projectBinary, expected)) return;
  } else {
    try { if (fs.readlinkSync(projectBinary) === current) return; } catch (error) {
      if (!['EINVAL', 'ENOENT'].includes(error.code)) throw error;
    }
  }
  const stage = fs.mkdtempSync(path.join(destination, '.stage-'));
  try {
    const candidate = path.join(stage, filename);
    if (windows) fs.copyFileSync(binary, candidate);
    else fs.symlinkSync(current, candidate);
    fs.renameSync(candidate, projectBinary);
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}

install(process.env).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
