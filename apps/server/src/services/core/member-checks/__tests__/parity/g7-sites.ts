/**
 * G7's sites, each asked two ways for one parity cell (spec `member-checks` V11, V27):
 * today's owner check, called the way its site calls it, over the real stores; and
 * `memberMay` with the member the gate hands that site, from the real private-space
 * directory. The rest of each site's flow stays as the site has it: the room ladder's own
 * refusals (`resolveCaller`, held cell for cell by V7) and the agent branch of the search,
 * which is not a member decision, come first on both sides. Where `memberMay` says no, the
 * site answers with the words §8.5's table gives it (`named-actions.ts`).
 *
 * G7's nine sites are seven decisions: the work queue's check and its wiring are one
 * (`isOwner` is the wiring's `isInstallOwner`), and the search's line asks two.
 *
 * @module services/core/member-checks/__tests__/parity/g7-sites
 */
import type { RelayReceiptReadContext } from '@dorkos/relay';
import { noopLogger } from '@dorkos/shared/logger';
import type { RequestFacts } from '../../../../../http/request-facts.js';
import { routeCaller } from '../../../../../http/member-gate.js';
import { presentsAgentIdentity } from '../../../../../lib/http/agent-identity-header.js';
import { resolveCaller } from '../../../../../routes/room-caller.js';
import { isOwnerCaller } from '../../../../../routes/room-error-response.js';
import { isOwnerRecord } from '../../../../rooms/author-registry.js';
import { RoomError, type AuthorRecord } from '../../../../rooms/index.js';
import { callerIsOwner, todoPromiseHttpDomain } from '../../../../todos/todo-http-capabilities.js';
import {
  workQueuePersonDomain,
  workQueueStopAllCapability,
} from '../../../../work-queue/work-queue-person-capabilities.js';
import { memberGateRuns } from '../../../agent-computer/hub-owned.js';
import { readOwnerAccount } from '../../../auth/index.js';
import { credentialGated } from '../../../auth/gate-policy.js';
import { isInstallOwner } from '../../../auth/install-owner.js';
import {
  composeRegistry,
  spaceInCall,
  type CapabilityDeps,
  type CapabilityHandlerContext,
  type CapabilityRegistry,
} from '../../../capabilities/index.js';
import { CapabilityToolError } from '../../../capabilities/capability-definition.js';
import { memberGate, memberMay, type MemberMayContext } from '../../member-gate.js';
import { NAMED_ACTIONS, type NamedActionName } from '../../named-actions.js';
import { capabilityContextOf, requestFactsOf, type ParityCell } from './caller-matrix.js';
import type {
  Gate,
  PromiseSource,
  ReceiptsSeen,
  Refusal,
  SessionScope,
  Wording,
} from './g7-answers.js';

/** A thrown room or capability refusal, as its code and words. */
function refusalOf(err: unknown): Refusal {
  if (err instanceof RoomError) return { refuse: err.code, words: err.message };
  if (err instanceof CapabilityToolError) {
    const { code, error } = err.payload as { code: string; error: string };
    return { refuse: code, words: error };
  }
  throw err;
}

/** The words §8.5 gives a named action's refusal, for a site where `memberMay` says no. */
function tableRefusal(name: NamedActionName): Refusal {
  const today = NAMED_ACTIONS.find((row) => row.name === name)?.today;
  if (!today || !('code' in today)) throw new Error(`${name} refuses nothing in §8.5.`);
  return { refuse: today.code, words: today.words };
}

/** The space, from the one builder; always a private space on a Mac. */
function space() {
  const built = spaceInCall();
  if (!built) throw new Error('No space in the call.');
  return built;
}

/**
 * What a hand route's handler would hand `memberMay`: the member `memberGateForRoute`
 * gives (the route door's caller from the request's facts, the space from the one builder,
 * the named action's own tier and area) and the request's caller facts. On a Mac the gate
 * refuses no one, so a refusal here is a broken world; on an agent computer it does not run.
 */
function routeContext(facts: RequestFacts, name: NamedActionName): MemberMayContext {
  const row = NAMED_ACTIONS.find((candidate) => candidate.name === name);
  if (!row) throw new Error(`No named action ${name}.`);
  const where = space();
  const callerFacts = {
    ...(facts.user ? { userId: facts.user.userId } : {}),
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
  };
  // On an agent computer the gate does not run, and there is no member to hand on.
  if (!memberGateRuns()) return { space: where, ...callerFacts };
  const action = { id: name, tier: row.tier, area: row.area };
  const gate = memberGate(action, undefined, routeCaller(facts), where, () => {
    throw new Error(`The member gate refused ${name} on a Mac.`);
  });
  if (!gate.allowed) throw new Error(`The member gate refused ${name} on a Mac.`);
  return { member: gate.member, space: where, ...callerFacts };
}

