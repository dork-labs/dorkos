/**
 * What the owner's connected-app rows say of one call, asked before every other rule of the
 * permission gate.
 *
 * With nothing saved for the call, or an Allowed that doesn't count for this caller, the answer is
 * `today` and the gate decides as it always did. A saved Blocked or Ask holds
 * for every caller an agent's permissions govern, in every turn and at every level.
 *
 * An Allowed counts only for an agent DorkOS can name, in a turn it recorded that no key below Full
 * autonomy is behind, in a chat holding no words from outside the team. One saved for everyone
 * counts only for an agent the owner made. A high-risk action also needs network access closed, or
 * a chat set to Full, as its cancel window always did (`connectors/execution/destructive-hold-window.ts`).
 *
 * @module services/core/prompts/app-row-decision
 */
import {
  appCallAnswer,
  highRiskAppActionsWait,
  type AgentPermissions,
  type AppCallAnswer,
  type AppRowChoice,
  type AppRowKind,
  type PermissionConfigInput,
} from '@dorkos/shared/permissions';
import { logger } from '../../../lib/logger.js';
import { HandedOnCalls } from './handed-on-calls.js';
import {
  chatKeyLimit,
  choseFullAutonomy,
  keptGateHolds,
  lastTurnLevelOf,
  ownerMadeAgentAt,
  wholeChatIsClean,
} from './turn-facts.js';

/** The calling agent, as far as a row's answer needs it. */
interface RowAgent {
  /** The agent's home. */
  readonly agentPath: string;
  /** Its name, for the notice of a wait. */
  readonly displayName?: string;
  /** Set when its access was taken away or ran out. */
  readonly inactive?: string;
}

/** Where a decision reads the saved choices from: the permission gate's own sources. */
export interface SavedChoices {
  /** The install's live `permissions` section. */
  readConfig: () => PermissionConfigInput;
  /** One agent's own choices, read fresh. */
  readAgentPermissions: (agentPath: string) => Promise<AgentPermissions | undefined>;
}

/** What a decision reads of the server beyond the turn, wired at boot. */
export interface AppRowServerFacts {
  /** An agent by its home, as the store has it now. */
  describeAgent: (agentPath: string) => Promise<RowAgent | undefined>;
  /** Whether devices on the network are let in over plain `http`. */
  networkOpen: () => boolean;
}

/** Before boot no agent can be named and the network counts as open, so no Allowed counts. */
const UNWIRED: AppRowServerFacts = {
  describeAgent: async () => undefined,
  networkOpen: () => true,
};

/** Calls a runtime's own gate showed no card for, because a row decided them. */
const handedOn = new HandedOnCalls();

let server = UNWIRED;

/**
 * Wire what a decision reads of the server. Called once at boot; `undefined` drops it.
 *
 * @param next - The live server's answers.
 */
export function setAppRowServerFacts(next: AppRowServerFacts | undefined): void {
  server = next ?? UNWIRED;
  handedOn.clear();
}

/** Which rows a connected-app call follows, as its preflight sorted it. */
export interface AppRowFacts {
  /** The connected account the authorization resolved. */
  readonly connectionId: string;
  /** The rows it follows; more than one when nothing settles which. */
  readonly rows: readonly AppRowKind[];
  /** Whether it costs money, so it follows the spending row too. */
  readonly paid: boolean;
  /** The binding's digest: the same call at a runtime's gate and at DorkOS's. */
  readonly digest: string;
}

/** One call, as a gate holds it. */
export interface AppRowCall {
  /** The rows the call follows; absent for anything but a connected-app call. */
  readonly appRows?: AppRowFacts;
  /** The calling agent, when the surface named one. */
  readonly identity?: RowAgent;
  /** The calling chat, when the surface verified one. */
  readonly sessionId?: string;
  /** The turn a turn-bound runtime principal names. */
  readonly principalTurn?: { readonly sessionId: string; readonly agentPath: string };
  /** The stored class of the action; `destructive` is the high-risk one. */
  readonly sameSource?: { readonly classification: 'read' | 'write' | 'destructive' };
}

/** What the saved rows decide for one call. */
export type AppRowDecision =
  | { readonly outcome: 'today' }
  | { readonly outcome: 'unreadable' }
  | { readonly outcome: 'blocked' | 'ask'; readonly by: AppRowChoice }
  | {
      readonly outcome: 'allowed';
      readonly by: readonly AppRowChoice[];
      /** The agent it counts for. */
      readonly agent: RowAgent;
      /** Whether it waits 60 seconds first, where anyone can cancel it. */
      readonly waits: boolean;
    };

const TODAY: AppRowDecision = { outcome: 'today' };

/** Whether a call can't be taken back, or reaches others at high risk. */
function highRisk(facts: AppRowCall): boolean {
  return facts.sameSource?.classification === 'destructive';
}

