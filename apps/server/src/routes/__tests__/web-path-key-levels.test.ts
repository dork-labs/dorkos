/**
 * @vitest-environment node
 *
 * What a program's key may change on a capability's own web path, by its level.
 * The list is the mount's own: every capability it serves that changes something
 * and is not a person's alone, so a new one is covered the day it is declared.
 * The routes, the key, the definitions and the gate are real. Only the handlers
 * are stand-ins, which note that they ran.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { KEY_WRITES, keyWriteAnswer } from '../../lib/program-reach/key-writes.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { composeRegistry, type CapabilityDomain } from '../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/permission-enforcement.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { roomAuthorInstall } from './room-author-harness.js';

type Capability = CapabilityDomain['capabilities'][number];

const install = roomAuthorInstall(() => []);
/** The ids whose handler ran. */
let ran: string[];

const served = composeCapabilityRegistryForDocs().capabilities.filter((each) => each.surfaces.http);
const writes = served
  .filter((each) => each.tier !== 'observe' && each.surfaces.http!.audience !== 'person')
  .map((each) => each.id);
const answered = (...answers: string[]) =>
  writes.filter((id) => answers.includes(keyWriteAnswer(id) ?? 'none'));
const byLevel = answered('level');

/** Calls whose input is easy to make up. */
const CALLS = {
  'config.set_default_agent': { value: 'agent-1' },
  'agent.resume': {},
  'page.take_down': {},
} as const;
const EVERY_CALL = Object.keys(CALLS) as (keyof typeof CALLS)[];
/** Every destructive action a key's level decides, with a call it accepts. */
const RISKY_CALLS: Record<string, object> = {
  'mcp.add': { name: 'made-up', connection: { transport: 'http', url: 'https://mcp.example.com' } },
  'mcp.import': {},
  'mcp.update': {},
};

beforeAll(() => {
  const domains = new Map<string, Capability[]>();
  for (const each of served) {
    const name = each.id.split('.')[0]!;
    const standIn: Capability = {
      ...each,
      preflight: undefined,
      cancelWindow: undefined,
      invoke: async () => {
        ran.push(each.id);
        return { ok: true };
      },
    };
    domains.set(name, [...(domains.get(name) ?? []), standIn]);
  }
  const registry = composeRegistry(
    [...domains].map(([name, capabilities]) => ({ name, capabilities })),
    { logger: noopLogger, runningServices: () => new Set(['chat-connections'] as const) }
  );
  const routes = createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: registry.capabilities,
  });
  install.serve([{ path: '/', routes }]);
});

beforeEach(() => {
  ran = [];
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  resetPermissionGate();
});

/** Give the key a level, or none, and say whether it is the command line's saved key. */
function keyAt(level: ProgramLevelName | 'no level', saved = false): void {
  let keyId: string | undefined;
  installProgramReach({
    setting: (id) => {
      keyId = id;
      const set = level === 'no level' ? null : PROGRAM_LEVELS[level];
      return { reach: 'all', level: set, wordsTrusted: false, files: true };
    },
    seated: () => new Set(),
    savedKeyId: () => (saved ? keyId : undefined),
  });
}

interface Asked {
  login?: 'off';
  /** Sent through a proxy, so not from this computer. */
  elsewhere?: true;
  agent?: 'ana' | 'revoked';
}

/** Call a capability on its own web path with the key. */
async function call(id: string, asked: Asked = {}) {
  const http = served.find((each) => each.id === id)!.surfaces.http!;
  const url = http.path.replace(/\{[^}]+\}/g, 'made-up-1');
  const method = http.method.toLowerCase() as 'post' | 'put' | 'patch' | 'delete';
  const req =
    asked.login === 'off'
      ? install.asProgramKeyLoginOff(method, url)
      : install.as('program key', method, url);
  if (asked.elsewhere) req.set('X-Forwarded-For', '203.0.113.7');
  if (asked.agent) req.set('x-test-agent', asked.agent);
  const res = await req.send({ ...CALLS, ...RISKY_CALLS }[id] ?? {});
  return { status: res.status, text: res.text };
}

