/**
 * The space side's half of a turn, as the computer side reads it (spec
 * `computer-side-starts-alone` §5.2, C23b part 4).
 *
 * The level a chat's turns ran at, the marks they carry, the words from outside
 * they answered and the agent's own level all live in one store on the space
 * side (`core/turn-power`). The computer reads and writes them through this one
 * port, so it imports none of that store. The port is separate from the rules
 * object because most of its answers are needed before a run holds one.
 *
 * A Mac's server fills it with the store's own functions
 * (`startup/runtimes/space-turn-wiring.ts`) before any runtime registers. The
 * computer entry fills it with what its home answers
 * (`core/runtime-seam/computer-space-turns.ts`).
 *
 * Nothing filled in means closed: every send is refused before the runtime is
 * asked to run anything, and every other answer is the strictest there is.
 *
 * @module shared/space-turn-port
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
  TurnPermissionLevel,
} from './agent-runtime.js';
import type { AgentExecutionDefaults } from './agent-execution-defaults.js';
import type { AuditActor, AuditOperation, AuditTarget } from './audit-schemas.js';
import type { HeldTurnEvent, ReadMarkSource } from './computer-records.js';
import type { EarlyFileCaller } from './early-file-checks.js';
import type { UiCanvasContent, UiCommand } from './schemas.js';
import type { FailedSeatRecord } from './turn-start-carries.js';
import type { MovedChatRecord } from './merged-holds.js';
import { ceilingBounds } from './permission-semantics.js';

/** Reads a chat's stored permission mode, synchronously; a failure reads as none. */
type StoredModeOf = (sessionId: string) => string | null | undefined;

/** One thing a chat at Full autonomy did that a chat below Full is refused for. */
export interface FullChatAction {
  /** A short, stable id for what it was, such as `workspace.create`. */
  actionId: string;
  /** What it did, as a person reads it after the agent's name. */
  did: string;
  /** The limit a chat below Full meets there. */
  limit: string;
  /** The agent, by its home folder, when known. */
  agentPath?: string;
  /** The chat it ran in. */
  sessionId: string;
}

/** Where a turn stood and whom it acted for: what names who ran its tools. */
export type ToolCallPlace = Pick<MessageOpts, 'cwd' | 'forAgent' | 'roomTurn'>;

/** One tool call a runtime made, as the computer that ran it knows it. */
export interface RuntimeToolCall {
  /** The runtime's type. */
  runtime: string;
  /** The session it ran in. */
  sessionId: string;
  /** The runtime's id for the call; a started helper's own id. */
  toolCallId: string;
  /** The tool's name. */
  name: string;
  /** The tool's input as the runtime reported it. */
  input: string;
  /** Who ran it, as {@link ToolCallReporter.actorOf} answered. */
  actor: AuditActor;
  /** The helper agent that ran it, when not the session's own agent. */
  helperId?: string;
  /** What it acted on, when {@link ToolCallReporter.targetOf} already read it off the input. */
  target?: AuditTarget | null;
  /** The computer that reported it, when another computer did: its row's source says so. */
  reportedBy?: { via: 'computer'; hostId: string };
  /** Why the row reads as it does, in the space's words: a call with no live run (R1). */
  reason?: string;
}

/** A tool call at the moment it is recorded. */
export interface ToolCallReport extends RuntimeToolCall {
  /** Still running when the reply ended, or a helper the runtime started; absent, it finished. */
  phase?: 'still_running' | 'helper_started';
  /** How it came out; `ok` for one that has not finished. */
  outcome: 'ok' | 'failed' | 'refused';
  /** What went wrong, when it failed or was refused. */
  error?: string;
  /** What a started helper was asked to do, in the runtime's words. */
  description?: string;
}

/** What DorkOS did to a runtime's whole turn, such as a held turn's folders (DOR-5023). */
export interface RuntimeTurnEvent {
  /** The runtime's type. */
  runtime: string;
  /** The session. */
  sessionId: string;
  /** Who the turn was for. */
  actor: AuditActor;
  /** A short, stable id for what was done. */
  action: string;
  /** What kind of act it was. */
  operation: AuditOperation;
  /** Whether DorkOS went ahead or refused. */
  outcome: 'ok' | 'refused';
  /** What a person reads. */
  summary: string;
  /** Why, in one fixed line. */
  reason: string;
}

