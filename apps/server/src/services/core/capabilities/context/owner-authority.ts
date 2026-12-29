/**
 * What a capability behind a caller bar (`http.callerBar`, DOR-4978) gets from
 * the mount's proof that the bar passed, and the one way it reaches the handler.
 *
 * ## `account-decision`: the owner
 *
 * The owner a capability behind the account-decision bar acts for:
 *
 * The HTTP mount runs the bar (`lib/http/account-decision-bar.ts`) before the
 * handler, on the capability's REST path and on `/invoke` alike, and only when
 * it passes mints an {@link AccountDecisionPass} carrying the server-owned
 * owner. The registry hands that owner to the handler as
 * `context.ownerAuthority`, frozen, and only for a capability that declares
 * the bar. A capability that declares it and arrives without a pass (an
 * in-process call, the CLI, the request tool) is refused `person_only` before
 * anything runs: the bar fails closed below the mount.
 *
 * ## `person`: the person bar's own pass
 *
 * For `http.callerBar: 'person'` the mount runs the person bar
 * (`lib/http/person-bar.ts`) instead of the audience's `personCaller`, and on
 * a pass mints a {@link PersonBarPass}: its own type, never a `PersonCaller`,
 * so a caller it let through (with login off, a program holding a key) is never
 * given a person's authority. It says only who the bar saw: `person` (no program
 * credential) or `program` (a key, which the audit and the feed name as a
 * program). The registry hands it to the handler as `context.personBar`,
 * frozen, and refuses such a capability without one, as it does the owner bar.
 *
 * ## `this-computer`: the person bar, at this computer
 *
 * For `http.callerBar: 'this-computer'` the mount runs the person bar and then
 * the place (`lib/http/this-computer-bar.ts`) on the real inbound request, and
 * on a pass mints a {@link ThisComputerPass}: a person bar pass of its own
 * class, handed to the handler as `context.personBar`. A plain person bar pass
 * is not one, and a capability behind this bar that arrives without one (an
 * in-process call, the CLI, the request tool, or a door that cannot hand over
 * the request) is refused `person_only`: the bar never runs on a made-up caller.
 *
 * Never read from the input, a header or a door's own context: each pass is an
 * instance of a class this module keeps, so a look-alike object is not one.
 * Only the HTTP mount mints one: `routes/capability-dispatch.ts` and the person
 * bars it runs (`routes/capability-person-bars.ts`), pinned by a test.
 *
 * ## `account-owner`: the install's owner
 *
 * For `http.callerBar: 'account-owner'` the mount runs `refuseUnlessAccountOwner`
 * on the real inbound request (`lib/http/account-owner-bar.ts`) and on a pass
 * mints an {@link AccountOwnerPass}, handed to the handler as
 * `context.personBar`. Only that class opens this bar, and it opens no other;
 * a call without one is refused `person_only`.
 *
 * ## `person-at-this-computer`: a person here
 *
 * For `http.callerBar: 'person-at-this-computer'` the mount runs `requirePersonAtThisComputer`
 * on the real inbound request (`lib/http/person-at-this-computer-bar.ts`) and on a pass mints a
 * {@link PersonAtThisComputerPass}, handed to the handler as `context.personBar`. Only that class
 * opens this bar, and it opens no other; a call without one is refused `person_only`.
 *
 * ## `front-door`: the owner at the front door
 *
 * For `http.callerBar: 'front-door'` the mount runs its subject's refusal function
 * on the real inbound request (`lib/http/front-door-bar.ts`) and on a pass mints a
 * {@link FrontDoorPass}. Only that class opens this bar, and it opens no other.
 *
 * ## `local-browser`: the Agent browser's human controls
 *
 * For `http.callerBar: 'local-browser'` the mount runs the Agent browser's own decision on the
 * real inbound request (`lib/http/local-browser-bar.ts`), and its person check where the surface
 * names one, and on a pass mints a {@link LocalBrowserPass}. Only that class opens this bar, and it
 * opens no other.
 *
 * ## `decision-authority`: a person, for a permission write
 *
 * For `http.callerBar: 'decision-authority'` the mount runs the permission writes' two bars on the
 * real inbound request (`lib/http/decision-authority-bar.ts`) and on a pass mints a
 * `DecisionAuthorityPass` (`decision-authority-pass.ts`): the posture the write rests on and the signed-in account, if any,
 * so the handler records who made the change as the hand routes did. Only that class opens this
 * bar, and it opens no other: it is no person bar pass.
 *
 * ## `package-source`: a person, here, for where packages come from
 *
 * For `http.callerBar: 'package-source'` the mount runs the function the package source routes
 * run on the real inbound request (`lib/http/package-source-bar.ts`) and on a pass mints a
 * {@link PackageSourcePass}. Only that class opens this bar, and it opens no other.
 *
 * ## `place`: where the caller is
 *
 * For `http.callerBar: 'place'` the mount asks only whether the request is at this computer
 * (`lib/http/place-bar.ts`) and on a pass mints a `PlacePass` (`place-pass.ts`), in a slot of its
 * own. It is no person bar pass, opens no other bar, and adds nothing to the handler's context.
 *
 * ## `space-owner`: the owner, for its spaces
 *
 * For `http.callerBar: 'space-owner'` the mount runs the space connections' own check on the real
 * inbound request (`routes/space-owner-bar.ts`) and on a pass mints a `SpaceOwnerPass`
 * (`passes/space-owner-pass.ts`) carrying the owner's author id. Only that class opens this bar.
 *
 * ## `connector-program`: a program, at the connector doors made for one
 *
 * For `http.callerBar: 'connector-program'` the mount runs the check the connector routes for
 * programs run on the real inbound request (`lib/http/connector-program-bar.ts`) and on a pass
 * mints a `ConnectorProgramPass` (`connector-program-pass.ts`) for the one door the surface names;
 * the handler reads the program it resolved as `context.connectorProgram`. Only that class opens
 * this bar, and it opens no other.
 *
 * ## `chat-turn`: the calling chat
 *
 * No pass from the mount: the registry runs the bar itself, from the verified
 * agent token, and hands the handler the chat it resolved as `context.chatTurn`
 * (`chat-turn-bar.ts`).
 *
 * ## `program`: the calling program
 *
 * No pass from the mount either: the registry runs the bar itself, from the
 * caller the server's one builder minted, and the handler reads the program
 * from `context.caller` (`program-bar.ts`, DOR-5463). It adds nothing here.
 *
 * @module services/core/capabilities/context/owner-authority
 */
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';

