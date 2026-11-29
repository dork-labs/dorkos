/**
 * G7's seven decisions, each asked two ways for one cell (spec `member-checks` V11, V27):
 * `today`, the owner check called as its site calls it; `member`, `memberMay` with the member
 * the gate hands that site. The rest of a site's flow is its own on both sides: the room
 * ladder's refusals (held by V7) and the search's agent branch (not a member decision) come
 * first; where `memberMay` says no, the site answers with §8.5's words. The work queue's check
 * and its wiring are one decision (`isOwner` is the wiring's).
 *
 * @module services/core/member-checks/__tests__/parity/g7-sites
 */
import type { RelayReceiptReadContext } from '@dorkos/relay';
import type { SpaceInCall } from '@dorkos/shared/permissions';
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
import { NAMED_ACTIONS, type NamedActionName, type NamedActionRow } from '../../named-actions.js';
import { capabilityContextOf, requestFactsOf, type ParityCell } from './caller-matrix.js';
import type { G7SiteName, Refusal } from './g7-answers.js';

/** Which way a decision is asked: today's check, or `memberMay`. */
export type Ask = 'today' | 'member';
type Ctx = CapabilityHandlerContext;

/** Reads the receipts visible under one store read context. */
export type ReceiptReader = (context: RelayReceiptReadContext) => unknown;

/** A thrown room or capability refusal, as its code and words. */
function refusalOf(err: unknown): Refusal {
  if (err instanceof RoomError) return { refuse: err.code, words: err.message };
  if (!(err instanceof CapabilityToolError)) throw err;
  const { code, error } = err.payload as { code: string; error: string };
  return { refuse: code, words: error };
}

/** The words §8.5 gives a named action's refusal, for a site where `memberMay` says no. */
function tableRefusal(name: NamedActionName): Refusal {
  const today = NAMED_ACTIONS.find((row) => row.name === name)?.today;
  if (!today || !('code' in today)) throw new Error(`${name} refuses nothing in §8.5.`);
  return { refuse: today.code, words: today.words };
}

/** The space, from the one builder: always one on a Mac and an agent computer. */
const space = () => spaceInCall() as SpaceInCall;

/** What a hand route hands `memberMay`: the member `memberGateForRoute` gives, and the caller facts. */
function routeContext(facts: RequestFacts, name: NamedActionName): MemberMayContext {
  const { tier, area } = NAMED_ACTIONS.find((row) => row.name === name) as NamedActionRow;
  const where = space();
  const caller = {
    ...(facts.user ? { userId: facts.user.userId } : {}),
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
  };
  if (!memberGateRuns()) return { space: where, ...caller };
  const gate = memberGate({ id: name, tier, area }, undefined, routeCaller(facts), where, () => {});
  if (!gate.allowed) throw new Error(`The member gate refused ${name} on a Mac.`);
  return { member: gate.member, space: where, ...caller };
}

/** `memberMay` alone for a hand route's named action, with no ladder in front of it. */
export function routeMemberMay(cell: ParityCell, method: string, name: NamedActionName): boolean {
  return memberMay(routeContext(requestFactsOf(cell, method), name), name);
}

/** The capability deps G7's two capabilities need: a queue that records, the real owner read. */
const capabilityDeps = (): CapabilityDeps => ({
  logger: noopLogger,
  workQueuePersonDeps: {
    service: { setAllStopped: () => {} } as never,
    agentExists: () => true,
    isOwner: (userId) => isInstallOwner({ userId }), // as work-queue-wiring.ts wires it
  },
  todoPromiseHttpDeps: {} as never,
});

/** A registry of G7's two capability domains, gated as the composed one is. */
export function g7Registry(): CapabilityRegistry {
  return composeRegistry([workQueuePersonDomain, todoPromiseHttpDomain], capabilityDeps());
}

/** A capability handler's context, with the member and space the registry's gate adds. */
function capabilityContext(r: CapabilityRegistry, id: string, input: unknown, context: Ctx) {
  const gate = r.memberGateFor(id, input, context);
  if (!gate?.allowed) throw new Error(`The member gate refused ${id} on a Mac.`);
  return { ...context, member: gate.member, space: space() } satisfies MemberMayContext;
}

/** Whether a promise read with this context shows its source chat, asked either way. */
export function promiseSource(ask: Ask, registry: CapabilityRegistry, context: Ctx): string {
  const shows =
    ask === 'today'
      ? callerIsOwner({ isOwner: (request) => request.accountOwner }, context) // todo-wiring.ts
      : memberMay(
          capabilityContext(registry, 'todos.view_promises', {}, context),
          'todos.see_promise_source'
        );
  return shows ? 'with-source' : 'no-source';
}

