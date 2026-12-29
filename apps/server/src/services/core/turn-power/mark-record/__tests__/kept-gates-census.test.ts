/**
 * Which gates the "Outside text" switch lifts (spec `fewer-asks` §4, D9; `outsider-turn.ts`).
 * Every gate in the refusal census (`mark-refusal-census.test.ts`) is named here on one side:
 *
 * - KEPT: D9's five groups (other agents' schedules or config, setup and extensions folders,
 *   unattended connector writes, outside sends, spending). Each must ask through a kept check, so
 *   a read the switch let through counts as marked for it.
 * - FOLLOWS: every other gate, which follows the switch and must not ask a kept check.
 *
 * A gate the refusal census gains fails here until someone decides which side it is on.
 *
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** `apps/server/src`, from this file's folder. */
const SRC = path.resolve(import.meta.dirname, '../../../../..');

/** A call to a check that counts a read the switch let through as marked. */
const KEPT_CHECK =
  /\b(?:keptGateHolds|keptMarksOf|turnIsClean|turnLetOutsideTextThrough|turnSetupHold)\b/;

/** D9's gates, by file, with the group each belongs to. */
const KEPT: Record<string, string> = {
  'routes/extension-secret-agent-gate.ts': 'extensions folder',
  'routes/relay-adapter-setting-routes.ts': 'setup',
  'routes/tasks-create-http.ts': 'schedules (an agent creating one over HTTP)',
  'routes/tasks-update-http.ts': 'schedules (an agent editing one over HTTP)',
  'startup/agent-tool-reach/task-tool-reach.ts': "other agents' schedules",
  'startup/steps/capability-wiring/turn-usage-wiring.ts': 'spending',
  'services/connectors/spending/spending-port.ts': 'spending',
  'services/tasks/approvals/cross-agent.ts': "other agents' schedules",
  'services/tasks/agent-mode/agent-mode-escalation.ts': 'schedules',
  'services/tasks/credits/credits-work.ts': 'spending',
  'services/core/capabilities/permission-enforcement.ts':
    'outside sends and unattended connector writes',
  'services/core/approvals/agent-raise/agent-raise-cards.ts': 'config',
  'services/core/operator/agent-config.ts': "other agents' config",
  'services/core/operator/agent-file-inputs.ts': 'setup files',
  'routes/mesh-agent-patch-http.ts': 'setup files (an agent’s details, by its id)',
  'services/core/operator/agent-tools/account-tools.ts': 'config (through core-tool-reach)',
  'services/core/operator/agent-chats/max-agent-chats-capability.ts': 'config',
  'services/runtimes/claude-code/folder-settings/agent-extensions-deny.ts': 'extensions folder',
  'services/runtimes/claude-code/folder-settings/dev-link-deny.ts': 'setup folders',
  'services/extensions/builder-tools/create-extension-tool.ts':
    'extensions folder (through builder-tool-reach)',
  'services/rooms/reseat/reseat-capabilities.ts': "another agent's room seat",
  'services/marketplace-mcp/marketplace-capabilities.ts': 'setup (installs)',
  'services/publishing/page-write-capabilities.ts': 'outside sends (through publishing-deps)',
  'startup/steps/permissions/local-browser-outside-turn.ts': 'outside sends (the agent browser)',
  'services/connectors/access/turn-gate.ts': "another agent's access",
  'services/heartbeats/raises/marked-room-raises.ts':
    "outside sends (a beat's raise into a room with someone outside the team)",
  'services/rooms/handoff/seat-stand-in.ts':
    'outside sends (a post for a busy room chat, in a room with someone outside the team)',
  'services/rooms/handoff/room-handoff.ts':
    'outside sends (a hand-off into a room with someone outside the team)',
  'startup/steps/capability-wiring/notify-user-hold.ts':
    "outside sends (relay_notify_user to a chat that is not the owner's own)",
};

/** Where a KEPT gate's check is wired in rather than called in the gate's own file. */
const WIRED_IN: Record<string, string> = {
  'services/core/operator/agent-tools/account-tools.ts':
    'startup/agent-tool-reach/core-tool-reach.ts',
  'services/extensions/builder-tools/create-extension-tool.ts':
    'startup/agent-tool-reach/builder-tool-reach.ts',
  'services/publishing/page-write-capabilities.ts':
    'startup/steps/capability-wiring/publishing-deps.ts',
  'services/rooms/handoff/seat-stand-in.ts': 'services/rooms/handoff/seat-carry.ts',
  'services/rooms/handoff/room-handoff.ts': 'services/rooms/handoff/seat-carry.ts',
  'services/heartbeats/raises/marked-room-raises.ts':
    'startup/steps/capability-wiring/heartbeat-turn-marks.ts',
};

/** Gates that follow the switch, and why each is not D9's. */
const FOLLOWS: Record<string, string> = {
  'services/core/capabilities/tier-enforcement.ts': 'attended cards; outward ones decided above',
  'services/core/prompts/should-ask.ts': 'same-source skip for an attended write',
  'services/memory/memory-capabilities.ts': 'memory edits (the stamp still marks)',
  'services/runtimes/claude-code/tool-gate/never-ask-hook.ts': 'status reads',
  'services/conversations/chat-messages/spin-off/session-start-preflight.ts': 'a spin-off start',
  'services/rooms/room-trigger/aside.ts': 'a room reply',
  'services/todos/todo-promise-capabilities.ts': 'to-do promises',
  'services/todos/todo-capabilities.ts': 'to-dos',
};

/** The gate files the refusal census names, read from its source. */
function censusGates(): string[] {
  const text = readFileSync(path.join(import.meta.dirname, 'mark-refusal-census.test.ts'), 'utf8');
  const gates = text.slice(text.indexOf('const GATES'), text.indexOf('/** Readers that refuse'));
  return [
    ...new Set(
      [...gates.matchAll(/'((?:routes|startup|services)\/[^']+\.ts)':/g)].map((m) => m[1]!)
    ),
  ];
}

const textOf = (file: string): string => readFileSync(path.join(SRC, file), 'utf8');

describe('the gates the Outside text switch never lifts (D9)', () => {
  it('names every gate in the refusal census, kept or following the switch', () => {
    const unnamed = censusGates().filter((file) => !(file in KEPT) && !(file in FOLLOWS));
    expect(unnamed).toEqual([]);
  });

  it('has every kept gate ask a check that counts a read the switch let through', () => {
    const open = Object.keys(KEPT).filter(
      (file) => !KEPT_CHECK.test(textOf(WIRED_IN[file] ?? file))
    );
    expect(open).toEqual([]);
  });

  it('has no gate that follows the switch ask a kept check', () => {
    // Memory asks one only to stamp a note, which holds nothing; its edits follow the switch.
    const STAMP_ONLY = new Set(['services/memory/memory-capabilities.ts']);
    const kept = Object.keys(FOLLOWS).filter(
      (file) => !STAMP_ONLY.has(file) && KEPT_CHECK.test(textOf(file))
    );
    expect(kept).toEqual([]);
  });
});
