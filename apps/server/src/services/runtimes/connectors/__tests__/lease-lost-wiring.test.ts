/**
 * Codex and OpenCode end a turn's tools when its lease is lost, never only log (spec
 * `computer-side-starts-alone` §5.1, C10-5d; Security's R3). The handler itself is proved in
 * `startup/agent-tool-reach/__tests__/loopback-hold.test.ts` (a lost lease ends the hold, per
 * runtime); this pins that each runtime hands the lease supervisor exactly that handler.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const runtimes = fileURLToPath(new URL('../../', import.meta.url));

describe('the lease-lost handler each runtime wires', () => {
  it.each(['codex/codex-runtime.ts', 'opencode/opencode-runtime.ts'])(
    '%s passes its tool turn’s leaseLost, and nothing else',
    (file) => {
      const text = readFileSync(runtimes + file, 'utf8');
      const handlers = [...text.matchAll(/onLost:\s*([^,\n]+)/g)].map((m) => m[1]!.trim());
      expect(handlers).toEqual(['toolTurn.leaseLost']);
    }
  );
});