/** The Direct chats routes' method and the ladder access each asks. */
const DIRECT_CHAT = {
  'direct_chats.open': { method: 'POST', access: 'write' },
  'direct_chats.read': { method: 'GET', access: 'read' },
} as const;

/** A Direct chats route: the ladder's viewer, then a human owner (today) or the named action. */
function directChat(cell: ParityCell, name: keyof typeof DIRECT_CHAT, ask: Ask) {
  const { method, access } = DIRECT_CHAT[name];
  const facts = requestFactsOf(cell, method);
  let viewer: AuthorRecord;
  try {
    viewer = resolveCaller(facts, access);
  } catch (err) {
    return refusalOf(err);
  }
  if (ask === 'member')
    return memberMay(routeContext(facts, name), name) ? 'allow' : tableRefusal(name);
  return viewer.kind === 'human' && isOwnerCaller(viewer)
    ? 'allow'
    : { refuse: 'OPERATOR_ONLY', words: 'Only the person who owns DorkOS has Direct chats.' };
}

/** The search's session scope: the agent branch, else the owner (today) or the named action. */
function searchScope(cell: ParityCell, ask: Ask) {
  const facts = requestFactsOf(cell, 'GET');
  let caller: AuthorRecord;
  try {
    caller = resolveCaller(facts, 'read');
  } catch (err) {
    return refusalOf(err);
  }
  if (presentsAgentIdentity(facts)) return 'agent-sessions';
  const every =
    ask === 'today'
      ? isOwnerRecord(caller, readOwnerAccount()?.id ?? null)
      : memberMay(routeContext(facts, 'search.all_sessions'), 'search.all_sessions');
  return every ? 'every-session' : 'no-session';
}

/** The search's refusal wording: `isOwnerCaller` over the caller resolved, or the named action. */
function searchWording(cell: ParityCell, ask: Ask) {
  if (ask === 'member') {
    return routeMemberMay(cell, 'GET', 'rooms.see_error_detail') ? 'fuller' : 'plain';
  }
  let caller: AuthorRecord | undefined;
  try {
    caller = resolveCaller(requestFactsOf(cell, 'GET'), 'read');
  } catch {
    caller = undefined;
  }
  return isOwnerCaller(caller) ? 'fuller' : 'plain';
}

/** The receipt route up to the store; `installOwnerUserId` is the owner's id, or the caller's if allowed. */
function receipts(cell: ParityCell, ask: Ask, read: ReceiptReader) {
  const facts = requestFactsOf(cell, 'GET');
  const enabled = credentialGated(facts);
  const userId = facts.user?.userId;
  if (enabled && !userId) return { refuse: 'AUTH_REQUIRED', words: 'Unauthorized' };
  if (!enabled || !userId) return read({ loginEnabled: false });
  const name = 'relay.see_all_receipts';
  const installOwnerUserId =
    ask === 'today'
      ? (readOwnerAccount()?.id ?? null)
      : memberMay(routeContext(facts, name), name)
        ? userId
        : null;
  return read({ loginEnabled: true, userId, installOwnerUserId });
}

/** The work queue's owner-only doors: `assertOwner` in the real capability, or the named action. */
async function workQueue(cell: ParityCell, ask: Ask, registry: CapabilityRegistry) {
  const context = capabilityContextOf(cell, 'PUT');
  const input = { stopped: true };
  if (ask === 'member') {
    const ctx = capabilityContext(registry, 'work-queue.stop_all', input, context);
    const name = 'work_queue.owner_action';
    return memberMay(ctx, name) ? 'allow' : tableRefusal(name);
  }
  try {
    await workQueueStopAllCapability.invoke(capabilityDeps(), input, context);
    return 'allow';
  } catch (err) {
    return refusalOf(err);
  }
}

/** What a site needs beyond the cell: the G7 registry and a receipt reader. */
export interface SiteWorld {
  readonly registry: CapabilityRegistry;
  readonly read: ReceiptReader;
}

/** Ask one of G7's decisions for a cell, today or through `memberMay`. */
export async function askSite(
  site: G7SiteName,
  cell: ParityCell,
  ask: Ask,
  world: SiteWorld
): Promise<unknown> {
  switch (site) {
    case 'work_queue.owner_action':
      return workQueue(cell, ask, world.registry);
    case 'direct_chats.open':
    case 'direct_chats.read':
      return directChat(cell, site, ask);
    case 'search.all_sessions':
      return searchScope(cell, ask);
    case 'rooms.see_error_detail':
      return searchWording(cell, ask);
    case 'relay.see_all_receipts':
      return receipts(cell, ask, world.read);
    case 'todos.see_promise_source':
      return promiseSource(ask, world.registry, capabilityContextOf(cell, 'GET'));
  }
}
