// @vitest-environment jsdom
/**
 * A send's trigger latch against a cold snapshot of the turn it started
 * (DOR-5085): a fast first turn that the server renames ends before the
 * window reaches the canonical stream, so that stream opens on a settled
 * turn and sends no `turn_start` or `turn_end` to release the latch.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useSessionStreamStore } from '../session-stream-store';
import { STATUS, snapshot } from './session-stream-store.fixtures';

const DRAFT = 'draft-uuid';
const CANONICAL = 'canonical-id';
const SENT = { id: 'opt-1', content: 'hello' };

function send(sessionId: string): void {
  const store = useSessionStreamStore.getState();
  store.setOptimisticUserMessage(sessionId, SENT);
  store.setTriggerPending(sessionId, true);
}

const session = (id: string) => useSessionStreamStore.getState().getSession(id);

describe('trigger latch vs a snapshot of the answered send', () => {
  beforeEach(() => {
    useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [], pinnedSessionId: null });
  });

  it('rename first, then a settled snapshot holding the send: the latch is released', () => {
    send(DRAFT);
    useSessionStreamStore.getState().migrateSessionContinuity(DRAFT, CANONICAL);
    useSessionStreamStore.getState().applySnapshot(CANONICAL, snapshot());
    expect(session(CANONICAL).triggerPending).toBe(false);
    expect(session(CANONICAL).optimisticUserMessage).toBeNull();
  });

  it('settled snapshot first, then the rename: nothing stale moves across', () => {
    send(DRAFT);
    useSessionStreamStore.getState().applySnapshot(CANONICAL, snapshot());
    useSessionStreamStore.getState().migrateSessionContinuity(DRAFT, CANONICAL);
    expect(session(CANONICAL).triggerPending).toBe(false);
    expect(session(CANONICAL).optimisticUserMessage).toBeNull();
    expect(session(DRAFT).triggerPending).toBe(false);
  });

  it('a snapshot of the turn still running keeps the latch for its turn_end', () => {
    send(CANONICAL);
    const running = { ...STATUS, lifecycle: 'streaming' as const };
    useSessionStreamStore.getState().applySnapshot(CANONICAL, snapshot({ status: running }));
    expect(session(CANONICAL).triggerPending).toBe(true);
  });

  it('a snapshot from before the send reached the server keeps the latch', () => {
    send(CANONICAL);
    useSessionStreamStore.getState().applySnapshot(CANONICAL, snapshot({ messages: [] }));
    expect(session(CANONICAL).triggerPending).toBe(true);
    expect(session(CANONICAL).optimisticUserMessage).toEqual(SENT);
  });

  it('a rename onto a target not yet hydrated still moves the latch', () => {
    send(DRAFT);
    useSessionStreamStore.getState().migrateSessionContinuity(DRAFT, CANONICAL);
    expect(session(CANONICAL).triggerPending).toBe(true);
    expect(session(CANONICAL).optimisticUserMessage).toEqual(SENT);
  });
});
