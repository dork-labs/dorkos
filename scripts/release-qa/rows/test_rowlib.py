"""Fixed-number tests for rowlib.py, the release rows' judgements that need no server.

    python3 -I scripts/release-qa/rows/test_rowlib.py     (scripts/test-release-qa-rows.sh runs it)
"""
import itertools, pathlib, sqlite3, statistics, sys, tempfile, time, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import rowlib

ROOT = pathlib.Path(__file__).resolve().parents[3]
RULES = {'shrinks': {}, 'scrubbed': set(), 'retention': {}, 'grows': set()}


def snap(counts, ids=None):
    return {'counts': counts, 'ids': ids or {}, 'recent': {}}


class DeclaredDrops(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)

    def tearDown(self): self.tmp.cleanup()

    def mig(self, tag, sql): (self.dir / f'{tag}.sql').write_text(sql)

    def test_a_drop_in_the_range_is_declared(self):
        self.mig('0002_drop', 'DELETE FROM `apikey`;\n--> statement-breakpoint\nDROP TABLE `credential_marks`;')
        self.assertEqual(rowlib.declared_drops(self.dir, ['0002_drop']), {'credential_marks': '0002_drop'})

    def test_a_rebuild_is_not_a_removal(self):
        self.mig('0003_rebuild', 'CREATE TABLE `__new_wake_fires` (`id` text);--> statement-breakpoint\n'
                 'INSERT INTO `__new_wake_fires` SELECT * FROM `wake_fires`;--> statement-breakpoint\n'
                 'DROP TABLE `wake_fires`;--> statement-breakpoint\nALTER TABLE `__new_wake_fires` RENAME TO `wake_fires`;')
        self.assertEqual(rowlib.declared_drops(self.dir, ['0003_rebuild']), {})

    def test_a_drop_in_a_comment_declares_nothing(self):
        self.mig('0004_note', '-- once we DROP TABLE `todos` this goes\nCREATE INDEX `i` ON `todos` (`id`);')
        self.assertEqual(rowlib.declared_drops(self.dir, ['0004_note']), {})

    def test_only_the_range_counts(self):
        self.mig('0001_old', 'DROP TABLE `agents`;')
        self.mig('0002_new', 'SELECT 1;')
        self.assertEqual(rowlib.declared_drops(self.dir, ['0002_new']), {})

    def test_a_missing_sql_file_raises(self):
        with self.assertRaises(OSError): rowlib.declared_drops(self.dir, ['0009_absent'])

    def test_the_real_dor5614_migration_declares_credential_marks(self):
        tag = '20261223032416_dor5614_drop_legacy_mcp_key'
        self.assertEqual(rowlib.declared_drops(ROOT / 'packages/db/drizzle', [tag]), {'credential_marks': tag})


class RowsKept(unittest.TestCase):
    TAG = '20261223032416_dor5614_drop_legacy_mcp_key'
    BEFORE = {'credential_marks': 0, 'todos': 5, 'agents': 3}
    AFTER = {'todos': 5, 'agents': 3}

    def test_a_declared_drop_passes_and_names_it(self):
        ok, detail = rowlib.rows_kept(snap(self.BEFORE), snap(self.AFTER), {'credential_marks': self.TAG}, **RULES)
        self.assertTrue(ok, detail)
        self.assertIn(f'removed as declared: credential_marks ({self.TAG}), it held no rows', detail)

    def test_an_undeclared_drop_fails(self):
        ok, detail = rowlib.rows_kept(snap(self.BEFORE), snap(self.AFTER), {}, **RULES)
        self.assertFalse(ok)
        self.assertIn("SHRANK: ['credential_marks 0->None']", detail)

    def test_a_declared_drop_of_a_table_with_rows_passes_but_names_the_count(self):
        ok, detail = rowlib.rows_kept(snap(self.BEFORE | {'credential_marks': 12}, {'credential_marks': {str(i) for i in range(12)}}),
                                      snap(self.AFTER), {'credential_marks': self.TAG}, **RULES)
        self.assertTrue(ok, detail)
        self.assertIn('DROPPED 12 ROWS the seed held', detail)

    def test_a_declared_table_that_still_exists_is_judged_on_its_rows(self):
        ok, detail = rowlib.rows_kept(snap(self.BEFORE | {'credential_marks': 4}), snap(self.AFTER | {'credential_marks': 1}),
                                      {'credential_marks': self.TAG}, **RULES)
        self.assertFalse(ok)
        self.assertIn('credential_marks 4->1', detail)

    def test_a_declared_drop_does_not_cover_another_table(self):
        ok, detail = rowlib.rows_kept(snap(self.BEFORE), snap({'agents': 3}), {'credential_marks': self.TAG}, **RULES)
        self.assertFalse(ok)
        self.assertIn('todos 5->None', detail)


