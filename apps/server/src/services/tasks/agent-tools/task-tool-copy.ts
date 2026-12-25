/**
 * What the `tasks_*` tools say to an agent: the notes a reply carries and the
 * descriptions its arguments advertise. Split from `task-tools.ts`, which holds
 * the handlers, so the words and the behavior can each be read on their own.
 *
 * @module services/tasks/agent-tools/task-tool-copy
 */
import {
  markedTurnClause,
  unmarkedTurnClause,
} from '../../core/untrusted-text/marked-turn-copy.js';

/**
 * What `tasks_create` tells an agent once the schedule is parked.
 *
 * The old wording said only that the status was `pending_approval`, which is
 * true and useless: a model reads it, reports "created the schedule", and ends
 * the turn — leaving a person who was never told anything to discover the
 * approval on their own. That is the failure this text exists to fix
 * (DOR-1570): the operator had to ASK an agent to open the Tasks panel before
 * they found out something was waiting on them.
 *
 * So it asks for the one thing only the agent can do, which is say so out loud.
 * DorkOS does the rest — the bell, the desktop banner, and the phone ping after
 * the escalation delay all fire on their own.
 */
export const PARKED_SCHEDULE_NOTE =
  'This schedule will NOT run until the person approves it. Tell them so in your reply — ' +
  'name the scheduled task and say it is waiting on them. Do not end the turn as if the work ' +
  'were done.';

/**
 * What `tasks_create` tells an agent whose schedule was armed without asking,
 * because the install is Trusted (ADR 261006-225605).
 *
 * DorkOS has already told the person (`schedule.armed_by_agent`, with Pause),
 * so this asks only for the plain report a co-worker would give.
 */
export function armedScheduleNote(execution?: {
  modeLabel: string;
  limitation: string;
  refusesUnansweredApprovals: boolean;
}): string {
  if (!execution)
    return 'Scheduled. The saved mode wasn’t reported. Tell the person to check the schedule.';
  if (execution.refusesUnansweredApprovals)
    return `Scheduled. It runs as ${execution.modeLabel}, so commands that need approval will be refused. Tell the person.`;
  return `Scheduled. It runs as ${execution.modeLabel}. ${execution.limitation} Tell the person.`;
}

/**
 * What `tasks_update` tells an agent whose edit to what an approved schedule
 * does has stopped it (DOR-1625 review, DOR-2313).
 *
 * A person's approval is keyed on the schedule's CONTENT — the prompt, the
 * cron and, since DOR-2307, the timezone (`scheduleContentKey`) — so changing
 * any of them means nobody has read this piece of work. DorkOS parks the
 * schedule in the same call (`TaskApprovals.settleApprovedWorkChange`), so the
 * schedule this tool hands back already says `pending_approval`. An agent that
 * read only the status could still report "updated the schedule" and end the
 * turn, leaving a person to discover a stopped schedule on their own, so the
 * reply says what the edit cost. Re-issuing the approval here instead is not an
 * option: only a caller that cleared the agent bar may do that.
 *
 * Worded like {@link PARKED_SCHEDULE_NOTE}, and for the same reason: DorkOS
 * raises the approval on its own, and the one thing only the agent can do is
 * say so out loud. {@link TIMING_REAPPROVAL_NOTE} is its sibling for a change
 * to when the schedule runs alone.
 */
export const REAPPROVAL_NOTE =
  'This changed what an approved schedule does, so the person has to approve it again. DorkOS ' +
  'has already stopped it and put it in front of them — your change is saved, it just will not ' +
  'run until they say yes. Tell them so in your reply: name the scheduled task and say it is ' +
  'waiting on them. Do not end the turn as if the work were done.';

/**
 * What `tasks_update` tells an agent whose change to WHEN an approved schedule
 * runs has stopped it (DOR-2302, DOR-2313).
 *
 * A sibling of {@link REAPPROVAL_NOTE} rather than a reuse, because the agent
 * repeats it to a person and it should name what changed.
 */
export const TIMING_REAPPROVAL_NOTE =
  'This changed when an approved schedule runs, so the person has to approve it again. DorkOS ' +
  'has already stopped it and put it in front of them — your change is saved, it just will not ' +
  'run until they say yes. Tell them so in your reply: name the scheduled task and say it is ' +
  'waiting on them. Do not end the turn as if the work were done.';

