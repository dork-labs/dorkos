/**
 * What a setup card shows and saves, end to end: a launch reads real files in a
 * real git repo, the real approval service saves the card, and a yes lets run
 * exactly the content it was asked about. Every value is made up.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { approvals as approvalRows, SETUP_CARD_CAPABILITY_IDS, type Db } from '@dorkos/db';
import { APPROVAL_DETAIL_STORED_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import {
  setupScriptText,
  setupValueText,
  UNREADABLE_SETUP_TEXT,
} from '@dorkos/shared/setup-card-text';
import { createTestDb } from '@dorkos/test-utils/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfigManager } from '../../../../core/config-manager.js';
import { ApprovalService } from '../../../../core/approvals/index.js';
import {
  _internal as folderWait,
  FOLDER_CONFIG_CAPABILITY_ID,
  raiseFolderConfigCard,
} from '../../../../core/approvals/computer-asks/folder-config-card-ask.js';
import {
  _internal as cardWait,
  raiseRepoConfigCard,
  REPO_CONFIG_CAPABILITY_IDS,
  REPO_TOOLS_CAPABILITY_ID,
} from '../../../../core/approvals/computer-asks/repo-config-card-ask.js';
import { wireTestAsks } from '../../../../core/approvals/computer-asks/__tests__/wire-test-asks.js';
import { folderConfigDetail } from '../../folder-settings/folder-config-approval.js';
import { canonicalJson } from '../../folder-settings/folder-config-pin.js';
import { resolveRepoConfigForLaunch } from '../launch-repo-config.js';
import { describeCandidate } from '../repo-baseline-move.js';
import { pinRepoBaseline, resolveRepoBaseline } from '../repo-baseline.js';
import { _internal } from '../repo-config-approval.js';
import { readRepoConfig } from '../repo-config-parts.js';
import { sha256 } from '../repo-files.js';
import { readLocalSettings } from '../repo-local-settings.js';
import { fileDiff } from '../text-diff.js';
import { git, isolateGitEnv, makeRepo, writeFile, type RepoFixture } from './git-fixture.js';

const HIDDEN = '[redacted]';
const DORK_HOME = '/nonexistent-dork-home';
/** Long enough for git on a busy computer. */
const PATIENT = { timeout: 15_000 };
/** The value each side of a change holds. */
const BEFORE = 'plum-before';
const AFTER = 'plum-after';

const servers = (color: string) => ({
  mcpServers: {
    docs: {
      command: 'node',
      args: ['docs.js', '--api-key', color],
      env: { COLOR: color },
      headers: { 'X-Team': color },
      url: `https://example.com/mcp?team=${color}`,
    },
  },
});
const hooks = (command: string) => ({
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] },
});

let configHome: string;
let repo: RepoFixture;
let restoreEnv: () => void;
let db: Db;
let approvals: ApprovalService;

beforeAll(() => {
  configHome = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-card-shown-'));
});
afterAll(() => fs.rmSync(configHome, { recursive: true, force: true }));

beforeEach(async () => {
  restoreEnv = isolateGitEnv();
  initConfigManager(fs.mkdtempSync(path.join(configHome, 'home-')));
  _internal.forgetOpenCards();
  for (const wait of [cardWait, folderWait]) {
    vi.spyOn(wait, 'sleep').mockImplementation(() => new Promise((r) => setTimeout(r, 5)));
  }
  db = createTestDb();
  approvals = new ApprovalService(db);
  vi.spyOn(approvals, 'request');
  vi.spyOn(approvals, 'consume');
  wireTestAsks(approvals);
  repo = makeRepo({
    '.mcp.json': servers(BEFORE),
    '.claude/settings.json': hooks('node guard.mjs'),
    'guard.mjs': 'process.exit(0);\n',
  });
  await pinRepoBaseline(repo.main);
});

afterEach(async () => {
  // End any card still waiting, and let its wait hear so, before its repo and settings go.
  for (const card of approvals.listPending()) approvals.deny(card.approvalId);
  await vi.waitFor(() => {
    const heard = vi
      .mocked(approvals.consume)
      .mock.results.filter(({ value }) => value.outcome !== 'pending');
    expect(heard).toHaveLength(vi.mocked(approvals.request).mock.calls.length);
  }, PATIENT);
  wireTestAsks(null);
  vi.restoreAllMocks();
  repo.cleanup();
  restoreEnv();
}, 40_000);

const launch = (cwd: string) =>
  resolveRepoConfigForLaunch({ agentName: 'Ops', home: undefined, cwd, dorkHome: DORK_HOME });

