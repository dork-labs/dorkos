/**
 * The lines only another computer's records make about its own setup and its
 * held turns (step W20 S4a), every word from the tables here. Each names the
 * computer, and none names a person.
 *
 * - **An agent's own folder changed.** Always written, live run or not. The
 *   agent is this home's own answer: the one named must be placed on the
 *   computer that reported it, else the line is DorkOS's. Its chat is named
 *   only when every run of it here is that agent's. File names are held to the
 *   same rule the computer holds them to; one that fails is only counted.
 * - **A package's commands ran, or were held back, because of Full.** Always
 *   written, by DorkOS. The package's name was picked by whoever made it, so
 *   it is shown only when it reads as a name.
 * - **Records lost.** Always written, by DorkOS: how many the computer could
 *   not save, and when, by its own clock.
 * - **A held turn.** An audit row by the run's own agent, on the run the sink
 *   checked, in the words a Mac's own row has.
 *
 * @module services/runs/records/setup-lines
 */
import {
  changedAgainLine,
  heldTurnLine,
  shownSetupFile,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import { agentOfRecord } from './audit.js';
import { cleanText } from './clean.js';
import { portOf, type RecordAgent, type RecordContext, type RecordPorts } from './ports.js';

/** How many files a line names before "and N more". */
const NAMED_IN_LINE = 5;

/** A package's name as a line may show it: a scope and a name, never a sentence. */
const PLAIN_PACKAGE = /^(?:@[A-Za-z0-9._-]{1,64}\/)?[A-Za-z0-9._-]{1,128}$/u;

/** A folder name a line may show as it is: no spaces, so it can never read as a sentence. */
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]{1,64}$/u;

/** What this home calls the computer that reported. */
function computerWord(ports: RecordPorts, hostId: string): string {
  const name = ports.computerName?.(hostId);
  return (name !== undefined ? cleanText(name) : undefined) ?? 'a linked computer';
}

/** The changed files a line names, with a count for the rest. */
function filesWord(files: readonly string[], count: number): string {
  const named = files.slice(0, NAMED_IN_LINE);
  const rest = count - named.length;
  if (named.length === 0) return `${count} ${count === 1 ? 'file' : 'files'}`;
  return rest > 0 ? `${named.join(', ')} and ${rest} more` : named.join(', ');
}

/**
 * Another computer's own-folder change, as an Activity line.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @param chatAgents - The agent of each run of a chat placed on that computer, `null` for none.
 * @returns Always `true`: the line is written whatever could not be named.
 */
export function writeOwnFolderChanged(
  record: ComputerRecordOf<'own_folder_changed'>,
  ports: RecordPorts,
  hostId: string,
  chatAgents: (chatId: string) => readonly (string | null)[]
): boolean {
  const { agentId, chatId, found } = record;
  const placed = agentId !== undefined && portOf(ports, 'placedOn', record.kind)(agentId, hostId);
  const agent: RecordAgent | undefined = placed
    ? portOf(ports, 'agentOf', record.kind)(agentId)
    : undefined;
  const files = record.files.flatMap((name) => shownSetupFile(name) ?? []);
  // A count below what it names is not believed.
  const count = Math.max(record.count, record.files.length);
  const where = computerWord(ports, hostId);
  const what = filesWord(files, count);
  const name = agent?.displayName ?? agent?.name;
  const whose = `${name ?? 'An agent'}’s folder setup`;
  const byDorkOS: Record<typeof found, string> = {
    // Only an agent this home can name is said to have done it.
    'in-turn': `${whose} changed on ${where}: ${what}. DorkOS can’t tell whose it is.`,
    'before-turn': `${whose} changed on ${where}. DorkOS can’t tell who changed it.`,
    'while-off': `${whose} changed on ${where} while DorkOS wasn’t watching. DorkOS can’t tell who changed it.`,
    'first-look': `DorkOS started watching ${name ?? 'an agent'}’s folder setup on ${where}. Earlier changes may not be listed.`,
  };
  const byAgent = found === 'in-turn' && agent !== undefined;
  const runs = byAgent && chatId !== undefined ? chatAgents(chatId) : [];
  const theirs = runs.length > 0 && runs.every((one) => one === agentId);
  portOf(
    ports,
    'fullAction',
    record.kind
  )({
    actionId: 'files.own-folder',
    did:
      found === 'first-look'
        ? `started watching folder setup on ${where}`
        : byAgent
          ? `changed its own folder setup on ${where}: ${what}`
          : `folder setup changed on ${where}: ${what}`,
    limit: "its file tools can't change these, and a changed hook or MCP server waits for a person",
    ...(agent ? { agentPath: agent.path, agentName: name! } : {}),
    ...(theirs ? { sessionId: chatId! } : {}),
    ...(byAgent ? {} : { byDorkOS: byDorkOS[found] }),
    facts: { changed: files, changedCount: count, found, reportedBy: { via: 'computer', hostId } },
  });
  return true;
}

