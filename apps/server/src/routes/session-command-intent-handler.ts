/**
 * What a chat command the runtime fulfils does on this computer (DOR-109,
 * ADR-0273/ADR-0264), behind `sessions.run_command_intent`
 * (`runtime-doors/chat-turns/command-intent-capability.ts`), which checks the
 * chat id, the command and the body first.
 *
 * This resolves the chat's runtime and gates on
 * `capabilities.commandIntents[intent].supported`: an unsupported runtime is an
 * HONEST `422` (the adapter is NEVER called), never a silent no-op. When
 * supported, it starts the intent through the turn port (W9, DOR-5296), whose
 * computer face drives `runtime.executeCommandIntent` through the durable
 * projector + session lock via the message dispatcher (trigger-only, `202`;
 * the compaction is delivered solely over `/events`, e.g. a `compact_boundary`).
 * A chat busy with the same window's turn holds it for a bounded wait; any other
 * busy chat, or the end of that wait, `409`s `session_locked`, and then it never
 * runs (`session-command-intent-handover.ts`). A paused agent, an account that
 * is out or a full computer is refused at once, each with its own answer.
 * Without the turn port, DorkOS
 * is still starting: it answers `503` and nothing runs, so it fails closed.
 * The session must already exist (a compact operates on live context): mirroring
 * `/ui-action`, a session present in runtime storage cold-starts, one that exists
 * nowhere `404`s (this never creates sessions).
 *
 * @module routes/session-command-intent-handler
 */
import type { Problem } from '@dorkos/shared/problem';
import type { SessionTriggerResponse } from '@dorkos/shared/schemas';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { problemBody } from '@dorkos/http-kit';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import type {
  CommandIntentCall,
  CommandIntentControl,
} from '../services/core/runtime-doors/chat-turns/command-intent-capability.js';
import { httpTurnOrigin } from '../services/session/origin/turn-origin.js';
import { STILL_STARTING, type SessionTurns } from './session-chat-box.js';
import { handOverIntent } from './session-command-intent-handover.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { logger } from '../lib/logger.js';
import { peekProjector } from '../services/session/index.js';
import { chainAnswered } from './chat-work-answer.js';

/** The command's path, for the log of a fault. */
const INTENT_PATH = '/api/sessions/:id/command-intents/:intent';

/**
 * Build the work behind `sessions.run_command_intent`.
 *
 * @param turns - The turn port, as startup hands it to the session routes. With none, every
 *   command is refused as still starting.
 * @param mayReadChat - The session read guard's rule.
 */
export function commandIntentControl(
  turns: SessionTurns | undefined,
  mayReadChat: CommandIntentControl['mayReadChat']
): CommandIntentControl {
  return {
    mayReadChat,
    run: (call) => chainAnswered('POST', INTENT_PATH, () => commandIntent(turns, call)),
  };
}

/**
 * Start one checked command, or say why not.
 *
 * @param turns - The turn port.
 * @param call - The command; its `launch` is what the capability read of its caller.
 */
async function commandIntent(
  turns: SessionTurns | undefined,
  { chatId: sessionId, intent, instructions, windowId, launch }: CommandIntentCall
): Promise<SessionTriggerResponse | { readonly refused: Problem }> {
  const runtime = await runtimeRegistry.resolveForSession(sessionId);

  // The session must already exist — a compact operates on live context. Mirror
  // /ui-action's cold-start probe (the live map empties on restart/eviction,
  // DOR-302): a session present in runtime storage proceeds; one that exists
  // nowhere 404s. Probe with the projector's cwd (minted by the /events connect)
  // else the default root.
  if (!runtime.hasSession(sessionId)) {
    const probeCwd = peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;
    const stored = await runtime.getSession(probeCwd, sessionId);
    if (!stored) return { refused: problemBody('session_not_found') };
  }

  // Honest capability gate: an unsupported runtime is a 422 and the adapter's
  // executeCommandIntent is NEVER called (the composer keeps the text on the
  // client; this is the server half of that honesty).
  const caps = runtime.getCapabilities();
  if (!caps.commandIntents[intent].supported) {
    return {
      refused: problemBody('not_supported', {
        detail: `${caps.type} does not support the ${intent} command intent`,
        status: 422,
      }),
    };
  }

  // The body carries no cwd (only optional instructions), so source it from
  // the session's live projector (set by the /events connect / prior turn).
  const cwd = peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;

  logger.info('[POST /command-intents] trigger', {
    sessionId,
    intent,
    hasInstructions: instructions !== undefined,
  });

  // Without the turn port DorkOS is still starting: the intent is refused, and
  // nothing runs it past the port (Security S2), so it fails closed.
  const stillStarting = {
    refused: problemBody('temporarily_unavailable', { detail: STILL_STARTING }),
  };
  if (!turns) return stillStarting;

  // Who asked decides the trust it runs under, exactly as for a typed message
  // (`session-chat-box.ts`): the origin, and the ceiling and marks its caller
  // carries (the network hold, an agent's marks, the Direct chat bound).
  const start: StartTurnInput = {
    sessionId,
    cwd,
    commandIntent: { id: intent, ...(instructions !== undefined ? { instructions } : {}) },
    origin: httpTurnOrigin(launch.launcher.kind !== 'person'),
    tier: 'owner',
    launcher: launch.launcher,
    ...(launch.permissionCeiling !== undefined
      ? { permissionCeiling: launch.permissionCeiling }
      : {}),
    ...(launch.carriedMarks ? { carriedMarks: launch.carriedMarks } : {}),
  };
  const answer = await handOverIntent(turns, start, runtime, windowId);
  if (!answer) return stillStarting;
  return answer === 'accepted' ? { sessionId } : answer;
}