class SweptByAge(unittest.TestCase):
    """release-qa run 51853370983: one pulse_dispatch_log row turned 7 days old mid-run and read as lost."""
    START, DAY = 1_600_000_000, 86_400   # 2020: far from today, so a cut read from the clock fails here

    def read(self, ages, turn_ages=()):
        """A snapshot of a home whose rows are this many days old at the run's start."""
        c = sqlite3.connect(':memory:')
        c.execute('create table pulse_dispatch_log (scheduled_fire_time integer)')
        c.execute('create table turn_context_bodies (created_at text)')
        at = lambda d: self.START - d * self.DAY
        c.executemany('insert into pulse_dispatch_log values (?)', [(int(at(d) * 1000),) for d in ages])
        c.executemany('insert into turn_context_bodies values (?)',
                      [(time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(at(d))),) for d in turn_ages])
        s = snap({'pulse_dispatch_log': len(ages), 'turn_context_bodies': len(turn_ages)})
        s['recent'] = rowlib.recent_rows(c, set(s['counts']), rowlib.RETENTION, self.START)
        c.close()
        return s

    def shrunk(self, before, after): return rowlib.shrunk(before, after, **RULES | {'retention': rowlib.RETENTION})

    def test_a_row_that_ages_out_mid_run_is_not_a_loss(self):
        self.assertEqual(self.shrunk(self.read([1, 5.9, 6.999]), self.read([1, 5.9])), [])

    def test_a_row_inside_the_window_that_goes_is_a_loss(self):
        self.assertEqual(self.shrunk(self.read([1, 5.9, 6.999]), self.read([1, 6.999])),
                         ['pulse_dispatch_log rows inside its 7 days 2->1'])

    def test_a_row_that_ages_out_is_named(self):
        self.assertEqual(rowlib.aged_out(self.read([1, 6.999]), self.read([1]), rowlib.RETENTION),
                         '; pulse_dispatch_log 2->1, aged out past 7 days (inside, less a day: 1->1)')
        self.assertEqual(rowlib.aged_out(self.read([1]), self.read([1]), rowlib.RETENTION), '')

    def test_the_days_match_the_servers(self):
        src = (ROOT / 'apps/server/src/services/tasks/run-retention.ts').read_text()
        self.assertIn(f"DISPATCH_LOG_TTL_MS = {rowlib.RETENTION['pulse_dispatch_log'][1]} * 24 * 60 * 60 * 1000;", src)

    def test_text_times_are_still_read(self):
        self.assertEqual(self.shrunk(self.read([], [2, 28, 29.5]), self.read([], [2])),
                         ['turn_context_bodies rows inside its 30 days 2->1'])


class ConfigRemovals(unittest.TestCase):
    REMOVALS = {'//': 'comment', '0.161.0': {'migration': 'dropLegacyMcpKey', 'removes': ['mcp.apiKey']}}
    BEFORE = {'mcp.apiKey': '"made-up"', 'mcp.enabled': 'true', 'ui.theme': '"dark"'}
    AFTER = {'mcp.enabled': 'true', 'ui.theme': '"dark"'}

    def decl(self, old, new): return rowlib.declared_config_removals(self.REMOVALS, old, new)

    def test_the_range_is_above_old_up_to_new(self):
        self.assertEqual(self.decl('0.159.0', '0.161.0'), {'mcp.apiKey': '0.161.0 dropLegacyMcpKey'})
        self.assertEqual(self.decl('0.161.0', '0.162.0'), {})
        self.assertEqual(self.decl('0.158.0', '0.160.5'), {})

    def test_a_declared_removal_passes_and_is_named(self):
        changed, gone = rowlib.config_changes(self.BEFORE, self.AFTER, lambda k: False, self.decl('0.159.0', '0.161.0'))
        self.assertEqual((changed, gone), ([], [('mcp.apiKey', '0.161.0 dropLegacyMcpKey')]))

    def test_an_undeclared_removal_fails(self):
        changed, gone = rowlib.config_changes(self.BEFORE, self.AFTER, lambda k: False, self.decl('0.161.0', '0.162.0'))
        self.assertEqual((changed, gone), (['mcp.apiKey'], []))

    def test_a_declared_key_given_a_new_value_is_still_a_change(self):
        changed, gone = rowlib.config_changes(self.BEFORE, self.AFTER | {'mcp.apiKey': '"other"'}, lambda k: False,
                                              self.decl('0.159.0', '0.161.0'))
        self.assertEqual((changed, gone), (['mcp.apiKey'], []))

    def test_the_declaration_covers_its_own_key_only(self):
        changed, gone = rowlib.config_changes(self.BEFORE, {'mcp.apiKey': '"made-up"', 'mcp.enabled': 'true'}, lambda k: False,
                                              self.decl('0.159.0', '0.161.0'))
        self.assertEqual((changed, gone), (['ui.theme'], []))

    def test_the_real_removals_file_declares_the_0_161_0_key(self):
        real = rowlib.load_config_removals(ROOT / 'apps/server/src/services/core/config-migrations/removals.json')
        self.assertEqual(rowlib.declared_config_removals(real, '0.159.0', '0.161.0'), {'mcp.apiKey': '0.161.0 dropLegacyMcpKey'})


