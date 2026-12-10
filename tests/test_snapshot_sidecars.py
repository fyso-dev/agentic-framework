"""A native OMB team export must retain its required relative skill sidecars."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SnapshotSidecarTests(unittest.TestCase):
    def test_complete_bundle_is_portable_and_stale_sidecars_are_removed(self):
        with tempfile.TemporaryDirectory(prefix="fyso-snapshot-") as directory:
            root = Path(directory)
            shutil.copytree(ROOT / "template/framework/scripts", root / "framework/scripts")
            tools = root / "bin"
            tools.mkdir()
            omb = tools / "openmausbot"
            omb.write_text("""#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
if sys.argv[1]=='bots':
    print(json.dumps({'bots':[{'id':'fixture-bot','name':'A'}]}));sys.exit(0)
out=Path(sys.argv[sys.argv.index('--out')+1]);out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps({'version':1,'bots':[{'name':'A','cwd':os.environ['FYSO_ROOT'],'skills':[{'file':'skills/a/test/SKILL.md'},{'file':'skills/a/ambient/SKILL.md'}]}]}))
skill=out.parent/'skills/a/test/SKILL.md';skill.parent.mkdir(parents=True)
skill.write_text('Root: '+os.environ['FYSO_ROOT']+'\\nHome: '+os.environ['HOME']+'\\n')
""")
            omb.chmod(0o755)
            preload = root / "fake-native-api.cjs"
            preload.write_text("global.fetch=async()=>({ok:true,json:async()=>({bots:[{id:'fixture-bot',name:'A'}],skills:[{name:'test',origin:'imported'},{name:'ambient',origin:'native'}]})});")
            env = dict(os.environ, NODE_OPTIONS="--require " + str(preload), FYSO_ROOT=str(root), FYSO_DATA=str(root / ".data"),
                       FYSO_OMB_PORT="19244", PATH=str(tools) + os.pathsep + os.environ["PATH"])
            command = [str(root / "framework/scripts/snapshot.sh"), "bots"]
            subprocess.run(command, env=env, check=True, capture_output=True)
            skill = root / "state/bots/skills/a/test/SKILL.md"
            self.assertTrue(skill.exists())
            self.assertNotIn("ambient", (root / "state/bots/team.yaml").read_text())
            self.assertIn("${FYSO_ROOT}", skill.read_text())
            self.assertIn("${HOME}", skill.read_text())
            self.assertNotIn(str(root), skill.read_text())
            stale = skill.parent / "stale.md"
            stale.write_text("obsolete")
            subprocess.run(command, env=env, check=True, capture_output=True)
            self.assertFalse(stale.exists())

    def test_snapshot_path_check_covers_only_the_snapshot_paths(self):
        # A project generated from a local template clone records that clone in
        # .copier-answers.yml; it must not make every snapshot fail.
        with tempfile.TemporaryDirectory(prefix="fyso-check-paths-") as directory:
            root = Path(directory)
            git = lambda *a: subprocess.run(["git", *a], cwd=root, check=True, capture_output=True)
            git("init", "-q")
            host = "/" + "Users/someone"  # split so this file passes check-paths itself
            (root / ".copier-answers.yml").write_text(f"_src_path: {host}/template\n")
            (root / "state").mkdir()
            (root / "state/ok.md").write_text("portable\n")
            git("add", "-A")
            check = str(ROOT / "template/framework/scripts/check-paths.sh")
            self.assertEqual(subprocess.run([check, "state", "project/wiki"], cwd=root, capture_output=True).returncode, 0)
            self.assertEqual(subprocess.run([check], cwd=root, capture_output=True).returncode, 1)
            (root / "state/bad.md").write_text(f"{host}/notes\n")
            git("add", "-A")
            self.assertEqual(subprocess.run([check, "state"], cwd=root, capture_output=True).returncode, 1)

    def test_memory_logs_with_foreign_host_paths_snapshot_and_commit(self):
        # A memory log may name paths of another account or temp dirs that match neither
        # FYSO_ROOT nor HOME; portable-state must sanitize them so check-paths lets the commit through.
        with tempfile.TemporaryDirectory(prefix="fyso-snapshot-memory-") as directory:
            root = Path(directory)
            git = lambda *a: subprocess.run(["git", *a], cwd=root, check=True, capture_output=True, text=True)
            git("init", "-q")
            git("config", "user.email", "snapshot@example.invalid")
            git("config", "user.name", "snapshot")
            shutil.copytree(ROOT / "template/framework/scripts", root / "framework/scripts")
            for tracked in ("README.md", "project/workflows/.keep", "project/wiki/.keep"):
                (root / tracked).parent.mkdir(parents=True, exist_ok=True)
                (root / tracked).write_text("fixture\n")
            git("add", "-A")
            git("commit", "-qm", "init")
            tools = root / "bin"
            tools.mkdir()
            (tools / "openmausbot").write_text("#!/bin/sh\necho '{\"bots\":[{\"id\":\"bot-1\",\"name\":\"A\"}]}'\n")
            (tools / "gitleaks").write_text("#!/bin/sh\nexit 0\n")
            (tools / "yaml").write_text("#!/bin/sh\nexit 0\n")
            for name in ("openmausbot", "gitleaks", "yaml"):
                (tools / name).chmod(0o755)
            library = tools / "node_modules/yaml"
            library.mkdir(parents=True)
            (library / "index.js").write_text("module.exports={parse:()=>({})};\n")
            # Split so this file passes check-paths itself.
            foreign = ["/" + "Users/otro/x", "/" + "home/otro/x", "/" + "private/tmp/x", "/" + "var/folders/ab/cd/T/x",
                       "/" + "home/build" + "/" + "home/app/data"]
            log = root / ".data/omb/workspaces/bot-1/memory/log/2026-12-09.md"
            log.parent.mkdir(parents=True)
            log.write_text("\n".join(foreign) + "\n")
            # Dotfiles and dot-dirs are copied by the snapshot and tracked by git, so they are sanitized too.
            hidden = ["log/.hidden.md", "log/.archive/older.md"]
            for name in hidden:
                (log.parent.parent / name).parent.mkdir(parents=True, exist_ok=True)
                (log.parent.parent / name).write_text("\n".join(foreign) + "\n")
            env = dict(os.environ, FYSO_ROOT=str(root), FYSO_DATA=str(root / ".data"), FYSO_OMB_PORT="19244",
                       HOME=str(root / ".data/confine/home"), PATH=str(tools) + os.pathsep + os.environ["PATH"])
            script = str(root / "framework/scripts/snapshot.cjs")
            subprocess.run(["node", script, "memory"], cwd=root, env=env, check=True, capture_output=True)
            copy = (root / "state/memory/A/memory/log/2026-12-09.md").read_text()
            for copied in [copy] + [(root / "state/memory/A/memory" / name).read_text() for name in hidden]:
                for path in foreign:
                    self.assertNotIn(path, copied)
            self.assertIn(foreign[0], log.read_text())  # live OMB data stays untouched
            commit = subprocess.run(["node", script, "commit"], cwd=root, env=env, capture_output=True, text=True)
            self.assertEqual(commit.returncode, 0, commit.stderr)
            committed = git("show", "--name-only", "--format=", "HEAD").stdout
            for name in ["log/2026-12-09.md"] + hidden:
                self.assertIn("state/memory/A/memory/" + name, committed)
            check = subprocess.run(["node", str(root / "framework/scripts/check-paths.cjs"), "state"], cwd=root, capture_output=True)
            self.assertEqual(check.returncode, 0)

    def test_render_preserves_instruction_placeholders_and_resolves_only_file_paths(self):
        with tempfile.TemporaryDirectory(prefix="fyso-team-render-") as directory:
            root = Path(directory)
            team = root / "bots/team.yaml"
            team.parent.mkdir()
            team.write_text('version: 1\nbots:\n  - name: A\n    cwd: ${FYSO_ROOT}\n    soul: "Use ${FYSO_ROOT} as a variable"\n    skills:\n      - file: skills/example/SKILL.md\n  - name: B\n    soul: { file: ${FYSO_ROOT}/project/soul.md }\n')
            result = subprocess.run(["node", str(ROOT / "template/framework/scripts/render-team.cjs"), str(team)],
                                    env=dict(os.environ, FYSO_ROOT=str(root)), check=True, capture_output=True, text=True)
            import json
            data = json.loads(result.stdout)
            self.assertEqual(data["bots"][0]["soul"], "Use ${FYSO_ROOT} as a variable")
            self.assertEqual(data["bots"][0]["cwd"], str(root))
            self.assertEqual(data["bots"][0]["skills"][0]["file"], str(team.parent / "skills/example/SKILL.md"))
            self.assertEqual(data["bots"][1]["soul"]["file"], str(root / "project/soul.md"))
