/**
 * What the marketplace capabilities read off an invocation context — the seam
 * between the tier gate and the marketplace's own, older confirmation step
 * (spec `agent-approval-settings` §3.3, §3.4).
 *
 * `callerContext` in `marketplace-capabilities.ts` turns that context into
 * `preApproved`, which is what stops a handler asking a second time for something
 * a person just allowed. It tests TWO different proofs of the same fact —
 * `context.approval` and `context.trusted` — and the whole value of this file is
 * that both are pinned, so a change to one arm cannot silently break the other.
 *
 * ## Why the trusted arm has its own test, and why it was written first
 *
 * `GrantedApproval` became a discriminated union so a standing permission can be
 * told from a spent approval. Editing the `context.approval` arm to read a union is
 * exactly the kind of edit that disturbs the `context.trusted` arm sitting next to
 * it in the same expression. Saying "be careful" would have been an invariant that
 * holds because nobody has broken it yet, which is the pattern this feature exists
 * to remove.
 *
 * So this file landed BEFORE the union, green against the code as it stood, and was
 * checked capable of going red by breaking the arm on purpose. A test written after
 * the change it protects has never been red and proves nothing.
 *
 * ## The trusted arm may be unreachable in production, and it is kept anyway
 *
 * A trusted-caller marker is minted at only a few routes, and the marketplace ones
 * call the install and uninstall flows directly rather than through
 * `registry.invoke`, which is what populates a handler context. So nothing in the
 * tree is known to reach a marketplace handler WITH a marker today. That is a
 * reason to pin the arm, not to delete it: the trusted path is how the cockpit
 * avoids asking a person twice, and an unreachable arm is the kind that rots
 * silently.
 *
 * @vitest-environment node
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { PermissionPreset } from '@dorkos/shared/permissions';

import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { marketplaceDomain } from '../marketplace-capabilities.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../runtimes/claude-code/runtime-constants.js';
import { recordTurnLevels } from '../../core/turn-power/turn-levels.js';
import { resetLiveOutsiderTurns } from '../../core/turn-power/live-outsider-turns.js';
import { trustedCaller } from '../../core/capabilities/trusted-caller.js';
import {
  initPermissionGate,
  resetPermissionGate,
  type CapabilityHandlerContext,
} from '../../core/capabilities/index.js';
import type { CapabilityDeps } from '../../core/capabilities/index.js';
import type { MarketplaceMcpDeps } from '../marketplace-mcp-tools.js';
import type { ConfirmationResult } from '@dorkos/shared/confirmation';
import type { ConfirmationProvider, ConfirmationRequest } from '../confirmation-provider.js';
import type {
  UninstallRequest,
  UninstallResult,
} from '../../marketplace/flows/uninstall/support.js';

/** The one `destructive` marketplace capability, and the one this file drives. */
const uninstall = marketplaceDomain.capabilities.find((c) => c.id === 'marketplace.uninstall')!;

/** What every test here asks for. */
const INPUT = { name: 'sentry-monitor' };

/**
 * A registry dependency bag holding only what the uninstall handler reads, plus
 * spies on the two things this file asserts about: whether the confirmation step
 * was asked, and whether the uninstall actually ran.
 *
 * @returns The bag and the two spies.
 */
function buildDeps(): {
  deps: CapabilityDeps;
  askedForConfirmation: ReturnType<typeof vi.fn>;
  ranUninstall: ReturnType<typeof vi.fn>;
} {
  const askedForConfirmation = vi.fn(
    async (_req: ConfirmationRequest): Promise<ConfirmationResult> => ({
      status: 'pending',
      token: 'confirmation-token',
      approvalId: 'approval-1',
    })
  );
  const ranUninstall = vi.fn(async (req: UninstallRequest): Promise<UninstallResult> => ({
    ok: true,
    packageName: req.name,
    removedFiles: 1,
    preservedData: [],
  }));

  const confirmationProvider: ConfirmationProvider = {
    requestInstallConfirmation: askedForConfirmation,
    resolveToken: async () => ({ status: 'declined', reason: 'not used in these tests' }),
  };

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

  const marketplaceDeps = {
    dorkHome: '/tmp/.dork-test',
    installer: {} as MarketplaceMcpDeps['installer'],
    sourceManager: {} as MarketplaceMcpDeps['sourceManager'],
    fetcher: {} as MarketplaceMcpDeps['fetcher'],
    cache: {} as MarketplaceMcpDeps['cache'],
    uninstallFlow: { uninstall: ranUninstall } as unknown as MarketplaceMcpDeps['uninstallFlow'],
    updateFlow: {} as MarketplaceMcpDeps['updateFlow'],
    confirmationProvider,
    onPluginsChanged: vi.fn(),
    consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    logger,
  } satisfies MarketplaceMcpDeps;

  const deps: CapabilityDeps = { logger, marketplaceDeps };

  return { deps, askedForConfirmation, ranUninstall };
}

/**
 * Invoke `marketplace.uninstall` with one handler context.
 *
 * @param context - The context the registry would have handed the handler.
 * @returns Whether the confirmation step was asked, and whether the uninstall ran.
 */
async function invokeWith(
  context: CapabilityHandlerContext
): Promise<{ asked: boolean; ran: boolean }> {
  const { deps, askedForConfirmation, ranUninstall } = buildDeps();
  await uninstall.invoke(deps, uninstall.input.parse(INPUT), context);
  return {
    asked: askedForConfirmation.mock.calls.length > 0,
    ran: ranUninstall.mock.calls.length > 0,
  };
}

