/**
 * The workflows behind the required checks drop a stalled `git fetch`
 * (ledger 261226-*-stalled-checkout-retry; contributing/ci.md, "Stalled
 * checkouts"). `actions/checkout` hands its environment to git and retries a
 * failed fetch, so these two settings are the whole fix. Losing them is silent:
 * a job only shows it by hanging, about once in 120 checkouts.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkflows } from '../workflows.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..');

/** The workflows that report a required check and check the repository out in full. */
const WORKFLOWS = [
  'browser-test.yml',
  'changelog-fragment-check.yml',
  'codex-binary-macos.yml',
  'credential-free-build.yml',
  'db-check.yml',
  'docs-openapi-check.yml',
  'lint.yml',
  'operating-skills-version-check.yml',
  'scripts-test.yml',
  'test.yml',
  'typecheck.yml',
];

const workflows = loadWorkflows(REPO, '.github/workflows', (file, message) => {
  throw new Error(`${file}: ${message}`);
});

describe('a stalled checkout', () => {
  it.each(WORKFLOWS)('is dropped and retried in %s', (file) => {
    const workflow = workflows.find((entry) => entry.file === file);
    expect(workflow?.env).toMatchObject({
      GIT_HTTP_LOW_SPEED_LIMIT: '500000',
      GIT_HTTP_LOW_SPEED_TIME: '60',
    });
  });
});
