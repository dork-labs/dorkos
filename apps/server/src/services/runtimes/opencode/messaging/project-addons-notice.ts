/**
 * Once-per-chat notices for OpenCode project add-ons and helpers (DOR-4404, DOR-4405).
 *
 * The shared sidecar loads no project's config or code (DOR-4394), and nothing
 * should be lost silently. So the first turn of a chat whose project has
 * plugins, tools or MCP servers of its own says how many DorkOS kept off. The
 * event carries counts only, from DorkOS's own count of what it withheld
 * (`withheld-project-addons.ts`), never any text the project wrote.
 *
 * Once per chat, across restarts: a chat whose durable record already holds
 * the notice is not told again. The in-memory record saves that read on every
 * later turn.
 *
 * @module services/runtimes/opencode/messaging/project-addons-notice
 */
import type { StreamEvent } from '@dorkos/shared/types';
import { getSessionEventStore } from '../../../session/session-state-projector.js';
import { withheldProjectAddons } from './withheld-project-addons.js';

type NoticeKind = 'project_addons_off' | 'opencode_helpers_off';

const told = new Map<string, Set<NoticeKind>>();
const TOLD_KEPT = 1_000;

function* oncePerChat(
  sessionId: string,
  kind: NoticeKind,
  notice: () => StreamEvent | undefined
): Generator<StreamEvent> {
  const seen = told.get(sessionId) ?? new Set<NoticeKind>();
  if (seen.has(kind)) return;
  let event: StreamEvent | undefined;
  try {
    for (const { event } of getSessionEventStore()?.readOpenCodeNotices(sessionId) ?? []) {
      seen.add(event.type);
    }
    if (!seen.has(kind)) event = notice();
  } catch {
    // A failed record or folder read costs only the notice.
    return;
  }
  if (event) seen.add(kind);
  if (seen.size) told.set(sessionId, seen);
  if (told.size > TOLD_KEPT) told.delete(told.keys().next().value!);
  if (event) yield event;
}

/** Report withheld project add-ons once, using only counts from the session's own folder. */
export function* projectAddonsNotice(sessionId: string, directory: string): Generator<StreamEvent> {
  yield* oncePerChat(sessionId, 'project_addons_off', () => {
    const counts = withheldProjectAddons(directory);
    return counts && { type: 'project_addons_off', data: counts };
  });
}

/** Explain an accepted prompt's verified helper restriction once, without any project data. */
export function* helpersOffNotice(sessionId: string): Generator<StreamEvent> {
  yield* oncePerChat(sessionId, 'opencode_helpers_off', () => ({
    type: 'opencode_helpers_off',
    data: {},
  }));
}

/**
 * Forget the notices seen in memory for tests.
 *
 * @internal Exported for testing.
 */
export function resetProjectAddonsNotice(): void {
  told.clear();
}
