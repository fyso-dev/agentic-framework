#!/usr/bin/env python3
"""Small Linux/WSL adapter: validate a request, then run the shared native Dagu workflow."""
import argparse
import base64
from contextlib import contextmanager, ExitStack
import errno
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import unicodedata

RES = Path(__file__).resolve().parent
DAGU = 'aqua:dagucloud/dagu@2.24.0'
GH = 'aqua:cli/cli@2.95.0'
INSTALL_ID = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}')
BUNDLE_STEPS = ('trust', 'web_auth', 'setup', 'git', 'start')
UNSAFE_RESUME = 'The install checkpoint is missing, changed, or unsafe to resume.'
ANSWERS = re.compile(r"^(project_slug|port_base|engine):[ \t]*['\"]?([a-z0-9-]+)['\"]?[ \t]*$", re.M)
DAGU_CONFIG = 'auth:\n  mode: none\n'


def slug_for(name, folder, used):
    text = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode().lower()
    base = re.sub('[^a-z0-9]+', '-', text).strip('-')
    if not base or not base[0].isalpha():
        base = 'fyso-' + base
    base = base[:31].rstrip('-')
    if len(base) < 2:
        base += '-project'
    slug, n = base, 1
    while slug in used or os.path.lexists(folder / slug):
        n += 1
        suffix = f'-{n}'
        slug = base[:31-len(suffix)] + suffix
    return slug


def inventory(folder, registry, exclude=None):
    paths = list(folder.glob('*/.copier-answers.yml'))
    if registry.exists():
        paths += [Path(p) / '.copier-answers.yml' for p in registry.read_text().splitlines()]
    records = []
    for p in paths:
        if (exclude is None or p.parent.resolve() != exclude) and p.is_file():
            records.append({k: v for k, v in ANSWERS.findall(p.read_text()) if k != 'engine'})
    return records


def free_block(port, records, excluded=()):
    if not 1030 <= port <= 65520 or port % 10 or any(abs(int(r['port_base']) - port) < 20 for r in records if r.get('port_base','').isdigit()):
        return False
    if any(port <= int(number) < port + 20 for number in excluded):
        return False
    sockets = []
    try:
        for number in range(port, port + 20):  # core and extension blocks (D30)
            s = socket.socket(); sockets.append(s)
            s.bind(('0.0.0.0', number))
        return not any(Path('/tmp').glob(f'fyso-*-{port}.sock'))
    except OSError:
        return False
    finally:
        for s in sockets:
            s.close()


class Events:
    """JSON lines on stdout for an app that asks with "events": true; silent otherwise."""
    def __init__(self, on=False):
        self.on, self.phase = on, 'prepare'

    def __call__(self, kind, **data):
        self.phase = data.get('phase', self.phase)
        if self.on:
            print(json.dumps({'fyso': kind, **data}), flush=True)


