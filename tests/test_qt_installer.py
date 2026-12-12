"""Isolated contract checks: native Qt metadata, Linux/Dagu handoff and Windows adapter."""
import importlib.util
import contextlib
import io
import json
import os
import re
from pathlib import Path
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
import xml.etree.ElementTree as ET
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / 'installer/qt/runtime'
spec = importlib.util.spec_from_file_location('qt_install', RUNTIME / 'install.py')
installer = importlib.util.module_from_spec(spec); spec.loader.exec_module(installer)


class Contracts(unittest.TestCase):
    def test_locale_parity_and_metadata(self):
        es = json.loads((ROOT / 'installer/qt/locales/es.json').read_text())
        en = json.loads((ROOT / 'installer/qt/locales/en.json').read_text())
        self.assertEqual(es.keys(), en.keys())
        for p in [ROOT/'installer/qt/config/config.xml',ROOT/'installer/qt/meta/package.xml',ROOT/'installer/qt/meta/project.ui']:
            ET.parse(p)

    def test_slug_uniqueness_including_31_character_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp); name='a'*31
            (folder/name).mkdir()
            self.assertEqual(installer.slug_for(name,folder,{name[:-2]+'-2'}),name[:-2]+'-3')
            self.assertRegex(installer.slug_for('123 ó !!',folder,set()),r'^[a-z][a-z0-9-]{1,30}$')

    def test_extension_ports_are_reserved_too(self):
        with socket.socket() as listener:
            listener.bind(('0.0.0.0',0))
            port=listener.getsockname()[1]
            base=port-port%10-10
            self.assertFalse(installer.free_block(base,[]))
        self.assertFalse(installer.free_block(8400,[{'port_base':'8400'}]))
        self.assertFalse(installer.free_block(65530,[]))
        self.assertFalse(installer.free_block(8400,[],[8414]))
        self.assertFalse(installer.free_block(8400,[{'port_base':'8410'}]))

    def test_inventory_retains_stopped_projects_and_ignores_removed_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); p=root/'elsewhere'; p.mkdir()
            (p/'.copier-answers.yml').write_text("project_slug: 'my-project'\nport_base: 8420\n")
            registry=root/'registry';registry.write_text(str(p)+'\n'+str(root/'removed')+'\n')
            self.assertEqual(installer.inventory(root/'parent',registry),[{'project_slug':'my-project','port_base':'8420'}])


