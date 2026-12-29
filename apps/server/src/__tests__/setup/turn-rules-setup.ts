/**
 * A server test file whose imports reach a turn starts with the rules object wired as boot wires
 * it (`turn-rules-wiring.ts`, which calls boot's own `wireTurnRules`). A file that reaches none
 * loads no wiring, which pulls in much of the server and took over a second a file.
 *
 * A file reaches a turn when it loaded a module the wiring fills (`turn-rules-slots.ts`). One that
 * loads such a module only later, inside a test, would find it empty, where a turn is refused. So
 * that file fails at its end and says what to import, and never passes on a refusal by accident.
 *
 * Loaded in a `beforeAll`, after the test file's own imports and mocks, never at setup time:
 * the wiring reaches the builder and holder, whose imports a test may mock, and a copy loaded
 * before those mocks would change what the test sees.
 */
import { afterAll, beforeAll } from 'vitest';
import { emptySlots, loadedModules, MARKER, needsWiring } from './turn-rules-slots.js';

let wired = false;

beforeAll(async () => {
  if (!needsWiring(loadedModules())) return;
  wired = true;
  try {
    await import('./turn-rules-wiring.js');
  } catch {
    // A file whose mock of a low module (`node:fs`, say) cannot load the builder runs no turn;
    // a turn it did send would be refused for want of wiring, so nothing passes by this.
  }
  // A cold load of the wiring on a busy runner can outlast Vitest's default 10 s for a hook.
}, 30_000);

afterAll(() => {
  const late = wired ? [] : emptySlots(loadedModules());
  if (late.length === 0) return;
  throw new Error(
    `This file loaded ${late.join(', ')} during a test, with no turn wiring. ` +
      `Import apps/server/src/${MARKER}.js at the top of the file.`
  );
});
