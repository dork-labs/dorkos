/**
 * Run one capability for one HTTP request, and answer with its result or its
 * refusal (ADR 261123-170830).
 *
 * Every HTTP door onto a capability comes through here: the generic invoke
 * endpoint (`POST /api/capabilities/{id}/invoke`, `routes/capabilities-invoke.ts`)
 * and each capability's own REST path (`capability-http.ts`). So a
 * caller meets the same gate, the same network rule, the same approval header and
 * the same statuses whichever door it used.
 *
 * ## What it answers
 *
 * | Outcome | Status |
 * | --- | --- |
 * | The capability ran | the route's success status (`200` unless declared), or the declared one its handler picked (`http.successes`) |
 * | A person must approve first | `202`, the approval payload (not an error) |
 * | Its experiment is off (`http.experiment`), or a declared precheck refused (`http.precheck`): a part of DorkOS not started, spaces off, a hub | the `/api` 404, or its problem (`503`, `404`, `409`), first |
 * | The caller may not read the chat it names (`http.sessionReadGuard`) | the chat routes' `404`, `session_not_found` |
 * | Its own rate limit is spent (`http.rateLimit`) | `429` problem, `rate_limited` |
 * | A caller signed in as nobody where the gate asks for a sign-in (`http.signInFirst`) | the session gate's `401` |
 * | A caller that is not a person called a person-only capability (`http.audience: 'person'`) | `403` problem, `person_only` (from `registry.invoke`) |
 * | An agent asked a person's capability whose card port takes it (`ports.agentCards`) | `428` card, or its refusal |
 * | The account-decision bar refused (`http.callerBar: 'account-decision'`) | its `403`/`401` problem, before the input is read |
 * | The person bar refused (`http.callerBar: 'person'`, `'this-computer'` and then not here, or `'account-owner'` in its own words) | its `403` problem, before the input is read |
 * | The place bar refused (`http.callerBar: 'place'`) | `403` problem, `operator_only`, before the input is read |
 * | The chat-turn bar refused (`http.callerBar: 'chat-turn'`, run in `registry.invoke`) | `403` problem, `chat_token_required`, before the input is read |
 * | The program bar refused (`http.callerBar: 'program'`, run in `registry.invoke`) | `403` problem, `program_key_required`, before the input is read |
 * | A connector bar refused (`connector-program`, `connector-requester`) | its `403`/`401` problem, before the input is read |
 * | The gate refused for good | `403` problem, {@link gateRefusalProblem} |
 * | A network sign-in asked for an `act` or `destructive` one that declares no network mode (`network`), or by id one on `NETWORK_BY_PATH_ONLY` | `403` problem, `not_from_network` |
 * | A network sign-in that doesn't prove the owner asked for a `lowers-power` one behind the account-decision bar | `403` problem, `not_from_network` |
 * | Its own path was sent a query field it does not read (`http.refuseUnknownQuery`) | the same `400` as the next row, before the body is read |
 * | The input failed the capability's schema | `400` problem, `invalid_request` |
 * | The capability refused (`CapabilityToolError`) | problem, {@link toolRefusalProblem} |
 * | The caller's room author refused when the handler read it (`context.roomAuthor`) | the room routes' own problem, whatever the handler did next |
 * | The room routes' caller refused (`http.roomCaller`), or its handler threw what no row above answers | the room routes' own problem |
 * | Unknown id; a stopped extension's tool, or still starting; anything else | `404`, `503`, `500` problem |
 *
 * Every refusal is a problem document (ADR 261123-170831) whose `detail` is a
 * fixed sentence: never an exception's text, a path or a handler's own words.
 *
 * @module routes/capability-dispatch
 */
import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import {
  EXTENSION_TOOL_UNAVAILABLE_MESSAGE,
  isExtensionCapabilityId,
  barStandsInForPerson,
  decisionNetworkSentence,
  type HttpPrecheck,
  type HttpSuccessStatus,
  type HttpSurface,
} from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';

