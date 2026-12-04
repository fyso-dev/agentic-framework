"""Install or switch the project-local framework using a tracked SHA-256 pin."""
import argparse
from contextlib import contextmanager, suppress
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen

PIN = Path("framework-pin.json")
TREE = Path("framework")
DATA = Path(".data")
PREVIOUS = DATA / "framework-previous"
MARKER = ".fyso-archive.json"
RELEASE = "https://github.com/fyso-dev/agentic-framework/releases/download"
VARIANTS = ("bots/souls/builder.md", "workflows/dev-task.yaml")


def pin(version, sha256):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}", version) or not re.fullmatch(r"[a-f0-9]{64}", sha256):
        raise ValueError("A framework version and its trusted lowercase SHA-256 are required.")
    return {"version": version, "sha256": sha256}


def read_pin(path):
    values = json.loads(path.read_text(encoding="utf-8"))
    return pin(values["version"], values["sha256"])


def write_json(path, values):
    with TemporaryDirectory(dir=path.parent) as temp:
        replacement = Path(temp) / path.name
        replacement.write_text(json.dumps(values, indent=2) + "\n", encoding="utf-8")
        replacement.replace(path)


@contextmanager
def transaction():
    try:
        DATA.mkdir()
        created_data = True
    except FileExistsError:
        created_data = False
    lock = DATA / "framework-lock"
    try:
        lock.mkdir()
        try:
            with TemporaryDirectory(prefix="framework-stage-", dir=DATA) as stage:
                yield Path(stage)
        finally:
            lock.rmdir()
    finally:
        if created_data:
            # A rejected first install leaves no cache or empty runtime directory.
            with suppress(OSError):
                DATA.rmdir()


def name(values):
    return f"fyso-framework-{values['version']}.tar.gz"


def release_checksum(version):
    values = pin(version, "0" * 64)
    with urlopen(f"{RELEASE}/framework-v{version}/SHA256SUMS", timeout=30) as response:
        lines = response.read(65536).decode("ascii").splitlines()
    suffix = f"  {name(values)}"
    matches = [line[:-len(suffix)] for line in lines if line.endswith(suffix)]
    if len(matches) != 1:
        raise ValueError(f"Missing or ambiguous release checksum for {name(values)}.")
    return matches[0]


def asset(values, stage, source=None):
    filename = name(values)
    local = source or os.environ.get("FYSO_FRAMEWORK_ARCHIVE")
    cached = DATA / "framework-archives" / values["sha256"] / filename
    artifact = stage / filename
    if local:
        local = Path(local)
        shutil.copyfile(local / filename if local.is_dir() else local, artifact)
    elif cached.is_file():
        shutil.copyfile(cached, artifact)
    else:
        url = f"{RELEASE}/framework-v{values['version']}/{filename}"
        with urlopen(url, timeout=120) as response, artifact.open("xb") as output:
            shutil.copyfileobj(response, output)
    with artifact.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != values["sha256"]:
            raise ValueError(f"Framework checksum mismatch for {filename}.")
    return artifact, cached


def unpack(values, stage, source=None):
    artifact, cached = asset(values, stage, source)
    engine = os.environ.get("FYSO_FRAMEWORK_ENGINE", "codex")
    if engine not in {"codex", "claude", "pi"}:
        raise ValueError(f"Unsupported framework engine: {engine}")
    with tarfile.open(artifact, "r:gz") as archive:
        members = archive.getmembers()
        seen = set()
        for entry in members:
            parts = entry.name.split("/")
            if (parts[0] != "framework" or any(part in {"", ".", ".."} for part in parts)
                    or re.search(r"[\\\\:]", entry.name) or entry.name.casefold() in seen
                    or not (entry.isfile() or entry.isdir())):
                raise ValueError(f"Invalid framework archive entry: {entry.name}")
            seen.add(entry.name.casefold())
        archive.extractall(stage, members=members, filter="data")
    target = stage / TREE
    for required in ("scripts/doctor.sh", "panel/dist/index.html"):
        if not (target / required).is_file():
            raise ValueError(f"Framework archive is missing {required}.")
    for relative in VARIANTS:
        shutil.copyfile(target / ".engines" / engine / relative, target / relative)
    shutil.rmtree(target / ".engines")
    write_json(target / MARKER, {**values, "engine": engine})
    cached.parent.mkdir(parents=True, exist_ok=True)
    artifact.replace(cached)
    return target


def installed(values):
    marker = TREE / MARKER
    return marker.is_file() and json.loads(marker.read_text(encoding="utf-8")) == {
        **values, "engine": os.environ.get("FYSO_FRAMEWORK_ENGINE", "codex"),
    }


def activate(target, stage, *, save_pin=None, retain=False):
    old = stage / "retired"
    prior = stage / "prior"
    if TREE.is_symlink() or (TREE.exists() and not TREE.is_dir()):
        raise ValueError("framework/ must be an ordinary directory.")
    had_tree = TREE.exists()
    had_previous = PREVIOUS.exists()
    if had_tree:
        TREE.rename(old)
    try:
        target.rename(TREE)
        if retain and old.exists():
            if had_previous:
                PREVIOUS.rename(prior)
            old.rename(PREVIOUS)
        if save_pin is not None:
            write_json(PIN, save_pin)
    except BaseException:
        if not old.exists() and retain and had_tree and PREVIOUS.exists():
            PREVIOUS.rename(old)
        if prior.exists():
            prior.rename(PREVIOUS)
        if TREE.exists():
            TREE.rename(target)
        if old.exists():
            old.rename(TREE)
        raise