import type { ConnectorOwnerAuthority } from '../../connections-lease/index.js';
import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import { agentShellOf, type AgentShellFacts } from './agent-shell-bar.js';
import { chatTurnOf, type ChatTurn } from './chat-turn-bar.js';
import { connectorProgramFor, type ConnectorProgramCaller } from './connector-program-pass.js';
import {
  connectorRequesterFor,
  type ConnectorRequester,
} from './connector/connector-requester-pass.js';
import { assertProgramCaller } from './program-bar.js';
import { DecisionAuthorityPassMarker } from './decision-authority-pass.js';
import { SpaceOwnerPassMarker } from './passes/space-owner-pass.js';
import { assertDocumentActor } from './document-actor.js';
import { assertAtPlace } from './place-pass.js';
import { assertMiniAppPassed, type MiniAppCaller } from './mini-app-pass.js';
import { assertChatGuardRan } from './room-caller.js';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * Proof the account-decision bar passed for this request, minted only by
     * the HTTP mount ({@link accountDecisionPassed}). Read only for a
     * capability that declares `http.callerBar: 'account-decision'`.
     */
    accountDecision?: AccountDecisionPass;
    /**
     * Proof the person bar passed for this request, minted only by the HTTP
     * mount ({@link personBarPassed}). Read only for a capability that
     * declares `http.callerBar: 'person'`.
     */
    personBar?: PersonBarPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: the server-owned owner the
     * account-decision bar resolved, frozen, and only on a capability that
     * declares `http.callerBar: 'account-decision'`. `undefined` on every
     * other capability.
     */
    readonly ownerAuthority?: Readonly<ConnectorOwnerAuthority>;
    /**
     * Set by the registry, never by a caller: the person bar's own pass, only
     * on a capability that declares `http.callerBar: 'person'`. Not a person
     * proof: it carries only who the bar saw.
     */
    readonly personBar?: PersonBarPass;
  }
}

