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
 * - **A launch at Full loaded settings nobody approved.** Past the hourly cap it is counted. The
 *   agent is named by the same rule, and the repository's folder only when its
 *   name is plain.
 * - **A Codex home holds a Claude account.** By DorkOS; past the hourly cap it is counted.
 * - **A package's commands ran, or were held back, because of Full.** Always
 *   written, by DorkOS. The package's name was picked by whoever made it, so
 *   it is shown only when it reads as a name.
 * - **Records lost.** Always written, by DorkOS: how many the computer could
 *   not save, and when, by its own clock.
 * - **A plugin reload cost a chat its cached conversation.** By DorkOS; the chat is named only when
 *   it is bound to that computer.
 * - **A refusal, or a new id, in a chat with no run** (`runless-lines.ts`).
 * - **A held turn.** An audit row by the run's own agent, on the run the sink
 *   checked, in the words a Mac's own row has.
 *
 * @module services/runs/records/setup-lines
 */
import {
  changedAgainLine,
  FULL_LOAD_LIMIT,
  fullLoadDid,
  heldTurnLine,
  pluginReloadLine,
  shownSetupFile,
  type ComputerRecordOf,
} from '@dorkos/shared/computer-records';
import { sessionPath } from '@dorkos/shared/session-link';
import { agentOfRecord } from './audit.js';
import { computerWord } from './clean.js';
import { andMore, LINES_PER_HOUR, lineAllowed, NOTABLE_LINES_PER_HOUR } from './hourly-cap.js';
import { portOf, type RecordAgent, type RecordContext, type RecordPorts } from './ports.js';
import { writeRunlessRefusal, writeRunlessRename } from './runless-lines.js';

/** How many files a line names before "and N more". */
const NAMED_IN_LINE = 5;

/** A package's name as a line may show it: a scope and a name, never a sentence. */
const PLAIN_PACKAGE = /^(?:@[A-Za-z0-9._-]{1,64}\/)?[A-Za-z0-9._-]{1,128}$/u;

/** A folder name a line may show as it is: no spaces, so it can never read as a sentence. */
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]{1,64}$/u;

