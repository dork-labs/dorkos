/**
 * What a yes to a mini app is bound to: the copy on disk and every power it declares. The
 * approval card's request code and the "Confirm it's you" sheet are both taken over it, so a
 * person can match one to the other, and a copy that changed while the sheet was up is refused.
 *
 * @module services/extensions/step-up/extension-approval-snapshot
 */
import type { ExtensionRecord } from '@dorkos/extension-api';

/** The copy and every declared power covered by a mini app approval. */
function extensionApprovalSnapshot(record: ExtensionRecord | undefined) {
  return record
    ? {
        id: record.id,
        path: record.path,
        manifest: record.manifest,
        digest: record.currentDigest ?? null,
        devLink: record.devLink ?? false,
        sourcePlugin: record.sourcePlugin ?? null,
      }
    : null;
}

/**
 * What allowing one mini app does, as the hold binds it and the card's code shows it.
 *
 * @param record - The extension record now, if it is still installed.
 */
export function extensionApprovalEffect(record: ExtensionRecord | undefined) {
  return { effect: 'extension-approve', snapshot: extensionApprovalSnapshot(record) };
}
