/**
 * One beat, start to record (spec `heartbeats` §1, §5–§8, §11): open its row,
 * gather, triage by the rules, maybe run a turn in the beat chat, hand what
 * `end_beat` raised to the outbox, and close the row with its record line.
 *
 * - **Nothing gathered is lost.** `gathered_through` only moves when a beat dealt
 *   with what it saw (quiet, worked, or a turn that saw it). A refused, busy or
 *   failed beat, or one whose gatherer threw or timed out, leaves it, for at most
 *   {@link GATHER_HOLD_MAX_MS} (a broken check is a `health` change meanwhile).
 * - **A standing condition counts once** (`triage-rules.ts`).
 * - **Marks** (spec `fewer-asks` §8.2.1). A beat whose turn read outside words is
 *   marked on its row; a later beat that reads what it raised starts marked.
 * - **The caller cleans up.** {@link BeatTrack} says which row and which chat
 *   this beat opened, so the runner can close them if anything here throws.
 *
 * @module services/heartbeats/beat-cycle
 */
import { randomUUID } from 'node:crypto';
import { ulid } from 'ulidx';
import type { TodoPromise } from '@dorkos/shared/todo-promise-schemas';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import {
  BEAT_PACE_MAX_MS,
  type BeatKind,
  type BeatOutcome,
  type EndBeatInput,
} from '@dorkos/shared/heartbeat-schemas';
import { isWithinWorkingHours, type ResolvedWorkingHours } from '@dorkos/shared/working-hours';
import { FAILURE_STORM_AT, type BeatClock } from './beat-scheduler.js';
import type { BeatChat } from './beat-chat.js';
import type { BeatTurnEnd, BeatTurnLauncher } from './beat-launch.js';
import type { AccountPreview } from '../runs/index.js';
import type { BeatAccounts } from './accounts/beat-accounts.js';
import { MAIN_SIGN_IN_KEPT_LINE } from '@dorkos/shared/turn-account';
import type { BeatPlan } from './beat-plan.js';
import { buildBeatPrompt, type ReportMaterial } from './beat-prompt.js';
import { liveBeatTurn, registerBeatTurn, settleBeatTurn, type BeatTurn } from './beat-turns.js';
import type { HeartbeatStore } from './heartbeat-store.js';
import { beatChatNow, type BeatChatPlaces } from './moved-chat/moved-beat-chat.js';
import { combineCeilings, startSourcesFor } from './raises/beat-marks.js';
import {
  runGatherers,
  type Change,
  type GathererRegistry,
  type GatherResult,
} from './gatherers/index.js';
import { readWatchItems, stillCarried } from './gatherers/watch-items.js';
import { recordBeat } from './record.js';
import { standingKey, triageByRules } from './triage-rules.js';
import { readStoredKeys } from './renamed-keys.js';
import { decideBeat, type BeatTriagePort } from './triage/beat-triage.js';
import type { BeatAgent, BeatOutboxPort, BeatWake, FinishedBeat } from './beat-runner.js';
import {
  ceilingCarrying,
  marksHold,
  mergeMarks,
  NO_MARKS,
  type TurnMarks,
} from '../core/turn-power/turn-marks.js';

/** The longest a failing gatherer holds `gathered_through` back. */
export const GATHER_HOLD_MAX_MS = 24 * 60 * 60_000;

/** Outcomes after which what the beat gathered counts as dealt with. */
const DEALT_WITH: ReadonlySet<BeatOutcome> = new Set(['quiet', 'queued', 'worked', 'no-end-beat']);

