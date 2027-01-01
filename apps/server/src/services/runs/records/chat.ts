/**
 * The writers for marks, seat failures, beats, notices and re-keys: each
 * calls the function the computer code calls today, through the port the boot
 * registered for it (spec `computer-side-starts-alone` §5.5).
 *
 * @module services/runs/records/chat
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import { agentOfRecord, folderAgentOfRun } from './audit.js';
import { computerWord } from './clean.js';
import { andMore, LINES_PER_HOUR, lineAllowed, NOTABLE_LINES_PER_HOUR } from './hourly-cap.js';
import { portOf, type RecordContext, type RecordPorts } from './ports.js';
import type { ReadMarkSource } from '../../core/turn-power/mark-record/mark-source.js';

/** A sign-in's own facts. */
type SigninNotice = Extract<
  ComputerRecordOf<'notice'>['notice'],
  { notificationKind: 'account.signin_review' }
>;

/**
 * One mark on a run's or a chat's turn. Each only adds: outside words are
 * noted only as outside, a carried level merges into the stricter of the two
 * levels (`carryTurnLevel`, which carries the room words too) and never
 * replaces what the new id holds, and a teammate turn's cost only counts up.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - The run it was checked against, if it names one.
 * @returns Whether it was written.
 */
export function writeMark(
  record: ComputerRecordOf<'mark_raised'>,
  ports: RecordPorts,
  ctx: RecordContext
): boolean {
  const { raised, kind } = record;
  if (raised.mark === 'alias_level') {
    const source = { local: ctx.local === true };
    portOf(ports, 'carryLevel', kind)(raised.fromChatId, raised.toChatId, source);
    return true;
  }
  if (raised.mark === 'teammate_meter') {
    const teammateCost = portOf(ports, 'teammateCost', kind);
    if (!ctx.run) return false;
    teammateCost(ctx.run, raised.costUsd);
    return true;
  }
  const chatId = record.chatId ?? ctx.run?.sessionId;
  if (raised.mark === 'outside_text') {
    const outsideText = portOf(ports, 'outsideText', kind);
    if (chatId === undefined) return false;
    outsideText(chatId);
    return true;
  }
  if (raised.mark === 'outsider') {
    const outsider = portOf(ports, 'outsider', kind);
    if (chatId === undefined) return false;
    // An older computer names any runtime tool `tool`; the space reads that as unknown.
    const given = raised.source;
    const source = (given?.kind === 'tool' ? { ...given, kind: 'unknown' } : given) as
      ReadMarkSource | undefined;
    const readers = readersOf(record, ports, ctx);
    if (readers.length > 1) portOf(ports, 'readByAny', kind)(chatId, readers, source);
    // What makes a read trusted, or ties it to a room's post, is only this Mac's own to say.
    else outsider(chatId, readers[0], ctx.local ? source : claimless(source), raised.callId);
    return true;
  }
  if (raised.mark === 'read_ended') {
    const readEnded = portOf(ports, 'readEnded', kind);
    if (chatId === undefined) return false;
    readEnded(chatId, raised.callId);
    return true;
  }
  if (raised.mark === 'cleared_read') {
    const clearedRead = portOf(ports, 'clearedRead', kind);
    if (chatId === undefined) return false;
    clearedRead(chatId, readersOf(record, ports, ctx)[0]);
    return true;
  }
  const roomWords = portOf(ports, 'roomWords', kind);
  if (chatId === undefined) return false;
  roomWords(chatId);
  return true;
}

/**
 * Whose trusted sources and "Outside text" setting a read goes by: on this Mac, who the chat launched
 * as; elsewhere, the run's agent, else the agent whose folder it runs in. Never empty.
 */
function readersOf(
  record: ComputerRecordOf<'mark_raised'>,
  ports: RecordPorts,
  ctx: RecordContext
): readonly (string | undefined)[] {
  const agent = agentOfRecord(record, ports) ?? folderAgentOfRun(record, ports, ctx);
  const launched = ctx.local && ctx.run ? ports.readers?.(ctx.run.sessionId) : undefined;
  return launched ?? [agent?.path];
}

/** A source without what the trusted-source check reads: another computer's read always marks. */
function claimless(source: ReadMarkSource | undefined): ReadMarkSource | undefined {
  if (source === undefined) return undefined;
  const { kind, tool } = source;
  switch (kind) {
    // Connected-app reads run on the space side; a computer's word for one names no connection.
    case 'connector':
      return { kind: 'unknown', tool };
    case 'shell-network':
      return { kind, tool, verb: source.verb, host: source.host, repo: source.repo };
    case 'web':
      return { kind, tool, host: source.host };
    case 'mcp':
      return { kind, tool, server: source.server };
    case 'file-place':
      return { kind, tool, place: source.place };
    default:
      return source;
  }
}

/**
 * A tool call a gate on the computer refused because the turn is marked. The
 * turn and its agent are the run's, from the space's own run record and
 * directory, or for a run with no agent the agent whose folder it runs in, so
 * a record with no run writes nothing.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - The run it was checked against.
 * @returns Whether it was written.
 */
