#!/usr/bin/python3
"""Sample Linux pressure and collect abandoned AIR3 capture profiles."""

import argparse
from collections import defaultdict
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import time


BOOT = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
WORKER = re.compile(r'([1-9][0-9]*)-[a-zA-Z0-9]{6}')
PROFILE = re.compile(r'puppeteer_dev_chrome_profile-[a-zA-Z0-9]{6}')
MIN_AGE = 48 * 3600
PROCESS_LIMIT = 24


def counters(path, keys):
    values = {}
    for line in path.read_text().splitlines():
        fields = line.split()
        key = fields[0].rstrip(':')
        if key in keys:
            values[key] = int(fields[1])
    return values


@dataclass(frozen=True)
class Process:
    pid: int
    ppid: int
    name: bytes
    start_ticks: int
    cpu_ticks: int
    rss_bytes: int


def read_process(entry, page_size):
    # comm is in parentheses and may contain whitespace or ')' itself.
    pid_name, fields_raw = (entry / 'stat').read_bytes().rsplit(b') ', 1)
    pid, name = pid_name.split(b' (', 1)
    fields = fields_raw.split()  # starts at stat field 3 (state)
    return Process(int(pid), int(fields[1]), name, int(fields[19]),
                   int(fields[11]) + int(fields[12]), max(0, int(fields[21])) * page_size)


def process_tree(proc, main_pid):
    """Measure current gateway descendants, including those moved to another cgroup."""
    if main_pid <= 0:
        return None
    page_size = os.sysconf('SC_PAGE_SIZE')
    try:
        main = read_process(proc / str(main_pid), page_size)
    except (FileNotFoundError, PermissionError, ProcessLookupError):
        return None
    children = defaultdict(list)
    for entry in proc.iterdir():
        if entry.name.isdecimal():
            try:
                process = read_process(entry, page_size)
            except (FileNotFoundError, PermissionError, ProcessLookupError):
                continue
            children[process.ppid].append(process)
    try:
        if read_process(proc / str(main_pid), page_size).start_ticks != main.start_ticks:
            return None
    except (FileNotFoundError, PermissionError, ProcessLookupError):
        return None
    groups = {'chrome': [], 'ffmpeg': []}
    pending = [main]
    visited = {main.pid}
    while pending:
        parent = pending.pop()
        for process in children.get(parent.pid, ()):
            if process.pid in visited or process.start_ticks < parent.start_ticks:
                continue
            visited.add(process.pid)
            pending.append(process)
            if process.name in (b'chrome', b'chromium', b'chromium-browse', b'chrome-headless', b'chrome_crashpad'):
                groups['chrome'].append(process)
            elif process.name == b'ffmpeg':
                groups['ffmpeg'].append(process)
    result = {'main_pid': main.pid, 'main_start_ticks': main.start_ticks,
              'clk_tck': os.sysconf('SC_CLK_TCK'), 'boottime_s': time.clock_gettime(time.CLOCK_BOOTTIME)}
    for group, processes in groups.items():
        # Include totals for all descendants. Bound journal size on large trees.
        processes.sort(key=lambda p: (-p.cpu_ticks, p.pid))
        result[group] = {'count': len(processes), 'rss_bytes_sum': sum(p.rss_bytes for p in processes),
                         'cpu_ticks_sum': sum(p.cpu_ticks for p in processes),
                         'processes': [{'pid': p.pid, 'start_ticks': p.start_ticks, 'cpu_ticks': p.cpu_ticks,
                                        'rss_bytes': p.rss_bytes} for p in processes[:PROCESS_LIMIT]]}
    return result


