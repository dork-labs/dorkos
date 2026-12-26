/**
 * A person's switches for one mini app and the trusted sources (DOR-4978), through both doors the
 * capability mount gives them: the REST path and `POST /api/capabilities/{id}/invoke`. What each
 * path answered as a hand route is pinned beside the other route tests; this is that the second
 * door holds, refuses and logs the same.
 */
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { frontDoorStepUpHarness } from '../../../../routes/__tests__/front-door-step-up-harness.js';
import type { RequestIngress } from '../../../core/remote/ingress-mark.js';
import { logger } from '../../../../lib/logger.js';
import { extensionDoorRoutes } from './extension-doors-fixture.js';

const RECORD = {
  id: 'northwind-tool',
  origin: 'user',
  manifest: { id: 'northwind-tool', name: 'Northwind Tool', version: '1.0.0' },
  status: 'compiled',
  scope: 'global',
  path: '/made-up/extensions/northwind-tool',
  bundleReady: true,
  hasServerEntry: false,
  hasDataProxy: false,
};
const toggled = { extension: RECORD, reloadRequired: false };
const manager = {
  get: vi.fn((): unknown => RECORD),
  listRecords: vi.fn((): unknown[] => [RECORD]),
  enable: vi.fn(async (): Promise<unknown> => toggled),
  disable: vi.fn(async (): Promise<unknown> => toggled),
  revokeRunApproval: vi.fn(async (): Promise<unknown> => RECORD),
  trustSource: vi.fn(async (): Promise<string> => 'added'),
  untrustSource: vi.fn(async (): Promise<boolean> => true),
};
const broadcastReloaded = vi.fn();
const emit = vi.fn(async () => undefined);
const owner = frontDoorStepUpHarness(() => [
  {
    path: '/',
    routes: extensionDoorRoutes(
      manager as never,
      { broadcastReloaded, activity: { emit } as never, dorkHome: '/made-up/dork-home' },
      logger
    ),
  },
]);

const ID = { id: 'northwind-tool' };
const SOURCE = { source: 'northwind/tools' };
const ONE = '/api/extensions/northwind-tool';
const TRUSTED = '/api/extensions/trusted-sources';
const TOGGLE = 'Nothing changed. Only a person turns extensions on or off, in Settings.';
const APPROVAL = 'Nothing changed. Only a person allows an extension to run, in Settings.';
const MOVE = 'Nothing moved. Only a person moves a mini app, in Settings.';
const TRUST = 'Nothing changed. Only a person trusts a source, in the app.';

/** One door: its capability, method, path, input, the write behind it, and what an agent hears. */
type Door = readonly [
  name: string,
  method: 'put' | 'post' | 'delete',
  url: string,
  input: { id: string } | { source: string },
  write: Mock,
  agentHears: string,
];
const DOORS: readonly Door[] = [
  ['enable_extension', 'put', `${ONE}/enabled`, ID, manager.enable, TOGGLE],
  ['disable_extension', 'delete', `${ONE}/enabled`, ID, manager.disable, TOGGLE],
  ['revoke_run_approval', 'delete', `${ONE}/run-approval`, ID, manager.revokeRunApproval, APPROVAL],
  ['move_out', 'post', `${ONE}/move-out`, ID, manager.listRecords, MOVE],
  ['trust_source', 'post', TRUSTED, SOURCE, manager.trustSource, TRUST],
  ['stop_trusting_source', 'delete', TRUSTED, SOURCE, manager.untrustSource, TRUST],
];

/** The same call through the REST path, then through `/invoke`. */
function bothDoors([name, method, url, input]: Door, via: RequestIngress = 'direct') {
  return [
    () => owner.call(method, url, via).send('source' in input ? input : {}),
    () => owner.call('post', `/api/capabilities/extensions.${name}/invoke`, via).send(input),
  ];
}
const door = (name: string) => DOORS.find((row) => row[0] === name)!;

