/**
 * What `start()` refuses for an agent on another computer before anything is
 * saved (spec `space-computer-contract` §5.2 O19, §16 Linear; W15): a start
 * over the byte budget one `turn.start` carries, naming the cap, and a start
 * that continues the agent's browser. On a real run record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord, type RunRecord } from '../../index.js';
import type { RemoteStartDeps } from '../../effects/handlers/start-remote.js';
import { TurnStartRefusedError } from '../../turn-port.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

let db: ReturnType<typeof createTestDb>;
beforeEach(() => {
  db = createTestDb();
});
afterEach(() => db.$client.close());

/** A record whose agent is placed on another computer, or on none. */
function recordPlaced(placed: boolean): RunRecord {
  const remote = {
    placementOf: () => (placed ? { computerId: 'c1', hostId: HOST, moving: false } : null),
    bindingOf: () => undefined,
    boundHere: () => false,
    computerOfHost: () => 'c1',
    agentOfChat: () => undefined,
  } as unknown as RemoteStartDeps;
  return createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true, remote });
}

/** A start with these words, or this key. */
const startWith = (content: string, startKey?: string) => ({
  sessionId: CHAT,
  agentId: AGENT,
  content,
  origin: { kind: 'resume' as const },
  tier: 'owner' as const,
  ...(startKey ? { startKey } : {}),
});

/** The refusal `start()` threw, or `undefined` when it saved. */
function refusalOf(record: RunRecord, input: ReturnType<typeof startWith>) {
  try {
    record.port.start(input);
    return undefined;
  } catch (err) {
    if (err instanceof TurnStartRefusedError) return err;
    throw err;
  }
}

// 190,000 characters of three bytes each: within the 200,000-character cap, over 560,000 bytes.
const HEAVY = '界'.repeat(190_000);

describe('start() for an agent on another computer (W15)', () => {
  it('refuses a start over its byte budget before anything is saved, naming the cap (O19)', () => {
    const record = recordPlaced(true);
    const refused = refusalOf(record, startWith(HEAVY));
    expect(refused?.reason).toBe('too_large');
    expect(refused?.message).toContain('560000');
    expect(record.store.listForChat(CHAT)).toEqual([]);
  });

  it('saves the same start for an agent that runs here, as before', () => {
    const record = recordPlaced(false);
    expect(refusalOf(record, startWith(HEAVY))).toBeUndefined();
    expect(record.store.listForChat(CHAT)).toHaveLength(1);
  });

  it('refuses a start that continues the agent’s browser, with a plain message', () => {
    const record = recordPlaced(true);
    const refused = refusalOf(record, startWith('Here is the browser back.', 'wake:hand-back:h1'));
    expect(refused).toMatchObject({
      reason: 'browser_remote',
      message: 'This agent works on another computer, so it cannot use its browser yet.',
    });
    expect(record.store.listForChat(CHAT)).toEqual([]);
  });
});
