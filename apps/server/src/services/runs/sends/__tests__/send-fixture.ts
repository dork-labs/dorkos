/**
 * A real run record, a real send store and the edges `agent.send` reads, for
 * the send's tests (spec `send-to-an-agent` §4, D7). The agent registry, the
 * pause and an agent's running turns are the edges here; the policy, the
 * programs and the run record are real SQLite.
 */
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { CapabilityToolError } from '../../../core/capabilities/capability-definition.js';
import type { CallerIdentity } from '../../../core/capabilities/context/caller.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/registry.js';
import { readSendPolicy, sendPolicyAdmits } from '../../../mesh/send-policy/send-policy-store.js';
import {
  installPrograms,
  type FixtureKey,
} from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { touchesRunLaterPlace } from '../../../session/launch/launch-caller.js';
import { createRunRecord, type RunRecord } from '../../index.js';
import { SendClaims } from '../send-claims.js';
import type { DirectSendDeps } from '../send-deps.js';
import { SendLimits } from '../send-limits.js';
import { AgentSendStore } from '../send-store.js';

/** The agent sends go to. */
export const AGENT = '01JZAGENTAAA0000000000000A';
/** Another agent, the caller in the agent cases. */
export const OTHER_AGENT = '01JZAGENTBBB0000000000000B';
/** The owner's account. */
export const OWNER = 'owner-1';

/** The edges a test turns. */
export interface SendWorld {
  readonly db: Db;
  readonly record: RunRecord;
  readonly store: AgentSendStore;
  deps: DirectSendDeps;
  /** Pause or resume {@link AGENT}. */
  paused: boolean;
  /** What a calling agent's running turns carry. */
  agentHold: { ceiling?: TurnPermissionCeiling; marked: boolean };
  /** Each record handed on: the calling chat, the chat, and whether its run was there yet. */
  readonly carried: Array<{ from: string | undefined; to: string; started: boolean }>;
  /** Move the clock. */
  now: number;
}

/**
 * A fresh world: the keys given, a run record on the same database, and the
 * send's deps over them.
 *
 * @param keys - The program keys, each with its row when it has one.
 * @param savedKeyId - The command line's saved key, if one of these.
 */
export function sendWorld(keys: readonly FixtureKey[] = [], savedKeyId?: string): SendWorld {
  const db = installPrograms(keys, [], savedKeyId);
  const world = {
    db,
    paused: false,
    agentHold: { marked: false },
    carried: [] as SendWorld['carried'],
    now: Date.UTC(2026, 11, 24, 12),
  } as SendWorld;
  const clock = () => world.now;
  const record = createRunRecord(db, { epoch: '01BOOTSEND0000000000000000', now: clock });
  const store = new AgentSendStore(db, { now: clock });
  const agents = new Map([
    [AGENT, 'Owl'],
    [OTHER_AGENT, 'Fox'],
  ]);
  const deps: DirectSendDeps = {
    store,
    limits: new SendLimits({ now: clock }),
    claims: new SendClaims(),
    port: () => record.port,
    runs: () => record.store,
    agentExists: (id) => agents.has(id),
    admits: (id, sender) => sendPolicyAdmits(readSendPolicy(db, id).policy, sender),
    pausedAgent: (id) => (id === AGENT && world.paused ? 'Owl' : undefined),
    runsFilesLater: touchesRunLaterPlace,
    programName: (keyId) => `Bot ${keyId}`,
    agentName: (id) => agents.get(id) ?? 'an agent',
    callingChat: async () => undefined,
    agentTurnHold: () => world.agentHold,
    carryRecord: (from, to) => {
      const runs = db.select().from(turnRuns).where(eq(turnRuns.sessionId, to)).all();
      world.carried.push({ from, to, started: runs.length > 0 });
    },
    holdsOutsideWords: () => false,
    describeChat: async () => ({ bound: false }),
    replySoFar: () => '',
    chatHistory: async () => [],
    sentIdOf: (rowId: string) => rowId,
    fenceReply: (_from, text) => text,
    markChatRead: () => undefined,
  };
  Object.assign(world, { record, store, deps });
  return world;
}

/** A handler context for a caller, as the registry hands it. */
export function contextFor(
  caller: CallerIdentity | undefined,
  extra: Partial<CapabilityHandlerContext> = {}
): CapabilityHandlerContext {
  return { ...(caller ? { caller } : {}), ...extra } as CapabilityHandlerContext;
}

/** The tool code a call refused with. */
export async function refusalOf(call: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await call;
  } catch (err) {
    if (err instanceof CapabilityToolError) return err.payload as Record<string, unknown>;
    throw err;
  }
  throw new Error('The call did not refuse.');
}

/** A run's stored row: its marks column and its origin. */
export function runRow(db: Db, runId: string) {
  const row = db.select().from(turnRuns).where(eq(turnRuns.id, runId)).get();
  if (!row) throw new Error(`No run ${runId}`);
  return {
    marks: row.marks === null ? null : (JSON.parse(row.marks) as unknown),
    origin: row.originJson === null ? null : (JSON.parse(row.originJson) as unknown),
    status: row.status,
    sessionId: row.sessionId,
  };
}

/** The ceiling a run's start carries. */
export function ceilingOf(world: SendWorld, runId: string): unknown {
  const payload = world.record.effects.openStartOf(runId)?.payload as
    { permissionCeiling?: unknown } | undefined;
  return payload?.permissionCeiling;
}
