/**
 * What a capability call may learn about where it came from, worked out by the
 * server and never read from the caller: the request's facts (DOR-4978, ADR
 * 261125-114705 decision 2), the space the call acts in, and who is calling
 * (spec `member-checks` §5.2 and §6.2; spec `send-to-an-agent` §6.2).
 *
 * @module services/core/capabilities/context/request-facts
 */
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import type { Problem } from '@dorkos/shared/problem';
import type { SpaceInCall } from '@dorkos/shared/permissions';
import { localSpaceId } from '../../../../lib/identity/space-id.js';
import type { SettingsCaller } from '../../config/settings-read/settings-caller.js';
import type { HttpCallerFacts } from './caller-facts.js';
import type { ConfigWriteAuthority } from '../../operator/config-write.js';

/**
 * The space a call acts in (spec `member-checks` §5.2, M8). `registry.invoke`
 * calls this on every call and every server role, and sets `context.space`
 * from it; a value a caller supplied is never read.
 *
 * On a Mac and on a person's DorkOS in the cloud, the only space is that
 * person's private space: `{ ref, private: true }` with the space id boot
 * loaded, or `{ private: true }` with no `ref` when there is no usable id (the
 * file could not be read or saved, the headless harness boot that skips it,
 * or code that never booted, §5.4). Nothing reads `ref` to decide anything.
 *
 * `null` means the call names a space that cannot be resolved; the registry
 * refuses it `space_name_not_found`, never treats it as private. Nothing
 * produces it today: item 15's routes add the input that names a team space.
 */
export function spaceInCall(): SpaceInCall | null {
  const id = localSpaceId();
  const ref = id === undefined ? null : dorkReferenceOrNull('space', id);
  return ref === null ? { private: true } : { ref, private: true };
}

/**
 * What `registry.invoke` refuses with when {@link spaceInCall} answers `null`:
 * today's code for an unknown space, `404 space_name_not_found`
 * (`packages/shared/src/problem-codes/spaces-and-computers.ts`).
 */
export const SPACE_NOT_FOUND = Object.freeze({
  error: 'No space uses that address there.',
  code: 'space_name_not_found',
});

/**
 * Who is calling, as the server worked it out (spec `send-to-an-agent` §6.2).
 * Never a key, a token, an address or a header: a program's key reaches no
 * handler, only its id.
 *
 * @internal Exported for testing.
 */
export type CallerIdentity =
  | { kind: 'person'; accountId: string | null } // null while no owner exists
  | { kind: 'program'; accountId: string; keyId: string }
  | { kind: 'agent'; agentId: string }
  | { kind: 'peer'; credential: 'override-key' | 'local-token' };

/**
 * What the server resolved about a call's credentials, each by the code that
 * already decides it. Absent means the request carried none of that kind.
 *
 * @internal Exported for testing.
 */
export interface CallerCredentialFacts {
  /** An agent token was presented: the live agent it resolved to, or `null` when it did not resolve. */
  readonly agentToken?: { readonly agentId: string | null };
  /** A per-user API key the session gate verified. */
  readonly programKey?: { readonly accountId: string; readonly keyId: string };
  /** A peer credential: the `MCP_API_KEY` override or the local MCP token. */
  readonly peer?: 'override-key' | 'local-token';
  /** Present when the person rule (`isPersonTurn`) holds: the owner's account, `null` while none exists. */
  readonly person?: { readonly accountId: string | null };
}

/**
 * Who is calling, in spec `send-to-an-agent` §6.2's order: the first that
 * matches wins, in every posture. An agent's token, whatever else the request
 * carries; then a per-user key, a program; then a peer credential; then the
 * person; otherwise `null`, nobody.
 *
 * An agent token that did not resolve is nobody, and never falls through to
 * another credential. This adds no refusal: until item 10's D7, today's
 * refusal for it stays in the member directory (`member-checks` §6.2, §6.3),
 * and D7 adds the refusals (an unresolved token, two credentials of one kind)
 * and sets `context.caller` from this function on every door.
 *
 * Called by the member gate (`member-checks` G5) for HTTP calls.
 *
 * @param facts - What the server resolved about the call's credentials.
 * @internal Exported for testing.
 */
