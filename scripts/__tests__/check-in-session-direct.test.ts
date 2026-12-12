/**
 * The in-session direct-call ratchet (`scripts/in-session-direct/check-in-session-direct.ts`,
 * spec `computer-side-starts-alone` §5.1, C11-2b): it counts the calls that skip the tools
 * port by reason, and its numbers may only fall.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BASELINE_PATH,
  compare,
  countCalls,
  lowered,
  measure,
} from '../in-session-direct/check-in-session-direct.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Time allowed for the case that reads every server file. */
const SCAN_TIMEOUT_MS = 30_000;

describe('countCalls', () => {
  it('counts each call by its literal reason, and flags every other use of the name', () => {
    const text = [
      "import { directInSessionCall } from './in-session-tool-set.js';",
      'export function directInSessionCall(reason: string) { return reason; }',
      "directInSessionCall('no-live-run', set);",
      'directInSessionCall(`no-live-run`, set);',
      "directInSessionCall('no-registered-agent');",
      'directInSessionCall(why);',
      "// directInSessionCall('in-a-comment')",
      "other.directInSessionCall('a-method');",
      'const skip = directInSessionCall;',
      "import { directInSessionCall as quiet } from './in-session-tool-set.js';",
    ].join('\n');
    expect(countCalls('a.ts', text)).toEqual({
      reasons: { 'no-live-run': 2, 'no-registered-agent': 1 },
      unnamed: [6, 8, 9, 10],
      escaped: [],
    });
  });

  it('flags a direct-path invoker used outside its allowed files, and not inside them', () => {
    const text = [
      "import { invokeInSessionCapability } from './in-session-call.js';",
      "import { inSessionCapabilityTools as tools } from './in-session-tools.js';",
      'invokeInSessionCapability(registry, cap, input, how, signal);',
      'inSessionCapabilityTools(registry).call(name, args);',
      'const run = deps.invokeInSessionCapability;',
    ].join('\n');
    expect(countCalls('apps/server/src/elsewhere.ts', text).escaped).toEqual([2, 3, 4, 5]);
    const allowed = 'apps/server/src/startup/agent-tool-reach/registry-tool-source.ts';
    expect(countCalls(allowed, text).escaped).toEqual([2, 4]);
  });
});

describe('compare and lowered', () => {
  it('reports growth, a new reason and a drop the baseline has not locked in, and lowers only', () => {
    const baseline = { a: 2, gone: 1, b: 3 };
    const counts = { a: 3, b: 1, c: 1 };
    expect(compare(counts, baseline)).toEqual([
      { kind: 'grew', key: 'a', count: 3, baseline: 2 },
      { kind: 'stale', key: 'b', count: 1, baseline: 3 },
      { kind: 'new', key: 'c', count: 1 },
      { kind: 'stale', key: 'gone', baseline: 1 },
    ]);
    expect(lowered(counts, baseline)).toEqual({ a: 2, b: 1 });
  });
});

describe('the committed baseline', () => {
  it(
    'matches the server source exactly',
    () => {
      const { reasons, unnamed, escaped } = measure(ROOT);
      const baseline = JSON.parse(readFileSync(join(ROOT, BASELINE_PATH), 'utf8')) as {
        reasons: Record<string, number>;
      };
      expect(unnamed).toEqual([]);
      expect(escaped).toEqual([]);
      expect(reasons).toEqual(baseline.reasons);
    },
    SCAN_TIMEOUT_MS
  );
});
