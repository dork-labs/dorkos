/**
 * V3 (spec `member-checks` §16, G5): on a Mac the member gate changes no answer.
 *
 * Proved in three legs, so no call has to run twice (a write run twice meets a changed
 * world): (a) here, every capability of the composed registry, for each of the ten caller
 * kinds, through the real private-space directory in that kind's posture, is allowed,
 * writes nothing, and is handed exactly the member or `outside` the ladder gives;
 * (b) here, no production file but the member checks, the attribution observer and the audit opt-out reads
 * a handler context's `member`, so the one value the gate adds is read by no handler;
 * (c) every existing capability test in the server suite passes unchanged with the gate
 * wired into `registry.invoke` (stated in the PR). `capabilities/__tests__/member-gate-scan.test.ts`
 * holds that `invoke` really calls the gate, once.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import type { Member } from '@dorkos/shared/permissions';
import { ActivityService } from '../../../record/activity/activity-service.js';
import { wireAuditTrail } from '../../../record/audit/wire-audit-trail.js';
import { resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import type { CapabilityInvocationContext } from '../../capabilities/index.js';
import { setMemberDirectory } from '../member-directory.js';
import { createPrivateSpaceDirectory } from '../private-space-directory.js';

const OWNER_ID = 'account-owner';
const AGENT = {
  agentPath: '/agents/example',
  displayName: 'Example',
  createdAt: '2026-11-01T00:00:00.000Z',
};
const OWNER: Member = { kind: 'person', level: 'owner' };
const AGENT_MEMBER: Member = { kind: 'agent', level: 'owner', ownerLevel: 'owner', agentId: null };

/** A caller kind (§12): its context's facts, the posture it lives in, and what the ladder makes it. */
interface Kind {
  readonly name: string;
  readonly context: CapabilityInvocationContext;
  readonly owner: string | null;
  readonly login: boolean;
  readonly expect: Member | 'outside';
}

/** The ten caller kinds of M2, as each reaches the capability door. */
const KINDS: readonly Kind[] = [
  {
    name: 'the owner at this computer',
    context: { userId: OWNER_ID },
    owner: OWNER_ID,
    login: true,
    expect: OWNER,
  },
  {
    name: 'the owner on another device',
    context: { userId: OWNER_ID },
    owner: OWNER_ID,
    login: true,
    expect: OWNER,
  },
  {
    name: 'the owner on the network',
    context: { userId: OWNER_ID },
    owner: OWNER_ID,
    login: true,
    expect: OWNER,
  },
  {
    name: 'an agent, clean turn',
    context: { identity: AGENT },
    owner: OWNER_ID,
    login: true,
    expect: AGENT_MEMBER,
  },
  {
    name: 'an agent, turn that read outside words',
    context: { identity: AGENT, sessionId: 'session-marked' },
    owner: OWNER_ID,
    login: true,
    expect: AGENT_MEMBER,
  },
  { name: 'a program, login off', context: {}, owner: OWNER_ID, login: false, expect: OWNER },
  {
    name: 'a program, login on (its key)',
    context: { userId: OWNER_ID },
    owner: OWNER_ID,
    login: true,
    expect: OWNER,
  },
  {
    name: 'an outside peer',
    context: { userId: 'account-peer' },
    owner: OWNER_ID,
    login: true,
    expect: 'outside',
  },
  { name: 'nobody, before an owner exists', context: {}, owner: null, login: false, expect: OWNER },
  {
    name: 'nobody, after an owner exists',
    context: {},
    owner: OWNER_ID,
    login: true,
    expect: 'outside',
  },
];

/** The input of a capability whose schema throws its own refusal for an empty one. */
const INPUTS: Record<string, unknown> = { 'marketplace.remove_source': { name: 'made-up' } };

describe("V3 (a): every capability, every caller kind, allowed and handed the ladder's member", () => {
  let db: Db;
  beforeAll(() => {
    db = createTestDb();
    wireAuditTrail({
      db,
      activity: new ActivityService(db),
      installId: 'inst-1',
      readOwnerAccount: () => null,
    });
  });
  afterAll(() => {
    setMemberDirectory(undefined);
    resetAuditTrail();
  });

  it.each(KINDS)('$name', (kind) => {
    // Purpose: fails if the gate refused any call on a Mac, wrote anything on allowing it,
    // or handed a handler a member the ladder did not give.
    setMemberDirectory(
      createPrivateSpaceDirectory({
        ownerAccountId: () => kind.owner,
        ownerExists: () => kind.owner !== null,
        loginOn: () => kind.login,
      })
    );
    const registry = composeCapabilityRegistryForDocs();
    expect(registry.capabilities.length).toBeGreaterThan(100);
    const wrong: string[] = [];
    for (const capability of registry.capabilities) {
      const input = INPUTS[capability.id] ?? {};
      const verdict = registry.memberGateFor(capability.id, input, kind.context);
      if (!verdict?.allowed || JSON.stringify(verdict.member) !== JSON.stringify(kind.expect)) {
        wrong.push(`${capability.id}: ${JSON.stringify(verdict)}`);
      }
    }
    expect(wrong).toEqual([]);
    // No effect on allow: not one audit line of any kind.
    expect(db.select().from(auditEvents).all()).toHaveLength(0);
  });
});

/** `apps/server/src`, resolved from this file rather than from the cwd. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

/** Where a handler context's `member` may be read, each with why. */
const READERS: Record<string, string> = {
  'services/core/member-checks/member-gate.ts': 'memberMay, the one function a moved site asks',
  'services/core/agent-identity/capability-attribution.ts':
    "the audit line's outside mark (§7.2), never a decision",
  'services/core/capabilities/context/unrecorded-call.ts':
    "keeps an outside caller's audit row, never a decision about access",
};

/** A read of a context's `member`: `context.member`, `ctx?.member`, or `{ member } = context`. */
const READ =
  /\b(?:context|ctx|invocationContext|handlerContext)\??\.member\b|\{[^{}]*\bmember\b[^{}]*\}\s*=\s*(?:context|ctx)\b/u;

async function productionSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== 'node_modules') {
        files.push(...(await productionSources(full)));
      }
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

describe('V3 (b): no handler reads the value the gate adds', () => {
  it("only the member checks, the attribution observer and the audit opt-out read a context's member", async () => {
    // Purpose: fails if a handler could branch on context.member, so the gate could change
    // an answer; a moved owner check asks memberMay instead.
    const files = await productionSources(SERVER_SRC);
    expect(files.length).toBeGreaterThan(100);
    const readers: string[] = [];
    for (const file of files) {
      if (READ.test(await readFile(file, 'utf-8'))) readers.push(path.relative(SERVER_SRC, file));
    }
    expect(readers.sort()).toEqual(Object.keys(READERS).sort());
  });
});
