#!/usr/bin/env python3
"""QA's release rows, run by the release-qa job on the packed tarball of P (DOR-5740).

These replace the checks QA used to run by hand on its own Mac before every release, so a daily
release can ship with that Mac switched off. Every row is a hard failure: there are no warnings.
Since Dec 19 the upgrade rows are the ONLY gate for database migrations and config schema changes
(the PM no longer approves those), so they are strict on purpose. A change that legitimately
shrinks a table or rewrites a config key says so in `scripts/release-qa/expect.json`, in the same
pull request, where a reviewer sees it. Dropping a table or removing a config key is declared by
the migration itself instead (see below).

Nothing here touches real data or a live account. Every home is a throwaway made under --work, the
data in it is invented (`seed/seed-home.ts`), the runtime is DorkOS's fake one, and the network is
cut to loopback before this file runs (`run.sh` puts it in its own network namespace; the `seal`
row proves the cut and nothing passes without it).

Rows:
  seal          no route off this machine: an outside address and a DNS name both fail
  tarball       the packed CLI reports the expected version, boots a fresh home, answers /health,
                and listens on loopback only
  fresh-*       the fresh-home rows: sharing defaults, a quiet first start, and the publish / share /
                unshare / take-down flow against a local stand-in for DorkOS Publish
  owner-*       owner and sign-in refusals on the front door (#5716)
  watchdog-*    a server whose load hangs is restarted once, then stopped
  cold-boots    N fresh starts in a row, every one answers
  old-on-seed   the last published version boots on the big made-up home (proves the seed, not P)
  migrations, rows-kept, integrity, audit, config, second-boot, going-back-direct, going-back-restore
                the upgrade from the last published version over that home
  memory        the candidate's resident memory on that home 5 s after boot, against the old build's; every
                reading is printed by process
  memory-settled the same 30 s later, once start-up work is over: median <= 1.10x the old build's
  turn          one turn on the fake runtime, start to finish
  browser       the app's page loads in Chromium with no page errors
  timing-boot   steady cold start: the candidate's second boot <= 1.10x the old build's, interleaved
                old/new/old on this machine, same home, medians of 10 starts a side
  timing-backup the pre-migration backup <= 1.10x + 10 s the previous release's on the same made-up data, fastest
                of 5 interleaved runs a side against the fastest (PM, Dec 23; medians printed too)

A table drop or a config key removal passes rows-kept and config only when a migration in the range
declares it (rowlib.py): a `DROP TABLE` in a new Drizzle migration, or a key in the config
migrations' removals.json. The PASS line names each one, with the rows a dropped table held.

Writes <out>/rows.txt (one line per row), <out>/rows.json, and <out>/go.txt holding the GO line
only when every row passed.

Usage: rows.py --work <dir run.sh prepared> --out <dir> --version X.Y.Z --p <full sha> [--repo owner/name]
"""
import argparse, hashlib, json, os, pathlib, re, shutil, signal, socket, sqlite3, statistics, subprocess, sys, threading, time
import urllib.error, urllib.parse, urllib.request

P = pathlib.Path
HERE = P(__file__).resolve().parent
sys.path.insert(0, str(HERE))   # -I leaves the script's own folder off the path
import rowlib
# The config keys each config migration removes, declared next to the migrations (rowlib says why).
CONFIG_REMOVALS = HERE.parents[2] / 'apps/server/src/services/core/config-migrations/removals.json'
ap = argparse.ArgumentParser()
ap.add_argument('--work', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--version', required=True)
ap.add_argument('--p', required=True)
ap.add_argument('--repo', default='dork-labs/dorkos')
ap.add_argument('--port', type=int, default=4810)
ap.add_argument('--cold-boots', type=int, default=10)
ap.add_argument('--timing-rounds', type=int, default=10)
ap.add_argument('--backup-rounds', type=int, default=5)
ap.add_argument('--only', default='', help='comma list of row groups (dev only; a partial run never writes go.txt)')
ap.add_argument('--plant', default='', help='dev only: break one thing to prove a row goes red (rows, config, audit)')
a = ap.parse_args()
W = P(a.work).resolve()
OUT = P(a.out).resolve(); OUT.mkdir(parents=True, exist_ok=True)
# A run starts from an empty output folder: an earlier run's stub log or rows must never count here.
for old in list(OUT.iterdir()):
    shutil.rmtree(old) if old.is_dir() and not old.is_symlink() else old.unlink()
LOGS = OUT / 'logs'; LOGS.mkdir()
EXPECT = json.loads((HERE.parent / 'expect.json').read_text())
ONLY = {x for x in a.only.split(',') if x}
PLANT = {x for x in a.plant.split(',') if x}
assert re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', a.version), 'version must be X.Y.Z'
assert re.fullmatch(r'[0-9a-f]{40}', a.p), 'p must be a full sha'
RES = []
LATER_S = 30   # the memory-settled row's reading comes this long after the memory row's


def out(s):
    print(s, flush=True)
    with open(OUT / 'rows.txt', 'a') as f: f.write(s + '\n')


def row(ok, name, detail):
    st = 'PASS' if ok else 'FAIL'
    RES.append({'row': name, 'status': st, 'detail': detail}); out(f'{st:<5} {name:<22} {detail}')
    return ok


def info(s): out(f'      {s}')


def want(group): return not ONLY or group in ONLY


def sh(cmd, **kw):
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, **kw)


# ---------------------------------------------------------------- installs (run.sh prepare made them)
def install(label):
    pkg = W / label / 'node_modules/dorkos'
    if not (pkg / 'dist/bin/cli.js').is_file(): return None
    meta = json.loads((pkg / 'package.json').read_text())
    journal = [e['tag'] for e in json.loads((pkg / 'dist/drizzle/meta/_journal.json').read_text())['entries']]
    return {'label': label, 'cli': pkg / 'dist/bin/cli.js', 'pkg': pkg, 'version': meta['version'], 'journal': journal}


NEW, OLD, OLDER = install('new'), install('old'), install('older')
if not NEW or not OLD:
    row(False, 'prepare', f'installs missing under {W} (new {bool(NEW)}, old {bool(OLD)}): run run.sh prepare first'); sys.exit(1)
info(f'candidate {NEW["version"]} ({len(NEW["journal"])} migrations), last published {OLD["version"]} ({len(OLD["journal"])} migrations)'
     + (f', previous {OLDER["version"]}' if OLDER else ''))


# ---------------------------------------------------------------- servers
API = f'http://127.0.0.1:{a.port}/api'
STUB_PORT = a.port + 61