/**
 * The description `tasks_update` gives the `resetTiming` argument (DOR-2302).
 *
 * Agent-writable like `cron`, and approved like `cron`: going back to the
 * package's timing changes when the work runs, so a person approves it again.
 */
/** What `acceptFileHash` on the update tool means (DOR-3703, SB3). */
export const ACCEPT_FILE_HASH_DESCRIPTION =
  "Accept this task's SKILL file after it changed outside the task tools. A call on a capped " +
  'task returns what changed and its hash, and keeps the cap; send that hash here to accept the ' +
  'file as it showed. Any other hash, or a file that changed again, keeps the cap.';

export const RESET_TIMING_DESCRIPTION =
  "Send true to put a schedule that came with an installed package back on the package's own " +
  'timing, undoing a cron or timezone set here. Send it on its own, not together with cron or ' +
  'timezone. If it changes when an approved schedule runs, the person has to approve it again.';

/**
 * The extra sentence for an agent that is in a live DorkOS session, where it can
 * put the approval in front of the person rather than only describing it.
 *
 * Only ever appended when a session actually resolved. `control_ui` needs an
 * attached interactive session and does not exist on the sessionless external
 * `/mcp` server, so telling an agent there to call it would be an instruction
 * that can only fail. It is also not auto-allowed, so this is worded as
 * something to offer, never as something that will happen.
 */
export const PARKED_SCHEDULE_SURFACE_HINT =
  'If it helps them decide, you can open the Schedules panel for them with ' +
  "control_ui({ action: 'open_panel', panel: 'tasks' }).";

/**
 * The description `tasks_create` gives the `target` argument.
 *
 * An agent's schedule runs in its own folder, never in home or the data folder
 * (DOR-4067): an omitted or `global` target is filed under the verified caller,
 * and nothing is created for an agent with no registered folder. A folder that
 * is the data folder or a protected one is refused at every level, since no run
 * could start there; the home folder itself only below Full (the DOR-4136 rule).
 * Global proposals keep their approval requirement after that placement change.
 */
export const TARGET_DESCRIPTION =
  'Where this scheduled task lives. Omit this, use "global", or give your own agent id to file ' +
  'it under yourself, so it runs in your own folder. A global request still waits for a person ' +
  'to approve it. DorkOS refuses if your agent has no folder of its own, if your folder is the ' +
  'DorkOS data folder or a protected one, or, below Full autonomy, if it is the home folder. ' +
  'From a chat at Full autonomy whose turn ' +
  `${unmarkedTurnClause()}, another agent's id files it under that agent, at that agent's own level at ` +
  'most; anywhere else that is refused.';

/**
 * The description both tools give the `agentId` argument, which neither accepts.
 *
 * Declared for the reason {@link REFUSED_PERMISSION_MODE_DESCRIPTION} is declared:
 * an argument the schema does not name is STRIPPED by the SDK before the handler
 * runs, so the agent that reached for it is told its call worked. It is the field
 * an agent actually reaches for when it wants a task to be its own — the reported
 * failure was exactly that — so it is worth answering rather than swallowing.
 */
export const REFUSED_AGENT_ID_DESCRIPTION =
  'Not a field on a scheduled task write. Use `target` on `tasks_create` to say which agent a ' +
  'scheduled task belongs to. Send this and DorkOS refuses the whole call and changes nothing.';

/**
 * The description `tasks_update` gives the `target` argument, which it refuses.
 *
 * Same mechanism as {@link REFUSED_AGENT_ID_DESCRIPTION}: an update cannot move a
 * task between agents, because the task IS a file in one agent's folder, and a
 * silent strip told callers otherwise.
 */
export const REFUSED_UPDATE_TARGET_DESCRIPTION =
  'Not something an update can change. A scheduled task is filed under one agent when it is ' +
  'created and stays there. Send this and DorkOS refuses the whole call and changes nothing — ' +
  'to move a scheduled task, delete it and create it again with the target you want.';

/**
 * The description both tools give the `sticky` argument (DOR-1571).
 *
 * Agent-writable: it chooses a run's behavior, not its power. Off (the default)
 * is the isolated-per-run behavior; on makes every run resume one lasting session
 * so the agent keeps context across runs.
 */
