/**
 * @vitest-environment node
 *
 * DOR-4978: the hand routes whose paths named an action now name a thing.
 * Security's rows for a device on the network, one per rename: the owner signed
 * in on the network, through the server's real routing (`composeFrontDoor`),
 * real Better Auth and the real central network list.
 *
 * {@link OLD_ANSWERS} is what each old path answered that device at the base
 * commit (92bcece9fa). Nothing that answers below changed in the rename: the
 * central list and the group gates match a path before any route does, and
 * each handler moved with only its path changed. So where a gate refused the
 * old path it still refuses that spelling, and every other old path is a 404.
 * Callers at this computer are `contract/renamed-hand-routes.contract.test.ts`.
 */
import fs from 'node:fs';
import type { RequestListener } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';
import { createDb, runMigrations } from '@dorkos/db';

import { frontDoorListener } from '../front-door.js';
import { composeFrontDoor } from '../hono-api.js';
import { MainRequestAdmission } from '../../services/core/lifecycle/main-request-admission.js';
import { getAuth, initAuth } from '../../services/core/auth/index.js';
import { configManager, initConfigManager } from '../../services/core/config-manager.js';
import { markIngress } from '../../services/core/remote/ingress-mark.js';
import { networkSignInCookie } from '../../services/core/auth/__tests__/network-test-sign-in.js';
import { extensionListDomain } from '../../services/extensions/http-capabilities/extension-list-capabilities.js';
import { personActivityActor } from '../../services/record/activity/activity-actor.js';
import type { ExtensionManager } from '../../services/extensions/extension-manager.js';
import { setWorkspaceManager, type GatedWorkspaceManager } from '../../services/workspace/index.js';
import { workspacesDomain } from '../../services/core/self-description/dorkos-registry.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { createCloudOwnerWriteDomain } from '../../services/core/cloud/doors/cloud-owner-writes.js';
import { createHostedSpaceReadDomain } from '../../services/core/cloud/doors/hosted-space-reads.js';
import { createSignInLandingDomain } from '../../services/core/sign-in-landing/sign-in-landing-capabilities.js';
import { communityMoveUploads } from '../../services/core/cloud/community-move-upload.js';
import { noopLogger } from '@dorkos/shared/logger';
import { env } from '../../env.js';
import { RENAMED_HAND_ROUTES } from './renamed-hand-routes.js';
import '../../__tests__/wire-member-directory.js';
import '../../startup/__tests__/wire-person-gate.js';

const LOCAL = `localhost:${env.DORKOS_PORT}`;
const ORIGIN = `http://${LOCAL}`;
const VIA = 'x-test-ingress';
const target = swappableServer();

/** The central network list's refusal. */
const LIST_REFUSES = '403 not_from_network';

/**
 * What each old path answered the network device at the base commit: status
 * and problem code. Spaces are off, so the hosted-space read is the gate's 404;
 * no mini app is installed, so its room write is the extensions group's 404.
 */
const OLD_ANSWERS: Record<string, string> = {
  'POST /api/admin/reset/prepare': LIST_REFUSES,
  'POST /api/admin/reset': LIST_REFUSES,
  'POST /api/cloud/seats/s1/release': '200 -',
  'GET /api/cloud/communities/sign-in': '404 spaces_disabled',
  'POST /api/extensions/notes/forward/pending/p1/decline': LIST_REFUSES,
  'PUT /api/extensions/notes/rooms/r1/threads/e1/read': '404 not_found',
  'POST /api/files/copy': LIST_REFUSES,
  'POST /api/relay/adapters/reload': LIST_REFUSES,
  'POST /api/relay/bindings/b1/test': LIST_REFUSES,
  'POST /api/remote-access/close': LIST_REFUSES,
  'POST /api/sign-in-landings/l1/retry': '403 operator_only',
  'GET /api/workspaces/resolve?path=/nowhere': '200 -',
};

let home = '';
let cookie = '';

