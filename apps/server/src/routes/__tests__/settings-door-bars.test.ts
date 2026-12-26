/**
 * Who may use the seven settings and agent-file doors that stand behind a person's bar (DOR-4978):
 * every kind of caller, on each door's REST path, gets the status, code and sentence its hand route
 * answered, pinned in `__snapshots__/settings-door-bars.json`; and `/invoke` answers the same, but
 * for the reads' callers `expectParity` names. An API key signed in as the owner may use the two
 * agent-file writes on their paths only: by id each is refused to every key, the command line's
 * saved one included. The network's row for those two is the mount's own refusal; the app's
 * network list refuses it in front of both.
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
import { KEY_PERSON_ONLY_SENTENCE } from '../../lib/program-reach/key-writes.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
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

/** The writes an API key may use on their paths and never by id. */
const KEYS_ON_THE_PATH_ONLY: ReadonlySet<string> = new Set([
  'harness.create_sync',
  'harness.move_skill',
]);

/** Each door's REST answer to each caller, collected for the pin. */
const answers: Record<string, Record<string, Answer>> = {};

describe.each(DOORS)('%s', (id, domain, method, url, routes) => {
  const harness = barParityHarness([...domain.capabilities] as never);
  const hand: HandRoute = { method, at: '', url, routes };

  it.each(Object.entries(CALLERS))('answers %s alike on both doors', async (kind, who) => {
    const { hand: rest, invoke } = await harness.ask(who, id, hand);
    (answers[id] ??= {})[kind] = rest;
    if (KEYS_ON_THE_PATH_ONLY.has(id) && who.user === CALLERS['a verified key, login on']!.user) {
      // Asked by id, a key hears the bar's refusal or, past it, that no key may do this. An agent
      // computer refuses both to everyone first, with its own code (`hub-owned.test.ts`).
      expect(invoke).toEqual(
        rest === 'past the bar' && !who.agentComputer
          ? { status: 403, code: 'person_only', detail: KEY_PERSON_ONLY_SENTENCE }
          : rest
      );
      return;
    }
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
        if (KEYS_ON_THE_PATH_ONLY.has(id)) {
          expect(invoke).toEqual({
            status: 403,
            code: 'person_only',
            detail: KEY_PERSON_ONLY_SENTENCE,
          });
        }
      } finally {
        installProgramReach(null);
      }
    }
  );
});

it('answers each caller on the REST path as the hand route did', async () => {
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
