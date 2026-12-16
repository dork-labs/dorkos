/**
 * How a computer record is made, found and closed (spec `space-computer-contract`
 * §8, step W5), on the rulings Security (t2d) and the architect (t1m) gave:
 *
 * - **One way a record is made.** A link made from a code and the boot's repair
 *   of a row with no record both go through {@link writeRecordThenRow}: the
 *   record is written first, then the channel's row names it. A row that fails
 *   to write takes back the record it was given, or, on a relink, the relink.
 * - **One at a time.** A link, an unlink and the repair each run whole in one
 *   queue ({@link inRecordQueue}) and read the rows inside it, so two links at
 *   once cannot both pass the kind check, and a row never ends up naming a
 *   record another step just closed.
 * - **The join.** A record counts for a channel only when the row's `hostId` is
 *   exactly that record's reference, the record is still linked and names the
 *   same channel, and no other row holds the same `hostId`
 *   ({@link recordForChannel}). Anything else counts as no record, and the
 *   repair never adopts such an id: it makes a new record.
 * - **From the code, never the computer.** The kind and `linkedBy` come from
 *   the spent code alone ({@link linkFromCode} takes only what `consume()`
 *   made). `linkedBy` is the minter's account id when the minter was a person,
 *   otherwise null; a relink takes it from the new code, replacing the first
 *   link's (Security, DOR-5593). A repaired record is `added`, the kind whose
 *   role is the row's own (`agent-computer`), with no minter and a `repaired`
 *   event, so it never reads as linked by the space's owner or as made from a
 *   code.
 * - **An unreadable file changes nothing.** The repair reads the rows through
 *   a reader that tells a missing file (no computers) from one that does not
 *   parse; for the second it does nothing and says so, rather than take every
 *   computer for gone.
 *
 * The channel's rows live with the relay (`core/hub-relay/computer-store.ts`);
 * this module never imports it. Its callers hand the rows in.
 *
 * @module services/space-computers/records
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import {
  SpaceComputerNameSchema,
  hostIdOfRef,
  hostRefOf,
  type LinkCodeTarget,
} from '@dorkos/shared/space-computers';
import type { ComputerRole } from '@dorkos/shared/wire/link';
import type { RedeemedLinkCode } from '../core/hub-relay/link-codes.js';
import { logger } from '../../lib/logger.js';
import type { SpaceComputerRecord, SpaceComputerStore } from './record-store.js';

/** A linked computer's row, as the relay's store holds it: what the join reads. */
interface ChannelRow {
  readonly computerId: string;
  readonly computerKey: string;
  readonly computerName?: string | undefined;
  readonly role: ComputerRole;
  readonly hostId?: string | undefined;
}

/** The rows as read: every row, or that the file is there and does not parse. */
type ChannelRows =
  { readonly ok: true; readonly rows: readonly ChannelRow[] } | { readonly ok: false };

/** Why a link was refused before anything was written. */
export type ComputerLinkRefusal =
  /** The id is linked under another key, or as a Mac for the chat operations. */
  | 'already_linked'
  /** The computer is linked as another kind, or as another cloud computer: unlink it first. */
  | 'kind_changed'
  /** The linked computers' file is there and does not parse. */
  | 'unreadable';

