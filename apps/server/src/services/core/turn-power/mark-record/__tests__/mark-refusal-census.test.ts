/**
 * The census of the gates a mark holds (spec `fewer-asks` §5.3): every file that reads a turn's
 * mark is named here, either as a gate, with the file that writes its `turn.mark_refused` or
 * `turn.mark_card` row, or as a reader that refuses nothing, with why. A file that starts reading
 * the mark fails this test until someone decides which it is, so a new gate cannot refuse with no
 * row. Its model is the reader census next door (`mark-source-census.test.ts`).
 *
 * @vitest-environment node
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** `apps/server/src`, from this file's folder. */
const SRC = path.resolve(import.meta.dirname, '../../../../..');

/** Where the mark is kept, carried and decided: none of it refuses anything itself. */
const MARK_HOME = 'services/core/turn-power/';

/**
 * A read of whether a turn is marked, or has read outside words: a call to one of the checks, or
 * the mark itself read off a record.
 */
const READS_MARK =
  /\b(?:turnReadOutsideWords|marksHold|outsideWordsHold|ceilingHoldsForOutsider|chatReadOutsideWords|roomTurnReadOutsideWords|ownExtensionsHeldByMark|readsOutsiderWords|keptGateHolds|keptMarksOf|turnIsClean|chatCarriesOutsideWords|turnIsMarked|turnChatReadOutsideWords|turnSetupHold|chatIsMarkedNow)\(|\.outsider === true|\bmarks\.outsider\b|\.readOutsideWords\b/;

/** The recorders: the helper itself, and what a gate was handed or wraps it in. */
const RECORDERS =
  'recordMarkRefused|reportMarkRefused|recordMarkCard|recordHeldFolderRefusal|recordSeatMarkDecline|recordBrowserMarkRefusal|recordSpendMarkRefusal|recordMarkedCeiling|refusedMarked|markedTurnFor|withMarkCard';

/**
 * Whether a file calls a recorder: a call, never the recorder's own definition (`function x(`),
 * a type (`typeof x`), or an import or export of its name.
 */
function writesRow(text: string): boolean {
  const call = new RegExp(`(^|[^\\w])(${RECORDERS})(\\?\\.)?\\(`, 'gm');
  for (const match of text.matchAll(call)) {
    const before = text.slice(Math.max(0, match.index - 12), match.index + match[1]!.length);
    if (!/function\s+$/.test(before)) return true;
  }
  return false;
}

/** Each gate, and the file that writes its row (itself, unless it hands the refusal on). */
const GATES: Record<string, string> = {
  'routes/extension-secret-agent-gate.ts': 'routes/extension-secret-agent-gate.ts',
  'routes/relay-adapter-setting-routes.ts': 'routes/relay-adapter-setting-routes.ts',
  'startup/agent-tool-reach/task-tool-reach.ts': 'startup/agent-tool-reach/task-tool-reach.ts',
  'startup/steps/capability-wiring/turn-usage-wiring.ts':
    'startup/steps/capability-wiring/turn-usage-wiring.ts',
  'services/connectors/spending/spending-port.ts': 'services/connectors/spending/spend-gate.ts',
  'services/tasks/approvals/cross-agent.ts': 'services/tasks/approvals/cross-agent.ts',
  'services/tasks/agent-mode/agent-mode-escalation.ts':
    'services/tasks/agent-mode/agent-mode-escalation.ts',
  'services/tasks/credits/credits-work.ts': 'services/tasks/credits/credits-work.ts',
  // Cards: the tier gate writes the asked row, and the settle funnel the answer.
  'services/core/capabilities/permission-enforcement.ts':
    'services/core/capabilities/tier-enforcement.ts',
  'services/core/capabilities/tier-enforcement.ts':
    'services/core/capabilities/tier-enforcement.ts',
  'services/core/prompts/should-ask.ts': 'services/core/capabilities/tier-enforcement.ts',
  'services/core/approvals/agent-raise/agent-raise-cards.ts':
    'services/core/approvals/agent-raise/agent-raise-cards.ts',
  'services/core/operator/agent-config.ts': 'services/core/operator/agent-config.ts',
  'services/core/operator/agent-file-inputs.ts': 'services/core/operator/agent-file-inputs.ts',
  // A change its card could not show whole writes the row here. The words an agent runs on are
  // refused, and written, by `agent-file-inputs.ts`. Whatever else it stops, a yes never saves.
  'routes/mesh-agent-patch-http.ts': 'routes/mesh-agent-patch-http.ts',
  'services/core/operator/agent-tools/account-tools.ts':
    'services/core/operator/agent-tools/account-tools.ts',
  'services/core/operator/agent-chats/max-agent-chats-capability.ts':
    'services/core/operator/agent-chats/max-agent-chats-capability.ts',
  'services/memory/memory-capabilities.ts': 'services/memory/memory-capabilities.ts',
  'services/runtimes/claude-code/tool-gate/never-ask-hook.ts':
    'services/runtimes/claude-code/tool-gate/never-ask-hook.ts',
  // Folder holds: every runtime's refused call is written through one writer.
  'services/runtimes/claude-code/folder-settings/agent-extensions-deny.ts':
    'services/runtimes/claude-code/audit-tool-hooks.ts',
  'services/runtimes/claude-code/folder-settings/dev-link-deny.ts':
    'services/runtimes/claude-code/audit-tool-hooks.ts',
  'services/extensions/builder-tools/create-extension-tool.ts':
    'services/extensions/builder-tools/create-extension-tool.ts',
  'services/conversations/chat-messages/spin-off/session-start-preflight.ts':
    'services/conversations/chat-messages/spin-off/session-start-preflight.ts',
  // A room chat's reply from a marked turn is declined where every decline's reason is decided.
  'services/rooms/room-trigger/aside.ts': 'services/rooms/handoff/decline-reason.ts',
  'services/rooms/reseat/reseat-capabilities.ts': 'services/rooms/reseat/reseat-capabilities.ts',
  'services/todos/todo-promise-capabilities.ts': 'services/todos/todo-promise-capabilities.ts',
  // A standing yes a marked turn may not spend: the card it raises instead is the mark's.
  'services/marketplace-mcp/marketplace-capabilities.ts':
    'services/marketplace-mcp/marketplace-capabilities.ts',
  'services/rooms/handoff/seat-stand-in.ts': 'services/rooms/handoff/seat-stand-in.ts',
  // A marked beat's room raise: read and recorded through the port startup fills.
  'services/heartbeats/raises/marked-room-raises.ts':
    'startup/steps/capability-wiring/heartbeat-turn-marks.ts',
  'services/todos/todo-capabilities.ts': 'services/todos/todo-capabilities.ts',
  'services/publishing/page-write-capabilities.ts':
    'services/publishing/page-write-capabilities.ts',
  // A marked note whose check is gone, or found another chat: refused at the send.
  'startup/steps/capability-wiring/notify-user-hold.ts':
    'startup/steps/capability-wiring/notify-user-hold.ts',
  'startup/steps/permissions/local-browser-outside-turn.ts':
    'services/session/local-browser/handoff-guards/outside-turn-reason.ts',
};

/** A gate that reads the mark through a check it was handed, so no read above finds it. */
const OTHER_GATES = ['services/connectors/access/turn-gate.ts'];

/** Readers that refuse nothing, and why. */
const NOT_GATES: Record<string, string> = {
  'services/core/capabilities/approval-card/card-sentence.ts':
    'adds the outside-words note to a card’s sentence; nothing is refused',
  'services/core/prompts/app-row-decision.ts':
    'whether a saved Allowed counts; when it doesn’t, the permission gate decides and writes the row',
  'startup/runtimes/turn-rules-wiring.ts':
    'puts the marks in the turn’s rules object, for the gates that read it',
  'services/runtimes/claude-code/messaging/launch-resolver.ts':
    'launches a marked turn without its folder grants; no call is refused',
  'startup/runtimes/setup-observation.ts': 'passes the hold to the own-folder setup decision',
  'startup/steps/capability-wiring/publishing-deps.ts': 'wiring: hands publishing its checks',
  'startup/agent-tool-reach/session-start.ts': 'wiring: hands spin-off starts their checks',
  'startup/agent-tool-reach/core-tool-reach.ts': 'wiring: hands the core tools their checks',
  'startup/agent-tool-reach/builder-tool-reach.ts': 'wiring: hands create_extension its checks',
  'routes/tasks-create-http.ts': 'a marked create waits for a person; nothing is refused',
  'routes/tasks-update-http.ts': 'a marked edit waits for a person; nothing is refused',
  'services/connectors/execution/managed-turn-marks.ts': 'maps marks for the managed contract',
  'services/publishing/page-access.ts': 'stamps the mark on a version’s provenance',
  'services/tasks/agent-tools/task-tool-parts.ts': 'computes the caller’s marks for the tools',
  'services/tasks/agent-tools/task-tool-cross-agent.ts': 'a marked edit waits for a person',
  'services/tasks/lifecycle/create-task.ts': 'a marked create waits for a person',
  'services/tasks/approvals/marked-schedules.ts': 'stores the marks and waits for a person',
  'services/core/permissions/existing-chats-raise.ts': 'computes whether an opening was marked',
  'services/core/permissions/chat-launch-marks.ts': 'computes a room launch’s marks',
  'services/core/operator/config-write.ts': 'stamps the mark on the config row',
  'services/core/operator/outside-words/outside-words-turn.ts': 'the check two gates ask',
  'routes/agents.ts': 'a marked agent’s new agent is made, only not recorded as owner-made',
  'services/core/operator/agent-tools/create-agent-tool.ts':
    'a marked turn’s new agent is made, only not recorded as owner-made',
  'services/heartbeats/beat-cycle.ts': 'carries a beat’s marks into its launch',
  'services/runtimes/claude-code/turn-permission.ts': 'the hold predicate the hooks ask',
  'services/runtimes/claude-code/messaging/launch/message-origin.ts':
    'labels a marked turn’s words as not the owner’s for the runtime; nothing is refused',
  'services/runtimes/shared/policy/turn-marks-held.ts': 'the checks the runtimes’ gates ask',
  'services/runtimes/claude-code/sessions/dispatch/model-response.ts':
    'labels words that join a marked chat as not the owner’s; nothing is refused',
  'startup/agent-tool-reach/background-calls.ts':
    'names the mark on a background call’s audit line',
  'services/session/turn-port/turn-rules/holder.ts': 'keeps the marks and hands them out',
  'services/runtimes/claude-code/sessions/slot-wait/warm-pool-options.ts':
    'orders the line for a free program: a marked turn waits its place, and still runs',
  'services/conversations/chat-messages/chat-message-ceiling.ts':
    'a message waits for the turn to end instead of joining it; it is still delivered',
  'services/conversations/chat-messages/report-back/durable-report-back.ts':
    'stamps outside words on a report',
  'services/conversations/chat-messages/spin-off/facts.ts': 'computes what a start carries',
  'services/rooms/handoff/seat-carry.ts': 'carries the drafting chat’s marks',
  'services/rooms/messages/room-entry-writer.ts': 'carries the mark onto the room row',
  'services/todos/todo-turn-power.ts': 'carries a to-do turn’s marks',
  'services/todos/todo-source.ts': 'names where a to-do’s source message came from',
  'startup/wire-tools/wire-tools-server.ts': 'keeps the caller’s marks on the call',
  'startup/wire-tools/marks-first.ts':
    'has an answer wait for the marks its words brought; the call already ran',
  'startup/agent-tool-reach/wire-tool-call.ts':
    'carries an ended remote turn’s marks onto its helper’s call',
  'startup/agent-tool-reach/in-session-call.ts': 'computes per-call facts from the marks',
  'services/publishing/page-share-capabilities.ts': 'stamps the mark on the share row',
  'services/publishing/page-view.ts': 'computes whether a page marks its readers',
  'services/tasks/task-scheduler-service.ts': 'carries a run’s marks into its launch',
  'services/tasks/notices/refused-schedule-turn.ts':
    'carries the marks into the turn about a refused schedule; nothing is refused',
  'services/tasks/agent-tools/task-tool-mode.ts': 'a marked task never vouches for itself',
  'services/heartbeats/beat-launch.ts': 'carries a beat’s marks into its launch',
  'services/rooms/handoff/handoff-admission.ts': 'writes the mark into the hand-off',
  'services/rooms/limits/turn-ceiling.ts': 'computes whether a room turn carries outside words',
  'services/todos/todo-authority.ts': 'whether a to-do carries outside words; callers decide',
  'services/relay/relay-turns/port-runtime.ts': 'carries the marks into the turn',
  'services/runs/turn-levels/run-marks.ts': 'whether a run’s stored marks carry the mark',
  'services/runs/remote-runs/run-bounds.ts':
    'stores and merges a remote run’s marks; ones it cannot read count as marked',
  'services/core/hub-relay/rules-copy/remote-run-rules.ts':
    'puts a remote run’s marks in its rules copy, only ever adding',
  'startup/computers/remote-rules-restore.ts':
    'puts a remote run’s stored marks back in its rules copy after a restart',
  'startup/computers/remote-turn-end.ts': 'carries a remote run’s marks into its background copy',
  'startup/computers/remote-mark-feed.ts':
    'puts a mark the home’s stores take on a remote run and in its rules copy',
  'startup/computers/remote-chat-marks.ts':
    'keeps a remote turn’s marks on its chat’s row, and the key limit beside them',
  'startup/computers/remote-clean-turn.ts':
    'whether a clean start on another computer ends the chat’s read mark',
  'startup/computers/renames/rename-remote.ts':
    'carries a chat’s marks to the new id its computer gave it; no agent’s call is refused',
  'services/core/session-relay/wire-clients/live-rules.ts':
    'tells a running turn’s chat whether its rules copy is marked; an added mark stops nothing',
  'startup/records/task-run-holds.ts':
    'whether a schedule run’s own turns ended marked; reads mark',
  'services/session/message-dispatcher.ts':
    'a marked steer waits for the turn to end instead of joining it; it is still delivered',
  'services/session/launch/dispatch-options.ts': 'merges the carried marks into dispatch',
  'services/session/launch/launch-session.ts': 'carries the marks into the launch',
  'services/session/message-dispatcher/held-to-default.ts': 'whether a marked steer may join',
  'services/session/message-dispatcher/carried-limits.ts': 'stores the mark on the queue row',
  'services/session/message-dispatcher/launch.ts': 'carries the mark onto the launched turn',
  'services/session/message-dispatcher/owner-send.ts': 'a marked send is never the owner’s own',
  'services/session/message-dispatcher/pause-hold.ts': 'lowers a held row to the default',
  'services/session/message-dispatcher/state.ts':
    'tells the seam whether anything beside a carried hold marks a launch',
};

/**
 * Gates a mark holds that write no row yet, each named in the pull request's Left out, so a new
 * one still fails the census.
 */
const LEFT_OUT: Record<string, string> = {
  'services/tasks/agent-mode/agent-mode-decision.ts':
    'a mode card the mark raises: marking it as the mark’s would change the card’s words',
  'routes/task-approval-request.ts':
    'a person approving a marked task is asked to confirm; no agent turn is refused',
};

/** Every source file under `apps/server/src`, by its path from there. */
function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path.relative(SRC, full)] : [];
  });
}

/** A file's text, by its path from `apps/server/src`. */
const textOf = (file: string): string => readFileSync(path.join(SRC, file), 'utf8');

describe('every gate a mark holds writes a row', () => {
  const readers = sourceFiles()
    .filter((file) => !file.startsWith(MARK_HOME))
    .filter((file) => READS_MARK.test(textOf(file)));

  it('names every file that reads a turn’s mark, as a gate or as a reader that refuses nothing', () => {
    const unnamed = readers.filter(
      (file) => !(file in GATES) && !(file in NOT_GATES) && !(file in LEFT_OUT)
    );
    expect(unnamed).toEqual([]);
    expect(readers.length).toBeGreaterThan(40);
  });

  it('keeps no name for a file that no longer reads the mark', () => {
    const named = [...Object.keys(GATES), ...Object.keys(NOT_GATES), ...Object.keys(LEFT_OUT)];
    const stale = named.filter((file) => !readers.includes(file));
    expect(stale).toEqual([]);
  });

  it('finds a row written for every gate', () => {
    const silent = [...Object.values(GATES), ...OTHER_GATES].filter(
      (file) => !writesRow(textOf(file))
    );
    expect(silent).toEqual([]);
  });
});
