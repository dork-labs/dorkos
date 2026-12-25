/**
 * The mark record (spec `fewer-asks` §5.1): one `turn.marked` audit row each time a turn gains a
 * new distinct mark source, so anyone can see afterwards why a turn was marked. The source itself
 * lives only in memory (`live-outsider-turns.ts`); this is what outlives the turn and a restart.
 *
 * Record only. Nothing here decides anything: no gate reads these rows, and a row that cannot be
 * written changes nothing about the mark, which is placed first and stands either way.
 *
 * **One row per distinct source per turn**, at most {@link MAX_SOURCES_PER_TURN}: `gh` run forty
 * times against one host is one row. Distinct by kind and every field ({@link recordKey}). A turn
 * is `<session>#<serial>` (`turn-serials.ts`); with no serial, `turnId: null`.
 *
 * **What a row never holds**: message text, tool arguments, file names, full addresses. Each field
 * is a name that must fit a narrow pattern ({@link FIELD_PATTERNS}) or is dropped.
 *
 * @module services/core/turn-power/mark-record/mark-record
 */
import type { MessageOpts, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { outsideTextWord, type TrustedSource } from '@dorkos/shared/permissions';
import { logger } from '../../../../lib/logger.js';
import { turnSerialOf } from '../turn-serials.js';
import type { MarkRecordSource, MarkStartKind } from './mark-source.js';
import {
  noteOutsideStart,
  outsideStarted,
  resetBeatStartSources,
  resetSpinOffLaunches,
  START_WORDS,
  startKindOf,
  takeBeatStartSources,
  takeSpinOffLaunch,
} from './start-kind.js';

/**
 * What a mark did: `gates` holds what the turn does next; `trusted` is a read from a source the
 * owner trusts (spec `fewer-asks` §7.2), which did not mark the turn; `record-only` and `off` are
 * reads the agent's "Outside text" switch (§7.1) let through unmarked, recorded all the same;
 * `own-room-reply` is a marked turn's post into the one room whose own words were all it took
 * (§8.2.1), let through without a card; `write-back-carried` is a write back to the one connection
 * a turn and every hold it carried read, which the owner let through unasked (`should-ask.ts`), so
 * no card stood; `cleared` is a spin-off's start a person cleared its launcher's carried mark for,
 * so it started unmarked.
 */
export type MarkEffect =
  'gates' | 'trusted' | 'record-only' | 'off' | 'own-room-reply' | 'write-back-carried' | 'cleared';

/**
 * The trusted source a `trusted` row names: its id and kind, and the place it matched by name (a
 * connection, a host and its `owner/name`, a server). Never a local path.
 */
interface TrustedEntryFields {
  trustedEntry: string;
  trustedKind: TrustedSource['kind'];
  trustedMatch?: string;
}

/** The fields a `trusted` row names its entry by. */
function trustedEntryFields(entry: TrustedSource): TrustedEntryFields {
  const match =
    entry.kind === 'connection'
      ? entry.connectionId
      : entry.kind === 'host'
        ? entry.path
          ? `${entry.host}/${entry.path}`
          : entry.host
        : entry.kind === 'mcp-server'
          ? entry.server
          : undefined;
  return {
    trustedEntry: entry.id,
    trustedKind: entry.kind,
    ...(match !== undefined ? { trustedMatch: match } : {}),
  };
}

/** How many turns' sources are remembered; the oldest is forgotten first. */
const MEMORY = 10_000;

/** The most distinct sources one turn writes rows for; past it, a turn writes no more. */
const MAX_SOURCES_PER_TURN = 64;

/**
 * The pattern each field must fit to be written; a value that does not fit is dropped. Names
 * only: a tool, a server, an app, a connection, a command's first word or two, a host, a repo.
 */
const FIELD_PATTERNS = {
  connectionId: /^[\w:.-]{1,200}$/,
  toolkit: /^[\w.-]{1,80}$/,
  tool: /^[\w.:-]{1,160}$/,
  server: /^[\w.:-]{1,120}$/,
  verb: /^[a-z0-9._+-]{1,40}(?: [a-z0-9._-]{1,40})?$/i,
  host: /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i,
  repo: /^[\w.-]{1,100}\/[\w.-]{1,100}$/,
  place: /^(?:temp|downloads|room-attachments|own-folder-in-temp)$/,
  startKind:
    /^(?:stranger|room-turn|relayed|task|heartbeat|handoff|spin-off|spin-off-cleared|restart|unknown)$/,
  approvalId: /^[0-9A-HJKMNP-TV-Z]{26}$/,
  reason: /^pre-upgrade-beat-record$/,
} as const satisfies Record<string, RegExp>;

type FieldName = keyof typeof FIELD_PATTERNS;

/**
 * One source a carried hold names (spec `fewer-asks` §8.2): `connector:<id>`, a command or page by
 * `<kind>:<host>[/<owner>/<name>]`, or a kind.
 */
const CARRIED_SOURCE = String.raw`(?:connector:[\w:.-]{1,200}|(?:web|shell-network):[a-z0-9.-]{1,253}(?::\d{1,5})?(?:\/[\w.-]{1,100}\/[\w.-]{1,100})?|[a-z-]{1,40})`;
const CARRIED_SOURCE_PATTERN = new RegExp(`^${CARRIED_SOURCE}$`);

/** A carried source that passed as trusted: `<key>=<trusted entry id>`. */
const CARRIED_TRUSTED_PATTERN = new RegExp(`^${CARRIED_SOURCE}=ts_[a-z0-9]{8,40}$`);

/**
 * A source as a row records it: its kind, every field that fits its pattern, and for a carried
 * hold the sources it named.
 */
type MarkSourceFields = { kind: MarkRecordSource['kind'] } & Partial<Record<FieldName, string>> & {
    sources?: string[];
    trusted?: string[];
  };

/** One `turn.marked` row, as the mark record hands it to the audit log. */
export interface TurnMarkedRow {
  /** The marked session, by its first id. */
  sessionId: string;
  /** The agent the turn acts as, from its verified identity, when known. */
  agentPath?: string;
  /** For a turn's start: where it stands and who it is dispatched as, to name its agent. */
  place?: Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>;
  /** `<first session id>#<serial>`, or `null` when this process sent no turn on it. */
  turnId: string | null;
  /** The source's checked fields, the turn id, what the mark did, and a trusted row's entry. */
  markSource: MarkSourceFields & {
    turnId: string | null;
    effect: MarkEffect;
  } & Partial<TrustedEntryFields>;
  /** One plain line saying what marked the turn. */
  summary: string;
}

/**
 * Where rows go: the audit log, set at startup (`record/audit/turn-marked-rows.ts`). It answers
 * the stored row's id, which a later card or refusal links to (§5.2), or `undefined` when none
 * was stored.
 */
export type TurnMarkedSink = (row: TurnMarkedRow) => string | undefined;

let sink: TurnMarkedSink | undefined;

/**
 * Set where `turn.marked` rows are written, or `undefined` to write none. Called once at startup,
 * so this module never imports the audit log.
 *
 * @param next - Writes one row.
 */
export function setTurnMarkedSink(next: TurnMarkedSink | undefined): void {
  sink = next;
}

/**
 * Session (first id) → the turn its kept keys belong to, the keys already written, and the ids of
 * the rows stored for that turn, oldest first.
 */
const written = new Map<
  string,
  { turnId: string | null; keys: Set<string>; ids: string[]; unmarking: number }
>();

/** A turn's serial → the session (first id) its rows are kept under. */
const sessionOfSerial = new Map<string, string>();

/** Session (first id) → sources a turn about to start inherited, written once it has its id. */
const pendingAtStart = new Map<string, MarkRecordSource[]>();

/** Set a key as the newest, dropping the oldest past the bound. */
function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MEMORY) map.delete(map.keys().next().value!);
}

