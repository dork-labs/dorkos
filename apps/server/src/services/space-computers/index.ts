/**
 * The computer record (spec `space-computer-contract` §8 and §9, step W5,
 * DOR-5168): which computers this space's agents may run on, and where each
 * one runs. Space side. The only writer of `space_computers` and
 * `space_computer_agents`, and of the moves (`move-store.ts`); every placement
 * write goes through `placement-sync.ts`, and only a move a person asked for
 * makes one (`agent-moves.ts`, step W18).
 *
 * Its callers are the link and unlink routes (`routes/hub-link.ts`,
 * `routes/hub-computer-links.ts`), its own capabilities, and startup
 * (`startup/space-computers.ts`), which installs the store and repairs the
 * records. The tables move to the space store with item 16; no caller changes.
 *
 * @module services/space-computers
 */
import type { Db } from '@dorkos/db';
import type { AgentMoves } from './agent-moves.js';
import { SpaceComputerStore } from './record-store.js';
import type { ComputerPresenceReader } from './views.js';

export { SpaceComputerStore, type SpaceComputerRecord } from './record-store.js';
export { LeaseGrants } from './lease-grants.js';
export { AgentMoves, type AgentMovePorts } from './agent-moves.js';
export { moveRow, refusedMoveRow } from './move-audit.js';
export { MoveStore } from './move-store.js';
export { PlacementSync } from './placement-sync.js';
export type { ComputerPresenceReader } from './views.js';
export { writesComputerRecord } from './record-writes.js';
export {
  ComputerLinkRefusedError,
  inRecordQueue,
  linkFromCode,
  recordForChannel,
  recordUnlinked,
  repairLinkedComputers,
} from './records.js';
/**
 * Whether the space's owner linked a computer.
 *
 * @public Named by specs/space-computer-contract/02-specification.md (§5.3, W12; DOR-5163); kept until the gate note's §4 standing-change rule for a linked computer reads it.
 */
export { linkedByOwner } from './records.js';

/** The store; `none` on an agent computer, which is no home and keeps no records. */
let installed: SpaceComputerStore | 'none' | undefined;

/**
 * Install the store over the server's database. Startup calls it once.
 *
 * @param db - The server's database.
 * @returns The installed store.
 */
export function installSpaceComputerStore(db: Db): SpaceComputerStore {
  installed = new SpaceComputerStore(db);
  return installed;
}

/**
 * Say this computer keeps no records: it is an agent computer, and its home
 * keeps them. Startup calls it there instead of installing a store.
 */
export function keepNoComputerRecords(): void {
  installed = 'none';
}

/** Whether this computer keeps no records, by startup's word (an agent computer). */
export function keepsNoComputerRecords(): boolean {
  return installed === 'none';
}

/** The installed store, or `undefined` before startup installed it, and on an agent computer. */
export function spaceComputerStore(): SpaceComputerStore | undefined {
  return installed === 'none' ? undefined : installed;
}

let presence: ComputerPresenceReader | null = null;

/**
 * Hand the views the channel's presence (spec §4.5). Startup calls it once.
 *
 * @param reader - The channel's presence, by channel id.
 */
export function readComputerPresenceFrom(reader: ComputerPresenceReader | null): void {
  presence = reader;
}

/** The channel's presence, or `null` before startup handed it over. */
export function computerPresence(): ComputerPresenceReader | null {
  return presence;
}

let installedMoves: AgentMoves | null = null;

/**
 * Install this home's agent moves. Startup calls it once.
 *
 * @param moves - The moves, or `null` to withdraw them.
 */
export function installAgentMoves(moves: AgentMoves | null): void {
  installedMoves = moves;
}

/** This home's agent moves, or `null` before startup installed them and on an agent computer. */
export function agentMoves(): AgentMoves | null {
  return installedMoves;
}
