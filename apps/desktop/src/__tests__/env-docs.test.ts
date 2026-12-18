/**
 * The desktop's env docs map passes the same checks as every other app's
 * (DOR-5716): one short line per name, no empty description.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { buildEnvNamesManifest, envSource } from '@dorkos/shared/env-declaration';
import { desktopEnvSchema } from '../env.js';
import { desktopEnvDocs } from '../env-docs.js';

describe('the desktop env docs', () => {
  it('describes every declared name in one short line', () => {
    const manifest = buildEnvNamesManifest('desktop', [
      envSource(desktopEnvSchema.shape, desktopEnvDocs),
    ]);
    expect(manifest.names.map((entry) => entry.name)).toEqual(
      Object.keys(desktopEnvSchema.shape).sort()
    );
  });
});
