/**
 * Making a scheduled task: the file first, then the row it derives.
 *
 * ## Why this is a service and not two copies of a route handler
 *
 * A scheduled task is a SKILL.md on disk with a derived row in SQLite, and the
 * order matters: the file is the source of truth, the row is a cache the watcher
 * and the reconciler rebuild from it. Any writer that creates the row without the
 * file makes an ORPHAN — a task no SKILL.md backs, which the reconciler skips,
 * which no agent owns, and which runs in whatever directory the server happens to
 * be sitting in. That is exactly what `tasks_create` produced before DOR-1568:
 * `filePath: ''` and `agentId: null`, reported to the agent as a success.
 *
 * `POST /api/tasks` had the create sequence right and the MCP tool had its own,
 * shorter, wrong one. Two doors onto one invariant is one door too many, so the
 * sequence lives here and both doors call it. What stays with each caller is only
 * what genuinely differs: how it validates its own arguments, what it writes to
 * the activity feed (a person created this vs. an agent proposed it), and how it
 * shapes its reply.
 *
 * @module services/tasks/lifecycle/create-task
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { z } from 'zod';
import { CreateTaskRequestSchema } from '@dorkos/shared/schemas';
import type { CreateTaskInput, Task, TaskApprover } from '@dorkos/shared/schemas';
import { writeSkillFile } from '@dorkos/skills/writer';
import { parseSkillFile } from '@dorkos/skills/parser';
import { SkillFrontmatterSchema } from '@dorkos/skills/schema';
import { slugify, validateSlug } from '@dorkos/skills/slug';
import { parseDuration } from '@dorkos/skills/duration';
import { SKILL_FILENAME } from '@dorkos/skills/constants';
import { readFileThroughSwap } from '@dorkos/shared/file-swap';
import { RESERVED_TASK_DIRNAMES } from '../task-templates.js';
import { agentSkillsRoot, globalSkillsRoot, resolveRootPath } from '../skills-roots.js';
import { readScheduleFromSkill } from '../skills-root-discovery.js';
import { describeScheduleProblem } from '../cron-validation.js';
import { scheduleExecutionCopy } from '../../notifications/schedule-execution-copy.js';
import {
  capabilitiesForTaskRuntime,
  resolveScheduledRunPermissionMode,
  taskRuntimeName,
} from '../scheduled-run-power.js';
import { readAgentExecutionDefaults } from '../../core/agent-defaults/agent-execution-defaults.js';
import {
  packageOwnershipContext,
  packageOwnershipOf,
  planTaskFileCreate,
  type PackageOwnershipKind,
} from '../task-file-update.js';
import { broadcastTasksChanged } from '../task-sse-events.js';
import { raiseStanding } from '../../notifications/standing-events.js';
import { resolveScheduleParkPayload } from '../../notifications/emitters/schedule-park.js';
import {
  announceScheduleArmed,
  resolveScheduleArmedPayload,
} from '../../notifications/emitters/schedule-armed.js';
import type { NotificationPayload } from '../../notifications/notification-registry.js';
import { agentSchedulesArmWithoutAsking } from '../approvals/agent-trust.js';
import {
  agentIdOfHome,
  mayTarget,
  NOT_YOUR_AGENT_MESSAGE,
  runsAsItsCreator,
} from '../approvals/schedule-owner.js';
import { scheduleAccountRefusal, scheduleRunFolder } from './schedule-account-eligibility.js';
import { scheduleCreditsModelRefusal } from './schedule-credits-model.js';
import { agentScheduleTarget } from './agent-schedule-target.js';
import { withDefaultTaskTimezone } from './default-timezone.js';
import type { TaskLifecycleDeps } from './create-task-deps.js';
import { marksHold, NO_MARKS, type TurnMarks } from '../../core/turn-power/turn-marks.js';
import { auditCrossAgentTask, capModeAtAgentLevel } from '../approvals/cross-agent.js';
import { scheduledTaskCreateApproval } from '../approvals/task-approval-receipt.js';
import { taskPermissionRulesRefusal } from '../task-permission-rules.js';
import { declareTask } from '../../core/turn-power/declared-readers.js';
import { reportScheduleCreated } from '../../../lib/telemetry-events/product-events.js';

/**
 * An ungranted agent create may preserve only these known modes. In particular,
 * Auto can permit commands Accept edits would ask about; a numeric rank that
 * groups both at the Act stop cannot enforce this cap. New ids fail closed.
 * Explicit grants keep their existing, separately audited path.
 */
