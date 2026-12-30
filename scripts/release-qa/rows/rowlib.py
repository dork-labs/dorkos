"""The judgements rows.py makes that need no server, kept apart so they can be tested with fixed
numbers (scripts/test-release-qa-rows.sh runs test_rowlib.py).

- Declared removals. A table drop or a config key removal is planned only when a migration in the
  upgrade's range says so. Tables: a `DROP TABLE` in a Drizzle migration the candidate has and the
  last release doesn't, unless the same range builds that table again (Drizzle's table rebuild
  drops the old copy and renames the new one into place). Config: a key named in
  `apps/server/src/services/core/config-migrations/removals.json` by a config migration whose
  version is in the range. Anything removed that isn't declared still fails.
- The backup timing verdict: the fastest candidate backup against the fastest previous one.
- The memory verdict: the candidate's median resident memory against the old build's, and the
  per-process words each reading is printed with.
"""
import json, re, statistics, time

_COMMENT = re.compile(r'--[^\n]*|/\*.*?\*/', re.S)
_NAME = r'[`"\[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?'
_DROP = re.compile(r'\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?' + _NAME, re.I)
_MADE = re.compile(r'\b(?:CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?|RENAME\s+TO\s+)' + _NAME, re.I)


def declared_drops(drizzle_dir, tags):
    """{table: migration tag} for every table the migrations `tags` drop and do not build again.
    Raises FileNotFoundError when a tag's SQL file is missing: a range we can't read declares nothing."""
    dropped, made = {}, set()
    for tag in tags:
        sql = _COMMENT.sub('', (drizzle_dir / f'{tag}.sql').read_text())
        for t in _DROP.findall(sql): dropped.setdefault(t, tag)
        made.update(_MADE.findall(sql))
    return {t: tag for t, tag in dropped.items() if t not in made}


def _semver(v): return tuple(int(x) for x in v.split('.'))


def declared_config_removals(removals, old_version, new_version):
    """{config key: 'version migration'} for the removals.json entries whose version is above the
    last release and at most the candidate, the versions whose config migrations the upgrade runs."""
    out = {}
    for v, entry in removals.items():
        if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', v): continue
        if _semver(old_version) < _semver(v) <= _semver(new_version):
            for k in entry['removes']: out[k] = f'{v} {entry["migration"]}'
    return out


def load_config_removals(path):
    return json.loads(path.read_text()) if path.is_file() else {}


def tables_removed_as_declared(before_counts, after_counts, declared):
    """[(table, rows it held, migration)] for declared tables that are gone after the upgrade. A
    declared table that still exists is not a removal: its rows are judged like any other table's."""
    return [(t, n, declared[t]) for t, n in sorted(before_counts.items()) if t in declared and t not in after_counts]


def removed_detail(gone):
    """The PASS line's words for tables removed as declared. Rows they held are named: a planned
    drop of data is still data loss, and a reviewer should see it."""
    return '; '.join(f'removed as declared: {t} ({tag})' + (f', DROPPED {n} ROWS the seed held' if n else ', it held no rows')
                     for t, n, tag in gone)


# Tables a sweep empties by age, by design: (time column, days kept, how the column stores time:
# 'iso' text or 'ms' since the epoch). Their rows past the window may go on any boot; every row
# inside it, with a day's margin, must stay. The cut is measured from the run's start in every snapshot:
# from each snapshot's own clock, a row crossing the cut between two of them would read as lost.
RETENTION = {
    'turn_context_bodies': ('created_at', 30, 'iso'),
    'pulse_dispatch_log': ('scheduled_fire_time', 7, 'ms'),  # DISPATCH_LOG_TTL_MS, tasks/run-retention.ts
}


def recent_rows(conn, have, retention, start):
    """Per table a sweep empties by age, how many rows are inside its window with a day's margin,
    measured from `start` (epoch seconds), one fixed moment for every snapshot of a run."""
    out = {}
    for t, (col, days, unit) in retention.items():
        if t not in have: continue
        at = start - (days - 1) * 86400
        cut = int(at * 1000) if unit == 'ms' else time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(at))
        out[t] = conn.execute(f'select count(*) from "{t}" where "{col}" >= ?', (cut,)).fetchone()[0]
    return out


def aged_out(before, after, retention, skip=()):
    """Words naming each table whose old rows a sweep took, for a row that passes; '' when none."""
    return ''.join(f'; {t} {n}->{after["counts"].get(t)}, aged out past {retention[t][1]} days '
                   f'(inside, less a day: {before["recent"].get(t)}->{after["recent"].get(t)})'
                   for t, n in before['counts'].items()
                   if t in retention and t not in skip and (after['counts'].get(t) or 0) < n)


def shrunk(before, after, *, shrinks, scrubbed, retention, grows, append_only_ok=False, restored=False, removed=()):
    """Tables with fewer rows, and main-table ids that went missing. A table named in expect.json
    `shrinks` may shrink (its reason is printed); nothing else may. `removed` names tables a
    migration in the range drops as declared and that are gone: the caller reports those."""
    bad = []
    allowed = dict(shrinks) | ({t: 'snapshot scrub' for t in scrubbed} if restored else {})
    allowed |= {t: 'removed as declared' for t in removed}
    # Outboxes are queues: a row leaves when it is delivered, on any build, the longer a boot runs the more.
    allowed |= {t: 'a queue: delivery removes rows' for t in before['counts'] if t.endswith('_outbox')}
    for t, n in before['counts'].items():
        m = after['counts'].get(t)
        if t.startswith('messages_fts') or t == '__drizzle_migrations': continue
        if t in retention and t not in allowed:
            nb, na = before['recent'].get(t), after['recent'].get(t)
            if nb is not None and (na is None or na < nb): bad.append(f'{t} rows inside its {retention[t][1]} days {nb}->{na}')
            continue
        if (m is None or m < n) and t not in allowed and not (append_only_ok and t in grows):
            bad.append(f'{t} {n}->{m}')
    for t, ids in before['ids'].items():
        if t in allowed or (append_only_ok and t in grows): continue
        lost = len(ids - after['ids'].get(t, set()))
        if lost: bad.append(f'{t} lost {lost} id(s)')
    return bad