/** What one beat reaches. */
export interface BeatCycleDeps {
  /** The heartbeat tables. */
  store: HeartbeatStore;
  /** The agent's chain person's working hours. */
  hoursFor(agentId: string): ResolvedWorkingHours;
  /** Every gatherer this server runs. */
  gatherers: GathererRegistry;
  /** Open to-dos, for the prompt. */
  todoPromises: {
    list(filter: { agentId: string; state: 'open' }, limit?: number): TodoPromise[];
    /** The marks the agent's open promises were made under (DOR-3036); absent reads none. */
    openMarks?(agentId: string): TurnMarks;
    /** Every bound the agent's open promises and to-dos carry (DOR-3088); absent reads none. */
    openCeiling?(agentId: string): TurnPermissionCeiling | undefined;
    /** Copy where their words came from to the beat's chat's record; absent copies nothing. */
    passOpenWords?(agentId: string, chat: string): void;
  };
  /** How a beat turn starts. */
  launcher: BeatTurnLauncher;
  /** Where raises go. */
  outbox: BeatOutboxPort;
  /** The agent's working directory, for the workspace gatherer. */
  resolveCwd?(agent: BeatAgent): Promise<string | null>;
  /** The clock. */
  clock: BeatClock;
  /** Mints ids. */
  mintId?(): string;
  /** Hears every finished beat. */
  onFinished(beat: FinishedBeat): void;
  /** Triage on a decision model (§6.2); absent, the rules decide alone. */
  triage?: BeatTriagePort;
  /** Which account a beat turn runs on (`beat-accounts.ts`); absent, it runs where its chat is. */
  accounts?: BeatAccounts;
  /** Where beat chats stay once their agent moved (W20). Absent, every chat takes a turn. */
  chatPlaces?: BeatChatPlaces;
  /** Marks a kept watch fire read by a beat's run (`watch-items.ts`); absent, none is read. */
  readKeptFire?(fireId: string, runId: string): boolean;
  /** Which watch fires are still kept as the beat's turn starts; absent, none is looked at again. */
  stillKept?(fireIds: readonly string[]): ReadonlySet<string>;
}

/** What this beat opened, for the runner to close if anything throws. */
export interface BeatTrack {
  /** The beat's row, once opened. */
  beatId?: string;
  /** The beat chat, once its turn was registered. */
  chatSessionId?: string;
  /** Set once the turn's registry entry was settled. */
  settled?: boolean;
  /** Fires when the runner stops, so a check in flight stops asking. */
  signal?: AbortSignal;
}

/** How a beat ended. */
export interface BeatResult {
  /** The outcome recorded. */
  outcome: BeatOutcome;
}

/** One finished beat's fields. */
export interface BeatEnd {
  outcome: BeatOutcome;
  summary: string;
  /** Leave no line in the record: a skip that repeats one already said (DOR-5190). */
  quiet?: true;
  reason?: string;
  sessionId?: string;
  bypass?: number;
  raises?: number;
  chatSends?: number;
}

/** What closing a beat reads. */
export type FinishContext = Pick<
  BeatContext,
  'agent' | 'wake' | 'beatId' | 'startedAt' | 'counts' | 'triage'
> & { changeKeys?: string; gatheredThrough?: string; plan?: Pick<BeatPlan, 'file'> };

/** What a report beat adds to its context (`report-beat.ts`). */
export interface ReportTurn {
  /** What the prompt carries. */
  material: ReportMaterial;
  /** Deliver (or carry over) what `end_beat.report` handed over; returns a record note. */
  settle(sessionId: string, ended: EndBeatInput): Promise<string | null>;
  /** The beats whose words the report carries, so a marked one marks the report beat. */
  beatIds: string[];
}

/** The facts one beat runs on, gathered and triaged. */
export interface BeatContext {
  agent: BeatAgent;
  plan: BeatPlan<BeatAgent>;
  wake: BeatWake;
  beatId: string;
  startedAt: string;
  kind: BeatKind;
  changes: Change[];
  counts: string;
  triage: string;
  /** The keys this beat saw, kept once it deals with them; absent when it gathered nothing. */
  changeKeys?: string;
  /** How far the next beat gathers from, once this one deals with what it saw. */
  gatheredThrough?: string;
  /** On a report beat: the report's material and how it is delivered. */
  report?: ReportTurn;
}

/**
 * Run one beat.
 *
 * @param deps - What it reaches.
 * @param plan - The agent and its `HEARTBEAT.md`, read fresh.
 * @param wake - What woke it.
 * @param track - Filled in as the beat opens things.
 */
