/**
 * The facts another computer reports about runs (spec `space-computer-contract`
 * §5.2 items 6 to 8, §5.7; step W17). The wire receiver hands every run fact
 * here once it has its receipt; what this writes, it writes as that
 * computer's, under the computer the channel proved and the boot the report
 * names.
 *
 * - **Only its own runs.** A fact acts on a run only when that run's owner is
 *   exactly the channel's computer and the fact's boot.
 * - **A run the home sent** moves through `started` with its owner kept: the
 *   home's own boot never becomes the owner of a run another computer runs.
 *   A run put back in line while that boot held it may still report its start,
 *   once, and only from that boot before any other start went out
 *   (`RemoteLeases.takeHeld`); any other such start is refused, and the
 *   computer is told to stop it. One that comes before the end of that
 *   computer's turn before it waits, as below, and stays held meanwhile.
 * - **A turn its runtime opened** is inserted once, with the id the computer
 *   made, owned by that boot, in a chat bound to that computer, and only from a
 *   boot the home has heard. It takes no origin or bound from the computer: it
 *   carries the marks of the newest run the home saw start in the chat, and the
 *   outsider mark when there is none or a newer run may have reached the
 *   computer unseen (`chatMarks`). Its agent counts only when synced to that computer.
 *   One that comes before the end of that computer's turn before it is neither
 *   taken nor refused ({@link EarlierRunLiveError}): each run's reports come in
 *   order, but not two runs', so the computer sends it again, and the run's own
 *   later facts and marks wait behind it. Past {@link MAX_OPENED_PER_MINUTE} a
 *   minute from one computer, the next wait too ({@link TooManyOpenedError}).
 * - **A late fact** (for a run already ended) changes nothing but a short list
 *   in `ending_detail`: its kind and, for `ended`, its ending. Past eight they
 *   are counted, and the first ending is always kept.
 * - **Warnings** keep their code only; the words are the home's own.
 *
 * Every other fact is the run record's own sink's, written as a Mac's is.
 *
 * @module services/runs/remote-runs/remote-facts
 */
import type { RunFact } from '@dorkos/shared/turn-port';
import type { RunEnding } from '@dorkos/shared/run-schemas';
import { LAUNCH_WARNING_WORDS } from '@dorkos/shared/schemas';
import { backgroundDeadlinePassed } from '../../../config/background-deadline.js';
import { logger } from '../../../lib/logger.js';
import type { RunBackgroundWork } from '../run-background-work.js';
import type { RunStore, TurnRun } from '../run-store.js';
import { isOwnedBy, isOwnedByHost, remoteRunOwner } from '../wire-receipts/remote-owner.js';
import type { UnreadMarkPorts } from '../wire-receipts/unread-marks.js';
import type { RemoteLeases } from './remote-lease.js';
import { storedMarks, unionMarks, type StoredMarks } from './run-bounds.js';

/** Most late facts one run keeps, beside its first late ending, which is always kept. */
const MAX_LATE_FACTS = 8;

/** Most waiting turns remembered as written down; past it the oldest is forgotten. */
const MAX_WAITING_TOLD = 1_000;

/** Most turns one computer's runtime may open in a minute; the next are taken later, never lost. */
const MAX_OPENED_PER_MINUTE = 30;

/** One fact that came after its run had ended: what kind, and for `ended`, how. */
export interface LateFact {
  readonly kind: 'started' | 'delivered' | 'ended';
  readonly ending?: RunEnding;
}

/** The computer and boot a fact came from: the channel's record, the report's boot. */
export interface RemoteFactCaller {
  readonly hostId: string;
  readonly bootId: string;
}

/** What the home writes down when a computer opens a run, or tries to. */
export type RemoteRunOpened =
  | {
      readonly kind: 'opened';
      readonly hostId: string;
      readonly bootId: string;
      readonly sessionId: string;
      readonly runId: string;
      /** The agent kept, or `null` when the one named is not synced to that computer. */
      readonly agentId: string | null;
      /** The agent the computer named, kept or not, so the row can always say. */
      readonly namedAgentId: string | null;
    }
  | {
      readonly kind: 'refused';
      readonly hostId: string;
      readonly bootId: string;
      readonly sessionId: string;
      readonly runId: string;
      readonly why: string;
      readonly namedAgentId: string | null;
    }
  | {
      readonly kind: 'waiting';
      readonly hostId: string;
      readonly bootId: string;
      readonly sessionId: string;
      readonly runId: string;
      /** The earlier turn of the chat it waits for. */
      readonly behind: string;
    };