import {
  APPROVAL_TOKEN_HEADER,
  CapabilityGateRefusal,
  CapabilityToolError,
  ConfirmFirstRequired,
  StepUpRequired,
  personCaller,
  type CapabilityRegistry,
  type CapabilityRequestFacts,
} from '../services/core/capabilities/index.js';
import {
  isFromNetwork,
  NETWORK_ACTION_REFUSAL,
} from '../services/core/auth/sessions/network-level.js';
import { networkTurnHeld } from '../services/core/auth/sessions/network-turn-ceiling.js';
import { refuseNetworkUnlessOwnerLowers } from './network-owner-lowers.js';
import { isAgentShellDoor } from './agent-shell-door.js';
import { readGroupOf } from './read-group.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { logger } from '../lib/logger.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem, problemBody, sendProblem } from '@dorkos/http-kit';
import { honoRequestFacts, type RequestFacts } from '../http/request-facts.js';
import {
  clearsTheAgentBar,
  frontDoorRefusal,
  presentsProgram,
  readCallerAuthority,
  refuseFrontDoorChange,
  refuseUnlessAccountOwner,
} from '../lib/caller-authority.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { isAtThisComputer } from '../services/core/auth/gate-policy.js';
import { heldNetworkOwner, personProof } from '../services/todos/caller.js';
import { gateResponse, loggableRefusal, toolRefusalProblem } from './capability-refusals.js';
import { answerSuccess, setRefusalHeaders } from './capability-answer.js';
import { declaredRefusal } from '../services/core/capabilities/declarations/refusal-sentences.js';
import { holdWithoutPass, type HeldCall } from './capability-step-up.js';
import { inputRefusalProblem } from './capability-input-refusal.js';
import { dropRequestBody, unknownQuery } from './capability-http-input.js';
import { agentCardAnswer, type AgentCardPort } from './capability-agent-card.js';
import { doorRefusesNetwork, mountRefusesNetwork } from './capability-network.js';
import { requestAbortSignal } from './connector-owner-boundary.js';
import type { DocChannelActor } from '../services/canvas/doc-channel/authorization.js';
import { isDocOperatorAccount } from '../services/canvas/doc-channel/doc-source-policy.js';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import { notificationEntitlement } from '../services/notifications/notification-entitlement.js';
import { problemRefusalUnlessOwner } from './cloud-owner-bar.js';
import { rateLimitAnswer } from './capability-rate-limit.js';
import { doorPrecheck, signInFirstAnswer } from './capability-prechecks.js';
import { heldSessionGuardAnswer, sessionGuardAnswer } from './capability-session-guard.js';
import { spaceGateAnswer } from './capability-space-gate.js';
import { frontDoorProblem } from './front-door-step-up.js';
import {
  accountDecisionBar,
  accountDecisionSentence,
  type AccountDecisionPolicy,
} from '../lib/http/account-decision-bar.js';
import { accountDecisionPassed } from '../services/core/capabilities/context/owner-authority.js';
import { isMarkedCrossSite, isTrustedRequestOrigin } from '../lib/http/person-bar.js';
import {
  passesOf,
  personBarCheck,
  type CallerBarCheck,
  type CallerBarPasses,
} from './capability-person-bars.js';
import { connectorBarCheck } from './capability-connector-program-bar.js';
import type { ConnectorProgramPolicy } from '../lib/http/connector-program-bar.js';
import { callerOfRequest } from './capability-caller.js';
import type { FindMiniApp } from './mini-app-caller-doors.js';
import {
  requestFactValues,
  withLazyRequestFacts,
  withRequestFacts,
} from './capability-request-facts.js';
import { roomAuthorPassFor, roomAuthorRefusal } from './room-author-pass.js';
import { roomCallerFor } from './room-caller-pass.js';
import { roomErrorResponse } from './room-route.js';
import { mintHttpAnswer } from '../services/core/capabilities/context/http-answer.js';
import { mintDocumentActorPass } from '../services/core/capabilities/context/document-actor.js';
import { callerBindingPassFor } from '../services/core/capabilities/context/caller-binding.js';
import { callerAccountFacts } from './caller-account-facts.js';
import { callerSplitFor } from './capability-caller-split.js';

