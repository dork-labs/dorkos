/**
 * Every place that decides something by naming a turn origin's kind (W9,
 * DOR-5296): a direct test (`origin.kind === 'interactive'`, `case 'room':`)
 * or a quoted kind in a list. A new origin, or a new check of an old one, is a
 * trust decision that each of these makes on its own, so a new site fails
 * here until somebody adds it on purpose and Security reads it. An entry that
 * falls must be lowered, so the gain is not spent again. No behaviour is
 * checked: this is the baseline of where those decisions live.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TURN_ORIGIN_KINDS } from '@dorkos/shared/turn-port';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHARED = path.resolve(SERVER, '../../../packages/shared/src');

/** Kinds that are also everyday words; a bare quote of these is not counted. */
const COMMON = new Set(['room', 'schedule', 'resume', 'heartbeat']);

const KINDS = TURN_ORIGIN_KINDS.join('|');
const QUOTED = TURN_ORIGIN_KINDS.filter((kind) => !COMMON.has(kind)).join('|');

/**
 * A direct test of an origin's kind: on anything named `origin` or `originKind` (a queue
 * row's own copy, which session code reads for want of the run) for every kind,
 * on a bare `kind` or a `case` only for the kinds no other word shares.
 */
const DIRECT_TEST = new RegExp(
  `origin(?:Kind|\\??\\.kind)?\\s*[!=]==\\s*'(?:${KINDS})'|kind\\s*[!=]==\\s*'(?:${QUOTED})'|case '(?:${QUOTED})':`,
  'gu'
);
/** A kind quoted alone on a line: a member of a list or set. */
const LISTED = new RegExp(`^\\s*'(?:${QUOTED})',?\\s*$`, 'gmu');

const SKIPPED = /(^|\/)__tests__\/|\.(test|spec|d)\.ts$|\.fixture\.ts$/u;

/** Every non-test `.ts` file under `dir`, relative to `base`. */
function sourceFiles(dir: string, base: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full, base);
    return entry.name.endsWith('.ts') ? [path.relative(base, full)] : [];
  });
}

/** Each file's origin-kind sites, keyed `server/...` or `shared/...`. */
function measure(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [label, root] of [
    ['server', SERVER],
    ['shared', SHARED],
  ] as const) {
    for (const file of sourceFiles(root, root)) {
      if (SKIPPED.test(file)) continue;
      const text = readFileSync(path.join(root, file), 'utf8');
      const found = (text.match(DIRECT_TEST)?.length ?? 0) + (text.match(LISTED)?.length ?? 0);
      if (found > 0) counts[`${label}/${file}`] = found;
    }
  }
  return counts;
}

