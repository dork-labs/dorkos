/**
 * The settings read the DorkOS app starts from, as the capability the mount serves on
 * `GET /api/config` (DOR-4978, ADR 261123-170830): `config.get`, with the answer the hand route
 * had.
 *
 * Its own id, not `operator.config_get`: that is the agents' MCP tool, which reads the stored
 * settings. This one is the app's curated view, and has no MCP surface.
 *
 * **Any caller the login gate lets in may read it**, as on the hand route, and every caller gets
 * the same fields. Four of them describe the caller's own connection ({@link SettingsCaller}):
 * the server works them out from the real request (the `configCaller` request fact), never from
 * the input, so the answer is never cached (`noStore`). Below the mount there is no request to
 * describe, and the read refuses rather than guess.
 *
 * @module services/core/config/settings-read/settings-read-capability
 */
import { z } from 'zod';
import { ServerConfigSchema } from '@dorkos/shared/schemas';
import type { ServerConfig } from '@dorkos/shared/types';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDefinition,
} from '../../capabilities/capability-definition.js';
import type { SettingsCaller } from './settings-caller.js';

/** The settings the app shows, for one caller; handed in by boot (`configDoorDeps`, `routes/config.ts`). */
export type SettingsRead = (caller: SettingsCaller) => Promise<ServerConfig>;

/** `config.get`: the settings the app shows. */
export const readSettingsCapability: CapabilityDefinition = defineCapability({
  id: 'config.get',
  title: 'Read this computer’s settings',
  description:
    'The settings the app shows, with this server’s version and what is running. A few ' +
    'fields describe the caller rather than the server (`isLocalCaller`, ' +
    '`onTrustedConnection`, `callerRoute`, `approvalAnswerContext`), so the answer is never ' +
    'cached. The MCP token is never in it: only `POST /api/config/mcp/reveal-token` shows it. ' +
    'Any caller the login gate lets in may read it.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the settings the app shows, secrets withheld',
  input: z.object({}),
  output: ServerConfigSchema,
  surfaces: {
    http: { method: 'get', path: '/api/config', requestFacts: ['configCaller'], noStore: true },
  },
  invoke: async (deps, _input, context) => {
    const read = deps.defaultAgentDeps?.settingsRead;
    if (!read) {
      throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
    }
    const caller = context.request?.configCaller;
    if (!caller) {
      throw new CapabilityToolError({
        code: 'CONFIG_READ_NEEDS_REQUEST',
        error: 'These settings are read through the settings route.',
      });
    }
    return read(await caller());
  },
});
