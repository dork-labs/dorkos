/**
 * How the app-server transport closes a turn or a compaction that could not
 * start, or a turn that may not go on: the events the chat reads instead of a
 * reply, each ending the turn.
 *
 * @module services/runtimes/codex/transport/app-server-turn-failures
 */
import { docsUrl } from '@dorkos/shared/links';
import type { StreamEvent } from '@dorkos/shared/types';
import { runsInDockerImage } from '../../../../lib/distribution/index.js';
import { logger } from '../../../../lib/logger.js';
import { creditsRefusalEvent } from '../../../core/cloud/credits-protocols.js';
import { auditProducer } from '../../../core/record-producer/record-producer.js';
import { CodexCrashLoopError } from '../app-server/process-pool.js';
import { CodexLoadRestingError } from '../policy/profile-load.js';
import { CodexProfileTooLongError } from '../policy/mac-profile-size.js';
import { codexErrorCopy } from '../event-mapper.js';
import { UnmarkedReadError } from '../../shared/policy/mark-report.js';
import type { ServerNotification } from '../app-server/protocol/methods.js';
import type { AppServerTurnMapper } from '../app-server/notification-mapper.js';
import {
  APPARMOR_MOUNT_REFUSAL,
  LINKED_FOLDER_REFUSAL,
  NAMESPACE_REFUSAL,
  PROTECTED_FILE_SETUP_REFUSAL,
  CodexProcessExitedError,
  isCodexRpcError,
} from '../app-server/protocol/errors.js';
import { CodexWritableMissingTargetsError } from '../policy/writable-missing-targets.js';
import { CodexHiddenPathsUnheldError } from '../policy/full-start-hidden-paths.js';
import { ProtectedPathNotDirectoryError } from '../policy/collapse-protected-paths.js';
import { CodexGitMetadataPolicyError } from '../policy/git-metadata.js';
import type { CodexTurnRequest } from './codex-transport.js';

/** The machine refused Linux isolation; retrying the reply cannot repair it. */
const SANDBOX_UNAVAILABLE_COPY =
  'This computer blocks Codex’s sandbox. Its owner can check Linux setup: https://developers.openai.com/codex/concepts/sandboxing/#prerequisites';

const PROTECTED_FILE_SETUP_COPY =
  'Codex couldn’t hide a protected file or folder. Ask this computer’s owner for help.';
const LINKED_FOLDER_COPY =
  'Codex couldn’t start because of a folder link. Replace it with a regular folder.';
const START_RETRY_COPY = 'Codex could not start this reply. Send your message again to retry.';

const UNMARKED_TURN_COPY =
  'This reply was stopped. DorkOS could not record that it reads outside text.';

/** The DorkOS guide section for Codex in Docker, linked from both Docker copies. */
const DOCKER_GUIDE_LINE = `Running Codex in Docker: ${docsUrl('/self-hosting/docker#running-codex-in-docker')}`;

/**
 * In the Docker image, AppArmor refused the sandbox (Ubuntu, Debian): name
 * what works instead. One short line each; the chat keeps the line breaks.
 */
const DOCKER_APPARMOR_COPY = [
  'Codex can’t run in this Docker setup yet.',
  'Use Claude Code, or run DorkOS outside Docker.',
  DOCKER_GUIDE_LINE,
].join('\n');

/** In the Docker image, seccomp refused the namespace: the profile is missing. */
const DOCKER_NO_PROFILE_COPY = [
  'Codex needs DorkOS’s Docker profile.',
  'Restart the container with it, or use Claude Code.',
  DOCKER_GUIDE_LINE,
].join('\n');

/**
 * Pick chat copy for an app-server sandbox refusal. Namespace and mount
 * failures keep their distribution-specific guidance.
 *
 * @param detail - The `sandbox-unavailable` refusal text.
 */
function sandboxRefusalCopy(detail: string): string {
  if (APPARMOR_MOUNT_REFUSAL.test(detail))
    return runsInDockerImage() ? DOCKER_APPARMOR_COPY : SANDBOX_UNAVAILABLE_COPY;
  if (NAMESPACE_REFUSAL.test(detail))
    return runsInDockerImage() ? DOCKER_NO_PROFILE_COPY : SANDBOX_UNAVAILABLE_COPY;
  return PROTECTED_FILE_SETUP_REFUSAL.test(detail)
    ? PROTECTED_FILE_SETUP_COPY
    : SANDBOX_UNAVAILABLE_COPY;
}

