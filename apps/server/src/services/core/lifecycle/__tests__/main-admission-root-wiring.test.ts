/** Structural root wiring plus isolated cleanup execution; this does not boot the server. */
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createServer } from 'node:http';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { MainRequestAdmission } from '../main-request-admission.js';
import { WorkspaceReconciler } from '../../../workspace/workspace-reconciler.js';
import { WorkspaceReconcilerLifecycle } from '../../../workspace/workspace-reconciler-lifecycle.js';
import { WorkspaceService } from '../../../workspace/workspace-service.js';
import type { WorkspaceStore } from '../../../workspace/workspace-store.js';
import { compositionRootSource } from '../../../../__tests__/composition-root.js';

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(new URL('../../../../index.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
);
function walk(node: ts.Node): ts.Node[] {
  const nodes = [node];
  ts.forEachChild(node, (child) => {
    nodes.push(...walk(child));
  });
  return nodes;
}
function rootFunction(name: string) {
  const fn = source.statements
    .filter(ts.isFunctionDeclaration)
    .find((node) => node.name?.text === name);
  if (!fn?.body) throw new Error(`Missing root function ${name}`);
  return fn;
}
function property(options: ts.ObjectLiteralExpression, name: string) {
  const prop = options.properties.find(
    (entry) =>
      ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.name) && entry.name.text === name
  );
  if (!prop || !ts.isPropertyAssignment(prop)) throw new Error(`Missing option ${name}`);
  return prop.initializer;
}
function rootVariable(name: string, statements: readonly ts.Statement[] = source.statements) {
  const declaration = statements
    .filter(ts.isVariableStatement)
    .flatMap((node) => [...node.declarationList.declarations])
    .find((node) => ts.isIdentifier(node.name) && node.name.text === name);
  if (!declaration) throw new Error(`Missing direct variable ${name}`);
  return declaration;
}
function call(node: ts.Node, name: string): ts.CallExpression {
  if (
    !ts.isCallExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== name
  )
    throw new Error(`Expected direct ${name} call`);
  return node;
}
function options(node: ts.Node) {
  if (!ts.isObjectLiteralExpression(node)) throw new Error('Expected literal options');
  return node;
}
function named(node: ts.Node, name: string) {
  expect(ts.isIdentifier(node) && node.text === name).toBe(true);
}
function closeFirst(statement: ts.Statement) {
  if (!ts.isExpressionStatement(statement))
    throw new Error('Admission close must be the first synchronous statement');
  const expr = statement.expression;
  expect(
    ts.isCallExpression(expr) &&
      !expr.questionDotToken &&
      ts.isPropertyAccessExpression(expr.expression) &&
      !expr.expression.questionDotToken &&
      ts.isIdentifier(expr.expression.expression) &&
      expr.expression.expression.text === 'mainRequestAdmission' &&
      expr.expression.name.text === 'close' &&
      expr.arguments.length === 0
  ).toBe(true);
}
function disposeNext(statement: ts.Statement) {
  if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression))
    throw new Error('Workspace disposal must be the next direct await');
  const expr = statement.expression.expression;
  expect(
    ts.isCallExpression(expr) &&
      !expr.questionDotToken &&
      ts.isPropertyAccessExpression(expr.expression) &&
      !expr.expression.questionDotToken &&
      ts.isIdentifier(expr.expression.expression) &&
      expr.expression.expression.text === 'workspaceReconcilerLifecycle' &&
      expr.expression.name.text === 'dispose' &&
      expr.arguments.length === 0
  ).toBe(true);
}

/**
 * `createFrontDoorServer(composeFrontDoor(mainRequestAdmission, deps)).listen(...)`:
 * the main listen. The admission is checked, because the chain the front door
 * serves refuses on it.
 *
 * The door may also be a `start()` variable holding that same
 * `composeFrontDoor(mainRequestAdmission, deps)` call, because managed remote
 * access serves the very same door (DOR-2086). Only a variable declared at the
 * root of `start()` counts, so the check still reads one door, not any value.
 */
