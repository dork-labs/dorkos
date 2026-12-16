/**
 * When memory tidies run (DOR-4308): the gates in front of `runMemoryTidy`,
 * with every read of the rest of the server injected and a fake model.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MemoryTidyMode } from '@dorkos/shared/memory-tidy';
import { listTidyRuns } from '../tidy-run.js';
import {
  createMemoryTidyService,
  type MemoryTidyServiceDeps,
  type TidyServiceAgent,
} from '../tidy-service.js';

const MEMORY =
  '## Notes\n\n- builds take ten minutes (noted in #ops, 2026-12-01)\n' +
  '- the operator ships on Fridays (noted in a direct chat, 2026-12-02)\n';

let root: string;
let agent: TidyServiceAgent;
let clock: Date;
let busy: boolean;
let accountBusy: boolean;
let calls: number;

/** A model that keeps every note it is shown. */
const keepAll: MemoryTidyServiceDeps['model'] = async ({ prompt }) => {
  calls += 1;
  const ids = [...prompt.matchAll(/^([mi]\d+)(?: \[\w+\])*: /gm)].map((m) => m[1]);
  return { text: JSON.stringify({ ops: ids.map((id) => ({ op: 'keep', id })) }) };
};

function service(
  overrides: Partial<TidyServiceAgent> = {},
  defaultMode: MemoryTidyMode = 'on',
  deps: Partial<MemoryTidyServiceDeps> = {}
) {
  Object.assign(agent, overrides);
  return createMemoryTidyService({
    agents: () => [agent],
    agentByPath: (p) => (p === agent.path ? agent : undefined),
    isBusy: () => busy,
    accountBusy: () => accountBusy,
    model: keepAll,
    defaultMode,
    now: () => clock,
    ...deps,
  });
}

const addNote = (text: string) =>
  appendFile(
    path.join(agent.path, '.dork', 'MEMORY.md'),
    `- ${text} (noted in #ops, 2026-12-03)\n`
  );
const hours = (n: number) => new Date(clock.getTime() + n * 3_600_000);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'dorkos-tidy-service-'));
  agent = { id: 'agent-wren', path: path.join(root, 'agents', 'wren'), runtime: 'claude-code' };
  await mkdir(path.join(agent.path, '.dork'), { recursive: true });
  await writeFile(path.join(agent.path, '.dork', 'MEMORY.md'), MEMORY, 'utf8');
  vi.stubEnv('DORK_HOME', path.join(root, 'dork-home'));
  clock = new Date('2026-12-15T12:00:00');
  busy = false;
  accountBusy = false;
  calls = 0;
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('who may be tidied', () => {
  it('refuses an agent whose mode is off, set or inherited', async () => {
    expect(service({ mode: 'off' }).request(agent.path, 'manual')).toBe(false);
    expect(service({ mode: undefined }, 'off').request(agent.path, 'manual')).toBe(false);
    expect(calls).toBe(0);
  });

  it('refuses an agent that does not run on Claude Code', () => {
    expect(service({ runtime: 'codex' }).request(agent.path, 'manual')).toBe(false);
  });

  it('reports an inherited mode as inherited', () => {
    const svc = service({ mode: undefined }, 'dry-run');
    expect(svc.modeOf(agent)).toEqual({ mode: 'dry-run', inherited: true });
    expect(svc.modeOf({ ...agent, mode: 'on' })).toEqual({ mode: 'on', inherited: false });
  });
});

