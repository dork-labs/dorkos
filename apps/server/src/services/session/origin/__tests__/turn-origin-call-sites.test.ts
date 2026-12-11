/**
 * Every place in the server that BINDS a session, and what it says it is
 * (DOR-2105).
 *
 * The type system already refuses a call that names no origin. What it cannot
 * refuse is a call that names the WRONG one — `{ kind: 'interactive' }` on a
 * scheduled run compiles perfectly and quietly gives a timer-fired turn the
 * power level a person configured for themselves. So the census is written
 * down here, one row per call site, and a new one fails this file until
 * somebody adds it with the origin they meant.
 *
 * It reads the source rather than the runtime on purpose: several of these
 * call sites only fire behind a live relay, a live scheduler or a
 * `DORKOS_TEST_RUNTIME` server, and a census that could only see the ones a
 * unit test happens to reach would be a census of the easy ones.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** `apps/server/src`, the tree the census covers. */
const SRC = fileURLToPath(new URL('../../../..', import.meta.url));

/**
 * The census: source path (relative to `apps/server/src`) → the origin kinds
 * that file may pass.
 *
 * An array because one file may legitimately bind more than one kind of thing;
 * today none does, and a second entry appearing in one of these lists is worth
 * reading twice.
 */
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  // A person posted a message and is holding the session's event stream open.
  // It binds through the launch service, which forwards what it is told.
  'routes/session-send-message.ts': ['agent-launch', 'interactive'],
  // An owner opens a normal chat in the retained agent computer.
  'startup/computers/session.ts': ['interactive'],
  // A room turn, carrying the one fact that decides its power.
  'services/rooms/room-turn-runner.ts': ['room'],
  // A task's run — the timer's, or a person's "Run now" — on either dispatch
  // path, recorded with the agent the scheduler verified (DOR-4027).
  'services/tasks/session/record-run-session.ts': ['schedule'],
  // A message addressed to an agent over the relay: one of our agents, a chat
  // binding's own adapter, or a sender from outside (the A2A gateway), decided
  // by `relayTurnOrigin`.
  'services/relay/adapter-factory.ts': ['agent-dm', 'relay-binding', 'outside-sender'],
  // A chat binding created a session for an inbound message.
  'services/relay/binding-subsystem.ts': ['relay-binding'],
  // A connector event woke an agent up.
  'services/connectors/events/session-target.ts': ['connector-event'],
  // An agent started a session through the `session_start` tool.
  'services/conversations/chat-messages/spin-off/session-tools.ts': ['agent-launch'],
  // An extension started work in a new chat (`api.startWork`, `ctx.sessions.start`).
  'services/extensions/start-work.ts': ['extension-start'],
  // An extension sent one of the person's agents a message (`ctx.agent.send`).
  'services/extensions/agent-send/agent-send.ts': ['extension-message'],
  // A person handed the Agent browser back, so the agent that waited on them carries
  // on: both hand-back routes are person-only (DOR-3112). A wake (T7).
  'services/session/local-browser/hand-back-wake/index.ts': ['interactive'],
  // An approval's verdict, a finished sign-in: DorkOS carries the bound chat on (wakes, T7).
  'services/core/approvals/approval-verdict-delivery.ts': ['resume'],
  'services/mesh/mcp-signin-resume.ts': ['resume'],
  // A chat's background work ended with no turn after it, so DorkOS carries it on (a wake),
  // no stronger than the chat's latest turn.
  'services/runs/effects/background-wake.ts': ['resume'],
  // A widget click, by a person or an agent caller (a wake, T7).
  'routes/session-ui-action-handler.ts': ['agent-launch', 'interactive'],
  // A limited session's work carried over to a new session on another account.
  'services/session/fleet/carry-over-launch.ts': ['account-handoff'],
  // A person chose another model for their limited session and continued it:
  // their own message, in their own session.
  'services/session/fleet/continue-on-model.ts': ['interactive'],
  // A limited session's account reset and core resumed the same session.
  'services/session/fleet/resume-launch.ts': ['account-resume'],
  // An agent's beat found work and starts a turn in its beat chat (spec
  // `heartbeats` §7.2).
  'services/heartbeats/beat-launch.ts': ['heartbeat'],
  // A to-do assigned to an agent starts its turn in a new chat, held by the ceiling the to-do
  // stored, read at launch exactly as a chat message's sender's level is (DOR-3088).
  'services/todos/todo-turns.ts': ['chat-message'],
  // The owner sent a message from their own DorkOS on the web, through the
  // session relay this computer dialed out to.
  'services/core/session-relay/relay-request-server.ts': ['session-relay'],
  // The in-process end-to-end harness, behind `DORKOS_TEST_RUNTIME`.
  'startup/steps/capabilities.ts': ['test-harness'],
};

/**
 * Where the method is DECLARED rather than called — the registry itself, and
 * the narrow port the connector-event target asks its host through. Neither
 * passes an origin, and neither is a turn-starting surface.
 */
const DECLARATIONS = new Set([
  'services/core/runtime-registry.ts',
  'services/connectors/events/session-target.ts',
]);

/**
 * The launch service (`dispatchSessionMessage`) binds a session on behalf of
 * whoever calls it, so the origin it passes is a variable, not a literal. That
 * makes it a doorway rather than a surface: its CALLERS are the call sites, and
 * each one is read off the text after `dispatchSessionMessage(` exactly as a
 * direct `persistSessionRuntime(` call is. The case at the bottom pins that the
 * doorway forwards its caller's origin and never names one of its own.
 */
const PASS_THROUGH = new Set([
  'services/session/launch/launch-session.ts',
  // A room turn's launch on the computer side binds the chat with the run's own
  // origin, which the room runner declared at its `handOver` (T10a).
  'services/session/turn-port/room-launch.ts',
]);

