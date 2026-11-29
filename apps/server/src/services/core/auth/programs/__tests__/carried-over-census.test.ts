/**
 * What a carried-over program can reach through the capability doors
 * (DOR-5313, Security t2d condition a): PR2 adds no power a carried-over key
 * can reach, with a carried-over key at the lowest level, untrusted, reaching
 * all chats, and login off (the posture in which the person bar lets a key
 * through, DOR-505).
 *
 * Every capability boot can compose (`composeCapabilityRegistryForDocs`, which
 * `dorkos-registry.test.ts` pins to boot with every domain on) is taken
 * through the door rules a key meets, in the dispatcher's order, each with
 * the real function where one decides:
 *
 * - no HTTP surface: a key has no door to it;
 * - `audience: 'person'` without the person bar: the registry wants a person
 *   proof, and `personCaller` mints none for a request that presents a key;
 * - the account-decision bar: its pass is the owner's alone, so the
 *   registry's `callerBarContext` refuses a call without it;
 * - a confirm-first hold with no condition: it waits for the owner's password
 *   at this computer, which a key never gives;
 * - the person bar: with login off it lets a key through as a `program`, so
 *   each such capability is invoked through the real registry with that pass,
 *   and a handler that refuses a program (`PERSON_ONLY`) keeps it out.
 *
 * What is left is what the key clears, pinned in
 * `carried-over-reach.snapshot.json`. Joining it is a reviewed edit there. The
 * same rules over the registry without the program domain give the same set,
 * so the program doors add nothing; PR2 changes no other capability's
 * declaration, so that set is PR1's. The hand-route reads PR2 takes away
 * (`clearsTheAgentBar`) are outside this set and have their rows in
 * `routes/__tests__/program-guarded-reads.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';

import {
  composeRegistry,
  personCaller,
  type CapabilityDefinition,
  type CapabilityRegistry,
} from '../../../capabilities/index.js';
import { assertCallerProofs } from '../../../capabilities/trusted-caller.js';
import {
  callerBarContext,
  personBarPassed,
} from '../../../capabilities/context/owner-authority.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import { extensionPersonDomain } from '../../../../extensions/http-capabilities/extension-person-capabilities.js';
import { conformancePersonDoorDeps } from '../../../capabilities/__tests__/capability-conformance-person-doors.js';
import { conformanceSampleInputs } from '../../../capabilities/__tests__/capability-conformance-samples.js';
import { programDomain } from '../program-capabilities.js';

/** The domains that hold every person-barred capability, with stand-in deps. */
const BARRED_DOMAINS = [programDomain, extensionPersonDomain];

const SNAPSHOT = new URL('./carried-over-reach.snapshot.json', import.meta.url);

/** A request that presents a key, with login off and no agent identity. */
const KEY_REQUEST = {
  agentIdentityPresented: false,
  approvalTokenPresented: false,
  loginEnabled: () => false,
  authorizationPresented: true,
};

const SAMPLES = conformanceSampleInputs({ sandboxCwd: '/x', roomId: 'r', roomSlug: 'r' });

/** Whether an error is a refusal of the caller: never a crash in a stand-in. */
function refusesTheCaller(error: unknown): boolean {
  const code = (error as { payload?: { code?: unknown } }).payload?.code;
  return typeof code === 'string' && code.endsWith('PERSON_ONLY');
}

/**
 * Whether a key gets past every door rule to this capability's handler.
 *
 * @param capability - One capability.
 * @param barred - The registry the person-barred ones are invoked through.
 */
async function keyClears(
  capability: CapabilityDefinition,
  barred: CapabilityRegistry
): Promise<boolean> {
  const http = capability.surfaces.http;
  if (!http) return false;
  const person = personCaller(KEY_REQUEST);
  try {
    assertCallerProofs(capability.id, capability, person ? { person } : {});
    if (http.callerBar === 'account-decision') callerBarContext(capability, {});
  } catch (error) {
    if (refusesTheCaller(error)) return false;
    throw error;
  }
  if (capability.confirmFirst && capability.confirmFirst.when === undefined) return false;
  if (http.callerBar !== 'person') return true;
  try {
    await barred.invoke(capability.id, SAMPLES[capability.id] ?? {}, {
      personBar: personBarPassed('program'),
    });
  } catch (error) {
    return !refusesTheCaller(error);
  }
  return true;
}

/**
 * The doors a carried-over key clears, as `id METHOD path (tier)`, sorted.
 *
 * @param capabilities - The capabilities to take through the rules.
 */
async function reachOf(capabilities: readonly CapabilityDefinition[]): Promise<string[]> {
  const barred = composeRegistry(BARRED_DOMAINS, {
    logger: noopLogger,
    ...conformancePersonDoorDeps,
  } as never);
  const rows: string[] = [];
  for (const capability of capabilities) {
    if (!(await keyClears(capability, barred))) continue;
    const { method, path } = capability.surfaces.http!;
    rows.push(`${capability.id} ${method.toUpperCase()} ${path} (${capability.tier})`);
  }
  return rows.sort();
}

describe('what a carried-over program can reach (Security t2d, condition a)', () => {
  const all = composeCapabilityRegistryForDocs().capabilities;

  it('is the pinned set, which no program door joins and the program domain leaves unchanged', async () => {
    const reach = await reachOf(all);
    expect(reach).toEqual(JSON.parse(readFileSync(SNAPSHOT, 'utf8')));
    expect(reach.filter((row) => row.startsWith('program.'))).toEqual([]);
    expect(await reachOf(all.filter((c) => !c.id.startsWith('program.')))).toEqual(reach);
  });

  it('invokes every person-barred capability boot composes, so a new one is counted', () => {
    const barredIds = (domains: readonly { capabilities: readonly CapabilityDefinition[] }[]) =>
      domains
        .flatMap((d) => d.capabilities)
        .filter((c) => c.surfaces.http?.callerBar === 'person')
        .map((c) => c.id)
        .sort();
    expect(barredIds([{ capabilities: all }])).toEqual(barredIds(BARRED_DOMAINS));
  });
});