class BackupTiming(unittest.TestCase):
    def test_the_0_161_0_runs_pass(self):
        # release-qa 51387785916, attempt 1: NO GO on the median, 64.78 s vs 48.61 s = 1.33x.
        # Fastest 40.4 s against 1.10 x 36.16 + 10 = 49.78 s: a PASS with 9.38 s to spare.
        v = rowlib.backup_verdict([40.4, 75.3, 64.78], [48.61, 36.16, 64.19])
        self.assertTrue(v['ok'], v)
        self.assertEqual((v['bar'], v['margin']), (49.78, 9.38))
        self.assertAlmostEqual(v['med_ratio'], 1.333, places=3)

    def test_equal_speed_with_noise_passes(self):
        # The same machine and code twice, with a shared runner's slow outliers on both sides.
        v = rowlib.backup_verdict([37.0, 75.3, 64.78, 41.2, 52.0], [48.61, 36.16, 39.9, 70.1, 41.0])
        self.assertTrue(v['ok'], v)
        self.assertGreater(v['med_ratio'], 1.10)   # the median alone would have said NO GO

    def test_a_clear_slowdown_on_a_45_s_backup_fails(self):
        # 1.4x: fastest 63.0 s against 1.10 x 45 + 10 = 59.5 s.
        old = [45.0, 52.3, 61.0, 47.8, 70.2]
        v = rowlib.backup_verdict([round(x * 1.4, 2) for x in old], old)
        self.assertAlmostEqual(v['min_ratio'], 1.4, places=2)
        self.assertEqual(v['bar'], 59.5)
        self.assertLess(v['margin'], 0)
        self.assertFalse(v['ok'])

    def test_the_bar_is_1_10x_plus_10_s_and_inclusive(self):
        self.assertTrue(rowlib.backup_verdict([54.0], [40.0])['ok'])
        self.assertFalse(rowlib.backup_verdict([54.1], [40.0])['ok'])

    def test_no_samples_is_no_pass(self):
        self.assertFalse(rowlib.backup_verdict([], [40.0])['ok'])
        self.assertFalse(rowlib.backup_verdict([40.0], [])['ok'])


def memory_verdict_before(news, olds, rounds):
    """The memory row's judgement as rows.py made it before it printed each reading, kept to compare."""
    if not len(news) == len(olds) == rounds: return False
    return statistics.median(news) / statistics.median(olds) <= 1.5


