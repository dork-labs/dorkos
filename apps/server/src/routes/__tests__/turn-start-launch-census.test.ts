/**
 * Census (W9, DOR-5296, Security S1): every route that starts a turn runs it
 * under the trust its caller carries, read by `httpLaunchOf` (the network hold
 * DOR-3037, an agent's marks DOR-3644, the Direct chat bound DOR-3088). A
 * route that builds a turn start without it would run a caller from the
 * network, or a marked agent, as the person.
 *
 * A route file starts a turn when it calls the turn port's hand-over or start,
 * or a route helper that does. Each must call `httpLaunchOf(` itself, or be a
 * helper below that is handed the launch its caller read; and every caller of
 * such a helper must call `httpLaunchOf(`. A new starter that reads no launch
 * fails here, as does a stale entry.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROUTES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Route helpers that hand over a start whose launch their caller read, each by
 * the name its callers call it.
 */
const HANDED_A_LAUNCH: Record<string, string> = {
  // Takes the message's `launch` (`ReturnType<typeof httpLaunchOf>`) as a field.
  'session-chat-box.ts': 'handOverChatBox',
  // Takes the start its handler built from `httpLaunchOf`.
  'session-command-intent-handover.ts': 'handOverIntent',
};

/** A call that hands a turn over: the port's own, or a route helper's. */
const START_CALL = new RegExp(
  `\\b(?:turns\\??\\.(?:handOver|start)|${Object.values(HANDED_A_LAUNCH).join('|')})\\(`,
  'u'
);

/** A call of the one reader of a caller's launch. */
const READS_LAUNCH = /\bhttpLaunchOf\(/u;

/** Every non-test route file, relative to `routes`. */
function routeFiles(dir = ROUTES): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : routeFiles(full);
    return entry.name.endsWith('.ts') ? [path.relative(ROUTES, full)] : [];
  });
}

/** The route files that start a turn, each with whether it reads a launch itself. */
function starters(): Record<string, boolean> {
  const found: Record<string, boolean> = {};
  for (const file of routeFiles()) {
    const source = readFileSync(path.join(ROUTES, file), 'utf8');
    if (START_CALL.test(source)) found[file] = READS_LAUNCH.test(source);
  }
  return found;
}

describe('every route that starts a turn reads its caller’s launch', () => {
  it('each starter calls httpLaunchOf, or is a helper handed the launch', () => {
    expect(starters()).toEqual({
      'session-send-message.ts': true,
      'session-command-intent-handler.ts': true,
      'session-chat-box.ts': false,
      'session-command-intent-handover.ts': false,
    });
  });

  it.each(Object.entries(HANDED_A_LAUNCH))(
    'every caller of %s reads the launch it hands over',
    (helper, name) => {
      const call = new RegExp(`\\b${name}\\(`, 'u');
      const callers = routeFiles().filter(
        (file) => file !== helper && call.test(readFileSync(path.join(ROUTES, file), 'utf8'))
      );
      expect(callers.length).toBeGreaterThan(0);
      for (const file of callers) {
        expect(READS_LAUNCH.test(readFileSync(path.join(ROUTES, file), 'utf8')), file).toBe(true);
      }
    }
  );

  it('reads a start wherever it is written, and a launch only where it is called', () => {
    expect(START_CALL.test('answered = turns.handOver(start);')).toBe(true);
    expect(START_CALL.test('await turns?.start(request)')).toBe(true);
    expect(START_CALL.test('(await handOverIntent(c, turns, start, runtime))')).toBe(true);
    expect(READS_LAUNCH.test('launch: ReturnType<typeof httpLaunchOf>;')).toBe(false);
  });
});
