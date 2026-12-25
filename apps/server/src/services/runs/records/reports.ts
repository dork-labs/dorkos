/**
 * The writers for the kinds only another computer reports (step W14): its
 * relay's own events, and a runtime's project config it saw. Each line is the
 * home's own words from a fixed table; the record gives only a kind, ids and
 * counts. A record from this Mac's own sink is refused: its producers keep
 * writing their rows directly.
 *
 * - **A relay event** (Security M2) is an audit row under the computer's own
 *   `computer_relay.*` action, acted by the home's system account (never the
 *   owner or any person), its source naming the computer, readable by the
 *   owner only. Its target types are the computer's own (`computer_device`,
 *   `computer_passkey`), so it never shows in a home device's history. It is
 *   a report: nothing on the home acts on it. At most an hour's cap per computer.
 *   A refusal from the home goes to the home's admins instead.
 * - **A relayed action** (Security's C6 ruling) is a person's act from the
 *   web: the home's own owner's row under `computer_relay.*`, readers from the
 *   home's table keyed by the action, the line from the home's own table.
 * - **A project config line** is an Activity line labelled as a linked
 *   computer's, never DorkOS's, on a run of that runtime, once per computer,
 *   kind, folder and file list. It names the folder by its last segment only
 *   when that is a plain name (no spaces, so it can never read as a
 *   sentence), else "a folder", and the count. It names no level: the home
 *   keeps a running turn's level only once the turn ends, and never takes one
 *   from the computer.
 *
 * @module services/runs/records/reports
 */
import { RELAY_ACTION_LINES, type ComputerRecordOf } from '@dorkos/shared/computer-records';
import { cleanResourceId } from './clean.js';
import {
  portOf,
  type ComputerRelayRow,
  type RecordContext,
  type RecordPorts,
  type RelayRowWho,
} from './ports.js';

type RelayAction = ComputerRecordOf<'relay_event'>['action'];

/** Why a linked computer's home refused it, as the row says it. */
const REFUSAL_SUMMARY = {
  unrecognised: 'A linked computer’s home did not recognise it',
  unproved: 'A linked computer could not prove its home is the home',
  duplicate: 'Another copy of a linked computer was connected to its home',
} as const;

/** Each relay action's row: its operation, outcome and words, all the home's own. */
const RELAY_ROWS: {
  [A in RelayAction]: (record: ComputerRecordOf<'relay_event'>) => ComputerRelayRow;
} = {
  'computer_relay.device.new': (record) => ({
    action: 'computer_relay.device.new',
    operation: 'access',
    outcome: 'ok',
    summary: 'A new device used chat from the web on a linked computer',
    target: { type: 'computer_device', id: record.deviceRef! },
  }),
  'computer_relay.home.refused': (record) => ({
    action: 'computer_relay.home.refused',
    operation: 'auth',
    outcome: 'refused',
    summary: REFUSAL_SUMMARY[record.refusal!],
    error: record.refusal!,
    target: null,
  }),
  'computer_relay.passkey.added': (record) => ({
    action: 'computer_relay.passkey.added',
    operation: 'create',
    outcome: 'ok',
    summary: 'A linked computer added an approval key',
    target: { type: 'computer_passkey', id: record.keyRef! },
  }),
  'computer_relay.passkey.removed': (record) => ({
    action: 'computer_relay.passkey.removed',
    operation: 'remove',
    outcome: 'ok',
    summary: 'A linked computer removed an approval key',
    target: { type: 'computer_passkey', id: record.keyRef! },
  }),
};

/**
 * Most relay rows one computer writes in an hour; more are dropped, so none fills the log.
 *
 * @internal Exported for testing.
 */
export const RELAY_ROWS_PER_HOUR = 60;
const HOUR_MS = 60 * 60 * 1_000;
/** Each computer's relay rows this hour: when the hour began, and how many. */
const relayHours = new Map<string, { since: number; rows: number }>();

/** Whether a computer may write one more relay row now, counting it when it may. */
function relayRowAllowed(hostId: string, now: number): boolean {
  const hour = relayHours.get(hostId);
  if (!hour || now - hour.since >= HOUR_MS) {
    relayHours.set(hostId, { since: now, rows: 1 });
    return true;
  }
  if (hour.rows >= RELAY_ROWS_PER_HOUR) return false;
  hour.rows += 1;
  return true;
}

