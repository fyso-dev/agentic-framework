"""Account pool end to end: a generated project, a disposable OpenMausBot and fake engine CLIs.

Run it locally with:

    python3 -m unittest tests.test_accounts_e2e -v

It needs uvx (pinned Copier), mise, openmausbot, sops and age-keygen on PATH, and skips
cleanly without them. No real provider is called: `claude` and `codex` are fakes put first
on PATH, and plan usage comes from fixture files through FYSO_ACCOUNTS_PLAN_USAGE_FILE
(the test-only seam in accounts.cjs). The fakes log only the NAMES of credential variables
and a sha256 of each value. OpenMausBot runs on a free port block, never 8520-8539, behind
a recording proxy so the test sees every request the framework scripts send.
"""
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import random
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[1]
COPIER = ['uvx', '--from', 'copier==9.19.1', 'copier']
CREDENTIAL_VARS = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CODEX_HOME', 'OPENAI_API_KEY']
# Inherited variables that would point the test at another project or a real account.
STRIP = ('FYSO_', 'OPENMAUSBOT_', 'OMB_', 'CLAUDE_', 'ANTHROPIC_', 'OPENAI_', 'CODEX_', 'DAG_', 'DAGU_')
RESERVED = range(8520, 8540)   # live projects on the author's machine

FAKE_CLI = r'''#!{python}
import hashlib, json, os, sys
names = {names!r}
creds = {{n: hashlib.sha256(os.environ[n].encode()).hexdigest() for n in names if os.environ.get(n)}}
with open({log!r}, 'a') as f:
    f.write(json.dumps({{'cli': {cli!r}, 'argv': sys.argv[1:4], 'creds': creds}}) + '\n')
a = sys.argv[1:]
if {cli!r} == 'claude':
    if a[:1] == ['--version']: print('2.1.200 (Claude Code)'); sys.exit(0)
    if a[:2] == ['auth', 'status']: print(json.dumps({{'loggedIn': True, 'authMethod': 'claude.ai'}})); sys.exit(0)
    if '-p' in a:
        print(json.dumps({{'type': 'result', 'subtype': 'success', 'is_error': False, 'duration_ms': 5, 'num_turns': 1,
                          'result': 'ok', 'session_id': 'fake-session', 'total_cost_usd': 0.0001,
                          'usage': {{'input_tokens': 3, 'output_tokens': 1, 'cache_read_input_tokens': 0}}}}))
        sys.exit(0)
else:
    if a[:1] == ['--version']: print('codex-cli 0.200.0'); sys.exit(0)
    if a[:2] == ['login', 'status']: print('Logged in using ChatGPT'); sys.exit(0)
    if a[:1] == ['exec']:
        for e in [{{'type': 'thread.started', 'thread_id': 'fake-thread'}}, {{'type': 'turn.started'}},
                  {{'type': 'item.completed', 'item': {{'id': 'item_0', 'type': 'agent_message', 'text': 'ok'}}}},
                  {{'type': 'turn.completed', 'usage': {{'input_tokens': 3, 'cached_input_tokens': 0, 'output_tokens': 1}}}}]:
            print(json.dumps(e))
        sys.exit(0)
print('fake ' + {cli!r} + ': unsupported in this test', file=sys.stderr)
sys.exit(1)
'''


def free_block():
    """A port_base (multiple of 10) whose ten ports are all free, outside the reserved range."""
    for _ in range(200):
        base = random.randrange(40000, 60000, 10)
        if any(p in RESERVED for p in range(base, base + 10)):
            continue
        socks = []
        try:
            for p in range(base, base + 10):
                s = socket.socket()
                s.bind(('127.0.0.1', p))
                socks.append(s)
            return base
        except OSError:
            continue
        finally:
            for s in socks:
                s.close()
    raise RuntimeError('no free port block')


