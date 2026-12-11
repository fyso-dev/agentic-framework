"""framework-replace.py's file replacement, without Copier."""
import importlib.util
import shutil
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('framework_replace', ROOT / 'template/framework/scripts/framework-replace.py')
framework_replace = importlib.util.module_from_spec(spec)
spec.loader.exec_module(framework_replace)


class FrameworkReplace(unittest.TestCase):
    def test_target_tree_wins_over_local_files_dirs_and_rej(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            for name, text in {'framework/guides/readme.md': 'guide v2\n', 'framework/a.md': 'a v2\n'}.items():
                (rendered / name).parent.mkdir(parents=True, exist_ok=True)
                (rendered / name).write_text(text)
            (dst / 'framework').mkdir(parents=True)
            # A local file where the target has a folder, a diverged file, a stale tracked file and a .rej.
            (dst / 'framework/guides').write_text('a file\n')
            (dst / 'framework/a.md').write_text('a local\n')
            (dst / 'framework/gone.md').write_text('gone\n')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            subprocess.run(['git', 'add', '-A'], cwd=dst, check=True)
            (dst / 'framework/a.md.rej').write_text('rejected hunk\n')
            owned = framework_replace.replace(rendered, dst)
            self.assertEqual(owned, {'framework/guides/readme.md', 'framework/a.md'})
            self.assertEqual((dst / 'framework/guides/readme.md').read_text(), 'guide v2\n')
            self.assertEqual((dst / 'framework/a.md').read_text(), 'a v2\n')
            self.assertFalse((dst / 'framework/gone.md').exists())
            self.assertFalse((dst / 'framework/a.md.rej').exists())
            staged = subprocess.run(['git', 'ls-files', 'framework'], cwd=dst, check=True, capture_output=True, text=True).stdout.split()
            self.assertEqual(sorted(staged), ['framework/a.md', 'framework/guides/readme.md'])

    def test_a_linked_folder_is_replaced_without_touching_what_it_points_to(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            (rendered / 'framework/docs').mkdir(parents=True)
            (rendered / 'framework/docs/readme.md').write_text('readme v2\n')
            (dst / 'project/docs').mkdir(parents=True)
            (dst / 'project/docs/readme.md').write_text('project readme\n')
            (dst / 'framework').mkdir()
            (dst / 'framework/docs').symlink_to('../project/docs')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            subprocess.run(['git', 'add', '-A'], cwd=dst, check=True)
            framework_replace.replace(rendered, dst)
            self.assertFalse((dst / 'framework/docs').is_symlink())
            self.assertEqual((dst / 'framework/docs/readme.md').read_text(), 'readme v2\n')
            self.assertEqual((dst / 'project/docs/readme.md').read_text(), 'project readme\n')

    def test_stale_files_go_before_a_target_link_is_installed(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            (rendered / 'framework').mkdir(parents=True)
            (rendered / 'framework/docs').symlink_to('../project/docs')
            (dst / 'framework/docs').mkdir(parents=True)
            (dst / 'framework/docs/readme.md').write_text('old framework readme\n')
            (dst / 'project/docs').mkdir(parents=True)
            (dst / 'project/docs/readme.md').write_text('project readme\n')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            subprocess.run(['git', 'add', '-A'], cwd=dst, check=True)
            framework_replace.replace(rendered, dst)
            self.assertTrue((dst / 'framework/docs').is_symlink())
            self.assertEqual((dst / 'project/docs/readme.md').read_text(), 'project readme\n')

    def test_an_untracked_file_where_the_target_has_a_folder_is_kept_and_removed(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            checkout = Path(tmp, 'project')
            (checkout / 'framework').mkdir(parents=True)
            (checkout / 'framework/keep.md').write_text('keep\n')
            env = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid']
            subprocess.run(['git', 'init', '-q'], cwd=checkout, check=True)
            subprocess.run(['git', 'add', '-A'], cwd=checkout, check=True)
            subprocess.run(['git', *env, 'commit', '-qm', 'base'], cwd=checkout, check=True)
            worktree = Path(tmp, 'worktree')
            subprocess.run(['git', 'worktree', 'add', '-q', '--detach', str(worktree)], cwd=checkout, check=True)
            (checkout / 'framework/docs').write_text('a local file\n')
            framework_replace.discard_in_checkout(worktree, {'framework/docs/readme.md', 'framework/keep.md'})
            self.assertFalse((checkout / 'framework/docs').exists())
            [kept] = list((checkout / '.data/framework-edits').iterdir())
            self.assertEqual((kept / 'untracked/framework/docs').read_text(), 'a local file\n')

    def test_staged_edits_and_a_folder_over_a_tracked_file_are_kept(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            checkout = Path(tmp, 'project')
            (checkout / 'framework').mkdir(parents=True)
            (checkout / 'framework/a.md').write_text('a\n')
            (checkout / 'framework/docs').write_text('a tracked file\n')
            env = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid']
            subprocess.run(['git', 'init', '-q'], cwd=checkout, check=True)
            subprocess.run(['git', 'add', '-A'], cwd=checkout, check=True)
            subprocess.run(['git', *env, 'commit', '-qm', 'base'], cwd=checkout, check=True)
            worktree = Path(tmp, 'worktree')
            subprocess.run(['git', 'worktree', 'add', '-q', '--detach', str(worktree)], cwd=checkout, check=True)
            # Staged content that the working tree no longer has, and a folder over a tracked file.
            (checkout / 'framework/a.md').write_text('staged only\n')
            subprocess.run(['git', 'add', 'framework/a.md'], cwd=checkout, check=True)
            (checkout / 'framework/a.md').write_text('a\n')
            (checkout / 'framework/docs').unlink()
            (checkout / 'framework/docs').mkdir()
            (checkout / 'framework/docs/readme.md').write_text('local readme\n')
            framework_replace.discard_in_checkout(worktree, {'framework/a.md', 'framework/docs'})
            [kept] = list((checkout / '.data/framework-edits').iterdir())
            self.assertIn('+staged only', (kept / 'staged.patch').read_text())
            self.assertEqual((kept / 'untracked/framework/docs/readme.md').read_text(), 'local readme\n')
            self.assertEqual((checkout / 'framework/docs').read_text(), 'a tracked file\n')
            status = subprocess.run(['git', 'status', '--porcelain', '--', 'framework'], cwd=checkout, capture_output=True, text=True).stdout
            self.assertEqual(status, '')

    def test_a_linked_framework_root_is_never_touched(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            (rendered / 'framework').mkdir(parents=True)
            (rendered / 'framework/a.md').write_text('a v2\n')
            (dst / 'project/docs').mkdir(parents=True)
            (dst / 'project/docs/important.rej').write_text('project content\n')
            (dst / 'framework').symlink_to('project/docs')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            self.assertEqual(framework_replace.replace(rendered, dst), set())
            self.assertEqual((dst / 'project/docs/important.rej').read_text(), 'project content\n')
            self.assertFalse((dst / 'project/docs/a.md').exists())

    def test_an_ignored_link_at_a_target_file_is_never_written_through(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            (rendered / 'framework/docs').mkdir(parents=True)
            (rendered / 'framework/docs/readme.md').write_text('readme v2\n')
            (dst / 'project').mkdir(parents=True)
            (dst / 'project/notes.md').write_text('project notes\n')
            (dst / 'framework/docs').mkdir(parents=True)
            (dst / 'framework/docs/readme.md').symlink_to('../../project/notes.md')
            (dst / '.gitignore').write_text('framework/docs/readme.md\n')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            framework_replace.replace(rendered, dst)
            self.assertEqual((dst / 'project/notes.md').read_text(), 'project notes\n')
            self.assertFalse((dst / 'framework/docs/readme.md').is_symlink())
            self.assertEqual((dst / 'framework/docs/readme.md').read_text(), 'readme v2\n')

    def test_an_ignored_folder_at_a_target_file_is_replaced(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            rendered, dst = Path(tmp, 'rendered'), Path(tmp, 'project')
            (rendered / 'framework').mkdir(parents=True)
            (rendered / 'framework/readme.md').write_text('readme v2\n')
            (dst / 'project').mkdir(parents=True)
            (dst / 'project/notes.md').write_text('project notes\n')
            (dst / 'framework/readme.md').mkdir(parents=True)
            (dst / 'framework/readme.md/readme.md').symlink_to('../../project/notes.md')
            (dst / '.gitignore').write_text('framework/readme.md/\n')
            subprocess.run(['git', 'init', '-q'], cwd=dst, check=True)
            framework_replace.replace(rendered, dst)
            self.assertEqual((dst / 'project/notes.md').read_text(), 'project notes\n')
            self.assertEqual((dst / 'framework/readme.md').read_text(), 'readme v2\n')

    def checkout_with_worktree(self, tmp, files):
        checkout = Path(tmp, 'project')
        for name, text in files.items():
            (checkout / name).parent.mkdir(parents=True, exist_ok=True)
            (checkout / name).write_text(text)
        env = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid']
        subprocess.run(['git', 'init', '-q'], cwd=checkout, check=True)
        subprocess.run(['git', 'add', '-A'], cwd=checkout, check=True)
        subprocess.run(['git', *env, 'commit', '-qm', 'base'], cwd=checkout, check=True)
        worktree = Path(tmp, 'worktree')
        subprocess.run(['git', 'worktree', 'add', '-q', '--detach', str(worktree)], cwd=checkout, check=True)
        return checkout, worktree

    def test_a_local_link_over_a_tracked_folder_is_never_followed(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            checkout, worktree = self.checkout_with_worktree(tmp, {'framework/docs/readme': 'tracked\n'})
            (checkout / 'project/docs/readme').mkdir(parents=True)
            (checkout / 'project/docs/readme/data.txt').write_text('project data\n')
            shutil.rmtree(checkout / 'framework/docs')
            (checkout / 'framework/docs').symlink_to('../project/docs')
            framework_replace.discard_in_checkout(worktree, set())
            self.assertEqual((checkout / 'project/docs/readme/data.txt').read_text(), 'project data\n')
            self.assertFalse((checkout / 'framework/docs').is_symlink())
            self.assertEqual((checkout / 'framework/docs/readme').read_text(), 'tracked\n')

    def test_an_untracked_folder_is_kept_and_removed(self):
        with tempfile.TemporaryDirectory(prefix='framework-replace-') as tmp:
            checkout, worktree = self.checkout_with_worktree(tmp, {'framework/a.md': 'a\n'})
            (checkout / 'framework/local').mkdir()
            (checkout / 'framework/local/a').write_text('local\n')
            framework_replace.discard_in_checkout(worktree, {'framework/local'})
            self.assertFalse((checkout / 'framework/local').exists())
            [kept] = list((checkout / '.data/framework-edits').iterdir())
            self.assertEqual((kept / 'untracked/framework/local/a').read_text(), 'local\n')


if __name__ == '__main__':
    unittest.main()
