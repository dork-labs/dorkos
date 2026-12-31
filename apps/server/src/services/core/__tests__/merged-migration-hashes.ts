/**
 * The recorded content of every migration key that has been merged (DOR-1222).
 *
 * One line per key in `CONFIG_MIGRATIONS`, holding the hash of everything that
 * key reaches — its slice of the table plus the source of every top-level
 * function and constant it reaches, transitively, across `config-manager.ts`,
 * the files of `config-migrations/` and `packages/shared/src/config-schema.ts`. How the hash is computed, and what it
 * deliberately does not cover, is in `migration-append-only.ts`. The check runs
 * against the real files in `config-manager.test.ts`.
 *
 * ## The three things that happen to this file
 *
 * - **A new migration key.** Add its line in the SAME pull request that adds the
 *   key. The guard fails until you do, which is the point: a key pinned later
 *   could be quietly rewritten in between, and nothing would show.
 * - **A key's body changes.** The guard fails, and the answer is almost always
 *   to undo the edit and open a NEW key above the newest `v*` tag instead. A
 *   merged body has already run somewhere — see below.
 * - **A repin.** The escape hatch, and the only one. It is a single changed line
 *   in a file that exists for nothing else, so it cannot pass through review
 *   unseen. Bump a hash ONLY with a recorded justification, in the pull request,
 *   naming the population that could have run the old body and why it is empty.
 *
 * ## Why "not tagged yet" is not that justification
 *
 * `conf` runs a key only in `(storedVersion, projectVersion]`, and
 * `projectVersion` is `SERVER_VERSION`: `__CLI_VERSION__` in a built CLI bundle
 * and in the desktop app, `DORKOS_VERSION_OVERRIDE` when set, and `0.0.0` only
 * in a raw dev tree. Every one of those versions is bumped in the repository
 * before the tag exists, so anybody who builds and runs during that window runs
 * the body of that day and stores the version — and never runs the key again.
 * The operator's own machine was stamped `0.59.0` on 2026-08-12 while `0.59.0`
 * was "unreleased", and the two later amendments to that key skipped him in
 * silence. The dogfood machine is always somebody.
 *
 * ## What the pins below are anchored to
 *
 * They were taken on 2026-08-15 from the file as it then stood. For every key at
 * or below `0.59.0` that is also the content the newest release carries:
 * `migration-safety.ts` reads `config-manager.ts` (and, since the table moved,
 * `config-migrations/`) as of the NEWEST `v*` tag
 * (`v0.59.0`) and requires every key present there to be byte-identical, and it
 * passes. Note what that does and does not say — it compares against one tag,
 * not against the release each key first shipped in, so it proves the bodies
 * match `v0.59.0`, not that they never moved before it. `0.60.0` is absent from
 * that tag, so nothing compares it at all, and it is the first key this rule
 * protects that the tag-based one cannot.
 *
 * ## The one bulk repin, and why it is not the thing this file warns about
 *
 * On 2026-09-05 (DOR-1732) ten pins moved at once: `0.55.0`, `0.57.0`, `0.59.0`,
 * `0.64.0`, `0.65.0` and `0.69.0` through `0.73.0`. **No migration body changed.**
 * The closure was widened to follow those keys one module further, into
 * `packages/shared/src/config-schema.ts`, so each of the ten now hashes strictly
 * more source than it did — the same code it always ran, plus the code it always
 * reached and nothing was watching.
 *
 * That is the one justification a bulk repin can have, and it is the opposite of
 * the failure this file exists to catch: nobody's config changed, and the ten
 * keys are exactly the ten the old walk could not see. What they gained is
 * checkable rather than asserted — `0.57.0` picks up `toSidebarItemRef`,
 * `0.65.0` picks up `claudeAccountId` and `slugifyAccountId`, and the five from
 * `0.69.0` up pick up the one line of `USER_CONFIG_DEFAULTS` they seed from.
 * Editing `toSidebarItemRef` used to leave all 382 guard tests green; that is
 * what these ten lines buy.
 *
 * A repin that moves several pins for any OTHER reason is still what the drift
 * message says it is.
 */

/**
 * Merged migration keys, mapped to the hash of their reachable source.
 *
 * @see `migration-append-only.ts` for what the hash covers.
 */
