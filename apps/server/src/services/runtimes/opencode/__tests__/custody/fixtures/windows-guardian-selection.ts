import { isAbsolute } from 'node:path';
import { loadWindowsInboxAddon } from '@dorkos/test-utils/run-custody/windows-inbox-artifact';
import { createWindowsCustodyInboxes } from '../windows-inbox.js';

/** Select only the disposable native guardian proof. Do not reuse the observer fixture. */
export function guardianProofSelection(env: NodeJS.ProcessEnv) {
  const directory = env.DORKOS_TEST_WINDOWS_GUARDIAN_PROOF;
  if (directory === undefined) return;
  const manifestSha256 = env.DORKOS_TEST_WINDOWS_PROOF_INBOX_SHA256;
  const guardian = env.DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256;
  if (
    env.DORKOS_TEST_WINDOWS_VITEST_CUSTODY_PROOF !== undefined ||
    !isAbsolute(directory) ||
    !manifestSha256 ||
    !/^[a-f0-9]{64}$/.test(manifestSha256) ||
    !guardian ||
    !/^[a-f0-9]{64}$/.test(guardian)
  )
    throw new Error('Expected separate prepared Windows inbox and guardian selections');
  return {
    guardian,
    async loadInboxes() {
      return createWindowsCustodyInboxes(
        await loadWindowsInboxAddon({ directory, manifestSha256 })
      );
    },
  };
}
