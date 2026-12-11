#!/usr/bin/env node
// Pre-push guard: don't push while CI is still running from the last push.
//
// --help
// Purpose: refuse a push while this branch's `test` or `browser-test` PR run on
//          its last pushed commit is queued or running and under ten minutes
//          old: the push would cancel it. Runs on older commits never block.
//          It tests nothing; any trouble asking GitHub lets the push through.
// Runs in: pre-push (`ci-midrun`).
// To fix:  push again at the time it prints (at most ten minutes; never wait
//          for the run to finish), or push now with `CI_PUSH_ANYWAY=1 git push`
//          (the override is logged in the common git dir's ci-midrun/).
// Usage:   node scripts/pre-push-midrun-check.mjs   (CI_MIDRUN_TIMEOUT_MS, default 4000)
// --help end
//
//   node scripts/pre-push-midrun-check.mjs
//   CI_PUSH_ANYWAY=1 git push      # push anyway
//
// WHY THIS EXISTS
//
// `test` and `browser-test` group their `pull_request` runs per PR with
// `cancel-in-progress: true`, so every push cancels the runs still going on the
// previous head. From 2026-11-12 00Z to 2026-11-15 16Z that threw away 74
// job-hours of PR runs in those two workflows (CI Steward's Nov 15 read). Most
// were a fix commit pushed a few minutes after the last one. Waiting for the
// red, or batching the next commit, costs the pusher little and the shared
// runner pool a lot.
//
// It is a nudge, not a gate. It tests nothing and proves nothing (DOR-2160:
// nothing at push claims to have tested anything). It refuses only while a run
// on this branch is queued or in progress and under ten minutes old; past that
// the run has spent most of what it will spend on a PR leg and the push is
// cheaper than the wait.
//
// ONLY RUNS THE PUSH WOULD CANCEL. A run counts only when it is a
// `pull_request` run (the only event with `cancel-in-progress`) on the
// branch's last pushed commit (the remote-tracking ref, or the newest run's
// commit when there is none). A run still listed on an older commit is stale:
// the last push already superseded it, so this push cancels nothing of value.
// Before Dec 11 those stale runs could refuse a push, and the refusal said
// "wait for them to finish", which an agent took literally and held a push for
// about an hour (the "One agent ships it" pilot). The refusal now prints the
// clock time it lifts and says not to wait for the run itself.
//
// Everything that goes wrong (no gh, no auth, no
// network, a slow answer, a detached HEAD, output it cannot read) prints one
// line and lets the push through.
//
// It skips without asking GitHub when the push cannot cancel anything on this
// branch: on `main`, and when HEAD already equals the remote-tracking ref (a
// delete-only push, or a push of some other ref). It takes no stdin: the
// pre-push hook deliberately gives the ref list to nobody.
//
// `CI_PUSH_ANYWAY=1` still asks. When it overrides a refusal, it appends one
// JSON line to `<git common dir>/ci-midrun/overrides.jsonl`: the time, the git
// user, $USER, the branch, the full head SHA and the runs it would have
// cancelled. That file is outside the work tree, shared by every worktree of
// the clone, and never committed. If the line cannot be written, the push still
// goes through with a warning. A failed read of GitHub still allows, and logs
// nothing, because no refusal was overridden.
//
// The gh calls run in parallel under one hard limit (4 s, or
// CI_MIDRUN_TIMEOUT_MS) measured by node itself, so it needs no GNU `timeout`.

import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { exitOnHelp } from './lib/gate-help.mjs';

exitOnHelp(import.meta.url);

const WORKFLOWS = ['test.yml', 'browser-test.yml'];
const WINDOW_MINUTES = 10;
const ACTIVE = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const TIMEOUT_MS = Number(process.env.CI_MIDRUN_TIMEOUT_MS) || 4000;

/**
 * Prints one warning line and lets the push through.
 *
 * @param {string} why - What went wrong, in a few words.
 */
function letThrough(why) {
  console.log(`pre-push midrun: ${why}; not checking for running CI.`);
  process.exit(0);
}

/**
 * Runs git and returns its trimmed stdout, or undefined when git fails.
 *
 * @param {string[]} args - Arguments to git.
 * @returns {string | undefined} The output, or undefined on failure.
 */
function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

/**
 * Asks gh for the latest runs of one workflow on a branch.
 *
 * Resolves on `close`, once stdout has been read to the end: on Linux `exit`
 * can arrive while the last of the answer is still in the pipe, and parsing
 * then reads a cut-off answer as "not JSON". A gh that never closes its pipe
 * (or leaves a grandchild holding it) is still cut off by the timer, which
 * resolves on its own.
 *
 * @param {string} workflow - The workflow file name.
 * @param {string} branch - The branch to ask about.
 * @returns {Promise<{ ok: true, runs: unknown } | { ok: false, why: string }>} The parsed runs, or why not.
 */
