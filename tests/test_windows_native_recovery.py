"""Exercise the native desktop installer with isolated PowerShell stage fixtures."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
import uuid


ROOT = Path(__file__).resolve().parents[1]
POWERSHELL = shutil.which("pwsh") or (shutil.which("powershell.exe") if os.name == "nt" else None)
INSTALLER = "Install-FysoNativeDesktop.ps1"
GENERATE = "New-FysoNativeProject.ps1"
SETUP = "Install-FysoNativeRuntime.ps1"
PASSWORD = "first-fixture-password"
RESUME_PASSWORD = "fresh-fixture-password"


def available_block():
    for first in range(40300, 42000, 20):
        listeners = []
        try:
            for port in range(first, first + 20):
                listener = socket.socket()
                listeners.append(listener)
                listener.bind(("0.0.0.0", port))
            return first
        except OSError:
            continue
        finally:
            for listener in listeners:
                listener.close()
    raise RuntimeError("No isolated port block is free")


@unittest.skipUnless(POWERSHELL, "PowerShell is required")
class NativeInstallerRecovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.resources = self.root / "resources"
        self.resources.mkdir()
        self.parent = self.root / "projects with spaces"
        self.parent.mkdir()
        self.home = self.root / "home"
        self.calls = self.root / "calls"
        self.project = self.parent / "fixture"
        self.env = {
            **os.environ,
            "FYSO_HOME": str(self.home),
            "FYSO_RUNTIME_BUNDLE": "",
            "FYSO_RUNTIME_HELPER": "",
            "FYSO_FRAMEWORK_DIST": "source",
            "FIXTURE_CALLS": str(self.calls),
        }
        self.install_id = str(uuid.uuid4())
        self.request = {
            "folder": str(self.parent),
            "port": available_block() if os.name == "nt" else 40300,
            "name": "Fixture",
            "admin": "admin",
            "engine": "claude",
            "source": "gh:example/fyso",
            "ref": "fixture-ref",
            "install_id": self.install_id,
            "password": PASSWORD,
        }
        script = (ROOT / "installer/windows" / INSTALLER).read_text()
        if os.name != "nt":
            # The scripted ledger, locking and path validation remain the real installer code.
            # The host gate, Windows ACL setup and socket probe are replaced off Windows.
            script = script.replace(
                "if ([Environment]::OSVersion.Version.Build -lt 22000)", "if ($false)"
            )
            script, count = re.subn(
                r"(?ms)^function Get-PrivateStateDirectory \{.*?^\}",
                """function Get-PrivateStateDirectory {
    $directory = Join-Path $env:FYSO_HOME 'native-installs'
    Assert-PlainPath $directory
    $null = New-Item -ItemType Directory -Path $directory -Force
    return $directory
}""",
                script,
            )
            self.assertEqual(count, 1)
            script, count = re.subn(
                r"(?ms)^function Test-PortBlock\(.*?^\}",
                """function Test-PortBlock([int]$port, $excluded) {
    return $port -notin $excluded
}""",
                script,
            )
            self.assertEqual(count, 1)
        self.write(INSTALLER, script)
        self.write(GENERATE, """
param($ProjectSlug, $ProjectName, $AdminUser, $PortBase, $Destination, $Engine, $TemplateSource, $TemplateRef)
Add-Content -LiteralPath $env:FIXTURE_CALLS -Value 'generate'
$null = New-Item -ItemType Directory -Path $Destination, (Join-Path $Destination '.git'),
    (Join-Path $Destination 'framework/scripts') -Force
Set-Content -LiteralPath (Join-Path $Destination '.copier-answers.yml') -Value "project_slug: $ProjectSlug", "engine: $Engine"
Set-Content -LiteralPath (Join-Path $Destination 'mise.toml') -Value '# fixture'
Set-Content -LiteralPath (Join-Path $Destination '.git/config') -Value '# fixture'
Set-Content -LiteralPath (Join-Path $Destination 'framework/scripts/install-windows-release-pins.cjs') -Value '// fixture'
if ($env:FIXTURE_FAILURE -eq 'generate') { throw 'Generation failed after writing project files.' }
""")
        self.write(SETUP, f"""