/** What a request answers while boot has not handed the registry over. */
const STILL_STARTING = 'DorkOS is still starting. Try again in a moment.';

/** What an id no capability has answers. */
export const UNKNOWN_CAPABILITY = 'No action has that id. List them with `dorkos capabilities`.';

/**
 * The capabilities whose call stops when its client goes away, as their hand
 * routes did (`requestAbortSignal`): the live request's signal reaches the
 * handler as `context.signal`. A held call's commit gets none, as the hand
 * route's closure over the asking request never fired once that request ended.
 */
const FOLLOWS_CLIENT: ReadonlySet<string> = new Set([
  'connectors.answer_agent_request',
  // The owner's account doors (`services/connectors/owner-accounts/`, DOR-4978).
  'connectors.list_connections',
  'connectors.get_connection',
  'connectors.disconnect_connection',
  'connectors.pause_connection',
  // The app catalog (`services/connectors/catalog/catalog-capability.ts`).
  'connectors.list_catalog',
  // The owner's reconciliation preview (`owner-requests/owner-request-capabilities.ts`).
  'connectors.preview_reconciliation',
]);

/** What a commit answers when its confirmation was not for the call it ran. */
const CONFIRMED_ANOTHER_CALL = 'That confirmation was for a different request. Confirm this one.';

/** What an unexpected failure answers; the error itself goes to the log. */
const CAPABILITY_FAILED = 'DorkOS hit an error running that action. Try again.';

/** How one request reaches one capability. */
export interface CapabilityDispatch {
  /** The composed registry, or `undefined` while the server is still starting. */
  registry: CapabilityRegistry | undefined;
  /** The capability id. */
  id: string;
  /** The capability's raw input, before its schema parses it. */
  input: unknown;
  /** The status a success answers with. Defaults to `200`. */
  success?: HttpSuccessStatus;
  /**
   * Set by the capability's own REST path (`capability-http.ts`), never by
   * `POST /api/capabilities/{id}/invoke`: only this door mints the person proof
   * for every `observe` call, which lets the person's own read pass an area
   * Blocked for agents (DOR-4978).
   */
  rest?: true;
  /** What the doors run before a capability that declares a bar or a precheck. */
  ports?: CapabilityDoorPorts;
}

/**
 * What the HTTP doors run for a capability before its handler, injected at the
 * composition root (`http/hono-api.ts`), the same on the REST path and on
 * `/invoke`.
 */
export interface CapabilityDoorPorts {
  /**
   * The account-decision bar's policy, for a capability that declares
   * `http.callerBar: 'account-decision'`. Absent, no proof is minted and the
   * registry refuses such a capability `person_only`.
   */
  accountDecision?: AccountDecisionPolicy;
  /**
   * The policy of the `connector-program` and `connector-requester` bars. Absent, no pass is
   * minted and the registry refuses such a capability `program_key_required`.
   */
  connectorProgram?: ConnectorProgramPolicy;
  /** Each declared precheck (`http.precheck`): its problem, or `undefined` to go on. */
  prechecks?: Partial<Record<HttpPrecheck, (method: string) => Problem | undefined>>;
  /**
   * By capability id, the owner's card an agent's ask on a person's capability
   * goes on instead of `person_only`, where its hand route did that
   * (`capability-agent-card.ts`): today only `relay.widen_binding`.
   */
  agentCards?: Readonly<Partial<Record<string, AgentCardPort>>>;
  /** The document channel's actor for a request (`http.documentActor`). Absent, every such call is refused. */
  documentActor?: (facts: RequestFacts, access: 'read' | 'write') => DocChannelActor;
  /** Finds an installed mini app, for the `mini-app` bar. Absent, none is installed. */
  miniApp?: FindMiniApp;
}

