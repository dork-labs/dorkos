/**
 * This computer's chat inventory for one folder, summarized by its registered
 * runtimes: what `get_session_count` reads, on the kit's computer side and on
 * the external `/mcp` server's home-only path alike.
 *
 * @module startup/steps/capability-wiring/chat-inventory
 */
import type { RuntimeRegistry } from '../../../services/core/runtime-registry.js';
import { aggregateSessionList } from '../../../services/session/catalog/aggregate-session-list.js';

/**
 * Each registered runtime's chat count in a folder.
 *
 * @param runtimes - The runtime registry, read per call.
 */
export function chatInventoryOf(runtimes: () => RuntimeRegistry) {
  return {
    listSessions(projectDir: string) {
      // Keep the listing owner even when it returns zero rows or loses an account.
      // Session contents and raw listing errors stay on this side of the tool port.
      return Promise.all(
        runtimes()
          .listRuntimes()
          .map(async (runtime) => {
            try {
              const { sessions, warnings } = await aggregateSessionList({
                runtimes: [runtime],
                projectDir,
              });
              return { runtime: runtime.type, count: sessions.length, complete: !warnings.length };
            } catch {
              return { runtime: runtime.type, count: 0, complete: false };
            }
          })
      );
    },
  };
}
