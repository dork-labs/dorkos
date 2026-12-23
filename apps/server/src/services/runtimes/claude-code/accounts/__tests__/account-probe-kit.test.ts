/**
 * `accounts_probe` as a computer-side kit read (spec
 * `computer-side-starts-alone` §5.9, C15): the home resolves the account, the
 * read goes through the kit runner and writes nothing, and the home writes
 * the readings from the outcome to its usage store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SDKControlGetUsageResponse } from '@anthropic-ai/claude-agent-sdk';
import { noopLogger } from '@dorkos/shared/logger';
import { KIT_READ_IDS } from '@dorkos/shared/computer-kit';
import { z } from 'zod';
import type { AgentToolDeps } from '../../../../core/agent-tool-kit/agent-tool-kit.js';
import { composeRegistry } from '../../../../core/capabilities/registry.js';
import {
  createInProcessKitRunner,
  defineKitTool,
} from '../../../../core/capability-kit/capability-kit.js';
import { runtimesAccountToolsDomain } from '../../../../core/operator/agent-tools/account-agent-capabilities.js';
import { AccountUsageStore } from '../../../../core/usage/account-usage-store.js';
import { readConfigFile } from '../../../../core/usage/account-usage-reconcile.js';
import { defaultAccountFolder } from '../../../../core/usage/runtime-accounts.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { mapSdkUsageWindows } from '../../sdk/subscription-usage.js';
import { logger } from '../../../../../lib/logger.js';
import { probeAccount, readAccountProbe, resetAccountProbeState } from '../account-probe.js';

let root: string;
let workPath: string;
let store: AccountUsageStore;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'probe-kit-')));
  const dorkHome = path.join(root, 'dork');
  const home = path.join(root, 'home');
  workPath = path.join(home, '.claude-work');
  await fs.mkdir(dorkHome, { recursive: true });
  await fs.mkdir(path.join(workPath, 'projects'), { recursive: true });
  await fs.writeFile(
    path.join(dorkHome, 'config.json'),
    JSON.stringify({
      runtimes: {
        claudeCode: { defaultAccount: null, accounts: [{ id: 'work', path: workPath }] },
      },
    })
  );
  store = new AccountUsageStore({
    dorkHome,
    readConfig: () => readConfigFile(path.join(dorkHome, 'config.json')),
    resolveDefaultRoot: (runtime, config) => defaultAccountFolder(runtime, config, home),
    lockOptions: { giveUpMs: 200 },
    timings: { scanIntervalMs: 3_600_000 },
  });
  await store.load();
  resetAccountProbeState();
});

afterEach(async () => {
  store.stop();
  await store.flush();
  await fs.rm(root, { recursive: true, force: true });
});

/** The computer's read, as Claude Code would answer it, writing nothing. */
const computerRead = vi.fn(async (_root: string) => ({
  probe: 'ok' as const,
  observations: mapSdkUsageWindows(
    {
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 42, resets_at: new Date(Date.now() + 3_600_000).toISOString() },
      },
    } as unknown as SDKControlGetUsageResponse,
    new Date()
  ),
  subscriptionType: 'max',
  startedAt: Date.now(),
}));

describe('accounts_probe through the kit runner', () => {
  it('reads through the runner, and the home writes the reading', async () => {
    const readKitTool = defineKitTool({
      id: KIT_READ_IDS.accountProbe,
      title: 'Read',
      description: 'Read.',
      tier: 'act',
      area: null,
      areaNote: 'test',
      input: z.object({ root: z.string() }),
      output: z.unknown(),
      surfaces: {},
      run: (_deps, input) => computerRead(input.root),
    });
    const runner = createInProcessKitRunner([readKitTool], { logger: noopLogger });
    const call = vi.spyOn(runner, 'call');
    const record = vi.spyOn(store, 'record');
    const operatorDeps = {
      coreReach: {
        ...createCoreToolReach(),
        probeAccount: (id: string, deps?: object) => probeAccount(id, { ...deps, store }),
      },
    } as unknown as AgentToolDeps;
    const registry = composeRegistry([runtimesAccountToolsDomain], {
      logger: noopLogger,
      operatorDeps,
      kit: { runner },
    });

    const answer = (await registry.invoke(
      'runtimes.probe_account_usage',
      { account: 'work' },
      { mcpServer: 'in-session', sessionId: 'chat-pim' }
    )) as { probe: string; account: { windows: { key: string; usedPct: number }[] } };

    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[1]).toEqual({ root: workPath, accountId: 'work' });
    expect(computerRead).toHaveBeenCalledWith(workPath);
    expect(record).toHaveBeenCalledTimes(1);
    expect(answer.probe).toBe('ok');
    expect(answer.account.windows.find((w) => w.key === 'five_hour')?.usedPct).toBe(42);
    expect(store.list('claude-code').find((u) => u.accountId === 'work')?.subscriptionType).toBe(
      'max'
    );
  });
  it('logs a failed read by the account id, never by its folder', async () => {
    const debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const reading = await readAccountProbe(
      workPath,
      {
        isAccountRoot: () => true,
        binaryPath: undefined,
        dorkHome: path.join(root, 'dork'),
        queryFactory: () => {
          throw new Error('The CLI did not start.');
        },
      },
      'work'
    );
    expect(reading).toMatchObject({ probe: 'failed' });
    const logged = debug.mock.calls.find(([text]) => String(text).includes('[account-probe]'));
    expect(logged?.[1]).toMatchObject({ accountId: 'work' });
    expect(JSON.stringify(logged)).not.toContain(workPath);
    debug.mockRestore();
  });
});