/**
 * Invoke one capability as the request's caller and answer with the outcome.
 *
 * The caller's agent identity, whether a machine presented one at all, the
 * signed-in person and the `X-DorkOS-Approval` retry token are read from the
 * request; the tier and permission gate runs inside `registry.invoke`. No
 * caller is ever marked trusted here, even a signed-in owner: these are the
 * generic actuation doors, and the cost of gating them is one Allow click for a
 * person running a destructive capability from a shell.
 *
 * @param c - The request.
 * @param dispatch - What to run; see {@link CapabilityDispatch}.
 * @returns The response.
 */
export async function dispatchCapability(
  c: Context<ApiEnv>,
  dispatch: CapabilityDispatch
): Promise<Response> {
  const { registry, id, input } = dispatch;
  if (!registry) {
    return problem(c, 'temporarily_unavailable', { detail: STILL_STARTING });
  }
  const capability = registry.get(id);
  if (!capability && isExtensionCapabilityId(id)) {
    return problem(c, 'temporarily_unavailable', { detail: EXTENSION_TOOL_UNAVAILABLE_MESSAGE });
  }
  if (!capability) {
    return problem(c, 'unknown_capability', { detail: UNKNOWN_CAPABILITY });
  }

  const http = capability.surfaces.http;
  if (http?.secretBody) dropRequestBody(c); // `input` is the one copy left (DOR-4978).
  // An experiment that is off, then a declared precheck, answers first, as hand middleware did.
  const unavailable = doorPrecheck(http, dispatch.ports, c.req.method);
  if (unavailable) return sendProblem(c, unavailable);

  const facts = honoRequestFacts(c);
  // Spaces switched off, then a chat the caller may not read, answer first of all.
  const first =
    spaceGateAnswer(c, capability, input) ??
    sessionGuardAnswer(c, capability, dispatch, facts) ??
    rateLimitAnswer(c, registry, capability, facts) ??
    signInFirstAnswer(c, http, facts);
  if (first) return first;
  // Behind the permission writes' bar the network line comes first, so a write the network may not
  // reach (an Undo) says `not_from_network` to every network caller, whoever it is (DOR-4978).
  const networkFirst = http?.callerBar === 'decision-authority' && mountRefusesNetwork(capability);
  if (networkFirst && isFromNetwork(facts)) {
    return problem(c, 'not_from_network', {
      detail: decisionNetworkSentence(http?.decisionSubject) ?? NETWORK_ACTION_REFUSAL,
    });
  }
  // The caller bar, before the input is read (DOR-4978): the same function the
  // hand routes run, so the order, codes and step-up note match. Then any request
  // fact it declares (`http.requestFacts`), as the hand guards checked it next.
  const bar = http ? withRequestFacts(http, callerBarOf(http, dispatch.ports, input)) : undefined;
  const asked = bar?.(facts);
  if (asked && !asked.ok) return sendProblem(c, asked.problem);
  // A front-door confirm-first capability runs its bar first, as its hand route
  // did, so a person not allowed to change it hears why before anything else.
  // A program or an agent is left to `registry.invoke`, which answers `person_only`.
  // Behind a caller bar it runs where those hand routes ran it: at the hold.
  const hold = capability.confirmFirst;
  if (hold?.bar === 'front-door' && !bar && !presentsProgram(facts)) {
    const refusal = refuseFrontDoorChange(facts, hold.subject);
    if (refusal) return frontDoorProblem(c, refusal);
  }
  // A network sign-in reads through capabilities, but acts at the computer
  // (DOR-2969): an `act` or `destructive` one is refused before it runs,
  // unless it declares a network mode (ADR 261125-114705, decision 3): it only
  // lowers an agent's power (`lowers-power`, a pause), it is a person's own
  // write (`person-held`), which only a person reaches (`audience: 'person'`,
  // asserted at compose) and which the request facts below hold to the network
  // hold: a held device never proves the owner, and is named as held; or it
  // is a hand route that answered the network on purpose (`handler-rules`), whose
  // handler keeps its own network rules through `fromNetwork` and `networkTurnHeld`.
  // The person bar does not depend on this line: `registry.invoke` re-checks
  // the audience on every call, whatever door or network it came through.
  if (isFromNetwork(facts) && doorRefusesNetwork(capability, dispatch.rest === true)) {
    return problem(c, 'not_from_network', { detail: NETWORK_ACTION_REFUSAL });
  }
  // Behind the account-decision bar, `lowers-power` takes a connection's power away
  // (DOR-4977): from the network, only the owner's own sign-in on a device they let run agents.
  if (capability.network === 'lowers-power' && http?.callerBar === 'account-decision') {
    const refusal = refuseNetworkUnlessOwnerLowers(facts, false);
    if (refusal) return problem(c, 'not_from_network', { detail: refusal.error });
  }
  // An agent's ask on a person's capability goes on the owner's card where its
  // hand route put it there (DOR-4355 M4, A1 ruling R6), before `person_only`.
  const card = agentCardAnswer(c, capability, dispatch.ports?.agentCards?.[id], input, facts);
  if (card) return card;

  // An account-owner confirm-first capability runs the account owner bar first,
  // held or not, as the account writes always did (ADR 261125-114705, decision 4).
  if (hold?.bar === 'account-owner') {
    const refusal = problemRefusalUnlessOwner(facts, hold.accountOwner);
    if (refusal) return sendProblem(c, refusal);
  }
  const stray = dispatch.rest && unknownQuery(c, http);
  if (stray) return inputRefusalProblem(c, stray, http?.inputRefusal);
  const access = http?.documentActor; // Its own path only: no other door mints an actor.
  const actorOf = dispatch.ports?.documentActor;
  return invokeAs(
    c,
    registry,
    {
      id,
      input,
      success: dispatch.success ?? 200,
      ...(dispatch.rest ? { rest: true } : {}),
      ...(dispatch.rest && access && actorOf
        ? { documentActor: (from: RequestFacts) => actorOf(from, access) }
        : {}),
      ...(asked?.ok ? asked.passes : {}),
      ...(bar && asked?.ok ? { bar: { check: bar, tag: asked.tag } } : {}),
    },
    facts
  );
}

