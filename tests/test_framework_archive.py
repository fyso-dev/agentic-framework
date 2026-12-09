"""Contract tests for the archive bootstrap and the generated Copier layout."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
BOOTSTRAP = ROOT / "template/bootstrap/framework.py"


class FrameworkArchive(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.project = self.root / "project"
        self.project.mkdir()
        self.pin = self.project / "framework-pin.json"
        self.framework = self.project / "framework"

    def run_bootstrap(self, *args, ok=True):
        process = subprocess.run([sys.executable, BOOTSTRAP, *args], cwd=self.project,
                                 text=True, capture_output=True, env={
                                     **os.environ, "FYSO_FRAMEWORK_ENGINE": "codex",
                                 })
        self.assertEqual(process.returncode == 0, ok, process.stdout + process.stderr)
        return process

    def archive(self, version, invalid_entry=None):
        archive = self.root / f"{version}.tar.gz"
        with tarfile.open(archive, "w:gz") as stream:
            contents = {
                "framework/scripts/doctor.sh": version,
                "framework/panel/dist/index.html": version,
                "framework/bots/souls/builder.md": "base",
                "framework/workflows/dev-task.yaml": "base",
                "framework/.engines/codex/bots/souls/builder.md": version,
                "framework/.engines/codex/workflows/dev-task.yaml": version,
            }
            if invalid_entry:
                contents[invalid_entry] = "invalid"
            for relative, text in contents.items():
                data = text.encode()
                info = tarfile.TarInfo(relative)
                info.size = len(data)
                stream.addfile(info, io.BytesIO(data))
        return archive, hashlib.sha256(archive.read_bytes()).hexdigest()

    def install(self, version):
        archive, digest = self.archive(version)
        self.pin.write_text(json.dumps({"version": version, "sha256": digest}))
        self.run_bootstrap("install", "--archive", archive)
        return archive, digest

    def test_rejected_first_install_leaves_only_the_original_pin(self):
        archive, _ = self.archive("first")
        original = json.dumps({"version": "first", "sha256": "0" * 64})
        self.pin.write_text(original)
        result = self.run_bootstrap("install", "--archive", archive, ok=False)
        self.assertIn("checksum mismatch", result.stderr)
        self.assertEqual(self.pin.read_text(), original)
        self.assertEqual(list(self.project.iterdir()), [self.pin])

    def test_checksum_failure_and_invalid_tree_leave_pin_and_runtime_intact(self):
        self.install("first")
        original = self.pin.read_bytes()
        archive, digest = self.archive("second", "framework/../escape")
        for sha, error in [("0" * 64, "checksum mismatch"), (digest, "Invalid framework archive entry")]:
            failed = self.run_bootstrap("update", "second", "--sha256", sha, "--archive", archive, ok=False)
            self.assertIn(error, failed.stderr)
            self.assertEqual(self.pin.read_bytes(), original)
            self.assertEqual((self.framework / "panel/dist/index.html").read_text(), "first")
            self.assertFalse((self.project / ".data/framework-previous").exists())
            self.assertFalse((self.project / ".data/framework-lock").exists())

    def test_idempotence_update_and_offline_rollback(self):
        archive, first = self.install("first")
        archive.unlink()
        marker = self.framework / ".fyso-archive.json"
        timestamp = marker.stat().st_mtime_ns
        self.run_bootstrap("install", "--archive", archive)
        self.assertEqual(marker.stat().st_mtime_ns, timestamp)
        archive, digest = self.archive("second")
        self.run_bootstrap("update", "second", "--sha256", digest, "--archive", archive)
        self.assertEqual((self.framework / "panel/dist/index.html").read_text(), "second")
        archive.unlink()
        self.run_bootstrap("rollback")
        self.assertEqual(json.loads(self.pin.read_text())["sha256"], first)
        self.assertEqual((self.framework / "panel/dist/index.html").read_text(), "first")
        self.run_bootstrap("rollback")
        self.assertEqual((self.framework / "panel/dist/index.html").read_text(), "second")

    def test_migration_round_trip_preserves_project_and_state(self):
        from copier import run_copy

        source = self.root / "source"
        source.mkdir()
        (source / "copier.yml").write_text("_exclude: [copier.yml]\nframework_dist:\n  default: source\n")
        (source / ".copier-answers.yml.jinja").write_text("{{ _copier_answers | to_nice_yaml }}")
        (source / "framework").mkdir()
        (source / "framework/source.txt").write_text("source")
        subprocess.run(["git", "init", "-q", source], check=True)
        self.commit(source)
        revision = subprocess.check_output(["git", "-C", source, "rev-parse", "HEAD"], text=True).strip()
        run_copy(str(source), self.project, vcs_ref=revision, defaults=True, quiet=True)
        (self.project / "mise.toml").write_text('FYSO_FRAMEWORK_DIST = "source"\n')
        (self.project / ".gitignore").write_text(".data/\n")
        for folder in ("project", "state"):
            directory = self.project / folder
            directory.mkdir()
            (directory / "keep").write_text(folder)
        subprocess.run(["git", "init", "-q", self.project], check=True)
        self.commit(self.project)
        archive, digest = self.archive("first")
        self.run_bootstrap("migrate", "archive", "first", "--sha256", digest, "--archive", archive)
        self.assertFalse((self.framework / "source.txt").exists())
        self.commit(self.project)
        self.run_bootstrap("migrate", "source")
        self.assertFalse(self.pin.exists())
        self.assertEqual((self.framework / "source.txt").read_text(), "source")
        for folder in ("project", "state"):
            self.assertEqual((self.project / folder / "keep").read_text(), folder)

    @staticmethod
    def commit(path):
        subprocess.run(["git", "-C", path, "add", "."], check=True)
        subprocess.run(["git", "-C", path, "-c", "user.name=Fixture", "-c",
                        "user.email=fixture@example.invalid", "commit", "-qm", "Fixture"], check=True)


if __name__ == "__main__":
    unittest.main()
