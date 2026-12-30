"""Apply the template's changes outside framework/ that an update from a moving tag missed.

Copier updates by comparing the recorded revision (`_commit`) with the target. A project that
recorded a tag that moves with every release (desktop-latest, desktop-preview) has nothing to
compare: the tag already is the target, so Caddyfile, mise.toml and the other files at the root
stay old while framework/, replaced whole (framework-replace.py), is new. The template records the
exact commit now; this repairs the projects that recorded a tag before.

framework-replace.py calls it from the target template, so an older update script gets it too. It
looks in the template's history for the revision the project's root files came from, the one that
differs from them in the fewest lines, and merges what changed from there to the target, as Copier
does: local edits stay, and an edit to the same lines leaves conflict markers. project/ and state/
belong to the project and framework/ is replaced, so none of them is read here.
"""
import re
import subprocess
import tempfile
from collections import Counter
from pathlib import Path

import yaml
from jinja2.sandbox import SandboxedEnvironment

ANSWERS = ".copier-answers.yml"
ELSEWHERE = {"bootstrap", "framework", "framework-pin.json.jinja", "project", "state"}
COMMIT = re.compile(r"[0-9a-f]{40}")
# v0.1.25, desktop-v0.1.25, v0.1.25-3-gabc1234, abc1234, fyso-runtime-abc123456789: these never move.
FIXED = re.compile(r"(?:.*v)?\d+\.\d+\.\d+.*|(?:.*-g?)?[0-9a-f]{7,40}")


def git(*args, cwd):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True).stdout


def from_moving_tag(dst):
    """Whether an update since the last exact commit recorded a tag that moves."""
    for commit in git("log", "--format=%H", "--", ANSWERS, cwd=dst).decode().split():
        shown = subprocess.run(["git", "show", f"{commit}:{ANSWERS}"], cwd=dst, capture_output=True)
        recorded = str((yaml.safe_load(shown.stdout) or {}).get("_commit") or "") if shown.returncode == 0 else ""
        if COMMIT.fullmatch(recorded):
            return False
        if recorded and not FIXED.fullmatch(recorded):
            return True
    return False


class Root:
    """The template's root files at any revision, as this project's answers render them."""

    def __init__(self, src, answers):
        self.src, self.answers, self.blobs = src, answers, {}
        self.env = SandboxedEnvironment(keep_trailing_newline=True,
                                        extensions=["jinja2_ansible_filters.AnsibleCoreFiltersExtension"])

    def render(self, text):
        return self.env.from_string(text).render(**self.answers)

    def at(self, commit):
        """{name: contents} of one revision."""
        files = {}
        for entry in git("ls-tree", "-z", f"{commit}:template", cwd=self.src).decode().split("\0"):
            if not entry:
                continue
            (_, kind, blob), path = entry.split("\t")[0].split(), entry.split("\t")[1]
            if kind != "blob" or path in ELSEWHERE or "answers_file" in path or path.startswith(ANSWERS):
                continue
            if (path, blob) not in self.blobs:
                self.blobs[path, blob] = self.file(path, git("cat-file", "blob", blob, cwd=self.src))
            name, contents = self.blobs[path, blob]
            if name:
                files[name] = contents
        return files

    def file(self, path, contents):
        if not path.endswith(".jinja"):
            return path, contents
        return self.render(path[:-len(".jinja")]), self.render(contents.decode()).encode()

    def history(self):
        """Every revision that changed a root file, newest first."""
        skip = [f":(exclude)template/{name}" for name in sorted(ELSEWHERE)]
        return git("log", "--format=%H", "--", "template", *skip, cwd=self.src).decode().split()


def distance(a, b):
    """How many lines two sets of files do not share."""
    total = 0
    for name in a.keys() | b.keys():
        if a.get(name) != b.get(name):
            x, y = (Counter(files.get(name, b"").splitlines()) for files in (a, b))
            total += ((x - y) + (y - x)).total() + 1
    return total


def merge(ours, base, theirs):
    with tempfile.TemporaryDirectory(prefix="fyso-framework-root.") as folder:
        paths = [Path(folder) / name for name in ("ours", "base", "theirs")]
        for path, contents in zip(paths, (ours, base, theirs)):
            path.write_bytes(contents)
        merged = subprocess.run(["git", "merge-file", "-p", "-L", "before updating", "-L", "last update",
                                 "-L", "after updating", *map(str, paths)], capture_output=True)
    # The exit status counts the conflicts; 128 and above is an error.
    if merged.returncode >= 128:
        raise RuntimeError(merged.stderr.decode(errors="replace"))
    return merged.stdout


def repair(src, target, dst):
    """Bring the root files to the target when the recorded revision could not say where they were."""
    if not from_moving_tag(dst):
        return []
    root = Root(src, yaml.safe_load((dst / ANSWERS).read_text(encoding="utf-8")))
    revisions = []
    for commit in root.history():
        try:
            revisions.append(root.at(commit))
        except Exception:  # a revision these answers cannot render is not where the project came from
            continue
    theirs = root.at(target)
    names = theirs.keys() | {name for files in revisions for name in files}
    # The project as committed: Copier may already have written to the worktree.
    listed = set(git("ls-tree", "-z", "--name-only", "HEAD", cwd=dst).decode().split("\0"))
    ours = {name: git("show", f"HEAD:{name}", cwd=dst) for name in names & listed}
    # On a tie, the oldest: a change that is already there merges to nothing.
    base = min(reversed(revisions), key=lambda files: distance(files, ours), default=theirs)
    # Copier compared with whatever the tag names today: its result for these files is not used,
    # and a conflict it left in the index goes, so the update script judges the files alone.
    git("reset", "-q", cwd=dst)
    changed = []
    for name in sorted(base.keys() | theirs.keys()):
        old, new, mine = base.get(name), theirs.get(name), ours.get(name)
        if old == new or mine == new:
            result = mine
        elif mine == old:
            result = new
        elif new is None or mine is None and old is not None:
            result = mine  # the project edited what the template dropped, or removed the file
        else:
            result = new if mine is None else merge(mine, old or b"", new)
        path = dst / name
        if not path.is_symlink():
            if result is None:
                path.unlink(missing_ok=True)
            elif not path.is_file() or path.read_bytes() != result:
                path.write_bytes(result)
        if result != mine:
            changed.append(name)
    return changed
