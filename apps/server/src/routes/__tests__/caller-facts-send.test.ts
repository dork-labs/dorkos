/**
 * `http.callerFacts` for sending a chat a message: which commands it may run, who asks for a
 * workspace and whether the caller may use a model account, each the send route's own answer for
 * every kind of caller on both doors.
 */
import { describe, expect, it } from 'vitest';
import { assessFrontDoor } from '../../lib/http/front-door-bar.js';
import { commandScopeCallerOf } from '../../startup/steps/capability-wiring/command-chat-scope.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { workspaceCallerOf } from '../session-workspace-caller.js';
import { CALLER_ROWS, callerFactsHarness } from './caller-facts-harness.js';
import { probe } from './mount-piece-harness.js';

const asked = callerFactsHarness(
  ['commandScope', 'workspaceCaller', 'modelSettings'],
  ({ commandScope, workspaceCaller, modelSettings }) => ({
    commands: {
      clearsAgentBar: commandScope!.clearsAgentBar,
      firstSendBar: commandScope!.firstSendBar(),
      ownerKey: commandScope!.ownerKey(),
    },
    workspaceCaller,
    modelRefusal: modelSettings!.refusal(),
  }),
  (facts) => {
    const commands = commandScopeCallerOf(facts);
    return {
      commands: {
        clearsAgentBar: commands.clearsAgentBar,
        firstSendBar: commands.firstSendBar(),
        ownerKey: commands.ownerKey(),
      },
      workspaceCaller: workspaceCallerOf(facts),
      modelRefusal: assessFrontDoor(facts, 'model settings'),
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

  it('refuses to build a mount that asks for the command folder on a read', () => {
    const http = { method: 'get', path: '/api/probe-bad', callerFacts: ['commandScope'] } as const;
    const capabilities = [probe('probe.bad', http)];
    expect(() => createCapabilityHttpRoutes({ registry: () => undefined, capabilities })).toThrow(
      /so it is a write/
    );
  });
});
