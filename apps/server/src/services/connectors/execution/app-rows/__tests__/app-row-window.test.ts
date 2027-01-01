/**
 * The owner's connected-app rows on real recorded turns: what a saved choice decides at the gate,
 * and how a high-risk call waits on an Allowed one. Each turn here ran through the turn recorder.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import { SKIP_WAIT_ID, type AppRowKind, type PermissionState } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import type { AgentIdentity } from '../../../../core/agent-identity/agent-identity-service.js';
import { resolveCallWithAppRows } from '../../../../core/capabilities/approval-card/app-row-gate.js';
import {
  initPermissionGate,
  permissionGateSources,
  resetPermissionGate,
} from '../../../../core/capabilities/permission-enforcement.js';
import type {
  CapabilityInvocationContext,
  CapabilityPreflightResult,
} from '../../../../core/capabilities/registry.js';
import {
  appRowTakesCall,
  setAppRowServerFacts,
} from '../../../../core/prompts/app-row-decision.js';
import { resetChosenTurns } from '../../../../core/turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { setTrustedSourcesPort } from '../../../../core/turn-power/mark-record/trusted-sources.js';
import { markRunningTurnOutsider } from '../../../../core/turn-power/outsider-turn.js';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { createCapabilityAuthorityBinding } from '../../../principal/capability-authority-binding.js';
import { createServerPrincipal } from '../../../principal/server-principal.js';
import { appRowWindowFor, rowsLetItRun } from '../app-row-window.js';
import type { DestructiveHoldService } from '../../destructive-hold.js';

const HOME = '/agents/made-up';
const AGENT: AgentIdentity = {
  agentPath: HOME,
  displayName: 'Made-up',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const ACCOUNT = '01jz8w3v9k5t7m2n4p6q8r0s1a';
const WEB = { kind: 'web', tool: 'WebFetch', host: 'example.com' } as const;

type Saved = Record<string, PermissionState>;

let everyone: Saved;
let agentOwn: Saved;
let wait: boolean;
let preset: 'trusted' | 'careful';
let known: AgentIdentity | undefined;
let networkOpen: boolean;
let counter = 0;

/** Run one turn at `stored` in a new chat, and answer the chat's id. */
async function ranTurn(stored: string, opts?: MessageOpts): Promise<string> {
  const sessionId = `app-rows-${(counter += 1)}`;
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => stored
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
  return sessionId;
}

const CALLS = {
  read: { id: 'connectors.execute_read', tier: 'observe', area: null },
  write: { id: 'connectors.execute_write', tier: 'act', area: null },
  destructive: { id: 'connectors.execute_destructive', tier: 'destructive', area: null },
} as const;

/** One call of this class that follows these rows, as both gates hold it. */
function callOf(classification: keyof typeof CALLS, rows: AppRowKind[], sessionId?: string) {
  return {
    action: CALLS[classification],
    ...(sessionId ? { identity: AGENT, sessionId } : {}),
    outward: classification !== 'read',
    sameSource: {
      connectionId: ACCOUNT,
      toolkit: 'gmail',
      classification,
      writesBackUnasked: false,
    },
    appRows: { connectionId: ACCOUNT, rows, paid: false, digest: 'digest-a' },
  };
}

/** What the gate answers for one call of this class that follows these rows. */
async function gate(...call: Parameters<typeof callOf>) {
  const answer = await resolveCallWithAppRows(callOf(...call));
  // `null` is today's rules with nothing to say: the action's tier decides.
  return answer?.state ?? 'today';
}

const preflight = {
  approvalServiceAction: { actionName: 'Delete message', serviceName: 'Gmail' },
  authorityBinding: createCapabilityAuthorityBinding({
    digest: 'digest-a',
    ownerKind: 'local_install',
    ownerId: 'install-a',
    agentId: 'made-up',
    connectionId: ACCOUNT,
    operationRevisionId: 'delete',
  }),
  outward: true,
  sameSource: { toolkit: 'gmail', classification: 'destructive', writesBackUnasked: false },
  appRows: { rows: ['delete'], paid: false },
} as unknown as CapabilityPreflightResult;