/**
 * The caller bar a capability declares (`http.callerBar`), or `undefined`
 * when it declares none, or the policy of the account-decision or a
 * connector bar was not handed over (the registry then refuses it).
 *
 * @param http - The capability's HTTP surface.
 * @param ports - What the doors were handed: the two policies a bar needs, and the mini apps.
 * @param input - The call's raw input, for the `mini-app` bar.
 */
function callerBarOf(
  http: HttpSurface,
  ports: CapabilityDoorPorts | undefined,
  input: unknown
): CallerBarCheck | undefined {
  const connector = connectorBarCheck(http, ports?.connectorProgram);
  if (connector) return connector;
  const policy = ports?.accountDecision;
  if (http.callerBar === 'account-decision' && policy) {
    return (facts) => {
      const outcome = accountDecisionBar(facts, policy);
      if (!outcome.ok) {
        const { code, which } = outcome.refusal;
        // The sentence is the definition's own, never from the request; compose
        // refuses an owner bar without one (`narrow-declarations.ts`).
        return {
          ok: false,
          problem: problemBody(code, { detail: accountDecisionSentence(which, http.ownerOnly!) }),
        };
      }
      const { owner } = outcome;
      const who =
        owner.kind === 'user' ? `user:${owner.userId}` : `install:${owner.installationId}`;
      const tag = `owner:${createHash('sha256').update(who).digest('hex')}`;
      return { ok: true, tag, passes: { accountDecision: accountDecisionPassed(owner) } };
    };
  }
  // `person`, `this-computer` (and the place) and `account-owner` (`capability-person-bars.ts`).
  return personBarCheck(http, input, ports?.miniApp);
}

