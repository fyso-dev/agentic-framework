"""Make framework/ the target revision's, file for file, at the end of `copier update`.

copier.yml runs this as an "after" migration, from the target template, so it also applies when
the project's own update script predates that rule: an older update.sh merges framework/ with
Copier and stops on any conflict there. framework/ belongs to the template: local edits are
replaced, never merged.

Usage (Copier's own Python): framework-replace.py <template clone> <commit>
In the update's worktree it renders the target into a temporary folder, replaces framework/ with
it (removing tracked files the target dropped and any *.rej), and, when the update runs in a
linked worktree, discards the main checkout's uncommitted edits to those files so the update's
fast-forward is not blocked; they are kept in .data/framework-edits/<time>/ (a patch, and the
untracked files) in case the update still stops later. An update script that already does this sets
FYSO_UPDATE_REPLACES_FRAMEWORK=1, and an archive install (framework-pin.json) has no framework/.
"""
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
    owned = files(rendered)
    for rej in (dst / "framework").rglob("*.rej"):
        rej.unlink()
    # First a tracked file the target does not render: before anything of the target's is
    # installed, so no path is reached through a link the target adds.
    for name in git("ls-files", "-z", "--", "framework", cwd=dst).split("\0"):
        if name and name not in owned:
            git("rm", "-q", "--cached", "--ignore-unmatch", "--", name, cwd=dst)
            through_link = any((dst / ancestor).is_symlink() for ancestor in Path(name).parents[:-1])
            if not through_link and ((dst / name).is_symlink() or (dst / name).is_file()):
                (dst / name).unlink()
    for name in sorted(owned):
        target = dst / name
        # First a local file or link where the target has a folder, outermost first: nothing below
        # is inspected through a link, which could point at project-owned content.
        for ancestor in reversed(target.relative_to(dst).parents[:-1]):
            if (dst / ancestor).is_symlink() or (dst / ancestor).is_file():
                (dst / ancestor).unlink()
        if target.is_symlink() or target.is_file():
            target.unlink()
        elif target.is_dir():
            shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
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
    status = git("status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", "framework",
                 cwd=checkout)
    # A local file or link where the target has a folder blocks the fast-forward as well.
    folders = {parent.as_posix() for name in owned for parent in Path(name).parents[:-1]}
    tracked, untracked = [], []
    for entry in status.split("\0"):
        if not entry:
            continue
        name = entry[3:]
        if subprocess.run(["git", "cat-file", "-e", f"HEAD:{name}"], cwd=checkout, capture_output=True).returncode == 0:
            tracked.append(name)
        elif name in owned or name in folders:
            untracked.append(name)
    if not tracked and not untracked:
        return
    # Discarded, but never lost: the update may still stop later (a conflict outside framework/).
    keep = checkout / ".data" / "framework-edits" / time.strftime("%Y%m%dT%H%M%S")
    keep.mkdir(parents=True, exist_ok=True)
    # A staged new file left in the index would still block the fast-forward: unstage first.
    git("reset", "-q", "--", *tracked, *untracked, cwd=checkout)
    if tracked:
        (keep / "edits.patch").write_text(git("diff", "--binary", "HEAD", "--", *tracked, cwd=checkout), encoding="utf-8")
        git("checkout", "-q", "HEAD", "--", *tracked, cwd=checkout)
    for name in untracked:
        # Staged, then deleted from disk: unstaging was all it needed.
        if not (checkout / name).is_symlink() and not (checkout / name).exists():
            continue
        (keep / "untracked" / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(checkout / name), keep / "untracked" / name)
    print(f"framework/: local edits discarded; kept in {keep.relative_to(checkout).as_posix()}", file=sys.stderr)


def main(src, commit):
    dst = Path.cwd()
    if os.environ.get("FYSO_UPDATE_REPLACES_FRAMEWORK") or (dst / "framework-pin.json").exists():
        return
    if not (dst / "framework").is_dir() or not (dst / ANSWERS).is_file():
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
