"""Project distributions (D56): publish → add → local changes → publish v2 → update.

Real git, Copier 9.19.1 (uvx), SOPS and age; no running stack (the client has never
started, so `up` would restore bots and memory from git). The script loads the
pinned tools. To run offline, cache Copier and set UV_OFFLINE=1.
Run from the repository root: bash scripts/test-distribution.sh -v
"""
import base64
import hashlib
import json
import os
import re
import threading
from urllib.parse import parse_qs
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from socketserver import ThreadingUnixStreamServer
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unicodedata
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ("node", "uvx", "sops", "age-keygen", "yaml", "gitleaks")
IDENTITY = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
            "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}


def run_tool(*command, cwd, env=None, check=True):
    result = subprocess.run(command, cwd=cwd, env=env,
                            capture_output=True, text=True)
    if check and result.returncode:
        raise AssertionError(f"{command} failed:\n{result.stdout}\n{result.stderr}")
    return result


def write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


class FakeBiz:
    """The three Biz endpoints dist.cjs talks to, over a local socket."""
    TOKEN = "fixture-access-token"
    ORG = "acme"

    def __init__(self, tmp, *, native_fetch=False):
        self.setup = None            # dict(version, body, sha256, manifest)
        self.recipients = []
        self.deny = False
        self.put_error = None        # (status, payload) answered to PUT /setup
        self.requests = []
        self.lock = threading.Lock()
        biz = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 5 if native_fetch else None

            def log_message(self, *args):
                pass

            def reply(self, status, body=b"", headers=None):
                self.send_response(status)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def error(self, status, **payload):
                self.reply(status, json.dumps(payload).encode(), {"Content-Type": "application/json"})

            def handle_any(self, method):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                biz.requests.append((method, self.path, dict(self.headers)))
                if self.headers.get("Authorization") != f"Bearer {FakeBiz.TOKEN}":
                    return self.error(401, error="unauthorized")
                route, _, query = self.path.removeprefix("/oauth/framework-access").partition("?")
                org = parse_qs(query).get("organization", [""])[0]
                if not org:
                    return self.error(400, error="invalid_access_request")
                if org != FakeBiz.ORG:
                    return self.error(403, error="access_denied")
                if biz.deny and route == "/setup" and method == "GET":
                    return self.error(403, error="access_denied")
                if method == "GET" and route == "/recipients":
                    people = [{"person_id": str(i), "age_public_key": key, "registered_at": "2026-11-27T00:00:00Z"}
                              for i, key in enumerate(biz.recipients)]
                    return self.reply(200, json.dumps({"recipients": people, "etag": "r"}).encode(), {"Content-Type": "application/json"})
                if method == "GET" and route == "/setup":
                    if not biz.setup:
                        return self.error(404, error="no_setup")
                    s = biz.setup
                    return self.reply(200, s["body"], {"Content-Type": "application/octet-stream", "ETag": '"e"',
                                                       "X-Setup-Version": s["version"], "X-Setup-Sha256": s["sha256"]})
                if method == "PUT" and route == "/setup" and biz.put_error:
                    return self.error(biz.put_error[0], **biz.put_error[1])
                if method == "PUT" and route == "/setup":
                    version = self.headers.get("X-Setup-Version", "")
                    base = self.headers.get("X-Setup-Base")
                    if base is None:
                        return self.error(400, error="invalid_request")
                    with biz.lock:   # check-and-insert is atomic
                        current = biz.setup["version"] if biz.setup else None
                        if (current or "none") != base:
                            return self.error(409, error="stale_base", current=current)
                        if int(version[1:]) <= int((current or "v0")[1:]):
                            return self.error(409, error="version_conflict", current=current)
                        if hashlib.sha256(body).hexdigest() != self.headers.get("X-Setup-Sha256"):
                            return self.error(400, error="bad_sha")
                        biz.setup = {"version": version, "body": body, "sha256": self.headers["X-Setup-Sha256"],
                                     "manifest": json.loads(base64.b64decode(self.headers["X-Setup-Manifest"]))}
                    return self.reply(201, json.dumps({"version": version, "etag": "e"}).encode(), {"Content-Type": "application/json"})
                return self.error(404, error="not_found")

            def do_GET(self):
                self.handle_any("GET")

            def do_PUT(self):
                self.handle_any("PUT")

        self.socket_dir = None
        if native_fetch:
            self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            self.url = f"http://127.0.0.1:{self.server.server_port}"
            self.env = {"NODE_OPTIONS": ""}
        else:
            self.socket_dir = tempfile.TemporaryDirectory(prefix="biz-")
            socket = Path(self.socket_dir.name).resolve() / "s"
            self.server = ThreadingUnixStreamServer(str(socket), Handler)
            self.url = "http://biz.test"
            preload = tmp / "biz-fetch.cjs"
            preload.write_text("""
const http = require('node:http');
globalThis.fetch = (url, {method, headers, body}) => new Promise((resolve, reject) => {
  const endpoint = new URL(url);
  if (endpoint.origin !== 'http://biz.test') return reject(new Error('Unexpected Biz endpoint'));
  const request = http.request({
    socketPath: process.env.FIXTURE_BIZ_SOCKET, path: endpoint.pathname + endpoint.search,
    method, headers: {...headers, ...(body ? {'Content-Length': body.length} : {})},
  }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('error', reject);
    response.on('end', () => resolve(new Response(Buffer.concat(chunks), {
      status: response.statusCode, headers: response.headers,
    })));
  });
  request.on('error', reject);
  request.end(body);
});
""")
            self.env = {"FIXTURE_BIZ_SOCKET": str(socket), "NODE_OPTIONS": f'--require "{preload}"'}
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()

    def puts(self):
        return [request for request in self.requests if request[0] == "PUT"]

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        if self.socket_dir:
            self.socket_dir.cleanup()


class ToolTestCase(unittest.TestCase):
    def setUp(self):
        missing = [tool for tool in TOOLS if not shutil.which(tool)]
        if missing:
            message = "missing distribution tools on PATH: " + ", ".join(missing)
            if "CI" in os.environ:
                self.fail(message)
            self.skipTest(message)


class DistBase(ToolTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = Path(tempfile.mkdtemp(prefix="fyso-dist-"))
        # dist.sh trusts delivered extension TOML. Fixtures use no mise environment.
        write(self.tmp, "bin/mise", '#!/bin/sh\n[ "$1" = trust ] && [ "$2" = -q ] && [ -f "$3" ]\n')
        (self.tmp / "bin/mise").chmod(0o755)
        self.repo = self.tmp / "dist.git"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(self.repo)], check=True)
        self.publisher = self.project("publisher")
        self.client = self.project("client")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def project(self, name):
        root = self.tmp / name
        port_base = {"publisher": "29820", "client": "29800", "publisher2": "29840"}[name]
        shutil.copytree(ROOT / "template/framework/scripts", root / "framework/scripts")
        write(root, ".gitignore", ".data/\n")
        key = self.tmp / f"{name}.age"
        run_tool("age-keygen", "-o", str(key), cwd=self.tmp)
        public = run_tool("age-keygen", "-y", str(key), cwd=self.tmp).stdout.strip()
        write(root, ".sops.yaml", f"creation_rules:\n  - path_regex: secrets\\.enc\\.yaml$\n    age: {public}\n")
        env = dict(os.environ, **IDENTITY, FYSO_ROOT=str(root), FYSO_DATA=str(root / ".data"),
                   FYSO_PROJECT=name, FYSO_HTTP_PORT=port_base, SOPS_AGE_KEY_FILE=str(key))
        env["PATH"] = f'{self.tmp / "bin"}{os.pathsep}{env["PATH"]}'
        env.pop("MISE_SOPS_AGE_KEY_FILE", None)
        setattr(self, f"{name}_env", env)
        setattr(self, f"{name}_key", public)
        subprocess.run(["git", "init", "-q", "-b", "main"], cwd=root, check=True)
        return root

    def secrets(self, root, env, values):
        result = subprocess.run(["sops", "encrypt", "--filename-override", "secrets.enc.yaml",
                                 "--input-type", "json", "--output-type", "yaml", "/dev/stdin"],
                                cwd=root, env=env, input=json.dumps(values), capture_output=True, text=True, check=True)
        (root / "secrets.enc.yaml").write_text(result.stdout)

    def decrypt(self, root, env):
        return json.loads(run_tool("sops", "decrypt", "--output-type", "json", "secrets.enc.yaml", cwd=root, env=env).stdout)

    def commit(self, root, env, message):
        subprocess.run(["git", "add", "-A"], cwd=root, env=env, check=True)
        subprocess.run(["git", "commit", "-q", "-m", message], cwd=root, env=env, check=True)

    def dist(self, root, env, *args):
        return run_tool(str(root / "framework/scripts/dist.sh"), *args, cwd=root, env=env)

    def git_state(self, root):
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True).stdout
        return head, subprocess.run(["git", "tag"], cwd=root, capture_output=True, text=True).stdout

    def tree_state(self, root):
        """Everything observable in a project: git status plus the content of every file (incl. .data)."""
        status = subprocess.run(["git", "status", "--porcelain", "--ignored"], cwd=root, capture_output=True, text=True).stdout
        files = {str(f.relative_to(root)): hashlib.sha256(f.read_bytes()).hexdigest()
                 for f in sorted(root.rglob("*")) if f.is_file() and ".git" not in f.relative_to(root).parts}
        return status, files


