/**
 * Census: every person-only bar asks whether the person proved themselves,
 * never only whether the gate asked for a password (DOR-3330).
 *
 * At this computer the gate asks for nothing by default, so a bar keyed off
 * `credentialGated` alone reads every program here as the person. The bars
 * key off `personSessionRequired` instead. This fails when:
 *
 * - a file outside the allowlist below calls `credentialGated(`: a new bar
 *   reading the old question, or an old one drifting back; and
 * - a route the step-up protects stops naming the session-aware bar it runs.
 *
 * What the bars then DO is proved on the real chain: no headers is refused,
 * the owner's session passes (`http/__tests__/contract/person-bar.contract.test.ts`,
 * `services/core/auth/__tests__/person-step-up.integration.test.ts`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..');

/** Every non-test source file under `src`, relative to it. */
function sourceFiles(dir = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return entry.name.endsWith('.ts') ? [path.relative(SRC, full)] : [];
  });
}

/**
 * The files that may still ask `credentialGated`, each for a reason that is
 * not a person bar.
 */
const CREDENTIAL_GATED_ALLOWED: Record<string, string> = {
  'services/core/auth/gate-policy.ts': 'defines it, and builds the person question on it',
  'lib/caller-authority.ts': 'isPersonAtTheApp: only ordering rides on it, never power',
  'lib/person-without-session.ts': 'tells the open gate apart, to answer with the step-up',
  'routes/relay-delivery-receipts.ts': 'a read: whose receipts a view shows',
  'routes/capability-caller-facts.ts':
    '`signInAsked`: whose receipts a view shows, never who may call',
  'routes/capability-prechecks.ts':
    'signInFirst only refuses, before the bars: a caller it lets by still meets every bar',
};

/** Each route the step-up protects, and the session-aware bar it must run. */
const ROUTE_BARS: Record<string, readonly string[]> = {
  // The two bars moved out of routes/approvals.ts, which runs both (DOR-4355).
  'routes/approvals.ts': ['decisionAuthority', 'requirePersonToDecide'],
  'routes/approval-person-bars.ts': ['requireOperatorCookieUnderLogin', 'readCallerAuthority'],
  // Answering what a chat waits on: the mount's decision bar (DOR-4978).
  'services/core/runtime-doors/chat-turns/answer-ask-capability.ts': [
    "decisionSubject: 'whether a tool runs'",
  ],
  // The permission writes' two bars, shared by the hand routes and the mount (DOR-4978).
  'routes/permissions.ts': ['assessDecisionAuthority'],
  'lib/http/decision-authority-bar.ts': ['requireOperatorCookieUnderLogin', 'readCallerAuthority'],
  // The same bar for a surface that names what it guards, each its hand route's own check.
  'lib/http/decision-subject-bar.ts': ['requireOperatorCookieUnderLogin', 'readCallerAuthority'],
  'lib/http/front-door-bar.ts': ['requireOperatorCookieUnderLogin', 'trustedCaller'],
  // The package source routes' own check, run by them and by the mount.
  'lib/http/package-source-bar.ts': ['personSessionRequired', 'readCallerAuthority'],
  'middleware/agent-execution-gate.ts': ['clearsTheAgentBar'],
  'routes/agents.ts': ['trustedCaller'],
  'routes/tasks.ts': ['clearsTheAgentBar'],
  'routes/config.ts': ['refuseLocalTokenToAProgram'],
  'routes/config-write-authority.ts': ['requireOperatorCookieUnderLogin', 'trustedCaller'],
  // A person's yes to a mini app's code is a capability behind the mount's person bar (DOR-4978).
  'services/extensions/http-capabilities/extension-approve-capabilities.ts': [
    "callerBar: 'person'",
  ],
  'routes/extensions-person-bar.ts': ['assessPerson'],
  // The person bar itself, run by the hand routes and the mount (DOR-4978).
  'lib/http/person-bar.ts': ['requireOperatorCookieUnderLogin', 'trustedCaller'],
  'services/extensions/inbox/extension-inbox-context.ts': ['assessPerson'],
  'routes/capability-caller-split.ts': ['trustedCaller'],
  'routes/connector-management.ts': ['resolveConnectorOperator'],
  'routes/connector-resources.ts': ['resolveConnectorOperator'],
  // Who may ask for a review of an account change: the owner's part is the account-decision bar.
  'lib/http/connector-program-bar.ts': ['accountDecisionBar(facts, policy)'],
  'routes/extensions-rooms-bar.ts': ['personSessionRequired'],
  'routes/room-caller.ts': ['PERSON_SESSION_REQUIRED'],
  // Sending a chat a message: its capability asks a person's window for its session first and
  // reads the launch (DOR-4978).
  'services/core/runtime-doors/chat-turns/send-message-capability.ts': [
    "personSession.missing('window')",
    'turnLaunch.launchOf',
  ],
  // Only the person changes how much a chat may do: `sessions.update` (DOR-4978).
  'services/core/runtime-doors/chat-writes/chat-settings-capability.ts': [
    'clearsAgentBar',
    "personSession?.missing('app')",
  ],
  // The chat route's person question moved here with the launch rule (DOR-3644).
  'routes/session-launcher.ts': ['isPersonTurn'],
  'http/hono-api.ts': ['askForPersonBeforeTaskWrite'],
  // A relay message's sender is the person's only on the chat route's own reading (DOR-5151).
  'routes/relay.ts': ['relayMessageSender'],
  'routes/relay-message-sender.ts': ['sessionLauncherOf', 'launcherTurnCeiling'],
  // The checks behind `mesh.update_agent`, on the request facts the dispatcher works out (DOR-4978).
  'routes/mesh-agent-patch-http.ts': ['clearsAgentBar', 'accountOwner', 'frontDoorOwner'],
  // A server for every agent runs in every session (DOR-3213, Security's M1).
  // The arguments check, removal, tool check and Undo are person-only capabilities
  // (DOR-4978): the mount's person bar, then the front-door bar as a request fact the
  // dispatcher works out. Widening is behind the mount's front-door caller bar. The two
  // lists are person-only too, and still ask the agent bar's answer.
  'services/mesh/global-mcp/global-mcp-access-capability.ts': ["callerBar: 'front-door'"],
  'services/mesh/global-mcp/global-mcp-person-capabilities.ts': [
    "audience: 'person'",
    'frontDoorOwner',
  ],
  'services/mesh/global-mcp/global-mcp-read-capabilities.ts': [
    "audience: 'person'",
    'clearsAgentBar',
  ],
  'routes/capability-dispatch.ts': [
    'frontDoorRefusal(facts)',
    'personBarCheck(http, input, ports?.miniApp)',
  ],
  // The mount's `person` and `this-computer` bars, each the person bar first (DOR-4978).
  'routes/capability-person-bars.ts': ['assessPerson', 'assessThisComputer'],
  'lib/http/this-computer-bar.ts': ['assessPerson(facts, copy)'],
  // A person's Heartbeat page and persona move are person-only capabilities (DOR-4978); the
  // page shows held words only to the owner, a request fact the dispatcher works out.
  'services/heartbeats/measures/page-capability.ts': ["audience: 'person'", 'accountOwner'],
  'services/mesh/doors/agent-persona-capability.ts': ["audience: 'person'"],
  'startup/steps/core-routes.ts': ['loginEnabled: personSessionRequired'],
  // `GET /api/events` is a person's stream on SSE and the socket alike (DOR-4986).
  'routes/global-events-connect.ts': ['assessPerson(facts'],
  'routes/events.ts': ['admitEventsReader(facts)'],
  'routes/events-socket.ts': ['admitEventsReader(facts)'],
};

