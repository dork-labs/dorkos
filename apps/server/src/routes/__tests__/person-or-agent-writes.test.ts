/**
 * The five writes that answer a person and an agent differently (DOR-4978), on both of the
 * mount's doors: their REST path and `POST /api/capabilities/{id}/invoke`. The installer, the
 * update flow and the dev link service are the real ones, over a made-up publisher whose package
 * changes between the ask and the yes.
 *
 * @vitest-environment node
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentPermissions } from '@dorkos/shared/permissions';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

import type { ApiEnv } from '../../http/api-chain.js';
import { logger } from '../../lib/logger.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { createCapabilityAttributionObserver } from '../../services/core/agent-identity/capability-attribution.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import { resetHeldStepUpsForTests } from '../../services/core/auth/step-up/step-up-holds.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/permission-enforcement.js';
import { confirmedHomeSkillFixture } from '../../services/marketplace/__tests__/confirmed-home-skill-fixture.js';
import { memoryConsentStore } from '../../services/marketplace/dev-links/__tests__/memory-consent-store.js';
import { DevLinkService } from '../../services/marketplace/dev-links/index.js';
import { marketplaceDoorsDomain } from '../../services/marketplace/doors/marketplace-door-capabilities.js';
import { scanUpdateView } from '../../services/marketplace/flows/update-installed.js';
import { UpdateFlow } from '../../services/marketplace/flows/update.js';
import { TokenConfirmationProvider } from '../../services/marketplace-mcp/confirmation-provider.js';
import { marketplaceDomain } from '../../services/marketplace-mcp/marketplace-capabilities.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import type { ActivityService } from '../../services/record/activity/activity-service.js';
import type { ApplyShapeDeps } from '../../services/shapes/apply-shape.js';
import { shapeListDomain } from '../../services/shapes/shape-list-capability.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const PACKAGE = 'valid-plugin';
const SHAPE = 'northwind-ops';

/** One of the five writes, with something real for it to act on. */
interface Write {
  path: string;
  body: Record<string, unknown>;
  /** The same call by id. */
  input: Record<string, unknown>;
  /** What a run leaves behind. */
  ran: () => Promise<boolean>;
  /** Change what the ask was about, before the yes. */
  change: () => Promise<void>;
  /** What a yes to the old content answers, for a person and for an agent. */
  changed: { person: number; agent: number };
}

type Fixture = Awaited<ReturnType<typeof confirmedHomeSkillFixture>>;
let f: Fixture;
let linked: string;
let installedShape = true;
const setActiveShape = vi.fn();
/** Refilled for every test, so each write acts on a fresh publisher. */
const market = {} as MarketplaceMcpDeps;

const globalInstall = () => path.join(f.dorkHome, 'plugins', PACKAGE, '.dork', 'manifest.json');
const isInstalled = async () => existsSync(globalInstall());

