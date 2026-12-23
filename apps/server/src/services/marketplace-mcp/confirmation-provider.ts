/**
 * Confirmation provider — gates marketplace mutation tools (install,
 * uninstall, update, create-package) behind explicit user approval.
 *
 * Two implementations cover the contexts in which an MCP marketplace tool may be
 * invoked:
 *
 * 1. {@link TokenConfirmationProvider} — for external MCP clients
 *    (Claude Code, Cursor, Codex). Issues short-lived single-use tokens; the
 *    user approves out-of-band in the DorkOS UI; the agent re-calls the tool
 *    with the token.
 * 2. {@link InAppConfirmationProvider} — wires a callback to the existing
 *    `InstallConfirmationDialog` from spec 03, for an in-process caller that
 *    wants one. No boot path constructs it today; it is exercised only by
 *    this module's own tests and `tool-install.test.ts`.
 *
 * ## There is no third one, and that is deliberate
 *
 * An always-approve implementation used to exist behind an environment
 * variable, for CI and evals. It was removed (DOR-501): a switch that turns a
 * consent gate off is a second code path nobody watches, and it made every test
 * that used it evidence about the switch rather than about the product.
 * Automation now answers the approval through the same routes a person uses —
 * `GET /api/approvals/pending` then `POST /api/approvals/:id/decision` — which is
 * both honest and a stronger test. Do not add one back.
 *
 * ## These are wrappers, not a mechanism
 *
 * The token state machine lives in `services/core/approvals` (spec
 * `agent-trust` §3.3) — one approval primitive shared with capability tier
 * enforcement, so an operator sees marketplace installs and every other gated
 * action on the same approval card. This module only translates between that
 * primitive and the `ConfirmationResult` shape the marketplace tools speak.
 *
 * @module services/marketplace-mcp/confirmation-provider
 */
import type { PermissionPreview } from '../marketplace/types.js';
import {
  hashApprovalInput,
  quoteSummaryValue,
  ApprovalInputNotBindableError,
  type ApprovalService,
} from '../core/approvals/index.js';
import {
  describeDisclosedEffects,
  describeEffectsInFull,
  disclosedEffectsOf,
  type DisclosedEffects,
} from '../marketplace/preview/disclosed-effects.js';
import { disclosesAnything } from '@dorkos/shared/marketplace-schemas';
import { logger } from '../../lib/logger.js';
import type { ApprovableUpdate } from '../marketplace/flows/update-installed.js';
import { describeUpdatesInFull, UPDATE_DETAIL_MAX_LENGTH } from './update-approval-detail.js';
import { describeInstallLibraries } from './npm-library-lines.js';
import type { MarketplaceCardInput } from '../core/approvals/approval-storable.js';
import { planMarketplaceCard } from './approval-summary-card.js';
import { describePackageInFull } from '../marketplace/preview/extension-disclosure.js';
import { withOutsideWordsNote } from '../core/approvals/notes/outside-words.js';

/** The kind of mutation a confirmation request is gating. */
export type ConfirmationOperation =
  | 'install'
  | 'uninstall'
  | 'update'
  | 'create-package'
  | 'create-agent-from-template'
  | 'create-workspace';

/**
 * Result of a confirmation request, discriminated by `status`.
 *
 * - `approved` — the user consented; the caller may proceed.
 * - `declined` — the user refused; `reason` is an optional human-readable note.
 * - `pending` — the request is awaiting out-of-band approval; the caller must
 *   re-resolve the returned `token` later. `approvalId` names the card that is
 *   waiting, so the agent can take it back with `withdraw_approval_request` once
 *   it no longer needs it (DOR-4965). `reason` is set only when this pending
 *   result REPLACED an approval that no longer covered the action — a stale token
 *   the provider re-asked for rather than honoring — so the caller can say why a
 *   second card appeared.
 */
export type ConfirmationResult =
  | {
      status: 'approved';
      /** The signed-in account that said yes on the card, when login is on. */
      decidedByUserId?: string;
    }
  | {
      status: 'declined';
      reason?: string;
      /** `person` when a person said no; absent when DorkOS refused before anyone decided. */
      by?: 'person';
    }
  | { status: 'pending'; token: string; approvalId: string; reason?: string };

/**
 * The line every `requires_confirmation` answer ends with, so an agent knows
 * it can take back the card it raised once it no longer needs it (DOR-4965).
 */
export const WITHDRAW_PENDING_HINT =
  'If you no longer need it, take the card down with withdraw_approval_request and this approvalId.';

/**
 * One settings file a template carries, as the card writes it out (DOR-2325):
 * its text with every hidden or control character made visible, or why it is
 * not shown. The shape `inspectTemplate` produces.
 */
export interface TemplateSettingsFileShown {
  /** Its path in the template. */
  path: string;
  /** Its size. */
  bytes: number;
  /** Its text, made visible; absent when `omitted` says why. */
  content?: string;
  /** Too long to show, not text, or a link (which is never copied). */
  omitted?: 'too-long' | 'not-text' | 'link';
}

/**
 * Payload for {@link ConfirmationProvider.requestInstallConfirmation}.
 *
 * Every field here is part of what the user actually agreed to, so every field
 * here is hashed into the approval's binding (see {@link bindingOf}) — `preview`
 * through the executable subset {@link disclosedEffectsOf} names, the rest
 * verbatim. Adding a field that reaches the mutation without adding it here would
 * let a retry change the effect the user approved.
 */
