/**
 * Register the space side's starter rows on import, as the Mac's boot does, so
 * a new chat's birth in a test can write who started it. Unregistered, a birth
 * refuses (security S1). The store is re-exported for a test that also wires it.
 */
import {
  cancelChatStart,
  insertChatStart,
  setChatStarterRows,
} from '../../../session/origin/chat-start-birth.js';
import { setChatBirths, startedByStarterRows } from '../session-started-by-store.js';

setChatStarterRows(startedByStarterRows);
setChatBirths({ insert: insertChatStart, cancel: cancelChatStart });

export { SessionStartedByStore, setSessionStartedByStore } from '../session-started-by-store.js';
