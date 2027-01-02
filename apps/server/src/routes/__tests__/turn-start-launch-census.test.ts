/**
 * Census (W9, DOR-5296, Security S1): every route handler that reaches the
 * turn port runs its turn under the trust its caller carries, read by
 * `httpLaunchOf` (the network hold DOR-3037, an agent's marks DOR-3644, the
 * Direct chat bound DOR-3088). A handler that starts a turn without it would
 * run a caller from the network, or a marked agent, as the person.
 *
 * Structural, and per handler: each file under `routes/` is parsed with the
 * TypeScript compiler, and each handler (a callback handed to a router's
 * `get`/`post`/…, or a top-level function or constant) is checked on its own.
 * A handler reaches the port when its body calls `getRunRecord`, `.handOver(`,
 * `port.start(`, `getStartWorkService`, `wakeChat(`, or a helper below that is handed a
 * launch, or names the `SessionTurns` or `StartTurnInput` types. Each such
 * handler must call `httpLaunchOf(` itself, be a helper handed the launch its
 * caller read, or be a named exception with its reason. A new reach that reads
 * no launch fails here, as does a stale entry.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROUTES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Where a route moved onto the capability mount starts its turn. Each file there that defines a
 * capability is read as a route file is; its handler reads the launch from the caller facts the
 * mount hands it, by calling `.launchOf(` (`turnLaunch`), which is `httpLaunchOf` on the request.
 */
const SERVICES = path.resolve(ROUTES, '../services');

/**
 * Helpers handed a launch their caller read, by `file#function`. Every handler
 * that calls one must call `httpLaunchOf(` itself, or be one of these.
 */
const HANDED_A_LAUNCH: Record<string, string> = {
  'session-chat-box.ts#handOverChatBox': 'takes the message, whose `launch` is `httpLaunchOf`’s',
  'session-chat-box.ts#chatBoxStart': 'builds the start from that same `launch`',
  'session-command-intent-handover.ts#handOverIntent': 'takes the start its handler built',
  'session-send-message.ts#sendMessage':
    'takes the launch `sessions.send_message` read, which a test below holds it to',
  'session-command-intent-handler.ts#commandIntent':
    'takes the launch `sessions.run_command_intent` read, which a test below holds it to',
};

/** Handlers that reach the port without starting a turn on a caller's trust, each with why. */
const EXCEPTIONS: Record<string, string> = {
  'session-chat-box.ts#assertChatBoxTurns': 'checks the port is wired at mount; starts nothing',
  'session-send-message.ts#sendMessageControl':
    'hands the port to `sendMessage`, with the launch its capability read',
  'session-command-intent-handler.ts#commandIntentControl':
    'hands the port to `commandIntent`, with the launch its capability read',
  'session-command-intent-handover.ts#beganWithin': 'watches a run already started; starts nothing',
  'runtime-settings-reader.ts#claudeLoginRoot':
    'reads which account a chat’s sign-in is for; starts nothing',
  'session-interrupt.ts#interruptSessionChat': 'a stop; starts nothing',
  'session-read-control.ts#openingOrMissing': 'reads a run; starts nothing',
  'services/extensions/http-capabilities/extension-start-work-capability.ts#startWorkCapability.invoke':
    'the person bar, and the network ceiling (`networkTurnHeld`)',
  'services/runs/run-capabilities.ts#accountWaits': 'reads which runs wait on an account',
  'services/runs/run-capabilities.ts#chatRunsPage': 'reads a chat’s runs; starts nothing',
  'services/runs/run-capabilities.ts#clearTurnUsage': 'clears the usage history; starts nothing',
  'services/runs/sends/send-capability.ts#accept':
    'a direct send, held to the caller’s own ceiling and marks (`SendCallerFacts`)',
  'services/runs/turn-usage/turn-usage-capability.ts#turnUsageReport':
    'reads the usage history; starts nothing',
  'services/runs/wakes/wake-capabilities.ts#record': 'reads the watches; starts nothing',
  'services/runs/wakes/wake-capabilities.ts#wakesDomain.describeApprovalSubject':
    'names a watch on its card; starts nothing',
  'test-wakes.ts#createTestWakeRoutes': 'a test server’s wake routes; never mounted in production',
};

