/**
 * Agent self-edit service — the single implementation of the PATCH
 * `/api/agents/current` update semantics (traits, conventions, displayName,
 * SOUL.md/NOPE.md content), shared by the HTTP route and the `update_agent` MCP
 * tool so neither re-implements (and drifts on) the identity guards.
 *
 * The caller resolves and boundary-validates the agent's project directory; this
 * module owns only the manifest-level rules: the write policy that says which
 * fields an agent may set on itself ({@link AGENT_WRITE_POLICY}), schema
 * validation, the system-agent identity protections, convention-file writes, the
 * null-clears-field merge, and the best-effort Mesh DB sync (ADR-0043).
 *
 * @module services/core/operator/agent-updater
 */
import { creditsAgentModelRefusal } from '../cloud/credits-model-gate.js';
import { z } from 'zod';
import { readManifest, writeManifest } from '@dorkos/shared/manifest';
import {
  withRegisteredNickname,
  type RegisteredAgents,
} from '../../../lib/identity/registered-nickname.js';
import {
  UpdateAgentRequestSchema,
  UpdateAgentConventionsSchema,
} from '@dorkos/shared/mesh-schemas';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';
import type { SyncFromDiskResult } from '@dorkos/mesh';
import { readConventionFile, writeConventionFile } from '@dorkos/shared/convention-files-io';
import {
  composeSoulFile,
  CONVENTION_FILES,
  HEARTBEAT_MAX_CHARS,
  MEMORY_MAX_CHARS,
  NOPE_MAX_CHARS,
  soulProseBudget,
  SOUL_MAX_CHARS,
  frameHeartbeatFile,
} from '@dorkos/shared/convention-files';
import { writeAgentManifest } from '../agent-observation/agent-execution-writes.js';
import {
  describeAgentOperatorOnlyRefusal,
  findOperatorOnlyAgentPaths,
  NESTED_AGENT_FIELDS,
} from './agent-write-policy.js';
import {
  canonicalReportsTo,
  checkReportsToWrite,
  recordReportsToChange,
  type ReportsToMesh,
} from '../../heartbeats/reports-to-writes.js';
import { recordHeartbeatConfigChange } from '../../heartbeats/heartbeat-file.js';
import { noteAgentFileSaved } from './agent-files/agent-file-saved.js';
import { clearAgentByPerson, declareAgent } from '../turn-power/declared-readers.js';

/**
 * Identity fields that cannot be changed on a system agent (`isSystem: true`).
 * A system agent's display name, description and system flag are fixed at
 * creation — DorkBot and friends must remain addressable and un-spoofable.
 * Mirrors the guard the agents route has always enforced.
 *
 * `name` and `namespace` are not listed because they are operator-only for EVERY
 * agent on this seam ({@link AGENT_WRITE_POLICY}), so the policy check refuses
 * them before this one is reached; a row here would never fire.
 */
const SYSTEM_PROTECTED_FIELDS = ['displayName', 'description', 'isSystem'] as const;

/** The refusal an agent reads when it tries to turn off reading outside text (DOR-3969). */
export const READS_OUTSIDE_TEXT_PERSON_ONLY =
  'DorkOS changed nothing. Only a person can turn this off: readsOutsideText.';

/** Discriminating code for {@link AgentUpdateError}, mapped to HTTP status by the route. */
export type AgentUpdateErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'SYSTEM_PROTECTED'
  | 'OPERATOR_ONLY'
  | 'UNSUPPORTED_MODEL'
  | 'REPORTS_TO_CYCLE'
  | 'AGENT_CHANGED';

/** The refusal when the agent file holds another agent than the one approved (DOR-5626). */
export const AGENT_CHANGED_MESSAGE =
  'The agent at that folder is not the one the card named. Nothing was changed. Ask again.';

/**
 * Typed failure from {@link updateAgentManifest}. Callers translate `code` into
 * their transport's error shape (the route into an HTTP status, the MCP tool
 * into an error content block) so the guard logic lives in exactly one place.
 */
