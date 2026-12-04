"""Prepare a project from a verified Fyso runtime bundle."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile


def extract(archive, directory):
    """Extract Unix ZIPs while preserving modes and in-bundle symlinks."""
    root = Path(directory).resolve()
    with zipfile.ZipFile(archive) as source:
        for entry in source.infolist():
            parts = Path(entry.filename).parts
            # mise created these shims on the build host; link() registers tools locally.
            if parts and parts[0] == "tools" and ".mise-bins" in parts:
                continue
            path = root / entry.filename
            if not path.resolve().is_relative_to(root):
                raise ValueError(f"Invalid runtime ZIP path: {entry.filename}")
            mode = entry.external_attr >> 16
            if entry.is_dir():
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                if stat.S_ISLNK(mode):
                    target = Path(source.read(entry).decode())
                    if target.is_absolute() or not (path.parent / target).resolve().is_relative_to(root):
                        raise ValueError(f"Invalid runtime ZIP link: {entry.filename}")
                    path.symlink_to(target)
                else:
                    with source.open(entry) as contents, path.open("xb") as output:
                        shutil.copyfileobj(contents, output)
                    if mode:
                        path.chmod(mode & 0o777)


def link(bundle, manifest, mise):
    for spec, path in manifest["tools"].items():
        found = subprocess.run([mise, "--no-config", "where", spec], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if found.returncode:
            tool = bundle / path
            if spec.startswith("aqua:"):
                name = spec.rsplit("/", 1)[-1].split("@", 1)[0]
                name = {"ripgrep": "rg", "cli": "gh"}.get(name, name)
                executable = name + (".exe" if os.name == "nt" else "")
                if not (tool / executable).is_file():
                    matches = [file for file in tool.rglob(executable) if file.is_file()]
                    if len(matches) != 1:
                        raise ValueError(f"Could not locate {executable} in bundled {spec}")
                    tool = matches[0].parent
            subprocess.run([mise, "--no-config", "link", spec, str(tool)], check=True)


@contextmanager
def copier_source(template):
    if os.name != "nt":
        yield template
        return

    # Copier needs an ordinary source path for its Jinja loader. Read the
    # installed snapshot with extended paths and give Copier a shorter root.
    path = str(template)
    if not path.startswith("\\\\?\\"):
        path = "\\\\?\\UNC\\" + path[2:] if path.startswith("\\\\") else "\\\\?\\" + path
    with TemporaryDirectory(prefix="fyso-") as staging:
        staged = Path(staging) / "src"
        shutil.copytree(path, staged)
        yield staged


def copy(bundle, manifest, source, target, *answers):
    target = Path(target)
    framework = manifest.get("framework")
    use_archive = os.environ.get("FYSO_FRAMEWORK_DIST") == "archive"
    if use_archive:
        if not framework:
            raise ValueError("The runtime bundle does not contain a framework archive.")
        answers += ("framework_dist=archive", f"framework_version={framework['version']}",
                    f"framework_sha256={framework['sha256']}")
    with copier_source(bundle / manifest["template"]) as template:
        subprocess.run([
            sys.executable, "-m", "copier", "copy", "--trust", "--defaults",
            *[arg for pair in answers for arg in ("--data", pair)],
            str(template), str(target),
        ], env={**os.environ, "PYTHONPATH": str(bundle / manifest["copier"]["modulePath"])}, check=True)
    if use_archive:
        subprocess.run([sys.executable, str(target / "bootstrap/framework.py"), "install",
                        "--archive", str(bundle / framework["path"])],
                       cwd=target, env={**os.environ, "FYSO_FRAMEWORK_ENGINE": next(
                           pair.partition("=")[2] for pair in answers if pair.startswith("engine=")
                       )}, check=True)
    # Copier used a local snapshot. Keep the canonical source and Git revision for updates.
    path = target / ".copier-answers.yml"
    contents = path.read_text(encoding="utf-8")
    contents = re.sub(r"^_(?:commit|src_path):.*\r?\n", "", contents, flags=re.M)
    path.write_text(
        f"_commit: {manifest['frameworkRevision']}\n_src_path: {json.dumps(source)}\n" + contents,
        encoding="utf-8",
    )


def web_auth(bundle, manifest, project, mise):
    if (Path(project) / "framework/scripts/cache-tinyauth.cjs").is_file():
        packaged = (bundle / manifest["tinyauth"]["executable"]).parent
        subprocess.run([mise, "run", "web-auth:install"], cwd=project, check=True,
                       env={**os.environ, "FYSO_TINYAUTH_PACKAGED_DIR": str(packaged),
                            "MISE_TASK_RUN_AUTO_INSTALL": "false"})
        return
    # Older framework snapshots still use a project-local copy.
    auth = manifest["tinyauth"]
    destination = Path(project) / ".data/web-auth/bin"
    destination.mkdir(parents=True, exist_ok=True)
    executable = destination / ("tinyauth.exe" if os.name == "nt" else "tinyauth")
    shutil.copy2(bundle / auth["executable"], executable)
    executable.chmod(0o700)
    (destination / "version").write_text(auth["version"] + "\n", encoding="ascii")


if __name__ == "__main__":
    action, *args = sys.argv[1:]
    if action == "extract":
        extract(*args)
    else:
        bundle = Path(args.pop(0)).resolve()
        manifest = json.loads((bundle / "runtime.json").read_text(encoding="utf-8-sig"))
        {"link": link, "copy": copy, "web-auth": web_auth}[action](bundle, manifest, *args)
