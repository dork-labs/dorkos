/** Own the chatless birth, private plan and original attempt for a prepared start. */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  and,
  eq,
  gt,
  inArray,
  lte,
  or,
  preparedChatStarts as table,
  sessionBirthAllocations,
  sessionMetadata,
  sessionNativeBindings,
  type Db,
  type PreparedChatStart,
} from '@dorkos/db';
import type { SessionSettings } from '@dorkos/shared/types';
import { ulid } from 'ulidx';
import type { PreparedHandoverPort, PreparedHandover } from '../../../runs/prepared/hand-over.js';
import type { LaunchReservation } from '../../../session/launch/launch-cap.js';
import type { ChatStartBirth } from '../../../session/origin/chat-start-birth.js';
import type { TurnRun } from '../../../runs/index.js';
import {
  digest,
  leaseDigest,
  match,
  view,
  deliveredAttempt,
  untouched,
  type PreparedChatChecks,
  type PreparedStartReceipt,
} from './prepared-start-storage.js';
import { logger } from '../../../../lib/logger.js';
import type { StartRecheck, StartReview } from './prepared-start-review.js';

export type { PreparedStartReceipt };

type PendingPlan = { start: PreparedHandover['start']; review: StartReview };

const ADMISSION_MS = 120_000;
const RETENTION_MS = 24 * 60 * 60_000;
const MINT_ATTEMPTS = 8;
const ERASED_PLAN = { plan: null, planHash: null, settingsHash: null };

/** The registered identity that the ordinary start checked. */
export interface PreparedStartAgent {
  id: string;
  path: string;
  /** Opaque REST caller equality only, never launch authority. */
  binding?: string;
}

/** The authorized start and its first settings, from the neutral owner's decision. */
export interface ApprovedPreparedStart {
  start: Omit<PreparedHandover['start'], 'sessionId' | 'agentId' | 'launcher'>;
  settings: SessionSettings;
  review: StartReview;
}

/** The sole transient reference returned by prepare. */
export interface PreparedStartKey {
  sessionId: string;
  leaseId: string;
  leaseSecret: string;
}

/** The existing checked-owner, synchronous settings and local handover boundaries. */
export interface PreparedStartOwnerOptions extends PreparedChatChecks {
  boot: string;
  ownerIsCurrent(owner: PreparedStartAgent): boolean;
  revalidate(
    owner: PreparedStartAgent,
    start: PreparedHandover['start'],
    review: StartReview
  ): Promise<StartRecheck | null>;
  writeSettings(db: Db, sessionId: string, settings: SessionSettings, birth: ChatStartBirth): void;
  handOver: PreparedHandoverPort;
  /** Note a launch whose start only its launcher's mark marks, by its run id (its `start` row). */
  noteSpinOffLaunch?: (runId: string) => void;
  /** Exact original delivery, when this computer can read the run owner. */
  readRun?: (id: string) => TurnRun | undefined;
  now?: () => number;
  mintSessionId?: () => string;
}

/** A private lease cannot be redeemed without its registered owner and original secret. */
export class PreparedStartOwner {
  /** The admission lifetime advertised to a managed caller. */
  readonly admissionSeconds = ADMISSION_MS / 1000;
  private readonly holds = new Map<string, LaunchReservation>();
  private readonly releases = new Set<Promise<PreparedStartReceipt>>();
  private readonly now: () => number;
  private maintenance?: ReturnType<typeof setInterval> | null;

  /** Supply the existing settings and handover ports; no routes are mounted here. */
  constructor(
    private readonly db: Db,
    private readonly options: PreparedStartOwnerOptions
  ) {
    this.now = options.now ?? Date.now;
  }

  /** Check the same registered owner before seeking approval and again at birth. */
  canPrepare(owner: PreparedStartAgent): boolean {
    return this.maintenance != null && this.options.ownerIsCurrent(owner);
  }