/** A link refused before anything was written. */
export class ComputerLinkRefusedError extends Error {
  /**
   * Refuse a link, saying why.
   *
   * @param reason - Why.
   */
  constructor(readonly reason: ComputerLinkRefusal) {
    super(
      reason === 'kind_changed'
        ? 'That computer is already linked as something else'
        : reason === 'unreadable'
          ? 'The linked computers could not be read'
          : 'That computer is already linked'
    );
    this.name = 'ComputerLinkRefusedError';
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** Set while a step runs, so a step that queues another fails loudly instead of waiting on itself. */
const inStep = new AsyncLocalStorage<true>();

/**
 * Run one record step whole, after every step queued before it: a link, an
 * unlink or the repair. The queue goes on after a step that throws. A step
 * that queues another inside itself is refused at once.
 *
 * @param step - The step.
 * @returns What the step returned.
 */
export function inRecordQueue<T>(step: () => Promise<T>): Promise<T> {
  if (inStep.getStore()) {
    return Promise.reject(new Error('A record step cannot queue another inside itself'));
  }
  const runStep = () => inStep.run(true, step);
  const run = queue.then(runStep, runStep);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * The record a channel's row names, by the join rule, or `null`.
 *
 * @param store - The records.
 * @param rows - Every linked computer's row, read once.
 * @param computerId - The channel's id.
 */
export function recordForChannel(
  store: SpaceComputerStore,
  rows: readonly ChannelRow[],
  computerId: string
): SpaceComputerRecord | null {
  const row = rows.find((one) => one.computerId === computerId);
  if (!row || row.role !== 'agent-computer' || row.hostId === undefined) return null;
  if (rows.filter((one) => one.hostId === row.hostId).length !== 1) return null;
  const id = hostIdOfRef(row.hostId);
  const record = id === null ? undefined : store.get(id);
  if (!record || record.kind === 'own' || record.unlinkedAt !== null) return null;
  return record.channelComputerId === row.computerId ? record : null;
}

/**
 * Who a record says linked the computer: the minter's account id, only when
 * the minter was a person.
 *
 * @param mintedBy - Who minted the code, as the code remembers.
 */
function linkedByOf(mintedBy: AuditActor | undefined): string | null {
  return mintedBy?.kind === 'person' ? mintedBy.accountId : null;
}

/**
 * Whether the space's owner linked this computer: the one reader of
 * `linkedBy` a trust decision asks (gate note §4; spec §5.3, W12). Never from
 * anything the computer sends, and false for a record with no minter.
 *
 * @param record - The computer's record.
 * @param ownerAccountId - The space owner's account id, or null when there is none.
 * @public Named by specs/space-computer-contract/02-specification.md (§5.3, W12; DOR-5163); kept until the gate note's §4 standing-change rule for a linked computer reads it.
 */
export function linkedByOwner(
  record: Pick<SpaceComputerRecord, 'linkedBy'>,
  ownerAccountId: string | null
): boolean {
  return record.linkedBy !== null && ownerAccountId !== null && record.linkedBy === ownerAccountId;
}

/** What one record-then-row write needs. */
interface RecordThenRow {
  readonly store: SpaceComputerStore;
  readonly target: Exclude<LinkCodeTarget, { kind: 'chats' }>;
  readonly linkedBy: string | null;
  readonly name: string;
  readonly channel: { readonly computerId: string; readonly computerKey: string };
  readonly rows: readonly ChannelRow[];
  /** Write the channel's row naming the record, by its reference. */
  readonly writeRow: (hostRef: string) => Promise<void>;
  /** A link from a code, or the boot's repair. */
  readonly source: 'link' | 'repair';
}

/** Whether a standing record is not what the code says the computer is. */
function changedWhat(current: SpaceComputerRecord, target: RecordThenRow['target']): boolean {
  if (current.kind !== target.kind) return true;
  return target.kind === 'cloud' && current.cloudComputerId !== target.cloudComputerId;
}

/**
 * The one way a record is made: write the record, then the row that names it.
 * A row that cannot be written takes the new record, or the relink, back.
 */
async function writeRecordThenRow(write: RecordThenRow): Promise<SpaceComputerRecord> {
  const { store, target, channel, rows } = write;
  const row = rows.find((one) => one.computerId === channel.computerId);
  if (row && (row.role !== 'agent-computer' || row.computerKey !== channel.computerKey)) {
    throw new ComputerLinkRefusedError('already_linked');
  }
  const current = row ? recordForChannel(store, rows, channel.computerId) : null;
  if (current && changedWhat(current, target)) throw new ComputerLinkRefusedError('kind_changed');
  if (current && write.source === 'repair') {
    await write.writeRow(hostRefOf(current.id));
    return current;
  }
  if (current) {
    // A relink is a new link: who linked it now is the new code's minter.
    // The record first, then the row; a row that fails takes the relink back.
    const relinked = store.relinked(current.id, write.linkedBy);
    if (!relinked) throw new Error('The computer’s record went while it was relinked');
    try {
      await write.writeRow(hostRefOf(current.id));
    } catch (error) {
      store.undoRelink(current.id, relinked.undo);
      throw error;
    }
    return relinked.record;
  }
  const created = store.createLinked({
    channelComputerId: channel.computerId,
    name: write.name,
    kind: target.kind,
    cloudComputerId: target.kind === 'cloud' ? target.cloudComputerId : null,
    linkedBy: write.linkedBy,
    made: write.source === 'link' ? 'linked' : 'repaired',
  });
  try {
    await write.writeRow(hostRefOf(created.id));
  } catch (error) {
    store.withdraw(created.id);
    throw error;
  }
  return created;
}

/**
 * Record an agent computer linking with a code, in the queue: its record
 * first, then its row naming it, deciding from the rows as they are inside
 * the queue. A relink as the same kind (and the same cloud computer) keeps its
 * record and takes `linkedBy` from the new code; anything else is refused, as
 * is an id linked under another key or as a Mac.
 *
 * @param store - The records.
 * @param redeemed - The spent code, exactly as `consume()` made it.
 * @param link - The computer as its signed request names it, the rows' reader, and the row's writer.
 * @returns The computer's record.
 */
export function linkFromCode(
  store: SpaceComputerStore,
  redeemed: RedeemedLinkCode,
  link: {
    readonly computerId: string;
    readonly computerKey: string;
    readonly computerName: string;
    readonly rows: () => ChannelRows;
    readonly writeRow: (hostRef: string) => Promise<void>;
  }
): Promise<SpaceComputerRecord> {
  const { target } = redeemed;
  if (target.kind === 'chats') {
    return Promise.reject(new Error('A Mac linked for its chats has no record'));
  }
  return inRecordQueue(() => {
    const read = link.rows();
    if (!read.ok) throw new ComputerLinkRefusedError('unreadable');
    return writeRecordThenRow({
      store,
      target,
      linkedBy: linkedByOf(redeemed.mintedBy),
      name: link.computerName,
      channel: { computerId: link.computerId, computerKey: link.computerKey },
      rows: read.rows,
      writeRow: link.writeRow,
      source: 'link',
    });
  });
}

/** The name a repaired record gets: the row's, or its channel id, or a plain one. */
function repairName(row: ChannelRow): string {
  for (const name of [row.computerName, row.computerId]) {
    if (name !== undefined && SpaceComputerNameSchema.safeParse(name).success) return name;
  }
  return 'Computer';
}

/**
 * What the repair did. `skipped`: the rows did not parse, so it changed nothing.
 *
 * @internal Exported so `__tests__/record-fixtures.ts` can name its inferred return type (TS4058).
 */
export interface RepairResult {
  readonly made: number;
  readonly unlinked: number;
  readonly failed: number;
  readonly skipped: boolean;
}

/** One pass over the agent computers' rows: a record for each with none valid. */
async function repairRows(
  store: SpaceComputerStore,
  channel: Parameters<typeof repairLinkedComputers>[1],
  first: readonly ChannelRow[]
): Promise<{ made: number; failed: number }> {
  let made = 0;
  let failed = 0;
  for (const row of first) {
    if (row.role !== 'agent-computer') continue;
    const read = channel.read();
    if (!read.ok) break;
    if (recordForChannel(store, read.rows, row.computerId)) continue;
    try {
      await writeRecordThenRow({
        store,
        target: { kind: 'added' },
        linkedBy: null,
        name: repairName(row),
        channel: { computerId: row.computerId, computerKey: row.computerKey },
        rows: read.rows,
        writeRow: async (hostRef) => {
          if (!(await channel.writeHostId(row.computerId, hostRef))) {
            throw new Error('The computer was unlinked while its record was made');
          }
        },
        source: 'repair',
      });
      made++;
    } catch (error) {
      failed++;
      logger.warn('[SpaceComputers] one computer’s record could not be repaired', {
        error: (error as Error).name,
      });
    }
  }
  return { made, failed };
}

/**
 * The boot's repair (spec §8), in the queue: every agent computer's row
 * without a valid record gets one, through the same write a link makes; and
 * every record still marked linked that no row names is marked unlinked. A
 * row that is not an agent computer's is left as it is. One row that fails is
 * logged and the rest go on; a file that does not parse changes nothing.
 *
 * @param store - The records.
 * @param channel - Read every row, checked; write one row's record reference.
 * @returns What it did.
 */
export function repairLinkedComputers(
  store: SpaceComputerStore,
  channel: {
    readonly read: () => ChannelRows;
    readonly writeHostId: (computerId: string, hostRef: string) => Promise<boolean>;
  }
): Promise<RepairResult> {
  return inRecordQueue(async () => {
    const first = channel.read();
    if (!first.ok) {
      logger.warn('[SpaceComputers] the linked computers could not be read, so no record changed');
      return { made: 0, unlinked: 0, failed: 0, skipped: true };
    }
    const { made, failed } = await repairRows(store, channel, first.rows);
    const now = channel.read();
    if (!now.ok) return { made, unlinked: 0, failed, skipped: true };
    let unlinked = 0;
    for (const record of store.all()) {
      if (record.kind === 'own' || record.unlinkedAt !== null) continue;
      const named =
        record.channelComputerId === null
          ? null
          : recordForChannel(store, now.rows, record.channelComputerId);
      if (named?.id === record.id) continue;
      if (store.markUnlinked(record.id)) unlinked++;
    }
    return { made, unlinked, failed, skipped: false };
  });
}

/**
 * Mark the record of a computer just unlinked, when its row named it.
 *
 * @param store - The records.
 * @param computerId - The channel's id.
 * @param hostRef - The `hostId` its row held before it went, if any.
 * @returns Whether a record was marked.
 */
export function recordUnlinked(
  store: SpaceComputerStore,
  computerId: string,
  hostRef: string | undefined
): boolean {
  const id = hostRef === undefined ? null : hostIdOfRef(hostRef);
  const record = id === null ? undefined : store.get(id);
  if (!record || record.channelComputerId !== computerId) return false;
  return store.markUnlinked(record.id);
}