/** Proof the account-decision bar passed: the owner it resolved, frozen. */
class AccountDecisionPassMarker {
  readonly ownerAuthority: Readonly<ConnectorOwnerAuthority>;
  constructor(owner: ConnectorOwnerAuthority) {
    this.ownerAuthority = Object.freeze({ ...owner });
    Object.freeze(this);
  }
}

/** An opaque proof the account-decision bar passed. */
export type AccountDecisionPass = AccountDecisionPassMarker;

/**
 * Mint the proof, after the bar passed. Only the HTTP mount calls this.
 *
 * @param owner - The owner the bar resolved from verified server state.
 * @returns The proof, carrying a frozen copy of the owner.
 */
export function accountDecisionPassed(owner: ConnectorOwnerAuthority): AccountDecisionPass {
  return new AccountDecisionPassMarker(owner);
}

/** Who the person bar let through: the app (no program credential) or a program with a key. */
export type PersonBarCaller = 'person' | 'program';

/** Proof the person bar passed: who it saw, frozen. */
class PersonBarPassMarker {
  readonly caller: PersonBarCaller;
  constructor(caller: PersonBarCaller) {
    this.caller = caller;
    Object.freeze(this);
  }
}

/** An opaque proof the person bar passed. Never a person proof. */
export type PersonBarPass = PersonBarPassMarker;

/**
 * Mint the proof, after the person bar passed. Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function personBarPassed(caller: PersonBarCaller): PersonBarPass {
  return new PersonBarPassMarker(caller);
}

/** Proof the `this-computer` bar passed: the person bar's, at this computer. */
class ThisComputerPassMarker extends PersonBarPassMarker {}

/** An opaque proof the `this-computer` bar passed. Never a person proof. */
export type ThisComputerPass = ThisComputerPassMarker;

/**
 * Mint the proof, after the `this-computer` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function thisComputerPassed(caller: PersonBarCaller): ThisComputerPass {
  return new ThisComputerPassMarker(caller);
}

/** Proof the `account-owner` bar passed: the install's owner, or with login off whoever it saw. */
class AccountOwnerPassMarker extends PersonBarPassMarker {}

/** An opaque proof the `account-owner` bar passed. Never a person proof. */
export type AccountOwnerPass = AccountOwnerPassMarker;

/**
 * Mint the proof, after the `account-owner` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function accountOwnerPassed(caller: PersonBarCaller): AccountOwnerPass {
  return new AccountOwnerPassMarker(caller);
}

/**
 * Proof the `person-at-this-computer` bar passed: a person here, or the owner on an encrypted
 * connection. Its own class: it opens no other bar, and no other bar's pass opens it.
 */
class PersonAtThisComputerPassMarker extends PersonBarPassMarker {}

/** An opaque proof the `person-at-this-computer` bar passed. Never a person proof. */
export type PersonAtThisComputerPass = PersonAtThisComputerPassMarker;

/**
 * Mint the proof, after the `person-at-this-computer` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function personAtThisComputerPassed(caller: PersonBarCaller): PersonAtThisComputerPass {
  return new PersonAtThisComputerPassMarker(caller);
}

/** Proof the `front-door` bar passed: the install's owner, at this computer or encrypted. */
class FrontDoorPassMarker extends PersonBarPassMarker {}

/** An opaque proof the `front-door` bar passed. Never a person proof. */
export type FrontDoorPass = FrontDoorPassMarker;

/**
 * Mint the proof, after the `front-door` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function frontDoorPassed(caller: PersonBarCaller): FrontDoorPass {
  return new FrontDoorPassMarker(caller);
}

/** Proof the `local-browser` bar passed: at this computer, past the agent and owner bars. */
class LocalBrowserPassMarker extends PersonBarPassMarker {}