export async function runBeat(
  deps: BeatCycleDeps,
  plan: BeatPlan<BeatAgent>,
  wake: BeatWake,
  track: BeatTrack
): Promise<BeatResult> {
  const ctx = await openAndTriage(deps, plan, wake, track);
  if (ctx === 'quiet' || ctx === 'queued' || ctx === 'skipped') return { outcome: ctx };
  return runTurn(deps, ctx, track);
}

/** Open the beat's row, gather and triage. Ends a quiet beat here. */
async function openAndTriage(
  deps: BeatCycleDeps,
  plan: BeatPlan<BeatAgent>,
  wake: BeatWake,
  track: BeatTrack
): Promise<BeatContext | 'quiet' | 'queued' | 'skipped'> {
  const { agent } = plan;
  const now = new Date(deps.clock.now());
  const startedAt = now.toISOString();
  const state = deps.store.getState(agent.id);
  const kind = beatKind(deps, plan, now);
  const beatId = (deps.mintId ?? randomUUID)();
  deps.store.insertBeat({ id: beatId, agentId: agent.id, startedAt, kind, wake: wake.wake });
  track.beatId = beatId;
  deps.store.patchState(agent.id, {
    lastBeatAt: startedAt,
    lastChangeAt: state?.lastChangeAt ?? startedAt,
  });

  const cwd = (await deps.resolveCwd?.(agent)) ?? null;
  const gathered = await runGatherers(deps.gatherers, plan.settings.watch, {
    agent: { id: agent.id, name: agent.name, projectPath: agent.projectPath, cwd },
    since: state?.gatheredThrough ?? null,
    now,
    ownBeatSessions: deps.store.beatSessionIds(agent.id),
  });
  const seenStanding = new Set<string>(readStoredKeys(state?.lastChangeKeys));
  const triage = triageByRules(gathered.changes, {
    failureStorm: (state?.consecutiveFailures ?? 0) >= FAILURE_STORM_AT,
    seenStanding,
  });
  if (triage.considered.length > 0) deps.store.patchState(agent.id, { lastChangeAt: startedAt });
  const decided = await decideBeat(deps.triage, {
    kind,
    verdict: triage.verdict,
    considered: triage.considered,
    agentName: agent.name,
    checklist: plan.checklist,
    ...(track.signal ? { signal: track.signal } : {}),
  });
  // Saved at once, so a throw or restart still leaves what the check spent (the daily fuse).
  deps.store.finishBeat(beatId, { triage: decided.record });
  const ctx: BeatContext = {
    agent,
    plan,
    wake,
    beatId,
    startedAt,
    kind,
    changes: triage.considered,
    counts: JSON.stringify(gathered.counts),
    triage: decided.record,
    changeKeys: JSON.stringify(gathered.changes.map(standingKey)),
    gatheredThrough: nextGatheredThrough(state?.gatheredThrough ?? null, startedAt, gathered),
  };
  if (track.signal?.aborted) {
    // Heartbeats were stopped mid-check: no turn, and nothing counts as seen.
    finish(deps, ctx, { outcome: 'skipped', summary: 'Stopped before its check finished.' });
    return 'skipped';
  }
  if (decided.decision === 'turn') return ctx;
  const checked = plan.settings.watch.length;
  if (decided.decision === 'queue') {
    if (triage.considered.some((c) => c.marks && marksHold(c.marks))) deps.store.markBeat(beatId);
    deps.triage?.queue({ agentId: agent.id, beatId, changes: triage.considered, at: startedAt });
    finish(deps, ctx, {
      outcome: 'queued',
      summary: `Checked ${checked} things. Saved for its next report.`,
    });
    return 'queued';
  }
  finish(deps, ctx, {
    outcome: 'quiet',
    summary:
      gathered.changes.length === 0
        ? `Checked ${checked} things. Nothing new.`
        : `Checked ${checked} things. Nothing needs it.`,
  });
  return 'quiet';
}

/**
 * Where the next beat gathers from: this beat's start, unless a gatherer did
 * not see its window, which is then looked at again — up to
 * {@link GATHER_HOLD_MAX_MS} back.
 *
 * @param since - Where this beat gathered from, or null on its first.
 * @param startedAt - This beat's start.
 * @param gathered - What it gathered.
 */