function contextFor(sessionId: string): CapabilityInvocationContext {
  return {
    identity: AGENT,
    sessionId,
    serverPrincipal: createServerPrincipal({
      kind: 'runtime',
      owner: { kind: 'local_install', installationId: 'install-a' },
      bindingId: 'binding-a',
      runtime: 'claude-code',
      canonicalSessionId: sessionId,
      agentId: 'made-up',
      agentPath: HOME,
      canonicalCwd: HOME,
    }),
  } as unknown as CapabilityInvocationContext;
}

/** A hold service whose 60 seconds end when the test says so. */
function holdService() {
  let elapse!: () => void;
  const ended = new Promise<{ outcome: 'elapsed' }>((resolve) => {
    elapse = () => resolve({ outcome: 'elapsed' });
  });
  const start = vi.fn(async () => ({ holdId: 'hold-a', ended }));
  const release = vi.fn(async () => ({ ok: true }));
  const service = { start, release, refuse: () => undefined };
  return { service: service as unknown as DestructiveHoldService, start, release, elapse };
}

function makeSettingsUnreadable(): void {
  initPermissionGate({
    readConfig: () => {
      throw new Error('no settings');
    },
  });
}

function openNetwork(): void {
  networkOpen = true;
}

beforeEach(() => {
  [everyone, agentOwn, wait, preset] = [{}, {}, true, 'trusted'];
  [known, networkOpen] = [AGENT, false];
  resetLiveOutsiderTurns();
  resetChosenTurns();
  setAppRowServerFacts({ describeAgent: async () => known, networkOpen: () => networkOpen });
  setTrustedSourcesPort({
    appOf: () => undefined,
    unaskedWritesIn: () => false,
    list: () => [],
    ownerMadeAt: () => true,
    outsideTextOff: () => false,
  });
  initPermissionGate({
    readConfig: () => ({
      preset,
      defaults: {
        areas: {},
        actions: { ...everyone, ...(wait ? {} : { [SKIP_WAIT_ID]: 'allowed' }) },
      },
    }),
    readAgentPermissions: async () => ({ areas: {}, actions: agentOwn }),
  });
});

afterEach(() => {
  setAppRowServerFacts(undefined);
  setTrustedSourcesPort(undefined);
  resetPermissionGate();
  resetLiveOutsiderTurns();
  resetChosenTurns();
});

describe('a saved Blocked or Ask', () => {
  it.each(['read', 'write', 'destructive'] as const)(
    'holds a %s at Full autonomy',
    async (kind) => {
      const chat = await ranTurn('bypassPermissions');
      const row = kind === 'read' ? 'read' : 'send';
      everyone = { [`app_every.${row}`]: 'blocked' };
      expect(await gate(kind, [row], chat)).toBe('blocked');
      everyone = { [`app_every.${row}`]: 'ask' };
      expect(await gate(kind, [row], chat)).toBe('ask');
    }
  );

  it('holds a caller with no agent named, where an Allowed does nothing', async () => {
    everyone = { 'app_every.read': 'blocked' };
    expect(await gate('read', ['read'])).toBe('blocked');
    everyone = { 'app_every.send': 'allowed' };
    expect(await gate('destructive', ['send'])).toBe('today');
  });

  it.each([undefined, { ...AGENT, inactive: 'expired' as const }])(
    'keeps the choice saved for one agent when DorkOS cannot vouch for it now',
    async (now) => {
      known = now;
      const chat = await ranTurn('acceptEdits');
      const turn = { principalTurn: { sessionId: chat, agentPath: HOME } };
      const call = { ...callOf('read', ['read']), ...turn };
      const answer = async () => (await resolveCallWithAppRows(call))?.state;
      agentOwn = { 'app_every.read': 'blocked' };
      expect(await answer()).toBe('blocked');
      agentOwn = { 'app_every.read': 'ask' };
      expect(await answer()).toBe('ask');
      everyone = { 'app_every.read': 'blocked' };
      agentOwn = { 'app_every.read': 'allowed' };
      expect(await answer()).toBe('blocked');
      everyone = { 'app_every.delete': 'blocked' };
      agentOwn = { 'app_every.send': 'ask', 'app_every.delete': 'allowed' };
      expect(
        (await resolveCallWithAppRows({ ...callOf('destructive', ['send', 'delete']), ...turn }))
          ?.state
      ).toBe('blocked');
    }
  );

  it('refuses when the settings cannot be read', async () => {
    const chat = await ranTurn('acceptEdits');
    makeSettingsUnreadable();
    expect(await gate('read', ['read'], chat)).toBe('blocked');
  });
});

