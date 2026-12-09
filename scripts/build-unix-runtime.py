#!/usr/bin/env python3
"""Assemble the pinned Fyso runtime on Linux or macOS without building the tools."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def build(target, arch, output):
    host = {"Darwin": "macos", "Linux": "linux"}[platform.system()]
    host_arch = {"x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine()]
    if (host, host_arch) != (target, arch):
        raise ValueError(f"Expected a {target}/{arch} runner")
    pins = (ROOT / "template/mise.toml.jinja").read_text()
    block = re.search(r"(?ms)^\[tools\]\n(.*?)(?=^\[|\Z)", pins)[1]
    specs = [f"{name}@{version}" for name, version in re.findall(r'^"([^"]+)"\s*=\s*"([^"]+)"', block, re.M)]
    version = re.search(r'^FYSO_TINYAUTH_VERSION = "([0-9.]+)"', pins, re.M)[1]
    mise = Path(shutil.which("mise") or "mise")
    output.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="fyso-runtime-") as temporary:
        stage = Path(temporary)
        payload = stage / "bundle"
        payload.mkdir()
        env = {
            **os.environ, "MISE_DATA_DIR": str(stage / "mise"), "MISE_CACHE_DIR": str(stage / "cache"),
            "MISE_CONFIG_DIR": str(stage / "config"), "MISE_YES": "1", "MISE_NPM_PACKAGE_MANAGER": "npm",
            "npm_config_audit": "false", "npm_config_fund": "false",
            "UV_PYTHON_INSTALL_DIR": str(stage / "managed-python"), "UV_CACHE_DIR": str(stage / "uv-cache"),
        }

        def run(*args, capture=False, cwd=stage, extra_env=None):
            return subprocess.run(
                args, cwd=cwd, env={**env, **(extra_env or {})}, check=True, text=True,
                stdout=subprocess.PIPE if capture else None,
            ).stdout

        config = stage / "mise.toml"
        config.write_text("[tools]\n" + block)
        run(mise, "trust", config)
        for attempt in range(3):
            try:
                run(mise, "install")
                break
            except subprocess.CalledProcessError:
                if attempt == 2:
                    raise
                shutil.rmtree(Path(env["MISE_DATA_DIR"]) / "downloads", ignore_errors=True)

        boot_mise = payload / "bootstrap/mise"
        boot_mise.parent.mkdir()
        shutil.copy2(mise.resolve(), boot_mise)
        index = {}
        for spec in specs:
            installed = Path(run(mise, "where", spec, capture=True).strip())
            name = re.sub(r"[^a-zA-Z0-9.-]", "_", spec)
            directory = payload / "tools" / name
            shutil.copytree(installed, directory, symlinks=True, ignore=shutil.ignore_patterns(".mise-bins"))
            index[spec] = directory.relative_to(payload).as_posix()

        uv = run(mise, "which", "uv", capture=True).strip()
        node = run(mise, "which", "node", capture=True).strip()
        python_version, copier_version = "3.12.7", "9.19.1"
        run(uv, "python", "install", python_version)
        python = Path(run(uv, "python", "find", "--python-preference", "only-managed", python_version, capture=True).strip())
        python_home = Path(env["UV_PYTHON_INSTALL_DIR"]).resolve()
        # Resolve Python first because the managed install contains relative interpreter aliases.
        interpreter = python.resolve()
        install_root = python_home / interpreter.relative_to(python_home).parts[0]
        shutil.copytree(install_root, payload / "python", symlinks=True)
        relative = interpreter.relative_to(install_root)
        bundled_python = payload / "python" / relative
        packages = payload / "copier"
        run(uv, "pip", "install", "--python", bundled_python, "--target", packages, "--only-binary", ":all:", f"copier=={copier_version}")
        run(bundled_python, "-m", "copier", "--version", extra_env={"PYTHONPATH": str(packages)})

        auth = payload / "tinyauth"
        auth.mkdir()
        asset = f"tinyauth-v{version}-{'darwin' if target == 'macos' else 'linux'}-{'amd64' if arch == 'x64' else 'arm64'}"
        run(node, ROOT / "template/framework/scripts/download-tinyauth.cjs", version, auth, asset, "LICENSE")
        executable = auth / asset
        executable.chmod(0o755)
        run(executable, "version")

        source = payload / "template-source"
        source.mkdir()
        revision = run("git", "rev-parse", "HEAD", cwd=ROOT, capture=True).strip()
        archive = stage / "source.tar"
        run("git", "archive", "--format=tar", f"--output={archive}", revision, "copier.yml", "template", cwd=ROOT)
        run("tar", "-xf", archive, "-C", source)
        shutil.copy2(ROOT / "LICENSE", payload / "LICENSE")
        manifest = {
            "schemaVersion": 1, "platform": target, "architecture": arch, "frameworkRevision": revision,
            "tools": index, "git": None, "mise": "bootstrap/mise",
            "python": {"executable": (Path("python") / relative).as_posix(), "version": python_version, "architecture": arch},
            "copier": {"version": copier_version, "modulePath": "copier"},
            "template": "template-source",
            "tinyauth": {
                "version": version, "executable": f"tinyauth/{asset}",
                "source": f"https://github.com/fyso-dev/agentic-framework/releases/tag/tinyauth-v{version}",
            },
        }
        framework_output = payload / "archives"
        run(bundled_python, ROOT / "scripts/build-framework.py", revision, framework_output,
            extra_env={"PYTHONPATH": str(packages)})
        digest, asset_name = (framework_output / "SHA256SUMS").read_text().split()
        manifest["framework"] = {"version": revision, "sha256": digest, "path": f"archives/{asset_name}"}
        (payload / "runtime.json").write_text(json.dumps(manifest, indent=2) + "\n")
        zip_path = output / f"fyso-runtime-{target}-{arch}.zip"
        zip_path.unlink(missing_ok=True)
        run("zip", "-q", "-r", "-y", zip_path, ".", cwd=payload)
        with zip_path.open("rb") as file:
            digest = hashlib.file_digest(file, "sha256").hexdigest()
        zip_path.with_suffix(".zip.sha256").write_text(f"{digest}  {zip_path.name}\n")
        print(f"Bundle size: {zip_path.stat().st_size} bytes", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=["linux", "macos"])
    parser.add_argument("architecture", choices=["x64", "arm64"])
    parser.add_argument("output", type=lambda path: Path(path).resolve())
    args = parser.parse_args()
    build(args.platform, args.architecture, args.output)
