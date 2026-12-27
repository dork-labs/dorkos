/**
 * Who may use the seven settings and agent-file doors that stand behind a person's bar (DOR-4978):
 * every kind of caller, on each door's REST path, gets the status, code and sentence pinned in
 * `__snapshots__/settings-door-bars.json`, its hand route's own but for the two agent-file writes;
 * and `/invoke` answers the same, but for the reads' callers `expectParity` names. The agent-file
 * writes are a person's alone: every key is refused on both doors, whatever its level or reach, the
 * command line's saved one included. The network's row for those two is the mount's own refusal; the
 * app's network list refuses it in front of both.
 */
import { describe, expect, it } from 'vitest';
import {
  barParityHarness,
  CALLERS,
  expectParity,
  type Answer,
  type HandRoute,
} from './bar-parity-harness.js';
import { installPrograms } from '../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { invokeKeyWritesOf } from '../../lib/program-reach/key-writes.js';
import { ownerFactorsDomain } from '../../services/core/auth/factors/owner-factors-capability.js';
import { harnessWriteDomain } from '../../services/core/runtime-doors/settings/harness-write-capabilities.js';
import { instructionsViewDomain } from '../../services/core/runtime-doors/settings/instructions-view-capabilities.js';
import {
  harnessWriteRoutes,
  instructionsViewRoutes,
  ownerFactorsRoutes,
  tunnelOpenDomain,
  tunnelOpenRoutes,
  unlinkDomain,
  unlinkRoutes,
} from './settings-door-routes.js';

const DOORS = [
  ['cloud.unlink_account', unlinkDomain, 'DELETE', '/api/cloud/account-link', unlinkRoutes],
  ['tunnel.open_tunnel', tunnelOpenDomain, 'PUT', '/api/tunnel', tunnelOpenRoutes],
  ['owner-factors.list', ownerFactorsDomain, 'GET', '/api/owner-factors', ownerFactorsRoutes],
  ['harness.create_sync', harnessWriteDomain, 'POST', '/api/harness/syncs', harnessWriteRoutes],
  ['harness.move_skill', harnessWriteDomain, 'POST', '/api/harness/adopt', harnessWriteRoutes],
  [
    'instructions.view_template',
    instructionsViewDomain,
    'GET',
    // A runtime it does not know, so a person is refused by the query, past the bar.
    '/api/agent-instructions?runtime=made-up',
    instructionsViewRoutes,
  ],
  [
    'instructions.view_agent',
    instructionsViewDomain,
    'GET',
    '/api/agents/made-up/instructions?runtime=made-up',
    instructionsViewRoutes,
  ],
] as const;

/** The writes that are a person's alone, so no key may use either door. */
const AGENT_FILE_WRITES = DOORS.filter(([id]) => id.startsWith('harness.'));

/** A key at Full autonomy that reaches every chat. */
const FULL = JSON.stringify({ asks: 'never', reach: 'everything' });

/** Each door's REST answer to each caller, collected for the pin. */
const answers: Record<string, Record<string, Answer>> = {};

describe.each(DOORS)('%s', (id, domain, method, url, routes) => {
  const harness = barParityHarness([...domain.capabilities] as never);
  const hand: HandRoute = { method, at: '', url, routes };

  it.each(Object.entries(CALLERS))('answers %s alike on both doors', async (kind, who) => {
    const { hand: rest, invoke } = await harness.ask(who, id, hand);
    (answers[id] ??= {})[kind] = rest;
    expectParity(who, hand, { hand: rest, rest, invoke });
  });

  it.each([
    ['a verified key, login on', 'own'],
    ['a verified key, login off', 'own'],
    ['a verified key, login on', 'all'],
    ['a verified key, login off', 'all'],
  ] as const)(
    'refuses the command line’s saved key by id: %s, reaching %s chats',
    async (kind, reach) => {
      const who = CALLERS[kind]!;
      const keyId = who.user!.credentialId!;
      installPrograms([{ id: keyId, row: { reach } }], [], keyId);
      try {
        const { invoke } = await harness.ask(who, id, hand);
        expect(invoke).not.toBe('past the bar');
      } finally {
        installProgramReach(null);
      }
    }
  );
});

describe.each(AGENT_FILE_WRITES)('%s, a person’s alone', (id, domain, method, url, routes) => {
  const harness = barParityHarness([...domain.capabilities] as never);
  const hand: HandRoute = { method, at: '', url, routes };
  const askBoth = async (kind: string) => {
    const { hand: rest, invoke } = await harness.ask(CALLERS[kind]!, id, hand);
    return [rest, invoke];
  };
  const refused = expect.objectContaining({ status: 403, code: 'person_only' });
  const keyRefused = {
    status: 403,
    code: 'person_only',
    detail: 'Only a person signed in to DorkOS can change agent files, in the DorkOS app.',
  };

  it.each([
    ['a Full autonomy key that reaches all chats', false],
    ['the command line’s saved key at this computer', true],
  ] as const)('refuses %s on both doors, login on or off', async (_kind, saved) => {
    installPrograms(
      [{ id: 'key-1', row: { reach: 'all', levelJson: FULL } }],
      [],
      saved ? 'key-1' : undefined
    );
    try {
      for (const kind of ['a verified key, login on', 'a verified key, login off']) {
        expect(await askBoth(kind)).toEqual([keyRefused, keyRefused]);
      }
      // And the rule for keys says so itself, whatever bar stands in front of it.
      const rule = await invokeKeyWritesOf(
        { user: CALLERS['a verified key, login on']!.user! },
        () => true
      );
      expect(rule!.refusal(id, 'act')).toMatchObject({ code: 'person_only' });
    } finally {
      installProgramReach(null);
    }
  });

  it('refuses an agent, and a page from an address DorkOS doesn’t trust, on both doors', async () => {
    for (const kind of [
      'an agent, first run',
      'an agent, login on',
      'an agent beside the owner’s cookie',
      'a foreign page with the owner’s cookie',
    ]) {
      expect(await askBoth(kind)).toEqual([refused, refused]);
    }
  });

  it('lets the signed-in person through both doors, login on or off', async () => {
    for (const kind of ['the owner’s cookie, login on', 'the owner’s cookie, login off']) {
      expect(await askBoth(kind)).toEqual(['past the bar', 'past the bar']);
    }
  });

  it('asks the app’s window for the password once an owner exists, where nobody is signed in', async () => {
    const asked = expect.objectContaining({ status: 401, code: 'person_session_required' });
    expect(await askBoth('the app’s window with no session, login off')).toEqual([asked, asked]);
  });
});

it('answers each caller on the REST path as pinned', async () => {
  await expect(`${JSON.stringify(answers, null, 2)}\n`).toMatchFileSnapshot(
    './__snapshots__/settings-door-bars.json'
  );
});

it('tells a person there is no such agent, as the hand route did', async () => {
  const incoming = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } };
  const res = await instructionsViewRoutes().request(
    '/api/agents/made-up/instructions',
    {},
    { incoming, outgoing: { headersSent: false } }
  );
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: 'not_found', detail: 'No agent with that id.' });
});
