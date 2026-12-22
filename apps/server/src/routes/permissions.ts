/**
 * The permission routes (spec `agent-permissions` D10): change the preset,
 * the defaults and one agent, and undo one change from the history (D14). The
 * default layer, one agent's settings and level, and the history itself are
 * read on the capability mount (`services/core/permissions/agent-permission-views.ts`).
 *
 * ## Every mutating route proves a person
 *
 * The same two bars the approval decide route clears, reused rather than
 * restated, so "who counts as a person" cannot mean one thing here and another
 * there:
 *
 * 1. `resolveDecisionAuthority(readCallerAuthority(facts))` refuses any caller
 *    presenting `X-DorkOS-Agent` (resolved or not) and any caller holding an
 *    approval token.
 * 2. `requireOperatorCookieUnderLogin` — with login on, only a browser session
 *    counts, never a per-user API key (DOR-474).
 *
 * From the network a write may lower permissions but never raise them, and an Undo is
 * refused (DOR-3037, `network-raise-guard.ts`). Anywhere else, a raise and an Undo
 * (which can put back a looser setting) wait for the owner to confirm it's them
 * (DOR-4355); lowering stays immediate.
 *
 * With login off the write is recorded as `local-trust` and labelled "Someone on
 * this computer", because DorkOS cannot tell the person at the keyboard from any
 * other program running as the same user. That is the same residual every
 * login-off operator route carries; turning login on closes it.
 *
 * @module routes/permissions
 */
import { Hono, type Context } from 'hono';
import {
  AddTrustedSourceBodySchema,
  AnswerOwnerMadePromptBodySchema,
  OUTSIDE_TEXT_RANK,
  PatchAgentPermissionsBodySchema,
  SetAgentOutsideTextBodySchema,
  SetOutsideTextBodySchema,
  PatchPermissionDefaultsBodySchema,
  SetOwnerMadeBodySchema,
  SetPermissionPresetBodySchema,
  UndoPermissionChangeBodySchema,
} from '@dorkos/shared/permissions';
import { readCallerAuthority, requireOperatorCookieUnderLogin } from '../lib/caller-authority.js';
import type { ApiEnv } from '../http/api-chain.js';
import {
  problem,
  problemBody,
  readJsonBody,
  sendProblem,
  validationProblem,
} from '@dorkos/http-kit';
import type { Problem, ProblemCode } from '@dorkos/shared/problem';
import { honoRequestFacts } from '../http/request-facts.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import {
  resolveDecisionAuthority,
  type LoginEnabledLookup,
} from '../services/core/approvals/index.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import { configManager } from '../services/core/config-manager.js';
import { isFromNetwork } from '../services/core/auth/sessions/network-level.js';
import {
  agentPatchRaises,
  defaultsPatchRaises,
  presetRaises,
  NETWORK_UNDO_REFUSAL,
  networkRaiseRefusal,
} from '../services/core/auth/sessions/network-raise-guard.js';
import { resolveAnswererName } from '../services/identity/operator-profile.js';
import type { RequestUser } from '../services/core/auth/session-gate.js';
import {
  addTrustedSource,
  answerOwnerMadePrompt,
  PermissionError,
  type PermissionErrorCode,
  personWriter,
  readAgentOutsideText,
  readOutsideTextOverview,
  removeTrustedSource,
  setAgentOutsideText,
  setEveryoneOutsideText,
  setOwnerMade,
  type PermissionService,
  type PermissionWriter,
} from '../services/core/permissions/index.js';

/**
 * Whether the request came over the network, where a write may lower permissions but
 * never raise them (DOR-3037, `network-raise-guard.ts`).
 */
function fromNetwork(c: Context<ApiEnv>): boolean {
  return isFromNetwork(honoRequestFacts(c));
}

/** The sentence every refused non-person caller reads. */
const ONLY_A_PERSON = 'Only a person can change permissions. Agents can ask the person.';

/**
 * Clear both person bars.
 *
 * @returns The writer to record, or the refusal to answer with.
 */
function requirePerson(
  c: Context<ApiEnv>,
  isLoginEnabled?: LoginEnabledLookup
): { writer: PermissionWriter } | { refusal: Response } {
  const facts = honoRequestFacts(c);
  const authority = resolveDecisionAuthority({
    ...readCallerAuthority(facts),
    ...(isLoginEnabled ? { loginEnabled: isLoginEnabled } : {}),
  });
  // An agent, the caller holding the approval token, or nobody signed in.
  if (!authority.allowed) {
    const code = authority.code === 'AUTH_REQUIRED' ? 'unauthenticated' : 'person_only';
    return { refusal: problem(c, code, { detail: ONLY_A_PERSON }) };
  }
  const cookie = requireOperatorCookieUnderLogin(facts, 'permissions', isLoginEnabled);
  if (cookie) return { refusal: problem(c, 'person_only', { detail: ONLY_A_PERSON }) };
  return { writer: writerForPosture(authority.posture, facts.user) };
}

