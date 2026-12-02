/**
 * The `handler-rules` network mode (DOR-4978; Security t2d, architect t1m):
 * the mount's one network rule lets it through, and compose takes it behind a
 * caller bar (the only mode it takes there), never with an MCP surface, and
 * never with the account-owner hold.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import type { McpSurface } from '@dorkos/shared/capabilities';

import { mountRefusesNetwork } from '../capability-network.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityNetworkMode,
} from '../../services/core/capabilities/capability-definition.js';
import { NETWORK_MODE_CAPABILITY_IDS } from '../../services/core/capabilities/declarations/narrow-declarations.js';

/** The pinned list, written to only by {@link listFor}, and put back after each test. */
const listed = NETWORK_MODE_CAPABILITY_IDS as Map<string, CapabilityNetworkMode>;
const saved = new Map(listed);
afterEach(() => {
  listed.clear();
  for (const [id, mode] of saved) listed.set(id, mode);
});

/** List one id for a mode, as a network batch's reviewed edit would. */
function listFor(id: string, mode: CapabilityNetworkMode): void {
  listed.set(id, mode);
}

const barred = defineCapability({
  id: 'approvals.probe_answer',
  title: 'Answer',
  description: 'Behind the person bar.',
  tier: 'act',
  area: null,
  areaNote: 'a test',
  input: z.object({}),
  output: z.unknown(),
  surfaces: {
    http: {
      method: 'post',
      path: '/api/approvals/{id}/probe',
      audience: 'person',
      callerBar: 'person',
      personCopy: { code: 'operator_only', subject: 'test things', agent: 'No.' },
    },
  },
  network: 'handler-rules',
  invoke: async () => undefined,
});

const compose = (capability: typeof barred) =>
  composeRegistry([{ name: 'approvals', capabilities: [capability] }], { logger: noopLogger });

describe('mountRefusesNetwork', () => {
  it.each([
    ['observe', undefined, false],
    ['act', undefined, true],
    ['destructive', undefined, true],
    ['act', 'lowers-power', false],
    ['act', 'person-held', false],
    ['act', 'handler-rules', false],
    ['destructive', 'handler-rules', false],
  ] as const)('a %s capability with mode %s: refused %s', (tier, network, refused) => {
    expect(mountRefusesNetwork({ tier, ...(network ? { network } : {}) })).toBe(refused);
  });
});

describe('composing handler-rules', () => {
  it('refuses it on an id the pinned list does not name for it', () => {
    expect(() => compose(barred)).toThrow(/may not run from a sign-in on your network/);
    listFor(barred.id, 'person-held');
    expect(() => compose(barred)).toThrow(/may not run from a sign-in on your network/);
  });

  it('takes it behind a caller bar on a listed id, and no other mode there', () => {
    listFor(barred.id, 'handler-rules');
    expect(compose(barred).get(barred.id)?.network).toBe('handler-rules');
    for (const mode of ['lowers-power', 'person-held'] as const) {
      listFor(barred.id, mode);
      expect(() => compose({ ...barred, network: mode }), mode).toThrow(
        /its only network mode is handler-rules/
      );
    }
  });

  it('refuses it with an MCP surface', () => {
    const open = defineCapability({
      ...barred,
      id: 'approvals.probe_open',
      surfaces: { http: { method: 'post', path: '/api/approvals/{id}/open' } },
    });
    listFor(open.id, 'handler-rules');
    expect(compose(open as typeof barred).get(open.id)?.network).toBe('handler-rules');
    const mcp: McpSurface = { toolName: 'probe_open', servers: ['external'] };
    const overMcp = { ...open, surfaces: { ...open.surfaces, mcp } };
    expect(() => compose(overMcp as typeof barred)).toThrow(/over HTTP only, so it has no MCP/);
  });

  it('refuses it with the account-owner hold', () => {
    const credits = defineCapability({
      ...barred,
      id: 'heartbeat.choose_triage_credits',
      surfaces: { http: { method: 'put', path: '/api/probe-credits', audience: 'person' } },
      confirmFirst: {
        bar: 'account-owner',
        kind: 'connection.grant',
        target: 'x',
        reason: 'x',
        accountOwner: { personOnly: 'x', action: 'x' },
      },
    });
    listFor(credits.id, 'handler-rules');
    expect(() => compose(credits as typeof barred)).toThrow(/takes no handler-rules mode/);
  });
});
