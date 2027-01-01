/**
 * Work a limited key started: the key's level decides each call. The rules come from a stand-in
 * for the live process; `key-level.binary.test.ts` runs the real one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookInput, PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { PermissionModeId } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import { spaceTurns } from '@dorkos/shared/space-turn-port';
import { resetRecordedToolCalls } from '../../../../shared/tools/record-tool-use.js';
import { createHeldTurnHook } from '../../held-turn-hook.js';
import { LOWEST_LEVEL } from '../../../../../../lib/program-reach/program-reach.js';
import { heldTestTurn } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import { DECIDE_LIMIT_MS, withOwnCard } from '../own-card.js';
import { KEY_LEVEL_ASK_REASON } from '../rules-in-force.js';
import {
  HELD_SKILL_COMMAND_DENIAL,
  HELD_SKILL_COMMAND_REASON,
  SKILL_COMMAND_DENIAL,
  SKILL_COMMAND_REASON,
  skillCommandMatcher,
  skillHooks,
} from '../skill-commands.js';

const ASK_FIRST: TurnPermissionCeiling = withKeyRecord({ asks: 'always', reach: 'edit' });
const ACT_LEVEL = { asks: 'when-risky', reach: 'edit' } as const;
const ACT: TurnPermissionCeiling = withKeyRecord(ACT_LEVEL);
const FULL: TurnPermissionCeiling = withKeyRecord({ asks: 'never', reach: 'everything' });
/** What work gets when its caller can't be identified. */
const UNKNOWN_CALLER: TurnPermissionCeiling = withKeyRecord(LOWEST_LEVEL);
const TEAMMATE: TurnPermissionCeiling = { asks: 'always', reach: 'edit' };
/** The level of an agent its owner set to Plan. */
const PLAN: TurnPermissionCeiling = { asks: 'always', reach: 'read' };
const signal = { signal: new AbortController().signal };

let root: string;
let home: string;
let elsewhere: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'key-level-')));
  home = path.join(root, 'agent');
  elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(home);
  fs.mkdirSync(elsewhere);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

interface TestSession {
  permissionMode: PermissionModeId;
  turnPermissionCeiling?: TurnPermissionCeiling;
  backgroundPermissionCeiling?: TurnPermissionCeiling;
  activeQuery?: object;
}

/** A live process that holds `allow` and opens `folders`. */
function live(allow: string[], folders: { path: string; source: string }[] = []) {
  const rules = allow.map((rule) => ({ behavior: 'allow', source: 'userSettings', rule }));
  return {
    listPermissionRules: async () => ({ state: { rules, workspaceDirectories: folders } }),
    getHooksListing: async () => ({ hooks: [] }),
    getSettings: async () => ({ effective: {} }),
    mcpServerStatus: async () => [],
  };
}

function call(toolName: string, input: Record<string, unknown>, helper = false): HookInput {
  return {
    hook_event_name: 'PreToolUse',
    cwd: home,
    tool_name: toolName,
    tool_input: input,
    tool_use_id: 'tool-1',
    ...(helper ? { agent_id: 'helper-1' } : {}),
  } as HookInput;
}
const bash = (command: string, helper = false) => call('Bash', { command }, helper);

/** Whether the hook puts the call to a person. */
async function asks(session: TestSession, input: HookInput): Promise<boolean> {
  const hook = createHeldTurnHook(
    session,
    async () => ({}),
    { debug() {}, info() {} },
    { cwd: home, roots: [home] },
    undefined,
    heldTestTurn(session)
  );
  const answer = await hook(input, 'tool-1', signal);
  if (Object.keys(answer).length === 0) return false;
  expect(answer).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: KEY_LEVEL_ASK_REASON,
    },
  });
  return true;
}