const read = async (cwd: string) =>
  readRepoConfig(cwd, await resolveRepoBaseline(cwd, DORK_HOME), DORK_HOME);

/** The one card waiting, once it is there. */
async function waitingCard() {
  await vi.waitFor(() => expect(approvals.listPending()).toHaveLength(1), PATIENT);
  return approvals.listPending()[0]!;
}

describe('a changed .mcp.json', () => {
  it('shows and saves names on both sides, and says a value changed', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), servers(AFTER));
    await launch(wt);
    const card = await waitingCard();
    const lines = card.detail!.split('\n').map((line) => line.replace(/\s+/g, ' '));
    expect(lines).toContain(`- "COLOR": "${HIDDEN}"`);
    expect(lines).toContain(`+ "COLOR": "${HIDDEN}" (value changed)`);
    expect(lines).toContain(`+ "X-Team": "${HIDDEN}" (value changed)`);
    expect(lines).toContain(`+ "url": "https://example.com/mcp?team=${HIDDEN}" (value changed)`);
    expect(card.detail).toContain('"--api-key"');
    expect(card.summary).not.toContain('too long');
    const saved = JSON.stringify(db.select().from(approvalRows).all());
    expect(saved).not.toContain(BEFORE);
    expect(saved).not.toContain(AFTER);
  }, 40_000);

  it('lets run exactly the content asked about', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), servers(AFTER));
    expect((await launch(wt)).mcpServers).not.toBeNull();
    approvals.grant((await waitingCard()).approvalId);
    await vi.waitFor(async () => expect((await launch(wt)).mcpServers).toBeNull(), PATIENT);

    // One hidden value apart reads the same on a card, and is not covered by that yes.
    writeFile(path.join(wt, '.mcp.json'), servers('plum-later'));
    expect((await launch(wt)).mcpServers).not.toBeNull();
    await waitingCard();
  }, 40_000);

  it('asks again once an upgrade has ended the card', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), servers(AFTER));
    await launch(wt);
    const first = await waitingCard();
    // As the upgrade leaves a card still waiting: its time is up, and nobody said no.
    db.update(approvalRows).set({ expiresAt: '2026-01-01T00:00:00.000Z' }).run();
    await vi.waitFor(async () => {
      await launch(wt);
      const open = approvals.listPending().map(({ approvalId }) => approvalId);
      expect(open).toHaveLength(1);
      expect(open).not.toContain(first.approvalId);
    }, PATIENT);
  }, 40_000);

  it('digests the real content', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), servers(AFTER));
    expect((await read(wt)).mcpJson?.digest).toBe(
      sha256(canonicalJson([['.mcp.json', canonicalJson(servers(AFTER))]]))
    );
  });

  it('reads one that starts with a byte order mark', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), `\uFEFF${JSON.stringify(servers(AFTER))}`);
    const part = (await read(wt)).mcpJson;
    expect(part?.approvable).toBe(true);
    expect(part?.detail).toContain('"docs.js"');
  });

  it('says a file that does not parse can not be read', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(path.join(wt, '.mcp.json'), `{ "env": { "COLOR": "${AFTER}"`);
    const part = (await read(wt)).mcpJson;
    expect(part?.detail).toContain('.mcp.json (this worktree)');
    expect(part?.detail).toContain(UNREADABLE_SETUP_TEXT);
    expect(part?.detail).not.toContain(AFTER);
  });
});

