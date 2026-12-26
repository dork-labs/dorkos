/**
 * Turning an MCP server every agent gets on or off, or changing which agents it skips
 * (DOR-3213), as the person-only capability the mount serves on `PATCH /api/mcp-servers/{name}`
 * (DOR-4978, once a hand route).
 *
 * **The owner at the front door** (`http.callerBar: 'front-door'`, subject
 * `MCP servers for every agent`): `refuseFrontDoorChange`, answered `operator_only`, before the
 * input is read, on the REST path and on `/invoke`. Below the mount a call has no pass.
 *
 * **Try, then hold** (`stepUpHold.tryFirst`, `declarations/try-first.ts`). The store decides
 * inside its write queue whether a change lets more agents run the server, so the write is tried
 * as narrowing only; when the store refuses it for that reason, the call is held for "Confirm
 * it's you" (`holdForStepUp`, as the hand route held it) with the sheet built from the server as
 * it stands. The confirm writes in full, refusing a server that changed while the sheet was up
 * (`heldState`). Turning a server off and keeping an agent from it ask for nothing. With no owner
 * yet there is no password to ask for, so nothing is held.
 *
 * @module services/mesh/global-mcp/global-mcp-access-capability
 */
import { z } from 'zod';
import { GlobalMcpServerViewSchema } from '@dorkos/shared/global-mcp-schemas';

import {
  CapabilityToolError,
  defineCapability,
  HoldForConfirmation,
  sealHeldState,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import { globalMcpDepsOf, globalMcpStoreRefusal } from './global-mcp-capability-support.js';
import { GLOBAL_MCP_STORE } from './global-mcp-refusals.js';
import {
  agentLabel,
  boundServerInput,
  serverNotes,
  serverReason,
  serverWarnings,
  whoGetsIt,
  type ServerChange,
} from './global-mcp-sheet.js';
import { GlobalMcpWidensError, type GlobalMcpServerShape } from './global-mcp-store.js';

/** Why these doors are closed to agents, for the catalog. */
const PERSON_ONLY_NOTE =
  'a person’s MCP servers for every agent; agents manage their own with mcp.*';

/**
 * The server a path names, and what to change on it. The path's `{name}` is `server` here, so a
 * `name` in the body is one more field the strict schema refuses, as the hand route refused it.
 */
const AccessInputSchema = z
  .object({
    server: z.string().min(1).max(200).describe('The server.'),
    enabled: z.boolean().optional().describe('Whether every agent may run it.'),
    excludedAgents: z
      .array(z.string().min(1))
      .max(500)
      .optional()
      .describe('The agents it skips, in full.'),
  })
  // Strict: a switch never changes what runs, so anything else is refused, not ignored.
  .strict()
  .refine((patch) => patch.enabled !== undefined || patch.excludedAgents !== undefined, {
    message: 'Nothing to change',
  });

type AccessInput = z.infer<typeof AccessInputSchema>;

/** The server as it stands and its fingerprint, or the store's refusal. */
function standing(deps: CapabilityDeps, name: string): [GlobalMcpServerShape, string] {
  const { store } = globalMcpDepsOf(deps);
  try {
    return [store.shapeOf(name), store.fingerprint(name)];
  } catch (err) {
    return globalMcpStoreRefusal(err);
  }
}

/**
 * The statement for a change that lets more agents run a server, from the server as it stands:
 * the hand route's `holdWidening`, word for word.
 */
function wideningStatement(deps: CapabilityDeps, { server: name, ...patch }: AccessInput) {
  const [before, expect] = standing(deps, name);
  const after = {
    ...before,
    enabled: patch.enabled ?? before.enabled,
    excludedAgents: patch.excludedAgents ?? before.excludedAgents,
  };
  const { agentNames } = globalMcpDepsOf(deps);
  const added = before.excludedAgents
    .filter((agentId) => !after.excludedAgents.includes(agentId))
    .map((agentId) => {
      const names = agentNames?.(agentId);
      return names && agentLabel(names);
    });
  const change: ServerChange = before.enabled ? 'let-more' : 'turn-on';
  return {
    target: name,
    input: { ...(boundServerInput(change, after) as object), expect },
    reason: serverReason(change, after, added),
    notes: [...serverNotes(after), whoGetsIt(after, change === 'turn-on' ? [] : added)],
    warnings: serverWarnings(after),
    heldState: expect,
  };
}

/** `mcp.set_global_server_access`: turn a server every agent gets on or off, or change who skips it. */
export const setGlobalServerAccessCapability = defineCapability({
  id: 'mcp.set_global_server_access',
  title: 'Turn an MCP server every agent gets on or off',
  description:
    'Turn a server every agent gets on or off, or change which agents it skips. A change that ' +
    'lets more agents run it waits until the owner confirms it’s them; turning it off or ' +
    'keeping an agent from it is immediate. Only the owner, at this computer.',
  tier: 'act',
  area: null,
  areaNote: PERSON_ONLY_NOTE,
  input: AccessInputSchema,
  output: GlobalMcpServerViewSchema,
  stepUpHold: {
    action: 'mcp-server.allow-global',
    // Every call tries first: only the store's write queue knows whether it widens.
    when: () => false,
    tryFirst: true,
    statement: wideningStatement,
  },
  surfaces: {
    http: {
      method: 'patch',
      path: '/api/mcp-servers/{name}',
      stability: 'stable',
      params: { name: 'server' },
      audience: 'person',
      callerBar: 'front-door',
      frontDoorSubject: 'MCP servers for every agent',
      stepUp: { kind: 'hold' },
      inputRefusal: { detail: 'Send enabled or excludedAgents.', issues: true },
    },
  },
  invoke: async (deps, { server: name, ...patch }, context) => {
    const { store, ownerExists } = globalMcpDepsOf(deps);
    try {
      if (!context.personConfirmedIt) {
        // Decided in the store's write queue, so no other write can change the answer.
        return await store.patch(name, patch, { narrowOnly: ownerExists() });
      }
      // The server as it is now must be the one the sheet showed; the store re-checks it.
      const expect = store.fingerprint(name);
      if (context.heldState === undefined || sealHeldState(expect) !== context.heldState) {
        throw new CapabilityToolError({
          code: 'GLOBAL_MCP_CHANGED',
          error: GLOBAL_MCP_STORE.changed,
        });
      }
      return await store.patch(name, patch, { expect });
    } catch (err) {
      if (err instanceof CapabilityToolError) throw err;
      if (err instanceof GlobalMcpWidensError) throw new HoldForConfirmation();
      return globalMcpStoreRefusal(err);
    }
  },
});