export class AgentUpdateError extends Error {
  /**
   * Construct a typed agent-update failure.
   *
   * @param code - The failure category (drives the caller's status mapping).
   * @param message - Human-readable explanation, safe to return to the caller.
   * @param details - Optional structured detail (e.g. flattened Zod issues).
   */
  constructor(
    public readonly code: AgentUpdateErrorCode,
    message: string,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = 'AgentUpdateError';
  }
}

/**
 * The one sentence a caller gets when a convention file is over its budget.
 *
 * Shared by the two checks that can report it — the schema's cap on what
 * arrived, and the cap on the composed `SOUL.md` — so a person cannot be told
 * the limit two ways depending on which one fired.
 *
 * @param file - The convention file's name, as a person sees it.
 * @param max - That file's budget in characters.
 */
function tooLongRefusal(file: string, max: number): string {
  // A colon rather than a dash: this sentence is composed with the caller's own
  // ("Couldn't save your instructions — …"), and two dashes in one line read as
  // an aside inside an aside.
  return `${file} is too long: the whole file has to fit in ${max.toLocaleString('en-US')} characters.`;
}

/**
 * The refusal for prose that only fits until the personality block goes on top.
 *
 * It names the PROSE budget, not the file's, and that is the whole point of it
 * existing separately. `SOUL.md` is capped as a whole file and DorkOS spends
 * several hundred characters of that on the block it renders from the agent's
 * traits — a different several hundred per agent — so an author refused at 3,500
 * and told "4,000" has nothing to do but trim by guesswork and try again. The
 * number here is measured for THIS agent's dials
 * ({@link soulProseBudget}) and can be acted on the first time.
 *
 * @param budget - The prose length that actually fits, from {@link soulProseBudget}.
 */
function soulProseTooLongRefusal(budget: number): string {
  return (
    `${CONVENTION_FILES.soul} is too long: your text has to fit in ` +
    `${budget.toLocaleString('en-US')} characters. DorkOS writes the personality block above it ` +
    `from this agent's traits, and the whole file has to fit in ` +
    `${SOUL_MAX_CHARS.toLocaleString('en-US')}.`
  );
}

/**
 * Why a convention file was refused, in words an editor can put on screen.
 *
 * The one refusal a person actually hits is a file over its budget, and the
 * number that matters is the budget — the editor bounds the prose it shows,
 * while the limit is on the whole file, personality block included. Anything
 * else falls back to the generic message, with the Zod issues on `details`.
 *
 * @param error - The failed `UpdateAgentConventionsSchema` parse.
 */
function conventionRefusal(error: z.ZodError): string {
  // Keyed by the field the schema refused, so a new convention file is one row
  // here rather than a fourth branch of a ternary — and so a field added to the
  // schema without a row falls through to the generic message loudly instead of
  // being reported as somebody else's file.
  const budgets: Record<string, { file: string; max: number }> = {
    soulContent: { file: CONVENTION_FILES.soul, max: SOUL_MAX_CHARS },
    nopeContent: { file: CONVENTION_FILES.nope, max: NOPE_MAX_CHARS },
    memoryContent: { file: CONVENTION_FILES.memory, max: MEMORY_MAX_CHARS },
    heartbeatContent: { file: CONVENTION_FILES.heartbeat, max: HEARTBEAT_MAX_CHARS },
  };

  const issue = error.issues.find(
    (candidate) => candidate.code === 'too_big' && budgets[String(candidate.path[0])] !== undefined
  );
  if (!issue) return 'Validation failed';

  const { file, max } = budgets[String(issue.path[0])]!;
  return tooLongRefusal(file, max);
}

