/**
 * Auto-projection on marketplace plugin install/uninstall (GAP-4).
 *
 * When a marketplace plugin is installed or uninstalled into a project, the
 * Claude SDK plugin cache is refreshed in `index.ts`. This service is the
 * additional, runtime-neutral half: it projects the plugin's portable assets
 * (skills, hooks) to the project's *other* harnesses (Codex, etc.) via the
 * Harness Sync engine, so a single install reaches every agent the project uses.
 *
 * This module is a TRIGGER, not the projection: everything about building a plan
 * and obeying a person's decisions lives in `project-with-consent.ts`, which
 * every other trigger calls too. What is left here is the part that is genuinely
 * about a package having changed:
 *
 * - **Project-scoped only.** A global install (`projectPath` absent) is a
 *   deliberate no-op — cross-agent projection of global installs is deferred
 *   (DOR-143 / DOR-174). The engine's project sync only ever projects a repo's
 *   own `.dork/plugins`, so there is nothing to do without a project root.
 * - **Config-gated.** Honors the `harness.autoSync` flag (default `true`). When
 *   off, the user manages projection manually via `dorkos harness sync`.
 * - **Asks.** A package's hooks are shell commands the harnesses run
 *   unattended, so the seam withholds them until a person allows those exact
 *   commands (DOR-522); this is the trigger that raises the card, records the
 *   answer, and projects again. Everything else about the package — skills,
 *   commands — projects whatever the answer is.
 * - **Best-effort.** Every failure is caught and logged as a warning; this
 *   service never throws into the request path, mirroring the existing
 *   `refreshActivatedPlugins().catch(...)` pattern.
 *
 * Both install and uninstall run the same project + apply: install *adds* the
 * new plugin's projections, uninstall *prunes* the now-orphaned ones via the
 * engine's orphan sweep (`sweepOrphans`, the GAP-8 behavior). The plan is
 * derived from the filesystem after the install/uninstall has already mutated
 * `<projectPath>/.dork/plugins`, so the same code path is correct for both
 * actions.
 *
 * Concurrency: this runs fire-and-forget from the install route, so two
 * project-scoped installs into the SAME repo can start in the same tick. Each
 * PASS runs inside its own `withProjectLock` turn (DOR-1854), so no two writes
 * into one repo overlap and no reader sees a tree half-written. The wait for a
 * person's answer about a package's hooks runs BETWEEN the turns, never inside
 * one (DOR-3436): a card can sit unanswered for the whole approval window, and
 * while it held the lock, Sync now and every other projection into that repo
 * queued behind it for hours. A projection that lands in the gap is harmless,
 * because the second pass re-reads the packages and the decisions from disk and
 * projects the whole repo again. `POST /api/harness/syncs` has always split its
 * turns the same way. Different repos never wait on each other.
 *
 * That lock is IN-PROCESS. A `dorkos harness sync --fix` in a terminal, or a
 * second DorkOS on the same repo, is not serialized with this one; what protects
 * them is that every generated file is written atomically and the engine's bytes
 * are deterministic, so no reader sees a half-written file and the end state is
 * the sequential one. `project-with-consent.ts` states all of that, and the one
 * residual it does not cover.
 *
 * @module services/harness/auto-project
 */
import {
  agentsMdExists,
  dorkosHarnessScaffoldNotice,
  scaffoldManifest as defaultScaffoldManifest,
  HARNESS_MANIFEST_PATH,
} from '@dorkos/harness';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { configManager } from '../core/config-manager.js';
import { dorkosHarness } from './dorkos-harness.js';
import { logger } from '../../lib/logger.js';
import {
  askAboutWithheldHooks,
  raisePassiveHookRows,
  resumePassiveHookRows,
} from './ask-withheld-hooks.js';
import type { ComputerAsks } from '@dorkos/shared/computer-asks';
import { storedPresetIsFull } from './hook-consent.js';
import { provenDorkosInstallsIfFull } from './dorkos-installed.js';
import {
  projectWithConsent as defaultProjectWithConsent,
  withProjectLock,
  type ProjectWithConsentResult,
  type WithheldHooks,
} from './project-with-consent.js';

/** The install action that triggered auto-projection. */
export type PluginChangeAction = 'install' | 'uninstall';

/** Context describing the plugin change that may trigger auto-projection. */
export interface PluginChangeContext {
  /**
   * The project root the plugin was installed into. Absent for a global
   * install, which is a deliberate no-op (see module docs).
   */
  projectPath?: string;
  /** The marketplace package name that changed. */
  packageName: string;
  /** Whether the change was an install or an uninstall. */
  action: PluginChangeAction;
}

