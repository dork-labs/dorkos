/**
 * The desktop's env docs (DOR-5716, DOR-5715): the docs map passes the same
 * checks as every other app's (one short line per name), and the reference doc
 * `apps/desktop/ENV.md` is generated from it. Regenerate with
 * `pnpm vitest run apps/desktop/src/__tests__/env-docs.test.ts -u`.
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
import { desktopEnvSchema } from '../env.js';
import { desktopEnvDocs } from '../env-docs.js';

const manifest = buildEnvNamesManifest('desktop', [
  envSource(desktopEnvSchema.shape, desktopEnvDocs),
]);
const referencePath = join(import.meta.dirname, '..', '..', 'ENV.md');

describe('the desktop env docs', () => {
  it('describes every declared name in one short line', () => {
    expect(manifest.names.map((entry) => entry.name)).toEqual(
      Object.keys(desktopEnvSchema.shape).sort()
    );
  });

  it('has a reference doc that matches the docs map', async () => {
    expect(existsSync(referencePath), 'run this test with -u to write it').toBe(true);
    await expect(
      renderEnvReference(manifest, {
        title: 'the DorkOS desktop app',
        source: 'apps/desktop/src/env.ts and apps/desktop/src/env-docs.ts',
        regenerate: 'pnpm vitest run apps/desktop/src/__tests__/env-docs.test.ts -u',
      })
    ).toMatchFileSnapshot(referencePath);
  });
});