export const STICKY_DESCRIPTION =
  'Whether every run picks up the SAME session instead of starting fresh. Off by default: each ' +
  'run is its own conversation and remembers nothing from last time. Turn it on for a task that ' +
  'should build on the run before it — "since I last ran, here is what changed".';

/**
 * The description both tools give the `readsOutsideText` argument (DOR-3969).
 *
 * An agent may turn it on, never off: it can only make the task's runs more careful.
 */
export const READS_OUTSIDE_TEXT_DESCRIPTION =
  "Set true when this task reads mail, web pages or another app's text. Its runs are then " +
  'treated as having read outside words: their posts are marked, and a send asks first. ' +
  'Only a person can set it back to false; sending false is refused.';

/**
 * The description both tools give the `runtime` argument (DOR-1615).
 *
 * Agent-writable: it chooses WHICH backend does the work, not how much power the
 * run has — and a caller that can already write the `prompt` can do far more
 * than pick a runtime. Omitting it is the ordinary case and the better default.
 */
export const RUNTIME_DESCRIPTION =
  'Which agent runtime the scheduled task runs on — "claude-code", "codex" or "opencode". ' +
  "Leave it out and it runs on whatever the task's agent runs on, which is almost always " +
  'what you want. A runtime that is not turned on here fails the run rather than quietly ' +
  'running somewhere else.';

/**
 * The description both tools give the `model` argument (DOR-1347).
 *
 * Deliberately unvalidated at write, exactly as an agent's own manifest model
 * is: the catalog is remote, a runtime can be disconnected while somebody edits,
 * and a name nothing offers is reported when the run happens.
 */
export const MODEL_DESCRIPTION =
  'Which model the scheduled task runs on, written the way the chosen runtime names it ' +
  '("sonnet", "gpt-5.5", "anthropic/claude-sonnet-4-5"). Leave it out to use the agent\'s own ' +
  "model, then this DorkOS's default. A name the runtime does not offer is reported when the " +
  'task runs, not now.';

/** The description both tools give the `effort` argument — how hard the model thinks. */
export const EFFORT_DESCRIPTION =
  "How hard the model thinks during each run. Leave it out to use the agent's own setting, " +
  "then this DorkOS's default. A runtime that has no such setting ignores it.";

/**
 * The description both tools give the `account` argument — which Claude account
 * (and so whose subscription) a run starts on (DOR-2384).
 */
export const ACCOUNT_DESCRIPTION =
  'Which Claude account the scheduled task runs on, by its id in DorkOS. Leave it out to use ' +
  "the agent's own account, then the default. Only Claude Code runs use it. A schedule that " +
  'keeps one conversation stays on the account its conversation started on. Changing only the ' +
  'account keeps an approved task approved, unless the new account is DorkOS credits, the main ' +
  'sign-in or one the person kept out of automatic moves; the person is told, with an Undo.';

/** What `tasks_update` adds when only the account changed and the task stayed approved (DOR-5097). */
export const ACCOUNT_MOVE_NOTE =
  'Only the account changed, so the task stays approved and keeps running. The person was ' +
  'told, with an Undo. Say which account it runs on now.';

/** The description `tasks_update` gives `accountPinned` (DOR-5097). */
export const ACCOUNT_PINNED_DESCRIPTION =
  'true: runs stay on this task’s account, and a run fails plainly when it is out of usage or ' +
  'signed out. false (the default): such a run starts on another signed-in account with room, ' +
  'and its run history says which and why.';

/** The description `tasks_create` gives the `reason` argument. */
export const REASON_DESCRIPTION =
  'Why this schedule should exist, in your own words. The person reads it on the schedule, ' +
  'and decides on it when DorkOS asks them first.';

/** The proposed mode argument shown on both task tools. */
export const REQUESTED_PERMISSION_MODE_DESCRIPTION =
  'The permission mode you ask the person to approve. This request never changes the applied mode.';

/**
 * The most rules `requestedAllow` takes: `TaskPermissionRulesSchema`'s own `.max`, pinned equal
 * by a test, so the description states the real cap (DOR-4678).
 *
 * @internal Exported for testing.
 */
export const TASK_PERMISSION_RULES_MAX = 20;

