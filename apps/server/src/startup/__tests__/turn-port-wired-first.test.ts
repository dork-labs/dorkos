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
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../..');
const read = (file: string): string => fs.readFileSync(path.join(SRC, file), 'utf8');

/** The body of the function a file declares under `name`, as written; fails when there is none. */
function bodyOf(file: string, name: string): string {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  let body: string | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && node.body) {
      body = node.body.getText(source);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(body, `${file} declares ${name}`).toBeDefined();
  return body!;
}

/** Where `needle` first appears in `source`; fails when it does not. */
function at(source: string, needle: string): number {
  const index = source.indexOf(needle);
  expect(index, needle).toBeGreaterThanOrEqual(0);
  return index;
}

describe('start-up wires the turn port before its callers can run', () => {
  const boot = read('index.ts');

  it('hands the chat stop in before the chat message service exists', () => {
    expect(bodyOf('startup/steps/core-stores.ts', 'wireCoreStores')).toContain('wireTurnUsage();');
    expect(bodyOf('startup/steps/session-services.ts', 'wireSessionServices')).toContain(
      'wireChatMessaging('
    );
    expect(bodyOf('startup/compose/session-step.ts', 'startSessionServices')).toContain(
      'return wireSessionServices('
    );
    expect(at(boot, 'await wireCoreStores(')).toBeLessThan(
      at(boot, 'session.startSessionServices(')
    );
  });

  it('hands the relay its stop and answer before the server listens, and dials after', () => {
    const views = read('startup/space-views.ts');
    expect(views).toMatch(/stopTurn: \(sessionId, runtime\) =>\s*stopChatTurn\(/u);
    expect(views).toContain('answerTurn: answerChatTurn');
    expect(bodyOf('startup/steps/core-routes.ts', 'mountCoreRoutes')).toContain(
      'wireSessionRelayStep('
    );
    expect(bodyOf('startup/steps/after-listen.ts', 'startAfterListen')).toContain(
      'keepSessionRelayUp();'
    );
    expect(at(boot, 'mountCoreRoutes(refs')).toBeLessThan(at(boot, 'startMainListener('));
    expect(at(boot, 'startMainListener(')).toBeLessThan(at(boot, 'await startAfterListen('));
  });
});