describe('a limited key’s level decides each call', () => {
  it.each([
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
    ['Ask first, agent at Full', 'bypassPermissions', ASK_FIRST],
    ['Act, agent at Full', 'bypassPermissions', ACT],
    ['Act, agent at Auto', 'auto', ACT],
  ] as const)('%s: puts a command to a person', async (_name, permissionMode, ceiling) => {
    for (const rule of ['Bash', 'Bash(npm:*)', 'Bash(npm run ship)', 'Bash(*)']) {
      const activeQuery = live([rule]);
      const command = bash('npm run ship');
      expect(
        await asks({ permissionMode, turnPermissionCeiling: ceiling, activeQuery }, command)
      ).toBe(true);
      // Work that outlives the turn keeps its level.
      expect(
        await asks({ permissionMode, backgroundPermissionCeiling: ceiling, activeQuery }, command)
      ).toBe(true);
    }
  });

  it.each([
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
  ] as const)('%s: puts a quoted script to a person', async (_name, permissionMode, ceiling) => {
    const script = bash(`node -e "require('fs').writeFileSync('a.txt', '')"`);
    const activeQuery = live(['Bash(node:*)']);
    const session = { permissionMode, turnPermissionCeiling: ceiling, activeQuery };
    expect(await asks(session, script)).toBe(true);
  });

  it.each([
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
  ] as const)('%s: puts a piped script to a person', async (_name, permissionMode, ceiling) => {
    for (const [rule, command] of [
      ['Bash(bash)', 'echo hi | bash'],
      ['Bash(bash)', "bash <<'E'\ntouch probe\nE"],
      ['Bash(node -)', 'cat x.js | node -'],
      ['Bash(xargs touch)', 'cat names | xargs touch'],
    ] as const) {
      const session = { permissionMode, turnPermissionCeiling: ceiling, activeQuery: live([rule]) };
      expect(await asks(session, bash(command)), command).toBe(true);
      expect(await asks(session, bash('ls -la'))).toBe(false);
    }
  });

  it('covers connected tools and skills', async () => {
    const session = (rule: string): TestSession => ({
      permissionMode: 'default',
      turnPermissionCeiling: ASK_FIRST,
      activeQuery: live([rule]),
    });
    expect(await asks(session('mcp__notes'), call('mcp__notes__write', {}))).toBe(true);
    expect(await asks(session('Skill(ship)'), call('Skill', { skill: 'ship' }))).toBe(true);
    expect(await asks(session('Bash'), call('Skill', { skill: 'ship' }))).toBe(false);
  });

  it.each([
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
    ['Unknown caller', 'default', UNKNOWN_CALLER],
  ] as const)(
    '%s: reads tool families the way Claude Code does',
    async (_name, permissionMode, ceiling) => {
      const session = (rule: string): TestSession => ({
        permissionMode,
        turnPermissionCeiling: ceiling,
        activeQuery: live([rule]),
      });
      const reads = (folder: string) => [
        call('Read', { file_path: path.join(folder, 'notes.md') }),
        call('Grep', { pattern: 'x', path: folder }),
        call('Glob', { pattern: '*.md', path: folder }),
      ];
      const answers = (rule: string, folder: string) =>
        Promise.all(reads(folder).map((read) => asks(session(rule), read)));
      for (const rule of [`Edit(/${elsewhere}/**)`, 'Edit(~/**)', 'Edit(**/notes.md)']) {
        expect(await answers(rule, elsewhere), rule).toEqual([true, true, true]);
        expect(await answers(rule, home), rule).toEqual([false, false, false]);
      }
      // An unknown caller's work runs in Plan, where a read outside the agent's folders asks too.
      const inPlan = ceiling === UNKNOWN_CALLER;
      expect(await answers('Edit', elsewhere)).toEqual([inPlan, inPlan, inPlan]);
      // A relative path starts where the shell stands now, and `~` may be any folder.
      const ruled = session(`Edit(/${elsewhere}/**)`);
      const moved = { ...call('Read', { file_path: 'notes.md' }), cwd: elsewhere } as HookInput;
      expect(await asks(ruled, moved)).toBe(true);
      expect(await asks(ruled, call('Read', { file_path: '~/notes.md' }))).toBe(true);
    }
  );

  it('leaves to Act what Act runs by itself', async () => {
    const act = (allow: string[]): TestSession => ({
      permissionMode: 'acceptEdits',
      turnPermissionCeiling: ACT,
      activeQuery: live(allow),
    });
    const edit = call('Edit', { file_path: path.join(home, 'notes.md') });
    expect(await asks(act(['Edit', 'Bash']), edit)).toBe(false);
    expect(await asks(act(['Bash']), bash('ls'))).toBe(false);
    expect(await asks(act(['Bash(npm:*)']), bash('mkdir out'))).toBe(false);
    // A dot folder is one Act may ask about.
    const settings = call('Edit', { file_path: path.join(home, '.claude', 'settings.json') });
    expect(await asks(act(['Edit']), settings)).toBe(true);
    expect(await asks(act([]), settings)).toBe(false);
  });

  it('changes nothing for a person, another agent or a key at Full', async () => {
    const activeQuery = live(['Bash']);
    for (const turnPermissionCeiling of [undefined, TEAMMATE, PLAN, FULL]) {
      for (const permissionMode of ['default', 'acceptEdits', 'bypassPermissions'] as const) {
        const session = { permissionMode, turnPermissionCeiling, activeQuery };
        expect(await asks(session, bash('npm run ship'))).toBe(false);
      }
    }
  });

  it('counts an extra folder, except one the launch opened', async () => {
    const act = (source: string, folder = elsewhere): TestSession => ({
      permissionMode: 'acceptEdits',
      turnPermissionCeiling: ACT,
      activeQuery: live([], [{ path: folder, source }]),
    });
    const outside = call('Write', { file_path: path.join(elsewhere, 'a.md') });
    expect(await asks(act('localSettings'), outside)).toBe(true);
    expect(await asks(act('session'), bash(`touch ${elsewhere}/a.md`))).toBe(true);
    expect(await asks(act('cliArg'), outside)).toBe(false);
    expect(await asks(act('flagSettings', home), outside)).toBe(false);
  });

  it('asks when the rules can’t be read', async () => {
    vi.useFakeTimers();
    try {
      const session = { permissionMode: 'default' as const, turnPermissionCeiling: ASK_FIRST };
      const silent = { listPermissionRules: () => new Promise(() => {}) };
      const cut = {
        listPermissionRules: async () => ({
          state: { rules: [], workspaceDirectories: [], withheld: true },
        }),
      };
      for (const activeQuery of [undefined, {}, cut]) {
        expect(await asks({ ...session, activeQuery }, bash('npm run ship'))).toBe(true);
      }
      const waiting = asks({ ...session, activeQuery: silent }, bash('npm run ship'));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await waiting).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks about a helper’s command, and leaves it the reads and edits the level runs', async () => {
    const act: TestSession = {
      permissionMode: 'acceptEdits',
      turnPermissionCeiling: ACT,
      activeQuery: live([]),
    };
    expect(await asks(act, bash('mkdir out'))).toBe(false);
    expect(await asks(act, bash('mkdir out', true))).toBe(true);
    expect(await asks(act, bash('ls', true))).toBe(false);
    const edit = call('Write', { file_path: path.join(home, 'a.txt'), content: '' }, true);
    expect(await asks(act, edit)).toBe(false);
    expect(await asks({ ...act, turnPermissionCeiling: undefined }, bash('npm test', true))).toBe(
      false
    );
  });

  it('asks when a setting runs sandboxed commands, or can’t be read', async () => {
    const act = (getSettings?: () => Promise<object>): TestSession => ({
      permissionMode: 'acceptEdits',
      turnPermissionCeiling: ACT,
      activeQuery: { ...live([]), getSettings },
    });
    const set = (sandbox: object) => act(async () => ({ effective: { sandbox } }));
    expect(await asks(set({ enabled: true }), bash('mkdir out'))).toBe(false);
    for (const session of [set({ autoAllowBashIfSandboxed: true }), act()]) {
      expect(await asks(session, bash('mkdir out'))).toBe(true);
    }
  });

  it('counts a hook that may answer for the tool', async () => {
    const asksWith = (...hooks: object[]) =>
      asks(
        {
          permissionMode: 'default',
          turnPermissionCeiling: ASK_FIRST,
          activeQuery: { ...live([]), getHooksListing: async () => ({ hooks }) },
        },
        bash('mkdir out')
      );
    for (const event of ['PreToolUse', 'PermissionRequest']) {
      for (const matcher of ['', '*', 'Bash', 'Edit|Bash', '^B']) {
        expect(await asksWith({ event, matcher }), `${event} ${matcher}`).toBe(true);
      }
      expect(await asksWith({ event, matcher: 'Edit|Write' })).toBe(false);
      expect(await asksWith({ event, matcher: '', disabled: true })).toBe(false);
    }
    expect(await asksWith({ event: 'Stop', matcher: '' })).toBe(false);
  });
});