describe('the person bar census', () => {
  it('lets no person bar ask only whether the gate asked for a password', () => {
    const callers = sourceFiles().filter((file) =>
      fs.readFileSync(path.join(SRC, file), 'utf8').includes('credentialGated(')
    );
    expect(callers.sort()).toEqual(Object.keys(CREDENTIAL_GATED_ALLOWED).sort());
  });

  it.each(Object.entries(ROUTE_BARS))('%s runs a session-aware bar', (file, bars) => {
    const source = fs.readFileSync(path.join(SRC, file), 'utf8');
    for (const bar of bars) expect(source, `${file} should name ${bar}`).toContain(bar);
  });

  it('sends a relay message over HTTP only through the route that sets its sender', () => {
    // A second route publishing a caller's message would need its own reading of the
    // person; it has to take this route's (`relayMessageSender`, DOR-5151) instead.
    const callers = sourceFiles().filter((file) =>
      fs.readFileSync(path.join(SRC, file), 'utf8').includes('publishRelayMessage(')
    );
    expect(callers.sort()).toEqual(['routes/relay-delivery-receipts.ts', 'routes/relay.ts']);
  });

  it('keys every shared person bar off the person question', () => {
    const source = fs.readFileSync(path.join(SRC, 'lib/caller-authority.ts'), 'utf8');
    for (const fn of [
      'readCallerAuthority',
      'requireOperatorCookieUnderLogin',
      'refuseUnlessAccountOwner',
      'personHereRefusal',
      'requirePersonAtThisComputer',
    ]) {
      const start = source.indexOf(`export function ${fn}(`);
      expect(start, fn).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf('\n}\n', start));
      // `requirePersonAtThisComputer` asks through `personHereRefusal`, held to the same rule here.
      expect(body, fn).toMatch(/personSessionRequired|sessionAskedOf|personHereRefusal\(facts\)/);
      expect(body, fn).not.toContain('credentialGated(');
    }
  });
});