function nextGatheredThrough(
  since: string | null,
  startedAt: string,
  gathered: GatherResult
): string {
  if (gathered.failed.length === 0) return startedAt;
  const floor = new Date(Date.parse(startedAt) - GATHER_HOLD_MAX_MS).toISOString();
  if (since === null) return floor;
  return since > floor ? since : floor;
}

/** A sweep when its interval has passed in working hours, else a pulse (§3.4). */
function beatKind(deps: BeatCycleDeps, plan: BeatPlan<BeatAgent>, now: Date): BeatKind {
  const { sweepMs } = plan.settings;
  if (sweepMs === null || !isWithinWorkingHours(now, deps.hoursFor(plan.agent.id))) return 'pulse';
  const last = deps.store.lastSweepAt(plan.agent.id);
  return last === null || now.getTime() - Date.parse(last) >= sweepMs ? 'sweep' : 'pulse';
}

/**
 * The part of a beat that runs the agent's runtime, in its beat chat.
 *
 * @param deps - What it reaches.
 * @param ctx - The beat.
 * @param track - Filled in as the turn starts.
 * @param afterLimit - This is the one re-run of a turn that ran into a usage limit.
 */
export async function runTurn(
  deps: BeatCycleDeps,
  ctx: BeatContext,
  track: BeatTrack,
  afterLimit = false
): Promise<BeatResult> {
  const { agent } = ctx;
  const state = deps.store.getState(agent.id);
  const zone = deps.hoursFor(agent.id).timezone;
  const today = beatChatNow(deps, agent.id, state, deps.clock.now(), zone);
  if (!today.isNew && deps.launcher.isBusy(today.sessionId)) return busy(deps, ctx);
  // Out of usage: move to a fresh chat on another account, or skip (`beat-accounts.ts`).
  const outlook = (await deps.accounts?.preview(agent, today.sessionId, { afterLimit })) ?? {
    kind: 'stay' as const,
  };
  if (outlook.kind === 'none') return outOfAccounts(deps, ctx, outlook);
  deps.accounts?.newEpisode(agent.id, null);
  const chat: BeatChat =
    outlook.kind === 'move'
      ? { ...today, sessionId: (deps.mintId ?? randomUUID)(), isNew: true }
      : today;
  const moved = deps.chatPlaces?.heldTo({ ...chat, agentId: agent.id, zone });
  // A ULID: the turn port names the beat's run by it, and the dispatcher starts its turn under it.
  const messageId = ulid();
  const openRaises = deps.outbox.openRaises(agent.id);
  const prompt = {
    agentName: agent.name,
    kind: ctx.kind,
    changes: ctx.changes,
    todoPromises: deps.todoPromises.list({ agentId: agent.id, state: 'open' }, 50),
    openRaises,
    checklist: ctx.plan.checklist,
    newManager: state?.newManager === 1,
    ...(ctx.report ? { report: ctx.report.material } : {}),
  };
  const content = buildBeatPrompt(prompt);
  // Built again once its slot is taken, without a watch item a person stopped meanwhile (O13).
  // With nothing else left, the beat still runs on what remains.
  let quoted: readonly Change[] = ctx.changes;
  const recheck = deps.stillKept && stillCarried(ctx.changes, deps.stillKept);
  const contentAtStart =
    recheck && (() => buildBeatPrompt({ ...prompt, changes: (quoted = recheck()) }));
  // Checked again just before the turn starts: a person may have started typing.
  if (!chat.isNew && deps.launcher.isBusy(chat.sessionId)) return busy(deps, ctx);
  const beatTurn = { agentId: agent.id, beatId: ctx.beatId, messageId, kind: ctx.kind };
  // On the row before the turn starts, so a restart mid-beat leaves it a beat (DOR-3703, MD).
  const selected = deps.store.attachBeatChat(ctx.beatId, chat);
  registerBeatTurn(chat.sessionId, beatTurn);
  track.chatSessionId = chat.sessionId;
  track.settled = false;
  type Settled = [outcome: BeatTurnEnd, refusal?: string];
  let settle: (...result: Settled) => void = () => undefined;
  const settled = new Promise<Settled>((resolve) => {
    settle = (...result) => resolve(result);
  });
  // What the beat reads marks it as the turn that wrote it was (DOR-3036, DOR-3561): an open
  // promise, a gathered change, an open raise or report line from a marked beat (`fewer-asks`).
  const earlierBeats = [...openRaises.map((raise) => raise.beatId), ...(ctx.report?.beatIds ?? [])];
  const earlier = deps.store.beatsMark(earlierBeats);
  const read = ctx.changes.reduce(
    (marks, change) => (change.marks ? mergeMarks(marks, change.marks) : marks),
    mergeMarks(
      deps.todoPromises.openMarks?.(agent.id) ?? NO_MARKS,
      earlier === 'clean' ? NO_MARKS : { outsider: true }
    )
  );
  // Open to-dos given by others hold the beat to their lowest stored authority (DOR-3088, Must 4).
  const owed = deps.todoPromises.openCeiling?.(agent.id);
  const carried = combineCeilings(combineCeilings(ceilingCarrying(read), owed), moved);
  deps.todoPromises.passOpenWords?.(agent.id, chat.sessionId);
  deps.store.passBeatWords(earlierBeats, chat.sessionId);
  // Resolves when the turn begins: after a wait, when every launch slot was taken.
  const launched = await deps.launcher.launch({
    ...selected,
    messageId,
    agentId: agent.id,
    runtime: agent.runtime,
    content,
    ...(contentAtStart ? { contentAtStart } : {}),
    ...(track.signal ? { signal: track.signal } : {}),
    ...(outlook.kind === 'move' ? { account: outlook.to.id } : {}),
    ...(carried !== undefined ? { permissionCeiling: carried } : {}),
    ...(marksHold(read) ? { carriedMarks: { outsider: true as const } } : {}),
    ...(earlier === 'clean' ? {} : { startSources: startSourcesFor(earlier) }),
    ...(ctx.plan.file ? { file: ctx.plan.file } : {}),
    onSettled: (outcome, refusal) => settle(outcome, refusal),
  });
  if (launched.status !== 'started') return refused(deps, ctx, track, launched.message);
  // The beat's run (named by its message id) read the watch fires its prompt carried: once.
  if (deps.readKeptFire) readWatchItems(quoted, messageId, deps.readKeptFire);
  // A person's turn while the beat waited took the chat (`noteTurnStarted`); now it is the beat's.
  if (liveBeatTurn(chat.sessionId)?.beatId !== ctx.beatId) {
    registerBeatTurn(chat.sessionId, beatTurn);
  }
  const sessionId = launched.sessionId;
  if (chat.isNew)
    deps.store.patchState(agent.id, { beatChatId: sessionId, beatChatDate: chat.date });
  const renamed = chat.isNew
    ? deps.launcher.rename(agent, sessionId, chat.title).then(
        () => true,
        () => false
      )
    : Promise.resolve(true);
  const [outcome, refusal] = await settled;
  const turn = settleBeatTurn(chat.sessionId);
  track.settled = true;
  if (!(await renamed)) {
    // A runtime whose transcript exists only once the turn wrote it.
    void deps.launcher.rename(agent, sessionId, chat.title).catch(() => undefined);
  }
  // Refused before the agent saw the beat (DOR-2994): not the agent failing.
  if (refusal !== undefined) return refused(deps, ctx, track, refusal);
  // Its account ran out mid-beat: run the beat once more, on another account.
  if (!afterLimit && !turn?.ended && deps.accounts?.hitLimit(sessionId)) {
    return runTurn(deps, ctx, track, true);
  }
  // A report not handed over as DorkOS stops was cut, however its runtime ended the turn.
  const unsent = outcome === 'failed' || (outcome === 'ok' && !turn?.ended);
  const cut = unsent && stoppedReport(ctx, track);
  return afterTurn(deps, ctx, sessionId, cut ? 'cut' : outcome, turn);
}

