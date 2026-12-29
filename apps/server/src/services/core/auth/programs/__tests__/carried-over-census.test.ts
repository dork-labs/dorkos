/**
 * What a carried-over program can reach through the capability doors
 * (DOR-5313, Security t2d condition a): PR2 adds no power a carried-over key
 * can reach. The posture is the real one for such a key: login off, an owner
 * account present (every key has one), the request from this computer with
 * the key and no agent identity.
 *
 * Every capability boot can compose (`composeCapabilityRegistryForDocs`, which
 * `dorkos-registry.test.ts` pins to boot with every domain on) is taken
 * through the door rules a key meets, in the dispatcher's order, each with
 * the real function where one decides:
 *
 * - no HTTP surface: a key has no door to it;
 * - `audience: 'person'` without the person bar: the registry wants a person
 *   proof, and `personCaller` mints none for a request that presents a key;
 * - the account-decision bar: its pass is the owner's alone, and the
 *   `chat-turn` bar wants a chat's own live turn (an agent token), so the
 *   registry's `callerBarContext` refuses a key at either; the `agent-shell`
 *   bar (DOR-5645) wants that too, and only through its own door, which a
 *   request carrying a key never is;
 * - the `space-owner` bar (DOR-4978), run as the mount runs it: a key is never the owner;
 * - the `mini-app` bar (DOR-4978): a write behind it has a `person` answer in `KEY_WRITES`, so
 *   the key rule the mount runs refuses every key, whatever its level. Its forward reads run the
 *   forward read bar here; its room reads are listed, as on the paths they had;
 * - the `program` bar (DOR-5463) admits exactly a key: a program's claims on
 *   work are its own to take, so those doors are reached on purpose;
 * - the `connector-program` bar admits exactly a key too: a program's own reads of the
 *   connected apps, as their hand routes had it; the `connector-requester` bar admits one beside
 *   the owner, to ask for a change the owner still decides;
 * - a confirm-first hold with no condition: it waits for the owner's password
 *   at this computer, which a key never gives;
 * - the person bar, run as the mount runs it (`assessPerson`, on the
 *   capability's own method; behind `this-computer` the place after it, which
 *   this computer's request meets): with login off and an owner present it lets a
 *   key through on a read (GET or HEAD) only, and asks a write for the owner's
 *   signed-in session, which a key is not;
 * - past the person bar, the handler: each such capability is invoked through
 *   the real registry with a program's pass, and a handler that refuses a
 *   program (`PERSON_ONLY`) keeps it out. The prepared-chat handler likewise
 *   requires a verified agent binding, which a program key cannot supply.
 *
 * What is left is what the key reaches, pinned in
 * `carried-over-reach.snapshot.json`; joining it is a reviewed edit there.
 * PR2 changed no other capability's declaration, so the set without the
 * `program.*` rows, which are never in it, was PR1's. Later steps join it only
 * by a reviewed edit there: the computer record's two reads
 * (`space-computers.*`, W5) answer a key with the narrowed view, and the page
 * doors (`page.*`, PS5) take a program as a caller that is not the person, as
 * spec `publish-and-share` §9 has it; the DorkOS Publish key's doors
 * (`publishing.*`) stay out, refused by their handler. What a listed door
 * answers is out of scope: the hand-route reads PR2 takes away
 * (`clearsTheAgentBar`) have their rows in
 * `routes/__tests__/program-guarded-reads.test.ts`, and the read answers in
 * `routes/__tests__/capability-request-facts.test.ts`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { user as userTable } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';

import type { PreparedStartOwner } from '../../../../conversations/chat-messages/spin-off/prepared-start-owner.js';
import type { RequestFacts } from '../../../../../http/request-facts.js';
import { assessPerson } from '../../../../../lib/http/person-bar.js';
import { assessThisComputer } from '../../../../../lib/http/this-computer-bar.js';
import { assessAccountOwner } from '../../../../../lib/http/account-owner-bar.js';
import { assessPersonAtThisComputer } from '../../../../../lib/http/person-at-this-computer-bar.js';
import { assessFrontDoor } from '../../../../../lib/http/front-door-bar.js';
import { assessDecisionAuthority } from '../../../../../lib/http/decision-authority-bar.js';
import { assessDecisionSubject } from '../../../../../lib/http/decision-subject-bar.js';
import {
  resolveProgramPrincipal,
  resolveReviewProgram,
  resolveReviewRequester,
} from '../../../../../lib/http/connector-program-bar.js';
import { createServerPrincipal } from '../../../../connectors/principal/server-principal.js';
import { refuseUntrustedSourceWrite } from '../../../../../lib/http/package-source-bar.js';
import { assessPlace } from '../../../../../lib/http/place-bar.js';
import { assessLocalBrowser } from '../../../../../lib/http/local-browser-bar.js';
import { assessSpaceOwner } from '../../../../../routes/space-owner-bar.js';
import { createRoomSubsystem, setRoomService } from '../../../../rooms/index.js';
import { refuseForwardRead } from '../../../../../routes/extensions-forward-bar.js';
import { keyWritesOf } from '../../../../../lib/program-reach/key-writes.js';
import '../../../../../__tests__/wire-member-directory.js';
import { runsPersonBar } from '@dorkos/shared/capabilities';
import { harnessWriteDomain } from '../../../runtime-doors/settings/harness-write-capabilities.js';
import { thisComputerSwitches } from '../../../runtime-doors/this-computer-switches.js';
import { configManager, initConfigManager } from '../../../config-manager.js';
import { initAuth } from '../../index.js';
import {
  CapabilityToolError,
  composeRegistry,
  personCaller,
  type CapabilityDefinition,
  type CapabilityRegistry,
} from '../../../capabilities/index.js';
import { assertCallerProofs } from '../../../capabilities/trusted-caller.js';
import {
  callerBarContext,
  personBarPassed,
  thisComputerPassed,
} from '../../../capabilities/context/owner-authority.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import { extensionApproveCapabilities } from '../../../../extensions/http-capabilities/extension-approve-capabilities.js';
import {
  answerOwnDecisionCapability,
  extensionDecisionAnswerCapabilities,
} from '../../../../extensions/http-capabilities/extension-decision-answer-capabilities.js';
import { setProjectSettingsCapability } from '../../../../extensions/http-capabilities/extension-project-settings-capability.js';
import { extensionRoomCapabilities } from '../../../../extensions/http-capabilities/extension-room-capabilities.js';
import { extensionStartWorkCapabilities } from '../../../../extensions/http-capabilities/extension-start-work-capability.js';
import { extensionPersonDomain } from '../../../../extensions/http-capabilities/extension-person-capabilities.js';
import { extensionSwitchCapabilities } from '../../../../extensions/http-capabilities/extension-switch-capabilities.js';
import { directoryDomain } from '../../../directory/directory-capabilities.js';
import { agentPlacementDomain } from '../../../../space-computers/placement-capabilities.js';
import { spaceComputersDomain } from '../../../../space-computers/space-computer-capabilities.js';
import { conformancePersonDoorDeps } from '../../../capabilities/__tests__/capability-conformance-person-doors.js';
import { conformanceSampleInputs } from '../../../capabilities/__tests__/capability-conformance-samples.js';
import { telemetryDestinationDomain } from '../../../../telemetry/sink/destination-capabilities.js';
import { programDomain } from '../program-capabilities.js';
import { publishingDomain } from '../../../../publishing/index.js';
import { taskViewDomain } from '../../../../tasks/view/task-view-capabilities.js';
import {
  getSendPolicyCapability,
  setSendPolicyCapability,
} from '../../../../mesh/send-policy/send-policy-capabilities.js';
import { keepCreditsOutOfProjectCapability } from '../../../runtime-doors/account-rules/project-credits-capability.js';

import { accountRuleCapabilities } from '../../../runtime-doors/account-rules/account-rule-capabilities.js';
import '../../../../../__tests__/wire-member-directory.js';

/** The domains that hold every person-barred capability, with stand-in deps. */
const BARRED_DOMAINS = [
  // Syncing a project's agent files, and moving a skill (DOR-4978): the person bar refuses a key.
  harnessWriteDomain,
  // Which Claude accounts work in which projects (DOR-4978): the person bar refuses a key.
  { name: 'runtimes', capabilities: [...accountRuleCapabilities] },
  programDomain,
  extensionPersonDomain,
  // A person's yes to a mini app's code, and its project settings: the person bar refuses a key.
  {
    name: 'extensions',
    capabilities: [...extensionApproveCapabilities, setProjectSettingsCapability],
  },
  // A person's switches for one mini app (DOR-4978): the person bar refuses a key.
  { name: 'extensions', capabilities: [...extensionSwitchCapabilities] },
  // Answering what a mini app asked (DOR-4978): the person bar refuses a key.
  {
    name: 'extensions',
    capabilities: [...extensionDecisionAnswerCapabilities, answerOwnDecisionCapability],
  },
  // Which rooms a mini app uses, and a chat it starts (DOR-4978): the person bar refuses a key.
  {
    name: 'extensions',
    capabilities: [...extensionRoomCapabilities, ...extensionStartWorkCapabilities],
  },
  directoryDomain,
  spaceComputersDomain,
  // Moving an agent to another computer (W18): the person bar refuses a key.
  agentPlacementDomain,
  telemetryDestinationDomain,
  publishingDomain,
  // A schedule's connected-app reads, for its card (DOR-4832).
  taskViewDomain,
  // Who may message an agent directly (DOR-5314): the handler refuses a key.
  { name: 'agent', capabilities: [getSendPolicyCapability, setSendPolicyCapability] },
  // Keeping credits out of a chat's project (DOR-4978): the person bar refuses a key.
  { name: 'runtimes', capabilities: [keepCreditsOutOfProjectCapability] },
  // A person's switches at this computer (DOR-4978), over an empty line.
  {
    name: 'system',
    capabilities: thisComputerSwitches(() => ({
      loadGateLine: () => ({ jobs: [] }),
      actOnLoadGateJob: () => ({ result: 'not-found' }),
      shellCheck: () => ({ down: false, full: false, canContinue: false, continuing: false }),
      continueWithoutShellCheck: () => false,
      recordSwitch: () => undefined,
    })),
  },
];

