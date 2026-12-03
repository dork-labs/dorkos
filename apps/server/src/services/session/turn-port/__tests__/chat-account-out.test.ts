/**
 * The limit a person's out chat gets at admission (DOR-5190): the same record a
 * runtime writes when a turn runs into its limit, heard on the chat's live
 * stream so the composer offers the continue choices. Real limit store on a
 * test database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { SessionLimit } from '@dorkos/shared/schemas';
import { eventFanOut } from '../../../core/event-fan-out.js';
import { SessionLimitStore, setSessionLimitStore } from '../../fleet/session-limit-store.js';
import { getOrCreateProjector, disposeProjector } from '../../session-state-projector.js';
import { recordChatAccountOut, type OutAccount } from '../chat-account-out.js';

const CHAT = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const RESET = '2026-12-01T09:00:00.000Z';
const NOW = new Date('2026-11-30T12:00:00.000Z');
let limits: SessionLimitStore;

/** Personal's folder, and the window that ran out. */
const accountOf = (id: string): OutAccount | undefined =>
  id === 'meadow'
    ? { path: '/demo/claude/personal', limit: { window: 'five_hour', resetsAt: RESET } }
    : undefined;

beforeEach(() => {
  limits = new SessionLimitStore(createTestDb());
  setSessionLimitStore(limits);
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
});

afterEach(() => {
  setSessionLimitStore(undefined);
  vi.restoreAllMocks();
});

describe('a person’s out chat at admission', () => {
  it('gets the record a runtime limit writes, and its stream hears it', () => {
    const projector = getOrCreateProjector(CHAT);
    try {
      recordChatAccountOut(
        { sessionId: CHAT, accountId: 'meadow', resetsAt: RESET },
        accountOf,
        NOW
      );

      const expected: SessionLimit = {
        accountId: 'meadow',
        window: 'five_hour',
        resetsAt: RESET,
        since: NOW.toISOString(),
        plan: { mode: 'ask' },
        scope: 'account',
        state: 'limited',
      };
      expect(limits.get(CHAT)).toMatchObject({
        limit: expected,
        scope: 'account',
        accountPath: '/demo/claude/personal',
      });
      expect(projector.getStatus().limit).toMatchObject(expected);
    } finally {
      disposeProjector(CHAT);
    }
  });

  it('leaves a limit the chat already holds as it is', () => {
    const held: SessionLimit = {
      accountId: 'meadow',
      window: 'seven_day',
      resetsAt: null,
      since: '2026-11-30T10:00:00.000Z',
      plan: { mode: 'ask' },
      scope: 'account',
      state: 'limited',
    };
    limits.upsert({ sessionId: CHAT, limit: held, scope: 'account', accountPath: null });
    recordChatAccountOut({ sessionId: CHAT, accountId: 'meadow', resetsAt: RESET }, accountOf, NOW);
    expect(limits.get(CHAT)).toMatchObject({ limit: held });
  });

  it('never throws when the limit cannot be written: the run already ended, saying why', () => {
    vi.spyOn(limits, 'upsert').mockImplementation(() => {
      throw new Error('database is locked');
    });
    expect(() =>
      recordChatAccountOut(
        { sessionId: CHAT, accountId: 'meadow', resetsAt: RESET },
        accountOf,
        NOW
      )
    ).not.toThrow();
  });
});
