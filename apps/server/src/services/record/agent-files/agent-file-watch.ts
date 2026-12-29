/**
 * Notices each change to an agent's own instruction files, and says whose turn made it.
 *
 * It looks as each turn starts, as each tool call finishes and as each turn ends, whatever the
 * runtime, so an edit by a file tool, a shell command or a DorkOS tool is seen the same way. A look
 * costs one `stat` per file; a file is read only when its `stat` changed.
 *
 * **Whose change it was:**
 * - DorkOS's own save names its caller ({@link AgentFileWatch.wrote}).
 * - A file tool that finished and names the file made the change, and no other chat counts.
 * - Otherwise every chat with a tool running at that moment that could write the file, whichever
 *   agent it acts as. When several could have made it, the version carries what any of them carried.
 * - A chat's background work counts as a running tool until it ends, after its turn too, for at most
 *   {@link LINGER_MS}.
 * - With none of these the change is recorded as unknown, and the version keeps what the one before it carried.
 * - A file put in place whose own last write is older than the last look says nothing of when it was
 *   put there, so every chat with a tool running since that look counts.
 * - The chat that registers an agent counts as an editor of the files DorkOS first sees there.
 * - An agent that turns up in a folder with no person or chat asking for it starts with a hold on each
 *   text DorkOS neither ships nor knows, whichever chats were running.
 *
 * Recording never fails a turn: a file that cannot be read is looked at again next time.
 *
 * @module services/record/agent-files/agent-file-watch
 */
import { readFileSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import type { StreamEvent } from '@dorkos/shared/types';
import { logger } from '../../../lib/logger.js';
import {
  hashFileText,
  UNNAMED_HOLD,
  type AgentFileName,
  type AgentFileVersion,
  type AgentFileVersions,
  type FileChangedBy,
  type FileMark,
} from './agent-file-versions.js';
import { namesFile, toolWrites, type ToolWrites } from './tool-writes.js';

/** Each file, and where it sits in the agent's home. `AGENTS.md` comes before a link to it. */
const AGENT_FILES: readonly { file: AgentFileName; at: string }[] = [
  { file: 'HEARTBEAT.md', at: path.join('.dork', 'HEARTBEAT.md') },
  { file: 'SOUL.md', at: path.join('.dork', 'SOUL.md') },
  { file: 'AGENTS.md', at: 'AGENTS.md' },
  { file: 'CLAUDE.md', at: 'CLAUDE.md' },
];

/** How far a file's change time may sit outside the tool call that made it. */
const CLOCK_SLACK_MS = 1_000;

/** How long a turn that left work running stays a possible editor. */
const LINGER_MS = 6 * 60 * 60_000;

/** How long a look waits for the result of a file tool that names the changed file. */
const RESULT_WAIT_MS = 5_000;

/** The most of a tool's input kept while it streams in; a longer one may write anything. */
const MAX_INPUT = 1_000_000;

/** An agent, as the watch reads it. */
export interface WatchedAgent {
  id: string;
  name: string;
  home: string;
}

/** Who saved a file through DorkOS. */
export type FileWriter =
  { kind: 'person' } | { kind: 'agent'; sessionId: string; agentPath: string | undefined };

/** One change, for its audit row. */
export interface AgentFileChange {
  agent: WatchedAgent;
  version: AgentFileVersion;
  change: 'first' | 'new' | 'back';
  changedBy: FileChangedBy;
  /** The chats that may have made it, the marked and so likeliest-to-matter ones first. */
  editors: readonly FileEditor[];
}

/** A chat that may have made a change. */
export interface FileEditor {
  sessionId: string;
  /** The home of the agent it acts as, when known. */
  home: string | undefined;
  /** What it carried. */
  mark: FileMark | undefined;
}

/** What the watch reaches. */
export interface AgentFileWatchDeps {
  versions: AgentFileVersions;
  /** Every registered agent. */
  agents(): readonly WatchedAgent[];
  /** What a chat carries now, or `undefined` when it carries nothing. */
  markOf(sessionId: string, agentPath: string | undefined): FileMark | undefined;
  /** Whether this text is one DorkOS ships. */
  shipped(file: AgentFileName, text: string): boolean;
  /** Whether a runtime's tool is one of DorkOS's own. */
  isDorkosTool(runtime: string, toolName: string): boolean;
  /** Write the change's audit row; its id. */
  record(change: AgentFileChange): string | undefined;
  now(): number;
}

/** Where a turn runs. */
export interface TurnPlace {
  /** The home of the agent it acts as, when known. */
  home: string | undefined;
  /** The runtime's type. */
  runtime: string;
  /** Its working folder, when known. */
  cwd: string | undefined;
}

/** One tool call: when it ran, and what it could write. */
interface ToolWindow {
  name: string;
  input: string;
  writes: ToolWrites;
  from: number;
  /** When its whole input was last seen to arrive, just before it runs. */
  readyAt: number;
  to: number | undefined;
  /** Its place in the order of looks and finished calls, once it finished. */
  endedAs: number | undefined;
  failed: boolean;
}

/** The last look at one place. */
interface Look {
  stamp: string;
  /** When it began. */
  at: number;
  /** Its place in the order of looks and finished calls. */
  order: number;
}

/** When a file changed, as far as its `stat` can say. */
interface ChangeTime {
  at: number;
  /** The last look at its place, when there was one. */
  since: Look | undefined;
}

/** One running turn, or one that ended with work still running. */
interface WatchedTurn extends TurnPlace {
  sessionId: string;
  startedAt: number;
  windows: Map<string, ToolWindow>;
  /** Background work started and not reported done. */
  background: Set<string>;
  /** Set once the turn ended: what it carried then, and until when it counts. */
  ended?: { mark: FileMark | undefined; until: number };
}

/** A turn's side of the watch. */
export interface FileTurn {
  /** Hand over each of the turn's events. */
  event(event: StreamEvent): void;
  /** The turn's stream ended. */
  end(): void;
}

/** What a `stat` says a file is; it changes on any write, rename or replace. */
const stampOf = (stats: Stats): string =>
  `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;

/** An agent in one folder. */
const placeKey = (agent: WatchedAgent): string => `${agent.id}:${agent.home}`;

/** The stamp of a file that was looked for and not there. */
const GONE = 'gone';

/** The watch over every registered agent's files. */
export class AgentFileWatch {
  private readonly turns = new Set<WatchedTurn>();
  /** The last look at each place a file sits. */
  private readonly looks = new Map<string, Look>();
  /** Whose file each place was last looked at as, and where each agent's file was last found. */
  private readonly owners = new Map<string, string>();
  private readonly places = new Map<string, string>();
  /** By agent and folder: whether it turned up there with nobody asking for it. */
  private readonly turnedUp = new Map<string, boolean>();
  /**
   * Whether every text is new only because nothing was stored yet: from a start with no versions
   * until the first turn, before which no chat wrote anything.
   */
  private fresh: boolean;
  /** The places that could not be read last time. */
  private readonly failing = new Set<string>();
  /** Counts looks and finished calls, so their order never rests on a clock. */
  private order = 0;

  constructor(private readonly deps: AgentFileWatchDeps) {
    this.fresh = deps.versions.isEmpty();
  }

  /**
   * A turn started.
   *
   * @param sessionId - The chat.
   * @param place - Where it runs.
   */
  openTurn(sessionId: string, place: TurnPlace): FileTurn {
    // Before this turn counts: whatever changed until now was not its doing.
    this.look();
    this.fresh = false;
    for (const before of this.turnsOf(sessionId)) {
      if (!before.ended) continue;
      // The chat went on, so a tool its last turn left open has stopped; background work has not.
      before.windows.clear();
      this.dropIfIdle(before);
    }
    const turn: WatchedTurn = {
      ...place,
      sessionId,
      startedAt: this.deps.now(),
      windows: new Map(),
      background: new Set(),
    };
    this.turns.add(turn);
    return {
      event: (event) => this.hear(turn, event),
      end: () => this.close(turn),
    };
  }

  /**
   * Look at every agent's files once.
   *
   * @param beginning - The call that asks for the look because it is about to run.
   */
  look(beginning?: ToolWindow): void {
    const from = this.deps.now();
    let waits = false;
    for (const agent of this.deps.agents()) {
      for (const { file } of AGENT_FILES)
        waits = this.check(agent, file, { mayWait: true, beginning }) || waits;
    }
    // A change not seen yet is newer than this look, so older windows cannot hold it.
    for (const turn of this.turns) {
      if (turn.ended && turn.ended.until < from) this.turns.delete(turn);
      if (waits) continue;
      for (const [id, window] of turn.windows) {
        if (window.to !== undefined && window.to < from - 2 * CLOCK_SLACK_MS) {
          turn.windows.delete(id);
        }
      }
    }
  }

  /**
   * DorkOS just saved one of an agent's files.
   *
   * @param agentId - The agent.
   * @param file - Which file.
   * @param writer - Who saved it; `undefined` when that is not known.
   */
  wrote(agentId: string, file: AgentFileName, writer: FileWriter | undefined): void {
    const agent = this.agent(agentId);
    if (agent) this.check(agent, file, { writer });
  }

  /**
   * An agent was registered, or its folder moved.
   *
   * @param agentId - The agent.
   * @param writer - The person or chat that asked for it; `undefined` when nobody asked for this
   *   agent, as when a scan finds it.
   */
  arrived(agentId: string, writer: FileWriter | undefined): void {
    const agent = this.agent(agentId);
    if (!agent) return;
    const carries =
      writer?.kind === 'agent' &&
      this.deps.markOf(writer.sessionId, writer.agentPath) !== undefined;
    const arriving = AGENT_FILES.filter(({ file }) => !this.settled(agent, file));
    // A marked chat's arrival that cannot be read now is held at the next look, which won't know it.
    if (arriving.length > 0)
      this.turnedUp.set(placeKey(agent), !this.fresh && (!writer || carries));
    for (const { file } of arriving) this.check(agent, file, carries ? { writer } : {});
  }

  /**
   * An agent was removed; if it comes back, that is an arrival, to the same folder too.
   *
   * @param agentId - The agent.
   */
  left(agentId: string): void {
    for (const { file } of AGENT_FILES) this.places.delete(`${agentId}:${file}`);
    for (const key of this.turnedUp.keys()) {
      if (key.startsWith(`${agentId}:`)) this.turnedUp.delete(key);
    }
  }

  /**
   * The version a file holds now, looked at afresh.
   *
   * @param agentId - The agent.
   * @param file - Which file.
   * @param text - The text the caller read, so the answer is about exactly those words.
   */
  versionOf(agentId: string, file: AgentFileName, text?: string): AgentFileVersion | undefined {
    const agent = this.agent(agentId);
    if (!agent) return undefined;
    this.check(agent, file);
    const current = this.deps.versions.current(agentId, file);
    if (text === undefined || current?.contentHash === hashFileText(text)) return current;
    // It changed between the caller's read and this look: note the words the caller holds too.
    const at = this.pathOf(agent, file);
    const since = this.looks.get(at);
    if (since) this.looks.set(at, { ...since, stamp: '' });
    return this.note(agent, file, text, { changed: { at: this.deps.now(), since } });
  }

  private agent(agentId: string): WatchedAgent | undefined {
    return this.deps.agents().find((agent) => agent.id === agentId);
  }

  /** Where one of an agent's files is. */
  private pathOf(agent: WatchedAgent, file: AgentFileName): string {
    return path.join(agent.home, AGENT_FILES.find((known) => known.file === file)!.at);
  }

  /** Look at one file; note it when its `stat` changed. True when it has to be looked at again. */
  private check(
    agent: WatchedAgent,
    file: AgentFileName,
    {
      writer,
      mayWait,
      beginning,
    }: {
      writer?: FileWriter | undefined;
      mayWait?: boolean;
      beginning?: ToolWindow | undefined;
    } = {}
  ): boolean {
    const at = this.pathOf(agent, file);
    const began = this.deps.now();
    try {
      const found = !writer && !this.settled(agent, file) && this.nobodyAsked(agent);
      const since = this.looks.get(at);
      const stats = statSync(at, { throwIfNoEntry: false });
      // A file that is gone loads nothing; when it returns it follows the version it had.
      const stamp = stats?.isFile() ? stampOf(stats) : GONE;
      // One file under both names is one change.
      const twin =
        file === 'CLAUDE.md' && this.looks.get(this.pathOf(agent, 'AGENTS.md'))?.stamp === stamp;
      if (stats?.isFile() && since?.stamp !== stamp && !twin) {
        if (mayWait && this.resultIsDue(at, beginning)) return true;
        // Read before anything is stored, so an arrival that cannot be read is one next time too.
        const text = readFileSync(at, 'utf8');
        this.follow(agent, file, at);
        this.note(agent, file, text, { changed: { at: stats.ctimeMs, since }, writer, found });
      }
      this.follow(agent, file, at);
      this.looks.set(at, { stamp, at: began, order: ++this.order });
      this.failing.delete(at);
      return false;
    } catch (err) {
      // Looked at again next time: this look was not kept.
      this.places.delete(`${agent.id}:${file}`);
      const again = this.failing.has(at);
      this.failing.add(at);
      if (!again) {
        logger.warn('[agent-files] could not look at a file; trying again at the next look', {
          agentId: agent.id,
          file,
          code: (err as NodeJS.ErrnoException).code,
        });
      }
      return !again;
    }
  }

  /** Whether a file was last looked at in this place, as this agent's. */
  private settled(agent: WatchedAgent, file: AgentFileName): boolean {
    const at = this.pathOf(agent, file);
    return this.owners.get(at) === agent.id && this.places.get(`${agent.id}:${file}`) === at;
  }

  /** Whether an agent came to its folder with no person or chat asking for it. */
  private nobodyAsked(agent: WatchedAgent): boolean {
    const key = placeKey(agent);
    // Asked once, before its first file is stored: one that came while DorkOS was off is unknown there.
    if (!this.turnedUp.has(key)) {
      this.turnedUp.set(key, !this.fresh && !this.deps.versions.knows(agent));
    }
    return this.turnedUp.get(key) === true;
  }

  /** Keep a file's history with its place when its agent's id or folder changed. */
  private follow(agent: WatchedAgent, file: AgentFileName, at: string): void {
    if (this.settled(agent, file)) return;
    this.deps.versions.follow(agent, file);
    this.owners.set(at, agent.id);
    this.places.set(`${agent.id}:${file}`, at);
  }

  /** Whether a file tool that names this file began just now and has not answered. */
  private resultIsDue(at: string, beginning: ToolWindow | undefined): boolean {
    const since = this.deps.now() - RESULT_WAIT_MS;
    return [...this.turns].some((turn) =>
      [...turn.windows.values()].some(
        (call) =>
          call !== beginning &&
          call.to === undefined &&
          call.readyAt >= since &&
          namesFile(call.writes, at)
      )
    );
  }

  /** Note a file's text, and record it when it is a change. */
  private note(
    agent: WatchedAgent,
    file: AgentFileName,
    text: string,
    {
      changed,
      writer,
      found = false,
    }: { changed: ChangeTime; writer?: FileWriter | undefined; found?: boolean }
  ): AgentFileVersion {
    const { versions } = this.deps;
    // A clean chat that happened to be running is not named for an arrival nobody asked for.
    const editors = this.editorsOf(this.pathOf(agent, file), changed, writer).filter(
      (editor) => !found || editor.mark !== undefined
    );
    const shipped = this.deps.shipped(file, text);
    const changedBy: FileChangedBy = shipped
      ? 'dorkos'
      : writer?.kind === 'person'
        ? 'person'
        : editors.length > 0
          ? 'agent'
          : !found && !changed.since && !versions.current(agent.id, file)
            ? 'baseline'
            : 'unknown';
    const seen = versions.see(agent, file, hashFileText(text), () => ({
      changedBy,
      ...(editors[0] ? { sessionId: editors[0].sessionId } : {}),
      marks: shipped
        ? []
        : [
            ...editors.flatMap((editor) => (editor.mark ? [editor.mark] : [])),
            ...(found ? [UNNAMED_HOLD] : []),
          ],
    }));
    // The first look at a file nobody was changing is a baseline, not a change.
    if (seen.change === 'same' || changedBy === 'baseline') return seen.version;
    const change: AgentFileChange = {
      agent,
      version: seen.version,
      change: seen.change,
      changedBy,
      editors,
    };
    versions.recorded(seen.version.id, this.deps.record(change));
    return seen.version;
  }

  /** The chats that may have made a change, marked ones first, each with what it carried. */
  private editorsOf(at: string, changed: ChangeTime, writer: FileWriter | undefined): FileEditor[] {
    if (writer?.kind === 'person') return [];
    if (writer) {
      const mark = this.deps.markOf(writer.sessionId, writer.agentPath);
      return [{ sessionId: writer.sessionId, home: writer.agentPath, mark }];
    }
    const turns = [...this.turns];
    const named = turns.filter((turn) =>
      callsAt(turn, changed.at).some(
        (call) =>
          call.to !== undefined && endedAfter(call, changed.since) && namesFile(call.writes, at)
      )
    );
    const could = (turn: WatchedTurn): boolean =>
      turn.background.size > 0 ||
      callsFor(turn, changed).some(
        (call) =>
          call.writes === 'any' || (endedAfter(call, changed.since) && namesFile(call.writes, at))
      );
    return (named.length > 0 ? named : turns.filter(could))
      .map((turn) => ({
        sessionId: turn.sessionId,
        home: turn.home,
        mark: turn.ended ? turn.ended.mark : this.deps.markOf(turn.sessionId, turn.home),
      }))
      .sort((a, b) => Number(b.mark !== undefined) - Number(a.mark !== undefined));
  }

  /** A chat's turns: the running one, and any that ended with work still running. */
  private turnsOf(sessionId: string): WatchedTurn[] {
    return [...this.turns].filter((turn) => turn.sessionId === sessionId);
  }

  /** Let an ended turn go once nothing of it still runs. */
  private dropIfIdle(turn: WatchedTurn): void {
    const works =
      turn.background.size > 0 || [...turn.windows.values()].some((call) => call.to === undefined);
    if (turn.ended && !works) this.turns.delete(turn);
  }

  /** Follow a turn's tool calls and background work. */
  private hear(turn: WatchedTurn, event: StreamEvent): void {
    const data = (event.data ?? {}) as Record<string, unknown>;
    const text = (key: string): string => (typeof data[key] === 'string' ? data[key] : '');
    if (event.type === 'background_task_started') turn.background.add(text('taskId'));
    if (event.type === 'background_task_done') {
      // Its last change is seen while it still counts, whichever of the chat's turns began it.
      this.look();
      for (const owner of this.turnsOf(turn.sessionId)) {
        owner.background.delete(text('taskId'));
        this.dropIfIdle(owner);
      }
    }
    const id = text('toolCallId');
    if (!id || !event.type.startsWith('tool_')) return;
    const now = this.deps.now();
    const done = event.type === 'tool_result' || ['complete', 'error'].includes(text('status'));
    let call = turn.windows.get(id);
    if (!call) {
      const name = text('toolName');
      if (!name) return;
      // One first heard of when it is over ran at some moment of this turn.
      const from = done ? turn.startedAt : now;
      call = {
        name,
        input: '',
        writes: 'any',
        from,
        readyAt: now,
        to: undefined,
        endedAs: undefined,
        failed: false,
      };
      turn.windows.set(id, call);
    }
    if (text('input')) {
      const streamed = event.type === 'tool_call_delta' ? call.input : '';
      call.input = `${streamed}${text('input')}`.slice(0, MAX_INPUT);
    }
    if (event.type === 'tool_call_delta') return;
    // DorkOS's own tools save these files through DorkOS, which names the caller itself.
    call.writes = this.deps.isDorkosTool(turn.runtime, call.name)
      ? []
      : toolWrites(call.name, call.input, turn.cwd);
    if (!done) {
      // What changed until now was not this call's doing.
      if (Array.isArray(call.writes) && call.writes.length > 0) this.look(call);
      call.readyAt = now;
      return;
    }
    call.to ??= now;
    call.endedAs ??= ++this.order;
    call.failed ||= text('status') === 'error';
    this.look();
  }

  /** A turn ended: look once more while it still counts, then let it go or keep it lingering. */
  private close(turn: WatchedTurn): void {
    this.look();
    const mark = this.deps.markOf(turn.sessionId, turn.home);
    turn.ended = { mark, until: this.deps.now() + LINGER_MS };
    this.dropIfIdle(turn);
  }
}

/**
 * Whether a call may have written what it can write. A file tool that failed wrote nothing; a shell
 * command counts whatever its exit status, since what it did before that stands.
 */
const mayHaveWritten = (call: ToolWindow): boolean => !call.failed || call.writes === 'any';

/** Whether a call was still running at a look, or finished after it. */
const endedAfter = (call: ToolWindow, look: Look | undefined): boolean =>
  look === undefined || call.endedAs === undefined || call.endedAs > look.order;

/** A turn's tool calls that were running at a moment. */
function callsAt(turn: WatchedTurn, at: number): ToolWindow[] {
  return [...turn.windows.values()].filter(
    (call) =>
      mayHaveWritten(call) &&
      call.from - CLOCK_SLACK_MS <= at &&
      (call.to === undefined || at <= call.to + CLOCK_SLACK_MS)
  );
}

/** A turn's tool calls that may have made a change: all since the last look when it is older. */
function callsFor(turn: WatchedTurn, { at, since }: ChangeTime): ToolWindow[] {
  if (since === undefined || at >= since.at) return callsAt(turn, at);
  return [...turn.windows.values()].filter(
    (call) => mayHaveWritten(call) && endedAfter(call, since)
  );
}
