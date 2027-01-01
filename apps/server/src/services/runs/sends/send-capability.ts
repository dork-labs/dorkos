/**
 * `agent.send` (spec `send-to-an-agent` §4, DOR-5319): one capability that
 * sends words to an agent, on `POST /api/messages` and the invoke route. The
 * caller names an agent, never a chat; the seat rule picks the chat (§6), the
 * space side decides the level and the marks once (§7), and the turn starts
 * through the space face and nowhere else (A4). It answers `202` at
 * acceptance, never at turn start, with `Location: /api/runs/{runId}`.
 *
 * What happens on a send, in order (§4.5), and nothing is saved before step 7
 * commits:
 *
 * 1. The caller: `context.caller`, set by the server; none is
 *    `caller_unidentified`. (The registry's gate already checked an agent
 *    caller's own `messages` area.)
 * 2. The agent: the resolver, then its send policy. Missing and refused answer
 *    the same `not_found` (§5.3).
 * 3. The caller's limits (§10.4); the person has none.
 * 4. A paused agent, for the person: `agent_paused` (§4.5 step 5). Any other
 *    caller's run is saved and waits `paused`.
 * 5. An idempotency key: a repeat of the same request answers the first run;
 *    another request with the same key is `idempotency_key_reused` (§4.6).
 * 6. Where the turn would stand: a key below Full autonomy is refused in a
 *    folder whose files run on their own.
 * 7. One transaction: the seat, the run (origin `direct-send`), the words.
 *
 * @module services/runs/sends/send-capability
 */
