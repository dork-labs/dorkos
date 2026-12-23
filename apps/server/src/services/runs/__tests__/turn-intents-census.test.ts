/**
 * W9 (DOR-5296, spec `space-computer-contract` §16): every stop, answer and
 * command intent goes through the turn port's space face. This census counts,
 * file by file, every server file that still calls a runtime's stop, answer or
 * command-intent method itself, outside the runtimes. A new caller fails here,
 * because a stop or answer sent to a runtime directly silently does nothing
 * for a chat on another computer (O14). A caller W9 moves must lower its
 * entry, so the gain cannot be spent again. Never add or raise an entry.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * A runtime's stop, answer and command-intent methods, called on anything, and
 * a call of `answerAtRuntime` (`lib/computer/answer-at-runtime.ts`), which asks
 * a runtime's answer methods for its caller. Its own definition is not a call.
 */
const DIRECT =
  /\.(interruptQuery|stopTask|approveTool|submitAnswers|submitElicitation|executeCommandIntent)\(|(?<!function )\banswerAtRuntime\(/gu;

/** The runtimes themselves, and tests: never counted. */
const SKIPPED = /(^|\/)(__tests__|services\/runtimes)\/|\.(test|spec)\.ts$/u;

/**
 * Space-side callers W9 moves onto the space face. Each entry may only fall.
 * `stop` exists today; `answer`, `stop(runId, by, backgroundWorkId)` and
 * `commandIntent` on the start request are W9's to add (spec §17.1 items 1 and 4).
 */
const TO_MOVE: Record<string, number> = {
  // The web Stop's and a linked Mac's approval's runtime fallbacks, before
  // start-up wires the port's stop and answer in.
  'services/core/session-relay/live-deps.ts': 2,
  // A chat message's stop, before start-up wires the port's stop in.
  'services/conversations/chat-messages/sending/recorded-stop.ts': 1,
};

/**
 * The space face's own fallbacks: a chat's stop and answer ask the caller's
 * runtime only for a turn the port did not start, which has nothing on the
 * computer face to ask (§3.6 item 3). Space side, so not computer code; they
 * stay until no turn starts outside the port.
 */
const SPACE_FALLBACKS: Record<string, number> = {
  'services/runs/intents/stop-chat-turn.ts': 1,
  'services/runs/intents/answer-chat-turn.ts': 1,
  // A task no run of the chat registered came from a turn the port did not start.
  'services/runs/intents/stop-chat-task.ts': 1,
};

/**
 * The computer side: the code behind the computer face, which is where a
 * runtime is meant to be asked. These stay.
 */
const COMPUTER_SIDE: Record<string, number> = {
  // The one mapping from an answer to a runtime's answer methods, and the computer face's answer.
  'lib/computer/answer-at-runtime.ts': 3,
  'services/session/turn-port/intents/answer-run-turn.ts': 1,
  // The computer face's stop of one background item of a run (`turn.stop { runId, backgroundWorkId }`).
  'services/session/turn-port/intents/stop-run-task.ts': 1,
  'services/session/turn-port/room-launch.ts': 1,
  'services/session/message-dispatcher/turn-deps.ts': 5,
  'services/session/runtime-turns/runtime-turn.ts': 1,
  'services/session/trigger-turn.ts': 1,
  // The dispatcher's one path for an intent, reached from the route only through
  // the computer face (`intents/command-intent-launch.ts`) since W9: its run and
  // its stall watchdog's stop.
  'services/session/trigger-command-intent.ts': 2,
  // A decorator at the registry's one registration seam (`decorate-runtime.ts`):
  // it is the runtime, as every caller on this computer holds it, answering a
  // Stop for a send still waiting on its tools. It calls no runtime around a port.
  'services/core/runtime-seam/wait-for-turn-tools.ts': 1,
  // Two more decorators at that seam, each the runtime as this computer holds it,
  // and neither wraps a forwarding runtime (W9 part 2): the pause hold's
  // `executeCommandIntent`, and the empty-turn report noting a stop on its way in.
  // A pause's own stops go through the port (`stopChatTurn`, in `agent-pause.ts`).
  'services/mesh/pause/hold-paused-turns.ts': 1,
  'services/core/runtime-seam/report-empty-turns.ts': 1,
};

/** Every non-test server file, relative to `src`. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [path.relative(SRC, full)] : [];
  });
}

/** Each counted file's direct calls, measured now. */
function measure(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of sourceFiles(SRC)) {
    if (SKIPPED.test(file)) continue;
    const found = readFileSync(path.join(SRC, file), 'utf8').match(DIRECT)?.length ?? 0;
    if (found > 0) counts[file] = found;
  }
  return counts;
}

describe('stops, answers and command intents reach a runtime only from known places', () => {
  it('no file calls a runtime directly beyond its entry, and no entry is stale', () => {
    expect(measure()).toEqual({ ...TO_MOVE, ...SPACE_FALLBACKS, ...COMPUTER_SIDE });
  });

  it('counts a direct call wherever it is written', () => {
    const line = 'await runtime.interruptQuery(id); deps.approveTool(id, t, true);';
    expect(line.match(DIRECT)).toHaveLength(2);
  });

  it('counts a call of answerAtRuntime, never its definition', () => {
    const source =
      'export function answerAtRuntime(r, s, i, a) {}\nreturn answerAtRuntime(runtime, id, tc, answer);';
    expect(source.match(DIRECT)).toEqual(['answerAtRuntime(']);
  });
});
