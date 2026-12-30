/**
 * The run record's words and the view of a chat's runs every device reads
 * (spec `turns-survive-restarts` §4.3, §4.4, §4.6, DOR-5212).
 *
 * A leaf module (zod and the launch-warning schema only), so the session
 * stream can carry runs without pulling the turn port's contract into every
 * client. `turn-port.ts` re-exports the three vocabularies below.
 *
 * The view holds no words of a turn: a run and its line, never what was said
 * (spec §4.1). A restored draft's words stay in its queue row.
 *
 * @module shared/run-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from './zod-openapi.js';
import { SessionLaunchWarningSchema } from './session-launch-schemas.js';

extendZodWithOpenApiOnce();

/** The run record's eight statuses (spec §4.3). */
export const RunStatusSchema = z
  .enum(['queued', 'starting', 'started', 'running', 'ended', 'settled', 'cancelled', 'superseded'])
  .openapi('RunStatus');

/** A run's status. See {@link RunStatusSchema}. */
export type RunStatus = z.infer<typeof RunStatusSchema>;

/**
 * How a run's turn ended, as DorkOS observed it (spec §4.4). DorkOS never
 * writes an ending it did not observe (ADR 260823-021312).
 *
 * - `completed`, `failed`: the runtime's turn ended on its own.
 * - `stopped`: a stop ended it, proven by a receipt that observed the end or
 *   by the runtime's own `turn_end` reporting an interrupt.
 * - `limited`: a usage limit ended it.
 * - `refused`: the runtime refused before the agent saw it.
 * - `shutdown`: DorkOS ended it while shutting down gracefully.
 * - `process_died`: the process ended with no `turn_end`.
 * - `lost_contact`: the home did not hear from the computer that ran the run
 *   within the life of its rules copy (`space-computer-contract` §5.2 item 7).
 *   Observed as an absence; it carries `delivery: unknown`, and recovery
 *   never continues it.
 */
export const RunEndingSchema = z
  .enum([
    'completed',
    'failed',
    'stopped',
    'limited',
    'refused',
    'shutdown',
    'process_died',
    'lost_contact',
  ])
  .openapi('RunEnding');

/** How a run ended. See {@link RunEndingSchema}. */
export type RunEnding = z.infer<typeof RunEndingSchema>;

/**
 * Why a `queued` run is waiting (spec §3.5, §4.1). Admission's answer, or its
 * source's; the computer face never gives one.
 *
 * - `source_deferred`: the source its words wait at named a time to try again
 *   (a page's turn budget, or the page's delivery not running yet). The wait
 *   counts no attempts.
 * - `account_out`: every account the run may use is out, or the main sign-in is
 *   kept for the person; it is tried again at the soonest reset.
 * - For a run bound for another computer, and only while it was never sent
 *   (`space-computer-contract` §6.4): `computer_not_ready` (it lacks the
 *   minimum features, missed a stricter change, or twice had no rules copy),
 *   `computer_away`, `computer_busy` (its outbox is full), `moving` (the agent
 *   is being moved), `bound_elsewhere` (the chat stays on the computer the
 *   agent left). Each is released by its source.
 */
export const WaitReasonSchema = z
  .enum([
    'chat_busy',
    'agent_busy',
    'machine_full',
    'paused',
    'held_after_restart',
    'source_deferred',
    'account_out',
    'computer_not_ready',
    'computer_away',
    'computer_busy',
    'moving',
    'bound_elsewhere',
  ])
  .openapi('RunWaitReason');

/** Why a run waits. See {@link WaitReasonSchema}. */
export type WaitReason = z.infer<typeof WaitReasonSchema>;

