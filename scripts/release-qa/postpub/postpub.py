#!/usr/bin/env python3
"""QA's post-publish check for one released DorkOS version (run by ../postpub.sh; POSTPUB.md lists
what it needs).

Each row reads what the release put out and compares it with what it should be:
  1 npm             dorkos, @dork-labs/cloud-api and @dork-labs/connector-providers are at `latest` = the
                    version; dorkos installs clean into a throwaway prefix, `--version` matches, and it boots
                    on loopback with a fresh home: /api/health is ok at the version, / serves the app page,
                    and it never listens on anything but loopback
  1b tarball scan   the published tarball, packed fresh, has no secret in it (tarball-scan.py keeps the known,
                    non-blocking findings)
  2 homebrew        the update-homebrew run succeeded and the formula's url and sha256 are the npm tarball's
  3 docker          the publish-docker run succeeded; ghcr.io/dork-labs/dorkos carries the version label, and
                    Docker Hub's dorkai/dorkos has the same per-platform digests (manifests read anonymously,
                    no Docker daemon)
  4 community       the publish-community run succeeded; the release has the signed community files, the
                    image is in ghcr with the version label, and `gh attestation verify` passes for it
  5 release         the desktop-release run succeeded; the GitHub Release is published, not a prerelease,
                    is Latest, and has every desktop asset (PENDING while it is still a draft)

Writes <out>/summary.txt (one line per row, then RESULT) and <out>/summary.json, plus each row's
evidence (npm-install.log, npm-boot.log, tarball-scan.txt, registry-*.json, community-attestation.txt).
Exits 0 only when every row passed; 1 when a row failed; 3 when none failed but one is PENDING (a publish
run still going, or the release still a draft: run it again later); 2 on bad arguments.

Usage: postpub.py --version X.Y.Z --out <dir> [--repo owner/name] [--port N] [--keep-work]
"""
import argparse, datetime, hashlib, json, os, pathlib, re, shutil, signal, subprocess, sys, tarfile, tempfile
import threading, time, urllib.error, urllib.request

P = pathlib.Path
HERE = P(__file__).resolve().parent
ap = argparse.ArgumentParser()
ap.add_argument('--version', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--repo', default='dork-labs/dorkos')
ap.add_argument('--brew-repo', default='dork-labs/homebrew-dorkos')
ap.add_argument('--hub-repo', default='dorkai/dorkos')
ap.add_argument('--port', type=int, default=4799)
ap.add_argument('--keep-work', action='store_true', help='keep the scratch folder (debugging)')
a = ap.parse_args()
V = a.version
if not re.fullmatch(r'\d+\.\d+\.\d+', V):
    print(f'postpub: --version must be X.Y.Z, got {V!r}', file=sys.stderr)
    sys.exit(2)
REPO, TAG = a.repo, f'v{a.version}'
OUT = P(a.out).resolve(); OUT.mkdir(parents=True, exist_ok=True)
# An earlier run's summary must never count for this one.
for stale in ('summary.txt', 'summary.json'):
    (OUT / stale).unlink(missing_ok=True)
W = P(tempfile.mkdtemp(prefix='postpub.', dir=os.environ.get('RUNNER_TEMP') or OUT))
SUM = OUT / 'summary.txt'
ROWS = []
T0 = time.time()
STARTED = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
# npm and the installed CLI run the published package's code and its dependencies' install scripts: they never
# need a GitHub token, so they never get one. Only gh does.
TOKEN_VARS = ('GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN')
NO_TOKEN_ENV = {k: v for k, v in os.environ.items() if k not in TOKEN_VARS}


def say(line):
    print(line, flush=True)
    with SUM.open('a') as f:
        f.write(line + '\n')


def row(rid, name, ok, detail, pending=False):
    st = 'PASS' if ok else ('PENDING' if pending else 'FAIL')
    ROWS.append({'row': rid, 'name': name, 'status': st, 'detail': detail})
    say(f'{st:<8} {rid + " " + name:<18} {detail}')


def run(cmd, timeout, env=None, out=None):
    """(exit code, stdout, stderr); never raises. 124 = timed out, 127 = not installed."""
    if env is None and cmd[0] in ('npm', 'node'):
        env = NO_TOKEN_ENV
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)
        rc, so, se = p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired as e:
        so = e.stdout.decode(errors='replace') if isinstance(e.stdout, bytes) else (e.stdout or '')
        rc, se = 124, f'timed out after {timeout}s'
    except FileNotFoundError:
        rc, so, se = 127, '', f'{cmd[0]}: not installed'
    if out:
        (OUT / out).write_text(f'$ {" ".join(cmd)}\nexit {rc}\n{so}{se}')
    return rc, so, se