export function writeMarkRefused(
  record: ComputerRecordOf<'mark_refused'>,
  ports: RecordPorts,
  ctx: RecordContext
): boolean {
  const markRefused = portOf(ports, 'markRefused', record.kind);
  if (!ctx.run) return false;
  const agentPath = (agentOfRecord(record, ports) ?? folderAgentOfRun(record, ports, ctx))?.path;
  const turn = { sessionId: ctx.run.sessionId, ...(agentPath !== undefined ? { agentPath } : {}) };
  markRefused(turn, record.toolRef, record.gate);
  return true;
}

/**
 * A room chat's failed turn, kept for one recovery. Its account folder is a
 * folder on the computer that reported it, so only this Mac's own record is
 * kept: the home never looks a computer's folder up on its own disk (S-E).
 * One from another computer keeps nothing, so a restart refuses its recovery.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Whether the record came from this Mac's own sink.
 * @returns Whether it was kept.
 */
export function writeSeatFailed(
  record: ComputerRecordOf<'seat_failed'>,
  ports: RecordPorts,
  ctx: RecordContext
): boolean {
  if (ctx.local !== true) return false;
  const seatFailed = portOf(ports, 'seatFailed', record.kind);
  const agentPath = agentOfRecord(record, ports)?.path;
  const { chatId, dispatchId, entryId, root, inference, billing } = record;
  seatFailed(chatId, agentPath, { dispatchId, entryId, root, inference, billing });
  return true;
}

/**
 * A message that is not a beat.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Always `true`.
 */
export function writeBeatNoted(
  record: ComputerRecordOf<'beat_noted'>,
  ports: RecordPorts
): boolean {
  portOf(ports, 'beatNoted', record.kind)(record.chatId);
  return true;
}

/**
 * A new or changed Claude sign-in on another computer: a notice, and for a changed one a line in
 * Activity too, as on a Mac (`notifications/emitters/account-signin-review.ts`). A Mac's own never
 * comes as a record.
 */
function writeSignin(
  record: ComputerRecordOf<'notice'>,
  { accountId, change, orgChanged, fingerprint }: SigninNotice,
  ports: RecordPorts,
  { reportedBy }: RecordContext
): boolean {
  if (!reportedBy) return false;
  const { hostId } = reportedBy;
  const notice = portOf(ports, 'notice', record.kind);
  const activity = portOf(ports, 'activity', record.kind);
  const where = computerWord(ports, hostId);
  const place = `${where[0]!.toUpperCase()}${where.slice(1)}`;
  const isNew = change === 'new';
  const what = isNew
    ? `New Claude sign-in on ${where}`
    : `${place}'s Claude sign-in changed${orgChanged ? ', to one in another organization' : ''}`;
  const line = (more?: number) =>
    void activity.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: isNew ? 'account.login_new' : 'account.login_changed',
      resourceType: 'account',
      resourceId: fingerprint,
      summary: `${what}${more === undefined ? '' : andMore(more)}`,
      metadata: {
        accountId,
        orgChanged: orgChanged === true,
        ...(more !== undefined ? { more } : {}),
        reportedBy,
      },
    });
  const raise = () => notice(record, undefined, { hostId, name: isNew ? where : place });
  // Past the cap a new one has no notice, and Activity counts it. A changed one has its own line
  // up to a higher cap, so its notice needs no count.
  if (isNew) {
    if (lineAllowed({ hostId, kind: 'new sign-in' }, LINES_PER_HOUR, line)) raise();
    return true;
  }
  if (lineAllowed({ hostId, kind: 'changed sign-in notice' }, LINES_PER_HOUR, () => {})) raise();
  if (lineAllowed({ hostId, kind: 'changed sign-in' }, NOTABLE_LINES_PER_HOUR, line)) line();
  return true;
}

/**
 * A notice, rendered and raised by the space side's own notification registry.
 * A notice about an agent is named from the space's own directory (M4), and
 * refused when the directory does not know it.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Where it came from.
 * @returns Whether it was written.
 */
export function writeNotice(
  record: ComputerRecordOf<'notice'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  if (record.notice.notificationKind === 'account.signin_review') {
    return writeSignin(record, record.notice, ports, ctx);
  }
  const notice = portOf(ports, 'notice', record.kind);
  const agent = agentOfRecord(record, ports);
  if (record.notice.notificationKind === 'agent.folder_rules_too_long' && !agent) return false;
  notice(record, agent);
  return true;
}

/**
 * A re-key: the space rows move with it. Both ids, whether it is required and
 * where each id is placed are the port's to decide from the space's own data
 * (M3). A required re-key with nowhere to move its rows throws, so the re-key
 * rolls back whole.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Whether the record came from this Mac's own sink.
 * @returns Always `true`.
 * @throws When no port moves the rows, or the port refuses the re-key.
 */
export function writeChatRekeyed(
  record: ComputerRecordOf<'chat_rekeyed'>,
  ports: RecordPorts,
  ctx: RecordContext
): boolean {
  portOf(ports, 'chatRekeyed', record.kind)(record, { local: ctx.local === true });
  return true;
}

/**
 * A renamed chat's level and marks, carried to the id it goes by now and
 * merged into the stricter of the two; the old id keeps its own. Which ids the
 * record may name was decided from the run record (`renamed.ts`).
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @returns Always `true`.
 */
export function writeChatRenamed(
  record: ComputerRecordOf<'chat_renamed'>,
  ports: RecordPorts
): boolean {
  portOf(ports, 'renamed', record.kind)(record.fromChatId, record.toChatId);
  return true;
}
