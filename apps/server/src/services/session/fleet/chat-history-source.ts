/**
 * Where a carry-over's summary reads the old chat's words from (spec
 * `chat-continues-on-another-runtime` §8): that chat's own runtime's
 * `getMessageHistory`, a read of what is stored, never a turn.
 *
 * Only runtimes proven to give their history back for a summary are read.
 * Each one has a test that builds a summary from its own history after a turn:
 * Claude Code (`carry-over-summary.test.ts`), Codex (`codex-runtime.test.ts`,
 * "the summary's source") and OpenCode (`session-mapper.history.test.ts`). A
 * test server's test-mode runtimes keep their history in memory, which their
 * own conformance run reads back. Any other runtime is offered as unavailable.
 *
 * @module services/session/fleet/chat-history-source
 */
import type { HistoryMessage } from '@dorkos/shared/types';
import type { RuntimeRegistry } from '../../core/runtime-registry.js';
import { claudeCodeFacts } from '../resolution/claude-code-facts.js';

/** The runtimes whose history a summary is proven to read. */
const PROVEN_SOURCES: ReadonlySet<string> = new Set(['claude-code', 'codex', 'opencode']);

/**
 * Whether a summary can be built from a chat on this runtime.
 *
 * @param runtime - The old chat's runtime.
 */
export function summaryReadsHistoryOf(runtime: string): boolean {
  return PROVEN_SOURCES.has(runtime) || runtime === 'test-mode' || runtime.startsWith('test-mode-');
}

/**
 * The old chat's history, oldest first, from its own runtime's store.
 *
 * @param registry - This computer's runtimes, handed in by the caller.
 * @param sessionId - The old chat.
 * @param cwd - The folder it worked in.
 * @throws When its runtime cannot read it (signed out, store gone).
 */
export async function readChatHistory(
  registry: Pick<RuntimeRegistry, 'resolveForSession'>,
  sessionId: string,
  cwd: string
): Promise<HistoryMessage[]> {
  const runtime = await registry.resolveForSession(sessionId);
  const internalId = runtime.getInternalSessionId(sessionId) ?? sessionId;
  return runtime.getMessageHistory(cwd, internalId);
}

/**
 * The old chat's transcript file, for the summary's last line: only Claude
 * Code keeps one a new chat can open; any other runtime gets no pointer.
 *
 * @param runtime - The old chat's runtime.
 * @param cwd - The folder it worked in.
 * @param sessionId - The old chat.
 * @param accountPath - Claude Code's account folder, when known.
 */
export function transcriptPointer(
  runtime: string,
  cwd: string,
  sessionId: string,
  accountPath: string | null = null
): string | null {
  return runtime === 'claude-code'
    ? claudeCodeFacts().transcriptPath(accountPath, cwd, sessionId)
    : null;
}
