/**
 * The caller bars the capability mount runs with a surface's person copy (`http.personCopy`,
 * DOR-4978): `person` and `this-computer`; the `account-owner` and `person-at-this-computer`
 * bars, each with the surface's own two sentences (`http.accountOwnerCopy`,
 * `http.personAtThisComputerCopy`); the `front-door` bar, for the surface's declared
 * subject (`http.frontDoorSubject`); and the `local-browser` bar, with the surface's person
 * sentence where it names one (`http.localBrowserPersonOnly`); and the `decision-authority` bar,
 * in its one sentence, or as the surface's declared subject says (`http.decisionSubject`); and the
 * `package-source` bar, for the surface's declared write (`http.packageSourceWrite`); and the `place`
 * bar, which asks only where the caller is, in the surface's sentence (`http.placeSentence`); and the
 * `mini-app` bar, for the surface's declared door (`http.miniAppDoor`, `mini-app-bar.ts`). Each runs on
 * the real inbound request the dispatcher hands it (`capability-dispatch.ts`), on the REST path and on `/invoke`
 * alike, and on a pass mints that bar's own pass, never a person proof.
 *
 * @module routes/capability-person-bars
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';
import type { Problem } from '@dorkos/shared/problem';

import type { RequestFacts } from '../http/request-facts.js';
import { presentsProgramCredential } from '../lib/http/program-credential.js';
import { assessPerson } from '../lib/http/person-bar.js';
import { assessThisComputer } from '../lib/http/this-computer-bar.js';
import { assessAccountOwner, assessAccountOwnerPlace } from '../lib/http/account-owner-bar.js';
import { assessPersonAtThisComputer } from '../lib/http/person-at-this-computer-bar.js';
import { assessFrontDoor } from '../lib/http/front-door-bar.js';
import { assessLocalBrowser } from '../lib/http/local-browser-bar.js';
import { assessDecisionAuthority } from '../lib/http/decision-authority-bar.js';
import { assessDecisionSubject } from '../lib/http/decision-subject-bar.js';
import { refuseUntrustedSourceWrite } from '../lib/http/package-source-bar.js';
import { assessPlace } from '../lib/http/place-bar.js';
import {
  accountOwnerPassed,
  frontDoorPassed,
  personAtThisComputerPassed,
  localBrowserPassed,
  packageSourcePassed,
  personBarPassed,
  thisComputerPassed,
  type AccountDecisionPass,
  type PersonBarPass,
} from '../services/core/capabilities/context/owner-authority.js';
import type { ConnectorProgramPass } from '../services/core/capabilities/context/connector-program-pass.js';
import type { ConnectorRequesterPass } from '../services/core/capabilities/context/connector/connector-requester-pass.js';
import { decisionAuthorityPassed } from '../services/core/capabilities/context/decision-authority-pass.js';
import { placePassed, type PlacePass } from '../services/core/capabilities/context/place-pass.js';
import type { MiniAppPass } from '../services/core/capabilities/context/mini-app-pass.js';
import { miniAppCheck } from './mini-app-bar.js';
import { spaceOwnerCheck } from './space-owner-bar.js';
import type { FindMiniApp } from './mini-app-caller-doors.js';

/** The passes a caller bar mints, as `registry.invoke` takes them. */
export interface CallerBarPasses {
  accountDecision?: AccountDecisionPass;
  personBar?: PersonBarPass;
  placePass?: PlacePass;
  connectorProgramPass?: ConnectorProgramPass;
  connectorRequesterPass?: ConnectorRequesterPass;
  miniAppPass?: MiniAppPass;
}

/**
 * Only the passes a call carries, as `registry.invoke` takes them.
 *
 * @param call - The call the dispatcher runs.
 */
export function passesOf(call: CallerBarPasses): CallerBarPasses {
  return {
    ...(call.accountDecision ? { accountDecision: call.accountDecision } : {}),
    ...(call.personBar ? { personBar: call.personBar } : {}),
    ...(call.placePass ? { placePass: call.placePass } : {}),
    ...(call.connectorProgramPass ? { connectorProgramPass: call.connectorProgramPass } : {}),
    ...(call.connectorRequesterPass ? { connectorRequesterPass: call.connectorRequesterPass } : {}),
    ...(call.miniAppPass ? { miniAppPass: call.miniAppPass } : {}),
  };
}

/**
 * What a caller bar decided for one request: its pass and the caller's kind
 * tag, or its refusal. The tag is all a held call keeps (DOR-4978, Security
 * t1j): `person` or `program` behind a person bar, the owner (hashed) behind
 * the account-decision bar.
 */
type CallerBarOutcome =
  | { readonly ok: true; readonly tag: string; readonly passes: CallerBarPasses }
  | { readonly ok: false; readonly problem: Problem };

/** A capability's caller bar, run in full on whichever request it is handed. */
export type CallerBarCheck = (facts: RequestFacts) => CallerBarOutcome;

/** Who a bar let through, never more: a key is a program, even with login off. */
function callerOf(facts: RequestFacts): 'person' | 'program' {
  return presentsProgramCredential(facts) || facts.user?.credential === 'api-key'
    ? 'program'
    : 'person';
}

/**
 * The `account-owner` bar: `refuseUnlessAccountOwner` on the real request, in the surface's own
 * sentences (compose requires them), after the place it asks for, if it asks (`http.accountOwnerPlace`).
 *
 * @param http - The capability's HTTP surface.
 */
function accountOwnerCheck(http: HttpSurface): CallerBarCheck {
  const place = http.accountOwnerPlace;
  return (facts) => {
    const refused =
      (place === undefined ? null : assessAccountOwnerPlace(facts, place)) ??
      assessAccountOwner(facts, http.accountOwnerCopy!);
    if (refused) return { ok: false, problem: refused };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `account-owner-bar:${caller}`,
      passes: { personBar: accountOwnerPassed(caller) },
    };
  };
}

