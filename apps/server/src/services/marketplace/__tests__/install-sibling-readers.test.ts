/**
 * Guard: every reader of an install root or a skills root skips the install
 * engine's own siblings through the one shared predicate (DOR-2273).
 *
 * A crash-left backup is a full copy of the previous install, valid manifest
 * and skills included. A reader that lists it shows a second Shape, a second
 * agent claiming the same id, or — in a skills root — a second live schedule.
 * Each reader fixed in DOR-2273 had simply never been told about backups, and
 * DOR-2245 adds more kinds of sibling. So this reads the source: a file that
 * lists a directory AND names one of those roots must call
 * `isInstallSiblingName` or be allow-listed below with the reason it is not
 * reading installs; and nothing may spell a marker of its own, because a
 * private copy silently misses the next kind.
 *
 * The root-naming test is a heuristic on purpose — it errs towards flagging,
 * and a false positive costs one allow-list line with a reason.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..');

/** Source trees whose readers can meet an install root or a skills root. */
const SOURCE_TREES = [
  'apps/server/src',
  ...readdirSync(path.join(REPO_ROOT, 'packages')).map((pkg) => `packages/${pkg}/src`),
];

/**
 * Reads a directory's entries: lists it, or watches it (a watcher's events
 * reach a handler without passing through any scanner).
 */
