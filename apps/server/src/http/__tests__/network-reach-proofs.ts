/**
 * Where each moved route proves its handler still keeps a network rule its hand
 * route had (Security t2d term 2, DOR-4978): for every rule a `handler-rules`
 * row of `../hand-routes/network-reach.baseline.json` names, a test on the
 * capability's own REST path and one on `/invoke` that a network caller is still
 * refused. `network-reach-census.test.ts` fails a moved row with a rule and no
 * proof here, and a proof whose file or test title is missing.
 *
 * A network batch adds its routes here in the same change that moves them.
 *
 * @module http/__tests__/network-reach-proofs
 */

import { lexWithoutComments } from '../../../../../scripts/lib/code-only.mjs';

/** A network rule a `handler-rules` handler keeps from its hand route. */
export type NetworkHandlerRule =
  | 'no-raise'
  | 'no-yes'
  | 'no-standing-yes'
  | 'turn-limit'
  | 'no-reason-on-held-deny'
  /** A network sign-in may sign out only itself, never another device's. */
  | 'own-sign-out-only'
  /**
   * From the network, only the owner's own sign-in on a device they let run
   * agents, and only a write that lowers or keeps power (DOR-4977).
   */
  | 'owner-lowers'
  /** Over plain `http` from the network, an agent may not be renamed (DOR-3172). */
  | 'no-plain-agent-rename';

/**
 * What a moved route must prove: each rule its row keeps, and for a `no-yes`
 * row also `deny-runs`, that a no from the network still runs.
 */
export type NetworkProofKey = NetworkHandlerRule | 'deny-runs';

/**
 * The proofs a row's rules require.
 *
 * @param rules - The row's rules.
 */
export function requiredProofs(rules: readonly (NetworkHandlerRule | 'none')[]): NetworkProofKey[] {
  const kept = rules.filter((rule): rule is NetworkHandlerRule => rule !== 'none');
  return kept.includes('no-yes') ? [...kept, 'deny-runs'] : kept;
}

/** The two tests that prove one rule on a moved route. */
export interface NetworkRuleProof {
  /** The test file, relative to `apps/server/src`. */
  readonly file: string;
  /** The title of the test that is refused from the network on the REST path. */
  readonly rest: string;
  /** The title of the test that is refused from the network on `/invoke`. */
  readonly invoke: string;
}

/** A waiting message reworded from the network runs at the default level at most. */
const REWORDED_FROM_THE_NETWORK: NetworkRuleProof = {
  file: 'routes/__tests__/network-chat-turns.test.ts',
  rest: 'is held once somebody on the network rewords it',
  invoke: 'is held once somebody on the network rewords it on /invoke',
};

/** Letting more people or posts wake the owner's agents is held behind the front door. */
const MORE_POWER_IN_A_SPACE: NetworkRuleProof = {
  file: 'routes/__tests__/space-owner-setting-writes.test.ts',
  rest: 'from another device on the network: more power is refused, nothing held or saved',
  invoke: 'by id from the network: more power is refused, nothing held or saved',
};

/** The proofs, by the baseline's route key (`METHOD /path`), then by {@link requiredProofs}. */
export const NETWORK_REACH_PROOFS: Readonly<
  Record<string, Readonly<Partial<Record<NetworkProofKey, NetworkRuleProof>>>>
