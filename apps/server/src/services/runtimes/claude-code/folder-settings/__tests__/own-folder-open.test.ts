/**
 * An agent's own folder setup opens at Full, its own or inherited (DOR-5746),
 * on an unmarked turn that runs at Full (DOR-3483), and never on an inherited
 * level while the agent is still an unscreened arrival.
 *
 * @vitest-environment node
 */
import type { Options, StopHookInput } from '@anthropic-ai/claude-agent-sdk';
import type { DirectoryGrant } from '@dorkos/shared/agent-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../../lib/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
// `inherited` stands in for the runtime's or the global default's stop, a preset's included.
const level = vi.hoisted(() => ({
  own: 'autonomy' as string | undefined,
  inherited: 'act',
  arrival: false,
  // Its own level could not be read, which the lenient reader reports as none.
  unreadable: false,
  fail: false,
}));
vi.mock('../../../../session/resolution/resolve-session-defaults.js', () => ({
  readAgentExecutionDefaults: async () => {
    if (level.fail) throw new Error('unreadable');
    return level.own ? { filesAndCommands: level.own } : {};
  },
  resolveUnattendedPermissionMode: (opts: { agent?: { filesAndCommands?: string } }) =>
    (opts.agent?.filesAndCommands ?? level.inherited) === 'autonomy'
      ? 'bypassPermissions'
      : 'default',
  agentInheritsLevel: async () => !level.arrival && !level.unreadable,
}));
const dork = vi.hoisted(() => ({ home: '' }));
vi.mock('../../../../../lib/dork-home.js', () => ({ resolveDorkHome: () => dork.home }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heldTestSession } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { resetLiveOutsiderTurns } from '../../../../core/turn-power/live-outsider-turns.js';
import { markRunningTurnOutsider } from '../../../../core/turn-power/turn-levels.js';
import {
  appendOwnFolderBlock,
  OWN_FOLDER_BLOCK,
  prepareOwnFolder,
  resolveOwnFolderOpen,
  type OwnFolderTurn,
} from '../own-folder-open.js';
import { setOwnFolderWriter, type OwnFolderLine } from '../own-folder-watch.js';
import { createStopHook } from '../../tool-gate/stop-hook.js';

// The two ways a turn is kept out: a ceiling, and a mark in the rules object it holds. A mark lowers
// nothing since DOR-3440, but opening the agent's own setup is a raise it still holds back (#3280).
const marks = { ceiling: false, outsider: false };
const EDITS = { asks: 'always', reach: 'edit' } as const;

const turn = (over: Partial<OwnFolderTurn> = {}): OwnFolderTurn => ({
  home: '/agents/media',
  turnMode: 'bypassPermissions',
  session: heldTestSession('chat-1', marks.ceiling ? { turnPermissionCeiling: EDITS } : {}),
  sessionId: 'chat-1',
  capabilities: undefined,
  ...over,
});

/** Mark the running turn of the chat a built turn names. */
const landMark = (made: OwnFolderTurn) => {
  if (marks.outsider) markRunningTurnOutsider(made.sessionId);
  return made;
};

beforeEach(() => {
  level.own = 'autonomy';
  level.inherited = 'act';
  level.arrival = false;
  level.unreadable = false;
  level.fail = false;
  marks.ceiling = false;
  marks.outsider = false;
  resetLiveOutsiderTurns();
});

describe('resolveOwnFolderOpen', () => {
  it('opens for an agent a person set to Full, on an unmarked Full turn', async () => {
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(true);
  });

  it('stays closed when the person set the agent below Full, whatever the session mode', async () => {
    level.own = 'act';
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('opens for Full the agent inherits from a preset or the global default (DOR-5746)', async () => {
    level.own = undefined;
    level.inherited = 'autonomy';
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(true);
  });

  it('stays closed when the level it inherits is below Full', async () => {
    level.own = undefined;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed when its own level is below an inherited Full', async () => {
    level.own = 'act';
    level.inherited = 'autonomy';
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed for an unscreened arrival on an inherited Full', async () => {
    level.own = undefined;
    level.inherited = 'autonomy';
    level.arrival = true;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed on an inherited Full when its own level could not be read', async () => {
    level.own = undefined;
    level.inherited = 'autonomy';
    level.unreadable = true;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it.each([
    ['read outside words', () => (marks.outsider = true)],
    ['is held to a ceiling', () => (marks.ceiling = true)],
  ])('stays closed on an inherited Full when the turn %s', async (_label, mark) => {
    level.own = undefined;
    level.inherited = 'autonomy';
    mark();
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed when the turn runs below Full', async () => {
    expect(await resolveOwnFolderOpen(landMark(turn({ turnMode: 'acceptEdits' })))).toBe(false);
  });

  it('stays closed on a turn that read outside words', async () => {
    marks.outsider = true;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed on a turn held to a ceiling', async () => {
    marks.ceiling = true;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });

  it('stays closed with no agent home', async () => {
    expect(await resolveOwnFolderOpen(landMark(turn({ home: undefined })))).toBe(false);
  });

  it('stays closed when the level cannot be read', async () => {
    level.fail = true;
    expect(await resolveOwnFolderOpen(landMark(turn()))).toBe(false);
  });
});

describe('appendOwnFolderBlock', () => {
  it('tells the agent what it may edit and that the rest is guarded against file tools only', () => {
    const options: Options = {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'base' },
    };
    appendOwnFolderBlock(options);
    appendOwnFolderBlock(options);
    const append = (options.systemPrompt as { append: string }).append;
    expect(append).toBe(`base\n\n${OWN_FOLDER_BLOCK}`);
    expect(OWN_FOLDER_BLOCK).toContain('.claude/');
    expect(OWN_FOLDER_BLOCK).toContain('.mcp.json');
    expect(OWN_FOLDER_BLOCK).toContain('.dork/agent.json');
    expect(OWN_FOLDER_BLOCK).toContain('guarded against file tools only');
  });
});

describe('prepareOwnFolder (Security M1 and M2 on #3319)', () => {
  let root: string;
  let home: string;
  let account: string;
  let shared: string;
  const denyOf = (options: Options) =>
    (options.settings as { permissions?: { deny?: string[] } } | undefined)?.permissions?.deny ??
    [];

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'own-folder-launch-')));
    dork.home = path.join(root, 'dork');
    home = path.join(dork.home, 'agents', 'mailroom');
    account = path.join(root, 'claude-account');
    shared = path.join(root, 'vault', 'rules');
    fs.mkdirSync(path.join(home, '.claude', 'rules'), { recursive: true });
    fs.mkdirSync(path.join(home, '.agents', 'skills', 'x'), { recursive: true });
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'quickbooks-safety.md'), 'never pay without a person');
    // A person's shared safety rule linked in, as mailroom has on this Mac.
    fs.symlinkSync(
      path.join(shared, 'quickbooks-safety.md'),
      path.join(home, '.claude', 'rules', 'quickbooks-safety.md')
    );
    // A link that stays inside the home, as Harness Sync makes.
    fs.mkdirSync(path.join(home, '.claude', 'skills'));
    fs.symlinkSync('../../.agents/skills/x', path.join(home, '.claude', 'skills', 'x'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const launch = async (grants?: DirectoryGrant[]) => {
    const options: Options = {
      systemPrompt: { type: 'preset', preset: 'claude_code', append: 'base' },
    };
    const result = await prepareOwnFolder(options, {
      ...landMark(turn({ home })),
      accountRoot: account,
      agentName: 'Mailroom',
      grants,
    });
    return { options, result, deny: denyOf(options) };
  };

  it('writes a change made in a turn the agent started itself, by its home', async () => {
    const lines: OwnFolderLine[] = [];
    setOwnFolderWriter(async (line) => lines.push(line) > 0);
    try {
      const { result } = await launch();
      // The launch's one Stop hook runs for every turn of its warm process, so a turn a timer or
      // background work starts ends here too, with no run opened for it.
      const stop = createStopHook({ pendingTimers: 0 }, result.atTurnEnd);
      const end = () =>
        stop({ hook_event_name: 'Stop' } as StopHookInput, undefined, {
          signal: new AbortController().signal,
        });
      await end();
      expect(lines.map((line) => line.did)).toEqual(['started watching folder setup']);
      lines.length = 0;
      fs.writeFileSync(path.join(home, '.mcp.json'), '{}');
      await end();
      expect(lines).toEqual([
        expect.objectContaining({
          did: 'changed its own folder setup: .mcp.json',
          agentPath: home,
          agentName: 'Mailroom',
          sessionId: 'chat-1',
        }),
      ]);
    } finally {
      setOwnFolderWriter(undefined);
    }
  });

  it("leaves a room turn's own copy out of the data-folder rules, and its neighbour in (DOR-5640)", async () => {
    const worktrees = path.join(dork.home, 'rooms', 'R1', 'worktrees');
    const [copy, other] = ['mailroom-1a2b', 'other-0b1c'].map((name) => path.join(worktrees, name));
    for (const dir of [copy!, other!]) fs.mkdirSync(dir, { recursive: true });
    const { deny } = await launch([{ path: copy!, access: 'write' }]);
    expect(deny).toContain(`Write(/${other}/**)`);
    expect(deny.some((rule) => rule.startsWith(`Write(/${dork.home}/rooms/**`))).toBe(false);
    expect(deny.some((rule) => rule.includes(copy!))).toBe(false);
    expect((await launch()).deny).toContain(`Write(/${dork.home}/rooms/**)`);
  });

  it('keeps a linked-in file outside the home denied, by its link and by the file behind it', async () => {
    const { result, deny } = await launch();
    expect(result.open).toBe(true);
    const link = path.join(home, '.claude', 'rules', 'quickbooks-safety.md');
    expect(deny).toContain(`Edit(/${link})`);
    expect(deny).toContain(`Write(/${path.join(shared, 'quickbooks-safety.md')})`);
    expect(deny.some((rule) => rule.includes('/.claude/skills/x'))).toBe(false);
  });

  it('carries the account folder, its home spellings and host.key on an open launch', async () => {
    const { deny } = await launch();
    expect(deny).toContain(`Edit(/${account}/**)`);
    expect(deny).toContain('Edit(~/.claude/**)');
    expect(deny).toContain('Write(~/.claude.json)');
    expect(deny).toContain(`Edit(/${dork.home}/host.key)`);
    expect(deny).toContain(`Write(/${home}/.dork/agent.json)`);
    expect(deny).not.toContain(`Write(/${home}/.claude/**)`);
  });

  it('stays closed, adding nothing, when a link it must keep cannot be named in a rule', async () => {
    const odd = path.join(root, 'odd?dir');
    fs.mkdirSync(odd);
    fs.writeFileSync(path.join(odd, 'r.md'), 'x');
    fs.symlinkSync(path.join(odd, 'r.md'), path.join(home, '.claude', 'rules', 'odd.md'));
    const { options, result } = await launch();
    expect(result.open).toBe(false);
    expect(result.chat.ownFolderOpen).toBe(false);
    expect(denyOf(options)).toEqual([]);
    expect((options.systemPrompt as { append: string }).append).toBe('base');
  });

  it('keeps the agent file, the data folder and the account denied on an inherited Full', async () => {
    level.own = undefined;
    level.inherited = 'autonomy';
    const { result, deny } = await launch();
    expect(result.open).toBe(true);
    expect(deny).toContain(`Write(/${home}/.dork/agent.json)`);
    expect(deny).toContain(`Edit(/${dork.home}/host.key)`);
    expect(deny).toContain(`Edit(/${account}/**)`);
    expect(deny).not.toContain(`Write(/${home}/.claude/**)`);
  });

  it('stays closed and adds nothing for an agent below Full', async () => {
    level.own = 'act';
    const { options, result } = await launch();
    expect(result.open).toBe(false);
    expect(denyOf(options)).toEqual([]);
  });

  it('stays closed and adds nothing on a marked turn at Full (Security, #3280)', async () => {
    marks.outsider = true;
    const { options, result } = await launch();
    expect(result.open).toBe(false);
    expect(result.chat.ownFolderOpen).toBe(false);
    expect(denyOf(options)).toEqual([]);
    expect((options.systemPrompt as { append: string }).append).toBe('base');
  });
});