def last_line(s):
    lines = [l for l in (s or '').strip().splitlines() if l.strip()]
    return lines[-1].strip() if lines else ''


def short(s, n=120):
    s = ' '.join((s or '').split())
    return s if len(s) <= n else s[:n] + '…'


def gh_json(args, timeout=60):
    rc, so, _ = run(['gh', *args], timeout)
    if rc != 0:
        return None
    try:
        return json.loads(so)
    except ValueError:
        return None


RELEASE = gh_json(['release', 'view', TAG, '-R', REPO, '--json', 'isDraft,isPrerelease,assets']) or {}
ASSETS = {x.get('name') for x in RELEASE.get('assets') or []}


def run_of(workflow):
    """'<id> <status>/<conclusion>' of the run that published this version, or ''. A run on the tag
    branch; else (keyless releases from 0.153.0 dispatch on main with tag=vX) the newest
    workflow_dispatch run whose title names the tag ("Publish Docker Image v0.158.0"). Matching the
    title, not "the newest run after the release", keeps a later release's run from passing an older one."""
    runs = gh_json(['run', 'list', '-R', REPO, '--branch', TAG, '--workflow', workflow, '--limit', '1',
                    '--json', 'databaseId,status,conclusion'])
    if not runs:
        # The event is filtered here, not with --event: GitHub's filter lagged and missed the newest run (12-13).
        recent = gh_json(['run', 'list', '-R', REPO, '--workflow', workflow, '--limit', '20',
                          '--json', 'databaseId,status,conclusion,displayTitle,event']) or []
        named = re.compile(rf'(^|\s){re.escape(TAG)}$')
        runs = [r for r in recent if r.get('event') == 'workflow_dispatch' and named.search(r.get('displayTitle') or '')]
    if not runs:
        return ''
    r = runs[0]
    return f"{r.get('databaseId')} {r.get('status')}/{r.get('conclusion')}"


def run_ok(r):
    return r.endswith(' completed/success')


def run_busy(r):
    """The publish run is still queued or running: its row is PENDING, not FAIL, until it finishes."""
    return bool(r) and ' completed/' not in r


ACCEPT = ', '.join([
    'application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json'])


def http_get(url, token=None, accept=ACCEPT, timeout=60):
    headers = {'Accept': accept, **({'Authorization': f'Bearer {token}'} if token else {})}
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout) as r:
        return r.read(), r.headers


def registry(reg, repo, tag, evidence):
    """Anonymous manifest read, no Docker (so no credential helper and no Keychain). Returns
    {'index', 'platforms': {os/arch: digest}, 'label'} or {'error'}; the raw answer goes to <out>/<evidence>."""
    res = {'registry': reg, 'repo': repo, 'tag': tag}
    try:
        if reg == 'ghcr':
            base = 'https://ghcr.io'
            tok = json.loads(http_get(f'{base}/token?scope=repository:{repo}:pull')[0])['token']
        else:
            base = 'https://registry-1.docker.io'
            tok = json.loads(http_get(f'https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull')[0])['token']
        body, hdr = http_get(f'{base}/v2/{repo}/manifests/{tag}', tok)
        res['index'] = hdr.get('Docker-Content-Digest') or ''
        idx = json.loads(body)
        plats = [m for m in idx.get('manifests', []) if m.get('platform', {}).get('os') != 'unknown']
        res['platforms'] = {f"{m['platform']['os']}/{m['platform']['architecture']}": m['digest'] for m in plats}
        res['label'] = None
        if plats:
            man = json.loads(http_get(f"{base}/v2/{repo}/manifests/{plats[0]['digest']}", tok)[0])
            cfg = json.loads(http_get(f"{base}/v2/{repo}/blobs/{man['config']['digest']}", tok, '*/*')[0])
            res['label'] = ((cfg.get('config') or {}).get('Labels') or {}).get('org.opencontainers.image.version')
    except (urllib.error.URLError, OSError, ValueError, KeyError) as e:
        res['error'] = f'{type(e).__name__}: {e}'
    (OUT / evidence).write_text(json.dumps(res, indent=2) + '\n')
    return res


