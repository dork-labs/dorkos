/**
 * The one mapping from a turn origin to the power a new session row is born
 * with (DOR-2105).
 *
 * Two things are being pinned, and only the first needs a runtime assertion.
 *
 * 1. **The table itself** — which origin follows the operator's configured
 *    stop and which starts with no opinion. Read it as the spec: changing a row
 *    here is changing how much power a surface starts at, and it should be as
 *    hard to do by accident as editing the shared test cases makes it.
 * 2. **That the table is EXHAUSTIVE** — which the compiler already enforces
 *    through the `never` binding in `permissionSeedForOrigin`. The case below
 *    does not re-prove that; it proves the companion fact a compiler cannot,
 *    that the shared cases name every member of the union rather than a
 *    convenient subset of it.
 */
import { describe, it, expect } from 'vitest';
import { TURN_ORIGIN_KINDS } from '@dorkos/shared/turn-port';
import { permissionSeedForOrigin, relayTurnOrigin, httpTurnOrigin } from '../turn-origin.js';
import { ORIGIN_SEEDS } from './origin-seeds.fixture.js';

describe('permissionSeedForOrigin', () => {
  it.each(ORIGIN_SEEDS)('%o → %s', (origin, expected) => {
    expect(permissionSeedForOrigin(origin)).toBe(expected);
  });

  it('names every member of the union, so the table cannot be a subset', () => {
    // The compiler makes the switch exhaustive. Nothing makes the fixture
    // exhaustive, and a table that quietly stopped covering a member would
    // leave a surface's power untested while every case still passed. So the
    // union's own members are read off its schema in `@dorkos/shared/turn-port`
    // (proven against the type there, in both directions) and compared with
    // what the table exercises.
    expect(TURN_ORIGIN_KINDS).toHaveLength(19);
    expect([...new Set(ORIGIN_SEEDS.map(([origin]) => origin.kind))].sort()).toEqual(
      [...TURN_ORIGIN_KINDS].sort()
    );
  });
});

describe('httpTurnOrigin', () => {
  it('calls a person at the app interactive, and an agent caller an agent launch', () => {
    expect(httpTurnOrigin(false)).toEqual({ kind: 'interactive' });
    expect(httpTurnOrigin(true)).toEqual({ kind: 'agent-launch' });
  });
});

describe('relayTurnOrigin', () => {
  it('calls a message from one of our agents an agent DM', () => {
    expect(relayTurnOrigin('relay.agent.default.agent-01')).toEqual({ kind: 'agent-dm' });
  });

  // The A2A gateway publishes to the same agent subjects one of our agents'
  // own publish does; the stamped sender is the only fact that tells them
  // apart, and it must not read as one of ours.
  it.each([
    'a2a-gateway',
    'relay.external.mcp',
    'relay.session.project-1a2b3c4d',
    'relay.system.tasks',
    'relay.agentx.default.agent-01',
    'relay.humans.telegram.4242',
    // A webhook only sends (spec `one-wake-and-watchers` §10.6), so an envelope
    // naming one is an outside sender, never a chat binding.
    'relay.webhook.hook-1',
    '',
  ])('calls a message from %o an outside sender', (from) => {
    expect(relayTurnOrigin(from)).toEqual({ kind: 'outside-sender' });
  });

  // A chat binding's adapter stamps these. If the binding's own first write
  // failed, this is the session's first origin, and it must keep a person's
  // chat from Telegram private (spec `audit-trail` §3.4).
  it.each(['relay.human.telegram.4242.bot', 'relay.human.slack.T1.bot'])(
    'calls a message from %o a chat binding',
    (from) => {
      expect(relayTurnOrigin(from)).toEqual({ kind: 'relay-binding' });
    }
  );
});
