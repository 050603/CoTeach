#!/usr/bin/env python3
"""Read-only release inventory. Never deletes or modifies a release."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import time

BUILD = re.compile(r'[A-Za-z0-9_-]+')
PROJECT = Path(__file__).resolve().parents[1]


def active_builds(releases, proc):
    builds = set()
    for directory in proc.iterdir():
        if not directory.name.isdigit():
            continue
        try:
            if directory.stat().st_uid != os.getuid():
                continue
            for link in (directory / 'cwd', directory / 'exe', *(directory / 'fd').iterdir()):
                try:
                    target = Path(os.readlink(link))
                except FileNotFoundError:
                    continue
                if target.is_relative_to(releases) and target != releases:
                    builds.add(target.relative_to(releases).parts[0])
        except (FileNotFoundError, ProcessLookupError):
            continue
    return builds


def configured_builds(config):
    pins = set()
    units = config / 'systemd/user'
    for file in [*units.glob('*.service'), *units.glob('*.service.d/*.conf'), *(config / 'openpbl').glob('*.env')]:
        if not file.is_file():
            continue
        for line in file.read_text().splitlines():
            if 'OPENPBL_RUNTIME_BUILD_ID' not in line or line.lstrip().startswith(('#', ';')):
                continue
            found = re.findall(r"""OPENPBL_RUNTIME_BUILD_ID\s*=\s*["']?([A-Za-z0-9_-]+)(?=["'\s]|$)""", line)
            if not found:
                raise ValueError('Unresolved runtime pin. Inspect the service overrides first.')
            pins.update(found)
    return pins


def size_on_disk(directory):
    # Never count shared hardlinks, mounted trees, or linked targets as reclaimable.
    total = 0
    device = directory.stat().st_dev
    stack = [directory]
    while stack:
        parent = stack.pop()
        for file in parent.iterdir():
            info = file.lstat()
            if info.st_dev != device:
                raise ValueError('Nested filesystem in release')
            if stat.S_ISDIR(info.st_mode):
                stack.append(file)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                total += info.st_blocks * 512
    return total


def preview(project, config, proc, keep, days, now):
    releases = project / '.openpbl-runtime/releases'
    if releases.resolve(strict=True) != releases:
        raise ValueError('Expected the physical release directory')
    pins = set(keep) | configured_builds(config)
    running = active_builds(releases, proc)
    staging = project / '.next-build/BUILD_ID'
    if staging.is_file():
        pins.add(staging.read_text().strip())
    records, valid = [], []
    for directory in sorted(releases.iterdir()):
        name = directory.name
        reasons = []
        entry = {'buildId': name, 'retain': reasons, 'exclusiveFileBytes': 0}
        records.append(entry)
        if directory.is_symlink() or not directory.is_dir() or not BUILD.fullmatch(name):
            reasons.append('unrecognized-entry')
            continue
        if name in pins:
            reasons.append('pinned-or-staged')
        if name in running:
            reasons.append('running-or-open')
        try:
            marker = directory / '.release-ready'
            identity = directory / '.next-build/BUILD_ID'
            if any(file.is_symlink() or not file.is_file() or file.stat().st_size > 1024
                   for file in (marker, identity)) or not (directory / 'server.js').is_file():
                raise ValueError('Incomplete build')
            ready = marker.read_text().strip()
            if identity.read_text().strip() != name or (ready != name and json.loads(ready)['buildId'] != name):
                raise ValueError('Unmatched build')
            modified = marker.stat().st_mtime
            if now - modified < days * 86400:
                reasons.append('recent')
            entry['exclusiveFileBytes'] = size_on_disk(directory)
            valid.append((modified, name, entry))
        except (OSError, ValueError, TypeError, KeyError):
            reasons.append('incomplete-or-unreadable')
    for _, _, entry in sorted(valid, reverse=True)[:3]:
        entry['retain'].append('rollback-window')
    return {'previewOnly': True, 'releases': records,
            'reviewCandidateBytes': sum(row['exclusiveFileBytes'] for row in records if not row['retain'])}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--keep', action='append', default=[], help='Extra rollback, custom service or static asset BUILD_ID')
    parser.add_argument('--days', type=int, default=30, help='Minimum release age for review, at least one day')
    args = parser.parse_args()
    if args.days < 1 or any(not BUILD.fullmatch(name) for name in args.keep):
        parser.error('Invalid retention period or BUILD_ID')
    config = Path(os.environ.get('XDG_CONFIG_HOME', Path.home() / '.config'))
    print(json.dumps(preview(PROJECT, config, Path('/proc'), args.keep, args.days, time.time()), indent=2))