/** The capability deps the two G7 capabilities need: a queue that records, the real owner read. */
function capabilityDeps(): CapabilityDeps {
  return {
    logger: noopLogger,
    workQueuePersonDeps: {
      service: { setAllStopped: () => {} } as never,
      agentExists: () => true,
      // As `work-queue-wiring.ts` wires it.
      isOwner: (userId) => isInstallOwner({ userId }),
    },
    todoPromiseHttpDeps: {} as never,
  };
}

/** A registry of the two G7 capability domains, gated as the composed one is. */
export function g7Registry(): CapabilityRegistry {
  return composeRegistry([workQueuePersonDomain, todoPromiseHttpDomain], capabilityDeps());
}

/**
 * What a capability handler would hand `memberMay`: its context, with the member and the
 * space the registry's gate (`memberGateFor`, the same gate `invoke` runs) adds.
 */
function capabilityContext(
  registry: CapabilityRegistry,
  id: string,
  input: unknown,
  context: CapabilityHandlerContext
): MemberMayContext {
  const gate = registry.memberGateFor(id, input, context);
  if (!gate?.allowed) throw new Error(`The member gate refused ${id} on a Mac.`);
  return { ...context, member: gate.member, space: space() };
}

/** The work queue's owner-only doors, today: `assertOwner` inside the real capability. */
export async function workQueueToday(cell: ParityCell): Promise<Gate> {
  try {
    await workQueueStopAllCapability.invoke(
      capabilityDeps(),
      { stopped: true },
      capabilityContextOf(cell, 'PUT')
    );
    return 'allow';
  } catch (err) {
    return refusalOf(err);
  }
}

/** The work queue's owner-only doors, asking `work_queue.owner_action`. */
export function workQueueMember(registry: CapabilityRegistry, cell: ParityCell): Gate {
  const context = capabilityContextOf(cell, 'PUT');
  const ctx = capabilityContext(registry, 'work-queue.stop_all', { stopped: true }, context);
  return memberMay(ctx, 'work_queue.owner_action')
    ? 'allow'
    : tableRefusal('work_queue.owner_action');
}

/** The Direct chats routes' access: a change for the open, a read for the session lookup. */
const DIRECT_CHAT = {
  'direct_chats.open': { method: 'POST', access: 'write' },
  'direct_chats.read': { method: 'GET', access: 'read' },
} as const;

/** A Direct chats route, today: the ladder's viewer, then a human that `isOwnerCaller` holds. */
export function directChatToday(cell: ParityCell, name: keyof typeof DIRECT_CHAT): Gate {
  const { method, access } = DIRECT_CHAT[name];
  let viewer: AuthorRecord;
  try {
    viewer = resolveCaller(requestFactsOf(cell, method), access);
  } catch (err) {
    return refusalOf(err);
  }
  if (viewer.kind !== 'human' || !isOwnerCaller(viewer)) {
    return { refuse: 'OPERATOR_ONLY', words: 'Only the person who owns DorkOS has Direct chats.' };
  }
  return 'allow';
}

/** A Direct chats route, asking its named action after the ladder the route keeps. */
export function directChatMember(cell: ParityCell, name: keyof typeof DIRECT_CHAT): Gate {
  const { method, access } = DIRECT_CHAT[name];
  const facts = requestFactsOf(cell, method);
  try {
    resolveCaller(facts, access);
  } catch (err) {
    return refusalOf(err);
  }
  return memberMay(routeContext(facts, name), name) ? 'allow' : tableRefusal(name);
}

/** Whether the room ladder refuses this cell on a route, before any owner check. */
export function ladderRefuses(cell: ParityCell, method: string, access: 'read' | 'write'): boolean {
  try {
    resolveCaller(requestFactsOf(cell, method), access);
    return false;
  } catch (err) {
    refusalOf(err);
    return true;
  }
}

/** `memberMay` alone for a hand route's named action, with no ladder in front of it. */
export function routeMemberMay(cell: ParityCell, method: string, name: NamedActionName): boolean {
  return memberMay(routeContext(requestFactsOf(cell, method), name), name);
}

/** The search's session scope, today: the agent branch, else `isOwnerRecord` over the owner read. */
export function searchScopeToday(cell: ParityCell): SessionScope {
  const facts = requestFactsOf(cell, 'GET');
  let caller: AuthorRecord;
  try {
    caller = resolveCaller(facts, 'read');
  } catch (err) {
    return refusalOf(err);
  }
  if (presentsAgentIdentity(facts)) return 'agent-sessions';
  return isOwnerRecord(caller, readOwnerAccount()?.id ?? null) ? 'every-session' : 'no-session';
}

