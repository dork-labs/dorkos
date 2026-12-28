/**
 * One call that updates several packages, by a caller a person must be asked about: one card names
 * them all, and its yes covers exactly those (DOR-4978). The registry, the gates, the approvals,
 * the keys, the installer and the update flow are the real ones. Only git and the packages are
 * made up.
 *
 * @vitest-environment node
 */
import { cp, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';

import type { ApiEnv } from '../../http/api-chain.js';
import { initBoundary } from '../../lib/boundary.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { AgentIdentity } from '../../services/core/agent-identity/index.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { readOwnerAccount } from '../../services/core/auth/index.js';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/index.js';
import {
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/permission-enforcement.js';
import { buildInstallerForTests } from '../../services/marketplace/__tests__/installer-harness.js';
import { marketplaceDoorsDomain } from '../../services/marketplace/doors/marketplace-door-capabilities.js';
import { scanUpdateView } from '../../services/marketplace/flows/update-installed.js';
import type { InstallationUpdateCheck } from '../../services/marketplace/flows/update-types.js';
import { UpdateFlow } from '../../services/marketplace/flows/update.js';
import { TokenConfirmationProvider } from '../../services/marketplace-mcp/confirmation-provider.js';
import { marketplaceDomain } from '../../services/marketplace-mcp/marketplace-capabilities.js';
import type { MarketplaceMcpDeps } from '../../services/marketplace-mcp/marketplace-mcp-tools.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { frontDoorStepUpHarness } from './front-door-step-up-harness.js';

const ALPHA = 'northwind-alpha';
const BETA = 'northwind-beta';
const GAMMA = 'northwind-gamma';
const NAMES = [ALPHA, BETA, GAMMA];
const PATH = '/api/marketplace/updates';
const BY_ID = '/api/capabilities/marketplace.apply_updates/invoke';

const FIXTURE = fileURLToPath(
  new URL('../../services/marketplace/fixtures/valid-plugin', import.meta.url)
);

let root: string;
const market = {} as MarketplaceMcpDeps;
const registry = composeRegistry([marketplaceDoorsDomain, marketplaceDomain], {
  logger: noopLogger,
  marketplaceDeps: market,
});
const db = createTestDb();
const approvals = new ApprovalService(db);

let preset: 'trusted' | 'full' = 'trusted';
let identity: AgentIdentity | undefined;
const TENDER: AgentIdentity = {
  agentPath: '/projects/tender',
  displayName: 'Tender',
  createdAt: new Date().toISOString(),
};
/** What the gate handed the audit log. */
const attempts = vi.fn();

const speaker = new Hono<ApiEnv>().use('*', async (c, next) => {
  if (identity) c.set('agentIdentity', identity);
  await next();
});
const owner = frontDoorStepUpHarness(() => [
  { path: '/', routes: speaker },
  {
    path: '/',
    routes: createCapabilityHttpRoutes({
      registry: () => registry,
      capabilities: marketplaceDoorsDomain.capabilities,
    }),
  },
  { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
]);

beforeAll(() => {
  initCapabilityTierGate({ approvals, onAttempt: attempts });
  initPermissionGate({
    readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
});
afterAll(() => {
  resetPermissionGate();
  resetCapabilityTierGate();
  db.$client.close();
});

const versions: Record<string, string> = {};
/** Moves every package's commit, so files can change under a version that stays. */
let revision = '0';
const source = (name: string) => path.join(root, 'publisher', name);
const installedAt = (name: string) => path.join(market.dorkHome, 'plugins', name);

/** Give the package's hook this command. */
const setHook = (name: string, command: string) =>
  writeFile(
    path.join(source(name), 'hooks', 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
  );

async function publish(name: string, version: string) {
  versions[name] = version;
  for (const file of ['.dork/manifest.json', '.claude-plugin/plugin.json']) {
    const at = path.join(source(name), file);
    const json = JSON.parse(await readFile(at, 'utf-8')) as object;
    await writeFile(
      at,
      JSON.stringify({
        ...json,
        name,
        version,
        ...(file.startsWith('.dork') && { layers: ['hooks'], extensions: [] }),
      })
    );
  }
}

/** Which version of each package is installed, in the order of `NAMES`. */
const installedVersions = () =>
  Promise.all(
    NAMES.map(async (name) => {
      const file = path.join(installedAt(name), '.dork', 'manifest.json');
      return (JSON.parse(await readFile(file, 'utf-8')) as { version: string }).version;
    })
  );
const OLD = ['1.0.0', '1.0.0', '1.0.0'];

beforeEach(async () => {
  preset = 'trusted';
  identity = undefined;
  revision = '0';
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'updates-ask-once-')));
  await initBoundary(root);
  const harness = buildInstallerForTests(path.join(root, 'dork'));
  const commitOf = (name: string) =>
    'abc'[NAMES.indexOf(name)]!.repeat(38) + versions[name]!.slice(0, 1) + revision;
  harness.spies.gitLookup.mockImplementation(async (url: string) => ({
    kind: 'found',
    commitSha: commitOf(NAMES.find((name) => url.includes(name))!),
    refName: 'HEAD',
  }));
  harness.spies.gitFetch.mockImplementation(
    async ({ destDir, commitSha }: { destDir: string; commitSha: string }) => {
      await cp(source(NAMES['abc'.indexOf(commitSha[0]!)]!), destDir, { recursive: true });
      return commitSha;
    }
  );
  Object.assign(market, harness, {
    updateFlow: new UpdateFlow(harness),
    confirmationProvider: new TokenConfirmationProvider(approvals),
    consent: { settle: vi.fn(async () => {}), removed: vi.fn() },
    onPluginsChanged: vi.fn(),
  });
  for (const name of NAMES) {
    await mkdir(source(name), { recursive: true });
    await cp(FIXTURE, source(name), { recursive: true });
    // Two copies of its task and mini app would clash, so each package brings only a hook.
    for (const dir of ['tasks', 'extensions'])
      await rm(path.join(source(name), '.dork', dir), { recursive: true });
    await mkdir(path.join(source(name), 'hooks'));
    await setHook(name, 'echo hi');
    await publish(name, '1.0.0');
    await harness.installer.install({
      name,
      source: `https://github.com/northwind-fixtures/${name}`,
    });
    await publish(name, '2.0.0');
  }
  expect(await installedVersions()).toEqual(OLD);
});
afterEach(async () => {
  installProgramReach(null);
  for (const { approvalId } of approvals.listPending()) approvals.deny(approvalId);
  await rm(root, { recursive: true, force: true });
});

/** The body that updates these packages, exactly as a check reports them now. */
async function bodyFor(names: string[]) {
  const { checks } = await market.updateFlow.planInstallations({
    installations: await scanUpdateView(market, undefined),
    disclose: true,
  });
  const targets = names.map((name) => {
    const check = checks.find((c) => c.packageName === name)!;
    const { installPath, latestVersion, disclosed, contentHash } = check;
    return { installPath, latestVersion, disclosed, contentHash };
  });
  return { apply: true, targets };
}

/** What a call carries besides its body. */
interface Tokens {
  approvalToken?: string;
  confirmationToken?: string;
}
type Send = (url: string, body: object, tokens?: Tokens) => ReturnType<typeof owner.call>;

const withTokens = (
  req: ReturnType<typeof owner.call>,
  body: object,
  { approvalToken, confirmationToken }: Tokens
) =>
  (approvalToken ? req.set('X-DorkOS-Approval', approvalToken) : req).send({
    ...body,
    ...(confirmationToken && { confirmationToken }),
  });

/** Send as an agent whose Packages permission is Ask. */
function askingAgent(): Send {
  preset = 'full';
  identity = TENDER;
  return (url, body, tokens = {}) => withTokens(owner.call('post', url), body, tokens);
}

/** Send with a program's key at Full autonomy, where the Packages permission is Ask. */
async function askingKey(): Promise<Send> {
  preset = 'full';
  const { key } = await owner
    .auth()!
    .api.createApiKey({ body: { userId: readOwnerAccount()!.id, name: 'made-up key' } });
  installProgramReach({
    setting: () => ({ reach: 'all', level: PROGRAM_LEVELS['Full autonomy'], wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });
  return (url, body, tokens = {}) =>
    withTokens(
      owner.call('post', url).unset('Cookie').set('Authorization', `Bearer ${key}`),
      body,
      tokens
    );
}

/** The permission card a call raised, still waiting. */
const cardOf = (res: Awaited<ReturnType<Send>>) => {
  expect(res.body.status, JSON.stringify(res.body)).toBe('approval_required');
  return approvals.getPending(res.body.approvalId)!;
};

/** Ask about these packages, say yes, and give back the yes. */
async function yesTo(send: Send, body: object): Promise<string> {
  const asked = await send(BY_ID, body);
  approvals.grant(cardOf(asked).approvalId);
  return asked.body.approvalToken;
}

/** Call until it is done, saying yes to every card, and keeping the newest of each token. */
async function finish(send: Send, urls: readonly string[], body: object) {
  const tokens: Tokens = {};
  const answers: (string | number)[] = [];
  for (const url of urls) {
    expect(await installedVersions()).toEqual(OLD);
    const res = await send(url, body, tokens);
    answers.push(res.body.reason ?? res.body.status ?? res.status);
    if (!res.body.approvalId) break;
    approvals.grant(res.body.approvalId);
    if (res.body.approvalToken) tokens.approvalToken = res.body.approvalToken;
    if (res.body.confirmationToken) tokens.confirmationToken = res.body.confirmationToken;
  }
  return answers;
}

/** The permission, what the new versions run, and the permission again, since a yes works once. */
const FOUR_CALLS = ['no_approval', 'requires_confirmation', 'already_used', 200];

/** Change what every check from now on says. */
function checksSay(change: (checks: InstallationUpdateCheck[]) => InstallationUpdateCheck[]) {
  const plan = market.updateFlow.planInstallations.bind(market.updateFlow);
  vi.spyOn(market.updateFlow, 'planInstallations').mockImplementation(async (req) => {
    const planned = await plan(req);
    return { ...planned, checks: change(planned.checks) };
  });
}

describe('several packages in one call', () => {
  it.each([
    ['a Full autonomy key, by path', askingKey, PATH],
    ['a Full autonomy key, by id', askingKey, BY_ID],
    ['a named agent, by path', async () => askingAgent(), PATH],
    ['a named agent, by id', async () => askingAgent(), BY_ID],
  ] as const)('are updated once a person said yes, for %s', async (_who, as, url) => {
    const send = await as();
    const body = await bodyFor([ALPHA, BETA]);
    expect(await finish(send, [url, url, url, url], body)).toEqual(FOUR_CALLS);
    expect(await installedVersions()).toEqual(['2.0.0', '2.0.0', '1.0.0']);
  });

  it('are named on one card, each with its place and versions', async () => {
    const send = await askingKey();
    const card = cardOf(await send(BY_ID, await bodyFor([BETA, ALPHA])));
    expect(card).toMatchObject({
      capabilityId: 'marketplace.install',
      summary: 'An unidentified caller wants to update 2 packages',
      detail: [
        `"${ALPHA}" (plugin, for all agents): "1.0.0" → "2.0.0"`,
        `  at "${installedAt(ALPHA)}"`,
        `"${BETA}" (plugin, for all agents): "1.0.0" → "2.0.0"`,
        `  at "${installedAt(BETA)}"`,
        '',
        'DorkOS will show you what’s in them next.',
      ].join('\n'),
    });
    expect(approvals.listPending()).toHaveLength(1);
  });

  it('are not updated when the person says no', async () => {
    const send = askingAgent();
    const body = await bodyFor([ALPHA, BETA]);
    const asked = await send(BY_ID, body);
    approvals.deny(asked.body.approvalId);
    const res = await send(BY_ID, body, { approvalToken: asked.body.approvalToken });
    expect(res.status).toBe(403);
    expect(approvals.listPending()).toEqual([]);
    expect(await installedVersions()).toEqual(OLD);
  });

  it.each([
    ['a named agent', async () => askingAgent()],
    ['a key', askingKey],
  ] as const)(
    'are refused, asking nobody, for %s that speaks for an agent whose access is turned off',
    async (_who, as) => {
      const body = await bodyFor([ALPHA, BETA]);
      const send = await as();
      identity = { ...TENDER, inactive: 'revoked' };
      const planned = vi.spyOn(market.updateFlow, 'planInstallations');
      for (const url of [PATH, BY_ID]) {
        attempts.mockClear();
        const res = await send(url, body);
        expect([res.status, res.body.code]).toEqual([403, 'forbidden']);
        expect(attempts.mock.calls).toMatchObject([
          [{ action: { id: 'marketplace.install' }, decision: { outcome: 'denied' } }],
        ]);
      }
      // The card is built from a check, and none ran.
      expect(planned).not.toHaveBeenCalled();
      expect(approvals.listPending()).toEqual([]);
      expect(await installedVersions()).toEqual(OLD);
    }
  );

  it('need a yes to exactly these packages', async () => {
    const send = await askingKey();
    const alone = await bodyFor([ALPHA]);
    const both = await bodyFor([ALPHA, BETA]);
    const yesToBoth = await yesTo(send, both);
    for (const [body, approvalToken] of [
      [alone, yesToBoth],
      [await bodyFor(NAMES), yesToBoth],
      [both, await yesTo(send, alone)],
    ] as const) {
      const res = await send(BY_ID, body, { approvalToken });
      expect(res.body.reason).toBe('wrong_action');
      cardOf(res);
    }
  });

  it('need another yes once one has a newer version', async () => {
    const send = await askingKey();
    const body = await bodyFor([ALPHA, BETA]);
    const approvalToken = await yesTo(send, body);
    await publish(BETA, '3.0.0');
    market.updateFlow.clearMemos();

    const stale = await send(BY_ID, body, { approvalToken });
    expect([stale.status, stale.body.code]).toEqual([412, 'precondition_failed']);
    expect(approvals.listPending()).toEqual([]);

    const fresh = await send(BY_ID, await bodyFor([ALPHA, BETA]), { approvalToken });
    expect(fresh.body.reason).toBe('wrong_action');
    expect(cardOf(fresh).detail).toContain('"1.0.0" → "3.0.0"');
  });

  it('need another yes once one has other files under the same version', async () => {
    const send = await askingKey();
    const approvalToken = await yesTo(send, await bodyFor([ALPHA, BETA]));
    await setHook(BETA, 'echo other');
    revision = '1';
    market.updateFlow.clearMemos();

    const fresh = await send(BY_ID, await bodyFor([ALPHA, BETA]), { approvalToken });
    expect(fresh.body.reason).toBe('wrong_action');
    expect(cardOf(fresh).detail).toContain(`"${BETA}" (plugin, for all agents): "1.0.0" → "2.0.0"`);
  });

  it.each([{ latestVersion: '9.9.9' }, { contentHash: 'sha256:made-up' }])(
    'raise no card for a made-up %o',
    async (madeUp) => {
      const send = await askingKey();
      const { targets } = await bodyFor([ALPHA, BETA]);
      const lied = [targets[0], { ...targets[1], ...madeUp }];
      const res = await send(BY_ID, { apply: true, targets: lied });
      expect(res.status).toBe(412);
      expect(approvals.listPending()).toEqual([]);
    }
  );

  it.each([
    [
      'is up to date',
      { status: 'current', latestVersion: '1.0.0' },
      'already "1.0.0", nothing to do',
    ],
    [
      'couldn’t be checked',
      { status: 'unknown', latestVersion: '' },
      '"1.0.0", couldn’t be checked, so nothing changes',
    ],
    [
      'needs a newer DorkOS',
      { status: 'current', latestVersion: '2.0.0', needsDorkosVersion: '77.0.0' },
      '"1.0.0", needs DorkOS "77.0.0" to update, so nothing changes',
    ],
  ] as const)(
    'keep a made-up version off the card and the yes when one %s',
    async (_why, now, says) => {
      const send = await askingKey();
      const { targets } = await bodyFor([ALPHA, BETA]);
      checksSay((checks) => checks.map((c) => (c.packageName === BETA ? { ...c, ...now } : c)));
      const claiming = (version: string) => {
        const beta = { ...targets[1], latestVersion: version, contentHash: `sha256:${version}` };
        return { apply: true, targets: [targets[0], beta] };
      };
      const asked = await send(BY_ID, claiming('9.9.9'));
      const card = cardOf(asked);
      expect(card.detail).toContain(`"${BETA}" (plugin, for all agents): ${says}`);
      expect(card.detail).not.toContain('9.9.9');

      // The same yes fits another made-up value, so neither was part of it.
      approvals.grant(card.approvalId);
      const { approvalToken } = asked.body;
      const next = await send(BY_ID, claiming('8.8.8'), { approvalToken });
      expect(next.body.status).toBe('requires_confirmation');
      expect(next.body.updates).toHaveLength(1);
    }
  );

  it('are refused, with no card, when the list is too long for one', async () => {
    const send = await askingKey();
    const body = await bodyFor([ALPHA, BETA]);
    checksSay((checks) => Array.from({ length: 30 }, () => checks).flat());
    const res = await send(BY_ID, body);
    expect([res.status, res.body.detail]).toEqual([
      400,
      'Too many updates for one approval. Send fewer.',
    ]);
    expect(approvals.listPending()).toEqual([]);
  });
});

it('one package keeps its own card, whose yes works on the other door', async () => {
  const send = askingAgent();
  const body = await bodyFor([ALPHA]);
  const card = cardOf(await send(PATH, body));
  expect(card.summary).toBe(`"Tender" wants to install "${ALPHA}"`);
  approvals.deny(card.approvalId);
  expect(await finish(send, [PATH, BY_ID, PATH, BY_ID], body)).toEqual(FOUR_CALLS);
  expect(await installedVersions()).toEqual(['2.0.0', '1.0.0', '1.0.0']);
});
