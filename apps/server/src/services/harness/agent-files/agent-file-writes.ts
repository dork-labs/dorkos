/**
 * The two agent-file writes for one project: Sync now, and moving one skill. The capability mount
 * serves them on `POST /api/harness/syncs` and `POST /api/harness/adopt`
 * (`services/core/runtime-doors/settings/harness-write-capabilities.ts`, DOR-4978), which holds who may
 * call them; this module does the work.
 *
 * ## What the sync does, and what it says first
 *
 * It applies the projection plan through `projectWithConsent`, the one seam, never the engine's
 * bare `project()`, and answers with the recomputed status. Three things about it are decisions
 * rather than details:
 *
 * - **It sweeps** (`sweepOrphans: true`), and never silently. A button is the full-plan case, and
 *   half of what the banner reports is orphaned links, so a sync that did not sweep would leave
 *   the banner up after the click. It is safe because the engine only removes what it can prove it
 *   wrote (the `.dorkos-generated` sidecar, DOR-1842), and honest because the status read's
 *   `sweepPreview` names every path BEFORE the click and `swept` names them after, each with the
 *   reason it went (DOR-1906), the same sentence the terminal prints.
 * - **A project with no manifest is a refusal, not a success.** `loadManifest` throws `ENOENT`
 *   there, so the manifest is probed for before the seam. A sync against a project that syncs
 *   nothing is not a success with zero work done, and the page never offers the button there.
 * - **It does not wait for the approval cards.** A package whose hooks nobody has allowed gets a
 *   card, and answering one can take hours. The answer carries `askedAbout` and the status carries
 *   `pendingApproval`, and the page learns that pass two finished from `approval_resolved`.
 *
 * **Concurrency.** The apply and the status read that follows it run in one `withProjectLock`
 * turn, so the status describes the tree this apply left rather than one a watcher (DOR-1850) or a
 * marketplace install rewrote in between. A call arriving while somebody else holds that
 * repository's turn queues. The asking runs OUTSIDE the turn deliberately: the lock is not
 * re-entrant, and holding a repository across an approval window would make one unanswered card
 * block every other projection into it.
 *
 * A failure's cause goes to the log, never the answer: the engine's message can name a path the
 * caller never sent.
 *
 * @module services/harness/agent-files/agent-file-writes
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  HARNESS_MANIFEST_PATH,
  applyAdopt,
  inventorySourceTree,
  loadManifest,
  planAdopt,
  readAdoptCandidates,
  type AdoptResult,
} from '@dorkos/harness';
import type { ComputerAsks } from '@dorkos/shared/computer-asks';
import type {
  HarnessAdoptBody,
  HarnessAdoptResponse,
  HarnessId,
  HarnessSyncResponse,
} from '@dorkos/shared/harness-schemas';
import { logger } from '../../../lib/logger.js';
import {
  askAboutWithheldHooks,
  hookPackagesToAskAbout,
  raisePassiveHookRows,
} from '../ask-withheld-hooks.js';
import { resolveDirectoryOwnership } from '../directory-ownership.js';
import { dorkosHarness } from '../dorkos-harness.js';
import { provenDorkosInstallsIfFull } from '../dorkos-installed.js';
import { storedHookDecisions, type HookDecisions } from '../hook-consent.js';
import { resolveProjectFolder, type ProjectFolderRefusal } from './project-folder.js';
import { projectWithConsent, withProjectLock } from '../project-with-consent.js';
import { buildHarnessStatus } from '../status.js';

/** What the writes read and write through. */
export interface AgentFileWriteOptions {
  /** Resolved DorkOS data directory (see `.claude/rules/dork-home.md`). */
  readonly dorkHome: string;
  /** The stored hook decisions; the running server's open store by default. */
  readonly readHookDecisions?: () => HookDecisions;
  /**
   * The asks port the sync raises cards through, when a package's hooks are waiting on somebody.
   *
   * Optional because a build without one must still project skills and commands, but its absence
   * FAILS CLOSED, exactly as `runAutoProjection`'s does: with nobody to ask, hooks a person has
   * not already allowed simply do not project, `askedAbout` is empty, and the status still
   * reports them as pending.
   */
  readonly asks?: ComputerAsks;
  /** Which agent tool DorkOS's own sessions run on; the running server's store by default. */
  readonly dorkosHarness?: () => HarnessId | undefined;
}

/**
 * Why a write did not happen: no folder to write in, a project with nothing set up, or a write
 * that failed.
 */
type AgentFileWriteRefusal = ProjectFolderRefusal | 'not-set-up' | 'failed';

/** What a write did, or why it did nothing. */
type AgentFileWriteOutcome<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly refusal: AgentFileWriteRefusal };