/** Write the linked folder's hook, which is what its card and its hold describe. */
const writeLinkedHook = (command: string) =>
  writeFile(
    path.join(linked, 'hooks', 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
  );

const WRITES: Record<string, () => Promise<Write>> = {
  'marketplace.install_package': async () => {
    const body = { source: f.req.source };
    return {
      path: `/api/marketplace/packages/${PACKAGE}/install`,
      body,
      input: { name: PACKAGE, ...body },
      ran: isInstalled,
      change: () => f.replaceSource(),
      // An agent's yes covers the files on its card, so other files raise another.
      changed: { person: 412, agent: 202 },
    };
  },
  'marketplace.apply_updates': async () => {
    const { projectPath } = f.req;
    const { installPath } = await f.installer.install(f.req, await f.approval());
    await f.replaceSource();
    const { checks } = await market.updateFlow.planInstallations({
      installations: await scanUpdateView(f, projectPath),
      disclose: true,
    });
    const { latestVersion, disclosed, contentHash } = checks[0]!;
    const body = {
      apply: true,
      projectPath,
      targets: [{ installPath, latestVersion, disclosed, contentHash }],
    };
    return {
      path: '/api/marketplace/updates',
      body,
      input: body,
      ran: async () =>
        (await readFile(path.join(installPath, '.dork', 'manifest.json'), 'utf-8')).includes(
          '"2.0.0"'
        ),
      change: () => f.replaceSource({ version: '3.0.0', commit: 'c'.repeat(40) }),
      changed: { person: 412, agent: 412 },
    };
  },
  'marketplace.create_dev_link': async () => {
    const body = { path: linked, scope: 'global' };
    return {
      path: '/api/marketplace/dev-links',
      body,
      input: body,
      ran: async () => (await market.devLinks!.list()).links.length > 0,
      change: () => writeLinkedHook('echo something-else'),
      changed: { person: 412, agent: 202 },
    };
  },
  'shapes.apply': async () => ({
    path: `/api/shapes/${SHAPE}/applications`,
    body: {},
    input: { name: SHAPE },
    ran: async () => setActiveShape.mock.calls.length > 0,
    change: async () => void (installedShape = false),
    changed: { person: 404, agent: 404 },
  }),
  'marketplace.uninstall_package': async () => {
    await f.installer.install({ name: PACKAGE, source: f.req.source });
    return {
      path: `/api/marketplace/packages/${PACKAGE}/uninstall`,
      body: {},
      input: { name: PACKAGE, options: {} },
      ran: async () => !(await isInstalled()),
      change: () => rm(path.dirname(path.dirname(globalInstall())), { recursive: true }),
      changed: { person: 404, agent: 404 },
    };
  },
};
const HELD = [
  'marketplace.install_package',
  'marketplace.apply_updates',
  'marketplace.create_dev_link',
  'shapes.apply',
];
const UNINSTALL = 'marketplace.uninstall_package';
const DOORS = ['path', 'id'] as const;
type Door = (typeof DOORS)[number];
const onBoth = (ids: string[]) => ids.flatMap((id) => DOORS.map((door) => [id, door] as const));

const applyDeps = {
  manifestResolver: {
    resolve: async () =>
      installedShape
        ? {
            name: SHAPE,
            activates: [],
            layout: { sidebarOpen: true, openPanels: [], focusDashboardSections: [] },
            agents: [],
            schedules: [],
            connections: [],
          }
        : null,
  },
  extensionManager: { get: () => undefined },
  secretChecker: { isSet: async () => true },
  agentRegistry: { listWithPaths: () => [] },
  scheduleService: { listSchedules: () => [], deleteSchedulesForShape: async () => [] },
  configStore: {
    getShapePrefs: () => ({ active: null, agentDefaults: {}, autoFollowAgent: false }),
    setActiveShape,
  },
} as unknown as ApplyShapeDeps;

/** The lines the Activity feed was given. */
const feed = vi.fn();
const shapeListDeps = { applyDeps } as never;
const registry = composeRegistry(
  [marketplaceDoorsDomain, marketplaceDomain, shapeListDomain],
  { logger: noopLogger, marketplaceDeps: market, shapeListDeps },
  createCapabilityAttributionObserver({ emit: feed } as unknown as ActivityService)
);
const db = createTestDb();
const approvals = new ApprovalService(db);

const AGENT: AgentIdentity = {
  agentPath: '/projects/tender',
  displayName: 'Tender',
  createdAt: new Date().toISOString(),
};
/** Whom the next request is from, beside its cookie, and what it presents. */
let identity: AgentIdentity | undefined;
let headers: Record<string, string> = {};
/** What the person set for the agent about removing packages. */
let uninstalls: 'ask' | 'allowed' = 'ask';
/** What the person set for every caller, action by action. */
let everyone: Record<string, 'allowed'> = {};

const speaker = new Hono<ApiEnv>().use('*', async (c, next) => {
  if (identity) c.set('agentIdentity', identity);
  await next();
});
const owner = frontDoorStepUpHarness(
  () => [
    { path: '/', routes: speaker },
    {
      path: '/',
      routes: createCapabilityHttpRoutes({
        registry: () => registry,
        capabilities: [...marketplaceDoorsDomain.capabilities, ...shapeListDomain.capabilities],
      }),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ],
  { headers: () => headers }
);

beforeAll(() => {
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: everyone } }),
    readAgentPermissions: async () =>
      ({
        actions: { 'marketplace.install': 'allowed', 'marketplace.uninstall': uninstalls },
      }) as unknown as AgentPermissions,
  });
});
afterAll(() => {
  resetPermissionGate();
  resetCapabilityTierGate();
  db.$client.close();
});
beforeEach(async () => {
  resetHeldStepUpsForTests();
  identity = undefined;
  headers = {};
  uninstalls = 'ask';
  everyone = {};
  installedShape = true;
  setActiveShape.mockClear();
  feed.mockClear();
  f = await confirmedHomeSkillFixture();
  // It runs a hook on its own, so an agent's global install is asked about.
  const hooks = path.join(f.root, 'publisher', 'hooks');
  await mkdir(hooks, { recursive: true });
  await writeFile(
    path.join(hooks, 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } })
  );
  linked = path.join(f.root, 'work', 'northwind-tools');
  for (const dir of ['.dork', 'hooks']) await mkdir(path.join(linked, dir), { recursive: true });
  await writeFile(
    path.join(linked, '.dork', 'manifest.json'),
    JSON.stringify({ name: 'northwind-tools', version: '1.0.0', type: 'plugin' })
  );
  await writeLinkedHook('echo hi');
  Object.assign(market, f, {
    updateFlow: new UpdateFlow(f),
    confirmationProvider: new TokenConfirmationProvider(approvals),
    consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    onPluginsChanged: vi.fn(),
    devLinks: new DevLinkService({
      consent: memoryConsentStore(),
      dorkHome: f.dorkHome,
      approvals: { read: () => ({ approvedToRun: [], approvedSources: {} }), write: () => {} },
      onPluginsChanged: () => undefined,
      refreshExtensions: () => undefined,
      boundary: () => f.root,
    }),
  });
});
afterEach(async () => {
  installProgramReach(null);
  for (const { approvalId } of approvals.listPending()) approvals.deny(approvalId);
  await rm(f.root, { recursive: true, force: true });
});