/**
 * The calling agent: the one the surface named, or the one the turn's principal does. `home` is
 * where its own choices are, known even when DorkOS can't name the agent now.
 */
async function agentOf(
  call: AppRowCall,
  fresh: boolean
): Promise<{ identity: RowAgent | undefined; home: string | undefined }> {
  const named = fresh ? undefined : call.identity;
  const home = call.principalTurn?.agentPath ?? call.identity?.agentPath;
  const identity = named ?? (home ? await server.describeAgent(home) : undefined);
  return { identity, home: identity?.agentPath ?? home };
}

/** What an agent switched off still holds: its Blocked and Ask, so its Allowed hides nobody else's. */
function withoutAllowed(own: AgentPermissions): AgentPermissions {
  const kept = Object.entries(own.actions ?? {}).filter(([, state]) => state !== 'allowed');
  return { ...own, actions: Object.fromEntries(kept) };
}

/** Whether a saved Allowed counts for this caller, now. */
function allowCounts(call: AppRowCall, identity: RowAgent, by: readonly AppRowChoice[]): boolean {
  if (identity.inactive) return false;
  const homes = [identity.agentPath, call.principalTurn?.agentPath].filter(
    (home) => home !== undefined
  );
  if (by.some((choice) => choice.savedFor === 'everyone') && !homes.every(ownerMadeAgentAt)) {
    return false;
  }
  const chats = [...new Set([call.sessionId, call.principalTurn?.sessionId])].filter(
    (chat): chat is string => chat !== undefined && chat !== ''
  );
  if (chats.length === 0) return false;
  const vouchedFor = chats.every(
    (chat) =>
      lastTurnLevelOf(chat) !== undefined &&
      chatKeyLimit(chat) === undefined &&
      !keptGateHolds(chat, identity.agentPath) &&
      wholeChatIsClean(chat, identity.agentPath)
  );
  if (!vouchedFor) return false;
  return !highRisk(call) || !server.networkOpen() || chats.some((chat) => choseFullAutonomy(chat));
}

/**
 * What the saved rows decide for one call, read fresh.
 *
 * @param call - The call, with what its preflight read.
 * @param saved - Where the saved choices are read from.
 * @param fresh - Look the agent up again even when the surface named it, as the check at the end of
 *   a wait does: one switched off meanwhile must be seen.
 */
export async function appRowDecision(
  call: AppRowCall,
  saved: SavedChoices,
  fresh = false
): Promise<AppRowDecision> {
  const facts = call.appRows;
  if (!facts) return TODAY;
  let config: PermissionConfigInput;
  let answer: AppCallAnswer;
  let identity: RowAgent | undefined;
  try {
    config = saved.readConfig();
    const caller = await agentOf(call, fresh);
    identity = caller.identity;
    const own = caller.home ? await saved.readAgentPermissions(caller.home) : undefined;
    const agent = own && (!identity || identity.inactive) ? withoutAllowed(own) : own;
    answer = appCallAnswer(
      { config, ...(agent ? { agent } : {}), account: facts.connectionId },
      facts
    );
  } catch (err) {
    // A Blocked nobody can read may be there, so nothing runs.
    logger.error('[capabilities] connected-app permissions could not be read; refusing the call', {
      err: err instanceof Error ? err.message : String(err),
    });
    return { outcome: 'unreadable' };
  }
  if (answer.state === 'unsaved') return TODAY;
  if (answer.state !== 'allowed') return { outcome: answer.state, by: answer.by };
  if (!identity || !allowCounts(call, identity, answer.by)) return TODAY;
  return {
    outcome: 'allowed',
    by: answer.by,
    agent: identity,
    waits: highRisk(call) && highRiskAppActionsWait(config),
  };
}

/** The chat a call runs in, as both gates name it. */
function chatOf(call: AppRowCall): string | undefined {
  return call.principalTurn?.sessionId ?? call.sessionId;
}

/**
 * Whether a runtime's own gate may leave this call to DorkOS's, because a saved row decides it. One
 * that does is kept in mind, so DorkOS's gate asks if the row no longer decides by then.
 *
 * @param call - The call, with what its preflight read.
 * @param saved - Where the saved choices are read from.
 */
export async function appRowTakesCall(call: AppRowCall, saved: SavedChoices): Promise<boolean> {
  if (!call.appRows || (await appRowDecision(call, saved)).outcome === 'today') return false;
  handedOn.note(call.appRows.digest, chatOf(call));
  return true;
}

/**
 * Take a call DorkOS's gate is deciding off the handed-on ones.
 *
 * @param call - The call.
 * @returns Whether a call of this turn was still waiting for DorkOS to decide it.
 */
export function takeHandedOnRowCall(call: AppRowCall): boolean {
  if (!call.appRows) return false;
  const waiting = handedOn.any(chatOf(call));
  handedOn.settle(call.appRows.digest, chatOf(call));
  return waiting;
}
