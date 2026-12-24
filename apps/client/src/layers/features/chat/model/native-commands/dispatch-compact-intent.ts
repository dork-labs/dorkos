/**
 * Shared dispatch for the runtime-fulfilled `compact` command intent (DOR-109).
 * Both surfaces that can fire `/compact` — the slash-command send funnel
 * ({@link import('./use-native-commands').useNativeCommands}) and the
 * proactive compaction chip
 * ({@link import('../status/use-compaction-chip').useCompactionChip}, DOR-112)
 * — call through here so a failed dispatch always shows the exact same toast,
 * never two copies that can drift apart. Lives alongside the native-commands
 * submodule (rather than loose in `chat/model/`) since that's the intent's
 * original home from DOR-109; the compaction chip reaches in via this
 * submodule's public `index.ts`.
 *
 * @module features/chat/model/native-commands/dispatch-compact-intent
 */
import { toast } from 'sonner';
import type { Transport } from '@dorkos/shared/transport';

/**
 * The refusals whose own sentence says why the summary could not start: a
 * paused agent, an account that is out, a full or still-starting computer.
 * The server writes each for a person, so the toast shows it under the headline.
 */
const SAYS_WHY = new Set(['agent_paused', 'conflict', 'temporarily_unavailable']);

/**
 * Fire the `compact` intent and toast on failure.
 *
 * Trigger-only (202): the compaction itself is delivered out-of-band over the
 * durable `/events` stream (a `compact_boundary`), never through this
 * promise's resolution. Callers that need to reflect an in-flight state
 * should track the session's existing streaming signal, not invent new stream
 * handling around this call.
 *
 * @param transport - The active Transport.
 * @param sessionId - Target session id.
 * @param instructions - Optional trailing instructions to forward (e.g. the
 *   remainder of `/compact <instructions>`); omitted for a plain chip click.
 * @returns `true` when the 202 trigger was accepted; `false` when it failed —
 *   a toast has already been shown in that case, so callers only need the
 *   result to decide whether to re-enable their own affordance.
 */
export async function dispatchCompactIntent(
  transport: Transport,
  sessionId: string,
  instructions?: string
): Promise<boolean> {
  try {
    await transport.runCommandIntent(sessionId, 'compact', instructions);
    return true;
  } catch (err) {
    const { code, message } = err as { code?: string; message?: string };
    if (code === 'session_locked') {
      toast.error('Your agent is busy. Try again in a moment.');
    } else if (code !== undefined && SAYS_WHY.has(code) && message) {
      // The authored line is the headline; the server's reason is under it (DOR-1755).
      toast.error('Couldn’t compact the chat.', { description: message });
    } else {
      toast.error('Couldn’t compact the chat.');
    }
    return false;
  }
}