/** Options for {@link runAutoProjection}. */
export interface RunAutoProjectionOptions {
  /** Resolved DorkOS data directory (see `.claude/rules/dork-home.md`). */
  dorkHome: string;
  /**
   * The asks port, used to ask before a package's hooks are installed (spec
   * `computer-side-starts-alone` §5.7).
   *
   * Optional because a boot without it must still project skills and commands —
   * but its absence FAILS CLOSED: with nobody to ask, hooks a person has not
   * already allowed simply do not project.
   */
  asks?: ComputerAsks;
}

/**
 * Seam for the calls this trigger makes, injectable so route/service tests can
 * exercise the trigger logic without touching the real filesystem or git.
 *
 * It is deliberately two entries: the consent-carrying projection, which every
 * trigger shares, and the manifest scaffold, which only this one does.
 *
 * @internal Exported for testing only.
 */
export const _internal = {
  scaffoldManifest: defaultScaffoldManifest,
  projectWithConsent: defaultProjectWithConsent,
};

/**
 * Project once and log what landed, including what a person still has to be
 * asked about.
 *
 * Runs once for a package with no hooks to ask about, and a second time after a
 * person allows some — the engine's apply is idempotent and write-if-absent, so
 * the second pass adds the newly allowed hooks and rewrites everything else to
 * the same bytes. Both passes re-read the packages from disk, which is what makes
 * the second one install what the card actually showed.
 *
 * @param ctx - The plugin change that triggered this (for the log lines).
 * @param dorkHome - Resolved DorkOS data directory.
 * @returns Everything the seam reported, for the caller's ask/record loop.
 */
async function projectAndLog(
  ctx: PluginChangeContext & { projectPath: string },
  dorkHome: string
): Promise<ProjectWithConsentResult> {
  const { projectPath, packageName, action } = ctx;
  // On Full, only packages DorkOS installed run without a person (DOR-3422).
  // Proven fresh on every pass: the second one can come hours after the first.
  const dorkosInstalled = await provenDorkosInstallsIfFull(
    projectPath,
    dorkHome,
    storedPresetIsFull()
  );
  // `sweepOrphans` prunes projections for plugins no longer in the plan — the
  // uninstall path. Install adds; uninstall prunes. Why it is safe beside the
  // consent filter is stated in `project-with-consent.ts`.
  const ours = dorkosHarness();
  const result = _internal.projectWithConsent(projectPath, {
    dorkHome,
    sweepOrphans: true,
    ...(ours === undefined ? {} : { dorkosHarness: ours }),
    ...(dorkosInstalled === undefined ? {} : { dorkosInstalled }),
  });
  const { plan, applied, conflicts, swept, removals, leftAlone, withheld } = result;

  // An install whose package contributes NOTHING to the plan means the
  // plugin's files never reach any harness — the exact silent failure of
  // DOR-264. Surface it loudly instead of burying an `applied: 0` in the
  // info summary. (Legitimate for asset-free packages, hence warn not error.)
  const pluginPrefix = `.dork/plugins/${packageName}/`;
  const touchesPackage = (entry: { source?: string }): boolean =>
    entry.source?.startsWith(pluginPrefix) ?? false;
  if (
    action === 'install' &&
    !plan.actions.some(touchesPackage) &&
    !plan.drops.some(touchesPackage) &&
    !withheld.some(({ request }) => request.packageName === packageName)
  ) {
    logger.warn('[HarnessSync] Install projected no files for package', {
      packageName,
      projectPath,
      hint: `Nothing under ${pluginPrefix} contributed skills, commands, or hooks to any harness. The package may have no portable assets, or its install directory was not recognized.`,
    });
  }

  // A conflict means a real file is blocking a managed projection target;
  // surface it at warn rather than burying it in the info-level summary.
  if (conflicts.length > 0) {
    logger.warn('[HarnessSync] Auto-projection blocked by conflicts', {
      packageName,
      action,
      projectPath,
      conflicts: conflicts.length,
    });
  }

  // A sweep is the one thing an unattended projection does that a person cannot
  // undo, so this pass says which files went and WHY each one went (DOR-1906) —
  // the same sentences the terminal prints and the app shows. A count in the
  // summary line below is a number nobody can act on afterwards.
  if (removals.length > 0) {
    logger.info('[HarnessSync] Removed projections whose source is gone', {
      packageName,
      projectPath,
      removed: removals.map(({ path, reason }) => `${path} — ${reason}`),
    });
  }

  // Not a warning: nothing was blocked. But it is the only place the app path
  // says out loud that somebody's own hooks file is why DorkOS is projecting no
  // hooks there, so it names the paths rather than counting them.
  if (leftAlone.length > 0) {
    logger.info('[HarnessSync] Left a hooks file DorkOS did not write alone', {
      packageName,
      projectPath,
      paths: leftAlone,
    });
  }

  logger.info('[HarnessSync] Auto-projection complete', {
    packageName,
    action,
    projectPath,
    applied: applied.length,
    conflicts: conflicts.length,
    swept: swept.length,
    leftAlone: leftAlone.length,
    awaitingApproval: withheld.length,
  });

  return result;
}