/** What DorkOS did to a turn something held: the row's words, and the event they are written from. */
export interface HeldTurnReport extends RuntimeTurnEvent {
  /** What happened. A computer sends this home, and its home writes the words. */
  held: HeldTurnEvent;
}

/**
 * The audit log, as a computer reports a runtime's tool calls to it. The space
 * side names who acted, reads the target off the input, sweeps secrets and
 * writes the row; the computer says only what ran.
 */
export interface ToolCallReporter {
  /** Who a turn's tool calls are by, or `undefined` when nothing can be recorded. */
  actorOf(runtime: string, place: ToolCallPlace | undefined): AuditActor | undefined;
  /**
   * What a call acted on, swept and short enough to remember in place of its
   * input; `null` for nothing recognisable, `undefined` when only the home reads it.
   */
  targetOf(name: string, input: string): AuditTarget | null | undefined;
  /** Record one tool call. Whether it was written, or handed to its home. */
  record(report: ToolCallReport): boolean;
  /** Record what DorkOS did to a held turn. Whether it was written, or handed to its home. */
  recordTurnEvent(event: HeldTurnReport): boolean;
  /**
   * Record that an approved connector read may run. `true` only once the row is
   * WRITTEN: one that was sent and not yet confirmed answers `false`, and the read is refused.
   */
  recordApprovedRead(event: RuntimeTurnEvent): boolean;
}

/** What a `control_ui` write put on a chat's own canvas, or the sentence saying why it put nothing. */
export type CanvasSeatWrite =
  | { applied: true; documentId: string; rev: number; viewers: number }
  | { applied: false; reason: string };

/** The canvas, as the agent's browser seat on this computer writes and reads it. */
export interface CanvasSeat {
  /**
   * Put one canvas command on a chat's own canvas, and note who wrote it.
   * `null` when the server has no canvas yet: the command then only reaches the window.
   */
  write(write: {
    sessionId: string;
    /** Where the chat stands, recorded so the document's file can be read back. */
    cwd: string | undefined;
    command: UiCommand;
    /** The verified caller, as the capability boundary handed it over. */
    principal?: object;
  }): CanvasSeatWrite | null;
  /** Note that a chat wrote a document on a room's canvas. */
  noteRoomWrite(write: {
    roomId: string;
    documentId: string;
    rev: number;
    writer: string;
    sessionId: string;
    action: UiCommand['action'];
  }): void;
  /** What a document on the chat's own canvas shows, and the folder its file is in, if known. */
  documentOf(
    sessionId: string,
    documentId: string
  ): { content: UiCanvasContent; folder: string | null } | undefined;
}

/**
 * The bytes a write was asked to leave, worked out from the file's bytes before it (`null` when
 * there was no file), or `null` when they cannot be worked out.
 */
export type ExpectedAfter = (before: Buffer | null) => Buffer | null;

/** A write a file-tool hook saw start, aimed inside an extensions folder. */
export interface ExtensionWriteStart {
  /** The file's real path, symlinks resolved as far as the file exists. */
  file: string;
  /** The real path of the turn's agent home, or undefined when the turn runs as no agent. */
  agentHome: string | undefined;
  /** Whether the turn held a mark or ran under a ceiling when it wrote. */
  held: boolean;
}

/** Who wrote a mini app's files, noted as each write runs. A write nobody noted vouches for nothing. */
export interface ExtensionWriteNotes {
  /** Note a write about to run. */
  starting(callId: string, write: ExtensionWriteStart, expect: ExpectedAfter): Promise<void>;
  /** Note that it succeeded. */
  done(callId: string): Promise<void>;
  /** Forget one that failed. */
  failed(callId: string): void;
}