param($ProjectDirectory, $InitialPassword)
Add-Content -LiteralPath $env:FIXTURE_CALLS -Value 'setup'
if ($env:FIXTURE_FAILURE -eq 'wait') {{
    while (!(Test-Path -LiteralPath $env:FIXTURE_RELEASE)) {{ Start-Sleep -Milliseconds 25 }}
}}
if ($env:FIXTURE_FAILURE -eq 'credentials') {{
    Set-Content -LiteralPath (Join-Path $ProjectDirectory '.sops.yaml') -Value '# incomplete initialization'
}}
if ($env:FIXTURE_FAILURE -in ('setup', 'credentials', 'wait')) {{ throw 'Fixture runtime setup failed.' }}
if ($env:FIXTURE_RETRY -and $InitialPassword -cne '{RESUME_PASSWORD}') {{
    throw 'Setup must receive the freshly supplied password.'
}}
""")
        self.write("Invoke-FysoNativeMise.ps1", """
Add-Content -LiteralPath $env:FIXTURE_CALLS -Value $args[1]
if ($env:FIXTURE_FAILURE -eq $args[1]) { exit 7 }
exit 0
""")
        self.write("Install-FysoNativeTools.ps1", "# fixture")
        self.write("Set-FysoNativeMiseAgeKey.ps1", "# fixture")

    def write(self, name, contents):
        (self.resources / name).write_text(contents, encoding="utf-8")

    def command(self):
        return [
            POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
            str(self.resources / INSTALLER), "-CancelFile", str(self.root / "cancel"),
        ]

    def run_installer(self, request=None, **env):
        return subprocess.run(
            self.command(), input=json.dumps(self.request if request is None else request) + "\n",
            env={**self.env, **env}, text=True, capture_output=True, timeout=30,
        )

    def resume(self, next_step="setup", **overrides):
        return {
            **self.request,
            "password": RESUME_PASSWORD,
            "resume": {"id": self.install_id, "mode": "windows", "next": next_step, "slug": "fixture"},
            **overrides,
        }

    def events(self, result, kind):
        events = (json.loads(line) for line in result.stdout.splitlines() if line.startswith("{"))
        return [event for event in events if event.get("fyso") == kind]

    def checkpoints(self, result):
        checkpoints = self.events(result, "checkpoint")
        for checkpoint in checkpoints:
            self.assertEqual(checkpoint["id"], self.install_id)
            self.assertEqual(checkpoint["mode"], "windows")
        return [checkpoint["next"] for checkpoint in checkpoints]

    def assert_refused(self, result, message):
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn(message, result.stderr)
        self.assertEqual(self.events(result, "target"), [])
        self.assertEqual(self.checkpoints(result), [])

    def test_resumes_setup_in_the_same_folder_with_a_fresh_password(self):
        failed = self.run_installer(FIXTURE_FAILURE="setup")
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertEqual(self.checkpoints(failed), ["setup"])
        sentinel = self.project / "keep.txt"
        sentinel.write_text("keep this generated project")
        done = self.run_installer(self.resume(), FIXTURE_RETRY="1")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.checkpoints(done), ["setup", "start"])
        self.assertEqual([e["phase"] for e in self.events(done, "phase")], ["workflow", "registered", "doctor"])
        self.assertEqual(self.events(done, "target")[0], self.events(failed, "target")[0])
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "setup", "setup", "up", "doctor"])
        self.assertEqual(sentinel.read_text(), "keep this generated project")
        ledger = (self.home / "native-installs" / f"{self.install_id}.json").read_text()
        for value in (PASSWORD, RESUME_PASSWORD):
            self.assertNotIn(value, ledger + failed.stdout + failed.stderr + done.stdout + done.stderr)
        self.assert_refused(self.run_installer(self.resume()), "does not match")

    def test_no_generation_proof_or_partly_initialized_credentials_are_ineligible(self):
        generation = self.run_installer(FIXTURE_FAILURE="generate")
        self.assertEqual(self.checkpoints(generation), [])
        self.assert_refused(self.run_installer(self.resume()), "does not match")
        self.assert_refused(self.run_installer(), "already been used")
        self.assertEqual(self.calls.read_text().splitlines(), ["generate"])

        self.install_id = str(uuid.uuid4())
        self.request.update(install_id=self.install_id, name="Unsafe")
        failure = self.run_installer(FIXTURE_FAILURE="credentials")
        self.assertEqual(self.checkpoints(failure), ["setup"])
        request = self.resume()
        request["resume"]["slug"] = "unsafe"
        self.assert_refused(self.run_installer(request), "does not match")
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "generate", "setup"])

    def test_rejects_mismatched_identity_resources_or_reserved_ports(self):
        self.assertEqual(self.checkpoints(self.run_installer(FIXTURE_FAILURE="setup")), ["setup"])
        for change in (
            {"engine": "codex"},
            {"port": self.request["port"] + 20},
            {"folder": str(self.project)},
            {"ref": "changed-ref"},
        ):
            with self.subTest(change=change):
                self.assert_refused(self.run_installer(self.resume(**change)), "does not match")
        for key, value in (("mode", "bundle"), ("id", str(uuid.uuid4())), ("next", "start")):
            request = self.resume()
            request["resume"][key] = value
            self.assert_refused(self.run_installer(request), "resume request" if key != "next" else "does not match")
        self.assert_refused(self.run_installer(self.resume(excluded_ports=[self.request["port"]])), "unavailable")
        project_config = self.project / "mise.toml"
        original = project_config.read_bytes()
        project_config.write_text("# changed fixture")
        self.assert_refused(self.run_installer(self.resume()), "changed since")
        project_config.write_bytes(original)
        self.write("Install-FysoNativeTools.ps1", "# changed helper")
        self.assert_refused(self.run_installer(self.resume()), "changed since")
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "setup"])

    def test_native_bundle_is_bound_to_the_checkpoint(self):
        bundle = self.root / "bundle"
        bundle.mkdir()
        manifest = bundle / "runtime.json"
        manifest.write_text('{"frameworkRevision": "original"}')
        self.write("runtime.py", "# fixture")
        self.env.update(FYSO_RUNTIME_BUNDLE=str(bundle), FYSO_RUNTIME_HELPER=str(self.resources / "runtime.py"))
        self.assertEqual(self.checkpoints(self.run_installer(FIXTURE_FAILURE="setup")), ["setup"])
        self.assert_refused(self.run_installer(self.resume(), FYSO_RUNTIME_BUNDLE=""), "changed since")
        manifest.write_text('{"frameworkRevision": "changed"}')
        self.assert_refused(self.run_installer(self.resume()), "changed since")
        manifest.write_text('{"frameworkRevision": "original"}')
        self.write("runtime.py", "# changed helper")
        self.assert_refused(self.run_installer(self.resume()), "changed since")
        self.write("runtime.py", "# fixture")
        result = self.run_installer(self.resume(), FIXTURE_RETRY="1")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.checkpoints(result), ["setup", "start"])

    def test_rejects_project_symlink(self):
        self.assertEqual(self.checkpoints(self.run_installer(FIXTURE_FAILURE="setup")), ["setup"])
        moved = self.parent / "moved"
        self.project.rename(moved)
        try:
            self.project.symlink_to(moved, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"Symlink creation unavailable: {error}")
        self.assert_refused(self.run_installer(self.resume()), "reparse point")
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "setup"])

    def test_concurrent_resume_is_refused_while_setup_holds_lock(self):
        self.assertEqual(self.checkpoints(self.run_installer(FIXTURE_FAILURE="setup")), ["setup"])
        release = self.root / "release"
        log = self.root / "process-output"
        with log.open("w+") as output:
            child = subprocess.Popen(
                self.command(), env={**self.env, "FIXTURE_FAILURE": "wait", "FIXTURE_RELEASE": str(release)},
                stdin=subprocess.PIPE, stdout=output, stderr=output, text=True,
            )
            try:
                child.stdin.write(json.dumps(self.resume()) + "\n")
                child.stdin.close()
                deadline = time.monotonic() + 15
                while self.calls.read_text().splitlines().count("setup") < 2:
                    self.assertIsNone(child.poll(), log.read_text())
                    self.assertLess(time.monotonic(), deadline, log.read_text())
                    time.sleep(0.05)
                self.assert_refused(self.run_installer(self.resume()), "already in progress")
            finally:
                release.touch()
                child.wait(timeout=15)
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "setup", "setup"])

    def test_resume_start_skips_completed_setup_and_legacy_requests_keep_working(self):
        failed = self.run_installer(FIXTURE_FAILURE="up")
        self.assertEqual(failed.returncode, 1, failed.stderr)
        self.assertEqual(self.checkpoints(failed), ["setup", "start"])
        self.assertIn("engine: claude", (self.project / ".copier-answers.yml").read_text(encoding="utf-8-sig"))
        done = self.run_installer(self.resume("start"))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.calls.read_text().splitlines(), ["generate", "setup", "up", "up", "doctor"])

        legacy = dict(self.request, name="Legacy")
        del legacy["install_id"]
        done = self.run_installer(legacy)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.checkpoints(done), [])


if __name__ == "__main__":
    unittest.main()
