/** File approvals use the change list from the current turn's ApplyPatch item. */
import { z } from 'zod';
import { PATCH_TOOL_NAME } from '../../event-mapper.js';
import { allowsFileApproval } from '../../policy/protected-profile.js';
import { heldEditNotice, heldRefusalReason } from '../../../claude-code/audit-tool-hooks.js';
import { touchesHeldFolder } from '../../policy/held-folders.js';
import type { MappedServerRequest, ReplyPlan, ServerRequestTurnView } from '../server-requests.js';

const target = z.string().min(1);
const changeList = z.object({
  changes: z
    .array(
      z.object({
        path: target,
        kind: z.object({ type: z.enum(['add', 'delete', 'update']), move_path: target.nullish() }),
      })
    )
    .nonempty(),
});

/** Only the concrete edit in a current file item can be approved. */
export function fileChangeApproval(
  params: Record<string, unknown>,
  turn: ServerRequestTurnView,
  interactionId: string,
  decisionReplies: (sessionScoped: boolean) => ReplyPlan
): MappedServerRequest {
  const { itemId, grantRoot, reason } = params;
  // Codex 0.163.0 (core/src/tools/approvals.rs) caches each path only on the
  // initial ask. A grantRoot would authorize a subtree this item cannot describe.
  const sessionScoped = reason == null;
  const replies = decisionReplies(sessionScoped);
  const refused = {
    refuse: replies.deny,
    why: 'This file change has protected or unknown targets',
    notice: 'DorkOS declined this edit because it couldn’t confirm access to every file.',
  };
  if (grantRoot != null) {
    return {
      refuse: replies.deny,
      why: 'File approval requested a folder grant',
      notice: 'DorkOS declined access to the whole folder. Ask Codex to edit individual files.',
    };
  }
  const roots = turn.fileRoots;
  if (!roots || typeof itemId !== 'string' || !itemId) return refused;
  const input = turn.inputOf(itemId, PATCH_TOOL_NAME);
  if (!input) return refused;
  const paths: string[] = [];
  try {
    const { changes } = changeList.parse(JSON.parse(input));
    for (const { path, kind } of changes) {
      paths.push(path);
      if (kind.move_path) paths.push(kind.move_path);
    }
  } catch {
    return refused;
  }
  if (!allowsFileApproval(roots, paths)) return refused;
  // A held turn may not change a folder whose code runs with no click (DOR-5023); no turn gets a
  // session-wide yes there, since a later one may be held.
  const held = turn.heldWrites && touchesHeldFolder(roots.cwd, paths, turn.heldWrites.folders);
  const heldRefusal = (): string | undefined => {
    const heldBy = held ? turn.heldWrites!.holdNow() : undefined;
    if (!heldBy) return undefined;
    turn.heldWrites!.record(
      { toolCallId: itemId, toolName: PATCH_TOOL_NAME, input },
      heldRefusalReason(heldBy)
    );
    return heldEditNotice(heldBy);
  };
  const heldNotice = heldRefusal();
  if (heldNotice)
    return { refuse: replies.deny, why: 'A held turn edits a held folder', notice: heldNotice };
  const offerSession = sessionScoped && !held;
  return {
    kind: 'approval',
    interactionId,
    toolName: PATCH_TOOL_NAME,
    card: {
      type: 'approval_required',
      data: {
        toolName: PATCH_TOOL_NAME,
        input,
        inputComplete: true,
        ...(typeof reason === 'string' && reason ? { decisionReason: reason } : {}),
        hasSuggestions: offerSession,
        ...(offerSession
          ? { alwaysAllowScope: 'session', alwaysAllowAdds: ['more edits to these files'] }
          : {}),
      },
    },
    replies: {
      ...(offerSession ? replies : decisionReplies(false)),
      approvalRefusal: () => {
        if (turn.inputOf(itemId, PATCH_TOOL_NAME) !== input)
          return 'The edit changed or ended. DorkOS declined it.';
        if (!allowsFileApproval(roots, paths)) return refused.notice;
        return heldRefusal();
      },
    },
  };
}
