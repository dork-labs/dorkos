/**
 * Which run each loopback turn binding belongs to (spec
 * `computer-side-starts-alone` §5.1, step C10-2).
 *
 * A runtime opens a binding for its DorkOS tools after its run started, and
 * never knows the run's id, so the `bound` fact names the chat. This module
 * links the binding to that chat's run in one transaction, and only when the
 * answer is certain:
 *
 * - exactly one run of the chat is live (never the newest, never a guess);
 * - that run is the binding's agent's, when the run records its agent (a run
 *   the dispatcher launched may record none, which is not another agent);
 * - it started before the binding began to open, so a turn can never land on
 *   a run that began after it.
 *
 * Anything else links nothing, and the tools port refuses every call on an
 * unlinked binding. A link is written once: the table's primary key is the
 * binding, so a second link of it is refused and it never moves to another
 * run, even after its run ends.
 *
 * Only this file reads or writes `turn_run_bindings`.
 *
 * @module services/runs/run-bindings
 */
import { eq, turnRunBindings, LIVE_TURN_RUN_STATUSES, type Db } from '@dorkos/db';
import type { RunFact, TurnUsageStore } from '@dorkos/shared/turn-port';
import { logger } from '../../lib/logger.js';
import type { TurnFactsSink } from '../session/turn-port/index.js';
import { EffectStore } from './effects/effect-store.js';
import type { TurnNotices } from './effects/turn-notices.js';
import { createRunBackgroundWork, type RunBackgroundWork } from './run-background-work.js';
import { createRunFactsSink, type HandedStarts } from './run-facts-sink.js';
import { isUniqueViolation, type RunStore } from './run-store.js';
import type { RunRuleView, TurnRun } from './run-types.js';
import { createTurnUsageStore } from './turn-usage/turn-usage-store.js';
import { withWakeFacts } from './wakes/wake-facts.js';
import { WakeStore } from './wakes/wake-store.js';

type BoundFact = Extract<RunFact, { kind: 'bound' }>;

/** Opens the writers of what this Mac's own sink reports. */
export type OpenLocalRecords = (deps: {
  work: RunBackgroundWork;
  store: RunStore;
}) => Required<Pick<TurnFactsSink, 'record' | 'takes'>>;

let openLocalRecords: OpenLocalRecords | undefined;

/**
 * Hand this Mac's sink the space's record writers, or take them back. The
 * space side's boot does (`startup/records/record-ports.ts`), before any turn.
 * Unfilled, the sink takes no kind, so the boot check refuses to start, and a
 * record is an error rather than a lost row.
 *
 * @param open - `records/local-records.ts`'s opener.
 */
export function setLocalRecords(open: OpenLocalRecords | undefined): void {
  openLocalRecords = open;
}

const LIVE: ReadonlySet<string> = new Set(LIVE_TURN_RUN_STATUSES);

/** Links bindings to runs, and reads the link back. */
export interface RunBindings {
  /**
   * Link a binding to its chat's one live run, when that is certain.
   *
   * @param fact - The `bound` fact.
   * @returns Whether it linked.
   */
  link(fact: BoundFact): boolean;
  /**
   * The run a binding was linked to, whatever that run's status is now, or
   * `undefined` when it was never linked.
   *
   * @param bindingId - `connector_runtime_bindings.id`.
   */
  runOf(bindingId: string): TurnRun | undefined;
}

/**
 * Open the binding links over the machine store.
 *
 * @param db - The machine store.
 * @param store - The run record, for the chat's runs and its transaction.
 */
