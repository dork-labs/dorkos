/**
 * The marketplace domain's capabilities (migrated onto the Capability Registry
 * in spec `capability-registry`, task 2.2).
 *
 * This module replaces `marketplace-tool-descriptors.ts`: every entry becomes a
 * {@link CapabilityDefinition} preserving the tool name, model-facing
 * description, Zod input schema, and MCP annotation semantics. The transport-
 * neutral handlers in the sibling `tool-*.ts` files are unchanged — each
 * capability's `invoke` calls one and {@link unwrapMcpEnvelope}s its MCP text
 * envelope down to the plain payload the registry contract requires (the two
 * MCP adapters re-wrap it).
 *
 * The confirmation-token trust boundary for the mutation capabilities
 * (`marketplace.install`, `marketplace.update`, `marketplace.uninstall`,
 * `marketplace.create_package`) is preserved exactly: the approval state machine
 * lives inside the handler on `deps.confirmationProvider`. The five read-only
 * lookups carry `readOnlyCarveOut: true`; the four mutations do not.
 *
 * ## Cooperating with the tier gate
 *
 * Since spec `agent-trust` §3.2 the mutation handlers also receive the invocation
 * context, which carries two things they cannot work out for themselves: WHO asked
 * (so the approval card names the agent) and whether a person has ALREADY approved
 * this exact call at the choke point. Without the second, `marketplace.uninstall`
 * — the one `destructive` capability here — would show an operator two cards for
 * one uninstall: the tier gate's, then its own.
 *
 * @module services/marketplace-mcp/marketplace-capabilities
 */
import { z } from 'zod';

import { trustPosture } from '@dorkos/shared/permissions';
import { PageQuerySchema } from '@dorkos/shared/paging';

import { permissionGateSources } from '../core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import type { CapabilityDeps, CapabilityHandlerContext } from '../core/capabilities/index.js';
import { unwrapMcpEnvelope } from '../core/capabilities/mcp-envelope.js';
import {
  keptGateHolds,
  markReasonOf,
  recordMarkCard,
} from '../core/turn-power/mark-record/card-reason.js';
import { quoteSummaryValue } from '../core/approvals/index.js';
import type { MarketplaceConfirmationContext } from './confirmation-provider.js';

import type { MarketplaceMcpDeps } from './marketplace-mcp-tools.js';
import { callerReaderKey } from '../../lib/paging/caller-reader-key.js';
import { createSearchHandler, SearchInputSchema } from './tool-search.js';
import { createGetHandler, GetInputSchema } from './tool-get.js';
import { createListMarketplacesHandler } from './tool-list-marketplaces.js';
import { createListInstalledHandler, ListInstalledInputSchema } from './tool-list-installed.js';
import { createRecommendHandler, RecommendInputSchema } from './tool-recommend.js';
import { createInstallHandler, InstallInputSchema } from './tool-install.js';
import { createUpdateHandler, UpdateInputSchema } from './tool-update.js';
import { createUninstallHandler, UninstallInputSchema } from './tool-uninstall.js';
import { createCreatePackageHandler, CreatePackageInputSchema } from './tool-create-package.js';
import { createLinkHandler, describeLinkApproval, LinkInputSchema } from './tool-link.js';

/**
 * Extend the shared dependency bag with the marketplace domain's service
 * bundle. Optional so a registry composed from other domains alone need not
 * supply it; every marketplace `invoke` asserts its presence via
 * {@link requireMarketplaceDeps}.
 */
declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Marketplace service bundle consumed by the marketplace capabilities. */
    marketplaceDeps?: MarketplaceMcpDeps;
  }
}

/**
 * Narrow the shared bag to the marketplace service bundle, throwing if a
 * registry that owns marketplace capabilities was composed without it (a wiring
 * bug).
 *
 * @param deps - The registry's shared dependency bag.
 * @returns The marketplace service bundle.
 */
function requireMarketplaceDeps(deps: CapabilityDeps): MarketplaceMcpDeps {
  if (!deps.marketplaceDeps) {
    throw new Error('Marketplace capability invoked without marketplaceDeps in the registry bag.');
  }
  // Off since it started: refused as when it never started.
  if (deps.marketplaceDeps.isOff?.()) throw new Error('The marketplace is unavailable.');
  return deps.marketplaceDeps;
}