/**
 * No account the beat may use can take it: skip it, so nothing it gathered is
 * lost. The first skip of an episode says why; the ones after it in the same
 * episode leave no line, so a long outage is one line, not one per beat.
 */
function outOfAccounts(
  deps: BeatCycleDeps,
  ctx: BeatContext,
  outlook: Extract<AccountPreview, { kind: 'none' }>
): BeatResult {
  const said = deps.accounts?.newEpisode(ctx.agent.id, outlook) !== false;
  const line = outlook.onlyMainHadRoom
    ? MAIN_SIGN_IN_KEPT_LINE
    : outlook.until
      ? `Every account it may use is out of usage until ${outlook.until}; it looks again at the next beat.`
      : 'Every account it may use is out of usage; it looks again at the next beat.';
  finish(deps, ctx, {
    outcome: 'skipped',
    summary: said ? line : '',
    reason: 'OUT_OF_USAGE',
    ...(said ? {} : { quiet: true as const }),
  });
  return { outcome: 'skipped' };
}

/** The beat chat is mid-turn: look again when it is free. */
function busy(deps: BeatCycleDeps, ctx: BeatContext): BeatResult {
  deps.store.patchState(ctx.agent.id, { wakeAgain: 1 });
  finish(deps, ctx, {
    outcome: 'skipped',
    summary: 'Its beat chat was busy; it looks again when the chat is free.',
  });
  return { outcome: 'skipped' };
}