/** The agent a record names, when this home placed it on the computer that reported it. */
function placedAgent(
  record: ComputerRecordOf<'own_folder_changed' | 'full_load'>,
  ports: RecordPorts,
  hostId: string
): RecordAgent | undefined {
  const { agentId, kind } = record;
  if (agentId === undefined || !portOf(ports, 'placedOn', kind)(agentId, hostId)) return undefined;
  return portOf(ports, 'agentOf', kind)(agentId);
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
function writeOwnFolderChanged(
  record: ComputerRecordOf<'own_folder_changed'>,
  ports: RecordPorts,
  hostId: string,
  chatAgents: (chatId: string) => readonly (string | null)[]
): boolean {
  const { agentId, chatId, found } = record;
  const agent = placedAgent(record, ports, hostId);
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
function writePackageHooks(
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
 * @internal Exported for testing.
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
 * What a launch at Full loaded on another computer, as an Activity line.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @returns Always `true`: whatever could not be named, it has a line, or past the cap is counted.
 */
function writeFullLoad(
  record: ComputerRecordOf<'full_load'>,
  ports: RecordPorts,
  hostId: string
): boolean {
  const { kind, actionId, parts, folder } = record;
  const line = portOf(ports, 'fullAction', kind);
  const agent = placedAgent(record, ports, hostId);
  const did = fullLoadDid(parts, folder === undefined ? undefined : folderWord(folder));
  const where = computerWord(ports, hostId);
  const write = (more?: number) =>
    line({
      actionId,
      did: `${did} on ${where}`,
      limit: FULL_LOAD_LIMIT,
      // The rest may be other agents' launches, so the line that counts them names none.
      ...(more !== undefined
        ? { agentName: 'DorkOS', summary: `A launch at Full ${did} on ${where}${andMore(more)}` }
        : agent
          ? { agentPath: agent.path, agentName: agent.displayName ?? agent.name }
          : {}),
      facts: {
        parts,
        ...(more !== undefined ? { more } : {}),
        reportedBy: { via: 'computer', hostId },
      },
    });
  if (lineAllowed({ hostId, kind }, NOTABLE_LINES_PER_HOUR, write)) write();
  return true;
}

/**
 * A Codex home on another computer that holds a Claude account, as an Activity line.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @returns Always `true`.
 */
function writeCodexFolderNested(
  record: ComputerRecordOf<'codex_folder_nested'>,
  ports: RecordPorts,
  hostId: string
): boolean {
  const { kind } = record;
  const activity = portOf(ports, 'activity', kind);
  const write = (more?: number) =>
    void activity.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: 'codex_account_folder.nested',
      summary: `Codex may not start on ${computerWord(ports, hostId)}. Keep Claude Code account folders outside the Codex home there${more === undefined ? '' : andMore(more)}.`,
      metadata: {
        ...(more !== undefined ? { more } : {}),
        reportedBy: { via: 'computer', hostId },
      },
    });
  if (lineAllowed({ hostId, kind }, LINES_PER_HOUR, write)) write();
  return true;
}

/**
 * A plugin reload that cost a chat something on another computer, as an Activity line.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @returns Always `true`: past the cap it is counted.
 */
function writePluginReloaded(
  record: ComputerRecordOf<'plugin_reloaded'>,
  ports: RecordPorts,
  hostId: string
): boolean {
  const { kind, chatId, deferred, heldMs, release } = record;
  const activity = portOf(ports, 'activity', kind);
  const theirs = portOf(ports, 'chatOn', kind)(chatId, hostId);
  const line = pluginReloadLine({ deferred, heldMs, release }, computerWord(ports, hostId));
  const write = (more?: number) =>
    void activity.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'system',
      eventType: 'plugins.reloaded',
      // The rest may be other chats', so the line that counts them names none.
      ...(theirs && more === undefined
        ? {
            resourceType: 'session',
            resourceId: chatId,
            linkPath: sessionPath({ session: chatId }),
          }
        : {}),
      summary: more === undefined ? line : `${line}${andMore(more)}`,
      metadata: {
        contextTokens: record.contextTokens ?? null,
        deferred,
        heldMs,
        release: release ?? null,
        mcpServersAdded: record.mcpServersAdded,
        mcpServersRemoved: record.mcpServersRemoved,
        lspToolChange: record.lspToolChange,
        ...(more !== undefined ? { more } : {}),
        reportedBy: { via: 'computer', hostId },
      },
    });
  if (lineAllowed({ hostId, kind }, LINES_PER_HOUR, write)) write();
  return true;
}

/** The kinds whose line is always written here, closed: a new one without a writer is a type error. */
export const SETUP_LINE_KINDS = {
  own_folder_changed: true,
  package_hooks: true,
  records_lost: true,
  full_load: true,
  codex_folder_nested: true,
  runless_refusal: true,
  runless_rename: true,
  plugin_reloaded: true,
} as const;

/** One of {@link SETUP_LINE_KINDS}. */
export type SetupLineKind = keyof typeof SETUP_LINE_KINDS;

/**
 * Write the line of a record another computer made about its own setup.
 *
 * @param record - The parsed record.
 * @param ports - The registered ports.
 * @param hostId - The computer that reported it.
 * @param chatAgents - The agent of each run of a chat placed on that computer, `null` for none.
 * @returns Whether it was written, or counted for a later line.
 */
export function writeSetupLine(
  record: ComputerRecordOf<SetupLineKind>,
  ports: RecordPorts,
  hostId: string,
  chatAgents: (chatId: string) => readonly (string | null)[]
): boolean {
  switch (record.kind) {
    case 'own_folder_changed':
      return writeOwnFolderChanged(record, ports, hostId, chatAgents);
    case 'package_hooks':
      return writePackageHooks(record, ports, hostId);
    case 'records_lost':
      return writeRecordsLost(record, ports, hostId);
    case 'full_load':
      return writeFullLoad(record, ports, hostId);
    case 'codex_folder_nested':
      return writeCodexFolderNested(record, ports, hostId);
    case 'runless_refusal':
      return writeRunlessRefusal(record, ports, hostId, chatAgents);
    case 'runless_rename':
      return writeRunlessRename(record, ports, hostId);
    case 'plugin_reloaded':
      return writePluginReloaded(record, ports, hostId);
  }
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
