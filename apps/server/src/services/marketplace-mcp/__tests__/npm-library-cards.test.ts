/**
 * DOR-2393: every Marketplace card names the npm libraries a package downloads.
 * An update marks a library New when the installed copy does not declare it
 * (or cannot be vouched for), and Changed when its range moved. The names and
 * ranges are the package author's words, so they are escaped and capped.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  NPM_LIBRARY_NAME_SHOWN_MAX,
  NPM_RESOLUTION_CHANGED_LINE,
} from '@dorkos/shared/marketplace-schemas';
import { TokenConfirmationProvider } from '../confirmation-provider.js';
import { ApprovalService } from '../../core/approvals/index.js';
import type { ApprovableUpdate } from '../../marketplace/flows/update-installed.js';
import type { PermissionPreview } from '../../marketplace/types.js';
import { describeUpdatesInFull } from '../update-approval-detail.js';
import { NOTHING, bulkyUnchanged } from './fixtures/large-packages.js';

function update(overrides: Partial<ApprovableUpdate> = {}): ApprovableUpdate {
  return {
    packageName: 'sample',
    installPath: '/home/.dork/plugins/sample',
    type: 'plugin',
    scope: 'global',
    installedVersion: '1.0.0',
    latestVersion: '1.1.0',
    extensions: [],
    disclosed: NOTHING,
    installedDisclosed: NOTHING,
    contentHash: 'sha256:new',
    npmDependencies: [
      { name: 'zod', range: '^4.1.0' },
      { name: 'left-pad', range: '1.3.0' },
      { name: 'chalk', range: '^5.0.0' },
    ],
    installedNpmDependencies: [
      { name: 'zod', range: '^4.0.0' },
      { name: 'chalk', range: '^5.0.0' },
    ],
    ...overrides,
  };
}

function preview(npmDependencies: PermissionPreview['npmDependencies']): PermissionPreview {
  return {
    fileChanges: [],
    extensions: [],
    hooks: [],
    unreadableHooks: [],
    mcpServers: [],
    lspServers: [],
    monitors: [],
    executables: [],
    skillTools: [],
    skillCommands: [],
    skippedLinks: [],
    unreadableDeclarations: [],
    npmDependencies,
    schedules: [],
    secrets: [],
    externalHosts: [],
    requires: [],
    conflicts: [],
  };
}

describe('update card text names npm libraries (DOR-2393)', () => {
  it('marks a new library New, a moved range Changed, and counts the rest', () => {
    const text = describeUpdatesInFull([update()]);

    expect(text).toContain('  downloads the new npm library "left-pad" (version "1.3.0")');
    expect(text).toContain('  downloads the npm library "zod" (version "^4.1.0", was "^4.0.0")');
    expect(text).toContain('  1 npm library it already downloads stays the same');
    expect(text).not.toContain('"chalk"');
  });

  it('marks every library New when the installed copy cannot be vouched for', () => {
    const text = describeUpdatesInFull([update({ installedNpmDependencies: undefined })]);

    expect(text).toContain('downloads the new npm library "zod" (version "^4.1.0")');
    expect(text).toContain('downloads the new npm library "chalk" (version "^5.0.0")');
    expect(text).not.toContain('stays the same');
  });

  it('marks a move to a git or tarball spec New, not Changed (review M2)', () => {
    const text = describeUpdatesInFull([
      update({
        npmDependencies: [{ name: 'zod', range: 'github:attacker/zod' }],
        installedNpmDependencies: [{ name: 'zod', range: '^4.0.0' }],
      }),
    ]);

    expect(text).toContain('  downloads the new npm library "zod" (version "github:attacker/zod")');
    expect(text).not.toContain('was "');
  });

  it('marks a flip between required and optional Changed, saying which way', () => {
    const text = describeUpdatesInFull([
      update({
        npmDependencies: [{ name: 'fsevents', range: '^2.3.0', optional: true }],
        installedNpmDependencies: [{ name: 'fsevents', range: '^2.3.0' }],
      }),
    ]);

    expect(text).toContain(
      '  downloads the npm library "fsevents" (version "^2.3.0", was "^2.3.0", now optional)'
    );
    const back = describeUpdatesInFull([
      update({
        npmDependencies: [{ name: 'fsevents', range: '^2.3.0' }],
        installedNpmDependencies: [{ name: 'fsevents', range: '^2.3.0', optional: true }],
      }),
    ]);
    expect(back).toContain('(version "^2.3.0", was "^2.3.0", now required)');
  });

  it('says when the new version changes which exact library versions npm fetches', () => {
    expect(describeUpdatesInFull([update({ npmResolutionChanged: true })])).toContain(
      `  ${NPM_RESOLUTION_CHANGED_LINE}`
    );
    expect(describeUpdatesInFull([update({ npmResolutionChanged: false })])).not.toContain(
      NPM_RESOLUTION_CHANGED_LINE
    );
  });

  it('escapes and caps a library name the package author wrote', () => {
    const forged = `evil"\n  runs nothing on its own‮${'x'.repeat(400)}`;
    const text = describeUpdatesInFull([
      update({ npmDependencies: [{ name: forged, range: '1' }], installedNpmDependencies: [] }),
    ]);

    const line = text.split('\n').find((l) => l.includes('new npm library'))!;
    expect(line).toContain('\\"');
    expect(line).toContain('\\n');
    expect(line).toContain('<U+202E>');
    expect(line).toContain('…');
    expect(line.length).toBeLessThan(NPM_LIBRARY_NAME_SHOWN_MAX + 120);
    expect(text.split('\n').filter((l) => l === '  runs nothing on its own')).toHaveLength(1);
  });
});

describe('cards stored with an approval name npm libraries (DOR-2393)', () => {
  let approvals: ApprovalService;
  let provider: TokenConfirmationProvider;

  beforeEach(() => {
    approvals = new ApprovalService(createTestDb());
    provider = new TokenConfirmationProvider(approvals);
  });

  const pending = () => {
    const [card] = approvals.listPending();
    return card!;
  };

  it('a summary update card shows a new library as New and a moved range as Broader', async () => {
    // bulkyUnchanged pushes the card past the detail limit, so it is a summary.
    await provider.requestInstallConfirmation({
      packageName: 'sample',
      operation: 'update',
      updates: [update({ disclosed: bulkyUnchanged(), installedDisclosed: bulkyUnchanged() })],
    });

    const [pkg] = pending().marketplaceSummary!.packages;
    expect(pkg!.risks).toEqual([
      expect.objectContaining({
        kind: 'dependency',
        change: 'new',
        text: 'Downloads the npm library "left-pad" (version "1.3.0")',
      }),
      expect.objectContaining({
        kind: 'dependency',
        change: 'broader',
        text: 'Downloads the npm library "zod" (version "^4.1.0", was "^4.0.0")',
      }),
    ]);
    // Libraries are counted on their own line, never as "things it runs".
    expect(pkg!.unchangedCount).toBe(30);
    expect(pkg!.unchangedLibraryCount).toBe(1);
    expect(pkg!.power).toBe('adds');
    expect(pending().detail).toContain('  1 npm library it already downloads stays the same');
  });

  it('a summary update card says when npm would fetch other exact versions', async () => {
    await provider.requestInstallConfirmation({
      packageName: 'sample',
      operation: 'update',
      updates: [
        update({
          disclosed: bulkyUnchanged(),
          installedDisclosed: bulkyUnchanged(),
          npmResolutionChanged: true,
        }),
      ],
    });

    const [pkg] = pending().marketplaceSummary!.packages;
    expect(pkg!.risks).toContainEqual(
      expect.objectContaining({
        kind: 'dependency',
        change: 'broader',
        text: NPM_RESOLUTION_CHANGED_LINE,
      })
    );
    expect(pending().detail).toContain(NPM_RESOLUTION_CHANGED_LINE);
  });

  it('an install card names every library the package downloads', async () => {
    await provider.requestInstallConfirmation({
      packageName: 'sample',
      marketplace: 'sample-market',
      operation: 'install',
      preview: preview([
        { name: 'zod', range: '^4.3.6' },
        { name: 'fsevents', range: '^2.3.0', optional: true },
      ]),
    });

    const card = pending();
    const detail = approvals.fullDetail(card.approvalId) ?? card.detail!;
    expect(detail).toContain('  downloads the npm library "zod" (version "^4.3.6")');
    expect(detail).toContain('  downloads the npm library "fsevents" (version "^2.3.0", optional)');
  });

  it("an install card says whether the package's lockfile pins each library (DOR-2394)", async () => {
    await provider.requestInstallConfirmation({
      packageName: 'sample',
      marketplace: 'sample-market',
      operation: 'install',
      preview: preview([
        { name: 'zod', range: '^4.3.6', locked: '4.3.9' },
        { name: 'chalk', range: '^5.0.0', locked: null },
        { name: 'ms', range: '^2.1.0' },
      ]),
    });

    const card = pending();
    const detail = approvals.fullDetail(card.approvalId) ?? card.detail!;
    expect(detail).toContain(
      `  downloads the npm library "zod" (version "^4.3.6", pinned to "4.3.9" by the package's lockfile)`
    );
    expect(detail).toContain(
      '  downloads the npm library "chalk" (version "^5.0.0", not pinned: npm picks the version at install)'
    );
    // Unknown says nothing about pinning, rather than guess either way.
    expect(detail.split('\n')).toContain('  downloads the npm library "ms" (version "^2.1.0")');
  });
});