# ---------------------------------------------------------------------------------------------- 1 npm
def listeners(pgid):
    """TCP listeners of the boot's process group, as 'host:port'; None when lsof isn't there."""
    rc, so, _ = run(['lsof', '-nP', '-a', '-g', str(pgid), '-iTCP', '-sTCP:LISTEN', '-Fn'], 10)
    if rc == 127:
        return None
    return [l[1:] for l in so.splitlines() if l.startswith('n')]


def loopback(addr):
    return addr.startswith('127.0.0.1:') or addr.startswith('[::1]:') or addr.startswith('localhost:')


def row_npm():
    latest, fine = [], True
    for pkg in ('dorkos', '@dork-labs/cloud-api', '@dork-labs/connector-providers'):
        rc, so, _ = run(['npm', 'view', pkg, 'dist-tags.latest'], 60)
        lv = so.strip() if rc == 0 else '?'
        latest.append(f'{pkg}@{lv}')
        fine &= lv == V
    prefix = W / 'npm'; prefix.mkdir()
    rc, _, _ = run(['npm', 'install', '--prefix', str(prefix), f'dorkos@{V}', '--no-audit', '--no-fund', '--loglevel=error'],
                   360, out='npm-install.log')
    installed = rc == 0
    fine &= installed
    cli = prefix / 'node_modules/dorkos/dist/bin/cli.js'
    cv = last_line(run(['node', str(cli), '--version'], 30)[1]) if cli.exists() else 'not installed'
    fine &= cv == V
    health, page, nonloop, seen, boot_errors, no_lsof = 'no answer', 'no answer', [], set(), 0, False
    if cli.exists():
        home = W / 'boot-home'; home.mkdir()
        # Every boot is forced onto loopback (12-07 rule), and a 0.5 s watch kills it and fails the row on
        # any listener that isn't loopback.
        env = {**NO_TOKEN_ENV, 'HOME': str(home), 'CLAUDE_CONFIG_DIR': str(home / '.claude'), 'DORK_HOME': str(home),
               'DORKOS_HOST': '127.0.0.1', 'DORKOS_PORT': str(a.port), 'DORKOS_TEST_RUNTIME': 'true',
               'DORKOS_BOUNDARY': str(home), 'DORKOS_RELAY_ENABLED': 'false', 'TUNNEL_ENABLED': 'false',
               'DORKOS_SEARCH_NO_EXTERNAL_HISTORY': 'true', 'DO_NOT_TRACK': '1'}
        log = (OUT / 'npm-boot.log').open('wb')
        proc = subprocess.Popen(['node', str(cli), '--no-open'], env=env, stdout=log, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, start_new_session=True)
        done = threading.Event()

        def look():
            """One look at the listeners; False once the watch should stop."""
            nonlocal no_lsof
            got = listeners(proc.pid)
            if got is None:
                no_lsof = True
                return False
            seen.update(got)
            bad = [x for x in got if not loopback(x)]
            if bad:
                nonloop.extend(bad)
                os.killpg(proc.pid, signal.SIGKILL)
                return False
            return True

        def watch():
            while not done.is_set() and proc.poll() is None and look():
                time.sleep(0.5)

        watcher = threading.Thread(target=watch, daemon=True); watcher.start()
        base = f'http://127.0.0.1:{a.port}'
        for _ in range(90):
            if proc.poll() is not None:
                break
            try:
                body, _ = http_get(f'{base}/api/health', accept='application/json', timeout=5)
                d = json.loads(body)
                health = f"{d.get('status')} {d.get('version')}"
                break
            except (urllib.error.URLError, OSError, ValueError):
                time.sleep(1)
        try:
            with urllib.request.urlopen(f'{base}/', timeout=10) as r:
                page = f"{r.status} {r.headers.get('Content-Type', '')}"
        except urllib.error.HTTPError as e:
            page = f'{e.code} {e.headers.get("Content-Type", "")}'
        except (urllib.error.URLError, OSError):
            pass
        done.set()
        watcher.join(timeout=15)
        # A last look while the server is still up, so the row never passes on a watch that saw nothing.
        if proc.poll() is None and not no_lsof and not nonloop:
            look()
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=15)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=10)
        log.close()
        boot_errors = sum(1 for l in (OUT / 'npm-boot.log').read_text(errors='replace').splitlines()
                          if re.search(r'\[error\]|ERROR |unhandled|uncaught', l, re.I))
    app_port_seen = any(x.endswith(f':{a.port}') for x in seen)
    fine &= health == f'ok {V}' and page.startswith('200 text/html') and not nonloop and not no_lsof and app_port_seen
    if no_lsof:
        watched = 'lsof not installed, so loopback is unproven'
    elif nonloop:
        watched = f"non-loopback listeners {len(nonloop)}: {', '.join(nonloop)}"
    else:
        watched = f"listeners seen {', '.join(sorted(seen)) or 'none (the watch saw nothing, so loopback is unproven)'}, non-loopback 0"
    row('1', 'npm', fine,
        f"latest: {' '.join(latest)}; install {'ok' if installed else 'FAILED (npm-install.log)'}; cli --version {cv}; "
        f"health '{health}'; GET / {page}; boot error lines {boot_errors}; {watched}")