def migrate(mode, values, source, stage):
    from copier import run_copy
    import yaml

    answers_path = Path(".copier-answers.yml")
    answers = yaml.safe_load(answers_path.read_text(encoding="utf-8"))
    if mode == answers.get("framework_dist", "source"):
        raise ValueError(f"The project already uses {mode} mode.")
    git = lambda *args: subprocess.check_output(["git", *args], text=True)
    if git("status", "--porcelain", "--", "framework", str(PIN), str(answers_path), "mise.toml", ".gitignore").strip():
        raise ValueError("Commit framework, pin and scaffolding changes before migration.")
    config = Path("mise.toml")
    ignore = Path(".gitignore")
    previous = {p: p.read_bytes() if p.exists() else None for p in (answers_path, config, ignore, PIN)}
    answers["framework_dist"] = mode
    if mode == "archive":
        target = unpack(values, stage, source)
        answers.update(framework_version=values["version"], framework_sha256=values["sha256"])
    else:
        origin = answers.pop("_src_path")
        revision = answers.pop("_commit")
        answers.pop("framework_version", None)
        answers.pop("framework_sha256", None)
        rendered = stage / "source"
        run_copy(origin, rendered, vcs_ref=revision, data=answers, defaults=True, unsafe=True, quiet=True)
        target = rendered / TREE
        if not target.is_dir():
            raise ValueError("Copier did not render the source framework.")
        answers.update(_src_path=origin, _commit=revision)
    try:
        answers_path.write_text(yaml.safe_dump(answers, allow_unicode=True), encoding="utf-8")
        contents = config.read_text(encoding="utf-8")
        updated, count = re.subn(r'^FYSO_FRAMEWORK_DIST = "(?:source|archive)"$', f'FYSO_FRAMEWORK_DIST = "{mode}"', contents, flags=re.M)
        if count != 1:
            raise ValueError("Update the Copier scaffold before migrating.")
        config.write_text(updated, encoding="utf-8")
        rules = [line for line in ignore.read_text(encoding="utf-8").splitlines() if line != "/framework/"]
        if mode == "archive":
            rules.append("/framework/")
        ignore.write_text("\n".join(rules) + "\n", encoding="utf-8")
        if mode == "archive":
            git("rm", "-r", "--cached", "--quiet", "--", "framework")
        else:
            PIN.unlink()
        activate(target, stage, save_pin=values)
    except BaseException:
        for path, contents in previous.items():
            if contents is None:
                path.unlink(missing_ok=True)
            else:
                path.write_bytes(contents)
        if mode == "archive":
            git("reset", "-q", "HEAD", "--", "framework")
        raise


def main():
    parser = argparse.ArgumentParser()
    tasks = parser.add_subparsers(dest="task", required=True)
    for task in ("install", "update", "rollback", "migrate"):
        command = tasks.add_parser(task)
        if task == "migrate":
            command.add_argument("mode", choices=("source", "archive"))
        if task in {"update", "migrate"}:
            command.add_argument("version", nargs="?" if task == "migrate" else None)
            command.add_argument("--sha256")
        if task != "rollback":
            command.add_argument("--archive")
    args = parser.parse_args()
    if args.task == "install" and not PIN.exists():
        if os.environ.get("FYSO_FRAMEWORK_DIST") == "archive":
            raise ValueError("Archive mode requires framework-pin.json.")
        return
    if args.task in {"update", "rollback"} and not PIN.is_file():
        raise ValueError("Switch to archive mode before updating or rolling back.")
    with transaction() as stage:
        if args.task == "migrate":
            values = pin(args.version or "", args.sha256 or "") if args.mode == "archive" else None
            migrate(args.mode, values, args.archive, stage)
            return
        if args.task == "rollback" and not (PREVIOUS / MARKER).is_file():
            raise ValueError("There is no previous framework archive to restore.")
        values = (
            pin(args.version, args.sha256 or release_checksum(args.version)) if args.task == "update"
            else read_pin(PREVIOUS / MARKER if args.task == "rollback" else PIN)
        )
        if args.task != "rollback" and installed(values):
            if args.task == "update":
                write_json(PIN, values)
            return
        if TREE.exists() and not (TREE / MARKER).is_file():
            raise ValueError("Use framework:migrate to replace a source tree.")
        target = unpack(values, stage, args.archive) if args.task != "rollback" else PREVIOUS
        # Move rollback input off its reserved path before swapping directories.
        if args.task == "rollback":
            target = PREVIOUS.rename(stage / "rollback")
        try:
            activate(target, stage, save_pin=values if args.task != "install" else None, retain=True)
        except BaseException:
            if args.task == "rollback" and target.exists():
                target.rename(PREVIOUS)
            raise
        print(f"Framework archive {values['version']} installed.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