/**
 * The one line a person sees about a run, by its case.
 * The app holds the words and the server reads which case is true. Restart
 * lines describe recovery of a run that ended as `process_died` or
 * `shutdown` in a boot that is gone (§7.3).
 *
 * - `restart_stopped`: nothing continues it; the runtime cannot pick a turn
 *   back up, or recovery has not decided yet. "DorkOS restarted during this
 *   reply, so it stopped. Send a message to continue."
 * - `restart_continued`: a new turn in the same chat picks it back up.
 *   "DorkOS restarted during this reply. The agent is picking it back up."
 * - `restart_waited_on_you`: it was waiting on the person's answer. "DorkOS
 *   restarted while this waited on you. Send a message to continue."
 * - `restart_chain_cap`: it had already been picked back up three times.
 *   "DorkOS restarted during this reply again. It stopped; send a message to
 *   retry."
 * - `extension_stop_pending`: the original extension start's Stop is saved
 *   and still needs confirmation from its computer.
 * - `lost_contact_unknown`: a reply on another computer was under way when
 *   the home lost touch with it, so how it ended is unknown. "Lost touch
 *   with <computer> during this reply. How it ended is unknown."
 * - `computer_restarted`: the other computer it ran on restarted, so it
 *   ended. "<computer> restarted during this reply, so it stopped. Send a
 *   message to continue."
 * - `waiting_on_computer`: a live run on another computer the home cannot
 *   hear about right now (away, or restarted and still sending what it owes);
 *   it is kept as live meanwhile. "Waiting to hear from <computer>."
 * - `waited_too_long`: a message somebody sent ran out of time to start, so
 *   it was cancelled and never reached the agent. "This message waited too long
 *   and was not sent."
 *
 * The computer's name is the home's own record's (`computerName`), never
 * words the computer sent.
 *
 * A restored draft's line ("This message may not have been seen") is the
 * queue row's, not the run's. A client one version behind reads a value it
 * does not know as no line (`parseSessionEvent` in the app), never as an
 * unreadable frame.
 */
export const RunNoticeSchema = z
  .enum([
    'restart_stopped',
    'restart_continued',
    'restart_waited_on_you',
    'restart_chain_cap',
    'extension_stop_pending',
    'lost_contact_unknown',
    'computer_restarted',
    'waiting_on_computer',
    'waited_too_long',
  ])
  .openapi('RunNotice');

/** A run's line. See {@link RunNoticeSchema}. */
export type RunNotice = z.infer<typeof RunNoticeSchema>;

/** The statuses that make a run its chat's live run: at most one per chat (spec §5). */
export const LIVE_RUN_STATUSES: readonly RunStatus[] = ['starting', 'started', 'running'];

/**
 * The agent a run is shown and grouped under (spec `turns-survive-restarts`
 * §3.4.1): the agent its start named, else the agent whose home its folder
 * belongs to. For labels and grouping only. Nothing that decides what a turn
 * may do calls this, and it is the only reader of `folderAgentId`.
 *
 * @param run - The run's two agent fields.
 * @returns The agent's id, or `null` for a run in no agent's folder.
 */
export function runAgentForDisplay(run: {
  agentId: string | null;
  folderAgentId: string | null;
}): string | null {
  return run.agentId ?? run.folderAgentId;
}

/**
 * Whether this reading of a run is the moment its message reached the agent: the `delivered` fact moved it to `running`, or it ended straight from
 * `started` without one. A space-side file that used to hear the dispatcher's
 * "a message started" hook reads this from the run record instead (spec
 * `turns-survive-restarts` §3.4.1, T17a).
 *
 * Not at `started`: the record says `started` before the dispatcher's pause
 * check, so a start a pause holds goes `started` then back to `queued`
 * (transition 14) without the agent seeing anything. A run the runtime opened
 * by itself carried no message, so it never counts; a caller's run and a
 * continuation recovery started both do.
 *
 * It reads a state, not a moment: it stays true for every reading of a run
 * while it runs, and `watch` may hand a hearer more than one (T17b adds
 * `waitingOnPerson` changes). A hearer acts once per attempt, keyed by
 * {@link attemptKey}.
 *
 * @param run - The run, as the space face's `watch` hands it over.
 */
export function wordsReachedAgent(run: {
  openedBy: 'caller' | 'runtime' | 'recovery';
  status: RunStatus;
  startedAt: string | null;
  deliveredAt: string | null;
}): boolean {
  if (run.openedBy === 'runtime') return false;
  if (run.status === 'running') return true;
  return run.status === 'ended' && run.startedAt !== null && run.deliveredAt === null;
}

/**
 * One attempt of a run: its id and when that attempt started. A run sent back
 * in line and started again is a new attempt, so a hearer of
 * {@link wordsReachedAgent} acts again for it, and never twice for one.
 *
 * @param run - The run, as the space face's `watch` hands it over.
 */
export function attemptKey(run: { id: string; startedAt: string | null }): string {
  return `${run.id}@${run.startedAt ?? ''}`;
}

