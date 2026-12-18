/**
 * The CLI's own `env-names.json` (DOR-5716) and its reference doc `ENV.md`
 * (DOR-5715): every env name the dorkos command reads, from `env.ts` and its
 * docs map. The DorkOS image runs the CLI, so the server's list
 * (`apps/server/env-names.json`, the file the image ships) merges this one in;
 * its test reads this file.
 *
 * File snapshots: regenerate with
 * `pnpm vitest run packages/cli/src/__tests__/env-names.test.ts -u`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildEnvNamesManifest,
  envSource,
  renderEnvReference,
} from '@dorkos/shared/env-declaration';
import { cliEnvSchema } from '../env.js';
import { cliEnvDocs, cliPassedOnEnvDocs, cliPassedOnEnvShape } from '../env-docs.js';

const packageRoot = join(import.meta.dirname, '..', '..');
const listPath = join(packageRoot, 'env-names.json');
const referencePath = join(packageRoot, 'ENV.md');

const manifest = buildEnvNamesManifest('cli', [
  envSource(cliEnvSchema.shape, cliEnvDocs),
  envSource(cliPassedOnEnvShape, cliPassedOnEnvDocs),
]);

describe('the CLI env-names.json', () => {
  it('matches the schema and its docs', async () => {
    expect(existsSync(listPath), 'run this test with -u to write it').toBe(true);
    await expect(`${JSON.stringify(manifest, null, 2)}\n`).toMatchFileSnapshot(listPath);
  });

  it('has a reference doc that matches the list', async () => {
    expect(existsSync(referencePath), 'run this test with -u to write it').toBe(true);
    await expect(
      renderEnvReference(manifest, {
        title: 'the dorkos command',
        complete: true,
        source: 'packages/cli/src/env.ts and packages/cli/src/env-docs.ts',
        regenerate: 'pnpm vitest run packages/cli/src/__tests__/env-names.test.ts -u',
      })
    ).toMatchFileSnapshot(referencePath);
  });
});
