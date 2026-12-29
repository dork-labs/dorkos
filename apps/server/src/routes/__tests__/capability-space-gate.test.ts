/**
 * The spaces gate on the mount: with spaces off it answers before the caller's bar and before the
 * input is read, the same on the capability's own path and by id.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { SPACE_GATES } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../../http/api-chain.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { barredCapability } from './bar-parity-harness.js';

const ran = vi.fn();
const capabilities = SPACE_GATES.map((spaceGate) => ({
  ...barredCapability(
    `testgate.${spaceGate.replaceAll('-', '_')}`,
    'POST',
    { callerBar: 'space-owner', spaceGate },
    ran
  ),
  input: z.object({ ref: z.string() }),
}));
const registry = composeRegistry([{ name: 'testgate', capabilities }] as never, {
  logger: noopLogger,
});

let home: string;
beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-mount-gate-')));
  initConfigManager(home);
  configManager.set('spaces', { ...configManager.get('spaces'), enabled: false });
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it.each(capabilities.map(({ id }) => id))('%s: off before the bar and the input', async (id) => {
  const app = new Hono<ApiEnv>();
  app.use(async (c, next) => {
    c.set('body', {});
    await next();
  });
  app.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  app.route(
    '/',
    createCapabilityHttpRoutes({ registry: () => registry, capabilities: capabilities as never })
  );
  const headers = { host: 'localhost', 'content-type': 'application/json', 'x-dorkos-agent': 'x' };
  const incoming = { headers, socket: { remoteAddress: '127.0.0.1' }, method: 'POST' };
  for (const url of [`/api/${id}`, `/api/capabilities/${id}/invoke`]) {
    const res = await app.request(
      url,
      { method: 'POST', headers, body: '{}' },
      { incoming, outgoing: { headersSent: false } }
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'spaces_disabled' });
  }
  expect(ran).not.toHaveBeenCalled();
});
