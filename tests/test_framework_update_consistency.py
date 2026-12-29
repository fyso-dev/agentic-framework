"""A framework update never leaves framework/ inconsistent with the target revision.

Oracle: a clean `copier copy` of the target with the project's answers. After every update,
the project's framework/ (in HEAD and on disk) must equal that render file by file: same
paths, bytes, executable bit and symlinks. Copier's three-way merge alone does not give
this: a file that diverged locally but did not change between the two template revisions
is kept as it is, so a rebuilt bundle can end up half old, half new (#231).
"""
import contextlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
COPIER = ['uvx', '--from', 'copier==9.19.1', 'copier']
STALE_SDK = 'import{z as k}from"./core.js";if(k()!=="ok")throw Error("mixed build");\n'
SCRIPTS = ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']


def tree(root, prefix='framework'):
    """{path: (kind, bytes, executable)} for every file and symlink under root/prefix."""
    out = {}
    base = root / prefix
    if not base.exists():
        return out
    for dirpath, dirnames, filenames in os.walk(base):
        for name in dirnames + filenames:
            path = Path(dirpath) / name
            rel = path.relative_to(root).as_posix()
            if path.is_symlink():
                out[rel] = ('link', os.readlink(path).encode(), False)
            elif path.is_file():
                out[rel] = ('file', path.read_bytes(), bool(path.stat().st_mode & stat.S_IXUSR))
    return out


