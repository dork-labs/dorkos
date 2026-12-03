/** Complete synthetic homes for native positive controls; never used by production. */
import fs from 'node:fs';
import path from 'node:path';
import type { CodexFilePolicy } from '../../../policy/protected-profile.js';
import { PROTECTED_PATHS } from '../../../../../core/protected-paths/protected-paths.js';

/** The made-up name of the sign-in backup Claude Code writes into each `backups` folder. */
export const FIXTURE_BACKUP_NAME = '.claude.json.backup.1794126006599';

/** What a complete synthetic home leaves out. Every default plants everything. */
export interface CompleteHostOptions {
  /**
   * Opt out of the Claude Code sign-in backups. Only for rows that must start
   * at Full, which Codex 0.163 on Linux refuses while a backup sits in a
   * hidden folder (DOR-3965); the pinned refusal rows cover that case.
   */
  withoutClaudeBackups?: boolean;
}

export function completeHostFixture(
  policy: CodexFilePolicy,
  allBases: string[],
  options: CompleteHostOptions = {}
): Set<string> {
  const protectedFiles = new Set<string>();
  for (const entry of PROTECTED_PATHS) {
    if (/[*?[\]{}]/.test(entry.path)) continue;
    const bases =
      entry.root === 'data'
        ? [policy.roots.data]
        : entry.root === 'home'
          ? [policy.roots.home]
          : entry.root === 'account'
            ? policy.roots.accounts
            : entry.root === 'agent-home'
              ? policy.roots.agentHomes
              : allBases;
    for (const base of bases) {
      const target = path.join(base, entry.path);
      if (entry.kind === 'folder') {
        fs.mkdirSync(target, { recursive: true });
        // Glob rules plant nothing above, so seed the file a real Claude Code
        // home has: a sign-in backup inside a hidden folder (DOR-3949).
        if (path.basename(target) === 'backups' && !options.withoutClaudeBackups) {
          const backup = path.join(target, FIXTURE_BACKUP_NAME);
          if (!fs.existsSync(backup)) fs.writeFileSync(backup, '{}');
          protectedFiles.add(backup);
        }
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // Codex loads project TOML at Full. Keep the fixture valid and inert.
        const contents = path.extname(target) === '.toml' ? '# Fixture settings\n' : '{}';
        if (!fs.existsSync(target)) fs.writeFileSync(target, contents);
        protectedFiles.add(target);
      }
    }
  }
  return protectedFiles;
}
