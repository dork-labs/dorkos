/**
 * The site's reference doc `apps/site/ENV.md` (DOR-5715), generated from
 * `src/env.ts` and its docs map. Regenerate with
 * `pnpm vitest run apps/site/src/__tests__/env-reference.test.ts -u`.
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
import { webEnvSchema } from '../env';
import { webEnvDocs } from '../env-docs';

const referencePath = join(import.meta.dirname, '..', '..', 'ENV.md');

describe('the site env reference', () => {
  it('matches the schema and its docs', async () => {
    expect(existsSync(referencePath), 'run this test with -u to write it').toBe(true);
    const manifest = buildEnvNamesManifest('site', [envSource(webEnvSchema.shape, webEnvDocs)]);
    await expect(
      renderEnvReference(manifest, {
        title: 'the DorkOS website',
        source: 'apps/site/src/env.ts and apps/site/src/env-docs.ts',
        regenerate: 'pnpm vitest run apps/site/src/__tests__/env-reference.test.ts -u',
      })
    ).toMatchFileSnapshot(referencePath);
  });
});
