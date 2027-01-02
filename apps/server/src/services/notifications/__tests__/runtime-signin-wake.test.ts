/**
 * A sign-in that works again clears its "signed out" row and then wakes the
 * runs waiting for an account (DOR-3115), and a wake that throws never keeps
 * the row standing. Driven through a real watched turn and the real
 * notification store.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { StreamEvent } from '@dorkos/shared/types';
import { RuntimeRegistry } from '../../core/runtime-registry.js';
import { registerWithTestRunIds } from '../../../__tests__/setup/turn-rules-wiring.js';
import { NotificationStore } from '../notification-store.js';
import { NotificationService, setNotificationService } from '../notification-service.js';
import {
  endSigninWarnings,
  noteSigninRepaired,
  resetSigninEpisodes,
  setRuntimeSigninSink,
  setSigninRecheck,
} from '../../telemetry/index.js';
import { watchRuntimeSigninFailures } from '../emitters/runtime-signin.js';
import { runtimeSigninTitle } from '../runtime-signin-copy.js';

const ACCOUNT = '/home/dev/.claude-work';
let store: NotificationStore;

async function* authErrorTurn(): AsyncGenerator<StreamEvent> {
  yield {
    type: 'error',
    data: { message: 'Sign in again.', code: 'authentication_failed', category: 'auth_error' },
  } as StreamEvent;
}

/** Let promises and a zero-length re-check window run out. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Two failed turns on the account, so the "signed out" row is written at once. */
async function signOut(): Promise<void> {
  const registry = new RuntimeRegistry();
  const runtime = new FakeAgentRuntime('claude-code');
  runtime.withScenarios([authErrorTurn, authErrorTurn]);
  runtime.getSessionAccount = () => ACCOUNT;
  registerWithTestRunIds(registry, runtime);
  for (const session of ['sess-1', 'sess-2']) {
    for await (const _ of registry.get('claude-code').sendMessage(session, 'hi', {}));
  }
  await settle();
}

/** The recovery rows: what takes the "signed out" banner down. */
function clearedRows() {
  return store
    .list({ limit: 50, unread: false })
    .notifications.filter((row) => row.kind === 'signin.required' && row.outcome === 'cleared');
}

beforeEach(() => {
  const db = createDb(':memory:');
  runMigrations(db);
  store = new NotificationStore(db);
  setNotificationService(new NotificationService(store));
  resetSigninEpisodes();
  setSigninRecheck(null, 0);
});

afterEach(() => {
  setNotificationService(null);
  setRuntimeSigninSink(null);
  setSigninRecheck(null);
  resetSigninEpisodes();
  vi.restoreAllMocks();
});

describe('a sign-in warning a saved API key ended', () => {
  it('says what Claude chats use now, never that the sign-in works', async () => {
    watchRuntimeSigninFailures();
    await signOut();
    endSigninWarnings('claude-code', 'key', () => false);
    await settle();
    expect(clearedRows()).toEqual([
      expect.objectContaining({
        title: 'Claude chats now use your API key, billed per use.',
        clearedBy: 'key',
      }),
    ]);
  });

  it('leaves out chats on credits while credits are on, and keeps those words later', async () => {
    let creditsOn = true;
    watchRuntimeSigninFailures({ creditsTurnedOnFor: () => creditsOn });
    await signOut();
    endSigninWarnings('claude-code', 'key', () => false);
    await settle();
    creditsOn = false;
    expect(clearedRows()[0]?.title).toBe(
      'Claude chats now use your API key, billed per use, except chats on credits.'
    );
  });

  it('says OpenCode works again, because its key is its sign-in', () => {
    const at = '2027-01-01T00:00:00.000Z';
    const ended = { since: at, clearedAt: at, clearedBy: 'key' as const, exceptCredits: true };
    expect(runtimeSigninTitle({ runtime: 'opencode', ...ended })).toBe(
      'Your OpenCode sign-in is working again'
    );
  });

  it('is not marked so when the account signed in again', async () => {
    watchRuntimeSigninFailures();
    await signOut();
    noteSigninRepaired('claude-code', ACCOUNT, 'login');
    await settle();
    expect(clearedRows()[0]).not.toHaveProperty('clearedBy');
  });
});

describe('a sign-in that works again', () => {
  it('clears its row, then wakes the runs waiting for an account', async () => {
    const onSignedInAgain = vi.fn();
    watchRuntimeSigninFailures({ onSignedInAgain });
    await signOut();
    expect(clearedRows()).toEqual([]);
    expect(onSignedInAgain).not.toHaveBeenCalled();

    noteSigninRepaired('claude-code', ACCOUNT, 'login');
    await settle();
    expect(onSignedInAgain).toHaveBeenCalledTimes(1);
    expect(clearedRows()).toHaveLength(1);
  });

  it('still clears its row when the wake throws', async () => {
    watchRuntimeSigninFailures({
      onSignedInAgain: () => {
        throw new Error('database is locked');
      },
    });
    await signOut();
    noteSigninRepaired('claude-code', ACCOUNT, 'login');
    await settle();
    expect(clearedRows()).toHaveLength(1);
  });
});