> = {
  // The preset and the defaults keep no-raise in their hold's `when` (DOR-4978).
  'PUT /api/permissions/preset': {
    'no-raise': {
      file: 'routes/__tests__/permissions-network.test.ts',
      rest: 'refuses Trusted, and Careful that brings agents along',
      invoke: 'refuses Trusted from the network on /invoke',
    },
  },
  // Turning credits on is held behind the front door, which the network never reaches (DOR-4978).
  'PUT /api/cloud/credits/default': {
    'no-raise': {
      file: 'routes/__tests__/credits-default.test.ts',
      rest: 'refuses turning credits on from the network',
      invoke: 'refuses turning credits on from the network on /invoke',
    },
  },
  // What wakes the owner's agents in a space (DOR-4978).
  'PUT /api/community-connections/:ref/wake-agents-from': { 'no-raise': MORE_POWER_IN_A_SPACE },
  'PUT /api/community-connections/:ref/answer-in': { 'no-raise': MORE_POWER_IN_A_SPACE },
  'PATCH /api/config': {
    'no-raise': {
      file: 'routes/__tests__/config/config.remote-access.test.ts',
      rest: 'refuses a looser one, for everyone or for one runtime, and changes nothing',
      invoke: 'refuses a looser one from the network on /invoke, and changes nothing',
    },
  },
  // Sending a chat a message starts a turn (DOR-4978).
  'POST /api/sessions/:id/messages': {
    'turn-limit': {
      file: 'routes/__tests__/network-chat-turns.test.ts',
      rest: 'holds the turn to the runtime default, so a Full autonomy agent asks before Bash',
      invoke: 'holds the turn to the runtime default on /invoke',
    },
  },
  // Changing what waits on a chat (DOR-4978): words from the network run at the default level at
  // most, and an agent whose turns the network holds takes nothing off.
  'PATCH /api/sessions/:id/queue/:messageId': {
    'turn-limit': REWORDED_FROM_THE_NETWORK,
    'no-raise': REWORDED_FROM_THE_NETWORK,
  },
  'DELETE /api/sessions/:id/queue/:messageId': {
    'turn-limit': {
      file: 'routes/__tests__/session-queue-callers.test.ts',
      rest: 'refuses an agent whose turns the network holds a removal on the REST path',
      invoke: 'refuses an agent whose turns the network holds a removal on /invoke',
    },
  },
  // A person's answer to an approval (DOR-5542).
  'POST /api/approvals/:id/decision': {
    'no-yes': {
      file: 'routes/__tests__/approval-answer-doors.test.ts',
      rest: 'refuses a yes on the REST path',
      invoke: 'refuses a yes on /invoke',
    },
    'no-reason-on-held-deny': {
      file: 'routes/__tests__/approval-answer-doors.test.ts',
      rest: 'refuses a no that carries words on the REST path',
      invoke: 'refuses a no that carries words on /invoke',
    },
    'deny-runs': {
      file: 'routes/__tests__/approval-answer-doors.test.ts',
      rest: 'takes a plain no on the REST path',
      invoke: 'takes a plain no on /invoke',
    },
  },
  // Answering a chat, and a click on a widget, which starts a turn (DOR-4978).
  'POST /api/sessions/:id/answers': {
    'no-yes': {
      file: 'routes/__tests__/session-answer-doors.test.ts',
      rest: 'refuses a yes on the REST path',
      invoke: 'refuses a yes on /invoke',
    },
    'no-standing-yes': {
      file: 'routes/__tests__/session-answer-doors.test.ts',
      rest: 'refuses an always allow on the REST path',
      invoke: 'refuses an always allow on /invoke',
    },
    'turn-limit': {
      file: 'routes/__tests__/session-answer-doors.test.ts',
      rest: 'refuses typed words into a turn above the default on the REST path',
      invoke: 'refuses typed words into a turn above the default on /invoke',
    },
    'no-reason-on-held-deny': {
      file: 'routes/__tests__/session-answer-doors.test.ts',
      rest: 'refuses a no that carries words on the REST path',
      invoke: 'refuses a no that carries words on /invoke',
    },
    'deny-runs': {
      file: 'routes/__tests__/session-answer-doors.test.ts',
      rest: 'takes a plain no on the REST path',
      invoke: 'takes a plain no on /invoke',
    },
  },
  'POST /api/sessions/:id/ui-action': {
    'turn-limit': {
      file: 'routes/__tests__/network-chat-turns.test.ts',
      rest: 'holds a widget action from the network to the runtime default',
      invoke: 'holds a widget action from the network to the runtime default on /invoke',
    },
  },
  'PATCH /api/sessions/:id': {
    'no-raise': {
      file: 'routes/__tests__/chat-settings-door.test.ts',
      rest: 'refuses a higher mode for a chat from the network on the REST path',
      invoke: 'refuses a higher mode for a chat from the network on /invoke',
    },
  },
  'PATCH /api/permissions/defaults': {
    'no-raise': {
      file: 'routes/__tests__/permissions-network.test.ts',
      rest: 'takes a tighter area, and refuses loosening it back or removing the change',
      invoke: 'refuses loosening an area from the network on /invoke',
    },
  },
  'POST /api/connectors/connections/:connectionId/pause': {
    'owner-lowers': {
      file: 'routes/__tests__/connection-network-lowering.test.ts',
      rest: 'refuses a pause from a held device on the REST path',
      invoke: 'refuses a pause from a held device on /invoke',
    },
  },
  'DELETE /api/connectors/connections/:connectionId/events/subscriptions/:subscriptionId': {
    'owner-lowers': {
      file: 'routes/__tests__/connection-network-lowering.test.ts',
      rest: 'refuses removing an app’s updates from a held device on the REST path',
      invoke: 'refuses removing an app’s updates from a held device on /invoke',
    },
  },
  'PUT /api/connectors/connections/:connectionId/writes-back': {
    'owner-lowers': {
      file: 'routes/__tests__/connection-network-lowering.test.ts',
      rest: 'refuses turning writes back off from a held device on the REST path',
      invoke:
        'refuses turning writes back off from a held device on /invoke, and runs it from an allowed one',
    },
  },
  // Going on with a chat keeps the runtime's-default bound on a held caller's turn (DOR-4978).
  'POST /api/sessions/:id/continue': {
    'turn-limit': {
      file: 'routes/__tests__/session-continue.test.ts',
      rest: 'holds the continuing turn to the runtime default when asked from the network',
      invoke: 'holds the continuing turn from the network on /invoke',
    },
  },
  // Posting and replying keep the caller's own turn bound, and a handle its encrypted line (DOR-4978).
  'POST /api/rooms/:id/entries': {
    'turn-limit': {
      file: 'routes/__tests__/room-talk-mount.test.ts',
      rest: 'holds a post from the network on the REST path',
      invoke: 'holds a post from the network on /invoke',
    },
  },
  'POST /api/rooms/:id/threads': {
    'turn-limit': {
      file: 'routes/__tests__/room-talk-mount.test.ts',
      rest: 'holds a reply from the network on the REST path',
      invoke: 'holds a reply from the network on /invoke',
    },
  },
  'PATCH /api/rooms/authors/:authorId/handle': {
    'no-plain-agent-rename': {
      file: 'routes/__tests__/room-talk-mount.test.ts',
      rest: 'refuses renaming an agent from the network in the clear on the REST path',
      invoke: 'refuses renaming an agent from the network in the clear on /invoke',
    },
  },
  // A person's answers to a mini app (DOR-4978).
  'POST /api/extension-decisions/:id/action': {
    'no-yes': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'refuses a yes to a decision from the network on the REST path',
      invoke: 'refuses a yes to a decision from the network on /invoke',
    },
    'deny-runs': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'takes a no to a decision from the network on the REST path',
      invoke: 'takes a no to a decision from the network on /invoke',
    },
  },
  'POST /api/extension-decisions/:id/offer': {
    'no-yes': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'refuses accepting an offer from the network on the REST path',
      invoke: 'refuses accepting an offer from the network on /invoke',
    },
    'no-standing-yes': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'refuses accepting an offer from the network on the REST path',
      invoke: 'refuses accepting an offer from the network on /invoke',
    },
    'deny-runs': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'takes a dismissed offer from the network on the REST path',
      invoke: 'takes a dismissed offer from the network on /invoke',
    },
  },
  'POST /api/extensions/:id/decisions/:decisionId/action': {
    'no-yes': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'refuses a yes in the mini app from the network on the REST path',
      invoke: 'refuses a yes in the mini app from the network on /invoke',
    },
    'deny-runs': {
      file: 'routes/__tests__/extension-decision-network.test.ts',
      rest: 'takes a no in the mini app from the network on the REST path',
      invoke: 'takes a no in the mini app from the network on /invoke',
    },
  },
  // What a mini app sends or starts for the person. All three answer on their paths alone.
  'POST /api/extensions/:id/forward': {
    'turn-limit': {
      file: 'routes/__tests__/mini-app-calls-network.test.ts',
      rest: 'holds a forward on its own path from the network to the runtime default',
      invoke: 'answers a forward by id from the network as an id nobody has, and sends nothing',
    },
  },
  'POST /api/extensions/:id/rooms/:roomId/threads/:entryId/replies': {
    'turn-limit': {
      file: 'routes/__tests__/mini-app-calls-network.test.ts',
      rest: 'holds a reply on its own path from the network to the runtime default',
      invoke: 'answers a reply by id from the network as an id nobody has, and posts nothing',
    },
  },
  'POST /api/extensions/:id/start-work': {
    'turn-limit': {
      file: 'routes/__tests__/extensions-start-work.test.ts',
      rest: 'holds a chat an extension starts to the runtime default from the network, and not from here',
      invoke: 'answers start-work by id from the network as an id nobody has, and starts nothing',
    },
  },
};

/** Any call that would skip, park or narrow the tests in a file. */
const SKIPS =
  /\b(?:it|test|describe|suite)\s*\.\s*(?:skip|todo|only|skipIf|runIf|fails|concurrent\.skip)\b/;

/** Escape a title for a regular expression. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a test file's source defines exactly one runnable test with this
 * title: a plain `it('…')` or `test('…')` call, outside any comment, in a
 * file that skips, parks or narrows nothing. A title in a comment, a string
 * elsewhere, an `it.skip` or an `it.todo` proves nothing.
 *
 * @param source - The test file's text.
 * @param title - The exact title the proof names.
 */
export function definesRunnableTest(source: string, title: string): boolean {
  const { code } = lexWithoutComments(source);
  if (SKIPS.test(code)) return false;
  const call = new RegExp(
    `(?:^|[^.\\w])(?:it|test)\\s*\\(\\s*(['"\`])${escape(title)}\\1\\s*,`,
    'g'
  );
  return (code.match(call) ?? []).length === 1;
}