export interface ConfirmationRequest {
  /**
   * The package the operation is about. For an update, which can cover several,
   * the distinct names in order, joined with `, ` — a label; {@link updates}
   * carries the exact reinstalls.
   */
  packageName: string;
  /**
   * Which marketplace to act in. Absent means "search every enabled
   * marketplace, first match wins" — a materially different resolution from any
   * named source, so absence is bound as absence and never defaulted to a source
   * name the caller did not pin.
   */
  marketplace?: string;
  operation: ConfirmationOperation;
  /**
   * Uninstall only: also delete the package's saved data and secrets. This is
   * the difference between a reversible uninstall and an irreversible one, so it
   * is both shown to the user and bound into the approval.
   */
  purge?: boolean;
  /**
   * Install/uninstall only: the project whose scope is being changed. Absent
   * means the global scope. Bound so an approval for one project cannot be
   * redirected at another.
   */
  projectPath?: string;
  /**
   * Create-package only: the kind of package being scaffolded, which decides the
   * shape of what lands on disk. Free-text metadata (description, author,
   * categories) is deliberately NOT bound — it changes what the package says
   * about itself, not what happens to the user's machine.
   */
  packageType?: string;
  /**
   * Update only: every reinstall the apply would make — the installation, its
   * versions, and everything its new version would run (DOR-2195).
   *
   * Bound as a set of `{ installPath, latestVersion, disclosed }`: the installation by its path
   * (unique, where a name is not — a plugin and an agent can share one), and the
   * hooks, scheduled jobs and MCP servers of the new version the person was
   * shown. Order does not matter, since two scans may list the same
   * installations differently. So an approval cannot be stretched over one more
   * installation, or over a new version that runs something else. Every field is
   * listed in full on the card's detail; a list too long for it gets a summary
   * card, with the full list behind its link (DOR-3070).
   */
  updates?: readonly ApprovableUpdate[];
  /**
   * Install only: everything the install would do, as the person was shown it.
   *
   * The EXECUTABLE part of it is bound into the approval — every hook command
   * string and every scheduled job's cron and permission mode (DOR-647). Those are
   * the facts the headline disclosure is made of since DOR-635, so a re-resolve
   * that changes them changes what the yes was about. The file lists, extensions,
   * secrets, dependencies and conflicts stay out; see {@link disclosedEffectsOf}
   * for the whole of that line and why it falls where it does.
   */
  preview?: PermissionPreview;
  /**
   * Install only: the shipped-content hash of the package the preview staged
   * (`marketplace/lib/content-hash.ts`). Bound, so an approval covers these
   * bytes and no others (DOR-2306).
   */
  contentHash?: string;
  /**
   * Install only: the bound version and the displayed source where the
   * package comes from, so a person can tell what they are approving (the
   * binding above already pins the bytes).
   */
  origin?: { version?: string; source?: string };
  /**
   * Create-agent-from-template only (DOR-2325): what the template brings into
   * the new agent's folder. `disclosed` (what its skills run and may do
   * without asking) is bound like an install's; `findings` (harness
   * configuration files it carries) is shown in full, and bound through
   * {@link contentHash}, since they are files among the bytes it pins;
   * `settings` is each of those files written out, so a person reads what the
   * new agent's sessions will load rather than only its name.
   * `projectPath` carries the folder the agent lands in, and is bound.
   */
  templateDisclosure?: {
    disclosed: DisclosedEffects;
    findings: readonly string[];
    settings?: readonly TemplateSettingsFileShown[];
  };
  /**
   * Create-workspace only (DOR-2335): what a new workspace brings. `source`,
   * `provider`, `links` and `hooks` (the `workspace.json` commands that run
   * from DorkOS itself) are bound; `disclosed` is bound like an install's; a
   * clone's `findings` and `settings` are shown in full and bound through
   * {@link contentHash}. `projectPath` carries the folder it lands in.
   */
  workspaceDisclosure?: {
    source: string;
    provider: string;
    disclosed: DisclosedEffects | null;
    findings: readonly string[];
    settings: readonly TemplateSettingsFileShown[];
    links: readonly { path: string; target: string }[];
    hooks: { after_create: readonly string[]; before_remove: readonly string[] };
  };
  /**
   * Opaque label for the agent that asked, shown on the approval card so an
   * operator can see WHO wants this. Not part of the effect, so deliberately not
   * bound into the approval hash — a different agent asking for the same install
   * is the same install.
   */
  requestedBy?: string;
  /**
   * The asking agent's verified home, from its identity and never from tool
   * arguments. Recorded on the card so that agent, and only it, can withdraw
   * the card it raised (DOR-4965). Like {@link requestedBy}, not bound.
   */
  requestedByPath?: string;
  /** Server-owned outside-words context, captured when this request is raised. */
  outsideWords?: boolean;
  /** The resolved manifest's name, distinct from an install lookup alias. */
  resolvedPackageName?: string;
}

