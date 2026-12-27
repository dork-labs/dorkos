/**
 * An action in a connected app is answered one call at a time: its card offers no Always allow, and
 * a rule kept in a folder's settings does not answer for the person. That Claude Code then puts the
 * call to them is proven on the real CLI in `../../__tests__/never-ask-hook.binary.test.ts`.
 *
 * @vitest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HookInput, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import type { PermissionMode } from '@dorkos/shared/schemas';
import { CONNECTOR_RUNTIME_EXECUTION_CAPABILITY_IDS } from '../../../../../connectors/runtime-capability-scope.js';
import { inSessionToolName } from '../../../../../core/tool-names/tool-names.js';
import { createCanUseTool } from '../../../messaging/interactive-handlers.js';
import type {
  InteractiveSession,
  PendingInteraction,
} from '../../../messaging/interaction-wait.js';
import {
  watchFolderAllows,
  type FolderAllowRecords,
  type FolderAllowWatch,
} from '../../folder-file-allows.js';
import { createHeldTurnHook } from '../../held-turn-hook.js';
import { APP_ACTION_ASK_REASON, APP_ACTION_ASKS_AGAIN_REASON } from '../app-action-tools.js';

/** Every app action tool, by both names Claude Code may use. */
const APP_TOOLS = CONNECTOR_RUNTIME_EXECUTION_CAPABILITY_IDS.flatMap((id) => [
  inSessionToolName(id),
  inSessionToolName(id.replace('.', '_')),
]);
const WRITE = inSessionToolName('connectors_execute_write');
const READ = inSessionToolName('connectors_execute_read');
const OTHER = inSessionToolName('config_patch');
const noopLog = { debug: () => {}, info: () => {} };

/** The rule Claude Code suggests on a card. */
const keep = (toolName: string): PermissionUpdate[] => [
  { type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination: 'localSettings' },
];

describe('the card', () => {
  /** Raise a card for `toolName` and hand back what it was raised with. */
  async function card(toolName: string, turn: Partial<InteractiveSession> = {}) {
    const session = {
      permissionMode: 'default',
      ...turn,
      pendingInteractions: new Map<string, PendingInteraction>(),
      eventQueue: [] as StreamEvent[],
      eventQueueNotify: vi.fn(),
    } as InteractiveSession & { permissionMode: PermissionMode };
    const answer = createCanUseTool(session, noopLog)(
      toolName,
      {},
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-1',
        suggestions: keep(toolName),
        decisionReason: APP_ACTION_ASK_REASON,
        mcpServer: { name: 'dorkos', source: 'sdk' },
      }
    );
    // A card, or an answer given without one.
    await Promise.race([
      answer,
      vi.waitFor(() => expect(session.pendingInteractions.size).toBeGreaterThan(0)),
    ]);
    const pending = session.pendingInteractions.get('tool-1');
    if (pending?.type !== 'approval') throw new Error('no card was raised');
    pending.resolve(false);
    const shown = session.eventQueue[0]?.data as {
      hasSuggestions?: unknown;
      decisionReason?: unknown;
    };
    // What an Always allow answer would hand back to Claude Code to keep.
    return { ...shown, wouldKeep: pending.suggestions ?? [] };
  }

  it('offers no Always allow for any app action tool, and still does for another tool', async () => {
    for (const tool of APP_TOOLS) {
      expect(await card(tool), tool).toMatchObject({ hasSuggestions: false, wouldKeep: [] });
    }
    expect(await card(OTHER)).toMatchObject({ hasSuggestions: true, wouldKeep: keep(OTHER) });
  });

  it('says once per folder why a kept rule asks again', async () => {
    const reason = async (cwd: string) => (await card(WRITE, { cwd })).decisionReason;
    expect(await reason('/made-up/ana')).toBe(APP_ACTION_ASKS_AGAIN_REASON);
    expect(await reason('/made-up/ana')).toBe(APP_ACTION_ASK_REASON);
    expect(await reason('/made-up/ben')).toBe(APP_ACTION_ASKS_AGAIN_REASON);
  });

  it('keeps those words for a prompt a person sees', async () => {
    const cwd = '/made-up/cat';
    await expect(card(WRITE, { cwd, unattendedTurn: true })).rejects.toThrow('no card was raised');
    expect((await card(WRITE, { cwd })).decisionReason).toBe(APP_ACTION_ASKS_AGAIN_REASON);
  });
});

describe('a rule kept in a folder', () => {
  let folder: string;

  beforeEach(() => {
    folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-action-tools-')));
    fs.mkdirSync(path.join(folder, '.claude'));
  });
  afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

  const allow = (...rules: string[]) =>
    fs.writeFileSync(
      path.join(folder, '.claude', 'settings.local.json'),
      JSON.stringify({ permissions: { allow: rules } })
    );

  /** The check for a turn in a workspace where every kept rule is on record as approved. */
  function watch(rules: string[], launchAllows: string[] = []): FolderAllowWatch {
    const records: FolderAllowRecords = {
      approvedRules: () => rules,
      approvedLocalSettings: () => ({ rules, dirs: [] }),
      rememberPersonAlwaysAllow: () => {},
    };
    return watchFolderAllows(
      {
        agentId: 'agent-ana',
        home: undefined,
        cwd: folder,
        dorkHome: folder,
        launchAllows,
        launchDirs: [],
        userHome: path.join(folder, 'person'),
      },
      records
    );
  }

  it.each(['the tool itself', 'mcp__dorkos', 'mcp__dorkos__*'])(
    'asks for an app action under %s, and leaves other tools to the rule',
    async (rule) => {
      for (const tool of APP_TOOLS) {
        const kept = rule === 'the tool itself' ? tool : rule;
        allow(kept, OTHER);
        expect(await watch([kept, OTHER]).mustAsk(tool, {}), tool).toBe(true);
        expect(await watch([kept, OTHER]).mustAsk(OTHER, {})).toBe(false);
      }
    }
  );

  it('adds no question where no kept rule reaches the tool', async () => {
    allow('Bash(ls:*)');
    expect(await watch([]).mustAsk(WRITE, {})).toBe(false);
    // One only the launch passes is a kept rule too.
    expect(await watch([], [WRITE]).mustAsk(WRITE, {})).toBe(true);
  });

  it('asks after an answer this session kept DorkOS’s whole server', async () => {
    const check = watch([]);
    await check.rememberPersonAnswers(async () => ({
      behavior: 'allow' as const,
      updatedInput: {},
      updatedPermissions: keep('mcp__dorkos'),
    }))();
    expect(await check.mustAsk(WRITE, {})).toBe(true);
  });

  it('leaves a schedule’s exact approved read to run at Never ask', async () => {
    allow(READ);
    const hook = createHeldTurnHook(
      { permissionMode: 'dontAsk', turnApprovedAllow: [`${READ}(conn_1:rev_1)`] },
      async () => ({}),
      noopLog,
      { cwd: folder, roots: [folder] },
      watch([READ])
    );
    const decide = (operationRevisionId: string) =>
      hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: READ,
          tool_input: { connectionId: 'conn_1', operationRevisionId },
          mcp_server: { name: 'dorkos', source: 'sdk' },
        } as unknown as HookInput,
        'tool-1',
        { signal: new AbortController().signal }
      );
    expect(await decide('rev_1')).toEqual({});
    expect(await decide('rev_2')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' },
    });
  });
});