/** The search's session scope, asking `search.all_sessions` where the owner decision is. */
export function searchScopeMember(cell: ParityCell): SessionScope {
  const facts = requestFactsOf(cell, 'GET');
  try {
    resolveCaller(facts, 'read');
  } catch (err) {
    return refusalOf(err);
  }
  if (presentsAgentIdentity(facts)) return 'agent-sessions';
  return memberMay(routeContext(facts, 'search.all_sessions'), 'search.all_sessions')
    ? 'every-session'
    : 'no-session';
}

/** The search's refusal wording, today: `isOwnerCaller` over the caller resolved, if any. */
export function searchWordingToday(cell: ParityCell): Wording {
  let caller: AuthorRecord | undefined;
  try {
    caller = resolveCaller(requestFactsOf(cell, 'GET'), 'read');
  } catch {
    caller = undefined;
  }
  return isOwnerCaller(caller) ? 'fuller' : 'plain';
}

/** The search's refusal wording, asking `rooms.see_error_detail`. */
export function searchWordingMember(cell: ParityCell): Wording {
  return routeMemberMay(cell, 'GET', 'rooms.see_error_detail') ? 'fuller' : 'plain';
}

/** Reads the receipts visible under one store read context. */
export type ReceiptReader = (context: RelayReceiptReadContext) => ReceiptsSeen;

/** The receipt route's own 401, before any receipt is read (`authRequiredBody`). */
const AUTH_REQUIRED: Refusal = { refuse: 'AUTH_REQUIRED', words: 'Unauthorized' };

/**
 * The delivery receipt route's read, up to the store: login on (the gate asked for a
 * credential) needs a verified account, then the store reads with `installOwnerUserId`.
 *
 * @param installOwner - What the route passes as `installOwnerUserId` for this caller.
 */
function receiptsRead(
  cell: ParityCell,
  read: ReceiptReader,
  installOwner: (facts: RequestFacts, userId: string) => string | null
): ReceiptsSeen {
  const facts = requestFactsOf(cell, 'GET');
  const enabled = credentialGated(facts);
  const userId = facts.user?.userId ?? null;
  if (enabled && !userId) return AUTH_REQUIRED;
  return read(
    enabled && userId
      ? { loginEnabled: true, userId, installOwnerUserId: installOwner(facts, userId) }
      : { loginEnabled: false }
  );
}

/** The receipts a caller sees today: the owner's id passed as `installOwnerUserId`. */
export function receiptsToday(cell: ParityCell, read: ReceiptReader): ReceiptsSeen {
  return receiptsRead(cell, read, () => readOwnerAccount()?.id ?? null);
}

/** The receipts a caller sees asking `relay.see_all_receipts`: its own id when allowed, else none. */
export function receiptsMember(cell: ParityCell, read: ReceiptReader): ReceiptsSeen {
  return receiptsRead(cell, read, (facts, userId) =>
    memberMay(routeContext(facts, 'relay.see_all_receipts'), 'relay.see_all_receipts')
      ? userId
      : null
  );
}

/** As `todo-wiring.ts` wires the promise read's owner check. */
const TODO_OWNER = { isOwner: (request: { accountOwner: boolean }) => request.accountOwner };

/** Whether a promise read with this context shows its source chat, today: `callerIsOwner`. */
export function promiseSourceTodayOf(context: CapabilityHandlerContext): PromiseSource {
  return callerIsOwner(TODO_OWNER, context) ? 'with-source' : 'no-source';
}

/** Whether a promise read with this context shows its source chat, asking `todos.see_promise_source`. */
export function promiseSourceMemberOf(
  registry: CapabilityRegistry,
  context: CapabilityHandlerContext
): PromiseSource {
  const ctx = capabilityContext(registry, 'todos.view_promises', {}, context);
  return memberMay(ctx, 'todos.see_promise_source') ? 'with-source' : 'no-source';
}

/** {@link promiseSourceTodayOf} for a cell. */
export function promiseSourceToday(cell: ParityCell): PromiseSource {
  return promiseSourceTodayOf(capabilityContextOf(cell, 'GET'));
}

/** {@link promiseSourceMemberOf} for a cell. */
export function promiseSourceMember(registry: CapabilityRegistry, cell: ParityCell): PromiseSource {
  return promiseSourceMemberOf(registry, capabilityContextOf(cell, 'GET'));
}