function isMainListen(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  if (node.expression.name.text !== 'listen') return false;
  const server = node.expression.expression;
  if (!ts.isCallExpression(server) || !ts.isIdentifier(server.expression)) return false;
  if (server.expression.text !== 'createFrontDoorServer') return false;
  let door: ts.Expression | undefined = server.arguments[0];
  if (door && ts.isIdentifier(door)) {
    door = rootVariable(door.text, rootFunction('start').body!.statements).initializer;
  }
  if (!door || !ts.isCallExpression(door) || !ts.isIdentifier(door.expression)) return false;
  const [admission] = door.arguments;
  return (
    door.expression.text === 'composeFrontDoor' &&
    admission !== undefined &&
    ts.isIdentifier(admission) &&
    admission.text === 'mainRequestAdmission'
  );
}

describe('main admission root adoption', () => {
  it('owns exactly one passive admission instance and injects it into HTTP, listener and upgrades', () => {
    const constructors = walk(source)
      .filter(ts.isNewExpression)
      .filter(
        (node) =>
          ts.isIdentifier(node.expression) && node.expression.text === 'MainRequestAdmission'
      );
    expect(constructors).toHaveLength(1);
    expect(rootVariable('mainRequestAdmission').initializer).toBe(constructors[0]);
    const statements = rootFunction('start').body!.statements;
    const listener = call(rootVariable('server', statements).initializer!, 'startMainListener');
    const opts = options(listener.arguments[0]);
    named(property(opts, 'admission'), 'mainRequestAdmission');
    const factory = property(opts, 'listen');
    if (!ts.isArrowFunction(factory) || !ts.isCallExpression(factory.body))
      throw new Error('Main listen must be acquired by the guarded factory');
    // The listen is the front door's (`http/front-door.ts`), serving the one
    // Hono app (`http/hono-api.ts`):
    // createFrontDoorServer(composeFrontDoor(mainRequestAdmission, deps)).listen(...).
    expect(isMainListen(factory.body)).toBe(true);
    const callback = property(opts, 'onListening');
    if (!ts.isArrowFunction(callback) || !ts.isBlock(callback.body))
      throw new Error('Expected guarded listening callback');
    const upgradeCalls = callback.body.statements
      .filter(ts.isExpressionStatement)
      .map((node) => node.expression)
      .filter(
        (node) =>
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'attachUpgradeRouter'
      ) as ts.CallExpression[];
    expect(upgradeCalls).toHaveLength(1);
    named(upgradeCalls[0].arguments[2], 'mainRequestAdmission');
    // No unguarded competing main-listen call may survive outside the factory,
    // in `start()` or in any startup step it runs (`startup/steps/`), read as
    // one composed text in boot order.
    const composed = ts.createSourceFile(
      'index.ts',
      compositionRootSource(),
      ts.ScriptTarget.Latest,
      true
    );
    const composedStart = composed.statements
      .filter(ts.isFunctionDeclaration)
      .find((node) => node.name?.text === 'start');
    if (!composedStart?.body) throw new Error('Missing composed start()');
    const listeners = walk(composedStart)
      .filter(ts.isCallExpression)
      .filter(
        (node) =>
          isMainListen(node) ||
          (ts.isPropertyAccessExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === 'app' &&
            node.expression.name.text === 'listen')
      )
      .map((node) => node.getText(composed));
    expect(listeners).toEqual([factory.body.getText(source)]);
  });

  it('closes admission then immediately invokes workspace disposal in both cleanup entries', () => {
    const ordinary = rootFunction('shutdownServices').body!.statements;
    closeFirst(ordinary[0]);
    disposeNext(ordinary[1]);
    const startup = source.statements
      .filter(ts.isExpressionStatement)
      .map((node) => node.expression)
      .find(
        (node) =>
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'catch' &&
          ts.isCallExpression(node.expression.expression) &&
          ts.isIdentifier(node.expression.expression.expression) &&
          node.expression.expression.expression.text === 'start'
      );
    if (
      !startup ||
      !ts.isCallExpression(startup) ||
      !ts.isArrowFunction(startup.arguments[0]) ||
      !ts.isBlock(startup.arguments[0].body)
    )
      throw new Error('Missing startup cleanup');
    const statements = startup.arguments[0].body.statements;
    closeFirst(statements[0]);
    const scoped = statements[1];
    if (!ts.isTryStatement(scoped))
      throw new Error('Workspace startup failure containment must remain scoped');
    expect(scoped.tryBlock.statements).toHaveLength(1);
    disposeNext(scoped.tryBlock.statements[0]);
  });

  // Step W4: an agent-computer link dials again after a drop, so shutdown closes it before any drain.
  it('closes the session relay before the first drain of shutdown', () => {
    const statements = rootFunction('shutdownServices').body!.statements;
    const at = (predicate: (text: string) => boolean) =>
      statements.findIndex((statement) => predicate(statement.getText(source)));
    const relay = at((text) => text === 'closeSessionRelay();');
    const drain = at((text) => text.includes('refs.doeRuntime?.shutdown()'));
    expect(relay).toBeGreaterThan(1);
    expect(drain).toBeGreaterThan(relay);
  });

  it('executes the actual root prefix without waiting for a pending listener close or later cleanup', async () => {
    const { startMainListener } = await import('../main-listener.js');
    const admission = new MainRequestAdmission();
    const pendingListener = createServer();
    const close = vi.spyOn(pendingListener, 'close').mockReturnValue(pendingListener);
    const announced = vi.fn();
    startMainListener({ admission, listen: () => pendingListener, onListening: announced });
    let release!: (value: boolean) => void;
    const read = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    vi.spyOn(WorkspaceService, 'checkoutExists').mockReturnValueOnce(read);
    const removeRow = vi.fn();
    const reconciler = new WorkspaceReconciler({
      list: () => [{ id: 'held', path: '/held' }],
      removeRow,
    } as unknown as WorkspaceStore);
    const owner = new WorkspaceReconcilerLifecycle();
    owner.start(reconciler);
    const pass = reconciler.reconcile();
    const stopAfterPrefix = new Error('later cleanup sentinel');
    let releaseDocDelivery!: () => void;
    const docDeliveryDrain = new Promise<void>((resolve) => {
      releaseDocDelivery = resolve;
    });
    const browserClose = vi.fn(async () => undefined);
    const stopDocDelivery = vi.fn(() => {
      expect(browserClose).toHaveBeenCalledOnce();
      return docDeliveryDrain;
    });
    const laterCleanup = vi.fn(() => {
      throw stopAfterPrefix;
    });
    const docNotificationCleanup = vi.fn();
    const compiled = ts.transpileModule(`(${rootFunction('shutdownServices').getText(source)})`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const cleanup = runInNewContext(compiled, {
      mainRequestAdmission: admission,
      workspaceReconcilerLifecycle: owner,
      localBrowserHost: { close: browserClose },
      stopDocDelivery,
      logger: { info: laterCleanup },
      docNotificationCleanup,
    }) as () => Promise<void>;
    try {
      const completion = cleanup();
      expect(admission.isClosed).toBe(true);
      expect(browserClose).not.toHaveBeenCalled();
      expect(stopDocDelivery).not.toHaveBeenCalled();
      expect(docNotificationCleanup).not.toHaveBeenCalled();
      expect(() => reconciler.start()).toThrow(/disposed/i);
      pendingListener.emit('listening');
      expect(close).toHaveBeenCalledTimes(1);
      expect(announced).not.toHaveBeenCalled();
      release(false);
      await pass;
      await vi.waitFor(() => expect(stopDocDelivery).toHaveBeenCalledTimes(1));
      expect(laterCleanup).not.toHaveBeenCalled();
      expect(docNotificationCleanup).not.toHaveBeenCalled();
      releaseDocDelivery();
      await expect(completion).rejects.toBe(stopAfterPrefix);
      expect(stopDocDelivery).toHaveBeenCalledTimes(1);
      expect(docNotificationCleanup).toHaveBeenCalledTimes(1);
      expect(removeRow).not.toHaveBeenCalled();
    } finally {
      releaseDocDelivery();
      vi.restoreAllMocks();
    }
  });
});