/** Whether this is a report beat heartbeats stopped under: it is still owed. */
function stoppedReport(ctx: BeatContext, track: BeatTrack): boolean {
  return ctx.kind === 'report' && track.signal?.aborted === true;
}

/** DorkOS is stopping: nothing is handed over now, and a report beat runs again. */
function cutShort(deps: BeatCycleDeps, ctx: BeatContext, base: Partial<BeatEnd> = {}): BeatResult {
  const { kind, startedAt } = ctx;
  const end = deps.store.cutBeatEnd({ id: ctx.beatId, agentId: ctx.agent.id, startedAt, kind });
  finish(deps, ctx, { ...base, ...end, reason: 'restart' });
  return { outcome: end.outcome };
}

/**
 * The turn did not start: the launch refused it. A full launch cap is never
 * this: the beat waits for a slot (`beat-launch.ts`).
 */
function refused(
  deps: BeatCycleDeps,
  ctx: BeatContext,
  track: BeatTrack,
  message: string
): BeatResult {
  settleBeatTurn(track.chatSessionId!);
  track.settled = true;
  // The agent never saw this beat, so it ran no turn in that chat.
  deps.store.setBeatChat(ctx.beatId, null);
  if (stoppedReport(ctx, track)) return cutShort(deps, ctx);
  finish(deps, ctx, {
    outcome: 'refused',
    summary: 'Its beat turn could not start.',
    reason: message,
  });
  return { outcome: 'refused' };
}

/** The turn settled: failed, ended without `end_beat`, or handed over raises. */
async function afterTurn(
  deps: BeatCycleDeps,
  ctx: BeatContext,
  sessionId: string,
  outcome: BeatTurnEnd,
  turn: BeatTurn | undefined
): Promise<BeatResult> {
  const { agent } = ctx;
  const base = { sessionId, bypass: turn?.bypass ?? 0, chatSends: turn?.chatSends ?? 0 };
  if (outcome === 'cut') {
    return cutShort(deps, ctx, base);
  }
  if (outcome === 'failed') {
    const failures = (deps.store.getState(agent.id)?.consecutiveFailures ?? 0) + 1;
    deps.store.patchState(agent.id, { consecutiveFailures: failures });
    const error = deps.launcher.lastError(sessionId);
    finish(deps, ctx, {
      ...base,
      outcome: 'failed',
      summary: 'Its beat turn ended with an error.',
      ...(error ? { reason: error } : {}),
    });
    if (failures === FAILURE_STORM_AT)
      await deps.outbox.raiseFailing(agent, ctx.beatId, error ?? undefined);
    return { outcome: 'failed' };
  }
  deps.store.patchState(agent.id, { consecutiveFailures: 0, newManager: 0 });
  const ended = turn?.ended;
  if (turn?.marked) deps.store.markBeat(ctx.beatId);
  if (!ended) {
    finish(deps, ctx, {
      ...base,
      outcome: 'no-end-beat',
      summary: 'Its beat turn ended without end_beat, so nothing was delivered.',
    });
    return { outcome: 'no-end-beat' };
  }
  const raises = await handOver(deps, ctx, sessionId, ended);
  const note = (await ctx.report?.settle(sessionId, ended)) ?? null;
  finish(deps, ctx, {
    ...base,
    outcome: 'worked',
    summary: ended.summary,
    raises,
    ...(note ? { reason: note } : {}),
  });
  return { outcome: 'worked' };
}

