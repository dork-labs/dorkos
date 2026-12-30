/**
 * Every place that raises a card itself, from raising it to using its yes: each card says where
 * its request text is, and what can't be shown can't be allowed. The capability gate's own cards
 * are in `core/capabilities/__tests__/request-text-cards.test.ts`; document routes, package hooks
 * and packages for every session keep this check beside their own tests.
 */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_FULL_DETAIL_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ApiEnv } from '../../../../../http/api-chain.js';
import { registerSeedApprovalRoute } from '../../../../../routes/test-control-seed-approval.js';
import { NativeCardApprovals } from '../../../../../startup/computers/native-card-approvals.js';
import { TokenConfirmationProvider } from '../../../../marketplace-mcp/confirmation-provider.js';
import { NativeCards } from '../../../hub-relay/native-cards/native-cards.js';
import {
  commitAgentRaise,
  initAgentRaiseCards,
  raiseAgentCard,
  resetAgentRaiseCardsForTests,
} from '../../agent-raise/agent-raise-cards.js';
import { ApprovalService } from '../../approval-service.js';
import { readFullDetail } from '../../approval-storable.js';
import {
  memoryConsentStore,
  wireTestConsent,
} from '../../computer-asks/__tests__/wire-test-asks.js';
import {
  raiseFolderAllowsCard,
  _internal as allowsWait,
} from '../../computer-asks/folder-allows-card-ask.js';
import {
  raiseFolderConfigCard,
  _internal as folderWait,
} from '../../computer-asks/folder-config-card-ask.js';
import {
  raiseRepoConfigCard,
  _internal as repoWait,
} from '../../computer-asks/repo-config-card-ask.js';

const LONG = 'made-up words '.repeat(2_000);
const HEX = 'f3a9c1d47b8e5026aa11bb22cc33dd44';
let db: ReturnType<typeof createTestDb>;
let service: ApprovalService;

beforeEach(() => {
  db = createTestDb();
  service = new ApprovalService(db);
  wireTestConsent(memoryConsentStore());
  for (const wait of [allowsWait, folderWait, repoWait])
    vi.spyOn(wait, 'sleep').mockImplementation(() => new Promise((done) => setTimeout(done, 1)));
});
afterEach(() => {
  resetAgentRaiseCardsForTests();
  vi.restoreAllMocks();
});

/** The one card waiting, and the parts of its stored text by name. */
function waiting() {
  const [card, ...others] = service.listPending(true);
  expect(others).toEqual([]);
  const read = readFullDetail(db, card!.approvalId, true);
  const parts = read?.kind === 'fields' ? read.fields : [];
  return { card: card!, parts: Object.fromEntries(parts.map((p) => [p.name, p.value])) };
}

describe('a setup card', () => {
  const folder = (detail?: string) =>
    raiseFolderConfigCard(service, {
      agentId: 'agent-wren',
      agentName: 'Wren',
      home: '/made-up/wren',
      digests: { hooks: 'a', mcpJson: 'b', manifest: 'c' },
      changed: ['hooks'],
      ...(detail !== undefined ? { detail } : {}),
    });
  const repo = (detail: string) =>
    raiseRepoConfigCard(service, {
      kind: 'hooks',
      digest: 'made-up-digest',
      names: ['.claude/settings.json'],
      detail,
      cwd: '/made-up/garden',
    });

  it.each([
    ['folder', folder],
    ['repo', repo],
  ])('keeps the whole %s setup text, and a yes lets it run', async (_kind, raise) => {
    const answer = raise(LONG);
    const { card, parts } = waiting();
    expect(card.requestText).toBe('stored');
    expect(parts['Setup text']).toBe(LONG);
    expect(service.grant(card.approvalId)).toBeUndefined();
    expect(await answer).toEqual({ outcome: 'granted' });
  });

  it.each([
    ['folder', folder],
    ['repo', repo],
  ])('shows the person a long hex run in a %s hook script', async (_kind, raise) => {
    const answer = raise(`git show ${HEX}`);
    const { card, parts } = waiting();
    expect(card.requestText).toBe('stored');
    expect(parts['Setup text']).toBe(`git show ${HEX}`);
    expect(card.detail).toBe('git show (hidden)');
    expect(JSON.stringify(service.listPending(true))).not.toContain(HEX);
    service.deny(card.approvalId);
    await answer;
  });

  it.each([
    ['folder', () => folder()],
    ['repo', () => repo('')],
  ])('that arrives with no %s setup text can only be declined', async (_kind, raise) => {
    const answer = raise();
    const { card } = waiting();
    expect(card).toMatchObject({ requestText: 'missing', cannotAllow: true });
    expect(service.grant(card.approvalId)).toBe('incomplete');
    service.deny(card.approvalId);
    expect(await answer).toEqual({ outcome: 'denied' });
  });
});

it('a folder’s allow list keeps every rule the card counts', async () => {
  const rules = ['Bash(ls:*)', 'Read(./notes/**)', 'Bash(git status)', 'Edit(./plan.md)'];
  const answer = raiseFolderAllowsCard(service, {
    agentId: 'agent-wren',
    agentName: 'Wren',
    home: '/made-up/wren',
    rules,
  });
  const { card, parts } = waiting();
  expect(card.requestText).toBe('stored');
  expect(JSON.parse(parts.rules!)).toEqual(rules);
  service.grant(card.approvalId);
  expect(await answer).toEqual({ outcome: 'granted' });
});