/**
 * A source's fields as a row may hold them: every field checked against its pattern, the rest
 * dropped.
 *
 * @param source - The source as a caller named it.
 * @internal Exported for testing.
 */
export function markSourceFields(source: MarkRecordSource): MarkSourceFields {
  const fields: MarkSourceFields = { kind: source.kind };
  const given = source as Partial<Record<FieldName, unknown>>;
  for (const name of Object.keys(FIELD_PATTERNS) as FieldName[]) {
    const value = given[name];
    if (typeof value === 'string' && FIELD_PATTERNS[name].test(value)) {
      fields[name] = name === 'host' ? value.toLowerCase() : value;
    }
  }
  if (source.kind !== 'carried') return fields;
  const { sources, trusted } = source as { sources?: unknown; trusted?: unknown };
  if (Array.isArray(sources)) fields.sources = checkedKeys(sources, CARRIED_SOURCE_PATTERN);
  if (Array.isArray(trusted) && trusted.length > 0) {
    fields.trusted = checkedKeys(trusted, CARRIED_TRUSTED_PATTERN);
  }
  return fields;
}

/** The strings that fit a pattern, once each, up to the per-turn bound. */
function checkedKeys(values: readonly unknown[], pattern: RegExp): string[] {
  const keys = values.filter(
    (key): key is string => typeof key === 'string' && key.length <= 400 && pattern.test(key)
  );
  return [...new Set(keys)].slice(0, MAX_SOURCES_PER_TURN);
}

