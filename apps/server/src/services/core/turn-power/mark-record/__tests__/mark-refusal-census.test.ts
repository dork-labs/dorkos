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

/** A call that reads whether a turn is marked, or has read outside words. */
const READS_MARK =
  /\b(?:turnReadOutsideWords|marksHold|outsideWordsHold|ceilingHoldsForOutsider|chatReadOutsideWords|roomTurnReadOutsideWords|ownExtensionsHeldByMark|readsOutsiderWords)\(/;

/** A call that writes a refusal or card row, directly or through the helper a gate was handed. */
const WRITES_ROW =
  /\b(?:recordMarkRefused|recordMarkCard|recordHeldFolderRefusal|recordSeatMarkDecline|recordBrowserMarkRefusal|recordSpendMarkRefusal|recordMarkedCeiling|refusedMarked|markedTurnFor)\??\.?\(/;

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
  'services/session/local-browser/outside-turn.ts':
    'services/session/local-browser/handoff-guards/outside-turn-reason.ts',
};

/**
 * Gates that read the mark another way (a carried record, an injected check), named so their
 * rows are checked too.
 */
const OTHER_GATES = [
  'services/rooms/handoff/seat-stand-in.ts',
  'services/todos/todo-capabilities.ts',
  'services/publishing/page-write-capabilities.ts',
  'services/connectors/access/turn-gate.ts',
];

/** Readers that refuse nothing, and why. */
const NOT_GATES: Record<string, string> = {
  'startup/runtimes/setup-observation.ts': 'passes the hold to the own-folder setup decision',
  'startup/steps/capability-wiring/publishing-deps.ts': 'wiring: hands publishing its checks',
  'startup/agent-tool-reach/session-start.ts': 'wiring: hands spin-off starts their checks',
  'startup/agent-tool-reach/core-tool-reach.ts': 'wiring: hands the core tools their checks',
  'startup/agent-tool-reach/builder-tool-reach.ts': 'wiring: hands create_extension its checks',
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
  'services/heartbeats/beat-cycle.ts': 'carries a beat’s marks into its launch',
  'services/marketplace-mcp/marketplace-capabilities.ts':
    'drops a standing yes; the install’s card is held and recorded at the tier gate',
  'services/runtimes/claude-code/turn-permission.ts': 'the hold predicate the hooks ask',
  'services/runtimes/claude-code/folder-settings/own-folder-open.ts': 'own-folder setup decision',
  'services/runtimes/claude-code/messaging/launch-resolver.ts':
    'leaves extra folders out of a marked launch; nothing is refused',
  'services/conversations/chat-messages/chat-message-ceiling.ts':
    'a message waits for the turn to end instead of joining it; it is still delivered',
  'services/conversations/chat-messages/report-back/durable-report-back.ts':
    'stamps outside words on a report',
  'services/conversations/chat-messages/spin-off/facts.ts': 'computes what a start carries',
  'services/rooms/handoff/seat-carry.ts': 'carries the drafting chat’s marks',
  'services/rooms/messages/room-entry-writer.ts': 'carries the mark onto the room row',
  'services/todos/todo-turn-power.ts': 'carries a to-do turn’s marks',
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
    const unnamed = readers.filter((file) => !(file in GATES) && !(file in NOT_GATES));
    expect(unnamed).toEqual([]);
    expect(readers.length).toBeGreaterThan(40);
  });

  it('keeps no name for a file that no longer reads the mark', () => {
    const stale = [...Object.keys(GATES), ...Object.keys(NOT_GATES)].filter(
      (file) => !readers.includes(file)
    );
    expect(stale).toEqual([]);
  });

  it('finds a row written for every gate', () => {
    const silent = [...Object.values(GATES), ...OTHER_GATES].filter(
      (file) => !WRITES_ROW.test(textOf(file))
    );
    expect(silent).toEqual([]);
  });
});