/** An opaque proof the `local-browser` bar passed. Never a person proof. */
export type LocalBrowserPass = LocalBrowserPassMarker;

/**
 * Mint the proof, after the `local-browser` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function localBrowserPassed(caller: PersonBarCaller): LocalBrowserPass {
  return new LocalBrowserPassMarker(caller);
}

/** Proof the `package-source` bar passed: the person, at this computer. */
class PackageSourcePassMarker extends PersonBarPassMarker {}

/** An opaque proof the `package-source` bar passed. Never a person proof. */
export type PackageSourcePass = PackageSourcePassMarker;

/**
 * Mint the proof, after the `package-source` bar passed on the real request.
 * Only the HTTP mount calls this.
 *
 * @param caller - Whether the request carried a program credential.
 * @returns The proof.
 */
export function packageSourcePassed(caller: PersonBarCaller): PackageSourcePass {
  return new PackageSourcePassMarker(caller);
}

/** What the registry adds to a barred capability's handler context. */
export interface CallerBarContext {
  readonly ownerAuthority?: Readonly<ConnectorOwnerAuthority>;
  readonly personBar?: PersonBarPass;
  readonly chatTurn?: ChatTurn;
  readonly miniApp?: MiniAppCaller;
  readonly connectorProgram?: ConnectorProgramCaller;
  readonly connectorRequester?: ConnectorRequester;
}

/**
 * The bar's half of the handler context, for a capability behind a caller bar.
 *
 * @param capability - The capability being invoked.
 * @param supplied - The call's proofs, if any, and what its surface verified.
 * @param deps - The registry's deps, for the `chat-turn` bar's reads.
 * @param input - The call's raw input, whose `id` the `mini-app` bar's pass must name.
 * @returns The frozen owner, the person bar's pass, the calling chat or the program; empty
 *   for a capability without a bar.
 * @throws CapabilityToolError `PERSON_ONLY` when the capability declares a
 *   person's bar (`account-decision`, `person`, `this-computer`, `account-owner`,
 *   `person-at-this-computer`, `front-door`, `local-browser`, `decision-authority`, `package-source`, `space-owner`) and
 *   the call carries no genuine proof for it, and
 *   `CHAT_TOKEN_REQUIRED` behind the `chat-turn` bar for a call that is not a
 *   chat's own live turn (and behind `agent-shell`, also `CALL_ENDED` for a turn that ended),
 *   and `PROGRAM_KEY_REQUIRED` behind the `program` bar
 *   for a call whose caller is not a program (behind the `connector-program` and
 *   `connector-requester` bars, for one with no genuine proof for its door), and
 *   `NOT_ON_THIS_SURFACE` for a document's
 *   capability called anywhere but on its own path (`document-actor.ts`), behind the `place`
 *   bar for a call the mount did not find at this computer (`place-pass.ts`), behind the `mini-app`
 *   bar for a call without that door's own pass for that mini app (`mini-app-pass.ts`), or a guarded
 *   chat's called where no guard ran (`room-caller.ts`).
 */