it('an agent’s raise keeps what it would write', async () => {
  initAgentRaiseCards(service);
  const run = vi.fn(async () => ({ status: 200, body: { ok: true } }));
  raiseAgentCard(
    {
      identity: {
        agentPath: '/made-up/porter',
        displayName: 'Porter',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
      presentsAgent: true,
    },
    {
      kind: 'relay.allowlist',
      target: 'sl',
      input: { op: 'save', apiKey: 'made-up-value' },
      effect: { summary: 'Let a made-up person approve requests.', changes: [] },
      run,
    }
  );
  const { card, parts } = waiting();
  expect(card.requestText).toBe('stored');
  expect(JSON.parse(parts.input!)).toEqual({ op: 'save', apiKey: '(hidden)' });
  expect((await commitAgentRaise(card.approvalId, 'Dalton')).status).toBe(200);
});

describe('another computer’s native ask', () => {
  const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH01';
  const answered = vi.fn(async () => true);
  const raise = (input: string, over: { toolName?: string; inputComplete?: true } = {}) => {
    const cards = new NativeCards(
      () => 0,
      () => false
    );
    const where = { hostId: HOST, bootId: 'boot-1' };
    cards.offer({
      ...where,
      askId: 'ask-1',
      toolName: 'Bash',
      input,
      runtime: 'claude-code',
      computerName: 'Build box',
      ...over,
    });
    cards.statusApplied(HOST, where.bootId, {
      held: [{ runId: 'run-1' }],
      asks: [{ runId: 'run-1', askId: 'ask-1' }],
    });
    new NativeCardApprovals({ approvals: () => service, cards, answer: answered }).reported(HOST);
  };
  beforeEach(() => answered.mockClear());

  it.each([
    ['a JSON input, by name', JSON.stringify({ command: LONG, password: 'made-up' }), 'command'],
    ['any other input, as one text', LONG, 'Input', 'Look'],
  ])('keeps %s, and a yes reaches the computer', async (_what, input, name, toolName = 'Bash') => {
    raise(input, { toolName });
    const { card, parts } = waiting();
    expect(card.requestText).toBe('stored');
    expect(parts).toMatchObject({ [name]: LONG, Tool: toolName });
    expect(JSON.stringify(parts)).not.toContain('"made-up"');
    service.grant(card.approvalId);
    await vi.waitFor(() => expect(answered).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['a command', JSON.stringify({ command: `git show ${HEX}` }), 'command', 'Bash'],
    ['other text', `git show ${HEX}`, 'Input', 'Look'],
  ])('shows the person a long hex run in %s', (_what, input, name, toolName) => {
    raise(input, { toolName });
    const { card, parts } = waiting();
    expect(card.requestText).toBe('stored');
    expect(parts[name]).toBe(`git show ${HEX}`);
    const list = JSON.stringify(service.listPending(true));
    expect(list).toContain('(hidden)');
    expect(list).not.toContain(HEX);
  });

  it('shows a request with no input', () => {
    raise('{}', { toolName: 'mcp__notes__sync', inputComplete: true });
    const { card, parts } = waiting();
    expect(card.requestText).toBe('stored');
    expect(card.cannotAllow).toBeUndefined();
    expect(parts).toMatchObject({ Tool: 'mcp__notes__sync' });
  });

  it.each([
    ['with no input', '', 'missing', {}],
    ['with an empty input', '{}', 'missing', {}],
    ['with no command', '{"cwd":"/made-up"}', 'missing', { inputComplete: true as const }],
    ['with no edits', '{"changes":[]}', 'missing', { toolName: 'ApplyPatch' }],
    // As words, so the text limit is what this meets and not the secret sweep.
    [
      'over the limit',
      JSON.stringify({ command: 'x '.repeat(APPROVAL_FULL_DETAIL_MAX_LENGTH) }),
      'too-long',
      {},
    ],
  ])('%s can only be declined', (_what, input, where, over) => {
    raise(input, over);
    const { card } = waiting();
    expect(card).toMatchObject({ requestText: where, cannotAllow: true });
    expect(service.grant(card.approvalId)).toBe('incomplete');
  });
});

it('a package action keeps what its yes is bound to', async () => {
  const provider = new TokenConfirmationProvider(service);
  const ask = {
    packageName: 'garden-kit',
    operation: 'uninstall' as const,
    purge: true,
    projectPath: `/made-up/${'long-folder-name/'.repeat(12)}garden`,
  };
  const asked = await provider.requestInstallConfirmation(ask);
  const { card, parts } = waiting();
  expect(card.requestText).toBe('stored');
  expect(parts).toMatchObject({ purge: 'true', projectPath: ask.projectPath });
  service.grant(card.approvalId);
  expect(await provider.resolveToken((asked as { token: string }).token, ask)).toMatchObject({
    status: 'approved',
  });
});

it('a card seeded for a test is answerable, its sentence being all there is', async () => {
  const router = new Hono<ApiEnv>();
  router.use(async (c, next) => {
    c.set('body', await c.req.json());
    await next();
  });
  registerSeedApprovalRoute(router, {
    meshCore: () => ({ getByPath: () => ({ name: 'wren' }) }) as never,
    approvals: () => service,
  });
  const res = await router.request('/seed-approval', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      capabilityId: 'files.write',
      agentPath: '/made-up/wren',
      area: 'rooms',
      summary: 'Save a note',
    }),
  });
  expect(res.status).toBe(200);
  const { card } = waiting();
  expect(card.requestText).toBe('on-card');
  expect(service.grant(card.approvalId)).toBeUndefined();
});
