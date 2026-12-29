/**
 * Changing an agent's details by its id, as the capability the mount serves on
 * `PATCH /api/mesh/agents/{id}` (DOR-4978): `mesh.update_agent`, with the body, order, answers and
 * "Confirm it's you" hold the hand route had.
 *
 * Its own id, not `operator.update_agent`: that is the agents' MCP tool, and an `http.stepUp` hold
 * has no MCP surface. An agent may call this one too, for the same preferences:
 *
 * - **Never here:** permissions, for anyone (named in the refusal's `fields`); an agent's runtime,
 *   model, effort and account from anyone but a person (`update_agent_execution` asks one); and
 *   taking back "reads outside text", which only a person does.
 * - **In a marked turn** below Full an agent's call asks first, as `update_agent` does
 *   (`marked-turn-holds.ts`; at Full it runs, with one Activity line), and the words an agent runs on are refused by that tool's own rule.
 *   A change it may not make is refused before any card, and the card shows every new value.
 *   NOPE.md's switch is refused to every agent: `update_agent_boundaries` asks a person.
 * - **A program's key** needs Full autonomy (`key-writes.ts`), as on the hand route.
 * - **A device on your network** is refused before any of these, by the central network list.
 *
 * **Putting an agent on DorkOS credits is held** when the owner asks, and only then: a lasting
 * consent to spend. With no owner account yet it runs at once, at this computer. The hold reads who is calling, so it stands behind no caller bar: the confirm
 * must still come from the owner (`http.stepUp.recheck`) at the front door. It is bound to the
 * agent's file and the account link as the owner saw them.
 *
 * The checks and the write are the hand route's own code, handed over at boot as
 * {@link AgentUpdatePort} (`routes/mesh-agent-patch-http.ts`).
 *
 * @module services/mesh/doors/agent-update-capability
 */
