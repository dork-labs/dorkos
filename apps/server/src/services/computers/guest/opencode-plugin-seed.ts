/** Seed the pinned package tree as the guest agent during an owned boot. */
export const GUEST_OPENCODE_PLUGIN_SEED = String.raw`
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile

directory = Path(sys.argv[1])
digest = sys.argv[2]
length = int(sys.argv[3])
move = sys.argv[4]
names = ('package.json', 'package-lock.json', 'node_modules')
stage = directory.parent / '.dorkos-opencode-plugin-seed'
receipt_name = 'seed.json'
owner = os.geteuid()

def fingerprint(path):
    info = path.lstat()
    return [info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode), info.st_size, info.st_mtime_ns]

def owned_directory(path):
    info = path.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == owner

def move_new(source, destination):
    subprocess.run(
        [move, '--no-clobber', '--no-target-directory', '--', str(source), str(destination)],
        stdin=subprocess.DEVNULL,
        check=True,
    )
    # GNU mv can return success if a destination already exists.
    return not source.exists()

def prepare(payload):
    with tempfile.TemporaryDirectory(prefix='.dorkos-plugin-', dir=directory.parent) as temporary:
        prepared = Path(temporary) / 'seed'
        prepared.mkdir(mode=0o700)
        with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
            entries = archive.getmembers()
            if {entry.name.split('/')[0] for entry in entries} != set(names):
                raise ValueError('Unexpected OpenCode dependency archive layout')
            archive.extractall(prepared, members=entries, filter='data')
        facts = {name: fingerprint(prepared / name) for name in names}
        for name, fact in facts.items():
            expected_type = stat.S_IFDIR if name == 'node_modules' else stat.S_IFREG
            if fact[2] != expected_type:
                raise ValueError('Unexpected OpenCode dependency entry type')
        receipt = {'digest': digest, 'entries': facts}
        (prepared / receipt_name).write_text(json.dumps(receipt), encoding='utf-8')
        if not move_new(prepared, stage):
            raise ValueError('OpenCode dependency staging already exists')

def seed():
    payload = sys.stdin.buffer.read(length + 1)
    if len(payload) != length or hashlib.sha256(payload).hexdigest() != digest:
        raise ValueError('OpenCode dependency archive did not match its pin')
    if directory.resolve(strict=True) != directory or not owned_directory(directory):
        raise ValueError('OpenCode dependency directory is unavailable')

    original = {entry.name for entry in directory.iterdir()}
    if not os.path.lexists(stage):
        if original != {'opencode.json'}:
            return 'preserved'
        # Publish the staging receipt before moving any entry. A stopped or
        # interrupted transfer can resume only the files from this receipt.
        prepare(payload)
    if not owned_directory(stage):
        raise ValueError('OpenCode dependency staging belongs to another user')
    receipt_path = stage / receipt_name
    if not os.path.lexists(receipt_path):
        if set(names) <= original and not any(stage.iterdir()):
            return 'preserved'
        raise ValueError('OpenCode dependency staging receipt is missing')
    with os.fdopen(os.open(receipt_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != owner:
            raise ValueError('Invalid OpenCode dependency staging receipt')
        receipt = json.loads(file.read(4097))
    if receipt.get('digest') != digest or set(receipt.get('entries', {})) != set(names):
        raise ValueError('OpenCode dependency staging belongs to another archive')
    current = {entry.name for entry in directory.iterdir()}
    if current - {'opencode.json', *names} or 'opencode.json' not in current:
        raise ValueError('OpenCode dependency directory changed during preparation')
    for name in names:
        target = directory / name
        source = stage / name
        expected = receipt['entries'][name]
        if os.path.lexists(target):
            if os.path.lexists(source) or fingerprint(target) != expected:
                raise ValueError('OpenCode dependency entry changed during preparation')
        elif fingerprint(source) != expected or not move_new(source, target):
            raise ValueError('Could not place the prepared OpenCode dependency')
    receipt_path.unlink()
    stage.rmdir()
    return 'seeded'

print(seed())
`;
