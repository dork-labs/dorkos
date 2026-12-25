/**
 * A chat a caller other than the person started on another computer, or was
 * refused there (Security's S7 ruling, C23b part 2b), as its home's own audit
 * row. The record carries closed lists and ids only; the home composes the
 * row: its line from the table below, its change rows from the record's
 * closed fields, and its actor the run's agent, a claim the sink already held
 * against the run. A record with no run is DorkOS's own, never a guess.
 *
 * A Mac's own launches never come here: its launch rows go straight to its
 * audit log, as they always did (`session/launch/launch-audit.ts`).
 *
 * @module services/runs/records/launch
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { portOf, type RecordContext, type RecordPorts } from './ports.js';

type RefusalCode = NonNullable<ComputerRecordOf<'launch_change'>['refusal']>;

/** What each refusal's row says, in the home's own words. */
const REFUSAL_LINES: { [C in RefusalCode]: string } = {
  NOT_THE_CALLER: 'an agent can start a chat only as itself',
  OTHER_AGENTS_FOLDER: 'that folder belongs to another agent',
  OTHER_AGENTS_CHAT: 'that chat belongs to another agent',
  UNIDENTIFIED_LAUNCHER: "DorkOS couldn't tell which agent was asking",
  PROTECTED_FOLDER: "that folder holds DorkOS's private files",
};

/** What a row that went ahead says, by action. */
const OK_LINES: { [A in ComputerRecordOf<'launch_change'>['action']]: string } = {
  'session.launch': 'Started a chat on a linked computer',
  'session.fork': 'Forked a chat on a linked computer',
  'session.queue': 'Changed a waiting message on a linked computer',
};

/**
 * Another computer's launch row, in the home's own words.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Where it came from: only another computer's is written.
 * @returns Whether it was written.
 */
export function writeLaunchChange(
  record: ComputerRecordOf<'launch_change'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  if (ctx.local !== false || ctx.reportedBy === undefined) return false;
  // The run vouched for its agent (the sink held the actor against it); with no run it is DorkOS's.
  const agentPath =
    ctx.run !== undefined && record.actor.kind === 'agent'
      ? ports.agentOf?.(record.actor.agentId)?.path
      : undefined;
  const summary = record.refusal
    ? `Refused: ${REFUSAL_LINES[record.refusal]}`
    : OK_LINES[record.action];
  return portOf(ports, 'computerLaunch', record.kind)(
    {
      action: record.action,
      operation: 'execute',
      outcome: record.outcome,
      summary,
      target: { type: 'session', id: record.sessionRef },
      ...(record.refusal ? { error: record.refusal } : {}),
      ...(record.change.length > 0
        ? { change: record.change.map(({ field, after }) => ({ field, after })) }
        : {}),
    },
    ctx.reportedBy.hostId,
    agentPath
  );
}
