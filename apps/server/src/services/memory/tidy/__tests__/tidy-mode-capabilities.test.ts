/**
 * `memory.tidy_mode` and the network hold on the tidy's writes (Security S4),
 * through the registry: a person sets the mode, kept in the server's own data
 * folder; an agent cannot; and the owner's sign-in on a held network device
 * gets OWNER_ONLY on every write door. Real files; a fake model.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { noopLogger } from '@dorkos/shared/logger';
import {
  composeRegistry,
  personCaller,
  type CapabilityRegistry,
  type CapabilityRequestFacts,
} from '../../../core/capabilities/index.js';
import { memoryDomain } from '../../memory-capabilities.js';
import { resetMemoryProvider } from '../../index.js';
import { readTidyMode } from '../tidy-requests.js';
import { createMemoryTidyService, type TidyServiceAgent } from '../tidy-service.js';
import type { TidyModel } from '../tidy-run.js';

const MEMORY =
  '## Notes\n\n- builds take ten minutes on the main runner (noted in #ops, 2026-12-01)\n' +
  '- builds are about ten minutes (noted in #eng, 2026-12-02)\n';
const MERGE = JSON.stringify({
  ops: [
    { op: 'merge', ids: ['m1', 'm2'], text: 'builds take about ten minutes on the main runner' },
  ],
});

let root: string;
let registry: CapabilityRegistry;
let agent: TidyServiceAgent;
let modelCalls: number;
const memoryFile = () => path.join(agent.path, '.dork', 'MEMORY.md');

/** A person at the app with login off; `held` marks the owner on a held network device. */
const asPerson = (held = false) => ({
  person: personCaller({
    agentIdentityPresented: false,
    approvalTokenPresented: false,
    authorizationPresented: false,
    loginEnabled: () => false,
  })!,
  ...(held ? { request: { heldNetworkOwner: true } as CapabilityRequestFacts } : {}),
});

const call = (id: string, input: Record<string, unknown>, held = false) =>
  registry.invoke(id, { agentId: agent.id, ...input }, asPerson(held)) as Promise<
    Record<string, unknown>
  >;

/** The agent as the composition root reads it: the mode a person chose, from the server's folder. */
const current = (): TidyServiceAgent => {
  const mode = readTidyMode(agent.path);
  return mode ? { ...agent, mode } : agent;
};

beforeEach(async () => {
  resetMemoryProvider();
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-tidy-mode-'));
  agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren'), runtime: 'claude-code' };
  await mkdir(path.join(agent.path, '.dork'), { recursive: true });
  await writeFile(memoryFile(), MEMORY, 'utf8');
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  modelCalls = 0;
  const model: TidyModel = async () => {
    modelCalls += 1;
    return { text: MERGE };
  };
  const service = createMemoryTidyService({
    agents: () => [current()],
    agentByPath: (p) => (p === agent.path ? current() : undefined),
    isBusy: () => false,
    accountBusy: () => false,
    model,
    defaultMode: 'on',
  });
  registry = composeRegistry([memoryDomain], {
    logger: noopLogger,
    memoryDeps: { roomLabelForSession: () => null },
    memoryTidyDeps: { service, agentById: (id) => (id === agent.id ? current() : undefined) },
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('memory.tidy_mode', () => {
  it('sets the mode, kept outside the agent’s own folder, and the status reads it', async () => {
    expect(await call('memory.tidy_mode', { mode: 'dry-run' })).toEqual({
      mode: 'dry-run',
      inherited: false,
    });
    expect(readTidyMode(agent.path)).toBe('dry-run');
    expect(await call('memory.tidy_status', {})).toMatchObject({
      mode: 'dry-run',
      inherited: false,
    });
    // Nothing new in the agent's folder: an agent cannot edit its own setting.
    expect(await readdir(path.join(agent.path, '.dork'))).toEqual(['MEMORY.md']);
  });

  it('`default` clears it, so the mode is inherited again', async () => {
    await call('memory.tidy_mode', { mode: 'off' });
    expect(await call('memory.tidy_mode', { mode: 'default' })).toEqual({
      mode: 'on',
      inherited: true,
    });
    expect(readTidyMode(agent.path)).toBeUndefined();
  });

  it('`off` stops a tidy being queued', async () => {
    await call('memory.tidy_mode', { mode: 'off' });
    expect(await call('memory.tidy_now', {})).toEqual({ queued: false });
    expect(modelCalls).toBe(0);
  });

  it('a dry run is still queued by Tidy now, and runs', async () => {
    await call('memory.tidy_mode', { mode: 'dry-run' });
    expect(await call('memory.tidy_now', {})).toEqual({ queued: true });
    await vi.waitFor(() => expect(modelCalls).toBe(1));
  });

  it('refuses a mode it does not know, and saves nothing', async () => {
    await expect(call('memory.tidy_mode', { mode: 'always' })).rejects.toThrow();
    expect(readTidyMode(agent.path)).toBeUndefined();
  });

  it('refuses an agent caller, PERSON_ONLY, and saves nothing', async () => {
    const identity = {
      agentPath: agent.path,
      displayName: 'Wren',
      createdAt: '2026-12-01T12:00:00.000Z',
    };
    await expect(
      registry.invoke('memory.tidy_mode', { agentId: agent.id, mode: 'off' }, { identity })
    ).rejects.toMatchObject({ payload: { code: 'PERSON_ONLY' } });
    expect(readTidyMode(agent.path)).toBeUndefined();
  });

  it('is not an agent tool', () => {
    const door = memoryDomain.capabilities.find((c) => c.id === 'memory.tidy_mode');
    expect(door).toBeDefined();
    expect(door!.surfaces.mcp).toBeUndefined();
    expect(door!.surfaces.http).toMatchObject({ method: 'post', audience: 'person' });
  });
});

describe('the owner on a held network device', () => {
  it.each([
    ['memory.tidy_mode', { mode: 'off' }],
    ['memory.tidy_now', {}],
    ['memory.tidy_undo', { runId: 'any-run' }],
  ])('%s is refused OWNER_ONLY and changes nothing', async (id, input) => {
    await expect(call(id, input, true)).rejects.toMatchObject({ payload: { code: 'OWNER_ONLY' } });
    expect(readTidyMode(agent.path)).toBeUndefined();
    expect(modelCalls).toBe(0);
    expect(await readFile(memoryFile(), 'utf8')).toBe(MEMORY);
  });

  it('can still read the status', async () => {
    expect(await call('memory.tidy_status', {}, true)).toMatchObject({
      mode: 'on',
      inherited: true,
    });
  });

  it('control: the same writes go through without the hold', async () => {
    expect(await call('memory.tidy_mode', { mode: 'dry-run' })).toMatchObject({ mode: 'dry-run' });
    expect(await call('memory.tidy_now', {})).toEqual({ queued: true });
    // A dry run: it plans, keeps the proposal and writes nothing.
    await vi.waitFor(async () =>
      expect((await call('memory.tidy_status', {})).runs).toMatchObject([{ outcome: 'proposed' }])
    );
    expect(await readFile(memoryFile(), 'utf8')).toBe(MEMORY);
  });
});