export function clampCreatedScheduleMode(
  mode: string
): 'plan' | 'default' | 'dontAsk' | 'acceptEdits' {
  switch (mode) {
    case 'plan':
    case 'default':
    case 'dontAsk':
    case 'acceptEdits':
      return mode;
    default:
      return 'acceptEdits';
  }
}

/** Who proposed a task, stamped onto the row when the task parks. */
export interface TaskProposal {
  /** The proposing session, when an agent proposed through an in-session tool. */
  sessionId?: string | null;
  /** The proposing agent's working directory — the key its display name resolves from. */
  agentPath?: string | null;
}

/** What {@link createScheduledTask} is asked to make. */
export interface CreateScheduledTaskOptions {
  /**
   * The caller's request, UNVALIDATED. Parsed here against
   * `CreateTaskRequestSchema` so both doors accept exactly the same shape — a
   * field one door validates more loosely than the other is how a body that the
   * request schema allowed produced a file the frontmatter schema rejected
   * (DOR-1432).
   */
  input: CreateTaskInput;
  /**
   * Whether the caller cleared the agent bar. A caller that did not is an
   * agent (or someone the server cannot tell from one): it must say why, its
   * schedule is clamped, and it parks at `pending_approval` unless
   * {@link CreateScheduledTaskOptions.callerIsOurAgent} arms it.
   */
  trusted: boolean;
  /** The person who created it, for a trusted operator create receipt. */
  createdBy?: TaskApprover;
  /**
   * Whether the server identified an untrusted caller as one of this install's
   * agents: an in-session tool call, or a verified agent token. On a Trusted
   * install such a caller's schedule is armed at once and the person is told
   * (`schedule.armed_by_agent`); everyone else's parks. Never read from the
   * request body. Absent means no.
   */
  callerIsOurAgent?: boolean;
  /**
   * The marks of the turn that asked for it (DOR-3036), read from the caller's own turn record,
   * never the body. A marked turn's schedule parks for a person whatever the trust preset, and
   * keeps the marks for its approval card. Absent or empty means an unmarked turn.
   */
  originMarks?: TurnMarks;
  /** Who to credit the proposal to. Ignored for a trusted caller — nobody proposed it. */
  proposal?: TaskProposal;
  /**
   * The verified home of the agent asking, when the server named one (DOR-3640
   * R1) and `proposal` does not already carry it: the agent an external `/mcp`
   * token names. Such a caller may
   * file a schedule only under itself or `global`, and only one under itself
   * arms without a person. Never read from the request body.
   */
  callerAgentPath?: string;
  /**
   * The server found the calling turn at Full autonomy and unmarked, so it may file this under
   * another agent (DOR-3938, `approvals/cross-agent.ts`). Its mode is then capped at that agent's
   * own level. Never read from the request body.
   */
  forAnotherAgent?: boolean;
  /** The calling turn's marks the server checked for `forAnotherAgent`, kept for its runs. */
  writerMarks?: TurnMarks;
  /**
   * The server found the calling turn at Full autonomy and unmarked. Such an agent may file a
   * schedule whose folder is the home folder itself, as a person can (DOR-4067, the DOR-4136
   * level rule). The data folder and protected folders stay refused at every level, since no
   * run could start there. This is the caller's level, not the runner's; the run is still
   * capped at the runner's own level. Never read from the request body.
   */
  callerAtFull?: boolean;
  /**
   * The agent's named mode was decided as `tasks.set_mode` and granted
   * (DOR-3703): by a person's card, or by a setting for that action. It lands
   * as named, Bypass included, instead of being clamped.
   */
  modeGranted?: boolean;
  /**
   * The granted mode is looser than Don't ask and no person approved it: the
   * task waits for one, whatever would otherwise arm it (DOR-3703, M-A).
   */
  parkForPerson?: boolean;
}