/**
 * The permission writer for a caller that cleared the person bars: "Someone on
 * this computer" with login off, the signed-in account with it on. Shared with
 * the approval grant route, whose Always allow writes a permission too, so both
 * doors record a person the same way.
 *
 * @param posture - The posture the person bars reported.
 * @param user - The user the session gate resolved, if any.
 */
export function writerForPosture(
  posture: 'local-trust' | 'signed-in-operator',
  user: RequestUser | undefined
): PermissionWriter {
  if (posture === 'local-trust') return personWriter('local-trust');
  const owner = readOwnerAccount();
  const name =
    owner && user && owner.id === user.userId ? ownerLabel(owner.id) : (user?.userId ?? 'you');
  return personWriter('signed-in-operator', { id: user?.userId ?? 'unknown', name });
}

/**
 * What a permission's history calls the signed-in owner: the same name ladder
 * the roster uses, then their email. An account made since DOR-2964 has an empty
 * name, and an older one may carry its email as the name, so the raw column
 * would print "You (signed in as )" or a name that is only an address.
 *
 * @param ownerId - The owner account's id.
 */
function ownerLabel(ownerId: string): string {
  const account = getUserById(ownerId);
  return (
    resolveAnswererName({
      account: () => account,
      configDisplayName: () => configManager.get('profile')?.displayName ?? null,
    }) ??
    account?.email ??
    'you'
  );
}

/**
 * The problem code and fixed sentence for each refusal of the permission
 * service. The service's own sentences name the caller's input, so they stay
 * with the MCP tools and the log.
 */
const PERMISSION_PROBLEM: Record<PermissionErrorCode, { code: ProblemCode; detail: string }> = {
  UNKNOWN_AREA: { code: 'invalid_request', detail: 'There’s no permission area by that name.' },
  INVALID_STATE: { code: 'invalid_request', detail: 'Choose Allowed, Ask or Blocked.' },
  FLOOR_NEVER_ALLOWED: {
    code: 'invalid_request',
    detail: 'Safety limits and Reach & secrets are never Allowed. Choose Ask or Blocked.',
  },
  UNKNOWN_ACTION: { code: 'invalid_request', detail: 'There’s no action by that name.' },
  ACTION_HAS_NO_AREA: {
    code: 'invalid_request',
    detail: 'That action is always allowed, so it has no permission to set.',
  },
  ALWAYS_ASKS: {
    code: 'invalid_request',
    detail: 'That action always shows its changes first. Choose Ask or Blocked.',
  },
  INVALID_STOP: { code: 'invalid_request', detail: 'That isn’t a Files & commands stop.' },
  UNKNOWN_AGENT: { code: 'agent_not_found', detail: 'No agent with that id.' },
  UNKNOWN_EVENT: { code: 'not_found', detail: 'That change isn’t in the history.' },
  NOT_UNDOABLE: {
    code: 'conflict',
    detail: 'This change can’t be undone. Change the setting instead.',
  },
  PERMISSIONS_CHANGED: {
    code: 'precondition_failed',
    detail: 'Permissions changed while you were choosing. Look again, then choose.',
  },
  // With `conflicts`: what changed since, so the person can set it back anyway.
  UNDO_CONFLICT: {
    code: 'precondition_failed',
    detail: 'This has changed since. Set it back anyway?',
  },
  UNKNOWN_TRUSTED_SOURCE: { code: 'not_found', detail: 'That source isn’t on the trusted list.' },
  TRUSTED_SOURCE_NEVER_MATCHES: {
    code: 'invalid_request',
    detail: 'A path only narrows github.com, gitlab.com or bitbucket.org. Trust the host instead.',
  },
  TRUSTED_SOURCE_NOT_YET: {
    code: 'invalid_request',
    detail: 'An MCP server can’t be trusted yet. Trust a connected account, a host or a folder.',
  },
  TOO_MANY_TRUSTED_SOURCES: {
    code: 'conflict',
    detail: 'The trusted list is full. Remove a source first.',
  },
  OWNER_MADE_LOCKED: {
    code: 'conflict',
    detail: 'DorkBot is DorkOS’s own agent, so it always counts as yours.',
  },
  OWNER_MADE_UNAVAILABLE: {
    code: 'temporarily_unavailable',
    detail: 'Which agents you made can’t be saved right now. Try again soon.',
  },
};

