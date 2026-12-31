/**
 * Who posts to `POST /api/sessions/:id/messages`, and what the turn carries
 * (spec `send-to-an-agent` §12.1, P24, DOR-5325): a program's key runs at its
 * own level, marked as outside words unless its owner trusted them, and the
 * command line's saved key always at the lowest level, marked; an
 * unidentified caller at the lowest level, marked. A key is its program in
 * every posture, and an agent's token wins over a key beside it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RequestFacts } from '../../http/request-facts.js';
import { installProgramReach, LOWEST_LEVEL } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { agentFacts } from '../../startup/agent-facts.js';
import { launcherTurnCeiling, sessionLauncherOf } from '../session-launcher.js';

const ACT = { asks: 'when-risky', reach: 'edit' } as const;

afterEach(() => installProgramReach(null));

/** A request from this computer with these credentials. */
function facts(extra: Partial<RequestFacts>): RequestFacts {
  return {
    headers: { host: 'localhost' },
    peerAddress: '127.0.0.1',
    connectionEncrypted: false,
    method: 'POST',
    ingress: 'direct',
    ...extra,
  } as RequestFacts;
}

/** What the turn of a post with these facts carries. */
function turnOf(request: RequestFacts) {
  return launcherTurnCeiling(sessionLauncherOf(request), request);
}

describe('a program posting to a chat', () => {
  it.each([
    ['a key with no row', 'key-unset', LOWEST_LEVEL, true],
    ['a key its owner set to Act', 'key-act', ACT, true],
    ['a key whose words its owner trusts', 'key-trusted', ACT, false],
    ['the command line’s saved key, whatever its row says', 'key-saved', LOWEST_LEVEL, true],
  ])('runs %s at its level, marked unless trusted', (_name, keyId, bound, marked) => {
    installPrograms(
      [
        { id: 'key-unset' },
        { id: 'key-act', row: { reach: 'all', levelJson: JSON.stringify(ACT) } },
        {
          id: 'key-trusted',
          row: { reach: 'all', levelJson: JSON.stringify(ACT), wordsTrusted: true },
        },
        {
          id: 'key-saved',
          row: { reach: 'all', levelJson: JSON.stringify(ACT), wordsTrusted: true },
        },
      ],
      [],
      'key-saved'
    );
    const request = facts({ user: keyUser(keyId) });
    expect(sessionLauncherOf(request)).toEqual({ kind: 'program', keyId });
    expect(turnOf(request)).toEqual({
      permissionCeiling: { ...bound, byKey: true },
      ...(marked ? { carriedMarks: { outsider: true } } : {}),
    });
  });

  it('counts as at Full autonomy only while its level is', () => {
    const FULL = JSON.stringify({ asks: 'never', reach: 'everything' });
    const row = { reach: 'all', levelJson: FULL } as const;
    const act = { reach: 'all', levelJson: JSON.stringify(ACT) } as const;
    const keys = (now: typeof row | typeof act) => [
      { id: 'key-full', row: now },
      { id: 'key-saved', row },
    ];
    installPrograms(keys(row), [], 'key-saved');
    expect(agentFacts.keyHasFullAutonomy('key-full')).toBe(true);
    // The command line's saved key runs at the lowest level, whatever its row says.
    expect(agentFacts.keyHasFullAutonomy('key-saved')).toBe(false);
    expect(agentFacts.keyHasFullAutonomy('key-unknown')).toBe(false);
    // Read when asked, so a level its owner changes counts at once.
    installPrograms(keys(act), [], 'key-saved');
    expect(agentFacts.keyHasFullAutonomy('key-full')).toBe(false);
  });

  it('runs a key at Full autonomy with no key record', () => {
    const full = { asks: 'never', reach: 'everything' } as const;
    installPrograms([
      {
        id: 'key-full',
        row: { reach: 'all', levelJson: JSON.stringify(full), wordsTrusted: true },
      },
    ]);
    expect(turnOf(facts({ user: keyUser('key-full') }))).toEqual({ permissionCeiling: full });
  });

  it('is the agent, not the program, when an agent token rides beside the key', () => {
    installPrograms([{ id: 'key-act' }]);
    const request = facts({
      headers: { host: 'localhost', 'x-dorkos-agent': 'token' },
      user: keyUser('key-act'),
      agentIdentity: { agentPath: '/agents/juno' } as unknown as RequestFacts['agentIdentity'],
    });
    expect(sessionLauncherOf(request)).toEqual({ kind: 'agent', agentPath: '/agents/juno' });
  });
});

describe('a caller DorkOS cannot name', () => {
  it('runs at the lowest level, marked', () => {
    const request = facts({
      headers: { host: 'localhost', 'x-dorkos-agent': 'revoked' },
      agentIdentity: {
        agentPath: '/agents/juno',
        inactive: true,
      } as unknown as RequestFacts['agentIdentity'],
    });
    expect(sessionLauncherOf(request)).toEqual({ kind: 'unidentified' });
    expect(turnOf(request)).toEqual({
      permissionCeiling: { ...LOWEST_LEVEL, byKey: true },
      carriedMarks: { outsider: true },
    });
  });
});
