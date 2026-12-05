/**
 * The shapes the account-link state machine answers with: the live flow
 * (`GET /api/cloud/account-link`) and the settled summary.
 *
 * @module services/core/auth/cloud-link/cloud-link-status
 */
import type { StartLinkResult } from '@dorkos/shared/cloud-schemas';

/** The link-flow state the client UI reads. */
export type CloudLinkState = 'idle' | 'pending' | 'linked' | 'expired' | 'denied' | 'unlinked';

/** How a relink that did not replace the held key ended; the computer stayed linked. */
export type CloudRelinkOutcome = 'denied' | 'expired' | 'failed';

/** The `GET /api/cloud/account-link` shape. */
export interface CloudLinkStatus {
  state: CloudLinkState;
  accountLabel?: string;
  lastHeartbeatAt?: string;
  /** Present while linked after a relink ended without replacing the key. */
  relinkOutcome?: CloudRelinkOutcome;
  /**
   * The codes of the flow waiting for approval, present only while `pending`
   * (and only for the owner — the route strips it for anyone else), so every
   * tab shows the one code rather than starting another.
   */
  pending?: StartLinkResult;
  /**
   * The code whose approval made this link, present only while `linked` by
   * it, so a tab can tell its own code's approval from another tab's.
   */
  approvedCode?: string;
  /**
   * The name a link started now with no name would send, present only while
   * `idle` or `expired` (and only for the owner — the route adds it), so the
   * app's form shows the name the server would use.
   */
  suggestedDeviceName?: string;
}

/** The `GET /api/cloud/status` settled-summary shape. */
export interface CloudLinkSummary {
  linked: boolean;
  accountLabel: string | null;
  lastHeartbeatAt: string | null;
}
