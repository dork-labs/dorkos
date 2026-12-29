/**
 * Which agent a new chat starts with, as the capability the mount serves on
 * `PUT /api/config/agents/defaultAgent` (DOR-4978, ADR 261123-170830): the
 * same body, answer and refusal the hand route had.
 *
 * Any caller the session gate let in may set it, as on the hand route, a
 * sign-in on the network included (`handler-rules`, with no rule of its
 * own, `http/hand-routes/network-reach.baseline.json`). No MCP surface. The write
 * itself is the config routes' purpose-built writer (`writeDefaultAgent` in
 * `routes/config.ts`), handed in by the composition layer, so this module
 * reaches no settings store of its own.
 *
 * @module services/core/config/default-agent/default-agent-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import {
  listBackupsCapability,
  moveBackupCapability,
  removeBackupCapability,
} from '../backups/backup-capabilities.js';
import {
  patchSettingsCapability,
  type SettingsPatchDeps,
} from '../settings-patch/settings-patch-capability.js';
import {
  readSettingsCapability,
  type SettingsRead,
} from '../settings-read/settings-read-capability.js';

/** What the config doors run on: the default agent's writer, the settings write's, and the read. */
interface DefaultAgentDeps {
  /** Store `name` (trimmed, non-empty) as the default agent, with its audit line. */
  readonly write: (name: string) => void;
  /** The settings write on `PATCH /api/config` (`config.update`); absent, it refuses. */
  readonly settingsPatch?: SettingsPatchDeps;
  /** The settings read on `GET /api/config` (`config.get`); absent, it refuses. */
  readonly settingsRead?: SettingsRead;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The config doors' writers, on `/api/config` (DOR-4978). */
    defaultAgentDeps?: DefaultAgentDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function defaultAgentDepsOf(deps: CapabilityDeps): DefaultAgentDeps {
  if (!deps.defaultAgentDeps) throw new Error('The default agent is unavailable.');
  return deps.defaultAgentDeps;
}

/** The sentence a missing or empty name answers with, as the hand route said it. */
const NAME_MISSING = 'Send the agent’s name as a non-empty `value`.';

/** The default agent's tool codes, with the hand route's problem code and sentence. */
export const DEFAULT_AGENT_TOOL_REFUSALS = {
  DEFAULT_AGENT_NAME_MISSING: { code: 'invalid_request', detail: NAME_MISSING },
} as const;

/** `config.set_default_agent`: set the agent a new chat starts with, by name. */
const setDefaultAgentCapability = defineCapability({
  id: 'config.set_default_agent',
  title: 'Set the default agent',
  description:
    'Set the agent a new chat starts with, by name (`value`, trimmed). Writes only ' +
    '`agents.defaultAgent`. A missing or empty name is refused (400).',
  tier: 'act',
  area: null,
  areaNote: 'which agent a new chat starts with, as any caller could set it before',
  input: z.object({
    // Any JSON, so a name that is not a string gets the hand route's own sentence, not a
    // schema error.
    value: z.unknown().optional().describe('The agent’s name: a non-empty string.'),
  }),
  output: z.object({ success: z.literal(true), defaultAgent: z.string() }),
  surfaces: { http: { method: 'put', path: '/api/config/agents/defaultAgent' } },
  network: 'handler-rules',
  invoke: async (deps, { value }) => {
    const { write } = defaultAgentDepsOf(deps);
    if (typeof value !== 'string' || !value.trim()) {
      throw new CapabilityToolError({ code: 'DEFAULT_AGENT_NAME_MISSING', error: NAME_MISSING });
    }
    const name = value.trim();
    write(name);
    return { success: true as const, defaultAgent: name };
  },
});

/**
 * The default agent, on `/api/config/agents/defaultAgent` wherever boot hands its writer in,
 * Settings → Backups' list, Remove and Move on `/api/config/backups` (`../backups/backup-capabilities.ts`),
 * and the settings write and read on `/api/config` (`../settings-patch/settings-patch-capability.ts`,
 * `../settings-read/settings-read-capability.ts`), which boot composes with it.
 */
export const defaultAgentDomain: CapabilityDomain = {
  name: 'config',
  assertDeps: defaultAgentDepsOf,
  capabilities: [
    setDefaultAgentCapability,
    listBackupsCapability,
    removeBackupCapability,
    moveBackupCapability,
    patchSettingsCapability,
    readSettingsCapability,
  ],
};
