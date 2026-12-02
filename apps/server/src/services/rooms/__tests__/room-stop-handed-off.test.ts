/**
 * A room's Stop and work the room handed off (DOR-5563).
 *
 * A hand-off's ending runs in the agent's own chat, outside the room, and a
 * room's Stop does not reach it (architect, 2026-11-30, #4797). The halted line
 * must not say or imply that work stopped: it says it goes on, and links the
 * chat where it is stopped.
 */
import { describe, expect, it } from 'vitest';
import { eq, roomHandoffOutbox, sessionMessageAcceptanceReceipts } from '@dorkos/db';
import { agentLookupFor, createRoomHarness, scriptedRunner } from './room-test-harness.js';

const AGENTS = agentLookupFor({ '/agents/ana': { name: 'ana' } });
const OWN_CHAT = 'chat-ana-own';

function open() {
  const h = createRoomHarness({ agents: AGENTS, runner: scriptedRunner(() => 'done') });
  const room = h.service.createRoom(
    { kind: 'channel', title: 'Launch', members: [], agentPaths: ['/agents/ana'] },
    h.viewer
  );
  const ana = h.authors.resolveAgent('/agents/ana', 'ana').id;
  return { h, room, ana };
}

/** A hand-off into the room, settled, whose ending is in Ana's own chat in `state`. */
function handedOff(
  w: ReturnType<typeof open>,
  id: string,
  state: 'turn_started' | 'settled',
  sessionId = OWN_CHAT
) {
  w.h.db
    .insert(sessionMessageAcceptanceReceipts)
    .values({
      id: `receipt-${id}`,
      sourceKind: 'room_handoff_terminal',
      sourceId: id,
      sourceGeneration: '1',
      queueMessageId: `queue-${id}`,
      sessionId,
      agentId: 'agent-ana',
      originRuntime: 'claude-code',
      originAgentPath: '/agents/ana',
      originAuthorityDigest: 'digest',
      state,
      acceptedAt: '2026-11-30T12:00:00.000Z',
    })
    .run();
  w.h.db
    .insert(roomHandoffOutbox)
    .values({
      id,
      authorId: w.ana,
      roomId: w.room.id,
      envelopeJson: '{}',
      draft: 'The release notes are ready.',
      originJson: '{}',
      verbatim: false,
      enqueuedAt: 1,
      waitDeadlineAt: 2,
      state: 'posted',
      noticeState: 'accepted',
      noticeReceiptId: `receipt-${id}`,
    })
    .run();
}

function haltedLine(w: ReturnType<typeof open>) {
  return w.h.service
    .listEntries(w.room.id, w.h.viewer, { limit: 50 })
    .find((entry) => entry.kind === 'notice' && entry.body.notice === 'halted')!.body;
}

describe('a room Stop with handed-off work still going (DOR-5563)', () => {
  it('leaves the work running, and the line says it goes on and links its chat', async () => {
    const w = open();
    handedOff(w, 'handoff-1', 'turn_started');
    await w.h.service.haltRoom(w.room.id, w.h.viewer);

    const line = haltedLine(w);
    expect(line.text).toBe(
      'The turns in this room were stopped. Nothing was running at the time. ' +
        "ana is still working in its own chat. Open ana's chat to stop it."
    );
    expect(line.text).not.toContain('Everything here was stopped');
    expect(line).toMatchObject({ subjectAuthorId: w.ana, handedOff: { sessionId: OWN_CHAT } });
    // Untouched: the ending is still under way in Ana's own chat.
    const receipt = w.h.db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, 'receipt-handoff-1'))
      .get();
    expect(receipt?.state).toBe('turn_started');
  });

  it('says nothing extra once that work has finished', async () => {
    const w = open();
    handedOff(w, 'handoff-1', 'settled');
    await w.h.service.haltRoom(w.room.id, w.h.viewer);
    expect(haltedLine(w)).toEqual({
      text: 'Everything here was stopped. Nothing was running at the time.',
      notice: 'halted',
    });
  });

  it('counts several chats, and links none', async () => {
    const w = open();
    handedOff(w, 'handoff-1', 'turn_started');
    handedOff(w, 'handoff-2', 'turn_started', 'chat-ana-other');
    await w.h.service.haltRoom(w.room.id, w.h.viewer);
    const line = haltedLine(w);
    expect(line.text).toContain('Handed-off work is still going in 2 chats.');
    expect(line.handedOff).toBeUndefined();
  });
});
