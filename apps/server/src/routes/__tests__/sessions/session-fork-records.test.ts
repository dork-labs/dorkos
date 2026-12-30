/**
 * @vitest-environment node
 *
 * A copy of a chat keeps the old chat's records after its own clean turns. Real rows, the real
 * registry and turn seam, and the work behind the fork door; only the runtime's store stands in.
 */
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionMetadata, type Db } from '@dorkos/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { initBoundary } from '../../../lib/boundary.js';
import { logger } from '../../../lib/logger.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import { sendingChatHolds } from '../../../services/core/turn-power/chat-outside-words.js';
import {
  noteBridgedSender,
  noteTurnHold,
  setContinuationHoldDb,
} from '../../../services/core/turn-power/continuation-hold.js';
import { noteOwnersCleanSend } from '../../../services/core/turn-power/held-chat-mark.js';
import {
  noteReadMark,
  resetLiveOutsiderTurns,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import { recordTurnLevels } from '../../../services/core/turn-power/turn-levels.js';
import { sessionProcessControl } from '../../session-process-control.js';

let db: Db;

/** One turn, through the seam every runtime is wrapped in: the options the runtime was handed. */
async function turn(sessionId: string, messageId: string = randomUUID()) {
  const fake = new FakeAgentRuntime('claude-code');
  fake.sendMessage.mockImplementation(async function* () {
    yield { type: 'done', data: {} } as StreamEvent;
  });
  const runtime = recordTurnLevels(fake as unknown as AgentRuntime, () => 'bypassPermissions');
  for await (const _event of runtime.sendMessage(sessionId, 'hi', { messageId })) {
    // drain
  }
  return fake.sendMessage.mock.calls[0]?.[2];
}

/** One clean turn the owner sends. */
async function cleanTurn(sessionId: string): Promise<void> {
  const messageId = randomUUID();
  noteOwnersCleanSend(messageId, sessionId);
  await turn(sessionId, messageId);
}

/** A chat's row, as its first turn left it. */
function chat(runtime: string, launchOrigin: 'relay-binding' | 'interactive'): string {
  const sessionId = randomUUID();
  const createdAt = new Date().toISOString();
  db.insert(sessionMetadata).values({ sessionId, runtime, createdAt, launchOrigin }).run();
  return sessionId;
}

/** Copy a chat through the fork door, as the owner. */
const fork = (id: string) =>
  sessionProcessControl(undefined, (() => true) as never, () => false).fork(id, {
    launcher: { kind: 'person' },
    folderRefusal: undefined,
    cwd: tmpdir(),
    request: {},
  } as never);

/** The copy's id, once the runtime made it. */
async function copyOf(id: string): Promise<string> {
  const copy = await fork(id);
  if ('refused' in copy) throw new Error(`refused: ${String(copy.refused)}`);
  return copy.id;
}

beforeAll(async () => {
  await initBoundary(tmpdir());
});

beforeEach(() => {
  db = createTestDb();
  setContinuationHoldDb(db);
  runtimeRegistry.setDb(db);
});

afterEach(() => {
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
});

describe.each(['claude-code', 'opencode'])('a copy of a chat on %s', (type) => {
  let runtime: FakeAgentRuntime;
  /** The id of the copy the runtime last made. */
  let made: string;
  beforeEach(() => {
    runtime = new FakeAgentRuntime(type);
    runtime.getInternalSessionId.mockReturnValue(undefined);
    runtime.forkSession.mockImplementation(async (_dir, _id, opts) => {
      made = randomUUID();
      opts?.onCopied?.(made);
      return { id: made } as never;
    });
    runtimeRegistry.register(runtime as never);
  });

  it('keeps the record of who wrote on its connection past a clean turn', async () => {
    const from = chat(type, 'relay-binding');
    noteBridgedSender(from, { marked: true, bridged: true });
    await cleanTurn(from);
    expect(sendingChatHolds(from, true)).toBe(true);

    const to = await copyOf(from);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(true);
  });

  it('keeps the record of a page it read past a clean turn', async () => {
    const from = chat(type, 'interactive');
    await cleanTurn(from);
    noteReadMark(from, undefined);
    await cleanTurn(from);
    expect(sendingChatHolds(from, true)).toBe(true);

    const to = await copyOf(from);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(true);
  });

  it('starts as the old chat’s latest turn left it, until the owner’s own clean turn', async () => {
    const from = chat(type, 'interactive');
    noteTurnHold(from, true);

    const to = await copyOf(from);
    // A restart: only what was saved is left.
    setContinuationHoldDb(db);

    expect((await turn(to))?.carriedMarks).toEqual({ outsider: true });
    await cleanTurn(to);
    expect((await turn(to))?.carriedMarks).toBeUndefined();
  });

  it('is not made when the chat’s records cannot be read', async () => {
    const from = chat(type, 'interactive');
    // Only the records' own reads fail; the registry still finds the chat's runtime.
    const unreadable = createTestDb();
    unreadable.$client.exec('ALTER TABLE session_metadata RENAME COLUMN bridged_sender TO gone');
    setContinuationHoldDb(unreadable);

    expect(await fork(from)).toEqual({ refused: 'FORK_FAILED' });
    expect(runtime.forkSession).not.toHaveBeenCalled();
  });

  it('fails when its records cannot be saved, and never counts as a chat with none', async () => {
    const from = chat(type, 'relay-binding');
    noteBridgedSender(from, { marked: true, bridged: true });
    db.$client.exec(
      `CREATE TRIGGER refuse BEFORE INSERT ON session_metadata BEGIN SELECT RAISE(ABORT, 'no'); END`
    );
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    expect(await fork(from)).toEqual({ refused: 'FORK_FAILED' });
    expect(warn).toHaveBeenCalledWith(
      '[fork] could not copy a chat',
      expect.objectContaining({ from, copy: made })
    );
    warn.mockRestore();

    db.$client.exec('DROP TRIGGER refuse');
    await cleanTurn(made);
    expect(sendingChatHolds(made, true)).toBe(true);
  });

  it('adds nothing for a chat with only the team’s words', async () => {
    const from = chat(type, 'interactive');
    await cleanTurn(from);

    const to = await copyOf(from);
    await cleanTurn(to);

    expect(sendingChatHolds(to, true)).toBe(false);
  });
});
