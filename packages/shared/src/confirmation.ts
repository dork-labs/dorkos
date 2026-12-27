/**
 * Asking a person before an effect, as both sides of the computer wall speak it
 * (spec `computer-side-starts-alone`, C23b): the answers, the provider, and the
 * one request the computer raises itself, a new workspace. The space side's
 * marketplace tools raise the rest and implement the provider
 * (`services/marketplace-mcp/confirmation-provider.ts`). Types only: no I/O, no
 * space state.
 *
 * @module shared/confirmation
 */
import type { DisclosedEffects } from './marketplace-schemas.js';
import type { TemplateSettingsFile } from './tree-disclosures.js';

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
 * What a new workspace brings (DOR-2335). `source`, `provider`, `links` and
 * `hooks` (the `workspace.json` commands that run from DorkOS itself) are bound;
 * `disclosed` is bound like an install's; a clone's `findings` and `settings` are
 * shown in full and bound through the request's `contentHash`.
 */
export interface WorkspaceDisclosure {
  source: string;
  provider: string;
  disclosed: DisclosedEffects | null;
  findings: readonly string[];
  settings: readonly TemplateSettingsFile[];
  links: readonly { path: string; target: string }[];
  hooks: { after_create: readonly string[]; before_remove: readonly string[] };
}

/** The one confirmation the computer side raises: making a workspace. */
export interface WorkspaceConfirmationRequest {
  /** The workspace's `projectKey/key`, the card's name for it. */
  packageName: string;
  operation: 'create-workspace';
  /** The folder it lands in. Bound. */
  projectPath: string;
  /** The cloned tree's content hash; absent for a worktree. Bound. */
  contentHash?: string;
  /** What it brings. */
  workspaceDisclosure: WorkspaceDisclosure;
  /** Where it is made from, for the card. */
  origin: { source: string };
  /** Who asked, for the card. Not bound. */
  requestedBy?: string;
}

/**
 * Generic confirmation provider that gates marketplace mutation tools. Each
 * concrete implementation chooses how the user actually consents — a
 * synchronous UI prompt, or an out-of-band token. Every one of them asks
 * someone; none of them is a way to not ask.
 *
 * @typeParam Request - What the caller restates and the approval is bound to.
 */
export interface ConfirmationProvider<Request> {
  /**
   * Request user confirmation for an install/uninstall/create-package
   * operation. Implementations may surface a prompt synchronously (in-app UI)
   * or return a token for out-of-band approval (external MCP clients).
   *
   * @param req - The confirmation request payload.
   */
  requestInstallConfirmation(req: Request): Promise<ConfirmationResult>;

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
  resolveToken(token: string, req: Request): Promise<ConfirmationResult>;

  /**
   * A fresh token for the open card of exactly this request, when one is open
   * (DOR-2335): for a requester that lost its token (a server restart) and
   * would otherwise raise a second card for the same action. Optional: a
   * provider without it always raises a new card.
   *
   * @param req - The request the card was raised for, field for field.
   * @returns A token to resolve, or `undefined` when no card is open.
   */
  reopen?(req: Request): Promise<string | undefined>;
}
