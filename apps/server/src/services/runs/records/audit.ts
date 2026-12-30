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
 * (S7), so no record reads as a settings change or a grant. An audit row's
 * actor comes from the ambient audit scope, so only this Mac's own sink may
 * report one (M2). Another computer's runtime tool call is that run's agent's
 * or runtime's, and its row's source names the computer (`via: 'computer'`,
 * step W14), kept apart from this home's own decisions. Activity and
 * Full-autonomy text that reaches a person or a model is bounded by the
 * record's schema, and from another computer has every control and format
 * character dropped (S8), as do an Activity line's resource id and facts,
 * whose event must be one a computer reports; this Mac's own keeps today's
 * text unchanged (R1).
 *
 * @module services/runs/records/audit
 */
import {
  REMOTE_TOOL_INPUT_MAX,
  type ComputerRecord,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import type { UserConfig } from '@dorkos/shared/config-schema';
import { runAgentForDisplay } from '@dorkos/shared/run-schemas';
import {
  cleanFacts,
  cleanResourceId,
  cleanText,
  COMPUTER_ACTIVITY_EVENTS,
  stripUnshown,
} from './clean.js';
import { portOf, type RecordAgent, type RecordContext, type RecordPorts } from './ports.js';

/** A tool name another computer's row may show: a tool id, never a sentence (MCP names fit). */
const PLAIN_TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/u;

/** Whether another computer's record came once the run it names was over. */
function cameLate({ local, run }: RecordContext): boolean {
  return local !== true && (run?.status === 'ended' || run?.status === 'settled');
}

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
  ['codex.full_start.refused', { operation: 'execute', targets: new Set(['session']) }],
]);

/**
 * Text as the space shows it: this Mac's own unchanged (R1); another
 * computer's with every unshown character dropped (S8). `undefined` when
 * nothing is left to show.
 *
 * @param text - The record's text.
 * @param ctx - Whether the record came from this Mac's own sink.
 */
function shownText(text: string, ctx: RecordContext): string | undefined {
  return ctx.local === true ? text : cleanText(text);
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
 * or an agent DorkOS cannot name when a runtime acted. With no run (R1), its
 * actor and runtime are the space's answer (`runless.ts`), DorkOS when it has
 * no agent, and the row says it had no run. Another computer's that came once its run was over
 * says so, with the time that computer gives.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Whether it was written: an action off the closed list, another
 *   operation or a change (S7) writes nothing.
 */
export function writeToolUse(
  record: ComputerRecordOf<'tool_use'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  const { entry } = record;
  if (entry.via === 'audit') {
    // Its actor is whoever's request is open here, so never another computer's (M2).
    if (ctx.local === false || ctx.reportedBy !== undefined) return false;
    const { via: _via, ...input } = entry;
    const rule = AUDIT_ACTIONS.get(input.action);
    if (!rule || rule.operation !== input.operation || input.change !== undefined) return false;
    if (!rule.targets.has(input.target?.type ?? null)) return false;
    return portOf(ports, 'audit', record.kind)(input);
  }
  const toolCall = portOf(ports, 'toolCall', record.kind);
  if (record.chatId === undefined) return false;
  // Another computer cuts a long input itself and names the whole by its digest (W14).
  if (ctx.local !== true) {
    if (entry.input.length > REMOTE_TOOL_INPUT_MAX) return false;
    if (entry.inputTruncated && entry.inputDigest === undefined) return false;
  }
  const { runless } = ctx;
  // With no run (R1), the agent is the space's answer, never the claim; one the directory does
  // not know is DorkOS's, so the row is kept.
  const agent = runless
    ? runless.agentId !== null
      ? portOf(ports, 'agentOf', record.kind)(runless.agentId)
      : undefined
    : agentOfRecord(record, ports);
  if (!runless && record.actor.kind === 'agent' && !agent) return false;
  // Another computer's words reach the row, and a model reading it, with nothing unshown (S8).
  // With no run, the row's runtime is the chat's own, as the space's run record says.
  const runtime = shownText(runless?.runtime ?? entry.runtime, ctx);
  const toolCallId = shownText(entry.toolCallId, ctx);
  const name = shownText(entry.name, ctx);
  if (runtime === undefined || toolCallId === undefined || name === undefined) return false;
  if (ctx.local === true) {
    // This Mac's own rows keep today's shape: the W14 fields are another computer's only.
    if (entry.phase || entry.inputTruncated || entry.inputDigest || entry.errorTruncated) {
      return false;
    }
  } else if (!PLAIN_TOOL_NAME.test(name) || (!runless && ctx.run?.runtime !== runtime)) {
    // Another computer's tool and runtime read as names, never a sentence, and the runtime is
    // its run's. A cut input's digest is checked, not kept: the row stores no input today.
    return false;
  }
  const helperId = shownOptional(entry.helperId, ctx);
  toolCall(
    {
      runtime,
      sessionId: record.chatId,
      toolCallId,
      name,
      input: ctx.local === true ? entry.input : stripUnshown(entry.input),
      ...(helperId ? { helperId } : {}),
      ...(agent ? { agentPath: agent.path } : {}),
      ...(ctx.reportedBy ? { reportedBy: ctx.reportedBy } : {}),
      ...(entry.phase ? { phase: entry.phase } : {}),
      ...(runless ? { runless: { claimDiffered: runless.claimDiffered } } : {}),
      ...(cameLate(ctx) ? { cameLate: { computerTime: record.at } } : {}),
    },
    entry.outcome,
    shownOptional(entry.error, ctx)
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
  const remote = ctx.local === true ? undefined : remoteActivity(record, ctx);
  if (remote === null) return false;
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
    ...remote,
  });
  return true;
}