/**
 * One run of a chat, as every device reads it (spec §4.6). Read from the run
 * record, never rebuilt from the stream, so a turn whose process died never
 * reads "working".
 */
export const ChatRunSchema = z
  .object({
    /** The run's id; its reference is `dork:turn:<id>`. */
    id: z.string().min(1),
    /** Its order within the chat, oldest first. */
    chatSeq: z.number().int().positive(),
    status: RunStatusSchema,
    /** Who opened it: a caller, the runtime on its own, or recovery after a restart. */
    openedBy: z.enum(['caller', 'runtime', 'recovery']),
    /** 1 for a new turn; one more for each continuation after a restart. */
    attempt: z.number().int().positive(),
    /** Why a `queued` run waits, when admission said; `null` otherwise. */
    waitReason: WaitReasonSchema.nullable(),
    /** The queue row holding its words while it waits, when it has one. */
    queueMessageId: z.string().nullable(),
    /**
     * Its place among the chat's waiting runs, 1-based, derived at read time:
     * the queue row's order, else the order of its waiting start. `null`
     * unless the run is `queued`.
     */
    queuePosition: z.number().int().positive().nullable(),
    /** Whether the turn is waiting on a person's answer. */
    waitingOnPerson: z.boolean(),
    /** How it ended, as observed; `null` until then. */
    ending: RunEndingSchema.nullable(),
    /** The line a person sees about this run, or `null` when there is none. */
    notice: RunNoticeSchema.nullable(),
    /**
     * The name the home gave the other computer the run ran on, for its line;
     * absent for a run on this computer or one the home keeps no record of.
     */
    computerName: z.string().optional(),
    /**
     * Whether another computer runs or ran it, by the home's own record of its
     * owner; absent for a run on this computer. Its asks take a one-time answer.
     */
    onAnotherComputer: z.literal(true).optional(),
    /** The `seq` of its `turn_start` on the chat's stream, once it started. */
    runtimeTurnRef: z.number().int().nonnegative().nullable(),
    /** What the launch owed a person to know about the chat. */
    warnings: z.array(SessionLaunchWarningSchema),
    /** ISO 8601. */
    createdAt: z.string(),
    /** ISO 8601, once its turn started. */
    startedAt: z.string().nullable(),
    /** ISO 8601, once it ended or was cancelled. */
    endedAt: z.string().nullable(),
  })
  .openapi('ChatRun');

/** One run of a chat. See {@link ChatRunSchema}. */
export type ChatRun = z.infer<typeof ChatRunSchema>;

/**
 * A page of a chat's runs (`GET /api/sessions/{sessionId}/runs`): its live run, its
 * waiting runs, an earlier run whose Stop is waiting for confirmation, a
 * newest message that waited too long to start and, while nothing is live,
 * the run that ended last, oldest first. The same
 * list `run_update` and the session snapshot carry.
 */
export const ChatRunsPageSchema = z
  .object({
    runs: z.array(ChatRunSchema),
    /** Pass as `cursor` for the next page; `null` when this is the last. */
    nextCursor: z.string().nullable(),
  })
  .openapi('ChatRunsPage');

/** A page of a chat's runs. See {@link ChatRunsPageSchema}. */
export type ChatRunsPage = z.infer<typeof ChatRunsPageSchema>;

/**
 * The agents whose runs wait on one account (`GET /api/runs/account-waits`,
 * DOR-3115): runs that wait as `account_out`, by the account each would use.
 */
export const AccountWaitSchema = z
  .object({
    /** The account the runs would use, by its id (`default` for Main). */
    accountId: z.string().min(1),
    /** The agents waiting on it, by Mesh id, each once, the longest waiting first. */
    agentIds: z.array(z.string().min(1)),
  })
  .openapi('AccountWait');

/** One account's waiting agents. See {@link AccountWaitSchema}. */
export type AccountWait = z.infer<typeof AccountWaitSchema>;

/** Every account that has agents waiting on it, in the order its first run began waiting. */
export const AccountWaitsSchema = z
  .object({ accounts: z.array(AccountWaitSchema) })
  .openapi('AccountWaits');

/** Every account's waiting agents. See {@link AccountWaitsSchema}. */
export type AccountWaits = z.infer<typeof AccountWaitsSchema>;
