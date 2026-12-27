/**
 * A chat's latest turn, recorded through the real turn-level seam: for tests of the turns DorkOS
 * starts on its own in a chat, which must run no stronger than that turn (`ceilingForCarryOn`).
 */
import type {
  AgentRuntime,
  MessageOpts,
  TurnPermissionCeiling,
} from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { boundCarryOnsAtLaunch } from '../carry-on-ceiling.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../turn-levels.js';
import { ceilingCarrying } from '../turn-marks.js';

/** The ceiling a turn in a teammate's chain runs under (a made-up room and author): their limit and meter. */
export const TEAMMATE_LIMIT: TurnPermissionCeiling = ceilingCarrying({
  teammate: [{ roomId: 'room-ops', authorId: 'author-priya' }],
})!;

/**
 * Record that the chat's latest turn ran under a ceiling; with none, a free turn of the owner's.
 *
 * @param sessionId - The chat.
 * @param ceiling - The ceiling the turn ran under, such as {@link TEAMMATE_LIMIT}.
 */
export async function ranUnder(sessionId: string, ceiling?: TurnPermissionCeiling): Promise<void> {
  await ranWith(sessionId, ceiling === undefined ? undefined : { permissionCeiling: ceiling });
}

/** What a turn that carries on one {@link readUnderLimit} recorded starts with: its limit and its mark. */
export const LIMITED_AND_MARKED = {
  permissionCeiling: { asks: 'when-risky', reach: 'edit' },
  carriedMarks: { outsider: true },
  continues: true,
} as const;

/**
 * Record that the chat's latest turn ran under a limit and read outside words midway.
 *
 * @param sessionId - The chat.
 */
export async function readUnderLimit(sessionId: string): Promise<void> {
  await ranUnder(sessionId, LIMITED_AND_MARKED.permissionCeiling);
  markRunningTurnOutsider(sessionId);
}

/**
 * Record that the chat's latest turn was started with these options.
 *
 * @param sessionId - The chat, set to Full autonomy.
 * @param opts - The options, such as the bound of a turn DorkOS started on its own.
 */
export async function ranWith(sessionId: string, opts?: MessageOpts): Promise<void> {
  const seam = boundCarryOnsAtLaunch(
    recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage() {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => 'bypassPermissions'
    )
  );
  for await (const _event of seam.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
}
