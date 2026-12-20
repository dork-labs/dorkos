import assert from 'node:assert/strict';
import test from 'node:test';
import { firstCheckSuite, labelNewerThanHead } from './security-label-at-head.mjs';

const NAME = 'guard-rule-change';
const SHA = 'head1';
const REF = 'fix/thing';
const EARLY = '2026-10-30T10:00:00Z';
const LATE = '2026-10-30T11:00:00Z';

const labelled = (at, type = 'User', name = NAME) => ({
  event: 'labeled',
  label: { name },
  created_at: at,
  actor: { login: 'someone', type },
});
const push = (at, after = SHA, ref = `refs/heads/${REF}`) => ({ after, ref, timestamp: at });
const verdict = (timeline, activity, extra = {}) =>
  labelNewerThanHead({
    name: NAME,
    sha: SHA,
    ref: REF,
    labels: [{ name: NAME }],
    timeline,
    activity,
    ...extra,
  });

test('a bot cannot label a PR through', () => {
  assert.equal(verdict([labelled(LATE, 'Bot')], [push(EARLY)]).passed, false);
});

test('a bot cannot bring back a label a person removed', () => {
  const result = verdict(
    [
      labelled('2026-10-30T10:30:00Z'),
      { event: 'unlabeled', label: { name: NAME }, created_at: LATE },
      labelled('2026-10-30T11:30:00Z', 'Bot'),
    ],
    [push(EARLY)]
  );
  assert.equal(result.passed, false);
  assert.match(result.reason, /newest guard-rule-change event is not from a person/);
});

test('the newest label event and the newest push decide', () => {
  const run = (timeline, activity) => verdict(timeline, activity).passed;
  // Removed and added again after the push: covered, whatever order GitHub lists them in.
  assert.equal(run([labelled(LATE), labelled(EARLY)], [push(EARLY)]), true);
  // Pushed back to an already-labelled SHA: the second push voids it.
  assert.equal(run([labelled(EARLY)], [push(LATE), push('2026-10-30T09:00:00Z')]), false);
  // A later force push on the timeline voids it, even with an older feed entry.
  const forced = { event: 'head_ref_force_pushed', created_at: LATE };
  assert.equal(run([labelled(EARLY), forced], [push('2026-10-30T09:00:00Z')]), false);
  // The same second is not newer.
  assert.equal(run([labelled(EARLY)], [push(EARLY)]), false);
  // A push of another SHA or to another branch is not this head's push time: refuse.
  assert.equal(run([labelled(LATE)], [push(EARLY, 'other')]), false);
  assert.equal(run([labelled(LATE)], [push(EARLY, SHA, 'refs/heads/other')]), false);
  // No feed entry, or an unreadable time: refuse.
  assert.equal(run([labelled(LATE)], []), false);
  assert.equal(run([labelled('nonsense')], [push(EARLY)]), false);
  assert.equal(run([labelled(LATE)], [push('nonsense')]), false);
});

test('a label missing now, or never added on the timeline, does not cover the head', () => {
  assert.equal(verdict([labelled(LATE)], [push(EARLY)], { labels: [] }).passed, false);
  assert.equal(verdict([], [push(EARLY)]).passed, false);
});

test('the other times the head must be later than refuse when unreadable', () => {
  assert.equal(verdict([labelled(LATE)], [push(EARLY)], { after: [EARLY] }).passed, true);
  assert.equal(verdict([labelled(LATE)], [push(EARLY)], { after: [LATE] }).passed, false);
  assert.equal(verdict([labelled(LATE)], [push(EARLY)], { after: [undefined] }).passed, false);
});

test('the first check suite is the oldest one, and none is undefined', () => {
  assert.equal(firstCheckSuite([]), undefined);
  assert.equal(firstCheckSuite([{ created_at: LATE }, { created_at: EARLY }]), EARLY);
});