/**
 * Another computer's relay event, as an audit row in the home's own words, at
 * most {@link RELAY_ROWS_PER_HOUR} an hour per computer.
 *
 * @param record - The checked record; its schema holds exactly its action's id field.
 * @param ports - The registered ports.
 * @param ctx - Where it came from: only another computer's is written.
 * @param now - The clock (ms); the wall clock when not given.
 * @returns Whether it was written.
 */
export function writeRelayEvent(
  record: ComputerRecordOf<'relay_event'>,
  ports: RecordPorts,
  ctx: RecordContext = {},
  now: number = Date.now()
): boolean {
  if (ctx.local !== false || ctx.reportedBy === undefined) return false;
  if (!relayRowAllowed(ctx.reportedBy.hostId, now)) return false;
  return portOf(ports, 'computerRelay', record.kind)(
    RELAY_ROWS[record.action](record),
    ctx.reportedBy.hostId,
    RELAY_EVENT_WHO[record.action]
  );
}

/**
 * Who each relay event's row names and who reads it: always the home's system
 * account. A refusal from the home is about the computer's link, not anything
 * a person did, so its admins read it, as an agent computer's own row is read
 * today; the rest are the owner's alone.
 */
const RELAY_EVENT_WHO: { [A in RelayAction]: RelayRowWho } = {
  'computer_relay.device.new': { actor: 'system', readers: 'owner' },
  'computer_relay.home.refused': { actor: 'system', readers: 'admins' },
  'computer_relay.passkey.added': { actor: 'system', readers: 'owner' },
  'computer_relay.passkey.removed': { actor: 'system', readers: 'owner' },
};

type RelayActionName = ComputerRecordOf<'relay_action'>['action'];

/**
 * Who each relayed action's row names and who reads it (Security's C6 ruling):
 * a person took each one from the web, so it is the home's own owner's, read
 * by the owner alone, as this Mac's own relay rows are. The record carries no
 * person and no readers; only this table decides.
 */
const RELAY_ACTION_WHO: { [A in RelayActionName]: RelayRowWho } = {
  'relay.request': { actor: 'owner', readers: 'owner' },
  'relay.connection.closed': { actor: 'owner', readers: 'owner' },
  'relay.chats.list': { actor: 'owner', readers: 'owner' },
  'relay.session.stream': { actor: 'owner', readers: 'owner' },
  'relay.session.stream.closed': { actor: 'owner', readers: 'owner' },
  'relay.session.send': { actor: 'owner', readers: 'owner' },
  'relay.session.interrupt': { actor: 'owner', readers: 'owner' },
  'relay.interaction.challenge': { actor: 'owner', readers: 'owner' },
  'relay.interaction.approval': { actor: 'owner', readers: 'owner' },
  'relay.interaction.respond': { actor: 'owner', readers: 'owner' },
  'relay.passkey.removed-damaged': { actor: 'owner', readers: 'owner' },
};

/** What a relayed action's row acted on: the computer's own chat or agent, or its keys file. */
function relayActionTarget(record: ComputerRecordOf<'relay_action'>): ComputerRelayRow['target'] {
  if (record.action === 'relay.passkey.removed-damaged') {
    return { type: 'computer_passkey', id: 'approval-keys-file' };
  }
  if (record.agentRef !== undefined) return { type: 'computer_agent', id: record.agentRef };
  if (record.sessionRef !== undefined) return { type: 'computer_session', id: record.sessionRef };
  return null;
}

/** What a relayed approval decided, by its decision, digest and the passkey's digest. */
function relayActionChange(
  record: ComputerRecordOf<'relay_action'>
): ComputerRelayRow['change'] | undefined {
  const change = [
    ...(record.decision ? [{ field: 'decision', after: record.decision }] : []),
    ...(record.inputSha256 ? [{ field: 'inputSha256', after: record.inputSha256 }] : []),
    ...(record.passkeyDigest
      ? // Cut to 24: the audit log hides a run of 32 or more hex characters as a token.
        [{ field: 'passkey', after: `sha256:${record.passkeyDigest.slice(0, 24)}` }]
      : []),
  ];
  return change.length > 0 ? change : undefined;
}

/**
 * Most relayed-action rows one computer writes in an hour; more are dropped, so
 * none fills the log. Every message sent from the web is one.
 *
 * @internal Exported for testing.
 */
export const RELAY_ACTION_ROWS_PER_HOUR = 1_000;
/** Each computer's relayed-action rows this hour. */
const actionHours = new Map<string, { since: number; rows: number }>();