/**
 * Helpers that choose between named origins on one fact, and the origins each
 * can return. A call site that passes one is read as passing all of them.
 */
const ORIGIN_HELPERS: Readonly<Record<string, readonly string[]>> = {
  'relayTurnOrigin(': ['agent-dm', 'relay-binding', 'outside-sender'],
  'httpTurnOrigin(': ['agent-launch', 'interactive'],
};

/**
 * The calls that bind a session and name an origin at the call. A caller on the
 * turn port names its origin at the space face's `start` (spec
 * `turns-survive-restarts` §3.1), spelled `door.start(` so it is told apart
 * from every other `start`; the computer face is a doorway like the launch
 * service, pinned at the bottom. A caller that hands its run over at once
 * (T6) names it at `handOverTurn({` or, for a spin-off, `startSpinOffTurn({`; a room's
 * turn at `handTurnOver({`, the door's or the let-go's hand-over (T10b).
 */
const BINDING_CALL =
  /(?:persistSessionRuntime|dispatchSessionMessage|door\.start)\(|(?:handOverTurn|startSpinOffTurn|port\.handOver|handTurnOver|wakeChat|\bwake)\(\s*\{/g;

/**
 * A wake (spec `turns-survive-restarts` §6.3) names its run's origin where its
 * source saves it, with the request written out at the call: `wakeChat({` or
 * an injected door's `wake({`. A call that only forwards a request is not a site.
 */
const WAKE_CALL = /(?:wakeChat|\bwake)\(\s*\{/;

/** Where a route builds the chat box's message, naming its origin (`routes/session-chat-box.ts`). */
const CHAT_BOX_MESSAGE = 'const message: ChatBoxMessage = {';

/** The turn port's computer face: it forwards the request's origin to the launch service. */
const COMPUTER_FACE = 'services/session/turn-port/computer-turn-port.ts';

/** Every `.ts` file under `apps/server/src` that is not a test. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

/**
 * The origin kinds a file passes, read off the text immediately after each
 * call. A declaration-only occurrence contributes nothing.
 */
function originsPassedIn(source: string, isDeclaration: boolean): string[] {
  const kinds: string[] = [];
  for (const match of source.matchAll(BINDING_CALL)) {
    let window = source.slice(match.index, match.index + 400);
    // The chat box's direct launch (T6c) takes the message the route built, so
    // its origin is the one named where that message is built.
    const built = source.indexOf(CHAT_BOX_MESSAGE);
    if (window.includes('directLaunchOf(') && built > -1) window = source.slice(built, built + 400);
    const helper = Object.keys(ORIGIN_HELPERS).find((name) => window.includes(name));
    if (helper) {
      kinds.push(...ORIGIN_HELPERS[helper]!);
      continue;
    }
    const kind = /\bkind: '([a-z-]+)'/.exec(window);
    // A declaration file's own signature has no `kind:` after it, which is
    // exactly how it is told apart from a call.
    if (kind) kinds.push(kind[1]);
    else if (!isDeclaration) kinds.push('<none>');
  }
  return kinds;
}

describe('every session-binding call site declares what it is', () => {
  const found: Record<string, string[]> = {};
  for (const file of sourceFiles(SRC)) {
    const source = readFileSync(file, 'utf8');
    if (
      !source.includes('persistSessionRuntime(') &&
      !source.includes('dispatchSessionMessage(') &&
      !source.includes('door.start(') &&
      !source.includes('handOverTurn(') &&
      !source.includes('port.handOver(') &&
      !source.includes('handTurnOver(') &&
      !source.includes('startSpinOffTurn(') &&
      !WAKE_CALL.test(source)
    )
      continue;
    const rel = relative(SRC, file);
    if (PASS_THROUGH.has(rel)) continue;
    const kinds = originsPassedIn(source, DECLARATIONS.has(rel));
    if (kinds.length > 0) found[rel] = [...new Set(kinds)].sort();
  }

  it('finds exactly the call sites the census names', () => {
    // A new turn-starting surface reddens here. Add it to EXPECTED with the
    // origin you meant — and if that origin is a new union member, the
    // mapping's own `never` check will already have made you decide its power.
    expect(Object.keys(found).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('%s passes %o', (file, kinds) => {
    expect(found[file]).toEqual([...kinds].sort());
  });

  it("the launch service forwards its caller's origin and names none of its own", () => {
    const source = readFileSync(join(SRC, 'services/session/launch/launch-session.ts'), 'utf8');
    const call = source.indexOf('persistSessionRuntime(');
    expect(call).toBeGreaterThan(-1);
    const window = source.slice(call, call + 200);
    expect(window).toMatch(/runtimeType,\s*origin,/);
    expect(source).not.toMatch(/\bkind: '[a-z-]+'/);
  });

  it("a room turn's launch forwards the run's origin and names none of its own (T10a)", () => {
    const source = readFileSync(join(SRC, 'services/session/turn-port/room-launch.ts'), 'utf8');
    expect(source).toMatch(/persistSessionRuntime\(\s*id,\s*runtimeType,\s*request\.origin,/);
    expect(source).toMatch(/origin: request\.origin,/);
    expect(source).not.toMatch(/\bkind: '[a-z-]+'/);
  });

  it("the turn port's computer face forwards the run's origin and names none of its own", () => {
    const source = readFileSync(join(SRC, COMPUTER_FACE), 'utf8');
    expect(source).toMatch(/origin: request\.origin,/);
    expect(source).not.toMatch(/\borigin: \{ kind: '[a-z-]+'/);
  });
});