class Memory(unittest.TestCase):
    MB = 1024

    def test_the_same_readings_give_the_same_verdict_as_before(self):
        values = [600, 751, 1100, 1126, 1127, 1700]
        sides = [[x * self.MB for x in s] for s in itertools.product(values, repeat=3)] + [[], [751 * self.MB]]
        seen = set()
        for news, olds in itertools.product(sides, repeat=2):
            ok = rowlib.memory_verdict(news, olds, 3, '0.1.0')[0]
            self.assertEqual(ok, memory_verdict_before(news, olds, 3), (news, olds))
            seen.add(ok)
        self.assertEqual(seen, {True, False})

    def test_the_bar_is_1_5x_and_inclusive(self):
        self.assertTrue(rowlib.memory_verdict([1500] * 3, [1000] * 3, 3, '0.1.0')[0])
        self.assertFalse(rowlib.memory_verdict([1501] * 3, [1000] * 3, 3, '0.1.0')[0])

    def test_every_judged_reading_is_printed(self):
        _, detail = rowlib.memory_verdict([x * self.MB for x in (745, 1100, 1130)], [x * self.MB for x in (751, 740, 1090)], 3, '0.1.0')
        self.assertIn('candidate 1100 MB vs 0.1.0 751 MB = 1.46x', detail)
        self.assertIn('new [745, 1100, 1130] old [751, 740, 1090] MB', detail)

    def test_a_missing_reading_fails(self):
        ok, detail = rowlib.memory_verdict([1000] * 2, [1000] * 3, 3, '0.1.0')
        self.assertFalse(ok)
        self.assertIn('candidate 2/3, 0.1.0 3/3', detail)

    def test_the_split_adds_up_to_the_judged_total(self):
        procs = rowlib.parse_rss('  4242  700001 node\n  4250   60002 /usr/local/bin/git\n 4251 0 node <defunct>\n\n')
        self.assertEqual(procs, [(4242, 700001, 'node'), (4250, 60002, 'git'), (4251, 0, 'node <defunct>')])
        self.assertEqual(rowlib.rss_total(procs), 760003)
        self.assertEqual(rowlib.rss_detail(procs), '742 MB (760003 kB = node[4242] 700001 + git[4250] 60002 + node <defunct>[4251] 0)')

    def test_no_reading_is_said_and_never_raises(self):
        for procs in (None, [], [(4242, 0, 'node')]): self.assertEqual(rowlib.rss_detail(procs), 'no reading')


# Resident kB 30 s after the memory row's reading, ten starts a side on one runner each, from Actions run
# 52756353315 (Dec 30, 2026): the build, then dorkos 0.167.0 from npm in the same job.
BEFORE_6509 = (   # dd2290b64e, just before the SQLite 13 upgrade
    [535372, 533024, 531540, 529904, 516392, 530564, 526252, 524932, 530088, 521516],
    [533820, 533772, 541096, 528720, 534260, 521672, 519996, 531276, 530344, 533868])
P_WITHOUT_6509 = (   # the v0.168.0 release point with only that merge reverted
    [532344, 533752, 529376, 530396, 530800, 530964, 528844, 523332, 533428, 528732],
    [527412, 530596, 534472, 534856, 528056, 531544, 512376, 533168, 531020, 533676])
WITH_6509 = (   # ba7d3d4e46, the upgrade itself
    [616308, 633600, 635704, 613932, 633156, 634652, 633568, 628572, 632112, 625180],
    [528968, 522132, 514604, 532120, 526540, 530432, 515576, 533868, 532552, 522200])
P_0_168_0 = (   # d50284f1f3, the v0.168.0 release point, which holds it
    [641208, 633816, 630736, 633664, 633876, 632732, 634428, 632908, 637584, 639440],
    [528140, 529092, 534036, 529220, 532004, 527524, 531380, 526644, 528024, 534320])


class SettledMemory(unittest.TestCase):
    def test_the_measured_builds_without_the_upgrade_pass(self):
        for news, olds in (BEFORE_6509, P_WITHOUT_6509):
            ok, detail = rowlib.settled_verdict(news, olds, 10, '0.167.0', 30)
            self.assertTrue(ok, detail)

    def test_the_measured_builds_with_it_fail(self):
        for news, olds in (WITH_6509, P_0_168_0):
            ok, detail = rowlib.settled_verdict(news, olds, 10, '0.167.0', 30)
            self.assertFalse(ok, detail)
            self.assertIn('= 1.20x (bar 1.10x)', detail)

    def test_the_bar_is_1_10x_and_inclusive(self):
        self.assertTrue(rowlib.settled_verdict([1100] * 3, [1000] * 3, 3, '0.1.0', 30)[0])
        self.assertFalse(rowlib.settled_verdict([1101] * 3, [1000] * 3, 3, '0.1.0', 30)[0])

    def test_a_missing_reading_fails(self):
        for news, olds, said in (([1000] * 3, [1000] * 2, 'candidate 3/3, 0.1.0 2/3'), ([], [], 'candidate 0/3, 0.1.0 0/3')):
            ok, detail = rowlib.settled_verdict(news, olds, 3, '0.1.0', 30)
            self.assertFalse(ok)
            self.assertIn(said, detail)


if __name__ == '__main__':
    unittest.main(verbosity=2)