describe('in Plan', () => {
  it('puts a limited key’s calls to a person, and leaves Plan’s own steps alone', async () => {
    const inPlan = (turnPermissionCeiling?: TurnPermissionCeiling) => ({
      permissionMode: 'plan' as const,
      turnPermissionCeiling,
      activeQuery: live([]),
    });
    const calls = [bash('npm test'), call('Write', { file_path: 'a.txt' }), call('Skill', {})];
    for (const ceiling of [UNKNOWN_CALLER, ASK_FIRST, ACT]) {
      for (const input of calls) expect(await asks(inPlan(ceiling), input)).toBe(true);
      for (const input of [
        call('AskUserQuestion', {}),
        call('ExitPlanMode', {}),
        call('Read', { file_path: 'notes.md' }),
        bash('ls'),
      ]) {
        expect(await asks(inPlan(ceiling), input)).toBe(false);
      }
    }
    for (const free of [undefined, FULL, TEAMMATE, PLAN]) {
      for (const input of calls) expect(await asks(inPlan(free), input)).toBe(false);
    }
  });
});

describe('once a chat has used a skill', () => {
  const folders = () => ({ cwd: home, roots: [home] });
  /** A chat whose skill was used one way, in a turn at `ceiling`. */
  async function afterSkill(how: 'called' | 'typed', ceiling?: TurnPermissionCeiling) {
    const session = {
      permissionMode: 'acceptEdits' as const,
      turnPermissionCeiling: ceiling,
      activeQuery: live([]),
      eventQueue: [] as StreamEvent[],
    };
    if (how === 'called') await asks(session, call('Skill', { skill: 'made-up' }));
    else {
      const typed = {
        hook_event_name: 'UserPromptExpansion',
        command_name: 'made-up',
      } as HookInput;
      const [matcher] = skillHooks(session, folders()).UserPromptExpansion;
      expect(await matcher!.hooks[0]!(typed, undefined, signal)).toEqual({});
    }
    return session;
  }

  it.each(['called', 'typed'] as const)(
    'one %s in anyone’s turn puts a limited key’s later calls to a person',
    async (how) => {
      for (const first of [undefined, FULL, ACT]) {
        const session = await afterSkill(how, first);
        for (const ceiling of [ASK_FIRST, ACT, UNKNOWN_CALLER]) {
          session.turnPermissionCeiling = ceiling;
          expect(await asks(session, bash('npm test'))).toBe(true);
          expect(await asks(session, bash('ls'))).toBe(false);
          expect(await asks(session, call('Read', { file_path: 'notes.md' }))).toBe(false);
        }
        session.turnPermissionCeiling = ACT;
        expect(await asks(session, call('Write', { file_path: 'notes.md' }))).toBe(false);
        // The owner, a key at Full and our own agents are asked nothing new.
        for (const free of [undefined, FULL, TEAMMATE]) {
          session.turnPermissionCeiling = free;
          expect(await asks(session, bash('npm test'))).toBe(false);
        }
      }
    }
  );
});