describe('callerContext turns a proof of consent into preApproved', () => {
  it('asks the confirmation step when the context carries no proof at all', async () => {
    // The control. Without this, every assertion below could pass against a
    // handler that simply never asks anybody anything.
    expect(await invokeWith({})).toEqual({ asked: true, ran: false });
  });

  it('does not ask again when the tier gate spent an approval', async () => {
    const result = await invokeWith({ approval: { via: 'approval', approvalId: 'appr_01' } });

    expect(result).toEqual({ asked: false, ran: true });
  });

  it('does not ask again when an Allowed permission let the call through', async () => {
    // The gate resolves the permission and puts it on the context, where the
    // same arm converts it. One decision, two enforcement points — which is what
    // stops "Always allow" meaning "allow at one of the two places that ask".
    const result = await invokeWith({ approval: { via: 'permission', source: 'agent-action' } });

    expect(result).toEqual({ asked: false, ran: true });
  });

  it('does not ask again when the caller proved it may DECIDE approvals', async () => {
    // The arm this file exists for. A trusted caller has already cleared a bar at
    // least as high as the confirmation this flow would go and fetch, so asking it
    // to answer its own question would be the second card that spec `agent-trust`
    // §3.2 set out to remove.
    const marker = trustedCaller({
      agentIdentityPresented: false,
      approvalTokenPresented: false,
      loginEnabled: () => false,
    });
    expect(marker, 'a caller presenting neither header may decide under local-trust').toBeDefined();

    const result = await invokeWith({ trusted: marker! });

    expect(result).toEqual({ asked: false, ran: true });
  });
});

describe('an area-level Allowed, by trust posture (ADR 261006-225605)', () => {
  /** The gate let the call through on the preset's area-level Allowed. */
  const AREA_ALLOWED: CapabilityHandlerContext = {
    approval: { via: 'permission', source: 'preset' },
  };

  /** Wire the install's preset, the one fact the posture is read from. */
  function onPreset(preset: PermissionPreset | null): void {
    initPermissionGate({ readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }) });
  }

  afterEach(() => resetPermissionGate());

  it('runs with no confirmation under Trusted', async () => {
    onPreset('trusted');
    expect(await invokeWith(AREA_ALLOWED)).toEqual({ asked: false, ran: true });
  });

  it('runs with no confirmation on an install that never chose, which is Trusted', async () => {
    onPreset(null);
    expect(await invokeWith(AREA_ALLOWED)).toEqual({ asked: false, ran: true });
  });

  it('still asks under Careful', async () => {
    onPreset('careful');
    expect(await invokeWith(AREA_ALLOWED)).toEqual({ asked: true, ran: false });
  });

  it('still asks when the config cannot be read', async () => {
    initPermissionGate({
      readConfig: () => {
        throw new Error('EIO');
      },
    });
    expect(await invokeWith(AREA_ALLOWED)).toEqual({ asked: true, ran: false });
  });
});

describe('a turn that read words from outside the team (DOR-4851)', () => {
  const AGENT = {
    agentPath: '/agents/maple',
    displayName: 'Maple',
    createdAt: new Date().toISOString(),
  };
  let counter = 0;

  /** A chat whose latest turn carried the outsider mark, as a room with another person sets it. */
  async function markedChat(): Promise<string> {
    const sessionId = `outside-words-${(counter += 1)}`;
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => 'bypassPermissions'
    );
    for await (const _event of runtime.sendMessage(sessionId, 'hi', {
      permissionCeiling: 'runtime-default',
    })) {
      // drain
    }
    return sessionId;
  }

  afterEach(() => {
    resetPermissionGate();
    resetLiveOutsiderTurns();
  });

  it('asks, though the person set Always allow on the action', async () => {
    const sessionId = await markedChat();
    const result = await invokeWith({
      identity: AGENT,
      sessionId,
      approval: { via: 'permission', source: 'agent-action' },
    });
    expect(result).toEqual({ asked: true, ran: false });
  });

  it('says why on the card only when the turn is what raised it', async () => {
    const sessionId = await markedChat();
    const { deps, askedForConfirmation } = buildDeps();
    const ask = (approval?: CapabilityHandlerContext['approval']) =>
      uninstall.invoke(deps, uninstall.input.parse(INPUT), {
        identity: AGENT,
        sessionId,
        ...(approval ? { approval } : {}),
      });
    await ask({ via: 'permission', source: 'agent-action' });
    await ask();
    const [raised, wouldAskAnyway] = askedForConfirmation.mock.calls.map(([req]) => req);
    expect(raised.markReason).toEqual({ kind: 'unknown' });
    expect(wouldAskAnyway).not.toHaveProperty('markReason');
  });

  it('asks, though the area is Allowed under Trusted', async () => {
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    });
    const sessionId = await markedChat();
    const result = await invokeWith({
      identity: AGENT,
      sessionId,
      approval: { via: 'permission', source: 'preset' },
    });
    expect(result).toEqual({ asked: true, ran: false });
  });

  it('still runs on a card the person answered for this exact call', async () => {
    const sessionId = await markedChat();
    const result = await invokeWith({
      identity: AGENT,
      sessionId,
      approval: { via: 'approval', approvalId: 'appr_02' },
    });
    expect(result).toEqual({ asked: false, ran: true });
  });

  it('leaves the agent’s own unmarked work on its Always allow', async () => {
    const result = await invokeWith({
      identity: AGENT,
      sessionId: 'clean-chat',
      approval: { via: 'permission', source: 'agent-action' },
    });
    expect(result).toEqual({ asked: false, ran: true });
  });
});