const SNAPSHOT = new URL('./carried-over-reach.snapshot.json', import.meta.url);
const OWNER = 'user-owner';

/** A request that presents a key, with login off and no agent identity. */
const KEY_REQUEST = {
  agentIdentityPresented: false,
  approvalTokenPresented: false,
  loginEnabled: () => false,
  authorizationPresented: true,
};

/** The same request as the person bar reads it: from this computer, with the owner's key. */
function keyFacts(method: string): RequestFacts {
  return {
    headers: { host: 'localhost', authorization: 'Bearer made-up-carried-key' },
    peerAddress: '127.0.0.1',
    forwardedAddress: '127.0.0.1',
    connectionEncrypted: false,
    method: method.toUpperCase(),
    ingress: 'direct',
    user: { userId: OWNER, credential: 'api-key' },
    agentIdentity: undefined,
  };
}

const SAMPLES = conformanceSampleInputs({ sandboxCwd: '/x', roomId: 'r', roomSlug: 'r' });

/** Person-only capability doors that intentionally remain in the carried-over reach snapshot. */
const PERSON_ONLY_REACH_TABLE = [
  {
    id: 'approvals.list_declined_hooks',
    reason: 'With login off its bar admits a key on this read, as it did on the hand route.',
  },
  {
    id: 'system.load_gate_waiting',
    reason: 'The read-only waiting line is an intentional residual of the no-login posture.',
  },
  {
    id: 'instructions.view_template',
    reason: 'A read. With login off, a carried-over key reached it on its old path too.',
  },
  {
    id: 'instructions.view_agent',
    reason: 'A read. With login off, a carried-over key reached it on its old path too.',
  },
] as const;