class Fixture:
    def __init__(self, case, base):
        self.case, self.base = case, base
        self.source, self.project, self.toolbin = [base / n for n in ['source', 'project', 'bin']]
        for d in (self.source, self.project, self.toolbin):
            d.mkdir()
        self.template = self.source / 'template'
        self.env = {**os.environ, 'PATH': str(self.toolbin) + os.pathsep + os.environ['PATH'],
                    'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
                    'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
                    'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}
        self.env.pop('FYSO_UPDATE_SELF', None)
        (self.toolbin / 'mise').write_text('#!/usr/bin/env bash\nexit 0\n')
        (self.toolbin / 'mise').chmod(0o755)

    def run(self, args, cwd=None, check=True):
        result = subprocess.run(args, cwd=cwd or self.project, env=self.env, capture_output=True,
                                text=True, timeout=180)
        if check:
            self.case.assertEqual(result.returncode, 0, f'{args}\n{result.stdout}{result.stderr}')
        return result

    def commit(self, cwd=None, message='fixture'):
        self.run(['git', 'add', '-A'], cwd)
        self.run(['git', 'commit', '-qm', message, '--allow-empty'], cwd)

    def write(self, root, name, data, mode=None):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.is_symlink() or path.exists():
            path.unlink()
        path.write_bytes(data if isinstance(data, bytes) else data.encode())
        if mode is not None:
            path.chmod(mode)

    def tag(self, name, force=False):
        self.run(['git', 'tag', *(['-f'] if force else []), name], self.source)

    def init_template(self):
        (self.source / 'copier.yml').write_text(
            '_subdirectory: template\n'
            '_preserve_symlinks: true\n'
            '_skip_if_exists: ["project/**", "state/**"]\n'
            'project_name:\n  type: str\n  default: Fixture\n')
        self.write(self.template, '.copier-answers.yml.jinja', '{{ _copier_answers | to_nice_yaml -}}\n')
        self.write(self.template, '.gitignore', '.data/\nframework/panel/node_modules/\n')
        # The update machinery is itself template-owned, as in the real template.
        (self.template / 'framework/scripts').mkdir(parents=True)
        for name in SCRIPTS:
            shutil.copy2(ROOT / 'template/framework/scripts' / name, self.template / 'framework/scripts' / name)
        for name in ['mcp-config.cjs', 'panel-data.cjs']:
            self.write(self.template, f'framework/scripts/{name}', '')
        # A built bundle: two chunks that only work as a pair from the same build.
        self.bundle('b1')
        self.write(self.template, 'framework/bin/tool', '#!/bin/sh\necho v1\n', 0o755)
        self.write(self.template, 'framework/docs/a.md', 'a v1\n')
        self.write(self.template, 'framework/docs/keep.md', 'keep\n')
        self.write(self.template, 'framework/docs/gone.md', 'gone v1\n')
        self.write(self.template, 'framework/brand/mark.bin', bytes(range(256)) * 4)
        (self.template / 'framework/docs/current.md').symlink_to('a.md')
        self.write(self.template, 'framework/name.txt.jinja', 'project={{ project_name }}\n')
        self.write(self.template, 'project/notes.md', 'template notes\n')
        self.run(['git', 'init', '-q'], self.source)
        self.commit(self.source)
        self.tag('v1.0.0')

    def bundle(self, build, sdk=True):
        # Like a Vite build: the shared chunk's exports get short names, and a chunk from
        # another build imports names this one may not have (or that mean something else).
        self.write(self.template, 'framework/panel/dist/assets/core.js',
                   f'const f=()=>"ok";export{{f as b}};// build {build}\n')
        if sdk:
            self.write(self.template, 'framework/panel/dist/assets/sdk.js', STALE_SDK.replace('z as', 'b as'))

    def create_project(self, ref='v1.0.0'):
        self.run(COPIER + ['copy', '--trust', '--defaults', '--vcs-ref', ref, '-d', 'project_name=Mine',
                           str(self.source), '.'])
        self.write(self.project, 'state/memory.json', '{"a": 1}\n')
        self.run(['git', 'init', '-q'])
        self.commit()

    def answers(self, root=None):
        return json.loads(self.run(['node', '-e',
            'console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").read(process.argv[1])))',
            str((root or self.project) / '.copier-answers.yml')]).stdout)

    def oracle(self, ref):
        """A fresh render of the target revision with the project's answers."""
        render = self.base / f'render-{ref}'
        if render.exists():
            shutil.rmtree(render)
        data = [x for k, v in self.answers().items() if not k.startswith('_') for x in ('-d', f'{k}={v}')]
        self.run(COPIER + ['copy', '--trust', '--defaults', '--vcs-ref', ref, *data, str(self.source), str(render)],
                 cwd=self.base)
        return tree(render)

    def head_tree(self):
        """framework/ as committed in HEAD, read back from git (not from disk)."""
        export = self.base / 'head-export'
        if export.exists():
            shutil.rmtree(export)
        export.mkdir()
        archive = subprocess.run(['git', 'archive', 'HEAD', 'framework'], cwd=self.project,
                                 capture_output=True, env=self.env, check=True).stdout
        subprocess.run(['tar', '-x', '-C', str(export)], input=archive, check=True)
        return tree(export)

    def update(self, *args, check=True):
        return self.run(['bash', 'framework/scripts/update.sh', *args], check=check)


class FrameworkUpdateConsistency(unittest.TestCase):
    def assertTreeEqual(self, actual, expected, where):
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        differ = sorted(p for p in set(actual) & set(expected) if actual[p] != expected[p])
        self.assertEqual((missing, extra, differ), ([], [], []),
                         f'{where}: framework/ differs from a clean render of the target')

    def assertConsistent(self, fx, ref):
        expected = fx.oracle(ref)
        self.assertTreeEqual(fx.head_tree(), expected, 'HEAD')
        disk = {p: v for p, v in tree(fx.project).items() if not p.startswith('framework/panel/node_modules/')}
        self.assertTreeEqual(disk, expected, 'checkout')
        self.assertEqual(fx.run(['git', 'status', '--porcelain', '--', 'framework']).stdout, '')
        self.assertEqual(list(fx.project.glob('framework/**/*.rej')), [])
        self.assertEqual(fx.run(['git', 'grep', '-lE', '^(<<<<<<<|>>>>>>>) ', 'HEAD', '--', 'framework'],
                                check=False).stdout, '')
        self.assertEqual(len(fx.run(['git', 'worktree', 'list']).stdout.splitlines()), 1)
        # The bundle loads: both chunks come from the same build.
        result = subprocess.run(['node', '--input-type=module', '-e',
                                 f'await import({json.dumps((fx.project / "framework/panel/dist/assets/sdk.js").as_uri())})'],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def scenario(self, diverge, release=None, ref='v2.0.0', update_args=None):
        with tempfile.TemporaryDirectory(prefix='update-consistency-') as tmp:
            fx = Fixture(self, Path(tmp))
            fx.init_template()
            fx.create_project()
            self.assertConsistent(fx, 'v1.0.0')
            diverge(fx)
            (release or (lambda f: (f.bundle('b2'), f.commit(f.source), f.tag('v2.0.0'))))(fx)
            state = (fx.project / 'state/memory.json').read_bytes()
            fx.update(*(update_args or []))
            self.assertConsistent(fx, ref)
            self.assertEqual((fx.project / 'state/memory.json').read_bytes(), state)
            self.assertEqual((fx.project / 'project/notes.md').read_text(), 'template notes\n')
            # A second update has nothing to do and leaves the same tree.
            head = fx.run(['git', 'rev-parse', 'HEAD']).stdout
            again = json.loads(fx.update(*(update_args or [])).stdout)
            self.assertFalse(again['changed'])
            self.assertEqual(fx.run(['git', 'rev-parse', 'HEAD']).stdout, head)
            self.assertConsistent(fx, ref)
            return fx

    # The Fyso Biz blank page: a chunk diverged locally, did not change upstream, and was kept
    # next to the other chunk of the new build.
    def test_diverged_file_the_target_did_not_change(self):
        def diverge(fx):
            fx.write(fx.project, 'framework/panel/dist/assets/sdk.js', STALE_SDK)
            fx.commit()
        self.scenario(diverge)

    def test_uncommitted_divergence_and_deletions(self):
        def diverge(fx):
            fx.write(fx.project, 'framework/panel/dist/assets/sdk.js', STALE_SDK)
            (fx.project / 'framework/docs/keep.md').unlink()
            (fx.project / 'framework/docs/current.md').unlink()
            fx.write(fx.project, 'framework/brand/mark.bin', b'\x00local')
        self.scenario(diverge)

    def test_committed_deletion_mode_symlink_and_binary_drift(self):
        def diverge(fx):
            (fx.project / 'framework/docs/keep.md').unlink()
            (fx.project / 'framework/bin/tool').chmod(0o644)
            (fx.project / 'framework/docs/current.md').unlink()
            fx.write(fx.project, 'framework/docs/current.md', 'a v1\n')
            fx.write(fx.project, 'framework/brand/mark.bin', b'\x00local')
            fx.commit()
        self.scenario(diverge)

    def test_committed_file_the_template_never_had(self):
        # A chunk left behind by an older build that neither revision ships.
        def diverge(fx):
            fx.write(fx.project, 'framework/panel/dist/assets/old-chunk.js', 'export const stale=1;\n')
            fx.commit()
        self.scenario(diverge)

    def test_target_removes_renames_and_changes_files(self):
        def diverge(fx):
            fx.write(fx.project, 'framework/docs/a.md', 'a local\n')
            fx.commit()

        def release(fx):
            fx.bundle('b2')
            (fx.template / 'framework/docs/gone.md').unlink()
            (fx.template / 'framework/docs/keep.md').rename(fx.template / 'framework/docs/kept.md')
            (fx.template / 'framework/docs/current.md').unlink()
            (fx.template / 'framework/docs/current.md').symlink_to('kept.md')
            fx.write(fx.template, 'framework/bin/tool', '#!/bin/sh\necho v2\n', 0o755)
            fx.write(fx.template, 'framework/docs/a.md', 'a v2\n')
            fx.commit(fx.source)
            fx.tag('v2.0.0')
        self.scenario(diverge, release)

    def test_moving_tag_recorded_as_the_previous_revision(self):
        # Projects record a moving tag (desktop-latest): when it moves, Copier's "previous"
        # render already is the target, so its own diff is empty.
        with tempfile.TemporaryDirectory(prefix='update-consistency-') as tmp:
            fx = Fixture(self, Path(tmp))
            fx.init_template()
            fx.tag('latest')
            fx.create_project('latest')
            self.assertEqual(fx.answers()['_commit'], 'latest')
            fx.write(fx.project, 'framework/panel/dist/assets/sdk.js', STALE_SDK)
            fx.commit()
            fx.bundle('b2')
            fx.write(fx.template, 'framework/docs/a.md', 'a v2\n')
            fx.commit(fx.source)
            fx.tag('latest', force=True)
            fx.update('latest')
            self.assertConsistent(fx, 'latest')

    def test_a_failed_render_changes_nothing(self):
        with tempfile.TemporaryDirectory(prefix='update-consistency-') as tmp:
            fx = Fixture(self, Path(tmp))
            fx.init_template()
            fx.create_project()
            fx.write(fx.project, 'framework/docs/a.md', 'a local\n')
            fx.commit()
            fx.write(fx.project, 'state/memory.json', '{"a": 2}\n')
            fx.bundle('b2')
            fx.commit(fx.source)
            fx.tag('v2.0.0')
            # Copier's update succeeds; the clean render of the target fails.
            uvx = shutil.which('uvx')
            (fx.toolbin / 'uvx').write_text(
                '#!/usr/bin/env bash\n'
                'for a in "$@"; do [ "$a" = recopy ] && { echo "render failed" >&2; exit 1; }; done\n'
                f'exec {json.dumps(uvx)} "$@"\n')
            (fx.toolbin / 'uvx').chmod(0o755)
            before = (fx.run(['git', 'rev-parse', 'HEAD']).stdout, fx.run(['git', 'status', '--porcelain']).stdout,
                      tree(fx.project), fx.run(['git', 'branch', '--list']).stdout)
            self.assertNotEqual(fx.update(check=False).returncode, 0)
            after = (fx.run(['git', 'rev-parse', 'HEAD']).stdout, fx.run(['git', 'status', '--porcelain']).stdout,
                     tree(fx.project), fx.run(['git', 'branch', '--list']).stdout)
            self.assertEqual(after, before)
            self.assertEqual(len(fx.run(['git', 'worktree', 'list']).stdout.splitlines()), 1)


class RootFiles(unittest.TestCase):
    """The files outside framework/ after an update of a project that recorded a moving tag.

    Oracle: what Copier gives a project that recorded an exact commit, which for a project
    without local edits is a clean render of the target.
    """
    OLD_ANSWERS = '{{ _copier_answers | to_nice_yaml -}}\n'
    ANSWERS = (ROOT / 'template/{{_copier_conf.answers_file}}.jinja').read_text()
    CADDY = ''.join(f'line {n}\n' for n in range(1, 21))

    @contextlib.contextmanager
    def fixture(self, updater=None):
        """A project whose template recorded `latest`, before this repair existed."""
        with tempfile.TemporaryDirectory(prefix='update-root-') as tmp:
            fx = Fixture(self, Path(tmp))
            fx.init_template()
            with open(fx.source / 'copier.yml', 'a') as config:
                config.write('port:\n  type: int\n  default: 8400\n')
            if updater:
                shutil.copy2(updater, fx.template / 'framework/scripts/update.sh')
            fx.write(fx.template, 'Caddyfile', self.CADDY)
            fx.write(fx.template, 'mise.toml.jinja', '# {{ project_name }}\nport = {{ port }}\n\n\ndagu = 1\n')
            fx.write(fx.template, 'dropped.txt', 'dropped\n')
            fx.commit(fx.source)
            fx.tag('latest')
            fx.create_project('latest')
            self.assertEqual(fx.answers()['_commit'], 'latest')
            yield fx

    def release(self, fx, repair=True):
        """The next release, with a middle one that only changed mise.toml."""
        fx.write(fx.template, 'mise.toml.jinja', '# {{ project_name }}\nport = {{ port }}\n\n\ndagu = 2\n')
        fx.commit(fx.source)
        fx.write(fx.template, 'Caddyfile', self.CADDY.replace('line 3\n', 'line 3\nroute\n'))
        (fx.template / 'dropped.txt').unlink(missing_ok=True)
        if repair:
            for name in ['framework-replace.py', 'framework-root.py', 'update.sh']:
                shutil.copy2(ROOT / 'template/framework/scripts' / name, fx.template / 'framework/scripts' / name)
            fx.write(fx.template, '.copier-answers.yml.jinja', self.ANSWERS)
            text = (fx.source / 'copier.yml').read_text()
            real = (ROOT / 'copier.yml').read_text()
            if '_migrations' not in text:
                (fx.source / 'copier.yml').write_text(text + real[real.index('_migrations:'):real.index('# Files owned')])
        fx.commit(fx.source)
        fx.tag('latest', force=True)

    def root(self, fx, folder=None):
        return {p.name: p.read_text() for p in (folder or fx.project).iterdir()
                if p.is_file() and p.name not in ('.copier-answers.yml', '.git')}

    def assertCurrent(self, fx):
        fx.oracle('latest')
        self.assertEqual(self.root(fx), self.root(fx, fx.base / 'render-latest'))
        self.assertEqual(fx.run(['git', 'status', '--porcelain']).stdout, '')
        head = fx.run(['git', 'rev-parse', 'latest^{commit}'], fx.source).stdout.strip()
        self.assertEqual(fx.answers()['_commit'], head, 'the exact commit, never the tag')

    def test_an_update_from_a_moving_tag_brings_the_root_files(self):
        for updater in [None, ROOT / 'tests/fixtures/update-before-226.sh']:
            with self.subTest(updater=updater), self.fixture(updater) as fx:
                self.release(fx)
                fx.update('latest')
                self.assertCurrent(fx)

    def test_one_left_halfway_is_completed_and_later_updates_compare_commits(self):
        with self.fixture() as fx:
            self.release(fx, repair=False)
            fx.update('latest')
            self.assertEqual(self.root(fx)['Caddyfile'], self.CADDY, 'the defect: the update succeeds and leaves it old')
            fx.write(fx.template, 'framework/docs/a.md', 'a v3\n')
            self.release(fx)
            fx.update('latest')
            self.assertCurrent(fx)
            fx.write(fx.template, 'Caddyfile', 'last\n')
            fx.commit(fx.source)
            fx.tag('latest', force=True)
            result = json.loads(fx.update('latest').stdout)
            self.assertRegex(result['from'] + result['to'], '^[0-9a-f]{24}$')
            self.assertCurrent(fx)

    def test_a_tag_that_moved_elsewhere_is_not_a_base_either(self):
        # Copier compares with a revision the project never had, and leaves conflicts of its own.
        with self.fixture(ROOT / 'tests/fixtures/update-before-226.sh') as fx:
            fx.write(fx.template, 'Caddyfile', self.CADDY.replace('line 3\n', 'line 3\nelsewhere\n'))
            fx.commit(fx.source)
            fx.tag('latest', force=True)
            self.release(fx)
            fx.run(['git', 'tag', '-f', 'latest', 'latest~2'], fx.source)
            fx.run(['git', 'tag', 'next'], fx.source)
            fx.update('next')
            fx.tag('latest', force=True)
            self.assertCurrent(fx)

    def test_local_edits_stay(self):
        with self.fixture() as fx:
            edited = self.CADDY.replace('line 15\n', 'line 15\nmine\n')
            fx.write(fx.project, 'Caddyfile', edited)
            fx.write(fx.project, 'dropped.txt', 'mine\n')
            fx.write(fx.project, 'own.txt', 'own\n')
            fx.commit()
            self.release(fx)
            fx.update('latest')
            files = self.root(fx)
            self.assertEqual(files['Caddyfile'], edited.replace('line 3\n', 'line 3\nroute\n'))
            self.assertIn('dagu = 2', files['mise.toml'])
            self.assertEqual((files['dropped.txt'], files['own.txt']), ('mine\n', 'own\n'))

    def test_an_edit_to_the_same_lines_is_a_conflict_and_changes_nothing(self):
        with self.fixture() as fx:
            fx.write(fx.project, 'Caddyfile', self.CADDY.replace('line 3\n', 'line 3\nmine\n'))
            fx.commit()
            self.release(fx)
            before = self.root(fx), fx.run(['git', 'rev-parse', 'HEAD']).stdout
            result = fx.update('latest', check=False)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('Caddyfile', json.loads(result.stdout)['files'][0])
            self.assertEqual((self.root(fx), fx.run(['git', 'rev-parse', 'HEAD']).stdout), before)


if __name__ == '__main__':
    unittest.main()
