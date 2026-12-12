/**
 * The writers for the audit-side records: each calls the function the
 * computer code calls today, through its port, so the rows are the same (spec
 * `computer-side-starts-alone` §5.5, proof R1).
 *
 * No record names who acted beyond its stamped actor. An agent's name and home
 * come from the space's own agent directory, by the actor's id, after the
 * record's run or chat was checked; a record whose agent the directory does
 * not know writes nothing. An Activity line is DorkOS's or an account
 * advisor's, as today's producers write it; an advisor's label is the space's
 * registered advisor, never the record's word (Security S-A). A computer's
 * record never reads as a person's.
 *
 * An audit row a computer reports names an action from a closed list, each
 * with its one operation and the targets it may name, and carries no change
 * (S7), so no record reads as a settings change or a grant. A tool use is this
 * Mac's own until W14: its row's actor comes from the ambient audit scope, and
 * another computer's would need the computer named as actor (M2), so it is
 * refused (`LOCAL_ONLY` in `index.ts`). Activity and Full-autonomy text that
 * reaches a person or a model is bounded by the record's schema, and from
 * another computer has every control and format character dropped (S8); this
 * Mac's own keeps today's text unchanged (R1).
 *
 * @module services/runs/records/audit
 */
import type { ComputerRecord, ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { UserConfig } from '@dorkos/shared/config-schema';
import { portOf, type RecordAgent, type RecordContext, type RecordPorts } from './ports.js';

/** What today's Activity lines by DorkOS and by an advisor call their actor. */
const DORKOS_LABEL = 'DorkOS';
const ADVISOR_LABEL = 'Account advisor';

/** One audit action a computer may report: its operation and the target types it may name. */
interface AuditActionRule {
  /** The one operation the action is. */
  operation: string;
  /** The target types it may name; `null` is no target. */
  targets: ReadonlySet<string | null>;
}

/**
 * The audit actions a computer reports. A producer that moves onto records
 * adds its own here, in the same change (S7).
 */
const AUDIT_ACTIONS = new Map<string, AuditActionRule>([
  ['relay.passkey.removed-stale', { operation: 'remove', targets: new Set(['session-relay']) }],
  [
    'local_browser.profiles.planted_link',
    { operation: 'remove', targets: new Set(['browser-profile']) },
  ],
  ['local_browser.profiles.root_not_directory', { operation: 'remove', targets: new Set([null]) }],
]);

/** Characters a row never shows when another computer wrote them: controls, format characters, line and paragraph separators. */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * Text as the space shows it: this Mac's own unchanged (R1); another
 * computer's with every unshown character dropped (S8). `undefined` when
 * nothing is left to show.
 *
 * @param text - The record's text.
 * @param ctx - Whether the record came from this Mac's own sink.
 */
function shownText(text: string, ctx: RecordContext): string | undefined {
  if (ctx.local === true) return text;
  const shown = text.replace(UNSHOWN, '').trim();
  return shown.length > 0 ? shown : undefined;
}

/** {@link shownText} for an optional field: absent and `null` stay as they are. */
function shownOptional<T extends string | null | undefined>(
  text: T,
  ctx: RecordContext
): T | string | undefined {
  return typeof text === 'string' ? shownText(text, ctx) : text;
}

/**
 * The record's agent, from the space's directory, when its actor is one.
 *
 * @param record - A checked record.
 * @param ports - The registered ports.
 * @throws {@link RecordWriterNotReadyError} when the actor is an agent and no directory is registered.
 */
export function agentOfRecord(record: ComputerRecord, ports: RecordPorts): RecordAgent | undefined {
  if (record.actor.kind !== 'agent') return undefined;
  return portOf(ports, 'agentOf', record.kind)(record.actor.agentId);
}

/**
 * A tool use: an audit row, its actor and source from the ambient audit scope
 * as today; or a runtime's tool call, its actor the record's agent at its home,
 * or an agent DorkOS cannot name when a runtime acted.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Whether it was written: an action off the closed list, another
 *   operation or a change (S7) writes nothing.
 */
export function writeToolUse(record: ComputerRecordOf<'tool_use'>, ports: RecordPorts): boolean {
  const { entry } = record;
  if (entry.via === 'audit') {
    const { via: _via, ...input } = entry;
    const rule = AUDIT_ACTIONS.get(input.action);
    if (!rule || rule.operation !== input.operation || input.change !== undefined) return false;
    if (!rule.targets.has(input.target?.type ?? null)) return false;
    return portOf(ports, 'audit', record.kind)(input);
  }
  const toolCall = portOf(ports, 'toolCall', record.kind);
  if (record.chatId === undefined) return false;
  const agent = agentOfRecord(record, ports);
  if (record.actor.kind === 'agent' && !agent) return false;
  toolCall(
    {
      runtime: entry.runtime,
      sessionId: record.chatId,
      toolCallId: entry.toolCallId,
      name: entry.name,
      input: entry.input,
      ...(entry.helperId ? { helperId: entry.helperId } : {}),
      ...(agent ? { agentPath: agent.path } : {}),
    },
    entry.outcome,
    entry.error
  );
  return true;
}

/**
 * The label of an Activity line's actor: DorkOS, or an account advisor. An
 * advisor named by id must be the one the space has registered, and the label
 * is the registered one, never the record's word (S-A).
 */
function activityLabel(
  record: ComputerRecordOf<'activity'>,
  ports: RecordPorts,
  ctx: RecordContext
): string | undefined {
  if (record.by === 'dorkos') return DORKOS_LABEL;
  // Another computer's advisor line names the advisor, which the space must have registered.
  if (record.advisorId === undefined) return ctx.local === true ? ADVISOR_LABEL : undefined;
  const registered = portOf(ports, 'advisor', record.kind)();
  return registered !== undefined && registered === record.advisorId ? registered : undefined;
}

/**
 * One Activity line, by DorkOS or an account advisor as today's producers
 * write it. The person's own act is never a record: the space decides it.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Whether the record came from this Mac's own sink.
 * @returns Whether it was written: an advisor the space has not registered, or
 *   a summary with nothing left to show, writes nothing.
 */
export function writeActivity(
  record: ComputerRecordOf<'activity'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  const activity = portOf(ports, 'activity', record.kind);
  const actorLabel = activityLabel(record, ports, ctx);
  const summary = shownText(record.summary, ctx);
  if (actorLabel === undefined || summary === undefined) return false;
  const {
    kind: _kind,
    actor: _actor,
    at: _at,
    runId: _runId,
    chatId: _chatId,
    by: _by,
    advisorId: _advisorId,
    ...event
  } = record;
  void activity.emit({
    actorType: 'system',
    actorLabel,
    ...event,
    summary,
    ...(event.resourceLabel !== undefined
      ? { resourceLabel: shownOptional(event.resourceLabel, ctx) ?? null }
      : {}),
  });
  return true;
}

/**
 * One Full-autonomy action's Activity line, by the record's agent.
 *
 * @param record - The checked record; its chat is the action's chat.
 * @param ports - The registered ports.
 * @param ctx - Whether the record came from this Mac's own sink.
 * @returns Whether it was written.
 */
export function writeFullAction(
  record: ComputerRecordOf<'full_action'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  const fullAction = portOf(ports, 'fullAction', record.kind);
  const agent = agentOfRecord(record, ports);
  if (!agent) return false;
  const { kind: _kind, actor: _actor, at: _at, runId: _runId, chatId, ...action } = record;
  const did = shownText(action.did, ctx);
  const limit = shownText(action.limit, ctx);
  if (did === undefined || limit === undefined) return false;
  const summary = shownOptional(action.summary, ctx);
  fullAction({
    ...action,
    did,
    limit,
    ...(action.summary !== undefined ? { summary } : {}),
    agentPath: agent.path,
    agentName: agent.name,
    ...(chatId !== undefined ? { sessionId: chatId } : {}),
  });
  return true;
}

/**
 * One config section's write, logged and recorded as today. Only this Mac's
 * own: the row keeps the section's values (credential references, never
 * secrets) and names this install's settings, which no other computer's write
 * may do. A computer's write will carry setting names only (S5, W14); until
 * then one from another computer is refused.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Whether the record came from this Mac's own sink.
 * @returns Whether it was written.
 */
export function writeConfigWrite(
  record: ComputerRecordOf<'config_write'>,
  ports: RecordPorts,
  ctx: RecordContext
): boolean {
  if (ctx.local !== true) return false;
  const configWrite = portOf(ports, 'configWrite', record.kind);
  const section = record.section as keyof UserConfig;
  configWrite(record.subsystem, section, record.before, record.after);
  return true;
}

/**
 * Sign-in evidence, to the MCP revocation watch, for the checked chat. The
 * folder it probes is the checked agent's home, never a folder the record names.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Whether it was handed on.
 */
export function writeMcpEvidence(
  record: ComputerRecordOf<'mcp_sign_in_evidence'>,
  ports: RecordPorts
): boolean {
  const mcpEvidence = portOf(ports, 'mcpEvidence', record.kind);
  const agent = agentOfRecord(record, ports);
  if (!agent) return false;
  mcpEvidence({ sessionId: record.chatId, cwd: agent.path, serverNames: [...record.serverNames] });
  return true;
}
