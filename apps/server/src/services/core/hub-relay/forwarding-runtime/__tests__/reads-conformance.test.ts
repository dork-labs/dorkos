/**
 * The forwarding runtime's reads conformance (spec `space-computer-contract`
 * §6.2 and §15.2, proof O5): every read member of `AgentRuntime` answers what
 * the computer's runtime answers, as the home's allow list takes it; the
 * members it refuses are declared, each with its reason; and its capabilities
 * answer while the computer is away.
 *
 * The read cases are shared with local runtimeConformance. This fixture
 * checks the exact wire projection without asking the forwarding runtime
 * to start a turn (the turn port owns that).
 */
import { describe, expect, it } from 'vitest';
import {
  FakeAgentRuntime,
  runtimeReads,
  readRuntimeCapabilities,
  readSessionListEvents,
} from '@dorkos/test-utils';
import type { SessionListEvent } from '@dorkos/shared/session-stream';
import type { Session } from '@dorkos/shared/types';
import type { ForwardingRuntime } from '../forwarding-runtime.js';
import { CHAT, COMPUTER_FOLDER, forwardingFixture } from './forwarding-fixture.js';

const SESSION: Session = {
  id: CHAT,
  title: 'Site copy',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  lastMessagePreview: 'Done.',
  permissionMode: 'default',
  runtime: 'test',
};

type ReadName = keyof typeof runtimeReads;

/** Seed and expected home answer for every shared request. */
const READS: Record<ReadName, [(runtime: FakeAgentRuntime) => unknown, unknown]> = {
  listSessions: [
    (r) => r.listSessions.mockResolvedValue([{ ...SESSION, cwd: COMPUTER_FOLDER }]),
    [{ ...SESSION, runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:test' }],
  ],
  getSession: [
    (r) => r.getSession.mockResolvedValue(SESSION),
    { ...SESSION, runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:test' },
  ],
  getMessageHistory: [
    (r) => r.getMessageHistory.mockResolvedValue([{ id: 'a1', role: 'assistant', content: 'hi' }]),
    [{ id: 'a1', role: 'assistant', content: 'hi' }],
  ],
  getSessionTasks: [
    (r) =>
      r.getSessionTasks.mockResolvedValue([{ id: 't1', subject: 'Write copy', status: 'pending' }]),
    [{ id: 't1', subject: 'Write copy', status: 'pending' }],
  ],
  getSessionETag: [(r) => r.getSessionETag.mockResolvedValue('"v7"'), '"v7"'],
  getLastMessageIds: [
    (r) => r.getLastMessageIds.mockResolvedValue({ user: 'u1', assistant: 'a1' }),
    { user: 'u1', assistant: 'a1' },
  ],
  readFromOffset: [
    (r) => r.readFromOffset.mockResolvedValue({ content: 'more', newOffset: 14 }),
    { content: 'more', newOffset: 14 },
  ],
  getSupportedModels: [
    (r) =>
      r.getSupportedModels.mockResolvedValue([{ value: 'm1', displayName: 'M1', description: '' }]),
    [{ value: 'm1', displayName: 'M1', description: '' }],
  ],
  getSupportedSubagents: [
    (r) => r.getSupportedSubagents.mockResolvedValue([{ name: 'Explore', description: 'Looks.' }]),
    [{ name: 'Explore', description: 'Looks.' }],
  ],
  checkDependencies: [
    () => undefined,
    [{ name: 'Fake Runtime', description: 'No deps required.', status: 'satisfied' }],
  ],
  getCommands: [
    (r) =>
      r.getCommands.mockResolvedValue({ commands: [], lastScanned: '2026-12-02T00:00:00.000Z' }),
    { commands: [], lastScanned: '2026-12-02T00:00:00.000Z' },
  ],
};

describe('forwarding runtime reads conformance (O5)', () => {
  it.each(Object.keys(READS) as ReadName[])(
    '%s answers what the computer’s runtime answers',
    async (name) => {
      const [given, expected] = READS[name];
      const runtime = new FakeAgentRuntime('test');
      given(runtime);
      const { forwarding } = forwardingFixture(runtime);
      const request = {
        runtime: forwarding,
        projectDir: COMPUTER_FOLDER,
        sessionId: CHAT,
        offset: 10,
      };
      expect(await runtimeReads[name](request)).toEqual(expected);
    }
  );

  it('subscribeSessionList carries a chat listed and a chat gone, and no status', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.subscribeSessionList.mockImplementation(async function* () {
      yield { type: 'session_upserted', session: SESSION };
      yield {
        type: 'session_status',
        sessionId: CHAT,
        status: 'running',
      } as unknown as SessionListEvent;
      yield { type: 'session_removed', sessionId: CHAT };
    });
    const { forwarding } = forwardingFixture(runtime);
    const events = await readSessionListEvents(
      forwarding,
      { cwd: COMPUTER_FOLDER, permissionMode: 'default' },
      { count: 2 }
    );
    expect(events).toEqual([
      {
        type: 'session_upserted',
        session: { ...SESSION, runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:test' },
      },
      { type: 'session_removed', sessionId: CHAT },
    ]);
  });

  it('declares every member it refuses, each with its reason', () => {
    const { forwarding } = forwardingFixture(new FakeAgentRuntime('test'));
    const refusals: Record<string, string> = {
      sendMessage: 'REMOTE_TURNS_USE_TURN_PORT',
      executeCommandIntent: 'REMOTE_TURNS_USE_TURN_PORT',
      approveTool: 'REMOTE_TURNS_USE_TURN_PORT',
      submitAnswers: 'REMOTE_TURNS_USE_TURN_PORT',
      submitElicitation: 'REMOTE_TURNS_USE_TURN_PORT',
      stopTask: 'REMOTE_TURNS_USE_TURN_PORT',
      interruptQuery: 'REMOTE_TURNS_USE_TURN_PORT',
      forkSession: 'REMOTE_CHAT_NOT_BOUND',
      updateSession: 'REMOTE_CHAT_NOT_BOUND',
      renameSession: 'REMOTE_CHAT_NOT_BOUND',
    };
    for (const [member, code] of Object.entries(refusals)) {
      let error: unknown = null;
      try {
        (forwarding[member as keyof ForwardingRuntime] as () => unknown).call(forwarding);
      } catch (thrown) {
        error = thrown;
      }
      expect(error, member).toMatchObject({ code });
    }
  });

  it('answers its capabilities while the computer is away, from what the computer said', async () => {
    const runtime = new FakeAgentRuntime('test');
    runtime.getCapabilities.mockReturnValue({
      ...runtime.getCapabilities(),
      supportsResume: true,
      supportsCostTracking: true,
    });
    const { forwarding, state } = forwardingFixture(runtime);
    await forwarding.describe();
    state.present = false;
    expect(readRuntimeCapabilities(forwarding)).toMatchObject({
      type: forwarding.type,
      supportsResume: true,
      supportsCostTracking: true,
    });
  });
});
