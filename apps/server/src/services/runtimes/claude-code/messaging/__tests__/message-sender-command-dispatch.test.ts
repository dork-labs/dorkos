import { isolatedRequiredLaunchOwner } from './required-launch-fixture.js';
/**
 * DOR-107 — slash-command dispatch.
 *
 * The CLI only parses a slash command when `/` starts the prompt, so
 * executeSdkQuery must skip the additional-context prepend for known commands
 * and pass the content through bare. Plain turns prepend the rendered bag from
 * `messageOpts.additionalContext` (ADR-0273).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  executeSdkQuery,
  detectSlashCommandName,
  type MessageSenderOpts,
} from '../message-sender.js';
import type { AgentSession } from '../../agent-types.js';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { throughTestSeam } from '../../../../../__tests__/setup/turn-rules-wiring.js';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';

const requiredLaunches = isolatedRequiredLaunchOwner();

const { mockRenderContextEntry } = vi.hoisted(() => ({
  // Stand in for the real formatter: render each entry as `<kind>mock</kind>`
  // so prepend behavior is observable without coupling to exact formatting.
  mockRenderContextEntry: vi.fn((entry: { kind: string }) => `<${entry.kind}>mock</${entry.kind}>`),
}));

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: vi.fn(),
}));
vi.mock('../context-builder.js', () => ({
  buildSystemPromptAppend: vi
    .fn()
    .mockResolvedValue({ text: '<env>mock</env>', stable: '<env>mock</env>' }),
  renderContextEntry: mockRenderContextEntry,
}));

/** A one-entry git_status bag used to exercise the prepend path. */
const GIT_BAG: AdditionalContext = [
  { kind: 'git_status', scope: 'per-turn', data: { isRepo: true, branch: 'main', clean: true } },
];
vi.mock('../../../../../lib/boundary.js', () => ({
  validateBoundary: vi.fn().mockResolvedValue('/mock/project'),
  validateBoundaryOrDorkHome: vi.fn().mockResolvedValue('/mock/project'),
}));
vi.mock('../../../../../lib/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('@dorkos/shared/manifest', () => ({
  readManifest: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../relay/relay-state.js', () => ({
  isRelayEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../tasks/task-state.js', () => ({
  isTasksEnabled: vi.fn().mockReturnValue(false),
}));
vi.mock('../../../../core/config-manager.js', () => ({
  configManager: {
    get: vi.fn().mockReturnValue(undefined),
  },
}));

function makeSession(sdkSessionId = 'sdk-1'): AgentSession {
  return {
    sdkSessionId,
    lastActivity: Date.now(),
    permissionMode: 'default',
    hasStarted: false,
    pendingInteractions: new Map(),
    eventQueue: [],
  };
}

function makeOpts(overrides: Partial<MessageSenderOpts> = {}): MessageSenderOpts {
  return {
    cwd: '/mock/project',
    requiredLaunches,
    onSdkSessionRebind: async () => {},
    ...overrides,
  };
}

/**
 * Run executeSdkQuery against an empty SDK stream and return the user-message
 * content that was handed to the SDK's prompt input.
 *
 * @param content - The user message text.
 * @param opts - Runtime dependencies.
 * @param messageOpts - Optional per-turn opts carrying the additional-context bag.
 */
async function dispatchAndCapturePrompt(
  content: string,
  opts: MessageSenderOpts,
  messageOpts?: MessageOpts
): Promise<string> {
  return (await dispatchAndCaptureMessage(content, opts, messageOpts)).message.content;
}

/** How many chats the runs below have used. */
let chats = 0;

/**
 * The same run, returning the whole first SDK user message (its `origin` included). Sent as the
 * registry sends it: the turn's marks recorded, then its rules object held. Each run is its own
 * chat, so one case's marks never reach the next. `noRules` sends it with no rules object held.
 */
async function dispatchAndCaptureMessage(
  content: string,
  opts: MessageSenderOpts,
  messageOpts?: MessageOpts,
  noRules = false
): Promise<{ message: { content: string }; origin?: unknown }> {
  let capturedPrompt: AsyncGenerator<{ message: { content: string } }> | undefined;

  vi.mocked(query).mockImplementation((args) => {
    capturedPrompt = args.prompt as typeof capturedPrompt;
    return {
      [Symbol.asyncIterator]: async function* () {}, // empty SDK stream
    } as unknown as ReturnType<typeof query>;
  });

  const events = [];
  const bare = {
    type: 'claude-code',
    sendMessage: (sessionId: string, words: string, sent?: MessageOpts) =>
      executeSdkQuery(
        sessionId,
        words,
        // The runtime names the send's run on its session, as every gate reads it.
        { ...makeSession(sessionId), turnRunId: sent?.runId },
        opts,
        sent
      ),
  } as unknown as AgentRuntime;
  const runtime = noRules ? bare : recordTurnLevels(throughTestSeam(bare), () => undefined);
  chats += 1;
  for await (const event of runtime.sendMessage(`chat-${chats}`, content, messageOpts)) {
    events.push(event);
  }

  const first = await capturedPrompt![Symbol.asyncIterator]().next();
  return first.value as { message: { content: string }; origin?: unknown };
}