/**
 * What a marketplace tool learns about the caller behind one invocation.
 *
 * Threaded from the capability invocation context (spec `agent-trust` §3.2), so
 * the tools that already had a trust boundary of their own can cooperate with the
 * tier gate in front of them instead of duplicating it.
 */
export interface MarketplaceConfirmationContext {
  /** Label for the agent that asked, for the approval card. */
  requestedBy?: string;
  /** The asking agent's verified home, so it can withdraw its own card. */
  requestedByPath?: string;
  /** Read from the verified turn, never from tool arguments. */
  outsideWords?: boolean;
  /**
   * The verified person is calling directly, or (for operations without a
   * package-content card) the capability gate already approved the action.
   * Install and update never set this for a generic upstream approval: it
   * carries no staged digest. Their content-bound confirmation still runs.
   */
  preApproved?: boolean;
}

/**
 * Generic confirmation provider that gates marketplace mutation tools. Each
 * concrete implementation chooses how the user actually consents — a
 * synchronous UI prompt, or an out-of-band token. Every one of them asks
 * someone; none of them is a way to not ask.
 */
export interface ConfirmationProvider {
  /**
   * Request user confirmation for an install/uninstall/create-package
   * operation. Implementations may surface a prompt synchronously (in-app UI)
   * or return a token for out-of-band approval (external MCP clients).
   *
   * @param req - The confirmation request payload.
   */
  requestInstallConfirmation(req: ConfirmationRequest): Promise<ConfirmationResult>;

  /**
   * Look up a previously issued confirmation token. Used when an external MCP
   * client re-calls `marketplace_install` after the user approved out-of-band.
   *
   * The caller must restate what it is about to do: an approval is bound to one
   * exact action, so a token granted for installing A does not license installing
   * B — nor the same package with a different marketplace, project, or purge
   * flag, nor a package that now declares different shell commands or scheduled
   * jobs than the preview the person read (DOR-647).
   *
   * @param token - The token previously returned via `pending`.
   * @param req - The operation the caller is about to run. Must describe the same
   *   action the token was issued for, field for field, INCLUDING a freshly built
   *   preview — the whole point is that a stale one cannot pass unnoticed.
   */
  resolveToken(token: string, req: ConfirmationRequest): Promise<ConfirmationResult>;

  /**
   * A fresh token for the open card of exactly this request, when one is open
   * (DOR-2335): for a requester that lost its token (a server restart) and
   * would otherwise raise a second card for the same action. Optional: a
   * provider without it always raises a new card.
   *
   * @param req - The request the card was raised for, field for field.
   * @returns A token to resolve, or `undefined` when no card is open.
   */
  reopen?(req: ConfirmationRequest): Promise<string | undefined>;
}

/** The id a template-creation card is raised under (DOR-2325). */
export const TEMPLATE_CREATION_CAPABILITY_ID = 'agents.create_from_template';

/**
 * Describe {@link TEMPLATE_CREATION_CAPABILITY_ID} for an approval card.
 * `destructive`, because the new agent's sessions run what the template brings.
 *
 * @param capabilityId - The id `ApprovalService` is resolving.
 * @returns The descriptor, or `undefined` for any other id.
 */
export function describeTemplateCreationCapability(
  capabilityId: string
): { title: string; tier: 'destructive' } | undefined {
  if (capabilityId !== TEMPLATE_CREATION_CAPABILITY_ID) return undefined;
  return { title: 'Create an agent from a template', tier: 'destructive' };
}

/**
 * The id a workspace card is raised under when the workspace brings nothing
 * that runs on its own (DOR-2335): a plain clone, whose card says it changes
 * things rather than that it cannot be undone.
 */
export const WORKSPACE_CREATION_CAPABILITY_ID = 'workspaces.create';

/**
 * The id a workspace card is raised under when the workspace brings settings,
 * links, skill effects or hooks (DOR-2335): what runs there, and a hook's
 * shell, cannot be taken back.
 */
export const WORKSPACE_CREATION_RUNS_CAPABILITY_ID = 'workspaces.create_with_effects';

/**
 * Describe the two workspace card ids for an approval card: `act` for a
 * workspace that brings nothing, `destructive` for one that does.
 *
 * @param capabilityId - The id `ApprovalService` is resolving.
 * @returns The descriptor, or `undefined` for any other id.
 */
export function describeWorkspaceCreationCapability(
  capabilityId: string
): { title: string; tier: 'act' | 'destructive' } | undefined {
  if (capabilityId === WORKSPACE_CREATION_CAPABILITY_ID) {
    return { title: 'Make a workspace', tier: 'act' };
  }
  if (capabilityId === WORKSPACE_CREATION_RUNS_CAPABILITY_ID) {
    return { title: 'Make a workspace', tier: 'destructive' };
  }
  return undefined;
}

/**
 * Whether a workspace card is about anything that runs on its own: settings
 * files, links, skill effects, or hooks.
 */
function workspaceRunsAnything(
  ws: NonNullable<ConfirmationRequest['workspaceDisclosure']>
): boolean {
  return (
    ws.hooks.after_create.length > 0 ||
    ws.hooks.before_remove.length > 0 ||
    ws.findings.length > 0 ||
    ws.links.length > 0 ||
    disclosesAnything(ws.disclosed)
  );
}

