/**
 * The approval lifecycle of a scheduled task: recording a person's approval,
 * withdrawing it, settling it when the approved work changes, carrying it across
 * a file move, and upgrading grants written in an older key format.
 *
 * The grant is `pulse_schedules.approved_content_key`: the content key of the
 * work a person approved (`scheduleContentKey`), and `previous_approval_key`
 * keeps the one a park withdrew so the card can say what changed (DOR-2323).
 * Moved out of `task-store.ts` (DOR-2329) so the store keeps persistence and
 * this module keeps the rules about who approved what. The store owns one
 * instance, `TaskStore.approvals`, on the same database handle, and calls it
 * when a status write is itself the approval.
 *
 * Its own directory because `services/tasks` is past the file-count ceiling;
 * `timing/` and `execution/` set the precedent.
 *
 * @module services/tasks/approvals/task-approvals
 */
import {
  crossAgentWriterOf,
  recordCrossAgentWriter,
  type CrossAgentWriter,
} from './cross-agent.js';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { pulseSchedules, type Db } from '@dorkos/db';
import { fileProvenance } from '../file-sync-gates.js';
import {
  AGENT_DEFAULTS_CHANGED_OUTSIDE_REASON,
  mergeFollowedAgentChanges,
  parseFollowedAgentChanges,
  type FollowedAgentChange,
  scheduleContentKey,
  scheduleSettingsOf,
  upgradeLegacyContentKey,
  type IncomingTaskContent,
} from '../schedule-permission-clamp.js';
import {
  agentChangeReason,
  effectiveContentKey,
  effectiveTiming,
  effectiveWork,
} from '../timing/effective-timing.js';
import type { TurnMarks } from '../../core/turn-power/turn-marks.js';
import { clearOutsiderParks, markScheduleOrigin } from './marked-schedules.js';
import { noteScheduleWriter } from './run-marks.js';
import { movesOnlyAccount } from './account-move-rule.js';
import { patchAgentModeColumnOf, readAgentModeColumnOf } from './agent-mode-column.js';
import {
  CLEARED_APPROVAL_RECEIPT,
  completeTaskApproval,
  reapprovalReceipt,
  taskApprovalColumns,
  taskApprovalReceiptColumns,
  trustedAgentReceiptColumns,
  type TaskApprovalInput,
} from './task-approval-receipt.js';
import {
  patchAgentModeColumn,
  type AgentAttestation,
  type AgentModeColumn,
  type AgentModeColumnPatch,
  type PromptUndo,
} from '../agent-mode/agent-mode-record-field.js';
import type { PermissionMode } from '@dorkos/shared/types';
import { CLEARED_RUN_GRANTS } from '../connector-reads/connector-read-columns.js';

/**
 * What {@link TaskApprovals.rekeyMigratedFile} did with one migrated row.
 *
 * `no-row` is not an error — a legacy file that never synced has no row, and a
 * re-run over an already-migrated file finds none at the old path either.
 */
export type RekeyOutcome = 'rekeyed' | 'reparked' | 'moved' | 'no-row';

/**
 * Why a migrated schedule is waiting for a person again: its file no longer says
 * what the row it was approved as says.
 *
 * Only reachable when the file was edited while DorkOS was not running, since
 * the migration itself never changes a schedule's prompt or cron.
 */
const DRIFTED_DURING_MIGRATION_REASON =
  'This schedule’s file changed since it was last approved, so it is waiting for you again. ' +
  'Read what it does now, then approve it or delete it.';

/** Who last changed a schedule, and what an agent approved on it (DOR-3703). */
export interface ScheduleAgentEdits {
  /** The home of the agent that last changed it, or `null` when DorkOS cannot say. */
  lastEditedByAgentPath: string | null;
  /** The chat it changed it from, or `null`. */
  lastEditedBySessionId: string | null;
  /** The hash an agent approved it as, or `null` when no agent did. */
  agentApprovalKey: string | null;
  /** The task's own agent vouching for it in place of a person (M1), or `null`. */
  attestation?: AgentAttestation | null;
  /** The mode a person last held it to (M2), or `null`. */
  personFloor?: PermissionMode | null;
}

/**
 * What {@link TaskApprovals.settleApprovedWorkChange} did about a schedule whose
 * approved work changed.
 */
export type WorkChangeSettlement = 'unchanged' | 'rekeyed' | 'account-moved' | 'parked';

/**
 * The approval rules for scheduled tasks, over the same database the store
 * writes. See the module TSDoc for what lives here and why.
 */
export class TaskApprovals {
  /** See {@link setOnApproved}. */
  private onApproved: ((agentId: string) => void) | null = null;