/** The two writes, bound to one server's options. */
export interface AgentFileWrites {
  /** Share one project's agent files with every agent tool it has turned on. */
  readonly sync: (projectPath: string) => Promise<AgentFileWriteOutcome<HarnessSyncResponse>>;
  /** Move one skill, by name, into `.agents/skills`. */
  readonly moveSkill: (
    request: HarnessAdoptBody
  ) => Promise<AgentFileWriteOutcome<HarnessAdoptResponse>>;
}

/** The three lists an adopt answers with, in the shapes that go on the wire. */
type HarnessAdoptResult = Omit<HarnessAdoptResponse, 'status'>;

/**
 * One adopt result, in the shapes that go on the wire.
 *
 * `moved` is mapped rather than sent through: `AdoptMove.link` is the projector's own action, and
 * the one part of it a caller can use is where Claude Code now finds the skill. Sending the rest
 * would freeze an engine type into the API.
 *
 * @param applied - What `applyAdopt` did.
 */
function answered(applied: AdoptResult): HarnessAdoptResult {
  return {
    moved: applied.moved.map((move) => ({
      name: move.name,
      from: move.from,
      to: move.to,
      ...(move.link?.target === undefined ? {} : { link: { target: move.link.target } }),
    })),
    declared: applied.declared,
    refusals: applied.refusals,
  };
}

/**
 * The folder a write may work in, or why not. A project with no manifest is refused here, before
 * the engine, because `loadManifest` throws `ENOENT` there and a project with nothing set up is
 * not a write that did no work.
 *
 * @param projectPath - The absolute path the caller sent.
 * @param where - The route's name, for the log lines.
 */
async function setUpProject(
  projectPath: string,
  where: string
): Promise<{ path: string } | { refusal: AgentFileWriteRefusal }> {
  const project = await resolveProjectFolder(projectPath, where);
  if ('refusal' in project) return project;
  if (!existsSync(join(project.path, HARNESS_MANIFEST_PATH))) return { refusal: 'not-set-up' };
  return project;
}

/**
 * Sync now, and moving one skill, for one server's options.
 *
 * @param options - See {@link AgentFileWriteOptions}.
 */