/** What the remote facts read and call. */
export interface RemoteFactPorts {
  /** The home's leases of remote runs, and the runs a boot held when they went back in line. */
  readonly leases: Pick<RemoteLeases, 'lease' | 'keepHeld' | 'takeHeld'>;
  /** The computer record a chat is bound to, by the home's own binding, or `null`. */
  hostOfChat(sessionId: string): string | null;
  /** Whether a boot is one the home has heard from that computer. */
  knownBoot(hostId: string, bootId: string): boolean;
  /** The agents of a claim the home keeps: each only when synced to that computer. */
  keepAgents(
    hostId: string,
    claim: { agentId?: string; folderAgentId?: string }
  ): { agentId: string | null; folderAgentId: string | null };
  /** Tell a computer to stop one run it started that the home will not take. */
  stopOn(hostId: string, runId: string): void;
  /** The marks a chat's row keeps from its turns before, on any computer (W17). */
  marksKept?(sessionId: string): StoredMarks;
  /** The computers' chats, for an outside mark the home did not write (W20). */
  readonly unreadMarks?: UnreadMarkPorts;
  /** Told of each run a computer opened, or tried to. */
  opened?(event: RemoteRunOpened): void;
  /** Told when a turn the home sent started, before any call of it is answered (W17). */
  turnStarted?(run: TurnRun): void;
  /** Told when a remote turn ended from its own boot (W17, G13). */
  turnEnded?(run: TurnRun, caller: RemoteFactCaller): void;
  /** Told each fact the home wrote, once, after its write is committed (S4a). */
  saved?: (fact: RunFact) => void;
}

/**
 * A fact the home cannot take yet: not refused, so the receiver leaves no
 * receipt and never answers it as taken, and the computer sends it again.
 */
export class SendAgainLaterError extends Error {}

/** One computer's runtime opened more turns than a minute takes: this one is taken later. */
class TooManyOpenedError extends SendAgainLaterError {
  /** Refuse nothing: the turn only waits. */
  constructor() {
    super('That computer started too many turns on its own. Send it again later.');
    this.name = 'TooManyOpenedError';
  }
}

/** A computer's turn started before the end of that computer's turn before it was heard. */
export class EarlierRunLiveError extends SendAgainLaterError {
  /**
   * Refuse nothing: the turn only waits.
   *
   * @param behind - The earlier turn it waits for.
   */
  constructor(readonly behind: string) {
    super('The turn before that one has not ended yet. Send it again later.');
    this.name = 'EarlierRunLiveError';
  }
}

/** Applies one remote fact. */
export interface RemoteFacts {
  /**
   * Apply one fact, inside the receiver's transaction.
   *
   * @param fact - The parsed fact; never `bound` or `usage`.
   * @param caller - The channel's computer and the report's boot.
   * @returns `true` when applied, else why it was refused.
   * @throws {SendAgainLaterError} When it came too early; the computer sends it again.
   */
  apply(fact: RunFact, caller: RemoteFactCaller): true | string;
  /**
   * Told of one fact that was refused, once whatever it began is undone: a
   * refused turn its runtime opened is written down here, so the row stays.
   *
   * @param fact - The parsed fact.
   * @param caller - The channel's computer and the report's boot.
   * @param why - Why it was refused.
   */
  refused(fact: RunFact, caller: RemoteFactCaller, why: string): void;
  /**
   * Told each time a turn its runtime opened came too early, once whatever it
   * began is undone. Only its first time is written down, not each time the
   * computer sends it again, so a wait that never ends still leaves a row.
   *
   * @param fact - The parsed fact.
   * @param caller - The channel's computer and the report's boot.
   * @param behind - The earlier turn it waits for.
   */
  waiting(fact: RunFact, caller: RemoteFactCaller, behind: string): void;
}

const LIVE: ReadonlySet<TurnRun['status']> = new Set(['starting', 'started', 'running']);
const OVER: ReadonlySet<TurnRun['status']> = new Set(['ended', 'settled']);