function refusedStartCopy(err: unknown): { message: string; code: string } {
  if (isCodexRpcError(err, 'sandbox-unavailable'))
    return { message: sandboxRefusalCopy(err.message), code: 'codex_sandbox_unavailable' };

  const linkedFolder = isCodexRpcError(err) && LINKED_FOLDER_REFUSAL.test(err.message);
  return {
    message: linkedFolder ? LINKED_FOLDER_COPY : START_RETRY_COPY,
    code: 'codex_unavailable',
  };
}

/** The audit action a refused Codex Full start is recorded under (`runs/records/audit.ts` lists it). */
const CODEX_FULL_START_REFUSED_ACTION = 'codex.full_start.refused';

/** A refused Full start's audit row: the computer's own `tool_use` record. */
const auditFullStart = auditProducer('codex-full-start', (line, data) => logger.warn(line, data));

/** What a failed start reads from its turn. */
type FailedTurn = Pick<CodexTurnRequest, 'sessionId' | 'settings' | 'tools'>;

/**
 * Codex's own start errors for a protected path it can't hold: a link on the
 * way to one, or a Linux helper it could not build from the profile.
 */
const UNHELD_START_ERROR = /\bcrosses writable symlink\s+\S|error building bubblewrap command/i;
/** A folder that went away during the start: the next start renders without it. */
const GONE_DURING_START = /No such file or directory/i;

/**
 * At Full, Codex's own error for a protected path it can't hold, as the same
 * refusal DorkOS's start check gives; any other error as it is.
 *
 * @param err - Why the start failed.
 * @param turn - The turn, when known.
 */
function asHiddenPathsRefusal(err: unknown, turn?: FailedTurn): unknown {
  if (turn?.settings.permissionMode !== 'bypassPermissions' || !isCodexRpcError(err, 'other'))
    return err;
  if (!UNHELD_START_ERROR.test(err.message) || GONE_DURING_START.test(err.message)) return err;
  return new CodexHiddenPathsUnheldError([err.message.replace(/^Codex rejected \S+: /, '')]);
}

/**
 * A refused start's error, written once to the audit log naming the chat, its
 * agent and the level it was refused at.
 */
function hiddenPathsRefused(
  sessionId: string,
  err: CodexHiddenPathsUnheldError,
  agentId?: string
): { message: string; code: string; details: string } {
  const code = err.atFull ? 'codex_full_hidden_paths_unheld' : 'codex_hidden_paths_unheld';
  auditFullStart({
    action: CODEX_FULL_START_REFUSED_ACTION,
    operation: 'execute',
    target: { type: 'session', id: sessionId, ...(agentId ? { containerId: agentId } : {}) },
    outcome: 'refused',
    error: code,
    summary: err.atFull ? 'Codex Full start refused on Linux' : 'Codex start refused on Linux',
  });
  return { message: err.message, code, details: err.paths.join('\n') };
}

/**
 * The events a turn that could not be opened ends with: a credits refusal,
 * the crash-loop notice, or a plain could-not-start error, then `done`. A
 * start refused for protected paths also writes one audit row naming the chat
 * and its agent.
 *
 * @param sessionId - The session.
 * @param failure - Why the turn could not open.
 * @param turn - The turn, when known: its level and its agent.
 */
export function* failedSetup(
  sessionId: string,
  failure: unknown,
  turn?: FailedTurn
): Generator<StreamEvent> {
  const err = asHiddenPathsRefusal(failure, turn);
  const refusal = creditsRefusalEvent(err);
  if (refusal) {
    yield refusal;
  } else if (err instanceof CodexCrashLoopError) {
    yield { type: 'error', data: { message: err.message, code: 'codex_crash_loop' } };
  } else if (err instanceof CodexLoadRestingError) {
    logger.warn('[CodexAppServer] a chat load is resting', { sessionId, waitMs: err.waitMs });
    yield { type: 'error', data: { message: err.message, code: 'codex_load_timed_out' } };
  } else if (err instanceof CodexProfileTooLongError) {
    logger.warn('[CodexAppServer] profile too long to start', { sessionId, bytes: err.bytes });
    yield { type: 'error', data: { message: err.message, code: 'codex_profile_too_long' } };
  } else if (err instanceof CodexGitMetadataPolicyError) {
    yield {
      type: 'error',
      data: {
        message: err.message,
        code: 'codex_git_metadata_unavailable',
        details: err.cause instanceof Error ? err.cause.message : err.message,
      },
    };
  } else if (err instanceof CodexWritableMissingTargetsError) {
    yield {
      type: 'error',
      data: {
        message: err.message,
        code:
          err.mode === 'bypassPermissions'
            ? 'codex_full_missing_protected_targets'
            : 'codex_writable_missing_protected_targets',
        details: err.missingPaths.join('\n'),
      },
    };
  } else if (err instanceof CodexHiddenPathsUnheldError) {
    const agentId = turn?.tools.referenceEnv?.DORKOS_AGENT_ID;
    yield { type: 'error', data: hiddenPathsRefused(sessionId, err, agentId) };
  } else if (err instanceof ProtectedPathNotDirectoryError) {
    yield {
      type: 'error',
      data: {
        message: err.message,
        code: 'codex_protected_path_not_directory',
        details: err.cause instanceof Error ? err.cause.message : err.message,
      },
    };
  } else if (err instanceof Error && codexErrorCopy(err.message).category === 'model_unavailable') {
    yield {
      type: 'error',
      data: { ...codexErrorCopy(err.message), code: 'codex_model_unavailable' },
    };
  } else {
    logger.warn('[CodexAppServer] could not open the turn', { sessionId, err: String(err) });
    yield {
      type: 'error',
      data: {
        ...refusedStartCopy(err),
        details: err instanceof Error ? err.message : String(err),
      },
    };
  }
  yield { type: 'done', data: { sessionId } };
}

