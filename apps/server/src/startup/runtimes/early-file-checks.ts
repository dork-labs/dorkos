/**
 * This computer's early file checks (DOR-4060, spec `computer-side-starts-alone`
 * C23b): one fixed list, handed to `@dorkos/shared/early-file-checks` by every
 * boot that runs turns, the computer entry's included.
 *
 * The handlers ask the same rules again before they read or copy a byte
 * (`readOwnFile`, `readCanvasFileText`, `controlUi`, the launch's place check).
 * This is the answer that comes first, so nobody is asked to approve a leak.
 *
 * @module startup/runtimes/early-file-checks
 */
import path from 'node:path';
import { canvasSourcePath } from '@dorkos/shared/canvas-source-key';
import { setEarlyFileChecks, type EarlyFileChecks } from '@dorkos/shared/early-file-checks';
import { UiCommandSchema } from '@dorkos/shared/schemas';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { canvasSourceRefusal } from '../../services/core/protected-paths/canvas-file-access.js';
import { protectedSourceRefusal } from '../../services/core/protected-paths/protected-file-guard.js';
import { uiTurnFacts } from '../../services/session/browser-seat/ui-turn-facts.js';
import {
  isProtectedLaunchFolder,
  PROTECTED_FOLDER_MESSAGE,
} from '../../services/session/launch/launch-caller.js';

/** A field off an unknown input, or `undefined`. */
function field(input: unknown, name: string): unknown {
  return typeof input === 'object' && input !== null
    ? (input as Record<string, unknown>)[name]
    : undefined;
}

const onThisComputer: EarlyFileChecks = {
  // The caller's own folder is the verified agent's, never one the arguments name.
  session_start: (input, caller) => {
    const cwd = field(input, 'cwd');
    return typeof cwd === 'string' &&
      path.isAbsolute(cwd) &&
      isProtectedLaunchFolder(cwd, caller.agentPath)
      ? PROTECTED_FOLDER_MESSAGE
      : null;
  },
  'ui.control': (input, caller) => {
    const parsed = UiCommandSchema.safeParse(input);
    if (!parsed.success) return null;
    // The folder `controlUi` resolves a relative path in: the room turn's, else the session's.
    const roomCwd =
      caller.sessionId === undefined ? undefined : uiTurnFacts.read(caller.sessionId).roomTurn?.cwd;
    return canvasSourceRefusal(parsed.data, roomCwd ?? caller.cwd)?.message ?? null;
  },
  'ui.read_canvas_document': (input, caller) => {
    const documentId = field(input, 'documentId');
    if (caller.sessionId === undefined || typeof documentId !== 'string') return null;
    const document = spaceTurns().canvas.documentOf(caller.sessionId, documentId);
    const source = document ? canvasSourcePath(document.content) : null;
    if (!document || source === null || document.folder === null) return null;
    return protectedSourceRefusal(source, document.folder)?.message ?? null;
  },
  'rooms.post': (input, caller) => {
    const attachments = field(input, 'attachments');
    if (!Array.isArray(attachments) || caller.cwd === undefined) return null;
    for (const named of attachments) {
      if (typeof named !== 'string') continue;
      const refused = protectedSourceRefusal(named, caller.cwd);
      if (refused) return refused.message;
    }
    return null;
  },
};

/** Hand this computer's checks in. Calling it again hands in the same ones. */
export function registerEarlyFileChecks(): void {
  setEarlyFileChecks(onThisComputer);
}