/** A create that did not happen, and what to tell the caller. */
export interface CreateScheduledTaskRefusal {
  ok: false;
  /** The HTTP status this maps to. MCP callers only use it to pick their wording. */
  status: 400 | 403 | 409 | 500;
  /** One line, written for whoever reads it. */
  error: string;
  /** A machine-readable code, on the refusals that carry one. */
  code?: string;
  /** For `schedule_package_owned`: how the package's ownership is known (DOR-2272). */
  ownedBy?: PackageOwnershipKind;
  /** Zod's flattened issues, on a schema refusal. */
  details?: unknown;
}

/** A create that happened. */
export interface CreateScheduledTaskSuccess {
  ok: true;
  /** The task as it now stands, file written and row synced. */
  task: Task;
  /**
   * Whether it is waiting for a person: an untrusted caller's schedule, unless
   * one of our agents made it on a Trusted install.
   */
  parked: boolean;
  /**
   * The parked schedule's notification payload, present exactly when
   * {@link CreateScheduledTaskSuccess.parked} is. Returned rather than recomputed
   * by the caller so the activity feed names the proposer from the SAME answer
   * the notification used, and the two cannot disagree about who asked.
   */
  parkPayload?: NotificationPayload<'schedule.parked'>;
  /**
   * The notification payload for a schedule one of our agents armed, present
   * exactly when an untrusted caller's schedule did NOT park. Returned for the
   * same reason as {@link CreateScheduledTaskSuccess.parkPayload}: the activity
   * feed names the agent from the answer the notification used.
   */
  armedPayload?: NotificationPayload<'schedule.armed_by_agent'>;
}

/** The outcome of a create. */
export type CreateScheduledTaskOutcome = CreateScheduledTaskSuccess | CreateScheduledTaskRefusal;

/**
 * What an agent caller is told when its task says nothing about why.
 *
 * One sentence for both doors. The person reading the approval card, or the
 * schedule an agent armed on a Trusted install, has only this to go on, so a
 * blank reason is the same non-answer as no reason at all — and it is refused
 * BEFORE anything is written, so a reasonless schedule never lands on disk for a
 * person to find with nothing to read.
 */
const MISSING_REASON_MESSAGE =
  'A scheduled task an agent makes needs a reason. Say why this schedule should exist, ' +
  'in your own words — the person reading it has only that to go on.';

/** What a caller is told when Mesh cannot say where an agent's files live. */
const NO_MESH_MESSAGE = 'Cannot resolve agent — mesh not available';

/**
 * Where a new task's SKILL.md goes, and which agent owns it.
 *
 * @param target - `global`, or a registered agent's id.
 * @param deps - The lifecycle collaborators.
 * @returns The resolved home, or a refusal naming what could not be resolved.
 */
function resolveTaskHome(
  target: string,
  deps: TaskLifecycleDeps
):
  | { ok: true; skillsDir: string; agentId: string | null; projectPath?: string }
  | CreateScheduledTaskRefusal {
  if (target === 'global') {
    return { ok: true, skillsDir: globalSkillsRoot(deps.dorkHome), agentId: null };
  }
  if (!deps.meshCore) {
    return { ok: false, status: 400, error: NO_MESH_MESSAGE };
  }
  const projectPath = deps.meshCore.getProjectPath(target);
  if (!projectPath) {
    return { ok: false, status: 400, error: `Agent ${target} not found in registry` };
  }
  return { ok: true, skillsDir: agentSkillsRoot(projectPath), agentId: target, projectPath };
}

/**
 * Which runtime the schedule being created will run on, for the one question
 * that has to be answered at CREATE time: whose permission-mode vocabulary the
 * operator's trust stop is read in (DOR-1615).
 *
 * The same first two rungs `resolve-run-execution.ts` walks at fire time — what
 * the request named, then the target agent's manifest — and then nothing, so the
 * caller falls through to the registry default.
 *
 * **The agent rung is not optional here.** The mode this resolves is STORED on
 * the row and is what actually executes; a task filed under a Codex-pinned agent
 * whose stop was mapped through Claude Code's ids would run at a level nobody
 * chose, and no later resolution corrects it (DOR-1615 review).
 *
 * Tolerant like every other read of a manifest: no mesh, an unregistered agent,
 * or an unreadable file all mean "no opinion", never a refused create. An agent
 * that is genuinely missing is refused a few lines later by
 * {@link resolveTaskHome}, with its own message.
 *
 * @param data - The create request.
 * @param deps - The lifecycle collaborators.
 * @returns The runtime to read the stop in (absent for the default), and the
 *   target agent's own Files & commands stop.
 */
