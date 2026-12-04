"""Build the Linux guest's OpenCode plugin archive or verify a packaged copy.

The qualified producer uses macOS, Python 3.9 with zlib 1.2.12 and npm 11.
Different compressors can produce different bytes, which verification rejects.
Run with an output directory and --cache DIR for an offline build. Only --fetch
permits public package downloads. --verify checks an existing output without npm.
When the guest binary changes, update the guest lock and archive pin together
and repeat the cold guest qualification. The host SDK has its own version.
"""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
PINS = HERE.parents[1] / "apps/server/src/services/computers/backend"
PLUGIN = "@opencode-ai/plugin"


def json_bytes(value):
    # Preserve npm's archive bytes independently of repository formatting.
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()


def inputs():
    pin = json.loads((PINS / "opencode-plugin-archive.json").read_bytes())
    lock = json.loads((HERE / "opencode-plugin-lock.json").read_bytes())
    version = pin["version"]
    packages = lock["packages"]
    if (
        not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
        or pin["target"] != "linux-arm64-glibc"
        or pin["filename"] != f"opencode-plugin-{version}-linux-arm64.tar.gz"
        or hashlib.sha256(json_bytes(lock)).hexdigest() != pin["lockSha256"]
        or lock["lockfileVersion"] != 3
        or packages[""]["dependencies"] != {PLUGIN: version}
        or packages["node_modules/" + PLUGIN]["version"] != version
    ):
        raise ValueError("OpenCode guest lock and archive pin disagree")
    for path, entry in packages.items():
        if not path:
            continue
        name = path.removeprefix("node_modules/").split("/node_modules/")[-1]
        tarball = f"{name.split('/')[-1]}-{entry['version']}.tgz"
        if (
            not re.fullmatch(r"node_modules/[a-z0-9@._/-]+", path)
            or any(part in ("", ".", "..") for part in path.split("/"))
            or entry.get("link")
            or not re.fullmatch(r"[0-9A-Za-z.+-]+", entry["version"])
            or entry["resolved"] != f"https://registry.npmjs.org/{name}/-/{tarball}"
            or not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", entry["integrity"])
        ):
            raise ValueError("Expected a locked public npm package")
    return pin, lock


def install(stage, lock, cache, fetch):
    # The private root package name is part of the original qualified archive.
    package = {
        "name": lock["name"],
        "version": lock["version"],
        "private": True,
        "dependencies": lock["packages"][""]["dependencies"],
    }
    (stage / "package.json").write_bytes(json_bytes(package))
    (stage / "package-lock.json").write_bytes(json_bytes(lock))
    # Use npm's own integrity checks and platform selection in a fresh project.
    # No user profiles, credentials, lifecycle scripts or host package resolution.
    subprocess.run(
        [
            "npm", "ci", "--prefix", str(stage), "--os=linux", "--cpu=arm64",
            "--libc=glibc", "--include=optional", "--ignore-scripts", "--no-audit",
            "--no-fund", "--no-update-notifier", "--fetch-retries=0",
            "--fetch-timeout=20000", "--registry=https://registry.npmjs.org/",
            *([] if fetch else ["--offline"]),
        ],
        cwd=stage,
        env={
            "PATH": os.environ["PATH"],
            "HOME": str(stage),
            "TMPDIR": str(stage),
            "npm_config_cache": str(cache or stage / "cache"),
            "npm_config_userconfig": str(stage / "user.npmrc"),
            "npm_config_globalconfig": str(stage / "global.npmrc"),
        },
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=90,
    )


def pack(stage, output):
    modules = stage / "node_modules"
    files = [stage / "package.json", stage / "package-lock.json", modules]
    files.extend(sorted(modules.rglob("*")))
    with output.open("xb") as raw, gzip.GzipFile(
        fileobj=raw, mode="wb", mtime=0, filename="", compresslevel=9
    ) as stream, tarfile.open(fileobj=stream, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for path in files:
            if path == modules / ".package-lock.json":
                continue
            info = tar.gettarinfo(path, arcname=path.relative_to(stage).as_posix())
            if info.issym():
                if os.path.isabs(info.linkname) or not path.resolve(strict=True).is_relative_to(modules):
                    raise ValueError("Unexpected link in guest package")
            elif not (info.isdir() or info.isfile()):
                raise ValueError("Unexpected guest package file type")
            info.mode = 0o755 if info.isdir() or info.mode & 0o111 else 0o644
            info.uid = info.gid = info.mtime = 0
            info.uname = info.gname = ""
            if info.isfile():
                with path.open("rb") as contents:
                    tar.addfile(info, contents)
            else:
                tar.addfile(info)


def verify(path, pin):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
        meta = os.fstat(file.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size != pin["bytes"]:
            raise ValueError("Wrong OpenCode guest archive size or type")
        if hashlib.sha256(file.read(pin["bytes"] + 1)).hexdigest() != pin["sha256"]:
            raise ValueError("Wrong OpenCode guest archive digest")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--cache", type=Path, help="Dedicated writable npm cache")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--fetch", action="store_true", help="Allow locked public downloads")
    mode.add_argument("--verify", action="store_true", help="Verify only")
    args = parser.parse_args()
    pin, lock = inputs()
    output = args.output_dir.resolve() / pin["filename"]
    if args.verify or os.path.lexists(output):
        verify(output, pin)
    else:
        if not args.fetch and not args.cache:
            parser.error("offline build requires --cache")
        output.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
            stage = Path(tmp)
            candidate = stage / pin["filename"]
            install(stage, lock, args.cache.resolve() if args.cache else None, args.fetch)
            pack(stage, candidate)
            verify(candidate, pin)
            try:
                os.link(candidate, output)
            except FileExistsError:
                verify(output, pin)
    print(f"{pin['sha256']}  {output.name}")


if __name__ == "__main__":
    main()