/**
 * The proposed task-run allow rules shown on both task tools, with the one rule shape a Never ask
 * run's connected-app read takes (DOR-4832, `tool-gate/approved-connector-reads.ts`).
 */
export const REQUESTED_ALLOW_DESCRIPTION =
  'Exact Claude Code permission rules you ask the person to approve for this task only: up to ' +
  `${TASK_PERMISSION_RULES_MAX}, each naming one specific action. A rule that reaches a whole ` +
  'tool, the home folder, any web domain, or any command an interpreter runs is refused. The ' +
  'person sees them when they approve the task. They apply only to its runs, never change ' +
  'folder settings, and do nothing until a person approves them. For a dontAsk task, one exact ' +
  'connected-app read is mcp__dorkos__connectors_execute_read(<connectionId>:<operationRevisionId>).';

/** Operator-only task-run rules stay advertised so an attempted write is refused whole. */
export const REFUSED_APPROVED_ALLOW_DESCRIPTION =
  'Not yours to set. Only a person may apply task-run allow rules; DorkOS refuses the whole call.';

/** Operator-only confirmation stays advertised so an attempted write is refused whole. */
export const REFUSED_LOOSER_CONFIRMATION_DESCRIPTION =
  'Not yours to set. Only a person may choose more power than you requested.';

/**
 * The description both servers give the `permissionMode` argument (DOR-504).
 *
 * The argument stays ADVERTISED on purpose, and it is worth being explicit about
 * why, because deleting it looks tidier and is worse. The MCP SDK parses a call
 * against the advertised schema before the handler runs, so an argument this
 * schema does not declare is STRIPPED on the way in — the agent's other fields
 * would land, its `permissionMode` would evaporate, and it would be told the
 * whole call succeeded. That is the silent partial write this guard exists to
 * prevent. Declaring the argument is what lets the handler see it and refuse the
 * call whole, naming the field.
 *
 * So the field no longer lies about what it does: it says it is refused, and it
 * is refused, on both tools and both servers.
 */
export const REFUSED_PERMISSION_MODE_DESCRIPTION =
  'Not yours to set if the person turned agent mode control off: then DorkOS refuses the ' +
  'whole call and changes nothing. Otherwise, from your own chat on your own task, you may ' +
  "set any mode up to your own level and the task's agent's level; above that is refused, " +
  'naming the highest you can set. It keeps running, and the person is told with an Undo. ' +
  'A raise from a scheduled run waits for them, and so does a raise above a mode they put ' +
  "back. DorkOS asks the person first for another agent's task or from a linked worktree, " +
  `and after a turn that ${markedTurnClause()}, dontAsk is the most.`;

/**
 * The description both servers give the `status` argument (DOR-504).
 *
 * Declared for exactly the reason {@link REFUSED_PERMISSION_MODE_DESCRIPTION} is,
 * and it was missed on the first pass: `status` was operator-only in the policy
 * but absent from this tool's schema, so the SDK stripped it and the call
 * reported SUCCESS with the rest of the fields applied. Nothing could reach the
 * store either way, so it was never an escalation — but "we refuse the call
 * whole" has to be true of every operator-only field, or the sentence is not
 * worth anything on the ones where it matters.
 *
 * On BOTH tools, including `tasks_create`, where `status` is not a meaningful
 * argument at all (the store hardcodes it, then the handler parks it). Declaring
 * it there anyway is not padding: the seeded `scheduling-tasks` skill tells agents
 * DorkOS refuses the whole call for either field on either tool, and a field that
 * is silently stripped instead makes that sentence false. The alternative was to
 * narrow the sentence to one tool-and-field pairing, which is a rule nobody will
 * hold in their head. The text below reads for both, and at create time it is the
 * best moment to say a new task waits for approval.
 */
export const REFUSED_STATUS_DESCRIPTION =
  'Not yours to set: a new scheduled task never approves itself, so DorkOS refuses the whole ' +
  'call and changes nothing. A task waiting at `pending_approval` waits for the person or ' +
  'another agent: tell the person. To turn a task on or off, use `enabled` instead.';

/**
 * The description `tasks_update` gives `status`. True whichever way
 * `tasks.agentModeControl` is set, because the tools are built once per chat
 * and the setting can change in between (DOR-3703).
 */
