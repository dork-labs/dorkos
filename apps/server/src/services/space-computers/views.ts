/**
 * A computer record as a caller reads it (spec `space-computer-contract` §8).
 * Built from an allow-list: every caller gets the shared fields, and a person
 * also gets the channel id, who linked it and its events. Nothing is stripped
 * from a full view, so a field added to the record reaches no caller until it
 * is named here. No view carries a hash, a key, the pipe or an address.
 *
 * @module services/space-computers/views
 */
import {
  SPACE_COMPUTER_PERSON_FIELDS,
  SPACE_COMPUTER_SHARED_FIELDS,
  type SpaceComputerView,
} from '@dorkos/shared/space-computers';
import type { SpaceComputerRecord, StoredPlacement } from './record-store.js';

/**
 * What the home's channel knows of a computer's presence (spec §4.5), read by
 * its channel id. Startup hands it over; until then no computer is present.
 */
export interface ComputerPresenceReader {
  /** Whether it is present now. */
  present(channelComputerId: string): boolean;
  /** When this home last heard it, ISO 8601, or `null` since this home started. */
  lastHeardAt(channelComputerId: string): string | null;
}

/** Whether a record's computer is present, and when it was last seen, as of now. */
function presenceOf(
  record: SpaceComputerRecord,
  reader: ComputerPresenceReader | null
): { present: boolean; lastSeenAt: string | null } {
  if (record.kind === 'own') return { present: true, lastSeenAt: record.lastSeenAt };
  const channel = record.unlinkedAt === null ? record.channelComputerId : null;
  if (channel === null || reader === null) return { present: false, lastSeenAt: record.lastSeenAt };
  const heard = reader.lastHeardAt(channel);
  const stored = record.lastSeenAt;
  return {
    present: reader.present(channel),
    lastSeenAt: heard !== null && (stored === null || heard > stored) ? heard : stored,
  };
}

/**
 * One record's view.
 *
 * @param record - The record.
 * @param placements - The agents placed on it.
 * @param person - Whether the caller is a person, as the server worked it out.
 * @param presence - The channel's presence, or `null` before startup handed it over.
 */
export function viewOf(
  record: SpaceComputerRecord,
  placements: readonly StoredPlacement[],
  person: boolean,
  presence: ComputerPresenceReader | null
): SpaceComputerView {
  const now = presenceOf(record, presence);
  const every: Required<SpaceComputerView> = {
    hostId: record.id,
    name: record.name,
    kind: record.kind,
    cloudComputerId: record.cloudComputerId,
    linkedAt: record.linkedAt,
    unlinkedAt: record.unlinkedAt,
    lastSeenAt: now.lastSeenAt,
    present: now.present,
    features: record.features === null ? null : [...record.features],
    appVersion: record.appVersion,
    agents: placements
      .filter((placement) => placement.hostId === record.id)
      .map(({ agentId, placedAt }) => ({ agentId, placedAt })),
    channelComputerId: record.channelComputerId ?? '',
    linkedBy: record.linkedBy,
    events: [...record.events],
  };
  const view: Record<string, unknown> = {};
  for (const field of SPACE_COMPUTER_SHARED_FIELDS) view[field] = every[field];
  if (person) {
    for (const field of SPACE_COMPUTER_PERSON_FIELDS) {
      // The home's own record has no channel: the field is left out, not empty.
      if (field === 'channelComputerId' && record.channelComputerId === null) continue;
      view[field] = every[field];
    }
  }
  return view as SpaceComputerView;
}
