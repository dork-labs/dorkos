/** What each turn on an agent computer was sent, kept in its own database (step W20 S4a). */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { turnContextBodies, type Db } from '@dorkos/db';
import { pinnableKey } from '../../../services/core/session-relay/channel.js';
import {
  RELAY_HUB_COMPUTER_LINK,
  writeRelayPin,
  type RelayPin,
} from '../../../services/core/session-relay/pin-store.js';
import {
  getTurnContextStore,
  recordTurnContext,
  TURN_CONTEXT_RETENTION_MS,
} from '../../../services/session/turn-context/index.js';
import { moveDurableSessionIdentity } from '../../../services/session/turn-identity/durable-rekey.js';
import { keepTurnContextHere } from '../computer-turn-context.js';

let dorkHome: string;
let db: Db;
let close: () => void;
/** The one home this data folder may belong to. */
const HOME_KEY = pinnableKey(generateKeyPairSync('ed25519').privateKey);

/** Link the data folder to a home, with this secret for it. */
async function link(relaySecret: string): Promise<void> {
  const pin: RelayPin = {
    ...RELAY_HUB_COMPUTER_LINK,
    role: 'agent-computer',
    computerId: 'tide-box',
    hubOrigin: 'https://home.example.test',
    hubKey: HOME_KEY,
    relaySecret,
    pinnedAt: '2026-12-24T09:00:00.000Z',
    computerName: 'Tide box',
    level: 'chat',
    paused: false,
  };
  await writeRelayPin(pin, dorkHome);
}

const send = (text: string) =>
  recordTurnContext({
    sessionId: 'chat-tide',
    runtime: 'claude-code',
    place: 'chat',
    permissionMode: 'default',
    systemSentThisTurn: true,
    parts: [{ slot: 'prompt', text }],
  });

/** The text kept for a chat's turns, oldest first. */
const kept = (chat = 'chat-tide') =>
  getTurnContextStore()!
    .listTurnContextsForSession(chat)
    .map((turn) => turn.parts[0]!.body);

beforeEach(() => {
  dorkHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-context-')));
  db = createTestDb();
  close = keepTurnContextHere(db, dorkHome);
});

afterEach(() => {
  close();
  vi.useRealTimers();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

describe('what a turn on an agent computer was sent', () => {
  it('never keeps the secret this computer holds for its home, nor the one that replaces it', async () => {
    const [first, second] = [0, 1].map(() => randomBytes(32).toString('base64url')) as [
      string,
      string,
    ];
    await link(first);
    send(`one ${first}`);
    await link(second);
    send(`two ${second}`);
    expect(kept()).toEqual(['one [redacted]', 'two [redacted]']);
  });

  it('follows a first turn to the id its runtime gave the chat', () => {
    send('hello');
    moveDurableSessionIdentity('chat-tide', 'chat-canonical');
    expect([kept(), kept('chat-canonical')]).toEqual([[], ['hello']]);
  });

  it('loses its text within an hour of its 30 days, on a computer never restarted', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    close();
    close = keepTurnContextHere(db, dorkHome);
    send('old words');
    // The table itself: a read hides old text whether or not it was deleted.
    const onDisk = () => db.select().from(turnContextBodies).all();
    expect(onDisk()).toHaveLength(1);
    vi.setSystemTime(Date.now() + TURN_CONTEXT_RETENTION_MS + 1);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await vi.waitFor(() => expect(onDisk()).toEqual([]));
  });

  it('is kept nowhere once the computer closes', () => {
    close();
    expect(getTurnContextStore()).toBeNull();
  });
});