/**
 * Invoke one capability as one request's caller, and answer.
 *
 * @param c - The request the answer is for.
 * @param registry - The composed registry.
 * @param call - The capability, its raw input, its success status, whether it came
 *   through the capability's own REST path (`rest`, never `/invoke`), and the
 *   caller bar's passes and check, if it declares one.
 * @param facts - The caller: the asking request's facts, or, when a held call
 *   commits, the confirming request's.
 * @param confirmed - The person's confirmation, only when a held call commits.
 */
async function invokeAs(
  c: Context<ApiEnv>,
  registry: CapabilityRegistry,
  call: HeldCall &
    CallerBarPasses & {
      bar?: { readonly check: CallerBarCheck; readonly tag: string };
    },
  facts: RequestFacts,
  confirmed?: unknown
): Promise<Response> {
  const { id, input, documentActor: makeActor } = call;
  const capability = registry.get(id);
  // A held call runs as whoever confirmed it, so what it names is asked again, first.
  if (confirmed !== undefined && capability) {
    const withheld =
      spaceGateAnswer(c, capability, input) ?? heldSessionGuardAnswer(c, capability, call, facts);
    if (withheld) return withheld;
  }
  // The call is attributed when the caller presented a resolved agent token;
  // without one it runs unattributed, which does NOT make it ungated: the
  // capability's tier decides that (`tier-enforcement.ts`). The wider fact, that
  // a machine presented any token at all, travels separately, so a handler can
  // tell a revoked agent from the person at the keyboard (DOR-1361). The
  // signed-in person is named too: "no agent token" is not "the owner".
  const identity = facts.agentIdentity;
  const agentIdentityPresented = presentsAgentIdentity(facts);
  // The retry carries its approval token in a header, never the input: the
  // approval is bound to a hash of that input.
  const header = facts.headers[APPROVAL_TOKEN_HEADER];
  const approvalToken = (Array.isArray(header) ? header[0] : header)?.trim();
  // Proof of a person: the same bar the decide endpoint and the hand person-only
  // routes use, plus no bearer. A person-only capability asks for it, and
  // `registry.invoke` refuses one without it (ADR 261123-170830). A
  // capability's own REST path also mints it for every `observe` call, tagged
  // `rest-proof` when no program credential came either (no API key): that
  // lets the person's own read pass an area a person Blocked for agents, and
  // nothing else (DOR-4978, `personReadsPastArea`). Only for a read: minting
  // marks a missing person session, which would turn an `act` call's own
  // refusal into a password prompt that changes nothing. `/invoke` never tags it.
  // Only from the live request: a held call's replay (`confirmed`) never mints it.
  // Behind the person bar (and `this-computer`, `account-owner`) no person proof is minted at
  // all: its own pass stands in, so a caller it let through never holds a person's authority.
  const barred = barStandsInForPerson(capability?.surfaces.http?.callerBar);
  const restRead =
    !barred && call.rest === true && confirmed === undefined && capability?.tier === 'observe';
  const person =
    restRead || (!barred && capability?.surfaces.http?.audience === 'person')
      ? personCaller(
          {
            ...readCallerAuthority(facts),
            authorizationPresented: presentsProgramCredential(facts),
          },
          restRead && !presentsProgramCredential(facts)
            ? { readGroup: readGroupOf(facts) }
            : undefined
        )
      : undefined;

  const callerPass = callerOfRequest(facts, {
    approvalBindsCaller: capability?.approvalBindsCaller === true,
  });
  // The caller's room author, beside the caller (amendment 13): the room routes'
  // own ladder, at the capability's declared access, only on its own REST path.
  const authorPass =
    call.rest === true && capability
      ? roomAuthorPassFor(facts, capability.roomAuthorAccess ?? 'write', callerPass)
      : undefined;
  // A verified agent's binding, beside the caller (amendment 16): only on its own REST path.
  const bindingPass = call.rest === true ? callerBindingPassFor(facts, callerPass) : undefined;
  // The room routes' own caller (`http.roomCaller`): their resolver, before the handler.
  const room = roomCallerFor(
    capability?.surfaces.http,
    facts,
    capability && { value: input, schema: capability.input }
  );
  if (room && 'invalid' in room) {
    return inputRefusalProblem(c, room.invalid, capability?.surfaces.http?.inputRefusal);
  }
  if (room && 'refusal' in room) return roomErrorResponse(c, room.refusal, id);
  const answer = mintHttpAnswer(capability?.surfaces.http);
  const active =
    confirmed === undefined && FOLLOWS_CLIENT.has(id) ? requestAbortSignal(c) : undefined;
  try {
    const result = await registry.invoke(id, input, {
      ...(active ? { signal: active.signal } : {}),
      ...(identity ? { identity } : {}),
      ...(agentIdentityPresented ? { agentIdentityPresented } : {}),
      ...(await callerAccountFacts(facts)),
      ...(callerPass ? { callerPass } : {}),
      ...(authorPass ? { roomAuthorPass: authorPass } : {}),
      ...(room ? { roomCallerPass: room.pass } : {}),
      ...(answer ? { httpAnswerPass: answer } : {}),
      ...(makeActor ? { documentActorPass: mintDocumentActorPass(() => makeActor(facts)) } : {}),
      ...(bindingPass ? { callerBindingPass: bindingPass } : {}),
      ...(approvalToken ? { approvalToken } : {}),
      ...(person ? { person } : {}),
      ...callerSplitFor(capability, facts, call.rest === true),
      ...passesOf(call),
      request: capabilityRequestFacts(
        facts,
        restRead && person !== undefined && !presentsProgramCredential(facts),
        capability?.surfaces.http
      ),
      retryChannel: 'http-header',
      ...(confirmed !== undefined ? { confirmed } : {}),
    });
    // A room author refusal wins over whatever the handler made of it.
    const refused = authorPass && roomAuthorRefusal(c, authorPass);
    if (refused) return refused;
    return answerSuccess(c, call, capability?.surfaces.http, result, answer);
  } catch (err) {
    const refused = authorPass && roomAuthorRefusal(c, authorPass);
    if (refused) return refused;
    // 202: recorded and waiting on a person, so come back. 403: refused for good.
    if (err instanceof CapabilityGateRefusal) return gateResponse(c, err.decision);
    // Held for the "Confirm it's you" sheet; a held call that commits is never held again.
    if (err instanceof ConfirmFirstRequired || err instanceof StepUpRequired) {
      // Defence in depth: a commit replays the same call it held, so its confirmation matches.
      if (confirmed !== undefined) {
        return problem(c, 'precondition_failed', { detail: CONFIRMED_ANOTHER_CALL });
      }
      // The held call keeps no pass: the confirm earns its own.
      const {
        accountDecision: _owner,
        personBar: _person,
        connectorProgramPass: _program,
        connectorRequesterPass: _requester,
        miniAppPass: _app,
        bar,
        ...held
      } = call;
      return holdWithoutPass(c, held, err, bar, capability, (next, confirming, confirmation) =>
        invokeAs(c, registry, next, confirming, confirmation)
      );
    }
    // Before the input was accepted this sets nothing; after it, the refusal is the handler's own.
    setRefusalHeaders(c, call, capability?.surfaces.http, answer);
    if (err instanceof z.ZodError) {
      return inputRefusalProblem(c, err, capability?.surfaces.http?.inputRefusal);
    }
    // The capability refused (agent not found, system agent protected, …): the
    // sentence its declaration gives that refusal, filled only from the input its
    // schema accepts (`declarations/refusal-sentences.ts`), else a problem from
    // the fixed table; never the handler's own words.
    if (err instanceof CapabilityToolError) {
      // The handler's own words (an upstream's raw answer, say) stay in the log; what a
      // refusal carries to the caller (a stale save's file text) never does.
      logger.debug('[capabilities] invoke refused', { id, payload: loggableRefusal(err.payload) });
      const named = capability && declaredRefusal(capability, err.payload, input);
      return sendProblem(
        c,
        named ? problemBody(named.code, named) : toolRefusalProblem(err.payload)
      );
    }
    // A room refusal, or any other fault, answers as the room routes answer it (`roomRoute`).
    if (room) return roomErrorResponse(c, err, id, room.viewer);
    logger.error('[capabilities] invoke failed', { id, err });
    return problem(c, 'internal_error', { detail: CAPABILITY_FAILED });
  } finally {
    active?.dispose();
  }
}

