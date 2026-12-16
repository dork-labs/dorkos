// Parity rows for the release-window suites on Security's path (#4966, M1): they pin
// rule 2's back-merge proof and its refusal of any other VERSION change, so a change to
// them waits for Security like the gate script itself (scripts/release-window-check.sh,
// already under ^scripts/(release|publish)). Kept apart from
// security-path-parity.test.mjs, which is over 500 lines and may not grow; the same
// checks as its `additions` table: a hit, a hit as a rename's source, and a near miss,
// in JavaScript and in the coordinator's POSIX ERE.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { URL } from 'node:url';
import { joinPathEntries, touchesSecurity } from './security-gate.mjs';

const reference = joinPathEntries(
  readFileSync(new URL('./fixtures/security-path-pattern.regex', import.meta.url), 'utf8')
);

for (const [match, miss] of [
  ['scripts/test-release-window-check.sh', 'scripts/test-release-window-checks.sh'],
  ['scripts/test-release-window-backmerge.sh', 'scripts/test-release-window-backmerge.sh.bak'],
  ['scripts/test-release-window-check.sh', 'scripts/test-release-window.sh'],
  ['scripts/test-release-window-backmerge.sh', 'scripts/ci/test-release-window-backmerge.sh'],
  ['scripts/test-release-window-queue.sh', 'scripts/test-release-window-queues.sh'],
  // Rule 2's proof, sourced by the gate script, and the suites' shared fixtures
  // (both under ^scripts/(release|publish)).
  ['scripts/release/release-window-proof.sh', 'scripts/lib/release-window-proof.sh'],
  ['scripts/release/release-window-fixtures.sh', 'scripts/lib/release-window-fixtures.sh'],
]) {
  test(`release-window suite on Security's path: ${match} (not ${miss})`, () => {
    assert.ok(touchesSecurity([{ filename: match }], reference));
    assert.ok(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], reference)
    );
    assert.equal(touchesSecurity([{ filename: miss }], reference), false, miss);
    const shell = spawnSync('grep', ['-E', reference], {
      input: `${match.normalize('NFKC').toLowerCase()}\n${miss.normalize('NFKC').toLowerCase()}\n`,
      encoding: 'utf8',
    });
    assert.equal(shell.status, 0, shell.stderr);
    assert.equal(shell.stdout, `${match.normalize('NFKC').toLowerCase()}\n`);
  });
}
