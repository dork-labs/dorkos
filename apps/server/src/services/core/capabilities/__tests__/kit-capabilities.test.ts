/**
 * The home's half of the computer tools kit (spec `computer-side-starts-alone`
 * §5.9): a kit tool becomes a listed, gated capability, its handler reads the
 * caller only from the facts the home vouched for, and its pictures and
 * refusals come back as they were.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { KitCallContextSchema, type KitCallContext } from '@dorkos/shared/computer-kit';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import { ApprovalService } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import {
  KitImageResult,
  KitToolError,
  createInProcessKitRunner,
  defineKitTool,
} from '../../capability-kit/capability-kit.js';
import { CapabilityToolError } from '../capability-definition.js';
import { CapabilityImageResult } from '../mcp-envelope.js';
import { composeRegistry, type CapabilityRegistry } from '../registry.js';
import { initCapabilityTierGate, resetCapabilityTierGate } from '../tier-enforcement.js';
import { initPermissionGate, resetPermissionGate } from '../permission-enforcement.js';
import { kitCallContext, kitDomain, kitRuns } from '../kit/kit-capabilities.js';

const AGENT_ID = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const QUILL: AgentIdentity = {
  agentPath: '/agents/quill',
  displayName: 'Quill',
  createdAt: new Date().toISOString(),
};
const logger = { debug() {}, info() {}, warn() {}, error() {} };

const seen: KitCallContext[] = [];
let answer: () => Promise<unknown>;

const probe = defineKitTool({
  id: 'kitprobe.look',
  title: 'Look',
  description: 'Look at something on the computer.',
  tier: 'act',
  area: 'own_chat',
  input: z.object({ what: z.string() }),
  output: z.unknown(),
  surfaces: { mcp: { toolName: 'kit_probe_look', servers: ['in-session'] } },
  run: async (_deps, _input, context) => {
    seen.push(context);
    return (await answer()) as never;
  },
});
const domain = kitDomain('kitprobe', [probe]);

describe('a kit tool on the home', () => {
  let registry: CapabilityRegistry;
  let agent: AgentPermissions | undefined;

  beforeEach(() => {
    seen.length = 0;
    agent = undefined;
    answer = async () => ({ saw: 'it' });
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    initPermissionGate({
      readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
      readAgentPermissions: async () => agent,
    });
    const runner = createInProcessKitRunner([probe], { logger });
    registry = composeRegistry([domain], {
      logger,
      kit: { runner, agentIdForPath: (path) => (path === QUILL.agentPath ? AGENT_ID : undefined) },
    });
  });

  afterEach(() => {
    resetCapabilityTierGate();
    resetPermissionGate();
    vi.restoreAllMocks();
  });

  const call = (identity: AgentIdentity) =>
    registry.invoke(
      'kitprobe.look',
      { what: 'x' },
      { identity, sessionId: 's-1', cwd: '/agents/quill', retryChannel: 'mcp-argument' }
    );

  it('is listed under its own id and tool name', () => {
    const entry = registry.catalog().capabilities.find((c) => c.id === 'kitprobe.look');
    expect(entry).toMatchObject({ tier: 'act' });
    expect(domain.capabilities[0]!.surfaces.mcp).toMatchObject({ toolName: 'kit_probe_look' });
  });

  it('is gated on the home: a Blocked permission refuses before the computer runs anything', async () => {
    agent = { actions: { 'kitprobe.look': 'blocked' } };
    await expect(call(QUILL)).rejects.toMatchObject({
      decision: { payload: { reason: 'permission_blocked' } },
    });
    expect(seen).toEqual([]);
  });

  it('hands the handler the caller facts the home read, as plain data', async () => {
    expect(await call(QUILL)).toEqual({ saw: 'it' });
    expect(seen).toEqual([
      {
        agentId: AGENT_ID,
        sessionId: 's-1',
        callerFacts: { agentPath: '/agents/quill', agentName: 'Quill', cwd: '/agents/quill' },
      },
    ]);
    expect(KitCallContextSchema.parse(JSON.parse(JSON.stringify(seen[0])))).toEqual(seen[0]);
  });

  it('names no agent for an identity that is no longer live', () => {
    const deps = {
      logger,
      kit: { runner: createInProcessKitRunner([], { logger }), agentIdForPath: () => AGENT_ID },
    };
    expect(
      kitCallContext(deps, { identity: { ...QUILL, inactive: 'revoked' }, sessionId: 's-1' })
    ).toEqual({
      sessionId: 's-1',
      callerFacts: {},
    });
  });

  it('brings a picture and a refusal back as the capability results they were', async () => {
    answer = async () =>
      new KitImageResult({ data: 'iVBORw0KGgo=', mimeType: 'image/png' }, { w: 1 });
    const picture = await call(QUILL);
    expect(picture).toBeInstanceOf(CapabilityImageResult);
    expect(picture).toMatchObject({ image: { mimeType: 'image/png' }, payload: { w: 1 } });

    answer = async () => {
      throw new KitToolError({ code: 'NOT_FOUND', error: 'Nothing there.' });
    };
    const refusal = await call(QUILL).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(CapabilityToolError);
    expect(refusal).toMatchObject({ payload: { code: 'NOT_FOUND', error: 'Nothing there.' } });
  });

  it('hands an in-process refusal over whole: a payload past 1,000 characters and a plain string', async () => {
    const long = { code: 'TOO_MANY', error: 'Too many.', items: 'x'.repeat(2_000) };
    for (const payload of [long, 'Nothing to look at.']) {
      answer = async () => {
        throw new KitToolError(payload);
      };
      const refusal = await call(QUILL).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(CapabilityToolError);
      expect((refusal as CapabilityToolError).payload).toEqual(payload);
    }
  });

  it('is left off where no runner runs it, and refuses to compose without one', () => {
    const elsewhere = createInProcessKitRunner([], { logger });
    expect(kitRuns({ logger, kit: { runner: elsewhere } }, domain)).toBe(false);
    expect(kitRuns({ logger }, domain)).toBe(false);
    expect(() => composeRegistry([domain], { logger, kit: { runner: elsewhere } })).toThrow(
      /does not run "kitprobe.look"/
    );
  });
});