describe('detectSlashCommandName', () => {
  it.each([
    ['/compact', 'compact'],
    ['/compact focus on the API changes', 'compact'],
    ['/git:commit', 'git:commit'],
    ['/chat:session-switch-test extra args', 'chat:session-switch-test'],
    ['  /compact', 'compact'],
    ['/compact\nwith a second line', 'compact'],
    ['/mcp__server__prompt', 'mcp__server__prompt'],
  ])('detects %j as command %j', (content, expected) => {
    expect(detectSlashCommandName(content)).toBe(expected);
  });

  it.each([
    ['/etc/hosts is broken'],
    ['run /compact please'],
    ['hello world'],
    ['/'],
    ['/ spaced out'],
    [''],
  ])('treats %j as plain text', (content) => {
    expect(detectSlashCommandName(content)).toBeNull();
  });
});

describe('executeSdkQuery command dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes a known command through bare, without prepending the context bag', async () => {
    const prompt = await dispatchAndCapturePrompt(
      '/compact',
      makeOpts({ getKnownCommands: vi.fn().mockResolvedValue(['/compact', '/clear']) }),
      { additionalContext: GIT_BAG }
    );

    expect(prompt).toBe('/compact');
    expect(mockRenderContextEntry).not.toHaveBeenCalled();
  });

  it.each([
    [
      'keeps its arguments',
      '/compact focus on the API changes',
      ['/compact'],
      '/compact focus on the API changes',
    ],
    ['is trimmed so the CLI sees a leading slash', '  /compact  ', ['/compact'], '/compact'],
    [
      'is enriched when its name is not a known command',
      '/compact',
      ['/other'],
      '<git_status>mock</git_status>\n\n/compact',
    ],
    ['passes through bare when the SDK cache is cold (null)', '/compact', null, '/compact'],
  ])('a command-shaped message %s', async (_case, content, known, expected) => {
    const prompt = await dispatchAndCapturePrompt(
      content,
      makeOpts({ getKnownCommands: vi.fn().mockResolvedValue(known) }),
      { additionalContext: GIT_BAG, asTyped: true }
    );

    expect(prompt).toBe(expected);
  });

  it('enriches multi-segment paths that merely start with a slash', async () => {
    const getKnownCommands = vi.fn().mockResolvedValue(null);
    const prompt = await dispatchAndCapturePrompt(
      '/etc/hosts is broken',
      makeOpts({ getKnownCommands }),
      { additionalContext: GIT_BAG, asTyped: true }
    );

    expect(prompt).toBe('<git_status>mock</git_status>\n\n/etc/hosts is broken');
    expect(getKnownCommands).not.toHaveBeenCalled();
  });

  it('enriches commands when no getKnownCommands resolver is provided', async () => {
    const prompt = await dispatchAndCapturePrompt('/compact', makeOpts(), {
      additionalContext: GIT_BAG,
    });

    expect(prompt).toBe('<git_status>mock</git_status>\n\n/compact');
  });

  it('enriches ordinary messages unchanged', async () => {
    const getKnownCommands = vi.fn().mockResolvedValue(['/compact']);
    const prompt = await dispatchAndCapturePrompt('hello world', makeOpts({ getKnownCommands }), {
      additionalContext: GIT_BAG,
    });

    expect(prompt).toBe('<git_status>mock</git_status>\n\nhello world');
    expect(getKnownCommands).not.toHaveBeenCalled();
  });

  it('leaves content pristine on a plain turn with no additional context', async () => {
    const prompt = await dispatchAndCapturePrompt('hello world', makeOpts());
    expect(prompt).toBe('hello world');
  });

  it('prepends multiple rendered entries joined by a blank line', async () => {
    const prompt = await dispatchAndCapturePrompt('hello world', makeOpts(), {
      additionalContext: [
        { kind: 'git_status', scope: 'per-turn', data: { isRepo: true } },
        { kind: 'queue_note', scope: 'per-turn', data: { composedDuringPrevTurn: true } },
      ],
    });

    expect(prompt).toBe(
      '<git_status>mock</git_status>\n\n<queue_note>mock</queue_note>\n\nhello world'
    );
  });
});

