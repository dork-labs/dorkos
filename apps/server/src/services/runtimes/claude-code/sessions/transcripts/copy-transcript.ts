/**
 * Copying a chat's transcript with the Claude SDK, and deleting a copy that cannot be kept.
 *
 * @module services/runtimes/claude-code/sessions/transcripts/copy-transcript
 */
import { deleteSession, forkSession } from '@anthropic-ai/claude-agent-sdk';
import type { ForkSessionOpts } from '@dorkos/shared/agent-runtime';
import { keepCopy } from '../../../shared/keep-copy.js';

/**
 * Copy a transcript, then hand the copy's id to `opts.onCopied`. When that throws, the copy is
 * deleted and the error is thrown on. Run it with the source chat's account pinned
 * (`withClaudeConfigDir`): neither SDK call takes a config folder.
 *
 * @param sessionId - The transcript to copy, by Claude's own id.
 * @param dir - The project folder it is kept for.
 * @param opts - How much to copy, the title, and what to do once the copy exists.
 */
export async function copyTranscript(
  sessionId: string,
  dir: string,
  opts: ForkSessionOpts = {}
): Promise<{ sessionId: string }> {
  const { upToMessageId, title, onCopied } = opts;
  const copy = await forkSession(sessionId, { dir, upToMessageId, title });
  await keepCopy(copy.sessionId, onCopied, () => deleteSession(copy.sessionId, { dir }));
  return copy;
}