/** What a call finally answered: at once, or once the owner confirmed it. */
async function settle(ask: ReturnType<typeof bothDoors>[number]) {
  const res = await ask();
  if (res.status !== 428) return { status: res.status, body: res.body };
  const done = await owner.confirm(res.body.heldActionId);
  return { status: done.body.status, body: done.body.result };
}

beforeEach(() => vi.clearAllMocks());

describe('on both doors', () => {
  it.each(DOORS)(
    '%s refuses an agent in the hand route’s words, and does nothing',
    async (...row) => {
      for (const ask of bothDoors(row)) {
        const res = await ask().set('X-DorkOS-Agent', 'made-up-unknown-token');
        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({ code: 'person_only', detail: row[5] });
      }
      expect(row[4]).not.toHaveBeenCalled();
    }
  );

  it.each(DOORS)('%s is refused from another device on the network', async (...row) => {
    for (const ask of bothDoors(row, 'lan')) {
      const res = await ask();
      expect(res.status).toBe(403);
      expect(res.body.heldActionId).toBeUndefined();
    }
    // By id, trusting a source meets its own front-door bar before the mount's network line.
    const byId = await bothDoors(row, 'lan')[1]!();
    expect(byId.body).toMatchObject(
      'source' in row[3]
        ? {
            code: 'operator_only',
            detail: 'Change which sources DorkOS trusts on the computer DorkOS runs on.',
          }
        : { code: 'not_from_network' }
    );
    expect(row[4]).not.toHaveBeenCalled();
  });

  it.each([
    ['enable_extension', 'extension_installed', 'Installed extension Northwind Tool'],
    ['disable_extension', 'extension_removed', 'Removed extension Northwind Tool'],
    [
      'revoke_run_approval',
      'extension_updated',
      'Stopped Northwind Tool from running code inside DorkOS',
    ],
    ['trust_source', 'extension_updated', 'Trusted every extension from northwind/tools'],
    [
      'stop_trusting_source',
      'extension_updated',
      'Stopped trusting every extension from northwind/tools',
    ],
  ] as const)('%s records one Activity row, as the person', async (name, event, summary) => {
    const row = door(name);
    const source = 'source' in row[3] ? row[3].source : undefined;
    for (const ask of bothDoors(row)) {
      emit.mockClear();
      broadcastReloaded.mockClear();
      expect((await settle(ask)).status).toBe(200);
      expect(emit).toHaveBeenCalledExactlyOnceWith({
        actorType: 'user',
        actorLabel: 'You',
        category: 'config',
        eventType: `config.${event}`,
        resourceType: 'extension',
        resourceId: source ?? 'northwind-tool',
        resourceLabel: source ?? 'Northwind Tool',
        summary,
      });
      // Open windows reload a mini app that changed; a source alone changes none.
      expect(broadcastReloaded.mock.calls).toEqual(source ? [] : [[['northwind-tool']]]);
    }
  });

  it.each([
    ['enable_extension', 'Turn on the extension northwind-tool.', 'northwind-tool'],
    ['trust_source', 'Trust extensions from northwind/tools.', 'northwind/tools'],
  ] as const)('%s waits for the owner, and runs once', async (name, reason, target) => {
    const row = door(name);
    for (const ask of bothDoors(row)) {
      row[4].mockClear();
      const held = await ask();
      expect(held.status).toBe(428);
      const view = await owner.call('get', `/api/step-up/${held.body.heldActionId}`);
      expect(view.body.reason).toBe(reason);
      expect(row[4]).not.toHaveBeenCalled();
      expect((await owner.confirm(held.body.heldActionId)).body).toMatchObject({ status: 200 });
      expect(row[4]).toHaveBeenCalledExactlyOnceWith(target);
    }
  });

  it('writes a trusted source the one way DorkOS spells it', async () => {
    const [name, method, url, , write, words] = door('stop_trusting_source');
    const input = { source: 'https://github.com/Northwind/tools.git' };
    for (const ask of bothDoors([name, method, url, input, write, words])) {
      expect((await ask()).status).toBe(200);
      expect(write).toHaveBeenLastCalledWith('northwind/tools');
    }
  });
});