/** Whether an error is a refusal of the caller: never a crash in a stand-in. */
function refusesTheCaller(error: unknown): boolean {
  const code = (error as { payload?: { code?: unknown } }).payload?.code;
  if (typeof code !== 'string') return false;
  return code.endsWith('PERSON_ONLY') || code === 'CHAT_TOKEN_REQUIRED';
}

/** Where a key stops on its way to a capability, or `reached`. */
type Verdict =
  | 'no-door'
  | 'person-proof'
  | 'account-decision'
  | 'account-owner'
  | 'person-at-this-computer'
  | 'front-door'
  | 'local-browser'
  | 'decision-authority'
  | 'package-source'
  | 'space-owner'
  | 'place'
  | 'connector-program'
  | 'connector-requester'
  | 'chat-turn'
  | 'agent-shell'
  | 'key-rule'
  | 'space-owner'
  | 'held'
  | 'person-bar'
  | 'handler'
  | 'reached';

/**
 * Where a key stops on its way to this capability's handler.
 *
 * @param capability - One capability.
 * @param barred - The registry the person-barred ones are invoked through.
 */
async function verdictOf(
  capability: CapabilityDefinition,
  barred: CapabilityRegistry
): Promise<Verdict> {
  const http = capability.surfaces.http;
  if (!http) return 'no-door';
  const person = personCaller(KEY_REQUEST);
  try {
    assertCallerProofs(capability.id, capability, person ? { person } : {});
  } catch (error) {
    if (refusesTheCaller(error)) return 'person-proof';
    throw error;
  }
  if (
    http.callerBar === 'account-decision' ||
    http.callerBar === 'chat-turn' ||
    http.callerBar === 'agent-shell'
  ) {
    try {
      await callerBarContext(capability, {}, {});
    } catch (error) {
      if (refusesTheCaller(error)) return http.callerBar;
      throw error;
    }
  }
  if (capability.confirmFirst && capability.confirmFirst.when === undefined) return 'held';
  if (capability.id.startsWith('runtime-control.')) {
    // Present dependencies so a missing owner cannot hide a missing caller check.
    const deps = { logger: noopLogger, registry: barred, preparedStarts: {} as PreparedStartOwner };
    const input = capability.input.parse(SAMPLES[capability.id] ?? {});
    try {
      await capability.invoke(deps, input, {
        caller: { kind: 'program', accountId: OWNER, keyId: 'fixture-key' },
      });
    } catch (error) {
      const payload = error instanceof CapabilityToolError ? error.payload : undefined;
      if ((payload as { code?: string } | undefined)?.code === 'AGENT_IDENTITY_UNVERIFIED')
        return 'handler';
      throw error;
    }
    return 'reached';
  }
  // The install's owner (DOR-4978): a key is never the owner's browser session.
  if (http.callerBar === 'account-owner') {
    const refused = assessAccountOwner(keyFacts(http.method), http.accountOwnerCopy!);
    return refused ? 'account-owner' : 'reached';
  }
  // A person here (DOR-4978): a key is never a person, here or anywhere.
  if (http.callerBar === 'person-at-this-computer') {
    const refused = assessPersonAtThisComputer(
      keyFacts(http.method),
      http.personAtThisComputerCopy!
    );
    return refused ? 'person-at-this-computer' : 'reached';
  }
  // The owner-only front door (DOR-4978): its subject's refusal, which never takes a key.
  if (http.callerBar === 'front-door') {
    const refused = assessFrontDoor(keyFacts(http.method), http.frontDoorSubject!);
    return refused ? 'front-door' : 'reached';
  }
  // The Agent browser's human controls (DOR-4978): its own decision, whose agent bar never takes a key.
  if (http.callerBar === 'local-browser') {
    const refused = assessLocalBrowser(keyFacts(http.method), http.localBrowserPersonOnly);
    return refused ? 'local-browser' : 'reached';
  }
  // A permission write's two bars (DOR-4978): an API key is never a person's browser session. A
  // surface that names a subject runs that subject's check, and some of those let a key through.
  if (http.callerBar === 'decision-authority') {
    const facts = keyFacts(http.method);
    const outcome = http.decisionSubject
      ? assessDecisionSubject(facts, http.decisionSubject)
      : assessDecisionAuthority(facts);
    return outcome.ok ? 'reached' : 'decision-authority';
  }
  // Where packages come from: with an owner, only the person's session, never a key.
  if (http.callerBar === 'package-source') {
    const refused = refuseUntrustedSourceWrite(keyFacts(http.method), http.packageSourceWrite!);
    return refused ? 'package-source' : 'reached';
  }
  // The owner's spaces (DOR-4978): the owner check asks for a writer even on a read, never a key.
  if (http.callerBar === 'space-owner') {
    return assessSpaceOwner(keyFacts(http.method)).ok ? 'reached' : 'space-owner';
  }
  // A mini app's own writes (DOR-4978): no key may, whatever its level.
  if (http.callerBar === 'mini-app') {
    if (http.miniAppDoor === 'forward-read' || http.miniAppDoor === 'forward-agents-read') {
      return refuseForwardRead(keyFacts(http.method)) ? 'key-rule' : 'reached';
    }
    const rule = keyWritesOf({ user: { credential: 'api-key', credentialId: 'made-up-key' } })!;
    return rule.refusal(capability.id, capability.tier)?.code === 'person_only'
      ? 'key-rule'
      : 'reached';
  }
  // Where the caller is, never who: the key's request is from this computer, so it goes on.
  if (http.callerBar === 'place') {
    return assessPlace(keyFacts(http.method), http.placeSentence!) ? 'place' : 'reached';
  }
  // A program's own connector reads: their hand routes' own check, which exists to let a key in.
  // Asking for a change is a program's too, by the same key.
  if (http.callerBar === 'connector-program' || http.callerBar === 'connector-requester') {
    const facts = {
      ...keyFacts(http.method),
      user: { userId: OWNER, credential: 'api-key', credentialId: 'fixture-key' },
    } as const;
    const owner = { kind: 'user', userId: OWNER } as const;
    const policy = {
      resolveOwner: () => owner,
      loginEnabled: () => false,
      programPrincipals: {
        mint: () => createServerPrincipal({ kind: 'program', owner, credentialId: 'fixture-key' }),
      },
    };
    const check =
      http.callerBar === 'connector-requester' ? resolveReviewRequester : resolveReviewProgram;
    const outcome =
      http.connectorProgramDoor === 'access'
        ? resolveProgramPrincipal(facts, policy)
        : check(facts, policy);
    return outcome.ok ? 'reached' : http.callerBar;
  }
  if (!runsPersonBar(http.callerBar)) return 'reached';
  // `this-computer` is the person bar, then the place: the key's request is from this computer.
  const here = http.callerBar === 'this-computer';
  const assess = here ? assessThisComputer : assessPerson;
  if (assess(keyFacts(http.method), http.personCopy!) !== null) return 'person-bar';
  try {
    await barred.invoke(capability.id, SAMPLES[capability.id] ?? {}, {
      personBar: here ? thisComputerPassed('program') : personBarPassed('program'),
    });
  } catch (error) {
    return refusesTheCaller(error) ? 'handler' : 'reached';
  }
  return 'reached';
}