/** The network device's answer at one path: `status code`, and the body that said it. */
async function fromNetwork(line: string): Promise<{ answer: string; body: unknown }> {
  const [method, at] = line.split(' ') as [string, string];
  const res = await request(target.server)
    [method.toLowerCase() as 'get' | 'post' | 'put' | 'delete'](at)
    .set({ host: LOCAL, origin: ORIGIN, cookie, [VIA]: 'lan' })
    .send(method === 'GET' ? undefined : {});
  const code = (res.body as { code?: unknown } | undefined)?.code;
  return { answer: `${res.status} ${typeof code === 'string' ? code : '-'}`, body: res.body };
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-renamed-hand-network-'));
  initConfigManager(home);
  configManager.set('auth', { enabled: true });
  const db = createDb(path.join(home, 'auth.db'));
  runMigrations(db);
  initAuth(db, home);
  // No workspace holds the path, and none has an id like the old path's last segment.
  setWorkspaceManager({
    resolveByPath: async () => null,
    get: async () => undefined,
  } as unknown as GatedWorkspaceManager);
  // Admin and Relay need running services and are not mounted: the central list
  // answers a network device on each of their renamed paths before any route.
  // The workspace path lookup is `workspaces.lookup` on the capability mount (DOR-4978), and so
  // is handing a seat back, `cloud.release_seat`; nothing here reaches the link. So is Try again
  // on the sign-in page, `sign-in-landings.retry`, and a mini app's read position in a room,
  // `extensions.mark_room_read`, whose bar finds no mini app installed.
  const unused = async () => ({}) as never;
  const cloudOwnerWrites = createCloudOwnerWriteDomain({
    cancelLink: unused,
    checkLink: unused,
    unlink: unused,
    uploads: communityMoveUploads,
  });
  const noMiniApps = { get: () => undefined } as unknown as ExtensionManager;
  // Where the account signs in to a space moved there too; no official space is set here.
  const hostedSpaceReads = createHostedSpaceReadDomain({
    uploads: communityMoveUploads,
    officialOnlyOrigin: () => null,
  });
  const app: RequestListener = frontDoorListener(
    composeFrontDoor(new MainRequestAdmission(), {
      capabilities: composeRegistry(
        [
          workspacesDomain,
          cloudOwnerWrites,
          hostedSpaceReads,
          createSignInLandingDomain(),
          extensionListDomain,
        ],
        {
          logger: noopLogger,
          extensionPersonDeps: {
            manager: noMiniApps,
            broadcastReloaded: () => {},
            personActor: personActivityActor,
          },
        }
      ),
      capabilityPorts: { miniApp: () => undefined },
      extensions: {
        manager: noMiniApps,
        dorkHome: home,
        getCwd: () => null,
      },
    })
  );
  target.mount((req, res) => {
    if (req.headers[VIA] === 'lan') markIngress(req, 'lan');
    app(req, res);
  });
  const signUp = await request(target.server)
    .post('/api/auth/sign-up/email')
    .set({ host: LOCAL, origin: ORIGIN })
    .send({ email: 'owner' + '@' + 'dork.test', password: 'a-long-password-1', name: 'Owner' });
  expect(signUp.status).toBe(200);
  cookie = await networkSignInCookie(getAuth()!, LOCAL);
});

afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe('the renamed hand routes answer a device on the network as the old paths did', () => {
  it.each(RENAMED_HAND_ROUTES)('%s is now %s', async (old, renamed) => {
    const before = OLD_ANSWERS[old]!;
    const now = await fromNetwork(renamed);
    expect(now.answer).toBe(before);
    // A gate that refused the old path still refuses it. Past the gates the old
    // path is a 404, and not the one the new path gives: that one is its route's own.
    const gone = await fromNetwork(old);
    if (before.startsWith('403 ') || before === '404 spaces_disabled') {
      expect(gone.answer).toBe(before);
    } else {
      expect(gone.answer).toMatch(/^404 /);
      expect(gone.body).not.toEqual(now.body);
    }
  });
});
