/**
 * Handler for `POST /api/sessions/:id/command-intents/:intent` — the
 * runtime-fulfilled command-intent trigger (DOR-109, ADR-0273/ADR-0264),
 * extracted from `sessions.ts` (server-structure rule), mirroring
 * `session-ui-action-handler.ts`.
 *
 * A runtime-fulfilled intent (currently `compact`) is recognized client-side and
 * dispatched here — the client-native intents (`clear`, `context`) never reach
 * this route. This validates `:intent` against the runtime-fulfilled set,
 * resolves the session's runtime, and gates on
 * `capabilities.commandIntents[intent].supported`: an unsupported runtime is an
 * HONEST `422` (the adapter is NEVER called), never a silent no-op. When
 * supported, it starts the intent through the turn port (W9, DOR-5296), whose
 * computer face drives `runtime.executeCommandIntent` through the durable
 * projector + session lock via the message dispatcher (trigger-only, `202`;
 * the compaction is delivered solely over `/events`, e.g. a `compact_boundary`).
 * A busy chat `409`s `session_locked` at once, and the intent never runs later.
 * The session must already exist (a compact operates on live context): mirroring
 * `/ui-action`, a session present in runtime storage cold-starts, one that exists
 * nowhere `404`s (this route never creates sessions).
 *
 * @module routes/session-command-intent-handler
 */
import type { Context } from 'hono';
import { z } from 'zod';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import { COMMAND_INTENTS } from '@dorkos/shared/command-intents';
import type { RuntimeCommandIntentId } from '@dorkos/shared/command-intents';
import type { HandOverNowAnswer } from '@dorkos/shared/turn-hand-over';
import type { StartTurnInput } from '@dorkos/shared/turn-port';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import type { ApiEnv } from '../http/api-chain.js';
import { honoRequestFacts } from '../http/request-facts.js';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { isPersonTurn } from '../lib/caller-authority.js';
import { parseSessionId } from '../lib/route-utils.js';
import { httpTurnOrigin } from '../services/session/origin/turn-origin.js';
import { invalidSessionId, sessionLocked, sessionNotFound } from './session-route-replies.js';
import { STILL_STARTING, type SessionTurns } from './session-chat-box.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { logger } from '../lib/logger.js';
import {
  dispatchCommandIntent,
  getOrCreateProjector,
  persistenceModeFor,
  peekProjector,
} from '../services/session/index.js';

/**
 * Optional trigger body: trailing instructions the user typed after the intent
 * token (e.g. `/compact focus on the API changes`). An empty POST has no body,
 * so the whole body is optional.
 */
const CommandIntentBodySchema = z.object({ instructions: z.string().optional() }).optional();

/**
 * Narrow an arbitrary `:intent` param to a runtime-fulfilled intent id, reading
 * the shared registry so it stays the single source of truth (fulfillment
 * `'runtime'` ⟺ {@link RuntimeCommandIntentId} by design). Returns `null` for an
 * unknown token or a client-native intent that shouldn't hit this route.
 *
 * @param param - The raw `:intent` route param.
 */
function parseRuntimeIntent(param: unknown): RuntimeCommandIntentId | null {
  const descriptor = COMMAND_INTENTS.find(
    (intent) => intent.id === param && intent.fulfillment === 'runtime'
  );
  return descriptor ? (descriptor.id as RuntimeCommandIntentId) : null;
}

/**
 * Hand a checked command intent over through the turn port (W9) and answer the
 * request, or `undefined` when the run record is not wired yet. A busy chat
 * refuses it at once (`endIfBusy`, set by the port's door). One that admission
 * would hold is taken back and refused, so a person told it failed never has it
 * run later (DOR-1101); one already launching runs, and is answered so.
 *
 * @param c - The request.
 * @param turns - The turn port.
 * @param start - The checked start.
 * @param runtime - The chat's runtime, which names the lock's holder on a refusal.
 * @internal Exported for testing.
 */
export async function handOverIntent(
  c: Context<ApiEnv>,
  turns: SessionTurns,
  start: StartTurnInput,
  runtime: Pick<AgentRuntime, 'getLockInfo'>
): Promise<Response | undefined> {
  let answered: Promise<HandOverNowAnswer> | undefined;
  try {
    answered = turns.handOver(start);
  } catch (error) {
    if (error instanceof Error && error.name === 'TurnStartRefusedError') {
      return problem(c, 'invalid_request', { detail: error.message });
    }
    throw error;
  }
  if (!answered) return undefined;
  const answer = await answered;
  const { sessionId } = start;
  if (answer.kind === 'handed') return c.json({ sessionId }, 202);
  const stillWaits = answer.kind === 'waiting';
  if (stillWaits && turns.port()?.withdraw(answer.runId, 'refused_busy') === false) {
    return c.json({ sessionId }, 202);
  }
  if (stillWaits || answer.reason === 'chat_busy') {
    const lockInfo = runtime.getLockInfo(sessionId);
    return sessionLocked(c, lockInfo?.clientId, lockInfo?.acquiredAt ?? Date.now());
  }
  return problem(c, 'conflict', {
    detail: answer.refusal?.message ?? 'The summary couldn’t start. Try again.',
  });
}