  /** Claim a fresh chat's metadata and store the checked plan in the same transaction. */
  prepare(owner: PreparedStartAgent, approved: ApprovedPreparedStart): PreparedStartKey | null {
    if (!this.canPrepare(owner) || approved.settings.permissionMode !== approved.review.mode)
      return null;
    if (this.db.$client.inTransaction)
      throw new Error('Prepared chat must own its birth transaction');
    for (let i = 0; i < MINT_ATTEMPTS; i++) {
      const sessionId = (this.options.mintSessionId ?? randomUUID)();
      if (!this.options.computer.original(sessionId) || this.options.hasLiveSession(sessionId))
        continue;
      const leaseId = randomUUID();
      const leaseSecret = randomBytes(32).toString('base64url');
      const plan = JSON.stringify({
        review: approved.review,
        start: {
          ...approved.start,
          sessionId,
          agentId: owner.id,
          launcher: { kind: 'agent', agentPath: owner.path },
        },
      } satisfies PendingPlan);
      let hold: LaunchReservation | undefined;
      try {
        const result = this.db.transaction(
          (tx) => {
            if (
              tx.select().from(table).where(eq(table.sessionId, sessionId)).get() ||
              tx
                .select()
                .from(sessionMetadata)
                .where(eq(sessionMetadata.sessionId, sessionId))
                .get() ||
              tx
                .select()
                .from(sessionBirthAllocations)
                .where(eq(sessionBirthAllocations.sessionId, sessionId))
                .get() ||
              tx
                .select()
                .from(sessionNativeBindings)
                .where(eq(sessionNativeBindings.sessionId, sessionId))
                .get() ||
              this.options.hasRunForKey(tx, sessionId)
            )
              return 'occupied';
            hold = this.options.computer.reserve({ sessionId });
            if (!hold) return 'full';
            this.options.writeSettings(
              this.db,
              sessionId,
              approved.settings,
              this.options.computer.birth(sessionId)
            );
            const settings = tx
              .select()
              .from(sessionMetadata)
              .where(eq(sessionMetadata.sessionId, sessionId))
              .get();
            if (settings?.runtime !== null || settings.modelLaunchState !== 'pending-v1')
              throw new Error('Prepared chat settings did not claim the fresh chat');
            const issuedAt = this.now();
            tx.insert(table)
              .values({
                sessionId,
                leaseId,
                ownerAgentId: owner.id,
                ownerAgentPath: owner.path,
                boot: this.options.boot,
                secretHash: leaseDigest(leaseSecret, owner.binding),
                plan,
                planHash: digest(plan),
                settingsHash: digest(JSON.stringify(settings)),
                state: 'prepared',
                issuedAt,
                admissionExpiresAt: issuedAt + ADMISSION_MS,
              })
              .run();
            return 'prepared';
          },
          { behavior: 'immediate' }
        );
        if (result === 'occupied') continue;
        if (result === 'full' || !hold) return null;
        this.holds.set(leaseId, hold);
        return { sessionId, leaseId, leaseSecret };
      } catch (error) {
        hold?.cancel();
        throw error;
      }
    }
    return null;
  }

  /** Read an exact receipt, including an expiry or boot transition, without opening its plan. */
  status(owner: PreparedStartAgent, key: PreparedStartKey): PreparedStartReceipt {
    return view(this.current(owner, key));
  }

  /** Take back an unattempted preparation; after release, return its status. */
  cancel(owner: PreparedStartAgent, key: PreparedStartKey): PreparedStartReceipt {
    const row = this.current(owner, key);
    return view(row?.state === 'prepared' ? this.closeUnattempted(row, 'canceled') : row);
  }

  /** Revalidate, erase the private plan at the exact claim, and hand over once. */
  async release(
    owner: PreparedStartAgent,
    key: PreparedStartKey,
    signal?: AbortSignal
  ): Promise<PreparedStartReceipt> {
    const release = this.releaseOnce({ ...owner }, { ...key }, signal);
    this.releases.add(release);
    try {
      return await release;
    } finally {
      this.releases.delete(release);
    }
  }