/**
 * The answers about one request a capability handler may see.
 *
 * The dispatcher and the hand routes that share a handler's checks both call
 * this, so the two cannot drift. Each is worked out only when a handler first reads it, and once: the owner
 * bar records a request it refused for want of the person's session, which
 * turns the route's refusal into the step-up (`http/person-session-refusal.ts`),
 * so it must run only for a handler that actually asks, as the hand routes did.
 *
 * @param facts - The request's facts.
 * @param personOnRestPath - Whether the capability's own REST path minted a person proof for
 *   this read, with no program credential (no API key or bearer).
 * @param http - The capability's HTTP surface: the request facts it declares are read too.
 * @returns The derived answers; no header value is in them but a declared fact's, validated.
 * @internal Exported for testing.
 */
export function capabilityRequestFacts(
  facts: RequestFacts,
  personOnRestPath = false,
  http?: Pick<HttpSurface, 'requestFacts' | 'callerFacts'>
): CapabilityRequestFacts {
  let agentBar: boolean | undefined;
  let accountOwner: boolean | undefined;
  let ownerProven: boolean | undefined;
  let local: boolean | undefined;
  let held: boolean | undefined;
  let network: boolean | undefined;
  let turnHeld: boolean | undefined;
  let manages: boolean | undefined;
  let origin: boolean | undefined;
  let shellDoor: boolean | undefined;
  let frontDoor: ReturnType<typeof frontDoorRefusal> | null = null;
  const frontDoorAnswer = () =>
    frontDoor === null ? (frontDoor = frontDoorRefusal(facts)) : frontDoor;
  // Frozen, so no handler can rewrite what the mount worked out (the getters still work).
  const answers = {
    get clearsAgentBar() {
      return (agentBar ??= clearsTheAgentBar(facts));
    },
    get accountOwner() {
      return (accountOwner ??= refuseUnlessAccountOwner(facts) === undefined);
    },
    get ownerProven() {
      return (ownerProven ??= personProof(facts));
    },
    get atThisComputerWithoutProgramKey() {
      return (local ??= isAtThisComputer(facts) && !presentsProgramCredential(facts));
    },
    get heldNetworkOwner() {
      return (held ??= heldNetworkOwner(facts));
    },
    get fromNetwork() {
      return (network ??= isFromNetwork(facts));
    },
    get networkTurnHeld() {
      return (turnHeld ??= networkTurnHeld(facts));
    },
    get frontDoorOwner() {
      return frontDoorAnswer() === undefined;
    },
    get frontDoorElsewhere() {
      return frontDoorAnswer() === 'not-at-this-computer';
    },
    get ownerOrNoAccount() {
      return isDocOperatorAccount(facts.user);
    },
    get managesNotifications() {
      return (manages ??= notificationEntitlement(readCallerPrincipal(facts)) === 'manage');
    },
    get notAnAgentCaller() {
      return readCallerPrincipal(facts).kind !== 'agent';
    },
    get markedCrossSite() {
      return isMarkedCrossSite(facts.headers);
    },
    get trustedOrigin() {
      return (origin ??= isTrustedRequestOrigin(facts.headers.origin));
    },
    get agentShellDoor() {
      return (shellDoor ??= isAgentShellDoor(facts));
    },
    personOnRestPath,
    ...requestFactValues(facts, http),
  };
  return Object.freeze(withLazyRequestFacts(answers, facts));
}
