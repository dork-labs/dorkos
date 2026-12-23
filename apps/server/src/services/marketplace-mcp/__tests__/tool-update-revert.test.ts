/**
 * `marketplace_update` with `revert: true` (DOR-4852): one installation at a
 * time. The undo itself is tested on the real installer
 * (`marketplace/__tests__/revert-update.integration.test.ts`).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PersonCardYes } from '../../marketplace/flows/approval-carry.js';
import { applyApprovedRevert } from '../../marketplace/flows/update-installed.js';
import type { InstallRequest } from '../../marketplace/types.js';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import { createUpdateHandler } from '../tool-update.js';

const INSTALL = '/sample/.dork/plugins/my-notes';

/** The handler over this installer; nothing else is reached before the refusal. */
function handler(installer: Partial<MarketplaceMcpDeps['installer']>) {
  const deps = {
    dorkHome: '/sample/.dork',
    updateFlow: { planInstallations: vi.fn(), applyPlan: vi.fn() },
    listAgentScopes: () => [],
    onPluginsChanged: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
    installer,
    consent: { settle: vi.fn() },
    confirmationProvider: { requestInstallConfirmation: vi.fn(), resolveToken: vi.fn() },
  } as unknown as MarketplaceMcpDeps;
  return createUpdateHandler(deps);
}

/** The tool's JSON answer. */
const parse = (result: { content: { text: string }[] }) => JSON.parse(result.content[0]!.text);

describe('marketplace_update revert', () => {
  it('undoes one installation at a time', async () => {
    const previewRevert = vi.fn();
    const result = await handler({ previewRevert })({
      revert: true,
      installPaths: [INSTALL, `${INSTALL}-2`],
    });
    expect(parse(result).code).toBe('REVERT_NEEDS_ONE_INSTALLATION');
    expect(previewRevert).not.toHaveBeenCalled();
  });
});

describe('an undo and the card’s yes (DOR-5660)', () => {
  const PERSON = { accountId: 'install:sample', kind: 'person', name: 'Sam Sample' } as const;
  let dorkHome: string;
  let installPath: string;
  let revert: ReturnType<typeof vi.fn<(req: InstallRequest) => Promise<{ ok: boolean }>>>;
  let deps: MarketplaceMcpDeps;

  beforeEach(async () => {
    dorkHome = path.join(await realpath(await mkdtemp(path.join(tmpdir(), 'mcp-undo-'))), 'dork');
    installPath = path.join(dorkHome, 'plugins', 'my-notes');
    await mkdir(path.join(installPath, '.dork'), { recursive: true });
    const manifest = { schemaVersion: 1, type: 'plugin', name: 'my-notes', version: '2.0.0' };
    await writeFile(path.join(installPath, '.dork', 'manifest.json'), JSON.stringify(manifest));
    revert = vi.fn(async () => ({ ok: true, packageName: 'my-notes', version: '1.0.0' }));
    const previewRevert = vi.fn(async () => ({
      version: '1.0.0',
      contentHash: `sha256:${'a'.repeat(64)}`,
      preview: Object.fromEntries(
        [
          ...['fileChanges', 'extensions', 'hooks', 'unreadableHooks', 'mcpServers'],
          ...['lspServers', 'monitors', 'executables', 'skillTools', 'skillCommands'],
          ...['skippedLinks', 'unreadableDeclarations', 'schedules', 'secrets'],
          ...['npmDependencies', 'externalHosts', 'requires', 'conflicts'],
        ].map((key) => [key, []])
      ),
    }));
    deps = {
      dorkHome,
      updateFlow: { planInstallations: vi.fn(), applyPlan: vi.fn() },
      listAgentScopes: () => [],
      onPluginsChanged: vi.fn(),
      logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
      installer: { previewRevert, revert },
      consent: { settle: vi.fn() },
      confirmationProvider: {
        requestInstallConfirmation: vi.fn(),
        resolveToken: vi.fn(async () => ({ status: 'approved', decidedByUserId: 'user-sam' })),
      },
    } as unknown as MarketplaceMcpDeps;
  });

  afterEach(async () => {
    await rm(path.dirname(dorkHome), { recursive: true, force: true });
  });

  it('carries the yes of the person who approved the undo', async () => {
    await applyApprovedRevert(
      deps as unknown as Parameters<typeof applyApprovedRevert>[0],
      { installPath, approvedBy: () => PERSON },
      async () => undefined
    );

    const [req] = revert.mock.calls[0]!;
    expect(req.cardYes).toBeInstanceOf(PersonCardYes);
    expect(req.cardYes).toMatchObject({ approvedBy: PERSON, fromVersion: '2.0.0' });
  });

  it('carries no yes for an undo nobody approved on a card', async () => {
    await applyApprovedRevert(
      deps as unknown as Parameters<typeof applyApprovedRevert>[0],
      { installPath },
      async () => undefined
    );

    expect(revert.mock.calls[0]![0].cardYes).toBeUndefined();
  });

  it('names the person who said yes on an agent’s undo card, and nobody when no card was shown', async () => {
    const undo = { revert: true, installPaths: [installPath], confirmationToken: 'token-1' };
    await createUpdateHandler(deps)(undo);
    await createUpdateHandler(deps)(undo, { preApproved: true });

    expect(revert.mock.calls[0]![0].cardYes).toMatchObject({
      approvedBy: { accountId: 'user-sam', kind: 'person' },
    });
    expect(revert.mock.calls[1]![0].cardYes).toBeUndefined();
  });
});
