/**
 * One exact connector read a person approved for a schedule, run at Never ask with nobody there
 * (DOR-4832).
 *
 * A schedule asks for it by `requestedAllow`, as
 * `mcp__dorkos__connectors_execute_read(<connectionId>:<operationRevisionId>)`, and a person
 * approves it on the schedule's card. Under `dontAsk` Claude Code calls no `canUseTool`, and every
 * connector read marks its turn, so without this a Never ask run could make at most one read.
 *
 * **What it allows.** `connectors_execute_read`, by its exact in-session name, served by the server
 * DorkOS registered (`source: 'sdk'`), whose `connectionId` and `operationRevisionId` match one of
 * THIS turn's approved rules exactly (`turnApprovedAllow`, assigned per send, so another task's run
 * never carries them). Never a write or a delete, another operation, another account, or a bare or
 * wildcard rule: none of those parse.
 *
 * **When.** In a turn marked only by what it read: its own connector reads, a canvas, or a room
 * where a stranger posted. Such words may still choose the read's `arguments`, but only for that
 * one approved, read-only operation on a grant the person already gave. Never in a turn held to any
 * ceiling, which is what a stranger's message, a mini app or a marked hop from another of our
 * agents starts. Security's ruling, Dec 16.
 *
 * **Not in the CLI's allow list.** The rule rides `approvedAllow` but is kept out of the launch's
 * `permissions.allow` (`launch-folder-allows.ts`), so Claude Code never reads it as the whole tool.
 * The server still checks the grant, that the operation only reads, and spending, on every call.
 *
 * @module services/runtimes/claude-code/tool-gate/approved-connector-reads
 */
import type { PermissionModeId } from '@dorkos/shared/schemas';
import { inSessionToolName } from '../../../core/tool-names/tool-names.js';
import { NEVER_ASK_MODE_ID } from '../runtime-constants.js';
import {
  carriesOutsiderMark,
  ceilingOn,
  gatePermissionMode,
  type CeilingedMode,
} from '../turn-permission.js';
import type { ToolApprovalContext } from '../messaging/interactive-handlers.js';

/** The tool name an approved read rule names: the in-session name, with `_`. */
const APPROVED_READ_RULE_TOOL = inSessionToolName('connectors_execute_read');

/** Both names the read reaches the gate under. Never the write or destructive tools. */
const EXECUTE_READ_NAMES: ReadonlySet<string> = new Set(
  ['connectors.execute_read', 'connectors_execute_read'].map(inSessionToolName)
);

/** One id: letters, digits, `_` and `-`, so no wildcard, separator or path can ride in. */
const ID = '[A-Za-z0-9][A-Za-z0-9_-]{0,127}';
const RULE = new RegExp(`^${APPROVED_READ_RULE_TOOL}\\((${ID}):(${ID})\\)$`);

/** One approved read: the account, the exact operation revision, and the rule that named them. */
export interface ApprovedConnectorRead {
  /** The connected account. */
  connectionId: string;
  /** The exact, immutable operation revision. */
  operationRevisionId: string;
  /** The rule as the person approved it. */
  rule: string;
}

/**
 * The read a rule approves, or `null` when it is not exactly one connector read.
 *
 * @param rule - A rule from a task's `approvedAllow`.
 */
function parseApprovedConnectorRead(rule: string): ApprovedConnectorRead | null {
  const match = RULE.exec(rule);
  return match ? { connectionId: match[1]!, operationRevisionId: match[2]!, rule } : null;
}

/**
 * Whether a rule is an exact connector read, which DorkOS enforces itself and keeps out of the
 * CLI's allow list.
 *
 * @param rule - A rule from a task's `approvedAllow`.
 */
export function isApprovedConnectorReadRule(rule: string): boolean {
  return parseApprovedConnectorRead(rule) !== null;
}

/** What the check reads from the session, at call time, and the id its audit row names. */
export type ApprovedReadSession = CeilingedMode<PermissionModeId> & {
  turnApprovedAllow?: readonly string[];
  sdkSessionId?: string;
};

/**
 * The approved rule that lets this call run unasked at Never ask, or `null`.
 *
 * @param session - The session's mode, ceilings and this turn's approved rules.
 * @param toolName - The tool the model called.
 * @param input - Its arguments.
 * @param mcpServer - The serving server's provenance, from the hook input.
 */
export function approvedReadFor(
  session: ApprovedReadSession,
  toolName: string,
  input: Record<string, unknown>,
  mcpServer: ToolApprovalContext['mcpServer']
): ApprovedConnectorRead | null {
  if (!EXECUTE_READ_NAMES.has(toolName)) return null;
  if (gatePermissionMode(session) !== NEVER_ASK_MODE_ID) return null;
  // Proven, not assumed: an absent source is NOT the host here.
  if (mcpServer?.source !== 'sdk') return null;
  // Any ceiling refuses. The outsider check is belt and braces: today every carried mark rides a
  // ceiling, so it never decides alone, but it keeps holding if that ever changes.
  if (ceilingOn(session) !== 'none' || carriesOutsiderMark(session)) return null;
  const { connectionId, operationRevisionId } = input;
  if (typeof connectionId !== 'string' || typeof operationRevisionId !== 'string') return null;
  for (const rule of session.turnApprovedAllow ?? []) {
    const read = parseApprovedConnectorRead(rule);
    if (read?.connectionId === connectionId && read.operationRevisionId === operationRevisionId) {
      return read;
    }
  }
  return null;
}