/**
 * Each capability's verdict, by id.
 *
 * @param capabilities - The capabilities to take through the rules.
 */
async function verdicts(
  capabilities: readonly CapabilityDefinition[]
): Promise<Map<CapabilityDefinition['id'], Verdict>> {
  const barred = composeRegistry(BARRED_DOMAINS, {
    logger: noopLogger,
    ...conformancePersonDoorDeps,
  } as never);
  const out = new Map<CapabilityDefinition['id'], Verdict>();
  for (const capability of capabilities)
    out.set(capability.id, await verdictOf(capability, barred));
  return out;
}

let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'dorkos-carried-over-census-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: false });
  const db = createTestDb();
  initAuth(db, home);
  // The space-owner bar resolves its caller as a room author.
  setRoomService(createRoomSubsystem({ db }).service);
  const now = new Date();
  db.insert(userTable)
    .values({
      id: OWNER,
      name: 'Owner',
      email: 'owner@made-up.test',
      createdAt: now,
      updatedAt: now,
    })
    .run();
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('what a carried-over program can reach (Security t2d, condition a)', () => {
  const all = composeCapabilityRegistryForDocs().capabilities;
  const byId = new Map(all.map((capability) => [capability.id, capability]));

  it('is the pinned set, which no program door joins', async () => {
    const found = await verdicts(all);
    const reach = [...found]
      .filter(([, verdict]) => verdict === 'reached')
      .map(([id]) => {
        const capability = byId.get(id)!;
        const { method, path: route } = capability.surfaces.http!;
        return `${id} ${method.toUpperCase()} ${route} (${capability.tier})`;
      })
      .sort();
    expect(reach).toEqual(JSON.parse(readFileSync(SNAPSHOT, 'utf8')));
    // Each program door stops a key at the check meant for it: the hold for a
    // make, the person bar for a write, the handler for the one read.
    expect(
      Object.fromEntries([...found].filter(([id]) => id.startsWith('program.')).sort())
    ).toEqual({
      'program.create': 'held',
      'program.list': 'handler',
      'program.revoke': 'person-bar',
      'program.update': 'person-bar',
    });
  });

  it('stops the key at the space-owner bar for being a key, not for a missing service', () => {
    const owner: RequestFacts = {
      ...keyFacts('GET'),
      headers: { host: 'localhost' },
      user: { userId: OWNER, credential: 'cookie', sessionId: 'session-1' },
    };
    expect(assessSpaceOwner(owner).ok).toBe(true);
    expect(assessSpaceOwner(keyFacts('GET')).ok).toBe(false);
  });

  it('invokes every person-barred capability boot composes, so a new one is counted', () => {
    const barredIds = (domains: readonly { capabilities: readonly CapabilityDefinition[] }[]) =>
      domains
        .flatMap((d) => d.capabilities)
        .filter((c) => runsPersonBar(c.surfaces.http?.callerBar))
        .map((c) => c.id)
        .sort();
    expect(barredIds([{ capabilities: all }])).toEqual(barredIds(BARRED_DOMAINS));
  });

  it('accounts for every person-only door a carried-over key reaches', () => {
    const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as string[];
    const reached = new Set(snapshot.map((row) => row.split(' ')[0]));
    const personOnlyReached = all
      .filter((capability) => capability.surfaces.http?.audience === 'person')
      .filter((capability) => reached.has(capability.id));
    const tableIds = new Set<string>(PERSON_ONLY_REACH_TABLE.map((row) => row.id));

    expect(
      personOnlyReached
        .filter((capability) => !tableIds.has(capability.id))
        .map((capability) => capability.id)
    ).toEqual([]);
    expect(
      PERSON_ONLY_REACH_TABLE.filter(
        (row) => !personOnlyReached.some((capability) => capability.id === row.id)
      ).map((row) => row.id)
    ).toEqual([]);
  });
});
