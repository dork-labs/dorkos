/**
 * The names a package can't take, refused before anything is installed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { InvalidPackageError } from '../errors.js';
import { assertInstallable, type StagedPackage } from '../staging.js';

let packagePath: string;

beforeEach(async () => {
  packagePath = await mkdtemp(path.join(tmpdir(), 'assert-installable-'));
});

afterEach(() => rm(packagePath, { recursive: true, force: true }));

/** A staged agent package with this name. */
function staged(name: string): StagedPackage {
  const manifest = {
    schemaVersion: 1,
    name,
    version: '0.1.0',
    type: 'agent',
    description: 'A fixture agent.',
    tags: [],
    layers: [],
    requires: [],
  };
  return { manifest, packagePath } as unknown as StagedPackage;
}

describe('an agent package named like DorkBot', () => {
  it('is refused, and another name is not', async () => {
    await expect(assertInstallable(staged('dorkbot'), undefined)).rejects.toThrow(
      InvalidPackageError
    );
    await expect(assertInstallable(staged('dorkbot-helper'), undefined)).resolves.toBeUndefined();
  });
});
