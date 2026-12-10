"""Framework update recovery through real Git/Copier and bounded activation fixtures."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]
COPIER = ['uvx', '--from', 'copier==9.19.1', 'copier']


class FrameworkUpdate(unittest.TestCase):
    def test_mise_update_task_forwards_ref(self):
        with tempfile.TemporaryDirectory(prefix="fyso-update-task-") as tmp:
            root = Path(tmp)
            template = (ROOT / "template/mise.toml.jinja").read_text()
            section = "[tasks.update]" + template.split("[tasks.update]", 1)[1].split("\n[", 1)[0]
            task = tomllib.loads(section)["tasks"]["update"]
            (root / "mise.toml").write_text(section)
            script = root / task["run"]
            script.parent.mkdir(parents=True)
            script.write_text('#!/bin/bash\nprintf "%s\\n" "$1"\n')
            script.chmod(0o755)
            response = subprocess.run(["mise", "run", "-q", "update", "v2.0.0"], cwd=root,
                                      env={**os.environ, "MISE_TRUSTED_CONFIG_PATHS": str(root)},
                                      text=True, capture_output=True, timeout=30)
            self.assertEqual(response.returncode, 0, response.stderr)
            self.assertEqual(response.stdout.strip(), "v2.0.0")

    def test_retry_after_activation_failure_and_noop(self):
        cases = [('install', False, False), ('mcp', False, False), ('panel', False, False),
                 ('', True, False), ('', False, True)]
        for failing_step, relative, alternative in cases:
            with self.subTest(failing_step=failing_step, relative=relative, alternative=alternative), \
                    tempfile.TemporaryDirectory(prefix='update R&D # ') as tmp:
                base = Path(tmp)
                source, project, toolbin = [base / name for name in ['source', 'project', 'bin']]
                source.mkdir()
                project.mkdir()
                toolbin.mkdir()
                env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
                       'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
                       'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
                       'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}

                def run(args, cwd=project, check=True):
                    result = subprocess.run(args, cwd=cwd, env=env, capture_output=True,
                                            text=True, timeout=120)
                    if check:
                        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    return result

                def commit(cwd):
                    run(['git', 'add', '.'], cwd)
                    run(['git', 'commit', '-qm', 'fixture'], cwd)

                (source / 'copier.yml').write_text('_subdirectory: template\n')
                (source / 'template').mkdir()
                (source / 'template/.copier-answers.yml.jinja').write_text(
                    '{{ _copier_answers | to_nice_yaml -}}\n')
                payload = source / 'template/payload.txt'
                payload.write_text('v1\n')
                run(['git', 'init', '-q'], source)
                commit(source)
                run(['git', 'tag', 'v1.0.0'], source)
                run(COPIER + ['copy', '--trust', '--defaults',
                              '../source' if relative else str(source), '.'], project)
                env['SRC'] = '../source' if alternative else ''
                scripts = project / 'framework/scripts'
                scripts.mkdir(parents=True)
                for name in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']:
                    shutil.copy2(ROOT / 'template/framework/scripts' / name, scripts)
                for name, step in [('mcp-config.cjs', 'mcp'), ('panel-data.cjs', 'panel')]:
                    (scripts / name).write_text(
                        "const fs=require('fs');\n"
                        f"fs.appendFileSync('.data/activation', '{step}\\n');\n"
                        f"if(fs.readFileSync('.data/fail','utf8').trim()==='{step}') process.exit(1);\n")
                (project / '.gitignore').write_text('.data/\n')
                (project / '.data').mkdir()
                (toolbin / 'mise').write_text('#!/usr/bin/env bash\nset -eu\n'
                    'echo install >> .data/activation\n'
                    '[ "$(cat .data/fail)" != install ]\n')
                (toolbin / 'mise').chmod(0o755)
                run(['git', 'init', '-q'])
                commit(project)
                payload.write_text('v2\n')
                commit(source)
                run(['git', 'tag', 'v2.0.0'], source)
                fail = project / '.data/fail'
                fail.write_text(failing_step)
                failed = run(['bash', 'framework/scripts/update.sh'], check=False)
                if failing_step:
                    self.assertNotEqual(failed.returncode, 0)
                else:
                    self.assertEqual(failed.returncode, 0, failed.stdout + failed.stderr)
                    self.assertTrue(json.loads(failed.stdout)['changed'])
                self.assertEqual((project / 'payload.txt').read_text(), 'v2\n')
                answers = json.loads(run(['node', '-e',
                    'console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").read(process.argv[1])))',
                    '.copier-answers.yml']).stdout)
                self.assertEqual(answers['_src_path'], '../source' if relative else str(source))
                applied_head = run(['git', 'rev-parse', 'HEAD']).stdout
                for _ in range(2):
                    fail.write_text('')
                    (project / '.data/activation').write_text('')
                    result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
                    self.assertFalse(result['changed'])
                    self.assertIsNone(result['commit'])
                    self.assertEqual((project / '.data/activation').read_text().splitlines(),
                                     ['install', 'mcp', 'panel'])
                    self.assertEqual(run(['git', 'rev-parse', 'HEAD']).stdout, applied_head)
                    self.assertEqual(run(['git', 'status', '--porcelain']).stdout, '')
                    self.assertEqual(len(run(['git', 'worktree', 'list']).stdout.splitlines()), 1)

    def test_restarts_only_services_whose_code_changed(self):
        """Running processes keep their code: the update restarts the stale ones it may restart."""
        for archive in (False, True):
            with self.subTest(archive=archive), tempfile.TemporaryDirectory(prefix='update-restart-') as tmp:
                self.check_restarts(Path(tmp), archive)

    def check_restarts(self, base, archive):
        source, project, toolbin = [base / name for name in ['source', 'project', 'bin']]
        for d in (source, project, toolbin):
            d.mkdir()
        name = f'upd-{os.getpid()}-{int(archive)}'
        env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
               'REF': '', 'SRC': '', 'FYSO_PROJECT': name, 'FYSO_HTTP_PORT': '0',
               'FYSO_DATA': str(project / '.data')}
        env.pop('FYSO_UPDATE_SELF', None)

        def run(args, cwd=project, check=True):
            result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
            if check:
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result

        def commit(cwd):
            run(['git', 'add', '.'], cwd)
            run(['git', 'commit', '-qm', 'fixture'], cwd)

        # The framework's processes, reduced to what each run script loads.
        services = {
            'run-composio-setup.sh': 'source "$(dirname "$0")/lib.sh"\nnode framework/scripts/composio-setup.cjs\n',
            'composio-setup.cjs': "require('./shared.cjs');\n",
            'shared.cjs': 'v1\n',
            'run-web-auth.sh': 'source "$(dirname "$0")/lib.sh"\nnode "$FYSO_ROOT/framework/scripts/web-auth-config.cjs"\n',
            'web-auth-config.cjs': 'v1\n',
            'run-mcp-remote.sh': 'source "$(dirname "$0")/lib.sh"\nmise exec -- node framework/scripts/fyso-mcp.cjs\n',
            'fyso-mcp.cjs': 'v1\n',
            'run-dagu.sh': 'source "$(dirname "$0")/lib.sh"\nconfined_exec dagu start-all\n',
            'run-omb.sh': 'source "$(dirname "$0")/lib.sh"\nconfined_exec openmausbot serve\n',
        }
        changed = {'shared.cjs': 'v2\n', 'web-auth-config.cjs': 'v2\n', 'run-omb.sh': services['run-omb.sh'] + '# v2\n'}
        (source / 'copier.yml').write_text(
            '_subdirectory: template\n'
            '_exclude:\n  - "{{ \'framework\' if framework_dist == \'archive\' else \'framework-pin.json\' }}"\n'
            'framework_dist:\n  type: str\n  default: source\n')
        template = source / 'template'
        (template / 'framework/scripts').mkdir(parents=True)
        (template / '.copier-answers.yml.jinja').write_text('{{ _copier_answers | to_nice_yaml -}}\n')
        shutil.copy2(ROOT / 'template/process-compose.yaml', template)
        (template / 'payload.txt').write_text('v1\n')
        for file, text in services.items():
            (template / 'framework/scripts' / file).write_text(text)
        # The template ships the update scripts too: after an update framework/ equals its render.
        for file in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs', 'service-state.cjs']:
            shutil.copy2(ROOT / 'template/framework/scripts' / file, template / 'framework/scripts')
        for file in ['mcp-config.cjs', 'panel-data.cjs']:
            (template / 'framework/scripts' / file).write_text('')
        run(['git', 'init', '-q'], source)
        commit(source)
        run(['git', 'tag', 'v1.0.0'], source)
        run(COPIER + ['copy', '--trust', '--defaults', '-d', f'framework_dist={"archive" if archive else "source"}',
                      str(source), '.'])
        scripts = project / 'framework/scripts'
        scripts.mkdir(parents=True, exist_ok=True)
        if archive:
            # An installed archive: framework/ is ignored, the commit diff never shows it.
            self.assertFalse((project / 'framework/scripts/shared.cjs').exists())
            for file, text in services.items():
                (scripts / file).write_text(text)
            (project / 'framework-pin.json').write_text(json.dumps({'version': 'v1', 'sha256': '0' * 64}))
            for file in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs', 'service-state.cjs']:
                shutil.copy2(ROOT / 'template/framework/scripts' / file, scripts)
            for file in ['mcp-config.cjs', 'panel-data.cjs']:
                (scripts / file).write_text('')
        (project / '.gitignore').write_text('.data/\n' + ('/framework/\n' if archive else ''))
        (project / '.data').mkdir()
        (toolbin / 'mise').write_text('#!/usr/bin/env bash\nexit 0\n')
        # process-compose: log each client command; a restart starts the run script again,
        # which records the code it loads.
        (toolbin / 'process-compose').write_text(r"""#!/usr/bin/env bash