/** One key per distinct source: its kind and every field it names, in a fixed order. */
function recordKey(fields: MarkSourceFields): string {
  return JSON.stringify(
    (Object.keys(FIELD_PATTERNS) as FieldName[])
      .map((name) => fields[name] ?? null)
      .concat(fields.kind, fields.sources?.join(',') ?? null, fields.trusted?.join(',') ?? null)
  );
}

/**
 * A turn's id: `<first session id>#<serial>`, or `null` when this process sent no turn on it.
 *
 * @param sessionId - The session, by its first id.
 * @internal Exported for testing.
 */
export function turnIdOf(sessionId: string): string | null {
  const serial = turnSerialOf(sessionId);
  return serial === undefined ? null : `${sessionId}#${serial}`;
}

/** How a place reads to a person. */
const PLACE_WORDS: Record<string, string> = {
  temp: 'a temp folder',
  'own-folder-in-temp': 'its own folder, which is in a temp folder',
  downloads: 'the Downloads folder',
  'room-attachments': "a room's attachments",
};

/** One plain line saying what marked the turn, or what a trusted read read. */
function summaryOf(fields: MarkSourceFields, effect: MarkEffect = 'gates'): string {
  const what = ((): string => {
    switch (fields.kind) {
      case 'connector':
        return `read ${fields.toolkit ? `a ${fields.toolkit}` : 'a connected'} account`;
      case 'shell-network':
        return fields.verb && fields.host
          ? `ran ${fields.verb} against ${fields.host}`
          : fields.verb
            ? `ran ${fields.verb}, which reaches the network`
            : 'ran a command that reaches the network';
      case 'web':
        return fields.host ? `read a page from ${fields.host}` : 'read the web';
      case 'mcp':
        return `used ${fields.server ? `the ${fields.server}` : "another server's"} tool`;
      case 'file-place':
        return `read a file in ${fields.place ? PLACE_WORDS[fields.place] : 'a folder of outside files'}`;
      case 'room':
        return 'read room messages';
      case 'chat':
        return 'read words from another chat';
      case 'memory':
        return 'read a memory note';
      case 'dorkos-tool':
        return 'read outside words through a DorkOS tool';
      case 'start':
        return START_WORDS[fields.startKind as MarkStartKind] ?? 'started marked';
      case 'carried':
        return fields.sources
          ? `took a hold another chat's message carried, read from ${fields.sources.join(', ') || 'no recorded source'}`
          : 'took a mark carried over from another conversation';
      case 'previous-turn':
        return 'kept the mark its previous turn left';
      default:
        return fields.reason
          ? 'read what an earlier heartbeat raised, from before DorkOS kept its mark'
          : 'read words from a source DorkOS could not name';
    }
  })();
  if (effect === 'trusted') return `A turn ${what}, a source you trust, so it stays unmarked.`;
  if (effect === 'cleared') return `A turn ${what}.`;
  // The stop in the words the app's control and history use.
  if (effect === 'record-only' || effect === 'off') {
    return `A turn ${what}. Outside text is ${outsideTextWord(effect)}: nothing held.`;
  }
  if (effect === 'own-room-reply') {
    return "A turn's reply into the room whose own words were all it read was let through without asking.";
  }
  if (effect === 'write-back-carried') {
    const app = fields.toolkit
      ? `a ${fields.toolkit[0]!.toUpperCase()}${fields.toolkit.slice(1)}`
      : 'a connected';
    return (
      `A turn wrote back to ${app} account without asking: it and every hold it carried read ` +
      'only that account and sources you trust, and you let agents write back to it.'
    );
  }
  return `A turn ${what}, so DorkOS can't vouch for what it says next.`;
}

/** Who a row names: the agent by its home, or, for a turn's start, where the turn stands. */
type RowAgent = Pick<TurnMarkedRow, 'agentPath' | 'place'>;

