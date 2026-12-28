/**
 * Every server test file starts with the rules object wired as boot wires it
 * (`turn-rules-wiring.ts`, which calls boot's own `wireTurnRules`).
 *
 * Loaded in a `beforeAll`, after the test file's own imports and mocks, never at setup time:
 * the wiring reaches the builder and holder, whose imports a test may mock, and a copy loaded
 * before those mocks would change what the test sees.
 */
import { beforeAll } from 'vitest';

beforeAll(async () => {
  try {
    await import('./turn-rules-wiring.js');
  } catch {
    // A file whose mock of a low module (`node:fs`, say) cannot load the builder runs no turn;
    // a turn it did send would be refused for want of wiring, so nothing passes by this.
  }
  // A cold load of the wiring on a busy runner can outlast Vitest's default 10 s for a hook.
}, 30_000);
