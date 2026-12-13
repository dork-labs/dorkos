/**
 * `ctx.wakes` end to end through a real isolated child (spec
 * `one-wake-and-watchers` O8: P1, P2, P3, P4, P23 through a fixture mini app).
 * A forked child with `allow.wakes` binds a watch tool; an agent's call to it,
 * through the capability registry from a chat, registers a watch for THAT
 * chat; the child fires it once per event; a call it forges or reuses is
 * refused; and a copy without the grant has no `ctx.wakes` at all.
 * The wake store is real (SQLite); only the chat's live run and the reach rule are stand-ins.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ExtensionManifestSchema } from '@dorkos/extension-api';
import { checkDeclaredTools } from '@dorkos/extension-api/tool-check';
import { noopLogger } from '@dorkos/shared/logger';
import { EffectStore } from '../../../runs/effects/effect-store.js';
import { WakeStore } from '../../../runs/wakes/wake-store.js';
import { composeRegistry } from '../../../core/capabilities/registry.js';
import { wireExtensionWakes } from '../../../../startup/steps/capability-wiring/extension-wakes.js';
import { createDataProviderContext } from '../../extension-server-api-factory.js';
import { sealAgentTools } from '../../agent-tools/seal-agent-tools.js';
import {
  cleanup,
  createHarness,
  makeHost,
  startOk,
  type Harness,
} from '../../isolation/__tests__/isolation-harness.js';
import { extensionWakes } from '../wake-port.js';
import { createExtensionWakes } from '../extension-wakes.js';

const CHAT = 'chat-demo-1';

/** The fixture mini app: a watch tool that registers, and probes that fire and forge. */
const WATCHER_SOURCE = String.raw`
'use strict';
let ctx = null;
async function attempt(fn) {
  try { return { ok: true, value: await fn() }; }
  catch (e) { return { ok: false, code: e && e.code, name: e && e.name }; }
}
module.exports = function register(router, c) {
  ctx = c;
  if (ctx.wakes) {
    ctx.tools.handle('watch_thing', async (input, call) => {
      module.exports.lastCall = call.callId;
      const watch = await ctx.wakes.register({ callId: call.callId, label: input.thing });
      return watch.id;
    });
  }
};
module.exports.probes = {
  hasWakes: () => ({ ok: true, value: ctx.wakes !== undefined }),
  fire: (id, eventId) => attempt(() => ctx.wakes.fire({ registrationId: id, eventId, text: 'PR #1 was merged.' })),
  reuseLastCall: () => attempt(() => ctx.wakes.register({ callId: module.exports.lastCall, label: 'again' })),
  forge: (callId) => attempt(() => ctx.wakes.register({ callId, label: 'forged' })),
  list: () => attempt(() => ctx.wakes.list()),
};
`;

function manifest(id: string, wakes: boolean) {
  return ExtensionManifestSchema.parse({
    id,
    name: 'PR Pal',
    version: '1.0.0',
    serverCapabilities: { serverEntry: './server.ts', runtime: 'subprocess', allow: { wakes } },
    tools: [
      {
        name: 'watch_thing',
        title: 'Watch a thing',
        description: 'Wakes this chat when the thing changes.',
        tier: 'act',
        inputSchema: {
          type: 'object',
          properties: { thing: { type: 'string' } },
          required: ['thing'],
          additionalProperties: false,
        },
        approvalDisplayFields: ['thing'],
        registersWatches: true,
      },
    ],
  });
}

let h: Harness;
let bundle: string;
let wakes: WakeStore;

beforeAll(async () => {
  h = await createHarness();
  bundle = path.join(h.tmp, 'bundles', 'watcher.js');
  await fs.writeFile(bundle, WATCHER_SOURCE);
  const db = createTestDb();
  wakes = new WakeStore(db, { effects: new EffectStore(db) });
  // The chat's live run never moves here, so a call registers in the run it opened in.
  wireExtensionWakes(
    { wakes, store: { liveRunOf: () => ({ id: 'run-1' }) as never } },
    extensionWakes,
    () => undefined
  );
});

afterAll(async () => {
  await cleanup(h);
});

/** Start the fixture isolated, with the host's real ctx and its tools offered to `registry`. */
async function start(id: string, allow: boolean) {
  const m = manifest(id, allow);
  const toolChecks = checkDeclaredTools(m);
  // The reach rule is the send service's in the server (proved in chat-reach.test.ts); here any chat may be reached.
  const wakesApi = createExtensionWakes({
    extensionId: id,
    appName: 'PR Pal',
    manifest: m,
    reach: async () => null,
  });
  const built = createDataProviderContext({
    extensionId: id,
    extensionDir: path.join(h.tmp, 'ext', id),
    dorkHome: h.dorkHome,
    extensionName: 'PR Pal',
    toolChecks,
    ...(wakesApi ? { wakes: wakesApi } : {}),
  });
  const host = makeHost(h, {
    id,
    bundle,
    overrides: { ctx: built.ctx, tools: toolChecks },
  });
  await startOk(host);
  const registry = composeRegistry([], { logger: noopLogger });
  sealAgentTools(id, 'PR Pal', toolChecks, built.tools).contribute(registry);
  return { host, registry };
}

describe('ctx.wakes in an isolated mini app', () => {
  // Purpose: P1, P2 and P4 through the real boundary: the chat comes from the call, never the app.
  it('registers for the calling chat, fires once per event, and refuses a reused or forged call', async () => {
    const { host, registry } = await start('pr-pal', true);
    const watchId = (await registry.invoke(
      'ext_pr_pal.watch_thing',
      { thing: 'PR #1 in acme/site' },
      { sessionId: CHAT }
    )) as string;
    expect(wakes.get(watchId)).toMatchObject({
      sessionId: CHAT,
      extensionId: 'pr-pal',
      state: 'active',
      askedByRunId: 'run-1',
    });

    const first = (await host.probe('fire', watchId, 'merged')) as {
      ok: boolean;
      value: { status: string; fireId: string };
    };
    const again = (await host.probe('fire', watchId, 'merged')) as typeof first;
    expect(first).toMatchObject({ ok: true, value: { status: 'saved' } });
    expect(again).toMatchObject({
      ok: true,
      value: { status: 'repeat', fireId: first.value.fireId },
    });

    // The call ended when the tool answered; a made-up id is no call at all.
    expect(await host.probe('reuseLastCall')).toMatchObject({ ok: false, code: 'call_ended' });
    expect(await host.probe('forge', '01JZZZZZZZZZZZZZZZZZZZZZZZ')).toMatchObject({
      ok: false,
      code: 'call_ended',
    });
    const listed = (await host.probe('list')) as { value: { id: string }[] };
    expect(listed.value.map((w) => w.id)).toEqual([watchId]);
    expect(JSON.stringify(listed.value)).not.toContain(CHAT);
    await host.stop();
  });

  // Purpose: P23 across the boundary: without allow.wakes the child has no ctx.wakes. (A raw
  // call it sends anyway is refused by the host: `wake-gate.test.ts`.)
  it('gives a copy without allow.wakes no ctx.wakes', async () => {
    const { host } = await start('plain-pal', false);
    expect(await host.probe('hasWakes')).toEqual({ ok: true, value: false });
    await host.stop();
  });
});