/** Write one row for a source this turn has not recorded yet; the stored row's id, if any. */
function writeRow(
  sessionId: string,
  agent: RowAgent,
  source: MarkRecordSource,
  effect: MarkEffect,
  trusted?: TrustedSource
): string | undefined {
  const turnId = turnIdOf(sessionId);
  const fields = markSourceFields(source);
  // A row that marked nothing and a marking one from the same place are two: what each did differs.
  const marks = effect === 'gates';
  const key = `${recordKey(fields)}${marks ? '' : `|${effect}:${trusted?.id ?? ''}`}`;
  let kept = written.get(sessionId);
  if (!kept || kept.turnId !== turnId) kept = { turnId, keys: new Set(), ids: [], unmarking: 0 };
  // Rows that mark nothing have their own budget, so many never crowd out the row of one that marks.
  const used = marks ? kept.keys.size - kept.unmarking : kept.unmarking;
  if (kept.keys.has(key) || used >= MAX_SOURCES_PER_TURN) return undefined;
  kept.keys.add(key);
  if (!marks) kept.unmarking += 1;
  remember(written, sessionId, kept);
  const serial = turnSerialOf(sessionId);
  if (serial !== undefined) remember(sessionOfSerial, String(serial), sessionId);
  const id = sink?.({
    sessionId,
    ...agent,
    turnId,
    markSource: {
      ...fields,
      turnId,
      effect,
      ...(effect === 'trusted' && trusted ? trustedEntryFields(trusted) : {}),
    },
    summary: summaryOf(fields, effect),
  });
  // Cards and refusals link to what marked the turn; a trusted read or a write back marked nothing.
  if (id !== undefined && marks) kept.ids.push(id);
  return id;
}

/**
 * The session id a turn's rows are kept under: its first id, found by the turn's serial, which a
 * turn sent under a renamed id shares. The id as given when this turn wrote no row yet.
 *
 * @param sessionId - The session, by any id the turn answers to here.
 */
export function rowSessionOf(sessionId: string): string {
  const serial = turnSerialOf(sessionId);
  return serial === undefined ? sessionId : (sessionOfSerial.get(String(serial)) ?? sessionId);
}

/**
 * The ids of the `turn.marked` rows written for a session's current turn, oldest first: what a
 * card or refusal in that turn links to (spec `fewer-asks` §5.2). Empty when the turn's mark has
 * no row, such as one a room note or the agent's other running turns placed.
 *
 * @param sessionId - The session, by its first id or the id the turn was sent under.
 */
export function markEventsOf(sessionId: string | null | undefined): string[] {
  if (typeof sessionId !== 'string' || sessionId === '') return [];
  const firstId = rowSessionOf(sessionId);
  const kept = written.get(firstId);
  if (!kept || kept.turnId !== turnIdOf(firstId)) return [];
  return [...kept.ids];
}

/**
 * Write one `turn.marked` row for a source this turn has not recorded yet. Never throws: the mark
 * is already placed, and a row that cannot be written leaves it standing.
 *
 * @param sessionId - The marked session, by its first id.
 * @param agentPath - The agent the turn acts as, from its verified identity, when known.
 * @param source - What marked it.
 * @param effect - What the mark did.
 * @param trusted - For a `trusted` row, the entry that covered the read.
 */
export function recordTurnMarked(
  sessionId: string,
  agentPath: string | undefined,
  source: MarkRecordSource,
  effect: MarkEffect = 'gates',
  trusted?: TrustedSource
): void {
  try {
    writeRow(sessionId, agentPath ? { agentPath } : {}, source, effect, trusted);
  } catch (err) {
    // The record never costs the mark: it is placed already, and stands.
    logger.debug('[mark-record] could not record a mark source', { err: String(err) });
  }
}

/**
 * Note sources a turn about to start inherits (a read record an earlier turn left, a mark carried
 * from another conversation). They are written once the turn has its id
 * ({@link recordTurnStartMarks}), so they land on the new turn, not the one before.
 *
 * @param sessionId - The session about to start a turn, by its first id.
 * @param sources - What the turn inherits.
 */
export function noteInheritedAtStart(
  sessionId: string,
  sources: readonly MarkRecordSource[]
): void {
  if (sources.length === 0) pendingAtStart.delete(sessionId);
  else remember(pendingAtStart, sessionId, [...sources]);
}

/**
 * Add one source to what a turn about to start inherits, beside the ones already noted
 * ({@link noteInheritedAtStart}): a hold another chat's message carried (spec `fewer-asks` §8.2,
 * condition 4).
 *
 * @param sessionId - The session about to start a turn, by its first id.
 * @param source - What the turn inherits.
 */
export function addInheritedAtStart(sessionId: string, source: MarkRecordSource): void {
  remember(pendingAtStart, sessionId, [...(pendingAtStart.get(sessionId) ?? []), source]);
}

