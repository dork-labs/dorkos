/**
 * Hand the chat stamps the run record's watcher fence lookup (spec
 * `one-wake-and-watchers` §8.4): a wake's message reads "Wake from <App>" only
 * where its fence's nonce matches a fire of a watch of that chat. Wired here,
 * at boot, because the conversations domain may not import the run record.
 *
 * @module startup/steps/capability-wiring/wake-fences
 */
import { setWakeFenceLookup } from '../../../services/conversations/chat-messages/prompt-source.js';
import { appNameIn, type WakeView } from '../../../services/runs/wakes/wake-view.js';
import { chatKeyOf } from '../../../services/session/turn-port/index.js';

/**
 * Set the fence lookup over the run record's wake view.
 *
 * @param view - The run record's wake view.
 */
export function wireWakeFences(view: WakeView): void {
  setWakeFenceLookup((sessionIds, nonces) => {
    const keys = [...new Set(sessionIds.map((id) => chatKeyOf(id)))];
    const byExtension = view.appsByNonce(keys, nonces);
    return new Map([...byExtension].map(([nonce, id]) => [nonce, appNameIn(view, id)]));
  });
}