# ------------------------------------------------------------------------------------- 1b tarball scan
def safe_extract(tgz, dest):
    with tarfile.open(tgz) as t:
        if hasattr(tarfile, 'data_filter'):
            t.extractall(dest, filter='data')
            return
        root = dest.resolve()
        for m in t.getmembers():
            target = (dest / m.name).resolve()
            if not (m.isfile() or m.isdir()) or (root not in target.parents and target != root):
                continue
            t.extract(m, dest)


def row_tarball():
    """Packs the published tarball fresh into an empty folder and scans it from outside. Returns its sha256."""
    pack, tar = W / 'pack', W / 'tar'
    pack.mkdir(); tar.mkdir()
    run(['npm', 'pack', f'dorkos@{V}', '--pack-destination', str(pack), '--loglevel=error'], 120)
    tgz = pack / f'dorkos-{V}.tgz'
    if not tgz.exists():
        row('1b', 'tarball scan', False, f'npm pack dorkos@{V} failed')
        return ''
    sha = hashlib.sha256(tgz.read_bytes()).hexdigest()
    try:
        safe_extract(tgz, tar)
    except (tarfile.TarError, OSError) as e:
        row('1b', 'tarball scan', False, f'could not unpack dorkos-{V}.tgz: {e}')
        return sha
    _, so, se = run([sys.executable, '-I', str(HERE / 'tarball-scan.py'), str(tar / 'package')], 300, out='tarball-scan.txt')
    sl = last_line(so) or short(se)
    detail = f'{sl} (details: tarball-scan.txt)'
    m = re.search(r'ab1=(\d+)', sl)
    if m and m.group(1) != '0':
        detail += '; known flag: the literal claude-ab1 is in the bundle (Security 10-30), not a secret'
    row('1b', 'tarball scan', sl.startswith('SCAN PASS'), detail)
    return sha


# ------------------------------------------------------------------------------------------ 2 homebrew
def row_homebrew(tsha):
    r = run_of('update-homebrew.yml')
    rc, formula, _ = run(['gh', 'api', '-H', 'Accept: application/vnd.github.raw',
                          f'repos/{a.brew_repo}/contents/Formula/dorkos.rb'], 60)
    formula = formula if rc == 0 else ''
    url = (re.search(r'url "([^"]+)"', formula) or [None, ''])[1]
    fsha = (re.search(r'sha256 "([0-9a-f]+)"', formula) or [None, ''])[1]
    ok = bool(tsha) and fsha == tsha and url.endswith(f'/dorkos-{V}.tgz') and run_ok(r)
    row('2', 'homebrew', ok, f"run {r or 'none found'}; formula {url.rsplit('/', 1)[-1] or 'unreadable'} "
        f"sha256 {fsha[:12] or '-'}… vs tarball {tsha[:12] or '-'}…", pending=run_busy(r))


# -------------------------------------------------------------------------------------------- 3 docker
def row_docker():
    r = run_of('publish-docker.yml')
    g = registry('ghcr', 'dork-labs/dorkos', V, 'registry-ghcr-dorkos.json')
    h = registry('hub', a.hub_repo, V, 'registry-hub-dorkos.json')
    gp, hp = g.get('platforms') or {}, h.get('platforms') or {}
    same = bool(gp) and gp == hp
    plats = ', '.join(f"{k.split('/')[-1]} {v.split(':')[-1][:8]}" for k, v in sorted(gp.items()))
    detail = (f"run {r or 'none found'}; ghcr index {(g.get('index') or '-')[:19]} ({plats or 'no platforms'}), "
              f"label {g.get('label') or 'none'}; Hub platform digests "
              + ('match' if same else f"DIFFER (hub index {(h.get('index') or '-')[:19]})"))
    errs = '; '.join(f"{x['registry']}: {short(x['error'], 80)}" for x in (g, h) if x.get('error'))
    row('3', 'docker', run_ok(r) and g.get('label') == V and same, detail + (f'; {errs}' if errs else ''),
        pending=run_busy(r))