describe('a key on a capability’s own web path', () => {
  it.each([
    ['no level', {}],
    ['no level', { login: 'off' }],
    ['Read only', {}],
    ['Read only', { agent: 'revoked' }],
  ] as const)('changes nothing at %s (%o)', async (level, asked) => {
    keyAt(level);
    expect(byLevel.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    for (const id of byLevel) {
      const { status, text } = await call(id, asked);
      if (status !== 403 || !text.includes('This key is Read only')) {
        wrong.push(`${id} ${status} ${text}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('changes no room at Full autonomy', async () => {
    keyAt('Full autonomy');
    // The room routes check who is asking, and the input, before the key.
    for (const id of answered('person')) expect((await call(id)).status, id).toBeGreaterThan(399);
    expect(ran).toEqual([]);
  });

  it('is not refused for its level by an action with an answer of its own', async () => {
    keyAt('Read only');
    for (const id of answered('own', 'reads', 'records')) {
      expect((await call(id)).text, id).not.toContain('This key is Read only');
    }
  });

  describe('with one action that needs Full autonomy', () => {
    const rows = KEY_WRITES as Record<string, (typeof KEY_WRITES)[string]>;
    beforeEach(() => void (rows['agent.resume'] = 'full'));
    afterEach(() => void (rows['agent.resume'] = 'level'));

    it.each(['no level', 'Read only', 'Ask first', 'Act'] as const)(
      'refuses each such action at %s, with no card',
      async (level) => {
        keyAt(level);
        expect(answered('full')).toContain('agent.resume');
        for (const id of answered('full')) {
          const { status, text } = await call(id);
          expect([status, text], id).toEqual([403, expect.stringContaining('needs Full autonomy')]);
        }
        expect(ran).toEqual([]);
      }
    );

    it('runs it at Full autonomy, and with the saved key at this computer alone', async () => {
      keyAt('Full autonomy');
      await call('agent.resume');
      keyAt('no level', true);
      await call('agent.resume');
      expect(ran).toEqual(['agent.resume', 'agent.resume']);
      expect((await call('agent.resume', { elsewhere: true })).status).toBe(403);
      expect(ran).toHaveLength(2);
    });
  });

  it('waits for a person at Ask first', async () => {
    keyAt('Ask first');
    for (const id of EVERY_CALL) {
      const { status, text } = await call(id);
      expect([status, text], id).toEqual([202, expect.stringContaining('approval_required')]);
    }
    expect(ran).toEqual([]);
  });

  it('refuses an agent whose access is turned off, and asks nobody', async () => {
    keyAt('Ask first');
    const wrong: string[] = [];
    let asks = 0;
    for (const id of byLevel) {
      // Only the ones the key alone would wait on; the rest turn made-up input down first.
      if ((await call(id)).status !== 202) continue;
      asks += 1;
      const { status, text } = await call(id, { agent: 'revoked' });
      if (status !== 403) wrong.push(`${id} ${status} ${text}`);
    }
    expect(asks).toBeGreaterThan(EVERY_CALL.length);
    expect(wrong).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('at Act runs an ordinary change, and waits for a person before a destructive one', async () => {
    const destructive = served.filter((each) => each.tier === 'destructive').map(({ id }) => id);
    // A split capability asks as the older action it is (`person-or-agent-writes.test.ts`).
    const split = served.filter((each) => each.callerSplit).map(({ id }) => id);
    const risky = byLevel.filter((id) => destructive.includes(id) && !split.includes(id));
    expect(risky.sort()).toEqual(Object.keys(RISKY_CALLS));
    // The owner lets agents do these unasked, so only the key's level can hold them.
    const actions = Object.fromEntries(risky.map((id) => [id, 'allowed' as const]));
    initPermissionGate({
      readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions } }),
    });
    keyAt('Full autonomy');
    for (const id of risky) await call(id);
    expect(ran).toEqual(risky);
    ran = [];
    keyAt('Act');
    for (const id of EVERY_CALL) await call(id);
    expect(ran).toEqual(EVERY_CALL);
    for (const id of risky) {
      const { status, text } = await call(id);
      expect([status, text], id).toEqual([202, expect.stringContaining('approval_required')]);
    }
    expect(ran).toEqual(EVERY_CALL);
  });

  it('runs at Full autonomy, and for a live agent whatever the key’s level', async () => {
    keyAt('Full autonomy');
    for (const id of EVERY_CALL) await call(id);
    expect(ran).toEqual(EVERY_CALL);
    keyAt('Read only');
    await call('agent.resume', { agent: 'ana' });
    expect(ran).toEqual([...EVERY_CALL, 'agent.resume']);
  });

  it('runs the command line’s saved key at this computer, and nowhere else', async () => {
    keyAt('no level', true);
    for (const id of EVERY_CALL) await call(id);
    expect(ran).toEqual(EVERY_CALL);
    for (const id of EVERY_CALL) {
      expect((await call(id, { elsewhere: true })).text, id).toContain('This key is Read only');
    }
    expect(ran).toEqual(EVERY_CALL);
  });
});