export async function callerBarContext(
  capability: Pick<CapabilityDefinition, 'surfaces'>,
  supplied: AgentShellFacts & {
    readonly accountDecision?: unknown;
    readonly personBar?: unknown;
    readonly connectorProgramPass?: unknown;
    readonly connectorRequesterPass?: unknown;
    readonly callerPass?: unknown;
    readonly documentActorPass?: unknown;
    readonly placePass?: unknown;
    readonly roomCallerPass?: unknown;
    readonly miniAppPass?: unknown;
  },
  deps: Pick<CapabilityDeps, 'chatTurnDeps'>,
  input?: unknown
): Promise<CallerBarContext> {
  assertDocumentActor(capability, supplied);
  assertChatGuardRan(capability, supplied);
  const bar = capability.surfaces.http?.callerBar;
  if (bar === undefined) return {};
  if (bar === 'chat-turn') return { chatTurn: await chatTurnOf(deps, supplied) };
  if (bar === 'agent-shell') return { chatTurn: await agentShellOf(deps, supplied) };
  if (bar === 'program') {
    assertProgramCaller(supplied);
    return {};
  }
  if (bar === 'place') {
    assertAtPlace(supplied);
    return {};
  }
  if (bar === 'connector-program') {
    const http = capability.surfaces.http!;
    return { connectorProgram: connectorProgramFor(http, supplied.connectorProgramPass) };
  }
  if (bar === 'connector-requester') {
    return { connectorRequester: connectorRequesterFor(supplied.connectorRequesterPass) };
  }
  if (bar === 'mini-app') {
    return assertMiniAppPassed(capability.surfaces.http!, supplied, input);
  }
  if (
    bar === 'person' ||
    bar === 'this-computer' ||
    bar === 'account-owner' ||
    bar === 'person-at-this-computer' ||
    bar === 'front-door' ||
    bar === 'local-browser' ||
    bar === 'decision-authority' ||
    bar === 'package-source' ||
    bar === 'space-owner'
  ) {
    const pass = supplied.personBar;
    // The `space-owner` bar takes only its own pass, which is no person bar pass.
    if (bar === 'space-owner' && pass instanceof SpaceOwnerPassMarker) return { personBar: pass };
    // The `decision-authority` bar takes only its own pass, which is no person bar pass.
    if (bar === 'decision-authority' && pass instanceof DecisionAuthorityPassMarker) {
      return { personBar: pass };
    }
    // A `this-computer` pass is also a person bar pass; a plain one is never a `this-computer` one.
    if (bar === 'this-computer' && pass instanceof ThisComputerPassMarker)
      return { personBar: pass };
    // The `account-owner` bar takes only its own pass, and its pass opens no other bar.
    if (bar === 'account-owner' && pass instanceof AccountOwnerPassMarker)
      return { personBar: pass };
    // The `person-at-this-computer` bar takes only its own pass, and its pass opens no other bar.
    if (bar === 'person-at-this-computer' && pass instanceof PersonAtThisComputerPassMarker)
      return { personBar: pass };
    // The `front-door` bar takes only its own pass, and its pass opens no other bar.
    if (bar === 'front-door' && pass instanceof FrontDoorPassMarker) return { personBar: pass };
    // The `local-browser` bar takes only its own pass, and its pass opens no other bar.
    if (bar === 'local-browser' && pass instanceof LocalBrowserPassMarker) {
      return { personBar: pass };
    }
    // The `package-source` bar takes only its own pass, and its pass opens no other bar.
    if (bar === 'package-source' && pass instanceof PackageSourcePassMarker) {
      return { personBar: pass };
    }
    const plain =
      pass instanceof PersonBarPassMarker &&
      !(pass instanceof AccountOwnerPassMarker) &&
      !(pass instanceof PersonAtThisComputerPassMarker) &&
      !(pass instanceof FrontDoorPassMarker) &&
      !(pass instanceof LocalBrowserPassMarker) &&
      !(pass instanceof PackageSourcePassMarker);
    if (bar === 'person' && plain) return { personBar: pass };
    throw new CapabilityToolError({ error: PERSON_ONLY_MESSAGE, code: PERSON_ONLY_CODE });
  }
  return { ownerAuthority: ownerAuthorityFor(capability, supplied.accountDecision)! };
}

/**
 * The owner to hand the handler, for a capability behind the bar.
 *
 * @param capability - The capability being invoked.
 * @param pass - The call's proof, if any.
 * @returns The frozen owner, or `undefined` for a capability without the bar.
 * @throws CapabilityToolError `PERSON_ONLY` when the capability declares the
 *   bar and the call carries no genuine proof.
 */
function ownerAuthorityFor(
  capability: Pick<CapabilityDefinition, 'surfaces'>,
  pass: unknown
): Readonly<ConnectorOwnerAuthority> | undefined {
  if (capability.surfaces.http?.callerBar !== 'account-decision') return undefined;
  if (pass instanceof AccountDecisionPassMarker) return pass.ownerAuthority;
  throw new CapabilityToolError({ error: PERSON_ONLY_MESSAGE, code: PERSON_ONLY_CODE });
}