# ----------------------------------------------------------------------------------------- 4 community
def row_community():
    r = run_of('publish-community.yml')
    signed = sum(1 for x in (f'community-release-v{V}.json', f'community-release-v{V}.json.sigstore.json') if x in ASSETS)
    image = f'ghcr.io/dork-labs/dorkos-community:{V}'
    c = registry('ghcr', 'dork-labs/dorkos-community', V, 'registry-ghcr-community.json')
    # An empty DOCKER_CONFIG: gh reads the image anonymously and never calls a credential helper.
    dcfg = W / 'docker-config'; dcfg.mkdir(exist_ok=True)
    rc, so, se = run(['gh', 'attestation', 'verify', f'oci://{image}', '-R', REPO], 120,
                     env={**os.environ, 'DOCKER_CONFIG': str(dcfg)}, out='community-attestation.txt')
    # gh prints nothing on success outside a terminal: the exit code is the answer.
    att = 'verified' if rc == 0 else f'FAILED exit {rc}: {short(so + se)}'
    ok = run_ok(r) and signed == 2 and bool(c.get('index')) and c.get('label') == V and rc == 0
    img = (c.get('index') or '')[:19] or f"unreadable ({short(c.get('error'), 60)})"
    row('4', 'community', ok, f"run {r or 'none found'}; image {img} label {c.get('label') or 'none'}; "
        f"signed files {signed}/2; attestation {att}", pending=run_busy(r))


# ------------------------------------------------------------------------------------------- 5 release
DESKTOP_ASSETS = ['DorkOS-{v}-arm64.dmg', 'DorkOS-{v}-arm64.dmg.blockmap', 'DorkOS-{v}-arm64-mac.zip',
                  'DorkOS-{v}-arm64-mac.zip.blockmap', 'DorkOS-{v}-x64.exe', 'DorkOS-{v}-x64.exe.blockmap',
                  'latest-mac.yml', 'latest.yml']


def row_release():
    r = run_of('desktop-release.yml')
    if not RELEASE:
        row('5', 'release', False, f'no GitHub Release {TAG} in {REPO} (desktop run {r or "none found"})')
        return
    draft, pre = RELEASE.get('isDraft'), RELEASE.get('isPrerelease')
    rc, so, _ = run(['gh', 'api', f'repos/{REPO}/releases/latest', '-q', '.tag_name'], 60)
    latest = so.strip() if rc == 0 else '?'
    missing = [x.format(v=V) for x in DESKTOP_ASSETS if x.format(v=V) not in ASSETS]
    ok = draft is False and pre is False and latest == TAG and not missing and run_ok(r)
    row('5', 'release', ok, f"desktop run {r or 'none found'}; draft={str(draft).lower()} pre={str(pre).lower()}; "
        f"releases/latest={latest}; missing assets: {' '.join(missing) or 'none'}", pending=draft is True or run_busy(r))


def main():
    say(f"DorkOS {V} post-publish check, {STARTED}, repo {REPO}")
    try:
        row_npm()
        tsha = row_tarball()
        row_homebrew(tsha)
        row_docker()
        row_community()
        row_release()
    finally:
        if not a.keep_work:
            shutil.rmtree(W, ignore_errors=True)
    fails = [x for x in ROWS if x['status'] == 'FAIL']
    pend = [x for x in ROWS if x['status'] == 'PENDING']
    result = 'FAIL' if fails else ('PENDING' if pend else 'PASS')
    secs = int(time.time() - T0)
    say(f"RESULT {V}: {result} ({len(ROWS) - len(fails) - len(pend)} pass, {len(fails)} fail, {len(pend)} pending) "
        f"in {secs // 60}m{secs % 60}s")
    (OUT / 'summary.json').write_text(json.dumps({
        'version': V, 'repo': REPO, 'started': STARTED,
        'finished': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'result': result, 'rows': ROWS}, indent=2) + '\n')
    return {'PASS': 0, 'FAIL': 1, 'PENDING': 3}[result]


sys.exit(main())
