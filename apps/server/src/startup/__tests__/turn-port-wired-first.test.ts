/**
 * W9 part 2 (DOR-5296): the chat stop and the relay's stop and answer have no
 * runtime fallback for a boot that has not wired the turn port yet, because
 * start-up wires the port's pieces before anything that calls them can run.
 * This reads the boot order from the start-up code itself:
 *
 * - `wireCoreStores` hands the chat stop in (`wireTurnUsage`) before
 *   `startSessionServices` builds the chat message service that calls it.
 * - `mountCoreRoutes` hands the relay its pieces (`wireSessionRelayStep`),
 *   stop and answer among them, before the server listens; the relay dials
 *   only after that (`keepSessionRelayUp`, once listening), and its request
 *   server reads them on every request.
 *
 * What each does without its wiring (fail closed, no runtime asked) is proved
 * beside it: `turn-usage-wiring.test.ts` and `session-relay/__tests__/live-deps.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../..');
const read = (file: string): string => fs.readFileSync(path.join(SRC, file), 'utf8');

/** Where `needle` first appears in `source`; fails when it does not. */
function at(source: string, needle: string): number {
  const index = source.indexOf(needle);
  expect(index, needle).toBeGreaterThanOrEqual(0);
  return index;
}

describe('start-up wires the turn port before its callers can run', () => {
  const boot = read('index.ts');

  it('hands the chat stop in before the chat message service exists', () => {
    expect(read('startup/steps/core-stores.ts')).toContain('wireTurnUsage();');
    expect(read('startup/steps/session-services.ts')).toContain('wireChatMessaging(');
    expect(read('startup/compose/computer.ts')).toContain('return wireSessionServices(');
    expect(at(boot, 'await wireCoreStores(')).toBeLessThan(
      at(boot, 'computer.startSessionServices(')
    );
  });

  it('hands the relay its stop and answer before the server listens, and dials after', () => {
    const views = read('startup/space-views.ts');
    expect(views).toMatch(/stopTurn: \(sessionId, runtime\) => stopChatTurn\(/u);
    expect(views).toContain('answerTurn: answerChatTurn');
    expect(read('startup/steps/core-routes.ts')).toContain('wireSessionRelayStep(');
    expect(read('startup/steps/after-listen.ts')).toContain('keepSessionRelayUp();');
    expect(at(boot, 'mountCoreRoutes(refs')).toBeLessThan(at(boot, 'startMainListener('));
    expect(at(boot, 'startMainListener(')).toBeLessThan(at(boot, 'await startAfterListen('));
  });
});