describe('a card a person must see', () => {
  const ASK = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse' as const,
      permissionDecision: 'ask' as const,
      permissionDecisionReason: KEY_LEVEL_ASK_REASON,
    },
  };

  /** What the hook answers, and how many cards it put up itself. */
  async function answerWith(
    event: string | undefined,
    said: PermissionResult,
    {
      ceiling = ASK_FIRST,
      helper = false,
    }: { ceiling?: TurnPermissionCeiling; helper?: boolean } = {}
  ) {
    const canUseTool = vi.fn(async () => said);
    const session = {
      turnPermissionCeiling: ceiling,
      activeQuery: {
        getHooksListing: async () => ({ hooks: event ? [{ event, matcher: '' }] : [] }),
      },
    };
    const { hooks } = withOwnCard(session, { hooks: [async () => ASK] }, canUseTool);
    const answer = await hooks[0]!(bash('npm test', helper), 'tool-1', signal);
    return { answer, cards: canUseTool.mock.calls.length };
  }
  const yes: PermissionResult = { behavior: 'allow', updatedInput: { command: 'npm test' } };
  const no: PermissionResult = { behavior: 'deny', message: 'Not now' };

  it('puts up the card itself for a helper, or when a hook answers cards', async () => {
    const allowed = { permissionDecision: 'allow', updatedInput: { command: 'npm test' } };
    const denied = { permissionDecision: 'deny', permissionDecisionReason: 'Not now' };
    for (const [event, helper] of [
      ['PermissionRequest', false],
      [undefined, true],
    ] as const) {
      const agreed = await answerWith(event, yes, { helper });
      expect(agreed).toMatchObject({ answer: { hookSpecificOutput: allowed }, cards: 1 });
      const refused = await answerWith(event, no, { helper });
      expect(refused).toMatchObject({ answer: { hookSpecificOutput: denied }, cards: 1 });
    }
  });

  it('refuses, in any chat, a call it can’t decide on in time', async () => {
    vi.useFakeTimers();
    try {
      const { hooks } = withOwnCard({}, { hooks: [() => new Promise(() => {})] }, vi.fn());
      const answer = hooks[0]!(bash('npm test'), 'tool-1', signal);
      await vi.advanceTimersByTimeAsync(DECIDE_LIMIT_MS);
      expect(await answer).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves every other card to Claude Code', async () => {
    const left = { answer: ASK, cards: 0 };
    expect(await answerWith('PreToolUse', yes)).toEqual(left);
    expect(await answerWith('PermissionRequest', yes, { ceiling: TEAMMATE })).toEqual(left);
  });
});