/**
 * Open the remote facts over the run record.
 *
 * @param store - The run record.
 * @param local - The run record's own sink, for facts written as a Mac's are.
 * @param ports - What the home knows of its computers.
 * @param work - The background work each run registered.
 */
export function createRemoteFacts(
  store: RunStore,
  local: (fact: RunFact) => void,
  ports: RemoteFactPorts,
  work: Pick<RunBackgroundWork, 'itemsOf'>
): RemoteFacts {
  /** The waiting turns written down already, by computer and run, oldest first. */
  const waitingTold = new Set<string>();
  /** Each computer's minute, on the record's clock, and the turns its runtime opened in it. */
  const openedIn = new Map<string, { start: number; count: number }>();

  /** Count one turn a computer's runtime opens, or throw when its minute is full. */
  function countOpened(hostId: string): void {
    const at = Date.parse(store.stamp());
    const minute = openedIn.get(hostId);
    if (!minute || at < minute.start || at - minute.start >= 60_000) {
      openedIn.set(hostId, { start: at, count: 1 });
      return;
    }
    if (minute.count >= MAX_OPENED_PER_MINUTE) throw new TooManyOpenedError();
    minute.count += 1;
    if (minute.count === MAX_OPENED_PER_MINUTE) {
      logger.warn('[Runs] a computer opened as many turns as a minute takes', { hostId });
    }
  }

  function started(
    run: TurnRun,
    fact: Extract<RunFact, { kind: 'started' }>,
    caller: RemoteFactCaller
  ) {
    if (fact.sessionId !== run.sessionId) return 'a start for another chat';
    if (run.status !== 'starting') return true;
    const agents = ports.keepAgents(caller.hostId, fact);
    const moved = store.move(run, 'started', {
      runtime: fact.runtime,
      runtimeTurnRef: fact.runtimeTurnRef,
      startedAt: store.stamp(),
      ...warningsOf(fact),
      ...(agents.agentId !== null && run.agentId === null ? { agentId: agents.agentId } : {}),
      ...(agents.folderAgentId !== null && run.folderAgentId === null
        ? { folderAgentId: agents.folderAgentId }
        : {}),
    });
    ports.turnStarted?.(moved);
    return true;
  }

  /** A run back in line that a boot held reported its start: taken only from that boot. */
  function heldStart(
    run: TurnRun,
    fact: Extract<RunFact, { kind: 'started' }>,
    caller: RemoteFactCaller
  ): true | string {
    const owner = remoteRunOwner(caller.hostId, caller.bootId);
    const live = store.liveRunOf(run.sessionId);
    const elsewhere = live !== undefined && !isOwnedByHost(live.ownerEpoch, caller.hostId);
    if (fact.sessionId !== run.sessionId || elsewhere || !ports.leases.takeHeld(run.id, owner)) {
      ports.stopOn(caller.hostId, run.id);
      return 'a start for a run that boot does not hold';
    }
    if (live) {
      // Its computer's turn before it has not been heard to end: held still, and sent again.
      ports.leases.keepHeld(run.id, owner);
      throw new EarlierRunLiveError(live.id);
    }
    const moved = store.move(run, 'starting', {
      ownerEpoch: owner,
      leaseUntil: null,
      waitReason: null,
    });
    ports.leases.lease(run.id);
    return started(moved, fact, caller);
  }

  function runtimeOpened(fact: Extract<RunFact, { kind: 'started' }>, caller: RemoteFactCaller) {
    if (!ports.knownBoot(caller.hostId, caller.bootId)) return 'a boot the home has not heard';
    if (ports.hostOfChat(fact.sessionId) !== caller.hostId) return 'a chat not bound to it';
    // Never joined, adopted or written again: a repeat across a restart is refused.
    if (store.get(fact.runId)) return 'a run id already taken';
    const live = store.liveRunOf(fact.sessionId);
    if (live && !isOwnedByHost(live.ownerEpoch, caller.hostId)) return 'a chat with a live run';
    if (live && live.status !== 'starting') throw new EarlierRunLiveError(live.id);
    countOpened(caller.hostId);
    // Read while a start on its way still has its owner: it may have reached the computer.
    const marks = unionMarks(
      chatMarks(store, work, fact.sessionId),
      ports.marksKept?.(fact.sessionId) ?? {}
    );
    if (live) {
      store.move(live, 'queued', { ownerEpoch: null, leaseUntil: null }, 'runtime_opened');
      ports.leases.keepHeld(live.id, live.ownerEpoch!);
    }
    const agents = ports.keepAgents(caller.hostId, fact);
    store.create({
      id: fact.runId,
      chatKey: fact.sessionId,
      status: 'running',
      openedBy: 'runtime',
      origin: null,
      runtime: fact.runtime,
      runtimeTurnRef: fact.runtimeTurnRef,
      ...(agents.agentId !== null ? { agentId: agents.agentId } : {}),
      ...(agents.folderAgentId !== null ? { folderAgentId: agents.folderAgentId } : {}),
    });
    store.annotate(fact.runId, {
      ownerEpoch: remoteRunOwner(caller.hostId, caller.bootId),
      leaseUntil: null,
      marks: JSON.stringify(marks),
      ...warningsOf(fact),
    });
    ports.leases.lease(fact.runId);
    ports.opened?.({
      kind: 'opened',
      ...caller,
      sessionId: fact.sessionId,
      runId: fact.runId,
      agentId: agents.agentId,
      namedAgentId: fact.agentId ?? null,
    });
    return true;
  }

  return {
    apply(fact, caller) {
      if (fact.kind === 'bound' || fact.kind === 'usage') return 'not a run fact';
      if (fact.kind === 'accepted' && fact.joinedRunId !== undefined)
        return 'a join of another run';
      if (fact.kind === 'started' && fact.openedBy === 'runtime')
        return runtimeOpened(fact, caller);
      const run = store.get(fact.runId);
      if (!run) return 'no such run';
      if (fact.kind === 'started' && run.status === 'queued' && run.ownerEpoch === null) {
        return heldStart(run, fact, caller);
      }
      if (fact.kind === 'started' && run.status === 'cancelled') {
        // Cancelled on the home while back in line, yet that boot held it and began it: it stops.
        const owner = remoteRunOwner(caller.hostId, caller.bootId);
        if (ports.leases.takeHeld(run.id, owner)) ports.stopOn(caller.hostId, run.id);
      }
      if (!isOwnedBy(run.ownerEpoch, caller.hostId, caller.bootId))
        return 'a run that boot does not own';
      if (OVER.has(run.status)) return late(store, run, fact);
      if (fact.kind === 'started') return started(run, fact, caller);
      if (!LIVE.has(run.status)) return true;
      local(fact);
      if (fact.kind === 'ended') {
        const now = store.get(run.id);
        if (now && now.status === 'ended') ports.turnEnded?.(now, caller);
      }
      return true;
    },

    refused(fact, caller, why) {
      if (fact.kind !== 'started' || fact.openedBy !== 'runtime') return;
      const { sessionId, runId } = fact;
      const namedAgentId = fact.agentId ?? null;
      ports.opened?.({ kind: 'refused', ...caller, sessionId, runId, why, namedAgentId });
    },

    waiting(fact, caller, behind) {
      // A turn the home sent that waits is the home's own, not one the computer opened.
      if (fact.kind !== 'started' || fact.openedBy !== 'runtime') return;
      const { sessionId, runId } = fact;
      const key = `${caller.hostId} ${runId}`;
      if (waitingTold.has(key)) return;
      waitingTold.add(key);
      if (waitingTold.size > MAX_WAITING_TOLD) waitingTold.delete([...waitingTold][0]!);
      ports.opened?.({ kind: 'waiting', ...caller, sessionId, runId, behind });
    },
  };
}