/** Router methods whose callback is a route handler. */
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'on']);

/** The type names that hold or build a turn start. */
const PORT_TYPES = new Set(['SessionTurns', 'StartTurnInput']);

/** Every non-test source file under a folder, relative to `root`. */
function sourceFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(root, full);
    return entry.name.endsWith('.ts') ? [path.relative(root, full)] : [];
  });
}

/** What one handler does: which port reaches it makes, and whether it reads a launch. */
interface Handler {
  reaches: Set<string>;
  readsLaunch: boolean;
}

const isFunction = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

/** The route a callback is handed to, as `POST /path`, when it is a router method's handler. */
function routeOf(node: ts.Node, source: ts.SourceFile): string | undefined {
  const call = node.parent;
  if (!call || !ts.isCallExpression(call) || !call.arguments.includes(node as ts.Expression)) {
    return undefined;
  }
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ROUTE_METHODS.has(callee.name.text)) {
    return undefined;
  }
  const [first] = call.arguments;
  const route = first && ts.isStringLiteralLike(first) ? first.text : first?.getText(source);
  return `${callee.name.text.toUpperCase()} ${route}`;
}

/** A top-level function's name: its own, or the constant it is assigned to. */
function nameOf(node: ts.FunctionLikeDeclaration, source: ts.SourceFile): string {
  const capability = capabilityOf(node, source);
  if (capability !== undefined) return capability;
  if (node.name) return node.name.getText(source);
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent)) return parent.name.getText(source);
  return `<function at line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}>`;
}

/** A capability's handler, as `<constant>.<property>`, when that is what this function is. */
function capabilityOf(node: ts.FunctionLikeDeclaration, source: ts.SourceFile): string | undefined {
  const property = ts.isMethodDeclaration(node) ? node : node.parent;
  if (!property || !(ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property))) {
    return undefined;
  }
  let at: ts.Node | undefined = property.parent;
  while (at && !ts.isVariableDeclaration(at)) at = at.parent;
  return at && `${at.name.getText(source)}.${property.name.getText(source)}`;
}

/** The port reach a node makes, if any. */
function reachOf(node: ts.Node, source: ts.SourceFile, helpers: Set<string>): string | undefined {
  if (ts.isTypeReferenceNode(node) && PORT_TYPES.has(node.typeName.getText(source))) {
    return node.typeName.getText(source);
  }
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  if (ts.isIdentifier(callee)) {
    if (['getRunRecord', 'getStartWorkService', 'wakeChat'].includes(callee.text)) {
      return callee.text;
    }
    if (helpers.has(callee.text)) return callee.text;
  }
  if (ts.isPropertyAccessExpression(callee)) {
    if (callee.name.text === 'handOver') return '.handOver(';
    // A turn's start is handed its turn; the agent computer's own `start()` takes nothing.
    if (node.arguments.length === 0) return undefined;
    if (callee.name.text === 'start' && /port\)?$/u.test(callee.expression.getText(source))) {
      return 'port.start(';
    }
  }
  return undefined;
}

/** Whether a call reads the caller's launch: `httpLaunchOf(`, or `.launchOf(` off the caller facts. */
function readsALaunch(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) return callee.text === 'httpLaunchOf';
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'launchOf';
}

/** Each handler of one source, by name, with what it does. */
function handlersOf(file: string, source: string, helpers: Set<string>): Map<string, Handler> {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found = new Map<string, Handler>();
  const visit = (node: ts.Node, owner: string | undefined): void => {
    let current = owner;
    if (isFunction(node)) {
      const route = routeOf(node, tree);
      if (route !== undefined) current = route;
      else if (owner === undefined) current = nameOf(node, tree);
    }
    if (current !== undefined) {
      const handler = found.get(current) ?? { reaches: new Set<string>(), readsLaunch: false };
      found.set(current, handler);
      const reach = reachOf(node, tree, helpers);
      if (reach) handler.reaches.add(reach);
      if (ts.isCallExpression(node) && readsALaunch(node.expression)) handler.readsLaunch = true;
    }
    ts.forEachChild(node, (child) => visit(child, current));
  };
  visit(tree, undefined);
  return found;
}

