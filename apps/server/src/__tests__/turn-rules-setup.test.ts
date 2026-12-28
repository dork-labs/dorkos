/**
 * The test setup loads the turn wiring only for a file that reaches a turn
 * (`setup/turn-rules-setup.ts`). This file reaches none.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  emptySlots,
  loadedModules,
  MARKER,
  needsWiring,
  SLOTS,
  WIRING,
} from './setup/turn-rules-slots.js';

const SRC = path.resolve(import.meta.dirname, '..');

/**
 * The modules a wiring file fills, by the end of their path: those it calls a `set…` or `on…` of,
 * and those filled by each `wire…` or `register…` it calls.
 */
function filledBy(file: string): string[] {
  const code = readFileSync(path.join(SRC, `${file}.ts`), 'utf8');
  const calls = code.matchAll(
    /^\s*(?:\w+ = |const \{ \w+ \} = )?((?:set|on|wire|register)[A-Z]\w*)\(/gm
  );
  const imports = [...code.matchAll(/^import (?:type )?\{([^}]*)\} from '([^']+)';/gm)];
  return [...calls].flatMap(([, name]) => {
    const from = imports.find(([, names]) => new RegExp(`\\b${name}\\b`).test(names!))?.[2];
    if (from === undefined) throw new Error(`${file} calls ${name}, which it does not import.`);
    const module = from.startsWith('.')
      ? path.join(path.dirname(file), from).replace(/\.js$/, '')
      : from.replace('@dorkos/shared/', 'shared/src/');
    return /^(?:wire|register)/.test(name!) ? filledBy(module) : [module];
  });
}

describe('the turn wiring of a test file', () => {
  it('is not loaded for a file that reaches no turn', () => {
    const loaded = loadedModules();
    expect(loaded.some((id) => id.includes('/turn-rules-slots.'))).toBe(true);
    expect(loaded.filter((id) => id.includes('turn-rules-wiring'))).toEqual([]);
  });

  it('knows every module the wiring fills', () => {
    const filled = filledBy(WIRING);
    expect([...new Set(filled)].sort()).toEqual(SLOTS);
  });

  it('is loaded for a file that reaches a turn, or says it will', () => {
    const src = '/repo/apps/server/src/';
    expect(needsWiring([`${src}services/session/session-state-projector.ts`])).toBe(true);
    expect(needsWiring([`${src}${MARKER}.ts`])).toBe(true);
    expect(needsWiring([`${src}lib/logger.ts`])).toBe(false);
  });

  it('names a slot loaded with no wiring, and none once the wiring is there', () => {
    const port = '/repo/packages/shared/src/space-turn-port.ts';
    expect(emptySlots(['/repo/a.ts', port])).toEqual(['shared/src/space-turn-port']);
    expect(emptySlots([port, `/repo/apps/server/src/${WIRING}.ts`])).toEqual([]);
  });
});
