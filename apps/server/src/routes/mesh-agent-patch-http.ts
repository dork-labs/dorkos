/**
 * The checks and the write behind `mesh.update_agent` (`PATCH /api/mesh/agents/{id}`, DOR-4978),
 * handed to the capability at boot as its {@link AgentUpdatePort}.
 *
 * @module routes/mesh-agent-patch-http
 */
import path from 'path';
import { ManifestUnreadableError, type MeshCore } from '@dorkos/mesh';
import { UpdateAgentRequestSchema } from '@dorkos/shared/mesh-schemas';
import { clearAgentByPerson, declareAgent } from '../services/core/turn-power/declared-readers.js';
import { recordMarkRefused } from '../services/core/turn-power/mark-record/mark-outcomes.js';
import { choseFullAutonomy } from '../services/core/turn-power/full-autonomy.js';
import { keptGateHolds } from '../services/core/turn-power/outsider-turn.js';
import { READS_OUTSIDE_TEXT_PERSON_ONLY } from '../services/core/operator/agent-updater.js';
import { withPersonRepin } from '../services/runtimes/claude-code/folder-settings/folder-config-consent.js';
import { setCreditsAllowedForAgent } from '../services/core/cloud/credits-defaults.js';
import { creditsAgentPatchRefusal } from '../services/core/cloud/credits-model-gate.js';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import { writeAgentManifest } from '../services/core/agent-observation/agent-execution-writes.js';
import {
  EXECUTION_NEEDS_APPROVAL_DETAIL,
  refuseAgentExecutionWrite,
} from '../services/core/operator/agent-execution.js';
import {
  namesBoundaries,
  refuseOutsiderAgentFiles,
} from '../services/core/operator/agent-file-inputs.js';
import { cloudLinkMark } from '../services/core/cloud/v1-client.js';
import { prepareAgentPatch } from '../services/mesh/agent-patch.js';
import {
  agentUpdateRefusal,
  type AgentUpdateCall,
  type AgentUpdatePort,
} from '../services/mesh/doors/agent-update-capability.js';
import { agentIsAsking } from '../services/mesh/doors/mesh-capability-deps.js';
import { meshRefusal } from '../services/mesh/doors/mesh-refusals.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/** Fields of a system agent nobody changes. */
const SYSTEM_PROTECTED_FIELDS = ['name', 'description', 'namespace', 'isSystem'] as const;

/** What a passed check leaves for the write. */
interface CheckedPatch {
  /** The body, now known to be an object. */
  readonly body: Record<string, unknown>;
  /** What to write, and what to record after it. */
  readonly patch: Exclude<ReturnType<typeof prepareAgentPatch>, { refusal: unknown }>;
  /** What the body says about reading outside text, if anything. */
  readonly readsOutsideText: boolean | undefined;
  /** Whether the owner is putting the agent on DorkOS credits. */
  readonly grantsCredits: boolean;
}

/**
 * Every check before the write, in order; throws the first refusal.
 *
 * @param call - The agent, the body as sent, and who is asking.
 */