def rows_kept(before, after, drops, **rules):
    """The rows-kept row: (ok, detail). `drops` is declared_drops() for the range."""
    gone = tables_removed_as_declared(before['counts'], after['counts'], drops)
    bad = shrunk(before, after, **rules, removed=[t for t, _, _ in gone])
    detail = (f'{len(before["counts"])} tables, {sum(before["counts"].values())} -> {sum(after["counts"].values())} rows'
              + (f'; SHRANK: {bad}' if bad else '; no other table shrank, no main-table id lost' if gone else '; no table shrank, no main-table id lost')
              + (f'; {removed_detail(gone)}' if gone else '')
              + aged_out(before, after, rules['retention'], skip=[t for t, _, _ in gone]))
    return not bad, detail


def config_changes(before_cfg, after_cfg, allowed, declared):
    """(changed, removed as declared) between two flattened configs. `allowed(key)` says a key may
    change (expect.json and conf's own bookkeeping). A key that is gone and sits at or under a key
    `declared` (declared_config_removals) is a planned removal, [(key, 'version migration')]; a
    declared key that is still there with another value is a change like any other."""
    def decl(k): return next((v for x, v in declared.items() if k == x or k.startswith(x + '.')), None)
    gone = [(k, decl(k)) for k in sorted(before_cfg) if k not in after_cfg and decl(k)]
    keys = {k for k, _ in gone}
    changed = sorted(k for k in before_cfg if after_cfg.get(k) != before_cfg[k] and not allowed(k) and k not in keys)
    return changed, gone


def backup_verdict(cands, prevs, ratio=1.10, slack=10.0):
    """The fastest candidate backup against the fastest previous one: it passes at or under
    ratio x the previous fastest + slack seconds (PM, Dec 23: 1.10x + 10 s, replacing the backup
    part of the Dec 15 rule). A shared runner only ever adds time, so each side's minimum is its
    least noisy reading, and a real slowdown lifts the minimum too. The slack covers what 5 runs a
    side can't settle on a ~45 s backup; a ~40% slowdown still fails. Medians are returned to be
    printed, not judged."""
    if not cands or not prevs: return {'ok': False, 'why': 'no samples'}
    r = {'min_new': min(cands), 'min_old': min(prevs), 'med_new': statistics.median(cands), 'med_old': statistics.median(prevs)}
    r['bar'] = round(ratio * r['min_old'] + slack, 2)
    r['margin'] = round(r['bar'] - r['min_new'], 2)
    r['min_ratio'] = r['min_new'] / r['min_old']
    r['med_ratio'] = r['med_new'] / r['med_old']
    r['ok'] = r['min_new'] <= ratio * r['min_old'] + slack
    return r


def parse_rss(ps_out):
    """[(pid, resident kB, short name)] from `ps -o pid= -o rss= -o comm=`. macOS prints a program's whole
    path as its name, so only the last part is kept."""
    procs = []
    for ln in ps_out.splitlines():
        if not ln.strip(): continue
        pid, kb, *name = ln.split(None, 2)
        procs.append((int(pid), int(kb), name[0].strip().rsplit('/', 1)[-1] if name else '?'))
    return procs


def rss_total(procs): return sum(kb for _, kb, _ in procs)


def rss_detail(procs):
    """One reading in words, biggest process first. The parts are whole kB, so they add up to the total."""
    if not procs or not rss_total(procs): return 'no reading'
    parts = ' + '.join(f'{name}[{pid}] {kb}' for pid, kb, name in sorted(procs, key=lambda p: -p[1]))
    return f'{rss_total(procs) // 1024} MB ({rss_total(procs)} kB = {parts})'


def memory_verdict(news, olds, rounds, old_version, bar=1.5):
    """The memory row: (ok, detail) from the judged readings in kB, one per boot. It passes when the
    candidate's median is at most `bar` x the old build's and every boot gave a reading."""
    if not len(news) == len(olds) == rounds:
        return False, f'not every boot gave a memory reading: candidate {len(news)}/{rounds}, {old_version} {len(olds)}/{rounds}'
    new, old = statistics.median(news), statistics.median(olds)
    return new / old <= bar, (f'resident memory after boot on the same home: candidate {new // 1024} MB vs {old_version} {old // 1024} MB '
                              f'= {new / old:.2f}x (bar {bar}x: a leak, not noise); medians of new {[kb // 1024 for kb in news]} '
                              f'old {[kb // 1024 for kb in olds]} MB')


def settled_verdict(news, olds, rounds, old_version, later_s, bar=1.10):
    """The memory-settled row: (ok, detail) from each boot's later reading in kB, once start-up work is over.
    These hardly move between boots (within about 4% of the median), so the bar can be tight."""
    if not len(news) == len(olds) == rounds:
        return False, f'not every boot gave a settled memory reading: candidate {len(news)}/{rounds}, {old_version} {len(olds)}/{rounds}'
    new, old = statistics.median(news), statistics.median(olds)
    return new / old <= bar, (f'resident memory {later_s} s after the memory row, median: candidate {new / 1024:.0f} MB vs {old_version} {old / 1024:.0f} MB '
                              f'= {new / old:.2f}x (bar {bar:.2f}x); boots new {[kb // 1024 for kb in news]} old {[kb // 1024 for kb in olds]} MB')