/** A JSON object, which is the only shape a nested manifest field can merge as. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The value one field of the patch actually writes.
 *
 * For a scalar it is the parsed value, unchanged. For a NESTED field — one whose
 * leaves {@link AGENT_WRITE_POLICY} classifies individually
 * ({@link NESTED_AGENT_FIELDS}) — it is the object already on disk with only the
 * leaves the caller actually sent laid over it.
 *
 * ## Why the merge exists (DOR-1719)
 *
 * These objects are Zod schemas whose leaves carry `.default()`, and every one of
 * those defaults is the permissive end: `ConventionsSchema` defaults all four
 * injection switches to `true`, `TraitsSchema` all six dials to `3`. So parsing
 * `{"conventions":{"soul":false}}` hands back all four flags, and writing that
 * whole object put the three the caller never mentioned back to their defaults —
 * a reviewer watched `memory` flip `false → true` on an unrelated edit, silently
 * reversing a mute a person had chosen. The same shape reset five personality
 * dials whenever an agent nudged the sixth.
 *
 * The leaf intersection is the same rule the top-level patch uses, applied one
 * level down: the raw body's own keys are the only thing that says what the
 * caller meant. It also settles the unknown-key case — `{"traits":{"zzz":1}}`
 * sends no leaf this schema knows, so it writes nothing rather than resetting the
 * object it named, which is how the config seam has always behaved
 * (`applyConfigPatch` deep-merges).
 *
 * **The base comes from the same lockless read every guard on this seam uses**:
 * read, decide,
 * write, with nothing held over `.dork/agent.json`, so two PATCHes landing
 * together can interleave. This change strictly NARROWS that window rather than
 * opening it — the losing write used to clobber every leaf of the object, and now
 * clobbers only the leaves it actually named. Closing it properly means locking
 * the whole manifest, which is a change to this seam rather than to this function
 * (DOR-1722).
 *
 * @param key - The manifest field being written.
 * @param parsedValue - That field's value from the validated patch.
 * @param rawValue - That field's value as the caller sent it (the record of what
 *   was named).
 * @param existingValue - That field's value as stored on disk.
 * @returns The value to write for `key`.
 */
function mergedFieldValue(
  key: string,
  parsedValue: unknown,
  rawValue: unknown,
  existingValue: unknown
): unknown {
  if (!NESTED_AGENT_FIELDS.has(key)) return parsedValue;
  if (!isPlainObject(parsedValue) || !isPlainObject(rawValue)) return parsedValue;

  const sentLeaves = new Set(Object.keys(rawValue));
  const changed = Object.entries(parsedValue).filter(([leaf]) => sentLeaves.has(leaf));
  return {
    ...(isPlainObject(existingValue) ? existingValue : {}),
    ...Object.fromEntries(changed),
  };
}

/**
 * Minimal MeshCore surface: the post-write DB sync (ADR-0043), and the agent
 * lookup the reports-to chain is walked through when a patch names `reportsTo`.
 */
interface MeshSyncLike extends Partial<ReportsToMesh>, RegisteredAgents {
  syncFromDisk(projectPath: string): Promise<SyncFromDiskResult>;
}

/**
 * Apply a self-edit patch to the agent manifest at `agentPath`.
 *
 * Enforces, in this order: the operator-only write policy
 * ({@link AGENT_WRITE_POLICY}), schema validation, existence, the tier-ceiling
 * direction check, and the system-agent identity protections.
 * `soulContent`/`nopeContent`/
 * `memoryContent`/`heartbeatContent` are written to their convention files — `SOUL.md` composed
 * around the personality block DorkOS owns rather than stored as sent
 * ({@link composeSoulFile}); remaining fields merge into `agent.json`
 * with `null` meaning "clear this field" (JSON can't carry `undefined`), and a
 * field whose value is an object of independent leaves merging leaf by leaf so a
 * partial patch leaves its siblings alone ({@link mergedFieldValue}). After a
 * successful write it best-effort syncs the Mesh DB cache (never fatal).
 *
 * @param opts - Update inputs.
 * @param opts.agentPath - The agent's project directory (already resolved and
 *   boundary-validated by the caller).
 * @param opts.body - The raw patch object as received (checked for forbidden
 *   keys before parsing, so a refusal never depends on the rest of the patch
 *   being well-formed).
 * @param opts.meshCore - Optional MeshCore for the post-write DB sync.
 * @param opts.byPerson - Whether the door checked that a person is asking
 *   (`clearsTheAgentBar`). Only a person may turn `readsOutsideText` off.
 * @param opts.accountApproved - Set only by `update_agent_execution`, once a
 *   person said yes to this exact account on its card and the account passed the
 *   shared filter again (DOR-3591): lets `account` past the operator-only refusal.
 * @param opts.expectedId - The agent a person approved the change for: the file
 *   read here must still be that agent, or nothing is written (DOR-5626).
 * @returns The updated manifest as written to disk.
 * @throws {AgentUpdateError} On validation, missing agent, or a blocked field.
 */
