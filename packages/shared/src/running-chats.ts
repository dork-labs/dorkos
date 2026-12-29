/**
 * The running-chats read: every chat with a live turn right now, per agent,
 * spin-offs included (DOR-3460), plus every chat whose turn ended with
 * background work still running (DOR-2065). One shape for `GET /api/sessions/running` and
 * the `running_chats` tool.
 *
 * @module shared/running-chats
 */
import { z } from 'zod';

/**
 * One runtime's process limit as the running-chats read reports it (DOR-5754):
 * how many of its programs run, the ceiling, and where that number came from.
 * Its session records ride beside it, with the leak alarm they raise. Records
 * are never a limit: a full ceiling waits, and nothing here refuses a chat.
 */
export const ProcessCapacitySchema = z.object({
  /** The runtime, such as `claude-code`. */
  runtime: z.string(),
  /** Programs running or starting now. */
  used: z.number().int().nonnegative(),
  /** The most that may run at once; a launch past it waits for one to free. */
  size: z.number().int().positive(),
  /** `setting` when a person set `size`, `memory` when it is sized to this computer. */
  sizedBy: z.enum(['setting', 'memory']),
  /** The setting that changes `size`. */
  setting: z.string(),
  /** Session records held in memory, busy or idle. */
  records: z.number().int().nonnegative(),
  /** Records with work in hand, which are never cleared. */
  busyRecords: z.number().int().nonnegative(),
  /** Busy records at or past this count are a likely leak; idle ones are cleared here. */
  recordAlarmAt: z.number().int().positive(),
  /** `busyRecords` reached `recordAlarmAt`. Logged and shown, never a refusal. */
  likelyLeak: z.boolean(),
});

/** One runtime's process limit and its records. */
export type ProcessCapacity = z.infer<typeof ProcessCapacitySchema>;

/** "Agent chats at once" (`runtimes.maxAgentChats`): the work limit, the same for every runtime. */
export const AgentChatsCapacitySchema = z.object({
  /** Chats nobody typed into with a live turn, or holding a slot to start one. */
  used: z.number().int().nonnegative(),
  /** The setting's value; a start past it waits in line. */
  size: z.number().int().positive(),
  /** The setting that changes `size`. */
  setting: z.literal('runtimes.maxAgentChats'),
});

/** The work limit. */
export type AgentChatsCapacity = z.infer<typeof AgentChatsCapacitySchema>;

/**
 * Where a running chat is: working (or done with a turn but holding queued
 * messages that have not started yet), holding its turn until someone answers,
 * or `background` — its turn has ended, but work it started (a helper, a shell,
 * a Monitor) is still running and can wake it again (DOR-2065).
 */
export const RunningChatStateSchema = z.enum(['running', 'needs-you', 'background']);

/** Where a running chat is. */
export type RunningChatState = z.infer<typeof RunningChatStateSchema>;

/** One chat with a live turn, or with background work still running. */
export const RunningChatSchema = z.object({
  /** The chat's id. */
  id: z.string(),
  /**
   * Its title, or null when it has none yet or it can't be read. The `running_chats` tool also
   * leaves every title out (here and in `startedBy`) for a Claude Code run at Never ask, Ask
   * first or Accept edits, since anyone in a bridged chat can set one (DOR-3971, DOR-4601).
   */
  title: z.string().nullable(),
  /** A ready markdown link to the chat. */
  link: z.string(),
  /**
   * Its `dork:chat:` reference, for a `/r/` link (`[Title](/r/<ref>)`), or null for an id that
   * cannot be one (DOR-5046).
   */
  ref: z.string().nullable(),
  /** Working, waiting on an answer, or finished talking with work still running. */
  state: RunningChatStateSchema,
  /**
   * `true` while background work it started is still running. Absent
   * otherwise: not every runtime can tell, so absent is not a "no".
   */
  backgroundWork: z.literal(true).optional(),
  /** Another chat started this one. */
  spinOff: z.boolean(),
  /** The chat that started it, when the reader may see that chat. */
  startedBy: z.object({ id: z.string(), title: z.string().nullable() }).nullable(),
});

/** One chat with a live turn. */
export type RunningChat = z.infer<typeof RunningChatSchema>;

/** What one agent, or no agent, has running. */
const RunningChatsGroupShape = {
  /** Every live chat here (background ones included), the private ones too. */
  count: z.number().int().nonnegative(),
  /** How many of `count` are private to a person, so left out of `chats`. */
  privateCount: z.number().int().nonnegative(),
  /** The live chats this reader may see, in a stable order. */
  chats: z.array(RunningChatSchema),
};

/** One registered agent and what it has running, zero included. */
export const RunningChatsAgentSchema = z.object({
  /** The agent's id. */
  agentId: z.string(),
  /** Its display name. */
  name: z.string(),
  /** Its folder. */
  projectPath: z.string(),
  ...RunningChatsGroupShape,
});

/** One registered agent and what it has running. */
export type RunningChatsAgent = z.infer<typeof RunningChatsAgentSchema>;

/** The whole read. */
export const RunningChatsResponseSchema = z.object({
  /** Agent chats at once: the work limit every runtime's unattended turns wait on. */
  agentChats: AgentChatsCapacitySchema.optional(),
  /** Each runtime's process limit that has one, with its session records. */
  capacity: z.array(ProcessCapacitySchema).optional(),
  /** Every live chat on this server, background ones included. The sum of the groups' counts. */
  total: z.number().int().nonnegative(),
  /** Every registered agent, busiest first. */
  agents: z.array(RunningChatsAgentSchema),
  /** Live chats no registered agent owns. */
  unassigned: z.object(RunningChatsGroupShape),
});

/** The whole read. */
export type RunningChatsResponse = z.infer<typeof RunningChatsResponseSchema>;

/** One process, and the proof of which one it is: a pid alone is reused. */
export interface OwnedProcess {
  /** Its process id. */
  readonly pid: number;
  /** When it started, as `ps -o lstart=` said it the moment it was spawned. */
  readonly startedAt: string;
}

/** The part of an agent runtime that names a chat's processes. */
export interface ChatProcessOwner {
  /**
   * The processes started for this chat alone and not yet seen to exit; `[]`
   * for a chat with none, and `undefined` when one may run that cannot be named.
   *
   * Only a runtime that gives a chat a process of its own has this. One whose
   * process serves several chats (Codex, OpenCode) or that runs inside DorkOS
   * omits it: ending that process would end other chats, so only the runtime's
   * own `endSessionsWhere` can say that a chat of it ended.
   *
   * @param sessionId - The session, in any id it answers to
   */
  processesOf?(sessionId: string): readonly OwnedProcess[] | undefined;
}
