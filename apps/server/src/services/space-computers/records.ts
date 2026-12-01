/**
 * How a computer record is made, found and closed (spec `space-computer-contract`
 * §8, step W5), on the rulings Security (t2d) and the architect (t1m) gave:
 *
 * - **One way a record is made.** A link made from a code and the boot's repair
 *   of a row with no record both go through {@link writeRecordThenRow}: the
 *   record is written first, then the channel's row names it. A row that fails
 *   to write takes back the record it was given.
 * - **The join.** A record counts for a channel only when the row's `hostId` is
 *   exactly that record's reference, the record is still linked and names the
 *   same channel, and no other row holds the same `hostId`
 *   ({@link recordForChannel}). Anything else counts as no record, and the
 *   repair never adopts such an id: it makes a new record.
 * - **From the code, never the computer.** The kind and `linkedBy` come from
 *   the spent code alone ({@link linkFromCode} takes only what `consume()`
 *   made). `linkedBy` is the minter's account id when the minter was a person,
 *   otherwise null; a repaired record gets null, so it never reads as linked by
 *   the space's owner.
 *
 * The channel's rows live with the relay (`core/hub-relay/computer-store.ts`);
 * this module never imports it. Its callers hand the rows in.
 *
 * @module services/space-computers/records
 */
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import {
  SpaceComputerNameSchema,
  hostIdOfRef,
  hostRefOf,
  type LinkCodeTarget,
} from '@dorkos/shared/space-computers';
import type { ComputerRole } from '@dorkos/shared/wire/link';
import type { RedeemedLinkCode } from '../core/hub-relay/link-codes.js';
import type { SpaceComputerRecord, SpaceComputerStore } from './record-store.js';

/** A linked computer's row, as the relay's store holds it: what the join reads. */
export interface ChannelRow {
  readonly computerId: string;
  readonly computerKey: string;
  readonly computerName?: string | undefined;
  readonly role: ComputerRole;
  readonly hostId?: string | undefined;
}

/** Why a link was refused before anything was written. */
export type ComputerLinkRefusal =
  /** The id is linked under another key, or as a Mac for the chat operations. */
  | 'already_linked'
  /** The computer is linked as another kind: unlink it first. */
  | 'kind_changed';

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
        ? 'That computer is already linked as another kind'
        : 'That computer is already linked'
    );
    this.name = 'ComputerLinkRefusedError';
  }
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
export function linkedByOf(mintedBy: AuditActor | undefined): string | null {
  return mintedBy?.kind === 'person' ? mintedBy.accountId : null;
}

/**
 * Whether the space's owner linked this computer: the one reader of
 * `linkedBy` a trust decision asks (gate note §4; spec §5.3, W12). Never from
 * anything the computer sends, and false for a record with no minter.
 *
 * @param record - The computer's record.
 * @param ownerAccountId - The space owner's account id, or null when there is none.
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
  /** Whether a valid record already standing is a relink (a link) or nothing to do (a repair). */
  readonly relink: boolean;
}

/**
 * The one way a record is made: write the record, then the row that names it.
 * A row that cannot be written takes the new record back.
 */
async function writeRecordThenRow(write: RecordThenRow): Promise<SpaceComputerRecord> {
  const { store, target, channel, rows } = write;
  const row = rows.find((one) => one.computerId === channel.computerId);
  if (row && (row.role !== 'agent-computer' || row.computerKey !== channel.computerKey)) {
    throw new ComputerLinkRefusedError('already_linked');
  }
  const current = row ? recordForChannel(store, rows, channel.computerId) : null;
  if (current && current.kind !== target.kind) throw new ComputerLinkRefusedError('kind_changed');
  if (current) {
    await write.writeRow(hostRefOf(current.id));
    if (write.relink) store.relinked(current.id);
    return current;
  }
  const created = store.createLinked({
    channelComputerId: channel.computerId,
    name: write.name,
    kind: target.kind,
    cloudComputerId: target.kind === 'cloud' ? target.cloudComputerId : null,
    linkedBy: write.linkedBy,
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
 * Record an agent computer linking with a code: its record first, then its row
 * naming it. A relink as the same kind keeps its record; as another kind it is
 * refused, as is an id linked under another key or as a Mac.
 *
 * @param store - The records.
 * @param redeemed - The spent code, exactly as `consume()` made it.
 * @param link - The computer as its signed request names it, every row, and the row's writer.
 * @returns The computer's record.
 */
export async function linkFromCode(
  store: SpaceComputerStore,
  redeemed: RedeemedLinkCode,
  link: {
    readonly computerId: string;
    readonly computerKey: string;
    readonly computerName: string;
    readonly rows: readonly ChannelRow[];
    readonly writeRow: (hostRef: string) => Promise<void>;
  }
): Promise<SpaceComputerRecord> {
  const { target } = redeemed;
  if (target.kind === 'chats') throw new Error('A Mac linked for its chats has no record');
  return writeRecordThenRow({
    store,
    target,
    linkedBy: linkedByOf(redeemed.mintedBy),
    name: link.computerName,
    channel: { computerId: link.computerId, computerKey: link.computerKey },
    rows: link.rows,
    writeRow: link.writeRow,
    relink: true,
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
 * The boot's repair (spec §8): every agent computer's row without a valid
 * record gets one, through the same write a link makes, as `added` with no
 * minter; and every record still marked linked that no row names is marked
 * unlinked. A Mac's row is never given a record.
 *
 * @param store - The records.
 * @param channel - Read every row; write one row's record reference.
 * @returns How many records were made and how many marked unlinked.
 */
export async function repairLinkedComputers(
  store: SpaceComputerStore,
  channel: {
    readonly read: () => readonly ChannelRow[];
    readonly writeHostId: (computerId: string, hostRef: string) => Promise<boolean>;
  }
): Promise<{ made: number; unlinked: number }> {
  let made = 0;
  for (const row of channel.read()) {
    if (row.role !== 'agent-computer') continue;
    const rows = channel.read();
    if (recordForChannel(store, rows, row.computerId)) continue;
    await writeRecordThenRow({
      store,
      target: { kind: 'added' },
      linkedBy: null,
      name: repairName(row),
      channel: { computerId: row.computerId, computerKey: row.computerKey },
      rows,
      writeRow: async (hostRef) => {
        if (!(await channel.writeHostId(row.computerId, hostRef))) {
          throw new Error('The computer was unlinked while its record was made');
        }
      },
      relink: false,
    });
    made++;
  }
  const rows = channel.read();
  let unlinked = 0;
  for (const record of store.all()) {
    if (record.kind === 'own' || record.unlinkedAt !== null) continue;
    const named =
      record.channelComputerId === null
        ? null
        : recordForChannel(store, rows, record.channelComputerId);
    if (named?.id === record.id) continue;
    if (store.markUnlinked(record.id)) unlinked++;
  }
  return { made, unlinked };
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
