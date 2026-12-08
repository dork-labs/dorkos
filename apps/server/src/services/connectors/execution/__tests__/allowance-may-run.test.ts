/**
 * An archive an agent's allowance covers skips only the person's answer and the 60 seconds
 * (DOR-5645, A2c). The cancel window's other rules still hold (`allowanceMayRunUnasked`): Trusted,
 * an agent in a chat, an agent DorkOS knows and has not switched off, and network access closed
 * unless the chat is set to Full. A chat level that asks does not stop it: skipping the ask is what
 * the person allowed.
 */
import { describe, expect, it } from 'vitest';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import type { CapabilityInvocationContext } from '../../../core/capabilities/registry.js';
import { createServerPrincipal } from '../../principal/server-principal.js';
import { allowanceMayRunUnasked, type HoldEligibilitySources } from '../destructive-hold-window.js';

const HOME = '/agents/scout';
const SESSION = 'chat-scout';
const ASKS: TurnPermissionLevel = { asks: 'always', reach: 'everything' };
const IDENTITY = { agentPath: HOME, displayName: 'Scout', createdAt: '2026-12-04T00:00:00.000Z' };

const PRINCIPAL = createServerPrincipal({
  kind: 'runtime',
  owner: { kind: 'local_install', installationId: 'install-a' },
  bindingId: 'binding-a',
  runtime: 'claude-code',
  canonicalSessionId: SESSION,
  agentId: 'agent-scout',
  agentPath: HOME,
  canonicalCwd: HOME,
});

function context(extra: Record<string, unknown> = {}): CapabilityInvocationContext {
  return {
    identity: IDENTITY,
    sessionId: SESSION,
    serverPrincipal: PRINCIPAL,
    ...extra,
  } as unknown as CapabilityInvocationContext;
}

/** A Trusted install, a known agent, network access closed, a chat whose level asks. */
function sources(change: Partial<HoldEligibilitySources> = {}): HoldEligibilitySources {
  return {
    trusted: () => true,
    describeAgent: async () => IDENTITY,
    turnLevel: () => ASKS,
    strangerTurn: () => false,
    plainNetworkOpen: () => false,
    chosenFull: () => false,
    ...change,
  };
}

describe('an allowed archive still meets the cancel window’s own rules', () => {
  it('may run on Trusted, for a known agent in a chat, with network access closed', async () => {
    expect(await allowanceMayRunUnasked(context(), sources())).toBe(true);
  });

  it('keeps the card on Careful', async () => {
    expect(await allowanceMayRunUnasked(context(), sources({ trusted: () => false }))).toBe(false);
  });

  it('keeps the card while network access is open over plain http, below Full', async () => {
    const open = sources({ plainNetworkOpen: () => true });
    expect(await allowanceMayRunUnasked(context(), open)).toBe(false);
    expect(await allowanceMayRunUnasked(context(), { ...open, chosenFull: () => true })).toBe(true);
  });

  it('keeps the card for an agent switched off, or one DorkOS cannot name', async () => {
    const off = { ...IDENTITY, inactive: 'revoked' as const };
    expect(
      await allowanceMayRunUnasked(
        context({ identity: undefined }),
        sources({ describeAgent: async () => off })
      )
    ).toBe(false);
    expect(
      await allowanceMayRunUnasked(
        context({ identity: undefined }),
        sources({ describeAgent: async () => undefined })
      )
    ).toBe(false);
  });

  it('keeps the card with no chat principal, for a trusted caller, or with a token', async () => {
    expect(await allowanceMayRunUnasked(context({ serverPrincipal: undefined }), sources())).toBe(
      false
    );
    expect(await allowanceMayRunUnasked(context({ trusted: true }), sources())).toBe(false);
    expect(await allowanceMayRunUnasked(context({ approvalToken: 'tok' }), sources())).toBe(false);
  });
});
