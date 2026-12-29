/**
 * What the DorkOS account's space reads ask about spaces here, as one set the composition root
 * hands over (`services/core/self-description/dorkos-registry.ts`). Read on every call.
 *
 * @module services/communities/space-switches
 */
import { spacesEnabled } from './spaces-config.js';
import { getOfficialSpace } from './remote/state.js';

/** The spaces experiment, and the one server a read may name while it is off. */
export const SPACE_SWITCHES = {
  spacesEnabled,
  officialOnlyOrigin: (): string | null => (spacesEnabled() ? null : getOfficialSpace().origin()),
} as const;