/**
 * Scaffold if needed and project once: the first pass, which the caller runs
 * inside one `withProjectLock` turn.
 *
 * It asks nobody. What it withheld goes back to the caller, which asks about it
 * once the lock is released (DOR-3436). Its failures are the caller's to catch
 * and log; it decides nothing about install scope or the `harness.autoSync`
 * flag, which are settled before the lock is taken so a no-op never queues
 * behind somebody else's projection.
 *
 * @param ctx - the plugin change that occurred, with a project root.
 * @param opts - resolved dork home and the approval service.
 * @returns What the first pass withheld, for the cards and passive rows the
 *   caller raises once the lock is released.
 */
async function scaffoldAndProject(
  ctx: PluginChangeContext & { projectPath: string },
  opts: RunAutoProjectionOptions
): Promise<readonly WithheldHooks[]> {
  const { projectPath, packageName, action } = ctx;
  // GAP-5: a project with no harness manifest gets a scaffolded default so the
  // engine has something to project instead of no-opping. Write-if-absent, so
  // a hand-authored manifest is left untouched.
  if (!existsSync(join(projectPath, HARNESS_MANIFEST_PATH))) {
    const ours = dorkosHarness();
    const scaffold = _internal.scaffoldManifest(projectPath, {
      ...(ours === undefined ? {} : { dorkosHarness: ours }),
    });
    if (scaffold.created) {
      logger.info('[HarnessSync] Scaffolded harness manifest for project', {
        projectPath,
        harnesses: scaffold.harnesses,
      });
      // The one entry in that set a person could not have predicted from their
      // own folder, said as one plain line — the same sentence `dorkos harness
      // sync --fix` prints, from the same function (DOR-1901).
      if (scaffold.addedForDorkos) {
        logger.info(
          `[HarnessSync] ${dorkosHarnessScaffoldNotice(scaffold.addedForDorkos, agentsMdExists(projectPath))}`,
          {
            projectPath,
          }
        );
      }
    }
    // If a manifest still does not exist (scaffold failed, or a race removed
    // it), `project()` -> `loadManifest()` would throw ENOENT and surface as a
    // noisy "projection failed". Bail out explicitly with a debug log instead.
    if (!existsSync(join(projectPath, HARNESS_MANIFEST_PATH))) {
      logger.debug('[HarnessSync] No harness manifest after scaffold; skipping projection', {
        projectPath,
        packageName,
        action,
      });
      return [];
    }
  }

  // Hooks are the one part of a package that runs code, so they project only
  // for packages a person has allowed (DOR-522). Everything else projects
  // whatever the answer is.
  const { withheld } = await projectAndLog(ctx, opts.dorkHome);

  if (withheld.length === 0) return [];
  if (!opts.asks) {
    logger.warn('[HarnessSync] No approval service; package hooks were not projected', {
      packageName,
      projectPath,
      packages: withheld.map(({ request }) => request.packageName),
    });
    return [];
  }
  return withheld;
}

/**
 * Project a just-changed plugin's portable assets to the project's other
 * harnesses, gated on install scope and the `harness.autoSync` config flag.
 *
 * No-op (with a debug log) when:
 *
 * - the install was global (`ctx.projectPath` is absent) — deferred, see module docs;
 * - `harness.autoSync` is `false` — the user manages projection manually.
 *
 * Otherwise, for a project-scoped install with auto-sync on: scaffold the
 * harness manifest if the project has none (GAP-5), then hand the projection to
 * the consent seam with the orphan sweep enabled so an uninstall prunes the
 * now-orphaned projections (GAP-8). Any failure is caught and logged as a
 * warning; this function never throws.
 *
 * Hooks are the exception to "project everything on disk". A package whose exact
 * commands nobody has allowed contributes no hooks to that first pass; the person
 * is asked, and a yes records the decision and projects a second time (DOR-522).
 * The returned promise therefore stays unresolved while an approval is pending,
 * which is why the install route treats this as fire-and-forget.
 *
 * @param ctx - the plugin change that occurred (scope, package name, action).
 * @param opts - resolved dork home, forwarded to the engine for global-scope
 *   reads, and the approval service used to ask about hooks.
 */
