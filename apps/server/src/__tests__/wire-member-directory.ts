/**
 * Fill the member directory's slot for a test file, as boot does (spec
 * `member-checks` G4). The member directory is a fail-closed port: an empty slot
 * answers every caller "not a member", so a room call refuses. Startup fills it in
 * production; a test that reaches the rooms' caller functions without booting a
 * server imports this, for its side effect, the way `wire-test-facts.ts` wires the
 * agent facts port. It runs after the file's own `vi.mock`s (which vitest hoists),
 * so a mocked owner is the one the directory reads.
 *
 * It is imported where a test already builds its world: a shared room harness,
 * test app or route harness, so the test files themselves stay untouched. Only a
 * file that builds none imports it directly. A file that resets its modules
 * (`vi.resetModules()`) gets a fresh port with an empty slot; its fixture,
 * imported again after the reset, wires the fresh one.
 *
 * No production file may import this (`startup/__tests__/member-directory-wiring.test.ts`).
 *
 * @module __tests__/wire-member-directory
 */
import { wireMemberDirectory } from '../startup/member-directory.js';

wireMemberDirectory();
