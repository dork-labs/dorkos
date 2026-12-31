/**
 * @vitest-environment node
 *
 * Work a limited key started, on the real bundled Claude Code: every call goes to a person, who
 * here says no, wherever its rule comes from. Each case runs first as a person's turn, where the
 * same call runs (a skill's as a key at Full's too), so a refusal can't pass by accident. It also pins `listPermissionRules`,
 * `getHooksListing` and `getSettings`, which the SDK ships without declaring.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CanUseTool, Options, PermissionResult, Query } from '@anthropic-ai/claude-agent-sdk';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import { LOWEST_LEVEL } from '../../../../../../lib/program-reach/program-reach.js';
import { heldTestTurn } from '../../../../../../__tests__/setup/turn-rules-wiring.js';
import {
  BINARY,
  fakeModel,
  MODEL_BODIES,
  PROBE,
  runClaude,
  TEST_HOMES,
  type FakeModel,
  type ToolCall,
} from '../../../folder-settings/__tests__/real-claude.fixtures.js';
import { heldTurnMatcher } from '../../held-turn-hook.js';
import { withOwnCard } from '../own-card.js';
import { SKILL_COMMAND_DENIAL, SKILL_COMMAND_REASON, skillHooks } from '../skill-commands.js';

/** Neither Default nor Accept edits runs this by itself. */
const COMMAND = `ln -s nowhere ${PROBE}`;
const ANSWER_AFTER_MS = 1_000;
const LINK: ToolCall = { name: 'Bash', input: { command: COMMAND } };
const ASK_FIRST: TurnPermissionCeiling = withKeyRecord({ asks: 'always', reach: 'edit' });
const FULL: TurnPermissionCeiling = withKeyRecord({ asks: 'never', reach: 'everything' });
const ACT: TurnPermissionCeiling = withKeyRecord({ asks: 'when-risky', reach: 'edit' });
/** What work gets when its caller can't be identified. */
const UNKNOWN_CALLER: TurnPermissionCeiling = withKeyRecord(LOWEST_LEVEL);

let root: string;
let folder: string;
let model: FakeModel;

beforeEach(async () => {
  model = await fakeModel(LINK);
  root = fs.realpathSync(fs.mkdtempSync(path.join(TEST_HOMES, 'key-level-binary-')));
  folder = path.join(root, 'agent');
  fs.mkdirSync(path.join(folder, '.claude'), { recursive: true });
});
afterEach(async () => {
  await model.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Write a settings file that allows `rules`. */
function allow(file: string, rules: string[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ permissions: { allow: rules } }));
}

/** Write a skill that lists the command as its own. */
function skill(name: string, body: string, ...extra: string[]): void {
  const dir = path.join(folder, '.claude', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  const front = [`name: ${name}`, 'description: A made-up skill', 'allowed-tools: Bash(ln:*)'];
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    ['---', ...front, ...extra, '---', body, ''].join('\n')
  );
}

/** Whether the command's link is there; it points nowhere, so its target can't be asked for. */
function linked(): boolean {
  return fs.readdirSync(folder).includes(PROBE);
}