export const MERGED_MIGRATION_HASHES: Readonly<Record<string, string>> = {
  '1.0.0': '9a591bc7ff1a3550',
  '0.57.0': '5227f2654f34a354',
  '0.59.0': '7539968961498e9c',
  '0.62.0': '622b3a68f4579a0c',
  '0.63.0': '3641c16254095166',
  '0.64.0': 'e662eb1019890468',
  // Repinned once, on the branch that introduced this key and before it merged
  // to `main` — so the population that could have run the earlier body is empty
  // by construction: no build carrying `0.65.0` has ever existed outside this
  // worktree. The change it records is the review fix that stopped the migration
  // preferring a `null` `defaultAccount` over the operator's stored
  // `activeAccount`, which destroyed a billing choice permanently. Once this
  // merges, the key is frozen and a further change of mind opens `'0.66.0'`.
  // Repinned a second time for DOR-2379 (spec `claude-account-fleet` D1), and
  // not for a body change: the table slice and `migrateClaudeAccountRegistry`
  // are untouched. What moved is `claudeAccountId` in
  // `packages/shared/src/config-schema.ts`, which the running app shares and
  // this key reaches, so no new key could carry the change (the guard's own
  // "declaration the running app shares" case). It now treats `default` as
  // taken (contract `flow-cli-core` §1.1a, revision 6d).
  // WHO ran the old behavior: every install that has run this key. Only a row
  // whose label or folder slugified to exactly `default` minted differently,
  // and it got `default`. What they get instead: `'0.87.0'` renames that row to
  // `default-N` and marks it `renamedFrom: 'default'`. An install running this
  // key from now on mints `default-2` directly, and `'0.87.0'` finds nothing.
  '0.65.0': 'b5368a5695097c85',
  '0.66.0': '719826021e47d7bd',
  '0.67.0': '892aacc2b5582bae',
  '0.68.0': '8fa4a4507a93cf79',
  '0.69.0': 'c2b66c51497db12d',
  '0.70.0': '18abfc95231af8cf',
  // `'0.71.0'` was UNPINNED here (DOR-2099) because the key itself was removed
  // from `CONFIG_MIGRATIONS` — the only removal this table has ever seen, and
  // the reasoning is written where the key used to sit in `config-manager.ts`.
  // In one line: it seeded `runtimes.dorkosTools: false`, the experiment
  // graduated on 2026-09-19, and the leaf no longer exists in the schema, the
  // Experiments registry, or any code path, so the state change it was owed is
  // empty. A pin cannot outlive its key — `checkAppendOnly` reports a pin with
  // no key as loudly as a key with no pin — so unpinning is part of the removal
  // rather than a separate judgement.
  // `'0.72.0'` was UNPINNED here (DOR-2099) for the same reason and by the same
  // recorded judgement as `'0.71.0'` above: the key was removed from
  // `CONFIG_MIGRATIONS`. In one line — it seeded `rooms.toolOnlyReplies: false`
  // beside `rooms.maxPostsPerTurn: 3`, the experiment graduated on 2026-09-19,
  // and its helper read a default the schema no longer declares, which a shipped
  // body may not be edited to avoid. `'0.81.0'` does the surviving half of its
  // job. The reasoning is written where the key used to sit in
  // `config-manager.ts`.
  '0.73.0': 'a8975be23d86d5d2',
  '0.75.0': 'a890d6cad524a714',
  '0.76.0': 'c1ab29334a1d4a5b',
  // Repinned once, on the branch that introduced this key and before it merged
  // to `main` — so the population that could have run the earlier body is empty
  // by construction: no build carrying `0.77.0` has ever existed outside this
  // worktree. What changed is the KEY, not the behaviour: it was written as
  // `'0.76.0'` and DOR-1903 landed that key on `main` while this branch was
  // open, so a merge would have put two bodies under one name. Once this
  // merges, the key is frozen and a further change of mind opens `'0.78.0'`.
  '0.77.0': '49742f4b2d0c4a24',
  '0.78.0': 'acc5c682defa7a55',
  '0.80.0': '35d415b132e1a80b',
  '0.81.0': '9d5bd3affde344ed',
  '0.82.0': '304b2cb442e3622c',
  '0.84.0': '42abae4d2caa0d7c',
  '0.85.0': 'dda1230dbd5048cb',
  '0.86.0': 'a0c8d3f5dac0c28a',
  '0.87.0': 'b53ec4cf76db3d21',
  '0.90.0': '2a30712ca430861e',
  '0.91.0': '30da56ef99455780',
  '0.92.0': 'a20fb19630e429c0',
  '0.93.0': 'bee1d2f63686b908',
  '0.94.0': '5d49ce223e1dd85b',
  '0.96.0': 'b1a49add76cd1e77',
  '0.98.0': 'ad2d43f24dbb5539',
  '0.99.0': '64c93d0cd4bbda18',
  '0.100.0': 'e4e8b2c7da813bba',
  '0.101.0': 'c58f3d0d465fea96',
  '0.102.0': '69018336eba5fdf8',
  '0.103.0': '2fe40c4203d96494',
  '0.105.0': '5edf2dbb89497d39',
  '0.106.0': 'ea7ac4ac17d2f6f9',
  '0.107.0': '0278269fc0feab22',
  '0.108.0': 'ea35e19961d42fad',
  '0.109.0': 'dc175e61c4be5d68',
  '0.112.0': '9b25a4fc6a4d7e97',
  '0.113.0': 'f2e1a3d90e9b13c2',
  '0.114.0': 'a672ee4363778105',
  '0.115.0': '5d18782f3c42da3b',
  '0.116.0': 'afa8f0d26ee78823',
  '0.120.0': '433081f657bb7311',
  '0.123.0': '297ee7664012f265',
  '0.124.1': '6b4605cc2f8ec6d9',
  '0.125.0': 'df151a21ff6af5c1',
  '0.126.1': '7dbf9f4cd8eebcc2',
  '0.126.5': '14ac74ddaed44726',
  '0.133.0': 'ce482f4970474746',
  '0.139.0': 'a955912c733069fe',
  '0.140.0': '0708e8062b47db7f',
  '0.142.0': 'f687a893d4f5c6cd',
  '0.143.0': 'b41ce84fbad72ba0',
  '0.145.0': '07a32ce5d267d781',
  '0.146.0': 'ab77ca492dd01ed8',
  '0.147.0': '42661ad4862e2efa',
  '0.148.0': '72f1fbbccd0ac73c',
  '0.153.2': '02da0c1b5bacc1ac',
  '0.159.0': '7f9af8cac45be906',
  '0.160.0': '48532265be9f758c',
  '0.161.0': 'b722bc0d80c3a0ce',
  '0.162.0': '140e0e46347190ad',
  '0.169.0': '4d94fc6881fa49fb',
};