export async function runAutoProjection(
  ctx: PluginChangeContext,
  opts: RunAutoProjectionOptions
): Promise<void> {
  const { projectPath, packageName, action } = ctx;

  // Global installs are a deliberate no-op in v1: cross-agent projection of
  // global installs is deferred (DOR-143 / DOR-174).
  if (!projectPath) {
    logger.debug('[HarnessSync] Skipping auto-projection for global plugin change', {
      packageName,
      action,
    });
    return;
  }

  if (!configManager.get('harness').autoSync) {
    logger.debug('[HarnessSync] Auto-projection disabled (harness.autoSync=false)', {
      packageName,
      action,
      projectPath,
    });
    return;
  }

  try {
    // One turn per PASS, never one across the wait between them (DOR-3436). A
    // card nobody answers waits out the whole approval window, and a lock held
    // across it made Sync now, and every other projection into this repo,
    // queue behind that card for hours. Different repositories never wait on
    // each other, and what happens between PROCESSES is stated in
    // `project-with-consent.ts`.
    const withheld = await withProjectLock(projectPath, () =>
      scaffoldAndProject({ ...ctx, projectPath }, opts)
    );
    // Nothing may be awaited between the turn ending and the two raises below:
    // each marks its packages as asked about before its first `await`, and that
    // is what stops a projection queued behind this turn raising a second card
    // for the same package. J-12 pins it (`auto-project-serialization.test.ts`).
    if (opts.asks && withheld.length > 0) {
      const askOpts = {
        projectPath,
        asks: opts.asks,
        dorkHome: opts.dorkHome,
        // Takes the lock for that pass alone, and re-reads the packages and the
        // decisions, so whatever landed while the card was open is projected
        // again rather than written over with a stale plan.
        reproject: () => projectAgainAfterYes({ ...ctx, projectPath }, opts.dorkHome),
      };
      // A passive row's wait has no end, and its yes takes the lock itself to
      // project again (DOR-3427). Raised first, so no card holds it up.
      raisePassiveHookRows(withheld, askOpts);
      // The asking itself is `ask-withheld-hooks.ts`, shared with the sync
      // route. This promise still stays unresolved while a card is open, which
      // is why the install route treats it as fire-and-forget; what changed is
      // that nothing else waits with it.
      await askAboutWithheldHooks(withheld, askOpts);
    }
  } catch (err) {
    logger.warn('[HarnessSync] Auto-projection failed (non-fatal)', {
      packageName,
      action,
      projectPath,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Project a repository again after a person's yes on a passive row, taking the
 * project lock for that pass alone (DOR-3427).
 *
 * Answers what it still held back, so a stale yes leaves the row for today's
 * files (DOR-3433). Exported for the startup resume (`resumePassiveHookRows`),
 * which has no install to hang the pass on.
 *
 * @param ctx - The package whose row was answered, and its project.
 * @param dorkHome - Resolved DorkOS data directory.
 * @returns The packages this pass still held back.
 */
export async function projectAgainAfterYes(
  ctx: PluginChangeContext & { projectPath: string },
  dorkHome: string
): Promise<readonly WithheldHooks[]> {
  const again = await withProjectLock(ctx.projectPath, () => projectAndLog(ctx, dorkHome));
  return again.withheld;
}

/**
 * Pick up, at startup, the quiet rows a restart left open (DOR-3427), so a yes
 * given after it records and projects. Called from the approvals startup step,
 * which runs on every server whatever else is switched on. Never throws: a
 * start that cannot pick the rows up still starts.
 *
 * @param asks - The asks port the rows were raised through.
 * @param dorkHome - Resolved DorkOS data directory.
 * @returns The package names picked up.
 */
export function resumeQuietRowsAtStartup(asks: ComputerAsks, dorkHome: string): string[] {
  try {
    return resumePassiveHookRows({
      dorkHome,
      asks,
      reproject: (request) =>
        projectAgainAfterYes(
          { projectPath: request.projectPath, packageName: request.packageName, action: 'install' },
          dorkHome
        ),
    });
  } catch (err) {
    logger.warn('[HarnessSync] Could not pick up the saved quiet rows', {
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}