export function createRunBindings(db: Db, store: RunStore): RunBindings {
  /** The one run this fact may link to, or why there is none. */
  function candidate(fact: BoundFact): RunRuleView | string {
    // Retire what a gone boot left live first, as every live read does.
    store.liveRunOf(fact.sessionId);
    const live = store.listForChat(fact.sessionId).filter((run) => LIVE.has(run.status));
    if (live.length !== 1) return live.length === 0 ? 'no live run' : 'more than one live run';
    // Read as the run rule reads it: its folder agent is out of reach by type (§3.4.1).
    const run: RunRuleView = live[0]!;
    if (run.status === 'starting') return 'a run still starting';
    // A run the dispatcher launched may not record its agent (its `started` fact carries
    // none): that is an unknown agent, not another one. The chat and the live run still decide.
    if (run.agentId !== null && run.agentId !== fact.agentId) return 'another agent’s run';
    if (run.startedAt === null || Date.parse(run.startedAt) > fact.openedAt) {
      return 'a run that started after the binding';
    }
    return run;
  }

  return {
    link(fact) {
      return store.transaction(() => {
        const run = candidate(fact);
        if (typeof run === 'string') {
          logger.warn('[runs] a tool binding was left unlinked', {
            bindingId: fact.turnBindingId,
            why: run,
          });
          return false;
        }
        try {
          db.insert(turnRunBindings)
            .values({ bindingId: fact.turnBindingId, runId: run.id, linkedAt: store.stamp() })
            .run();
          return true;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          logger.warn('[runs] a tool binding was already linked', {
            bindingId: fact.turnBindingId,
          });
          return false;
        }
      });
    },
    runOf(bindingId) {
      const row = db
        .select({ runId: turnRunBindings.runId })
        .from(turnRunBindings)
        .where(eq(turnRunBindings.bindingId, bindingId))
        .get();
      return row ? store.get(row.runId) : undefined;
    },
  };
}

/**
 * Keep a `usage` fact in the turn usage ledger (DOR-5015), in its own write,
 * never inside a run's move. This sink is this computer's, so the reporter is
 * this boot: a run another computer owns is refused. A refusal is logged and
 * goes no further.
 */
function keepUsage(usage: TurnUsageStore, store: RunStore, fact: RunFact): void {
  const kept = usage.record(fact, store.epoch);
  if (kept !== 'recorded') {
    logger.warn('[runs] a usage fact was not kept', {
      runId: 'runId' in fact ? fact.runId : undefined,
      why: kept,
    });
  }
}

/**
 * The run record's facts sink, with `bound` facts linked here, `usage` facts
 * kept in the turn usage ledger, records written by the space's writers ({@link setLocalRecords}),
 * a chat's moves and its end handed to the wake store too
 * ({@link withWakeFacts}), and every other fact written as
 * {@link createRunFactsSink} writes it.
 *
 * @param db - The machine store.
 * @param store - The run record.
 * @param notices - The runs that owe a "finished" notice, when the outbox is wired.
 * @param starts - The turn port's hand-overs, when the outbox is wired.
 * @param usage - The turn usage ledger; one over `db` when not given.
 * @param wakes - The wake store; one over `db` and its outbox when not given.
 */
export function linkingFactsSink(
  db: Db,
  store: RunStore,
  notices?: TurnNotices,
  starts?: HandedStarts,
  usage: TurnUsageStore = createTurnUsageStore(db, store),
  wakes: WakeStore = new WakeStore(db, { effects: new EffectStore(db) })
): TurnFactsSink {
  const sink = createRunFactsSink(store, notices, starts);
  const bindings = createRunBindings(db, store);
  const work = createRunBackgroundWork(db, store);
  let opened: ReturnType<OpenLocalRecords> | undefined;
  // Opened on first use: the run record may be built before the space fills the slot.
  const records = () => (opened ??= openLocalRecords?.({ work, store }));
  return {
    report: (fact) =>
      fact.kind === 'bound'
        ? void bindings.link(fact)
        : fact.kind === 'usage'
          ? keepUsage(usage, store, fact)
          : sink.report(fact),
    // A chat's registrations follow it when it is re-keyed, carried or gone (§6.7).
    dispatcher: withWakeFacts(sink.dispatcher, wakes),
    record: (record) => {
      const writers = records();
      if (!writers) throw new Error('No record writers are wired, so a record cannot be kept.');
      writers.record(record);
    },
    takes: (kind) => records()?.takes(kind) ?? false,
  };
}
