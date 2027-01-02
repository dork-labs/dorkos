/**
 * A protected source's built run goes where every other run goes (spec
 * `space-computer-contract` §6.1, §6.4; W15): for an agent placed on another
 * computer, `start-built` sends the run through the remote hand-over, built
 * and claimed on the home, and never to this Mac's face. Over the real launch
 * path, dispatcher, queue, run record and acceptance service (the hand-over
 * now world); the other computer is a hand-written face that records what it
 * was sent.
 */
import { describe, expect, it } from 'vitest';
import { REMOTE_COMPUTER_MIN_FEATURES } from '@dorkos/shared/wire/features';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import {
  PrivateSessionMessageAcceptanceService,
  PrivateSessionMessageRefusalError,
  type PrivateSessionMessageSourceAdapter,
} from '../../conversations/private-messages/acceptance.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { wireProtectedStarts } from '../../../startup/protected-starts.js';
import type { RemoteComputerFace } from '../../core/hub-relay/remote-face/remote-face.js';
import type { RemoteStartDeps } from '../effects/handlers/start-remote.js';
import { ChatComputerBindings } from '../remote-runs/chat-bindings.js';
import { RemoteChatQueue } from '../remote-runs/remote-chat-queue.js';
import { RemoteLeases } from '../remote-runs/remote-lease.js';
import {
  AGENT,
  answered,
  chat,
  db,
  inner,
  installRecord,
  pass,
  record,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const WORDS = 'The hand-off ended: the draft was sent.';

/** A room hand-off's ending: a protected source whose words its claim builds. */
function handoffSource(sessionId: string): PrivateSessionMessageSourceAdapter {
  return {
    kind: 'room_handoff_terminal',
    consume: (_tx, ref) => ({
      sourceKind: 'room_handoff_terminal',
      sourceId: (ref as { handoffId: string }).handoffId,
      sourceGeneration: ref.sourceGeneration,
      sessionId,
      agentId: AGENT.id,
      originRuntime: inner.type,
      originAgentPath: AGENT.home,
      originAuthorityDigest: 'digest',
      queuePlaceholder: '[Room handoff update]',
    }),
    prepare: async (receipt) => ({
      sourceKind: receipt.sourceKind,
      sourceId: receipt.sourceId,
      sourceGeneration: receipt.sourceGeneration,
      content: WORDS,
    }),
    revalidate: () => ({ content: WORDS, roomHandoffCarry: { externalAuthor: false } }),
    isPreclaimRefusal: (error) =>
      error instanceof PrivateSessionMessageRefusalError && error.code === 'handoff_scope_changed',
  };
}

/** The other computer: ready, holding the agent, and taking every start it is sent. */
function otherComputer() {
  const sent: TurnStartRequest[] = [];
  const face = {
    start: async (start: { request: TurnStartRequest }) => {
      sent.push(start.request);
      return { kind: 'answered', answer: { accepted: true } };
    },
    release: () => undefined,
  } as unknown as RemoteComputerFace;
  const remote: RemoteStartDeps = {
    placementOf: () => ({ computerId: 'c1', hostId: HOST, moving: false }),
    bindingOf: (sessionId) => new ChatComputerBindings(db).get(sessionId),
    boundHere: () => false,
    computerOfHost: () => 'c1',
    // The run names no agent: its chat's agent is the one placed elsewhere.
    agentOfChat: () => AGENT.id,
    bindings: new ChatComputerBindings(db),
    agentOfStart: (_request: unknown, agentId: string) => ({ agentId, path: '/a', onChat: true }),
    saveFirstStart: () => true,
    refusalOf: () => null,
    runtimeTypeOf: () => inner.type,
    homeOnComputer: () => '/computer/agents/relay-scout',
    stateOf: () => ({
      present: true,
      agreed: [...REMOTE_COMPUTER_MIN_FEATURES],
      bootId: BOOT,
      outboxFull: false,
    }),
    faceFor: () => face,
    startOf: (_run, request) => ({
      request,
      promptFacts: { tasksEnabled: false, relayEnabled: false, memoryBenched: false },
      blocks: async () => ({ unmarkedTurnClause: '' }),
      copy: {
        computerId: 'c1',
        agentId: AGENT.id,
        runId: request.runId,
        sessionId: request.sessionId,
        phase: 'turn',
      },
    }),
    leases: new RemoteLeases(),
    leaseNamed: () => true,
    noteNoLease: () => undefined,
    queue: new RemoteChatQueue(db),
    stopRun: async () => undefined,
    untoldAnswers: { spendUnused: () => false, record: () => {} },
    sendLateStop: async () => {},
  };
  return { remote, sent };
}

describe('a built run for an agent on another computer (W15)', () => {
  it('is built and claimed on the home, then sent to that computer, never to this Mac', async () => {
    const { remote, sent } = otherComputer();
    installRecord(true, remote);
    const sessionId = chat();
    const acceptance = new PrivateSessionMessageAcceptanceService(
      db,
      getMessageQueueStore()!,
      [handoffSource(sessionId)],
      'boot-1'
    );
    wireProtectedStarts({ db, acceptance, port: record.port, queue: getMessageQueueStore() });
    const { receipt } = acceptance.accept({
      kind: 'room_handoff_terminal',
      handoffId: 'h-1',
      sourceGeneration: '1',
    });
    await pass();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      runId: receipt.queueMessageId,
      content: WORDS,
      agentId: AGENT.id,
      cwd: '/computer/agents/relay-scout',
    });
    expect(record.port.get(receipt.queueMessageId)?.status).toBe('starting');
    expect(answered).toEqual([]);
  });
});