describe('the other setup cards', () => {
  it('shows a changed hook command and script as code', async () => {
    const wt = repo.addWorktree('wt');
    writeFile(
      path.join(wt, '.claude/settings.json'),
      hooks(`DOCS_PASSWORD=${AFTER} node guard.mjs`)
    );
    writeFile(path.join(wt, 'guard.mjs'), `const API_KEY = '${AFTER}';\nrunChecks();\n`);
    const detail = (await read(wt)).hooks!.detail;
    expect(detail).toContain(`DOCS_PASSWORD=${HIDDEN} node guard.mjs`);
    expect(detail).toContain('+runChecks();');
    expect(detail).not.toContain(AFTER);
  });

  it('shows local settings by name, with the digest on the real content', () => {
    const wt = repo.addWorktree('wt');
    const file = path.join(wt, '.claude/settings.local.json');
    writeFile(file, { env: { COLOR: AFTER } });
    const reading = readLocalSettings(wt, DORK_HOME)!;
    expect(reading.detail).toContain(`"COLOR": "${HIDDEN}"`);
    expect(reading.digest).toBe(
      sha256(canonicalJson({ settings: { env: { COLOR: AFTER } }, scripts: [] }))
    );
    writeFile(file, `{ "env": { "COLOR": "${AFTER}"`);
    expect(readLocalSettings(wt, DORK_HOME)!.detail).toBe(UNREADABLE_SETUP_TEXT);
  });

  it('shows the default branch on a trust card by name, on both sides', async () => {
    const from = git(repo.main, ['rev-parse', 'main']);
    writeFile(path.join(repo.main, '.mcp.json'), servers(AFTER));
    const to = repo.commit('servers changed');
    const whole = await describeCandidate(repo.main, null, to, DORK_HOME);
    const moved = await describeCandidate(repo.main, from, to, DORK_HOME);
    expect(whole.detail).toContain('node guard.mjs');
    expect(moved.detail).toContain('(value changed)');
    for (const { detail } of [whole, moved]) {
      expect(detail).toContain('"COLOR"');
      expect(detail).not.toContain(BEFORE);
      expect(detail).not.toContain(AFTER);
    }
  });

  it('shows an agent folder by name', () => {
    const detail = folderConfigDetail({ hooks: null, mcpJson: servers(AFTER), manifest: null }, [
      'mcpJson',
    ]);
    expect(detail).toContain(`"COLOR": "${HIDDEN}"`);
    expect(detail).toContain('"docs.js"');
    expect(detail).not.toContain(AFTER);
  });
});

describe('what a changed line says', () => {
  it('says a value changed only where one did', () => {
    // Only a comma moved on the first line, and the second is new.
    const added = fileDiff(
      'a.json',
      setupValueText({ env: { A: 'one' } }),
      setupValueText({ env: { A: 'one', B: 'two' } })
    );
    expect(added).toContain(`"B": "${HIDDEN}"`);
    expect(added).not.toContain('(value changed)');
    // Far from the line removed, one that reads the same is a new line.
    const between = Array.from({ length: 9 }, (_, n) => `echo ${n}`);
    const moved = fileDiff(
      'a.sh',
      setupScriptText(['API_KEY=one', ...between].join('\n')),
      setupScriptText([...between, 'API_KEY=two'].join('\n'))
    );
    expect(moved).toContain(`+API_KEY=${HIDDEN}`);
    expect(moved).not.toContain('(value changed)');
  });

  it('compares two long files in time that grows with their length', () => {
    const side = (value: string) => setupScriptText(`API_KEY=${value}\n`.repeat(20_000));
    const [before, after] = [side('one'), side('two')];
    const started = performance.now();
    fileDiff('a.sh', before, after);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('the card as it is saved', () => {
  const ask = (detail: string) => {
    void raiseRepoConfigCard(approvals, {
      kind: 'mcpJson',
      digest: 'd'.repeat(64),
      names: ['.mcp.json'],
      detail,
      cwd: '/work/cedar',
    });
    return approvals.listPending()[0]!;
  };

  it('sweeps text it is handed, without calling it cut', () => {
    const card = ask(`+  "DOCS_TOKEN": "${AFTER}"`);
    expect(card.detail).toBe(`+  "DOCS_TOKEN": "${HIDDEN}"`);
    expect(card.summary).not.toContain('too long');
  });

  it('sweeps the text of an agent folder card too', () => {
    void raiseFolderConfigCard(approvals, {
      agentId: 'agent-ops',
      agentName: 'Ops',
      home: '/work/cedar',
      digests: { hooks: '', mcpJson: 'd'.repeat(64), manifest: '' },
      changed: ['mcpJson'],
      detail: `"DOCS_TOKEN": "${AFTER}"`,
    });
    expect(approvals.listPending()[0]!.detail).toBe(`"DOCS_TOKEN": "${HIDDEN}"`);
  });

  it('says when part of it is too long to show', () => {
    const card = ask('+ plain line\n'.repeat(APPROVAL_DETAIL_STORED_MAX_LENGTH / 10));
    expect(card.summary).toContain('Part of the change is too long to show here.');
  });

  it('is one of the cards a backup shortens', () => {
    expect([...SETUP_CARD_CAPABILITY_IDS].sort()).toEqual(
      [
        ...Object.values(REPO_CONFIG_CAPABILITY_IDS),
        REPO_TOOLS_CAPABILITY_ID,
        FOLDER_CONFIG_CAPABILITY_ID,
      ].sort()
    );
  });
});
