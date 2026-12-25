/**
 * The settings write's bars for one request: the evidence only an HTTP request carries, as the
 * authority `applyGuardedConfigWrite` asks (DOR-467, DOR-505, DOR-2969). The capability mount
 * hands it to `config.update` as its `configWrite` request fact
 * (`capability-request-facts.ts`), built afresh on the asking request and on the confirm.
 *
 * @module routes/config-write-authority
 */
import type { RequestFacts } from '../http/request-facts.js';
import type { ConfigWriteAuthority } from '../services/core/operator/config-write.js';
import {
  OPERATOR_ONLY_CONFIG_CODE,
  OPERATOR_ONLY_CONFIG_ERROR,
} from '../services/core/operator/config-write-policy.js';
import { describeOperatorOnlyRefusal } from '../services/core/operator/operator-only-refusal.js';
import {
  frontDoorPathsOf,
  frontDoorSubjectOf,
} from '../services/core/operator/front-door-settings.js';
import { APPROVAL_TOKEN_HEADER, trustedCaller } from '../services/core/capabilities/index.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import {
  readCallerAuthority,
  refuseFrontDoorChange,
  refuseUnlessAccountOwner,
  requireOperatorCookieUnderLogin,
} from '../lib/caller-authority.js';

/**
 * The two bars `PATCH /api/config` puts in front of a guarded setting, expressed as the
 * authority `applyGuardedConfigWrite` asks. The SEQUENCE lives there, shared
 * with `dorkos config set` and the `config_patch` tool; what lives here is the
 * evidence only an HTTP request carries.
 *
 * The bars are named for what they CHECK, never for the order they run in
 * ("first", "bar 2"), because the order carries no meaning and ordinal names rot
 * the moment somebody reorders them, which already happened once and inverted
 * two comments.
 *
 * @param caller - The request's facts: the agent and approval headers, and the
 *   user the session gate resolved.
 * @returns The authority for this caller.
 */
export function requestConfigWriteAuthority(caller: RequestFacts): ConfigWriteAuthority {
  return {
    // The REST twin of the guard on `operator.config_patch` (DOR-467). PR #469
    // put the operator-only write policy on the capability surface, but this
    // route reaches the SAME write and had no policy check at all — and with
    // login off the session gate is a documented pass-through, so an agent with a
    // shell could `curl` straight past the guard whose whole promise is that
    // agents cannot change the settings protecting the instance.
    //
    // A patch touching one of those settings has to clear TWO bars, the cookie
    // bar and the agent bar. They refuse different callers and neither one
    // covers the other. Their order decides only WHICH refusal a caller that
    // fails both hears, never what is allowed: the cookie bar goes first so the
    // more specific answer wins, since "sign in first" is more use to a caller
    // than "only a person can change those" when both are true.
    refuseOperatorOnly(paths) {
      // ## THE COOKIE BAR — with login on, prove you are a person in the app
      // (DOR-505)
      //
      // The agent bar is cleared by omitting two headers, which anything
      // with a shell can do; under login-on that included a program holding one of
      // the person's per-user API keys, which the session gate accepts as the same
      // identity a browser session proves (DOR-474). It could write `auth.enabled`
      // here — voiding every approval this instance would ever enforce — while the
      // capability surface refused it that same write. Reproduced against a live
      // server, not reasoned. A session cookie is the one signal a header-stripping
      // caller cannot fake, and under login-on a real operator has one.
      //
      // At this computer it asks too once an owner exists (DOR-3330): the
      // person proves themselves once, with the password step-up, and the app
      // carries that session after. The app's own enable-login flow signs in
      // first for the same reason. With no owner yet, nobody can sign in, so
      // this bar allows and the agent bar below is the one left.
      //
      // A caller that names itself an agent, with nothing proved, hears the
      // agent bar's answer instead: it is the truer one for it.
      const namesAMachine =
        presentsAgentIdentity(caller) || caller.headers[APPROVAL_TOKEN_HEADER] !== undefined;
      const cookieRefusal =
        namesAMachine && !caller.user
          ? undefined
          : requireOperatorCookieUnderLogin(caller, 'the settings that protect this instance');
      if (cookieRefusal) {
        return {
          status: cookieRefusal.status,
          code: cookieRefusal.code,
          error: OPERATOR_ONLY_CONFIG_ERROR,
          message: cookieRefusal.error,
          paths: [...paths],
        };
      }

      // ## THE AGENT BAR — anything that names itself an agent is refused, in
      // every posture, and with no owner yet it is the only bar left
      //
      // The app must keep working: its own enable-login and disable-login
      // flows legitimately write `auth.enabled` through here, and under
      // `local-trust` nothing distinguishes the app's request from any other
      // loopback caller. So this bar is skipped for a caller that presents no
      // agent identity and no approval token, and applied to everyone else.
      //
      // ### Do not read `trusted-caller.ts`'s invariant as covering this
      //
      // That module justifies its escape with "whoever may decide an approval may
      // act without one", which rests on the two-step path existing: ask, get the
      // 202, grant it, retry. For operator-only config paths THERE IS NO SUCH
      // PATH. `operator.config_patch` is tier `act`, so its refusal is not an
      // approval gate at all — the capability twin refuses these paths
      // unconditionally, with no approval that could ever unlock them
      // (`OPERATOR_TOOL_AUTHORITY`). For this one effect the trusted escape
      // grants something the two-step path cannot, which is exactly what the
      // cookie bar takes back in the posture where DorkOS has the evidence to.
      if (!trustedCaller(readCallerAuthority(caller))) {
        return {
          status: 403,
          code: OPERATOR_ONLY_CONFIG_CODE,
          error: OPERATOR_ONLY_CONFIG_ERROR,
          message: describeOperatorOnlyRefusal(paths),
          paths: [...paths],
        };
      }

      // ## THE OWNER BAR — the DorkOS account's settings are its owner's alone
      //
      // `cloud.*` holds the account link's credential and which work runs on
      // DorkOS credits, the same things `/api/cloud/*` guards with the owner
      // bar (DOR-2652). Without it here, a signed-in person who does not own
      // this DorkOS could do through a settings patch what those routes refuse.
      // `heartbeats.triageOnCredits` spends the same account's credits.
      const cloudPaths = paths.filter(
        (path) =>
          path.startsWith('cloud.') ||
          path === 'heartbeats.triageOnCredits' ||
          path.startsWith('computers.')
      );
      if (cloudPaths.length > 0 && refuseUnlessAccountOwner(caller) !== undefined) {
        return {
          status: 403,
          code: 'owner_only',
          error: OPERATOR_ONLY_CONFIG_ERROR,
          message: 'Only the owner of this DorkOS can change its DorkOS account settings.',
          paths: cloudPaths,
        };
      }

      // ## THE FRONT-DOOR BAR — how DorkOS is reached is changed at this computer
      //
      // The Owner-only front-door settings (`front-door-settings.ts`, DOR-2969)
      // take the bar every front-door route runs: the owner, using the app, at
      // this computer. Never the network, a tunnel, the relay, an agent or a key, so
      // a device reached from outside cannot widen its own reach.
      const frontDoorPaths = frontDoorPathsOf(paths);
      const frontDoor =
        frontDoorPaths.length > 0
          ? refuseFrontDoorChange(caller, frontDoorSubjectOf(frontDoorPaths[0]!))
          : undefined;
      if (frontDoor) {
        const { status, code, error } = frontDoor;
        return { status, code, error, message: error, paths: frontDoorPaths };
      }

      return undefined;
    },
  };
}