  private async releaseOnce(
    owner: PreparedStartAgent,
    key: PreparedStartKey,
    signal?: AbortSignal
  ): Promise<PreparedStartReceipt> {
    const row = this.current(owner, key);
    if (row?.state !== 'prepared') return view(row);
    const hold = this.holds.get(row.leaseId);
    if (!hold || !this.options.computer.holds(hold, { sessionId: row.sessionId }))
      return view(this.closeUnattempted(row, 'refused'));
    const plan = this.readPlan(row);
    const allowed = plan && (await this.allowed(owner, structuredClone(plan)));
    const live = this.current(owner, key);
    if (live?.state !== 'prepared') return view(live);
    // Once claimed, a disconnect cannot recall or repeat the handover.
    if (signal?.aborted) return view(this.closeUnattempted(live, 'canceled'));
    if (!plan || !allowed?.mode || !row.planHash || allowed.stillCurrent?.() === false)
      return view(this.closeUnattempted(live, 'refused'));
    const start = {
      ...plan.start,
      ...(allowed.permissionCeiling ? { permissionCeiling: allowed.permissionCeiling } : {}),
      ...(allowed.carriedMarks ? { carriedMarks: allowed.carriedMarks } : {}),
    };
    const mode = allowed.mode !== plan.review.mode ? allowed.mode : undefined;
    const claimed = this.claim(live, row.planHash, mode);
    if (!claimed?.attemptId) {
      const latest = this.current(owner, key);
      return view(latest?.state === 'prepared' ? this.closeUnattempted(latest, 'refused') : latest);
    }
    const attemptId = claimed.attemptId;
    if (start.carriedMarks) this.options.noteSpinOffLaunch?.(attemptId);

    if (!hold.bindFirstRun({ sessionId: row.sessionId, runId: attemptId })) {
      this.dropHold(row.leaseId);
      this.settle(claimed, attemptId, 'refused');
      return this.status(owner, key);
    }
    let attemptedState: 'released' | 'refused' | 'uncertain';
    try {
      const answer = await this.options.handOver({
        start,
        runId: attemptId,
        boot: claimed.boot,
        reservation: hold,
        ownerIsCurrent: () =>
          this.current(owner, key)?.state === 'releasing' && allowed.stillCurrent?.() !== false,
      });
      // An earlier execution of this run owns its slot and may still be live.
      if (answer.kind === 'already-recorded') return this.status(owner, key);
      const accepted =
        answer.kind === 'accepted' &&
        answer.sessionId === row.sessionId &&
        answer.messageId === attemptId;
      attemptedState = accepted ? 'released' : answer.kind === 'refused' ? 'refused' : 'uncertain';
    } catch {
      attemptedState = 'uncertain';
    }
    this.dropHold(row.leaseId);
    this.settle(claimed, attemptId, attemptedState);
    return this.status(owner, key);
  }

  private claim(
    row: PreparedChatStart,
    planHash: string,
    mode?: string
  ): PreparedChatStart | undefined {
    const attemptedAt = this.now();
    const attemptId = ulid();
    return this.db.transaction(
      (tx) => {
        if (!untouched(tx, row, this.options)) return;
        const claim = tx
          .update(table)
          .set({
            state: 'releasing',
            ...ERASED_PLAN,
            attemptId,
            attemptedAt,
            retireAt: attemptedAt + RETENTION_MS,
          })
          .where(
            and(
              match(row),
              eq(table.state, 'prepared'),
              eq(table.boot, this.options.boot),
              eq(table.planHash, planHash),
              gt(table.admissionExpiresAt, attemptedAt)
            )
          )
          .returning()
          .get();
        if (claim && mode !== undefined) {
          tx.update(sessionMetadata)
            .set({ permissionMode: mode })
            .where(eq(sessionMetadata.sessionId, row.sessionId))
            .run();
        }
        return claim;
      },
      { behavior: 'immediate' }
    );
  }

  /** Sweep before admitting work, then every minute. Closing this boot is final. */
  startMaintenance(): void {
    if (this.maintenance !== undefined) return;
    this.sweep();
    this.maintenance = setInterval(() => {
      try {
        this.sweep();
      } catch {
        logger.warn('[prepared-start] Receipt sweep failed.');
      }
    }, 60_000).unref();
  }

  private sweep(): void {
    const now = this.now();
    const rows = this.db
      .select()
      .from(table)
      .where(or(inArray(table.state, ['prepared', 'releasing']), lte(table.retireAt, now)))
      .all();
    for (const row of rows) this.refresh(row, now);
  }

  /** Revoke waiting plans now. Await this before disposing launch and storage dependencies. */
  async close(): Promise<void> {
    if (this.maintenance) clearInterval(this.maintenance);
    this.maintenance = null;
    const now = this.now();
    for (const leaseId of this.holds.keys()) {
      const row = this.db.select().from(table).where(eq(table.leaseId, leaseId)).get();
      if (row?.state === 'prepared' && row.boot === this.options.boot) {
        if (row.admissionExpiresAt <= now) this.refresh(row, now);
        else this.closeUnattempted(row, 'canceled', now);
      } else if (row?.state !== 'releasing') {
        this.dropHold(leaseId);
      }
    }
    await Promise.allSettled(this.releases);
  }

