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
 * One record's view.
 *
 * @param record - The record.
 * @param placements - The agents placed on it.
 * @param person - Whether the caller is a person, as the server worked it out.
 */
export function viewOf(
  record: SpaceComputerRecord,
  placements: readonly StoredPlacement[],
  person: boolean
): SpaceComputerView {
  const every: Required<SpaceComputerView> = {
    hostId: record.id,
    name: record.name,
    kind: record.kind,
    cloudComputerId: record.cloudComputerId,
    linkedAt: record.linkedAt,
    unlinkedAt: record.unlinkedAt,
    lastSeenAt: record.lastSeenAt,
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
