/**
 * Top-level dispatcher for the `dorkos marketplace <subcommand>` namespace:
 * the one home for everything marketplace — packages (`install`, `update`,
 * `uninstall`, `installed`, `outdated`, `link`, `unlink`) and sources (`add`, `remove`, `list`,
 * `refresh`, `validate`).
 *
 * `dorkos install`, `dorkos update` and `dorkos uninstall` are shorthand for the
 * same three package verbs: `cli.ts` hands them straight to this dispatcher, so
 * both spellings run one handler and print one help text. Every other
 * multi-verb domain in this CLI is a noun namespace (`cache`, `agent`,
 * `connections`, …), and a bare `dorkos update` reads as updating DorkOS itself,
 * so the namespaced form is the one the help and docs teach; the shorthand stays
 * because it is published, scripted against, and printed on dorkos.ai.
 *
 * Lives in its own module so `cli.ts` can stay focused on global flag
 * parsing and server bootstrap. The dispatcher owns:
 *
 * - Help text for `marketplace` itself (no/`--help`/`-h` subcommand) and for
 *   each package verb (`<verb> --help`).
 * - Dispatch into the leaf command modules, imported on demand (`outdated`
 *   statically, since its exit codes shape the dispatcher's own error path).
 * - Uniform error rendering for parse and runtime failures.
 *
 * Like every other command handler in this package, the dispatcher
 * returns the intended exit code rather than calling `process.exit`
 * directly — `cli.ts` remains the single source of truth for process
 * termination.
 *
 * @module commands/marketplace-dispatcher
 */
import { links } from '@dorkos/shared/links';
import {
  OUTDATED_EXIT,
  parseMarketplaceOutdatedArgs,
  runMarketplaceOutdated,
} from './marketplace-outdated.js';

/** Help text rendered when the user runs `dorkos marketplace` with no subcommand or `--help`. */
const HELP_TEXT = `
Usage: dorkos marketplace <subcommand> [options]

Install, update and remove marketplace packages on the running DorkOS server,
manage the marketplace sources they come from, and validate a marketplace
before publishing it.

Packages:
  install <name>              Install a package
  update [<name>]             Check for updates; add --apply to install them
  uninstall <name>            Remove an installed package
  installed                   List what is installed, and where
                                (--verify: whether files changed since)
  check-files <name>          Compare a package an older DorkOS installed
                                with the version you installed, so updates
                                keep your edits
  keep-files <name>           Keep the files an update couldn't sort as
                                yours, when there's no earlier version to
                                sort them with
  outdated                    List only the packages that have an update
                                (exits 1 when any do, for scripts)
  held-back                   List global packages held back from chats,
                                and allow or turn one down
  link <path>                 Run a package straight from a folder on this
                                computer, while you work on it
  unlink <name>               Stop running it from the folder

Sources:
  add <url> [--name <name>]   Register a marketplace source
  remove <name>               Remove a registered marketplace source
  list                        List configured marketplace sources
  refresh [<name>]            Re-fetch one or every marketplace.json
  validate <path-or-url>      Validate a marketplace.json (local path
                                or remote HTTPS URL) against the DorkOS
                                schema + strict Claude Code schema;
                                also checks the optional dorkos.json
                                sidecar. No clone; HTTPS fetch only.

\`dorkos install\`, \`dorkos update\` and \`dorkos uninstall\` are shorthand
for the same package commands. Run \`dorkos marketplace <subcommand> --help\`
for a package command's options.

Examples:
  dorkos marketplace install flow
  dorkos marketplace outdated
  dorkos marketplace update --apply
  dorkos marketplace installed --project .
  dorkos marketplace link ~/code/my-plugin
  dorkos marketplace add https://github.com/acme/plugins --name acme
  dorkos marketplace refresh dorkos-community
  dorkos marketplace validate ${links.marketplaceRepo}

Exit codes for \`validate\`:
  0  All checks pass
  1  Fetch/read failed, DorkOS schema failed, sidecar invalid, or reserved name
  2  DorkOS schema passes but strict Claude Code compatibility fails
     (i.e. your marketplace drifted out of the CC superset — move the
     offending fields to the dorkos.json sidecar)
`;