/**
 * Translate a capability invocation context into what a marketplace handler needs
 * from it: who asked, and whether the call may run without the marketplace's
 * own confirmation.
 *
 * @param context - The context the registry handed this handler.
 * @param runsWhenTrusted - The action is an uninstall, which runs on an
 *   area-level Allowed under Trusted. An install or update brings someone
 *   else's code in, so it keeps the marketplace's confirmation (trust never
 *   extends to code from strangers).
 * @param requiresContentApproval - A generic permission approval cannot approve package contents.
 * @returns The handler-facing caller context.
 */
function callerContext(
  context: CapabilityHandlerContext,
  runsWhenTrusted = false,
  requiresContentApproval = false
): MarketplaceConfirmationContext {
  const requestedBy = context.identity
    ? context.identity.displayName || context.identity.agentPath
    : undefined;
  // A turn that read words from outside the team never spends a standing Allowed (an Always
  // allow, or Allowed under Trusted): those were set for the agent's own work, not for words
  // steering it from outside. Only a card answered for this exact call counts (DOR-4851).
  const outsideWords =
    context.identity !== undefined && keptGateHolds(context.sessionId, context.identity.agentPath);
  const preApproved =
    Boolean(context.trusted) ||
    (!requiresContentApproval &&
      (outsideWords
        ? context.approval?.via === 'approval'
        : personAlreadySaidYes(context.approval) ||
          (runsWhenTrusted && allowedUnderTrusted(context.approval))));
  return {
    ...(requestedBy ? { requestedBy } : {}),
    // The verified home, so the agent that raised a card can take it back (DOR-4965).
    ...(context.identity ? { requestedByPath: context.identity.agentPath } : {}),
    ...(outsideWords ? { outsideWords: true } : {}),
    // The card says why only when the turn's outside text is what raised it (spec `fewer-asks`
    // §8.4); a card for package contents is raised whatever the turn read.
    ...(outsideWords && !requiresContentApproval && standingYes(context, runsWhenTrusted)
      ? {
          // Unmarked, the standing Allowed would have run it; the switch never lifts this gate.
          markReason: markReasonOf(
            { sessionIds: [context.sessionId], agentPath: context.identity?.agentPath },
            { markAlone: 'kept' }
          ),
        }
      : {}),
    // Package contents need their own digest-bound yes. Other operations
    // retain the existing permission and trusted-caller decisions.
    ...(preApproved ? { preApproved: true } : {}),
  };
}

/**
 * Whether a standing Allowed would let this call run with no card, were its turn unmarked.
 *
 * @param context - The verified caller.
 * @param runsWhenTrusted - As {@link callerContext} reads it.
 */
function standingYes(context: CapabilityHandlerContext, runsWhenTrusted: boolean): boolean {
  return (
    !context.trusted &&
    context.approval?.via !== 'approval' &&
    (personAlreadySaidYes(context.approval) ||
      (runsWhenTrusted && allowedUnderTrusted(context.approval)))
  );
}

/**
 * Record the card a marked turn raised where a standing Allowed would otherwise have let the call
 * run (spec `fewer-asks` §5.2): the mark is what asked. The card's answer is written where every
 * card's ending passes. Never changes the result.
 *
 * @param context - The verified caller.
 * @param action - The capability, by id.
 * @param runsWhenTrusted - As {@link callerContext} reads it.
 * @param result - What the tool answered.
 * @returns The same result.
 */
function withMarkCard<T>(
  context: CapabilityHandlerContext,
  action: string,
  runsWhenTrusted: boolean,
  result: T
): T {
  const card = result as { status?: unknown; approvalId?: unknown } | null;
  if (card?.status !== 'requires_confirmation' || typeof card.approvalId !== 'string') {
    return result;
  }
  const agentPath = context.identity?.agentPath;
  if (
    agentPath &&
    standingYes(context, runsWhenTrusted) &&
    keptGateHolds(context.sessionId, agentPath)
  ) {
    recordMarkCard({ sessionId: context.sessionId, agentPath }, action, card.approvalId);
  }
  return result;
}

/**
 * Whether the gate let this call through on an Allowed area on a Trusted
 * install (ADR `261006-225605`). Used for an uninstall only: removing a
 * package brings no one else's code in, so it runs and is recorded with no
 * confirmation. An install or update still confirms, because what a package
 * carries is code from strangers. A config that cannot be read is not Trusted.
 *
 * @param approval - What the gate concluded, when the call was gated.
 */
function allowedUnderTrusted(approval: CapabilityHandlerContext['approval']): boolean {
  if (approval?.via !== 'permission') return false;
  try {
    return trustPosture(permissionGateSources().readConfig().preset) === 'trusted';
  } catch {
    return false;
  }
}