  constructor(private readonly db: Db) {}

  /**
   * Be told the agent of every schedule a person approves, or that is created
   * approved (DOR-2337). The observer of an agent's runtime, model and effort
   * looks at that agent then, so a schedule that starts following it has a
   * baseline to be compared with. Called after the write, and never allowed
   * to fail it.
   *
   * @param listener - Told the agent id; `null` stops telling anyone.
   */
  setOnApproved(listener: ((agentId: string) => void) | null): void {
    this.onApproved = listener;
  }

  /**
   * Tell the listener about a schedule's agent, when it has one.
   *
   * @param agentId - The schedule's agent, if any.
   */
  notifyApproved(agentId: string | null | undefined): void {
    if (!agentId || !this.onApproved) return;
    try {
      this.onApproved(agentId);
    } catch {
      // A listener's failure is its own; the approval stands.
    }
  }

  /**
   * Record that a person has approved this schedule's CURRENT content.
   *
   * The arm grant (`pulse_schedules.approved_content_key`). Stored positively so
   * that no amount of status-writing elsewhere can fabricate it — see
   * {@link resolveFileArmStatus} for the two writers that used to.
   *
   * @param id - The schedule a person just armed.
   */
  recordApproval(id: string, approval?: TaskApprovalInput): void {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    if (!row) return;
    // The content that RUNS, a person's own timing included (DOR-2302): an
    // approval recorded against the package's cron while theirs ran would be
    // an approval of work nobody looked at.
    this.db
      .update(pulseSchedules)
      .set(taskApprovalColumns(row, reapprovalReceipt(row, completeTaskApproval(approval))))
      .where(eq(pulseSchedules.id, id))
      .run();
    this.notifyApproved(row.agentId);
  }