export function callerIdentityOf(facts: CallerCredentialFacts): CallerIdentity | null {
  if (facts.agentToken) {
    const { agentId } = facts.agentToken;
    return agentId === null ? null : { kind: 'agent', agentId };
  }
  if (facts.programKey) {
    const { accountId, keyId } = facts.programKey;
    return { kind: 'program', accountId, keyId };
  }
  if (facts.peer) return { kind: 'peer', credential: facts.peer };
  if (facts.person) return { kind: 'person', accountId: facts.person.accountId };
  return null;
}

/**
 * A few answers the server worked out from the request, never the request
 * itself. A handler never sees a header, so a session cookie, an API key or an
 * `Authorization` value cannot reach it, its logs or its answer. Worked out by
 * `capabilityRequestFacts` (`routes/capability-dispatch.ts`).
 */
export interface CapabilityRequestFacts {
  /**
   * Whether the caller clears the agent bar: a person, never an agent or an
   * approval token, and with a person's session required, that session
   * (`clearsTheAgentBar`). Unlike {@link accountOwner}, it does not ask which
   * account is signed in.
   */
  readonly clearsAgentBar: boolean;
  /**
   * Whether the caller clears the account owner bar: a person, never an
   * agent, and with a person's session required, the install's owner
   * (`refuseUnlessAccountOwner`).
   */
  readonly accountOwner: boolean;
  /**
   * Whether the request proves the owner in person: their own session
   * cookie, and not a network request the network hold holds, or, with no
   * owner account, the person at this computer (`personProof`).
   */
  readonly ownerProven: boolean;
  /**
   * Whether the request comes from this computer (`isAtThisComputer`) and
   * carries no program credential (a key, token or bearer).
   */
  readonly atThisComputerWithoutProgramKey: boolean;
  /**
   * Whether the request is the owner's own sign-in on a network device the
   * network hold holds (`heldNetworkOwner`, DOR-5070): it never proves the owner,
   * and a `person-held` capability gives it no more than its no-owner
   * allowance (ADR 261125-114705, decision 3).
   */
  readonly heldNetworkOwner: boolean;
  /**
   * Whether the network listener admitted the request (`isFromNetwork`), the same
   * test the network level runs. A `handler-rules` handler reads it to keep its
   * hand route's own network rules: no raise, and no standing or destructive yes
   * (ADR 261125-114705, decision 3). Worked out by the mount from the gate's
   * facts, never from the input or a header.
   */
  readonly fromNetwork: boolean;
  /**
   * Whether a turn this request starts or answers is held to the runtime's
   * default (`networkTurnHeld`, DOR-3037): from the network and not the owner's own
   * words on a device they let run agents. A `handler-rules` handler reads it
   * for the turn limit and to refuse a reason on a held Deny. Worked out by
   * the mount from the gate's facts, never from the input or a header.
   */
  readonly networkTurnHeld: boolean;
  /**
   * Whether the caller clears the front-door bar (`refuseFrontDoorChange`):
   * the owner, at this computer or over their own encrypted connection, the
   * bar for settings that decide what code DorkOS runs.
   */
  readonly frontDoorOwner: boolean;
  /**
   * Whether that bar refused the request for where it came from rather than
   * who sent it, so the answer can say to make the change on this computer.
   */
  readonly frontDoorElsewhere: boolean;
  /**
   * Whether the request's signed-in account, if any, is the install's owner
   * account: the document channel's operator rule (`isDocOperatorAccount`),
   * login on or off. A chat canvas's file save asks it.
   */
  readonly ownerOrNoAccount: boolean;
  /**
   * Whether the caller may change the person's Inbox and push devices: the
   * notification entitlement `manage` (`notificationEntitlement` of
   * `readCallerPrincipal`), so neither an agent identity nor an API key. The
   * hand routes that marked notifications read and added push devices asked
   * exactly this (DOR-4978).
   */
  readonly managesNotifications: boolean;
  /**
   * Whether the caller is a person or a program, never an agent: the caller
   * principal (`readCallerPrincipal`) is anything but `agent`. Unlike
   * {@link clearsAgentBar}, a program (a person's API key) passes it. A token
   * that does not verify, and a key with no record, read as an agent. The mini
   * app lists that leave out folders for an agent asked exactly this (ADR
   * 261125-114705, amendment 14).
   */
  readonly notAnAgentCaller: boolean;
  /**
   * Whether a browser marked the request as coming from another site's page
   * (`Sec-Fetch-Site: cross-site`); no header is a no. **Never a pass by
   * itself:** its no is the permissive answer, so only `firstSendBar`
   * (`lib/http/person-bar.ts`) reads it, beside {@link trustedOrigin} and the
   * person, and a census holds that (ADR 261125-114705, amendment 15).
   */
  readonly markedCrossSite: boolean;
  /**
   * Whether the request named no `Origin`, or one of this server's own trusted
   * origins or hosts, by the person bar's own test (`isTrustedRequestOrigin`,
   * ADR 261125-114705, amendment 15).
   */
  readonly trustedOrigin: boolean;
  /**
   * Whether the request is a command in an agent's own shell on this computer and nothing a
   * browser or another computer could send (`isAgentShellDoor`, `routes/agent-shell-door.ts`): this computer, not the
   * network, no program credential, and no cookie, `Origin` or `Sec-Fetch-Site`. Only the
   * `agent-shell` caller bar reads it (DOR-5645).
   */
  readonly agentShellDoor: boolean;
  /**
   * Whether this call is a person's read on the capability's own REST path:
   * that path minted its person proof for an `observe` call (`personCaller`)
   * and the request carried no program credential at all, no `x-api-key` and
   * no bearer (`presentsProgramCredential`), login on or off. Never set for
   * `/invoke` (`dorkos call`) or MCP. A read that must not answer a caller
   * nobody named as the owner asks it (DOR-4972).
   */
  readonly personOnRestPath: boolean;
  /**
   * Whether the caller is the person at this computer, or on an encrypted connection, with no
   * program credential (a key, token or bearer): `requirePersonAtThisComputer`. Who goes on with
   * no sheet while no owner exists, as the chat connection routes asked (DOR-4978).
   */
  readonly personAtThisComputer: boolean;
  /**
   * The app window's id (`X-Client-Id`), validated, only for a capability that declares the
   * `clientId` request fact (`http.requestFacts`, DOR-4978). The mount refuses such a call
   * without one before it runs, so a handler finds it absent only below the mount, and fails closed.
   */
  readonly clientId?: string;
  /**
   * The settings write's bars for this request (`requestConfigWriteAuthority`,
   * `routes/config-write-authority.ts`), only for a capability that declares the `configWrite`
   * request fact. Nothing is asked until a handler asks it about `operator-only` settings.
   */
  readonly configWrite?: ConfigWriteAuthority;
  /**
   * The front-door bar for opening network access on this request (`lib/http/front-door-bar.ts`,
   * subject `network access`), only for the capability that declares the `frontDoorPerCall`
   * request fact. Nothing is asked until the handler runs it: the refusal, or `null`.
   */
  readonly frontDoorPerCall?: () => Problem | null;
  /**
   * The answers about its caller a capability declares (`http.callerFacts`), and no others. Absent
   * for a capability that declares none, and on MCP and in-process calls.
   */
  readonly callerFacts?: HttpCallerFacts;
  /**
   * What the settings read tells this caller about its own connection (`settingsCallerOf`,
   * `routes/config-caller.ts`), only for a capability that declares the `configCaller` request
   * fact. Nothing is worked out until a handler asks. A description, never authority.
   */
  readonly configCaller?: () => Promise<SettingsCaller>;
}