args=() skip=
for a in "$@"; do
  if [ -n "$skip" ]; then skip=; continue; fi
  case $a in -f|--unix-socket) skip=1 ;; *) args+=("$a") ;; esac
done
echo "${args[*]}" >> .data/pc.log
case "${args[*]}" in
  "process restart "*)
    [ "$(cat .data/pc-fail 2>/dev/null)" != "${args[2]}" ] || exit 1
    [ "${args[2]}" = caddy ] || node framework/scripts/service-state.cjs started "${args[2]}" ;;
esac
""")
        for tool in ('mise', 'process-compose'):
            (toolbin / tool).chmod(0o755)
        run(['git', 'init', '-q'])
        commit(project)

        processes = ['web-auth', 'connector-setup', 'mcp-remote', 'dagu', 'omb']
        log = project / '.data/pc.log'
        pc_socket = Path(f'/tmp/fyso-{name}-0.sock')
        stack = socket.socket(socket.AF_UNIX)
        pc_socket.unlink(missing_ok=True)
        stack.bind(str(pc_socket))
        self.addCleanup(lambda: (stack.close(), pc_socket.unlink(missing_ok=True)))
        for process in processes:
            run(['node', 'framework/scripts/service-state.cjs', 'started', process])

        def calls():
            lines = log.read_text().splitlines() if log.exists() else []
            log.unlink(missing_ok=True)
            return [line for line in lines if line != 'process list']

        def status():
            return json.loads(run(['node', 'framework/scripts/service-state.cjs', 'status']).stdout)['processes']

        (template / 'payload.txt').write_text('v2\n')
        for file, text in changed.items():
            (scripts if archive else template / 'framework/scripts').joinpath(file).write_text(text)
        commit(source)
        run(['git', 'tag', 'v2.0.0'], source)

        # A failed restart stops the update; Dagu and OMB are already recorded as pending.
        (project / '.data/pc-fail').write_text('web-auth')
        failed = run(['bash', 'framework/scripts/update.sh'], check=False)
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual((project / 'payload.txt').read_text(), 'v2\n')
        if not archive:
            self.assertEqual((scripts / 'shared.cjs').read_text(), 'v2\n')
        self.assertEqual(calls(), ['project update', 'process restart web-auth'])
        self.assertEqual(status(), ['omb'])

        # The retry has no new commit and still finds every stale process.
        (project / '.data/pc-fail').unlink()
        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        self.assertFalse(result['changed'])
        self.assertEqual(calls(), ['project update', 'process restart web-auth',
                                   'process restart connector-setup', 'process restart caddy'])
        self.assertEqual(result['restarted'], ['web-auth', 'connector-setup', 'caddy'])
        self.assertEqual(result['pending'], ['omb'])
        self.assertEqual(status(), ['omb'])

        # Nothing else is stale: only the gateway restarts, OMB stays pending.
        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        self.assertEqual(calls(), ['project update', 'process restart caddy'])
        self.assertEqual(result['pending'], ['omb'])

        # Run from the connector service, that one is left to restart itself after it answers.
        if archive:
            (scripts / 'shared.cjs').write_text('v3\n')
        else:
            (template / 'framework/scripts/shared.cjs').write_text('v3\n')
            commit(source)
            run(['git', 'tag', 'v3.0.0'], source)
        env['FYSO_UPDATE_SELF'] = 'connector-setup'
        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        del env['FYSO_UPDATE_SELF']
        self.assertEqual(calls(), ['project update', 'process restart caddy'])
        self.assertEqual(result['pending'], ['connector-setup', 'omb'])

        # 'mise run down && mise run up' starts every process again: nothing is pending.
        for process in processes:
            run(['node', 'framework/scripts/service-state.cjs', 'started', process])
        self.assertEqual(status(), [])
        self.assertFalse((project / '.data/services/restart-pending.json').exists())

        # With the stack down nothing is restarted.
        stack.close()
        pc_socket.unlink()
        if archive:
            (scripts / 'fyso-mcp.cjs').write_text('v2\n')
        else:
            (template / 'framework/scripts/fyso-mcp.cjs').write_text('v2\n')
            commit(source)
            run(['git', 'tag', 'v4.0.0'], source)
        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        self.assertEqual(calls(), [])
        self.assertEqual(result['restarted'], [])
        self.assertEqual(result['pending'], [])

    def test_conflict_scan_covers_only_files_the_update_changed(self):
        with tempfile.TemporaryDirectory(prefix='update-scan-') as tmp:
            base = Path(tmp)
            source, project, toolbin = [base / name for name in ['source', 'project', 'bin']]
            for d in (source, project, toolbin):
                d.mkdir()
            env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
                   'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
                   'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
                   'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}

            def run(args, cwd=project, check=True):
                result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
                if check:
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                return result

            def commit(cwd):
                run(['git', 'add', '.'], cwd)
                run(['git', 'commit', '-qm', 'fixture'], cwd)

            (source / 'copier.yml').write_text('_subdirectory: template\n')
            (source / 'template').mkdir()
            (source / 'template/.copier-answers.yml.jinja').write_text('{{ _copier_answers | to_nice_yaml -}}\n')
            payload = source / 'template/payload.txt'
            payload.write_text('v1\n')
            run(['git', 'init', '-q'], source)
            commit(source)
            run(['git', 'tag', 'v1.0.0'], source)
            run(COPIER + ['copy', '--trust', '--defaults', str(source), '.'])
            scripts = project / 'framework/scripts'
            scripts.mkdir(parents=True)
            for name in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']:
                shutil.copy2(ROOT / 'template/framework/scripts' / name, scripts)
            for name in ['mcp-config.cjs', 'panel-data.cjs']:
                (scripts / name).write_text('')
            (toolbin / 'mise').write_text('#!/usr/bin/env bash\nexit 0\n')
            (toolbin / 'mise').chmod(0o755)
            (project / '.gitignore').write_text('.data/\n')
            # Project content that quotes an email reply, as an imported mailbox does.
            (project / 'project/docs').mkdir(parents=True)
            (project / 'project/docs/mail.md').write_text('Re: hello\n>>>>>>> Hola, ¿cómo estás?\n>>>>>>>\n')
            run(['git', 'init', '-q'])
            commit(project)
            payload.write_text('v2\n')
            commit(source)
            run(['git', 'tag', 'v2.0.0'], source)
            result = run(['bash', 'framework/scripts/update.sh'])
            self.assertTrue(json.loads(result.stdout)['changed'])
            self.assertEqual((project / 'payload.txt').read_text(), 'v2\n')
            # A real conflict in a file the update changes still stops it.
            (project / 'payload.txt').write_text('local\n')
            commit(project)
            payload.write_text('v3\n')
            commit(source)
            run(['git', 'tag', 'v3.0.0'], source)
            failed = run(['bash', 'framework/scripts/update.sh'], check=False)
            self.assertNotEqual(failed.returncode, 0)
            self.assertIn('conflicts with local changes', failed.stderr)
            self.assertIn('payload.txt', failed.stderr)
            conflict = json.loads(failed.stdout)
            self.assertEqual(conflict["error"], "conflict")
            self.assertEqual(conflict["files"], ["payload.txt"])
            self.assertTrue(conflict["branch"].startswith("fyso-update/conflict-"))
            self.assertIn("<<<<<<<", run(["git", "show", f"{conflict['branch']}:payload.txt"]).stdout)
            self.assertEqual((project / 'payload.txt').read_text(), 'local\n')

    def test_branch_that_moves_during_the_update(self):
        """A commit landing while Copier runs (a memory snapshot) must not block the update."""
        for touched, applies in [('state/snapshot.txt', True), ('payload.txt', False)]:
            with self.subTest(touched=touched), tempfile.TemporaryDirectory(prefix='update-moved-') as tmp:
                self.check_branch_moved(Path(tmp), touched, applies)

    def check_branch_moved(self, base, touched, applies):
        source, project, toolbin = [base / name for name in ['source', 'project', 'bin']]
        for d in (source, project, toolbin):
            d.mkdir()
        env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
               'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}

        def run(args, cwd=project, check=True):
            result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
            if check:
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result

        def commit(cwd, message='fixture'):
            run(['git', 'add', '.'], cwd)
            run(['git', 'commit', '-qm', message], cwd)

        (source / 'copier.yml').write_text('_subdirectory: template\n')
        (source / 'template').mkdir()
        (source / 'template/.copier-answers.yml.jinja').write_text('{{ _copier_answers | to_nice_yaml -}}\n')
        payload = source / 'template/payload.txt'
        payload.write_text('v1\n')
        run(['git', 'init', '-q'], source)
        commit(source)
        run(['git', 'tag', 'v1.0.0'], source)
        run(COPIER + ['copy', '--trust', '--defaults', str(source), '.'])
        scripts = project / 'framework/scripts'
        scripts.mkdir(parents=True)
        for name in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']:
            shutil.copy2(ROOT / 'template/framework/scripts' / name, scripts)
        for name in ['mcp-config.cjs', 'panel-data.cjs']:
            (scripts / name).write_text('')
        (toolbin / 'mise').write_text('#!/usr/bin/env bash\nexit 0\n')
        (toolbin / 'mise').chmod(0o755)
        (project / '.gitignore').write_text('.data/\n')
        (project / 'state').mkdir()
        (project / 'state/snapshot.txt').write_text('memory v1\n')
        run(['git', 'init', '-q'])
        commit(project)
        payload.write_text('v2\n')
        commit(source)
        run(['git', 'tag', 'v2.0.0'], source)
        # Copier runs for real; once its first run finishes, a commit lands on the project's
        # branch (the update also renders framework/ with a second Copier run).
        uvx = shutil.which('uvx')
        self.assertIsNotNone(uvx)
        moved = toolbin / 'moved'
        (toolbin / 'uvx').write_text(
            '#!/usr/bin/env bash\nset -e\n'
            f'{json.dumps(uvx)} "$@"\n'
            f'[[ ! -e {json.dumps(str(moved))} ]] || exit 0\n'
            f'touch {json.dumps(str(moved))}\n'
            f'cd {json.dumps(str(project))}\n'
            f'echo moved > {json.dumps(touched)}\n'
            f'git commit -qm "snapshot: during update" -- {json.dumps(touched)}\n')
        (toolbin / 'uvx').chmod(0o755)
        result = run(['bash', 'framework/scripts/update.sh'], check=False)
        snapshot = run(['git', 'log', '-1', '--format=%H', '--grep=snapshot: during update']).stdout.strip()
        self.assertTrue(snapshot, 'the fixture commit did not land during the update')
        self.assertEqual(run(['git', 'status', '--porcelain']).stdout, '')
        self.assertEqual(len(run(['git', 'worktree', 'list']).stdout.splitlines()), 1)
        self.assertEqual((project / touched).read_text(), 'moved\n')
        if applies:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertTrue(json.loads(result.stdout)['changed'])
            self.assertEqual((project / 'payload.txt').read_text(), 'v2\n')
            self.assertEqual(run(['git', 'rev-parse', 'HEAD~1']).stdout.strip(), snapshot)
            self.assertIn('framework: update', run(['git', 'log', '-1', '--format=%s']).stdout)
        else:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('gained commits during the update', result.stderr)
            self.assertNotIn('uncommitted changes', result.stderr)
            self.assertEqual(run(['git', 'rev-parse', 'HEAD']).stdout.strip(), snapshot)

    def test_framework_files_are_replaced_by_the_target(self):
        """Committed and uncommitted framework/ edits give way to the target; project state stays."""
        for dirty in (False, True):
            with self.subTest(dirty=dirty), tempfile.TemporaryDirectory(prefix='update-overwrite-') as tmp:
                self.check_overwrite(Path(tmp), dirty)

    def check_overwrite(self, base, dirty):
        source, project, toolbin = [base / name for name in ['source', 'project', 'bin']]
        for d in (source, project, toolbin):
            d.mkdir()
        env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
               'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}

        def run(args, cwd=project, check=True):
            result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True, timeout=120)
            if check:
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result

        def commit(cwd):
            run(['git', 'add', '-A'], cwd)
            run(['git', 'commit', '-qm', 'fixture'], cwd)

        def answers():
            return json.loads(run(['node', '-e',
                'console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").read(process.argv[1])))',
                '.copier-answers.yml']).stdout)

        (source / 'copier.yml').write_text(
            '_subdirectory: template\n'
            '_skip_if_exists: ["project/**", "state/**", ".sops.yaml", "secrets.enc.yaml"]\n'
            'project_name:\n  type: str\n  default: Fixture\n')
        template = source / 'template'
        (template / 'framework/docs').mkdir(parents=True)
        (template / '.copier-answers.yml.jinja').write_text('{{ _copier_answers | to_nice_yaml -}}\n')
        (template / 'config.txt.jinja').write_text('name={{ project_name }}\n')
        files = {'framework/docs/a.md': 'a v1\n', 'framework/docs/gone.md': 'gone v1\n',
                 'framework/docs/keep.md': 'keep\n', 'project/notes.md': 'template notes\n'}
        for name, text in files.items():
            (template / name).parent.mkdir(parents=True, exist_ok=True)
            (template / name).write_text(text)
        (template / 'framework/scripts').mkdir()
        for name in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']:
            shutil.copy2(ROOT / 'template/framework/scripts' / name, template / 'framework/scripts')
        for name in ['mcp-config.cjs', 'panel-data.cjs']:
            (template / 'framework/scripts' / name).write_text('')
        run(['git', 'init', '-q'], source)
        commit(source)
        run(['git', 'tag', 'v1.0.0'], source)
        run(COPIER + ['copy', '--trust', '--defaults', '-d', 'project_name=Mine', str(source), '.'])
        (toolbin / 'mise').write_text('#!/usr/bin/env bash\nexit 0\n')
        (toolbin / 'mise').chmod(0o755)
        (project / '.gitignore').write_text('.data/\n')
        # Project-owned content, committed, untracked and ignored.
        owned = {'project/notes.md': 'my notes\n', 'state/memory.json': '{"a": 1}\n',
                 'extensions/ext/.copier-answers.yml': '_commit: v9\n_src_path: gh:x/ext\n',
                 'extensions/ext/app.yaml': 'name: ext\n', '.sops.yaml': 'creation_rules: []\n',
                 'secrets.enc.yaml': 'sops: {}\n'}
        for name, text in owned.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text)
        run(['git', 'init', '-q'])
        if not dirty:
            # The committed framework file diverges from the previous template.
            (project / 'framework/docs/a.md').write_text('a local\n')
            (project / 'framework/docs/gone.md').write_text('gone local\n')
        commit(project)
        local = {'.data/auth.json': '{"token": "x"}\n', 'scratch.txt': 'untracked\n',
                 'state/memory.json': '{"a": 2}\n'}
        for name, text in local.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text)
        if dirty:
            (project / 'framework/docs/a.md').write_text('a dirty\n')
            (project / 'framework/docs/keep.md').write_text('keep dirty\n')
            (project / 'framework/docs/gone.md').write_text('gone dirty\n')
            (project / 'framework/docs/new.md').write_text('new untracked\n')
        kept = {name: (project / name).read_bytes()
                for name in [*owned, *local, 'config.txt', 'framework/scripts/update.sh']}
        before = answers()
        base_head = run(['git', 'rev-parse', 'HEAD']).stdout.strip()

        (template / 'framework/docs/a.md').write_text('a v2\n')
        (template / 'framework/docs/gone.md').unlink()
        (template / 'framework/docs/new.md').write_text('new v2\n')
        (template / 'project/notes.md').write_text('template notes v2\n')
        commit(source)
        run(['git', 'tag', 'v2.0.0'], source)

        result = run(['bash', 'framework/scripts/update.sh'])
        self.assertTrue(json.loads(result.stdout)['changed'])
        self.assertEqual(run(['git', 'rev-list', '--count', f'{base_head}..HEAD']).stdout.strip(), '1')
        after = answers()
        self.assertEqual(after.pop('_commit'), 'v2.0.0')
        before.pop('_commit')
        self.assertEqual(after, before)
        target = {'framework/docs/a.md': 'a v2\n', 'framework/docs/keep.md': 'keep\n',
                  'framework/docs/new.md': 'new v2\n'}
        for name, text in target.items():
            self.assertEqual((project / name).read_text(), text, name)
            self.assertEqual(run(['git', 'show', f'HEAD:{name}']).stdout, text, name)
        self.assertFalse((project / 'framework/docs/gone.md').exists())
        self.assertEqual(run(['git', 'ls-tree', '-r', '--name-only', 'HEAD', 'framework/docs']).stdout.split(),
                         sorted(target))
        self.assertEqual(run(['git', 'status', '--porcelain', '--', 'framework']).stdout, '')
        self.assertEqual(run(['git', 'grep', '-lE', '^(<<<<<<<|>>>>>>>) ', 'HEAD', '--', 'framework'],
                             check=False).stdout, '')
        self.assertEqual(list(project.glob('framework/**/*.rej')), [])
        for name, data in kept.items():
            self.assertEqual((project / name).read_bytes(), data, name)
        self.assertEqual(run(['git', 'status', '--porcelain']).stdout.splitlines(),
                         [' M state/memory.json', '?? scratch.txt'])


    def test_framework_equals_the_target_render(self):
        """framework/ ends exactly as a clean render of the target: stale files go, a moving tag too."""
        for moving_tag in (False, True):
            with self.subTest(moving_tag=moving_tag), tempfile.TemporaryDirectory(prefix='update-render-') as tmp:
                self.check_exact_render(Path(tmp), moving_tag)

    def check_exact_render(self, base, moving_tag):
        source, project, toolbin, render = [base / name for name in ['source', 'project', 'bin', 'render']]
        for d in (source, project, toolbin):
            d.mkdir()
        env = {**os.environ, 'PATH': str(toolbin) + os.pathsep + os.environ['PATH'],
               'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'fixture@example.invalid',
               'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'fixture@example.invalid',
               'REF': '', 'SRC': '', 'FYSO_PROJECT': 'update-fixture', 'FYSO_HTTP_PORT': '0'}

        def run(args, cwd=project, check=True, text=True):
            result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=text, timeout=120)
            if check:
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            return result

        def commit(cwd):
            run(['git', 'add', '-A'], cwd)
            run(['git', 'commit', '-qm', 'fixture'], cwd)

        def entry(path):
            # (git mode, bytes): a symlink is its target, as git stores it.
            if path.is_symlink():
                return '120000', os.fsencode(os.readlink(path))
            return ('100755' if path.stat().st_mode & 0o111 else '100644'), path.read_bytes()

        def tree(root, skip=()):
            found = {}
            for folder, dirs, names in os.walk(root / 'framework'):
                for name in names + [d for d in dirs if (Path(folder) / d).is_symlink()]:
                    path = Path(folder) / name
                    rel = path.relative_to(root).as_posix()
                    if rel not in skip:
                        found[rel] = entry(path)
            return found

        def head_tree():
            found = {}
            listing = run(['git', 'ls-tree', '-r', '-z', 'HEAD', '--', 'framework']).stdout
            for line in filter(None, listing.split('\0')):
                meta, rel = line.split('\t', 1)
                mode, _, sha = meta.split()
                found[rel] = mode, run(['git', 'cat-file', 'blob', sha], text=False).stdout
            return found

        def snapshot():
            files = {}
            for folder, dirs, names in os.walk(project):
                dirs[:] = [d for d in dirs if not (folder == str(project) and d == '.git')]
                for name in names + [d for d in dirs if (Path(folder) / d).is_symlink()]:
                    path = Path(folder) / name
                    files[path.relative_to(project).as_posix()] = entry(path)
            return (run(['git', 'rev-parse', 'HEAD']).stdout, run(['git', 'ls-files', '-s']).stdout,
                    run(['git', 'status', '--porcelain', '--untracked-files=all']).stdout, files)

        (source / 'copier.yml').write_text(
            '_subdirectory: template\n'
            '_preserve_symlinks: true\n'
            '_skip_if_exists: ["project/**", "state/**", ".sops.yaml", "secrets.enc.yaml"]\n'
            'project_name:\n  type: str\n  default: Fixture\n')
        template = source / 'template'
        (template / 'framework/scripts').mkdir(parents=True)
        (template / '.copier-answers.yml.jinja').write_text('{{ _copier_answers | to_nice_yaml -}}\n')
        (template / '.gitignore').write_text('.data/\nnode_modules/\n.DS_Store\n*.log\n')
        (template / 'config.txt.jinja').write_text('name={{ project_name }}\n')
        for name in ['update.sh', 'lib.sh', 'extensions.cjs', 'github-auth.cjs', 'which.cjs']:
            shutil.copy2(ROOT / 'template/framework/scripts' / name, template / 'framework/scripts')
        for name in ['mcp-config.cjs', 'panel-data.cjs']:
            (template / 'framework/scripts' / name).write_text('')
        files = {'framework/docs/a.md': 'a v1\n', 'framework/bin/tool.sh': '#!/bin/sh\necho v1\n',
                 'framework/panel/dist/assets/index-v1.js': 'v1\n', 'project/notes.md': 'template notes\n'}
        for name, text in files.items():
            (template / name).parent.mkdir(parents=True, exist_ok=True)
            (template / name).write_text(text)
        (template / 'framework/bin/tool.sh').chmod(0o755)
        (template / 'framework/lib.sh').symlink_to('scripts/lib.sh')
        run(['git', 'init', '-q'], source)
        commit(source)
        run(['git', 'tag', 'v1.0.0'], source)
        run(COPIER + ['copy', '--trust', '--defaults', '-d', 'project_name=Mine', str(source), '.'])

        owned = {'project/notes.md': 'my notes\n', 'state/memory.json': '{"a": 1}\n',
                 'extensions/ext/.copier-answers.yml': '_commit: v9\n_src_path: gh:x/ext\n',
                 'extensions/ext/app.yaml': 'name: ext\n', '.sops.yaml': 'creation_rules: []\n',
                 'secrets.enc.yaml': 'sops: {}\n'}
        for name, text in owned.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text)
        # Committed framework/ diverges from every template revision: an edit, an old build's
        # chunk, a dropped exec bit.
        (project / 'framework/docs/a.md').write_text('a local\n')
        (project / 'framework/panel/dist/assets/stale-0ld.js').write_text('stale\n')
        (project / 'framework/bin/tool.sh').chmod(0o644)
        run(['git', 'init', '-q'])
        commit(project)
        local = {'scratch.txt': 'untracked\n', 'state/memory.json': '{"a": 2}\n', '.data/auth.json': '{}\n'}
        for name, text in local.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text)
        # Untracked in framework/ goes; git-ignored stays.
        (project / 'framework/docs/untracked.md').write_text('untracked\n')
        ignored = {'framework/node_modules/pkg/index.js': 'dep\n', 'framework/.DS_Store': 'finder\n',
                   'framework/panel/build.log': 'log\n'}
        for name, text in ignored.items():
            (project / name).parent.mkdir(parents=True, exist_ok=True)
            (project / name).write_text(text)
        kept = {name: (project / name).read_bytes() for name in [*owned, *local, *ignored, 'config.txt']}
        before = self.answers(run)

        (template / 'framework/docs/a.md').write_text('a v2\n')
        (template / 'framework/bin/tool.sh').write_text('#!/bin/sh\necho v2\n')
        (template / 'framework/panel/dist/assets/index-v1.js').unlink()
        (template / 'framework/panel/dist/assets/index-v2.js').write_text('v2\n')
        (template / 'project/notes.md').write_text('template notes v2\n')
        commit(source)
        target = 'v1.0.0' if moving_tag else 'v2.0.0'
        # A moving tag: the recorded _commit already names the target, Copier sees no change.
        run(['git', 'tag', '-f', target], source)
        run(COPIER + ['copy', '--trust', '--defaults', '-d', 'project_name=Mine', '--vcs-ref', target,
                      str(source), str(render)], base)
        expected = tree(render)
        self.assertIn('framework/panel/dist/assets/index-v2.js', expected)

        # A failed render changes nothing in the checkout, framework/ included.
        uvx = shutil.which('uvx')
        self.assertIsNotNone(uvx)
        calls = toolbin / 'uvx-calls'
        (toolbin / 'uvx').write_text(
            '#!/usr/bin/env bash\n'
            f'echo >> {json.dumps(str(calls))}\n'
            f'[[ $(wc -l < {json.dumps(str(calls))}) -lt 2 ]] || exit 1\n'
            f'exec {json.dumps(uvx)} "$@"\n')
        (toolbin / 'uvx').chmod(0o755)
        unchanged = snapshot()
        self.assertNotEqual(run(['bash', 'framework/scripts/update.sh'], check=False).returncode, 0)
        self.assertEqual(calls.read_text(), '\n\n')
        self.assertEqual(snapshot(), unchanged)
        (toolbin / 'uvx').unlink()

        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        self.assertTrue(result['changed'])
        self.assertEqual(result['to'], target)
        self.assertEqual(head_tree(), expected)
        self.assertEqual(tree(project, skip=ignored), expected)
        self.assertFalse((project / 'framework/panel/dist/assets/stale-0ld.js').exists())
        self.assertEqual(run(['git', 'status', '--porcelain', '--untracked-files=all', '--', 'framework']).stdout, '')
        for name, data in kept.items():
            self.assertEqual((project / name).read_bytes(), data, name)
        after = self.answers(run)
        self.assertEqual(after.pop('_commit'), target)
        before.pop('_commit')
        self.assertEqual(after, before)
        self.assertEqual(run(['git', 'status', '--porcelain']).stdout.splitlines(),
                         [' M state/memory.json', '?? scratch.txt'])

        # Again against the same target: nothing to do.
        applied = snapshot()
        result = json.loads(run(['bash', 'framework/scripts/update.sh']).stdout)
        self.assertFalse(result['changed'])
        self.assertIsNone(result['commit'])
        self.assertEqual(snapshot(), applied)
        self.assertEqual(len(run(['git', 'worktree', 'list']).stdout.splitlines()), 1)

    @staticmethod
    def answers(run):
        return json.loads(run(['node', '-e',
            'console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").read(process.argv[1])))',
            '.copier-answers.yml']).stdout)

if __name__ == '__main__':
    unittest.main()