async function checked({
  meshCore,
  id,
  patch: sent,
  request,
}: AgentUpdateCall): Promise<CheckedPatch> {
  // An agent's runtime, model, effort and account move every schedule that follows it, so an
  // agent changing them is sent to the tool that asks a person (DOR-2328).
  if (refuseAgentExecutionWrite(sent, () => request.clearsAgentBar)) {
    throw agentUpdateRefusal({
      status: 403,
      code: 'needs_approval',
      detail: EXECUTION_NEEDS_APPROVAL_DETAIL,
    });
  }
  // What an agent may do is never written here (spec `agent-permissions` D10): the permission
  // routes are the one way in, behind a person and with an audit event. Refused by name rather
  // than stripped by the schema, so the caller learns where to go instead of getting a 200 that
  // changed nothing.
  const refused = retiredPermissionFields(sent);
  if (refused.length > 0) {
    throw agentUpdateRefusal({
      status: 400,
      code: 'invalid_request',
      detail: 'Only a person changes permissions, on the Permissions page. Agents can ask.',
      extensions: { fields: refused },
    });
  }
  // A failure throws the `ZodError`, which the mount answers with its `issues`.
  const data = UpdateAgentRequestSchema.parse(sent);
  const body = sent as Record<string, unknown>;
  // Anyone may say an agent reads outside text; only a person takes it back (DOR-3969).
  if (data.readsOutsideText === false && !request.clearsAgentBar) {
    throw agentUpdateRefusal({
      status: 403,
      code: 'person_only',
      detail: READS_OUTSIDE_TEXT_PERSON_ONLY,
    });
  }
  const agent = meshCore.get(id);
  const blocked = agent?.isSystem ? SYSTEM_PROTECTED_FIELDS.filter((f) => f in body) : [];
  if (blocked.length > 0) {
    throw agentUpdateRefusal({
      status: 403,
      code: 'forbidden',
      detail: `A system agent’s ${blocked.join(', ')} can’t be changed.`,
    });
  }
  // Only the keys the caller sent, `null` as "clear", and a reports-to change
  // checked for loops (spec `heartbeats` §4.1): see `prepareAgentPatch`.
  const patch = prepareAgentPatch(meshCore, id, body, data);
  if ('refusal' in patch) {
    throw agentUpdateRefusal({
      status: 400,
      code: patch.refusal.code === 'REPORTS_TO_CYCLE' ? 'reports_to_cycle' : 'invalid_request',
      detail: patch.refusal.error,
    });
  }
  // An agent on DorkOS credits may be set only to a model credits serve on
  // its runtime's protocol, the same menu its Model row offers (DOR-2636).
  const modelRefusal = await creditsAgentPatchRefusal(
    id,
    patch.fields,
    Object.hasOwn(body, 'account'),
    agent
  );
  if (modelRefusal) {
    throw agentUpdateRefusal({ status: 400, code: 'invalid_request', detail: modelRefusal });
  }
  const grantsCredits = body.account === CREDITS_ACCOUNT_ID && request.accountOwner;
  if (grantsCredits) {
    if (!agent) throw meshRefusal('MESH_AGENT_NOT_FOUND');
    // The front-door bar every account change stands behind, in its words.
    if (!request.frontDoorOwner) {
      throw agentUpdateRefusal({
        status: 403,
        code: 'operator_only',
        detail: request.frontDoorElsewhere
          ? 'Change the DorkOS account on the computer DorkOS runs on.'
          : 'Only the owner can change the DorkOS account, in the app.',
      });
    }
  }
  return { body, patch, readsOutsideText: data.readsOutsideText, grantsCredits };
}

/** The agent changed between the person's confirmation and the write. */
const agentChanged = () =>
  agentUpdateRefusal({
    status: 412,
    code: 'precondition_failed',
    detail: 'The agent or its account link changed. Try again.',
  });

