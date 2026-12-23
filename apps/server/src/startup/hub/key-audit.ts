/**
 * The audit rows for this server's own signing keys (Security, on W10): the
 * home signing key made or first loaded, and the page stamp key loaded from an
 * existing file. Each row names the key by its fingerprint, never the key, and
 * only admins read it.
 *
 * The key modules cannot import the audit trail (they sit in other domains),
 * so startup hands each one a listener here, right after the trail is wired
 * and before either key is read.
 *
 * @module startup/hub/key-audit
 */
import { setHubKeyAudit, type HubKeyAuditEvent } from '../../services/core/hub/hub-signing-key.js';
import {
  setPageStampKeyAudit,
  type PageStampKeyAuditEvent,
} from '../../services/extensions/step-up/page-stamp.js';
import { recordAudit } from '../../services/record/audit/audit-trail.js';

/** One row for the home signing key: made here, or read from its file. */
function recordHubKey({ event, fingerprint }: HubKeyAuditEvent): void {
  recordAudit({
    action: event === 'made' ? 'hub.signing_key.made' : 'hub.signing_key.loaded',
    operation: event === 'made' ? 'create' : 'access',
    outcome: 'ok',
    target: { type: 'signing-key', id: fingerprint, name: 'Home signing key' },
    summary:
      event === 'made'
        ? `Made the home signing key ${fingerprint}`
        : `Loaded the home signing key ${fingerprint}`,
    visibility: 'admins',
  });
}

/** One row for the page stamp key read from an existing file. */
function recordPageStampKey({ fingerprint }: PageStampKeyAuditEvent): void {
  recordAudit({
    action: 'step_up.page_stamp_key.loaded',
    operation: 'access',
    outcome: 'ok',
    target: { type: 'signing-key', id: fingerprint, name: 'Page stamp key' },
    summary: `Loaded the page stamp key ${fingerprint}`,
    visibility: 'admins',
  });
}

/** Hand both key modules their audit listener. Called once, right after the audit trail is wired. */
export function wireKeyAudit(): void {
  setHubKeyAudit(recordHubKey);
  setPageStampKeyAudit(recordPageStampKey);
}
