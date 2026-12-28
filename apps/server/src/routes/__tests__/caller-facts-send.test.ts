/**
 * `http.callerFacts` for sending a chat a message: which commands it may run, who asks for a
 * workspace and whether the caller may use a model account or DorkOS credits, each the send route's own answer for
 * every kind of caller on both doors.
 */
import { describe, expect, it } from 'vitest';
import type { RequestFacts } from '../../http/request-facts.js';
import { assessFrontDoor } from '../../lib/http/front-door-bar.js';
import { commandScopeCallerOf } from '../../startup/steps/capability-wiring/command-chat-scope.js';
import { callerFactsFor } from '../capability-caller-facts.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { errorRefusalUnlessOwner } from '../cloud-owner-bar.js';
import { workspaceCallerOf } from '../session-workspace-caller.js';
import { CALLER_ROWS, callerFactsHarness } from './caller-facts-harness.js';
import { probe } from './mount-piece-harness.js';

/** The last request's own facts, as the hand route read them. */
let lastFacts: RequestFacts;
const asked = callerFactsHarness(
  ['commandScope', 'workspaceCaller', 'modelSettings', 'creditsChoice'],
  ({ commandScope, workspaceCaller, modelSettings, creditsChoice }) => ({
    commands: {
      clearsAgentBar: commandScope!.clearsAgentBar,
      firstSendBar: commandScope!.firstSendBar(),
      ownerKey: commandScope!.ownerKey(),
    },
    workspaceCaller,
    modelRefusal: modelSettings!.refusal(),
    creditsRefusal: creditsChoice!.refusal(),
  }),
  (facts) => {
    lastFacts = facts;
    const commands = commandScopeCallerOf(facts);
    return {
      commands: {
        clearsAgentBar: commands.clearsAgentBar,
        firstSendBar: commands.firstSendBar(),
        ownerKey: commands.ownerKey(),
      },
      workspaceCaller: workspaceCallerOf(facts),
      modelRefusal: assessFrontDoor(facts, 'model settings'),
      creditsRefusal: errorRefusalUnlessOwner(facts, { personOnly: '', action: '' })?.code ?? null,
    };
  },
  'post'
);

const ROWS = CALLER_ROWS.filter(({ kind }) => kind !== 'network');

describe('http.callerFacts, sending a message', () => {
  it.each(ROWS)('$kind with $headers reads as on the send route', async (row) => {
    const [hand, rest, invoke] = await asked.answers(row);
    expect(hand!.told).toBeDefined();
    expect(rest).toEqual(hand);
    expect(invoke).toEqual(hand);
  });

  it('gives an agent and a key no command folder, no workspace of their own and no account', async () => {
    for (const kind of ['verified agent', 'program key'] as const) {
      const [, rest, invoke] = await asked.answers({ kind, headers: {} });
      for (const { told } of [rest!, invoke!]) {
        expect([kind, told.commands.clearsAgentBar, told.workspaceCaller.trusted]).toEqual([
          kind,
          false,
          false,
        ]);
        expect(told.modelRefusal).not.toBeNull();
      }
    }
  });

  it('lets the signed-in owner put a chat on credits, and refuses everyone else', async () => {
    const told: Record<string, unknown> = {};
    for (const { kind } of ROWS.filter(({ headers }) => Object.keys(headers).length === 0)) {
      told[kind] = (await asked.answers({ kind, headers: {} }))[1]!.told?.creditsRefusal;
    }
    expect(told).toEqual({
      'person, login on': null,
      // This install has an owner, so a caller with no session has not shown they are them.
      'person, login off': 'person_only',
      'verified agent': 'person_only',
      'unverified token': 'person_only',
      'program key': 'person_only',
    });
  });

  it('tells a signed-in person who does not own this install that it is the owner’s', async () => {
    const { as } = asked.install;
    await as('person, login on', 'post', '/api/hand').expect(200);
    const read = (facts: RequestFacts) =>
      callerFactsFor(facts, { callerFacts: ['creditsChoice'] })!.creditsChoice!.refusal();
    expect(read(lastFacts)).toBeNull();
    const user = { ...lastFacts.user!, userId: 'user-somebody-else' };
    expect(read({ ...lastFacts, user })).toBe('owner_only');
  });

  it('refuses to build a mount that asks for the command folder on a read', () => {
    const http = { method: 'get', path: '/api/probe-bad', callerFacts: ['commandScope'] } as const;
    const capabilities = [probe('probe.bad', http)];
    expect(() => createCapabilityHttpRoutes({ registry: () => undefined, capabilities })).toThrow(
      /so it is a write/
    );
  });
});