/** What `end_beat` handed over: the pace, the settled raises, the new raises. */
async function handOver(
  deps: BeatCycleDeps,
  ctx: BeatContext,
  sessionId: string,
  ended: EndBeatInput
): Promise<number> {
  const { agent } = ctx;
  if (ended.pace) {
    // Clamped as stored, whatever the call carried: at most twelve hours.
    const cap = deps.clock.now() + BEAT_PACE_MAX_MS;
    const untilIso = new Date(Math.min(Date.parse(ended.pace.untilIso), cap)).toISOString();
    deps.store.patchState(agent.id, { pace: JSON.stringify({ ...ended.pace, untilIso }) });
  }
  if (ended.resolved?.length) deps.outbox.resolve(agent.id, ended.resolved);
  if (!ended.raises?.length) return 0;
  return deps.outbox.accept({
    agent,
    beatId: ctx.beatId,
    chatSessionId: sessionId,
    raises: ended.raises,
  });
}

/**
 * Close a beat: its row, its record line, its observers, and — when it dealt
 * with what it gathered — how far the next beat gathers from.
 *
 * @param deps - What it reaches.
 * @param ctx - The beat.
 * @param end - How it ended.
 */
export function finish(deps: BeatCycleDeps, ctx: FinishContext, end: BeatEnd): void {
  const { agent, wake } = ctx;
  const audit = end.quiet
    ? undefined
    : recordBeat({
        agent,
        outcome: end.outcome,
        summary: end.summary,
        ...(end.sessionId ? { sessionId: end.sessionId } : {}),
        ...(wake.causedBy ? { causedBy: wake.causedBy } : {}),
        ...(end.reason ? { reason: end.reason } : {}),
        // Only a beat that ran a turn ran from its file.
        ...(end.sessionId && ctx.plan?.file ? { file: ctx.plan.file } : {}),
      });
  deps.store.finishBeat(ctx.beatId, {
    endedAt: new Date(deps.clock.now()).toISOString(),
    outcome: end.outcome,
    summary: end.summary,
    raises: end.raises ?? 0,
    bypass: end.bypass ?? 0,
    changes: ctx.counts,
    triage: ctx.triage,
    ...(end.sessionId ? { turnSessionId: end.sessionId } : {}),
    ...(audit ? { auditSeq: audit.seq } : {}),
  });
  // A beat that gathered nothing (a report beat, one that threw) moves nothing.
  if (DEALT_WITH.has(end.outcome) && ctx.changeKeys !== undefined) {
    deps.store.patchState(agent.id, {
      gatheredThrough: ctx.gatheredThrough ?? ctx.startedAt,
      lastChangeKeys: ctx.changeKeys,
    });
  }
  deps.onFinished({
    agentId: agent.id,
    wake: wake.wake,
    outcome: end.outcome,
    raises: end.raises ?? 0,
    chatSends: end.chatSends ?? 0,
  });
}

/**
 * Close a beat whose run threw: its row is recorded `failed`, unless it already
 * ended. Never throws.
 *
 * @param deps - What it reaches.
 * @param agent - The agent.
 * @param beatId - The beat's row.
 * @param wake - What woke it.
 * @param error - What was thrown.
 */
export function failOpenBeat(
  deps: BeatCycleDeps,
  agent: BeatAgent,
  beatId: string,
  wake: BeatWake,
  error: unknown
): void {
  const row = deps.store.getBeat(beatId);
  if (!row || row.endedAt) return;
  const reason = error instanceof Error ? error.message : String(error);
  finish(
    deps,
    {
      agent,
      wake,
      beatId,
      startedAt: row.startedAt,
      counts: row.changes ?? '{}',
      triage: row.triage ?? '{}',
    },
    { outcome: 'failed', summary: 'Its beat stopped on an error.', reason }
  );
}
