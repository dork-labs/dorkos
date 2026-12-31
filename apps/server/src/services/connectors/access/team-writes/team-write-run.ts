/**
 * Runs one connected-app call that DorkOS's gate let through, keeping what the owner's team-writes
 * rule needs around it (`core/prompts/team-write-decision.ts`):
 *
 * - a person's yes that covers the rest of the turn starts to count as the approved write runs;
 * - a write that showed no card has its record completed however the call ends: an answer, an
 *   error, a timeout, a cancel or a throw.
 *
 * After a call that succeeded, whether or not the rule covers it, it hands what ran to the quiet
 * checks wired at boot ({@link setQuietSyncChecks}). That is all it does with them: the call's
 * answer goes back as it came, whatever they do.
 *
 * @module services/connectors/access/team-writes/team-write-run
 */
import type { ConnectorExecutionResponse } from '@dorkos/shared/connector-schemas';
import { logger } from '../../../../lib/logger.js';
import type { CapabilityHandlerContext } from '../../../core/capabilities/index.js';
import type { UnaskedWriteOutcome } from '../../../core/prompts/team-write-records.js';
import type {
  ConnectorBrokerExecutionInput,
  ConnectorExecutionBroker,
} from '../../execution/execution-broker.js';
import { issueNamedIn } from './call-subjects.js';
import type { SyncCheckCaller } from './sync-check.js';
import {
  chatsOf,
  connectorGateFacts,
  settleHandedOn,
  takeUnaskedWrite,
  takeWholeTurnYes,
} from './write-rules.js';

/** How each answer the broker gives is recorded. */
const OUTCOMES: Record<ConnectorExecutionResponse['result']['status'], UnaskedWriteOutcome> = {
  success: 'success',
  error: 'failed',
  unsupported: 'failed',
  cancelled: 'cancelled',
  outcome_unknown: 'unknown',
};

/** One call that succeeded, as the quiet checks get it. */
interface SucceededCall extends SyncCheckCaller {
  /** The stored revision that ran, from the call's authority binding. */
  readonly operationRevisionId: string;
  /** The arguments it ran with. Untrusted. */
  readonly arguments: Readonly<Record<string, unknown>>;
  /** The app's answer. Untrusted. */
  readonly data: unknown;
}

/** Learns in the background from calls that succeeded (`quiet-checks.ts`). */
export interface QuietSyncChecks {
  /** Take one call in. It returns at once and does its work after. */
  note(call: SucceededCall): void;
  /** Drop what is waiting and start nothing more. */
  stop(): void;
}

let quiet: QuietSyncChecks | undefined;

/**
 * Wire the quiet checks, once at boot, and stop the ones wired before. Unset, nothing is checked.
 *
 * @param next - The checks, or `undefined` to stop them, as shutdown does.
 */
export function setQuietSyncChecks(next: QuietSyncChecks | undefined): void {
  quiet?.stop();
  quiet = next;
}

/** Hand a call that succeeded to the quiet checks. Nothing they do can reach the call. */
function noteQuietly(request: ConnectorBrokerExecutionInput, data: unknown): void {
  try {
    const { connectionId, operationRevisionId } = request.authorityBinding.approvalScope;
    quiet?.note({
      connectionId,
      operationRevisionId,
      arguments: request.target.arguments,
      data,
      principal: request.principal,
    });
  } catch {
    // The error's own text is left out: it could quote the app's answer.
    logger.warn('[connectors] could not start a quiet sync check', { code: 'NOT_STARTED' });
  }
}

/**
 * Send one call to its app.
 *
 * @param context - The call's context, with the preflight and approval the gate used.
 * @param request - The call, as the broker takes it.
 * @param broker - Sends it.
 */
export async function runTeamWrite(
  context: CapabilityHandlerContext,
  request: ConnectorBrokerExecutionInput,
  broker: Pick<ConnectorExecutionBroker, 'execute'>
): Promise<ConnectorExecutionResponse> {
  const response = await sendRecorded(context, () => broker.execute(request));
  if (response.result.status === 'success') noteQuietly(request, response.result.data);
  return response;
}

/** Send one call, keeping what the team-writes rule needs around it. */
async function sendRecorded(
  context: CapabilityHandlerContext,
  send: () => Promise<ConnectorExecutionResponse>
): Promise<ConnectorExecutionResponse> {
  const { teamWrite } = connectorGateFacts(context.preflight);
  if (!teamWrite) return send();
  const { digest, connectionId, sessionId } = teamWrite;
  const chat = chatsOf({ action: { id: '' }, teamWrite })[0];
  settleHandedOn(digest, chat);
  if (context.approval?.via === 'approval') {
    takeWholeTurnYes(context.approval.approvalId, chat, connectionId);
    return send();
  }
  const complete = takeUnaskedWrite(digest, sessionId);
  if (!complete) return send();
  let outcome: UnaskedWriteOutcome = 'unknown';
  let named: string | undefined;
  try {
    const response = await send();
    outcome = OUTCOMES[response.result.status];
    if (response.result.status === 'success' && !teamWrite.target) {
      named = issueNamedIn(response.result.data);
    }
    return response;
  } finally {
    complete(outcome, named);
  }
}