import { formatDorkReference } from '@dorkos/shared/dork-ref';
import {
  AgentSendAnswerSchema,
  AgentSendInputSchema,
  type AgentSendAnswer,
  type AgentSendInput,
} from '@dorkos/shared/agent-send-schemas';
import { runReference, type StartTurnResult } from '@dorkos/shared/turn-port';
import { isFullAutonomy, programTurnOf } from '../../../lib/program-reach/program-reach.js';
import { resolveSendTarget } from '../../../lib/sends/send-target.js';
import {
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/registry.js';
import type { CallerIdentity } from '../../core/capabilities/context/caller.js';
import type { DirectSender } from '../../mesh/send-policy/send-policy-store.js';
import { cardNameOf, sendCallerOf, type SendCallerFacts } from './send-caller.js';
import type { DirectSendDeps } from './send-deps.js';
import { AGENT_SEND_SOURCE, sendRequestHash, sendSourceRef, sendStartKey } from './send-keys.js';
import { SEND_SENTENCES, sendRefusal } from './send-refusals.js';
import type { AgentSend, AgentSendStore } from './send-store.js';
import { renderDirectSend, type SendWordsSender } from './send-words.js';
import { replyFor } from './run-doors.js';
import { TurnStartRefusedError } from '../intents/start-door.js';
import type { TurnRun } from '../run-types.js';

/** The agent and conversation a send goes to, once resolved. */
interface SendTarget {
  readonly agentId: string;
  /** The key the run is given: the caller's, or the address's named conversation. */
  readonly conversationKey: string | null;
}

/** The deps, or a plain error: boot always wires them. */
function depsOf(deps: CapabilityDeps): DirectSendDeps {
  const send = deps.directSendDeps;
  if (!send) throw new Error('Sending to an agent is not wired on this server.');
  return send;
}

/** Who a send policy sees (§10.1): the person is the owner. */
function senderOf(identity: CallerIdentity): DirectSender {
  switch (identity.kind) {
    case 'person':
      return { kind: 'owner' };
    case 'program':
      return { kind: 'program', keyId: identity.keyId };
    case 'agent':
      return { kind: 'agent', agentId: identity.agentId };
    case 'peer':
      return { kind: 'peer' };
  }
}

/**
 * Whether this caller may send to an agent directly: its send policy admits
 * the caller (§10.1), and an agent never reaches itself, since it is already
 * in its own chat. The one rule behind `agent.send` and A2A's cards (§11.1).
 *
 * @param deps - The policy's read.
 * @param identity - Who is calling, as the server set it.
 * @param agentId - The agent.
 */
export function sendAdmits(
  deps: Pick<DirectSendDeps, 'admits'>,
  identity: CallerIdentity,
  agentId: string
): boolean {
  const sender = senderOf(identity);
  return !(sender.kind === 'agent' && sender.agentId === agentId) && deps.admits(agentId, sender);
}

/** The agent `to` names, for this caller, or the refusal (§5). */
async function targetOf(
  deps: DirectSendDeps,
  input: AgentSendInput,
  caller: SendCallerFacts
): Promise<SendTarget> {
  const found = await resolveSendTarget(
    { agentRecord: (id) => (deps.agentExists(id) ? id : undefined) },
    input.to,
    (id) => sendAdmits(deps, caller.identity, id)
  );
  if (!found.ok) {
    if (found.reason === 'not-an-agent') throw sendRefusal('SEND_INVALID_TARGET');
    if (found.reason === 'address-unsupported') {
      throw sendRefusal('SEND_INVALID_TARGET', SEND_SENTENCES.addressesNotYet);
    }
    throw sendRefusal('SEND_AGENT_NOT_FOUND');
  }
  const named = found.conversationName;
  if (
    named !== undefined &&
    input.conversationKey !== undefined &&
    named !== input.conversationKey
  ) {
    throw sendRefusal('SEND_INVALID_TARGET', SEND_SENTENCES.twoConversations);
  }
  return { agentId: found.agentId, conversationKey: input.conversationKey ?? named ?? null };
}

/** The answer for a run, as §4.3 gives it. */
function answerOf(
  send: Pick<AgentSend, 'runId' | 'sessionId' | 'agentId' | 'conversationKey'>,
  result: Pick<StartTurnResult, 'status' | 'queuePosition'>,
  caller: SendCallerFacts,
  repeat: boolean
): AgentSendAnswer {
  return {
    run: runReference(send.runId),
    runId: send.runId,
    chat: formatDorkReference({ kind: 'chat', id: send.sessionId }),
    agent: formatDorkReference({ kind: 'agent', id: send.agentId }),
    status: result.status,
    queuePosition: result.queuePosition,
    repeat,
    ...(send.conversationKey !== null ? { conversationKey: send.conversationKey } : {}),
    caller: { kind: caller.kind, name: caller.name, level: caller.level },
    stream: `/api/runs/${send.runId}/events`,
  };
}

/** A repeat's answer: the first run as it stands now, or `422` for another request (§4.6). */
function repeatOf(
  deps: DirectSendDeps,
  first: AgentSend,
  requestHash: string,
  caller: SendCallerFacts
): AgentSendAnswer {
  if (first.requestHash !== requestHash) throw sendRefusal('SEND_KEY_REUSED');
  const port = deps.port();
  const run = port?.get(first.runId);
  return answerOf(
    first,
    { status: run?.status ?? 'queued', queuePosition: run ? (port?.queuePositionOf(run) ?? 1) : 1 },
    caller,
    true
  );
}

/** How the words read, by who sent them (§7.5). */
function wordsSenderOf(caller: SendCallerFacts): SendWordsSender {
  const { identity } = caller;
  switch (identity.kind) {
    case 'person':
      return { kind: 'person' };
    case 'program':
      return { kind: 'program', name: caller.name, wordsTrusted: caller.wordsTrusted };
    case 'agent':
      return { kind: 'agent', name: caller.name, agentId: identity.agentId };
    case 'peer':
      return { kind: 'peer', name: caller.name };
  }
}

/**
 * Whether a kept chat can still be used (§6.3), read before the transaction: a
 * chat bound to this agent's home, or one a send opened whose run has not
 * ended and is not bound yet. A chat that is gone, bound where the agent no
 * longer runs, or left behind on a computer the agent moved from (W18), cannot.
 * A chat that was not the seat's at this read was put there since by another
 * send of this caller, for this agent, so it can: two sends at once keep one
 * chat (§6.1).
 */
async function keptChatUsable(
  deps: DirectSendDeps,
  store: AgentSendStore,
  agentId: string,
  caller: SendCallerFacts,
  conversationKey: string | null
): Promise<(sessionId: string) => boolean> {
  if (conversationKey === null) return () => false;
  const kept = store.keptSeat(agentId, caller.key, conversationKey);
  if (!kept) return () => true;
  const port = deps.port();
  const home = port?.agentHomeOf(agentId);
  const facts = await deps.describeChat(kept.sessionId);
  const usable = facts.bound
    ? home !== undefined && facts.agentPath === home && !deps.staysOn?.(kept.sessionId)
    : (port?.list(kept.sessionId).some((run) => !ENDED.has(run.status)) ?? false);
  return (sessionId) => sessionId !== kept.sessionId || usable;
}

/** The run statuses a run has ended in. */
const ENDED = new Set(['ended', 'settled', 'cancelled', 'superseded']);

/** Thrown inside the transaction when another call's start key won: rolls the seat back. */
class LostToRepeat extends Error {
  constructor(readonly runId: string) {
    super('Another send with this idempotency key was accepted first.');
  }
}

/**
 * The send's own refusal for one the space face made as the run was saved (the
 * agent was paused or removed since the checks, or its computer takes less);
 * any other is a fault here, and stays one.
 */
function startRefusalOf(err: TurnStartRefusedError): Error {
  switch (err.reason) {
    case 'agent_paused':
      return sendRefusal('SEND_AGENT_PAUSED');
    case 'invalid_agent_path':
      return sendRefusal('SEND_AGENT_NOT_FOUND');
    case 'content_too_long':
    case 'too_large':
      return sendRefusal('SEND_TOO_LARGE');
    default:
      return err;
  }
}

/**
 * Whether the turn would stand where only a key at Full autonomy may start one:
 * the rule a key's chats meet (`launchPlaceRefusal`), asked of the agent's home.
 */
function keyNeedsFullIn(
  deps: Pick<DirectSendDeps, 'runsFilesLater'>,
  caller: SendCallerFacts,
  home: string
): boolean {
  if (caller.identity.kind !== 'program') return false;
  const { bound } = programTurnOf(caller.identity.keyId);
  return !isFullAutonomy(bound) && deps.runsFilesLater(home);
}

/** Save the seat, the run and the words in one transaction (§4.5 step 9). */
async function accept(
  deps: DirectSendDeps,
  input: AgentSendInput,
  target: SendTarget,
  caller: SendCallerFacts,
  passRecordTo: (chat: string) => void
): Promise<AgentSendAnswer> {
  const { store } = deps;
  const port = deps.port();
  if (!port) throw new Error('The turn port is not wired yet.');
  const requestHash = sendRequestHash({
    agentId: target.agentId,
    words: input.words,
    conversationKey: input.conversationKey,
  });
  const startKey =
    input.idempotencyKey !== undefined ? sendStartKey(caller.key, input.idempotencyKey) : undefined;
  if (startKey !== undefined) {
    const made = deps.runs()?.findByStartKey(startKey);
    const first = made ? store.ofRun(made.id) : undefined;
    if (first) return repeatOf(deps, first, requestHash, caller);
  }
  const usable = await keptChatUsable(deps, store, target.agentId, caller, target.conversationKey);
  const content = renderDirectSend(wordsSenderOf(caller), input.words);
  // A kept chat is bound to this home too (`keptChatUsable`), so every send names it.
  const home = port.agentHomeOf(target.agentId);
  if (home !== undefined && keyNeedsFullIn(deps, caller, home)) {
    throw sendRefusal('SEND_FOLDER_NEEDS_FULL');
  }
  try {
    return store.transaction(() => {
      const { seat } = store.claimSeat({
        agentId: target.agentId,
        caller: { kind: caller.kind, key: caller.key },
        conversationKey: target.conversationKey,
        mintChat: () => crypto.randomUUID(),
        usable,
      });
      passRecordTo(seat.sessionId);
      const id = store.newId();
      const result = port.start({
        origin: {
          kind: 'direct-send',
          caller: caller.kind,
          wordsTrusted: caller.wordsTrusted,
          marked: caller.marked,
        },
        sessionId: seat.sessionId,
        agentId: target.agentId,
        ...(home !== undefined ? { cwd: home } : {}),
        content,
        tier: 'owner',
        ...(caller.ceiling !== undefined ? { permissionCeiling: caller.ceiling } : {}),
        sourceRef: sendSourceRef(id),
        ...(startKey !== undefined ? { startKey } : {}),
      });
      // A start key another call made first answers that run: this call saves nothing.
      if (store.ofRun(result.runId)) throw new LostToRepeat(result.runId);
      const send = store.record({ id, runId: result.runId, seat, requestHash, content });
      return answerOf(send, result, caller, false);
    });
  } catch (err) {
    if (err instanceof TurnStartRefusedError) throw startRefusalOf(err);
    if (!(err instanceof LostToRepeat)) throw err;
    const first = store.ofRun(err.runId);
    if (!first) throw err;
    return repeatOf(deps, first, requestHash, caller);
  }
}

/**
 * Send, as the handler does it: every step of §4.5 in order.
 *
 * @param deps - The capability deps.
 * @param input - The parsed input.
 * @param context - The handler context: `caller`, `request`, `identity`.
 * @internal Exported for testing.
 */
export async function sendToAgent(
  deps: CapabilityDeps,
  input: AgentSendInput,
  context: CapabilityHandlerContext
): Promise<AgentSendAnswer> {
  const identity = context.caller;
  if (!identity) throw sendRefusal('SEND_CALLER_UNIDENTIFIED');
  const send = depsOf(deps);
  const agent =
    identity.kind === 'agent' && !context.identity?.inactive ? context.identity : undefined;
  const chat = agent && (await send.callingChat(context));
  const agentHold = agent && send.agentTurnHold(agent.agentPath, chat, agent.chatId);
  const caller = sendCallerOf(
    identity,
    {
      networkTurnHeld: context.request?.networkTurnHeld || context.callerNetworkHeld === true,
      ...(agentHold ? { agentHold } : {}),
    },
    send
  );
  const target = await targetOf(send, input, caller);
  if (identity.kind !== 'person') {
    const open = send.runs()?.frozen.openRunIdsFromSource(AGENT_SEND_SOURCE) ?? [];
    send.limits.takeSend(caller.key, send.store.openRunsOf(caller.key, open));
  }
  if (identity.kind === 'person' && send.pausedAgent(target.agentId) !== undefined) {
    throw sendRefusal('SEND_AGENT_PAUSED');
  }
  // Only an agent's words come from a chat; a person's are their own, a program's its own.
  const passRecordTo = (to: string) => {
    if (agent) send.carryRecord(chat?.chatId, to);
  };
  const answer =
    input.idempotencyKey === undefined
      ? await accept(send, input, target, caller, passRecordTo)
      : await send.claims.hold(sendStartKey(caller.key, input.idempotencyKey), () =>
          accept(send, input, target, caller, passRecordTo)
        );
  return withReply(send, answer, (input.waitSeconds ?? 0) * 1000, context);
}

/** What a send that waited says when its run had not ended in time (§9.4). */
const STILL_RUNNING = 'Still running. Read it later with runs_get.';

/** The run, once it ended inside `ms`, or `undefined` when it did not. */
function endedWithin(
  deps: DirectSendDeps,
  runId: string,
  ms: number
): Promise<TurnRun | undefined> {
  const port = deps.port();
  const ended = (run: TurnRun | undefined) => run !== undefined && ENDED.has(run.status);
  const now = port?.get(runId);
  if (!port || ended(now)) return Promise.resolve(now);
  return new Promise((resolve) => {
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, ms);
    stop = port.watch((run) => {
      if (run.id !== runId || !ended(run)) return;
      clearTimeout(timer);
      stop();
      resolve(run);
    });
  });
}