describe('executeSdkQuery: how a message’s words are read', () => {
  const room = { roomId: 'room-a', authorId: 'seat-1', turnId: 't1' };
  const MARKED = { carriedMarks: { outsider: true } } as const;

  // Who sent them is decided before the runtime (`message-words-by-sender.test.ts`).
  it.each<[string, MessageOpts, boolean]>([
    ['sent as typed', { asTyped: true }, true],
    ['sent as typed, in a room', { asTyped: true, roomTurn: room }, true],
    ['sent as typed, in a marked turn', { asTyped: true, ...MARKED }, true],
    ['sent with nothing said', { turnStarter: 'person' }, false],
    ['somebody else in a room', { roomTurn: { ...room, untrustedText: true } }, false],
  ])('%s', async (_who, sender, asTyped) => {
    const known = makeOpts({ getKnownCommands: vi.fn().mockResolvedValue(['/echo']) });
    for (const [words, marked] of [
      ['see @notes.md', 'see \u200B@notes.md'],
      ['/echo @notes.md', '/echo \u200B@\u200Bnotes.md'],
      ['/echo docs/a.md', '/echo \u200Bdocs\u200B/\u200Ba.md'],
    ] as const) {
      const read = asTyped ? words : marked;
      // Somebody else's room post has its leading `/` read as words too (DOR-2955).
      const sent = await dispatchAndCapturePrompt(words, known, sender);
      expect(sent.replace(/^\u200B/, '')).toBe(read);
    }
  });

  it('goes as words only when the turn has no rules', async () => {
    const typed = { asTyped: true } as const;
    const sent = await dispatchAndCaptureMessage('see @notes.md', makeOpts(), typed, true);
    expect(sent.message.content).toBe('see \u200B@notes.md');
  });
});

/** Drive executeSdkQuery against a mocked SDK stream that yields the given messages. */
async function runWithSdkStream(
  messages: Array<Record<string, unknown>>,
  opts: MessageSenderOpts
): Promise<void> {
  vi.mocked(query).mockImplementation(
    () =>
      ({
        [Symbol.asyncIterator]: async function* () {
          for (const m of messages) yield m;
        },
      }) as unknown as ReturnType<typeof query>
  );
  for await (const _event of executeSdkQuery('s1', 'hi', makeSession(), opts)) {
    // drain
  }
}

describe('executeSdkQuery — commands_changed (DOR-108)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replaces the command cache via onCommandsChanged on a mid-session push', async () => {
    const onCommandsChanged = vi.fn();
    await runWithSdkStream(
      [
        {
          type: 'system',
          subtype: 'commands_changed',
          commands: [
            { name: '/usage', description: 'Show usage', argumentHint: '', aliases: ['cost'] },
            { name: '/new', description: 'New cmd', argumentHint: '' },
          ],
        },
      ],
      makeOpts({ onCommandsChanged })
    );

    expect(onCommandsChanged).toHaveBeenCalledTimes(1);
    const arg = onCommandsChanged.mock.calls[0][0] as Array<{ name: string; aliases?: string[] }>;
    expect(arg.map((c) => c.name)).toEqual(['/usage', '/new']);
    expect(arg[0].aliases).toEqual(['cost']);
    expect(arg[1].aliases).toBeUndefined();
  });

  it('does not call onCommandsChanged when no commands_changed message arrives', async () => {
    const onCommandsChanged = vi.fn();
    await runWithSdkStream(
      [{ type: 'system', subtype: 'status', status: 'requesting' }],
      makeOpts({ onCommandsChanged })
    );

    expect(onCommandsChanged).not.toHaveBeenCalled();
  });
});

// Security's ruling (2026-12-23): the first SDK message a turn sends is labelled with `origin`
// when its words are not the owner's, decided inside `resolveLaunch` (`message-origin.ts`).
describe('executeSdkQuery — the origin on a turn’s first message', () => {
  const OUTSIDE = { kind: 'channel', server: 'dorkos' };
  const room = { roomId: 'room-a', authorId: 'seat-1', turnId: 't1' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each<[string, MessageOpts]>([
    [
      'a Telegram stranger’s message',
      { turnStarter: 'telegram', permissionCeiling: 'runtime-default' },
    ],
    ['a turn carrying a mark from earlier work', { carriedMarks: { outsider: true } }],
    ['a room post somebody else wrote', { roomTurn: { ...room, untrustedText: true } }],
    ['a mini app’s message or a watcher’s wake', { wordsFrom: 'outside' }],
  ])('labels %s', async (_name, messageOpts) => {
    const sent = await dispatchAndCaptureMessage('hello', makeOpts(), messageOpts);
    expect(sent.origin).toEqual(OUTSIDE);
  });

  it.each<[string, MessageOpts | undefined]>([
    ['the owner’s typed message', { turnStarter: 'person' }],
    ['an approver’s own Telegram chat', { turnStarter: 'telegram' }],
    ['our agent’s chat_send on an unmarked turn', { turnStarter: 'agent-message' }],
    ['the owner’s room post', { roomTurn: room }],
    [
      'a continuation of a held chat',
      { permissionCeiling: 'runtime-default', continuationHold: true },
    ],
  ])('leaves %s unlabelled', async (_name, messageOpts) => {
    const sent = await dispatchAndCaptureMessage('hello', makeOpts(), messageOpts);
    expect(sent).not.toHaveProperty('origin');
  });
});