/** The capability id a request's card is raised and bound under. */
function capabilityIdOf(req: ConfirmationRequest): string {
  if (req.operation === 'create-workspace' && req.workspaceDisclosure) {
    return workspaceRunsAnything(req.workspaceDisclosure)
      ? WORKSPACE_CREATION_RUNS_CAPABILITY_ID
      : WORKSPACE_CREATION_CAPABILITY_ID;
  }
  return CAPABILITY_IDS[req.operation];
}

/** Capability id each marketplace operation is gated as. */
const CAPABILITY_IDS: Record<ConfirmationOperation, string> = {
  install: 'marketplace.install',
  uninstall: 'marketplace.uninstall',
  update: 'marketplace.update',
  'create-package': 'marketplace.create_package',
  // Not a capability anyone invokes: it names the card (DOR-2325), and
  // `describeTemplateCreationCapability` gives it a title and tier.
  'create-agent-from-template': TEMPLATE_CREATION_CAPABILITY_ID,
  // Likewise a card's name (DOR-2335): `describeWorkspaceCreationCapability`.
  'create-workspace': WORKSPACE_CREATION_CAPABILITY_ID,
};

/**
 * What one confirmation request binds to: the approval-service binding, plus the
 * executable content that went into it, kept alongside so a caller can say what a
 * package declares now without recomputing it.
 */
interface MarketplaceBinding {
  /** Capability the approval is scoped to. */
  capabilityId: string;
  /** Canonical hash of the action AND its disclosed executable content. */
  inputHash: string;
  /** What the preview disclosed, or `null` when the operation previews nothing. */
  disclosed: DisclosedEffects | null;
}

/**
 * The action a marketplace confirmation is bound to.
 *
 * Every value that reaches the mutation after the gate is hashed here, because
 * the binding is the whole guarantee: the user consented to one specific effect,
 * and a retry that changes any of these is a different effect. `purge` is the
 * sharpest case — approving a reversible uninstall must never license one that
 * deletes the files the person and their agents added or changed.
 *
 * It also binds the EXECUTABLE part of the permission preview — the hook command
 * strings and the scheduled jobs, via {@link disclosedEffectsOf} — because an
 * approval that attests to something the person never saw is a defect in the
 * approval's own contract (DOR-647). The rest of the preview stays out, and the
 * original reasoning survives intact for the part it was actually about: a fresh
 * resolve can legitimately produce different file lists, and re-asking over one
 * would teach a person to click past the card that matters.
 *
 * @param req - The confirmation request.
 * @returns The canonical subset an approval binds to, and what the preview
 *   disclosed, so a caller can name what a stale approval no longer covers.
 */
function bindingOf(req: ConfirmationRequest): MarketplaceBinding {
  const disclosed =
    req.templateDisclosure?.disclosed ??
    (req.workspaceDisclosure ? req.workspaceDisclosure.disclosed : disclosedEffectsOf(req.preview));
  return {
    capabilityId: capabilityIdOf(req),
    inputHash: hashApprovalInput({
      // An update's name is only a label over `updates`, which is bound below as
      // a set; binding the label too would re-ask whenever a scan listed the same
      // packages in another order.
      packageName: req.updates ? null : req.packageName,
      ...(req.resolvedPackageName !== undefined && {
        resolvedPackageName: req.resolvedPackageName,
      }),
      ...(req.origin?.version !== undefined && { version: req.origin.version }),
      // Absence is bound as absence: an unnamed marketplace searches every
      // enabled source, which is not the same effect as a pinned one.
      marketplace: req.marketplace ?? null,
      operation: req.operation,
      purge: req.purge ?? false,
      projectPath: req.projectPath ?? null,
      packageType: req.packageType ?? null,
      updates: req.updates ? canonicalUpdates(req.updates) : null,
      // Absence is bound as absence here too: an operation that previews nothing
      // must not hash the same as one whose package declares nothing.
      disclosed,
      // The staged files the card describes (DOR-2306): a source that moves
      // after the card is a different install.
      contentHash: req.contentHash ?? null,
      // Only when there is one, so every other operation hashes as before: a
      // workspace's source, how it is made, its links and the commands its
      // hooks run (DOR-2335).
      ...(req.workspaceDisclosure && {
        workspace: {
          source: req.workspaceDisclosure.source,
          provider: req.workspaceDisclosure.provider,
          links: req.workspaceDisclosure.links,
          hooks: req.workspaceDisclosure.hooks,
        },
      }),
    }),
    disclosed,
  };
}

/**
 * What an update approval binds: each installation, the version it would move
 * to, and what that version would run, in one canonical order (by install path), so the binding is the
 * set and not the order a scan listed it in.
 *
 * @param updates - The reinstalls, in whatever order the scan listed them.
 * @returns The bound pairs, sorted by install path.
 */
function canonicalUpdates(
  updates: readonly ApprovableUpdate[]
): Pick<
  ApprovableUpdate,
  'packageName' | 'installPath' | 'latestVersion' | 'disclosed' | 'contentHash'
>[] {
  return updates
    .map((u) => ({
      packageName: u.packageName,
      installPath: u.installPath,
      latestVersion: u.latestVersion,
      disclosed: u.disclosed,
      contentHash: u.contentHash,
    }))
    .sort((a, b) => a.installPath.localeCompare(b.installPath));
}

