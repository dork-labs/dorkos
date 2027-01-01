/**
 * What each turn run on this computer was sent, kept here (step W20 S4a), as
 * a Mac keeps it: over the entry's own database, swept of every secret this
 * computer holds, and its text deleted after 30 days. None of it goes home.
 *
 * @module startup/compose/computer-turn-context
 */
import type { Db } from '@dorkos/db';
import { INTERVALS } from '../../config/constants.js';
import { readRelayPin } from '../../services/core/session-relay/pin-store.js';
import {
  installTurnContextStore,
  setTurnContextStore,
  sweepExpiredTurnContext,
} from '../../services/session/turn-context/index.js';

/**
 * Keep what turns are sent, before any runtime takes one, and sweep what is
 * past its 30 days now and every hour.
 *
 * @param db - The entry's database.
 * @param dorkHome - The data folder that holds this computer's own secret for its home.
 * @returns Stop the sweep and close the store.
 */
export function keepTurnContextHere(db: Db, dorkHome: string): () => void {
  // Read per record: the secret changes when the home gives this computer a new one.
  installTurnContextStore(db, () => {
    const pin = readRelayPin(dorkHome);
    return pin ? [pin.relaySecret] : [];
  });
  void sweepExpiredTurnContext();
  const hourly = setInterval(
    () => void sweepExpiredTurnContext(),
    INTERVALS.DAILY_SNAPSHOT_CHECK_MS
  );
  hourly.unref();
  return () => {
    clearInterval(hourly);
    setTurnContextStore(null);
  };
}
