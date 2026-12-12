/**
 * DOR-3448: on Full, a package DorkOS did not install whose hooks name no file
 * it can pin is held back with no way to allow it. The sync status has to say
 * that, not "not asked yet" and "Approve it", which no yes could make true.
 *
 * Real temp trees, no `node:fs` mocks, as in `status-model.test.ts`.
 *
 * @module services/harness/__tests__/status-unpinnable
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { HookDecisions } from '../hook-consent.js';
import { buildHarnessStatus } from '../status.js';

/** Full, with nothing decided: the state an unpinnable package is withheld under. */
const FULL: HookDecisions = { approved: [], refused: [], full: true };

const staged: string[] = [];

afterEach(() => {
  for (const dir of staged.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Write a file, creating the directories above it. */
function writeAt(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

/** A project enabling Claude Code, holding one package (not installed by DorkOS) with a Stop hook. */
function stage(command: string, script?: string): { repo: string; home: string } {
  const repo = mkdtempSync(join(tmpdir(), 'status-unpin-repo-'));
  const home = mkdtempSync(join(tmpdir(), 'status-unpin-home-'));
  staged.push(repo, home);
  writeAt(
    join(repo, '.agents', 'harness.manifest.json'),
    JSON.stringify({ version: 1, harnesses: ['claude-code'] })
  );
  const plugin = join(repo, '.dork', 'plugins', 'acme');
  writeAt(
    join(plugin, '.dork', 'manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      name: 'acme',
      version: '1.0.0',
      type: 'plugin',
      description: 'The acme package',
      layers: ['hooks'],
    })
  );
  writeAt(
    join(plugin, 'hooks', 'hooks.json'),
    JSON.stringify({ Stop: [{ hooks: [{ type: 'command', command }] }] })
  );
  if (script !== undefined) writeAt(join(plugin, 'hooks', script), 'process.exit(0);\n');
  return { repo, home };
}

/** The one withheld package's cell reason on the Claude Code column. */
function cellReason(repo: string, home: string): string | undefined {
  const status = buildHarnessStatus({ projectPath: repo, dorkHome: home, decisions: FULL });
  const row = status.rows.find((r) => r.artifact === 'hook' && r.name === 'acme');
  return row?.cells['claude-code']?.reason;
}

describe('DOR-3448: the sync status of a package no yes could let run', () => {
  it('says it is unpinnable and cannot be approved, not that nobody asked yet', () => {
    // Seeded defect: report `withheld.reason` as is, so this reads `unasked`.
    const { repo, home } = stage('echo done');

    const status = buildHarnessStatus({ projectPath: repo, dorkHome: home, decisions: FULL });

    expect(status.pendingApproval).toEqual([
      { packageName: 'acme', events: ['Stop'], commandCount: 1, reason: 'unpinnable' },
    ]);
    const reason = cellReason(repo, home);
    expect(reason).toBe(
      "acme's commands can't be approved, because DorkOS can't check what they run. " +
        'To run them, install acme through DorkOS. ' +
        "If it's a package you're developing, link its folder as a dev link instead."
    );
    expect(reason).not.toContain('Approve it');
  });

  it('keeps a package whose hooks run a file DorkOS can check as one a person can approve', () => {
    // Seeded defect: mark every withheld package on Full unpinnable.
    const { repo, home } = stage('node "${CLAUDE_PLUGIN_ROOT}/hooks/loop.mjs"', 'loop.mjs');

    const status = buildHarnessStatus({ projectPath: repo, dorkHome: home, decisions: FULL });

    expect(status.pendingApproval.map((p) => p.reason)).toEqual(['unasked']);
    expect(cellReason(repo, home)).toBe(
      'acme wants to run commands. Approve it to share its hooks.'
    );
  });
});