/**
 * Another computer's relayed action (Security's C6 ruling), as an audit row in
 * the home's own words under the computer's own `computer_relay.*` action: its
 * person is the home's own owner, who reads it is the home's table's, and its
 * line, reason and ids come from closed lists. At most
 * {@link RELAY_ACTION_ROWS_PER_HOUR} an hour per computer.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Where it came from: only another computer's is written.
 * @param now - The clock (ms); the wall clock when not given.
 * @returns Whether it was written.
 */
export function writeRelayAction(
  record: ComputerRecordOf<'relay_action'>,
  ports: RecordPorts,
  ctx: RecordContext = {},
  now: number = Date.now()
): boolean {
  if (ctx.local !== false || ctx.reportedBy === undefined) return false;
  const { hostId } = ctx.reportedBy;
  const hour = actionHours.get(hostId);
  if (!hour || now - hour.since >= HOUR_MS) actionHours.set(hostId, { since: now, rows: 1 });
  else if (hour.rows >= RELAY_ACTION_ROWS_PER_HOUR) return false;
  else hour.rows += 1;
  const change = relayActionChange(record);
  return portOf(ports, 'computerRelay', record.kind)(
    {
      action: `computer_${record.action}`,
      operation: record.operation,
      outcome: record.outcome,
      summary: RELAY_ACTION_LINES[record.line],
      ...(record.reason ? { error: record.reason } : {}),
      target: relayActionTarget(record),
      ...(change ? { change } : {}),
    },
    hostId,
    RELAY_ACTION_WHO[record.action]
  );
}

/** What each project config line says, from the runtime, the folder's last segment and the count. */
const PROJECT_CONFIG_SUMMARY: {
  [K in ComputerRecordOf<'project_config_seen'>['activityKind']]: (
    folder: string,
    count: number
  ) => string;
} = {
  'codex_project_config.loaded': (folder, count) =>
    `Codex on a linked computer loaded ${count} project config ${count === 1 ? 'file' : 'files'} in ${folder}.`,
  'opencode_project_plugins.restarted': (folder) =>
    `OpenCode on a linked computer restarted because ${folder} gained its own plugins.`,
};

/** A folder name a line may show as it is: no spaces, so it can never read as a sentence. */
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]{1,64}$/u;

/** The runtime each project config line is about. */
const RUNTIME_OF = {
  'codex_project_config.loaded': 'codex',
  'opencode_project_plugins.restarted': 'opencode',
} as const;

/** Lines already written, so a computer's repeats write one (bounded, oldest forgotten). */
const SEEN_MAX = 2_000;
const seenLines = new Set<string>();

/** A folder's last segment as a line may show it, or "a folder" when it is not plain. */
function folderWord(folder: string): string {
  const segment =
    folder
      .split(/[\\/]/u)
      .filter((one) => one.length > 0)
      .at(-1) ?? '';
  return PLAIN_SEGMENT.test(segment) ? segment : 'a folder';
}

/** Whether this line was already written; remembers it when not. */
function alreadySeen(key: string): boolean {
  if (seenLines.has(key)) return true;
  seenLines.add(key);
  if (seenLines.size > SEEN_MAX) seenLines.delete(seenLines.values().next().value!);
  return false;
}

/**
 * A runtime's project config another computer saw, as an Activity line in the
 * home's own words: only on a run of that runtime, once per computer, kind,
 * folder and file list.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Where it came from and its checked run: only another computer's is written.
 * @returns Whether it was written.
 */
export function writeProjectConfigSeen(
  record: ComputerRecordOf<'project_config_seen'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  if (ctx.local !== false || ctx.reportedBy === undefined) return false;
  if (ctx.run?.runtime !== RUNTIME_OF[record.activityKind]) return false;
  const activity = portOf(ports, 'activity', record.kind);
  const resourceId = cleanResourceId(record.folder);
  if (resourceId === undefined) return false;
  const key = [ctx.reportedBy.hostId, record.activityKind, resourceId, record.filesDigest];
  if (alreadySeen(key.join('\n'))) return true;
  const folder = folderWord(record.folder);
  void activity.emit({
    actorType: 'system',
    actorLabel: 'Linked computer',
    category: 'system',
    eventType: record.activityKind,
    resourceType: 'folder',
    resourceId,
    summary: PROJECT_CONFIG_SUMMARY[record.activityKind](folder, record.fileCount),
    metadata: {
      fileCount: record.fileCount,
      filesDigest: record.filesDigest,
      reportedBy: ctx.reportedBy,
    },
  });
  return true;
}