/**
 * A fact for a run already over: only its kind, and an ending, kept in a short
 * list. Its first ending is kept even when the list is full; the rest are counted.
 */
function late(store: RunStore, run: TurnRun, fact: RunFact): true | string {
  if (fact.kind !== 'started' && fact.kind !== 'delivered' && fact.kind !== 'ended') return true;
  const kept = run.endingDetail.late ?? [];
  const firstEnding = fact.kind === 'ended' && !kept.some((one) => one.kind === 'ended');
  if (kept.length >= MAX_LATE_FACTS && !firstEnding) {
    const lateDropped = (run.endingDetail.lateDropped ?? 0) + 1;
    store.annotate(run.id, { endingDetail: { ...run.endingDetail, lateDropped } });
    logger.warn('[Runs] late facts of an ended run were not kept', { runId: run.id, lateDropped });
    return true;
  }
  const entry: LateFact =
    fact.kind === 'ended' ? { kind: 'ended', ending: fact.ending } : { kind: fact.kind };
  store.annotate(run.id, { endingDetail: { ...run.endingDetail, late: [...kept, entry] } });
  return true;
}

/** A remote start's warnings, by code only, in DorkOS's own words. */
function warningsOf(fact: Extract<RunFact, { kind: 'started' }>): { warningsJson?: string } {
  if (!fact.warnings?.length) return {};
  const warnings = [...new Set(fact.warnings.map((warning) => warning.code))].map((code) => ({
    code,
    message: LAUNCH_WARNING_WORDS[code],
  }));
  return { warningsJson: JSON.stringify(warnings) };
}