export async function updateAgentManifest(opts: {
  agentPath: string;
  body: unknown;
  meshCore?: MeshSyncLike;
  byPerson?: boolean;
  accountApproved?: boolean;
  expectedId?: string;
}): Promise<AgentManifest> {
  const { agentPath, body, meshCore, byPerson = false, accountApproved = false } = opts;

  const rawBody = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

  // Guard: the fields an agent may not set on itself (DOR-1506).
  //
  // One classification table for the whole seam
  // (`agent-write-policy.ts` — read its module doc for the line and for what it
  // deliberately does not close), replacing the three hand-written guards this
  // used to carry. This is the AGENT-REACHABLE write path: `PATCH
  // /api/agents/current` and the `operator.update_agent` MCP tool both land here.
  //
  // **First, before the schema parse and before the manifest read**, unlike the
  // two value-shaped checks below. The refusal is about WHO may write a field,
  // and that answer cannot be contingent on the rest of the patch being
  // well-formed — `{"enabledToolGroups": {"tasks": null}}` fails the boolean schema, and reporting
  // that as a validation error would tell an agent to fix its types and try again
  // at a field it may never write. Naming the field at all (`true`, `false`,
  // `null`, or any object above it — including one whose keys DorkOS does not
  // recognise) is refused, since a patch that names the field is a patch about
  // the field.
  //
  // Refused rather than stripped: an agent told nothing would report the change
  // as done (the DOR-1253 shape). All-or-nothing, matching
  // `operator.config_patch`.
  //
  // The operator's own surface, `PATCH /api/mesh/agents/:id`, writes every one of
  // these and does not come through here. **A cockpit that edits an operator-only
  // field must use that route.** An agent's `permissions` are refused here too
  // and have their own routes (spec `agent-permissions` D10), and so are the two
  // retired fields that used to answer the same question.
  const refusedPaths = findOperatorOnlyAgentPaths(rawBody).filter(
    (field) => !(accountApproved && field === 'account')
  );
  if (refusedPaths.length > 0) {
    throw new AgentUpdateError('OPERATOR_ONLY', describeAgentOperatorOnlyRefusal(refusedPaths));
  }
  // Reading outside text is the one field an agent may only turn ON (DOR-3969):
  // anything but `true` is a person's.
  if ('readsOutsideText' in rawBody && rawBody.readsOutsideText !== true && !byPerson) {
    throw new AgentUpdateError('OPERATOR_ONLY', READS_OUTSIDE_TEXT_PERSON_ONLY);
  }

  const parsed = UpdateAgentRequestSchema.safeParse(body);
  if (!parsed.success) {
    throw new AgentUpdateError('VALIDATION', 'Validation failed', z.flattenError(parsed.error));
  }

  const existing = await readManifest(agentPath);
  if (!existing) {
    throw new AgentUpdateError('NOT_FOUND', 'No agent registered at this path');
  }
  if (opts.expectedId !== undefined && existing.id !== opts.expectedId) {
    throw new AgentUpdateError('AGENT_CHANGED', AGENT_CHANGED_MESSAGE);
  }

  // Guard: system agents cannot have identity fields changed.
  if (existing.isSystem) {
    const blockedFields = SYSTEM_PROTECTED_FIELDS.filter((f) => f in rawBody);
    if (blockedFields.length > 0) {
      throw new AgentUpdateError(
        'SYSTEM_PROTECTED',
        `Cannot modify ${blockedFields.join(', ')} on system agents`
      );
    }
  }

  // Who it reports to must be someone who exists, and must not close a loop:
  // every chain ends at a person (spec `heartbeats` §4.1). Checked against the
  // mesh mirror before anything is written.
  if ('reportsTo' in rawBody) {
    const refusal = checkReportsToWrite(meshCore, existing.id, parsed.data.reportsTo ?? null);
    if (refusal) throw new AgentUpdateError(refusal.code, refusal.message);
    parsed.data.reportsTo = canonicalReportsTo(meshCore, parsed.data.reportsTo ?? null);
  }

  // An agent on DorkOS credits names a model credits serve (DOR-2636), on this
  // path as on the operator's: the same rule refuses the same models. Its
  // account is operator-only, so it is the one already on file.
  if (typeof rawBody.model === 'string') {
    const refusal = await creditsAgentModelRefusal({
      agentId: existing.id,
      runtime: typeof rawBody.runtime === 'string' ? rawBody.runtime : existing.runtime,
      account: existing.account,
      model: rawBody.model,
      accountNamedNow: false,
    });
    if (refusal) throw new AgentUpdateError('UNSUPPORTED_MODEL', refusal);
  }

  // Write convention files if provided alongside manifest fields.
  //
  // A failed parse is a REFUSAL, not a silent skip. This used to fall back to
  // `{}` and carry on: the manifest half of the patch was applied, the route
  // answered 200, and the editor said "Saved" over a SOUL.md the server had
  // thrown away (DOR-1253). Thrown before any write, so an over-budget file
  // leaves nothing half-applied behind it.
  const conventionsResult = UpdateAgentConventionsSchema.safeParse(body);
  if (!conventionsResult.success) {
    throw new AgentUpdateError(
      'VALIDATION',
      conventionRefusal(conventionsResult.error),
      z.flattenError(conventionsResult.error)
    );
  }
  const conventionUpdates = conventionsResult.data;

  // The merged manifest, computed BEFORE anything is written.
  //
  // It used to be computed after the convention files, and the order now matters:
  // `SOUL.md` carries a personality block rendered from `traits`, so composing it
  // needs the traits this patch leaves behind, not the ones it replaced
  // ({@link composeSoulFile}). A self-edit that moves a dial and rewrites the
  // prose in one call is a single patch, and it has to land as one.
  //
  // traits and conventions go into agent.json via the manifest update.
  //
  // **Only the keys the caller actually SENT.** `UpdateAgentRequestSchema` is
  // `AgentManifestSchema.pick(...).partial()`, and several of the picked fields
  // carry a Zod `.default()` — so parsing `{"model":"sonnet"}` hands back a
  // `description` and a `capabilities` the caller never mentioned, and spreading
  // the whole parse result over the manifest wrote those defaults on top of real
  // values. A PATCH that set a model erased the agent's description and every
  // capability with it (DOR-1253): silent data loss on the most ordinary edit
  // there is. The patch is intersected with the raw body's own keys, which is
  // the only thing that says what the caller meant.
  //
  // `null` still means "clear this field" — `undefined` cannot travel over JSON,
  // so the wire needs a value for the absence and `null` is it.
  //
  // **The same rule one level down, for the fields whose value is an object**
  // ({@link mergedFieldValue}, DOR-1719). `conventions` and `traits` are objects
  // of independent leaves, each with a Zod default, so replacing the object wrote
  // defaults over every flag the caller had not named — reversing a deliberate
  // mute or five personality dials on an edit that touched one.
  const sent = new Set(Object.keys(rawBody));
  const stored: Record<string, unknown> = existing;
  const patch = Object.fromEntries(
    Object.entries(parsed.data)
      .filter(([key]) => sent.has(key))
      .map(([key, value]) => [key, mergedFieldValue(key, value, rawBody[key], stored[key])])
  );
  const merged: Record<string, unknown> = { ...existing, ...patch };
  for (const key of Object.keys(merged)) {
    if (merged[key] === null) delete merged[key];
  }
  const updated = merged as AgentManifest;

  // `SOUL.md` is composed, never stored as sent. The top of the file is rendered
  // from `traits` and `agent-context.ts` re-renders it into the fence every turn
  // — but only when the fence is there, so a save that loses the markers leaves
  // no block to regenerate and the agent's six personality dials stop reaching it
  // for good. An agent rewriting its own persona through `update_agent` sends
  // prose and no markers, which is exactly what the `agent-self-edit` eval caught
  // on 2026-09-12. `composeSoulFile` is the same composer the app's profile
  // editors use, so both writers put the file together identically.
  //
  // The budget is checked on the file that will actually exist, because that is
  // what the limit has always been about ("the whole file has to fit"): the
  // schema bounded `soulContent` as it arrived, and the block this adds above it
  // spends the same budget. Thrown BEFORE any write, like every other refusal
  // here, so an over-budget file leaves nothing half-applied behind it — and the
  // number it names is the PROSE budget, which is the only one an author can act
  // on (`soulProseTooLongRefusal`).
  //
  // `updated.traits` rather than the stored ones: a self-edit that moves a dial
  // and rewrites the prose in one call renders the dial it just set.
  const soulFile =
    conventionUpdates.soulContent === undefined
      ? undefined
      : composeSoulFile(conventionUpdates.soulContent, updated.traits);
  if (soulFile !== undefined && soulFile.length > SOUL_MAX_CHARS) {
    throw new AgentUpdateError(
      'VALIDATION',
      soulProseTooLongRefusal(soulProseBudget(updated.traits))
    );
  }

  if (soulFile !== undefined) {
    await writeConventionFile(agentPath, CONVENTION_FILES.soul, soulFile);
    noteAgentFileSaved(existing.id, 'SOUL.md');
  }
  if (conventionUpdates.nopeContent !== undefined) {
    await writeConventionFile(agentPath, CONVENTION_FILES.nope, conventionUpdates.nopeContent);
  }
  // The memory file's OTHER writable path (DOR-632). Accepting `memoryContent`
  // on the wire and then not writing it is the DOR-1253 shape exactly: the
  // editor reports a save, the file never changes, and the person finds out the
  // next time they open it.
  if (conventionUpdates.memoryContent !== undefined) {
    await writeConventionFile(agentPath, CONVENTION_FILES.memory, conventionUpdates.memoryContent);
  }
  // HEARTBEAT.md (spec `heartbeats` §2): act, then tell. The edit takes effect
  // at the agent's next beat, which reads the file fresh; the record carries
  // the frontmatter's field diff so anyone can see how its rhythm changed.
  if (conventionUpdates.heartbeatContent !== undefined) {
    const before = await readConventionFile(agentPath, CONVENTION_FILES.heartbeat);
    const after = frameHeartbeatFile(conventionUpdates.heartbeatContent);
    await writeConventionFile(agentPath, CONVENTION_FILES.heartbeat, after);
    noteAgentFileSaved(existing.id, 'HEARTBEAT.md');
    recordHeartbeatConfigChange(
      { id: existing.id, name: existing.displayName ?? existing.name },
      before,
      after
    );
  }

  // A write that names the runtime, model or effort runs through the observer
  // of outside changes, so DorkOS's own change is never reported as one, and an
  // earlier edit to the file is seen before this write carries it along
  // (DOR-2337). The callers that reach here with those fields are a person's,
  // or an approved `update_agent_execution` (DOR-2328).
  await writeAgentManifest(rawBody, agentPath, () => writeManifest(agentPath, updated));

  // Said in DorkOS's own record too, where no edit of the file can clear it, and
  // taken back there only for a person (checked above) (DOR-3969).
  if (updated.readsOutsideText === true) declareAgent(existing.id, agentPath);
  else if (rawBody.readsOutsideText === false) clearAgentByPerson(existing.id, agentPath);

  // ADR-0043: sync to Mesh DB cache (best-effort).
  try {
    await meshCore?.syncFromDisk(agentPath);
  } catch {
    /* non-fatal */
  }

  if ('reportsTo' in rawBody) {
    recordReportsToChange(existing, existing.reportsTo ?? null, updated.reportsTo ?? null);
  }

  return withRegisteredNickname(updated, agentPath, meshCore);
}