describe('what a refusal says', () => {
  it.each([
    [
      'enable_extension',
      (): unknown => manager.enable.mockResolvedValue(null),
      404,
      'No extension named northwind-tool can be turned on.',
    ],
    [
      'disable_extension',
      (): unknown => manager.disable.mockResolvedValue(null),
      409,
      'northwind-tool is required, so it stays on.',
    ],
    [
      'revoke_run_approval',
      (): unknown => manager.get.mockReturnValue({ ...RECORD, origin: 'core' }),
      409,
      'northwind-tool ships with DorkOS. Turn it off instead.',
    ],
    ['move_out', (): unknown => undefined, 409, 'This mini app isn’t in an agent’s folder.'],
    [
      'trust_source',
      (): unknown => manager.trustSource.mockResolvedValue('unproven'),
      409,
      'Nothing from northwind/tools is installed yet, so there’s nothing to trust.',
    ],
    [
      'stop_trusting_source',
      (): unknown => manager.untrustSource.mockResolvedValue(false),
      404,
      'northwind/tools isn’t a trusted source.',
    ],
  ] as const)('%s', async (name, arrange, status, detail) => {
    arrange();
    for (const ask of bothDoors(door(name))) {
      expect(await settle(ask)).toMatchObject({ status, body: { detail } });
    }
    expect(emit).not.toHaveBeenCalled();
    expect(broadcastReloaded).not.toHaveBeenCalled();
    manager.enable.mockResolvedValue(toggled);
    manager.disable.mockResolvedValue(toggled);
    manager.get.mockReturnValue(RECORD);
    manager.trustSource.mockResolvedValue('added');
    manager.untrustSource.mockResolvedValue(true);
  });
});

describe('what an unexpected failure logs', () => {
  const MARKER = 'made-up-marker /made-up/private/folder';

  it.each([
    [
      'enable_extension',
      '[Extensions] Failed to enable northwind-tool',
      'Couldn’t turn the extension on. Try again.',
    ],
    [
      'disable_extension',
      '[Extensions] Failed to disable northwind-tool',
      'Couldn’t turn the extension off. Try again.',
    ],
    [
      'revoke_run_approval',
      '[Extensions] Failed to revoke approval for northwind-tool',
      'Couldn’t stop the extension. Try again.',
    ],
    [
      'move_out',
      '[Extensions] A move out of an agent’s folder failed',
      'That didn’t work. Nothing moved.',
    ],
    [
      'trust_source',
      '[Extensions] Failed to trust a source',
      'Couldn’t trust that source. Try again.',
    ],
    [
      'stop_trusting_source',
      '[Extensions] Failed to stop trusting a source',
      'Couldn’t stop trusting that source. Try again.',
    ],
  ] as const)(
    '%s logs the hand route’s one line, and answers plainly',
    async (name, line, detail) => {
      const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) =>
        vi.spyOn(logger, level).mockImplementation(() => undefined)
      );
      const failure = new Error(MARKER);
      const write = door(name)[4];
      for (const ask of bothDoors(door(name))) {
        for (const spy of spies) spy.mockClear();
        write.mockImplementationOnce(() => {
          throw failure;
        });
        const answer = await settle(ask);
        expect(answer).toMatchObject({ status: 500, body: { code: 'internal_error', detail } });
        expect(JSON.stringify(answer)).not.toContain('made-up-marker');
        const [errors, ...others] = spies.map((spy) => spy.mock.calls as unknown[][]);
        // A move's error can name a folder, so its line carries the error's name alone.
        const about = name === 'move_out' ? { ...ID, error: 'Error' } : failure;
        expect(errors).toEqual([[line, about]]);
        const said = others
          .flat(2)
          .map((part) => (part instanceof Error ? part.message : JSON.stringify(part)));
        expect(said.join(' ')).not.toContain('made-up-marker');
      }
      for (const spy of spies) spy.mockRestore();
    }
  );
});
