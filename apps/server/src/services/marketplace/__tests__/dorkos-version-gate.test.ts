/**
 * A package's `minDorkosVersion` against the running DorkOS (DOR-4254): an
 * install and its preview refuse a package that needs a newer DorkOS, an
 * update refuses it before removing the old version, the agent install tool
 * refuses it before any approval card, and an update check never offers it.
 *
 * Runs the real installer over real package folders (see `installer-harness`).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initBoundary } from '../../../lib/boundary.js';
import {
  InvalidPackageError,
  NEEDS_NEWER_DORKOS,
  needsNewerDorkosError,
} from '../installer/errors.js';
import { marketplaceProblemOf } from '../lib/error-problem.js';
import { compareVersions } from '../flows/update-compare.js';
import { createInstallHandler } from '../../marketplace-mcp/tool-install.js';
import type { MarketplaceMcpDeps } from '../../marketplace-mcp/marketplace-mcp-tools.js';
import type { ConfirmationProvider } from '../../marketplace-mcp/confirmation-provider.js';
import { buildInstallerForTests } from './installer-harness.js';

/** The DorkOS these tests pretend to run. */
const RUNNING = '0.150.0';

let root: string;
let dorkHome: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'dorkos-version-gate-'));
  dorkHome = path.join(root, 'home');
  await mkdir(path.join(dorkHome, 'plugins'), { recursive: true });
  await initBoundary(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write (or rewrite) a minimal plugin package at `<root>/src/<name>`. */
async function writePlugin(
  name: string,
  version: string,
  minDorkosVersion?: string
): Promise<string> {
  const dir = path.join(root, 'src', name);
  await mkdir(path.join(dir, '.dork'), { recursive: true });
  await mkdir(path.join(dir, '.claude-plugin'), { recursive: true });
  await writeFile(
    path.join(dir, '.dork', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      name,
      version,
      type: 'plugin',
      description: 'Version gate fixture',
      license: 'MIT',
      ...(minDorkosVersion && { minDorkosVersion }),
    })
  );
  await writeFile(
    path.join(dir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name, version, description: 'Version gate fixture' })
  );
  return dir;
}

/** The version of the copy installed globally under `name`, or `null` when none is. */
async function installedVersion(name: string): Promise<string | null> {
  const file = path.join(dorkHome, 'plugins', name, '.dork', 'manifest.json');
  if (!(await stat(file).catch(() => null))) return null;
  return (JSON.parse(await readFile(file, 'utf8')) as { version: string }).version;
}

describe('install', () => {
  it('refuses a package that needs a newer DorkOS, naming both versions', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('too-new', '1.0.0', '0.200.0');

    const err = await installer.install({ name: source }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(InvalidPackageError);
    expect((err as InvalidPackageError).codes).toEqual([NEEDS_NEWER_DORKOS]);
    expect((err as InvalidPackageError).errors[0]).toBe(
      'This package needs DorkOS 0.200.0 or newer, and this computer has 0.150.0. ' +
        'Update DorkOS, then try again.'
    );
    expect(await installedVersion('too-new')).toBeNull();
  });

  it('installs a package whose minimum is this DorkOS or older', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const exact = await writePlugin('exact', '1.0.0', RUNNING);
    const older = await writePlugin('older', '1.0.0', '0.100.0');

    await installer.install({ name: exact });
    await installer.install({ name: older });

    expect(await installedVersion('exact')).toBe('1.0.0');
    expect(await installedVersion('older')).toBe('1.0.0');
  });

  it('checks nothing on a development build, which reports no release version', async () => {
    const { installer } = buildInstallerForTests(dorkHome);
    const source = await writePlugin('dev-build', '1.0.0', '9.0.0');

    await installer.install({ name: source });

    expect(await installedVersion('dev-build')).toBe('1.0.0');
  });

  it('refuses the preview too, so no surface offers an Install button for it', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('too-new', '1.0.0', '0.200.0');

    const err = await installer.preview({ name: source }).catch((e: unknown) => e);

    expect((err as InvalidPackageError).codes).toEqual([NEEDS_NEWER_DORKOS]);
  });

  it('still describes it for its detail page, so the page opens', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('too-new', '1.0.0', '0.200.0');

    const result = await installer.preview({ name: source }, { describeOnly: true });

    expect(result.manifest.minDorkosVersion).toBe('0.200.0');
  });

  it('puts the sentence in the HTTP refusal a person sees, not a generic "isn\'t valid"', () => {
    const problem = marketplaceProblemOf(
      needsNewerDorkosError({ required: '0.200.0', running: RUNNING })
    );

    expect(problem.status).toBe(400);
    expect(problem.detail).toBe(
      'This package needs DorkOS 0.200.0 or newer, and this computer has 0.150.0. ' +
        'Update DorkOS, then try again.'
    );
  });
});