export const STATUS_DESCRIPTION =
  'Not yours to set, except "active" to approve a task waiting at `pending_approval`, sent ' +
  'alone or with permissionMode. If the person turned agent mode control off, DorkOS refuses ' +
  'the whole call. DorkOS asks the person first unless they allowed approvals for you, and ' +
  'you never approve a task you or your chat chain made or last changed. A call with no ' +
  'chat behind it (the sessionless /mcp server) cannot approve at all. To turn a task on ' +
  'or off, use `enabled` instead.';

/**
 * How an agent asks for more power on a schedule than it may set itself (DOR-3637), shared by
 * `tasks_create` and `tasks_update` so both state the same cap (DOR-4678).
 */
const REQUEST_SENTENCE =
  'To ask the person for a mode or exact rules for its runs, send requestedPermissionMode or ' +
  `requestedAllow (up to ${TASK_PERMISSION_RULES_MAX} rules); nothing applies until a person ` +
  'approves it.';

/**
 * What `tasks_list` says it returns (DOR-4678): which tasks can wake, the rule the team page's
 * "Off or waiting" list reads (`wakers-off.ts`), and the approval record DOR-3641 keeps on every
 * row (`task-approval-receipt.ts`).
 */
export const TASKS_LIST_DESCRIPTION =
  'List every scheduled task on this DorkOS. Returns each one with its status and settings. ' +
  'Only a task with enabled true and status "active" can run; one switched off, paused or ' +
  'waiting at pending_approval cannot wake until it is turned on, resumed or approved. ' +
  'approvedAt, ' +
  'approvedBy and approvedVia record the approval that stands: when, who (kind "person", ' +
  '"agent", or "policy" for a DorkOS rule) and where (approvedVia, such as "created" for a task ' +
  'live at once). approvedVia "unknown" means an approval stands but DorkOS did not record ' +
  'where it was given; with it, kind "policy" also means DorkOS did not record who approved ' +
  'it. All three are null when no approval is recorded, as while a task waits ' +
  'or after an edit sent it back.';

/**
 * What `tasks_create` says it does, including who it may file a task for (DOR-3938).
 */
export const TASKS_CREATE_DESCRIPTION =
  'Create a scheduled task. It is live at once and the person is told, unless DorkOS asks ' +
  'them first: then it waits at pending_approval and never runs until they approve it. ' +
  'The schedule returned says which. From a chat at Full autonomy whose turn ' +
  `${unmarkedTurnClause()}, target can be another agent: the task runs at that agent's level at most. ` +
  'With runOnce and no cron it runs once, as soon as it is live; at dontAsk it can carry the ' +
  'exact commands that one run needs (allowList). Remove them after it runs. ' +
  REQUEST_SENTENCE;

/** The zone argument defaults to the person's saved time zone. */
export const TIMEZONE_DESCRIPTION =
  'IANA timezone (e.g., "America/New_York"); defaults to the person’s zone';

/**
 * What `tasks_update` says it does, including whose task it may change (DOR-3938).
 */
export const TASKS_UPDATE_DESCRIPTION =
  'Update an existing scheduled task. Only the fields you send are changed. Changing the ' +
  'prompt or runtime always stops an approved task until the person approves it again. ' +
  'Timing changes can also need approval. The reply says so with needsReapproval. ' +
  'A task that came with an installed package ' +
  'can still be switched on or off and given a new cron or timezone — DorkOS keeps those, ' +
  "the package is not edited — and resetTiming puts it back on the package's own timing. " +
  "Another agent's task, its prompt included, can be changed only from a chat at Full autonomy " +
  `whose turn ${unmarkedTurnClause()}, and never above that agent's own level. ` +
  'Send allowList alone with id to remove commands from a task; that needs no approval. ' +
  'To move your own Bypass task that is on to dontAsk with the exact commands it needs, send ' +
  'only id, permissionMode "dontAsk" and allowList; that narrows it and needs no approval. ' +
  REQUEST_SENTENCE;

/** What `tasks_delete` says it does. */
export const TASKS_DELETE_DESCRIPTION = 'Delete a scheduled task permanently.';

/** What `tasks_get_run_history` says it does. */
export const TASKS_RUN_HISTORY_DESCRIPTION = 'Get the recent run history for a scheduled task.';