def env(home, extra=None):
    e = {'PATH': os.environ['PATH'], 'LANG': 'C.UTF-8', 'HOME': str(home / 'home'), 'USER': 'qa', 'LOGNAME': 'qa',
         'TMPDIR': str(home / 'tmp'), 'DORK_HOME': str(home), 'CLAUDE_CONFIG_DIR': str(home / 'home/.claude'),
         'DORKOS_BOUNDARY': str(home), 'DORKOS_PORT': str(a.port), 'DORKOS_TEST_RUNTIME': 'true',
         'DORKOS_RELAY_ENABLED': 'false', 'TUNNEL_ENABLED': 'false', 'DORKOS_SEARCH_NO_EXTERNAL_HISTORY': 'true',
         'DORKOS_PUBLISH_URL': f'http://127.0.0.1:{STUB_PORT}/publish', 'DORKOS_CLOUD_URL': f'http://127.0.0.1:{STUB_PORT}/cloud',
         'DORKOS_CLOUD_API_URL': f'http://127.0.0.1:{STUB_PORT}/cloud'}
    e.update(extra or {})
    # Last, so nothing above can undo them: loopback only, and never counted as an install (DOR-5726).
    e.update({'DORKOS_HOST': '127.0.0.1', 'DO_NOT_TRACK': '1'})
    return e


def new_home(name):
    h = W / 'homes' / name
    if h.exists(): shutil.rmtree(h)
    for d in ('home/.claude', 'tmp'): (h / d).mkdir(parents=True)
    (h / '.dorkos-test-home').touch()
    return h