  private async allowed(
    owner: PreparedStartAgent,
    { start, review }: PendingPlan
  ): Promise<StartRecheck | null> {
    try {
      return await this.options.revalidate(owner, start, review);
    } catch {
      return null;
    }
  }

  private readPlan(row: PreparedChatStart): PendingPlan | undefined {
    if (row.plan === null || row.planHash === null || digest(row.plan) !== row.planHash) return;
    try {
      const plan = JSON.parse(row.plan) as PendingPlan;
      const input = plan.start;
      if (
        input.sessionId !== row.sessionId ||
        input.agentId !== row.ownerAgentId ||
        input.launcher?.kind !== 'agent' ||
        input.launcher.agentPath !== row.ownerAgentPath
      )
        return;
      return plan;
    } catch {
      return undefined;
    }
  }

  private find(id: string): PreparedChatStart | undefined {
    return this.db.select().from(table).where(eq(table.sessionId, id)).get();
  }

  private current(owner: PreparedStartAgent, key: PreparedStartKey): PreparedChatStart | undefined {
    if (!this.options.ownerIsCurrent(owner) || !/^[A-Za-z0-9_-]{43}$/.test(key.leaseSecret)) return;
    const row = this.find(key.sessionId);
    if (
      !row ||
      row.leaseId !== key.leaseId ||
      row.ownerAgentId !== owner.id ||
      row.ownerAgentPath !== owner.path ||
      !/^[0-9a-f]{64}$/.test(row.secretHash)
    )
      return;
    if (
      !timingSafeEqual(
        Buffer.from(row.secretHash, 'hex'),
        Buffer.from(leaseDigest(key.leaseSecret, owner.binding), 'hex')
      )
    )
      return;
    const live = this.refresh(row, this.now());
    if (!live) return;
    const accepted = deliveredAttempt(live, this.options);
    return accepted ? this.settle(live, accepted, 'released') : live;
  }

  private refresh(row: PreparedChatStart, now: number): PreparedChatStart | undefined {
    if (
      row.state === 'prepared' &&
      (row.boot !== this.options.boot || row.admissionExpiresAt <= now)
    ) {
      row = this.closeUnattempted(row, 'expired', row.admissionExpiresAt) ?? row;
    } else if (row.state === 'releasing' && row.boot !== this.options.boot && row.attemptId) {
      row = this.settle(row, row.attemptId, 'uncertain') ?? row;
    }
    if (row.retireAt !== null && row.retireAt <= now) {
      this.db
        .delete(table)
        .where(and(match(row), lte(table.retireAt, now)))
        .run();
      this.dropHold(row.leaseId);
      return undefined;
    }
    return row;
  }

  private settle(
    row: PreparedChatStart,
    attemptId: string,
    state: 'released' | 'refused' | 'uncertain'
  ): PreparedChatStart | undefined {
    return (
      this.db
        .update(table)
        .set({ state, terminalAt: this.now() })
        .where(and(match(row), eq(table.state, row.state), eq(table.attemptId, attemptId)))
        .returning()
        .get() ?? this.db.select().from(table).where(match(row)).get()
    );
  }

  private closeUnattempted(
    row: PreparedChatStart,
    state: 'canceled' | 'expired' | 'refused',
    at = this.now()
  ): PreparedChatStart | undefined {
    const closed = this.db.transaction(
      (tx) => {
        const result = tx
          .update(table)
          .set({
            state,
            ...ERASED_PLAN,
            terminalAt: at,
            retireAt: at + RETENTION_MS,
          })
          .where(and(match(row), eq(table.state, 'prepared')))
          .returning()
          .get();
        if (result && untouched(tx, row, this.options)) {
          tx.delete(sessionMetadata).where(eq(sessionMetadata.sessionId, row.sessionId)).run();
        }
        return result;
      },
      { behavior: 'immediate' }
    );
    if (closed) this.dropHold(row.leaseId);
    return closed ?? this.db.select().from(table).where(match(row)).get();
  }

  private dropHold(leaseId: string): void {
    this.holds.get(leaseId)?.cancel();
    this.holds.delete(leaseId);
  }
}
