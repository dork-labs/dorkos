import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { initBoundary } from '../../../../lib/boundary.js';
import { createOpencodeClient } from '@opencode-ai/sdk';
import {
  OpenCodeInstalledCommandBindings,
  installedCommandAlias,
} from '../messaging/installed-command-bindings.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';
import { messageUpdated, sessionIdle, userMessage } from './opencode-sse-fixtures.js';
import { scriptedSidecar } from './tool-turn/sidecar.js';

/** Run the real command registration and SDK requests against a scripted sidecar. */
export function scriptedInstalledCommandSidecar(
  root: string,
  workspace: string,
  fetch: (request: Request) => Promise<Response>
) {
  const binding = new OpenCodeInstalledCommandBindings(() => root);
  type Publication = Awaited<ReturnType<typeof binding.publish>>;
  let wanted: Publication | undefined;
  let active: Publication | undefined;
  const sidecar = scriptedSidecar(workspace);
  const sdk = createOpencodeClient({ baseUrl: 'http://opencode.example.test', fetch });
  Object.assign(sidecar.client.session, {
    command: sdk.session.command.bind(sdk.session),
    message: sdk.session.message.bind(sdk.session),
    status: async () => ({ data: {} }),
  });
  Object.assign(sidecar.client, {
    instance: {
      dispose: async () => {
        active = wanted;
        return { data: true };
      },
    },
    command: {
      list: async () => ({
        data: (active?.entries ?? []).map((entry) => ({
          name: installedCommandAlias(entry),
          template: entry.template,
          description: entry.description,
          agent: null,
          model: null,
          subtask: null,
        })),
      }),
    },
  });
  const provider: OpenCodeClientProvider = {
    getClient: async () => sidecar.sdk,
    peekClient: () => sidecar.sdk,
    installedCommands: {
      bindMessage: binding.bindMessage.bind(binding),
      publish: async (directory) => {
        const published = await binding.publish(directory);
        wanted = published;
        return {
          ...published,
          registration: async () =>
            active?.generation === published.generation
              ? {
                  generation: published.generation,
                  registrationId: 'fixture',
                  accepted: published.entries.map(installedCommandAlias),
                  refused: [],
                }
              : undefined,
        };
      },
    },
  };
  return { sidecar, provider };
}

/** Give the fixture its own workspace, DorkOS data, and empty home. */
export async function installedCommandWorkspace() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'oc-message-route-')));
  const workspace = path.join(root, 'workspace');
  const dorkHome = path.join(root, 'dork');
  const home = path.join(root, 'home');
  await Promise.all([workspace, dorkHome, home].map((dir) => mkdir(dir)));
  vi.stubEnv('DORK_HOME', dorkHome);
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('BETTER_AUTH_SECRET', undefined);
  await initBoundary(root);
  return { root, workspace, dorkHome };
}

/** Prove that two people looking at one draft get only one durable acceptance. */
export async function expectSingleDraftReplacement(
  post: (window: string) => PromiseLike<{ status: number; body: { code?: string } }>,
  releaseAnswer: () => void,
  request: () => [Request, { messageID: string }] | undefined,
  sidecar: ReturnType<typeof scriptedSidecar>
) {
  const pending = Promise.all([post('fixture-window-one'), post('fixture-window-two')]);
  releaseAnswer();
  await vi.waitFor(() => expect(request()).toBeDefined(), { timeout: 5_000 });
  const [called, { messageID }] = request()!;
  const nativeId = new URL(called.url).pathname.split('/')[2]!;
  sidecar.emit(messageUpdated(userMessage(nativeId, messageID)));
  sidecar.emit(sessionIdle(nativeId));
  const results = await pending;
  expect(results.map(({ status }) => status).sort()).toEqual([202, 404]);
  expect(results.find(({ status }) => status === 404)?.body.code).toBe('queued_message_not_found');
}
