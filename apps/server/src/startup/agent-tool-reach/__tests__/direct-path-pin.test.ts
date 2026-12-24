/**
 * The direct path's sub-call door is pinned to its own tool (spec
 * `computer-side-starts-alone` §5.11): each outer tool reaches only the inner
 * tools the shared map names for it, and any other pair is `tool_not_found`,
 * as the tools port's door answers. The registry and gate are real; the outer
 * and inner tools are stand-ins under the real ids.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { noopLogger } from '@dorkos/shared/logger';
import { TOOLS_PORT_INNER_TOOLS } from '@dorkos/shared/tools-port';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  resetPermissionGate,
} from '../../../services/core/capabilities/index.js';
import {
  defineCapability,
  type CapabilityDomain,
} from '../../../services/core/capabilities/capability-definition.js';
import { initPermissionGate } from '../../../services/core/capabilities/permission-enforcement.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { inSessionCapabilityTools } from '../in-session-tool-set.js';

/** An outer tool that tries one inner tool through its door and answers what it got. */
function outer(id: `${string}.${string}`, toolName: string) {
  return defineCapability({
    id,
    title: `Stand-in ${toolName}`,
    description: `Stand-in for ${toolName}.`,
    tier: 'observe',
    area: null,
    areaNote: 'a stand-in for the door test',
    input: z.object({ tries: z.string() }),
    output: z.unknown(),
    surfaces: { mcp: { toolName, servers: ['in-session'] } },
    invoke: async (_deps, input, context) => context.subCall!(input.tries, {}),
  });
}

/** An inner tool under its real id, which answers its own id. */
function innerTool(id: string) {
  return defineCapability({
    id: id as `${string}.${string}`,
    title: `Stand-in ${id}`,
    description: `Stand-in for ${id}.`,
    tier: 'observe',
    area: null,
    areaNote: 'a stand-in for the door test',
    input: z.object({}),
    output: z.unknown(),
    surfaces: {},
    invoke: async () => ({ reached: id }),
  });
}

/** A domain of stand-ins: the registry wants each id prefixed with its domain's name. */
const domainOf = (name: string, capabilities: CapabilityDomain['capabilities']) => ({
  name,
  assertDeps: () => undefined,
  capabilities,
});

const domains: CapabilityDomain[] = [
  domainOf('ui', [
    outer('ui.control', 'control_ui'),
    outer('ui.state', 'get_ui_state'),
    outer('ui.read_canvas_document', 'read_canvas_document'),
    outer('ui.click', 'browser_click'),
  ]),
  ...['rooms', 'canvas'].map((name) =>
    domainOf(name, TOOLS_PORT_INNER_TOOLS.filter((id) => id.startsWith(`${name}.`)).map(innerTool))
  ),
];

/** The direct path's tool set: the build behind `directInSessionCall`, with its own door. */
function direct() {
  const registry = composeRegistry(domains, { logger: noopLogger });
  return inSessionCapabilityTools(registry, { innerDoor: true });
}

/** The JSON a tool answered. */
function answerOf(result: CallToolResult): Record<string, unknown> {
  const text = (result.content as { type: string; text?: string }[]).find(
    (block) => block.type === 'text'
  )?.text;
  return JSON.parse(text ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});

afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
});

describe('the direct path’s door', () => {
  it.each([
    ['control_ui', 'rooms.read_canvas_folders'],
    ['control_ui', 'rooms.apply_canvas_command'],
    ['get_ui_state', 'rooms.read_room_canvas_state'],
    ['get_ui_state', 'canvas.read_session_state'],
    ['read_canvas_document', 'canvas.read_session_document'],
  ])('lets %s reach %s', async (tool, tries) => {
    const answer = answerOf(await direct().call(tool, { tries }));
    expect(answer).toMatchObject({ ok: true });
    expect(JSON.stringify(answer)).toContain(tries);
  });

  it.each([
    ['browser_click', 'rooms.apply_canvas_command'],
    ['get_ui_state', 'rooms.apply_canvas_command'],
    ['read_canvas_document', 'rooms.apply_canvas_command'],
    ['control_ui', 'canvas.read_session_document'],
  ])('refuses %s reaching %s as missing', async (tool, tries) => {
    expect(answerOf(await direct().call(tool, { tries }))).toEqual(
      expect.objectContaining({ ok: false, code: 'tool_not_found' })
    );
  });
});