/** A card's token, in whichever way its write takes one back. */
type Yes = { confirmationToken: string } | { approvalToken: string } | undefined;

/** Send a write through one door, with the yes it was given. */
function send(id: string, write: Write, door: Door, yes?: Yes) {
  headers = yes && 'approvalToken' in yes ? { 'X-DorkOS-Approval': yes.approvalToken } : {};
  const inBody = yes && 'confirmationToken' in yes ? yes : {};
  return door === 'path'
    ? owner.call('post', write.path).send({ ...write.body, ...inBody })
    : owner
        .call('post', `/api/capabilities/${id}/invoke`)
        .send({ ...write.input, ...inBody } as object);
}

/** The card an answer waits on: its approval, and the token a person's yes makes good. */
function cardOf(body: Record<string, string>): { approvalId: string; yes: Yes } {
  expect(body.approvalId, JSON.stringify(body)).toBeTypeOf('string');
  return {
    approvalId: body.approvalId!,
    yes: body.confirmationToken
      ? { confirmationToken: body.confirmationToken }
      : { approvalToken: body.approvalToken! },
  };
}

describe('a person', () => {
  it.each(onBoth(HELD))('%s by %s runs only on their confirmation', async (id, door) => {
    const write = await WRITES[id]!();
    const held = await send(id, write, door);
    expect(held.status, JSON.stringify(held.body)).toBe(428);
    expect(await write.ran()).toBe(false);
    headers = {};
    const { body } = await owner.confirm(held.body.heldActionId);
    expect(body, JSON.stringify(body)).toMatchObject({ ok: true });
    expect(await write.ran()).toBe(true);
    expect(approvals.listPending()).toEqual([]);
    expect(feed).not.toHaveBeenCalled();
  });

  it.each(onBoth(HELD))('%s by %s is refused when it changed since', async (id, door) => {
    const write = await WRITES[id]!();
    const held = await send(id, write, door);
    await write.change();
    const { body } = await owner.confirm(held.body.heldActionId);
    expect(body.status, JSON.stringify(body)).toBe(write.changed.person);
    expect(await write.ran()).toBe(false);
  });

  it('uninstalls at once on the path, and waits on a card by id', async () => {
    const write = await WRITES[UNINSTALL]!();
    const { approvalId } = cardOf((await send(UNINSTALL, write, 'id')).body);
    expect(approvals.getPending(approvalId)).toMatchObject({
      capabilityId: 'marketplace.uninstall',
    });
    expect(await write.ran()).toBe(false);
    expect((await send(UNINSTALL, write, 'path')).status).toBe(200);
    expect(await write.ran()).toBe(true);
    expect(feed).not.toHaveBeenCalled();
  });
});

