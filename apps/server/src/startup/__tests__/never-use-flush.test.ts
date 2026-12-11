/**
 * A change to the never-use folders reaches everything that still points at
 * the folder (DOR-3418): the session root index, the watched folders, and the
 * warm Claude processes running on it. Real policy file, real root
 * resolution, real pump registry; only the SDK process is a fake.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import {
  accountSigninPolicy,
  initAccountSigninPolicy,
} from '../../services/health/account-signin-policy.js';
import { runtimeRegistry } from '../../services/core/runtime-registry.js';
import { sessionListBroadcaster } from '../../services/session/catalog/session-list-broadcaster.js';
import { wireNeverUseFlush } from '../never-use-flush.js';
import { TranscriptReader } from '../../services/runtimes/claude-code/sessions/transcript-reader.js';
import {
  SessionPumpRegistry,
  shutdownSessionPumps,
  type AcquirePumpOptions,
} from '../../services/runtimes/claude-code/sessions/session-pump-registry.js';
import {
  FakeQuery,
  initMessage,
} from '../../services/runtimes/claude-code/sessions/__tests__/fake-pump-query.js';

const SESSION = '0f9a6c1e-5b0d-4a4e-9a51-3c7d2e8b1f40';

let tmp: string;
/** The active account, never excluded here. */
let accountA: string;
/** `~/.claude` under the staged home: the folder these tests exclude. */
let accountB: string;
let vault: string;
let reader: TranscriptReader;
/** The projects folders each watcher start was given, in order. */
let watched: string[][];
let unwire: () => void;
let registry: SessionPumpRegistry;

/** An iterator that never yields and closes when the broadcaster stops. */
function idleEvents(): AsyncIterable<never> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<IteratorResult<never>>(() => undefined),
      return: async () => ({ done: true, value: undefined }),
    }),
  };
}

/** Acquire options for a pump on `root` whose fake process inits on demand. */
function onFolder(root: string): AcquirePumpOptions {
  return {
    maxWarmSessions: 12,
    warmIdleMs: 5 * 60 * 1000,
    slotWaitMs: 0,
    drainGraceMs: 20,
    accountRoot: () => root,
    launch: () => {
      const query = new FakeQuery();
      queueMicrotask(() => query.emit(initMessage()));
      return query;
    },
  };
}

function exclude(): void {
  accountSigninPolicy()!.addFolder({ accountId: 'acct-b', path: accountB, label: 'B' });
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'never-use-flush-'));
  accountA = path.join(tmp, 'claude-active');
  accountB = path.join(tmp, '.claude');
  vault = path.join(tmp, 'work');
  for (const dir of [path.join(accountA, 'projects'), vault])
    fs.mkdirSync(dir, { recursive: true });
  vi.stubEnv('HOME', tmp);
  vi.stubEnv('USERPROFILE', tmp);
  vi.stubEnv('CLAUDE_CONFIG_DIR', accountA);
  initAccountSigninPolicy(path.join(tmp, 'dork'));
  reader = new TranscriptReader();
  const slugDir = path.join(accountB, 'projects', reader.getProjectSlug(vault));
  fs.mkdirSync(slugDir, { recursive: true });
  fs.writeFileSync(path.join(slugDir, `${SESSION}.jsonl`), '{}\n');
  watched = [];
  const runtime = {
    type: 'claude-code',
    getTranscriptReader: () => reader,
    subscribeSessionList: () => {
      watched.push(reader.getProjectsRootSet());
      return idleEvents();
    },
  } as unknown as AgentRuntime;
  vi.spyOn(runtimeRegistry, 'listRuntimes').mockReturnValue([runtime]);
  sessionListBroadcaster.start([runtime], runtimeRegistry);
  registry = new SessionPumpRegistry((id) => id);
  unwire = wireNeverUseFlush();
});