/**
 * The marks a turn a computer opened by itself carries: those of the turn it
 * follows, the newest run of its chat the home saw start, as it ended and as
 * it started, with every mark raised since. A message that only waits in line
 * lends none. When a newer run may have reached the computer with its start
 * unseen, the home cannot tell which turn this one follows, so it carries the
 * outsider mark and that run's marks too. So it does when the run it follows
 * ended for lost contact, or was ended while its computer still owed facts
 * about it, and in a chat with no run the home saw start. An earlier run whose
 * background work may still report into the chat lends its marks too, until
 * that work's deadline. Until the same deadline, any run that ended before the
 * home had heard all of it counts as one the home cannot be sure of, whatever
 * started since: its work, or what that work read, may never have been told.
 */
function chatMarks(
  store: RunStore,
  work: Pick<RunBackgroundWork, 'itemsOf'>,
  sessionId: string
): StoredMarks {
  const runs = store.listForChat(sessionId);
  // By start, not by place in line: a message that waited behind a turn starts after it.
  const seen = runs
    .filter(startSeen)
    .reduce<TurnRun | null>(
      (newest, run) => (newest !== null && newest.startedAt! > run.startedAt! ? newest : run),
      null
    );
  const unseen = runs.filter(
    (run) =>
      !startSeen(run) &&
      (seen === null || run.endedAt === null || run.endedAt >= seen.startedAt!) &&
      maybeSent(store, run)
  );
  const now = Date.parse(store.stamp());
  const recent = runs.filter(
    (run) => run.endedAt !== null && !backgroundDeadlinePassed(Date.parse(run.endedAt), now)
  );
  // After either end a mark may still be on its way, or come from a later boot, which is refused.
  const unsure =
    seen === null || endedUnheard(seen) || unseen.length > 0 || recent.some(endedUnheard);
  const base: StoredMarks = unsure ? { outsider: true } : {};
  const working = recent.filter((run) => work.itemsOf(run.id).length > 0);
  return [...(seen ? [seen] : []), ...unseen, ...working].reduce(
    (marks, run) => unionMarks(marks, marksOfRun(store, run)),
    base
  );
}

/** Whether a run ended before the home had heard all its computer had to say of it. */
function endedUnheard(run: TurnRun): boolean {
  return run.ending === 'lost_contact' || run.endingDetail.factsOwed === true;
}

/** Whether the home saw a run start: its start time is a fact's, not one written for lost contact. */
function startSeen(run: TurnRun): boolean {
  return run.startedAt !== null && run.endingDetail.assumedHandedOver !== true;
}

/**
 * Whether a run may have been sent: it has an owner, or kept what a send
 * writes (its bounds, a signed rules copy) after it went back in line.
 */
function maybeSent(store: RunStore, run: TurnRun): boolean {
  if (run.ownerEpoch !== null) return true;
  const columns = store.frozen.remoteOf(run.id);
  return columns === undefined || columns.bounds !== null || columns.rulesVersion > 0;
}

/** A run's own marks, as it started and as it ended. */
function marksOfRun(store: RunStore, run: TurnRun): StoredMarks {
  const columns = store.frozen.of(run.id);
  return unionMarks(
    storedMarks(columns?.frozenMarks ?? null),
    storedMarks(columns?.startMarks ?? null)
  );
}
