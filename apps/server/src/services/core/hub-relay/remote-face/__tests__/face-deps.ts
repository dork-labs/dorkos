/**
 * The parts of a remote face's deps the W15 start cases do not read: rules
 * copies that are always acknowledged, and no native cards (W16).
 */
import type { RemoteFaceDeps } from '../remote-face.js';
import { CopyViews } from '../../rules-copy/copy-views.js';

/** Rules copies that are always acknowledged, with nothing owed to send again. */
export function ackedRules(): RemoteFaceDeps['rules'] {
  return {
    putRules: async () => ({ ok: true, version: 1 }),
    dropRules: async () => ({ ok: true }),
    resendUnacknowledged: async () => {},
    dropExpired: async () => {},
    itemStopped: async () => null,
    views: new CopyViews(() => 0),
  };
}

/** No record of the computer and no native cards: every answer is refused. */
export const NO_CARDS: Pick<RemoteFaceDeps, 'hostId' | 'cards' | 'kept'> = {
  hostId: () => null,
  cards: () => null,
  kept: () => null,
};
