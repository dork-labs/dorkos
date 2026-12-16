/**
 * The marketplace tools never tell an agent a raw error (DOR-2137): those can
 * name folders in the data folder. They say what the HTTP routes say.
 */
import { describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import { createUninstallHandler } from '../tool-uninstall.js';
import { createUpdateHandler } from '../tool-update.js';
import { PathEscapeError } from '../../marketplace/lib/package-paths.js';
import { PackageNotFoundError } from '../../marketplace/errors.js';
import { toolErrorText, toolProblem } from '../tool-errors.js';

const DATA_FOLDER = '/home/test-user/.dork';

describe('toolErrorText', () => {
  it.each([
    ['a containment refusal', new PathEscapeError(`${DATA_FOLDER}/cache`, `${DATA_FOLDER}/x/..`)],
    ['a file the system could not open', new Error(`ENOENT: open '${DATA_FOLDER}/plugins/x'`)],
    ['a thrown string', `EACCES: ${DATA_FOLDER}/secrets`],
  ])('never repeats the data folder from %s', (_label, err) => {
    const thrown = typeof err === 'string' ? new Error(err) : err;
    expect(toolErrorText(thrown)).not.toContain(DATA_FOLDER);
  });

  it("sends the tool's own sentence as written", () => {
    expect(toolErrorText('Invalid package name: x y')).toBe('Invalid package name: x y');
  });

  it('keeps the plain sentence a known failure has', () => {
    const err = new PackageNotFoundError('No marketplace lists ghost');
    expect(toolErrorText(err)).toBe('No configured marketplace lists that package.');
    expect(toolProblem(err).code).toBe('not_found');
  });
});

describe('the tools that fail with a raw error', () => {
  const leaky = () => Promise.reject(new Error(`ENOENT: open '${DATA_FOLDER}/plugins/flow'`));
  const deps = {
    dorkHome: tmpdir(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    uninstallFlow: { uninstall: vi.fn(leaky) },
    updateFlow: { planInstallations: vi.fn(leaky), applyPlan: vi.fn() },
    listAgentScopes: () => {
      throw new Error(`EACCES: scandir '${DATA_FOLDER}/agents'`);
    },
  } as unknown as MarketplaceMcpDeps;

  /** The text an agent reads from a tool result. */
  const text = (result: { content: Array<{ text: string }> }) => result.content[0]!.text;

  it('marketplace_uninstall names no folder', async () => {
    const result = await createUninstallHandler(deps)({ name: 'flow' }, { preApproved: true });
    expect(text(result)).toContain('UNINSTALL_FAILED');
    expect(text(result)).not.toContain(DATA_FOLDER);
  });

  it('marketplace_update names no folder', async () => {
    const result = await createUpdateHandler(deps)({ names: ['flow'] });
    expect(text(result)).toContain('UPDATE_FAILED');
    expect(text(result)).not.toContain(DATA_FOLDER);
  });
});
