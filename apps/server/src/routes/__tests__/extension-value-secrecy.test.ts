/**
 * The value of a mini app's secret or setting goes to its store and nowhere else (DOR-4978): not
 * into an answer, a held action, the log, the audit log or the Activity feed, on a person's path
 * and on a verified agent's, whether the save works, is refused or fails. The key may be named.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
import { ExtensionSecretStore } from '../../lib/secret-store/extension-secrets.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import { extensionDoorRoutes } from '../../services/extensions/http-capabilities/__tests__/extension-doors-fixture.js';
import { ExtensionSettingsStore } from '../../services/extensions/settings/extension-settings.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';
import { watchForSecrets, type SecretWatch } from './secret-watch.js';

const MARKER = 'made-up-northwind-value-7731';
const ID = 'northwind-tool';
const SECRET_URL = `/api/extensions/${ID}/secrets/api_key`;
const SETTING_URL = `/api/extensions/${ID}/settings/colour`;
const AGENT = ['X-DorkOS-Agent', 'made-up-agent-token'] as const;
const RECORD = {
  id: ID,
  manifest: {
    id: ID,
    name: 'Northwind Tool',
    version: '1.0.0',
    serverCapabilities: {
      secrets: [{ key: 'api_key', label: 'API key' }],
      settings: [{ key: 'colour', label: 'Colour', type: 'text' }],
    },
  },
};

/** Bodies that carry the marker in the wrong shape. */
const WRONG: [string, object][] = [
  ['the value nested in an object', { value: { nested: MARKER } }],
  ['the value under another name', { secret: MARKER }],
  ['the value as a field’s name', { [MARKER]: 'x' }],
  ['a list', [MARKER]],
];

let watch: SecretWatch;
const dorkHome = mkdtempSync(path.join(tmpdir(), 'extension-value-secrecy-'));
const secrets = () => new ExtensionSecretStore(ID, dorkHome);
const settings = () => new ExtensionSettingsStore(dorkHome, ID);

const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: new Hono<ApiEnv>()
      .use(async (c, next) => {
        if (c.req.header(AGENT[0]) === AGENT[1]) {
          c.set('agentIdentity', {
            agentPath: '/made-up/agents/porter',
            displayName: 'Porter',
            createdAt: '2026-11-01T00:00:00.000Z',
          });
        }
        await next();
      })
      .route(
        '/',
        extensionDoorRoutes(
          { get: () => RECORD } as never,
          // Each test has its own watch, so both are read when they are called.
          { dorkHome, activity: { emit: (e: never) => watch.activity.emit(e) } as never },
          logger as never,
          (invocation) => watch.observer(invocation)
        )
      ),
  },
]);

beforeEach(async () => {
  resetHeldStepUpsForTests();
  await secrets().delete('api_key');
  await settings().delete('colour');
  watch = watchForSecrets();
});
afterEach(() => {
  watch.stop();
  vi.restoreAllMocks();
});
afterAll(() => rmSync(dorkHome, { recursive: true, force: true }));

/** Send `body` to a value's own path, as the person or as a verified agent. */
async function put(url: string, body: object, as: 'person' | 'agent') {
  const req = owner.call('put', url);
  if (as === 'agent') req.set(...AGENT);
  return watch.saw(await req.send(body));
}

describe('the watch itself', () => {
  it('finds a secret an error carries, so an empty list means something', () => {
    logger.error('made-up failure', new Error(`could not write ${MARKER}`));
    expect(watch.places(MARKER)).toEqual(['log']);
  });
});

describe('a secret’s value', () => {
  it('stays out of the hold, the answers and the records when a person confirms it', async () => {
    const held = await put(SECRET_URL, { value: MARKER }, 'person');
    expect(held.status).toBe(428);
    const done = watch.saw(await owner.confirm(held.body.heldActionId));
    expect(done.body).toMatchObject({ ok: true, status: 200 });
    expect(await secrets().get('api_key')).toBe(MARKER);
    // The key is named, so each place really was written to.
    const written = watch.written();
    expect(written.holds).toContain('api_key');
    expect(written.activity).toContain('api_key');
    expect(written.audit).toContain('extensions.set_secret');
    expect(watch.places(MARKER)).toEqual([]);
  });

  it('stays out of the answers and the records when a verified agent saves it', async () => {
    const saved = await put(SECRET_URL, { value: MARKER }, 'agent');
    expect(saved.status).toBe(200);
    expect(await secrets().get('api_key')).toBe(MARKER);
    const written = watch.written();
    expect(written.activity).toContain('api_key');
    expect(written.audit).toContain('extensions.set_secret');
    expect(watch.places(MARKER)).toEqual([]);
  });

  it.each(['person', 'agent'] as const)(
    'stays out of everything when the store fails for the %s',
    async (as) => {
      vi.spyOn(ExtensionSecretStore.prototype, 'set').mockRejectedValue(
        new Error(`could not write ${MARKER}`)
      );
      const first = await put(SECRET_URL, { value: MARKER }, as);
      const failed =
        as === 'agent' ? first : watch.saw(await owner.confirm(first.body.heldActionId));
      expect(failed.text).toContain('Couldn’t save the secret. Try again.');
      expect(watch.written().log).toContain('extensions.set_secret');
      expect(watch.places(MARKER)).toEqual([]);
    }
  );
});

describe('a setting’s value', () => {
  it.each(['person', 'agent'] as const)(
    'stays out of the answers and the records when the %s saves it',
    async (as) => {
      expect((await put(SETTING_URL, { value: MARKER }, as)).status).toBe(200);
      expect(await settings().get('colour')).toBe(MARKER);
      const written = watch.written();
      expect(written.activity).toContain('colour');
      expect(written.audit).toContain('extensions.set_setting');
      expect(watch.places(MARKER)).toEqual([]);
    }
  );

  it('stays out of the log when the store fails', async () => {
    vi.spyOn(ExtensionSettingsStore.prototype, 'set').mockRejectedValue(
      new Error(`could not write ${MARKER}`)
    );
    expect((await put(SETTING_URL, { value: MARKER }, 'person')).status).toBe(500);
    expect(watch.written().log).toContain('extensions.set_setting');
    expect(watch.places(MARKER)).toEqual([]);
  });
});

describe.each([
  ['secret', SECRET_URL, 'extensions.set_secret', 'api_key'],
  ['setting', SETTING_URL, 'extensions.set_setting', 'colour'],
])('a %s sent wrong', (_what, url, capabilityId, key) => {
  it.each(WRONG)('is refused without being repeated: %s', async (_name, body) => {
    for (const as of ['person', 'agent'] as const) {
      expect((await put(url, body, as)).status).toBe(400);
    }
    expect(watch.places(MARKER)).toEqual([]);
  });

  it('is not taken by id, and not repeated', async () => {
    for (const as of ['person', 'agent'] as const) {
      const res = await owner
        .call('post', `/api/capabilities/${capabilityId}/invoke`)
        .set(as === 'agent' ? { [AGENT[0]]: AGENT[1] } : {})
        .send({ id: ID, key, value: MARKER });
      expect(watch.saw(res).status).toBe(404);
      expect(res.body.code).toBe('unknown_capability');
    }
    expect(await secrets().has('api_key')).toBe(false);
    expect(await settings().get('colour')).toBeNull();
    expect(watch.places(MARKER)).toEqual([]);
  });
});
