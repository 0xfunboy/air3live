import importlib.util
import os
from pathlib import Path
import socket
import sys
import subprocess
import tempfile
import time
import unittest


spec = importlib.util.spec_from_file_location('maintenance', Path(__file__).with_name('air3-maintenance.py'))
maintenance = importlib.util.module_from_spec(spec)
spec.loader.exec_module(maintenance)
BOOT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'


class ProcessTreeSample(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.proc = Path(temporary.name)

    def process(self, pid, ppid, comm, start, user=0, system=0, pages=0):
        entry = self.proc / str(pid)
        entry.mkdir()
        fields = ['S'] + ['0'] * 21
        for index, value in [(1, ppid), (11, user), (12, system), (19, start), (21, pages)]:
            fields[index] = str(value)
        (entry / 'stat').write_text(f'{pid} ({comm}) ' + ' '.join(fields))

    def test_groups_descendants_and_excludes_unrelated_browsers(self):
        self.process(10, 1, 'gateway', 100)
        self.process(20, 10, 'node (capture)', 150)
        self.process(30, 20, 'chrome', 200, 7, 2, 10)
        self.process(40, 30, 'chrome', 210, 100, 20, 14)
        self.process(50, 20, 'ffmpeg', 200, 50, 10, 9)
        self.process(51, 20, 'chrome', 80)  # stale PPID from a reused PID
        self.process(60, 1, 'chromium', 300)
        tree = maintenance.process_tree(self.proc, 10)
        self.assertEqual(tree['main_start_ticks'], 100)
        self.assertEqual(tree['clk_tck'], os.sysconf('SC_CLK_TCK'))
        self.assertEqual(tree['chrome']['count'], 2)
        self.assertEqual(tree['chrome']['cpu_ticks_sum'], 129)
        self.assertEqual(tree['chrome']['rss_bytes_sum'], 24 * os.sysconf('SC_PAGE_SIZE'))
        self.assertEqual(tree['chrome']['processes'][0]['pid'], 40)
        self.assertEqual(tree['chrome']['processes'][0]['start_ticks'], 210)
        self.assertEqual(tree['ffmpeg']['processes'][0]['cpu_ticks'], 60)
        self.assertIsNone(maintenance.process_tree(self.proc, 66))

    def test_large_tree_caps_detail_and_keeps_all_counts(self):
        self.process(10, 1, 'node', 1)
        count = maintenance.PROCESS_LIMIT + 5
        for offset in range(count):
            self.process(20 + offset, 10, 'chrome', 20, offset, 0, 1)
        tree = maintenance.process_tree(self.proc, 10)
        self.assertEqual(tree['chrome']['count'], count)
        self.assertEqual(tree['chrome']['cpu_ticks_sum'], sum(range(count)))
        self.assertEqual(len(tree['chrome']['processes']), maintenance.PROCESS_LIMIT)
        self.assertEqual(tree['chrome']['processes'][0]['cpu_ticks'], count - 1)


class ProfileCollection(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.boot = self.root / BOOT
        self.boot.mkdir(mode=0o700)
        self.now = time.time()
        self.old = self.now - 3 * 86400

    def fixture(self, pid=2147483647):
        worker = self.boot / f'{pid}-AbCd12'
        worker.mkdir(mode=0o700)
        profile = worker / 'puppeteer_dev_chrome_profile-Xx901f'
        profile.mkdir(mode=0o700)
        return worker, profile

    def age(self, *paths):
        for path in paths:
            os.utime(path, (self.old, self.old))

    def run_gc(self, dry_run=False):
        return maintenance.collect(self.root, BOOT, dry_run=dry_run, now=self.now)

    def test_collect_only_owned_old_profile_and_preserve_link_targets(self):
        worker, profile = self.fixture()
        other = self.root / 'keep'
        other.mkdir()
        (other / 'unrelated').write_text('keep')
        (profile / 'embedded-link').symlink_to(other)
        (worker / 'puppeteer_dev_chrome_profile-link00').symlink_to(other)
        (worker / 'unrelated').mkdir()
        self.age(worker, profile)
        self.assertEqual(self.run_gc(dry_run=True), {'eligible': 1, 'removed': 0})
        self.assertTrue(profile.is_dir())
        self.assertEqual(self.run_gc(), {'eligible': 1, 'removed': 1})
        self.assertEqual(self.run_gc(), {'eligible': 0, 'removed': 0})
        self.assertTrue((worker / 'puppeteer_dev_chrome_profile-link00').is_symlink())
        self.assertTrue((other / 'unrelated').exists())

    def test_skip_broadcaster_during_startup_even_without_chrome(self):
        worker, profile = self.fixture(os.getpid())
        self.age(worker, profile)
        self.assertEqual(self.run_gc()['removed'], 0)

    def test_skip_browser_in_another_process_after_parent_exited(self):
        worker, profile = self.fixture()
        self.age(worker, profile)
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)', f'--user-data-dir={profile}'])
        try:
            self.assertEqual(self.run_gc()['removed'], 0)
        finally:
            child.terminate()
            child.wait()
        self.assertEqual(self.run_gc()['removed'], 1)

    def test_skip_active_or_ambiguous_lock_and_recent_profile(self):
        worker, profile = self.fixture()
        lock = profile / 'SingletonLock'
        for target in [f'{socket.gethostname()}-{os.getpid()}', 'another-host-1']:
            lock.symlink_to(target)
            self.age(worker, profile)
            self.assertEqual(self.run_gc()['removed'], 0)
            lock.unlink()
        self.age(worker)
        self.assertEqual(self.run_gc()['removed'], 0)

    def test_refuse_symlinked_or_public_root(self):
        with tempfile.TemporaryDirectory() as parent:
            alias = Path(parent) / 'capture-tmp'
            alias.symlink_to(self.root)
            with self.assertRaises(ValueError):
                maintenance.collect(alias, BOOT, dry_run=False, now=self.now)
        self.root.chmod(0o755)
        with self.assertRaises(ValueError):
            self.run_gc()


if __name__ == '__main__':
    unittest.main()