/** Help for each package verb, printed for `<verb> --help` under either spelling. */
const VERB_HELP: Record<string, string> = {
  install: `
Usage: dorkos marketplace install <name> [options]
       dorkos install <name> [options]

Install a marketplace package on the running DorkOS server. It shows what the
package will be allowed to do and asks before installing.

An agent, or a script's API key, may need a person's yes first. The command then
says where to answer and prints the line to run once they have.

Options:
      --marketplace <name>  Marketplace identifier (e.g. dorkos-community)
      --source <url>        Explicit Git URL or marketplace.json URL
      --force               Override warning-level conflicts
  -y, --yes                 Skip the interactive confirmation prompt
      --project <path>      Project path for project-local installs
      --permission <token>  Retry once a person allowed the install in DorkOS
      --approval <token>    Retry once a person approved what the package runs

Examples:
  dorkos marketplace install flow
  dorkos marketplace install flow@dorkos-community
  dorkos marketplace install --yes --force my-package
`,
  update: `
Usage: dorkos marketplace update [<name>] [options]
       dorkos update [<name>] [options]

Check installed marketplace packages for a newer version. On its own it only
checks and changes nothing; add --apply to install the updates it finds. Before
it installs anything it prints everything each new version runs (commands,
servers, programs) and asks. Each package is updated where it is installed,
exactly as printed: if a new version changes what it runs in the meantime,
nothing is updated.

An agent, or a script's API key, may need a person's yes first. The command then
says where to answer and prints the line to run once they have.

Options:
      --apply               Apply the updates (default: advisory only)
  -y, --yes                 Do not ask before applying (it still prints what runs)
      --permission <token>  Retry once a person allowed the update in DorkOS
      --approval <token>    Retry once a person approved what the update runs
      --project <path>      Check what this project sees (global installs plus its own)

Examples:
  dorkos marketplace update                       # check every installed package
  dorkos marketplace update flow                  # check a single package
  dorkos marketplace update --apply               # review and apply every available update
`,
  'held-back': `
Usage: dorkos marketplace held-back [--allow <name> [--yes] | --refuse <name>]

A package you installed for all your projects loads into every chat. If it
runs commands or programs of its own, DorkOS holds it back until you approve the
copy that was installed. Installing or updating it yourself counts as approving it.

On its own this lists what is held back and why. --allow prints everything the
package runs and asks you; --refuse turns it down. Either decision covers this
install: if the package is reinstalled or updated another way, DorkOS asks again.
Only you can decide: an agent is refused, and with sign-in on, decide in the app.

Options:
      --allow <name>    Let this package run in every chat
      --refuse <name>   Keep it held back
  -y, --yes             Do not ask before allowing (it still prints what runs)

Examples:
  dorkos marketplace held-back
  dorkos marketplace held-back --allow code-formatter
`,
  uninstall: `
Usage: dorkos marketplace uninstall <name> [options]
       dorkos uninstall <name> [options]

Remove an installed marketplace package from the running DorkOS server.

Removing a package cannot be undone, so an agent has to get a person's approval
first: the command answers with an approval id and a token, and you run it again
with --approval once the person has said yes in DorkOS.

Options:
      --purge             Remove preserved data and secrets in addition to package files
      --project <path>    Project path for project-local uninstalls
      --approval <token>  Approval token from a previous run that was waiting on a person

Examples:
  dorkos marketplace uninstall flow
  dorkos marketplace uninstall --purge flow
  dorkos marketplace uninstall flow --approval appr_tok_...
`,
  link: `
Usage: dorkos marketplace link <path> [options]

Run a marketplace package straight from a folder on this computer, so you can
work on it without reinstalling. It shows the package, the folder, everything
it runs and what it replaces, then asks before linking. If the folder changes
while it asks, nothing is linked.

An agent has to get a person's approval first: the command answers with an
approval id and a token, and you run it again with --approval once the person
has said yes in DorkOS. An agent is never asked here; the approval is its yes.

Options:
      --project <path>     Link it for this project only (default: every chat)
      --replace-installed  Set the installed copy aside while linked; unlinking
                           brings it back
  -y, --yes                Do not ask first (it still prints what runs)
      --approval <token>   Retry a link a person approved in DorkOS; like --yes,
                           it is not asked again here
      --json               Print the answer as JSON. With no one to ask, a
                           person adds --yes; an agent does not need it

Examples:
  dorkos marketplace link ~/code/my-plugin
  dorkos marketplace link . --project ~/code/web
  dorkos marketplace link ~/code/flow --replace-installed
`,
  unlink: `
Usage: dorkos marketplace unlink <name> [options]

Stop running a package from a folder on this computer. The installed copy set
aside when you linked comes back; with none, the package is removed. Your
folder is never touched. Only you can unlink, not an agent.

Options:
      --project <path>  Unlink it from this project (for a link made with --project)
      --json            Print the answer as JSON

Examples:
  dorkos marketplace unlink my-plugin
  dorkos marketplace unlink my-plugin --project ~/code/web
`,
  installed: `
Usage: dorkos marketplace installed [options]

List every installed marketplace package: its version, its type, and where it
is installed. A package installed globally and for two agents is three rows.
A package running from a folder on this computer is marked "dev link" with
its folder.

Options:
      --project <path>  List what this project sees (global installs plus its own)
      --verify          Also say whether each package's files still match what was
                        installed (a FILES column). Reads every installed file.
      --json            Print { "installed": [...] } instead of a table

Examples:
  dorkos marketplace installed
  dorkos marketplace installed --project .
  dorkos marketplace installed --verify
`,
  'check-files': `
Usage: dorkos marketplace check-files <name> [options]

Compares this package with the version you installed, so updates keep your edits.

A package an older DorkOS installed has no record of which files are its own.
This fetches the exact version you installed and records its files, only when
every installed file still matches that version. Otherwise it changes nothing
and says why.

If an update of such a package couldn't get the version you had, it kept the
files it couldn't tell were yours. This fetches that version and sets aside the
kept files that are exactly what it shipped (renamed to end in .dork-old, so
they no longer run), and keeps the rest as yours.

Options:
      --project <path>  The project the package is installed in
      --json            Print the answer as JSON

Examples:
  dorkos marketplace check-files flow
  dorkos marketplace check-files flow --project .
`,
  'keep-files': `
Usage: dorkos marketplace keep-files <name> [options]

Keeps the files an update couldn't sort as yours.

When an update couldn't tell whether some files were yours or left over from
the version you had, it kept them. Check files sorts them once that version can
be fetched. A package installed from a folder on this computer, or one whose
version no longer exists, never has one, so this makes them yours instead:
updates keep them, and nothing is moved or deleted.

It prints the files first, and marks the ones that still run. For a global
package held back from chats, it also prints everything the package runs,
and your yes approves what it discloses now, like a Review.

Only you can do this, not an agent. With sign-in on, do it in the app instead.

Options:
      --project <path>  The project the package is installed in
  -y, --yes             Do not ask first (it still prints what it keeps)
      --json            Print the answer as JSON

Examples:
  dorkos marketplace keep-files my-local-plugin
`,
  outdated: `
Usage: dorkos marketplace outdated [options]

List the installed marketplace packages that have a newer version, and any that
could not be checked. It changes nothing; run \`dorkos marketplace update --apply\`
to install the updates.

Options:
      --project <path>  Check what this project sees (global installs plus its own)
      --json            Print { "outdated": [...], "unknown": [...], "linked": [...] }
                        instead of lines

Exit codes:
  0  Every installed package is up to date (or nothing is installed)
  1  At least one package has an update
  2  Could not tell: nothing has an update, but a package could not be
     checked, or the check itself failed (for example, DorkOS is not running)

A package linked to a working copy on this computer is never checked. It is
listed under "Linked, not checked" and does not change the exit code.

Examples:
  dorkos marketplace outdated
  dorkos marketplace outdated --project . --json
`,
};