class RecordingProxy:
    """Forwards HTTP to OpenMausBot and records (method, path) of every request."""

    def __init__(self, port, upstream):
        self.calls, lock = [], threading.Lock()
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def forward(self):
                with lock:
                    outer.calls.append((self.command, self.path))
                length = int(self.headers.get('content-length') or 0)
                body = self.rfile.read(length) if length else None
                headers = {k: v for k, v in self.headers.items() if k.lower() not in ('host', 'connection', 'content-length')}
                conn = http.client.HTTPConnection('127.0.0.1', upstream, timeout=60)
                try:
                    conn.request(self.command, self.path, body=body, headers=headers)
                    res = conn.getresponse()
                    data = res.read()
                finally:
                    conn.close()
                self.send_response(res.status)
                for k, v in res.getheaders():
                    if k.lower() not in ('transfer-encoding', 'connection', 'content-length'):
                        self.send_header(k, v)
                self.send_header('content-length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = forward

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def writes(self):
        return [c for c in self.calls if c[0] != 'GET']

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class AccountPoolE2E(unittest.TestCase):
    def setUp(self):
        for tool in ['uvx', 'mise', 'openmausbot', 'sops', 'age-keygen', 'node']:
            if not shutil.which(tool):
                self.skipTest(f'{tool} unavailable')
        probe = subprocess.run(COPIER + ['--version'], capture_output=True, timeout=120)
        if probe.returncode:
            self.skipTest('Pinned Copier unavailable (cache/network)')
        self.tmp = tempfile.TemporaryDirectory(prefix='accounts-e2e-')
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve()
        self.outputs = []          # every stdout/stderr captured, checked for secrets at the end
        self.omb = None
        self.proxy = None

    def tearDown(self):
        if self.proxy:
            self.proxy.close()
        if self.omb and self.omb.poll() is None:
            self.omb.terminate()
            try:
                self.omb.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.omb.kill()
                self.omb.wait(timeout=10)
        if getattr(self, 'omb_log', None):
            self.omb_log.close()

    # ---- helpers ----

    def run_cmd(self, *args, env=None, check=True, cwd=None):
        result = subprocess.run(args, cwd=cwd or self.project, text=True, capture_output=True,
                                env=env or self.env, timeout=300)
        self.outputs.append(result.stdout + result.stderr)
        if result.returncode and any(m in result.stderr.lower() for m in
                                     ['could not resolve host', 'network is unreachable', 'failed to download']):
            self.skipTest('Network unavailable while obtaining pinned test tools')
        if check:
            self.assertEqual(result.returncode, 0, f'{args}\n{result.stdout}\n{result.stderr}')
        return result

    def task(self, name, **kw):
        return self.run_cmd('mise', 'run', '--quiet', name, **kw)

    def node(self, *args, **kw):
        # The way bots.sh and the Dagu workflows call it, inside the project's mise environment.
        return self.run_cmd('mise', 'exec', '--', 'node', *args, **kw)

    def api(self, method, path, body=None):
        req = urllib.request.Request(f'http://127.0.0.1:{self.omb_port}{path}', method=method,
                                     data=None if body is None else json.dumps(body).encode(),
                                     headers={} if body is None else {'content-type': 'application/json'})
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.loads(res.read() or b'null')

    def bots(self):
        return {b['name']: {'model': b['modelSelection'], 'fallback': [{'instanceId': f['instanceId'], 'model': f['model']}
                                                                       for f in b.get('fallback') or []]}
                for b in self.api('GET', '/api/bots?messages=0')['bots']}

    def instances(self):
        return self.api('GET', '/api/instances')['instances']

    def usage(self, percents):
        """Write the plan-usage fixture: {instanceId: weekly percent}, shaped like OpenMausBot's answer."""
        resets = '2099-01-01T00:00:00Z'
        providers = [{'id': inst, 'driver': 'claude', 'ok': True, 'plan': 'max',
                      'fiveHour': {'available': True, 'usedPercent': 5, 'resetsAt': resets},
                      'weekly': {'available': True, 'usedPercent': weekly, 'resetsAt': resets}}
                     for inst, weekly in percents.items()]
        self.usage_file.write_text(json.dumps({'fetchedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'providers': providers}))

    def calls(self):
        log = self.base / 'fake-cli.jsonl'
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def state(self):
        return json.loads((self.data / 'accounts/state.json').read_text())

    # ---- the test ----

    def test_account_pool_lifecycle(self):
        started = time.monotonic()
        base = self.base
        port_base = free_block()
        self.omb_port = port_base + 6          # OpenMausBot itself
        proxy_port = port_base + 4             # the project's FYSO_OMB_PORT: the recording proxy

        # 1. A project generated from the working tree.
        source = base / 'framework'
        source.mkdir()
        shutil.copy(ROOT / 'copier.yml', source)
        shutil.copytree(ROOT / 'template', source / 'template', symlinks=True, ignore=shutil.ignore_patterns('node_modules'))
        self.project = project = base / 'project'
        self.data = project / '.data'
        clean = {k: v for k, v in os.environ.items() if not k.startswith(STRIP)}
        gen = subprocess.run(COPIER + ['copy', '--trust', '--defaults', '-d', f'port_base={port_base}', str(source), str(project)],
                             text=True, capture_output=True, env=clean, timeout=300)
        self.assertEqual(gen.returncode, 0, gen.stdout + gen.stderr)

        # 2. Fake engines first on PATH.
        fake_bin = base / 'fake-bin'
        fake_bin.mkdir()
        for cli in ['claude', 'codex']:
            f = fake_bin / cli
            f.write_text(FAKE_CLI.format(python=sys.executable, names=CREDENTIAL_VARS, log=str(base / 'fake-cli.jsonl'), cli=cli))
            f.chmod(0o755)

        # 3. Secrets, encrypted the way setup.sh does it (.sops.yaml with this key as recipient).
        age_file = base / 'age.txt'
        subprocess.run(['age-keygen', '-o', str(age_file)], check=True, capture_output=True)
        age_file.chmod(0o600)
        recipient = subprocess.run(['age-keygen', '-y', str(age_file)], check=True, capture_output=True, text=True).stdout.strip()
        (project / '.sops.yaml').write_text('# Who can decrypt secrets.enc.yaml: one age recipient per developer or server.\n'
                                            f'creation_rules:\n  - path_regex: secrets\\.enc\\.yaml$\n    age: >-\n      {recipient}\n')
        token = f'fake-claude-token-{uuid.uuid4().hex}'
        org_credential = f'fake-org-claude-{uuid.uuid4().hex}'
        shared = json.dumps({'id': 'org-claude', 'engine': 'claude', 'kind': 'subscription', 'priority': 0, 'credential': org_credential})
        self.secrets = [token, org_credential, shared]
        plain = base / 'secrets.plain.yaml'
        plain.write_text(json.dumps({'FYSO_ADMIN_PASSWORD': f'fixture-{uuid.uuid4().hex}', 'ACCOUNT_CLAUDE_TOKEN': token,
                                     'ACCOUNT_SHARED_ORG_CLAUDE': shared}))
        enc = subprocess.run(['sops', 'encrypt', '--filename-override', 'secrets.enc.yaml', '--input-type', 'json',
                              '--output-type', 'yaml', str(plain)], cwd=project, capture_output=True, text=True,
                             env={**clean, 'SOPS_AGE_KEY_FILE': str(age_file)})
        self.assertEqual(enc.returncode, 0, enc.stderr)
        (project / 'secrets.enc.yaml').write_text(enc.stdout)
        plain.unlink()

        self.usage_file = base / 'plan-usage.json'
        self.env = {**clean, 'PATH': f'{fake_bin}{os.pathsep}{clean["PATH"]}', 'MISE_YES': '1', 'MISE_AUTO_INSTALL': '0',
                    'MISE_TRUSTED_CONFIG_PATHS': str(project), 'MISE_SOPS_AGE_KEY_FILE': str(age_file),
                    'SOPS_AGE_KEY_FILE': str(age_file), 'FYSO_ROOT': str(project), 'FYSO_DATA': str(self.data),
                    'FYSO_OMB_PORT': str(proxy_port), 'FYSO_ACCOUNTS_PLAN_USAGE_FILE': str(self.usage_file)}
        # mise must resolve the project's environment (FYSO_OMB_PORT from the port block, the secrets file).
        env_out = self.run_cmd('mise', 'exec', '--', 'node', '-e',
                               'console.log(JSON.stringify([process.env.FYSO_OMB_PORT, process.env.FYSO_DATA]))')
        self.assertEqual(json.loads(env_out.stdout.strip().splitlines()[-1]), [str(proxy_port), str(self.data)])

        # 4. A disposable OpenMausBot with a private HOME (no real login is ever visible to it).
        home = base / 'omb-home'
        home.mkdir()
        omb_env = {'HOME': str(home), 'PATH': f'{fake_bin}{os.pathsep}{Path(shutil.which("node")).parent}{os.pathsep}/usr/bin:/bin',
                   'OMB_PORT': str(self.omb_port), 'OMB_WEBHOOK_PORT': str(self.omb_port + 1), 'TMPDIR': str(base)}
        (self.data / 'omb').mkdir(parents=True)
        self.omb_log = open(base / 'omb.log', 'w')
        self.omb = subprocess.Popen([shutil.which('openmausbot'), 'serve', '--port', str(self.omb_port), '--data-dir',
                                     str(self.data / 'omb'), '--no-pair', '--no-open'], env=omb_env, cwd=project,
                                    stdout=self.omb_log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 90
        while True:
            self.assertIsNone(self.omb.poll(), (base / 'omb.log').read_text())
            try:
                ready = {i['instanceId']: i for i in self.instances()}
                if all(ready.get(e, {}).get('snapshot', {}).get('state') == 'available' for e in ['claude', 'codex']):
                    break
            except OSError:
                pass
            self.assertLess(time.monotonic(), deadline, 'OpenMausBot did not become healthy')
            time.sleep(1)
        self.proxy = RecordingProxy(proxy_port, self.omb_port)
        team = base / 'team.yaml'
        team.write_text('version: 1\ndefaults:\n  computer: "off"\nbots:\n'
                        '  - name: Alpha\n    model: claude/claude-sonnet-5\n'
                        '  - name: Beta\n    model: claude/claude-haiku-4-5\n'
                        '  - name: Gamma\n    model: codex/gpt-5.5\n')
        self.run_cmd('openmausbot', 'team', 'apply', str(team), '--port', str(self.omb_port), env={**self.env, 'HOME': str(home)})
        ids = {b['name']: b['id'] for b in self.api('GET', '/api/bots?messages=0')['bots']}
        foreign = {'instanceId': 'codex', 'model': 'gpt-5.5'}
        self.api('PATCH', f'/api/bots/{ids["Beta"]}', {'fallback': [foreign]})
        claude_bots = [n for n, b in self.bots().items() if b['model']['instanceId'] == 'claude']
        self.assertEqual(sorted(claude_bots), ['Alpha', 'Beta', 'MausBot'])
        codex_bot = self.bots()['Gamma']

        # a. No accounts.yaml: nothing happens.
        self.assertIn('no project/accounts.yaml', self.task('accounts:status').stdout)
        before, writes = self.bots(), len(self.proxy.writes())
        quiet = self.node('framework/scripts/accounts-sync.cjs', 'apply', '--quiet')
        self.assertEqual(quiet.stdout.strip(), '')
        self.assertEqual(self.bots(), before)
        self.assertEqual(len(self.proxy.writes()), writes)
        self.assertFalse((self.data / 'accounts').exists())

        # b. The pool: claude-default capped at 50% weekly, a token account, the Biz shared account.
        (project / 'project/accounts.yaml').write_text(
            'version: 1\naccounts:\n'
            '  - id: claude-default\n    engine: claude\n    kind: subscription\n    priority: 0\n    cap: { weekly: 50 }\n    credential: login\n'
            '  - id: claude-token\n    engine: claude\n    kind: subscription\n    priority: 20\n    credential: { secret: ACCOUNT_CLAUDE_TOKEN }\n'
            'biz:\n  use: true\n')
        self.usage({'claude': 10})
        hint = self.node('framework/scripts/accounts-sync.cjs', 'apply', '--quiet')
        self.assertIn("accounts: run 'mise run accounts:sync' once to enable", hint.stdout)
        self.assertEqual(self.bots(), before)
        self.assertEqual(len(self.proxy.writes()), writes)
        self.assertFalse((self.data / 'accounts/authorized').exists())
        plan = self.task('accounts:plan').stdout
        for line in ['create instance acct-claude-token (claude, secret)', 'create instance acct-org-claude (claude, secret)',
                     'set acct-claude-token to run through its credential wrapper',
                     'bot "Alpha": stays on claude-default (claude-sonnet-5); fallback: claude-token, org-claude',
                     'bot "Beta": stays on claude-default (claude-haiku-4-5); fallback: claude-token, org-claude, codex/gpt-5.5']:
            self.assertIn(line, plan)
        self.assertNotIn('Gamma', plan)
        self.assertEqual(self.bots(), before)
        self.assertEqual(len(self.proxy.writes()), writes)

        synced = self.task('accounts:sync').stdout
        self.assertIn('created instance acct-claude-token (claude, secret)', synced)
        self.assertIn('created instance acct-org-claude (claude, secret)', synced)
        self.assertTrue((self.data / 'accounts/authorized').exists())
        inst_map = json.loads((self.data / 'accounts/instances.json').read_text())
        self.assertEqual(sorted(inst_map), ['claude-token', 'org-claude'])
        tok, org = inst_map['claude-token'], inst_map['org-claude']
        self.assertRegex(tok, r'^claude-')
        live = {i['instanceId']: i for i in self.instances()}
        self.assertEqual(live[tok]['displayName'], 'acct-claude-token')
        self.assertEqual(live[org]['displayName'], 'acct-org-claude')
        wrapper = self.data / 'accounts/claude-token/bin/claude'
        self.assertEqual(live[tok].get('cli'), str(wrapper))
        bots = self.bots()
        for name in claude_bots:
            self.assertEqual(bots[name]['model']['instanceId'], 'claude', name)
            pool = [{'instanceId': tok, 'model': bots[name]['model']['model']}, {'instanceId': org, 'model': bots[name]['model']['model']}]
            self.assertEqual(bots[name]['fallback'], pool + ([foreign] if name == 'Beta' else []), name)
        self.assertEqual(bots['Gamma'], codex_bot)
        self.assertEqual(stat.S_IMODE(wrapper.stat().st_mode), 0o700)
        for secret in self.secrets:
            self.assertNotIn(secret, wrapper.read_text())
        self.assert_secrets_contained()

        # c. claude-default crosses its weekly cap: the token account becomes primary, once.
        self.usage({'claude': 80, tok: 10, org: 10})
        watched = self.node('framework/scripts/accounts-sync.cjs', 'watch').stdout
        self.assertNotIn('order unchanged', watched)
        bots = self.bots()
        for name in claude_bots:
            self.assertEqual(bots[name]['model']['instanceId'], tok, name)
            self.assertEqual(bots[name]['fallback'], [{'instanceId': org, 'model': bots[name]['model']['model']}]
                             + ([foreign] if name == 'Beta' else []), name)
        self.assertEqual(bots['Gamma'], codex_bot)
        st = self.state()
        self.assertEqual(st['order']['claude'], ['claude-token', 'org-claude'])
        self.assertIn({'kind': 'overCap', 'account': 'claude-default', 'window': 'weekly'}, st['alerts'])
        writes = len(self.proxy.writes())
        again = self.node('framework/scripts/accounts-sync.cjs', 'watch').stdout
        self.assertEqual(again.strip(), 'accounts: order unchanged')
        self.assertEqual(self.proxy.writes()[writes:], [])

        # d. Stale data: usage unreadable, so nothing moves and the last good state stays.
        state_bytes, before = (self.data / 'accounts/state.json').read_bytes(), self.bots()
        writes = len(self.proxy.writes())
        stale_env = {**self.env, 'FYSO_ACCOUNTS_PLAN_USAGE_FILE': str(base / 'missing-plan-usage.json')}
        self.assertEqual(self.node('framework/scripts/accounts-sync.cjs', 'watch', env=stale_env).stdout.strip(), 'accounts: order unchanged')
        self.assertEqual((self.data / 'accounts/state.json').read_bytes(), state_bytes)
        self.assertEqual(self.bots(), before)
        self.assertEqual(self.proxy.writes()[writes:], [])

        # e. A workflow step runs as the selected account; the credential never reaches its output.
        artifacts = base / 'artifacts'
        step_env = {**self.env, 'DAG_RUN_ARTIFACTS_DIR': str(artifacts)}
        step = ['framework/scripts/account-exec.cjs', 'claude', '--step', 'agent_claude', '--', 'claude', '-p', 'x', '--output-format', 'json']
        out = self.node(*step, env=step_env)
        self.assertEqual(json.loads(out.stdout)['result'], 'ok')
        run = [c for c in self.calls() if c['argv'][:2] == ['-p', 'x']][-1]
        self.assertEqual(run['creds'].get('CLAUDE_CODE_OAUTH_TOKEN'), hashlib.sha256(token.encode()).hexdigest())
        self.assertEqual(run['creds'].get('CLAUDE_CONFIG_DIR'), hashlib.sha256(str(self.data / 'accounts/claude-token').encode()).hexdigest())
        self.assertNotIn('ANTHROPIC_API_KEY', run['creds'])
        self.assertEqual(json.loads((artifacts / 'accounts/agent_claude.json').read_text())['account'], 'claude-token')
        self.usage({'claude': 80, tok: 100, org: 10})
        self.node('framework/scripts/accounts-sync.cjs', 'watch')
        self.assertEqual(self.state()['order']['claude'], ['org-claude'])
        self.assertEqual(self.bots()['Alpha']['model']['instanceId'], org)
        self.node(*step, env=step_env)
        run = [c for c in self.calls() if c['argv'][:2] == ['-p', 'x']][-1]
        self.assertEqual(run['creds'].get('CLAUDE_CODE_OAUTH_TOKEN'), hashlib.sha256(org_credential.encode()).hexdigest())
        self.assertEqual(json.loads((artifacts / 'accounts/agent_claude.json').read_text())['account'], 'org-claude')

        # f. The snapshot export names engines, never machine-specific instance ids.
        export = base / 'export'
        self.node('framework/scripts/export-bots.cjs', env={**self.env, 'FYSO_BOT_EXPORT_DIR': str(export)})
        text = (export / 'team.yaml').read_text()
        self.assertNotIn(tok, text)
        self.assertNotIn(org, text)
        exported = {b['name']: b for b in json.loads(text)['bots']}
        self.assertEqual(exported['Alpha']['model'], 'claude/claude-sonnet-5')
        self.assertEqual(exported['Beta']['model'], 'claude/claude-haiku-4-5')
        self.assertEqual(exported['Gamma']['model'], 'codex/gpt-5.5')

        # g. Removing accounts.yaml withdraws every account.
        self.usage({'claude': 10})
        (project / 'project/accounts.yaml').unlink()
        removed = self.task('accounts:sync').stdout
        self.assertIn('removed instance acct-claude-token (account withdrawn)', removed)
        self.assertIn('removed instance acct-org-claude (account withdrawn)', removed)
        bots = self.bots()
        for name in claude_bots:
            self.assertEqual(bots[name]['model']['instanceId'], 'claude', name)
            self.assertEqual(bots[name]['fallback'], [foreign] if name == 'Beta' else [], name)
        self.assertEqual(bots['Gamma'], codex_bot)
        self.assertFalse((self.data / 'accounts/claude-token').exists())
        self.assertFalse((self.data / 'accounts/org-claude').exists())
        map_file = self.data / 'accounts/instances.json'
        self.assertTrue(not map_file.exists() or json.loads(map_file.read_text()) == {})
        self.assertFalse([i for i in self.instances() if i['displayName'].startswith('acct-')])
        writes = len(self.proxy.writes())
        self.assertEqual(self.node('framework/scripts/accounts-sync.cjs', 'apply', '--quiet').stdout.strip(), '')
        self.assertIn('no project/accounts.yaml', self.task('accounts:status').stdout)
        self.assertEqual(self.proxy.writes()[writes:], [])

        self.assert_secrets_contained()
        omb_output = (base / 'omb.log').read_text()
        for secret in self.secrets:
            for captured in self.outputs + [omb_output]:
                self.assertNotIn(secret, captured)
        # mise masks secrets in task output: a masked value would hide a leak from the check above.
        for captured in self.outputs:
            self.assertNotIn('[redacted]', captured)
        print(f'\naccount pool e2e: {time.monotonic() - started:.1f}s', file=sys.stderr)

    def assert_secrets_contained(self):
        """A credential value is only ever in a 0600 `credential` file of its account under .data/accounts."""
        for path in self.project.rglob('*'):
            if not path.is_file() or path.is_symlink() or '.git' in path.parts or path.name == 'secrets.enc.yaml':
                continue
            try:
                content = path.read_text(errors='ignore')
            except OSError:
                continue
            for secret in self.secrets:
                if secret not in content:
                    continue
                self.assertIn(self.data, path.parents, f'secret found in {path.relative_to(self.project)}')
                rel = path.relative_to(self.data)
                self.assertEqual((rel.parts[0], rel.name), ('accounts', 'credential'), f'secret found in {rel}')
                self.assertEqual(len(rel.parts), 3, f'secret found in {rel}')
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, rel)


if __name__ == '__main__':
    unittest.main()