/**
 * Whether what the gate concluded is a person's yes for THIS action.
 *
 * An area-level Allowed is not one: a preset or an area default says "this kind
 * of work may run", and the marketplace's own confirmation is how a person sees
 * which package is about to land. Only an approval spent on this call, or an
 * Allowed set on this one action, stands in for it. (Under Trusted an install,
 * update or uninstall runs on the area-level Allowed anyway: see
 * {@link allowedUnderTrusted}.)
 *
 * @param approval - What the gate concluded, when the call was gated.
 */
function personAlreadySaidYes(approval: CapabilityHandlerContext['approval']): boolean {
  if (!approval) return false;
  if (approval.via === 'approval') return true;
  // A cancel window is only ever a connected-app action's, never a package's.
  if (approval.via !== 'permission') return false;
  return approval.source === 'agent-action' || approval.source === 'default-action';
}

/**
 * The marketplace domain: read-only lookups first, then the four
 * confirmation-gated mutations. This is the registration order on both MCP
 * servers.
 */
export const marketplaceDomain: CapabilityDomain = {
  name: 'marketplace',
  assertDeps: requireMarketplaceDeps,
  capabilities: [
    // ── Read-only lookups ───────────────────────────────────────────────────
    defineCapability({
      id: 'marketplace.search',
      title: 'Search marketplace',
      description:
        'Search the DorkOS marketplace for installable packages (agents, plugins, skill packs, adapters). ' +
        'Returns matching entries from every enabled marketplace source. ' +
        'Filters: type (agent/plugin/skill-pack/adapter), category, tags, marketplace, query (free-text).',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: z.object(SearchInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_search',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          annotations: { idempotentHint: true, openWorldHint: true },
        },
      },
      invoke: async (deps, input) =>
        unwrapMcpEnvelope(await createSearchHandler(requireMarketplaceDeps(deps))(input)),
    }),
    defineCapability({
      id: 'marketplace.get',
      title: 'Get marketplace package',
      description:
        'Get full details for a marketplace package by name. Returns the package manifest, README, marketplace metadata, and any DorkOS-specific fields (type, category, tags).',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: z.object(GetInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_get',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          annotations: { idempotentHint: true, openWorldHint: true },
        },
      },
      invoke: async (deps, input) =>
        unwrapMcpEnvelope(await createGetHandler(requireMarketplaceDeps(deps))(input)),
    }),
    defineCapability({
      id: 'marketplace.list_marketplaces',
      title: 'List marketplace sources',
      description:
        'List configured marketplace sources. Each source includes name, source URL/path, enabled flag, ' +
        'total package count, and lastFetch: how the latest fetch of its listing went (never | fetched | ' +
        'failed | stale, with the reason). A packageCount of 0 with lastFetch failed means the listing ' +
        "didn't load, not that the marketplace is empty. A page at a time, in the order the sources " +
        'are kept: pass nextCursor back as cursor for the next page; nextCursor null means the last.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: PageQuerySchema,
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_list_marketplaces',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          annotations: { idempotentHint: true },
        },
      },
      invoke: async (deps, query) =>
        unwrapMcpEnvelope(await createListMarketplacesHandler(requireMarketplaceDeps(deps))(query)),
    }),
    defineCapability({
      id: 'marketplace.list_installed',
      title: 'List installed packages',
      description:
        'List packages currently installed in this DorkOS instance, one entry per installation across scopes. ' +
        'A package installed globally and on two agents returns three entries, each tagged with scope ' +
        '(global | agent-local | override) and, for agent installs, the owning agent id and name. ' +
        'Filter by type (agent/plugin/skill-pack/adapter). Includes install path, version, and provenance. ' +
        'Pass checkUpdates:true to also get, per entry, update.status (update-available | current | unknown), ' +
        "update.latestVersion and a note. That checks each package's marketplace, so it is slower; " +
        'without it nothing is fetched. Pass verify:true to also get, per entry, integrity.status ' +
        '(clean | modified | unknown) with the files that changed since install; that reads every shipped file. ' +
        'An entry with undo ({ version, contentHash }) names the earlier version DorkOS kept, which a person approved before the last update: ' +
        'marketplace_update with revert:true asks to put it back. ' +
        'A page at a time: pass nextCursor back as cursor for the next page; nextCursor null means the last. ' +
        'One installed or removed while paging can repeat or be missed.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: z.object(ListInstalledInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_list_installed',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          // `checkUpdates` reads each package's (possibly remote) marketplace.
          annotations: { idempotentHint: true, openWorldHint: true },
        },
      },
      invoke: async (deps, input, context) =>
        unwrapMcpEnvelope(
          await createListInstalledHandler(requireMarketplaceDeps(deps))(
            input,
            // An agent reads no dev link's working folder, as on the REST read (DOR-4978).
            {
              agentAsking:
                context.identity !== undefined || context.agentIdentityPresented === true,
              key: callerReaderKey(context),
            }
          )
        ),
    }),
    defineCapability({
      id: 'marketplace.recommend',
      title: 'Recommend packages',
      description:
        'Recommend marketplace packages based on a context description (e.g., "I need to track errors in my Next.js app"). Uses keyword + tag matching. Returns top matches with relevance scores and reasons. ' +
        'installed:true means it is already installed for you (globally or in your project), so do not offer it as new; ' +
        'no installed field means DorkOS could not tell.',
      tier: 'observe',
      area: null,
      areaNote: 'reading',
      input: z.object(RecommendInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_recommend',
          servers: ['in-session', 'external'],
          readOnlyCarveOut: true,
          annotations: { idempotentHint: true, openWorldHint: true },
        },
      },
      // The session's own project, so `installed` covers it beside the global
      // scope and never another agent's project.
      invoke: async (deps, input, context) =>
        unwrapMcpEnvelope(
          await createRecommendHandler(requireMarketplaceDeps(deps))(input, {
            ...(context.cwd && { projectPath: context.cwd }),
          })
        ),
    }),

    // ── Mutations (gated by the confirmation provider) ──────────────────────
    defineCapability({
      id: 'marketplace.install',
      title: 'Install package',
      description:
        'Install a package from a configured marketplace. A permission card may come first. ' +
        'Package contents always need user confirmation: the review call returns ' +
        'status:requires_confirmation with a token, and after the user approves in DorkOS you ' +
        're-call with confirmationToken to complete the install. A package that brings hooks or ' +
        'global plugins still asks the user before those run.',
      tier: 'act',
      area: 'packages',
      approvalDisplayFields: ['name', 'marketplace', 'projectPath'],
      // The card is built before input validation, so a call without a name
      // still gets a sentence rather than a crash.
      approvalSentence: (input) => {
        const name = (input as { name?: unknown } | undefined)?.name;
        return typeof name === 'string'
          ? `wants to install ${quoteSummaryValue(name)}`
          : 'wants to install a package';
      },
      approvalViewDetail: () => 'DorkOS will show you what’s in it next.',
      input: z.object(InstallInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_install',
          servers: ['in-session', 'external'],
          // Fetches the package from its configured (possibly remote) source.
          annotations: { openWorldHint: true },
        },
      },
      invoke: async (deps, input, context) =>
        unwrapMcpEnvelope(
          await createInstallHandler(requireMarketplaceDeps(deps))(
            input,
            callerContext(context, false, true)
          )
        ),
    }),
    defineCapability({
      id: 'marketplace.update',
      title: 'Update packages',
      description:
        'Check installed marketplace packages for newer versions, and install them. ' +
        'By default it only checks: one entry per installation, with status (update-available | current | unknown), ' +
        'installedVersion, latestVersion, a note saying why when it could not tell, and where it is installed ' +
        '(installPath, scope, agentPath). Nothing changes. ' +
        'Narrow it with names (every copy of those packages) and/or installPaths (exact copies, as a check reported them). ' +
        'Pass apply:true to reinstall every selected package that has a newer version, each where it is installed. ' +
        'A permission card may come first. Apply always needs confirmation of the package contents: the review call checks, then returns status:requires_confirmation with a token ' +
        'and the updates it would make (versions, and every command, scheduled job, server, monitor and skill tool the new versions bring). ' +
        'After the user approves in DorkOS, re-call with the same arguments plus confirmationToken. If a new version changed ' +
        'in between, it asks again. Too many updates for one approval are refused: apply fewer, by installPaths. ' +
        'A linked (symlinked) install is never reinstalled. ' +
        'Pass revert:true with exactly one installPaths entry to undo the last update a person approved there: ' +
        'one card, then the version it replaced comes back. There is no undo of an undo. ' +
        'marketplace_list_installed shows `undo` on each installation that has one; the owner can also click Undo update on the Installed list in the app.',
      tier: 'act',
      // Same area as install: an applied update is an install of a new version.
      area: 'packages',
      approvalDisplayFields: ['names', 'installPaths', 'apply', 'revert'],
      approvalSentence: () => 'wants to review package updates',
      approvalViewDetail: () => 'DorkOS will show you what’s in it next.',
      input: z.object(UpdateInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_update',
          servers: ['in-session', 'external'],
          // Reads each package's (possibly remote) marketplace, and fetches it on apply.
          annotations: { openWorldHint: true },
        },
      },
      invoke: async (deps, input, context) =>
        unwrapMcpEnvelope(
          await createUpdateHandler(requireMarketplaceDeps(deps))(
            input,
            callerContext(context, false, true)
          )
        ),
    }),
    defineCapability({
      id: 'marketplace.uninstall',
      title: 'Uninstall package',
      description:
        'Uninstall a previously installed marketplace package. Asks the user first unless your ' +
        'permissions allow it. ' +
        'By default, keeps the files you and your agents added or changed; purge:true removes them. ' +
        'Uninstalling an agent package removes the agent from the team (rooms, schedules, sign-ins, access), ' +
        'and reinstalling does not restore that.',
      tier: 'destructive',
      area: 'packages',
      input: z.object(UninstallInputSchema),
      output: z.unknown(),
      // What a person needs to decide, and nothing else. `confirmationToken` is a
      // field of this schema, so without this allowlist the card — and the
      // agent-readable pending list, and the SSE broadcast — echoed whatever token
      // a model put there.
      approvalDisplayFields: ['name', 'purge', 'projectPath'],
      surfaces: {
        mcp: {
          toolName: 'marketplace_uninstall',
          servers: ['in-session', 'external'],
          annotations: { idempotentHint: true },
        },
      },
      invoke: async (deps, input, context) =>
        withMarkCard(
          context,
          'marketplace.uninstall',
          true,
          unwrapMcpEnvelope(
            await createUninstallHandler(requireMarketplaceDeps(deps))(
              input,
              callerContext(context, true)
            )
          )
        ),
    }),
    defineCapability({
      id: 'marketplace.create_package',
      title: 'Create package',
      description:
        "Scaffold a new package in the user's personal marketplace. Creates files on disk under " +
        '~/.dork/personal-marketplace/packages/<name>/ and registers the package in personal marketplace.json. ' +
        'Requires user confirmation. Publishing to a public marketplace is a separate step.',
      tier: 'act',
      area: 'packages',
      approvalDisplayFields: ['name', 'type'],
      input: z.object(CreatePackageInputSchema),
      output: z.unknown(),
      surfaces: {
        mcp: {
          toolName: 'marketplace_create_package',
          servers: ['in-session', 'external'],
        },
      },
      invoke: async (deps, input, context) =>
        withMarkCard(
          context,
          'marketplace.create_package',
          false,
          unwrapMcpEnvelope(
            await createCreatePackageHandler(requireMarketplaceDeps(deps))(
              input,
              callerContext(context)
            )
          )
        ),
    }),
    // ── Dev links (DOR-2696) ────────────────────────────────────────────────
    defineCapability({
      id: 'marketplace.link',
      title: 'Run a package from a folder',
      description:
        'Run a plugin or skill pack from a folder on this computer, so edits take effect without reinstalling. ' +
        'A person must approve the exact folder. Pass an absolute path. Use projectPath for one project.',
      // Destructive with no area: the tier gate asks a person on every call,
      // bound to this exact input, and no setting can pre-approve it. There is
      // no confirmation of its own inside the handler, so nothing asks twice.
      tier: 'destructive',
      area: null,
      areaNote:
        'Always asks: a dev link runs a folder’s code unreviewed on every edit, so no setting may pre-approve it.',
      input: LinkInputSchema,
      output: z.unknown(),
      // The sentence names the call; the card's detail is the folder in full
      // plus the extensions it may run and what it runs, read from the folder
      // now and BOUND into the approval, so a folder that changes between the
      // card and the retry is asked about again rather than linked.
      approvalDisplayFields: ['path', 'projectPath', 'replaceInstalled'],
      describeApprovalChange: (deps, input) =>
        describeLinkApproval(requireMarketplaceDeps(deps), input),
      surfaces: {
        mcp: {
          toolName: 'marketplace_link',
          servers: ['in-session', 'external'],
        },
      },
      invoke: async (deps, input, context) =>
        createLinkHandler(requireMarketplaceDeps(deps))(input, {
          trusted: !!context.trusted,
          ...(context.approvedChange !== undefined && { approvedChange: context.approvedChange }),
        }),
    }),
  ],
};