class Server:
    def __init__(self, build, home, label, extra=None):
        self.build, self.home, self.label = build, home, label
        self.log = LOGS / f'{label}.log'
        (home / 'instance.lock').unlink(missing_ok=True)
        self.t0 = time.monotonic()
        self.p = subprocess.Popen(['node', str(build['cli']), '--no-open'], env=env(home, extra), cwd=str(home),
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        self.version, self.boot_s = None, None
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        """Copy the server's output to its log, each line stamped with its arrival since spawn
        (`[+  12.345s] ...`), so a row can time a step from the server's own lines."""
        with open(self.log, 'ab') as f:
            for raw in iter(self.p.stdout.readline, b''):
                f.write(f'[+{time.monotonic() - self.t0:8.3f}s] '.encode() + raw); f.flush()

    def wait(self, timeout=300):
        while time.monotonic() - self.t0 < timeout:
            if self.p.poll() is not None: return None
            s, b = call('/health', 3)
            if s == 200:
                self.boot_s = time.monotonic() - self.t0
                self.version = (b or {}).get('version'); return self.version
            time.sleep(0.25)
        return None

    def rss_procs(self):
        """One `ps` snapshot of the server's process group, [(pid, resident kB, short name)], or None.
        `comm` is the process's name only, never its command line, which can hold a token. One `-o` a
        column: Linux's ps may read `pid=,rss=` as a single column titled `,rss=`."""
        try: return rowlib.parse_rss(sh(['ps', '-o', 'pid=', '-o', 'rss=', '-o', 'comm=', '-g', str(self.p.pid)]).stdout)
        except Exception: return None

    def stop(self):
        if self.p.poll() is None:
            try: os.killpg(self.p.pid, signal.SIGTERM)
            except ProcessLookupError: pass
            try: self.p.wait(45)
            except subprocess.TimeoutExpired:
                os.killpg(self.p.pid, signal.SIGKILL); self.p.wait(10)
        (self.home / 'instance.lock').unlink(missing_ok=True)


def group_pids(pgid):
    """Live (not zombie) processes in a process group, Linux /proc or ps elsewhere."""
    out_ = []
    if sys.platform.startswith('linux'):
        for d in P('/proc').iterdir():
            if not d.name.isdigit(): continue
            try: st = (d / 'stat').read_text().rsplit(')', 1)[1].split()
            except OSError: continue
            if int(st[2]) == pgid and st[0] != 'Z': out_.append(int(d.name))
    else:
        for ln in sh(['ps', '-o', 'pid=,pgid=,stat=', '-A']).stdout.splitlines():
            pid, g, stt = ln.split()[:3]
            if int(g) == pgid and not stt.startswith('Z'): out_.append(int(pid))
    return out_


def live_pids(pgid): return group_pids(pgid)


def listens(pid):
    """Whether a process holds a listening TCP socket on the rows' port."""
    if not sys.platform.startswith('linux'):
        return str(pid) in sh(['lsof', '-nP', f'-iTCP:{a.port}', '-sTCP:LISTEN', '-t']).stdout.split()
    try: fds = {os.readlink(f) for f in P(f'/proc/{pid}/fd').iterdir()}
    except OSError: return False
    inodes = {f[8:-1] for f in fds if f.startswith('socket:[')}
    for f in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            for ln in P(f).read_text().splitlines()[1:]:
                p = ln.split()
                if p[3] == '0A' and int(p[1].split(':')[1], 16) == a.port and p[9] in inodes: return True
        except OSError: pass
    return False


def boot(build, home, label, extra=None, timeout=300):
    s = Server(build, home, label, extra); v = s.wait(timeout)
    if v is None: s.stop()
    return s, v


def call(path, timeout=30, method='GET', body=None, headers=None):
    h = {'Origin': f'http://127.0.0.1:{a.port}', 'X-Client-Id': 'qa-release-rows'}
    h.update(headers or {})
    if body is not None: h['Content-Type'] = 'application/json'
    req = urllib.request.Request(API + path, method=method, headers=h, data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: s, t = r.status, r.read()
    except urllib.error.HTTPError as e: s, t = e.code, e.read()
    except Exception: return 0, None
    try: return s, json.loads(t or b'null')
    except Exception: return s, None


def listeners_off_loopback():
    """Every TCP listener in this network namespace that is not on loopback. run.sh gives the rows a
    namespace of their own, so whatever listens here is ours."""
    bad = []
    if sys.platform.startswith('linux'):
        for f, v6 in (('/proc/net/tcp', False), ('/proc/net/tcp6', True)):
            try: lines = P(f).read_text().splitlines()[1:]
            except OSError: continue
            for ln in lines:
                parts = ln.split()
                if parts[3] != '0A': continue
                addr, port = parts[1].split(':'); port = int(port, 16)
                if v6:
                    loop = addr in ('00000000000000000000000001000000',) or addr.startswith('0000000000000000FFFF0000') and addr.endswith('7F')
                else:
                    loop = addr.endswith('7F')   # little-endian: 127.x.x.x ends in 7F
                if not loop: bad.append(f'{"[" + addr + "]" if v6 else addr}:{port}')
    else:
        r = sh(['lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fn'])
        bad = [l[1:] for l in r.stdout.splitlines() if l.startswith('n') and not l[1:].startswith(('127.0.0.1:', '[::1]:', 'localhost:'))]
    return bad


# ---------------------------------------------------------------- database snapshots
def ro(home):
    return sqlite3.connect(f'file:{home}/dork.db?mode=ro', uri=True, timeout=30)


MAIN_IDS = [('agents', 'id'), ('pulse_schedules', 'id'), ('pulse_runs', 'id'), ('todos', 'id'), ('connection_operation_grants', 'id'),
            ('audit_events', 'seq'), ('rooms', 'id'), ('room_entries', 'id'), ('canvas_documents', 'id'), ('messages', 'rowid')]
# Every boot appends to these; "the same" means append-only for them.
GROWS = {'audit_events', 'activity_events'}


def flat(o, pre=''):
    if isinstance(o, dict) and o:
        r = {}
        for k, v in o.items(): r.update(flat(v, f'{pre}.{k}' if pre else k))
        return r
    return {pre: json.dumps(o, sort_keys=True)}


def snap(home, label):
    c = ro(home)
    try:
        have = {r[0] for r in c.execute("select name from sqlite_master where type='table'")}
        counts = {t: c.execute(f'select count(*) from "{t}"').fetchone()[0] for t in sorted(have) if not t.startswith('sqlite_')}
        ids = {t: {str(r[0]) for r in c.execute(f'select "{col}" from "{t}"')} for t, col in MAIN_IDS if t in have}
        mig = [r[0] for r in c.execute('select hash from __drizzle_migrations')]
        schema = '\n'.join(r[0] or '' for r in c.execute("select sql from sqlite_master where name not like 'sqlite_%' order by type, name"))
        integ = [r[0] for r in c.execute('pragma integrity_check')]
        fk = len(c.execute('pragma foreign_key_check').fetchall())
        recent = rowlib.recent_rows(c, have, rowlib.RETENTION, RUN_START)
    finally:
        c.close()
    cfgp = home / 'config.json'
    s = {'counts': counts, 'ids': ids, 'recent': recent, 'migrations': len(mig), 'dup': len(mig) - len(set(mig)),
         'schema': hashlib.sha256(schema.encode()).hexdigest(), 'integrity': integ, 'fk': fk,
         'cfg_sha': hashlib.sha256(cfgp.read_bytes()).hexdigest() if cfgp.exists() else None,
         'cfg': flat(json.loads(cfgp.read_text())) if cfgp.exists() else {},
         'backups': sorted(p.name for p in (home / 'backups').glob('dork-*-pre-*.db')) if (home / 'backups').is_dir() else []}
    (OUT / f'snap-{label}.json').write_text(json.dumps({k: v for k, v in s.items() if k not in ('ids', 'cfg')}
                                                       | {'cfg_keys': sorted(s['cfg'])}, indent=1))
    return s


# Every snapshot, the pre-migration backup included, empties the recorded turn text (DOR-4001,
# packages/db/src/snapshot-scrub.ts): a restored home has none, by design.
SNAPSHOT_SCRUBBED = {'turn_context_bodies'}


# The retention cut in every snapshot is measured from here (see rowlib.RETENTION).
RUN_START = time.time()


SHRUNK_RULES = {'shrinks': EXPECT.get('shrinks', {}), 'scrubbed': SNAPSHOT_SCRUBBED, 'retention': rowlib.RETENTION, 'grows': GROWS}


def shrunk(before, after, append_only_ok=False, restored=False):
    """Tables with fewer rows, and main-table ids that went missing (rowlib.shrunk)."""
    return rowlib.shrunk(before, after, **SHRUNK_RULES, append_only_ok=append_only_ok, restored=restored)


def watch_health(seconds=180):
    """Poll /health every second for `seconds` right after a boot first answers, before anything else
    is sent, and return the longest stretch with no answer. The first boot of an upgraded home starts
    its sweeps right after the port opens (after-listen.ts), and a sweep that holds SQLite's write lock
    leaves a person looking at a server that doesn't answer (Dec 8, Dec 11)."""
    worst, miss, end = 0.0, None, time.monotonic() + seconds
    while time.monotonic() < end:
        t = time.monotonic()
        if call('/health', 2)[0] == 200:
            if miss is not None: worst = max(worst, t - miss); miss = None
        elif miss is None: miss = t
        time.sleep(max(0.0, 1 - (time.monotonic() - t)))
    if miss is not None: worst = max(worst, time.monotonic() - miss)
    return round(worst, 1)


def settle(srv, quiet=10, cap=120):
    """Wait until the server's log has been quiet for `quiet` seconds (at most `cap`): the first boot on
    a big home does one-time work after it starts answering, and a person doesn't open the audit log in
    that first minute either. Returns the seconds waited."""
    t0 = time.monotonic(); last = srv.log.stat().st_size; since = time.monotonic()
    while time.monotonic() - t0 < cap:
        time.sleep(1)
        size = srv.log.stat().st_size
        if size != last: last, since = size, time.monotonic()
        elif time.monotonic() - since >= quiet: break
    return round(time.monotonic() - t0)


def audit_walk(planted_seq, planted_hash, home):
    """The walk, then a count: it must have checked every row the home held before this boot
    (all but the planted one), so a server that answers `ok` without walking can't pass."""
    c = ro(home)
    try: rows_before = c.execute('select coalesce(max(seq), 0) from audit_events').fetchone()[0]
    finally: c.close()
    ok, detail, checked = _audit_walk(planted_seq, planted_hash)
    if detail.startswith('HTTP 0'):
        # No answer in 15 min: a 1.2M-row walk can run long while the boot's turn-text sweep writes
        # alongside it (the server still answers /health). One more try once that has settled.
        info(f'audit walk got no answer ({detail}); /health {call("/health", 10)[0]}; trying once more')
        ok, detail, checked = _audit_walk(planted_seq, planted_hash)
    if ok and checked < rows_before - 1:
        return False, f'{detail}, but only {checked} of the {rows_before} rows the home held were checked'
    return ok, detail


def _audit_walk(planted_seq, planted_hash):
    """Walk the chain through the server, from the start to the end. The made-up home has exactly
    one broken link, planted on purpose: the walk must stop exactly there, and the chain after it
    must verify. Returns (ok, detail, rows checked)."""
    s, b = call('/audit/integrity', 900)
    if s != 200 or not isinstance(b, dict): return False, f'HTTP {s}', 0
    checked, q, first = 0, {}, None
    for _ in range(100000):
        if q:
            s, b = call('/audit/integrity?' + urllib.parse.urlencode(q), 900)
            if s != 200 or not isinstance(b, dict): return False, f'HTTP {s} after {checked}', checked
        checked += b.get('checked', 0)
        if not b.get('ok'):
            brk = (b.get('firstBreak') or {}).get('seq')
            if first is None and planted_seq is not None and brk == planted_seq:
                first = brk; q = {'fromSeq': planted_seq + 1, 'prevHash': planted_hash}; continue
            return False, f'break at seq {brk} (planted {planted_seq}; first planted seen {first}), checked {checked}', checked
        if 'nextFromSeq' not in b: break
        q = {'fromSeq': b['nextFromSeq'], 'prevHash': b['lastHash']}
    if planted_seq is None: return False, f'the seed planted no break, so the walk proves nothing (checked {checked})', checked
    if first is None: return False, f'the planted break at seq {planted_seq} was NOT reported (checked {checked})', checked
    return True, f'one break, at the planted seq {first}; the rest verifies; checked {checked}', checked


def backup_seconds(log):
    """How long the pre-migration backup took, measured the same way on every build: from the last
    `[Config] Loaded` line (every build prints it just before the data update starts) to
    `[DB] Snapshot taken before migrating`, by the arrival stamps Server writes. A fixed start line,
    not "the line before", so a line printed during the backup can't shrink the measure to nothing.
    (Only newer builds log `backup done (<duration>)`, so that can't be the measure when the
    baseline is an older release.) None when either line is missing or the gap isn't positive."""
    if not log.exists(): return None
    stamped = re.findall(r'^\[\+\s*([0-9.]+)s\] (.*)$', log.read_text(errors='replace'), re.M)
    start = None
    for t, line in stamped:
        if '[Config] Loaded' in line: start = float(t)
        elif 'Snapshot taken before migrating' in line:
            gap = round(float(t) - start, 2) if start is not None else None
            return gap if gap and gap > 0 else None
    return None


def seed_home(build, home, label):
    """A home holding `build`'s schema (its own first start makes it), filled with the made-up data:
    the same seed and scale every time. Returns (ok, manifest, detail)."""
    srv, v = boot(build, home, f'{label}-first'); srv.stop()
    if v is None: return False, {}, f'{build["version"]} did not boot an empty home'
    man_p = OUT / f'seed-manifest-{label}.json'
    r = sh(['node', str(W / 'seed.mjs'), '--db', str(home / 'dork.db'), '--stats', str(HERE.parent / 'seed/seed-stats.json'),
            '--manifest', str(man_p), '--scale', os.environ.get('RELEASE_QA_SEED_SCALE', '1')],
           env=os.environ | {'RELEASE_QA_SQLITE_FROM': str(build['pkg'] / 'package.json')}, timeout=3600)
    (LOGS / f'seed-{label}.log').write_text(r.stdout + r.stderr)
    man = json.loads(man_p.read_text()) if man_p.exists() else {}
    return r.returncode == 0, man, f'seed {man.get("rows")} rows, exit {r.returncode}' + (f': {r.stderr.strip()[-200:]}' if r.returncode else '')


def backup_samples(seed_copy, rounds):
    """Pre-migration backups, interleaved: the last published version upgrading a copy of a home the release
    before it seeded, then the candidate upgrading a copy of the old build's seeded home, `rounds` times each.
    One sample against one on a shared runner is noise. Three a side were too (0.161.0: one side's own
    runs spread 36-64 s), so the row takes five and judges the fastest of each, at 1.10x + 10 s (rowlib.backup_verdict).
    Returns (candidate seconds, previous seconds, why not)."""
    if not OLDER: return [], [], 'no previous release installed (run.sh prepare --older); a migrating range needs it'
    if not [t for t in OLD['journal'] if t not in OLDER['journal']]:
        return [], [], f'{OLD["version"]} added no migration over {OLDER["version"]}, so it never took a backup to compare with'
    older_home = new_home('backup-older')
    if not seed_home(OLDER, older_home, 'older')[0]:
        shutil.rmtree(older_home)
        return [], [], f'could not seed a home on {OLDER["version"]}'
    cands, prevs = [], []
    for i in range(rounds):
        for build, src, bag in ((OLD, older_home, prevs), (NEW, seed_copy, cands)):
            h = W / 'homes/backup-sample'
            if h.exists(): shutil.rmtree(h)
            shutil.copytree(src, h, symlinks=True)
            label = f'backup-{build["label"]}-{i}'
            srv, v = boot(build, h, label, timeout=1800)
            if srv.p.poll() is None: srv.stop()
            s = backup_seconds(LOGS / f'{label}.log')
            if s is not None: bag.append(s)
            shutil.rmtree(h)
    shutil.rmtree(older_home)
    if rounds < 1: return cands, prevs, '--backup-rounds must be at least 1'
    return cands, prevs, None if len(cands) == len(prevs) == rounds else 'not every upgrade logged its snapshot line'


# ================================================================ seal
if True:
    import errno
    # Sealed means no route at all: the connect must fail at once with "network unreachable". A
    # timeout means packets left and something dropped them, which is a firewall, not a seal.
    s = socket.socket(); s.settimeout(3)
    try: r = s.connect_ex(('1.1.1.1', 443))
    except OSError as e: r = e.errno or -1
    finally: s.close()
    no_route = r in (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EPERM, errno.EACCES)
    try: socket.getaddrinfo('registry.npmjs.org', 443); dns = 'resolved'
    except OSError: dns = 'failed'
    # On Linux no interface but loopback may be up. (A namespace also lists the kernel's tunnel
    # devices, gre0, sit0 and the like, which exist but are down and carry nothing.) Asked of the
    # kernel through a socket, which answers for this process's own network namespace. Never read
    # /sys/class/net: `unshare --net` makes no new mount namespace, so sysfs still shows the host's
    # interfaces (eth0, docker0 on a GitHub runner) and the seal would never pass there.
    nics = None
    if sys.platform.startswith('linux'):
        import fcntl, struct
        nics = []
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as q:
            for _, n in sorted(socket.if_nameindex(), key=lambda x: x[1]):
                req = struct.pack('16sh22x', n.encode()[:15], 0)
                try: flags = struct.unpack('16sh22x', fcntl.ioctl(q.fileno(), 0x8913, req))[1]   # SIOCGIFFLAGS
                except OSError: nics.append(f'{n}(flags unreadable)'); continue
                if flags & 0x1 and n != 'lo': nics.append(n)   # IFF_UP
    only_lo = nics is None or nics == []
    sealed = no_route and dns == 'failed' and only_lo
    row(sealed, 'seal', f'connect 1.1.1.1:443 -> {errno.errorcode.get(r, r) if r else "CONNECTED"} (want no route); '
        f'DNS registry.npmjs.org {dns}; interfaces up besides loopback {nics if nics is not None else "n/a (not Linux)"}')
    if not sealed:
        info('not sealed: no further rows run, and there is no GO'); sys.exit(1)

stub = None


def start_stub(routes_file):
    global stub
    log = OUT / 'stub-calls.log'
    stub = subprocess.Popen(['python3', '-I', str(HERE / 'publish-stub.py'), str(STUB_PORT), str(log), str(routes_file)],
                            stdout=open(LOGS / 'stub.log', 'ab'), stderr=subprocess.STDOUT)
    time.sleep(1)
    return log


try:
    # ============================================================ tarball
    if want('tarball'):
        r = sh(['node', str(NEW['cli']), '--version'], env=env(new_home('version')), timeout=60)
        cli_v = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else ''
        h = new_home('tarball')
        srv, v = boot(NEW, h, 'tarball')
        lb = listeners_off_loopback() if v else []
        if srv.p.poll() is None: srv.stop()
        row(cli_v.endswith(a.version) and NEW['version'] == a.version and v == a.version and not lb, 'tarball',
            f'package {NEW["version"]}, --version "{cli_v}", /health {v} in {srv.boot_s and round(srv.boot_s, 1)} s, '
            f'off-loopback listeners {lb or "none"} (want {a.version})')

    # ============================================================ fresh home
    if want('fresh'):
        h = new_home('fresh')
        routes = W / 'routes.json'; shutil.copy(HERE / 'publish-stub-routes-sharing-off.json', routes)
        slog = start_stub(routes)
        srv, v = boot(NEW, h, 'fresh')
        if not v:
            row(False, 'fresh-boot', 'the candidate did not boot a fresh home')
        else:
            def counted():
                return sum(1 for l in open(slog) if re.search(r' /publish| [^ ]*/v1/instances/publish-credential$', l)) if slog.exists() else 0
            flag = json.loads((h / 'config.json').read_text()).get('publishedPages', {}).get('enabled')
            row(flag is True, 'fresh-default', f'publishedPages.enabled after a fresh first start: {flag}')
            call('/config'); time.sleep(3)
            q = counted()
            c = ro(h); aud = c.execute("select count(*) from audit_events where action like 'page.%'").fetchone()[0]; c.close()
            nk = srv.log.read_text(errors='replace').count('gave no Publish key')
            row(q == 0 and aud == 0 and nk == 0, 'fresh-publish-quiet', f'Publish calls {q}, page.* audit rows {aud}, "no key" warnings {nk}')
            k, _ = call('/publishing-key', 15, 'PUT', {'key': 'qa-fake-key'})
            l, _ = call('/pages', 20); time.sleep(2)
            c2 = counted()
            row(c2 > q, 'fresh-publish-control', f'PUT /publishing-key {k}; GET /pages {l}; Publish calls {q} -> {c2} (must rise)')
            st, b = call('/pages/qa-page-1/password', 20, 'POST', {'pageId': 'qa-page-1'})
            b = b or {}
            row(st == 501 and b.get('code') == 'sharing_off' and b.get('title') == 'Sharing pages is off.'
                and b.get('detail') == 'Sharing is switched off in DorkOS Publish. Unsharing and take-down still work.',
                'fresh-sharing-off', f'POST password -> {st} code {b.get("code")} title {b.get("title")!r}')
            r = sh(['python3', '-I', str(HERE / 'fresh-publish-flow.py'), f'http://127.0.0.1:{a.port}', str(h / 'home'), str(routes), str(slog), str(OUT)], timeout=300)
            flows = 0
            for ln in r.stdout.splitlines():
                m = re.match(r'^(PASS|FAIL)\s+(\S+)\s+(.*)$', ln)
                if m: row(m.group(1) == "PASS", f"fresh-{m.group(2)}", m.group(3)[:700]); flows += 1
            if flows < 6: row(False, 'fresh-flow', f'{flows} of 6 flow steps reported; exit {r.returncode}: {r.stderr.strip()[-300:]}')
            lb = listeners_off_loopback()
            row(not lb, 'fresh-loopback', f'off-loopback listeners {lb or "none"}')
            srv.stop()
        stub.terminate(); stub = None

    # ============================================================ owner refusals (#5716)
    if want('owner'):
        BODY = {'name': 'qa-m1-probe', 'connection': {'transport': 'stdio', 'command': '/usr/bin/true', 'args': []}, 'enabled': False}
        BARE = {'User-Agent': '', 'Accept': ''}
        mf = lambda h: h / 'mcp/global-servers.json'
        fp = lambda h: hashlib.sha256(mf(h).read_bytes()).hexdigest()[:16] if mf(h).exists() else 'absent'

        def m1(extra=None):
            """The M1 request shape: Host and Content-Type only, no Origin, no client id."""
            hd = {'Content-Type': 'application/json', 'User-Agent': 'qa', 'Accept': '*/*'} | (extra or {})
            req = urllib.request.Request(API + '/mcp-servers', method='POST', headers=hd, data=json.dumps(BODY).encode())
            try:
                with urllib.request.urlopen(req, timeout=15) as r: return r.status, json.loads(r.read() or b'{}')
            except urllib.error.HTTPError as e:
                try: return e.code, json.loads(e.read() or b'{}')
                except Exception: return e.code, {}
            except Exception: return 0, {}

        h = new_home('owner')
        pw = hashlib.sha256(os.urandom(32)).hexdigest()
        r = sh(['node', str(NEW['cli']), 'computer', 'password', 'set', '--email', 'qa-owner@example.invalid', '--password', pw], env=env(h), timeout=120)
        made = 'Computer password set' in (r.stdout + r.stderr)
        if not made: row(False, 'owner-setup', f'computer password set exit {r.returncode}: {(r.stdout + r.stderr).strip()[-200:]}')
        for signin in (False, True):
            cp = h / 'config.json'; cfg = json.loads(cp.read_text()) if cp.exists() else {}
            cfg.setdefault('auth', {})['enabled'] = signin; cp.write_text(json.dumps(cfg, indent=2))
            srv, v = boot(NEW, h, f'owner-signin-{"on" if signin else "off"}')
            if not v: row(False, f'owner-signin-{"on" if signin else "off"}', 'did not boot'); continue
            b0 = fp(h); st, body = m1(); b1 = fp(h)
            if signin:
                row(st in (401, 403) and b0 == b1, 'owner-signin-on', f'owner, sign-in on, M1 POST /mcp-servers: {st}; file {b0} -> {b1}')
            else:
                row(st == 403 and body.get('code') == 'operator_only' and b0 == b1, 'owner-signin-off',
                    f'owner, sign-in off, M1 POST: {st} {body.get("code")}; file {b0} -> {b1}')
            srv.stop()
        pw = None
        h = new_home('ownerless')
        srv, v = boot(NEW, h, 'ownerless')
        if v:
            b0 = fp(h); st, _ = m1({'Origin': 'https://evil.example'}); b1 = fp(h)
            row(400 <= st < 500 and b0 == b1, 'owner-cross-site', f'no owner, Origin https://evil.example, M1 POST: {st}; file {b0} -> {b1}')
            st, _ = m1(); has = mf(h).exists() and 'qa-m1-probe' in mf(h).read_text()
            row(200 <= st < 300 and has, 'owner-local-allowed', f'no owner, trusted local M1 POST: {st}; server written {has} (control: the write path works)')
            srv.stop()
        else: row(False, 'owner-cross-site', 'ownerless home did not boot')

    # ============================================================ watchdog
    if want('watchdog'):
        wd = W / 'wd'
        if wd.exists(): shutil.rmtree(wd)
        shutil.copytree(W / 'new', wd, symlinks=True)
        srvjs = wd / 'node_modules/dorkos/dist/server/index.js'
        lines = srvjs.read_text().split('\n'); i = 1 if lines[0].startswith('#!') else 0
        lines.insert(i, "{const __qf=await import('node:fs');const __m=process.env.QA_HANG_MARK;"
                        "if(process.env.QA_HANG_MODE==='always'||!__qf.existsSync(__m)){try{__qf.writeFileSync(__m,String(process.pid))}catch{}"
                        "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}}")
        srvjs.write_text('\n'.join(lines))
        WD = {'label': 'wd', 'cli': wd / 'node_modules/dorkos/dist/bin/cli.js'}
        for mode in ('once', 'always'):
            h = new_home(f'wd-{mode}')
            srv = Server(WD, h, f'watchdog-{mode}', {'QA_HANG_MODE': mode, 'QA_HANG_MARK': str(h / 'tmp/hang.mark')})
            if mode == 'once':
                v = srv.wait(240)
                msg = srv.log.read_text(errors='replace')
                row(v is not None and re.search(r'did not finish loading in .* s\. Starting it again\.', msg) is not None,
                    'watchdog-retry', f'a hung first load: /health from the retry {v is not None} after {srv.boot_s and round(srv.boot_s)} s; "Starting it again." {"yes" if "Starting it again." in msg else "NO"}')
                # End the retry as a person would (the launched process is the stuck one); the stuck one must go with it.
                everyone = [int(d.name) for d in P('/proc').iterdir() if d.name.isdigit()] if sys.platform.startswith('linux') else group_pids(srv.p.pid)
                retry = [x for x in everyone if x != srv.p.pid and listens(x)]
                for x in retry: os.kill(x, signal.SIGTERM)
                try: srv.p.wait(30)
                except subprocess.TimeoutExpired: pass
                rc = srv.p.poll()
                left = live_pids(srv.p.pid)
                row(bool(retry) and rc == -signal.SIGKILL and not left, 'watchdog-stuck-ends',
                    f'after SIGTERM to the retry {retry}: the stuck process exit {rc} (want -9, SIGKILL), processes left {left or "none"}')
                srv.stop()
            else:
                seen = False
                while time.monotonic() - srv.t0 < 300 and srv.p.poll() is None:
                    seen = seen or call('/health', 2)[0] == 200; time.sleep(1)
                msg = srv.log.read_text(errors='replace')
                rc = srv.p.poll(); srv.stop()
                row(not seen and 'Starting it again.' in msg and 'It was stopped after one retry.' in msg and rc is not None,
                    'watchdog-one-retry', f'every load hangs: /health ever {seen}; one retry then stopped {"It was stopped after one retry." in msg}; exit {rc}')
        shutil.rmtree(wd)

    # ============================================================ cold boots
    if want('cold'):
        times, fails = [], 0
        for i in range(a.cold_boots):
            h = new_home('cold')
            srv, v = boot(NEW, h, f'cold-{i}', timeout=120)
            if v: times.append(srv.boot_s); srv.stop()
            else: fails += 1
            shutil.rmtree(h)
        row(fails == 0 and len(times) == a.cold_boots, 'cold-boots', f'{len(times)}/{a.cold_boots} fresh starts answered; '
            f'median {times and round(statistics.median(times), 1)} s, max {times and round(max(times), 1)} s')

    # ============================================================ upgrade over the big made-up home
    if want('upgrade'):
        H = new_home('upgrade')
        seeded, man, sdetail = seed_home(OLD, H, 'old')
        r = sh(['python3', '-I', str(HERE.parent / 'seed/seed-config.py'), str(H / 'config.json'), str(OUT / 'seed-config.json')])
        cfg_seed = json.loads((OUT / 'seed-config.json').read_text()) if r.returncode == 0 else None
        info(f'config seeded: {r.stdout.strip()[-300:]}{r.stderr.strip()[-300:]}')
        pseq, phash = (man.get('audit') or {}).get('brokenSeq'), (man.get('audit') or {}).get('brokenHash')
        # The control: the OLD build must live with this home, or the seed is wrong and nothing below means anything.
        srv, v = boot(OLD, H, 'old-on-seed', timeout=900)
        gap_old = watch_health() if v else None
        if v: info(f'{OLD["version"]} first boot on the seed: longest /health silence {gap_old} s in its first 3 min; settled {settle(srv)} s after')
        aw = audit_walk(pseq, phash, H) if v else (False, 'not booted')
        if srv.p.poll() is None: srv.stop()
        # A seed the old build complains about is a seed that tests the complaints, not the upgrade: count them.
        warns = re.findall(r'(?:WARN|ERROR)\s+(\[[^\]]+\][^{\n]{0,60})', srv.log.read_text(errors='replace'))
        top = sorted({w: warns.count(w) for w in set(warns)}.items(), key=lambda x: -x[1])[:4]
        info(f'warnings while {OLD["version"]} booted the seed: {len(warns)}; most common {top}')
        seed_ok = seeded and v == OLD['version'] and cfg_seed is not None and aw[0] and len(warns) <= 200
        row(seed_ok, 'old-on-seed', f'{sdetail}; {OLD["version"]} boots on it: {v} in '
            f'{srv.boot_s and round(srv.boot_s, 1)} s, {len(warns)} warnings (at most 200); audit on {OLD["version"]}: {aw[1]}')
        if seed_ok:
            before = snap(H, 'baseline')
            if 'rows' in PLANT: info('PLANTED: one to-do row deleted after the baseline')
            seed_copy = W / 'seed-home'
            if seed_copy.exists(): shutil.rmtree(seed_copy)
            shutil.copytree(H, seed_copy, symlinks=True)   # the old build's home, for timing and memory
            pending = [t for t in NEW['journal'] if t not in OLD['journal']]
            info(f'migrations the candidate adds: {len(pending)} {pending}')
            if 'audit' in PLANT:
                info('PLANTED: the audit walk is told to expect the break one row later than the seed put it')
                pseq += 1
            srv, v = boot(NEW, H, 'cand1', timeout=1800)
            first_boot = srv.boot_s
            if v and 'stall' in PLANT:   # proof the row goes red: freeze the candidate 8 s, 20 s into its watch
                info('PLANTED: the candidate is frozen (SIGSTOP) for 8 s during its first-boot watch')
                threading.Timer(20, lambda: (os.killpg(srv.p.pid, signal.SIGSTOP), time.sleep(8), os.killpg(srv.p.pid, signal.SIGCONT))).start()
            gap_new = watch_health() if v else None
            if v: info(f'{a.version} settled {settle(srv)} s after its 3-min /health watch')
            aw1 = audit_walk(pseq, phash, H) if v else (False, 'not booted')
            if srv.p.poll() is None: srv.stop()
            if 'rows' in PLANT:
                with sqlite3.connect(H / 'dork.db') as c: c.execute('delete from todos where rowid=(select max(rowid) from todos)')
            if 'config' in PLANT:
                # A kept value moved, as a careless config migration would move it.
                target = (cfg_seed or {}).get('kept', ['ui.theme'])[0]
                cfg = json.loads((H / 'config.json').read_text()); cur = cfg
                *parents, leaf = target.split('.')
                for k in parents: cur = cur.setdefault(k, {})
                cur[leaf] = 'qa-planted'
                (H / 'config.json').write_text(json.dumps(cfg, indent=2)); info(f'PLANTED: {target} changed after the upgrade')
            if not v:
                row(False, 'cand-boots', f'{a.version} did not come up on the upgraded home (log: logs/cand1.log)')
            else:
                after = snap(H, 'upgraded')
                info(f'first boot after upgrade: {round(first_boot, 1)} s (absolute, reported every run)')
                newb = [b for b in after['backups'] if b not in before['backups']]
                mig_ok = after['migrations'] == len(NEW['journal']) and after['dup'] == 0 and after['migrations'] - before['migrations'] == len(pending)
                if pending:
                    bm = None
                    if len(newb) == 1:
                        with sqlite3.connect(f'file:{H}/backups/{newb[0]}?mode=ro', uri=True) as c:
                            bm = c.execute('select count(*) from __drizzle_migrations').fetchone()[0]
                    bk_ok, bd = bm == before['migrations'], f'one pre-migration backup holding {bm} migrations (want {before["migrations"]}): {newb}'
                else:
                    bk_ok, bd = not newb, f'nothing pending; new backups {len(newb)} (want 0)'
                row(mig_ok and bk_ok, 'migrations', f'{before["migrations"]} -> {after["migrations"]} (journal {len(NEW["journal"])}, pending {len(pending)}), duplicates {after["dup"]}; {bd}')
                try: drops, why_drops = rowlib.declared_drops(NEW['pkg'] / 'dist/drizzle', pending), ''
                except OSError as e: drops, why_drops = {}, f'; could not read the range\'s migration SQL, so nothing is declared: {e}'
                ok, detail = rowlib.rows_kept(before, after, drops, **SHRUNK_RULES)
                row(ok, 'rows-kept', detail + why_drops)
                row(after['integrity'] == ['ok'] and after['fk'] == 0, 'integrity', f'integrity_check {after["integrity"][:3]}, foreign_key_check {after["fk"]}')
                row(aw1[0], 'audit', f'on {a.version}: {aw1[1]}')
                # The first boot after the upgrade keeps answering: its longest /health silence in the first
                # 3 min is at most 5 s, or 1.10x the old build's own first boot on the same home if that was
                # longer (a stall the last release already had is reported, not blamed on this one).
                bar = max(5.0, 1.10 * (gap_old or 0))
                row(gap_new is not None and gap_new <= bar, 'first-boot-answers',
                    f'longest /health silence in the first 3 min: candidate {gap_new} s, {OLD["version"]} {gap_old} s on the same home (bar {bar:.1f} s)')
                # Config: every key the home had keeps its value, unless expect.json names it; seeded user values and legacy keys survive.
                allowed = set(EXPECT.get('config', {})) | {'__internal__.migrations.version', 'permissions.upgradeSweptVersion'}
                under = lambda k: any(k == x or k.startswith(x + '.') for x in allowed)
                # A key a config migration in the range declares it removes may go (and only go: a new value still fails).
                cfg_decl = rowlib.declared_config_removals(rowlib.load_config_removals(CONFIG_REMOVALS), OLD['version'], NEW['version'])
                changed, cfg_gone = rowlib.config_changes(before['cfg'], after['cfg'], under, cfg_decl)
                gone_keys = {k for k, _ in cfg_gone}
                added = sorted(k for k in after['cfg'] if k not in before['cfg'])
                # The seeded paths count only where the OLD build kept them through its own boot: a key the old
                # build already drops says nothing about the candidate. At least one must be there, or the
                # config seed proved nothing.
                seeded = (cfg_seed or {}).get('kept', [])
                below = lambda p, cfg: [k for k in cfg if k == p or k.startswith(p + '.')]
                live = [p for p in seeded if below(p, before['cfg'])]
                dropped_by_old = [p for p in seeded if p not in live]
                lost_seed = sorted(k for p in live for k in below(p, before['cfg']) if after['cfg'].get(k) != before['cfg'][k] and k not in gone_keys)
                row(not changed and not lost_seed and bool(live), 'config',
                    f'{len(before["cfg"])} keys; changed or removed {changed or "none"}; '
                    + ''.join(f'removed as declared: {k} ({why}); ' for k, why in cfg_gone)
                    + f'added {len(added)}; seeded paths the candidate kept '
                    f'{sum(1 for p in live if not below(p, {k: 1 for k in lost_seed}))}/{len(live)}'
                    + (f' (LOST {lost_seed})' if lost_seed else '') + (f'; already dropped by {OLD["version"]} itself: {dropped_by_old}' if dropped_by_old else ''))
                # Second boot: nothing re-migrates.
                srv2, v2 = boot(NEW, H, 'cand2', timeout=900)
                if srv2.p.poll() is None: srv2.stop()
                again = snap(H, 'second-boot')
                diffs = [n for n, same in [('version', v2 == a.version), ('migrations', again['migrations'] == after['migrations']),
                                           ('schema', again['schema'] == after['schema']), ('config bytes', again['cfg_sha'] == after['cfg_sha']),
                                           ('backups', again['backups'] == after['backups']), ('rows', not shrunk(after, again))] if not same]
                row(not diffs, 'second-boot', f'{v2} in {srv2.boot_s and round(srv2.boot_s, 1)} s; ' + ('identical: migrations, schema, config bytes, backups; nothing shrank' + rowlib.aged_out(after, again, rowlib.RETENTION) if not diffs else f'DIFFERS: {diffs}'))
                # Going back, directly: the old build on the upgraded home.
                srv3, v3 = boot(OLD, H, 'back-direct', timeout=900)
                st3 = call('/config')[0] if v3 else None
                if srv3.p.poll() is None: srv3.stop()
                back = snap(H, 'going-back-direct')
                bad3 = shrunk(again, back)
                row(v3 == OLD['version'] and st3 == 200 and not bad3 and back['integrity'] == ['ok'], 'going-back-direct',
                    f'{OLD["version"]} on the upgraded home: {v3}, /config {st3}, integrity {back["integrity"][:2]}' + (f'; SHRANK {bad3}' if bad3 else '; rows kept') + rowlib.aged_out(again, back, rowlib.RETENTION))
                # Going back by restoring the backup the upgrade made.
                if newb:
                    for sfx in ('', '-wal', '-shm'): (H / f'dork.db{sfx}').unlink(missing_ok=True)
                    shutil.copy2(H / 'backups' / newb[0], H / 'dork.db')
                    srv4, v4 = boot(OLD, H, 'back-restore', timeout=900)
                    if srv4.p.poll() is None: srv4.stop()
                    rest = snap(H, 'going-back-restore')
                    bad4 = shrunk(before, rest, restored=True)
                    scrubbed = {t: rest['counts'].get(t) for t in SNAPSHOT_SCRUBBED if t in rest['counts']}
                    row(v4 == OLD['version'] and rest['migrations'] == before['migrations'] and not bad4 and not any(scrubbed.values()),
                        'going-back-restore',
                        f'restored {newb[0]}: {OLD["version"]} boots {v4}, migrations {rest["migrations"]} (baseline {before["migrations"]}); '
                        f'recorded turn text in the restored home {scrubbed} (the backup empties it, DOR-4001)'
                        + (f'; SHRANK {bad4}' if bad4 else '; every other row = baseline') + rowlib.aged_out(before, rest, rowlib.RETENTION, skip=SNAPSHOT_SCRUBBED))
                elif not pending:
                    row(True, 'going-back-restore', 'nothing pending, so the upgrade made no backup to restore (direct going-back is the path)')
                else:
                    row(False, 'going-back-restore', f'{len(pending)} migration(s) were pending but the upgrade left no backup to restore')

                # ==================================================== memory + timing, on the same home
                if want('timing'):
                    # Backup first, while the seed copy is still exactly the home cand1 upgraded. Only when the range
                    # migrates; both sides read from each build's own log lines.
                    if not pending:
                        row(True, 'timing-backup', 'nothing pending: no pre-migration backup to time')
                    else:
                        cands, prevs, why = backup_samples(seed_copy, a.backup_rounds)
                        bv = rowlib.backup_verdict(cands, prevs)
                        nums = (f'fastest candidate {bv["min_new"]} s vs {OLD["version"]} upgrading from {OLDER and OLDER["version"]} '
                                f'{bv["min_old"]} s = {bv["min_ratio"]:.2f}x; bar 1.10x + 10 s = {bv["bar"]} s, margin {bv["margin"]} s; medians {bv["med_new"]} s vs {bv["med_old"]} s = '
                                f'{bv["med_ratio"]:.2f}x (printed, not judged); ') if 'min_new' in bv else ''
                        row(not why and bv['ok'], 'timing-backup', f'pre-migration backup on the same made-up data, {a.backup_rounds} interleaved runs a side: '
                            f'{nums}runs new {cands} old {prevs}{"; " + why if why else ""}')
                    up_home = W / 'homes/upgraded-for-timing'
                    if up_home.exists(): shutil.rmtree(up_home)
                    # An upgraded home for the candidate: the seed copy, upgraded once (its first boot is not timed).
                    shutil.copytree(seed_copy, up_home, symlinks=True)
                    s0, v0 = boot(NEW, up_home, 'timing-upgrade', timeout=1800)
                    if s0.p.poll() is None: s0.stop()
                    # Second boot against second boot (PM, Dec 15): the candidate's home just had its untimed
                    # upgrade boot, so the old build's home gets one untimed boot too. Without it, boot-time
                    # work (the turn-text sweep's backlog) lands on one side only.
                    sw, vw = boot(OLD, seed_copy, 'timing-old-warm', timeout=900)
                    if sw.p.poll() is None: sw.stop()
                    olds, news, rss_o, rss_n, late_o, late_n = [], [], [], [], [], []
                    for i in range(a.timing_rounds):
                        for build, home, bag, rbag, lbag in ((OLD, seed_copy, olds, rss_o, late_o), (NEW, up_home, news, rss_n, late_n)):
                            sx, vx = boot(build, home, f'timing-{build["label"]}-{i}', timeout=900)
                            if vx:
                                bag.append(sx.boot_s); time.sleep(5)
                                procs = sx.rss_procs()   # one snapshot: the split printed is the number judged
                                kb = rowlib.rss_total(procs or [])
                                if kb: rbag.append(kb)   # a reading of nothing is no reading, never 0 MB
                                # Once more when start-up work is over: this one hardly moves between boots.
                                time.sleep(LATER_S)
                                late = sx.rss_procs(); lkb = rowlib.rss_total(late or [])
                                if lkb: lbag.append(lkb)
                                info(f'memory {build["version"]} boot {i + 1}: judged, 5 s after /health: {rowlib.rss_detail(procs)}; '
                                     f'judged as settled, {LATER_S} s later: {rowlib.rss_detail(late)}')
                            if sx.p.poll() is None: sx.stop()
                    sx, vx = boot(OLD, seed_copy, 'timing-old-last', timeout=900)   # old/new/.../old: the run ends on the old build
                    if vx: olds.append(sx.boot_s)
                    if sx.p.poll() is None: sx.stop()
                    if len(olds) == a.timing_rounds + 1 and len(news) == a.timing_rounds:
                        ratio = statistics.median(news) / statistics.median(olds)
                        row(ratio <= 1.10, 'timing-boot', f'second boot, median of interleaved runs: candidate {statistics.median(news):.2f} s vs {OLD["version"]} '
                            f'{statistics.median(olds):.2f} s = {ratio:.2f}x (bar 1.10x); runs new {[round(x, 2) for x in news]} old {[round(x, 2) for x in olds]}')
                    else:
                        row(False, 'timing-boot', f'not every timed boot came up: new {len(news)}/{a.timing_rounds}, old {len(olds)}/{a.timing_rounds + 1}')
                    ok, detail = rowlib.memory_verdict(rss_n, rss_o, a.timing_rounds, OLD['version'])
                    row(ok, 'memory', detail)
                    ok, detail = rowlib.settled_verdict(late_n, late_o, a.timing_rounds, OLD['version'], LATER_S)
                    row(ok, 'memory-settled', detail)
                    shutil.rmtree(up_home)
                shutil.rmtree(seed_copy)

    # ============================================================ one fake-runtime turn
    if want('turn'):
        h = new_home('turn')
        proj = h / 'agents/qa'; proj.mkdir(parents=True)
        srv, v = boot(NEW, h, 'turn')
        if v:
            sid = str(__import__('uuid').uuid4())
            st, b = call(f'/sessions/{sid}/messages', 60, 'POST', {'content': 'Say hello.', 'cwd': str(proj), 'create': True})
            canon = (b or {}).get('sessionId') or (b or {}).get('id') or sid
            ended = False
            for _ in range(120):
                c = ro(h)
                try: ended = c.execute("select count(*) from session_events where session_id=? and payload like '%turn_end%'", (canon,)).fetchone()[0] > 0
                finally: c.close()
                if ended: break
                time.sleep(0.5)
            row(st == 202 and ended, 'turn', f'POST /sessions/:id/messages -> {st}; turn_end recorded for the session: {ended}'
                + ('' if st == 202 else f'; answer {json.dumps(b)[:300]}'))
            srv.stop()
        else: row(False, 'turn', 'did not boot')

    # ============================================================ browser smoke
    if want('browser'):
        h = new_home('browser')
        srv, v = boot(NEW, h, 'browser')
        if v:
            r = sh(['node', str(HERE / 'browser-smoke.mjs'), f'http://127.0.0.1:{a.port}/'], timeout=180, env=os.environ | {'DO_NOT_TRACK': '1'})
            m = re.search(r'^(PASS|FAIL)\s+(.*)$', r.stdout, re.M)
            row(bool(m) and m.group(1) == 'PASS', 'browser', (m.group(2) if m else f'no verdict; exit {r.returncode}: {r.stderr.strip()[-300:]}')[:400])
            srv.stop()
        else: row(False, 'browser', 'did not boot')
finally:
    if stub: stub.terminate()

# ---------------------------------------------------------------- verdict
(OUT / 'rows.json').write_text(json.dumps({'version': a.version, 'p': a.p, 'old': OLD['version'], 'rows': RES}, indent=1))
failed = [r['row'] for r in RES if r['status'] != 'PASS']
REQUIRED = ['seal', 'tarball', 'fresh-default', 'fresh-publish-quiet', 'fresh-publish-control', 'fresh-sharing-off', 'fresh-loopback',
            'owner-signin-off', 'owner-signin-on', 'owner-cross-site', 'owner-local-allowed', 'watchdog-retry', 'watchdog-stuck-ends',
            'watchdog-one-retry', 'cold-boots', 'old-on-seed', 'migrations', 'rows-kept', 'integrity', 'audit', 'config', 'second-boot',
            'going-back-direct', 'going-back-restore', 'first-boot-answers', 'timing-boot', 'memory', 'memory-settled', 'timing-backup', 'turn', 'browser']
missing = [r for r in REQUIRED if r not in {x['row'] for x in RES}]
if failed or missing or ONLY or PLANT:
    out(f'VERDICT: NO GO {a.version} at {a.p}: failed {failed or "none"}; missing {missing or "none"}'
        + ('; partial run' if ONLY else '') + (f'; planted {sorted(PLANT)}' if PLANT else ''))
    sys.exit(1)
go = f'dorkos-qa-go v1 repo={a.repo} version={a.version} p={a.p}'
(OUT / 'go.txt').write_text(go + '\n')
out(f'VERDICT: GO {a.version} at {a.p}: {len(RES)} rows passed')
out(go)