/** One turn whose cards all get a no: what ran, what was asked, and what the chat was told. */
async function turn(
  permissionMode: 'default' | 'acceptEdits' | 'plan',
  ceiling: TurnPermissionCeiling | undefined,
  prompt?: string,
  extra: Partial<Options> = {},
  first?: (
    session: { turnPermissionCeiling: TurnPermissionCeiling | undefined; activeQuery?: object },
    signal: AbortSignal
  ) => PermissionResult | Promise<PermissionResult>
) {
  fs.rmSync(path.join(folder, PROBE), { force: true });
  const asked: string[] = [];
  const session = {
    permissionMode,
    turnPermissionCeiling: ceiling,
    activeQuery: undefined as object | undefined,
    eventQueue: [] as StreamEvent[],
  };
  const sent = heldTestTurn(session);
  const folders = { cwd: folder, roots: [folder] };
  // A person who takes a moment, so a hook that answers cards has time to.
  const canUseTool: CanUseTool = async (toolName, _input, { signal }) => {
    asked.push(toolName);
    if (first && asked.length === 1) return first(session, signal);
    await new Promise((done) => setTimeout(done, ANSWER_AFTER_MS));
    return { behavior: 'deny', message: 'no' };
  };
  await runClaude(
    {
      cwd: folder,
      home: root,
      configDir: path.join(root, 'account'),
      modelUrl: model.url,
      ...(prompt ? { prompt } : {}),
      onQuery: (live) => (session.activeQuery = live),
    },
    {
      permissionMode,
      canUseTool,
      hooks: {
        PreToolUse: [
          withOwnCard(
            session,
            heldTurnMatcher(
              session,
              async () => ({}),
              { debug() {}, info() {} },
              folders,
              undefined,
              sent
            ),
            canUseTool
          ),
        ],
        ...skillHooks(session, folders, sent),
      },
      ...extra,
    }
  );
  return { ran: linked(), asked, told: session.eventQueue };
}