/** What the rooms keep about a room chat whose turn failed, for its one recovery (DOR-4626). */
export interface FailedSeats {
  /** Keep a failed turn for one recovery. */
  record(
    sessionId: string,
    agentPath: string | undefined,
    failure: Omit<FailedSeatRecord, 'carry'>
  ): void;
  /** Spend the record of a chat whose process keeps dying, under every id it answers to. */
  refuse(sessionIds: readonly string[]): void;
  /** A turn completed on the chat, so it is refused no longer. */
  clear(sessionIds: readonly string[]): void;
}

/** A package whose hooks the Full preset let run, or held back, outside any chat (DOR-3422). */
export interface PackageHooksAtFull {
  /** A short, stable id for what was done. */
  actionId: string;
  /** The package. */
  packageName: string;
  /** The project its hooks run in. */
  projectPath: string;
  /** How many commands it declares; never the commands, which can carry a token. */
  count: number;
  /** Set when DorkOS held them back, because it did not install the package. */
  withheld?: true;
  /** Set when, held back, they also name no file DorkOS can check. */
  unpinnable?: true;
  /** Set on the hourly line for changes that got no line of their own: how many; `count` is then the most of any. */
  moreChanges?: number;
}

/** What the space side does with, and knows about, the turns a computer runs. */
export interface SpaceTurns {
  /** Wrap a runtime so every turn records the level it runs at, and applies its marks. */
  recordLevels(runtime: AgentRuntime, storedModeOf: StoredModeOf): AgentRuntime;
  /** Wrap a runtime so no turn starts looser than its agent's current level. */
  boundToAgentLevel(
    runtime: AgentRuntime,
    deps: {
      storedModeOf: StoredModeOf;
      /** The agent recorded for the chat at launch, when there is one. */
      recordedAgentOf?: (sessionId: string) => Promise<string | null | undefined>;
    }
  ): AgentRuntime;
  /** Wrap a runtime so each turn a teammate started reports what it cost. */
  meterTeammates(runtime: AgentRuntime): AgentRuntime;
  /**
   * The options a turn starts with, now that its rules object is held. A Mac
   * hands them back as they are: its decorators already bound them. Throws to
   * refuse the turn.
   */
  withinRules<O extends MessageOpts>(sessionId: string, opts: O | undefined): O | undefined;
  /** The level the chat's latest turn ran at, or `undefined` when that is not known. */
  lastTurnLevel(sessionId: string): TurnPermissionLevel | undefined;
  /** Whether a person set the chat to Full autonomy. `false` for no chat. */
  chatRunsAtFull(sessionId: string | null | undefined): boolean;
  /** Write the Activity line for something a chat at Full did past a limit. */
  recordFullAction(action: FullChatAction): void;
  /** Write the row of a browser handoff a chat's mark refused (spec `fewer-asks` §5.3). */
  recordBrowserMarkRefusal(sessionId: string): void;
  /** A message that is not a beat's entered the chat, so a beat running there is over. */
  noteNonBeatMessage(sessionId: string): void;
  /** Note whether the words a chat's turn answers came from outside this machine. */
  noteTurnWords(sessionId: string, outside: boolean): void;
  /** The dispatcher's verdict that a launching message is the owner's own clean send. */
  ownersCleanSend: {
    /** Note the verdict, for the chat the message launches in. */
    note(messageId: string, sessionId: string): void;
    /** Drop any earlier verdict for the message. */
    forget(messageId: string): void;
  };
  /** The bound for any turn DorkOS starts on its own to carry a chat on, its mark included. */
  ceilingForCarryOn(sessionId: string): Pick<
    MessageOpts,
    'permissionCeiling' | 'continuationHold' | 'continues'
  > & {
    carriedMarks?: { outsider: true };
  };
  /** The ceiling for DorkOS's own move of a chat to another account. */
  ceilingForAutomaticMove(
    sessionId: string,
    asked?: TurnPermissionCeiling
  ): TurnPermissionCeiling | undefined;
  /**
   * What a chat moved off this one starts with on its row, written before its first turn. Throws
   * when the old chat's records cannot be read.
   */
  movedChatRecord(from: string): MovedChatRecord;
  /** Give a chat that replaces another every mark the old one carries; returns the undo. */
  carryAccountMoveMarks(from: string, to: string): () => void;
  /** Whether an agent's owner blocked it from asking for its chat to be summarized. */
  compactionBlocked(agentHome: string | undefined): Promise<boolean>;
  /** The runtime, model, effort and level an agent's own file names. */
  executionDefaults(agentHome: string | undefined): Promise<AgentExecutionDefaults>;
  /** Whether an agent takes its level from its runtime or the global default. */
  inheritsLevel(agentHome: string): Promise<boolean>;
  /**
   * Mark a chat's running turn as one that read text from outside.
   * `mayTrust: false` when the agent named is not a verified home: the read
   * then marks, whatever the owner's trusted list says.
   */
  markOutsideText: (
    sessionId: string,
    agentHome: string | undefined,
    source: ReadMarkSource,
    options?: { mayTrust?: boolean }
  ) => void;
  /** Where a runtime's tool calls, and what DorkOS did to its turns, are recorded. */
  toolCalls: ToolCallReporter;
  /**
   * The space's own refusals before the permission gate, for a tool a runtime asks a person
   * about itself: the sentence to refuse with, or `null`.
   */
  preGateRefusal(id: string, input: unknown, caller: EarlyFileCaller): string | null;
  /** The canvas a chat's browser seat writes. */
  canvas: CanvasSeat;
  /** Every dev link on record: its working folder and its slot. Throws when it cannot be asked. */
  devLinks(dorkHome: string): Promise<readonly { target: string; slot: string }[]>;
  /** Who wrote a mini app's files. */
  extensionWrites: ExtensionWriteNotes;
  /** The rooms' records of failed chats. */
  failedSeats: FailedSeats;
  /** When an earlier run told the person the shell check is down, while that is still open. */
  shellCheckDownSince(): string | undefined;
  /** Tell the person an agent's folder allow list is too long to show on a card. */
  tellFolderRulesTooLong(notice: { agentId: string; agentName: string; hash: string }): void;
  /**
   * Write the Activity line for a package whose hooks the Full preset ran or held back. Whether
   * it was written, or saved to go home: a package whose line was not is reported again.
   */
  recordPackageHooks(hooks: PackageHooksAtFull): boolean;
}