describe('the gates', () => {
  it('keeps a busy agent queued, and runs it once it is idle', async () => {
    busy = true;
    const svc = service();
    expect(svc.request(agent.path, 'high-water')).toBe(true);
    await svc.drain();
    expect(svc.isPending(agent.path)).toBe(true);
    expect(calls).toBe(0);

    busy = false;
    await svc.drain();
    expect(svc.isPending(agent.path)).toBe(false);
    expect(calls).toBe(1);
  });

  it('skips a high-water tidy within two hours of the last, but not a manual one', async () => {
    const svc = service();
    svc.request(agent.path, 'manual');
    await svc.drain();
    await addNote('a fresh note');
    clock = hours(1);

    // Says false, so a save never tells the agent a tidy is queued that will not run.
    expect(svc.request(agent.path, 'high-water')).toBe(false);
    expect(svc.isPending(agent.path)).toBe(false);
    await svc.drain();
    expect(calls).toBe(1);

    svc.request(agent.path, 'manual');
    await svc.drain();
    expect(calls).toBe(2);
  });

  it('runs a high-water tidy once the two hours have passed', async () => {
    const svc = service();
    svc.request(agent.path, 'manual');
    await svc.drain();
    await addNote('a fresh note');
    clock = hours(2.1);

    svc.request(agent.path, 'high-water');
    await svc.drain();
    expect(calls).toBe(2);
  });

  it('skips a second nightly on memory unchanged since the last tidy', async () => {
    const svc = service();
    svc.request(agent.path, 'nightly');
    await svc.drain();
    clock = hours(24);

    svc.request(agent.path, 'nightly');
    await svc.drain();
    expect(calls).toBe(1);

    await addNote('a fresh note');
    svc.request(agent.path, 'nightly');
    await svc.drain();
    expect(calls).toBe(2);
  });

  it('skips an automatic tidy on a busy account, and drops it from the queue', async () => {
    accountBusy = true;
    const svc = service();
    expect(svc.request(agent.path, 'nightly')).toBe(false);
    await svc.drain();
    expect(calls).toBe(0);
    expect(svc.isPending(agent.path)).toBe(false);

    svc.request(agent.path, 'manual');
    await svc.drain();
    expect(calls).toBe(1);
  });

  it('says pending until the tidy has written, not just until it starts', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    const svc = service({}, 'on', {
      model: async (req) => {
        asked = true;
        await held;
        return keepAll(req);
      },
    });
    svc.request(agent.path, 'manual');
    // Off the queue and inside the model call: still pending.
    await vi.waitFor(() => expect(asked).toBe(true));
    expect(svc.isPending(agent.path)).toBe(true);

    release();
    await svc.drain();
    expect(svc.isPending(agent.path)).toBe(false);
  });

  it('a drain never rejects, even when a read of the server throws', async () => {
    const svc = service({}, 'on', {
      isBusy: () => {
        throw new Error('the turn port is gone');
      },
    });
    svc.request(agent.path, 'manual');
    await expect(svc.drain()).resolves.toBeUndefined();
    expect(svc.isPending(agent.path)).toBe(false);
  });

  it('only proposes in dry-run mode, and tells a save no tidy will fold its note in', async () => {
    const svc = service({ mode: 'dry-run' });
    // A note waiting in the inbox, so even a keep-everything plan changes something.
    await mkdir(path.join(agent.path, '.dork', 'memory'), { recursive: true });
    await writeFile(
      path.join(agent.path, '.dork', 'memory', 'inbox.md'),
      '---\nname: inbox\ndescription: "Waiting"\n---\n- a waiting note (noted in #ops, 2026-12-03)\n'
    );
    expect(svc.request(agent.path, 'manual')).toBe(false);
    expect(svc.isPending(agent.path)).toBe(true);
    await svc.drain();
    const [run] = await listTidyRuns(agent.path);
    expect(run).toMatchObject({ outcome: 'proposed', trigger: 'manual' });
  });
});

describe('the nightly slot', () => {
  it('falls between 02:00 and 04:59 for every agent', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    for (const id of ['agent-a', 'agent-b', 'agent-c', 'agent-wren', 'x'.repeat(40)]) {
      const before = calls;
      clock = new Date('2026-12-15T01:59:00');
      const svc = service({ id });
      svc.start();
      vi.advanceTimersByTime(15 * 60_000);
      await svc.drain();
      expect(calls).toBe(before);

      clock = new Date('2026-12-15T05:00:00');
      vi.advanceTimersByTime(15 * 60_000);
      await svc.drain();
      expect(calls).toBe(before + 1);
      svc.stop();
    }
  });

  it('queues one nightly tidy per day once the tick reaches the slot', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    clock = new Date('2026-12-15T07:30:00');
    const svc = service();
    svc.start();
    vi.advanceTimersByTime(15 * 60_000);
    await svc.drain();
    expect(calls).toBe(1);

    await addNote('a fresh note');
    vi.advanceTimersByTime(15 * 60_000);
    await svc.drain();
    expect(calls).toBe(1);
    svc.stop();
  });
});
