/**
 * @vitest-environment node
 *
 * A Mac home's two paths, `/relay/link` and `/relay/computer`, answer 404 on
 * every listener but a pipe's own (spec `space-computer-contract` §4.6, step
 * W6; Security's M1): the composed app as the main listener serves it, the
 * same app marked as the network, the own tunnel or managed remote access, and the
 * one upgrade router with the routes the server registers for them. A Mac
 * home with a code outstanding sits beside them, and nothing reaches it.
 */
import fs from 'node:fs';
import http, { type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, runMigrations } from '@dorkos/db';
import { initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { hubRelayComputerRoute } from '../../services/core/hub-relay/index.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { markIngress, type IngressKind } from '../../services/core/remote/ingress-mark.js';
import { attachUpgradeRouter } from '../../services/core/streams/upgrade-router.js';
import { macHomePathsUpgradeRoute } from '../../routes/mac-home-paths.js';
import { durableStreamRoutes } from '../../routes/stream-sockets.js';
import { terminalUpgradeRoute } from '../../services/terminal/index.js';
import { upgradeGuards } from '../../startup/upgrade-guards.js';
import { env } from '../../env.js';
import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor } from '../hono-api.js';
import '../../startup/__tests__/wire-person-gate.js';
import {
  cleanUp,
  farComputer,
  macHomeRig,
  raw,
  type MacHomeRig,
} from '../../services/core/mac-home/__tests__/mac-home-rig.js';

const HOST = `localhost:${env.DORKOS_PORT}`;
const VIA = 'x-test-ingress';
let home: string;
let server: http.Server;
let port: number;
let rig: MacHomeRig;
let code: string;

/** Mark a request as arriving through the listener a test header names. */
function mark(req: http.IncomingMessage): void {
  const via = req.headers[VIA];
  if (typeof via === 'string') markIngress(req, via as IngressKind);
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-mac-paths-'));
  initConfigManager(home);
  configManager.set('remoteComputers', { enabled: true });
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  const admission = new MainRequestAdmission();
  const app: RequestListener = frontDoorListener(composeFrontDoor(admission));
  server = http.createServer((req, res) => {
    mark(req);
    app(req, res);
  });
  server.prependListener('upgrade', mark);
  // The routes `index.ts` registers, in its order: an earlier one that came to
  // claim a Mac path would win here as it would in production.
  attachUpgradeRouter(
    server,
    [
      ...durableStreamRoutes,
      terminalUpgradeRoute({} as never),
      hubRelayComputerRoute(),
      macHomePathsUpgradeRoute(),
    ],
    admission,
    upgradeGuards
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  // A Mac home with a code outstanding: a request that reached its route would spend it.
  rig = await macHomeRig();
  await rig.sshPipe('forward-a');
  code = rig.mint('forward-a', farComputer().key);
});

afterAll(async () => {
  await rig.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  cleanUp();
  fs.rmSync(home, { recursive: true, force: true });
});

/** An upgrade request's status line, through the listener as `via`. */
function upgradeStatus(target: string, via: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: target,
      headers: {
        host: HOST,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        authorization: `Bearer ${'a'.repeat(43)}`,
        ...(via ? { [VIA]: via } : {}),
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the Mac home’s paths off its pipes', () => {
  for (const via of [null, 'wifi', 'own-tunnel', 'managed'] as const) {
    it(`answer 404 on ${via ?? 'the main listener'}, for each method and the upgrade`, async () => {
      for (const target of ['/relay/link', '/relay/computer']) {
        for (const method of ['GET', 'POST']) {
          const answer = await raw(port, {
            method,
            path: target,
            host: HOST,
            headers: via ? { [VIA]: via } : {},
            body: method === 'POST' ? { v: 2, code } : undefined,
          });
          // The plain 404 of the Mac paths' own route, never the app's page.
          expect(answer, `${method} ${target}`).toEqual({ status: 404, body: 'Not Found' });
        }
        expect(await upgradeStatus(target, via), `upgrade ${target}`).toBe(404);
      }
      // Nothing reached the Mac home: its code is still outstanding.
      expect(rig.home.hasOutstandingCode('forward-a')).toBe(true);
    });
  }
});