class DistributionTests(DistBase):
    def test_secrets_editor_uses_the_setup_age_key(self):
        root, env = self.publisher, self.publisher_env
        self.secrets(root, env, {"FYSO_ADMIN_PASSWORD": "disposable-editor-fixture"})
        encrypted = (root / "secrets.enc.yaml").read_bytes()
        key = Path(env["SOPS_AGE_KEY_FILE"])
        other = self.tmp / "client.age"
        home = self.tmp / "editor-home"
        default = home / ".config/mise/age.txt"
        default.parent.mkdir(parents=True)
        shutil.copy(key, default)
        editor = self.tmp / "editor.sh"
        editor.write_text('#!/bin/sh\ngrep -q disposable-editor-fixture "$1" && touch "$EDITOR_MARKER"\n')
        editor.chmod(0o755)
        marker = self.tmp / "editor-ran"
        env = dict(env, HOME=str(home), SOPS_EDITOR=str(editor), EDITOR_MARKER=str(marker))
        env.pop("SOPS_AGE_KEY_FILE")
        template = (ROOT / "template/mise.toml.jinja").read_text()
        task = "[tasks.secrets]" + template.split("[tasks.secrets]", 1)[1].split("\n[", 1)[0]
        command = tomllib.loads(task)["tasks"]["secrets"]["run"]
        for name, overrides in [
            ("default", {}),
            ("explicit sops key", {"SOPS_AGE_KEY_FILE": str(key)}),
            ("mise key takes precedence", {"MISE_SOPS_AGE_KEY_FILE": str(key), "SOPS_AGE_KEY_FILE": str(other)}),
        ]:
            with self.subTest(name=name):
                if name != "default":
                    default.unlink(missing_ok=True)
                marker.unlink(missing_ok=True)
                result = run_tool("bash", "-c", command, cwd=root, env=dict(env, **overrides), check=False)
                # SOPS exits with a diagnostic when the editor leaves the plaintext unchanged.
                self.assertTrue(marker.exists(), result.stderr)
                self.assertIn("File has not changed", result.stderr)
                self.assertEqual((root / "secrets.enc.yaml").read_bytes(), encrypted)

    def test_local_users_encrypt_from_node(self):
        root, env = self.publisher, self.publisher_env
        self.secrets(root, env, {"FYSO_ADMIN_PASSWORD": "fixture-technical-password"})
        scratch = self.tmp / 'sops-temporary'
        scratch.mkdir()
        env = {**env, 'TMPDIR': str(scratch)}
        runtime = root / '.data/web-auth/runtime'
        runtime.mkdir(parents=True)
        (runtime / 'sessions.db').write_text('fixture session')
        entry = 'admin:$2b$04$' + 'a' * 53
        result = subprocess.run(['node',
            'framework/scripts/web-auth-users.cjs', 'init', 'admin'],
            cwd=root, env=env, input=entry, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        saved = self.decrypt(root, env)
        self.assertEqual(saved['FYSO_AUTH_USERS'], entry)
        self.assertEqual(saved['FYSO_ADMIN_PASSWORD'], 'fixture-technical-password')
        self.assertNotIn(entry, result.stdout + result.stderr)
        self.assertEqual((root / 'secrets.enc.yaml').stat().st_mode & 0o777, 0o600)
        self.assertFalse((runtime / 'sessions.db').exists())
        self.assertEqual(list(scratch.iterdir()), [])

    def test_publish_install_update(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n    cwd: ${FYSO_ROOT}\n")
        write(p, "project/bots/extra.md", "to be removed in v2\n")
        write(p, "project/wiki/index.md", "# Cliente\nv1\n")
        write(p, "project/auth/tinyauth.yaml", "users: publisher-only\n")
        write(p, "project/mcp-relay.json", '{"extension":"wiki","level":"operate"}\n')
        write(p, "state/memory/Ventas/MEMORY.md", "- fact one\n")
        write(p, "state/memory/Ventas/memory/log/2026-11-10.md", "user said something private\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\nsecrets: [API_KEY]\nrecipients: [{self.client_key}]\n")
        # An installed extension with a port of the publisher's block (29820 + 10).
        write(p, ".copier-answers.ext-wiki.yml", "_src_path: gh:org/fyso-ext-wiki\nextension_port: 29830\n")
        write(p, ".config/mise/conf.d/ext-wiki.toml", '[env]\nFYSO_EXT_WIKI_PORT = "29830"\n')
        write(p, "extensions/wiki/README.md", "wiki\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "publisher-pass", "API_KEY": "key-1"})
        self.commit(p, pe, "publisher v1")
        out = self.dist(p, pe, "publish").stdout
        self.assertIn("published v1", out)

        self.secrets(c, ce, {"FYSO_ADMIN_PASSWORD": "client-pass"})
        write(c, "project/bots/team.yaml", "version: 1\nbots: []\n")
        # The client's own extension already holds the first port of its block (29800 + 10),
        # and it has an older bot snapshot of its own.
        write(c, ".config/mise/conf.d/ext-own.toml", '[env]\nFYSO_EXT_OWN_PORT = "29810"\n')
        write(c, "state/bots/team.yaml", "version: 1\nbots:\n  - name: Old\n")
        self.commit(c, ce, "client init")
        # An untracked local page at a path the distribution delivers: replaced, but backed up.
        write(c, "project/wiki/index.md", "# Mine, never committed\n")
        self.dist(c, ce, "add", "../dist.git")   # relative: an absolute path would fail check-paths
        import tarfile
        backups = sorted((c / ".data/dist").glob("local-*-untracked.tgz"))
        self.assertEqual(len(backups), 1)
        with tarfile.open(backups[0]) as archive:
            self.assertEqual(archive.extractfile("project/wiki/index.md").read(), b"# Mine, never committed\n")
        self.assertIn('FYSO_EXT_WIKI_PORT = "29811"', (c / ".config/mise/conf.d/ext-wiki.toml").read_text())
        self.assertIn("extension_port: 29811", (c / ".copier-answers.ext-wiki.yml").read_text())
        self.assertIn('"29810"', (c / ".config/mise/conf.d/ext-own.toml").read_text())
        team = run_tool("node", "framework/scripts/dist.cjs", "team-source", cwd=c, env=ce).stdout.strip()
        self.assertEqual(team, "project/bots/team.yaml", "the delivered team, not the client's old snapshot")
        self.assertEqual((c / "project/wiki/index.md").read_text(), "# Cliente\nv1\n")
        self.assertIn("Ventas", (c / "project/bots/team.yaml").read_text())   # the distribution wins
        self.assertFalse((c / "project/auth/tinyauth.yaml").exists())         # instance login stays home
        self.assertFalse((c / "project/mcp-relay.json").exists())             # so does the relay switch
        self.assertFalse((c / "project/distribution.yaml").exists())
        self.assertEqual((c / "state/memory/Ventas/MEMORY.md").read_text(), "- fact one\n")
        self.assertFalse((c / "state/memory/Ventas/memory/log").exists())    # no conversations
        self.assertEqual(self.decrypt(c, ce), {"FYSO_ADMIN_PASSWORD": "client-pass", "API_KEY": "key-1"})
        self.assertIn("_commit: v1", (c / ".copier-answers.dist.yml").read_text())
        status = subprocess.run(["git", "status", "--porcelain"], cwd=c, capture_output=True, text=True).stdout
        self.assertEqual(status, "", "add commits everything it changed")

        # The client works: its bot learns something and someone edits the wiki locally.
        write(c, "state/memory/Ventas/MEMORY.md", "- fact one\n- client fact\n")
        write(c, "project/wiki/index.md", "# Cliente\nlocal edit\n")
        self.commit(c, ce, "client work")

        # The publisher improves the distribution.
        write(p, "project/wiki/index.md", "# Cliente\nv2\n")
        (p / "project/bots/extra.md").unlink()
        write(p, "state/memory/Ventas/MEMORY.md", "- fact one\n- publisher fact\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "publisher-pass", "API_KEY": "key-2"})
        self.commit(p, pe, "publisher v2")
        self.assertIn("published v2", self.dist(p, pe, "publish").stdout)
        self.assertIn("no changes", self.dist(p, pe, "publish").stdout)
        self.assertIn("→ mise run dist:update", self.dist(c, ce, "status").stdout)

        out = self.dist(c, ce, "update").stdout
        self.assertIn("memory merged: Ventas", out)
        self.assertEqual((c / "project/wiki/index.md").read_text(), "# Cliente\nv2\n")   # config: upstream wins
        self.assertFalse((c / "project/bots/extra.md").exists())                       # removed upstream
        memory = (c / "state/memory/Ventas/MEMORY.md").read_text()
        for line in ("- fact one", "- client fact", "- publisher fact"):
            self.assertIn(line, memory)
        self.assertEqual(self.decrypt(c, ce)["API_KEY"], "key-2")
        self.assertEqual(self.decrypt(c, ce)["FYSO_ADMIN_PASSWORD"], "client-pass")
        self.assertIn("_commit: v2", (c / ".copier-answers.dist.yml").read_text())
        log = subprocess.run(["git", "log", "--format=%s", "-1"], cwd=c, capture_output=True, text=True).stdout
        self.assertEqual(log.strip(), "dist: v2")
        # The client's port allocation survives updates (the delivered file says 29830 again).
        self.assertIn('FYSO_EXT_WIKI_PORT = "29811"', (c / ".config/mise/conf.d/ext-wiki.toml").read_text())

        # Updating again changes nothing: the client's merged memory is kept.
        self.assertIn("already at v2", self.dist(c, ce, "update").stdout)
        self.assertEqual((c / "state/memory/Ventas/MEMORY.md").read_text(), memory)

    def test_client_credentials_are_never_committed(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/wiki/index.md", "x\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        self.commit(p, pe, "init")
        self.dist(p, pe, "publish")
        self.secrets(c, ce, {"FYSO_ADMIN_PASSWORD": "client-pass"})
        self.commit(c, ce, "client init")
        # A client-only file with a plaintext token, never seen by the publisher's scan.
        token = "ghp_" + "Z3kQ9mVt7RbX2pLw8NcY5hJd4FsA6uEo1TiG"
        write(c, "project/apps/svc/config.env", f"GITHUB_TOKEN={token}\n")
        result = run_tool(str(c / "framework/scripts/dist.sh"), "add", "../dist.git", cwd=c, env=ce, check=False)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("nothing was committed", result.stderr)
        log = subprocess.run(["git", "log", "--format=%s"], cwd=c, capture_output=True, text=True).stdout
        self.assertEqual(log.strip(), "client init")
        staged = subprocess.run(["git", "diff", "--cached", "--name-only"], cwd=c, capture_output=True, text=True).stdout
        self.assertEqual(staged, "")

    def test_private_secrets_are_never_sent(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/wiki/index.md", "x\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\nsecrets: [FYSO_ADMIN_PASSWORD]\nrecipients: [{self.client_key}]\n")
        self.commit(p, pe, "init")
        result = run_tool(str(p / "framework/scripts/dist.sh"), "publish", cwd=p, env=pe, check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("never sent", result.stderr)


    def test_plan_git_transport_is_read_only_and_accurate(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/wiki/index.md", "v1\n")
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        self.commit(p, pe, "v1")
        self.dist(p, pe, "publish")
        self.secrets(c, ce, {"FYSO_ADMIN_PASSWORD": "x"})
        write(c, "project/wiki/index.md", "mine\n")
        self.commit(c, ce, "client")
        before = self.tree_state(c)
        plan = json.loads(self.dist(c, ce, "plan", "../dist.git", "--json").stdout)
        self.assertEqual(self.tree_state(c), before)
        self.assertEqual((plan["mode"], plan["transport"], plan["version"], plan["current"]), ("add", "git", "v1", None))
        self.assertEqual(plan["files"]["replaced"], [{"path": "project/wiki/index.md", "local_edits": ["committed"]}])
        self.assertIn("project/bots/team.yaml", plan["files"]["added"])
        self.assertEqual(plan["bots"]["added"], ["Ventas"])
        self.assertEqual(plan["contents"], {"extensions": [], "mcp_servers": [], "bots": ["Ventas"]})
        self.assertIn("LOCAL EDITS LOST", self.dist(c, ce, "plan", "../dist.git").stdout)
        self.dist(c, ce, "add", "../dist.git")
        # After install nothing is replaced until the publisher changes something.
        plan = json.loads(self.dist(c, ce, "plan", "--json").stdout)
        self.assertEqual((plan["mode"], plan["up_to_date"], plan["files"]["replaced"]), ("update", True, []))


    def test_dry_run_git_transport_changes_nothing(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/wiki/index.md", "# v1\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        self.commit(p, pe, "v1")
        git_before = self.git_state(p)
        remote = lambda: subprocess.run(["git", "-C", str(self.repo), "for-each-ref"], capture_output=True, text=True).stdout
        self.assertEqual(remote(), "")
        out = self.dist(p, pe, "publish", "--dry-run", "--json").stdout
        report = json.loads(out)
        self.assertEqual((report["transport"], report["changed"], report["version"]), ("git", True, "v1"))
        self.assertIn("project/wiki/index.md", report["files"]["added"])
        self.assertEqual(remote(), "")
        self.assertEqual(self.git_state(p), git_before)
        self.assertIn("published v1", self.dist(p, pe, "publish").stdout)
        write(p, "project/wiki/index.md", "# v2\n")
        self.commit(p, pe, "v2")
        report = json.loads(self.dist(p, pe, "publish", "--dry-run", "--json").stdout)
        self.assertEqual((report["base"], report["version"], report["files"]["modified"]), ("v1", "v2", ["project/wiki/index.md"]))
        self.assertNotIn("v2", subprocess.run(["git", "-C", str(self.repo), "tag"], capture_output=True, text=True).stdout)

    def test_preview_and_publish_path_committed_in_nfd(self):
        p, pe = self.publisher, self.publisher_env
        wiki = unicodedata.normalize("NFD", "project/wiki/café.md")
        write(p, wiki, "shared content\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        run_tool("git", "config", "core.precomposeunicode", "false", cwd=p)
        self.commit(p, pe, "NFD path")
        self.assertIn(wiki, run_tool("git", "ls-tree", "-r", "-z", "--name-only", "HEAD", cwd=p).stdout.split("\0"))

        # Let Git precompose paths in the distribution checkout on macOS.
        publish_env = dict(pe, GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.precomposeunicode",
                           GIT_CONFIG_VALUE_0="true")

        def preview():
            return json.loads(self.dist(p, publish_env, "publish", "--dry-run", "--json").stdout)

        inputs = preview()["inputs"]
        self.assertRegex(inputs, r"^[a-f0-9]{64}$")
        self.assertEqual(preview()["inputs"], inputs)
        result = self.dist(p, dict(publish_env, FYSO_DIST_EXPECT_INPUTS=inputs), "publish")
        self.assertIn("published v1", result.stdout)
        files = run_tool("git", "ls-tree", "-r", "-z", "--name-only", "v1", cwd=self.repo).stdout.split("\0")
        self.assertIn(unicodedata.normalize("NFC", f"template/{wiki}"),
                      [unicodedata.normalize("NFC", file) for file in files])

    def test_project_inherits_uv_offline_only_when_set(self):
        with patch.dict(os.environ):
            os.environ.pop("UV_OFFLINE", None)
            self.project("publisher2")
            self.assertFalse("UV_OFFLINE" in self.publisher2_env, "UV_OFFLINE was injected")
            shutil.rmtree(self.tmp / "publisher2")
            (self.tmp / "publisher2.age").unlink()
            os.environ["UV_OFFLINE"] = "0"
            self.project("publisher2")
            self.assertEqual(self.publisher2_env["UV_OFFLINE"], "0")

    def test_regression_preview_json_ignores_git_tree_mtime_path_and_memory_logs(self):
        p, pe = self.publisher, self.publisher_env
        wiki = "project/wiki/index.md"
        memory = "state/memory/Bot/MEMORY.md"
        log = "state/memory/Bot/memory/log/daily/private.md"
        write(p, wiki, "# Published\n")
        write(p, memory, "- shared fact\n")
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        self.commit(p, pe, "publisher")
        self.dist(p, pe, "publish")

        def preview_json(root=p, env=pe):
            return json.loads(self.dist(root, env, "publish", "--dry-run", "--json").stdout)

        baseline = preview_json()
        self.assertRegex(baseline["inputs"], r"^[a-f0-9]{64}$")
        self.assertEqual(preview_json(), baseline)
        write(p, "unrelated.md", "Changes the source Git tree\n")
        self.commit(p, pe, "unrelated")
        self.assertEqual(preview_json(), baseline)

        clone = self.tmp / "relocated"
        subprocess.run(["git", "clone", "-q", str(p), str(clone)], check=True)
        os.utime(clone / wiki, (1, 1))
        clone_env = dict(pe, FYSO_ROOT=str(clone), FYSO_DATA=str(clone / ".data"))
        self.assertEqual(preview_json(clone, clone_env), baseline)

        write(p, log, "Private daily log\n")
        self.commit(p, pe, "daily memory log")
        self.assertEqual(preview_json(), baseline)
        write(p, wiki, "# Changed\n")
        self.commit(p, pe, "published content changed")
        self.assertNotEqual(preview_json(), baseline)
        self.assertIn("published v2", self.dist(p, pe, "publish").stdout)

        def bundle_git(*args):
            return subprocess.run(["git", "-C", str(self.repo), *args], capture_output=True,
                                  text=True, check=True).stdout

        files = bundle_git("ls-tree", "-r", "--name-only", "v2").splitlines()
        manifest = json.loads(bundle_git("show", "v2:template/state/dist/manifest.json"))
        self.assertIn("template/state/dist/memory/Bot/MEMORY.md", files)
        self.assertIn("state/dist/memory/Bot/MEMORY.md", manifest["files"])
        self.assertFalse(any("/memory/log/" in file for file in files))
        self.assertFalse(any("/memory/log/" in file for file in manifest["files"]))


class BizDistributionTests(DistBase):
    def setUp(self):
        super().setUp()
        self.biz = FakeBiz(self.tmp)
        self.addCleanup(self.biz.stop)
        for env in (self.publisher_env, self.client_env):
            env.update(FYSO_DIST_BIZ_URL=self.biz.url, FYSO_DIST_BIZ_TOKEN_CMD=f"echo {FakeBiz.TOKEN}",
                       FYSO_DIST_BIZ_ORGANIZATION=FakeBiz.ORG)
        self.tokens = []

    def run_dist(self, root, env, *args, check=True):
        result = run_tool(str(root / "framework/scripts/dist.sh"), *args, cwd=root,
                      env=dict(env, **self.biz.env), check=check)
        self.tokens.append(result.stdout + result.stderr)
        return result

    def test_connected_biz_publishes_without_a_distribution_file(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/wiki/index.md", "# Organization setup\n")
        self.commit(p, pe, "Initialize publisher")
        config = p / "project/distribution.yaml"
        self.assertFalse(config.exists())
        disconnected = dict(pe, FYSO_DIST_BIZ_ORGANIZATION="")
        error = self.run_dist(p, disconnected, "publish", "--dry-run", check=False)
        self.assertNotEqual(error.returncode, 0)
        preview = json.loads(self.run_dist(p, pe, "publish", "--dry-run", "--json").stdout)
        self.assertIn("repo: biz", error.stderr)
        self.assertIn("repo: gh:", error.stderr)
        self.assertEqual(preview["transport"], "biz")
        self.assertIsNone(self.biz.setup)
        result = self.run_dist(p, dict(pe, FYSO_DIST_EXPECT_INPUTS=preview["inputs"]), "publish")
        self.assertIn("published v1", result.stdout)
        self.assertIsNotNone(self.biz.setup)
        self.assertFalse(config.exists())

    def test_inferred_biz_publisher_keeps_merge_behavior(self):
        a, ae, b, be = self.publisher, self.publisher_env, self.client, self.client_env
        write(a, "project/wiki/index.md", "original\n")
        self.commit(a, ae, "First setup")
        self.assertIn("published v1", self.run_dist(a, ae, "publish").stdout)

        self.commit(b, be, "Initialize member")
        self.run_dist(b, be, "add", "biz")
        # Receiving a setup alone does not opt a connected member into the publisher merge.
        self.assertNotIn("merge", json.loads(self.run_dist(b, be, "plan", "--json").stdout))
        write(b, "project/wiki/index.md", "remote edit\n")
        self.commit(b, be, "Second setup from B")
        self.assertIn("published v2", self.run_dist(b, be, "publish").stdout)

        write(a, "project/wiki/index.md", "local edit\n")
        self.commit(a, ae, "Local edits in A")
        plan = json.loads(self.run_dist(a, ae, "plan", "--json").stdout)
        self.assertEqual(plan.get("merge"), {
            "base": "v1", "latest": "v2", "conflicts": ["project/wiki/index.md"],
        })
        result = self.run_dist(a, ae, "update", check=False)
        self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
        self.assertEqual((a / "project/wiki/index.md").read_text(), "local edit\n")
        self.assertIn("merged v2", self.run_dist(a, ae, "update", "--ours", "project/wiki/index.md").stdout)

        write(b, "project/wiki/other.md", "another remote file\n")
        self.commit(b, be, "Third setup from B")
        self.assertIn("published v3", self.run_dist(b, be, "publish").stdout)
        self.assertIn("merged v3", self.run_dist(a, ae, "update").stdout)
        self.assertEqual((a / "project/wiki/index.md").read_text(), "local edit\n")
        self.assertEqual((a / "project/wiki/other.md").read_text(), "another remote file\n")
        self.assertFalse((a / "project/distribution.yaml").exists())

    def test_explicit_git_repository_wins_with_biz_connected(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/distribution.yaml", f"repo: {self.repo}\n")
        write(p, "project/wiki/index.md", "# Git setup\n")
        self.commit(p, pe, "Configure an explicit Git distribution")
        preview = json.loads(self.run_dist(p, pe, "publish", "--dry-run", "--json").stdout)
        self.assertEqual(preview["transport"], "git")
        self.assertIsNone(self.biz.setup)

    def test_biz_setup_keeps_department_data_out_of_preview_and_received_files(self):
        p, c, pe, ce = self.publisher, self.client, self.publisher_env, self.client_env
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/bots/team.yaml",
              "teams: [{name: MKT}]\nbots: [{name: Global}, {name: Mkt Agent, team: MKT}, {name: Builder}, {name: Biz Partner}]\n")
        write(p, "state/bots/team.yaml", "bots: [{name: Global}, {name: Mkt Agent}]\n")
        write(p, "project/biz-teams.json", '{"departments":{"MKT":{}}}')
        write(p, "project/bots/managed.json", '{"owners":{"biz":{"departments":{"MKT":{}}}}}')
        write(p, "project/bots/teams/mkt/revision/review/SKILL.md", "# Scoped skill\n")
        write(p, "state/memory/Mkt Agent/MEMORY.md", "# Scoped memory\n")
        write(p, "state/memory/Global/MEMORY.md", "# Global memory\n")
        self.commit(p, pe, "Organization setup with a department")
        preview = json.loads(self.run_dist(p, pe, "publish", "--dry-run", "--json").stdout)
        self.assertEqual(preview["bots"]["added"], ["Global"])
        self.assertNotIn("mkt", json.dumps(preview).lower())
        self.assertIsNone(self.biz.setup)

        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)
        self.assertEqual(self.biz.setup["manifest"]["bots"], ["Global"])
        self.commit(c, ce, "Initialize member")
        self.run_dist(c, ce, "add", "biz")
        for team_file in ("project/bots/team.yaml", "state/bots/team.yaml"):
            contents = (c / team_file).read_text()
            self.assertIn("Global", contents)
            self.assertNotIn("Mkt Agent", contents)
            self.assertNotIn("MKT", contents)
            self.assertNotIn("Builder", contents)
            self.assertNotIn("Biz Partner", contents)
        for private in ("project/biz-teams.json", "project/bots/managed.json",
                        "project/bots/teams/mkt", "state/dist/memory/Mkt Agent"):
            self.assertFalse((c / private).exists(), private)
        self.assertEqual((c / "state/memory/Global/MEMORY.md").read_text(), "# Global memory\n")
        self.assertIn("Mkt Agent", (p / "project/bots/team.yaml").read_text())

    def test_preview_identifies_moves_from_both_committed_rosters(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/bots/team.yaml",
              "bots: [{name: Snapshot}, {name: Declared}, {name: Deleted}, {name: Stays}]\n")
        self.commit(p, pe, "First roster")
        self.run_dist(p, pe, "publish")

        write(p, "project/bots/team.yaml",
              "bots: [{name: Snapshot}, {name: Declared, team: Platform}, {name: Stays}]\n")
        write(p, "state/bots/team.yaml", "bots: [{name: Snapshot, team: Marketing}]\n")
        self.commit(p, pe, "Move two bots and delete one")
        _, report = self.dry_run(p, pe, "--json")
        self.assertEqual(report["bots"]["moved"], [
            {"name": "Declared", "team": "Platform"},
            {"name": "Snapshot", "team": "Marketing"},
        ])
        self.assertEqual(report["bots"]["removed"], ["Declared", "Deleted", "Snapshot"])
        human = self.dry_run(p, pe)[0].stdout
        self.assertIn("Bots moved to teams (2):\n  Declared → Platform\n  Snapshot → Marketing", human)
        self.assertIn("Bots removed (1):\n  Deleted", human)
        self.assertEqual(self.biz.setup["version"], "v1")

    def test_preview_identifies_an_agent_when_only_its_icon_color_changes(self):
        p, pe = self.publisher, self.publisher_env
        appearance = "state/bots/appearance.json"
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/bots/team.yaml", "bots: [{name: Desk}]\n")
        write(p, appearance, json.dumps([{"name": "Desk", "section": "", "color": "red"}]))
        self.commit(p, pe, "Save the first appearance")
        self.run_dist(p, pe, "publish")

        write(p, appearance, json.dumps([{"name": "Desk", "section": "", "color": "green"}]))
        self.commit(p, pe, "Change the icon color")
        preview = json.loads(self.run_dist(p, pe, "publish", "--dry-run", "--json").stdout)
        self.assertEqual(preview["bots"]["modified"], ["Desk"])
        self.assertIn(appearance, preview["files"]["modified"])
        self.assertEqual(self.biz.setup["version"], "v1")

    def test_preview_inputs_change_after_second_edit_to_same_file(self):
        p, pe = self.publisher, self.publisher_env
        wiki = "project/wiki/index.md"
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, wiki, "published content\n")
        self.commit(p, pe, "publisher")
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)

        previews = []
        for edit in ("first edit", "second edit"):
            write(p, wiki, edit + "\n")
            self.commit(p, pe, edit)
            _, report = self.dry_run(p, pe, "--json")
            self.assertEqual((report["base"], report["version"], report["changed"]), ("v1", "v2", True))
            self.assertEqual(report["files"], {"added": [], "modified": [wiki], "removed": []})
            previews.append(report)

        self.assertEqual(len(self.biz.puts()), 1)
        first, second = (preview.pop("inputs") for preview in previews)
        self.assertEqual(*previews)
        self.assertNotEqual(first, second)

        stale = self.run_dist(p, dict(pe, FYSO_DIST_EXPECT_INPUTS=first), "publish", "v2", check=False)
        self.assertEqual(stale.returncode, 6)
        self.assertIn("preview_stale:", stale.stderr)
        self.assertEqual(len(self.biz.puts()), 1)
        self.assertIn("published v2", self.run_dist(
            p, dict(pe, FYSO_DIST_EXPECT_INPUTS=second), "publish", "v2").stdout)

    def test_dry_run_blocks_gitleaks_without_machine_paths(self):
        p, pe = self.publisher, self.publisher_env
        token = "ghp_" + "Z3kQ9mVt7RbX2pLw8NcY5hJd4FsA6uEo1TiG"
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/apps/svc/config.env", f"GITHUB_TOKEN={token}\n")
        self.commit(p, pe, "fixture token")

        result, report = self.dry_run(p, pe, "--json", check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(report["checks"]["gitleaks"], "failed")
        self.assertEqual(report["checks"]["machine_paths"], "ok")
        self.assertIsNone(self.biz.setup)
        self.assertEqual(self.biz.puts(), [])

    def test_publish_add_republish_for_new_recipient_update_and_plan(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n    soul: { file: ${FYSO_ROOT}/x.md }\n")
        write(p, "project/bots/extra.md", "removed in v2\n")
        write(p, "project/wiki/index.md", "# v1\n")
        write(p, "project/wiki/guide.md", "guide v1\n")
        write(p, "project/mcp.json", json.dumps({"mcpServers": {"docs": {"url": "http://x"}}}))
        write(p, ".copier-answers.ext-wiki.yml", "_src_path: gh:org/fyso-ext-wiki\nextension_port: 29830\n")
        write(p, "extensions/wiki/README.md", "wiki\n")
        write(p, "project/distribution.yaml", "repo: biz\nsecrets: [API_KEY]\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "pp", "API_KEY": "key-1"})
        self.commit(p, pe, "publisher v1")

        # Nobody registered a key yet: a clear error, nothing uploaded.
        result = self.run_dist(p, pe, "publish", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("nobody has registered", result.stderr)
        self.assertIsNone(self.biz.setup)

        self.biz.recipients = [self.client_key]
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)
        sent = self.biz.setup
        self.assertEqual(sent["version"], "v1")
        self.assertEqual(sent["manifest"]["bots"], ["Ventas"])
        self.assertEqual(sent["manifest"]["extensions"], ["wiki"])
        self.assertEqual(sent["manifest"]["mcp_servers"], ["docs"])
        self.assertEqual(sent["manifest"]["secrets"], ["API_KEY"])
        self.assertEqual(sorted(sent["manifest"]), ["bots", "extensions", "files_count", "framework", "mcp_servers", "secrets"])
        self.assertGreater(sent["manifest"]["files_count"], 5)
        self.assertNotIn(b"key-1", sent["body"])
        self.assertIn("no changes", self.run_dist(p, pe, "publish").stdout)

        # Client: plan (read-only), add.
        self.secrets(c, ce, {"FYSO_ADMIN_PASSWORD": "cp"})
        # Already local and identical to the setup: in contents, not in added.
        write(c, "project/mcp.json", json.dumps({"mcpServers": {"docs": {"url": "http://x"}}}))
        write(c, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n    soul: { file: ${FYSO_ROOT}/x.md }\n")
        write(c, "extensions/wiki/README.md", "wiki\n")
        write(c, "project/wiki/guide.md", "client edit\n")
        self.commit(c, ce, "client init")
        before = self.tree_state(c)
        plan = json.loads(self.run_dist(c, ce, "plan", "--json").stdout)
        self.assertEqual(self.tree_state(c), before, "dist:plan must not change anything")
        self.assertEqual((plan["mode"], plan["transport"], plan["version"]), ("add", "biz", "v1"))
        self.assertEqual(plan["files"]["replaced"], [{"path": "project/wiki/guide.md", "local_edits": ["committed"]}])
        self.assertEqual(plan["secrets"], {"names": ["API_KEY"], "decryptable": True, "pending": False})
        self.assertEqual(plan["extensions"]["added"], [])
        self.assertEqual(plan["bots"]["added"], [])
        self.assertEqual(plan["mcp_servers"]["added"], [])
        self.assertEqual(plan["contents"], {"extensions": ["wiki"], "mcp_servers": ["docs"], "bots": ["Ventas"]})
        self.run_dist(c, ce, "add", "biz")
        answers = (c / ".copier-answers.dist.yml").read_text()
        self.assertIn("_src_path: .data/dist/biz-source", answers)
        self.assertNotIn(str(self.tmp), answers)
        self.assertIn("_commit: v1", answers)
        self.assertEqual((c / "project/wiki/index.md").read_text(), "# v1\n")
        self.assertEqual(self.decrypt(c, ce)["API_KEY"], "key-1")
        self.assertIn("Biz (managed setup)", self.run_dist(c, ce, "status").stdout)

        # v2: files change AND a second person registers a key.
        key2 = self.tmp / "second.age"
        run_tool("age-keygen", "-o", str(key2), cwd=self.tmp)
        public2 = run_tool("age-keygen", "-y", str(key2), cwd=self.tmp).stdout.strip()
        self.biz.recipients = [self.client_key, public2]
        write(p, "project/wiki/index.md", "# v2\n")
        write(p, "project/wiki/new.md", "new\n")
        (p / "project/bots/extra.md").unlink()
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n    soul: { file: ${FYSO_ROOT}/x.md }\n  - name: Soporte\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "pp", "API_KEY": "key-2"})
        self.commit(p, pe, "publisher v2")
        self.assertIn("published v2", self.run_dist(p, pe, "publish").stdout)
        self.assertIn("Latest:       v2  → mise run dist:update", self.run_dist(c, ce, "status").stdout)

        # The client edits locally: one committed, one uncommitted.
        write(c, "project/wiki/guide.md", "client edit 2\n")
        self.commit(c, ce, "client edit")
        write(c, "project/wiki/index.md", "# uncommitted\n")
        before = self.tree_state(c)
        plan = json.loads(self.run_dist(c, ce, "plan", "--json").stdout)
        self.assertEqual(self.tree_state(c), before, "dist:plan must not change anything")
        self.assertEqual((plan["mode"], plan["current"], plan["version"], plan["up_to_date"]), ("update", "v1", "v2", False))
        self.assertEqual(plan["files"]["added"], ["project/wiki/new.md"])
        self.assertEqual(plan["files"]["removed"], ["project/bots/extra.md"])
        self.assertEqual(plan["files"]["replaced"], [
            {"path": "project/bots/team.yaml", "local_edits": []},
            {"path": "project/wiki/guide.md", "local_edits": ["committed"]},
            {"path": "project/wiki/index.md", "local_edits": ["uncommitted"]}])
        self.assertEqual(plan["secrets"]["names"], ["API_KEY"])
        self.assertEqual(plan["bots"]["added"], ["Soporte"])
        self.assertEqual(plan["extensions"], {"added": [], "removed": []})
        self.assertEqual(plan["contents"]["bots"], ["Ventas", "Soporte"])

        self.run_dist(c, ce, "update")
        self.assertEqual((c / "project/wiki/index.md").read_text(), "# v2\n")
        self.assertFalse((c / "project/bots/extra.md").exists())
        self.assertEqual(self.decrypt(c, ce)["API_KEY"], "key-2")
        self.assertIn("_commit: v2", (c / ".copier-answers.dist.yml").read_text())
        self.assertIn("_src_path: .data/dist/biz-source", (c / ".copier-answers.dist.yml").read_text())

        # Recipients changed, files did not: re-encrypted and published as v3.
        key3 = self.tmp / "third.age"
        run_tool("age-keygen", "-o", str(key3), cwd=self.tmp)
        public3 = run_tool("age-keygen", "-y", str(key3), cwd=self.tmp).stdout.strip()
        self.biz.recipients.append(public3)
        self.assertIn("published v3", self.run_dist(p, pe, "publish").stdout)
        uploaded = self.tmp / "uploaded.bundle"
        uploaded.write_bytes(self.biz.setup["body"])
        bundle = self.tmp / "uploaded"
        subprocess.run(["git", "clone", "-q", str(uploaded), str(bundle)], check=True)
        ciphertext = bundle / "template/state/dist/secrets.sops.yaml"
        new_recipient = dict(ce, SOPS_AGE_KEY_FILE=str(key3))
        self.assertEqual(json.loads(run_tool("sops", "decrypt", "--output-type", "json", str(ciphertext),
                                         cwd=bundle, env=new_recipient).stdout), {"API_KEY": "key-2"})
        self.assertIn("no changes", self.run_dist(p, pe, "publish").stdout)
        self.run_dist(c, ce, "update")
        self.assertIn("_commit: v3", (c / ".copier-answers.dist.yml").read_text())
        self.assertEqual(self.decrypt(c, ce)["API_KEY"], "key-2")

        # Tokens never reach output; every request carried the bearer token.
        self.assertFalse(any(FakeBiz.TOKEN in text for text in self.tokens))
        self.assertTrue(all(h.get("Authorization") == f"Bearer {FakeBiz.TOKEN}" for _, _, h in self.biz.requests))

        # Remove the third recipient without changing the distributable files or secrets.
        self.biz.recipients.remove(public3)
        self.assertIn("published v4", self.run_dist(p, pe, "publish").stdout)
        self.assertEqual(self.biz.setup["version"], "v4")
        uploaded.write_bytes(self.biz.setup["body"])
        bundle = self.tmp / "uploaded-v4"
        subprocess.run(["git", "clone", "-q", str(uploaded), str(bundle)], check=True)
        ciphertext = bundle / "template/state/dist/secrets.sops.yaml"
        decrypt = ("sops", "decrypt", "--output-type", "json", str(ciphertext))
        self.assertEqual(json.loads(run_tool(*decrypt, cwd=bundle, env=ce).stdout), {"API_KEY": "key-2"})
        removed = run_tool(*decrypt, cwd=bundle, env=new_recipient, check=False)
        self.assertNotEqual(removed.returncode, 0)
        # SOPS prefixes wrapped diagnostic lines with a pipe.
        diagnostic = " ".join(re.sub(r"(?m)^[ \t]*\|[ \t]*", "", removed.stderr).split())
        self.assertRegex(
            diagnostic,
            r"\b(?:no identity matched|identity did not match) any of the recipients\b",
        )

    def test_secrets_pending_until_this_key_is_a_recipient(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/wiki/index.md", "# v1\n")
        write(p, "project/distribution.yaml", "repo: biz\nsecrets: [API_KEY]\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "pp", "API_KEY": "key-1"})
        self.commit(p, pe, "publisher v1")
        other = self.tmp / "other.age"
        run_tool("age-keygen", "-o", str(other), cwd=self.tmp)
        self.biz.recipients = [run_tool("age-keygen", "-y", str(other), cwd=self.tmp).stdout.strip()]
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)

        # The client is not a recipient yet: everything else installs, secrets are pending.
        self.secrets(c, ce, {"FYSO_ADMIN_PASSWORD": "cp"})
        self.commit(c, ce, "client init")
        plan = json.loads(self.run_dist(c, ce, "plan", "--json").stdout)
        self.assertEqual((plan["secrets"]["decryptable"], plan["secrets"]["pending"]), (False, True))
        result = self.run_dist(c, ce, "add", "biz")
        self.assertIn("NOT written", result.stderr)
        self.assertEqual((c / "project/wiki/index.md").read_text(), "# v1\n")
        self.assertNotIn("API_KEY", self.decrypt(c, ce))
        self.assertTrue((c / ".data/dist/secrets-pending.json").exists())
        self.assertIn("Secrets:      pending", self.run_dist(c, ce, "status").stdout)

        # The admin republishes with the client's key: the next update writes them and clears pending.
        self.biz.recipients.append(self.client_key)
        self.assertIn("published v2", self.run_dist(p, pe, "publish").stdout)
        self.run_dist(c, ce, "update")
        self.assertEqual(self.decrypt(c, ce)["API_KEY"], "key-1")
        self.assertFalse((c / ".data/dist/secrets-pending.json").exists())
        self.assertNotIn("pending", self.run_dist(c, ce, "status").stdout)

    def test_errors_are_clear_and_failed_upload_is_forgotten(self):
        p, pe, c, ce = self.publisher, self.publisher_env, self.client, self.client_env
        write(p, "project/wiki/index.md", "x\n")
        write(p, "project/distribution.yaml", "repo: biz\n")
        self.commit(p, pe, "init")
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)
        write(p, "project/wiki/index.md", "y\n")
        self.commit(p, pe, "change")
        real, self.biz.setup = self.biz.setup, dict(self.biz.setup, version="v9")
        result = self.run_dist(p, pe, "publish", "v3", check=False)
        self.assertEqual(result.returncode, 3)
        self.assertIn("stale_base", result.stderr)
        self.biz.setup = real
        self.assertIn("published v2", self.run_dist(p, pe, "publish").stdout)
        # A bad token command and a refused download.
        bad = dict(ce, FYSO_DIST_BIZ_TOKEN_CMD="false")
        result = self.run_dist(c, bad, "plan", "--json", check=False)
        self.assertIn("did not print an access token", result.stderr)
        missing = {k: v for k, v in ce.items() if k != "FYSO_DIST_BIZ_ORGANIZATION"}
        result = self.run_dist(c, missing, "plan", "--json", check=False)
        self.assertIn("FYSO_DIST_BIZ_ORGANIZATION", result.stderr)
        other = dict(ce, FYSO_DIST_BIZ_ORGANIZATION="other-org")
        result = self.run_dist(c, other, "plan", "--json", check=False)
        self.assertIn("Biz denied access", result.stderr)
        self.biz.deny = True
        result = self.run_dist(c, ce, "plan", "--json", check=False)
        self.assertIn("Biz denied access", result.stderr)

    def dry_run(self, root, env, *args, check=True):
        result = self.run_dist(root, env, "publish", "--dry-run", *args, check=check)
        return result, (json.loads(result.stdout) if "--json" in args else None)

    def test_dry_run_publish_changes_nothing_and_reports_the_diff(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: Ventas\n  - name: Soporte\n    soul: { file: ${FYSO_ROOT}/project/bots/soporte.md }\n")
        write(p, "project/bots/soporte.md", "soul v1\n")
        write(p, "project/bots/extra.md", "removed later\n")
        write(p, "project/wiki/index.md", "# v1\n")
        write(p, "project/mcp.json", json.dumps({"mcpServers": {"docs": {"url": "http://x"}}}))
        write(p, "state/memory/Ventas/MEMORY.md", "- fact one\n")
        write(p, "state/memory/Ventas/memory/log/2026-11-10.md", "private\n")
        write(p, "project/distribution.yaml", "repo: biz\nsecrets: [API_KEY]\n")
        self.secrets(p, pe, {"FYSO_ADMIN_PASSWORD": "pp", "API_KEY": "key-1"})
        self.commit(p, pe, "v1")
        self.biz.recipients = [self.client_key]

        # First publish: everything is added; nothing is sent, committed, tagged or created.
        before, git_before = self.tree_state(p), self.git_state(p)
        result, report = self.dry_run(p, pe, "--json")
        self.assertEqual(result.returncode, 0)
        for field in ("transport", "base", "version"):
            self.assertIs(type(report[field]), str, field)
        self.assertIs(type(report["changed"]), bool)
        self.assertIs(type(report["files_count"]), int)
        self.assertIsNone(report["framework"])
        for field, keys in (("files", ("added", "modified", "removed")),
                            ("bots", ("added", "modified", "removed")),
                            ("extensions", ("added", "removed")),
                            ("mcp_servers", ("added", "removed"))):
            self.assertIs(type(report[field]), dict, field)
            for key in keys:
                self.assertIs(type(report[field][key]), list, f"{field}.{key}")
                self.assertTrue(all(isinstance(item, str) for item in report[field][key]))
        self.assertIs(type(report["secrets"]), list)
        self.assertIs(type(report["recipients"]["count"]), int)
        self.assertIs(type(report["recipients"]["changed"]), bool)
        self.assertEqual(self.biz.puts(), [])
        self.assertIsNone(self.biz.setup)
        self.assertEqual(self.tree_state(p), before)
        self.assertEqual(self.git_state(p), git_before)
        self.assertEqual((report["transport"], report["base"], report["version"], report["changed"]), ("biz", "none", "v1", True))
        self.assertEqual(report["files"]["modified"] + report["files"]["removed"], [])
        self.assertIn("project/wiki/index.md", report["files"]["added"])
        self.assertIn("state/dist/secrets.sops.yaml", report["files"]["added"])
        self.assertNotIn("state/dist/memory/Ventas/memory/log/2026-11-10.md", report["files"]["added"])
        self.assertEqual(report["bots"], {"added": ["Soporte", "Ventas"], "modified": [], "removed": []})
        self.assertEqual(report["extensions"], {"added": [], "removed": []})
        self.assertEqual(report["mcp_servers"], {"added": ["docs"], "removed": []})
        self.assertEqual(report["secrets"], ["API_KEY"])
        self.assertEqual(report["recipients"]["count"], 2)
        self.assertEqual(report["checks"], {"gitleaks": "ok", "machine_paths": "ok"})
        self.assertGreater(report["files_count"], 5)
        self.assertFalse(report["uncommitted_changes"])
        write(p, "project/wiki/index.md", "# local edit\n")
        local_report = self.dry_run(p, pe, "--json")[1]
        self.assertTrue(local_report["uncommitted_changes"])
        self.assertEqual(local_report["inputs"], report["inputs"])
        overlay = p / ".git/panel-preview.json"
        overlay.write_text(json.dumps({
            "project/wiki/index.md": {"installed": hashlib.sha256(b"# local edit\n").hexdigest()},
        }))
        preview_env = {**pe, "FYSO_DIST_PREVIEW_OVERLAY": str(overlay)}
        self.assertFalse(self.dry_run(p, preview_env, "--json")[1]["uncommitted_changes"])
        write(p, "project/wiki/index.md", "# edited after launch\n")
        self.assertTrue(self.dry_run(p, preview_env, "--json")[1]["uncommitted_changes"])
        write(p, "project/wiki/index.md", "# v1\n")
        self.assertNotIn("key-1", result.stdout + result.stderr)
        self.assertFalse((p / ".data/dist/biz-mirror/.git").exists() and
                         "v1" in subprocess.run(["git", "tag"], cwd=p / ".data/dist/biz-mirror", capture_output=True, text=True).stdout)

        # Re-encryption changes the bundle ciphertext each time. The preview stays stable.
        self.assertEqual(self.dry_run(p, pe, "--json")[1]["inputs"], report["inputs"])
        other_key = self.tmp / "other.age"
        run_tool("age-keygen", "-o", str(other_key), cwd=self.tmp)
        self.biz.recipients = [run_tool("age-keygen", "-y", str(other_key), cwd=self.tmp).stdout.strip()]
        _, with_other_recipient = self.dry_run(p, pe, "--json")
        self.assertEqual(with_other_recipient["recipients"], report["recipients"])
        self.assertNotEqual(with_other_recipient["inputs"], report["inputs"])
        self.biz.recipients = [self.client_key]

        # Human summary.
        self.assertIn("Dry run", self.dry_run(p, pe)[0].stdout)
        self.assertIsNone(self.biz.setup)

        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)
        self.assertEqual(self.biz.setup["version"], "v1")

        # Nothing changed: changed false.
        puts = len(self.biz.puts())
        _, report = self.dry_run(p, pe, "--json")
        self.assertFalse(report["changed"])
        self.assertEqual((report["base"], report["version"]), ("v1", "v1"))
        self.assertEqual(report["files"], {"added": [], "modified": [], "removed": []})
        self.assertFalse(report["recipients"]["changed"])

        # Changes: added / modified / removed, a bot modified by its soul, a new recipient.
        write(p, "project/wiki/index.md", "# v2\n")
        write(p, "project/wiki/new.md", "new\n")
        write(p, "project/bots/soporte.md", "soul v2\n")
        (p / "project/bots/extra.md").unlink()
        write(p, "project/mcp.json", json.dumps({"mcpServers": {"api": {"url": "http://y"}}}))
        write(p, "extensions/wiki/README.md", "wiki\n")
        self.commit(p, pe, "v2")
        key2 = self.tmp / "second.age"
        run_tool("age-keygen", "-o", str(key2), cwd=self.tmp)
        self.biz.recipients = [self.client_key, run_tool("age-keygen", "-y", str(key2), cwd=self.tmp).stdout.strip()]
        before, git_before = self.tree_state(p), self.git_state(p)
        _, report = self.dry_run(p, pe, "--json")
        self.assertEqual(len(self.biz.puts()), puts)
        self.assertEqual(self.tree_state(p), before)
        self.assertEqual(self.git_state(p), git_before)
        self.assertTrue(report["changed"])
        self.assertEqual((report["base"], report["version"]), ("v1", "v2"))
        self.assertIn("project/wiki/new.md", report["files"]["added"])
        self.assertIn("project/wiki/index.md", report["files"]["modified"])
        self.assertIn("project/bots/soporte.md", report["files"]["modified"])
        self.assertEqual(report["files"]["removed"], ["project/bots/extra.md"])
        self.assertEqual(report["bots"], {"added": [], "modified": ["Soporte"], "removed": []})
        self.assertEqual(report["extensions"], {"added": ["wiki"], "removed": []})
        self.assertEqual(report["mcp_servers"], {"added": ["api"], "removed": ["docs"]})
        self.assertEqual(report["recipients"], {"count": 3, "changed": True})

    def test_machine_paths_accepts_biz_redactor_and_rejects_its_historical_path_literal(self):
        p, pe = self.publisher, self.publisher_env
        # The Biz redactor builds its pattern from path fragments in shippable source.
        extension = "extensions/biz/managed-setup.cjs"
        write(p, extension, r"""const TEMP_PATH = new RegExp(`/(?:${['var/folders', 'private/var/folders', 'private/tmp', 'tmp'].join('|')})/[^\\s]*`, 'g');""" + "\n")
        write(p, "project/distribution.yaml", "repo: biz\n")
        self.commit(p, pe, "extension source")
        result, report = self.dry_run(p, pe, "--json")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(report["checks"]["machine_paths"], "ok")
        self.assertIn(extension, report["files"]["added"])

        # The original Biz source comment (before 2d9df0c) contained this literal.
        write(p, extension, "// temporary ones (`" + "/".join(("", "var", "folders", "...", "T", ".tmpX")) + "`)\n")
        write(p, "project/wiki/index.md", "see /Users/" + "someone/project\n")
        self.commit(p, pe, "historical extension source and local path")
        result, report = self.dry_run(p, pe, "--json", check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(report["checks"], {"machine_paths": "failed", "gitleaks": "ok",
                                            "error": f"machine-specific paths in: {extension}, project/wiki/index.md"})
        self.assertIsNone(self.biz.setup)
        self.assertEqual(self.biz.puts(), [])

    def test_dry_run_reports_stale_base(self):
        p, pe = self.publisher, self.publisher_env
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/wiki/index.md", "fine\n")
        self.commit(p, pe, "publisher")
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)
        write(p, "project/wiki/index.md", "again\n")
        self.commit(p, pe, "change")
        self.biz.setup = dict(self.biz.setup, version="v9")
        puts = len(self.biz.puts())
        result, report = self.dry_run(p, pe, "--json", check=False)
        self.assertEqual(result.returncode, 3)
        self.assertIs(report["stale_base"], True)
        self.assertEqual((report["base"], report["current"]), ("v1", "v9"))
        self.assertIn("stale_base", result.stderr)
        self.assertEqual(len(self.biz.puts()), puts)

    def prepare_publisher(self, bots=1):
        p, pe = self.publisher, self.publisher_env
        team = "version: 1\nbots:\n" + "".join(f"  - name: bot-{i:04d}-{'x' * 30}\n" for i in range(bots))
        write(p, "project/bots/team.yaml", team)
        write(p, "project/distribution.yaml", "repo: biz\n")
        self.commit(p, pe, "publisher")

    def test_oversized_summary_fails_locally_and_leaves_no_version(self):
        p, pe = self.publisher, self.publisher_env
        self.prepare_publisher(bots=400)
        result = self.run_dist(p, pe, "publish", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("summary is too large for Biz", result.stderr)
        self.assertFalse([r for r in self.biz.requests if r[0] == "PUT"], "nothing was uploaded")
        write(p, "project/bots/team.yaml", "version: 1\nbots:\n  - name: one\n")
        self.commit(p, pe, "smaller")
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)

    def test_manifest_too_large_from_biz_is_clear_and_rolled_back(self):
        p, pe = self.publisher, self.publisher_env
        self.prepare_publisher()
        self.biz.put_error = (400, {"error": "manifest_too_large"})
        result = self.run_dist(p, pe, "publish", check=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("manifest_too_large", result.stderr)
        self.assertIn("refused the setup summary", result.stderr)
        self.assertIsNone(self.biz.setup)
        self.biz.put_error = None
        self.assertIn("published v1", self.run_dist(p, pe, "publish").stdout)

    def test_two_publishers_merge_instead_of_overwriting(self):
        a, ae = self.publisher, self.publisher_env
        b = self.project("publisher2")
        be = self.publisher2_env
        be.update(FYSO_DIST_BIZ_URL=self.biz.url, FYSO_DIST_BIZ_TOKEN_CMD=f"echo {FakeBiz.TOKEN}",
                  FYSO_DIST_BIZ_ORGANIZATION=FakeBiz.ORG)
        for root in (a, b):
            write(root, "project/distribution.yaml", "repo: biz\n")
        write(a, "project/wiki/x.md", "x1\n")
        write(a, "project/wiki/y.md", "y1\n")
        write(a, "state/memory/Bot/MEMORY.md", "- a1\n")
        self.commit(a, ae, "A v1")
        self.assertIn("published v1", self.run_dist(a, ae, "publish").stdout)
        self.assertIn("_commit: v1", (a / ".copier-answers.dist.yml").read_text())
        self.assertEqual(subprocess.run(["git", "status", "--porcelain"], cwd=a, capture_output=True, text=True).stdout, "")

        self.commit(b, be, "B init")
        self.run_dist(b, be, "add", "biz")
        self.assertIn("_commit: v1", (b / ".copier-answers.dist.yml").read_text())
        write(b, "project/wiki/x.md", "x1\nx-from-b\n")
        write(b, "state/memory/Bot/MEMORY.md", "- a1\n- b\n")
        self.commit(b, be, "B edits X")
        write(a, "project/wiki/y.md", "y1\ny-from-a\n")
        write(a, "state/memory/Bot/MEMORY.md", "- a1\n- a2\n")
        self.commit(a, ae, "A edits Y")
        self.assertIn("published v2", self.run_dist(a, ae, "publish").stdout)

        stale = self.run_dist(b, be, "publish", check=False)
        self.assertEqual(stale.returncode, 3)
        self.assertIn("stale_base", stale.stderr)
        self.assertEqual(self.biz.setup["version"], "v2")

        # Dry run first: read-only, reports no conflicts.
        before = self.tree_state(b)
        plan = json.loads(self.run_dist(b, be, "plan", "--json").stdout)
        self.assertEqual(self.tree_state(b), before)
        self.assertEqual(plan["merge"], {"base": "v1", "latest": "v2", "conflicts": []})

        self.assertIn("merged v2", self.run_dist(b, be, "update").stdout)
        self.assertEqual((b / "project/wiki/x.md").read_text(), "x1\nx-from-b\n")
        self.assertEqual((b / "project/wiki/y.md").read_text(), "y1\ny-from-a\n")
        self.assertIn("_commit: v2", (b / ".copier-answers.dist.yml").read_text())
        memory = (b / "state/memory/Bot/MEMORY.md").read_text()
        for line in ("- a1", "- a2", "- b"):
            self.assertIn(line, memory)
        self.assertEqual((b / ".data/dist/memory-bots").read_text(), "Bot\n")   # apply loads it into OMB
        log = subprocess.run(["git", "log", "--format=%s", "-1"], cwd=b, capture_output=True, text=True).stdout.strip()
        self.assertEqual(log, "dist: merge v2")
        # Only the merged memory is left uncommitted (the next snapshot commits it).
        self.assertEqual(subprocess.run(["git", "status", "--porcelain"], cwd=b, capture_output=True, text=True).stdout,
                         " M state/memory/Bot/MEMORY.md\n")
        self.assertIn("published v3", self.run_dist(b, be, "publish").stdout)
        # A gets B's change on top of its own.
        self.assertIn("merged v3", self.run_dist(a, ae, "update").stdout)
        self.assertEqual((a / "project/wiki/x.md").read_text(), "x1\nx-from-b\n")
        self.assertEqual((a / "project/wiki/y.md").read_text(), "y1\ny-from-a\n")

        # Both edit the same lines: exit 4, nothing changes, the conflicts are listed.
        write(a, "project/wiki/y.md", "y1\nA wins\n")
        self.commit(a, ae, "A edits Y again")
        self.assertIn("published v4", self.run_dist(a, ae, "publish").stdout)
        write(b, "project/wiki/y.md", "y1\nB wins\n")
        self.commit(b, be, "B edits Y again")
        self.assertEqual(self.run_dist(b, be, "publish", check=False).returncode, 3)
        before = self.tree_state(b)
        plan = json.loads(self.run_dist(b, be, "plan", "--json").stdout)
        self.assertEqual(self.tree_state(b), before)
        self.assertEqual(plan["merge"], {"base": "v3", "latest": "v4", "conflicts": ["project/wiki/y.md"]})
        result = self.run_dist(b, be, "update", check=False)
        self.assertEqual(result.returncode, 4)
        self.assertIn("merge_conflict", result.stderr)
        self.assertEqual((b / "project/wiki/y.md").read_text(), "y1\nB wins\n")
        self.assertIn("_commit: v3", (b / ".copier-answers.dist.yml").read_text())
        self.assertEqual(subprocess.run(["git", "status", "--porcelain"], cwd=b, capture_output=True, text=True).stdout, "")
        report = json.loads((b / ".data/dist/merge-conflicts.json").read_text())
        self.assertEqual(report, {"base": "v3", "latest": "v4", "files": ["project/wiki/y.md"]})

    def test_publisher_never_installed_must_install_first(self):
        a, ae = self.publisher, self.publisher_env
        b = self.project("publisher2")
        be = dict(self.publisher2_env, FYSO_DIST_BIZ_URL=self.biz.url, FYSO_DIST_BIZ_TOKEN_CMD=f"echo {FakeBiz.TOKEN}",
                  FYSO_DIST_BIZ_ORGANIZATION=FakeBiz.ORG)
        for root, env in ((a, ae), (b, be)):
            write(root, "project/distribution.yaml", "repo: biz\n")
            write(root, "project/wiki/index.md", f"{root.name}\n")
            self.commit(root, env, "init")
        self.run_dist(a, ae, "publish")
        result = self.run_dist(b, be, "publish", check=False)
        self.assertEqual(result.returncode, 5)
        self.assertIn("dist:add biz", result.stderr)

    def test_conflicts_resolved_per_file_with_ours_and_theirs(self):
        a, ae = self.publisher, self.publisher_env
        b = self.project("publisher2")
        be = dict(self.publisher2_env, FYSO_DIST_BIZ_URL=self.biz.url, FYSO_DIST_BIZ_TOKEN_CMD=f"echo {FakeBiz.TOKEN}",
                  FYSO_DIST_BIZ_ORGANIZATION=FakeBiz.ORG)
        y, z = "project/wiki/y.md", "project/wiki/z.md"
        for root in (a, b):
            write(root, "project/distribution.yaml", "repo: biz\n")
        write(a, y, "y\n")
        write(a, z, "z\n")
        self.commit(a, ae, "A v1")
        self.run_dist(a, ae, "publish")
        self.commit(b, be, "B init")
        self.run_dist(b, be, "add", "biz")
        write(a, y, "y A\n")
        write(a, z, "z A\n")
        write(a, "project/wiki/w.md", "new in A\n")
        self.commit(a, ae, "A v2")
        self.run_dist(a, ae, "publish")
        write(b, y, "y B\n")
        write(b, z, "z B\n")
        self.commit(b, be, "B edits")
        self.assertEqual(json.loads(self.run_dist(b, be, "plan", "--json").stdout)["merge"]["conflicts"], [y, z])

        # Naming only one of the two conflicting files is not enough: exit 4 lists the other.
        partial = self.run_dist(b, be, "update", "--ours", y, check=False)
        self.assertEqual(partial.returncode, 4)
        self.assertIn(z, partial.stderr)
        self.assertEqual(json.loads((b / ".data/dist/merge-conflicts.json").read_text())["files"], [z])
        self.assertEqual((b / y).read_text(), "y B\n")
        self.assertEqual((b / "project/wiki/w.md").exists(), False)

        self.assertIn("merged v2", self.run_dist(b, be, "update", "--ours", y, "--theirs", z).stdout)
        self.assertEqual((b / y).read_text(), "y B\n")
        self.assertEqual((b / z).read_text(), "z A\n")
        self.assertEqual((b / "project/wiki/w.md").read_text(), "new in A\n")   # everything else merged normally
        self.assertFalse((b / ".data/dist/merge-conflicts.json").exists())
        self.assertIn("_commit: v2", (b / ".copier-answers.dist.yml").read_text())
        self.assertEqual(subprocess.run(["git", "status", "--porcelain"], cwd=b, capture_output=True, text=True).stdout, "")
        self.assertIn("published v3", self.run_dist(b, be, "publish").stdout)
        self.assertEqual(self.biz.requests[-1][2]["X-Setup-Base"], "v2")


class BizNativeTransportTests(DistBase):
    def test_native_fetch_upload_headers_match_body(self):
        biz = FakeBiz(self.tmp, native_fetch=True)
        self.addCleanup(biz.stop)
        p = self.publisher
        env = dict(self.publisher_env, **biz.env, FYSO_DIST_BIZ_URL=biz.url,
                   FYSO_DIST_BIZ_TOKEN_CMD=f"echo {FakeBiz.TOKEN}", FYSO_DIST_BIZ_ORGANIZATION=FakeBiz.ORG)
        write(p, "project/distribution.yaml", "repo: biz\n")
        write(p, "project/wiki/index.md", "native fetch upload\n")
        self.commit(p, env, "publisher")
        self.assertIn("published v1", self.dist(p, env, "publish").stdout)

        [(_, _, request_headers)] = biz.puts()
        headers = {name.lower(): value for name, value in request_headers.items()}
        body = biz.setup["body"]
        self.assertGreater(len(body), 0)
        self.assertEqual(headers["x-setup-base"], "none")
        self.assertEqual(headers["x-setup-version"], "v1")
        self.assertEqual(int(headers["content-length"]), len(body))
        self.assertEqual(headers["x-setup-sha256"], hashlib.sha256(body).hexdigest())


class DistributionUnitTests(ToolTestCase):
    def test_ci_fails_when_distribution_tools_are_missing(self):
        result = run_tool(sys.executable, "-m", "unittest",
                          "tests.test_distribution.DistributionTests.test_preview_and_publish_path_committed_in_nfd",
                          cwd=ROOT, env=dict(os.environ, CI="true", PATH=""), check=False)
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing distribution tools", result.stderr)
        self.assertNotIn("skipped=", result.stderr)

    def test_targets(self):
        script = ROOT / "template/framework/scripts/dist.cjs"
        code = ("const d=require(process.argv[1]);console.log(JSON.stringify(['project/bots/team.yaml','project/distribution.yaml',"
                "'project/auth/tinyauth.yaml','state/memory/A/MEMORY.md','state/memory/A/memory/log/x.md','state/memory/A/memory/topic.md',"
                "'secrets.enc.yaml','.copier-answers.yml','.copier-answers.ext-silverbullet.yml','extensions/silverbullet/x','framework/x']"
                ".map(d.target)));console.log(d.cloneUrl('gh:org/repo'));console.log(d.nextVersion('',['v1','v9','x']))")
        result = subprocess.run(["node", "-e", code, str(script)], capture_output=True, text=True,
                                env=dict(os.environ, PATH=os.environ["PATH"]))
        self.assertEqual(result.returncode, 0, result.stderr)
        lines = result.stdout.splitlines()
        self.assertEqual(json.loads(lines[0]), [
            "project/bots/team.yaml", None, None, "state/dist/memory/A/MEMORY.md", None,
            "state/dist/memory/A/memory/topic.md", None, None, ".copier-answers.ext-silverbullet.yml",
            "extensions/silverbullet/x", None])
        self.assertEqual(lines[1], "https://github.com/org/repo.git")
        self.assertEqual(lines[2], "v10")


if __name__ == "__main__":
    unittest.main()