/** Check again, then write: a manifest on disk first, then the registry (ADR-0043). */
const write: AgentUpdatePort['write'] = async (call, unchanged) => {
  const { meshCore, id, request } = call;
  const { body, patch, readsOutsideText } = await checked(call);
  if (unchanged && !(await unchanged())) throw agentChanged();
  const home = meshCore.getProjectPath(id);
  // Through the observer of outside changes when it names the runtime, model
  // or effort, so this person's change is never reported as one (DOR-2337).
  const saveChange = () =>
    writeAgentManifest(body, home, async () => {
      if (unchanged && !(await unchanged())) throw agentChanged();
      return patch.recorded(await meshCore.update(id, patch.fields));
    });
  const namesAccount = Object.hasOwn(body, 'account');
  let updated;
  try {
    // A person's own account change moves the agent's folder settings pin
    // with it; anyone else's waits for a card on its next turn (DOR-3068).
    updated =
      home && namesAccount && request.clearsAgentBar
        ? await withPersonRepin(
            { agentId: id, home },
            'manifest',
            "changing an agent's account",
            saveChange
          )
        : await saveChange();
  } catch (err) {
    // Only this class: a file that is there but unreadable is refused, since a rebuild from the
    // registry's row would erase what only the file holds (DOR-486). Any other failure is a fault.
    if (!(err instanceof ManifestUnreadableError)) throw err;
    throw agentUpdateRefusal({
      status: 409,
      code: 'conflict',
      detail: 'This folder’s .dork/agent.json can’t be read. Fix or remove it, then try again.',
    });
  }
  if (!updated) return undefined;
  // DorkOS's own record, which no edit of the file clears: a person's `false`
  // (checked above) is the only way out (DOR-3969).
  if (readsOutsideText === true) declareAgent(id, home);
  if (readsOutsideText === false) clearAgentByPerson(id, home);
  // Only the owner of this DorkOS can put an agent on DorkOS credits
  // (ADR 261001-000811, DOR-2652). The file now says what was asked; the
  // consent lives in DorkOS config, recorded only for the owner, so an agent,
  // another signed-in account, or a cloned file naming credits on its own
  // spends nothing.
  if (namesAccount && request.accountOwner) {
    setCreditsAllowedForAgent(id, body.account === CREDITS_ACCOUNT_ID);
  }
  return updated;
};

/**
 * The permission fields a mesh agent PATCH names, which it refuses: the
 * `permissions` object, and the two retired fields that used to carry the same
 * answer, `enabledToolGroups` and `tierCeiling` (spec `agent-permissions` D13).
 * Refused by name rather than stripped, so a caller still sending one learns
 * where the setting went instead of hearing "done".
 *
 * @param body - The raw request body.
 * @returns The refused field paths, empty when the body names none.
 */
function retiredPermissionFields(body: unknown): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const record = body as Record<string, unknown>;
  return ['permissions', 'enabledToolGroups', 'tierCeiling'].filter((field) =>
    Object.hasOwn(record, field)
  );
}

/** Bind the target and execution settings to the exact manifest bytes the person saw. */
async function agentPatchRevision(meshCore: MeshCore, id: string): Promise<string> {
  const agent = meshCore.get(id);
  if (!agent) return 'missing-agent';
  const home = meshCore.getProjectPath(id);
  let manifest = 'missing-home';
  if (home) {
    try {
      manifest = createHash('sha256')
        .update(await readFile(path.join(home, '.dork', 'agent.json')))
        .digest('hex');
    } catch (error) {
      manifest = 'unreadable:' + ((error as NodeJS.ErrnoException).code ?? 'unknown');
    }
  }
  return createHash('sha256')
    .update(
      JSON.stringify({
        home: home ?? null,
        manifest,
        id: agent.id,
        name: agent.name,
        account: agent.account ?? null,
        runtime: agent.runtime,
        model: agent.model ?? null,
        effort: agent.effort ?? null,
        isSystem: agent.isSystem ?? false,
      })
    )
    .digest('hex');
}

/** The checks and the write, as boot hands them to the agent registry's doors. */
export const agentUpdatePort: AgentUpdatePort = {
  check: async (call) => ({ held: (await checked(call)).grantsCredits }),
  stateOf: async (meshCore, id) =>
    JSON.stringify([await agentPatchRevision(meshCore, id), cloudLinkMark()]),
  write,
  asksFirst: ({ sessionId, identity }) =>
    keptGateHolds(sessionId, identity?.agentPath) && !choseFullAutonomy(sessionId),
  recordNotShown: ({ sessionId, identity }) =>
    recordMarkRefused(
      { sessionId, agentPath: identity?.agentPath },
      'mesh.update_agent',
      'agent-files'
    ),
  refuseHeldWords: (patch, context) => {
    refuseOutsiderAgentFiles(patch, context);
    // NOPE.md and its switch ask a person on their own card, for every agent, as `update_agent` says.
    if (agentIsAsking(context) && namesBoundaries(patch)) {
      throw agentUpdateRefusal({
        status: 403,
        code: 'forbidden',
        detail: 'An agent can’t change this here. Ask the person with update_agent_boundaries.',
      });
    }
  },
};