/**
 * Write the rows for how a turn started, once it has its id: a `start` row when it started marked,
 * and one for each source it inherited ({@link noteInheritedAtStart}); and hand every turn's start,
 * marked or not, to {@link setTurnStartedSink}'s sink. Called by the level seam
 * right after the turn's serial is set. Never throws.
 *
 * @param sessionId - The session starting the turn, by its first id.
 * @param opts - The options the turn was started with.
 * @param level - The level the turn runs at.
 */
export function recordTurnStartMarks(
  sessionId: string,
  opts: MessageOpts | undefined,
  level: TurnPermissionLevel
): void {
  try {
    const agent: RowAgent = { place: placeOf(opts) };
    noteOutsideStart(sessionId, turnIdOf(sessionId), opts, level.outsider === true);
    // Taken on every start, so a launch's note never outlives the turn it was made for.
    const spinOff = takeSpinOffLaunch(opts?.messageId);
    // A spin-off's start names its card, so the card's own row and this one link.
    const card = spinOff ? { approvalId: spinOff.approvalId } : {};
    if (level.outsider === true || opts?.continuationHold === true) {
      const startKind = startKindOf(opts, spinOff !== undefined);
      writeRow(sessionId, agent, { kind: 'start', startKind, ...card }, 'gates');
    } else if (spinOff?.cleared === true) {
      // A start a person's yes left without its launcher's mark: a row that marks nothing.
      const start = { kind: 'start', startKind: 'spin-off-cleared', ...card } as const;
      writeRow(sessionId, agent, start, 'cleared');
    }
    const inherited = pendingAtStart.get(sessionId) ?? [];
    pendingAtStart.delete(sessionId);
    const markedBeat = level.outsider === true && opts?.contextPlace === 'heartbeat';
    if (markedBeat) inherited.push(...takeBeatStartSources(sessionId)); // why, from earlier beats
    for (const source of inherited) writeRow(sessionId, agent, source, 'gates');
  } catch (err) {
    // The record never costs the turn.
    logger.debug('[mark-record] could not record how a turn started', { err: String(err) });
  }
  // Every turn, marked or not: what memory context it starts with (W4).
  try {
    // Taken now, before the sink's async reads, so a mark row the turn writes first still joins it.
    const startedAt = new Date().toISOString();
    startedSink?.({ sessionId, turnId: turnIdOf(sessionId), place: placeOf(opts), startedAt });
  } catch (err) {
    logger.debug('[mark-record] could not record a turn start', { err: String(err) });
  }
}

/**
 * Whether a session's current turn is known to have been started by somebody outside
 * (`start-kind.ts`), for the line on a card it raises.
 *
 * @param sessionId - The session, by any id the turn answers to here.
 */
export function turnStartedOutside(sessionId: string): boolean {
  const firstId = rowSessionOf(sessionId);
  return outsideStarted(firstId, turnIdOf(firstId));
}

/** Where a turn stands and who it is dispatched as, read from its options. */
function placeOf(opts: MessageOpts | undefined): TurnStarted['place'] {
  return {
    ...(opts?.cwd ? { cwd: opts.cwd } : {}),
    ...(opts?.forAgent ? { forAgent: opts.forAgent } : {}),
    ...(opts?.roomTurn ? { roomTurn: opts.roomTurn } : {}),
  };
}

/**
 * One turn that started, marked or not (spec `fewer-asks` W4): handed to a sink set at startup,
 * which reads the memory context the turn starts with and writes its `turn.memory_context` row, so
 * nothing here imports `record/` or `memory/`.
 */
export interface TurnStarted {
  /** The session, by its first id. */
  sessionId: string;
  /** `<first session id>#<serial>`, or `null` when this process sent no turn on it. */
  turnId: string | null;
  /** Where the turn stands and who it is dispatched as, to name its agent. */
  place: Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>;
  /** When the turn started (ISO 8601), taken before anything async: what a mark row joins on. */
  startedAt: string;
}

let startedSink: ((turn: TurnStarted) => void) | undefined;

/**
 * Set where every turn's start goes, or `undefined` to send none. Called once at startup.
 *
 * @param next - Takes one turn start; never awaited.
 */
export function setTurnStartedSink(next: ((turn: TurnStarted) => void) | undefined): void {
  startedSink = next;
}

/**
 * Forget every written key and pending start.
 *
 * @internal Exported for testing only — the record outlives one test.
 */
export function resetMarkRecord(): void {
  written.clear();
  sessionOfSerial.clear();
  pendingAtStart.clear();
  resetBeatStartSources();
  resetSpinOffLaunches();
}