function runList(workflow, branch) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(
        'gh',
        [
          'run',
          'list',
          '--workflow',
          workflow,
          '--branch',
          branch,
          '--limit',
          '5',
          '--json',
          'status,createdAt,databaseId,event,headSha',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      );
    } catch {
      resolve({ ok: false, why: 'gh could not start' });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, why: `gh did not answer within ${TIMEOUT_MS} ms` });
    }, TIMEOUT_MS);
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ ok: false, why: 'gh is not installed' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ ok: false, why: `gh exited ${code ?? 'on a signal'} (signed in?)` });
        return;
      }
      try {
        resolve({ ok: true, runs: JSON.parse(out) });
      } catch {
        resolve({ ok: false, why: 'gh printed something that is not JSON' });
      }
    });
  });
}

const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
if (!branch) letThrough('detached HEAD');
if (branch === 'main') process.exit(0);

const head = git(['rev-parse', 'HEAD']);
const pushed = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]);
if (head && pushed && head === pushed) process.exit(0);

const results = await Promise.all(WORKFLOWS.map((wf) => runList(wf, branch)));
const failed = results.find((r) => !r.ok);
if (failed) letThrough(failed.why);

for (const result of results) {
  if (!Array.isArray(result.runs)) letThrough('gh printed an unexpected shape');
}

// The commit this push replaces: the remote-tracking ref, or failing that the
// commit of the newest run listed. Runs on any other commit are stale.
let lastPushed = pushed;
if (!lastPushed) {
  let newest = -Infinity;
  for (const run of results.flatMap((r) => r.runs)) {
    const created = Date.parse(run?.createdAt);
    if (typeof run?.headSha === 'string' && created > newest) {
      newest = created;
      lastPushed = run.headSha;
    }
  }
}

const now = Date.now();
const running = [];
for (const [i, result] of results.entries()) {
  for (const run of result.runs) {
    const created = Date.parse(run?.createdAt);
    if (!ACTIVE.has(run?.status) || Number.isNaN(created)) continue;
    if (run?.event !== 'pull_request' || run?.headSha !== lastPushed) continue;
    const minutes = Math.max(0, Math.floor((now - created) / 60_000));
    if (minutes < WINDOW_MINUTES) running.push({ workflow: WORKFLOWS[i], minutes, created, run });
  }
}

if (running.length === 0) process.exit(0);

if (process.env.CI_PUSH_ANYWAY === '1') {
  const record = {
    time: new Date(now).toISOString(),
    gitUser: git(['config', 'user.name']) ?? null,
    gitEmail: git(['config', 'user.email']) ?? null,
    user: process.env.USER ?? null,
    branch,
    head: head ?? null,
    runs: running.map(({ workflow, minutes, run }) => ({ workflow, minutes, id: run.databaseId })),
  };
  try {
    const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    if (!common) throw new Error('no git common dir');
    const dir = path.join(common, 'ci-midrun');
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, 'overrides.jsonl'), JSON.stringify(record) + '\n');
    console.log(
      `pre-push midrun: CI_PUSH_ANYWAY=1 overrode a refusal (${running.length} run(s) will be cancelled); logged to ${path.join(dir, 'overrides.jsonl')}.`
    );
  } catch (err) {
    console.log(
      `pre-push midrun: CI_PUSH_ANYWAY=1 overrode a refusal; could not log it (${err.message}).`
    );
  }
  process.exit(0);
}

console.log(`\ngit push refused: CI from your last push to ${branch} is still running.\n`);
for (const { workflow, minutes, run } of running) {
  console.log(
    `  * ${workflow} — ${run.status}, started ${minutes} min ago (run ${run.databaseId})`
  );
}
// The refusal lifts when the newest counted run turns WINDOW_MINUTES old.
const lifts = new Date(Math.max(...running.map((r) => r.created)) + WINDOW_MINUTES * 60_000);
const wait = Math.max(1, Math.ceil((lifts.getTime() - now) / 60_000));
console.log(
  '\nPushing now cancels those runs and throws away the job-hours they have spent.\n' +
    `Push again at ${lifts.toISOString().slice(11, 16)} UTC (in ${wait} min) and it goes through.\n` +
    'Do not wait for the runs to finish. Batch your next commit meanwhile.\n' +
    'To push now:  CI_PUSH_ANYWAY=1 git push\n'
);
process.exit(1);