def private_path(path, *, directory=False):
    info = path.lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if not expected(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError(UNSAFE_RESUME)
    return info


def local_file(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ValueError(UNSAFE_RESUME)
    return path


def project_identity(target, slug, port, engine):
    info = target.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
        raise ValueError(UNSAFE_RESUME)
    answers = ANSWERS.findall(local_file(target / '.copier-answers.yml').read_text())
    if len(answers) != 3 or dict(answers) != {'project_slug': slug, 'port_base': str(port), 'engine': engine}:
        raise ValueError(UNSAFE_RESUME)
    local_file(target / 'mise.toml')
    for entry in ('.git', '.data', '.config', 'framework', 'project', 'state', 'bootstrap',
                  '.sops.yaml', 'secrets.enc.yaml', 'Caddyfile', 'process-compose.yaml',
                  'mise.local.toml', '.mise.toml', '.mise.local.toml'):
        if (target / entry).is_symlink():
            raise ValueError(UNSAFE_RESUME)
    return [info.st_dev, info.st_ino]


def write_checkpoint(path, checkpoint):
    fd, name = tempfile.mkstemp(prefix='checkpoint-', dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'w') as out:
            json.dump(checkpoint, out)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


@contextmanager
def attempt_password(path, password, *, pipe):
    """Keep a repeatable path for Dagu and plaintext only in memory for tracked installs."""
    if not pipe:
        # Legacy Qt callers still use a private temporary file.
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            with os.fdopen(fd, 'w') as out:
                out.write(password + '\n')
            yield path
        finally:
            path.unlink(missing_ok=True)
        return

    if os.path.lexists(path):
        info = path.lstat()
        if not stat.S_ISFIFO(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise ValueError(UNSAFE_RESUME)
        path.unlink()
    if password is None:
        yield path
        return
    os.mkfifo(path, 0o600)
    stop = threading.Event()

    def feed():
        # There may be no reader when Dagu reuses a successful setup step.
        while not stop.is_set():
            try:
                fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
            except OSError as error:
                if error.errno != errno.ENXIO:
                    raise
                stop.wait(0.05)
                continue
            try:
                os.write(fd, (password + '\n').encode('utf-8'))
                return
            except BrokenPipeError:
                continue
            finally:
                os.close(fd)

    feeder = threading.Thread(target=feed, daemon=True)
    feeder.start()
    try:
        yield path
    finally:
        stop.set()
        feeder.join()
        path.unlink(missing_ok=True)


def dagu_status(home, install_id, workflow_digest):
    """Read the last snapshot of the latest attempt written by pinned Dagu 2.24.0."""
    runs = home / 'data/dag-runs/fyso-install/dag-runs'
    attempts = sorted(runs.glob(f'*/*/*/dag-run_*_{install_id}/a_*'))
    if not attempts:
        return None
    attempt = attempts[-1]
    if attempt.resolve() != attempt:
        raise ValueError(UNSAFE_RESUME)
    status_path = attempt / 'status.jsonl'
    dag_path = attempt / 'dag.json'
    if not status_path.exists() or not dag_path.exists():
        return None
    with local_file(status_path).open() as stream:
        line = None
        for line in stream:
            pass
    if not line or not line.endswith('\n'):
        return None  # A running Dagu may still be writing its snapshot.
    status = json.loads(line)
    if status.get('dagRunId') != install_id or status.get('name') != 'fyso-install':
        raise ValueError(UNSAFE_RESUME)
    workflow = base64.b64decode(json.loads(local_file(dag_path).read_text()).get('yamlData', ''), validate=True)
    if hashlib.sha256(workflow).hexdigest() != workflow_digest:
        raise ValueError(UNSAFE_RESUME)
    return status


def dagu_step_succeeded(status, step):
    return status and any(node.get('step', {}).get('id') == step and node.get('status') == 4
                          for node in status.get('nodes', ()))


def install_git(run, target, env, *, retry):
    # If Git committed just before the checkpoint write was interrupted, accept that exact
    # initial commit only. Preserve any other Git history for the person to inspect.
    if retry and (target / '.git').is_dir():
        head = subprocess.run(['git', 'log', '-1', '--format=%P%n%s'], cwd=target, env=env,
                              capture_output=True, text=True)
        if head.returncode == 0:
            clean = subprocess.run(['git', 'status', '--porcelain'], cwd=target, env=env,
                                   check=True, capture_output=True, text=True)
            if head.stdout != '\nchore: initialize Fyso project\n' or clean.stdout:
                raise ValueError(UNSAFE_RESUME)
            return
    run(['git', 'init', '-q', '-b', 'main'], cwd=target, env=env)
    for key, fallback in [('user.name', getpass.getuser()), ('user.email', getpass.getuser() + '@localhost.local')]:
        existing = subprocess.run(['git', 'config', key], cwd=target, env=env, stdout=subprocess.DEVNULL).returncode == 0
        if not existing:
            run(['git', 'config', key, fallback], cwd=target, env=env)
    run(['git', 'add', '.'], cwd=target, env=env)
    run(['git', 'commit', '-q', '-m', 'chore: initialize Fyso project'], cwd=target, env=env)


def install(request, events=None):
    events = events or Events()
    lang = 'en' if request.get('lang') == 'en' else 'es'
    copy = json.loads((RES / 'locales' / f'{lang}.json').read_text())
    def msg(key, **args):
        return copy[key].format(**args)
    def run(args, *, progress=None, **kwargs):
        kwargs.setdefault('cwd', state)
        child = subprocess.Popen([str(a) for a in args], start_new_session=True, **kwargs)
        try:
            while True:
                try:
                    code = child.wait(timeout=0.25 if progress else None)
                    break
                except subprocess.TimeoutExpired:
                    progress()
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            raise
        if progress:
            progress()
        if code:
            raise subprocess.CalledProcessError(code, str(args[0]))

    required = ['git', 'curl', 'bash', 'lsof', 'rsync']
    missing = [t for t in required if not shutil.which(t)]
    if missing:
        raise ValueError(msg('missing', tools=', '.join(missing)))
    name = request.get('name', '').strip()
    admin = request.get('admin', 'admin')
    engine = request.get('engine', 'claude')
    password = request.pop('password', '')
    install_id = request.get('install_id')
    resume = request.get('resume')
    if ('install_id' in request and (not isinstance(install_id, str) or not INSTALL_ID.fullmatch(install_id))
            or 'resume' in request and (not install_id or not isinstance(resume, dict)
                                        or resume.get('id') != install_id)):
        raise ValueError(UNSAFE_RESUME)
    retry = resume is not None
    folder = Path(request.get('folder') or '~/Fyso').expanduser()
    if (not name or not 12 <= len(password.encode('utf-8')) <= 72
            or any(c in name + str(folder) + password for c in '\r\n\x00')
            or not re.fullmatch('[A-Za-z0-9._-]+', admin) or engine not in ['claude', 'codex', 'pi']):
        raise ValueError(msg('invalid'))
    # A canary desktop app (D114) sends its own port range and state folder; others send neither.
    port_range = request.get('port_range') or [8400, 9900]
    state_name = request.get('state') or 'fyso'
    if (not isinstance(port_range, list) or len(port_range) != 2 or not all(type(p) is int for p in port_range)
            or not 1030 <= port_range[0] < port_range[1] <= 65540 or port_range[0] % 10
            or not isinstance(state_name, str) or not re.fullmatch('fyso(-[a-z]+)?', state_name)):
        raise ValueError(msg('invalid'))
    first, end = port_range
    # Never put a WSL project on a Windows drive; Unix permissions and keys live in Linux.
    if retry and folder.is_symlink():
        raise ValueError(UNSAFE_RESUME)
    folder = folder.resolve()
    if request.get('wsl') and re.match(r'^/mnt/[a-zA-Z](?:/|$)', str(folder)):
        raise ValueError(msg('linux_folder'))
    state_root = Path(os.environ.get('XDG_STATE_HOME', str(Path.home() / '.local/state'))).resolve()
    state = state_root / state_name / 'installer'
    if state.parent.is_symlink() or state.is_symlink():
        raise ValueError(UNSAFE_RESUME)
    if retry:
        private_path(state, directory=True)
        if not folder.is_dir():
            raise ValueError(UNSAFE_RESUME)
    else:
        folder.mkdir(parents=True, exist_ok=True)
        state.mkdir(parents=True, exist_ok=True, mode=0o700)
        state.chmod(0o700)
    lock_fd = os.open(state / 'lock', os.O_RDWR | os.O_NOFOLLOW | (0 if retry else os.O_CREAT), 0o600)
    with os.fdopen(lock_fd, 'r+') as lock:
        lock_info = os.fstat(lock_fd)
        if not stat.S_ISREG(lock_info.st_mode) or lock_info.st_uid != os.geteuid() or lock_info.st_mode & 0o022:
            raise ValueError(UNSAFE_RESUME)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(msg('busy')) from None
        registry = state.parent / 'projects.txt'
        if install_id and os.path.lexists(registry):
            local_file(registry)
        env = {**os.environ, 'MISE_YES': '1', 'SHELL': '/bin/bash'}
        bundle_dir = env.get('FYSO_RUNTIME_BUNDLE')
        mode = 'bundle' if bundle_dir else 'dagu'
        if retry and resume.get('mode') != mode:
            raise ValueError(UNSAFE_RESUME)
        source = request.get('source', 'gh:fyso-dev/agentic-framework')
        ref = request.get('ref', 'main')
        mise = shutil.which('mise') or str(Path.home() / '.local/bin/mise')
        workflow = RES / 'fyso-install.yaml'
        attempt = checkpoint = checkpoint_path = dagu_home = None
        workflow_digest = None
        if install_id:
            attempts = state / 'attempts'
            if not retry:
                attempts.mkdir(mode=0o700, exist_ok=True)
            private_path(attempts, directory=True)
            attempt = attempts / install_id
            checkpoint_path = attempt / 'checkpoint.json'
            dagu_home = attempt / 'dagu'
            if bundle_dir:
                bundle = Path(bundle_dir)
                if bundle.is_symlink():
                    raise ValueError(UNSAFE_RESUME)
                bundle = bundle.resolve(strict=True)
                bundle_dir = str(bundle)
                resources = [bundle_dir, env.get('FYSO_FRAMEWORK_DIST', 'source')]
                resource_files = (bundle / 'runtime.json', RES / 'runtime.py')
            else:
                resources = [DAGU]
                resource_files = (workflow,)
            resources += [hashlib.sha256(local_file(path).read_bytes()).hexdigest() for path in resource_files]
            workflow_digest = resources[-1] if mode == 'dagu' else None
            resources.append(hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
            binding = {'id': install_id, 'mode': mode, 'parent': str(folder), 'name': name, 'engine': engine,
                       'admin': admin, 'mise': mise, 'resources': resources,
                       'source': hashlib.sha256(json.dumps([source, ref]).encode()).hexdigest()}
        if retry:
            next_step = resume.get('next')
            slug = resume.get('slug')
            port = request.get('port')
            if (next_step not in (BUNDLE_STEPS if bundle_dir else ('workflow',))
                    or not isinstance(slug, str) or not re.fullmatch(r'[a-z][a-z0-9-]{1,30}', slug)
                    or type(port) is not int):
                raise ValueError(UNSAFE_RESUME)
            private_path(attempt, directory=True)
            private_path(checkpoint_path)
            checkpoint = json.loads(checkpoint_path.read_text())
            target = folder / slug
            expected = {'binding': {**binding, 'slug': slug, 'port': port}, 'next': next_step,
                        'target': project_identity(target, slug, port, engine)}
            if (not isinstance(checkpoint, dict) or checkpoint.get('complete')
                    or any(checkpoint.get(key) != value for key, value in expected.items())):
                raise ValueError(UNSAFE_RESUME)
            if mode == 'dagu':
                private_path(dagu_home, directory=True)
                status = dagu_status(dagu_home, install_id, workflow_digest)
                # 2 failed, 3 cancelled, 4 succeeded. A live or incomplete attempt is unsafe.
                if (not dagu_step_succeeded(status, 'generate') or status.get('status') not in (2, 3, 4)
                        or not status.get('finishedAt') or local_file(dagu_home / 'installer.yaml').read_text() != DAGU_CONFIG):
                    raise ValueError(UNSAFE_RESUME)
                checkpoint['started'] = status['status'] == 4
                checkpoint['needs_password'] = not dagu_step_succeeded(status, 'setup')
            records = inventory(folder, registry, exclude=target)
            if any(r.get('project_slug') == slug for r in records):
                raise ValueError(UNSAFE_RESUME)
        else:
            records = inventory(folder, registry)
            port = int(request.get('port') or next((p for p in range(first, end, 20) if free_block(p, records, request.get('excluded_ports', []))), 0))
            used = {r.get('project_slug') for r in records}
            used.update(p.name[5:].rsplit('-', 1)[0] for p in Path('/tmp').glob('fyso-*-*.sock'))
            slug = slug_for(name, folder, used)
            target = folder / slug
        if not free_block(port, records, request.get('excluded_ports', [])):
            raise ValueError(msg('port_busy', port=port))
        if install_id and not retry:
            attempt.mkdir(mode=0o700)
            checkpoint = {'binding': {**binding, 'slug': slug, 'port': port}}
            if mode == 'dagu':
                dagu_home.mkdir(mode=0o700)
                (dagu_home / 'installer.yaml').write_text(DAGU_CONFIG)

        def emit_checkpoint():
            extra = {'needs_password': checkpoint['needs_password']} if mode == 'dagu' else {}
            events('checkpoint', id=install_id, mode=mode, next=checkpoint['next'], **extra)

        def save_progress(next_step, *, started=False):
            if checkpoint is None:
                return
            identity = project_identity(target, slug, port, engine)
            if checkpoint.get('target', identity) != identity:
                raise ValueError(UNSAFE_RESUME)
            checkpoint['target'] = identity
            checkpoint['next'] = next_step
            if started:
                checkpoint['started'] = True
            write_checkpoint(checkpoint_path, checkpoint)
            if not started:
                emit_checkpoint()

        url = f'http://panel.{slug}-{port}.localhost:{port}'
        events('target', folder=str(target), slug=slug, port=port, url=url)
        print(msg('installing', name=name, folder=target), flush=True)
        env['PATH'] = str(Path(mise).parent) + os.pathsep + env.get('PATH', '')
        if bundle_dir:
            bundle = Path(bundle_dir)
            manifest = json.loads((bundle / 'runtime.json').read_text(encoding='utf-8-sig'))
            bundled_mise = bundle / manifest['mise']
            if not Path(mise).is_file():
                if retry:
                    raise ValueError(UNSAFE_RESUME)
                Path(mise).parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(dir=Path(mise).parent) as staging:
                    prepared = Path(staging) / 'mise'
                    shutil.copy2(bundled_mise, prepared)
                    os.replace(prepared, mise)
            runtime_python = str(bundle / manifest['python']['executable'])
            runtime_helper = str(RES / 'runtime.py')
            if not retry:
                run([runtime_python, runtime_helper, 'link', bundle, mise], env=env)
        elif not retry:
            if not Path(mise).is_file():
                run(['bash', RES / 'mise-bootstrap.sh', '--version'], env={**env, 'MISE_INSTALL_PATH': mise})
            # A public source needs only Git; GitHub CLI signs in only when Git cannot read it.
            public = source.startswith('gh:') and subprocess.run(
                ['git', 'ls-remote', '--heads', f'https://github.com/{source[3:]}.git'],
                env={**env, 'GIT_TERMINAL_PROMPT': '0', 'GCM_INTERACTIVE': 'never'},
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
            if source.startswith('gh:') and not public:
                run([mise, 'install', GH], env=env)
                gh = [mise, 'exec', GH, '--', 'gh']
                status = subprocess.run([*gh, 'auth', 'status', '-h', 'github.com'], env=env)
                if status.returncode:
                    # Native gh output contains the device code and URL, visible in Qt's log.
                    run([*gh, 'auth', 'login', '-h', 'github.com', '-p', 'https', '-w'], env=env, stdin=subprocess.DEVNULL)
                run([*gh, 'auth', 'setup-git', '-h', 'github.com'], env=env)
                run([*gh, 'repo', 'view', source[3:], '--json', 'name'], env=env)
            run([mise, 'install', DAGU], env=env)
        with ExitStack() as clean:
            private = attempt if attempt else Path(clean.enter_context(tempfile.TemporaryDirectory(prefix='password-', dir=state)))
            needs_password = (not retry or (checkpoint['needs_password'] if mode == 'dagu'
                                           else next_step in ('trust', 'web_auth', 'setup')))
            secret = clean.enter_context(attempt_password(private / 'initial-password', password if needs_password else None,
                                                         pipe=attempt is not None))

            def git_config(key, fallback):
                return subprocess.run(['git', 'config', key], capture_output=True, text=True).stdout.strip() or fallback

            events('phase', phase='workflow')
            if retry:
                emit_checkpoint()
            if bundle_dir:
                def step(name):
                    if events.on:
                        print(json.dumps({'msg': 'Step started', 'step': name}), flush=True)

                prepare = [runtime_python, runtime_helper]
                if not retry:
                    step('generate')
                    run([*prepare, 'copy', bundle, source, target, f'project_name={name}', f'project_slug={slug}',
                         f'port_base={port}', f'engine={engine}', f'admin_user={admin}'], env=env)
                    next_step = 'trust'
                    save_progress(next_step)
                for index in range(BUNDLE_STEPS.index(next_step), len(BUNDLE_STEPS)):
                    stage = BUNDLE_STEPS[index]
                    step(stage)
                    if stage == 'trust':
                        run([mise, 'trust'], cwd=target, env=env)
                    elif stage == 'web_auth':
                        run([*prepare, 'web-auth', bundle, target, mise], env=env)
                    elif stage == 'setup':
                        run([mise, 'run', 'setup'], cwd=target, env={**env, 'FYSO_INITIAL_PASSWORD_FILE': str(secret),
                             'MISE_TASK_RUN_AUTO_INSTALL': 'false', 'FYSO_FRAMEWORK_PYTHON': runtime_python})
                    elif stage == 'git':
                        install_git(run, target, env, retry=retry)
                    else:
                        if engine == 'pi' and not (checkpoint and checkpoint.get('started')):
                            run([mise, 'install'], cwd=target, env=env)
                        run([mise, 'run', 'up'], cwd=target, env=env)
                    if stage == 'start':
                        save_progress('start', started=True)
                    else:
                        save_progress(BUNDLE_STEPS[index + 1])
            elif retry and checkpoint.get('started'):
                # The workflow finished before the app recorded registration. Start the same
                # stack again if the app stopped it, and finish registration and doctor below.
                run([mise, 'run', 'up'], cwd=target, env=env)
            else:
                args = []
                if not retry:
                    params = dict(DIR=target, NAME=name, SLUG=slug, PORT=port, ENGINE=engine, SOURCE=source,
                                  REF=ref, MISE=mise, ADMIN=admin, PASSWORD_FILE=secret,
                                  GIT_NAME=git_config('user.name', getpass.getuser()),
                                  GIT_EMAIL=git_config('user.email', getpass.getuser() + '@localhost.local'))
                    args = ['--', *[f'{k}={v}' for k, v in params.items()]]
                dagu_env = env.copy()
                dagu_options = ['--dagu-home', dagu_home or state / 'dagu']
                if attempt:
                    dagu_env = {key: value for key, value in env.items()
                                if not key.startswith('DAGU_') or key == 'DAGU_ENV_PASSTHROUGH_PREFIXES'}
                    dagu_env['DAGU_HOME'] = str(dagu_home)
                    dagu_options += ['--config', local_file(dagu_home / 'installer.yaml'), '--run-id', install_id]
                if events.on:
                    dagu_env['DAGU_LOG_FORMAT'] = 'json'

                def observe_workflow():
                    if checkpoint.get('needs_password') is False:
                        return
                    status = dagu_status(dagu_home, install_id, workflow_digest)
                    if not dagu_step_succeeded(status, 'generate'):
                        return
                    if not checkpoint.get('next'):
                        checkpoint['needs_password'] = True
                        save_progress('workflow')
                    if dagu_step_succeeded(status, 'setup'):
                        checkpoint['needs_password'] = False
                        save_progress('workflow')

                run([mise, 'exec', DAGU, '--', 'dagu', 'retry' if retry else 'start',
                     *([] if events.on else ['-q']), *dagu_options, workflow, *args], env=dagu_env,
                    progress=observe_workflow if attempt else None)
                if attempt:
                    status = dagu_status(dagu_home, install_id, workflow_digest)
                    if (not checkpoint.get('next') or not dagu_step_succeeded(status, 'generate')
                            or not dagu_step_succeeded(status, 'start') or status['status'] != 4):
                        raise ValueError(UNSAFE_RESUME)
                    save_progress('workflow', started=True)
        # Record even if doctor fails, so a partially configured project retains its identity.
        if not registry.exists() or str(target) not in registry.read_text().splitlines():
            with registry.open('a') as out:
                out.write(str(target) + '\n')
        events('phase', phase='registered')
        if engine == 'pi':
            status = subprocess.run([mise, 'exec', '--', 'pi', 'auth', 'check', '--provider', 'openai-codex', '--no-refresh'],
                                    cwd=target, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if status.returncode:
                project_shell = f'cd {shlex.quote(str(target))} && '
                command = project_shell + 'mise exec -- pi auth login openai-codex'
                doctor_command = project_shell + 'mise run doctor'
                print(msg('pi_login_help', command=command, doctor_command=doctor_command), flush=True)
        events('phase', phase='doctor')
        print(msg('checking'), flush=True)
        run([mise, 'run', 'doctor'], cwd=target, env=env)
        if checkpoint is not None:
            checkpoint['complete'] = True
            write_checkpoint(checkpoint_path, checkpoint)
        print(msg('done', folder=target, url=url, admin=admin), flush=True)


def main():
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    parser = argparse.ArgumentParser()
    parser.add_argument('--request-file', type=Path)
    parser.add_argument('--watch-stdin', action='store_true')
    args = parser.parse_args()
    if args.request_file:
        private = args.request_file
        info = private.lstat()
        if (private.name != 'request.json' or not private.parent.name.startswith('fyso-request-')
                or not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) & 0o077):
            parser.error('request-file must be a private, installer-owned temporary request')
        # Request files are private, transient handoffs, never package metadata.
        try:
            data = args.request_file.read_text(encoding='utf-8-sig')
        finally:
            args.request_file.unlink(missing_ok=True)
            try:
                args.request_file.parent.rmdir()
            except OSError:
                pass
    else:
        data = sys.stdin.readline() if args.watch_stdin else sys.stdin.read()
    if args.watch_stdin:
        # Windows keeps this pipe open while Qt owns the operation. Parent death or
        # cancellation closes it; stop only our own work, never the WSL distribution.
        def disconnected():
            sys.stdin.read()
            os.kill(os.getpid(), signal.SIGTERM)
        threading.Thread(target=disconnected, daemon=True).start()
    events = Events()
    try:
        request = json.loads(data)
        events.on = request.pop('events', False) is True
        install(request, events)
    except KeyboardInterrupt:
        events('result', outcome='cancelled', phase=events.phase)
        return 130
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        # Do not print JSON request contents or command argv (could contain user data).
        message = (str(error) if not isinstance(error, subprocess.CalledProcessError) else
                   'Installation command failed (exit %s). See the preceding step output.' % error.returncode)
        print(message, file=sys.stderr)
        # A failed command's line only points at the output above; the app shows its own.
        events('result', outcome='failed', phase=events.phase,
               **({} if isinstance(error, subprocess.CalledProcessError) else {'message': message}))
        return 1
    events('result', outcome='done', phase=events.phase)
    return 0


if __name__ == '__main__':
    sys.exit(main())