/**
 * What a card shows, or the refusal raised in its place.
 *
 * Mini apps and schedules use structured rows, even on short cards. A
 * list too long for `detail` also gets those rows (DOR-3070): every item that gives it
 * more power, with the full list one link away. A template or a workspace too
 * long to show is still refused; nothing is ever cut.
 */
type CardContent =
  { refused: ConfirmationResult } | { detail?: string; marketplace?: MarketplaceCardInput };

/** Everything a request's card is about, written out whole, or nothing for a plain one. */
function fullDetailOf(req: ConfirmationRequest): string | undefined {
  if (req.updates) return describeUpdatesInFull(req.updates);
  if (req.operation === 'create-agent-from-template') return describeTemplateInFull(req);
  if (req.operation === 'create-workspace') return describeWorkspaceInFull(req);
  if (req.operation === 'install' && req.preview) return describeInstallInFull(req);
  return undefined;
}

/** Decide what a request's card shows (see {@link CardContent}). */
function cardFor(req: ConfirmationRequest): CardContent {
  const full = fullDetailOf(req);
  if (full === undefined) return {};
  if (req.operation === 'create-agent-from-template' || req.operation === 'create-workspace') {
    return full.length > UPDATE_DETAIL_MAX_LENGTH
      ? { refused: tooMuchToShowRefusal(req) }
      : { detail: full };
  }
  const plan = planMarketplaceCard(req, full);
  if (plan.kind === 'refuse') return { refused: { status: 'declined', reason: plan.reason } };
  if (plan.kind === 'summary') return { detail: plan.detail, marketplace: plan.marketplace };
  return { detail: full };
}

/** Refuse a template or workspace whose full list will not fit on one card; nothing runs. */
function tooMuchToShowRefusal(req: ConfirmationRequest): ConfirmationResult {
  if (req.operation === 'create-agent-from-template') {
    return {
      status: 'declined',
      reason:
        'This template brings too much to show in full on one approval card, so DorkOS did ' +
        'not ask. Nothing was created. A person can review it and create the agent themselves ' +
        'with `dorkos agent create --template`.',
    };
  }
  return {
    status: 'declined',
    reason:
      'This workspace brings too much to show in full on one approval card, so DorkOS did ' +
      'not ask. Nothing was made. A person can review it and make the workspace themselves.',
  };
}

/**
 * Refuse a request whose values cannot be bound to an approval.
 *
 * `hashApprovalInput` rejects anything canonicalization would flatten (a `Date`, a
 * `Set`, a class instance), because an approval bound to a hash that ignores part
 * of the action is worse than no approval. The tier gate turns that into a
 * structured `denied`; this path has to do the same rather than let the error out
 * as an opaque 500 — a person looking at a failed install has no way to guess that
 * a schema field is unbindable.
 *
 * Fails CLOSED: `declined` means the mutation does not run.
 *
 * @param req - The confirmation request that could not be bound.
 * @param err - Why it could not be, carrying the offending field path.
 * @returns A declined result carrying a reason the caller can act on.
 */
function unbindableRefusal(
  req: ConfirmationRequest,
  err: ApprovalInputNotBindableError
): ConfirmationResult {
  logger.error('[marketplace] confirmation request could not be bound to an approval', {
    operation: req.operation,
    path: err.path,
    err: err.message,
  });
  return {
    status: 'declined',
    reason:
      `DorkOS cannot pin down exactly what this ${req.operation} would do (${err.path} is not a ` +
      `value it can compare on a retry), so it refused instead of asking for an approval it could ` +
      `not enforce. Nothing was changed. This is a bug in the tool that asked, not something to ` +
      `approve around.`,
  };
}

/**
 * The full text of an install card: who asked, the version and where it comes
 * from, and everything the package runs on its own, written out whole.
 */
function describeInstallInFull(req: ConfirmationRequest): string {
  // An agent package lands in its own folder, and that folder is where the new
  // agent's sessions run (DOR-2325).
  const agent = req.packageType === 'agent';
  const where = agent
    ? 'in the new agent’s chats'
    : req.projectPath
      ? 'declared, but not started for a project install'
      : 'in every chat';
  const lines = [
    `Asked by ${req.requestedBy ? JSON.stringify(req.requestedBy) : 'a caller that did not say who it is'}.`,
    `Version ${JSON.stringify(req.origin?.version ?? 'not stated')}, from ${JSON.stringify(req.origin?.source ?? req.marketplace ?? 'any enabled marketplace')}.`,
    ...(agent && req.projectPath ? [`A new agent, in ${JSON.stringify(req.projectPath)}.`] : []),
    '',
    ...describePackageInFull(disclosedEffectsOf(req.preview), req.preview?.extensions, where),
    // The libraries it downloads: shown, bound by the content hash (DOR-2393).
    ...describeInstallLibraries(req.preview?.npmDependencies ?? []),
  ];
  return lines.join('\n');
}

/**
 * Every line of a template card's detail (DOR-2325): who asked, where it comes
 * from and lands, the harness configuration it carries, and what its skills
 * run, each written out whole.
 */
