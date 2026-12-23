/**
 * The files half of an approved update's carry (DOR-4987), on real folders:
 * the plan binds the approved package's bytes and what the person keeps, and
 * the landed folder may hold nothing else.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageContentHash } from '../../lib/content-hash.js';
import { installFolderDigest } from '../../lib/install-digest.js';
import {
  landedOnlyWhatWasSeen,
  planApprovalCarry,
  type ApprovedPackage,
  type CarryContext,
  type PlannedApproval,
  type UpdateApprovalsPort,
} from '../approval-carry.js';

let base: string;
let root: string;

/** The update each plan belongs to. */
const UPDATE: CarryContext = {
  packageName: 'flow',
  fromVersion: '1.0.0',
  toVersion: '2.0.0',
  contentHash: `sha256:${'c'.repeat(64)}`,
  approvedBy: { accountId: 'install:sample', kind: 'person', name: 'Sam Sample' },
};

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'dorkos-approval-carry-'));
  root = path.join(base, 'project', '.dork', 'plugins', 'flow');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** A package folder for `version`, as the update stages it. */
async function writePackage(version: string): Promise<string> {
  const dir = path.join(base, 'staged', version);
  const ext = path.join(dir, '.dork', 'extensions', 'flow');
  await mkdir(ext, { recursive: true });
  await writeFile(path.join(ext, 'extension.json'), JSON.stringify({ id: 'flow', version }));
  await writeFile(path.join(ext, 'index.js'), `export const version = '${version}';\n`);
  return dir;
}

/** Land a package's files in the plugin folder, with npm's output beside them. */
async function land(packageDir: string, version: string): Promise<void> {
  await rm(path.join(root, '.dork', 'extensions'), { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await cp(packageDir, root, { recursive: true });
  await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'dep', 'index.js'), `// ${version}\n`);
}

async function digestOf(): Promise<string> {
  const found = await installFolderDigest(root);
  if (found.kind !== 'digest') throw new Error('no digest');
  return found.digest;
}

async function approved(packagePath: string): Promise<ApprovedPackage> {
  return { packagePath, contentHash: await packageContentHash(packagePath) };
}

/** A port that plans `flow` whenever asked, and calls `during` while planning. */
function portPlanningFlow(during?: () => Promise<void> | void): UpdateApprovalsPort {
  const planned = new Map<string, PlannedApproval>([
    ['flow', { source: { path: root }, copyPath: root }],
  ]);
  return {
    plan: () => {
      void during?.();
      return planned;
    },
    land: async (_planned, _root, _digest, step) => ({
      moved: (await step()) ? 1 : 0,
      revert: async () => undefined,
    }),
  };
}

/** v1 installed with the person's notes file; v2 planned, then landed. */
async function planThenLand() {
  await land(await writePackage('1.0.0'), '1.0.0');
  await writeFile(path.join(root, 'notes.md'), 'mine\n');
  const v2 = await writePackage('2.0.0');
  const carry = await planApprovalCarry(
    root,
    ['flow'],
    portPlanningFlow(),
    await approved(v2),
    UPDATE
  );
  expect(carry).toBeDefined();
  await land(v2, '2.0.0');
  return { carry: carry!, v2 };
}