/** Thrown in place of a turn the seam cannot bound. */
export class TurnRulesRefusedError extends Error {
  /** The machine-readable code every surface keys on. */
  readonly code = 'turn_rules_refused';

  /**
   * Refuse a turn that could not get its rules object, or whose space half is missing.
   *
   * @param why - What was missing, for the log; never shown as a reason to retry.
   */
  constructor(
    readonly why:
      | 'not wired'
      | 'no run record'
      | 'build failed'
      | 'space turns not wired'
      | 'no rules object'
      | 'no level'
  ) {
    super('This turn could not start: DorkOS could not check what it may do.');
    this.name = 'TurnRulesRefusedError';
  }
}

const refuse = (): never => {
  throw new TurnRulesRefusedError('space turns not wired');
};

/** A runtime that starts no turn and takes no words into one: the inner one is never asked. */
function refusing(runtime: AgentRuntime): AgentRuntime {
  return new Proxy(runtime, {
    get(target, prop) {
      if (prop === 'sendMessage' || prop === 'executeCommandIntent') {
        return async function* refused(): AsyncGenerator<never> {
          yield refuse();
        };
      }
      const value = Reflect.get(target, prop, target);
      if (prop === 'deliverIntoTurn' && value !== undefined) return async () => refuse();
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Every answer while nothing is filled in, and what a home that cannot be asked yet answers: each
 * refuses, or says no.
 */
export const UNWIRED_SPACE_TURNS: SpaceTurns = Object.freeze({
  recordLevels: refusing,
  boundToAgentLevel: refusing,
  meterTeammates: refusing,
  withinRules: refuse,
  lastTurnLevel: () => undefined,
  chatRunsAtFull: () => false,
  recordFullAction: refuse,
  recordBrowserMarkRefusal: refuse,
  noteNonBeatMessage: refuse,
  noteTurnWords: refuse,
  // Noting nothing leaves a held chat held.
  ownersCleanSend: Object.freeze({ note: () => undefined, forget: () => undefined }),
  ceilingForCarryOn: () => ({ permissionCeiling: 'runtime-default' as const }),
  ceilingForAutomaticMove: (_sessionId: string, asked?: TurnPermissionCeiling) =>
    asked === undefined ? 'runtime-default' : [...ceilingBounds(asked), 'runtime-default' as const],
  movedChatRecord: refuse,
  carryAccountMoveMarks: refuse,
  compactionBlocked: async () => true,
  executionDefaults: async () => refuse(),
  inheritsLevel: async () => false,
  markOutsideText: refuse,
  toolCalls: Object.freeze({
    actorOf: () => undefined,
    targetOf: () => undefined,
    record: () => false,
    recordTurnEvent: () => false,
    recordApprovedRead: () => false,
  }),
  preGateRefusal: () => 'DorkOS could not check this call, so it did not run.',
  canvas: Object.freeze({
    write: () => ({
      applied: false as const,
      reason: 'Your canvas could not be reached just now.',
    }),
    noteRoomWrite: refuse,
    documentOf: refuse,
  }),
  devLinks: async () => refuse(),
  // Nothing noted: no write is vouched for, so each edit waits for a person.
  extensionWrites: Object.freeze({
    starting: async () => undefined,
    done: async () => undefined,
    failed: () => undefined,
  }),
  // Nothing kept: a failed chat is never recovered.
  failedSeats: Object.freeze({
    record: () => undefined,
    refuse: () => undefined,
    clear: () => undefined,
  }),
  shellCheckDownSince: () => undefined,
  tellFolderRulesTooLong: refuse,
  // `dorkos harness sync` projects hooks with no server and no Activity log to write to.
  recordPackageHooks: () => false,
});

let filled: SpaceTurns | null = null;

/**
 * Fill the port. Called once at boot, before any runtime registers; `null`
 * takes it away, after which every turn is refused, whichever port its runtime
 * registered under.
 *
 * @param next - The space side's half of a turn.
 */
export function setSpaceTurns(next: SpaceTurns | null): void {
  filled = next;
}

/** Every answer of `whole` that `given` holds no function for, by its path. */
function gapsIn(whole: object, given: unknown, at = ''): string[] {
  return Object.entries(whole).flatMap(([name, answer]) => {
    const has = (given as Record<string, unknown> | null | undefined)?.[name];
    if (typeof answer !== 'function') return gapsIn(answer as object, has, `${at}${name}.`);
    return typeof has === 'function' ? [] : [`${at}${name}`];
  });
}

/**
 * Refuse to boot with the port empty, or with an answer in it that is no
 * function, a member's own answers included. Each boot calls it just before its
 * first runtime registers, so a server never starts fine and then refuses every turn.
 *
 * @throws Naming what was not filled in.
 */
export function requireSpaceTurns(): void {
  const missing = gapsIn(UNWIRED_SPACE_TURNS, filled);
  if (missing.length === 0) return;
  throw new Error(
    `DorkOS cannot start: nothing filled in the space side's half of a turn (${missing.join(', ')}), so it would refuse every turn.`
  );
}

/** Every answer of `given` that is still `whole`'s own, by its path. */
function sameAs(whole: object, given: unknown, at = ''): string[] {
  return Object.entries(whole).flatMap(([name, answer]) => {
    const has = (given as Record<string, unknown> | null | undefined)?.[name];
    if (typeof answer !== 'function') return sameAs(answer as object, has, `${at}${name}.`);
    return has === answer ? [`${at}${name}`] : [];
  });
}

/**
 * The answers in the port that are still the closed ones it starts with. Each
 * refuses or says no, and some lose what they were told, so a computer that
 * runs real agents may hold none of them.
 *
 * @returns Each one's name, none when every answer was filled in.
 */
export function unwiredSpaceTurns(): string[] {
  return sameAs(UNWIRED_SPACE_TURNS, spaceTurns());
}

/** The space side's half of a turn now: the closed one until boot fills it. */
export function spaceTurns(): SpaceTurns {
  return filled ?? UNWIRED_SPACE_TURNS;
}
