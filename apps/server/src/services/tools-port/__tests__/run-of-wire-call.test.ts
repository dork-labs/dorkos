/**
 * The run rule over the wire (spec `space-computer-contract` §5.3, W12; proofs
 * G10 and G15): a call from an agent computer is served only under a live run
 * this computer's boot owns, of an agent placed on this computer, and every
 * other case is refused with nothing run.
 */
import { describe, expect, it } from 'vitest';
import type { ToolsPortContext } from '@dorkos/shared/tools-port';
import { mintWireComputerProof } from '../../core/capabilities/wire/wire-proof.js';
import { isOwnedBy, remoteRunOwner } from '../../runs/wire-receipts/remote-owner.js';
import type { RunRuleView } from '../../runs/run-types.js';
import { runOfWireCall } from '../run-of-wire-call.js';
import type { BackgroundCalls, RunReads, WireCaller } from '../types.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const OTHER_HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH02';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const OLD_BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';

/** A live run of the chat, owned by this computer's boot. */
function liveRun(over: Partial<RunRuleView> = {}): RunRuleView {
  return {
    id: RUN,
    sessionId: CHAT,
    agentId: AGENT,
    status: 'running',
    startedAt: '2026-12-12T00:00:00.000Z',
    endedAt: null,
    endingDetail: {},
    seat: null,
    ownerEpoch: remoteRunOwner(HOST, BOOT),
    ...over,
  } as RunRuleView;
}

/** Background reads that find the run but where nothing is registered, and no chat has ended. */
const backgroundFor = (run: RunRuleView | undefined) =>
  ({
    chatEnded: () => false,
    registered: () => false,
    runsRegistering: () => [],
    runOfChat: () => run,
  }) as unknown as BackgroundCalls;

/** The reads for one run, placed on `placedOn`. */
function readsFor(run: RunRuleView | undefined, placedOn: string | null = HOST): RunReads {
  return {
    runOfBinding: () => undefined,
    liveRunOf: () => (run && run.status === 'running' ? run : undefined),
    agentPaused: () => false,
    background: backgroundFor(run),
    wire: {
      runById: () => run,
      placementHostOf: () => placedOn ?? undefined,
      leaving: () => false,
      letsGoOn: () => true,
      isOwnedBy,
    },
  };
}

const caller: WireCaller = {
  transport: 'wire',
  proof: mintWireComputerProof({ hostId: HOST, bootId: BOOT, ownerLinked: true }),
  identity: { agentPath: '/agents/scout', displayName: 'Scout' } as WireCaller['identity'],
  agentId: AGENT,
  sessionId: CHAT,
  hiddenToolNames: new Set(),
  runtimeHiddenToolNames: new Set(),
};

const ctx: ToolsPortContext = { agentId: AGENT, sessionId: CHAT, runId: RUN };

describe('the run rule over the wire', () => {
  it('serves a call under a live run this computer’s boot owns', async () => {
    expect(await runOfWireCall(readsFor(liveRun()), ctx, caller, 0)).toMatchObject({
      run: { id: RUN },
    });
  });

  it.each([
    ['no run id', readsFor(liveRun()), { agentId: AGENT, sessionId: CHAT }],
    ['a stopped run', readsFor(liveRun({ endingDetail: { stopRequests: [{}] } } as never)), ctx],
    ['a paused or ended run', readsFor(liveRun({ status: 'ended' } as never)), ctx],
    [
      'another computer’s run',
      readsFor(liveRun({ ownerEpoch: remoteRunOwner(OTHER_HOST, BOOT) })),
      ctx,
    ],
    [
      'an earlier boot’s run',
      readsFor(liveRun({ ownerEpoch: remoteRunOwner(HOST, OLD_BOOT) })),
      ctx,
    ],
    ['a run of this Mac', readsFor(liveRun({ ownerEpoch: 'boot-epoch-1' })), ctx],
    ['an agent placed on another computer (G15)', readsFor(liveRun(), OTHER_HOST), ctx],
    ['an agent with no placement', readsFor(liveRun(), null), ctx],
    [
      'unregistered background work',
      readsFor(liveRun({ status: 'ended' } as never)),
      { ...ctx, backgroundWorkId: 'task-1' },
    ],
    ['another chat’s run', readsFor(liveRun({ sessionId: 'another-chat' })), ctx],
  ])('refuses %s, and runs nothing', async (_case, reads, named) => {
    expect(await runOfWireCall(reads, named as ToolsPortContext, caller, 0)).toHaveProperty(
      'refused'
    );
  });
});
