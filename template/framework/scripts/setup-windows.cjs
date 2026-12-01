const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, randomInt} = require('node:crypto');
const {spawnSync} = require('node:child_process');

function run(program, args, input) {
  const result = spawnSync(program, args, {input, encoding: 'utf8', windowsHide: true});
  if (result.status !== 0) throw Error(`${program} failed with exit code ${result.status ?? 'unavailable'}.`);
  return result.stdout.trim();
}

function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({length: 4}, () => Array.from({length: 4}, () => alphabet[randomInt(alphabet.length)]).join('')).join('-');
}

try {
  const env = process.env;
  const suppliedPassword = env.FYSO_INITIAL_PASSWORD !== undefined || Boolean(env.FYSO_INITIAL_PASSWORD_FILE);
  const user = env.FYSO_ADMIN_USER;
  if (!/^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$/.test(user || '')) throw Error('Invalid project administrator username.');
  const recipient = run('age-keygen.exe', ['-y', env.SOPS_AGE_KEY_FILE]);
  if (!/^age1[a-z0-9]+$/.test(recipient)) throw Error('Could not read the age recipient.');
  if (!fs.existsSync('.sops.yaml')) {
    fs.writeFileSync('.sops.yaml', `creation_rules:\n  - path_regex: secrets\\.enc\\.yaml$\n    age: ${recipient}\n`, {flag: 'wx'});
  }
  const initialized = fs.existsSync('secrets.enc.yaml');
  if (initialized) {
    const yaml = require('./which.cjs').yaml();
    const secrets = yaml.parse(run('sops.exe', ['decrypt', '--output-type', 'yaml', 'secrets.enc.yaml']));
    if (env.FYSO_AUTH_UPSTREAM || secrets.FYSO_AUTH_USERS) {
      console.log('Existing encrypted secrets preserved.');
      process.exit(0);
    }
  }

  const secrets = {FYSO_ADMIN_PASSWORD: randomBytes(32).toString('base64url')};
  let password;
  if (!env.FYSO_AUTH_UPSTREAM) {
    password = env.FYSO_INITIAL_PASSWORD ?? (env.FYSO_INITIAL_PASSWORD_FILE
      ? fs.readFileSync(env.FYSO_INITIAL_PASSWORD_FILE, 'utf8').split(/\r?\n/, 1)[0]
      : generatePassword());
    delete env.FYSO_INITIAL_PASSWORD;
    const bytes = Buffer.byteLength(password);
    if (bytes < 12 || bytes > 72) throw Error('Password must contain 12-72 bytes.');
    const hash = run('caddy.exe', ['hash-password', '--algorithm', 'bcrypt', '--bcrypt-cost', '12'], password);
    secrets.FYSO_AUTH_USERS = `${user}:${hash}`;
    secrets.FYSO_AUTH_PASSWORDS = JSON.stringify({[user]: password});
  }

  if (initialized) {
    const output = run(process.execPath, [path.join(__dirname, 'web-auth-users.cjs'), 'init', user], `${secrets.FYSO_AUTH_USERS}\n${password}`);
    if (!output) {
      console.log('Existing encrypted secrets preserved.');
      process.exit(0);
    }
  } else {
    const yaml = require('./which.cjs').yaml();
    const encrypted = run('sops.exe', ['encrypt', '--filename-override', 'secrets.enc.yaml', '--input-type', 'yaml', '--output-type', 'yaml'], yaml.stringify(secrets));
    fs.writeFileSync('secrets.enc.yaml', `${encrypted}\n`, {flag: 'wx'});
  }
  console.log('Project encryption initialized.');
  if (password && !suppliedPassword) {
    console.log(`User      ${user}\nPassword  ${password}`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