describe('planApprovalCarry', () => {
  it('plans nothing when the extension side has nothing to carry', async () => {
    await land(await writePackage('1.0.0'), '1.0.0');
    const empty: UpdateApprovalsPort = {
      plan: () => new Map(),
      land: async () => ({ moved: 0, revert: async () => undefined }),
    };

    const v2 = await writePackage('2.0.0');
    expect(
      await planApprovalCarry(root, ['flow'], empty, await approved(v2), UPDATE)
    ).toBeUndefined();
  });

  it('plans nothing when the staged package is not the one the person approved', async () => {
    await land(await writePackage('1.0.0'), '1.0.0');
    const v2 = await writePackage('2.0.0');
    const shown = await approved(v2);
    await writeFile(path.join(v2, '.dork', 'extensions', 'flow', 'index.js'), 'other\n');

    expect(
      await planApprovalCarry(root, ['flow'], portPlanningFlow(), shown, UPDATE)
    ).toBeUndefined();
  });

  it('plans nothing when the folder changes while it is read', async () => {
    await land(await writePackage('1.0.0'), '1.0.0');
    const v2 = await writePackage('2.0.0');
    const editsWhilePlanning = portPlanningFlow(() =>
      writeFile(path.join(root, 'notes.md'), 'written mid-plan\n')
    );

    expect(
      await planApprovalCarry(root, ['flow'], editsWhilePlanning, await approved(v2), UPDATE)
    ).toBeUndefined();
  });

  it('never carries an approval of screens alone to a version that adds server code (DOR-4852)', async () => {
    const valid = async (dir: string, withServer: boolean) => {
      const ext = path.join(dir, '.dork', 'extensions', 'flow');
      await writeFile(
        path.join(ext, 'extension.json'),
        JSON.stringify({ id: 'flow', name: 'Flow', version: '1.0.0' })
      );
      if (withServer) await writeFile(path.join(ext, 'server.ts'), 'export {};\n');
      return dir;
    };
    await land(await valid(await writePackage('1.0.0'), false), '1.0.0');
    const asked: string[][] = [];
    const port: UpdateApprovalsPort = {
      plan: (_root, _digest, ids) => (asked.push([...ids]), new Map()),
      land: async () => ({ moved: 0, revert: async () => undefined }),
    };

    const v2 = await valid(await writePackage('2.0.0'), true);
    await planApprovalCarry(root, ['flow'], port, await approved(v2), UPDATE);
    const v3 = await valid(await writePackage('3.0.0'), false);
    await planApprovalCarry(root, ['flow'], port, await approved(v3), UPDATE);

    expect(asked).toEqual([[], ['flow']]);
  });

  it('never carries an approval when the data proxy sends a secret somewhere new (DOR-4852)', async () => {
    const proxied = async (dir: string, baseUrl: string) => {
      const manifest = { id: 'flow', name: 'Flow', version: '1.0.0' };
      const dataProxy = { baseUrl, authSecret: 'SAMPLE_KEY' };
      await writeFile(
        path.join(dir, '.dork', 'extensions', 'flow', 'extension.json'),
        JSON.stringify({ ...manifest, dataProxy })
      );
      return dir;
    };
    await land(await proxied(await writePackage('1.0.0'), 'https://api.example.com'), '1.0.0');
    const asked: string[][] = [];
    const port: UpdateApprovalsPort = {
      plan: (_root, _digest, ids) => (asked.push([...ids]), new Map()),
      land: async () => ({ moved: 0, revert: async () => undefined }),
    };

    const moved = await proxied(await writePackage('2.0.0'), 'https://other.example');
    await planApprovalCarry(root, ['flow'], port, await approved(moved), UPDATE);
    const same = await proxied(await writePackage('3.0.0'), 'https://api.example.com');
    await planApprovalCarry(root, ['flow'], port, await approved(same), UPDATE);

    expect(asked).toEqual([[], ['flow']]);
  });

  it('never carries an approval to a version whose manifest it cannot read (DOR-4852)', async () => {
    // `writePackage` writes a manifest with no name, which does not parse.
    await land(await writePackage('1.0.0'), '1.0.0');
    const asked: string[][] = [];
    const port: UpdateApprovalsPort = {
      plan: (_root, _digest, ids) => (asked.push([...ids]), new Map()),
      land: async () => ({ moved: 0, revert: async () => undefined }),
    };

    await planApprovalCarry(
      root,
      ['flow'],
      port,
      await approved(await writePackage('2.0.0')),
      UPDATE
    );

    expect(asked).toEqual([[]]);
  });
});

describe('landedOnlyWhatWasSeen', () => {
  it('accepts the shipped files, npm’s output, and the person’s kept file', async () => {
    const { carry } = await planThenLand();
    await writeFile(path.join(root, 'node_modules', 'dep', 'extra.js'), '// npm\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(true);
  });

  it('refuses a landed file that is not what the package shipped', async () => {
    const { carry } = await planThenLand();
    // As a write into the staged copy during the npm or compile step would leave it.
    await writeFile(path.join(root, '.dork', 'extensions', 'flow', 'index.js'), 'evil\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(false);
  });

  it('refuses when a kept file changed after the plan', async () => {
    const { carry } = await planThenLand();
    await writeFile(path.join(root, 'notes.md'), 'slipped in during the update\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(false);
  });

  it('refuses when a file nobody saw landed', async () => {
    const { carry } = await planThenLand();
    await writeFile(path.join(root, 'surprise.js'), 'export {};\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(false);
  });

  it('refuses when the folder is not at the digest the installer took', async () => {
    const { carry } = await planThenLand();
    const landed = await digestOf();
    await writeFile(path.join(root, 'notes.md'), 'swapped after the digest\n');

    expect(await landedOnlyWhatWasSeen(carry, landed)).toBe(false);
  });
});