/** Every handler under `routes/` that reaches the port, by `file#handler`. */
function reachingHandlers(sources: Record<string, string>): Map<string, Handler> {
  const helpers = new Set(Object.keys(HANDED_A_LAUNCH).map((key) => key.split('#')[1]!));
  const reaching = new Map<string, Handler>();
  for (const [file, source] of Object.entries(sources)) {
    for (const [name, handler] of handlersOf(file, source, helpers)) {
      if (handler.reaches.size > 0) reaching.set(`${file}#${name}`, handler);
    }
  }
  return reaching;
}

/** The handlers that reach the port and read no launch, with no entry to say why. */
function offenders(sources: Record<string, string>): string[] {
  return [...reachingHandlers(sources)]
    .filter(([key, handler]) => !handler.readsLaunch && !(key in HANDED_A_LAUNCH))
    .filter(([key]) => !(key in EXCEPTIONS))
    .map(([key, handler]) => `${key} reaches ${[...handler.reaches].join(', ')}`);
}

/** The live route sources by file, and every file that defines a capability, under `services/`. */
function liveSources(): Record<string, string> {
  const read = (root: string, prefix: string) =>
    sourceFiles(root).map(
      (file) => [`${prefix}${file}`, readFileSync(path.join(root, file), 'utf8')] as const
    );
  const capabilities = read(SERVICES, 'services/').filter(([, source]) =>
    source.includes('defineCapability(')
  );
  return Object.fromEntries([...read(ROUTES, ''), ...capabilities]);
}

describe('every route handler that reaches the turn port reads its caller’s launch', () => {
  it('has no handler that reaches the port without httpLaunchOf, an entry or a reason', () => {
    expect(offenders(liveSources())).toEqual([]);
  });

  it('lists no entry that no longer reaches the port', () => {
    const reaching = reachingHandlers(liveSources());
    const listed = [...Object.keys(HANDED_A_LAUNCH), ...Object.keys(EXCEPTIONS)];
    expect(listed.filter((key) => !reaching.has(key))).toEqual([]);
  });

  it('reads the launch in each handler that starts a turn through a helper', () => {
    // The launch is read where the caller is: in the capability, which hands it on.
    const sources = liveSources();
    for (const [name, handler] of [
      ['send-message', 'sendMessageCapability.invoke'],
      ['command-intent', 'runCommandIntentCapability.invoke'],
    ] as const) {
      const file = `services/core/runtime-doors/chat-turns/${name}-capability.ts`;
      const handlers = handlersOf(file, sources[file]!, new Set());
      expect(handlers.get(handler)?.readsLaunch, handler).toBe(true);
    }
  });

  it('reads a capability’s handler the same way, by its constant', () => {
    const dummy = `
      export const readsIt = defineCapability({
        id: 'made.reads',
        invoke: async (deps, input, context) => {
          const launch = context.request.callerFacts.turnLaunch.launchOf(input.id);
          return deps.turns.handOver(startOf(launch));
        },
      });
      export const skipsIt = defineCapability({
        id: 'made.skips',
        async invoke(deps, input) { return deps.turns.handOver(startOf(input)); },
      });
    `;
    expect(offenders({ 'services/dummy.ts': dummy })).toEqual([
      'services/dummy.ts#skipsIt.invoke reaches .handOver(',
    ]);
  });

  it('flags a handler that reaches the port without the launch, beside one that reads it', () => {
    const dummy = `
      router.post('/:id/reads-it', async (c) => {
        const launch = httpLaunchOf(honoRequestFacts(c), id);
        return turns.handOver(startOf(launch));
      });
      router.post('/:id/skips-it', async (c) => {
        const start: StartTurnInput = { sessionId: id, content: 'hi', origin, tier: 'owner' };
        return turns.handOver(start);
      });
      router.post('/:id/via-helper', async (c) => handOverIntent(c, turns, start, runtime));
    `;
    expect(offenders({ 'dummy.ts': dummy })).toEqual([
      'dummy.ts#POST /:id/skips-it reaches StartTurnInput, .handOver(',
      'dummy.ts#POST /:id/via-helper reaches handOverIntent',
    ]);
  });
});
