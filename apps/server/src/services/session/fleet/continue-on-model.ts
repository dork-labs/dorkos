/**
 * "Continue on another model" (spec `claude-account-fleet` D9): switch the
 * same chat to another model and send it the continue turn, as the person's
 * own message in their own chat.
 *
 * From T6c (spec `turns-survive-restarts` §3.8, DOR-5510) it starts through
 * the turn port, the same call the chat box makes: `interactive`, under the
 * window that asked (`chatBox.window`), with the ceiling its request carries.
 * A person's own message is never held for load, so it is handed over or
 * refused. Only a test server, whose session routes are built with no turn
 * port, takes the launch path directly (DOR-5523 removes that path).
 *
 * Turn code: the port is handed in by its caller, never imported.
 *
 * @module services/session/fleet/continue-on-model
 */
import type { ContinueSessionResponse } from '@dorkos/shared/schemas';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import { isDorkosWindowId } from '@dorkos/shared/turn-chat-box';
import { chatStaysOnSentence } from '../../../lib/sends/chat-stays-on.js';
import { dispatchSessionMessage, isSessionLaunchRefusal } from '../launch/launch-session.js';
import { peekProjector } from '../session-state-projector.js';
import { ContinueError } from './continue-in-flight.js';
import type { ContinueLaunchDeps } from './continue-service.js';
import type { StoredSessionLimit } from './session-limit-store.js';

/**
 * The first message a model switch sends to the same session.
 *
 * @internal Exported for testing.
 */
export const MODEL_CONTINUE_PROMPT = 'Continue where you left off.';

/**
 * Switch the same session to another model and send it the continue turn, as
 * the person's own message (allowed whatever started the session).
 *
 * @param stored - The limited session.
 * @param model - The model chosen.
 * @param deps - What starting a turn needs from the app.
 * @param runtime - The session's runtime, as its caller resolved it.
 * @throws {ContinueError} With the status the route answers.
 */
export async function continueOnModel(
  stored: StoredSessionLimit,
  model: string,
  deps: ContinueLaunchDeps,
  runtime: AgentRuntime
): Promise<ContinueSessionResponse> {
  // Its agent runs on another computer now, so the chat takes no new turn (W18).
  const staysOn = deps.turns?.staysOn?.(stored.sessionId);
  if (staysOn) {
    throw new ContinueError(409, 'STAYS_ON', chatStaysOnSentence(staysOn));
  }
  // The same session keeps the account it ran on, so a session on credits
  // stays on what credits serve.
  const refusal = await deps.checkModel(runtime, model, {
    onCredits: stored.limit.accountId === CREDITS_ACCOUNT_ID,
  });
  if (refusal) throw new ContinueError(400, 'UNSUPPORTED_MODEL', refusal);
  const internalId = runtime.getInternalSessionId(stored.sessionId) ?? stored.sessionId;
  const cwd = stored.cwd ?? peekProjector(stored.sessionId)?.cwd;
  // A window may not present an id DorkOS writes for a caller of its own.
  if (deps.turns && isDorkosWindowId(deps.clientId)) {
    throw new ContinueError(400, 'VALIDATION_ERROR', 'This window id is reserved.');
  }
  await runtime.updateSession(internalId, { model });
  const handed = deps.turns?.handOver({
    sessionId: stored.sessionId,
    content: MODEL_CONTINUE_PROMPT,
    // A person pressed "continue on <model>" in their own session: this is
    // their message, sent where they are watching.
    origin: { kind: 'interactive' },
    tier: 'owner',
    ...(cwd ? { cwd } : {}),
    ...(deps.permissionCeiling !== undefined ? { permissionCeiling: deps.permissionCeiling } : {}),
    chatBox: { window: deps.clientId },
  });
  if (handed) return continuedThroughPort(await handed, stored.sessionId);
  const result = await dispatchSessionMessage({
    origin: { kind: 'interactive' },
    sessionId: stored.sessionId,
    request: { content: MODEL_CONTINUE_PROMPT, ...(cwd ? { cwd } : {}) },
    clientId: deps.clientId,
    meshCore: deps.meshCore,
    roomSessionPlace: deps.roomSessionPlace,
    ...(deps.permissionCeiling !== undefined ? { permissionCeiling: deps.permissionCeiling } : {}),
  });
  if (isSessionLaunchRefusal(result)) {
    throw new ContinueError(409, result.refused, result.message);
  }
  return { sessionId: result.canonicalId ?? stored.sessionId };
}

/** The port's answer, as the continue route answered the launch path's. */
function continuedThroughPort(
  answer: HandOverNowAnswer,
  sessionId: string
): ContinueSessionResponse {
  if (answer.kind === 'refused') {
    // The launch path threw for a runtime its agent's computer does not run.
    if (answer.reason === 'runtime_mismatch') throw new Error('COMPUTER_RUNTIME_MISMATCH');
    throw new ContinueError(
      409,
      answer.refusal?.code ?? answer.reason,
      answer.refusal?.message ?? 'The chat could not take the message.'
    );
  }
  if (answer.kind === 'handed') return { sessionId: answer.receipt?.canonicalId ?? sessionId };
  return { sessionId };
}
