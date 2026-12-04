/**
 * The files half of an approved update's carry (DOR-4987), on real folders:
 * the plan is taken from the old files, the check from the landed ones, and
 * any file nobody saw stops the carry.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installFolderDigest } from '../../lib/install-digest.js';
import { hashFile } from '../../lib/records/tree-scan.js';
import {
  landedOnlyWhatWasSeen,
  planApprovalCarry,
  type PlannedApproval,
  type UpdateApprovalsPort,
} from '../approval-carry.js';

let root: string;

beforeEach(async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'dorkos-approval-carry-'));
  root = path.join(base, 'project', '.dork', 'plugins', 'flow');
});

afterEach(async () => {
  await rm(path.dirname(path.dirname(path.dirname(path.dirname(root)))), {
    recursive: true,
    force: true,
  });
});

/** The plugin at `version`, with its install record; `node_modules` is installer-made. */
async function writePlugin(version: string): Promise<void> {
  const ext = path.join(root, '.dork', 'extensions', 'flow');
  await mkdir(ext, { recursive: true });
  await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(ext, 'extension.json'), JSON.stringify({ id: 'flow', version }));
  await writeFile(path.join(ext, 'index.js'), `export const version = '${version}';\n`);
  await writeFile(path.join(root, 'node_modules', 'dep', 'index.js'), `// ${version}\n`);
  const files: Record<string, string> = {};
  for (const rel of ['.dork/extensions/flow/extension.json', '.dork/extensions/flow/index.js']) {
    files[rel] = await hashFile(path.join(root, rel));
  }
  await writeFile(
    path.join(root, '.dork', 'installed-files.json'),
    JSON.stringify({
      version: 1,
      package: { name: 'flow', type: 'plugin', source: { localPath: root } },
      ownedPaths: ['node_modules'],
      files,
      pendingDefaults: {},
      userEditable: [],
    })
  );
}

async function digestOf(): Promise<string> {
  const found = await installFolderDigest(root);
  if (found.kind !== 'digest') throw new Error('no digest');
  return found.digest;
}

/** A port that plans `flow` whenever asked, and records the digest it saw. */
function portPlanningFlow(seen: string[] = []): UpdateApprovalsPort {
  const planned = new Map<string, PlannedApproval>([
    ['flow', { source: { path: root }, copyPath: root }],
  ]);
  return {
    plan: (_root, priorDigest) => {
      seen.push(priorDigest);
      return planned;
    },
    land: async (_planned, _root, _digest, step) => ((await step()) ? 1 : 0),
  };
}

/** Plan on v1 (with the person's notes file), then land v2 over it. */
async function planThenLand() {
  await writePlugin('1.0.0');
  await writeFile(path.join(root, 'notes.md'), 'mine\n');
  const before = await digestOf();
  const seen: string[] = [];
  const carry = await planApprovalCarry(root, ['flow'], portPlanningFlow(seen));
  expect(carry).toBeDefined();
  expect(seen).toEqual([before]);
  await writePlugin('2.0.0');
  return carry!;
}

describe('planApprovalCarry', () => {
  it('plans nothing when the extension side has nothing to carry', async () => {
    await writePlugin('1.0.0');
    const empty: UpdateApprovalsPort = { plan: () => new Map(), land: async () => 0 };

    expect(await planApprovalCarry(root, ['flow'], empty)).toBeUndefined();
  });

  it('plans nothing for a folder without an install record', async () => {
    await writePlugin('1.0.0');
    await rm(path.join(root, '.dork', 'installed-files.json'));

    expect(await planApprovalCarry(root, ['flow'], portPlanningFlow())).toBeUndefined();
  });
});

describe('landedOnlyWhatWasSeen', () => {
  it('accepts the new install’s files, installer-made ones, and the person’s kept file', async () => {
    const carry = await planThenLand();
    await writeFile(path.join(root, 'node_modules', 'dep', 'extra.js'), '// npm\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(true);
  });

  it('refuses when a kept file changed after the plan', async () => {
    const carry = await planThenLand();
    await writeFile(path.join(root, 'notes.md'), 'slipped in during the update\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(false);
  });

  it('refuses when a file nobody saw landed', async () => {
    const carry = await planThenLand();
    await writeFile(path.join(root, 'surprise.js'), 'export {};\n');

    expect(await landedOnlyWhatWasSeen(carry, await digestOf())).toBe(false);
  });

  it('refuses when the folder is not at the digest the installer took', async () => {
    const carry = await planThenLand();
    const landed = await digestOf();
    await writeFile(path.join(root, '.dork', 'extensions', 'flow', 'index.js'), 'swapped\n');

    expect(await landedOnlyWhatWasSeen(carry, landed)).toBe(false);
  });
});