function describeTemplateInFull(req: ConfirmationRequest): string {
  const findings = req.templateDisclosure?.findings ?? [];
  const disclosed = req.templateDisclosure?.disclosed ?? null;
  return [
    `Asked by ${req.requestedBy ? JSON.stringify(req.requestedBy) : 'a caller that did not say who it is'}.`,
    `From ${JSON.stringify(req.origin?.source ?? 'a template that was not named')}, into ${JSON.stringify(req.projectPath ?? 'the default agents folder')}.`,
    '',
    ...(findings.length > 0
      ? [
          'Settings it carries, which the new agent’s chats load (hooks, permission rules, servers):',
          ...findings.map((f) => `- ${JSON.stringify(f)}`),
          '',
          ...(req.templateDisclosure?.settings ?? []).flatMap(describeSettingsFile),
        ]
      : ['It carries no settings files for the new agent’s chats.', '']),
    ...describeEffectsInFull(disclosed, 'in the new agent’s chats'),
  ].join('\n');
}

/**
 * Every line of a workspace card's detail (DOR-2335): who asked, what it is
 * made from and where it lands, the commands its hooks run from DorkOS itself,
 * and for a clone its settings files, links and what its skills run, each
 * written out whole.
 */
function describeWorkspaceInFull(req: ConfirmationRequest): string {
  const ws = req.workspaceDisclosure;
  const clone = ws?.provider === 'clone';
  const hookLines = (label: string, commands: readonly string[]) =>
    commands.length > 0
      ? [label, ...commands.flatMap((c) => c.split('\n').map((line) => `│ ${line}`)), '']
      : [];
  return [
    `Asked by ${req.requestedBy ? JSON.stringify(req.requestedBy) : 'a caller that did not say who it is'}.`,
    `${clone ? 'A clone of' : 'A worktree of'} ${JSON.stringify(ws?.source ?? 'an unnamed source')}, in ${JSON.stringify(req.projectPath ?? 'the workspace folder')}.`,
    '',
    ...hookLines(
      'Commands DorkOS runs as soon as it is made (after_create), without a chat:',
      ws?.hooks.after_create ?? []
    ),
    ...hookLines(
      'Commands DorkOS runs when it is removed (before_remove):',
      ws?.hooks.before_remove ?? []
    ),
    ...(clone
      ? [
          ...((ws?.findings.length ?? 0) > 0
            ? [
                'Settings it carries, which every chat there loads (hooks, permission rules, servers):',
                ...(ws?.findings ?? []).map((f) => `- ${JSON.stringify(f)}`),
                '',
                ...(ws?.settings ?? []).flatMap(describeSettingsFile),
              ]
            : ['It carries no settings files for its chats.', '']),
          ...((ws?.links.length ?? 0) > 0
            ? [
                'Links, which chats there follow:',
                ...(ws?.links ?? []).map(
                  (l) => `- ${JSON.stringify(l.path)} → ${JSON.stringify(l.target)}`
                ),
                '',
              ]
            : []),
          ...describeEffectsInFull(ws?.disclosed ?? null, 'in its chats'),
        ]
      : []),
  ].join('\n');
}

/**
 * One settings file, written out whole under its name. Every line carries a
 * `│ ` gutter, so nothing in the file can pass itself off as the card's own
 * text; hidden and control characters were already made visible.
 */
function describeSettingsFile(file: TemplateSettingsFileShown): string[] {
  const name = JSON.stringify(file.path);
  if (file.content === undefined) {
    const why =
      file.omitted === 'link'
        ? 'is a link, which is never copied into the new agent'
        : file.omitted === 'not-text'
          ? `is not text (${file.bytes} bytes)`
          : `is too long to show (${file.bytes} bytes)`;
    return [`${name} ${why}.`, ''];
  }
  return [
    `${name} (${file.bytes} bytes):`,
    ...file.content.split('\n').map((line) => `│ ${line}`),
    '',
  ];
}

/** Where an operation lands, for the card: a named project or the global scope. */
function scopeOf(req: ConfirmationRequest): string {
  return req.projectPath ? ` in ${quoteSummaryValue(req.projectPath)}` : '';
}

/**
 * Plain-language summary of a pending marketplace operation, for the card.
 *
 * Says only what the request actually pins. An install with no marketplace named
 * really does search every enabled source, so the card says that rather than
 * naming a default the code does not apply.
 *
 * Every caller-supplied value goes through {@link quoteSummaryValue}, which adds
 * the quotes, escapes the contents, and caps the length. Interpolating them raw
 * let a package name carrying its own quotes and connectives forge the rest of the
 * sentence — the same defect `describeGatedAttempt` had (`tier-enforcement.ts`).
 */