def sample():
    proc = Path('/proc')
    values = counters(proc / 'meminfo', {'MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'})
    data = {'boot_id': (proc / 'sys/kernel/random/boot_id').read_text().strip(),
            'memory_kib': values, 'vmstat': counters(proc / 'vmstat', {'pswpin', 'pswpout', 'pgmajfault', 'oom_kill'})}
    for resource in ('memory', 'cpu', 'io'):
        # Totals preserve short stalls between samples.
        pressures = {}
        for row in (proc / 'pressure' / resource).read_text().splitlines():
            category, *fields = row.split()
            metrics = dict(item.split('=') for item in fields)
            pressures[category] = {'pct_60s': float(metrics['avg60']), 'total_usec': int(metrics['total'])}
        data[resource + '_psi'] = pressures
    data['live_cgroup'] = None
    data['live_process_tree'] = None
    try:
        unit = subprocess.run(['systemctl', '--user', 'show', 'air3-live.service', '-p', 'MainPID', '-p', 'ControlGroup'],
                              capture_output=True, text=True, timeout=5, check=True)
    except (subprocess.SubprocessError, OSError):
        data['live_cgroup_error'] = 'user manager unavailable'
        return data
    properties = dict(line.split('=', 1) for line in unit.stdout.splitlines() if '=' in line)
    data['live_process_tree'] = process_tree(proc, int(properties.get('MainPID', '0')))
    path = properties.get('ControlGroup')
    if path and Path(path).name == 'air3-live.service':
        cgroup = Path('/sys/fs/cgroup') / path.lstrip('/')
        try:
            data['live_cgroup'] = {
                'memory_bytes': int((cgroup / 'memory.current').read_text()),
                'swap_bytes': int((cgroup / 'memory.swap.current').read_text()),
                'cpu_usec': counters(cgroup / 'cpu.stat', {'usage_usec'})['usage_usec'],
                'memory_events': counters(cgroup / 'memory.events', {'high', 'max', 'oom', 'oom_kill'}),
            }
        except FileNotFoundError:
            pass  # The operator may have stopped the unit during sampling.
    return data


def private_dir(path):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not (info.st_mode & 0o077)


def pid_exists(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except (PermissionError, OverflowError):
        return True


def still_locked(profile):
    lock = profile / 'SingletonLock'
    try:
        target = os.readlink(lock)
    except FileNotFoundError:
        return False
    except OSError:
        return True
    host, _, pid = target.rpartition('-')
    if host != socket.gethostname() or not re.fullmatch(r'[1-9][0-9]{0,9}', pid):
        return True
    return pid_exists(int(pid))


def referenced_workers(root):
    """Search user processes across all cgroups. Chromium can flatten its argv."""
    referenced = set()
    prefix = os.fsencode(root) + b'/'
    pattern = re.compile(re.escape(prefix) + rb'([a-f0-9-]{36}/[0-9]+-[A-Za-z0-9]{6})(?=/|\s|\x00|$)')
    for process in Path('/proc').iterdir():
        if not process.name.isdecimal():
            continue
        try:
            if process.stat().st_uid == os.getuid():
                for match in pattern.finditer((process / 'cmdline').read_bytes()):
                    referenced.add(os.fsdecode(match[1]))
        except (FileNotFoundError, ProcessLookupError):
            continue
        # On any other inspection failure, abort collection before deleting.
    return referenced


def collect(root, boot_id, *, dry_run, now):
    result = {'eligible': 0, 'removed': 0}
    if not root.exists():
        return result
    if root != root.resolve() or not private_dir(root) or not BOOT.fullmatch(boot_id):
        raise ValueError('capture root or boot identifier could not be verified')
    referenced = None
    for boot in root.iterdir():
        if not BOOT.fullmatch(boot.name) or not private_dir(boot):
            continue
        for worker in boot.iterdir():
            name = WORKER.fullmatch(worker.name)
            if not name or not private_dir(worker) or worker.stat().st_mtime > now - MIN_AGE:
                continue
            if boot.name == boot_id and pid_exists(int(name[1])):
                continue
            if referenced is None:
                referenced = referenced_workers(root)
            if str(worker.relative_to(root)) in referenced:
                continue
            for profile in worker.iterdir():
                if not PROFILE.fullmatch(profile.name) or not private_dir(profile):
                    continue
                if profile.stat().st_mtime > now - MIN_AGE or still_locked(profile):
                    continue
                result['eligible'] += 1
                if not dry_run:
                    # shutil.rmtree uses fd-relative, symlink-safe traversal on Linux.
                    shutil.rmtree(profile)
                    result['removed'] += 1
            if not dry_run and not any(worker.iterdir()):
                worker.rmdir()
        if not dry_run and boot.name != boot_id and not any(boot.iterdir()):
            boot.rmdir()
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dry-run', action='store_true', help='sample and count without deleting')
    parser.add_argument('--periodic', action='store_true', help='sample every run and collect only at the top of the hour')
    args = parser.parse_args()
    data = sample()
    print(json.dumps(data), flush=True)
    if args.periodic and time.gmtime().tm_min != 0:
        return
    result = collect(Path.home() / '.cache/air3live/capture-tmp', data['boot_id'],
                     dry_run=args.dry_run, now=time.time())
    print(json.dumps({'capture_profiles': result, 'dry_run': args.dry_run}))


if __name__ == '__main__':
    main()
