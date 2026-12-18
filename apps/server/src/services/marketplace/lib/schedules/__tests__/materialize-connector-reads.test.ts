/**
 * DOR-4832: a package manifest's `connectorReads` reach the installed schedule file as
 * `connector-reads`, and a malformed one never installs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseFrontmatter } from '@dorkos/skills/frontmatter';
import { MarketplacePackageManifestSchema } from '@dorkos/marketplace';
import { materializePackageSchedules } from '../materialize-schedules.js';

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as Parameters<typeof materializePackageSchedules>[0]['logger'];
const LIST = 'linear:LINEAR_LIST_LINEAR_ISSUES';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'dorkos-materialize-reads-'));
  await mkdir(path.join(root, 'project'), { recursive: true });
  await mkdir(path.join(root, 'install'), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function manifest(connectorReads: unknown) {
  return MarketplacePackageManifestSchema.safeParse({
    schemaVersion: 1,
    name: 'northwind-tools',
    version: '1.0.0',
    type: 'plugin',
    description: 'Northwind triage.',
    schedules: [
      {
        name: 'Northwind triage',
        description: 'Triage Northwind issues.',
        prompt: 'Triage Northwind issues.',
        cron: '0 8 * * *',
        connectorReads,
      },
    ],
  });
}

describe('a package schedule’s connector reads', () => {
  it('lands in the installed file as requests', async () => {
    const parsed = manifest([LIST]);
    if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
    await materializePackageSchedules({
      manifest: parsed.data,
      installPath: path.join(root, 'install'),
      dorkHome: path.join(root, 'home'),
      projectPath: path.join(root, 'project'),
      logger,
      forms: 'inline',
    });
    const file = path.join(root, 'project', '.agents', 'skills', 'northwind-triage', 'SKILL.md');
    const { data } = parseFrontmatter(await readFile(file, 'utf8'));
    expect((data.schedule as Record<string, unknown>)['connector-reads']).toEqual([LIST]);
  });

  it('refuses a manifest asking for a wildcard or a bare tool', () => {
    expect(manifest(['linear:*']).success).toBe(false);
    expect(manifest(['tracker:read']).success).toBe(false);
  });
});
