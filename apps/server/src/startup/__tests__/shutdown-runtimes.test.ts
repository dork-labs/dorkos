import { expect, it, vi } from 'vitest';
const order = vi.hoisted(() => [] as string[]);
const stopCodex = vi.hoisted(() => vi.fn());
const stopOpenCode = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock('../computers.js', () => ({
  shutdownComputers: async () => {
    order.push('computer');
    throw new Error('private secret');
  },
}));
vi.mock('../../lib/logger.js', () => ({ logger: { warn, info: vi.fn() } }));
vi.mock('../../services/runtimes/opencode/index.js', () => ({
  openCodeServerManager: {
    shutdown: async () => {
      order.push('opencode');
      stopOpenCode();
    },
  },
}));
vi.mock('../../services/runtimes/codex/app-server/process-pool.js', () => ({
  codexAppServerPool: {
    shutdown: async (reason: string) => {
      stopCodex(reason);
      order.push('codex');
    },
  },
}));
vi.mock('../../services/runtimes/claude-code/sessions/session-pump-registry.js', () => ({
  shutdownSessionPumps: async () => {
    order.push('pumps');
  },
}));
import { setSpaceTurns, spaceTurns } from '@dorkos/shared/space-turn-port';
import { LINES_PER_HOUR, reportPackageHooks } from '../../services/harness/package-hook-reports.js';
import { shutdownRuntimes } from '../shutdown-runtimes.js';
it('continues host cleanup in existing order without exposing computer errors', async () => {
  await expect(
    shutdownRuntimes({
      close: async () => {
        order.push('credits');
      },
    } as never)
  ).resolves.toBeUndefined();
  expect(order).toEqual(['computer', 'opencode', 'codex', 'credits', 'pumps']);
  expect(warn).toHaveBeenCalledWith('[Computer] shutdown stop unconfirmed', {
    reason: 'shutdown',
    code: 'stop-threw',
  });
});

it('carries reset authority removal to the Codex pool', async () => {
  await shutdownRuntimes(null, 'authority');
  expect(stopCodex).toHaveBeenLastCalledWith('authority');
});

it('continues shutdown when the OpenCode owner cannot confirm retirement', async () => {
  order.length = 0;
  stopOpenCode.mockImplementationOnce(() => {
    throw new Error('Synthetic retirement failure');
  });
  const confirmed = vi.fn();
  await expect(shutdownRuntimes(null, 'shutdown', confirmed)).resolves.toBeUndefined();
  expect(confirmed).not.toHaveBeenCalled();
  expect(order).toEqual(['computer', 'opencode', 'codex', 'pumps']);
  expect(warn).toHaveBeenCalledWith('[OpenCode] sidecar shutdown could not be confirmed');
});

it('writes the line that counts a package’s other changes before it stops', async () => {
  const before = spaceTurns();
  const recordPackageHooks = vi.fn<typeof before.recordPackageHooks>(() => true);
  setSpaceTurns({ ...before, recordPackageHooks });
  for (let i = 0; i < LINES_PER_HOUR + 2; i += 1) {
    const hooks = [{ event: 'Stop', command: `v${i}` }];
    const request = { packageName: 'tide-kit', projectPath: '/work/cedar', hooks };
    reportPackageHooks({ withheld: [], allowedAtFull: [request] });
  }
  await shutdownRuntimes(null);
  setSpaceTurns(before);
  expect(recordPackageHooks).toHaveBeenCalledTimes(LINES_PER_HOUR + 1);
  expect(recordPackageHooks).toHaveBeenLastCalledWith(expect.objectContaining({ moreChanges: 2 }));
});
