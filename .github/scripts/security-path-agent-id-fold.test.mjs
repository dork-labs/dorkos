/* global URL */
// DOR-5632 (S-E): the agent id fold's files are on Security's main list, one row
// per entry, as Security ruled after the DOR-5604 merge. Each match is a real
// file; its look-alike stays off both lists. None is a deep (P0) path.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { joinPathEntries, securityDeepPathPattern, touchesSecurity } from './security-gate.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const reference = joinPathEntries(
  readFileSync(new URL('./fixtures/security-path-pattern.regex', import.meta.url), 'utf8')
);
const STEPS = 'apps/server/src/startup/steps';

for (const [match, miss] of [
  [`${STEPS}/boot-upgrades/fold-agent-ids.ts`, `${STEPS}/boot-upgrades/fold-agent-ids-old.ts`],
  [`${STEPS}/boot-upgrades/agent-id-fold/stores.ts`, `${STEPS}/boot-upgrades/agent-id-folds/x.ts`],
  [
    `${STEPS}/boot-upgrades/agent-id-fold/recorded-folds.ts`,
    `${STEPS}/agent-id-fold/recorded-folds.ts`,
  ],
  ['packages/shared/src/agent-id-fold.ts', 'packages/shared/src/agent-id-folds.ts'],
  ['apps/server/src/lib/identity/agent-id-fold.ts', 'apps/server/src/lib/identity/agent-face.ts'],
  ['packages/db/src/agent-id-columns.ts', 'packages/db/src/agent-id-column.ts'],
  ['apps/server/src/lib/instance-id.ts', 'apps/server/src/lib/instance-ids.ts'],
  [`${STEPS}/session-services.ts`, `${STEPS}/session-services-old.ts`],
  [
    'apps/server/src/services/core/agent-observation/outside-change-observer.ts',
    'apps/server/src/services/core/agent-observation/outside-change-labels.ts',
  ],
  [
    'apps/server/src/services/notifications/emitters/install-id-missing.ts',
    'apps/server/src/services/notifications/emitters/update-installed.ts',
  ],
  // Already under `^packages/(relay|mesh|…)/`: the rows keep them there.
  ['packages/relay/src/agent-subject-fold.ts', 'packages/relayx/src/agent-subject-fold.ts'],
  ['packages/relay/src/access-control.ts', 'packages/relayx/src/access-control.ts'],
  ['packages/mesh/src/agent-id-lookups.ts', 'packages/meshx/src/agent-id-lookups.ts'],
]) {
  test(`${match} is on the main list only (not ${miss})`, () => {
    assert.ok(existsSync(resolve(root, match)), `${match} no longer exists`);
    const deep = securityDeepPathPattern();
    assert.ok(touchesSecurity([{ filename: match }], reference), 'main');
    assert.ok(
      touchesSecurity([{ filename: 'docs/moved.md', previous_filename: match }], reference)
    );
    assert.equal(touchesSecurity([{ filename: match }], deep), false, 'deep');
    assert.equal(touchesSecurity([{ filename: miss }], reference), false, miss);
    assert.equal(touchesSecurity([{ filename: miss }], deep), false, miss);
  });
}