/**
 * The `person-at-this-computer` bar: `requirePersonAtThisComputer` on the real request, in the
 * surface's own sentences (compose requires them).
 *
 * @param http - The capability's HTTP surface.
 */
function personAtThisComputerCheck(http: HttpSurface): CallerBarCheck {
  return (facts) => {
    const refused = assessPersonAtThisComputer(facts, http.personAtThisComputerCopy!);
    if (refused) return { ok: false, problem: refused };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `person-at-this-computer-bar:${caller}`,
      passes: { personBar: personAtThisComputerPassed(caller) },
    };
  };
}

/**
 * The `front-door` bar: its subject's refusal function, the one its hand routes run, on the real
 * request (compose requires the subject).
 *
 * @param http - The capability's HTTP surface.
 */
function frontDoorCheck(http: HttpSurface): CallerBarCheck {
  return (facts) => {
    const refused = assessFrontDoor(facts, http.frontDoorSubject!);
    if (refused) return { ok: false, problem: refused };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `front-door-bar:${caller}`,
      passes: { personBar: frontDoorPassed(caller) },
    };
  };
}

/**
 * The `local-browser` bar: the Agent browser's own decision, the one its hand routes run, on the
 * real request, then its person check where the surface names one.
 *
 * @param http - The capability's HTTP surface.
 */
function localBrowserCheck(http: HttpSurface): CallerBarCheck {
  return (facts) => {
    const refused = assessLocalBrowser(facts, http.localBrowserPersonOnly);
    if (refused) return { ok: false, problem: refused };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `local-browser-bar:${caller}`,
      passes: { personBar: localBrowserPassed(caller) },
    };
  };
}

/**
 * The `decision-authority` bar: the permission writes' two bars on the real request, or the check
 * of the subject the surface names. Its pass carries the posture and the signed-in account, so the
 * write records who made it; the tag names the posture, so a confirm under another posture is refused.
 *
 * @param http - The capability's HTTP surface.
 */
function decisionAuthorityCheck(http: HttpSurface): CallerBarCheck {
  const subject = http.decisionSubject;
  return (facts) => {
    const outcome =
      subject === undefined
        ? assessDecisionAuthority(facts)
        : assessDecisionSubject(facts, subject);
    if (!outcome.ok) return { ok: false, problem: outcome.problem };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `decision-authority-bar:${caller}:${outcome.posture}`,
      passes: {
        personBar: decisionAuthorityPassed(caller, outcome.posture, facts.user?.userId, subject),
      },
    };
  };
}

/**
 * The `package-source` bar: the function `/api/marketplace/sources` runs, on the real request,
 * for the surface's write (compose requires it).
 *
 * @param http - The capability's HTTP surface.
 */
function packageSourceCheck(http: HttpSurface): CallerBarCheck {
  return (facts) => {
    const refused = refuseUntrustedSourceWrite(facts, http.packageSourceWrite!);
    if (refused) return { ok: false, problem: refused };
    const caller = callerOf(facts);
    return {
      ok: true,
      tag: `package-source-bar:${caller}`,
      passes: { personBar: packageSourcePassed(caller) },
    };
  };
}

/**
 * The `place` bar: whether the real request is at this computer, in the surface's own sentence
 * (compose requires it). It never asks who is calling, so its tag names nobody.
 *
 * @param http - The capability's HTTP surface.
 */
function placeCheck(http: HttpSurface): CallerBarCheck {
  return (facts) => {
    const refused = assessPlace(facts, http.placeSentence!);
    if (refused) return { ok: false, problem: refused };
    return { ok: true, tag: 'place-bar', passes: { placePass: placePassed() } };
  };
}

/**
 * The `person`, `this-computer`, `account-owner`, `person-at-this-computer`, `front-door`,
 * `local-browser`, `decision-authority`, `package-source`, `place`, `mini-app` or `space-owner` bar
 * for a surface that declares one, or `undefined`.
 *
 * @param http - The capability's HTTP surface; its copy is the definition's own (compose requires it).
 * @param input - The call's raw input, whose `id` names the mini app a `mini-app` bar is about.
 * @param findMiniApp - Finds an installed mini app, for the `mini-app` bar.
 */
export function personBarCheck(
  http: HttpSurface,
  input?: unknown,
  findMiniApp?: FindMiniApp
): CallerBarCheck | undefined {
  const bar = http.callerBar;
  if (bar === 'account-owner') return accountOwnerCheck(http);
  if (bar === 'person-at-this-computer') return personAtThisComputerCheck(http);
  if (bar === 'front-door') return frontDoorCheck(http);
  if (bar === 'local-browser') return localBrowserCheck(http);
  if (bar === 'decision-authority') return decisionAuthorityCheck(http);
  if (bar === 'package-source') return packageSourceCheck(http);
  if (bar === 'place') return placeCheck(http);
  if (bar === 'mini-app') return miniAppCheck(http, input, findMiniApp);
  if (bar === 'space-owner') return spaceOwnerCheck(http);
  if (bar !== 'person' && bar !== 'this-computer') return undefined;
  const assess = bar === 'person' ? assessPerson : assessThisComputer;
  return (facts) => {
    const refused = assess(facts, http.personCopy!);
    if (refused) return { ok: false, problem: refused.body };
    const caller = callerOf(facts);
    const personBar = bar === 'person' ? personBarPassed(caller) : thisComputerPassed(caller);
    return { ok: true, tag: `${bar}-bar:${caller}`, passes: { personBar } };
  };
}
