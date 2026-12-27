/**
 * The permission routes (spec `agent-permissions` D10): change one agent, trust a source, the
 * Outside text stops and the agents you made. The preset, the defaults and an Undo from the
 * history (D14) are writes on the capability mount
 * (`services/core/permissions/doors/permission-write-capabilities.ts`), and the default layer, one
 * agent's settings and level, and the history itself are reads there
 * (`services/core/permissions/agent-permission-views.ts`).
 *
 * ## Every mutating route proves a person
 *
 * The same two bars the approval decide route clears, and the mount's `decision-authority` bar
 * runs, reused rather than restated (`lib/http/decision-authority-bar.ts`), so "who counts as a
 * person" cannot mean one thing here and another there:
 *
 * 1. `resolveDecisionAuthority(readCallerAuthority(facts))` refuses any caller
 *    presenting `X-DorkOS-Agent` (resolved or not) and any caller holding an
 *    approval token.
 * 2. `requireOperatorCookieUnderLogin` — with login on, only a browser session
 *    counts, never a per-user API key (DOR-474).
 *
 * From the network a write may lower permissions but never raise them (DOR-3037,
 * `network-raise-guard.ts`). Anywhere else, a raise waits for the owner to confirm it's them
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
  OUTSIDE_TEXT_RANK,
  PatchAgentPermissionsBodySchema,
  SetAgentOutsideTextBodySchema,
  SetOutsideTextBodySchema,
} from '@dorkos/shared/permissions';
import type { ApiEnv } from '../http/api-chain.js';
import {
  problem,
  problemBody,
  readJsonBody,
  sendProblem,
  validationProblem,
} from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { honoRequestFacts } from '../http/request-facts.js';
import { assessDecisionAuthority } from '../lib/http/decision-authority-bar.js';
import { runFrontDoorWrite } from './front-door-step-up.js';
import { registerOwnerMadeRoutes } from './permissions-owner-made.js';
import type { LoginEnabledLookup } from '../services/core/approvals/index.js';
import { isFromNetwork } from '../services/core/auth/sessions/network-level.js';
import {
  agentPatchRaises,
  networkRaiseRefusal,
} from '../services/core/auth/sessions/network-raise-guard.js';
import {
  addTrustedSource,
  PermissionError,
  readAgentOutsideText,
  readOutsideTextOverview,
  removeTrustedSource,
  setAgentOutsideText,
  setEveryoneOutsideText,
  personWriter,
  type PermissionService,
  type PermissionWriter,
} from '../services/core/permissions/index.js';
import {
  outsideTextOffSheetWords,
  trustSheetWords,
} from '../services/core/permissions/confirm-words/trust-words.js';
import type { StepUpActionInput } from '../services/core/auth/step-up/step-up-holds.js';
import { PERMISSION_PROBLEM } from './permission-refusals.js';
import { decisionAuthorityOf } from '../services/core/capabilities/context/decision-authority-pass.js';
import { getUserById, readOwnerAccount } from '../services/core/auth/index.js';
import type { RequestUser } from '../services/core/auth/session-gate.js';
import { configManager } from '../services/core/config-manager.js';
import { resolveAnswererName } from '../services/identity/operator-profile.js';

/**
 * Whether the request came over the network, where a write may lower permissions but
 * never raise them (DOR-3037, `network-raise-guard.ts`).
 */
function fromNetwork(c: Context<ApiEnv>): boolean {
  return isFromNetwork(honoRequestFacts(c));
}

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
  const outcome = assessDecisionAuthority(facts, isLoginEnabled);
  if (!outcome.ok) return { refusal: sendProblem(c, outcome.problem) };
  return { writer: writerForPosture(outcome.posture, facts.user) };
}

/**
 * The permission writer for a caller that cleared the person bars: "Someone on
 * this computer" with login off, the signed-in account with it on. Shared with
 * the approval grant route, whose Always allow writes a permission too, and with the permission
 * writes on the capability mount (`permission-write-capabilities.ts`, wired at boot), so every
 * door records a person the same way.
 *
 * @param posture - The posture the person bars reported.
 * @param user - The user the session gate resolved, if any (only its id is read).
 */
export function writerForPosture(
  posture: 'local-trust' | 'signed-in-operator',
  user: Pick<RequestUser, 'userId'> | undefined
): PermissionWriter {
  if (posture === 'local-trust') return personWriter('local-trust');
  const owner = readOwnerAccount();
  const name =
    owner && user && owner.id === user.userId ? ownerLabel(owner.id) : (user?.userId ?? 'you');
  return personWriter('signed-in-operator', { id: user?.userId ?? 'unknown', name });
}

/**
 * The permission writer for a call the `decision-authority` bar let through, from the bar's own
 * pass (the mount's permission writes, `permission-write-capabilities.ts`, wired at boot).
 *
 * @param personBar - The handler's `context.personBar`.
 * @returns The writer, or `undefined` for anything but that bar's pass.
 */
export function writerForDecisionPass(personBar: unknown): PermissionWriter | undefined {
  const pass = decisionAuthorityOf(personBar);
  if (!pass) return undefined;
  return writerForPosture(
    pass.posture,
    pass.userId === undefined ? undefined : { userId: pass.userId }
  );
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
    held: Pick<
      StepUpActionInput,
      'target' | 'input' | 'reason' | 'auditReason' | 'notes' | 'warnings' | 'confirmLabel'
    >,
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

  // GET /api/permissions is `permissions.get`, and the preset, the defaults and an Undo are
  // `permissions.set_preset`, `permissions.set_defaults` and `permissions.undo_change`, on the
  // capability mount (DOR-4978).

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
        ...trustSheetWords(body.data.entry),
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

  // The "agents you made" writes (spec `fewer-asks` §7.3), behind the same bars.
  registerOwnerMadeRoutes(router, { person, fromNetwork, raiseOrRun, sendPermissionError });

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
    let turnsOff: boolean;
    try {
      const now = readAgentOutsideText(id);
      const next = body.data.stop ?? now.inherited;
      raises = OUTSIDE_TEXT_RANK[next] < OUTSIDE_TEXT_RANK[now.stop];
      turnsOff = next === 'off';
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
        ...(turnsOff
          ? outsideTextOffSheetWords(id)
          : { reason: 'Let this agent’s reads of outside text through without holding them.' }),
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
