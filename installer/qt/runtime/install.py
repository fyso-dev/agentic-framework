#!/usr/bin/env python3
"""Small Linux/WSL adapter: validate a request, then run the shared native Dagu workflow."""
import argparse
import fcntl
import getpass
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


def slug_for(name, folder, used):
    text = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode().lower()
    base = re.sub('[^a-z0-9]+', '-', text).strip('-')
    if not base or not base[0].isalpha():
        base = 'fyso-' + base
    base = base[:31].rstrip('-')
    if len(base) < 2:
        base += '-project'
    slug, n = base, 1
    while slug in used or (folder / slug).exists():
        n += 1
        suffix = f'-{n}'
        slug = base[:31-len(suffix)] + suffix
    return slug


def inventory(folder, registry):
    paths = list(folder.glob('*/.copier-answers.yml'))
    if registry.exists():
        paths += [Path(p) / '.copier-answers.yml' for p in registry.read_text().splitlines()]
    records = []
    for p in paths:
        if p.is_file():
            records.append(dict(re.findall(r"^(project_slug|port_base):\s*['\"]?([a-z0-9-]+)['\"]?\s*$", p.read_text(), re.M)))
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


def install(request, events=None):
    events = events or Events()
    lang = 'en' if request.get('lang') == 'en' else 'es'
    copy = json.loads((RES / 'locales' / f'{lang}.json').read_text())
    def msg(key, **args):
        return copy[key].format(**args)
    def run(args, **kwargs):
        kwargs.setdefault('cwd', state)
        child = subprocess.Popen([str(a) for a in args], start_new_session=True, **kwargs)
        try:
            code = child.wait()
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
            raise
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
    folder = folder.resolve()
    if request.get('wsl') and re.match(r'^/mnt/[a-zA-Z](?:/|$)', str(folder)):
        raise ValueError(msg('linux_folder'))
    folder.mkdir(parents=True, exist_ok=True)
    state = Path(os.environ.get('XDG_STATE_HOME', str(Path.home() / '.local/state'))) / state_name / 'installer'
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    state.chmod(0o700)
    with (state / 'lock').open('w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(msg('busy')) from None
        registry = state.parent / 'projects.txt'
        records = inventory(folder, registry)
        port = int(request.get('port') or next((p for p in range(first, end, 20) if free_block(p, records, request.get('excluded_ports', []))), 0))
        if not free_block(port, records, request.get('excluded_ports', [])):
            raise ValueError(msg('port_busy', port=port))
        used = {r.get('project_slug') for r in records}
        used.update(p.name[5:].rsplit('-', 1)[0] for p in Path('/tmp').glob('fyso-*-*.sock'))
        slug = slug_for(name, folder, used)
        target = folder / slug
        url = f'http://panel.{slug}-{port}.localhost:{port}'
        events('target', folder=str(target), slug=slug, port=port, url=url)
        print(msg('installing', name=name, folder=target), flush=True)
        env = {**os.environ, 'MISE_YES': '1', 'SHELL': '/bin/bash'}
        source = request.get('source', 'gh:fyso-dev/agentic-framework')
        bundle_dir = env.get('FYSO_RUNTIME_BUNDLE')
        if bundle_dir:
            bundle = Path(bundle_dir)
            manifest = json.loads((bundle / 'runtime.json').read_text(encoding='utf-8-sig'))
            bundled_mise = bundle / manifest['mise']
            mise = shutil.which('mise') or str(Path.home() / '.local/bin/mise')
            if not Path(mise).is_file():
                Path(mise).parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(dir=Path(mise).parent) as staging:
                    prepared = Path(staging) / 'mise'
                    shutil.copy2(bundled_mise, prepared)
                    os.replace(prepared, mise)
            env['PATH'] = str(Path(mise).parent) + os.pathsep + env.get('PATH', '')
            runtime_python = str(bundle / manifest['python']['executable'])
            runtime_helper = str(RES / 'runtime.py')
            run([runtime_python, runtime_helper, 'link', bundle, mise], env=env)
        else:
            mise = shutil.which('mise') or str(Path.home() / '.local/bin/mise')
            if not Path(mise).is_file():
                run(['bash', RES / 'mise-bootstrap.sh', '--version'], env={**env, 'MISE_INSTALL_PATH': mise})
            env['PATH'] = str(Path(mise).parent) + os.pathsep + env.get('PATH', '')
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
        with tempfile.TemporaryDirectory(prefix='password-', dir=state) as private:
            secret = Path(private) / 'initial-password'
            fd = os.open(secret, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w') as out:
                out.write(password + '\n')
            def git_config(key, fallback):
                return subprocess.run(['git', 'config', key], capture_output=True, text=True).stdout.strip() or fallback
            events('phase', phase='workflow')
            if bundle_dir:
                def step(name):
                    if events.on:
                        print(json.dumps({'msg': 'Step started', 'step': name}), flush=True)

                step('generate')
                prepare = [runtime_python, runtime_helper]
                run([*prepare, 'copy', bundle, source, target, f'project_name={name}', f'project_slug={slug}',
                     f'port_base={port}', f'engine={engine}', f'admin_user={admin}'], env=env)
                run([mise, 'trust'], cwd=target, env=env)
                step('setup')
                run([*prepare, 'web-auth', bundle, target, mise], env=env)
                run([mise, 'run', 'setup'], cwd=target, env={**env, 'FYSO_INITIAL_PASSWORD_FILE': str(secret), 'MISE_TASK_RUN_AUTO_INSTALL': 'false',
                                                                      'FYSO_FRAMEWORK_PYTHON': runtime_python})
                run(['git', 'init', '-q', '-b', 'main'], cwd=target, env=env)
                for key, fallback in [('user.name', getpass.getuser()), ('user.email', getpass.getuser() + '@localhost.local')]:
                    existing = subprocess.run(['git', 'config', key], cwd=target, env=env, stdout=subprocess.DEVNULL).returncode == 0
                    if not existing:
                        run(['git', 'config', key, fallback], cwd=target, env=env)
                run(['git', 'add', '.'], cwd=target, env=env)
                run(['git', 'commit', '-q', '-m', 'chore: initialize Fyso project'], cwd=target, env=env)
                step('start')
                if engine == 'pi':
                    run([mise, 'install'], cwd=target, env=env)
                run([mise, 'run', 'up'], cwd=target, env=env)
            else:
                params = dict(DIR=target, NAME=name, SLUG=slug, PORT=port, ENGINE=engine, SOURCE=source,
                              REF=request.get('ref', 'main'), MISE=mise, ADMIN=admin, PASSWORD_FILE=secret,
                              GIT_NAME=git_config('user.name', getpass.getuser()),
                              GIT_EMAIL=git_config('user.email', getpass.getuser() + '@localhost.local'))
                run([mise, 'exec', DAGU, '--', 'dagu', 'start', *([] if events.on else ['-q']), '--dagu-home', state / 'dagu',
                     RES / 'fyso-install.yaml', '--', *[f'{k}={v}' for k, v in params.items()]],
                    env={**env, 'DAGU_LOG_FORMAT': 'json'} if events.on else env)
        # Record even if doctor fails, so a partially configured project retains its identity.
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