/**
 * Handler for `POST /api/sessions/:id/command-intents/:intent`, mounted by
 * `sessions.ts`; see the module doc for semantics. With the turn port, the
 * intent starts through it (W9); a bare test server, which has none, takes the
 * dispatcher directly.
 *
 * @param turns - The turn port, as startup hands it to the session routes.
 * @returns The handler: 202 trigger / 400 / 404 / 409 / 422 / 503 while starting.
 */
export function sessionCommandIntentHandler(
  turns: SessionTurns | undefined
): (c: Context<ApiEnv>) => Promise<Response> {
  return (c) => commandIntent(c, turns);
}

async function commandIntent(
  c: Context<ApiEnv>,
  turns: SessionTurns | undefined
): Promise<Response> {
  const sessionId = parseSessionId(c.req.param('id'));
  if (!sessionId) return invalidSessionId(c);

  // Validate the intent against the runtime-fulfilled set. An unknown token (or a
  // client-native intent that shouldn't reach the server) is a client bug → 422.
  const intent = parseRuntimeIntent(c.req.param('intent'));
  if (!intent) {
    return problem(c, 'invalid_request', {
      detail: `Unknown command intent: ${String(c.req.param('intent'))}`,
      status: 422,
    });
  }

  // Optional body: trailing instructions after the intent token. An empty
  // POST has no body, so absence is valid.
  const parsedBody = CommandIntentBodySchema.safeParse(readJsonBody(c));
  if (!parsedBody.success) {
    return validationProblem(c, parsedBody.error);
  }
  const instructions = parsedBody.data?.instructions;

  const runtime = await runtimeRegistry.resolveForSession(sessionId);

  // The session must already exist — a compact operates on live context. Mirror
  // /ui-action's cold-start probe (the live map empties on restart/eviction,
  // DOR-302): a session present in runtime storage proceeds; one that exists
  // nowhere 404s. Probe with the projector's cwd (minted by the /events connect)
  // else the default root.
  if (!runtime.hasSession(sessionId)) {
    const probeCwd = peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;
    const stored = await runtime.getSession(probeCwd, sessionId);
    if (!stored) {
      return sessionNotFound(c);
    }
  }

  // Honest capability gate: an unsupported runtime is a 422 and the adapter's
  // executeCommandIntent is NEVER called (the composer keeps the text on the
  // client; this is the server half of that honesty).
  const caps = runtime.getCapabilities();
  if (!caps.commandIntents[intent].supported) {
    return problem(c, 'not_supported', {
      detail: `${caps.type} does not support the ${intent} command intent`,
      status: 422,
    });
  }

  const clientId = c.req.header('x-client-id') || crypto.randomUUID();
  // The body carries no cwd (only optional instructions), so source it from
  // the session's live projector (set by the /events connect / prior turn).
  const cwd = peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;

  logger.info('[POST /command-intents] trigger', {
    sessionId,
    intent,
    hasInstructions: instructions !== undefined,
  });

  if (turns) {
    const start: StartTurnInput = {
      sessionId,
      cwd,
      commandIntent: { id: intent, ...(instructions !== undefined ? { instructions } : {}) },
      // Who asked decides the trust it runs under, as for a typed message.
      origin: httpTurnOrigin(!isPersonTurn(honoRequestFacts(c))),
      tier: 'owner',
    };
    return (
      (await handOverIntent(c, turns, start, runtime)) ??
      problem(c, 'temporarily_unavailable', { detail: STILL_STARTING })
    );
  }

  // Persist completed runs (DOR-189), mirroring /messages so the
  // compact_boundary survives a restart.
  const projector = getOrCreateProjector(sessionId, cwd, {
    persist: persistenceModeFor(caps),
  });

  const result = await dispatchCommandIntent({
    sessionId,
    clientId,
    intent,
    cwd,
    instructions,
    projector,
    runtime,
    onError: (err) => {
      logger.warn('[POST /command-intents] detached run error', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    },
  });

  if (!result.accepted) {
    // This asks the lock under the REQUEST's id, while the lock is keyed by the
    // canonical one — the mismatch that made `/ui-action` report a holder nobody
    // held (DOR-1239). Left as-is deliberately: `dispatchCommandIntent` answers
    // `{ accepted }` alone, so carrying the holder back would change its
    // signature, and a compact is never triggered by a click nobody can explain.
    const lockInfo = runtime.getLockInfo(sessionId);
    logger.warn('[POST /command-intents] session locked', {
      sessionId,
      lockedBy: lockInfo?.clientId ?? 'unknown',
    });
    return sessionLocked(c, lockInfo?.clientId, lockInfo?.acquiredAt ?? Date.now());
  }

  return c.json({ sessionId }, 202);
}
