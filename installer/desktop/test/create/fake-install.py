#!/usr/bin/env python3
"""Stands in for installer/qt/runtime/install.py: same arguments, stdin and events.

FAKE_MODE: done | fail-doctor | fail-workflow | hold | hold-early | refuse. FAKE_RECORD gets what this
process was given (argv, environment, and facts about the request, never the password).
"""
import json, os, signal, sys, threading, time
from pathlib import Path

request = json.loads(sys.stdin.readline())
mode = os.environ.get('FAKE_MODE', 'done')
password = request.pop('password', '')
Path(os.environ['FAKE_RECORD']).write_text(json.dumps({
    'argv': sys.argv, 'env': dict(os.environ), 'request': request, 'password_length': len(password)}))

cancelled = threading.Event()
def watch():
    sys.stdin.read()
    cancelled.set()
threading.Thread(target=watch, daemon=True).start()

def event(kind, **data):
    print(json.dumps({'fyso': kind, **data}), flush=True)

if mode == 'refuse':
    print('A Fyso installer is already open. Finish or close it first.', file=sys.stderr)
    event('result', outcome='failed', phase='prepare', message='A Fyso installer is already open. Finish or close it first.')
    sys.exit(1)
target = Path(request['folder']).resolve() / 'fake-project'
port = request.get('port') or 8600
event('target', folder=str(target), slug='fake-project', port=port, url=f'http://panel.fake-project-{port}.localhost:{port}')
print('Installing', request['name'], flush=True)
if mode == 'hold-early':  # cancelled while preparing, before the workflow creates the folder
    cancelled.wait(20)
    event('result', outcome='cancelled', phase='prepare')
    sys.exit(130)
if request.get('resume'):
    assert target.is_dir() and request['resume']['slug'] == target.name
    assert request['install_id'] == request['resume']['id']
    if mode == 'checkpoint':
        mode = 'done'
    if mode == 'false-success':
        sys.exit(0)
else:
    target.mkdir(parents=True)
    (target / '.copier-answers.yml').write_text(f'project_slug: fake-project\nport_base: {port}\nengine: {request["engine"]}\nproject_name: {request["name"]}\n')
    (target / 'mise.toml').write_text('')
event('phase', phase='workflow')
if not request.get('resume'):
    print(json.dumps({'msg': 'Step started', 'step': 'generate'}), file=sys.stderr, flush=True)
print(json.dumps({'msg': 'Step started', 'step': 'tool_node'}), file=sys.stderr, flush=True)
if mode == 'hold':
    cancelled.wait(20)
    event('result', outcome='cancelled', phase='workflow')
    sys.exit(130)
if mode in ['checkpoint', 'wrong-id', 'after-setup']:
    event('checkpoint', id=request['install_id'] if mode != 'wrong-id' else '00000000-0000-4000-8000-000000000000',
          mode='bundle' if mode == 'after-setup' else 'dagu', next='start' if mode == 'after-setup' else 'workflow')
if mode in ['fail-workflow', 'checkpoint', 'wrong-id', 'after-setup']:
    print('├─tool_node (0s) [failed]', flush=True)
    event('result', outcome='failed', phase='workflow', message='Installation command failed (exit 1). See the preceding step output.')
    sys.exit(1)
state = Path(os.environ['XDG_STATE_HOME']) / 'fyso'
state.mkdir(parents=True, exist_ok=True)
with (state / 'projects.txt').open('a') as out:
    out.write(str(target) + '\n')
event('phase', phase='registered')
event('phase', phase='doctor')
if mode == 'fail-doctor':  # what doctor prints on an account with no coding engine signed in
    for line in ['[doctor] $ framework/scripts/doctor.sh', 'Tools', '  ✓ dagu', 'Logins',
                 "  ✗ claude is not signed in but project/bots/team.yaml uses it: sign in, or move those bots to a signed-in engine",
                 '  ! codex is not signed in (optional: no bot uses it)',
                 "  ✗ no coding engine is signed in: run 'claude' and /login, 'codex login --device-auth', or 'pi auth login openai-codex'",
                 '2 check(s) failed.']:
        print(line, flush=True)
    event('result', outcome='failed', phase='doctor', message='Installation command failed (exit 1). See the preceding step output.')
    sys.exit(1)
event('result', outcome='done', phase='doctor')
