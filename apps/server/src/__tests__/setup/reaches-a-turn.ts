/**
 * Import this in a test file that loads the server's turn code only during a test, after a mock or
 * a `vi.resetModules()`. The test setup (`turn-rules-setup.ts`) then wires turns before that file's
 * first test, as it does by itself for a file whose own imports reach a turn.
 */
export {};