import { z } from 'zod';
import type { MeshCore } from '@dorkos/mesh';
import { APPROVAL_DETAIL_STORED_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import {
  AgentManifestSchema,
  UpdateAgentRequestSchema,
  type AgentManifest,
  type UpdateAgentRequest,
} from '@dorkos/shared/mesh-schemas';

import {
  CapabilityToolError,
  defineCapability,
  sealHeldState,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
} from '../../core/capabilities/index.js';
import { agentIsAsking, MESH_AGENT_PARAM, meshOf } from './mesh-capability-deps.js';
import { forReader } from './mesh-read-capabilities.js';
import { meshRefusal } from './mesh-refusals.js';

/** The tool code of every refusal the update words itself. */
const AGENT_UPDATE_REFUSED = 'MESH_AGENT_UPDATE_REFUSED';

/** One refusal of the update, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([z.literal(400), z.literal(403), z.literal(409), z.literal(412)]),
    code: z.enum([
      'invalid_request',
      'reports_to_cycle',
      'needs_approval',
      'person_only',
      'operator_only',
      'forbidden',
      'conflict',
      'precondition_failed',
    ]),
    detail: z.string().min(1).max(1000),
    extensions: z
      .object({ fields: z.array(z.string().max(200)).max(20) })
      .strict()
      .optional(),
  }),
});

/** One refusal of the update: its status, code and sentence. */
export type AgentUpdateProblem = z.infer<typeof RefusalSchema>['problem'];

/**
 * A refusal of the update in its own words, as the port throws it.
 *
 * @param problem - The status, code and sentence the caller reads.
 */
export function agentUpdateRefusal(problem: AgentUpdateProblem): CapabilityToolError {
  return new CapabilityToolError({ code: AGENT_UPDATE_REFUSED, error: problem.detail, problem });
}

/** Who is asking, as the mount worked it out; never a header. */
type RequestFacts = NonNullable<CapabilityHandlerContext['request']>;

/** One change to one agent. */
export interface AgentUpdateCall {
  /** The registry the agent is in. */
  readonly meshCore: MeshCore;
  /** The agent's id. */
  readonly id: string;
  /** The body as sent, any shape. */
  readonly patch: unknown;
  /** Who is asking: on a confirm, the confirming request. */
  readonly request: RequestFacts;
}

/** The hand route's own checks and write, handed over at boot. */
export interface AgentUpdatePort {
  /**
   * Every check before the write, in the hand route's order. Throws the refusal; a body that
   * fails its schema throws its `ZodError`. Answers whether the call puts the agent on credits as
   * the owner, which is what is held.
   */
  check(call: AgentUpdateCall): Promise<{ readonly held: boolean }>;
  /** The agent's file and the account link as they stand. Only ever sealed. */
  stateOf(meshCore: MeshCore, id: string): Promise<string>;
  /**
   * Check again, then write. `unchanged` is asked right before the write, for a call that was
   * confirmed. `undefined` when no agent has that id.
   */
  write(
    call: AgentUpdateCall,
    unchanged: (() => Promise<boolean>) | undefined
  ): Promise<AgentManifest | undefined>;
  /** Whether this agent's change waits on a card first: its turn is marked, in a chat below Full. */
  asksFirst(context: CapabilityInvocationContext): boolean;
  /** Record a change refused only because its card could not show it whole. */
  recordNotShown(context: CapabilityInvocationContext): void;
  /** Refuse an agent's rewrite of the words an agent runs on, by the `update_agent` tool's rules. */
  refuseHeldWords(patch: unknown, context: CapabilityInvocationContext): void;
}

/** The port, or a fault: the mesh doors are composed with it. */
function portOf(deps: CapabilityDeps): AgentUpdatePort {
  return meshOf(deps).agentUpdate;
}

/** One call for the port; refused below the mount, where nobody worked out who is asking. */
function callOf(
  deps: CapabilityDeps,
  input: { agentId: string; patch?: unknown },
  request: RequestFacts | undefined
): AgentUpdateCall {
  if (!request) throw meshRefusal('MESH_AGENT_UPDATE_NEEDS_REQUEST');
  return { meshCore: meshOf(deps).meshCore, id: input.agentId, patch: input.patch, request };
}

/**
 * The fields of a patch the schema reads, in its order, each as it would be saved (its defaults
 * filled in); a caller's made-up names never count.
 */
function namedFields(input: unknown): [string, unknown][] {
  const { patch } = input as { patch?: unknown };
  if (typeof patch !== 'object' || patch === null) return [];
  const read = UpdateAgentRequestSchema.safeParse(patch);
  const saved = (read.success ? read.data : patch) as Record<string, unknown>;
  return Object.keys(UpdateAgentRequestSchema.shape)
    .filter((field) => Object.hasOwn(patch, field))
    .map((field) => [field, saved[field]]);
}

/** What the card calls each field: the words on the agent's profile, or a plain label. */
const FIELD_WORDS: Record<keyof UpdateAgentRequest, string> = {
  name: 'Handle',
  displayName: 'Display name',
  description: 'Description',
  runtime: 'Runs on',
  capabilities: 'Capabilities',
  behavior: 'Reply settings',
  namespace: 'Messaging group',
  persona: 'Persona',
  personaEnabled: 'Uses its persona',
  traits: 'Personality',
  conventions: 'Instruction files',
  color: 'Color',
  icon: 'Icon',
  model: 'Model',
  effort: 'Effort',
  account: 'Account',
  reportsTo: 'Reports to',
  readsOutsideText: 'Reads outside text',
};

/** The card's words for a field the update takes. */
const wordsFor = (field: string): string => FIELD_WORDS[field as keyof UpdateAgentRequest];

/** What the card's sentence reads: the agent, and which fields change. */
function cardView(input: unknown): Record<string, unknown> {
  const { agentId } = input as { agentId?: unknown };
  const fields = namedFields(input).map(([field]) => wordsFor(field));
  return { agentId, changes: fields.join(', ') || 'nothing' };
}

/**
 * A character a person would not see: a control or formatting one, one drawn as nothing (a
 * variation selector, a filler), or the blank braille cell. An emoji's own style mark (U+FE0F
 * right after it) is left as it is.
 */
const UNSEEN =
  /(?!(?<=\p{Extended_Pictographic})\uFE0F)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;

/** A run of code long enough that a stored card hides it (`redactSecretsInText`). */
const LONG_CODE = /[0-9a-f]{32,}/gi;

/** What a line says after a value whose long code is shown in groups. */
const IN_GROUPS = ' (DorkOS split the long code into groups of 8. Those spaces won’t be saved.)';

/** What a line says after a value with an {@link UNSEEN} character in it. */
const AS_CODES = ' (hidden characters are shown as codes like \\u{200b})';

/**
 * A new value as the card shows it, every character of it: an {@link UNSEEN} one is written as
 * its code, such as `\u{200b}`, and a long code is split into groups of 8. DorkOS's notes on
 * both come after the closing quote, where no value can write.
 */
function shownValue(value: unknown): string {
  if (value === null) return 'cleared';
  const quoted = JSON.stringify(value) ?? 'not set';
  const written = quoted.replace(UNSEEN, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);
  const grouped = written.replace(LONG_CODE, (code) => code.match(/.{1,8}/g)!.join(' '));
  return grouped + (written === quoted ? '' : AS_CODES) + (grouped === written ? '' : IN_GROUPS);
}

/** Who an account id names right now: an agent by its own name, or this DorkOS's owner. */
export type ManagerNames = (id: string) => { agent: string } | 'owner' | undefined;

let managerNames: ManagerNames | undefined;

/**
 * Wire the lookup that puts a name on the card's "Reports to" line. Until it runs the line shows
 * the id and says DorkOS couldn't look up the name.
 *
 * @param names - The lookup, or `undefined` to drop it (tests).
 */
export function initManagerNames(names: ManagerNames | undefined): void {
  managerNames = names;
}

/** The new manager as the card shows it: the name first, and the id to check it by. */
function shownManager(value: unknown): string {
  if (value === null) return 'its default manager again';
  const id = shownValue(value);
  let named: ReturnType<ManagerNames>;
  try {
    named = typeof value === 'string' ? managerNames?.(value) : undefined;
  } catch {
    // A lookup that is down never costs the person their card.
    named = undefined;
  }
  if (!named) return `${id} (DorkOS couldn’t look up the name)`;
  return `${named === 'owner' ? 'the owner of this DorkOS' : shownValue(named.agent)} (id ${id})`;
}

/** The card's lines: each field, and its new value. */
function cardLines(input: unknown): { field: string; line: string }[] {
  return namedFields(input).map(([field, value]) => ({
    field,
    line: `${wordsFor(field)}: ${field === 'reportsTo' ? shownManager(value) : shownValue(value)}`,
  }));
}

/**
 * The card's detail: each field with its new value, so nobody says yes to words they can't see.
 * Only the person reads it (`PEOPLE_ONLY_DETAIL` in `approvals/approval-card.ts`).
 */
function cardDetail(input: unknown): string | undefined {
  const lines = cardLines(input).map(({ line }) => line);
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/** The most a card's detail holds, clear of the store's own cut and its redaction markers. */
const CARD_DETAIL_MAX = APPROVAL_DETAIL_STORED_MAX_LENGTH - 1_000;

/**
 * Refuse, before a card is raised, an agent's change that a yes could not save, or that is too
 * long for the card to show whole. Any other call is checked as it runs.
 */
async function refuseBeforeCard(
  deps: CapabilityDeps,
  input: { agentId: string; patch?: unknown },
  context: CapabilityInvocationContext
): Promise<void> {
  // With no agent registry the call itself answers that.
  if (!agentIsAsking(context) || !deps.meshDeps) return;
  const port = portOf(deps);
  if (!port.asksFirst(context)) return;
  port.refuseHeldWords(input.patch, context);
  await port.check(callOf(deps, input, context.request));
  if ((cardDetail(input)?.length ?? 0) > CARD_DETAIL_MAX) {
    const longest = cardLines(input).reduce((a, b) => (b.line.length > a.line.length ? b : a));
    port.recordNotShown(context);
    throw agentUpdateRefusal({
      status: 400,
      code: 'invalid_request',
      detail:
        `This change is too long for one approval card, and \`${longest.field}\` is the longest ` +
        'part. Shorten it, or send it on its own.',
    });
  }
}

/** `mesh.update_agent`: change an agent's details. */
export const meshUpdateAgentCapability = defineCapability({
  id: 'mesh.update_agent',
  title: 'Change an agent’s details',
  description:
    'Changes the fields sent and leaves the rest; `null` clears `color`, `icon`, `model`, ' +
    '`effort`, `account` and `reportsTo`. An agent may not change a runtime, model, effort or ' +
    'account here (`needs_approval`). Permissions have their own routes (`400`, with `fields`). ' +
    'The owner putting an agent on DorkOS credits confirms it’s them first (`428`). Answers the ' +
    'agent as it now stands; another agent reads it without its private fields.',
  tier: 'act',
  area: null,
  areaNote: 'its own rules decide per field; in a marked turn it asks as `update_agent` does',
  approvalDisplayFields: ['agentId', 'changes'],
  approvalView: cardView,
  approvalViewDetail: cardDetail,
  // The card names the agent, not its id.
  approvalSubject: { field: 'agentId', kind: 'agent' },
  input: z.object({
    agentId: z.string().min(1).describe('The Mesh id of the agent.'),
    // As sent: which fields were named decides who may send them, before the schema reads them.
    patch: z.unknown().optional().describe('The fields to change.'),
  }),
  httpBody: UpdateAgentRequestSchema,
  output: AgentManifestSchema.partial({ mcpServers: true, workspace: true }),
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/mesh/agents/{id}',
      stability: 'stable',
      params: MESH_AGENT_PARAM,
      bodyField: 'patch',
      stepUp: { kind: 'hold', recheck: 'account-owner' },
      callerFacts: ['goesOnWithoutSheet'],
      accountOwnerCopy: {
        personOnly: 'Only the owner can change this account.',
        ownerOnly: 'Only the owner can change this account.',
      },
    },
  },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: a field failed its check, or has its own route (`fields`); ' +
        '`reports_to_cycle`: the agents would report to each other.',
      rebuilds: {
        [AGENT_UPDATE_REFUSED]: (payload) => {
          const read = RefusalSchema.safeParse(payload);
          return read.success ? read.data.problem : undefined;
        },
      },
    },
    403: {
      description:
        '`needs_approval`, `person_only`, `operator_only`, `forbidden`: this caller may not ' +
        'change that field.',
      says: {
        OUTSIDER_HELD: {
          code: 'forbidden',
          detail: 'This turn can’t change what an agent is told. A person can, in the app.',
        },
      },
    },
    404: { description: '`not_found`: no agent with that id.' },
    409: { description: '`conflict`: the agent’s file can’t be read, so nothing was written.' },
    412: { description: '`precondition_failed`: the agent or its account link changed.' },
  },
  refuseEarly: refuseBeforeCard,
  stepUpHold: {
    action: 'cloud.credits',
    readsRequest: true,
    // With no owner yet there is no password to ask for, so the change runs at once.
    when: async (input, deps, { request }) =>
      (await portOf(deps).check(callOf(deps, input, request))).held &&
      request?.callerFacts?.goesOnWithoutSheet !== true,
    statement: async (deps, input, { request }) => {
      const { meshCore, id, patch } = callOf(deps, input, request);
      return {
        target: `agent:${id}`,
        input: { id, body: UpdateAgentRequestSchema.parse(patch) },
        reason: 'Use DorkOS credits for this agent.',
        heldState: await portOf(deps).stateOf(meshCore, id),
      };
    },
  },
  invoke: async (deps, input, context) => {
    const call = callOf(deps, input, context.request);
    const port = portOf(deps);
    port.refuseHeldWords(call.patch, context);
    const { heldState } = context;
    const updated = await port.write(
      call,
      heldState === undefined
        ? undefined
        : async () => sealHeldState(await port.stateOf(call.meshCore, call.id)) === heldState
    );
    if (!updated) throw meshRefusal('MESH_AGENT_NOT_FOUND');
    return (await forReader(meshOf(deps), context))(updated);
  },
});
