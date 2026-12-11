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
    # framework/ itself as a link points at something else: never touched through it.
    if (dst / "framework").is_symlink():
        return set()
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
    # Everything first, before the index or a file is touched: staged and unstaged edits as two
    # patches, and every untracked file (a local folder where a tracked file was included).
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
    # Then discard: the index first (a staged new file would block the fast-forward), tracked files
    # back to HEAD, and the untracked files the target ships or that stand where it has a folder.
    git("reset", "-q", "--", "framework", cwd=checkout)
    tracked = [name for name in git("ls-files", "-z", "--modified", "--deleted", "--", "framework",
                                    cwd=checkout).split("\0") if name]
    # Listed again: a staged new file is untracked once unstaged.
    for name in git("ls-files", "-z", "--others", "--exclude-standard", "--", "framework", cwd=checkout).split("\0"):
        if not name:
            continue
        path = checkout / name
        if (name in owned or name in folders(owned)) and (path.is_symlink() or path.is_file()):
            path.unlink()
    for name in tracked:
        # A local folder where the tracked file was (its files are kept above).
        if (checkout / name).is_dir() and not (checkout / name).is_symlink():
            shutil.rmtree(checkout / name)
    if tracked:
        git("checkout", "-q", "HEAD", "--", *sorted(set(tracked)), cwd=checkout)
    print(f"framework/: local edits discarded; kept in {keep.relative_to(checkout).as_posix()}", file=sys.stderr)


def folders(owned):
    """The folders the target's files need."""
    return {parent.as_posix() for name in owned for parent in Path(name).parents[:-1]}


def main(src, commit):
    dst = Path.cwd()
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