/**
 * The problem document for a refusal of the permission service. Shared with
 * the approval grant route, whose Always allow writes a permission too.
 *
 * @param err - The refusal.
 * @returns The problem document, with any `conflicts` the refusal carries.
 */
export function permissionProblemBody(err: PermissionError): Problem {
  const { code, detail } = PERMISSION_PROBLEM[err.code];
  return problemBody(code, { detail, ...(err.details ? { extensions: err.details } : {}) });
}

/** Answer a service refusal, or rethrow anything else. */
function sendPermissionError(c: Context<ApiEnv>, err: unknown): Response {
  if (err instanceof PermissionError) return sendProblem(c, permissionProblemBody(err));
  throw err;
}

/** What the permission routes read. */
export interface PermissionsRouterDeps {
  /** The one owner of every permission write. */
  permissions: PermissionService;
  /** In tests, a login-state lookup; the live config otherwise. */
  isLoginEnabled?: LoginEnabledLookup;
}

/**
 * The permission routes, to mount at `/api`. Only these concrete paths are
 * registered, so the group answers nothing else under `/api`.
 *
 * @param deps - See {@link PermissionsRouterDeps}.
 * @returns The routes serving `/permissions*` (the trusted sources' add and remove among them) and
 *   `PATCH /agents/:agentId/permissions`; one agent's reads and the history are capabilities (`services/core/permissions/agent-permission-views.ts`).
 */
