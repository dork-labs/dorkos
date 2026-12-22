/**
 * `POST /api/sharing-card/shown` runs its bars in front of any write, counts a
 * render only with a signed-in session or the desktop app's key, and writes
 * nothing while the per-build default is off (ADR 261122-133041). What a
 * render records once the default is on is `channel-notice.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { jsonBodyParser, parseRequestBody } from '@dorkos/http-kit';
import request from '@dorkos/test-utils/supertest';
import { honoListener, listeningServer } from '@dorkos/test-utils/listening-server';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { initConfigManager, configManager } from '../../services/core/config-manager.js';
import { resolveTrustedOrigins } from '../../lib/trusted-origins.js';
import {
  mintDesktopCardKey,
  resetDesktopCardKeyForTests,
} from '../../services/telemetry/desktop-card-key.js';
import type { ChannelDefault } from '@dorkos/shared/telemetry-consent';
import { createTelemetryCardRoutes } from '../telemetry-card.js';

// The route reads the kill switches from the server's parsed env, which is read
// once at import. CI runs with DO_NOT_TRACK on (DOR-5726), so clear both before
// anything is imported.
vi.hoisted(() => {
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.stubEnv('DORKOS_TELEMETRY_DISABLED', '');
});

let home: string;
let channelDefault: ChannelDefault;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-card-'));
  initConfigManager(home);
  channelDefault = 'inform';
});
afterEach(() => {
  resetDesktopCardKeyForTests();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const BODY = JSON.stringify({ timeZone: 'America/Chicago', locale: 'en-US' });

// The chain's body stage, as the real app runs it before every route, and a
// stand-in for the session gate: `x-test-session` is a proved session cookie
// for the account it names, and `u-owner` owns this install.
const app = new Hono<{ Variables: { user?: { userId: string; credential: 'cookie' } } }>()
  .use(parseRequestBody({ fallback: jsonBodyParser('1mb') }))
  .use(async (c, next) => {
    const userId = c.req.header('x-test-session');
    if (userId) c.set('user', { userId, credential: 'cookie' });
    await next();
  })
  .route(
    '/api/sharing-card',
    createTelemetryCardRoutes({
      channelDefault: () => channelDefault,
      ownsThisComputer: (user) => user?.userId === 'u-owner',
    })
  );
const server = listeningServer(honoListener(app));

/** POST the card's report with these headers, the way a browser would. */
async function post(headers: Record<string, string>, body = BODY) {
  const response = await request(server).post('/api/sharing-card/shown').set(headers).send(body);
  return { status: response.status, json: async () => response.body as Record<string, unknown> };
}

const ownPage = () => ({ origin: resolveTrustedOrigins()[0]!, 'content-type': 'application/json' });

describe('POST /api/sharing-card/shown', () => {
  it('refuses a caller that names itself an agent, and records nothing', async () => {
    const response = await post({ ...ownPage(), 'x-dorkos-agent': 'agent-token' });
    expect(response.status).toBe(403);
    expect(configManager.get('telemetry').channelNotice).toBeNull();
  });

  it('refuses a request that is not from one of this server’s own pages, or not JSON', async () => {
    const cases: Record<string, string>[] = [
      { 'content-type': 'application/json' },
      { origin: 'https://example.test', 'content-type': 'application/json' },
      { origin: ownPage().origin, 'content-type': 'text/plain' },
    ];
    for (const headers of cases) {
      const response = await post(headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      // Another site is already refused by the person bar; the page bar takes the rest.
      expect(['person_only', 'origin_not_allowed']).toContain((await response.json()).code);
    }
  });

  it('refuses a body that is not a time zone and locale', async () => {
    const response = await post(ownPage(), JSON.stringify({ informed: true }));
    expect(response.status).toBe(400);
  });

  it('records nothing from a request that proves neither a session nor the desktop app', async () => {
    // What an agent's shell can send with login off: the right Origin, JSON,
    // no agent header, no session, no key.
    const response = await post(ownPage());
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      recorded: false,
      reason: 'not_proved_here',
      channelNotice: null,
    });
    expect(configManager.get('telemetry').channelNotice).toBeNull();
  });

  it('records nothing with a wrong desktop key', async () => {
    mintDesktopCardKey('desktop');
    const response = await post({ ...ownPage(), 'x-dorkos-card-key': 'made-up-wrong-key' });
    expect(response.status).toBe(202);
    expect(configManager.get('telemetry').channelNotice).toBeNull();
  });

  it('records a render from the desktop app’s own window, by its key', async () => {
    const key = mintDesktopCardKey('desktop')!;
    const response = await post({ ...ownPage(), 'x-dorkos-card-key': key });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      recorded: true,
      channelNotice: { informed: true, cardShown: true },
    });
    expect(configManager.get('telemetry').channelNotice).toMatchObject({ cardShown: true });
  });

  it('records nothing from a signed-in session that is not the install Owner’s', async () => {
    const response = await post({ ...ownPage(), 'x-test-session': 'u-guest' });
    expect(response.status).toBe(202);
    expect((await response.json()).reason).toBe('not_proved_here');
    expect(configManager.get('telemetry').channelNotice).toBeNull();
  });

  it('records a render from the install Owner’s session', async () => {
    const response = await post({ ...ownPage(), 'x-test-session': 'u-owner' });
    expect(response.status).toBe(200);
    expect((await response.json()).recorded).toBe(true);
    expect(configManager.get('telemetry').channelNotice).toMatchObject({ cardShown: true });
  });

  it('writes an unchanged record only once, so a launch leaves no second audit line', async () => {
    const set = vi.spyOn(configManager, 'set');
    await post({ ...ownPage(), 'x-test-session': 'u-owner' });
    await post({ ...ownPage(), 'x-test-session': 'u-owner' });
    expect(set.mock.calls.filter(([key]) => key === 'telemetry')).toHaveLength(1);
  });

  it('records nothing while the per-build default is off', async () => {
    channelDefault = 'off';
    const response = await post({ ...ownPage(), 'x-test-session': 'u-owner' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      recorded: false,
      reason: 'nothing_to_record',
      channelNotice: null,
    });
    expect(configManager.get('telemetry').channelNotice).toBeNull();
  });
});
