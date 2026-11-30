// Pinned release assets used when the Windows installer cannot use the Aqua attestations.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');

const tools = [
  {
    spec: 'aqua:FiloSottile/age@1.3.2', executable: 'age.exe', archive: true,
    additional: ['age-keygen.exe'],
    url: arch => `https://github.com/FiloSottile/age/releases/download/v1.3.2/age-v1.3.2-windows-${arch}.zip`,
    hashes: {
      amd64: 'f48d8f8f9ebe903ab5027ed067652f2cc1db94bc206976430133b905dcd8e8c7',
      arm64: 'fae351336c8d5f30f93cc3ccdec16d1ed7851d68cdd6656d41955cc31a447c9d',
    },
  },
  {
    spec: 'aqua:getsops/sops@3.13.3', executable: 'sops.exe',
    url: arch => `https://github.com/getsops/sops/releases/download/v3.13.3/sops-v3.13.3.${arch}.exe`,
    hashes: {
      amd64: 'a4a9a398858fe8b2ef72d9686d930bf7c5cece9be74ad83ac3b53cfdd70e6b1c',
      arm64: '7f936a0d08edbeba3eb8f50bad1fe71eba83a140a80dfd17051f3bdb4facb08a',
    },
  },
  {
    spec: 'aqua:cli/cli@2.95.0', executable: 'gh.exe', archive: true,
    url: arch => `https://github.com/cli/cli/releases/download/v2.95.0/gh_2.95.0_windows_${arch}.zip`,
    hashes: {
      amd64: '19a7154161ada9cfaa9e57edb752ecc679b75c391a62e4f7b586eea1df30b5bb',
      arm64: 'f7df0bf24275196b0fcbe853946e53ae80121c8a4ce4341bc9de1a35e33b4588',
    },
  },
];

function checked(program, args) {
  const result = spawnSync(program, args, {stdio: 'inherit', windowsHide: true});
  if (result.status !== 0) throw Error(`${program} failed (exit code ${result.status ?? 'unavailable'}).`);
}

async function install() {
  const arch = {x64: 'amd64', arm64: 'arm64'}[process.arch];
  if (process.platform !== 'win32' || !arch) throw Error('Expected a Windows x64 or ARM64 runtime.');
  const data = process.env.MISE_DATA_DIR || path.join(process.env.LOCALAPPDATA, 'mise');
  const cache = path.resolve(data, 'fyso-windows-release-pins');
  fs.mkdirSync(cache, {recursive: true});
  for (const tool of tools) {
    const found = spawnSync('mise.exe', ['where', tool.spec], {encoding: 'utf8', windowsHide: true});
    if (found.status === 0) continue;
    const asset = tool.url(arch);
    const folder = path.join(cache, path.basename(asset) + '.verified');
    const ready = path.join(folder, tool.executable);
    if (!fs.existsSync(ready)) {
      const stage = fs.mkdtempSync(path.join(cache, 'stage-'));
      try {
        const reply = await fetch(asset, {signal: AbortSignal.timeout(120000)});
        if (!reply.ok) throw Error(`${tool.executable} download failed (HTTP ${reply.status}).`);
        const bytes = Buffer.from(await reply.arrayBuffer());
        if (createHash('sha256').update(bytes).digest('hex') !== tool.hashes[arch]) {
          throw Error(`SHA-256 mismatch for ${tool.executable}.`);
        }
        const payload = path.join(stage, 'payload');
        fs.mkdirSync(payload);
        if (tool.archive) {
          const archive = path.join(stage, 'release.zip');
          const unpacked = path.join(stage, 'unpacked');
          fs.writeFileSync(archive, bytes, {flag: 'wx'});
          fs.mkdirSync(unpacked);
          // Windows' own tar: GNU tar from Git's Unix tools reads C:\ as a remote host.
          checked(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', archive, '-C', unpacked]);
          const files = fs.globSync(`**/${tool.executable}`, {cwd: unpacked});
          if (files.length !== 1) throw Error(`Could not find ${tool.executable} in the verified archive.`);
          fs.copyFileSync(path.join(unpacked, files[0]), path.join(payload, tool.executable));
          for (const file of tool.additional || []) {
            fs.copyFileSync(path.join(unpacked, path.dirname(files[0]), file), path.join(payload, file));
          }
        } else {
          fs.writeFileSync(path.join(payload, tool.executable), bytes, {flag: 'wx'});
        }
        fs.renameSync(payload, folder);
      } finally {
        fs.rmSync(stage, {recursive: true, force: true});
      }
    }
    checked('mise.exe', ['link', tool.spec, folder]);
  }
}

install().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