afterEach(async () => {
  unwire();
  await shutdownSessionPumps();
  await sessionListBroadcaster.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('a never-use change', () => {
  it('drops the folder from the root index and the watched folders', async () => {
    expect(await reader.hasTranscript(vault, SESSION)).toEqual({ exists: true, root: accountB });

    exclude();

    await vi.waitFor(async () =>
      expect(await reader.hasTranscript(vault, SESSION)).toEqual({ exists: false })
    );
    await vi.waitFor(() => expect(watched).toHaveLength(2));
    expect(watched[0]).toContain(path.join(accountB, 'projects'));
    expect(watched[1]).toEqual([path.join(accountA, 'projects')]);
  });

  it('closes an idle process on the folder, and a running one once its turn ends', async () => {
    await registry.acquire('idle-b', onFolder(accountB)).warm();
    await registry.acquire('idle-a', onFolder(accountA)).warm();
    const busy = registry.acquire('busy-b', onFolder(accountB));
    await busy.warm();
    await busy.dispatch([{ content: 'hi', messageId: 'msg-busy' }]);

    exclude();

    await vi.waitFor(() => expect(registry.warmth('idle-b')).toBe('cold'));
    // The turn is not cut short, and another folder's process is left alone.
    expect(registry.warmth('busy-b')).toBe('running');
    expect(registry.warmth('idle-a')).toBe('warm');
    busy.endTurn();
    await vi.waitFor(() => expect(registry.warmth('busy-b')).toBe('cold'));
    expect(registry.warmth('idle-a')).toBe('warm');
  });

  it('closes a process that was starting for a message once that turn ends', async () => {
    let query: FakeQuery | undefined;
    const pump = registry.acquire('cold-b', {
      ...onFolder(accountB),
      // Reports ready only when the test says, so the exclusion lands mid-start.
      launch: () => {
        query = new FakeQuery();
        return query;
      },
    });
    const sending = pump.dispatch([{ content: 'hi', messageId: 'msg-cold' }]);
    await vi.waitFor(() => expect(query).toBeDefined());
    expect(registry.warmth('cold-b')).toBe('warming');
    exclude();
    await vi.waitFor(() => expect(watched).toHaveLength(2));
    // The flush ran while the process was still starting: that is the case under test.
    expect(registry.warmth('cold-b')).toBe('warming');

    query!.emit(initMessage());
    await sending;
    // The close asked for when it reached warm met the message's turn already
    // open; the turn is not cut short.
    await settle();
    expect(registry.warmth('cold-b')).toBe('running');

    pump.endTurn();
    await vi.waitFor(() => expect(registry.warmth('cold-b')).toBe('cold'));
  });

  it('taking the folder off the list adds it back and keeps its processes', async () => {
    const busy = registry.acquire('busy-b', onFolder(accountB));
    await busy.warm();
    await busy.dispatch([{ content: 'hi', messageId: 'msg-busy' }]);
    exclude();
    await vi.waitFor(() => expect(watched).toHaveLength(2));

    accountSigninPolicy()!.removeFolder('acct-b');

    await vi.waitFor(() => expect(watched).toHaveLength(3));
    expect(watched[2]).toContain(path.join(accountB, 'projects'));
    expect(await reader.hasTranscript(vault, SESSION)).toEqual({ exists: true, root: accountB });
    busy.endTurn();
    // Bounds a negative: a close after the turn would run within these turns.
    await settle();
    await settle();
    expect(registry.warmth('busy-b')).toBe('warm');
  });

  it('flushes nothing when the list excludes the same folders as before', async () => {
    exclude();
    await vi.waitFor(() => expect(watched).toHaveLength(2));

    exclude();
    accountSigninPolicy()!.removeFolder('acct-unknown');

    // Bounds a negative: two event-loop turns, enough for a started flush to show.
    await settle();
    await settle();
    expect(watched).toHaveLength(2);
  });

  it('flushes nothing when the policy write fails', async () => {
    await registry.acquire('idle-b', onFolder(accountB)).warm();
    expect(await reader.hasTranscript(vault, SESSION)).toEqual({ exists: true, root: accountB });
    // The save writes `<file>.pending` first; a folder there makes it fail.
    fs.mkdirSync(path.join(tmp, 'dork', 'account-signin-policy.json.pending'), {
      recursive: true,
    });

    expect(exclude).toThrow();

    // Bounds a negative: two event-loop turns, enough for a started flush to show.
    await settle();
    await settle();
    expect(registry.warmth('idle-b')).toBe('warm');
    expect(watched).toHaveLength(1);
    expect(accountSigninPolicy()!.neverUses(accountB)).toBe(false);
  });
});