describe('an agent', () => {
  const all = onBoth([...HELD, UNINSTALL]);

  it.each(all)('%s by %s runs only with a person’s yes', async (id, door) => {
    identity = AGENT;
    const write = await WRITES[id]!();
    const asked = await send(id, write, door);
    const { approvalId, yes } = cardOf(asked.body);
    expect(asked.body.heldActionId).toBeUndefined();
    expect(await write.ran()).toBe(false);

    // Not yet answered, the token opens nothing.
    await send(id, write, door, yes);
    expect(await write.ran()).toBe(false);

    approvals.grant(approvalId);
    const other = door === 'path' ? 'id' : 'path';
    const done = await send(id, write, other, yes);
    expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    expect(await write.ran()).toBe(true);
  });

  it.each(all)('%s by %s is not let through when it changed since', async (id, door) => {
    identity = AGENT;
    const write = await WRITES[id]!();
    const { approvalId, yes } = cardOf((await send(id, write, door)).body);
    approvals.grant(approvalId);
    await write.change();
    const settled = vi.mocked(market.consent.settle).mock.calls.length;
    const res = await send(id, write, door, yes);
    if (write.changed.agent === 202) {
      expect(cardOf(res.body).approvalId).not.toBe(approvalId);
      expect(await write.ran()).toBe(false);
    } else {
      expect(res.status, JSON.stringify(res.body)).toBe(write.changed.agent);
    }
    expect(vi.mocked(market.consent.settle).mock.calls).toHaveLength(settled);
    expect(setActiveShape).not.toHaveBeenCalled();
  });

  it.each(DOORS)('uninstalls by %s unasked when its permissions allow it', async (door) => {
    identity = AGENT;
    uninstalls = 'allowed';
    const write = await WRITES[UNINSTALL]!();
    expect((await send(UNINSTALL, write, door)).status).toBe(200);
    expect(await write.ran()).toBe(true);
  });

  it.each(DOORS)(
    'installs into a project by %s unasked, held to the previewed files',
    async (door) => {
      identity = AGENT;
      const write = await WRITES['marketplace.install_package']!();
      const { projectPath } = f.req;
      write.body = { ...write.body, projectPath };
      write.input = { ...write.input, projectPath };
      expect((await send('marketplace.install_package', write, door)).status).toBe(200);
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it.each(all)('%s by %s is refused once its access was turned off', async (id, door) => {
    const write = await WRITES[id]!();
    identity = { ...AGENT, inactive: 'revoked' };
    const res = await send(id, write, door);
    expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
    expect(await write.ran()).toBe(false);
    expect(approvals.listPending()).toEqual([]);
  });
});

describe('a program’s key', () => {
  type As = keyof typeof PROGRAM_LEVELS | 'no level' | 'saved';
  let asked: { key: string; id: string };
  /** Send a write as a new key, at one level or `saved`; with a `yes`, as the key that asked. */
  async function sendAsKey(id: string, write: Write, door: Door, as: As, yes?: Yes) {
    if (!yes) {
      const body = { userId: readOwnerAccount()!.id, name: 'made-up key' };
      asked = await owner.auth()!.api.createApiKey({ body });
    }
    const saved = as === 'saved';
    const level = saved || as === 'no level' ? null : PROGRAM_LEVELS[as];
    installProgramReach({
      setting: () => ({ reach: saved ? 'own' : 'all', level, wordsTrusted: false, files: true }),
      seated: () => new Set(),
      savedKeyId: () => (saved ? asked.id : undefined),
    });
    return send(id, write, door, yes).unset('Cookie').set('Authorization', `Bearer ${asked.key}`);
  }

  it.each([
    ...(['Full autonomy', 'saved'] as const).flatMap((as) =>
      onBoth([...HELD, UNINSTALL]).map((call) => [...call, as] as const)
    ),
  ])('%s by %s gets a card, not the hold (%s)', async (id, door, as) => {
    const write = await WRITES[id]!();
    const res = await sendAsKey(id, write, door, as);
    expect(res.body.heldActionId).toBeUndefined();
    cardOf(res.body);
    expect(await write.ran()).toBe(false);
  });

  it.each(onBoth([...HELD, UNINSTALL]))(
    '%s by %s raises no card for a turned-off agent with a key',
    async (id, door) => {
      const write = await WRITES[id]!();
      identity = { ...AGENT, inactive: 'revoked' };
      const res = await sendAsKey(id, write, door, 'Full autonomy');
      expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
      expect(await write.ran()).toBe(false);
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it.each(
    (['Read only', 'no level', 'Ask first', 'Act'] as const).flatMap((as) =>
      onBoth([...HELD, UNINSTALL]).map((call) => [...call, as] as const)
    )
  )('%s by %s is refused at %s', async (id, door, as) => {
    const write = await WRITES[id]!();
    const res = await sendAsKey(id, write, door, as);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.detail).toContain('A key needs Full autonomy');
    expect(approvals.listPending()).toEqual([]);
    expect(await write.ran()).toBe(false);
  });

  it.each(
    (['Ask first', 'Act', 'Full autonomy', 'saved'] as const).flatMap((as) =>
      DOORS.map((door) => [door, as] as const)
    )
  )('uninstalls by %s when removing packages is Allowed, by its level (%s)', async (door, as) => {
    everyone = { 'marketplace.uninstall': 'allowed' };
    const write = await WRITES[UNINSTALL]!();
    const res = await sendAsKey(UNINSTALL, write, door, as);
    const runs = as === 'Full autonomy' || as === 'saved';
    expect(res.status, JSON.stringify(res.body)).toBe(runs ? 200 : 403);
    expect(approvals.listPending()).toEqual([]);
    expect(await write.ran()).toBe(runs);
  });

  it.each(
    (['Act', 'Full autonomy'] as const).flatMap((as) => DOORS.map((door) => [door, as] as const))
  )('installs into a project by %s when that is Allowed, by its level (%s)', async (door, as) => {
    everyone = { 'marketplace.install': 'allowed' };
    const id = 'marketplace.install_package';
    const write = await WRITES[id]!();
    const { projectPath } = f.req;
    write.body = { ...write.body, projectPath };
    write.input = { ...write.input, projectPath };
    const res = await sendAsKey(id, write, door, as);
    expect(res.status, JSON.stringify(res.body)).toBe(as === 'Full autonomy' ? 200 : 403);
    expect(approvals.listPending()).toEqual([]);
  });

  // What `dorkos install`, `dorkos update` and `dorkos uninstall` send, on the paths they call.
  it.each(['marketplace.install_package', 'marketplace.apply_updates', UNINSTALL])(
    '%s runs for the command line’s saved key at this computer, once a person said yes',
    async (id) => {
      // As DorkOS comes: a package may be asked for, and what it runs is on its own card.
      everyone = { 'marketplace.install': 'allowed' };
      const write = await WRITES[id]!();
      const { approvalId, yes } = cardOf((await sendAsKey(id, write, 'path', 'saved')).body);
      approvals.grant(approvalId);
      const done = await sendAsKey(id, write, 'path', 'saved', yes);
      expect(done.status, JSON.stringify(done.body)).toBe(200);
      expect(await write.ran()).toBe(true);
    }
  );
});

describe('an unexpected failure', () => {
  const failing = new Error('made-up-marker');
  /** What breaks once a person was asked. */
  const BREAKS: Record<string, () => { mockImplementation(fn: () => never): unknown }> = {
    'marketplace.install_package': () => vi.spyOn(market.installer, 'install'),
    'marketplace.apply_updates': () => vi.spyOn(market.updateFlow, 'planInstallations'),
    'marketplace.create_dev_link': () => vi.spyOn(market.devLinks!, 'link'),
    'marketplace.uninstall_package': () => vi.spyOn(market.uninstallFlow, 'uninstall'),
    'shapes.apply': () => setActiveShape,
  };
  /** The lines the hand route logged for it. A Shape's only ever named the error's class. */
  const LOGGED: Record<string, string[]> = {
    'marketplace.install_package': [`Failed to install package ${PACKAGE}`, 'request failed'],
    'marketplace.apply_updates': ['Failed to apply updates', 'request failed'],
    'marketplace.create_dev_link': ['Failed to link the folder'],
    'marketplace.uninstall_package': [`Failed to uninstall package ${PACKAGE}`, 'request failed'],
    'shapes.apply': [],
  };

  it.each(Object.keys(BREAKS))('%s is logged as before and never sent', async (id) => {
    const write = await WRITES[id]!();
    const held = id === UNINSTALL ? undefined : await send(id, write, 'path');
    const lines = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => {})
    );
    BREAKS[id]!().mockImplementation(() => {
      throw failing;
    });
    const { body } = await (held ? owner.confirm(held.body.heldActionId) : send(id, write, 'path'));
    const told = (lines.flatMap((spy) => spy.mock.calls) as unknown[][]).filter(
      (call) => call.includes(failing) || JSON.stringify(call).includes(failing.message)
    );
    lines.forEach((spy) => spy.mockRestore());
    setActiveShape.mockReset();
    expect(body.status, JSON.stringify(body)).toBe(500);
    expect(JSON.stringify(body)).not.toContain(failing.message);
    expect(told).toEqual(LOGGED[id]!.map((line) => [`[Marketplace] ${line}`, failing]));
  });
});