  /**
   * Record that a person declined this schedule's CURRENT content (DOR-2097).
   *
   * Only for a schedule whose file an installed package owns. DorkOS may not
   * remove that file, and the package's next update would restore it and ask
   * again, so the decision is stored instead, keyed on the content that would
   * run. The schedule waits (an approval it held is withdrawn, kept for the card
   * like any park) and asks nobody while its content keeps that key. A changed
   * file has a new key and asks again.
   *
   * `enabled` is left as it was on purpose: it is what makes a file's schedule
   * ask at all (`needsScheduleApprovalAttention`), so clearing it would silence
   * the re-ask too.
   *
   * Writes the decision and nothing else: no file is touched here.
   *
   * @param id - The schedule a person declined.
   */
  recordDecline(id: string): void {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    if (!row) return;
    this.db
      .update(pulseSchedules)
      .set({
        status: 'pending_approval',
        approvedContentKey: null,
        ...CLEARED_APPROVAL_RECEIPT,
        ...CLEARED_RUN_GRANTS,
        previousApprovalKey: row.approvedContentKey ?? row.previousApprovalKey,
        declinedContentKey: effectiveContentKey(row),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(pulseSchedules.id, id))
      .run();
    // A person said no at this mode: an agent's raise above it asks them (M2).
    patchAgentModeColumnOf(this.db, id, { personFloor: row.permissionMode as PermissionMode });
  }

  /**
   * Keep a marked turn's marks on a schedule it wrote, and park it for a person (DOR-3036,
   * `marked-schedules.ts`). An unmarked turn changes nothing.
   *
   * @param id - The schedule.
   * @param marks - The marks of the turn that created or edited it.
   * @returns Whether it was marked, and so now waits for a person.
   */
  markOrigin(id: string, marks: TurnMarks): boolean {
    return markScheduleOrigin(this.db, id, marks);
  }

  /**
   * Keep the other agent that just made or changed this schedule, its chat and its turn's marks
   * (DOR-3938, `cross-agent.ts`); each run records them and starts with those marks.
   *
   * @param id - The schedule.
   * @param writer - Who wrote it, as the server resolved it.
   */
  recordCrossAgentWriter(id: string, writer: CrossAgentWriter): void {
    recordCrossAgentWriter(this.db, id, writer);
  }

  /**
   * The other agent that last made or changed this schedule, or `undefined` (DOR-3938).
   *
   * @param id - The schedule.
   */
  crossAgentWriterOf(id: string): CrossAgentWriter | undefined {
    return crossAgentWriterOf(this.db, id);
  }

  /**
   * Re-ask for the approved schedules that follow an agent, after its runtime,
   * model or effort changed outside DorkOS (DOR-2337).
   *
   * A schedule follows its agent for each of those it leaves unset, and its
   * approval records "follow the agent" rather than the agent's value, so this
   * is the only place the change can meet the approval.
   *
   * - An `active` schedule that follows a changed field is parked, whatever
   *   `enabled` says: a switched-off schedule that kept its approval would run
   *   the changed agent the moment somebody switched it on. Its approval is kept
   *   for the card (`previous_approval_key`), and the change is recorded
   *   (`followed_agent_changes`) so the card can say old → new.
   * - Any other schedule that still holds an approval (a schedule paused
   *   because its file went away keeps one, and would arm on it when the file
   *   came back) loses it the same way, with the change recorded, and keeps
   *   its status.
   * - A schedule already waiting since an approval (or since an earlier change
   *   like this) has the change folded into what it records, with no status
   *   change: the first value is kept and the latest wins, and a field changed
   *   back stays listed, so the card can say it was changed and changed back.
   *   It stays waiting; only a person switches anything on.
   * - A proposal nobody approved is left alone: there is no approved value to
   *   measure from.
   *
   * One transaction, so a read never sees half of an agent's schedules parked.
   * Never touches `enabled`.
   *
   * On a Trusted install (`options.fileRowsOnly`, ADR 261006-225605) only the
   * schedules discovery made from a file, a Shape or a package are re-asked:
   * the edit may be one of our agents' own, and our agents' changes no longer
   * wait for a person. Everything else just follows its agent.
   *
   * @param agentId - The agent whose defaults changed.
   * @param changes - What changed, old → new, as seen.
   * @param options - `fileRowsOnly` to leave every row not made from a file alone.
   * @returns The ids it parked, the ids it only took an approval from, and the
   *   ids whose record it only updated.
   */
  parkAgentFollowers(
    agentId: string,
    changes: readonly FollowedAgentChange[],
    options: { fileRowsOnly?: boolean } = {}
  ): { parked: string[]; withdrawn: string[]; updated: string[] } {
    return this.db.transaction((tx) => {
      const parked: string[] = [];
      const withdrawn: string[] = [];
      const updated: string[] = [];
      const rows = tx
        .select()
        .from(pulseSchedules)
        .where(eq(pulseSchedules.agentId, agentId))
        .all();
      for (const row of rows) {
        if (options.fileRowsOnly === true && row.origin !== 'file') continue;
        // The fields this schedule takes from its agent.
        const followed = changes.filter((change) => row[change.field] === null);
        if (followed.length === 0) continue;
        const recorded = parseFollowedAgentChanges(row.followedAgentChanges);
        const merged = JSON.stringify(mergeFollowedAgentChanges(recorded, followed));
        const now = new Date().toISOString();
        if (row.status === 'active') {
          tx.update(pulseSchedules)
            .set({
              status: 'pending_approval',
              approvedContentKey: null,
              ...CLEARED_APPROVAL_RECEIPT,
              ...CLEARED_RUN_GRANTS,
              previousApprovalKey: row.approvedContentKey ?? row.previousApprovalKey,
              followedAgentChanges: merged,
              reason: AGENT_DEFAULTS_CHANGED_OUTSIDE_REASON,
              reasonSource: 'dorkos',
              updatedAt: now,
            })
            .where(eq(pulseSchedules.id, row.id))
            .run();
          parked.push(row.id);
        } else if (row.approvedContentKey !== null) {
          tx.update(pulseSchedules)
            .set({
              approvedContentKey: null,
              ...CLEARED_APPROVAL_RECEIPT,
              ...CLEARED_RUN_GRANTS,
              previousApprovalKey: row.approvedContentKey,
              followedAgentChanges: merged,
              updatedAt: now,
            })
            .where(eq(pulseSchedules.id, row.id))
            .run();
          withdrawn.push(row.id);
        } else if (row.previousApprovalKey !== null || row.followedAgentChanges !== null) {
          tx.update(pulseSchedules)
            .set({ followedAgentChanges: merged, updatedAt: now })
            .where(eq(pulseSchedules.id, row.id))
            .run();
          updated.push(row.id);
        }
      }
      return { parked, withdrawn, updated };
    });
  }

  /**
   * Keep a schedule's approval honest after the work it approved changed: its
   * prompt, timing or settings (`scheduleContentKey`), in the request that
   * changed it rather than at the next sync.
   *
   * - **A person** (the caller cleared the agent bar) changing the timing of a
   *   schedule they approved re-approves it in the same act: the grant moves to
   *   the new timing. Keyed on the grant covering the OLD content rather than on
   *   `status`, so a switched-off or paused schedule the person approved is
   *   still approved when it comes back, and a schedule nobody approved yet is
   *   not approved by an edit. Routes only ask this for a change no file carried
   *   (a package's row-only timing, DOR-2302); a person's file-backed edit is
   *   re-approved by the route itself.
   * - **One of our agents on a Trusted install** (`caller.armsAgentWork`) can
   *   keep other edits live on its own schedule, but prompt/runtime substitutions
   *   always park for a person (DOR-3651). Other edits can undo a mid-request
   *   sync park. Discovery-made schedules (`origin: 'file'`) always park as below.
   * - **Any other agent** gets an `active` schedule parked at once, with DorkOS's own
   *   sentence saying what it changed (`agentChangeReason`: the prompt, how it
   *   runs, or when), and keeps the approval it withdrew for the card
   *   (`previousApprovalKey`, DOR-2323). Left to
   *   the sync, the agent's new work would run on an approved schedule until
   *   the watcher or the five-minute sweep caught up (DOR-2313), and the sync
   *   would say the FILE changed. A sync that landed mid-request, between the
   *   file write and this call, has already parked the row with its own
   *   sentence; the schedule was active before this request, so the agent's
   *   sentence replaces it. A schedule that was not active keeps its status; its
   *   grant no longer matches what would run, so nothing can arm it again
   *   without a person.
   *
   * - **Only the account changed** (`caller.accountMayMoveTo` allows the new
   *   one, DOR-5097): the approval follows it, as `account-moved`, and the
   *   caller tells the person with an Undo. Who pays is not what the run does,
   *   unless the person restricted that account, and then it parks as below.
   *
   * It never touches `enabled`: a park stops a schedule, it never starts one.
   *
   * @param id - The schedule whose approved work may just have changed.
   * @param before - What would have run before the update, and the status the
   *   schedule had then.
   * @param caller - Whether the caller cleared the agent bar, whether it is
   *   one of our agents whose work arms without asking
   *   (`agentSchedulesArmWithoutAsking`), and whether the task's own agent
   *   vouches for this edit from an ordinary turn (`agent-mode-attest.ts`).
   * @returns What was done, so a caller can tell the agent or raise the park.
   */
  settleApprovedWorkChange(
    id: string,
    before: IncomingTaskContent & { status: string },
    caller: {
      trusted: boolean;
      armsAgentWork?: boolean;
      ownAgentVouches?: boolean;
      /** Who a trusted caller is, for the receipt of the work they re-keyed. */
      approval?: TaskApprovalInput;
      /** Whether an account-only change from one account to another keeps the approval (DOR-5097). */
      accountMayMoveTo?: (to: string | null, from: string | null) => boolean;
    }
  ): WorkChangeSettlement {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    if (!row) return 'unchanged';
    const previousKey = scheduleContentKey(before);
    const key = effectiveContentKey(row);
    if (key === previousKey) return 'unchanged';

    if (caller.trusted) {
      if (row.approvedContentKey !== previousKey) return 'unchanged';
      this.db
        .update(pulseSchedules)
        .set({
          approvedContentKey: key,
          previousApprovalKey: null,
          // The person who moved the grant approved this content, not whoever
          // approved the work it replaced (DOR-3641 review, nit 4).
          ...taskApprovalReceiptColumns(completeTaskApproval(caller.approval)),
        })
        .where(eq(pulseSchedules.id, id))
        .run();
      return 'rekeyed';
    }

    // A grant that no longer covers the old work falls through to the rules below.
    const now = effectiveWork(row);
    const onlyAccount = movesOnlyAccount(before, now);
    const movesAccount =
      onlyAccount && caller.accountMayMoveTo?.(now.account, before.account ?? null) === true;
    if (movesAccount && this.followAccountMove(row, before, previousKey, key)) {
      return 'account-moved';
    }
    // Substituted work always needs a person; target/mode writes are refused at the doors (DOR-3651).
    const substitutesWork = before.prompt !== row.prompt || before.runtime !== row.runtime;
    // The task's own agent vouching for its own edit, from an ordinary turn, keeps
    // even substituted work and a file-born row live (Security ruling of Nov 3).
    // An account-only change the move rule declined (or no rule allowed) is
    // money, not work: it parks, whatever an agent's live edit would keep (DOR-5097).
    const kept =
      !onlyAccount &&
      (caller.ownAgentVouches === true || (row.origin !== 'file' && !substitutesWork));
    if (caller.armsAgentWork === true && kept) {
      // The sync parks a row whose key changed and moves its grant aside, so a
      // grant that covered the old work is in one of the two columns.
      const parkedMidRequest =
        before.status === 'active' &&
        row.status === 'pending_approval' &&
        row.approvedContentKey === null &&
        row.previousApprovalKey === previousKey;
      if (row.approvedContentKey !== previousKey && !parkedMidRequest) return 'unchanged';
      this.db
        .update(pulseSchedules)
        .set({
          approvedContentKey: key,
          previousApprovalKey: null,
          // The agent's trust approved this work, not the person whose earlier
          // yes covered different content (Security Should C-1).
          ...trustedAgentReceiptColumns(),
          // Rules a person approved for the old work never carry to new work
          // nobody reviewed (DOR-3637), whichever way the sync race went.
          ...(substitutesWork ? CLEARED_RUN_GRANTS : {}),
          ...(parkedMidRequest
            ? {
                status: 'active' as const,
                // The sync's sentence about a changed file, not anybody's case.
                ...(row.reasonSource === 'dorkos' ? { reason: null, reasonSource: null } : {}),
                updatedAt: new Date().toISOString(),
              }
            : {}),
        })
        .where(eq(pulseSchedules.id, id))
        .run();
      return 'rekeyed';
    }

    const parkedMidRequest = before.status === 'active' && row.status === 'pending_approval';
    if (row.status !== 'active' && !parkedMidRequest) return 'unchanged';
    this.db
      .update(pulseSchedules)
      .set({
        status: 'pending_approval',
        approvedContentKey: null,
        ...CLEARED_APPROVAL_RECEIPT,
        ...CLEARED_RUN_GRANTS,
        // What was approved, so the card can say what the agent changed. A sync
        // that parked mid-request already moved it here; keep that.
        previousApprovalKey: row.approvedContentKey ?? row.previousApprovalKey,
        reason: agentChangeReason(before, effectiveWork(row)),
        reasonSource: 'dorkos',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(pulseSchedules.id, id))
      .run();
    return 'parked';
  }

  /**
   * Carry the grant over an account-only change (DOR-5097): what a person
   * approved still runs, only on another account. A sync that parked the row
   * mid-request is undone, as for an agent's live edit. The receipt stays the
   * person's (DorkOS's rule, when that sync cleared it), and so does a person's
   * approval of the content. What it replaced is kept for the person's Undo
   * (`accountUndo`). Answers `false`, writing nothing, when the grant did not
   * cover the work the move replaced.
   */
  private followAccountMove(
    row: typeof pulseSchedules.$inferSelect,
    before: { status: string; account: string | null },
    previousKey: string,
    key: string
  ): boolean {
    const parkedMidRequest =
      before.status === 'active' &&
      row.status === 'pending_approval' &&
      row.approvedContentKey === null &&
      row.previousApprovalKey === previousKey;
    if (row.approvedContentKey !== previousKey && !parkedMidRequest) return false;
    const at = new Date().toISOString();
    const accountUndo = { previous: before.account ?? null, written: row.account ?? null, at };
    this.db
      .update(pulseSchedules)
      .set({
        approvedContentKey: key,
        previousApprovalKey: null,
        agentModeRecord: patchAgentModeColumn(row.agentModeRecord, { accountUndo }),
        ...(row.personApprovedKey === previousKey ? { personApprovedKey: key } : {}),
        ...(parkedMidRequest
          ? {
              status: 'active' as const,
              // The sync's park cleared the person's receipt: what keeps it now is DorkOS's rule.
              ...taskApprovalReceiptColumns(completeTaskApproval()),
              ...(row.reasonSource === 'dorkos' ? { reason: null, reasonSource: null } : {}),
              updatedAt: at,
            }
          : {}),
      })
      .where(eq(pulseSchedules.id, row.id))
      .run();
    return true;
  }

  /**
   * Park a schedule with DorkOS's own sentence saying why (DOR-5097: an
   * account move nobody could be told about). Withdraws the approval and keeps
   * it aside for the card, as any park does. A schedule already waiting is left
   * as it is, with the sentence it already has.
   *
   * @param id - The schedule.
   * @param reason - DorkOS's sentence.
   */
  parkWithReason(id: string, reason: string): void {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    // Already waiting: its own sentence already says why.
    if (!row || row.status === 'pending_approval') return;
    this.db
      .update(pulseSchedules)
      .set({
        status: 'pending_approval',
        approvedContentKey: null,
        ...CLEARED_APPROVAL_RECEIPT,
        previousApprovalKey: row.approvedContentKey ?? row.previousApprovalKey,
        reason,
        reasonSource: 'dorkos',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(pulseSchedules.id, id))
      .run();
  }

  /**
   * Drop the arm grant, because this schedule is no longer approved.
   *
   * Called whenever a row leaves `active` through the API — parking it, pausing
   * it — so an approval can never outlive the decision that made it.
   *
   * @param id - The schedule to withdraw approval from.
   */
  withdrawApproval(id: string): void {
    this.db
      .update(pulseSchedules)
      .set({ approvedContentKey: null, ...CLEARED_APPROVAL_RECEIPT, ...CLEARED_RUN_GRANTS })
      .where(eq(pulseSchedules.id, id))
      .run();
  }

  /**
   * Record which agent last changed this schedule, and from which chat (DOR-3703).
   * Written on every agent edit through either door, whatever the experiment
   * says, so the record is right the day a person turns it on. `null` is a
   * caller DorkOS cannot name, and no agent may approve a schedule it last saw.
   *
   * @param id - The schedule an agent just changed.
   * @param editor - Its verified home and chat, each `null` when unknown.
   */
  recordAgentEdit(
    id: string,
    editor: { agentPath: string | null; sessionId: string | null }
  ): void {
    this.db
      .update(pulseSchedules)
      .set({
        lastEditedByAgentPath: editor.agentPath,
        lastEditedBySessionId: editor.sessionId,
      })
      .where(eq(pulseSchedules.id, id))
      .run();
    noteScheduleWriter(id, editor.sessionId);
  }

  /**
   * Record that an agent approved this schedule, as the hash of exactly what it
   * approved (DOR-3703). Called after the status write, which has already
   * recorded the content grant through {@link recordApproval}.
   *
   * @param id - The schedule an agent just approved.
   * @param key - Its binding hash (`agentApprovalBindingOf`).
   * @param record - What the task shows about it (`agentModeRecordText`).
   */
  recordAgentApproval(id: string, key: string, record: string): void {
    patchAgentModeColumnOf(this.db, id, { record: JSON.parse(record) }, { agentApprovalKey: key });
  }

  /**
   * Record that an agent set this schedule's mode, so the task shows it (DOR-3703).
   *
   * @param id - The schedule.
   * @param record - Who, when, old → new mode (`agentModeRecordText`), or
   *   `null` once a person undid it.
   */
  recordAgentModeChange(id: string, record: string | null): void {
    patchAgentModeColumnOf(this.db, id, { record: record === null ? null : JSON.parse(record) });
  }

  /**
   * Record the task's own agent vouching for it in place of a person (M1,
   * Security ruling of Nov 3), or remove it. Never read as a person's approval.
   *
   * @param id - The schedule.
   * @param attestation - Who vouched, from what turn, for what; `null` removes it.
   */
  recordAgentAttestation(id: string, attestation: AgentAttestation | null): void {
    patchAgentModeColumnOf(this.db, id, { attestation });
  }

  /**
   * Hold the schedule to a mode a person chose by Undo, a decline or lowering
   * it (M2): an agent's raise above it asks a person. `null` lifts it.
   *
   * @param id - The schedule.
   * @param mode - The mode the person held it to.
   */
  setPersonFloor(id: string, mode: PermissionMode | null): void {
    patchAgentModeColumnOf(this.db, id, { personFloor: mode });
  }

  /**
   * Keep what an own-agent prompt edit replaced, for a person's Undo (M6), or
   * forget it (`null`). Read back with {@link agentModeColumnOf}.
   *
   * @param id - The schedule.
   * @param undo - The prompt before and after, or `null`.
   */
  setPromptUndo(id: string, undo: PromptUndo | null): void {
    patchAgentModeColumnOf(this.db, id, { promptUndo: undo });
  }

  /**
   * Change one part of the agent-mode column and leave the rest (M4's file
   * attestation and cap, `agent-mode/file-cap/`): a value sets it, `null`
   * removes it.
   *
   * @param id - The schedule.
   * @param patch - What to set or remove.
   */
  patchAgentModeColumn(id: string, patch: AgentModeColumnPatch): void {
    patchAgentModeColumnOf(this.db, id, patch);
  }

  /**
   * The agent-mode column of a schedule, read back (empty when there is none).
   *
   * @param id - The schedule.
   */
  agentModeColumnOf(id: string): AgentModeColumn {
    return readAgentModeColumnOf(this.db, id);
  }

  /**
   * Record that a PERSON approved this schedule's current content (DOR-3703):
   * they approved or edited it in DorkOS, or answered an agent's card for it.
   * Mode is not part of it; what a schedule may RUN at above Don't ask is held
   * to this ({@link personApprovedCurrent}).
   *
   * With `boundKey`, the content a person was SHOWN (an agent's card): recorded
   * only while the row still holds exactly that content, read and written with
   * no await between, so an edit that landed meanwhile is never recorded as
   * approved (M1, round 3). Returns whether it recorded.
   *
   * @param id - The schedule.
   * @param boundKey - The content key the person approved, when it is not simply the row's.
   */
  recordPersonApproval(id: string, boundKey?: string): boolean {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    if (!row) return false;
    const key = effectiveContentKey(row);
    if (boundKey !== undefined && key !== boundKey) return false;
    this.db
      .update(pulseSchedules)
      .set({ personApprovedKey: key })
      .where(eq(pulseSchedules.id, id))
      .run();
    return true;
  }

  /**
   * Whether a person approved this schedule's content as it is now (mode
   * aside), per {@link recordPersonApproval}.
   *
   * @param id - The schedule.
   */
  personApprovedCurrent(id: string): boolean {
    const row = this.db.select().from(pulseSchedules).where(eq(pulseSchedules.id, id)).get();
    return (
      !!row && row.personApprovedKey !== null && row.personApprovedKey === effectiveContentKey(row)
    );
  }

  /**
   * Run `fn` as one transaction on the store's database: every write in it
   * lands, or none does (DOR-3703, an agent's approval and its binding).
   *
   * @param fn - Synchronous work; a throw rolls it all back.
   */
  inTransaction<T>(fn: () => T): T {
    return this.db.transaction(() => fn());
  }

  /**
   * Who last changed this schedule and what an agent approved on it, or `null`
   * for a schedule that does not exist (DOR-3703).
   *
   * @param id - The schedule.
   */
  agentEditsOf(id: string): ScheduleAgentEdits | null {
    const row = this.db
      .select({
        lastEditedByAgentPath: pulseSchedules.lastEditedByAgentPath,
        lastEditedBySessionId: pulseSchedules.lastEditedBySessionId,
        agentApprovalKey: pulseSchedules.agentApprovalKey,
      })
      .from(pulseSchedules)
      .where(eq(pulseSchedules.id, id))
      .get();
    if (!row) return null;
    const { attestation, personFloor } = readAgentModeColumnOf(this.db, id);
    return { ...row, attestation: attestation ?? null, personFloor: personFloor ?? null };
  }

  /**
   * Move a row onto its file's new home, keeping any approval it holds — the DB
   * half of the legacy migration (DOR-1486).
   *
   * One transaction, because the two writes are one fact: a row whose path moved
   * without its grant re-keying is a schedule an operator approved that quietly
   * asks to be approved again, and a grant re-keyed without the path moving is a
   * grant for a file nothing reads. Either half alone is worse than neither.
   *
   * ## Why the key is compared against the ROW, not just taken from the file
   *
   * The migration rewrites frontmatter and never touches the body or the cron
   * line, so the content key it produces is the key the row already had. That is
   * the ordinary case, and it is why an approved schedule survives the upgrade
   * without anyone re-approving it.
   *
   * The case worth writing code for is the other one: the file was edited while
   * the server was down. Then the row's `(prompt, cron)` and the file's are
   * DIFFERENT pieces of work, and stamping the file's key onto an active row
   * would hand a person's approval to content nobody has read — grant without
   * review, the one outcome this whole gate exists to prevent. So the two keys
   * are compared, and a mismatch parks the row instead of re-keying it. That is
   * the same answer the first sync after boot would reach on its own; reaching it
   * here just means the schedule never fires the unread content in between.
   *
   * A row that is not `active` migrates exactly as it is — parked stays parked,
   * paused stays paused, and whatever grant it holds is left alone, because
   * moving a file is not a decision about it. Provenance follows the same rules
   * every discovery write follows ({@link fileProvenance}): DorkOS never
   * overwrites an agent's proposal reason with its own prose.
   *
   * @param from - The path the row is keyed on now.
   * @param to - The path its file lives at after the move, symlinks resolved.
   * @param rewritten - The migrated file's material content.
   * @param park - A reason to park the row regardless (the name-collision case),
   *   or `null` to let the comparison above decide.
   * @returns What happened, for the caller's log and counters.
   */
  rekeyMigratedFile(
    from: string,
    to: string,
    rewritten: Pick<IncomingTaskContent, 'prompt' | 'cron' | 'timezone'>,
    park: string | null = null
  ): RekeyOutcome {
    return this.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(pulseSchedules)
        .where(eq(pulseSchedules.filePath, from))
        .get();
      // No row is an ordinary outcome, not a failure: a legacy file DorkOS never
      // managed to sync has none, and a re-run after a crash finds the row
      // already moved.
      if (!existing) return 'no-row';

      const now = new Date().toISOString();
      // Both sides as they would RUN: the row's own timing override applies to
      // the migrated file exactly as it applied to the file it came from
      // (DOR-2302), so a person's timing neither passes for drift nor is lost
      // from the grant.
      const fileKey = effectiveContentKey({
        ...existing,
        prompt: rewritten.prompt,
        cron: rewritten.cron,
        timezone: rewritten.timezone,
      });
      const agrees = effectiveContentKey(existing) === fileKey;

      if (existing.status === 'active' && park === null && agrees) {
        tx.update(pulseSchedules)
          .set({ filePath: to, approvedContentKey: fileKey, updatedAt: now })
          .where(eq(pulseSchedules.id, existing.id))
          .run();
        return 'rekeyed';
      }

      if (existing.status === 'active') {
        const reason = park ?? DRIFTED_DURING_MIGRATION_REASON;
        tx.update(pulseSchedules)
          .set({
            filePath: to,
            status: 'pending_approval',
            approvedContentKey: null,
            ...CLEARED_APPROVAL_RECEIPT,
            ...CLEARED_RUN_GRANTS,
            // Kept for the card's "what changed" (DOR-2323).
            previousApprovalKey: existing.approvedContentKey ?? existing.previousApprovalKey,
            ...fileProvenance(existing, { reason }),
            updatedAt: now,
          })
          .where(eq(pulseSchedules.id, existing.id))
          .run();
        return 'reparked';
      }

      tx.update(pulseSchedules)
        .set({ filePath: to, updatedAt: now })
        .where(eq(pulseSchedules.id, existing.id))
        .run();
      return 'moved';
    });
  }

  /**
   * Move every approval recorded in an older key format onto today's key: the
   * timezone joined it in DOR-2307, the settings in DOR-2323.
   *
   * Runs once at boot, before any watcher starts, and before
   * {@link backfillApprovalGrants} would have anything to say about these rows.
   * Without it, every approved schedule's stored key would stop matching the
   * key the gates now compute, and the first sync of each would park it — an
   * upgrade that silently takes every schedule a person approved off the clock.
   *
   * What each grant is extended with, and why that widens nothing, is
   * {@link upgradeLegacyContentKey}'s to explain: the timezone the row runs in
   * now, the only one the old grant was ever checked against. Every row with a
   * grant is upgraded, whatever its status — a paused or switched-off schedule a
   * person approved is still approved when it comes back.
   *
   * Idempotent: a key already in today's format is left alone, so a second
   * boot changes nothing. Computed in JS row by row for the reason
   * {@link backfillApprovalGrants} gives.
   *
   * @returns How many grants were upgraded.
   */
  upgradeLegacyApprovalKeys(): number {
    const rows = this.db
      .select()
      .from(pulseSchedules)
      .where(isNotNull(pulseSchedules.approvedContentKey))
      .all();

    let upgraded = 0;
    for (const row of rows) {
      const key = upgradeLegacyContentKey(row.approvedContentKey!, {
        ...scheduleSettingsOf(row),
        timezone: effectiveTiming(row).timezone,
      });
      if (key === null) continue;
      this.db
        .update(pulseSchedules)
        .set({ approvedContentKey: key })
        .where(eq(pulseSchedules.id, row.id))
        .run();
      upgraded++;
    }
    return upgraded;
  }

  /**
   * Give every already-live schedule a grant for the content it is already
   * running (DOR-1485).
   *
   * Runs once at boot, before any watcher starts. Every alpha user has `active`
   * rows that predate the grant column, and without this the first sync of each
   * would find no key, park it, and confront them with a list of schedules they
   * approved months ago. The row being `active` before this build existed IS the
   * historical approval; this writes it down in the form the gate now reads.
   *
   * Idempotent and cheap: it only touches rows whose key is NULL, so a second
   * boot matches nothing. Deliberately narrow, too — a `paused` or
   * `pending_approval` row is not evidence of anything and gets no key, which is
   * exactly the laundering the positive grant exists to stop.
   *
   * The keys are computed in JS, one row at a time, rather than by a single
   * `UPDATE ... json_array(prompt, cron)`. SQLite's JSON writer and
   * `JSON.stringify` agree on ordinary text and are not guaranteed to agree on
   * escaping — a newline or an emoji in a prompt would be enough — and a key
   * that differs by one byte from the one the gate computes is a grant that
   * silently never matches. There are tens of these rows, not thousands.
   *
   * @returns How many rows were back-filled.
   */
  backfillApprovalGrants(): number {
    const rows = this.db
      .select()
      .from(pulseSchedules)
      .where(and(eq(pulseSchedules.status, 'active'), isNull(pulseSchedules.approvedContentKey)))
      .all();

    for (const row of rows) {
      this.db
        .update(pulseSchedules)
        .set({ approvedContentKey: effectiveContentKey(row) })
        .where(eq(pulseSchedules.id, row.id))
        .run();
    }
    return rows.length;
  }

  /**
   * Switch marked schedules off, preserving their marks until a person approves.
   *
   * @returns How many schedules were cleared.
   */
  clearOutsiderParks(): Promise<number> {
    return clearOutsiderParks(this.db);
  }
}