describe('a saved Allowed', () => {
  beforeEach(() => {
    wait = false;
    everyone = { 'app_every.send': 'allowed', 'app_every.delete': 'allowed' };
  });

  it.each(['acceptEdits', 'bypassPermissions'])('runs a high-risk call at %s', async (level) => {
    expect(await gate('destructive', ['delete'], await ranTurn(level))).toBe('allowed');
    preset = 'careful';
    expect(await gate('destructive', ['delete'], await ranTurn(level))).toBe('allowed');
  });

  it('counts for everyone only on an agent the owner made', async () => {
    setTrustedSourcesPort(undefined);
    const chat = await ranTurn('acceptEdits');
    expect(await gate('destructive', ['delete'], chat)).toBe('today');
    agentOwn = { 'app_every.delete': 'allowed' };
    expect(await gate('destructive', ['delete'], chat)).toBe('allowed');
  });

  it.each(['acceptEdits', 'bypassPermissions'])(
    'does nothing at %s for a turn DorkOS holds, limits or never recorded',
    async (level) => {
      const held: MessageOpts[] = [
        { carriedMarks: { outsider: true } },
        { permissionCeiling: 'runtime-default' },
        { permissionCeiling: { asks: 'when-risky', reach: 'edit', byKey: true } },
      ];
      for (const opts of held) {
        const chat = await ranTurn(level, opts);
        expect(await gate('destructive', ['delete'], chat), JSON.stringify(opts)).not.toBe(
          'allowed'
        );
      }
      expect(await gate('destructive', ['delete'], 'never-ran')).toBe('today');
    }
  );

  it('does nothing once the chat read outside text', async () => {
    const chat = await ranTurn('bypassPermissions');
    markRunningTurnOutsider(chat, HOME, WEB);
    expect(await gate('write', ['send'], chat)).toBe('ask');
  });

  it('leaves a high-risk call below Full to the usual rules while the network is let in', async () => {
    openNetwork();
    expect(await gate('destructive', ['delete'], await ranTurn('acceptEdits'))).toBe('today');
    expect(await gate('destructive', ['delete'], await ranTurn('bypassPermissions'))).toBe(
      'allowed'
    );
  });

  it('never runs a call that must wait and did not', async () => {
    wait = true;
    expect(await gate('destructive', ['delete'], await ranTurn('acceptEdits'))).toBe('today');
    expect(await gate('write', ['send'], await ranTurn('acceptEdits'))).toBe('allowed');
  });
});

