/**
 * The three reads the computer face answers about how a turn would start (spec
 * `turns-survive-restarts` §3.4.1, T17c), as plain data. A space-side file asks
 * the computer through them and never imports the resolver. All three are
 * answered at once, in process, on a Mac; a face that has none gives no answer,
 * and each caller takes the fallback its row names.
 *
 * - `launchFacts`: the runtime a turn would run on, the level and mode a new chat
 *   would start at there, what a turn nobody is watching would take for model and
 *   effort, and, with a chat, what the computer remembers about it.
 * - `folderMayHoldTurns`: a question about a folder, not about an agent.
 * - `chatBusy`: whether anything at all is running in a chat on this computer.
 *
 * @module shared/turn-launch-facts
 */
import type { DirectoryGrant, PermissionStop, TurnPermissionLevel } from './agent-runtime.js';
import type { AgentExecutionDefaults } from './agent-execution-defaults.js';
import type { PermissionModeId, SessionSettings } from './types.js';

/** What a caller asks `launchFacts`. Every key is optional. */
export interface LaunchFactsQuestion {
  /** An agent's folder: asks the agent's runtime, level and settings. */
  agent?: string;
  /**
   * The agent's saved defaults as the caller already checked them (a scheduled
   * run's held change is one): read instead of the manifest, so the value that
   * runs is the value that was checked.
   */
  agentDefaults?: AgentExecutionDefaults;
  /** A chat, by any id it has held: asks the runtime it is bound to and what is remembered of it. */
  chat?: string;
  /** A runtime by name: asks about that one, never about the agent's or the chat's. */
  runtime?: string;
  /**
   * The runtime a NEW chat of the agent would start on, standing in this folder:
   * a placed agent's runtime, the manifest's when it is registered here and no
   * change of it is held for a person, else the server's default. With a chat
   * that has already run, the chat's own runtime still wins.
   */
  newChat?: { folder?: string };
  /**
   * With a chat: the place to work out. `held` is where a chat that has run
   * stands and as whom (no room is read); `resolve` is the place a turn of the
   * chat would start in, room folders included, from the folder the caller
   * knows it by.
   */
  place?: { kind: 'held' } | { kind: 'resolve'; folder?: string; agent?: string };
}

/** Why the room a chat is bound to refuses the turn's place. */
export interface LaunchPlaceRefusal {
  /** The refusal's code, as the room's place resolver names it. */
  code: string;
  /** Its sentence. */
  message?: string;
}

/** A chat's place for a turn: the folder, the agent it stands as, and the room's other folders. */
export interface LaunchChatPlace {
  /** The folder to start in; absent leaves it to the runtime. */
  cwd?: string;
  /** The agent the turn is for, when a room or the chat's record names one. */
  forAgent?: string;
  /** The room folders the turn may reach beyond its folder. */
  additionalDirectories?: DirectoryGrant[];
}

/** What the computer remembers about one chat. */
export interface LaunchChatFacts {
  /** Whether the chat has run: something durable binds it to a runtime. */
  bound: boolean;
  /** The agent recorded when the chat began, when there is one. */
  agent?: string;
  /** With `place: held` on a chat that has run: its remembered folder and agent. */
  held?: { cwd?: string; forAgent?: string };
  /** With `place: resolve`: the place a turn would start in, or why the room refuses it. */
  place?: LaunchChatPlace | { refusal: LaunchPlaceRefusal };
}

/** What a turn would start with, as this computer works it out. */
export interface LaunchFacts {
  /** The runtime the question settled on. */
  runtime: string;
  /** Whether this computer has that runtime. */
  runtimeKnown: boolean;
  /** Whether this computer has any runtime yet, so a level can be said at all. */
  runtimesReady: boolean;
  /** The deciding stop of a new unattended chat there, or `null` when nothing is configured. */
  stop: PermissionStop | null;
  /** That stop as the runtime's mode id; absent when the runtime decides or is unknown. */
  mode?: PermissionModeId;
  /** The level of {@link mode} on that runtime; absent without a mode. */
  modeLevel?: TurnPermissionLevel;
  /** The level a new chat starts at there: the mode's, else the runtime's own default mode's. */
  level?: TurnPermissionLevel;
  /** The model a turn nobody is watching would take, from the agent else the server's default. */
  model?: string;
  /** The effort a turn nobody is watching would take. */
  effort?: SessionSettings['effort'];
  /** With a chat: what is remembered about it. */
  chat?: LaunchChatFacts;
}

/** The answer to a question about a folder. */
export type FolderAnswer = 'yes' | 'no' | 'decided-at-start';

/**
 * The three reads, as a computer face carries them. Each is optional: a face that
 * lacks one gives no answer, and the caller takes the fallback its row names.
 */
export interface ComputerLaunchReads {
  /**
   * What a turn would start with on this computer: for an agent, a chat, a named
   * runtime or any mix. Plain data, answered in process.
   *
   * @param question - What to settle.
   */
  launchFacts?(question: LaunchFactsQuestion): Promise<LaunchFacts>;
  /**
   * Whether a folder may hold turns here: `yes`, `no`, or `decided-at-start`,
   * where the computer that starts the turn decides. Answered at once. Never
   * asked of another computer.
   *
   * @param folder - The folder.
   * @param agentFolder - The calling agent's own home, when known.
   */
  folderMayHoldTurns?(folder: string, agentFolder?: string): FolderAnswer;
  /**
   * Whether anything at all is running in a chat on this computer, by any id the
   * chat has held: a live run, a turn with no run, or a runtime that still holds
   * the chat. Rejects when it cannot be read. Never asked of another computer.
   *
   * @param chat - The chat.
   */
  chatBusy?(chat: string): Promise<boolean>;
}
