/**
 * The forwarding runtime's reads conformance (spec `space-computer-contract`
 * §6.2 and §15.2, proof O5): every read member of `AgentRuntime` answers what
 * the computer's runtime answers, as the home's allow list takes it; the
 * members it refuses are declared, each with its reason; and its capabilities
 * answer while the computer is away.
 *
 * `runtimeConformance` drives every case through a turn, which a forwarding
 * runtime refuses by design (the turn port carries turns), so its reads are
 * held to this suite instead, against the computer's real read server.
 */
import { describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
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

/** Each read member: how the computer's runtime answers, and how the home reads it. */
const READS: [
  string,
  (runtime: FakeAgentRuntime) => unknown,
  (forwarding: ForwardingRuntime) => Promise<unknown>,
  unknown,
][] = [
  [
    'listSessions',
    (r) => r.listSessions.mockResolvedValue([{ ...SESSION, cwd: COMPUTER_FOLDER }]),
    (f) => f.listSessions(COMPUTER_FOLDER),
    [{ ...SESSION, runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:test' }],
  ],
  [
    'getSession',
    (r) => r.getSession.mockResolvedValue(SESSION),
    (f) => f.getSession(COMPUTER_FOLDER, CHAT),
    { ...SESSION, runtime: 'remote:01KJXYKJYW4N8QGQ5W4GB6YH05:test' },
  ],
  [
    'getMessageHistory',
    (r) => r.getMessageHistory.mockResolvedValue([{ id: 'a1', role: 'assistant', content: 'hi' }]),
    (f) => f.getMessageHistory(COMPUTER_FOLDER, CHAT),
    [{ id: 'a1', role: 'assistant', content: 'hi' }],
  ],
  [
    'getSessionTasks',
    (r) =>
      r.getSessionTasks.mockResolvedValue([{ id: 't1', subject: 'Write copy', status: 'pending' }]),
    (f) => f.getSessionTasks(COMPUTER_FOLDER, CHAT),
    [{ id: 't1', subject: 'Write copy', status: 'pending' }],
  ],
  [
    'getSessionETag',
    (r) => r.getSessionETag.mockResolvedValue('"v7"'),
    (f) => f.getSessionETag(COMPUTER_FOLDER, CHAT),
    '"v7"',
  ],
  [
    'getLastMessageIds',
    (r) => r.getLastMessageIds.mockResolvedValue({ user: 'u1', assistant: 'a1' }),
    (f) => f.getLastMessageIds(CHAT),
    { user: 'u1', assistant: 'a1' },
  ],
  [
    'readFromOffset',
    (r) => r.readFromOffset.mockResolvedValue({ content: 'more', newOffset: 14 }),
    (f) => f.readFromOffset(COMPUTER_FOLDER, CHAT, 10),
    { content: 'more', newOffset: 14 },
  ],
  [
    'getSupportedModels',
    (r) =>
      r.getSupportedModels.mockResolvedValue([{ value: 'm1', displayName: 'M1', description: '' }]),
    (f) => f.getSupportedModels(),
    [{ value: 'm1', displayName: 'M1', description: '' }],
  ],
  [
    'getSupportedSubagents',
    (r) => r.getSupportedSubagents.mockResolvedValue([{ name: 'Explore', description: 'Looks.' }]),
    (f) => f.getSupportedSubagents(),
    [{ name: 'Explore', description: 'Looks.' }],
  ],
  [
    'checkDependencies',
    () => undefined,
    (f) => f.checkDependencies(),
    [{ name: 'Fake Runtime', description: 'No deps required.', status: 'satisfied' }],
  ],
  [
    'getCommands',
    (r) =>
      r.getCommands.mockResolvedValue({ commands: [], lastScanned: '2026-12-02T00:00:00.000Z' }),
    (f) => f.getCommands(false, COMPUTER_FOLDER),
    { commands: [], lastScanned: '2026-12-02T00:00:00.000Z' },
  ],
];

describe('forwarding runtime reads conformance (O5)', () => {
  it.each(READS)(
    '%s answers what the computer’s runtime answers',
    async (_name, given, read, expected) => {
      const runtime = new FakeAgentRuntime('test');
      given(runtime);
      const { forwarding } = forwardingFixture(runtime);
      expect(await read(forwarding)).toEqual(expected);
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
    const events: SessionListEvent[] = [];
    for await (const event of forwarding.subscribeSessionList()) {
      events.push(event);
      if (events.length === 2) break;
    }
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
    expect(forwarding.getCapabilities()).toMatchObject({
      type: forwarding.type,
      supportsResume: true,
      supportsCostTracking: true,
    });
  });
});