/**
 * Another computer's Activity line, its id and facts cleaned and its facts
 * naming the computer that reported it; `null` when it may not be written: an
 * event no computer reports, or a resource id with nothing left to show.
 */
function remoteActivity(
  record: ComputerRecordOf<'activity'>,
  ctx: RecordContext
): { resourceId?: string | null; metadata: Record<string, unknown> } | null {
  if (!COMPUTER_ACTIVITY_EVENTS.has(record.eventType)) return null;
  let resourceId: string | null | undefined = record.resourceId;
  if (typeof resourceId === 'string') {
    resourceId = cleanResourceId(resourceId);
    if (resourceId === undefined) return null;
  }
  return {
    ...(resourceId !== undefined ? { resourceId } : {}),
    metadata: {
      ...cleanFacts(record.metadata ?? {}),
      ...(ctx.reportedBy ? { reportedBy: ctx.reportedBy } : {}),
    },
  };
}

/** Whether a runtime acts on its own run, which the space's run record says has no agent. */
function actsForAgentlessRun(record: ComputerRecord, { run }: RecordContext): boolean {
  const { actor } = record;
  return (
    actor.kind === 'runtime' &&
    run !== undefined &&
    run.agentId === null &&
    run.runtime === actor.runtime
  );
}

/**
 * The agent whose folder an agentless run's chat runs in, by this Mac's own record of the chat
 * (`RecordPorts.chatFolderAgent`), for this Mac's own record. An owner's chat in an agent's folder
 * runs as nobody, and its reads and lines still go by that agent, as they did when the launch passed
 * its home. `undefined` for a run with an agent, another computer's record, or a chat in no agent's
 * folder.
 *
 * @param record - A checked record.
 * @param ports - The registered ports.
 * @param ctx - The run it was checked against, and whether it came from this Mac's own sink.
 */
export function folderAgentOfRun(
  record: ComputerRecord,
  ports: RecordPorts,
  ctx: RecordContext
): ReturnType<NonNullable<RecordPorts['chatFolderAgent']>> {
  if (ctx.local !== true || !ctx.run || !actsForAgentlessRun(record, ctx)) return undefined;
  return ports.chatFolderAgent?.(ctx.run.sessionId);
}

/**
 * What an agentless run's line calls its actor: the agent whose folder it runs in, by the run's own
 * row, or by its chat's while the run is still starting. A label only: it decides nothing.
 */
function folderLabel(
  record: ComputerRecord,
  ports: RecordPorts,
  ctx: RecordContext
): { agentPath?: string; agentName?: string } {
  const shown = ctx.run ? runAgentForDisplay(ctx.run) : null;
  const byRun = shown !== null ? ports.agentOf?.(shown) : undefined;
  const byChat = folderAgentOfRun(record, ports, ctx);
  const named = byRun ?? byChat;
  const agentName = named?.displayName ?? named?.name;
  return {
    ...(byChat ? { agentPath: byChat.path } : {}),
    ...(agentName !== undefined ? { agentName } : {}),
  };
}

/**
 * One Full-autonomy action's Activity line, by the record's agent, called
 * what a person named it (`displayName`), else its name. A runtime may act
 * only on its own run that has no agent, as the space's run record says: the
 * line is then called by the agent whose folder it runs in, else "An agent",
 * never a person.
 *
 * @param record - The checked record; its chat is the action's chat.
 * @param ports - The registered ports.
 * @param ctx - The run it was checked against, and whether it came from this Mac's own sink.
 * @returns Whether it was written.
 */
export function writeFullAction(
  record: ComputerRecordOf<'full_action'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  const fullAction = portOf(ports, 'fullAction', record.kind);
  const agent = agentOfRecord(record, ports);
  if (!agent && !actsForAgentlessRun(record, ctx)) return false;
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
    ...(agent
      ? { agentPath: agent.path, agentName: agent.displayName ?? agent.name }
      : folderLabel(record, ports, ctx)),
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