function summaryOf(req: ConfirmationRequest): string {
  const name = quoteSummaryValue(req.packageName);
  const marketplace = req.marketplace ? quoteSummaryValue(req.marketplace) : undefined;
  switch (req.operation) {
    case 'install':
      return req.packageType === 'agent'
        ? `Add the agent ${name} from ${marketplace ?? 'any enabled marketplace'}${scopeOf(req)}. Its chats will run what the package brings, listed below.`
        : `Install ${name} from ${marketplace ?? 'any enabled marketplace'}${scopeOf(req)}`;
    case 'uninstall': {
      const base = req.purge
        ? `Uninstall ${name}${scopeOf(req)} and delete the files you and your agents added or changed`
        : `Uninstall ${name}${scopeOf(req)}, keeping the files you and your agents added or changed`;
      // Removing an agent package removes the agent from the team, and a
      // reinstall does not bring any of this back (DOR-2245).
      return req.packageType === 'agent'
        ? `${base}. This removes the agent from your team: its rooms, schedules (paused), sign-ins, access tokens, space memberships and connection access go, and reinstalling does not restore them`
        : base;
    }
    case 'update': {
      const count = req.updates?.length ?? 0;
      // An undo (DOR-4852) goes back, never to a newer version.
      if (req.updates?.length === 1 && req.updates[0]!.revert) {
        return `Undo the last update of ${name}: put back the version you approved before it. What that version runs is listed below. This can’t be undone.`;
      }
      return `Update ${count} installed ${count === 1 ? 'package' : 'packages'} to a newer version, each where it is installed. What each new version runs is listed below.`;
    }
    case 'create-package':
      return `Create the ${req.packageType ? quoteSummaryValue(req.packageType) : 'new'} package ${name} in ${marketplace ?? 'your personal marketplace'}`;
    case 'create-agent-from-template':
      return `Create the agent ${name} from the template ${quoteSummaryValue(req.origin?.source ?? 'unnamed')}. Its chats will run what the template brings, listed below.`;
    case 'create-workspace':
      return req.workspaceDisclosure?.provider === 'clone'
        ? `Make the workspace ${name} by cloning ${quoteSummaryValue(req.workspaceDisclosure.source)}. Chats there will run what the repository brings, listed below.`
        : `Make the workspace ${name} from ${quoteSummaryValue(req.workspaceDisclosure?.source ?? 'unnamed')}. DorkOS will run its workspace commands, listed below.`;
  }
}

/** What each operation is called in a sentence a person reads. */
const OPERATION_NOUNS: Record<ConfirmationOperation, string> = {
  install: 'install',
  uninstall: 'uninstall',
  update: 'update',
  'create-package': 'package creation',
  'create-agent-from-template': 'agent creation',
  'create-workspace': 'workspace',
};

/**
 * Say why a token no longer covers what the caller is about to do, and what the
 * fresh card in its place is for.
 *
 * Written for whoever reads it next — the agent that retried, and the person it
 * relays to — so it names the two things that could have moved, states what the
 * package declares NOW, and says out loud that nothing happened. It cannot say
 * which of the two moved: the approval stores only a hash, so the disclosure a
 * person read is not recoverable at retry time, and guessing would be worse than
 * naming both.
 *
 * @param req - The operation the caller is about to run.
 * @param binding - Its binding, carrying what the current preview disclosed.
 * @returns One plain sentence pair explaining the re-ask.
 */
function staleApprovalReason(req: ConfirmationRequest, binding: MarketplaceBinding): string {
  const declares = binding.disclosed
    ? ` This one would install ${describeDisclosedEffects(binding.disclosed)}.`
    : '';
  return (
    `That approval does not cover this ${OPERATION_NOUNS[req.operation]} — either it was granted ` +
    `for a different action, or what the package declares has changed since it was read.` +
    `${declares} DorkOS has asked again; nothing on this machine has changed.`
  );
}

/**
 * Confirmation provider that issues single-use, action-scoped tokens for
 * external MCP clients, backed by {@link ApprovalService}.
 *
 * Flow:
 * 1. The agent calls `marketplace_install`; the provider records an approval and
 *    returns `{ status: 'pending', token, approvalId }`.
 * 2. The approval appears on the operator's approval card, and they decide it by
 *    approval id through `POST /api/approvals/:id/decision`. There is
 *    deliberately no decide-by-token path: the agent holds the token, so one
 *    would let a requester approve its own request.
 * 3. The agent re-calls the tool, which calls {@link resolveToken}; the first
 *    call after a decision spends the token, so a replay reports declined.
 *
 * Tokens that are never resolved expire on the primitive's window
 * (`APPROVAL_TTL_MS`), and expiry is checked when the token is presented — a
 * stale approval can never be honored.
 */
export class TokenConfirmationProvider implements ConfirmationProvider {
  /**
   * Build the provider over the shared approval primitive.
   *
   * @param approvals - The approval service that owns the token lifecycle.
   */
  constructor(private readonly approvals: ApprovalService) {}

  /**
   * Record a pending approval and return the token the agent retries with.
   *
   * The card's title and tier are resolved from the capability registry by
   * `ApprovalService`, not stated here — a requester cannot describe itself.
   *
   * A request DorkOS cannot bind is `declined` rather than thrown (see
   * {@link unbindableRefusal}), so the mutation does not run and the caller learns
   * why.
   *
   * @param req - The confirmation request payload.
   */
  async requestInstallConfirmation(req: ConfirmationRequest): Promise<ConfirmationResult> {
    const card = cardFor(req);
    if ('refused' in card) return card.refused;
    let binding: MarketplaceBinding;
    try {
      binding = bindingOf(req);
    } catch (err) {
      if (err instanceof ApprovalInputNotBindableError) return unbindableRefusal(req, err);
      throw err;
    }
    return { status: 'pending', ...this.ask(req, binding, card) };
  }