describe('a command inside a skill’s text', () => {
  async function load(
    ceiling: TurnPermissionCeiling | undefined,
    command: string,
    running?: TurnPermissionCeiling
  ) {
    const session = {
      permissionMode: 'default' as const,
      turnPermissionCeiling: ceiling,
      backgroundPermissionCeiling: running,
      eventQueue: [] as StreamEvent[],
    };
    const matcher = skillCommandMatcher(
      session,
      { cwd: home, roots: [home] },
      heldTestTurn(session),
      { sessionId: 'chat-1', cwd: home }
    );
    const input = {
      hook_event_name: 'PreSkillShellCommand',
      cwd: home,
      tool_name: 'Bash',
      tool_input: { command },
      tool_use_id: 'skill-1',
      command_name: 'ship',
      invoked_by: 'user',
    } as HookInput;
    return { answer: await matcher.hooks[0]!(input, undefined, signal), told: session.eventQueue };
  }

  it('runs a plain read, and refuses the rest with a line for the chat and the program', async () => {
    const byKey = [SKILL_COMMAND_DENIAL, SKILL_COMMAND_REASON] as const;
    const held = [HELD_SKILL_COMMAND_DENIAL, HELD_SKILL_COMMAND_REASON] as const;
    for (const [ceiling, [denial, reason]] of [
      [ASK_FIRST, byKey],
      [ACT, byKey],
      ['runtime-default', held],
      // A key's work that came in over the network.
      [withKeyRecord(['runtime-default', ACT_LEVEL]), held],
    ] as const) {
      expect(await load(ceiling, 'ls')).toEqual({ answer: {}, told: [] });
      const { answer, told } = await load(ceiling, 'npm run ship');
      expect(answer).toMatchObject({
        hookSpecificOutput: {
          permissionDecision: 'deny',
          permissionDecisionReason: denial,
        },
      });
      expect(told).toEqual([
        expect.objectContaining({
          type: 'permission_denied',
          data: expect.objectContaining({ reason }),
        }),
      ]);
      expect(JSON.stringify(told)).not.toContain('npm run ship');
    }
  });

  it('holds the owner’s own turn while held work is still running', async () => {
    const { answer } = await load(undefined, 'npm run ship', 'runtime-default');
    expect(answer).toMatchObject({
      hookSpecificOutput: { permissionDecisionReason: HELD_SKILL_COMMAND_DENIAL },
    });
    expect(await load(undefined, 'ls', 'runtime-default')).toEqual({ answer: {}, told: [] });
  });

  it('records a refusal in Activity, for the agent the turn runs as', async () => {
    const calls = spaceTurns().toolCalls;
    const actor = { kind: 'agent' } as unknown as ReturnType<typeof calls.actorOf>;
    vi.spyOn(calls, 'actorOf').mockReturnValue(actor);
    const record = vi.spyOn(calls, 'record').mockReturnValue(true);
    try {
      await load(ASK_FIRST, 'ls');
      expect(record).not.toHaveBeenCalled();
      await load(ASK_FIRST, 'npm run ship');
      expect(record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: 'chat-1',
          actor,
          name: 'Bash',
          input: expect.stringContaining('npm run ship'),
          outcome: 'refused',
          error: SKILL_COMMAND_REASON,
        })
      );
    } finally {
      vi.restoreAllMocks();
      resetRecordedToolCalls();
    }
  });

  it('leaves everyone else’s alone', async () => {
    for (const ceiling of [undefined, TEAMMATE, PLAN, FULL]) {
      expect(await load(ceiling, 'npm run ship')).toEqual({ answer: {}, told: [] });
    }
  });
});