/** The baseline, measured 2026-12-22. Lower an entry when a site goes; never raise or add one. */
const BASELINE: Record<string, number> = {
  'server/lib/telemetry-events/product-events.ts': 6,
  'server/routes/session-chat-box.ts': 1,
  'server/services/connectors/access/turn-gate.ts': 12,
  'server/services/conversations/chat-messages/chat-started-turns.ts': 1,
  'server/services/conversations/chat-messages/chat-target.ts': 8,
  // Send now never takes a direct send's row into the running turn (DOR-5319, §18.1 item 7).
  'server/services/conversations/chat-messages/queued/queued-chat-actions.ts': 1,
  'server/services/conversations/chat-messages/sending/chat-message-birth.ts': 1,
  'server/services/conversations/chat-messages/sending/chat-seat-target.ts': 2,
  'server/services/conversations/chat-messages/sending/chat-turn-hand-over.ts': 1,
  'server/services/conversations/chat-messages/sending/direct-chat-opening.ts': 1,
  'server/services/conversations/chat-messages/spin-off/prepared-start-storage.ts': 1,
  'server/services/core/permissions/chat-launch-marks.ts': 5,
  'server/services/core/permissions/existing-chats-raise.ts': 5,
  'server/services/core/runtime-seam/bind-session-write.ts': 25,
  'server/services/core/runtime-seam/session-birth-write.ts': 2,
  // A spin-off's start record (fewer asks item 12, Security PASS on #6163): an `agent-launch`
  // chat with no readable record reads as possibly cleared, so its reads fail closed.
  'server/services/core/runtime-seam/session-metadata-columns.ts': 2,
  'server/services/core/runtime-seam/spin-off-start.ts': 1,
  'server/services/core/session-relay/relay-serves.ts': 16,
  'server/services/core/turn-power/mark-record/ever-outside.ts': 2,
  'server/services/heartbeats/raises/cut-beat.ts': 1, // only holds back a restart's carry-on
  'server/services/notifications/emitters/run-lifecycle.ts': 2,
  'server/services/record/audit/session-visibility.ts': 1,
  'server/services/rooms/handoff/handoff-presentation.ts': 4,
  'server/services/runs/admission.ts': 9,
  'server/services/runs/effects/handlers/follow-moved-chat.ts': 1,
  'server/services/runs/effects/handlers/start-handover.ts': 1,
  // A room's waiting turn is asked again, never parked: its next build moves its seat (W20).
  'server/services/runs/effects/handlers/start-remote.ts': 1,
  // + a program's direct send with no key record gets it, which lowers and raises nothing.
  'server/services/runs/effects/handlers/start-turn.ts': 2,
  'server/services/runs/effects/move-waiting-run.ts': 1,
  'server/services/runs/effects/start-turns.ts': 3,
  'server/services/runs/effects/todo-wake.ts': 2,
  'server/services/runs/effects/turn-notices.ts': 2, // a schedule's run, and a refused schedule's turn
  'server/services/runs/extension-start/intents.ts': 7,
  'server/services/runs/hand-over-now.ts': 1,
  'server/services/runs/index.ts': 1,
  'server/services/runs/intents/start-door.ts': 1, // the room-only check, moved from turn-port.ts
  'server/services/runs/recovery/decide-restart.ts': 2,
  'server/services/runs/recovery/run-recovery.ts': 4,
  // Another chat's words are never a person's to reword, as on this Mac (W18).
  'server/services/runs/remote-runs/remote-row-changes.ts': 1,
  // Which room turns are side turns: those end when their chat is busy, and never wait (W20).
  'server/services/runs/remote-runs/room-turns/sent-now.ts': 1,
  'server/services/runs/room-line.ts': 1,
  'server/services/runs/run-queries.ts': 1,
  'server/services/runs/schedule-cap.ts': 1,
  // + a person's direct send refused for a paused agent (DOR-5319, spec `send-to-an-agent`
  // §18.1 item 8).
  'server/services/runs/turn-port.ts': 5,
  'server/services/runs/wakes/wake-delivery.ts': 1,
  'server/services/runs/web-chat-cap.ts': 1,
  'server/services/runtimes/claude-code/sdk/server-failure-witness.ts': 1,
  // A refused schedule's turn has no person waiting, so it queues for a slot as an agent's does.
  'server/services/runtimes/claude-code/sessions/slot-wait/warm-pool-options.ts': 1,
  'server/services/session/fleet/limit-state.ts': 5,
  'server/services/session/launch/launch-session.ts': 7,
  'server/services/session/launch/protected-launch.ts': 1,
  // A bounded interactive Codex helper request needs a separate protected turn (DOR-2519).
  'server/services/session/message-dispatcher/held-to-default.ts': 1,
  // A drain join never starts from a direct send's row, nor takes one in (DOR-5319, §18.1 item 7).
  'server/services/session/message-dispatcher/join-chat-rows.ts': 2,
  'server/services/session/message-dispatcher/slot-hold.ts': 4,
  'server/startup/steps/permissions/local-browser-outside-turn.ts': 3,
  'server/services/session/origin/turn-origin.ts': 51, // + wordsFromOrigin (Security 12-23/24), wordsFromSender, turnStarterForOrigin
  'server/services/session/package-commands/package-command-turn.ts': 1,
  'server/services/session/turn-port/chat-box-launch.ts': 2,
  'server/services/session/turn-port/chat-message-launch.ts': 2,
  'server/services/session/turn-port/computer-turn-port.ts': 11,
  'server/services/session/turn-port/extension-start.ts': 1,
  // There before DOR-5319 taught the census to read `originKind`.
  'server/services/session/turn-port/follow-moved-chat.ts': 1,
  'server/services/session/turn-port/launch-reads.ts': 2, // + wakeOnlyBounds, main's O14 wake rule
  'server/services/session/turn-port/room-launch.ts': 1,
  'server/services/tasks/agent-mode/agent-mode-run-origin.ts': 1,
  'server/startup/agent-tool-reach/background-calls.ts': 1,
  'server/startup/computers/agent-run-starts.ts': 2,
  // A scheduled run whose task file changed, or can't be read, keeps no agent on its chat (W20).
  'server/startup/computers/moved-chats/first-start.ts': 1,
  'server/startup/computers/remote-chat-marks.ts': 1, // a room's new turn takes its marks from its posts
  'server/startup/computers/remote-clean-start.ts': 2, // moved from remote-clean-turn.ts
  'shared/turn-chat-box.ts': 2,
  'shared/turn-command-intent.ts': 7, // wordsWaitInComposer, moved from turn-port.ts
  'shared/turn-origin-marks.ts': 16,
  'shared/turn-origin.ts': 16,
  'shared/turn-port.ts': 16,
};

describe('origin-kind trust sites', () => {
  it('match the baseline: no new site, and no stale entry', () => {
    expect(measure()).toEqual(BASELINE);
  });

  it('counts a direct test, a case label and a listed kind', () => {
    const sample =
      "if (origin.kind === 'interactive') x();\nswitch (k) { case 'agent-dm': }\n  'chat-message',\nkind === 'room';\nrow.originKind !== 'direct-send';\n";
    expect((sample.match(DIRECT_TEST)?.length ?? 0) + (sample.match(LISTED)?.length ?? 0)).toBe(4);
  });
});