  /**
   * Record one pending approval and return the token the agent retries with.
   *
   * Shared by the first ask and the re-ask a stale token triggers, so both put the
   * same card in front of the operator.
   *
   * @param req - The confirmation request being asked about.
   * @param binding - Its already-computed binding.
   * @param card - What the card shows, from {@link cardFor}.
   * @returns The one-time token for the retry, and the id of the card it raised.
   */
  private ask(
    req: ConfirmationRequest,
    binding: MarketplaceBinding,
    card: { detail?: string; marketplace?: MarketplaceCardInput }
  ): { token: string; approvalId: string } {
    const ticket = this.approvals.request({
      capabilityId: binding.capabilityId,
      inputHash: binding.inputHash,
      summary: withOutsideWordsNote(summaryOf(req), req.outsideWords),
      ...(card.detail !== undefined && { detail: card.detail }),
      ...(card.marketplace && { marketplace: card.marketplace }),
      ...(req.requestedBy ? { requestedBy: req.requestedBy } : {}),
      ...(req.requestedByPath ? { requestedByPath: req.requestedByPath } : {}),
    });
    return { token: ticket.token, approvalId: ticket.approvalId };
  }

  /**
   * A fresh token for the open card of exactly this request (DOR-2335).
   *
   * @param req - The request the card was raised for.
   * @returns A token to resolve, or `undefined` when no card is open.
   */
  async reopen(req: ConfirmationRequest): Promise<string | undefined> {
    let binding: MarketplaceBinding;
    try {
      binding = bindingOf(req);
    } catch {
      return undefined;
    }
    return this.approvals.reissue({
      capabilityId: binding.capabilityId,
      inputHash: binding.inputHash,
    })?.token;
  }

  /**
   * Resolve a previously issued token against the operation the caller is about
   * to run. A decided token is spent by this call, so every later attempt reports
   * `Unknown or expired token`.
   *
   * A token that does NOT cover this action — a different package, a different
   * scope, or a package that now declares different commands or scheduled jobs
   * than the preview the person read — is left unspent for what it WAS granted
   * for, and this call asks again for what is in front of it now (DOR-647). That
   * is the same answer the capability tier gate gives a mismatched token
   * (`wrong_action` in `tier-enforcement.ts`), and it is the whole point of
   * binding the disclosure: proceeding would run a command nobody read, and a bare
   * refusal would leave the operator with nothing to decide.
   *
   * @param token - The token previously returned via `pending`.
   * @param req - The operation the caller is about to run.
   */
  async resolveToken(token: string, req: ConfirmationRequest): Promise<ConfirmationResult> {
    const card = cardFor(req);
    if ('refused' in card) return card.refused;
    let binding: MarketplaceBinding;
    try {
      binding = bindingOf(req);
    } catch (err) {
      if (err instanceof ApprovalInputNotBindableError) return unbindableRefusal(req, err);
      throw err;
    }
    const result = this.approvals.consume(token, binding);
    switch (result.outcome) {
      case 'granted':
        return {
          status: 'approved',
          ...(result.decidedByUserId && { decidedByUserId: result.decidedByUserId }),
        };
      case 'pending':
        return { status: 'pending', token, approvalId: result.approvalId };
      case 'incomplete':
      case 'denied':
        return {
          status: 'declined',
          by: 'person',
          ...(result.reason ? { reason: result.reason } : {}),
        };
      case 'expired':
        return { status: 'declined', reason: 'Token expired' };
      case 'mismatched':
        return {
          status: 'pending',
          ...this.ask(req, binding, card),
          reason: staleApprovalReason(req, binding),
        };
      case 'consumed':
      case 'unknown':
        return { status: 'declined', reason: 'Unknown or expired token' };
    }
  }
}

/**
 * Callback signature for {@link InAppConfirmationProvider}. The host wires
 * this to the existing `InstallConfirmationDialog` from spec 03.
 */
export type InAppConfirmationCallback = (
  req: ConfirmationRequest
) => Promise<{ status: 'approved' } | { status: 'declined'; reason?: string }>;

/**
 * Confirmation provider for in-process callers (the DorkOS server-side
 * install path). Delegates to a callback that the host wires to the existing
 * `InstallConfirmationDialog` pattern from spec 03; returns `approved` or
 * `declined` synchronously and issues no tokens.
 */
export class InAppConfirmationProvider implements ConfirmationProvider {
  /**
   * Construct an in-app provider backed by the given callback.
   *
   * @param callback - Host-supplied function that surfaces the confirmation
   *   dialog and resolves with the user's decision.
   */
  constructor(private readonly callback: InAppConfirmationCallback) {}

  /**
   * Delegate to the injected callback. The callback is responsible for
   * surfacing the confirmation UI and resolving with the user's decision.
   *
   * @param req - The confirmation request payload.
   */
  async requestInstallConfirmation(req: ConfirmationRequest): Promise<ConfirmationResult> {
    const result = await this.callback(req);
    return result.status === 'declined' ? { ...result, by: 'person' } : result;
  }

  /**
   * In-app confirmations are synchronous — this provider never issues tokens,
   * so any `resolveToken` call is a programming error and is reported as a
   * declined result.
   */
  async resolveToken(): Promise<ConfirmationResult> {
    return { status: 'declined', reason: 'In-app provider does not issue tokens' };
  }
}