/** Every subcommand, in the order the one-line usage names them. */
const SUBCOMMANDS =
  'install|update|uninstall|installed|outdated|held-back|check-files|keep-files|link|unlink|add|remove|list|refresh|validate';

/**
 * Dispatch a `dorkos marketplace <subcommand>` invocation.
 *
 * @param subcommand - The subcommand name (e.g. `install`, `outdated`, `add`).
 *   Pass `undefined`, `--help`, or `-h` to print help.
 * @param subArgs - The argv slice that follows the subcommand.
 * @returns The intended process exit code: `0` success, `1` error, except
 *   `outdated`, which answers with {@link OUTDATED_EXIT}, and `validate`,
 *   which has its own `2`.
 */
export async function runMarketplaceDispatcher(
  subcommand: string | undefined,
  subArgs: string[]
): Promise<number> {
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h') {
    console.log(HELP_TEXT);
    return 0;
  }

  if (Object.hasOwn(VERB_HELP, subcommand) && subArgs.some((a) => a === '--help' || a === '-h')) {
    console.log(VERB_HELP[subcommand]);
    return 0;
  }

  // `outdated` answers with its exit code, so its own failures must read as
  // "could not tell" (2), never as the generic 1 that means "out of date" there.
  if (subcommand === 'outdated') {
    try {
      return await runMarketplaceOutdated(parseMarketplaceOutdatedArgs(subArgs));
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
      return OUTDATED_EXIT.unknown;
    }
  }

  try {
    if (subcommand === 'install') {
      const { runInstall, parseInstallArgs } = await import('./install.js');
      return await runInstall(parseInstallArgs(subArgs));
    }
    if (subcommand === 'update') {
      const { runUpdate, parseUpdateArgs } = await import('./update.js');
      return await runUpdate(parseUpdateArgs(subArgs));
    }
    if (subcommand === 'uninstall') {
      const { runUninstall, parseUninstallArgs } = await import('./uninstall.js');
      return await runUninstall(parseUninstallArgs(subArgs));
    }
    if (subcommand === 'held-back') {
      const { runMarketplaceHeldBack, parseMarketplaceHeldBackArgs } =
        await import('./marketplace-held-back.js');
      return await runMarketplaceHeldBack(parseMarketplaceHeldBackArgs(subArgs));
    }
    if (subcommand === 'installed') {
      const { runMarketplaceInstalled, parseMarketplaceInstalledArgs } =
        await import('./marketplace-installed.js');
      return await runMarketplaceInstalled(parseMarketplaceInstalledArgs(subArgs));
    }
    if (subcommand === 'check-files') {
      const { runMarketplaceCheckFiles, parseMarketplaceCheckFilesArgs } =
        await import('./marketplace-check-files.js');
      return await runMarketplaceCheckFiles(parseMarketplaceCheckFilesArgs(subArgs));
    }
    if (subcommand === 'keep-files') {
      const { runMarketplaceKeepFiles, parseMarketplaceKeepFilesArgs } =
        await import('./marketplace-keep-files.js');
      return await runMarketplaceKeepFiles(parseMarketplaceKeepFilesArgs(subArgs));
    }
    if (subcommand === 'link') {
      const { runMarketplaceLink, parseMarketplaceLinkArgs } =
        await import('./marketplace-link.js');
      return await runMarketplaceLink(parseMarketplaceLinkArgs(subArgs));
    }
    if (subcommand === 'unlink') {
      const { runMarketplaceUnlink, parseMarketplaceUnlinkArgs } =
        await import('./marketplace-unlink.js');
      return await runMarketplaceUnlink(parseMarketplaceUnlinkArgs(subArgs));
    }
    if (subcommand === 'add') {
      const { runMarketplaceAdd, parseMarketplaceAddArgs } = await import('./marketplace-add.js');
      return await runMarketplaceAdd(parseMarketplaceAddArgs(subArgs));
    }
    if (subcommand === 'remove') {
      const { runMarketplaceRemove, parseMarketplaceRemoveArgs } =
        await import('./marketplace-remove.js');
      return await runMarketplaceRemove(parseMarketplaceRemoveArgs(subArgs));
    }
    if (subcommand === 'list') {
      const { runMarketplaceList, parseMarketplaceListArgs } =
        await import('./marketplace-list.js');
      parseMarketplaceListArgs(subArgs);
      return await runMarketplaceList();
    }
    if (subcommand === 'refresh') {
      const { runMarketplaceRefresh, parseMarketplaceRefreshArgs } =
        await import('./marketplace-refresh.js');
      return await runMarketplaceRefresh(parseMarketplaceRefreshArgs(subArgs));
    }
    if (subcommand === 'validate') {
      const { runMarketplaceValidate, parseMarketplaceValidateArgs } =
        await import('./marketplace-validate.js');
      return await runMarketplaceValidate(parseMarketplaceValidateArgs(subArgs));
    }

    console.error(`Unknown marketplace subcommand: ${subcommand}`);
    console.error(`Usage: dorkos marketplace <${SUBCOMMANDS}> [args]`);
    return 1;
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
