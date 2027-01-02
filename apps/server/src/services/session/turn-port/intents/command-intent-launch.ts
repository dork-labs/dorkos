/**
 * The computer face's launch of a command intent (W9, DOR-5296): a run whose
 * start carries `commandIntent` (a person's `/compact`) runs through
 * {@link dispatchCommandIntent}, the dispatcher's one path for an intent,
 * with the run's id, so the dispatcher marks the run `started` and `ended`
 * (`message-dispatcher/command-intent-run.ts`). It runs under the lock
 * identity a typed message from the same start would, and never waits: a chat
 * whose writer is held refuses it `chat_busy`.
 *
 * @module services/session/turn-port/intents/command-intent-launch
 */
import type { CommandIntentOpts, MessageOpts } from '@dorkos/shared/agent-runtime';
import { originCarriesOutsideWords, type TurnStartRequest } from '@dorkos/shared/turn-port';
import { logger } from '../../../../lib/logger.js';
import { DEFAULT_CWD } from '../../../../lib/resolve-root.js';
import { dispatchCommandIntent } from '../../message-dispatcher.js';
import { persistenceModeFor } from '../../projector-persistence.js';
import { getOrCreateProjector, peekProjector } from '../../session-state-projector.js';
import type { RuntimeRegistry } from '../../../core/runtime-registry.js';
import type { HandOverResult } from '../computer-face.js';

/** What the launch needs: the runtime a chat runs on. */
export type CommandIntentRuntimes = Pick<RuntimeRegistry, 'resolveForSession'>;

/** The ceiling and marks a run's turn is handed, words or a command intent alike. */
export type TurnTrust = Pick<CommandIntentOpts, 'permissionCeiling' | 'carriedMarks'> &
  Pick<MessageOpts, 'wordsFrom'>;

/**
 * The ceiling and marks the computer face hands a run's turn: the space side's
 * rule over the origin it sent, which the computer adds to and never sources
 * (§6.4). One rule for a words turn and a command intent, so a `/compact`
 * runs under exactly what a typed message of the same start would.
 *
 * @param request - The run's start.
 * @param ceiling - The ceiling the turn runs under: the start's own, unless the
 *   computer face tightened it (a watcher's wake into a wake-only chat).
 */
export function turnTrustOf(
  request: TurnStartRequest,
  ceiling: TurnStartRequest['permissionCeiling'] = request.permissionCeiling
): TurnTrust {
  return {
    ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
    ...(request.carriedMarks || originCarriesOutsideWords(request.origin)
      ? { carriedMarks: request.carriedMarks ?? { outsider: true as const } }
      : {}),
    ...(request.wordsFrom ? { wordsFrom: request.wordsFrom } : {}),
  };
}

/**
 * Launch a run's command intent now, or refuse it `chat_busy`.
 *
 * @param runtimes - Where the chat's runtime is found.
 * @param request - The run's start, carrying `commandIntent`.
 * @param clientId - The lock identity a typed message of this start runs under.
 * @param ceiling - The ceiling the computer face worked out (`turnTrustOf`): the
 *   start's own, unless a wake's bound tightened it. Never looser than the start's.
 *   Required, so no caller can launch an intent without saying which it is.
 * @returns Accepted once the intent runs; `chat_busy` when the chat's writer is held.
 * @throws When the chat's runtime does not run the intent: its caller checked
 *   that before it started the run, so a throw here is a start that skipped it.
 */
export async function launchCommandIntent(
  runtimes: CommandIntentRuntimes,
  request: TurnStartRequest,
  clientId: string,
  ceiling: TurnStartRequest['permissionCeiling']
): Promise<HandOverResult> {
  const { sessionId, commandIntent } = request;
  if (!commandIntent) throw new Error('Only a command intent’s run launches here');
  const runtime = await runtimes.resolveForSession(sessionId);
  const caps = runtime.getCapabilities();
  if (!caps.commandIntents[commandIntent.id].supported) {
    throw new Error(`${caps.type} does not run the ${commandIntent.id} command intent`);
  }
  const cwd = request.cwd ?? peekProjector(sessionId)?.cwd ?? DEFAULT_CWD;
  const projector = getOrCreateProjector(sessionId, cwd, { persist: persistenceModeFor(caps) });
  const { accepted } = await dispatchCommandIntent({
    sessionId,
    clientId,
    intent: commandIntent.id,
    cwd,
    ...(commandIntent.instructions !== undefined
      ? { instructions: commandIntent.instructions }
      : {}),
    projector,
    runtime,
    runId: request.runId,
    trust: turnTrustOf(request, ceiling),
    onError: (err) => {
      logger.warn('[turn-port] a command intent run failed', {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    },
  });
  return accepted ? { answer: { accepted: true } } : { answer: { refused: 'chat_busy' } };
}