class Handoff(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.bin=self.root/'bin';self.bin.mkdir()
        for tool in ['lsof','rsync']:
            (self.bin/tool).write_text('#!/bin/sh\nexit 0\n');(self.bin/tool).chmod(0o755)
        mise=self.bin/'mise'
        mise.write_text('''#!/usr/bin/env python3
import json,os,sys,pathlib,stat
args=sys.argv[1:]
with open(os.environ['COMMAND_LOG'],'a') as out:out.write(json.dumps(args)+'\\n')
if 'dagu' in args and os.environ.get('FYSO_TEST_DAGU'):
 dagu=os.environ['FYSO_TEST_DAGU']
 os.execv(dagu, [dagu,*args[args.index('dagu')+1:]])
if 'dagu' in args and 'start' in args:
 p=dict(a.split('=',1) for a in args[args.index('--',args.index('start'))+1:])
 secret=pathlib.Path(p['PASSWORD_FILE'])
 assert stat.S_IMODE(secret.stat().st_mode)==0o600
 assert secret.read_text().strip()==os.environ['EXPECTED_PASSWORD']
 pathlib.Path(os.environ['SECRET_PATH']).write_text(str(secret))
 if os.environ.get('HOLD_STEP'):
  import time;time.sleep(30)
 dest=pathlib.Path(p['DIR']);dest.mkdir()
 (dest/'.copier-answers.yml').write_text('project_slug: '+p['SLUG']+'\\nport_base: '+p['PORT']+'\\n')
 if os.environ.get('FAIL_STEP')=='dagu':sys.exit(1)
if 'setup' in args and os.environ.get('FYSO_RUNTIME_BUNDLE'):
 secret=pathlib.Path(os.environ['FYSO_INITIAL_PASSWORD_FILE'])
 assert stat.S_IMODE(secret.stat().st_mode)==0o600
 assert secret.read_text().strip()==os.environ['EXPECTED_PASSWORD']
 pathlib.Path(os.environ['SECRET_PATH']).write_text(str(secret))
if any(step in args for step in ('setup','trust','up')) and os.environ.get('FAIL_STEP') in args:sys.exit(1)
if 'doctor' in args and os.environ.get('FAIL_STEP')=='doctor':sys.exit(1)
if 'auth' in args and 'check' in args and os.environ.get('PI_SIGNED_OUT'):sys.exit(1)
''');mise.chmod(0o755)
        self.env={**os.environ,'PATH':str(self.bin)+os.pathsep+os.environ['PATH'],
                  'XDG_STATE_HOME':str(self.root/'state'),'HOME':str(self.root/'home'),
                  'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':os.devnull,'LOGNAME':'fixture',
                  'COMMAND_LOG':str(self.root/'commands'),'SECRET_PATH':str(self.root/'secret-path'),
                  'EXPECTED_PASSWORD':'quotes\'" $() and unicode ñ'}
        self.env.pop('FYSO_TEST_DAGU', None)
        self.request={'name':'Test project','folder':str(self.root/'projects'),'engine':'codex',
                      'admin':'tester','password':self.env['EXPECTED_PASSWORD'],'source':str(self.root/'template')}
        self.copy=json.loads((ROOT/'installer/qt/locales/en.json').read_text())
        self.locale_dir=self.root/'assets/locales';self.locale_dir.mkdir(parents=True)
        for lang in ['es','en']:shutil.copy(ROOT/f'installer/qt/locales/{lang}.json',self.locale_dir)

    def tearDown(self):self.tmp.cleanup()

    def run_install(self,fail=None,events=None):
        if fail:self.env['FAIL_STEP']=fail
        with patch.dict(os.environ,self.env,clear=True),patch.object(installer,'RES',self.root/'assets'):
            installer.install(dict(self.request),events)

    def test_local_password_is_required_and_validated_before_installation(self):
        for password in ['', 'short', 'a' * 73]:
            with self.subTest(length=len(password)):
                self.request['password'] = password
                with self.assertRaises(ValueError):
                    self.run_install()
                self.assertFalse((self.root/'commands').exists())

    def test_secret_is_private_ephemeral_and_never_a_dagu_parameter(self):
        self.run_install()
        commands=(self.root/'commands').read_text()
        self.assertNotIn(self.request['password'],commands)
        self.assertIn('PASSWORD_FILE=',commands)
        self.assertFalse(Path((self.root/'secret-path').read_text()).exists())
        self.assertIn('doctor',commands)
        self.assertIn('test-project',(self.root/'state/fyso/projects.txt').read_text())

    def test_pi_engine_is_passed_to_generated_project(self):
        self.request['engine'] = 'pi'
        self.run_install()
        self.assertIn('ENGINE=pi',(self.root/'commands').read_text())

    def test_signed_out_pi_shows_a_project_specific_login_command(self):
        import contextlib
        import io
        self.request['engine'] = 'pi'; self.env['PI_SIGNED_OUT'] = '1'
        output = io.StringIO()
        with contextlib.redirect_stdout(output): self.run_install()
        self.assertIn('pi auth login openai-codex', output.getvalue())
        self.assertIn('test-project', output.getvalue())
        self.assertNotIn(self.request['password'], output.getvalue())

    def test_failed_dagu_removes_password_and_does_not_claim_success(self):
        with self.assertRaises(subprocess.CalledProcessError):self.run_install('dagu')
        self.assertFalse(Path((self.root/'secret-path').read_text()).exists())
        self.assertNotIn('doctor',(self.root/'commands').read_text())

    def test_doctor_failure_preserves_project_and_reserves_identity(self):
        with self.assertRaises(subprocess.CalledProcessError):self.run_install('doctor')
        self.assertTrue((self.root/'projects/test-project').exists())
        self.assertIn('test-project',(self.root/'state/fyso/projects.txt').read_text())

    def test_canary_request_uses_its_port_range_and_state_folder(self):
        # D114: a canary desktop app's environments get blocks from its own range, and its
        # projects.txt is its own, so the stable app never imports them (and vice versa).
        self.request.update(port_range=[10400, 11900], state='fyso-canary')
        self.run_install()
        port=int(re.findall(r'PORT=([0-9]+)',(self.root/'commands').read_text())[0])
        self.assertTrue(10400<=port<11900 and port%20==0)
        self.assertIn('test-project',(self.root/'state/fyso-canary/projects.txt').read_text())
        self.assertFalse((self.root/'state/fyso').exists())

    def test_a_block_with_a_port_in_use_is_skipped(self):
        with socket.socket() as listener:
            try:listener.bind(('127.0.0.1',10405));listener.listen()
            except OSError:self.skipTest('port 10405 is busy on this machine')
            self.request.update(port_range=[10400, 10460])
            self.run_install()
        port=int(re.findall(r'PORT=([0-9]+)',(self.root/'commands').read_text())[0])
        self.assertGreaterEqual(port,10420)

    def test_an_invalid_port_range_or_state_is_refused(self):
        for bad in [{'port_range':[10400]},{'port_range':[9900,8400]},{'port_range':['8400','9900']},
                    {'port_range':[10405,11900]},{'state':'../x'},{'state':'other'}]:
            self.request=dict(self.request,**bad)
            with self.assertRaises(ValueError):self.run_install()
            self.request.pop('port_range',None);self.request.pop('state',None)

    def test_repeated_installs_get_distinct_directories_and_ports(self):
        self.run_install();self.run_install()
        self.assertTrue((self.root/'projects/test-project-2').exists())
        ports=re.findall(r'PORT=([0-9]+)',(self.root/'commands').read_text())
        self.assertEqual(len(ports),2);self.assertNotEqual(ports[0],ports[1])

    def test_windows_control_pipe_eof_cancels_only_installer_work_and_cleans_secret(self):
        self.env['HOLD_STEP']='1'
        shutil.copy(RUNTIME/'install.py',self.root/'assets/install.py')
        child=subprocess.Popen([sys.executable,str(self.root/'assets/install.py'),'--watch-stdin'],
                               env=self.env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            child.stdin.write(json.dumps(self.request)+'\n');child.stdin.flush()
            deadline=time.monotonic()+10
            while not (self.root/'secret-path').exists() and child.poll() is None and time.monotonic()<deadline:
                time.sleep(.05)
            self.assertTrue((self.root/'secret-path').exists())
            secret=Path((self.root/'secret-path').read_text())
            child.stdin.close()
            child.wait(timeout=10)
            self.assertEqual(child.returncode,130)
            self.assertFalse(secret.exists())
        finally:
            if child.poll() is None:child.kill();child.wait()
            child.stdout.close();child.stderr.close()

    def test_default_output_has_no_events_and_keeps_dagu_quiet(self):
        import contextlib
        import io
        output = io.StringIO()
        with contextlib.redirect_stdout(output): self.run_install()
        self.assertNotIn('"fyso"', output.getvalue())
        dagu = [json.loads(l) for l in (self.root/'commands').read_text().splitlines() if '"dagu"' in l]
        self.assertIn('-q', dagu[0])

    def test_events_report_target_phases_and_result_without_the_password(self):
        shutil.copy(RUNTIME/'install.py',self.root/'assets/install.py')
        self.env['FAIL_STEP']='doctor'
        r=subprocess.run([sys.executable,str(self.root/'assets/install.py')],input=json.dumps({**self.request,'events':True}),
                         env=self.env,capture_output=True,text=True)
        self.assertEqual(r.returncode,1)
        events=[json.loads(l) for l in r.stdout.splitlines() if l.startswith('{"fyso"')]
        self.assertEqual([e['fyso'] for e in events],['target','phase','phase','phase','result'])
        target=events[0]
        self.assertEqual(target['folder'],str((self.root/'projects/test-project').resolve()))
        self.assertEqual((target['slug'],target['url']),('test-project',f"http://panel.test-project-{target['port']}.localhost:{target['port']}"))
        self.assertEqual([e.get('phase') for e in events[1:4]],['workflow','registered','doctor'])
        self.assertEqual((events[4]['outcome'],events[4]['phase']),('failed','doctor'))
        self.assertNotIn('message',events[4],'a failed command has no message worth showing')
        self.assertNotIn(self.request['password'],r.stdout+r.stderr)
        dagu=[json.loads(l) for l in (self.root/'commands').read_text().splitlines() if '"dagu"' in l]
        self.assertNotIn('-q',dagu[0])

    def test_request_file_is_consumed_on_validation_failure(self):
        private=self.root/'fyso-request-test';private.mkdir()
        request=private/'request.json';request.write_text('{"name":"", "password":"test"}');request.chmod(0o600)
        r=subprocess.run([sys.executable,str(RUNTIME/'install.py'),'--request-file',str(request)],env=self.env,capture_output=True,text=True)
        self.assertEqual(r.returncode,1);self.assertFalse(request.exists());self.assertNotIn('"password"',r.stderr)

    def bundle_fixture(self):
        bundle = self.root / 'bundle'
        bundle.mkdir()
        self.env.update(FYSO_RUNTIME_BUNDLE=str(bundle))
        self.request.update(install_id=str(uuid.uuid4()), port=12000)
        (bundle / 'runtime.json').write_text(json.dumps({'mise': 'mise', 'python': {'executable': sys.executable}}))
        (self.root / 'assets/runtime.py').write_text('''
import json, os, sys
from pathlib import Path
action, bundle, *arguments = sys.argv[1:]
with open(os.environ['COMMAND_LOG'], 'a') as out:
    print(json.dumps([action]), file=out)
if action == os.environ.get('FAIL_STEP'):
    sys.exit(1)
if action == 'copy':
    source, project, *answers = arguments
    target = Path(project)
    target.mkdir()
    values = dict(answer.split('=', 1) for answer in answers)
    (target / '.copier-answers.yml').write_text(''.join(f'{key}: {values[key]}\\n' for key in ('project_slug','port_base','engine')))
    (target / 'mise.toml').write_text('# fixture config\\n')
''')
        return bundle

    def capture_attempt(self, fail=None):
        output = io.StringIO()
        self.env.pop('FAIL_STEP', None)
        with contextlib.redirect_stdout(output):
            if fail:
                with self.assertRaises(subprocess.CalledProcessError):
                    self.run_install(fail, installer.Events(True))
            else:
                self.run_install(events=installer.Events(True))
        self.assertNotIn(self.request['password'], output.getvalue())
        return [json.loads(line) for line in output.getvalue().splitlines() if line.startswith('{"fyso"')]

    def set_resume(self, event):
        self.assertEqual(event['fyso'], 'checkpoint')
        self.assertEqual(event['id'], self.request['install_id'])
        self.request['resume'] = {key: event[key] for key in ('id', 'mode', 'next')}
        self.request['resume']['slug'] = 'test-project'

    def test_bundle_resumes_the_next_stage_and_registers_exactly_once(self):
        self.bundle_fixture()
        target = self.root / 'projects/test-project'
        attempt = self.root / 'state/fyso/installer/attempts' / self.request['install_id']
        with patch.object(installer, 'free_block', return_value=True):
            events = self.capture_attempt('web-auth')
            self.assertEqual([event['next'] for event in events if event['fyso'] == 'checkpoint'], ['trust', 'web_auth'])
            original = target.stat().st_ino
            self.set_resume(events[-1])
            self.assertEqual(self.request['resume']['mode'], 'bundle')
            events = self.capture_attempt('setup')
            self.assertEqual(events[-1]['next'], 'setup')
            self.set_resume(events[-1])
            self.request['password'] = self.env['EXPECTED_PASSWORD'] = 'fresh fixture password'
            events = self.capture_attempt('up')
            self.assertEqual([event['next'] for event in events if event['fyso'] == 'checkpoint'], ['setup', 'git', 'start'])
            self.set_resume(events[-1])
            self.capture_attempt('doctor')
            events = self.capture_attempt()
            with self.assertRaisesRegex(ValueError, 'checkpoint'):
                self.run_install()
        self.assertEqual([event['phase'] for event in events if event['fyso'] == 'phase'], ['workflow', 'registered', 'doctor'])
        self.assertEqual(target.stat().st_ino, original)
        self.assertEqual((self.root / 'state/fyso/projects.txt').read_text().splitlines(), [str(target.resolve())])
        calls = [json.loads(line) for line in (self.root / 'commands').read_text().splitlines()]
        self.assertEqual(calls.count(['copy']), 1)
        self.assertEqual(calls.count(['trust']), 1)
        self.assertEqual(calls.count(['web-auth']), 2)
        self.assertEqual(calls.count(['run', 'setup']), 2)
        self.assertEqual(calls.count(['run', 'up']), 3)
        self.assertFalse((attempt / 'initial-password').exists())
        self.assertNotIn(self.request['password'], (attempt / 'checkpoint.json').read_text())
        self.assertEqual(stat.S_IMODE((attempt / 'checkpoint.json').stat().st_mode), 0o600)

    def test_resume_refuses_mismatched_or_unsafe_bundle_before_commands(self):
        bundle = self.bundle_fixture()
        with patch.object(installer, 'free_block', return_value=True):
            self.set_resume(self.capture_attempt('trust')[-1])
        self.env.pop('FAIL_STEP')
        valid = self.request.copy()
        commands = (self.root / 'commands').read_text()
        for request in ({**valid, 'port': 12020}, {**valid, 'engine': 'pi'},
                        {**valid, 'folder': str(self.root / 'other')},
                        {**valid, 'resume': {**valid['resume'], 'mode': 'dagu'}},
                        {**valid, 'resume': {**valid['resume'], 'next': 'setup'}},
                        {**valid, 'install_id': str(uuid.uuid4())},
                        {**valid, 'resume': {**valid['resume'], 'slug': '../test-project'}}):
            with self.subTest(request={key: val for key, val in request.items() if key != 'password'}):
                self.request = request
                with self.assertRaises((ValueError, FileNotFoundError)):
                    self.run_install()
        self.request = valid
        target = self.root / 'projects/test-project'
        real_target = target.with_name('moved')
        target.rename(real_target)
        target.symlink_to(real_target, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'checkpoint'):
            self.run_install()
        target.unlink()
        real_target.rename(target)
        other = target.with_name('other-project')
        other.mkdir()
        (other / '.copier-answers.yml').write_text('project_slug: other-project\nport_base: 12010\n')
        with self.assertRaisesRegex(ValueError, '12000'):
            self.run_install()
        shutil.rmtree(other)
        manifest = bundle / 'runtime.json'
        manifest.write_text(manifest.read_text() + '\n')
        with self.assertRaisesRegex(ValueError, 'checkpoint'):
            self.run_install()
        self.assertEqual((self.root / 'commands').read_text(), commands)
        self.assertFalse((self.root / 'other').exists())

    @unittest.skipUnless(os.environ.get('FYSO_TEST_DAGU'), 'pinned Dagu and private Unix sockets required')
    def test_real_dagu_retries_same_run_and_password_path_without_regeneration(self):
        dagu = os.environ['FYSO_TEST_DAGU']
        self.assertEqual(subprocess.check_output([dagu, 'version'], text=True).strip(), '2.24.0')
        self.env.update(FYSO_TEST_DAGU=dagu, DAGU_ENV_PASSTHROUGH_PREFIXES='FYSO_TEST_',
                        FYSO_TEST_EXPECT='corrected fixture password')
        self.request.update(install_id=str(uuid.uuid4()), port=12000)
        workflow = self.root / 'assets/fyso-install.yaml'
        workflow.write_text('''type: graph
shell: bash
params:
  - DIR: ""
  - NAME: ""
  - SLUG: ""
  - PORT: ""
  - ENGINE: ""
  - SOURCE: ""
  - REF: ""
  - MISE: ""
  - ADMIN: ""
  - PASSWORD_FILE: ""
  - GIT_NAME: ""
  - GIT_EMAIL: ""
steps:
  - id: generate
    run: >-
      mkdir "$DIR" &&
      printf 'project_slug: %s\\nport_base: %s\\nengine: %s\\n' "$SLUG" "$PORT" "$ENGINE" > "$DIR/.copier-answers.yml" &&
      touch "$DIR/mise.toml" && printf 'generated\\n' >> "$DIR/steps"
  - id: tool_fixture
    run: printf 'tool\\n' >> "$DIR/../tool-steps"
    depends: [generate]
  - id: setup
    run: >-
      test "$(cat "$PASSWORD_FILE")" = "$FYSO_TEST_EXPECT" && printf 'setup\\n' >> "$DIR/steps"
    depends: [generate, tool_fixture]
  - id: start
    run: test -e "$DIR/allow-start" && printf 'start\\n' >> "$DIR/steps"
    depends: [setup]
''')
        first = self.capture_attempt('setup')[-1]
        self.assertIs(first['needs_password'], True)
        self.set_resume(first)
        self.assertEqual(self.request['resume']['mode'], 'dagu')
        self.assertEqual(self.request['resume']['next'], 'workflow')
        attempt = self.root / 'state/fyso/installer/attempts' / self.request['install_id']
        self.assertFalse((attempt / 'initial-password').exists())
        self.request['password'] = self.env['FYSO_TEST_EXPECT']
        stopped = self.capture_attempt('start')
        self.assertEqual([event['needs_password'] for event in stopped if event['fyso'] == 'checkpoint'], [True, False])
        self.set_resume(stopped[-1])
        self.assertFalse((attempt / 'initial-password').exists())
        target = self.root / 'projects/test-project'
        (target / 'allow-start').touch()
        self.request['password'] = 'unused fixture password'
        events = self.capture_attempt()
        self.assertFalse((attempt / 'initial-password').exists())
        self.assertEqual([event['needs_password'] for event in events if event['fyso'] == 'checkpoint'], [False])
        self.assertEqual([event['phase'] for event in events if event['fyso'] == 'phase'], ['workflow', 'registered', 'doctor'])
        self.assertEqual((target / 'steps').read_text().splitlines(), ['generated', 'setup', 'start'])
        self.assertEqual((target.parent / 'tool-steps').read_text().splitlines(), ['tool'])
        calls = [json.loads(line) for line in (self.root / 'commands').read_text().splitlines()]
        start, *retries = [call for call in calls if 'dagu' in call]
        self.assertIn('start', start)
        self.assertEqual(len(retries), 2)
        for retry in retries:
            self.assertIn('retry', retry)
            self.assertEqual(retry[retry.index('--run-id') + 1], self.request['install_id'])
        self.assertNotIn(self.request['password'], (self.root / 'commands').read_text())


if __name__=='__main__':unittest.main()
