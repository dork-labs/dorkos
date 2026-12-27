/** The layout warning for the Codex home a turn actually uses (DOR-3963). */
import { isWithinDirectory } from '@dorkos/shared/paths';
import { canonicalDirectory } from '../../../../lib/fs/canonical-directory.js';
import { logger } from '../../../../lib/logger.js';

let writeActivity: ((summary: string) => void) | undefined;
const warned = new Set<string>();

/** Give the launch path the current Activity feed. Each boot can report a layout again. */
export function setCodexAccountFolderActivity(next: typeof writeActivity): void {
  writeActivity = next;
  warned.clear();
}

/** Whether the layout warning’s Activity line has a writer. */
export function codexAccountFolderActivityReady(): boolean {
  return writeActivity !== undefined;
}

/** Warn once while a selected home contains a Claude account. Leave launch and policy untouched. */
export function noteCodexAccountLayout(codexHome: string, accounts: readonly string[]): void {
  const home = canonicalDirectory(codexHome);
  const nested = accounts.some((account) => {
    const folder = canonicalDirectory(account);
    return folder !== home && isWithinDirectory(folder, home);
  });
  if (!nested) {
    warned.delete(home);
    return;
  }
  if (warned.has(home)) return;
  warned.add(home);
  const summary = 'Codex may not start. Keep Claude Code account folders outside the Codex home.';
  logger.warn(summary);
  writeActivity?.(summary);
}
