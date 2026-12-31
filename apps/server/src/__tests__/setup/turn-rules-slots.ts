/**
 * Which test files need the turn wiring (`turn-rules-wiring.ts`): those that loaded a module it
 * fills, or that say they will (`reaches-a-turn.ts`). Read by `turn-rules-setup.ts`, and kept
 * complete by `../turn-rules-setup.test.ts`.
 */

/** Every module the wiring hands something to, by the end of its path. */
export const SLOTS = [
  'services/core/runtime-seam/attach-turn-rules',
  'services/core/turn-power/chain-origin/origin-records',
  'services/core/turn-power/running-turn-marks',
  'services/core/turn-power/turn-start-marks',
  'services/runtimes/shared/policy/turn-chosen-mode',
  'services/runtimes/shared/policy/turn-marks-held',
  'services/session/session-state-projector',
  'services/session/turn-identity/durable-rekey',
  'shared/src/account-projects',
  'shared/src/early-file-checks',
  'shared/src/space-turn-port',
];

/** The wiring itself, by the end of its path. */
export const WIRING = '__tests__/setup/turn-rules-wiring';

/** What a file that loads a slot only during a test imports, by the end of its path. */
export const MARKER = '__tests__/setup/reaches-a-turn';

const among = (loaded: string[], names: string[]) =>
  names.filter((name) => loaded.some((file) => file.includes(`/${name}.`)));

/** The modules this test file has loaded so far, as Vitest's own runner lists them. */
export function loadedModules(): string[] {
  const worker = (
    globalThis as {
      __vitest_worker__?: { evaluatedModules?: { idToModuleMap?: Map<string, unknown> } };
    }
  ).__vitest_worker__;
  const modules = worker?.evaluatedModules?.idToModuleMap;
  // A Vitest upgrade that moves the list must be seen, not leave every file unwired.
  if (!modules) throw new Error('The test setup cannot read which modules Vitest loaded.');
  // A shared module is the same slot whether Vitest took its source or its build.
  return [...modules.keys()].map((id) => id.replace('/shared/dist/', '/shared/src/'));
}

/**
 * Whether a test file needs the wiring, by what it has loaded when its tests start.
 *
 * @param loaded - The modules the file has loaded.
 */
export function needsWiring(loaded: string[]): boolean {
  return among(loaded, [...SLOTS, MARKER]).length > 0;
}

/**
 * The slots a test file loaded with nothing to fill them.
 *
 * @param loaded - The modules the file has loaded.
 */
export function emptySlots(loaded: string[]): string[] {
  return among(loaded, [WIRING]).length > 0 ? [] : among(loaded, SLOTS);
}
