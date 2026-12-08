/**
 * How much power a scheduled run starts with when nobody named a level.
 *
 * Two surfaces need the same answer and must never disagree: `POST /api/tasks`,
 * which writes the mode onto a new schedule, and the scheduler, which reads it
 * back at dispatch and needs a value for a row that has none. Before this
 * existed both hardcoded `'acceptEdits'`, so an operator who had set every new
 * conversation to run at full autonomy still got a scheduled run that stopped to
 * ask — the one place nobody is there to answer.
 *
 * The ladder is the operator's own, and it is shared with the other unattended
 * surface that follows it — a room turn — through
 * {@link resolveUnattendedPermissionMode}: the configured trust stop mapped
 * through the target runtime's capability profile by `resolveTrustStops`, the
 * same function the dial renders from, so a resolved default lands on exactly
 * the mode the dial would show as selected. All this module adds is the
 * FALLBACK, which is the one thing the two surfaces do not share: a scheduled
 * run has always had a mode and lands on the constant below, while a room turn
 * has never had one and keeps taking the runtime's own default. When nothing is
 * configured, or the runtime declares no mode at that stop, or the runtime is
 * not registered at all, the answer here is
 * `'acceptEdits'`: byte-for-byte what every scheduled run got before this
 * module, and what anyone who never answered the power door still gets.
 *
 * **Which runtime's vocabulary, is the caller's to say** (DOR-1615). A mode id
 * is not portable — `acceptEdits` on Claude Code edits files and stops before a
 * command, while on Codex it runs commands in the workspace and cannot pause to
 * ask — so the profile is an argument here, never a lookup. The scheduler passes
 * the profile of the runtime the run RESOLVED to
 * (`resolve-run-execution.ts`); the create path, which has no run yet, passes
 * {@link capabilitiesForTaskRuntime}.
 *
 * **This never raises a run above what a person chose.** It reads a stop the
 * operator set through the consent-gated path and nothing else; a config with no
 * stop resolves to the old constant.
 *
 * @module services/tasks/scheduled-run-power
 */
import type { PermissionMode } from '@dorkos/shared/types';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import {
  clampModeToCeiling,
  levelOfMode,
  type DeclaredModes,
} from '@dorkos/shared/permission-semantics';
import { runtimeRegistry } from '../core/runtime-registry.js';
import { launchFacts } from '../core/computer-reads/computer-reads.js';

/**
 * What every scheduled run started at before the operator's stop was consulted,
 * and what it still starts at when no stop is configured.
 */
export const SCHEDULED_RUN_FALLBACK_MODE: PermissionMode = 'acceptEdits';

/**
 * The runtime a task's runs are judged on when its caller names one or none: the
 * name, else the server's default. The same choice {@link capabilitiesForTaskRuntime}
 * makes, as a name a read of the computer can take.
 *
 * @param runtime - The runtime the caller named, or null/undefined for none.
 * @param registry - The registry; defaults to the process singleton.
 */
export function taskRuntimeName(
  runtime: string | null | undefined,
  registry: Pick<typeof runtimeRegistry, 'getDefaultType'> = runtimeRegistry
): string {
  return runtime || registry.getDefaultType();
}

