/**
 * The writers for the audit-side records: each calls the function the
 * computer code calls today, through its port, so the rows are the same (spec
 * `computer-side-starts-alone` §5.5, proof R1).
 *
 * No record names who acted beyond its stamped actor. An agent's name and home
 * come from the space's own agent directory, by the actor's id, after the
 * record's run or chat was checked; a record whose agent the directory does
 * not know writes nothing. An Activity line is DorkOS's or an account
 * advisor's, as today's producers write it. A computer's record never reads
 * as a person's.
 *
 * @module services/runs/records/audit
 */
import type { ComputerRecord, ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { UserConfig } from '@dorkos/shared/config-schema';
import { portOf, type RecordAgent, type RecordContext, type RecordPorts } from './ports.js';

/** What today's Activity lines by DorkOS and by an advisor call their actor. */
const DORKOS_LABEL = 'DorkOS';
const ADVISOR_LABEL = 'Account advisor';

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
 * @returns Whether it was written.
 */
export function writeToolUse(record: ComputerRecordOf<'tool_use'>, ports: RecordPorts): boolean {
  const { entry } = record;
  if (entry.via === 'audit') {
    const { via: _via, ...input } = entry;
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
 * One Activity line, by DorkOS or an account advisor as today's producers
 * write it. The person's own act is never a record: the space decides it.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Always `true`.
 */
export function writeActivity(record: ComputerRecordOf<'activity'>, ports: RecordPorts): boolean {
  const activity = portOf(ports, 'activity', record.kind);
  const {
    kind: _kind,
    actor: _actor,
    at: _at,
    runId: _runId,
    chatId: _chatId,
    by,
    advisorId,
    ...event
  } = record;
  void activity.emit({
    actorType: 'system',
    actorLabel: by === 'dorkos' ? DORKOS_LABEL : (advisorId ?? ADVISOR_LABEL),
    ...event,
  });
  return true;
}

/**
 * One Full-autonomy action's Activity line, by the record's agent.
 *
 * @param record - The checked record; its chat is the action's chat.
 * @param ports - The registered ports.
 * @returns Whether it was written.
 */
export function writeFullAction(
  record: ComputerRecordOf<'full_action'>,
  ports: RecordPorts
): boolean {
  const fullAction = portOf(ports, 'fullAction', record.kind);
  const agent = agentOfRecord(record, ports);
  if (!agent) return false;
  const { kind: _kind, actor: _actor, at: _at, runId: _runId, chatId, ...action } = record;
  fullAction({
    ...action,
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