/**
 * The answer with the run's reply, when the caller asked to wait and the run
 * ended inside the wait (§4.3, §9.4). The work itself has no limit.
 */
async function withReply(
  deps: DirectSendDeps,
  answer: AgentSendAnswer,
  waitMs: number,
  context: CapabilityHandlerContext
): Promise<AgentSendAnswer> {
  if (waitMs <= 0) return answer;
  const run = await endedWithin(deps, answer.runId, waitMs);
  if (!run) return { ...answer, note: STILL_RUNNING };
  // A run cancelled before its turn has a status to give and no reply.
  if ((run.status !== 'ended' && run.status !== 'settled') || run.endedAt === null) {
    return { ...answer, status: run.status };
  }
  const reply = await replyFor(deps, { ...run, endedAt: run.endedAt }, context);
  return { ...answer, status: run.status, reply };
}

/** `agent.send`: send words to an agent directly. */
const agentSendCapability = defineCapability({
  id: 'agent.send',
  title: 'Send to an agent',
  description:
    'Send words to an agent, named by its id or `dork:agent:` reference. The server picks the ' +
    'chat: the same `conversationKey` from the same caller keeps one chat going; none starts ' +
    'a new one. Answers at once with the run; read its reply with `runs.get` (`runs_get`). ' +
    'Always send an `idempotencyKey` you make, so a retry starts nothing new. Set ' +
    '`waitSeconds` (30 is a good wait) to get the reply in the answer when the run ends ' +
    'in time; the work itself has no time limit.',
  tier: 'act',
  area: 'messages',
  approvalBindsCaller: true,
  approvalRequester: (deps, caller) => cardNameOf(caller, deps.directSendDeps),
  approvalDisplayFields: ['to', 'words', 'conversationKey'],
  input: AgentSendInputSchema,
  output: AgentSendAnswerSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/messages',
      success: 202,
      location: '/api/runs/{runId}',
      stability: 'stable',
    },
    cli: { verb: 'ask' },
    // The outside server only: an agent in a chat keeps `chat_send` (§4.7).
    mcp: { toolName: 'agent_send', servers: ['external'] },
  },
  invoke: async (deps, input, context) => sendToAgent(deps, input, context),
});

/**
 * The agent domain's direct send. Its own domain object, named `agent` as
 * `agent.pause`'s is, so the mesh domain need not import the run record.
 */
export const agentSendDomain: CapabilityDomain = {
  name: 'agent',
  capabilities: [agentSendCapability],
};