/**
 * The events that close a compaction Codex refused to start.
 *
 * @param mapper - The compaction's turn mapper.
 * @param err - Why `thread/compact/start` failed.
 */
export function failedCompaction(mapper: AppServerTurnMapper, err: unknown): StreamEvent[] {
  if (err instanceof CodexProcessExitedError) return mapper.closeOnCrash(err.detail);
  logger.warn('[CodexAppServer] thread/compact/start failed', { err: String(err) });
  const message = 'Codex could not summarize this chat. Try again.';
  return [
    {
      type: 'operation_progress',
      data: {
        operation: 'compaction',
        state: 'failed',
        determinate: false,
        error: err instanceof Error ? err.message : String(err),
      },
    },
    ...mapper.closeQuietly({ message, code: 'compaction_failed' }),
  ];
}

/**
 * The events that close a turn Codex refused to start.
 *
 * @param mapper - The turn's mapper.
 * @param failure - Why `turn/start` failed.
 * @param turn - The turn, when known: its level and its agent.
 */
export function failedStart(
  mapper: AppServerTurnMapper,
  failure: unknown,
  turn?: FailedTurn
): StreamEvent[] {
  const err = asHiddenPathsRefusal(failure, turn);
  if (err instanceof CodexHiddenPathsUnheldError && turn !== undefined) {
    const agentId = turn.tools.referenceEnv?.DORKOS_AGENT_ID;
    return mapper.closeQuietly(hiddenPathsRefused(turn.sessionId, err, agentId));
  }
  if (err instanceof CodexProcessExitedError) return mapper.closeOnCrash(err.detail);
  if (err instanceof Error) {
    const copy = codexErrorCopy(err.message, { code: 'codex_model_unavailable' });
    if (copy.category === 'model_unavailable')
      return mapper.closeQuietly({ ...copy, code: 'codex_model_unavailable' });
  }
  logger.warn('[CodexAppServer] turn/start failed', { err: String(err) });
  if (err instanceof CodexGitMetadataPolicyError)
    return mapper.closeQuietly({ message: err.message, code: 'codex_git_metadata_unavailable' });
  return mapper.closeQuietly(refusedStartCopy(err));
}

/**
 * What one notification means for its turn. When the model typed something that reads outside text
 * and the turn could not be marked for it, the turn ends here with an error and Codex is stopped,
 * so nothing after that read runs in it.
 *
 * @param mapper - The turn's mapper.
 * @param notification - The notification.
 * @param turn - The open turn, left to the next one to settle while Codex winds it down.
 * @param turn.abandoned - Whether DorkOS let go of the turn before Codex ended it.
 * @param interrupt - Stops the turn in Codex.
 */
export function mapTurn(
  mapper: AppServerTurnMapper,
  notification: ServerNotification,
  turn: { abandoned: boolean },
  interrupt: () => Promise<unknown>
): StreamEvent[] {
  try {
    return mapper.map(notification);
  } catch (err) {
    if (!(err instanceof UnmarkedReadError)) throw err;
    logger.warn('[CodexAppServer] ended a turn that could not be marked');
    void interrupt();
    turn.abandoned = true;
    return mapper.closeQuietly({ message: UNMARKED_TURN_COPY, code: 'turn_unmarked' });
  }
}