describe('the wait on an Allowed high-risk call', () => {
  beforeEach(() => {
    everyone = { 'app_every.delete': 'allowed' };
  });

  /** Start the wait below Full, change something, and end it. */
  async function waited(during: (chat: string) => void) {
    const chat = await ranTurn('acceptEdits');
    const holds = holdService();
    const window = await appRowWindowFor(holds.service, contextFor(chat), preflight);
    if (typeof window !== 'function') throw new Error(`no wait: ${window}`);
    during(chat);
    holds.elapse();
    return { run: window(), holds };
  }

  it.each(['trusted', 'careful'] as const)('waits, then runs, on %s below Full', async (which) => {
    preset = which;
    const { run } = await waited(() => {});
    await expect(run).resolves.toEqual({
      via: 'hold',
      holdId: 'hold-a',
      authorityBindingDigest: 'digest-a',
    });
  });

  it.each<[string, (chat: string) => void]>([
    ['the row became Ask', () => void (everyone = { 'app_every.delete': 'ask' })],
    ['the row became Blocked', () => void (agentOwn = { 'app_every.delete': 'blocked' })],
    ['the choice was cleared', () => void (everyone = {})],
    ['the chat read outside text', (chat) => void markRunningTurnOutsider(chat, HOME, WEB)],
    ['the agent could no longer be named', () => void (known = undefined)],
    ['the agent was switched off', () => void (known = { ...AGENT, inactive: 'revoked' })],
    ['the network was let in', openNetwork],
    ['the settings could not be read', makeSettingsUnreadable],
  ])('runs nothing when %s meanwhile', async (_what, during) => {
    const { run, holds } = await waited(during);
    await expect(run).rejects.toMatchObject({ payload: { code: 'HOLD_NO_LONGER_ALLOWED' } });
    expect(holds.release).not.toHaveBeenCalled();
  });

  it('sends a call to the gate, unheld, when a row blocks or asks or the wait is off', async () => {
    const chat = await ranTurn('bypassPermissions');
    const holds = holdService();
    const window = () => appRowWindowFor(holds.service, contextFor(chat), preflight);
    everyone = { 'app_every.delete': 'blocked' };
    expect(await window()).toBe('gate');
    everyone = { 'app_every.delete': 'ask' };
    expect(await window()).toBe('gate');
    [everyone, wait] = [{ 'app_every.delete': 'allowed' }, false];
    expect(await window()).toBe('gate');
    everyone = {};
    expect(await window()).toBe('today');
    expect(holds.start).not.toHaveBeenCalled();
  });

  it.each(['acceptEdits', 'bypassPermissions'])(
    'asks for every delete set to Ask at %s, in place of the wait',
    async (level) => {
      const chat = await ranTurn(level);
      const holds = holdService();
      everyone = { 'app_every.delete': 'ask' };
      for (const waits of [true, false]) {
        wait = waits;
        expect(await appRowWindowFor(holds.service, contextFor(chat), preflight)).toBe('gate');
        expect(await gate('destructive', ['delete'], chat)).toBe('ask');
      }
      expect(holds.start).not.toHaveBeenCalled();
    }
  );

  it('stops a call the ordinary wait held once a row blocks or asks', async () => {
    const context = contextFor(await ranTurn('bypassPermissions'));
    everyone = {};
    expect(await rowsLetItRun(context, preflight)).toBe(true);
    everyone = { 'app_every.delete': 'ask' };
    expect(await rowsLetItRun(context, preflight)).toBe(false);
  });
});

describe('a call the runtime showed no card for, because a row decides it', () => {
  /** Whether the runtime's own gate leaves the call to DorkOS's. */
  const taken = (...call: Parameters<typeof callOf>) =>
    appRowTakesCall(callOf(...call), permissionGateSources());

  it('leaves a call to DorkOS only while a saved row decides it', async () => {
    const chat = await ranTurn('acceptEdits');
    expect(await taken('read', ['read'], chat)).toBe(false);
    for (const state of ['allowed', 'ask', 'blocked'] as const) {
      everyone = { 'app_every.read': state };
      expect(await taken('read', ['read'], chat)).toBe(true);
      expect(await gate('read', ['read'], chat)).toBe(state);
    }
  });

  it('asks once when the choice is cleared before DorkOS decides', async () => {
    const chat = await ranTurn('acceptEdits');
    everyone = { 'app_every.read': 'allowed' };
    expect(await taken('read', ['read'], chat)).toBe(true);
    everyone = {};
    expect(await gate('read', ['read'], chat)).toBe('ask');
    expect(await gate('read', ['read'], chat)).not.toBe('ask');
  });

  it('asks when the wait an Allowed needs never started', async () => {
    const chat = await ranTurn('bypassPermissions');
    everyone = { 'app_every.delete': 'allowed' };
    expect(await taken('destructive', ['delete'], chat)).toBe(true);
    expect(await gate('destructive', ['delete'], chat)).toBe('ask');
  });

  it('forgets a call its own wait decided', async () => {
    const chat = await ranTurn('acceptEdits');
    everyone = { 'app_every.delete': 'allowed' };
    expect(await taken('destructive', ['delete'], chat)).toBe(true);
    const window = await appRowWindowFor(holdService().service, contextFor(chat), preflight);
    expect(typeof window).toBe('function');
    everyone = {};
    expect(await gate('read', ['read'], chat)).not.toBe('ask');
  });
});