/**
 * The capability profile a task's runs will be judged against, for a caller that
 * has a runtime NAME rather than a resolved run (DOR-1615).
 *
 * The create path is the one such caller: it writes a permission mode onto a
 * schedule that does not exist yet, so there is no run to resolve and no agent
 * manifest read to hang it on. It knows two things — what the request asked for,
 * and what the registry defaults to — and those are exactly the two tiers here.
 *
 * This REPLACES the `TASK_RUNTIME = 'claude-code'` constant that used to sit in
 * this file. That constant was an honest description of a scheduler whose
 * runtime was fixed at boot; a task now carries its own, so the fix its own
 * comment asked for ("read it from the task") is what this is.
 *
 * **Registration is asked, never indexing.** `runtime` is caller-controlled — it
 * arrives from a request body, an MCP argument or a CLI flag — and a plain
 * `capabilities[runtime]` lookup answers `constructor`, `__proto__`, `toString`
 * and friends with an inherited `Object.prototype` member. Those are truthy, so
 * they sailed past the `if (!capabilities)` guard below and blew up on
 * `capabilities.settings`, turning `POST /api/tasks` (and the CLI and MCP create
 * doors behind it) into a 500 for anyone who typed one of those words
 * (DOR-1615 review). Asking `has()` is both the correct question and immune to
 * it: an unregistered name is `undefined`, whatever the name is.
 *
 * @param runtime - The runtime the caller named, or null/undefined for none.
 * @param registry - The registry; defaults to the process singleton.
 * @returns The profile, or `undefined` for a runtime that is not registered —
 *   which lands on {@link SCHEDULED_RUN_FALLBACK_MODE} rather than guessing,
 *   exactly as an unregistered runtime always has.
 */
export function capabilitiesForTaskRuntime(
  runtime: string | null | undefined,
  registry: Pick<
    typeof runtimeRegistry,
    'getAllCapabilities' | 'getDefaultType' | 'has'
  > = runtimeRegistry
): RuntimeCapabilities | undefined {
  const type = runtime || registry.getDefaultType();
  if (!registry.has(type)) return undefined;
  return registry.getAllCapabilities()[type];
}

/**
 * The permission mode a scheduled run should start with, for a caller that named
 * none: the mode the configured default means on the runtime, asked of the
 * computer (`launchFacts` with that runtime and no agent; spec
 * `turns-survive-restarts` §3.4.1, T17c).
 *
 * An agent's own Files & commands stop is never read here (DOR-3107): a
 * schedule runs at its own saved mode, so raising an agent to Full autonomy
 * leaves its schedules where they were.
 *
 * @param opts.runtime - The runtime whose vocabulary the mode is read in.
 *   **Required, and named by every call site**, so each says which runtime's
 *   vocabulary it means: a task carries its own runtime now, and a default would
 *   be a second answer to that question. A name that is not registered, or no
 *   answer from the computer, falls back to {@link SCHEDULED_RUN_FALLBACK_MODE}.
 * @param opts.registry - Where the default runtime is named; defaults to the process singleton.
 * @returns The resolved mode, never `undefined`.
 */
export async function resolveScheduledRunPermissionMode(opts: {
  runtime: string | null | undefined;
  registry?: Pick<typeof runtimeRegistry, 'getDefaultType'>;
}): Promise<PermissionMode> {
  const facts = await launchFacts({ runtime: taskRuntimeName(opts.runtime, opts.registry) });
  // The cast is the wire's legacy narrowing, not a claim about this id — the
  // same one the launch resolver documents: `PermissionMode` is a closed enum of
  // the ids the shipped runtimes happen to use, while a mode id is whatever its
  // runtime declared. This one came from the runtime's own profile.
  return facts?.mode === undefined ? SCHEDULED_RUN_FALLBACK_MODE : (facts.mode as PermissionMode);
}

/**
 * The lower of two modes on one runtime: the mode a queued run was dispatched
 * at and the mode its schedule says now. A lower level binds work that has not
 * started yet; a raise never reaches it (DOR-3175). When the runtime's modes
 * are unknown, or either id is not one it declares, the two cannot be
 * compared, so the dispatched mode stands.
 *
 * @param declared - The runtime's declared modes, when known.
 * @param dispatched - The mode the run was dispatched at.
 * @param fresh - The mode the schedule carries now.
 */
export function lowerMode<M extends string>(
  declared: DeclaredModes | undefined,
  dispatched: M,
  fresh: M | null | undefined
): M {
  if (!declared || !fresh || fresh === dispatched) return dispatched;
  const dispatchedLevel = levelOfMode(declared, dispatched);
  if (!dispatchedLevel || !levelOfMode(declared, fresh)) return dispatched;
  return clampModeToCeiling(declared, fresh, dispatchedLevel) === fresh ? fresh : dispatched;
}
