/**
 * Where a schedule's runs find an agent on another computer, and what they save
 * of a chat whose first turn runs there (spec `space-computer-contract` §9; step W20).
 *
 * @module startup/computers/moved-chats/run-chats-elsewhere
 */
import { sessionMetadata } from '@dorkos/db';
import { withSessionBirthWrite } from '../../../services/core/runtime-seam/session-birth-write.js';
import type { RunsElsewhere } from '../../../services/tasks/session/run-session-store.js';
import { agentComputerNow } from '../remote-hand-over.js';

/** {@link RunsElsewhere} from this home's own records. */
export const runChatsElsewhere: RunsElsewhere = {
  computerOf: agentComputerNow,
  recordChat(db, sessionId, agentPath, birth) {
    const context = birth && { ...birth, elsewhere: true as const };
    withSessionBirthWrite(db, sessionId, context, (tx, insertBirth) => {
      tx.insert(sessionMetadata)
        .values({
          sessionId,
          agentPath: agentPath ?? null,
          launchOrigin: 'schedule',
          createdAt: new Date().toISOString(),
          ...insertBirth,
        })
        .run();
    });
  },
};
