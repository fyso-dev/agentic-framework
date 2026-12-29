"""Make framework/ the target revision's, file for file, at the end of `copier update`.

copier.yml runs this as an "after" migration, from the target template, so it also applies when
the project's own update script predates that rule: an older update.sh merges framework/ with
Copier and stops on any conflict there. framework/ belongs to the template: local edits are
replaced, never merged.

Usage (Copier's own Python): framework-replace.py <template clone> <commit>
In the update's worktree it renders the target into a temporary folder, replaces framework/ with
it (removing tracked files the target dropped and any *.rej), and, when the update runs in a
linked worktree, discards the main checkout's uncommitted edits to those files so the update's
fast-forward is not blocked; they are kept first in .data/framework-edits/<time>/ (staged and
unstaged patches, and every untracked file) in case the update still stops later. An update script that already does this sets
FYSO_UPDATE_REPLACES_FRAMEWORK=1, and an archive install (framework-pin.json) has no framework/.

First it brings the files outside framework/ up to date when the project had recorded a tag that
moves, whatever the update script (framework-root.py).
"""
import contextlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ANSWERS = ".copier-answers.yml"


def git(*args, cwd=None, check=True):
    return subprocess.run(["git", *args], cwd=cwd, check=check, text=True, capture_output=True).stdout


def render(src, commit, answers):
    """The target's files, rendered from the project's answers alone, into a temporary folder."""
    folder = Path(tempfile.mkdtemp(prefix="fyso-framework-render."))
    lines = answers.read_text(encoding="utf-8").splitlines(keepends=True)
    # Render from the clone Copier already holds, at the exact commit being applied.
    # JSON's double-quoted string is valid YAML, whatever the path holds.
    lines = [f"_src_path: {json.dumps(src)}\n" if line.startswith("_src_path:") else line for line in lines]
    (folder / ANSWERS).write_text("".join(lines), encoding="utf-8")
    subprocess.run([sys.executable, "-m", "copier", "recopy", "--trust", "--defaults", "--skip-answered",
                    "--skip-tasks", "--quiet", "--vcs-ref", commit, str(folder)], check=True,
                   stdout=subprocess.DEVNULL)
    return folder


def files(root):
    return {path.relative_to(root).as_posix() for path in (root / "framework").rglob("*")
            if path.is_file() or path.is_symlink()}


def replace(rendered, dst):
    """framework/ becomes the rendered one: everything Git sees there goes, then the target is copied in."""
    # framework/ itself as a link points at something else: never touched through it.
    if (dst / "framework").is_symlink():
        return set()
    owned = files(rendered)
    listed = git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "framework", cwd=dst)
    for name in sorted(set(filter(None, listed.split("\0")))):
        # Never through a link: Git lists a link as one entry, and it goes as one.
        if any((dst / ancestor).is_symlink() for ancestor in Path(name).parents[:-1]):
            continue
        if (dst / name).is_symlink() or (dst / name).is_file():
            (dst / name).unlink()
    for folder, _, _ in os.walk(dst / "framework", topdown=False):
        with contextlib.suppress(OSError):
            os.rmdir(folder)
    for name in sorted(owned):
        target = dst / name
        for ancestor in reversed(target.relative_to(dst).parents[:-1]):
            if (dst / ancestor).is_symlink() or (dst / ancestor).is_file():
                (dst / ancestor).unlink()
        target.parent.mkdir(parents=True, exist_ok=True)
        # What Git does not list (an ignored link) is never written through either.
        if target.is_symlink() or target.is_file():
            target.unlink()
        elif target.is_dir():
            # An ignored folder where the file goes: copying into it would write through its links.
            shutil.rmtree(target)
        shutil.copy2(rendered / name, target, follow_symlinks=False)
    # Copier records a conflict as unmerged index entries; framework/ is resolved now.
    git("add", "-A", "--", "framework", cwd=dst)
    return owned


def discard_in_checkout(dst, owned):
    """The project's checkout, when the update runs in a linked worktree of it."""
    git_dir = Path(git("rev-parse", "--absolute-git-dir", cwd=dst).strip())
    common = Path(git("rev-parse", "--git-common-dir", cwd=dst).strip())
    common = common if common.is_absolute() else (dst / common).resolve()
    if git_dir.resolve() == common.resolve() or common.name != ".git":
        return
    checkout = common.parent
    if (checkout / "framework").is_symlink():
        return
    # Everything first, before the index or a file is touched: staged and unstaged edits as two
    # patches, and every untracked file (a link is kept as a link, never followed).
    staged = git("diff", "--cached", "--binary", "--", "framework", cwd=checkout)
    unstaged = git("diff", "--binary", "--", "framework", cwd=checkout)
    others = [name for name in git("ls-files", "-z", "--others", "--exclude-standard", "--", "framework",
                                   cwd=checkout).split("\0") if name]
    if not staged and not unstaged and not others:
        return
    keep = checkout / ".data" / "framework-edits" / time.strftime("%Y%m%dT%H%M%S")
    keep.mkdir(parents=True, exist_ok=True)
    if staged:
        (keep / "staged.patch").write_text(staged, encoding="utf-8")
    if unstaged:
        (keep / "unstaged.patch").write_text(unstaged, encoding="utf-8")
    for name in others:
        (keep / "untracked" / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(checkout / name, keep / "untracked" / name, follow_symlinks=False)
    # Then Git discards them, as HEAD has framework/: it never writes through a link and settles a
    # folder where a file was (or the reverse) itself. Ignored files (the panel's node_modules) stay.
    git("reset", "-q", "--", "framework", cwd=checkout)
    git("clean", "-fdq", "--", "framework", cwd=checkout)
    git("checkout", "-q", "HEAD", "--", "framework", cwd=checkout)
    print(f"framework/: local edits discarded; kept in {keep.relative_to(checkout).as_posix()}", file=sys.stderr)


def repair_root(src, commit, dst):
    spec = importlib.util.spec_from_file_location("framework_root", Path(__file__).with_name("framework-root.py"))
    root = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(root)
    changed = root.repair(src, commit, dst)
    if changed:
        print(f"files an earlier update missed: {', '.join(changed)}", file=sys.stderr)


def main(src, commit):
    dst = Path.cwd()
    if (dst / ANSWERS).is_file() and not (dst / "framework-pin.json").exists():
        repair_root(src, commit, dst)
    if os.environ.get("FYSO_UPDATE_REPLACES_FRAMEWORK") or (dst / "framework-pin.json").exists():
        return
    if (dst / "framework").is_symlink() or not (dst / "framework").is_dir() or not (dst / ANSWERS).is_file():
        return
    rendered = render(src, commit, dst / ANSWERS)
    try:
        if not (rendered / "framework").is_dir():
            return
        owned = replace(rendered, dst)
    finally:
        shutil.rmtree(rendered, ignore_errors=True)
    discard_in_checkout(dst, owned)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("usage: framework-replace.py <template clone> <commit>")
    main(sys.argv[1], sys.argv[2])
