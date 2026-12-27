/**
 * Keeps `COLD_START_TIMEOUT_MS` and `itColdStart` to the tests that really boot cold. Startup
 * code and its test compositions may use them; anything else must be named here with the reason,
 * so the long limit can't spread to tests that should stay fast.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../', import.meta.url));

/** Startup tests boot the runtimes or the test server by nature. */
const ALLOWED_FOLDER = 'startup/';

/** Tests outside `startup/` that boot cold in their body, each with why. */
const ALLOWED_FILES: Record<string, string> = {
  // Each boots the in-process test server.
  '__tests__/harness-boot-claude-code-facts.test.ts': 'in-process server boot',
  '__tests__/harness-boot-room-wiring.test.ts': 'in-process server boot',
  '__tests__/harness-boot-turn-start-hooks.test.ts': 'fresh module graph and server boot',
  // Each boot, run for real from a fresh module graph.
  '__tests__/boots-run-a-turn.test.ts': 'harness and computer entry boots',
  // A fresh module graph per test, and the computer entry started from it.
  '__tests__/computer-entry-space-ports.test.ts': 'fresh module graph and computer entry',
  // A fresh module graph per test, and the test runtime loaded cold.
  'services/rooms/__tests__/room-handoff.test.ts': 'fresh module graph and test runtime',
};

const SELF = '__tests__/cold-start-guard.test.ts';

/** Every test file under `src` but this one, as a path relative to it. */
function testFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split('\\').join('/'))
    .filter((file) => file.endsWith('.test.ts') && file !== SELF);
}

describe('the cold-start time limit', () => {
  it('is used only by startup tests and the named files', () => {
    // Purpose: fails when a test outside the allowed set takes the 30s limit.
    const users = testFiles().filter((file) =>
      /\b(COLD_START_TIMEOUT_MS|itColdStart)\b/u.test(readFileSync(`${SRC}${file}`, 'utf8'))
    );
    const strays = users.filter(
      (file) => !file.startsWith(ALLOWED_FOLDER) && !(file in ALLOWED_FILES)
    );
    expect(strays).toEqual([]);
    // Purpose: fails when a named file stops using it, so the list can't go stale.
    expect(Object.keys(ALLOWED_FILES).filter((file) => !users.includes(file))).toEqual([]);
  });
});