const LISTS_A_DIRECTORY = /\breaddir(Sync)?\(|\bchokidar\.watch\(|\bfs\.watch\(/;

/** Names an install root or a skills root (a task root is a skills root). */
const NAMES_AN_INSTALL_OR_SKILLS_ROOT =
  /['"](plugins|agents|shapes|skills)['"]|INSTALL_ROOT|installRootsUnder|projectScopeRoot|AGENTS_SKILLS_DIR|GLOBAL_SKILLS_DIR|SkillsRoot\(|\bTaskRoot\b|SKILL_FILENAME/;

/** Central skills readers that name no root themselves but read every skills root. */
const CENTRAL_READERS = ['packages/skills/src/scanner.ts', 'packages/harness/src/scan/scanner.ts'];

/** Files the heuristic flags that do not read installs, and why. */
const NOT_READING_INSTALLS: Record<string, string> = {
  'apps/server/src/services/core/protected-paths/protected-path-check.ts':
    'protection walk: skipping a sibling would leave it unprotected, and a name could hide a file from it',
  // The OpenCode project-plugin guard (DOR-4394, Security's ruling on #3764):
  // it refuses a turn when a project ships plugin code, so it must see every
  // file OpenCode would import. A sibling-named file is still a file OpenCode
  // imports, and skipping it would let a name hide a plugin from the guard.
  'apps/server/src/services/runtimes/opencode/messaging/project-plugin-guard.ts':
    'security guard; must see every file OpenCode would import, so it never skips a name',
  // The withheld add-ons count (DOR-4404) lists a PROJECT's own
  // `.opencode/plugin(s)/` and `.opencode/tool(s)/` folders, never a DorkOS
  // install root, to tell the person how many OpenCode would have loaded. A
  // sibling-named file there is still one OpenCode loads, so skipping it would
  // undercount what DorkOS kept off.
  'apps/server/src/services/runtimes/opencode/messaging/withheld-project-addons.ts':
    "counts a project's own .opencode plugin and tool files, never an install root; skipping a name would undercount",
  // One file, one reader: `dataEntriesAgentsNeverWrite` lists the TOP of the
  // data folder (never an install or skills root) to name a write-deny rule per
  // entry, and names `agents` only to leave agent homes out (DOR-3039, M1).
  'apps/server/src/services/runtimes/claude-code/folder-settings/apply-folder-allows.ts':
    'dataEntriesAgentsNeverWrite lists the data folder top for deny rules, and skips `agents`',
  // `otherAgentHomesSelfGrantRules` lists the data folder's `agents/` only to
  // name a write-deny rule per home while one home's own folder is open
  // (DOR-3483). A backup sibling is denied like any home: skipping it would
  // leave a full copy of an agent's setup writable.
  'apps/server/src/services/runtimes/claude-code/messaging/directory-grants.ts':
    'otherAgentHomesSelfGrantRules lists agents/ to deny writes per home, where skipping a sibling would leave it writable',
  // The folder-settings pin hashes everything in an agent home's own `.claude/`
  // folders, and reads `plugins/` only for the hook scripts a command names.
  // Skipping sibling-named entries there would let an agent hide a hook or a
  // skill from the pin by naming it like a backup (DOR-3068).
  'apps/server/src/services/runtimes/claude-code/folder-settings/folder-config-scripts.ts':
    "fingerprints an agent home's own .claude folders for the pin, where skipping a name would hide it",
  // A cleared spin-off's change detector (fewer asks item 12): it walks the folders a runtime
  // loads on its own, skills included, to see whether anything changed since the launcher read
  // outside words. A sibling-named entry a runtime still loads would be an unchecked place to plant
  // text, so it never skips a name.
  'apps/server/src/services/runtimes/shared/tools/cleared-file-reads.ts':
    'a change detector must see every entry; skipping a sibling name would leave a place to plant text unchecked',
  'apps/server/src/services/marketplace/lib/schedules/validate-package-schedules.ts':
    'reads the contents of the package being installed, not an install root',
  'apps/server/src/services/marketplace/flows/install-skill-pack.ts':
    'reads the contents of the package being installed',
  'apps/server/src/services/marketplace/preview/permission-preview.ts':
    'reads the contents of the package being previewed',
  'apps/server/src/services/marketplace/flows/uninstall/uninstall.ts':
    'reads the staged copy of the package it is removing',
  'packages/marketplace/src/package-validator.ts': 'reads the contents of a package',
  'packages/marketplace/src/command-allow-check.ts':
    "reads a package's own skill and command files for the validator, never an install root",
  'packages/marketplace/src/agent-workspace-config.ts':
    'reads the contents of an agent package being validated, never an install root',
  'apps/server/src/services/rooms/repo/room-worktree-manager.ts':
    'reads a room worktree, and names the skills dir only to recognise projection symlinks',
  'apps/server/src/services/shapes/shape-schedule-service.ts':
    'lists a directory only to ask whether it is empty before removing it',
  'apps/server/src/services/marketplace/lib/saved-copies/saved-copies-consent.ts':
    "lists one installed package's own bin/ folder, never an install or skills root",
  'apps/server/src/services/marketplace/dev-links/dev-link-service.ts':
    "lists the developer's own folder (its .dork/extensions and readability), never an install root",
  'apps/server/src/services/marketplace/dev-links/dev-link-changes.ts':
    "lists the developer's own linked folder to notice edits, never an install or skills root",
  'apps/server/src/services/extensions/agent-skills/running-skills-ledger.ts':
    'lists only its own generated plugin roots under {dorkHome}/cache/extensions/skill-plugins, never an install or skills root',
  'apps/server/src/services/runtimes/claude-code/shell-guard/shell-check.ts':
    'lists a folder a shell command names only to tell whether a secret would land or be read there; it loads nothing from it',
  'apps/server/src/startup/steps/boot-upgrades/agent-id-fold/stores.ts':
    "lists Relay's mailboxes to move an old agent id's mail, never an install or skills root",
  'apps/server/src/services/core/session-relay/agent-sync/agent-sync-server.ts':
    "lists only its own synced copies under {dorkHome}/agent-computer/synced, and names agent-computer/agents only to build an agent's folder path, never an install or skills root",
  'apps/server/src/services/harness/skills-watcher.ts':
    'lists a skills root only to notice change; a sibling appearing triggers a projection, whose scanner skips it',
};

/** Every non-test TypeScript source file under the given trees, repo-relative. */
function sourceFiles(): string[] {
  const files: string[] = [];
  const walk = (rel: string): void => {
    const abs = path.join(REPO_ROOT, rel);
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue;
      const childRel = `${rel}/${name}`;
      if (statSync(path.join(REPO_ROOT, childRel)).isDirectory()) walk(childRel);
      else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
        files.push(childRel);
      }
    }
  };
  for (const tree of SOURCE_TREES) walk(tree);
  return files;
}

describe('install sibling readers', () => {
  const files = sourceFiles();
  const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

  it('finds the source it guards', () => {
    // A path mistake would make every check below vacuous.
    expect(files).toContain('apps/server/src/services/marketplace/installed-scanner.ts');
    expect(files.length).toBeGreaterThan(200);
  });

  it('every reader of an install or skills root skips install siblings', () => {
    const bypassing = files.filter((rel) => {
      if (rel in NOT_READING_INSTALLS) return false;
      const source = read(rel);
      const isReader =
        CENTRAL_READERS.includes(rel) ||
        (LISTS_A_DIRECTORY.test(source) && NAMES_AN_INSTALL_OR_SKILLS_ROOT.test(source));
      return isReader && !source.includes('isInstallSiblingName');
    });
    expect(bypassing).toEqual([]);
  });

  it('keeps no allow-list entry for a file that no longer needs one', () => {
    for (const rel of Object.keys(NOT_READING_INSTALLS)) {
      const source = read(rel);
      expect(
        LISTS_A_DIRECTORY.test(source) && NAMES_AN_INSTALL_OR_SKILLS_ROOT.test(source),
        rel
      ).toBe(true);
    }
  });

  it('spells no marker outside the shared definition', () => {
    // A private copy of a marker misses every kind added after it.
    const privateCopies = files.filter((rel) => {
      if (rel === 'packages/shared/src/marketplace-schemas.ts') return false;
      const source = read(rel);
      return (
        /['"`]\.dorkos-bak-['"`]/.test(source) ||
        /\.includes\(\s*MARKETPLACE_BACKUP_DIR_MARKER/.test(source)
      );
    });
    expect(privateCopies).toEqual([]);
  });
});