async function resolveCreateRuntime(
  data: z.infer<typeof CreateTaskRequestSchema>,
  deps: TaskLifecycleDeps
): Promise<{ runtime?: string }> {
  const projectPath =
    data.target === 'global' || !deps.meshCore
      ? undefined
      : deps.meshCore.getProjectPath(data.target);
  const agentDefaults = await readAgentExecutionDefaults(projectPath ?? undefined);
  // The agent's runtime only. Its own Files & commands stop never sets a
  // schedule's power (DOR-3107): raising an agent to Full autonomy must not
  // raise its schedules, so each one runs at its own saved mode.
  const runtime = data.runtime ?? agentDefaults.runtime;
  return runtime ? { runtime } : {};
}

/**
 * Create a scheduled task: validate it, write its SKILL.md, derive its row, park
 * it if the caller cannot arm it, and put it on the clock.
 *
 * **The file is written before the row, always.** A row with no file behind it is
 * an orphan: nothing reconciles it, no agent owns it, and its runs happen in the
 * server's own working directory. There is no branch here that skips the file.
 *
 * @param deps - Store, registrar, data directory, and Mesh.
 * @param options - The request, the caller's trust, and who is proposing.
 * @returns The created task, or a refusal that wrote nothing.
 */
export async function createScheduledTask(
  deps: TaskLifecycleDeps,
  options: CreateScheduledTaskOptions
): Promise<CreateScheduledTaskOutcome> {
  const input = options.input;
  const parsed = CreateTaskRequestSchema.safeParse(
    !options.trusted && input && input.target === undefined ? { ...input, target: 'global' } : input
  );
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: 'Validation failed',
      details: z.flattenError(parsed.error),
    };
  }
  const data = withDefaultTaskTimezone(parsed.data, deps.defaultTimezone);
  // Rules the task's runs could not honour are refused up front (#3794).
  const rules = await taskPermissionRulesRefusal({
    runtime: data.runtime,
    agentPath: data.target === 'global' ? null : deps.meshCore?.getProjectPath(data.target),
    rules: data.requestedAllow ?? [],
  });
  if (rules) return { ok: false, status: 400, error: rules.error, code: rules.code };
  const { trusted } = options;
  // An untrusted caller parks unless it is one of our agents on a Trusted
  // install (ADR 261006-225605). Read once, so the park and the reply agree.
  // A marked turn's schedule always parks: words from outside the owner's circle must not come
  // back later as a run nobody marked (DOR-3036).
  const marked = !trusted && options.originMarks !== undefined && marksHold(options.originMarks);
  // A schedule runs as the agent it is filed under (DOR-3640 R1): an agent files
  // one only under itself or `global`, and only one under itself arms unasked.
  const callerAgentPath = options.callerAgentPath ?? options.proposal?.agentPath ?? undefined;
  const callerId =
    callerAgentPath !== undefined ? agentIdOfHome(deps.meshCore, callerAgentPath) : undefined;
  // A Full, unmarked turn may file one under another agent (DOR-3938).
  const forAnother = !trusted && options.forAnotherAgent === true && data.target !== 'global';
  if (
    !trusted &&
    !forAnother &&
    callerAgentPath !== undefined &&
    !mayTarget(data.target, callerId)
  ) {
    return { ok: false, status: 403, error: NOT_YOUR_AGENT_MESSAGE, code: 'not_your_agent' };
  }
  const parks =
    !trusted &&
    (marked ||
      options.parkForPerson === true ||
      (!forAnother && !runsAsItsCreator(data.target, callerId)) ||
      !agentSchedulesArmWithoutAsking(options.callerIsOurAgent === true));
  const approval = scheduledTaskCreateApproval({
    parks,
    trusted,
    ...(options.createdBy && { createdBy: options.createdBy }),
  });

  // An agent's omitted or `global` schedule is filed under itself, so it runs in its own folder,
  // never home (DOR-4067). The data folder and protected folders are refused at every level;
  // home itself only below Full.
  if (!trusted) {
    const placement = await agentScheduleTarget(
      data.target,
      { agentPath: callerAgentPath, id: callerId },
      deps,
      {
        allowHome: options.callerAtFull === true,
      }
    );
    if (!placement.ok) return placement;
    data.target = placement.target;
  }

  // Asked before ANY write, because the file is written first and never
  // withdrawn: a cron or timezone croner cannot read would otherwise leave a
  // permanent SKILL.md on disk backing a row that can never be scheduled. The
  // question cannot be asked in `CreateTaskRequestSchema` — only croner knows the
  // answer and `@dorkos/shared` cannot depend on it; see `cron-validation.ts`.
  const scheduleProblem = describeScheduleProblem(data.cron, data.timezone);
  if (scheduleProblem) return { ok: false, status: 400, error: scheduleProblem };

  // How much power this schedule's runs get, resolved ONCE (spec
  // `full-power-defaults`, D6). A caller that named a mode keeps it verbatim; one
  // that named none gets the operator's own trust stop, mapped through the runtime
  // the scheduler drives, and `acceptEdits` when no stop is configured.
  // The runtime whose vocabulary the stop is read in is the one this schedule
  // will run on: what the caller named, then the TARGET AGENT's own runtime,
  // then the registry default (DOR-1615). A schedule created for Codex — or
  // filed under an agent pinned to it — must not have its trust stop mapped
  // through Claude Code's mode ids, because the mode this resolves is the one
  // stored on the row and the one that actually executes.
  const target = await resolveCreateRuntime(data, deps);
  const capabilities = capabilitiesForTaskRuntime(target.runtime);
  const permissionMode =
    data.permissionMode ?? (await resolveScheduledRunPermissionMode({ runtime: target.runtime }));

  // …and clamped ONCE, for every caller that did not clear the agent bar. This is
  // the value written to the file AND inserted into the row; the explicit un-clamp
  // at the end is the only thing that lifts it, and only for a trusted caller.
  // Both row paths below are covered by clamping here rather than on one of them:
  // which path runs depends on whether the file we just wrote parses back, and a
  // caller could choose that (DOR-1432).
  const unclamped = trusted || options.modeGranted === true;
  const ownCap = unclamped ? permissionMode : clampCreatedScheduleMode(permissionMode);
  // Never above the target agent's own level, Bypass included (DOR-3938, Security's Must 4).
  const effectivePermissionMode = forAnother
    ? await capModeAtAgentLevel(
        ownCap,
        deps.meshCore?.getProjectPath(data.target),
        capabilities,
        taskRuntimeName(target.runtime)
      )
    : ownCap;

  // An agent's schedule has to make its own case (DOR-1394), whether it parks
  // or is armed: the person reads the reason on the approval card, or on the
  // schedule it made. Asked here rather than in the schema because it depends
  // on WHO is asking.
  const proposedReason = data.reason?.trim();
  if (!trusted && !proposedReason) {
    return { ok: false, status: 400, error: MISSING_REASON_MESSAGE };
  }

  // A name that slugifies to something the SKILL.md name rule rejects — most
  // easily the empty string, which `'!!!'` produces. Refused on the DERIVED slug,
  // which is why it cannot live in the request schema.
  const slug = slugify(data.name);
  if (!validateSlug(slug)) {
    return {
      ok: false,
      status: 400,
      error: `"${data.name}" has no usable name in it. Use letters or numbers — "Nightly sweep" becomes "nightly-sweep".`,
    };
  }

  // `templates/` is a container the tasks system owns. A row pointing into it is
  // worse than useless: the reconciler skips reserved names, so nothing re-syncs
  // it, and deleting the task would take every template with it.
  if (RESERVED_TASK_DIRNAMES.includes(slug)) {
    return {
      ok: false,
      status: 400,
      error: `"${slug}" is a reserved name in the tasks folder. Pick a different name.`,
    };
  }

  const home = resolveTaskHome(data.target, deps);
  if (!home.ok) return home;

  // The account rule (spec `flow-multiproject` §8.4, D7): nobody, a person
  // included, saves a schedule on an account that may not work in the folder
  // its runs start in. Refused before anything is written, with the sentence.
  const accountRefusal = await scheduleAccountRefusal({
    account: data.account,
    runtime: data.runtime,
    folder: scheduleRunFolder(home.projectPath),
  });
  if (accountRefusal) {
    return { ok: false, status: 409, error: accountRefusal.message, code: accountRefusal.code };
  }
  // A schedule whose runs go on DorkOS credits names a model credits serve
  // (DOR-2636), the same rule the session and agent model menus apply.
  const modelRefusal = await scheduleCreditsModelRefusal({
    model: data.model,
    account: data.account,
    runtime: data.runtime,
    folder: scheduleRunFolder(home.projectPath),
  });
  if (modelRefusal) {
    return { ok: false, status: 400, error: modelRefusal, code: 'UNSUPPORTED_MODEL' };
  }

  // The create door asks the update door's question about the file it is about
  // to write, so it can never make a schedule the person is then refused leave
  // to edit (DOR-1789 review). Under an agent that came from a marketplace
  // package, the file lands inside the package's install root: a name the
  // package's record lists is the package's (its next update puts that file
  // back), and any other name is the person's and survives every update
  // (DOR-2245). An install from before records existed cannot tell the two
  // apart, so it refuses and says how to get a record (DOR-2272).
  const ownership = await packageOwnershipOf(
    path.join(home.skillsDir, slug, SKILL_FILENAME),
    packageOwnershipContext(deps.dorkHome, home.projectPath)
  );
  if (ownership.owned) {
    // Named for whoever really owns the path: under an agent, a skills entry can
    // be a Harness Sync link into some other package's checkout.
    const owner = ownership.agentOwned
      ? `This agent's package`
      : `The "${ownership.packageName}" package`;
    return {
      ok: false,
      status: 409,
      error:
        ownership.by === 'record'
          ? `${owner} already has a schedule called "${slug}", so DorkOS didn't make another ` +
            `one with that name. Pick a different name.`
          : `${owner} was installed by an older version of DorkOS without a list of its files, ` +
            `so DorkOS can't yet tell them from yours, and a schedule made here could be lost ` +
            `at the package's next update. Choose Check files on it in Marketplace's Installed ` +
            `tab (or run \`dorkos marketplace check-files ${ownership.packageName}\`), then try again.`,
      code: 'schedule_package_owned',
      ownedBy: ownership.by,
    };
  }

  const existingPath = path.join(home.skillsDir, slug, SKILL_FILENAME);
  const taken = await readFileThroughSwap(existingPath).then(
    () => true,
    // Only "nothing there" frees the name; a file that won't open still has it.
    (err: NodeJS.ErrnoException) => err.code !== 'ENOENT' && err.code !== 'ENOTDIR'
  );
  if (taken) {
    return {
      ok: false,
      status: 409,
      error: `Scheduled task "${slug}" already exists in target directory`,
    };
  }

  // Built through the same planner the update path uses, so create and update
  // cannot disagree about the shape of a schedule file. Anything already at its
  // default is left out rather than written as a line the person never typed.
  const plan = planTaskFileCreate(
    { name: slug, description: data.description },
    {
      displayName: data.displayName || undefined,
      cron: data.cron || undefined,
      timezone: data.timezone || undefined,
      // Only a schedule the caller turned OFF says so in the file — the block's
      // own default is `enabled: true`.
      enabled: data.enabled === false ? false : undefined,
      // Only a sticky schedule says so in the file — the block defaults to off,
      // and `scheduleToFrontmatter` drops a `false` back out anyway (DOR-1571).
      sticky: data.sticky === true ? true : undefined,
      // Only a task that reads outside text says so (DOR-3969); the sync below
      // writes it into DorkOS's own record too.
      readsOutsideText: data.readsOutsideText === true ? true : undefined,
      maxRuntime: data.maxRuntime || undefined,
      // Only an OVERRIDE says so in the file. Absent is "whatever this task's
      // agent runs on", which is what a schedule that names nothing means, so
      // writing a resolved value here would freeze today's answer into the file
      // and stop the task following its agent (DOR-1615/DOR-1347).
      runtime: data.runtime || undefined,
      model: data.model || undefined,
      effort: data.effort || undefined,
      account: data.account || undefined,
      // The CLAMPED mode, so the file and the row agree. A SKILL.md declaring more
      // power than its row holds is a standing request from disk that nobody made
      // and no screen shows.
      permissionMode: effectivePermissionMode || undefined,
    }
  );
  if (plan.kind === 'refuse') return { ok: false, status: 400, error: plan.message };

  let filePath: string;
  try {
    filePath = await writeSkillFile(home.skillsDir, slug, plan.frontmatter, data.prompt);
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error:
        `DorkOS could not save this task's file under ${home.skillsDir}, so nothing was ` +
        `created: ${err instanceof Error ? err.message : 'the disk gave no reason'}. Check who ` +
        `is allowed to write there and how much space is left on the disk, then try again.`,
    };
  }

  // Sync to the row through the SAME reader discovery uses. The row's identity is
  // the file's REAL path: the watcher resolves symlinks before keying its row, and
  // a create that stored the unresolved path would leave two rows for one file on
  // any machine whose data directory sits under a symlink.
  const content = await fs.readFile(filePath, 'utf-8');
  const parsedFile = parseSkillFile(filePath, content, SkillFrontmatterSchema);
  const discovered = parsedFile.ok
    ? readScheduleFromSkill(parsedFile.definition, {
        scope: data.target === 'global' ? 'global' : 'project',
        ...(home.projectPath ? { projectPath: home.projectPath } : {}),
        resolvedPath: path.join(await resolveRootPath(home.skillsDir), slug, SKILL_FILENAME),
      })
    : null;

  let schedule: Task;
  if (discovered) {
    schedule = deps.store.fileSync.upsertFromFile(discovered.def, home.agentId ?? undefined, {
      source: 'operator',
      approval,
    });
  } else {
    // Fallback: create the row directly. NOT a file path, so it gets none of
    // `upsertFromFile`'s clamping — which is why the mode handed in was clamped at
    // the resolution above. Do not put the raw `permissionMode` back into this call.
    schedule = deps.store.createTask({
      name: slug,
      ...(data.displayName !== undefined && { displayName: data.displayName }),
      description: data.description,
      prompt: data.prompt,
      ...(data.cron !== undefined && { cron: data.cron }),
      ...(data.timezone !== undefined && { timezone: data.timezone }),
      agentId: home.agentId,
      enabled: data.enabled,
      ...(data.sticky !== undefined && { sticky: data.sticky }),
      maxRuntime: data.maxRuntime ? parseDuration(data.maxRuntime) : null,
      permissionMode: effectivePermissionMode,
      ...(data.requestedPermissionMode !== undefined && {
        requestedPermissionMode: data.requestedPermissionMode,
      }),
      ...(data.requestedAllow !== undefined && { requestedAllow: data.requestedAllow }),
      ...(data.runtime !== undefined && { runtime: data.runtime }),
      ...(data.model !== undefined && { model: data.model }),
      ...(data.effort !== undefined && { effort: data.effort }),
      ...(data.account !== undefined && { account: data.account }),
      filePath,
      approval,
    });
  }

  // The ONE un-clamp, after BOTH branches, because both need the same patch and
  // two copies of a security exception are two chances to fix only one of them.
  if (unclamped && effectivePermissionMode === 'bypassPermissions') {
    schedule = deps.store.updateTask(schedule.id, { permissionMode: 'bypassPermissions' })!;
  }
  // The row fallback reads no file, so it says so in DorkOS's own record here (DOR-3969).
  if (data.readsOutsideText === true) declareTask(schedule);
  // Anonymous usage (DOR-5002): its rough cadence and whether it is an agent's.
  reportScheduleCreated(data.cron, data.target);

  // Both row paths hardcode `status: 'active'`, so parking is a patch after the
  // fact. It has to happen BEFORE the register below, or the task fires while it
  // is still waiting to be approved.
  let parkPayload: NotificationPayload<'schedule.parked'> | undefined;
  let armedPayload: NotificationPayload<'schedule.armed_by_agent'> | undefined;
  if (parks) {
    deps.store.updateTask(schedule.id, { status: 'pending_approval' });
  }
  if (marked) deps.store.approvals.markOrigin(schedule.id, options.originMarks!);
  if (!trusted) {
    // Stamped from what the SERVER resolved, never from the body: a caller that
    // could name its own agent path could credit its proposal to any agent the
    // operator trusts. Stamped on an armed schedule too, so the row still names
    // the agent and session that made it.
    deps.store.recordProposal(schedule.id, {
      reason: proposedReason ?? null,
      ...(options.proposal?.sessionId !== undefined && {
        proposedBySessionId: options.proposal.sessionId,
      }),
      ...(options.proposal?.agentPath !== undefined && {
        proposedByAgentPath: options.proposal.agentPath,
      }),
      ...(data.requestedPermissionMode !== undefined && {
        requestedPermissionMode: data.requestedPermissionMode,
      }),
      ...(data.requestedAllow !== undefined && { requestedAllow: data.requestedAllow }),
    });
    // Its maker is its first editor, so no agent in its chain approves it (DOR-3703).
    deps.store.approvals.recordAgentEdit(schedule.id, {
      agentPath: options.proposal?.agentPath ?? callerAgentPath ?? null,
      sessionId: options.proposal?.sessionId ?? null,
    });
    schedule = deps.store.getTask(schedule.id)!;
  }
  // Who made it, for which agent, and at what mode; its runs start with that turn's marks (DOR-3938).
  if (forAnother && callerAgentPath !== undefined) {
    deps.store.approvals.recordCrossAgentWriter(schedule.id, {
      agentPath: callerAgentPath,
      sessionId: options.proposal?.sessionId ?? null,
      marks: options.writerMarks ?? options.originMarks ?? NO_MARKS,
    });
    auditCrossAgentTask(schedule, 'create', callerAgentPath, deps.meshCore);
  }
  if (!trusted && !parks) {
    // Armed without asking, so the person is told it exists and can pause it.
    // An event, not a standing condition: nothing waits on them.
    armedPayload = await resolveScheduleArmedPayload(schedule);
    // Read the SAVED mode, after both the create cap and file sync. Neither the
    // request nor the agent's eventual reply is the person's source of truth.
    armedPayload.execution = scheduleExecutionCopy(schedule.permissionMode, capabilities);
    announceScheduleArmed(armedPayload);
  }
  if (parks) {
    // The arrival goes out and the escalation clock starts here (DOR-1387,
    // DOR-1570). Parked schedules have no observer seam, so the hook lands at
    // the write that parks one. `raiseStanding` both announces the arrival to
    // the periphery (a desktop banner has no app query to derive it from)
    // and arms the ladder. Still nothing STORED at this edge: `schedule.parked`
    // is a STANDING kind, which stores nothing while it stands (ADR
    // 260819-234828), and its resolution is recorded where the operator decides
    // it — which is also where the timer is disarmed and the banner retired,
    // through `resolveStanding`.
    parkPayload = await resolveScheduleParkPayload(schedule);
    raiseStanding('schedule.parked', parkPayload);
  }

  // A person's own task is their approval of its content (DOR-3703).
  if (trusted) deps.store.approvals.recordPersonApproval(schedule.id);

  // Through the registrar, not the scheduler directly: the same seam the watcher
  // and the reconciler use, so a task created here and a task created by dropping
  // a SKILL.md on disk end up in exactly the same state.
  deps.registrar?.syncTask(schedule.id);

  // Signalled here rather than by each caller, so a door that forgets it cannot
  // exist: without this the Tasks list shows nothing until the next full refetch.
  broadcastTasksChanged();

  return {
    ok: true,
    task: schedule,
    parked: parks,
    ...(parkPayload && { parkPayload }),
    ...(armedPayload && { armedPayload }),
  };
}