export function createPermissionsRoutes(deps: PermissionsRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const { permissions, isLoginEnabled } = deps;
  const person = (c: Context<ApiEnv>) => requirePerson(c, isLoginEnabled);
  /** A raise waits for the owner to confirm; anything else runs now. */
  const raiseOrRun = (
    c: Context<ApiEnv>,
    raises: boolean,
    held: { target: string; input: unknown; reason: string },
    run: () => Promise<Response>
  ): Promise<Response> =>
    raises
      ? runFrontDoorWrite(c, {
          kind: 'permissions.raise',
          ...held,
          subject: 'what agents may do',
          run,
        })
      : run();

  // GET /api/permissions is `permissions.get` on the capability mount (DOR-4978).

  router.put('/permissions/preset', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = SetPermissionPresetBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const now = await permissions.getOverview();
    const raises = presetRaises(body.data.preset, body.data.applyToAgents, now);
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        // The direction was judged against `now`; a move made meanwhile is refused (409).
        const changes = await permissions.setPreset(
          { ...body.data, expect: { preset: now.preset, defaults: now.defaults } },
          caller.writer
        );
        return c.json({ changes, permissions: await permissions.getOverview() });
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      raises,
      { target: 'preset', input: body.data, reason: 'Raise what every agent may do.' },
      run
    );
  });

  router.patch('/permissions/defaults', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = PatchPermissionDefaultsBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const raises = defaultsPatchRaises(body.data, await permissions.getOverview());
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        const changes = await permissions.setDefaults(body.data, caller.writer);
        return c.json({ changes, permissions: await permissions.getOverview() });
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      raises,
      { target: 'defaults', input: body.data, reason: 'Raise what agents may do by default.' },
      run
    );
  });

  // Undo one recorded change: a new change, audited like any other. A key
  // that changed since is a conflict the person decides on (409, then `force`).
  router.post('/permissions/history/:eventId/reversal', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    // An empty POST reads as `{}`, as Express 5's undefined `req.body` did: a plain Undo.
    const body = UndoPermissionChangeBodySchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    if (!body.success) return validationProblem(c, body.error);
    // An Undo can put back a looser setting, and which way it goes is only
    // known once it runs, so from the network it is refused (DOR-3037).
    if (fromNetwork(c)) return problem(c, 'not_from_network', { detail: NETWORK_UNDO_REFUSAL });
    const eventId = c.req.param('eventId');
    const run = async () => {
      try {
        return c.json(await permissions.undo(eventId, body.data, caller.writer));
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      true,
      { target: eventId, input: body.data, reason: 'Undo a change to what agents may do.' },
      run
    );
  });

  // Trust a source (spec `fewer-asks` §7.2): a read from it stops marking a turn, which loosens
  // what holds an agent, so it is a raise. Removing one tightens, and answers at once.
  router.post('/permissions/trusted-sources', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = AddTrustedSourceBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    if (fromNetwork(c)) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        return c.json(await addTrustedSource(body.data.entry, caller.writer, body.data.surface));
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      true,
      {
        target: 'trusted-sources',
        input: body.data,
        reason: 'Trust a source, so reading it no longer marks a turn.',
      },
      run
    );
  });

  router.delete('/permissions/trusted-sources/:entryId', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    try {
      return c.json(await removeTrustedSource(c.req.param('entryId'), caller.writer));
    } catch (err) {
      return sendPermissionError(c, err);
    }
  });

  // GET /api/permissions/owner-made is `permissions.list_owner_made` on the capability mount.

  // "I made this agent" gives it the owner's global choices (the Outside text switch, trusted
  // sources), so marking is a raise: refused from the network, and confirmed first. "I didn't"
  // tightens, and answers at once.
  router.put('/agents/:agentId/owner-made', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = SetOwnerMadeBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    if (fromNetwork(c) && body.data.made) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const id = c.req.param('agentId');
    const run = async () => {
      try {
        return c.json(await setOwnerMade(id, body.data.made, caller.writer, body.data.surface));
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      body.data.made,
      { target: id, input: body.data, reason: 'Mark an agent as one you made.' },
      run
    );
  });

  // The one-time question after the update: which of these agents did you make?
  router.post('/permissions/owner-made/answer', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = AnswerOwnerMadePromptBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const raises = body.data.answer === 'confirmed' && body.data.agentIds.length > 0;
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        return c.json(
          await answerOwnerMadePrompt(body.data.answer, body.data.agentIds, caller.writer)
        );
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      raises,
      { target: 'owner-made', input: body.data, reason: 'Mark agents as ones you made.' },
      run
    );
  });

  // Outside text for everyone (spec `fewer-asks` §7.1): a looser stop lets reads through
  // unmarked, so it is a raise, refused from the network and confirmed first. A stricter one
  // answers at once.
  router.put('/permissions/outside-text', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = SetOutsideTextBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const raises =
      OUTSIDE_TEXT_RANK[body.data.stop] < OUTSIDE_TEXT_RANK[readOutsideTextOverview().stop];
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () =>
      c.json(await setEveryoneOutsideText(body.data.stop, caller.writer, body.data.surface));
    return raiseOrRun(
      c,
      raises,
      {
        target: 'outside-text',
        input: body.data,
        reason: 'Let agents’ reads of outside text through without holding them.',
      },
      run
    );
  });

  // One agent's Outside text (spec `fewer-asks` §7.1, §7.3): judged against the stop it follows
  // now, so a reset that would inherit a looser stop is a raise too.
  router.put('/agents/:agentId/permissions/outside-text', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = SetAgentOutsideTextBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const id = c.req.param('agentId');
    let raises: boolean;
    try {
      const now = readAgentOutsideText(id);
      raises = OUTSIDE_TEXT_RANK[body.data.stop ?? now.inherited] < OUTSIDE_TEXT_RANK[now.stop];
    } catch (err) {
      return sendPermissionError(c, err);
    }
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        return c.json(
          await setAgentOutsideText(id, body.data.stop, caller.writer, body.data.surface)
        );
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      raises,
      {
        target: id,
        input: body.data,
        reason: 'Let this agent’s reads of outside text through without holding them.',
      },
      run
    );
  });

  router.patch('/agents/:agentId/permissions', async (c) => {
    const caller = person(c);
    if ('refusal' in caller) return caller.refusal;
    const body = PatchAgentPermissionsBodySchema.safeParse(readJsonBody(c));
    if (!body.success) return validationProblem(c, body.error);
    const id = c.req.param('agentId');
    let raises: boolean;
    try {
      raises = agentPatchRaises(body.data, await permissions.getAgent(id));
    } catch (err) {
      return sendPermissionError(c, err);
    }
    if (fromNetwork(c) && raises) {
      return problem(c, 'not_from_network', { detail: networkRaiseRefusal().error });
    }
    const run = async () => {
      try {
        const changes = await permissions.setAgent(id, body.data, caller.writer);
        return c.json({ changes, permissions: await permissions.getAgent(id) });
      } catch (err) {
        return sendPermissionError(c, err);
      }
    };
    return raiseOrRun(
      c,
      raises,
      { target: id, input: body.data, reason: 'Raise what this agent may do.' },
      run
    );
  });

  return router;
}
