/**
 * What the two "your account ran out" doors on the capability mount do on this computer
 * (`services/core/runtime-doors/chat-doors/chat-continue-capabilities.ts`, DOR-4978): the
 * bodies of the hand routes `POST /:id/continue` and `POST /:id/wait` (spec
 * `claude-account-fleet` D9), moved. Thin over `services/session/fleet/continue-service.ts`.
 * `routes/sessions.ts` wires them; who may call is the capabilities' to say.
 *
 * @module routes/session-continue
 */
import type { MeshCore } from '@dorkos/mesh';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type {
  ChatContinueControl,
  ContinueRefusal,
} from '../services/core/runtime-doors/chat-doors/chat-continue-capabilities.js';
import { NETWORK_TURN_CEILING } from '../services/core/auth/sessions/network-turn-ceiling.js';
import { chatNoticeAgentId } from '../services/session/fleet/notices/chat-notice-actor.js';
import { bindCarryOverRequest } from '../services/runs/records/index.js';
import { logger } from '../lib/logger.js';
import {
  ContinueError,
  continueSession,
  waitForReset,
} from '../services/session/fleet/continue-service.js';
import { CarryOverError } from '../services/session/fleet/carry-over.js';
import { CarriedAccountRefusal } from '../services/session/fleet/carry-over-launch.js';
import { AccountNotAllowedError } from '../services/core/usage/account-eligibility.js';
import type { RoomSessionPlacePort } from '../services/workspace/room-session-place.js';
import { rejectUnknownModel } from './session-model-gate.js';
import type { SessionTurns } from './session-chat-box.js';

/** What continuing a session reads from the running server. */
export interface SessionContinueDeps {
  /** The agent registry, for the launch a handoff makes. */
  meshCore?: MeshCore;
  /** Where a room conversation runs, for a handoff in one. */
  roomSessionPlace?: RoomSessionPlacePort;
  /** The turn port a model switch's message and a person's move start through (T6c, T6e). */
  turns?: SessionTurns;
  /** The computer a chat stays on after its agent moved away (W18). */
  staysOn?: (sessionId: string) => SessionStaysOn | undefined;
}

/** The code a service refusal answers with, by the status it names. */
const REFUSAL_CODES = {
  400: 'invalid_request',
  409: 'conflict',
  503: 'temporarily_unavailable',
} as const;

/** The refusal a failure from the service answers with; anything it did not foresee is logged. */
function refusalOf(err: unknown, door: string): { refused: ContinueRefusal } {
  if (err instanceof AccountNotAllowedError || err instanceof CarriedAccountRefusal) {
    return {
      refused: {
        code: 'account_not_allowed_here',
        detail: err.message,
        // The project by name only: its root is a path, which a problem never carries.
        extensions: { projectName: err.project?.name ?? null, accountId: err.accountId },
      },
    };
  }
  if (err instanceof ContinueError || err instanceof CarryOverError) {
    return { refused: { code: REFUSAL_CODES[err.status], detail: err.message } };
  }
  logger.error(`[session-continue] ${door} failed`, {
    err: err instanceof Error ? err.message : String(err),
  });
  return {
    refused: {
      code: 'internal_error',
      detail: 'Something went wrong, and nothing was changed.',
    },
  };
}

/**
 * The two doors' work.
 *
 * @param deps - What a handoff launches with.
 */
export function sessionContinueControl(deps: SessionContinueDeps): ChatContinueControl {
  return {
    async move(chatId, { choice, clientId, turnHeld }) {
      try {
        // The person asked, as this door knows: the move's record names only this id (C6).
        // Its agent is the one the record will name, from the same source.
        const requestId = bindCarryOverRequest({
          chatId,
          agentId: await chatNoticeAgentId(chatId),
          targetAccountId: choice.account ?? null,
        });
        return await continueSession(chatId, choice, {
          requestId,
          meshCore: deps.meshCore,
          roomSessionPlace: deps.roomSessionPlace,
          ...(deps.turns ? { turns: { ...deps.turns, staysOn: deps.staysOn } } : {}),
          clientId: clientId || crypto.randomUUID(),
          checkModel: rejectUnknownModel,
          // From the network, the continuing turn runs at the runtime's default at most (DOR-3037).
          ...(turnHeld ? { permissionCeiling: NETWORK_TURN_CEILING } : {}),
        });
      } catch (err) {
        return refusalOf(err, 'continue');
      }
    },
    async wait(chatId, choice) {
      try {
        return { plan: await waitForReset(chatId, choice) };
      } catch (err) {
        return refusalOf(err, 'wait');
      }
    },
  };
}