describe('update', () => {
  it('refuses a new version that needs a newer DorkOS and keeps the old one installed', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('flow-like', '1.0.0', '0.100.0');
    await installer.install({ name: source });
    await writePlugin('flow-like', '2.0.0', '0.200.0');

    const err = await installer.update({ name: source }).catch((e: unknown) => e);

    expect((err as InvalidPackageError).codes).toEqual([NEEDS_NEWER_DORKOS]);
    expect(await installedVersion('flow-like')).toBe('1.0.0');
  });

  it('resolves the latest version with what it needs, for the update check', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('flow-like', '2.0.0', '0.200.0');

    const latest = await installer.resolveLatest(
      { name: source },
      { installed: {}, commitLookup: vi.fn() }
    );

    expect(latest).toMatchObject({
      kind: 'resolved',
      declaredVersion: '2.0.0',
      needsNewerDorkos: { required: '0.200.0', running: RUNNING },
    });
  });
});

describe('update check', () => {
  const installed = { version: '1.0.0', source: 'package' as const };
  const needs = { required: '0.200.0', running: RUNNING };

  it('never offers a version this DorkOS cannot run, and says what it needs', () => {
    const check = compareVersions('flow', 'dorkos', installed, {
      kind: 'resolved',
      declaredVersion: '2.0.0',
      needsNewerDorkos: needs,
    });

    expect(check).toMatchObject({
      status: 'current',
      hasUpdate: false,
      latestVersion: '2.0.0',
      needsDorkosVersion: '0.200.0',
    });
    expect(check.note).toBe(
      '2.0.0 needs DorkOS 0.200.0 or newer, and this computer has 0.150.0. Update DorkOS to get it.'
    );
  });

  it('holds a commit-only update the same way', () => {
    const check = compareVersions(
      'flow',
      'dorkos',
      { version: 'a'.repeat(40), source: 'commit' },
      { kind: 'resolved', commitSha: 'b'.repeat(40), needsNewerDorkos: needs }
    );

    expect(check).toMatchObject({ status: 'current', hasUpdate: false });
    expect(check.note).toContain('needs DorkOS 0.200.0 or newer');
  });

  it('still offers an update this DorkOS can run', () => {
    const check = compareVersions('flow', 'dorkos', installed, {
      kind: 'resolved',
      declaredVersion: '2.0.0',
    });

    expect(check).toMatchObject({ status: 'update-available', hasUpdate: true });
  });
});

describe('the agent install tool', () => {
  it('refuses before raising any approval card', async () => {
    const { installer } = buildInstallerForTests(dorkHome, { dorkosVersion: RUNNING });
    const source = await writePlugin('too-new', '1.0.0', '0.200.0');
    const requestInstallConfirmation = vi.fn();
    const deps = {
      dorkHome,
      installer,
      confirmationProvider: { requestInstallConfirmation } as unknown as ConfirmationProvider,
      onPluginsChanged: vi.fn(),
      consent: { settle: vi.fn(), removed: vi.fn() },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as MarketplaceMcpDeps;

    const result = await createInstallHandler(deps)({ name: source });
    const payload = JSON.parse(result.content[0]!.text) as { code: string; codes: string[] };

    expect(result.isError).toBe(true);
    expect(payload).toMatchObject({ code: 'INVALID_PACKAGE', codes: [NEEDS_NEWER_DORKOS] });
    expect(requestInstallConfirmation).not.toHaveBeenCalled();
    expect(await installedVersion('too-new')).toBeNull();
  });
});