/** A folder's last segment as a line may show it, or "a folder" when it is not plain. */
function folderWord(folder: string): string {
  const segment = folder.split(/[\\/]/u).filter(Boolean).at(-1) ?? '';
  return PLAIN_SEGMENT.test(segment) ? segment : 'a folder';
}

/**
 * Another computer's package line, by DorkOS.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @returns Always `true`.
 */
export function writePackageHooks(
  record: ComputerRecordOf<'package_hooks'>,
  ports: RecordPorts,
  hostId: string
): boolean {
  const { count, outcome, moreChanges } = record;
  const plain = PLAIN_PACKAGE.test(record.packageName);
  const named = plain ? `the package "${record.packageName}"` : 'a package';
  const commands = `${count} command${count === 1 ? '' : 's'}`;
  const place = `in ${folderWord(record.folder)} on ${computerWord(ports, hostId)}`;
  const heldBack = outcome !== 'allowed';
  const summary: Record<typeof outcome, string> = {
    allowed: `DorkOS let ${named} run ${commands} automatically ${place}, without asking: DorkOS is set to Full`,
    held_back: `Held back ${commands} from ${named} ${place}: DorkOS did not install it`,
    held_back_unpinnable: `Held back ${commands} from ${named} ${place}: DorkOS did not install it, and they name no file DorkOS can check`,
  };
  portOf(
    ports,
    'fullAction',
    record.kind
  )({
    actionId: 'harness.project_hooks',
    agentName: 'DorkOS',
    did: heldBack
      ? `held back ${commands} from ${named}`
      : `let ${named} run ${commands} automatically`,
    limit: 'a person is asked first',
    summary:
      moreChanges === undefined
        ? summary[outcome]
        : changedAgainLine({ named, place, count, moreChanges, heldBack }),
    facts: {
      ...(plain ? { packageName: record.packageName } : {}),
      count,
      ...(moreChanges !== undefined ? { moreChanges } : {}),
      ...(heldBack ? { withheld: true } : {}),
      ...(outcome === 'held_back_unpinnable' ? { unpinnable: true } : {}),
      reportedBy: { via: 'computer', hostId },
    },
  });
  return true;
}

/** A computer's day and minute, in UTC: the server knows no reader's zone. */
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const minuteOf = (at: number): string => new Date(at).toISOString().split('T')[1]!.slice(0, 5);

/** From one time to another as a line shows it, the day said once when it is one day. */
function whenWord(firstAt: number, lastAt: number): string {
  const [first, last] = [firstAt, lastAt].map((at) => ({ day: DAY.format(at), at: minuteOf(at) }));
  const start = `${first!.day}, ${first!.at}`;
  if (first!.day !== last!.day) return `${start} to ${last!.day}, ${last!.at} UTC`;
  return first!.at === last!.at ? `${start} UTC` : `${start} to ${last!.at} UTC`;
}

/**
 * What another computer could not save, as one Activity line.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @returns Always `true`.
 */
export function writeRecordsLost(
  record: ComputerRecordOf<'records_lost'>,
  ports: RecordPorts,
  hostId: string
): boolean {
  const { count } = record;
  // Its own clock may have been set back in between.
  const [firstAt, lastAt] = [record.firstAt, record.lastAt].sort((a, b) => a - b) as [
    number,
    number,
  ];
  const where = computerWord(ports, hostId);
  const what = count === 1 ? '1 record' : `${count} records`;
  void portOf(ports, 'activity', record.kind).emit({
    actorType: 'system',
    actorLabel: 'DorkOS',
    category: 'system',
    eventType: 'computer.records_lost',
    summary: `${where[0]!.toUpperCase()}${where.slice(1)} lost ${what} of agents’ work, ${whenWord(firstAt, lastAt)}. Its disk may be full, or a record could not be sent.`,
    metadata: { count, firstAt, lastAt, reportedBy: { via: 'computer', hostId } },
  });
  return true;
}

/**
 * What DorkOS did to a held turn on another computer, as an audit row.
 *
 * @param record - The checked record.
 * @param ports - The registered ports.
 * @param ctx - Its run, and where it came from: only another computer's is written.
 * @returns Whether it was written: one with no run is not, for nothing says whose turn it was.
 */
export function writeHeldTurn(
  record: ComputerRecordOf<'held_turn'>,
  ports: RecordPorts,
  ctx: RecordContext = {}
): boolean {
  const { run, reportedBy } = ctx;
  if (ctx.local !== false || !reportedBy || !run?.runtime) return false;
  const agent = agentOfRecord(record, ports);
  if (record.actor.kind === 'agent' && !agent) return false;
  return portOf(ports, 'computerHeldTurn', record.kind)(
    heldTurnLine(record.event),
    { runtime: run.runtime, sessionId: run.sessionId, ...(agent ? { agentPath: agent.path } : {}) },
    reportedBy.hostId
  );
}
