"""Exercise the interactive web password prompts with a real controlling terminal."""
import errno
import os
from pathlib import Path
import pty
import select
import shutil
import signal
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
PASSWORD = rb"[a-hj-km-np-z2-9]{4}(?:-[a-hj-km-np-z2-9]{4}){3}"


class PasswordPrompt(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="fyso-password-prompt-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        scripts = self.root / "framework/scripts"
        scripts.mkdir(parents=True)
        for name in ("lib.sh", "web-auth-users.sh"):
            shutil.copy2(ROOT / "template/framework/scripts" / name, scripts)
        (scripts / "web-auth-users.cjs").write_text(
            "process.stdin.resume(); process.stdin.on('end',()=>{process.exitCode=Number(process.env.FAIL||0)});\n")
        caddy = self.root / "caddy"
        caddy.write_text("#!/bin/sh\ncat >/dev/null\nprintf 'fake-hash'\n")
        caddy.chmod(0o755)

    def invoke(self, action, *, fail=False, initial_file=False):
        log = self.root / "redirected.log"
        initial = self.root / "empty"
        initial.touch()
        child, terminal = pty.fork()
        if child == 0:
            os.chdir(self.root)
            fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            os.dup2(fd, 1)
            os.dup2(fd, 2)
            os.close(fd)
            env = {"PATH": f"{self.root}{os.pathsep}{os.environ['PATH']}", "HOME": str(self.root),
                   "FYSO_PROJECT": "prompt-fixture", "FYSO_HTTP_PORT": "0", "FAIL": str(int(fail))}
            if initial_file:
                env["FYSO_INITIAL_PASSWORD_FILE"] = str(initial)
            os.execvpe("bash", ["bash", "framework/scripts/web-auth-users.sh", action], env)

        output = b""
        complete = False
        try:
            os.write(terminal, b"\n")
            limit = time.monotonic() + 15
            while time.monotonic() < limit:
                if not select.select([terminal], [], [], 0.5)[0]:
                    continue
                try:
                    chunk = os.read(terminal, 4096)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    chunk = b""
                if not chunk:
                    complete = True
                    break
                output += chunk
        finally:
            os.close(terminal)
            if not complete:
                os.kill(child, signal.SIGKILL)
            _, status = os.waitpid(child, 0)
        self.assertTrue(complete, "password prompt did not exit")
        return os.waitstatus_to_exitcode(status), output, log.read_bytes()

    def test_blank_init_and_add_show_generated_credential_only_on_the_terminal(self):
        for action in ("init", "add"):
            with self.subTest(action=action):
                status, output, log = self.invoke(action)
                self.assertEqual(status, 0, log)
                self.assertRegex(output, rb"Password  " + PASSWORD)
                self.assertNotRegex(log, PASSWORD)
                self.assertNotIn(b"Repeat password", log)

    def test_failed_persistence_and_empty_installer_input_never_display_a_password(self):
        for options in ({"fail": True}, {"initial_file": True}):
            with self.subTest(options=options):
                status, output, log = self.invoke("init", **options)
                self.assertNotEqual(status, 0)
                self.assertNotRegex(output + log, PASSWORD)