export function agentFileWrites(options: AgentFileWriteOptions): AgentFileWrites {
  const { dorkHome, asks } = options;
  const readHookDecisions = options.readHookDecisions ?? storedHookDecisions;
  const readDorkosHarness = options.dorkosHarness ?? dorkosHarness;
  /**
   * Which packages DorkOS installed here, files unchanged, when the preset is Full: the only ones
   * Full lets run (DOR-3422). Proven before each plan, outside the lock, because it walks folders.
   */
  const proveInstalls = (projectPath: string) =>
    provenDorkosInstallsIfFull(projectPath, dorkHome, readHookDecisions().full === true);
  /** The option bag {@link proveInstalls} feeds into a plan or status. */
  const installsOption = (proven: Awaited<ReturnType<typeof proveInstalls>>) =>
    proven === undefined ? {} : { dorkosInstalled: proven };

  const applySync = async (resolved: string): Promise<HarnessSyncResponse> => {
    // The apply and the read it answers with are ONE turn: a status recomputed outside the lock
    // could describe a tree somebody else rewrote in between, which is the one thing this answer
    // is supposed to be authoritative about. `sweepOrphans: true` is safe here because this plan
    // takes no harness filter: the seam throws if the two are ever combined.
    const proven = await proveInstalls(resolved);
    const { result, status } = await withProjectLock(resolved, () => {
      // No `dorkosHarness` here, and the seam's own doc is why: that option changes nothing a
      // projection WRITES (its only effect is one entry in `plan.notEnabled`) and this plan is
      // applied, never reported. It goes to the STATUS below instead, which is the half a person
      // reads, and which builds a plan of its own.
      const applied = projectWithConsent(resolved, {
        dorkHome,
        sweepOrphans: true,
        decisions: readHookDecisions(),
        ...installsOption(proven),
      });
      return {
        result: applied,
        status: buildHarnessStatus({
          projectPath: resolved,
          dorkHome,
          decisions: readHookDecisions(),
          ...installsOption(proven),
          // The one fact about this DorkOS the tree cannot show, asked the same way the status
          // read asks it: a sync that answered differently from the read before the click would
          // make the panel flicker between two truths (DOR-1901).
          dorkosHarness: readDorkosHarness(),
          // The only place a blocked target is discovered is the write that hit it, so the
          // recomputed status is told what this one ran into.
          afterWrite: { conflicts: applied.conflicts },
        }),
      };
    });

    // OUTSIDE the turn, and never awaited. The lock is not re-entrant, so the second pass has to
    // take its own; and a card can sit unanswered for hours, which is an answer that never
    // arrives and a repository nothing else can project into. What the person is told meanwhile
    // is `askedAbout` here and `pendingApproval` on the status, and the page re-reads on
    // `approval_resolved` when pass two has actually run.
    const askedAbout =
      asks === undefined
        ? []
        : hookPackagesToAskAbout(result.withheld).map(({ packageName }) => packageName);
    if (asks !== undefined && askedAbout.length > 0) {
      const askOpts = {
        projectPath: resolved,
        asks,
        dorkHome,
        // Proven again: pass two can come hours after pass one. It answers what it still held
        // back, so a stale yes on a passive row leaves the row for today's files (DOR-3433).
        reproject: () =>
          proveInstalls(resolved)
            .then((again) =>
              withProjectLock(resolved, () =>
                projectWithConsent(resolved, {
                  dorkHome,
                  // The same sweep decision as pass one: a second pass that did not sweep would
                  // leave behind exactly what the first removed.
                  sweepOrphans: true,
                  decisions: readHookDecisions(),
                  ...installsOption(again),
                })
              )
            )
            .then(({ withheld }) => withheld)
            .catch((err: unknown) => {
              logger.warn('[harness] POST /sync could not re-project after an approval', {
                err,
                projectPath: resolved,
              });
              return undefined;
            }),
      };
      void askAboutWithheldHooks(result.withheld, askOpts).catch((err: unknown) => {
        logger.warn('[harness] POST /sync could not ask about a package’s hooks', {
          err,
          projectPath: resolved,
        });
      });
      // The passive rows for packages Full held back (DOR-3427): out here, outside the lock,
      // because nothing waits on them and their wait has no end.
      raisePassiveHookRows(result.withheld, askOpts);
    }

    return {
      status,
      applied: result.applied.length,
      swept: result.swept,
      // The paths again, each with the sentence saying why it went (DOR-1906). The page draws
      // these; a list of deleted files with no reasons is what this exists to prevent.
      removals: result.removals,
      conflicts: result.conflicts.length,
      askedAbout,
    };
  };

  const applyMove = async (
    resolved: string,
    { name, claudeOnly }: HarnessAdoptBody
  ): Promise<HarnessAdoptResponse> => {
    // Plan, apply and the status read are ONE turn: the answer is what the page renders INSTEAD
    // of re-reading, so a status recomputed outside the lock could describe a tree a watcher
    // (DOR-1850) or a marketplace install rewrote between the move and the read.
    const proven = await proveInstalls(resolved);
    const { result, status } = await withProjectLock(resolved, () => {
      const manifest = loadManifest(resolved);
      const read = readAdoptCandidates(resolved, inventorySourceTree(resolved), manifest);
      const plan = planAdopt({
        ...read,
        request: {
          mode: 'explicit',
          name,
          ...(claudeOnly === true ? { claudeOnly: true } : {}),
        },
        // From the path's shape under dork home (DOR-1945), the same answer the CLI gives for the
        // same explicit run: a room worktree keeps R3 (a reserved pack name is refused there, as
        // the reap would delete the moved copy), an agent home reads the same way the boot pass
        // does, and anything else is the person's own project.
        ownership: resolveDirectoryOwnership(resolved, dorkHome),
      });
      // A blocked plan is a fact about the DIRECTORY rather than about this skill (`.agents/`
      // ignored by git, AP-15), and it stops every candidate at once. It rides back as the
      // refusal for the name the caller asked about, so the page has one place to draw a sentence.
      const { blocked } = plan;
      const adopted: HarnessAdoptResult =
        blocked !== undefined
          ? {
              moved: [],
              declared: [],
              refusals: [{ name, source: '', reason: blocked.reason, rule: blocked.rule }],
            }
          : answered(applyAdopt(resolved, plan));
      return {
        result: adopted,
        status: buildHarnessStatus({
          projectPath: resolved,
          dorkHome,
          decisions: readHookDecisions(),
          ...installsOption(proven),
          // Asked the same way the status read asks it (DOR-1901).
          dorkosHarness: readDorkosHarness(),
        }),
      };
    });
    // A refusal is an answer carrying its own way out, so it is not a failure.
    return { ...result, status };
  };

  return {
    sync: async (projectPath) => {
      const project = await setUpProject(projectPath, 'POST /syncs');
      if ('refusal' in project) return { ok: false, refusal: project.refusal };
      try {
        return { ok: true, result: await applySync(project.path) };
      } catch (err: unknown) {
        logger.error('[harness] POST /sync failed', { err, projectPath: project.path });
        return { ok: false, refusal: 'failed' };
      }
    },
    moveSkill: async (request) => {
      const project = await setUpProject(request.projectPath, 'POST /adopt');
      if ('refusal' in project) return { ok: false, refusal: project.refusal };
      try {
        return { ok: true, result: await applyMove(project.path, request) };
      } catch (err: unknown) {
        logger.error('[harness] POST /adopt failed', { err, projectPath: project.path });
        return { ok: false, refusal: 'failed' };
      }
    },
  };
}
