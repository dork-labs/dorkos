/**
 * A chat's latest turn, recorded through the real turn-level seam: for tests of the turns DorkOS
 * starts on its own in a chat, which must run no stronger than that turn (`ceilingForCarryOn`).
 */
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { recordTurnLevels } from '../turn-levels.js';
import { ceilingCarrying } from '../turn-marks.js';

/** The teammate whose room turn started the chain: a made-up room and author. */
export const TEAMMATE = [{ roomId: 'room-ops', authorId: 'author-priya' }];

/** The ceiling a turn in that teammate's chain runs under: their limit and meter. */
export const TEAMMATE_LIMIT: TurnPermissionCeiling = ceilingCarrying({ teammate: TEAMMATE })!;

/**
 * Record that the chat's latest turn ran under a ceiling; with none, a free turn of the owner's.
 *
 * @param sessionId - The chat.
 * @param ceiling - The ceiling the turn ran under, such as {@link TEAMMATE_LIMIT}.
 */
export async function ranUnder(sessionId: string, ceiling?: TurnPermissionCeiling): Promise<void> {
  const seam = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage() {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  const opts = ceiling === undefined ? undefined : { permissionCeiling: ceiling };
  for await (const _event of seam.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}
