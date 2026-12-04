#!/usr/bin/env python3
"""Build the portable Fyso framework archive from an immutable Git revision."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

from copier import run_copy

ROOT = Path(__file__).resolve().parents[1]
VARIANTS = ("bots/souls/builder.md", "workflows/dev-task.yaml")


def build(revision, output):
    revision = subprocess.check_output(
        ["git", "-C", ROOT, "rev-parse", "--verify", f"{revision}^{{commit}}"], text=True
    ).strip()
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    name = f"fyso-framework-{revision}.tar.gz"
    with TemporaryDirectory(dir=output) as temp:
        stage = Path(temp)
        source = stage / "source"
        source.mkdir()
        snapshot = stage / "source.tar"
        subprocess.run(["git", "-C", ROOT, "archive", "-o", snapshot, revision, "copier.yml", "template"], check=True)
        with tarfile.open(snapshot) as archive:
            archive.extractall(source, filter="data" if os.name != "nt" else lambda m, _: m if not m.issym() else None)
        for engine in ("codex", "claude", "pi"):
            project = stage / engine
            run_copy(str(source), project, defaults=True, quiet=True, data={"engine": engine})
        framework = stage / "codex" / "framework"
        variants = framework / ".engines"
        for engine in ("codex", "claude", "pi"):
            for relative in VARIANTS:
                target = variants / engine / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(stage / engine / "framework" / relative, target)
        panel = framework / "panel"
        for entry in panel.iterdir():
            if entry.name in {".npmrc", "index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts"}:
                entry.unlink()
        fonts = stage / "fonts"
        shutil.move(panel / "src/assets/fonts", fonts)
        shutil.rmtree(panel / "src")
        (panel / "src/assets").mkdir(parents=True)
        shutil.move(fonts, panel / "src/assets/fonts")
        artifact = stage / name
        with tarfile.open(artifact, "w:gz") as archive:
            archive.add(framework, arcname="framework")
        with artifact.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        os.link(artifact, output / name)
    (output / "SHA256SUMS").write_text(f"{digest}  {name}\n", encoding="ascii")
    print(f"{digest}  {name}")
    return {"path": name, "version": revision, "sha256": digest}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("revision")
    parser.add_argument("output")
    options = parser.parse_args()
    build(options.revision, options.output)