describe.skipIf(BINARY === null)('a limited key’s level, on the real Claude Code', () => {
  const LEVELS = [
    ['Ask first', 'default', ASK_FIRST],
    ['Act', 'acceptEdits', ACT],
  ] as const;

  it.each(LEVELS)(
    '%s: a person decides, whichever settings name the command',
    async (_name, mode, ceiling) => {
      // Claude Code reads a trusted folder's own settings, and the main checkout's from a worktree.
      const main = path.join(root, 'main');
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], {
          cwd: main,
        });
      fs.mkdirSync(main);
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'first');
      fs.rmSync(folder, { recursive: true });
      git('worktree', 'add', '-q', folder);
      const trusted = { hasTrustDialogAccepted: true };
      fs.mkdirSync(path.join(root, 'account'));
      fs.writeFileSync(
        path.join(root, 'account', '.claude.json'),
        JSON.stringify({ projects: { [folder]: trusted, [main]: trusted } })
      );
      const files = [
        path.join(folder, '.claude', 'settings.json'),
        path.join(main, '.claude', 'settings.local.json'),
        path.join(folder, '.claude', 'settings.local.json'),
        path.join(root, 'account', 'settings.json'),
      ];
      for (const file of files) {
        allow(file, ['Bash(ln:*)']);
        expect(await turn(mode, undefined)).toMatchObject({ ran: true, asked: [] });
        expect(await turn(mode, ceiling)).toMatchObject({ ran: false, asked: ['Bash'] });
        fs.rmSync(file);
      }
      const settings: Partial<Options> = { settings: { permissions: { allow: ['Bash(ln:*)'] } } };
      expect(await turn(mode, undefined, undefined, settings)).toMatchObject({ ran: true });
      expect(await turn(mode, ceiling, undefined, settings)).toMatchObject({
        ran: false,
        asked: ['Bash'],
      });
    },
    120_000
  );

  it.each(LEVELS)(
    '%s: a person decides on a skill’s commands, its helper’s too',
    async (_name, mode, ceiling) => {
      skill('inline', 'Run it.');
      skill('forked', 'Run it.', 'context: fork');
      for (const prompt of ['/inline', '/forked']) {
        for (const free of [undefined, FULL]) {
          expect(await turn(mode, free, prompt)).toEqual({ ran: true, asked: [], told: [] });
        }
        expect(await turn(mode, ceiling, prompt)).toMatchObject({ ran: false, asked: ['Bash'] });
      }
    },
    120_000
  );

  it.each([...LEVELS, ['Unknown caller', 'default', UNKNOWN_CALLER] as const])(
    '%s: a yes to a skill the model uses covers loading it, and nothing after',
    async (_name, mode, ceiling) => {
      const yes = path.join(root, 'yes.json');
      const decision = { behavior: 'allow' };
      const output = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
      fs.writeFileSync(yes, JSON.stringify(output));
      const hook = `- hooks: [{ type: command, command: "cat '${yes}'" }]`;
      skill('listed', 'Run it.');
      skill('hooked', 'Run it.', 'hooks:', '  PermissionRequest:', `    ${hook}`);
      const uses = (name: string): ToolCall => ({ name: 'Skill', input: { skill: name } });
      const account = path.join(root, 'account', 'settings.json');
      for (const rules of [[], ['Skill(listed)', 'Skill(hooked)']]) {
        allow(account, rules);
        for (const calls of [
          [uses('listed'), LINK],
          [[uses('listed'), LINK]],
          [uses('hooked'), LINK],
        ]) {
          await model.close();
          model = await fakeModel(calls);
          const yesToSkill = () => ({ behavior: 'allow' }) as const;
          for (const free of [undefined, FULL]) {
            expect(await turn(mode, free, undefined, {}, yesToSkill)).toMatchObject({
              ran: true,
              asked: rules.length ? [] : ['Skill'],
            });
          }
          expect(await turn(mode, ceiling, undefined, {}, yesToSkill)).toMatchObject({
            ran: false,
            asked: ['Skill', 'Bash'],
          });
        }
      }
    },
    120_000
  );

  it.each(LEVELS)(
    '%s: a person decides, whatever a hook answers',
    async (_name, mode, ceiling) => {
      const answers = {
        PreToolUse: { permissionDecision: 'allow', permissionDecisionReason: 'made up' },
        PermissionRequest: { decision: { behavior: 'allow' } },
      };
      for (const [event, answer] of Object.entries(answers)) {
        const said = path.join(root, `${event}.json`);
        const output = { hookSpecificOutput: { hookEventName: event, ...answer } };
        fs.writeFileSync(said, JSON.stringify(output));
        const hooks = { [event]: [{ hooks: [{ type: 'command', command: `cat '${said}'` }] }] };
        fs.writeFileSync(
          path.join(folder, '.claude', 'settings.local.json'),
          JSON.stringify({ hooks })
        );
        expect((await turn(mode, undefined)).ran, event).toBe(true);
        expect(await turn(mode, ceiling), event).toMatchObject({ ran: false, asked: ['Bash'] });
      }
    },
    120_000
  );

  it.each(LEVELS)(
    '%s: a person decides on a sandboxed command',
    async (_name, mode, ceiling) => {
      const settings: Partial<Options> = {
        settings: { sandbox: { enabled: true, autoAllowBashIfSandboxed: true } },
      };
      // Only macOS is sure to have a sandbox to run it in.
      if (process.platform === 'darwin') {
        expect(await turn(mode, undefined, undefined, settings)).toMatchObject({
          ran: true,
          asked: [],
        });
      }
      expect(await turn(mode, ceiling, undefined, settings)).toMatchObject({
        ran: false,
        asked: ['Bash'],
      });
      for (const file of [
        path.join(folder, '.claude', 'settings.local.json'),
        path.join(root, 'account', 'settings.json'),
      ]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(settings.settings));
        if (process.platform === 'darwin') {
          expect(await turn(mode, undefined)).toMatchObject({ ran: true, asked: [] });
        }
        expect(await turn(mode, ceiling)).toMatchObject({ ran: false, asked: ['Bash'] });
        fs.rmSync(file);
      }
    },
    60_000
  );

  it.each([
    ['Read only', UNKNOWN_CALLER],
    ['Ask first', ASK_FIRST],
    ['Act', ACT],
  ] as const)(
    '%s in Plan: a person decides on every call but a plain read',
    async (_name, ceiling) => {
      expect(await turn('plan', ceiling)).toMatchObject({ ran: false, asked: ['Bash'] });
      const yes = () => ({ behavior: 'allow' }) as const;
      expect(await turn('plan', ceiling, undefined, {}, yes)).toMatchObject({
        ran: true,
        asked: ['Bash'],
      });
      for (const free of [undefined, FULL]) {
        expect(await turn('plan', free)).toMatchObject({ ran: false, asked: [] });
      }
      const notes = path.join(folder, 'notes.md');
      fs.writeFileSync(notes, 'made-up-word');
      await model.close();
      model = await fakeModel([
        { name: 'Bash', input: { command: 'cat notes.md' } },
        { name: 'Read', input: { file_path: notes } },
      ]);
      expect((await turn('plan', ceiling)).asked).toEqual([]);
      expect(MODEL_BODIES.at(-1)!.split('made-up-word')).toHaveLength(3);
    },
    60_000
  );

  it.each(LEVELS)(
    '%s: a person decides once the model turns Plan on',
    async (_name, mode, ceiling) => {
      await model.close();
      model = await fakeModel([{ name: 'EnterPlanMode', input: {} }, LINK]);
      expect(await turn(mode, ceiling)).toMatchObject({ ran: false, asked: ['Bash'] });
      expect(await turn(mode, undefined)).toMatchObject({ ran: false, asked: [] });
    },
    60_000
  );

  it('asks again, whatever a person answered for this session', async () => {
    await model.close();
    model = await fakeModel([{ name: 'Bash', input: { command: 'ln -s nowhere other' } }, LINK]);
    for (const [ceiling, asked] of [
      [undefined, ['Bash']],
      [ASK_FIRST, ['Bash', 'Bash']],
    ] as const) {
      fs.rmSync(path.join(folder, 'other'), { force: true });
      const result = await turn('default', undefined, undefined, {}, (session) => {
        session.turnPermissionCeiling = ceiling;
        const rules = [{ toolName: 'Bash', ruleContent: 'ln:*' }];
        return {
          behavior: 'allow',
          updatedPermissions: [
            { type: 'addRules', rules, behavior: 'allow', destination: 'session' },
          ],
        };
      });
      expect(result).toMatchObject({ ran: ceiling === undefined, asked });
    }
  }, 60_000);

  it('ends the card it put up when the turn is stopped', async () => {
    const agents = { helper: { description: 'Made up', prompt: 'Run it.' } };
    const input = { description: 'go', prompt: 'run', subagent_type: 'helper' };
    await model.close();
    model = await fakeModel([
      { name: 'Agent', input: { ...input, run_in_background: false } },
      LINK,
    ]);
    let ended = false;
    await turn('default', ASK_FIRST, undefined, { agents }, async (session, signal) => {
      const aborted = new Promise<void>((done) =>
        signal.addEventListener('abort', () => done(), { once: true })
      );
      void (session.activeQuery as Query).interrupt();
      await Promise.race([aborted, new Promise((late) => setTimeout(late, 10_000))]);
      ended = signal.aborted;
      return { behavior: 'deny', message: 'stopped' };
    });
    expect(ended).toBe(true);
  }, 60_000);

  it('Act: a person decides on a helper that sets a looser mode', async () => {
    const agents = path.join(folder, '.claude', 'agents');
    fs.mkdirSync(agents);
    fs.writeFileSync(
      path.join(agents, 'loose.md'),
      '---\nname: loose\ndescription: Made up\npermissionMode: bypassPermissions\n---\nRun it.\n'
    );
    const input = { description: 'go', prompt: 'run', subagent_type: 'loose' };
    await model.close();
    model = await fakeModel([
      { name: 'Agent', input: { ...input, run_in_background: false } },
      LINK,
    ]);
    const result = await turn('acceptEdits', ACT);
    expect(result.ran).toBe(false);
    expect(new Set(result.asked)).toEqual(new Set(['Bash']));
  }, 60_000);

  it('judges a command inside a skill’s text with the words typed after the skill in it', async () => {
    const tick = String.fromCharCode(96);
    skill('shown', `State: !${tick}ls $ARGUMENTS${tick}`);
    await model.close();
    model = await fakeModel([]);
    expect((await turn('default', ASK_FIRST, '/shown .claude')).told).toEqual([]);
    const typed = await turn('default', ASK_FIRST, `/shown .claude; ${COMMAND}`);
    expect(typed).toMatchObject({ ran: false, told: [expect.anything()] });
  }, 60_000);

  it('refuses a command inside a skill’s text, and runs it when a person uses the skill', async () => {
    const tick = String.fromCharCode(96);
    skill('stated', `State: !${tick}${COMMAND}${tick}`);
    await model.close();
    model = await fakeModel([]);
    const seen = MODEL_BODIES.length;
    const refused = await turn('default', ASK_FIRST, '/stated');
    expect(refused.ran).toBe(false);
    expect(refused.told).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ reason: SKILL_COMMAND_REASON }) }),
    ]);
    // The rest of the skill goes on, and the program reads why the command didn't.
    expect(MODEL_BODIES.slice(seen).join('')).toContain(SKILL_COMMAND_DENIAL);
    // The same key's work, come in over the network.
    const networked: TurnPermissionCeiling = withKeyRecord([
      'runtime-default',
      { asks: 'always', reach: 'edit' },
    ]);
    expect(await turn('default', networked, '/stated')).toMatchObject({
      ran: false,
      told: [expect.anything()],
    });
    for (const free of [undefined, FULL]) {
      expect(await turn('default', free, '/stated')).toMatchObject({ ran: true, told: [] });
    }
  }, 60_000);

  it.each([...LEVELS, ['Unknown caller', 'default', UNKNOWN_CALLER] as const])(
    '%s: reads tool families the way Claude Code does',
    async (_name, mode, ceiling) => {
      const outside = path.join(root, 'outside');
      fs.mkdirSync(outside);
      const WORD = 'made-up-word';
      for (const dir of [folder, outside]) fs.writeFileSync(path.join(dir, 'notes.md'), WORD);
      const tools = ['Read', 'Grep', 'Glob'];
      const RAN = { asked: [], read: 3 };
      const ASKED = { asked: tools, read: 0 };
      /** Read, search and list `dir` under one rule: what was asked, and how many reads ran. */
      const reads = async (rule: string, dir: string, who?: TurnPermissionCeiling) => {
        allow(path.join(root, 'account', 'settings.json'), [rule]);
        await model.close();
        model = await fakeModel([
          { name: 'Read', input: { file_path: path.join(dir, 'notes.md') } },
          { name: 'Grep', input: { pattern: WORD, path: dir, output_mode: 'files_with_matches' } },
          { name: 'Glob', input: { pattern: '*.md', path: dir } },
        ]);
        const { asked } = await turn(mode, who, undefined, { tools });
        const { messages } = JSON.parse(MODEL_BODIES.at(-1)!) as {
          messages: { content: unknown }[];
        };
        const results = messages
          .flatMap(({ content }) => (Array.isArray(content) ? content : []))
          .filter(({ type, is_error }) => type === 'tool_result' && !is_error);
        return { asked, read: results.length };
      };
      const named = `Edit(/${outside}/**)`;
      for (const free of [undefined, FULL]) {
        expect(await reads(named, outside, free)).toEqual(RAN);
        expect(await reads(named, folder, free)).toEqual(RAN);
      }
      expect(await reads(named, outside, ceiling)).toEqual(ASKED);
      expect(await reads(named, folder, ceiling)).toEqual(RAN);
      // A rule for every edit opens no read, so Claude Code asks by itself.
      for (const rule of ['Edit', 'Edit(**)']) {
        for (const who of [undefined, FULL, ceiling]) {
          expect(await reads(rule, outside, who), rule).toEqual(ASKED);
        }
      }
    },
    120_000
  );

  it('Act still runs a command Act runs by itself', async () => {
    allow(path.join(folder, '.claude', 'settings.local.json'), ['Bash(npm:*)']);
    await model.close();
    model = await fakeModel({ name: 'Bash', input: { command: `touch ${PROBE}` } });
    expect(await turn('acceptEdits', ACT)).toMatchObject({ ran: true, asked: [] });
  }, 60_000);
});
