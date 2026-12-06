/**
 * The converted agent tools Codex, OpenCode and Doe do not see yet (C9b): every
 * group is on the hidden list until its C12 step, and boot hands that list to
 * the loopback listener before it builds the agent server.
 *
 * @module startup/agent-tool-reach/__tests__/loopback-hidden-tools
 */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTasksEnabled } from '../../../services/tasks/task-state.js';
import { TASKS_AGENT_TOOL_NAMES } from '../../../services/tasks/agent-tools/task-agent-capabilities.js';
import { CORE_AGENT_TOOL_NAMES } from '../../../services/core/operator/agent-tools/core-agent-capabilities.js';
import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import {
  BINDING_TOOL_NAMES,
  HOME_SKILL_TOOL_NAME,
  RELAY_SETTINGS_TOOL_NAMES,
} from '../../../services/core/tool-names/tool-names.js';
import { MESH_AGENT_TOOL_NAMES } from '../../../services/mesh/agent-tools/mesh-agent-capabilities.js';
import {
  ACCOUNT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
} from '../../../services/core/operator/agent-tools/account-agent-capabilities.js';
import { EXTENSION_BUILDER_TOOL_NAMES } from '../../../services/extensions/builder-tools/builder-tool-capabilities.js';
import { START_SPIN_OFF_TOOL_NAMES } from '../../../services/core/operator/agent-tools/start-spin-off-capability.js';
import { USAGE_BREAKDOWN_TOOL_NAMES } from '../../../services/core/operator/agent-tools/usage-breakdown-capability.js';
import type { ServerPrincipalProof } from '../../../services/core/connections-lease/index.js';
import {
  LOOPBACK_HIDDEN_TOOL_NAMES,
  loopbackHiddenToolNames,
  runtimeHiddenToolNames,
} from '../loopback-hidden-tools.js';

describe('the tools hidden from the loopback runtimes', () => {
  beforeEach(() => setTasksEnabled(true));
  afterEach(() => setTasksEnabled(false));
  it('holds every converted group, and nothing else', () => {
    const groups = [
      TASKS_AGENT_TOOL_NAMES,
      CORE_AGENT_TOOL_NAMES,
      RELAY_SETTINGS_TOOL_NAMES,
      RELAY_TRACE_TOOL_NAMES,
      MESH_AGENT_TOOL_NAMES,
      ACCOUNT_TOOL_NAMES,
      // Not converted, born a capability (DOR-3590), and hidden with the account tools.
      USAGE_BREAKDOWN_TOOL_NAMES,
      CREATE_AGENT_TOOL_NAMES,
      EXTENSION_BUILDER_TOOL_NAMES,
      RELAY_MESSAGE_TOOL_NAMES,
      BINDING_TOOL_NAMES,
      START_SPIN_OFF_TOOL_NAMES,
    ];
    for (const group of groups) expect(group.length).toBeGreaterThan(0);
    expect([...LOOPBACK_HIDDEN_TOOL_NAMES].sort()).toEqual(groups.flat().sort());
  });

  it.each(['codex', 'opencode', 'doe'])(
    'shows only the directory, schedules, messaging, connection settings, chat routes and traces on %s',
    (runtime) => {
      const visible = [
        ...RELAY_MESSAGE_TOOL_NAMES,
        ...RELAY_SETTINGS_TOOL_NAMES,
        ...RELAY_TRACE_TOOL_NAMES,
        ...BINDING_TOOL_NAMES,
        ...TASKS_AGENT_TOOL_NAMES,
        ...MESH_AGENT_TOOL_NAMES,
      ];
      expect(loopbackHiddenToolNames(runtime)).toEqual(
        LOOPBACK_HIDDEN_TOOL_NAMES.filter((name) => !visible.some((tool) => tool === name))
      );
    }
  );

  it.each(['computer-local', 'claude-code', undefined])(
    'keeps the native rollout hidden on %s',
    (runtime) => {
      expect(loopbackHiddenToolNames(runtime)).toEqual(LOOPBACK_HIDDEN_TOOL_NAMES);
    }
  );

  it('is handed to the loopback listener before boot builds the agent server', () => {
    const source = fs.readFileSync(new URL('../../steps/capabilities.ts', import.meta.url), 'utf8');
    const hidden = source.slice(source.indexOf('const agentServerFactory'));
    expect(hidden.indexOf('runtimeHiddenToolNames(')).toBeGreaterThan(-1);
    expect(hidden.indexOf('runtimeHiddenToolNames(')).toBeLessThan(
      hidden.indexOf('agentToolsServer(')
    );
  });

  it.each(['opencode', 'doe', 'claude-code'])(
    'keeps the Codex Home skill tool off %s',
    (runtime) => {
      const claims = { kind: 'runtime', runtime } as ServerPrincipalProof['claims'];
      expect(runtimeHiddenToolNames(claims, [])).toContain(HOME_SKILL_TOOL_NAME);
    }
  );

  it("is the runtime's whole converted list when no runtime is registered for it", () => {
    const claims = { kind: 'runtime', runtime: 'codex' } as ServerPrincipalProof['claims'];
    expect(runtimeHiddenToolNames(claims, [])).toEqual(new Set(loopbackHiddenToolNames('codex')));
  });
});
