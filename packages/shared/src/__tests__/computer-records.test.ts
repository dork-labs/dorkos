/**
 * Every computer record kind (spec `computer-side-starts-alone` §5.5, D11):
 * one sample of each parses and round-trips through JSON unchanged, and each
 * refuses a field it does not know and a string past its bound.
 */
import { describe, expect, it } from 'vitest';
import {
  COMPUTER_RECORD_KINDS,
  ComputerRecordSchema,
  shownSetupFile,
  type ComputerRecord,
  type ComputerRecordKind,
} from '../computer-records.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const AT = 1_764_547_200_000;
const LONG = 'x'.repeat(5_000);
const by = { actor: { kind: 'agent', agentId: AGENT }, at: AT } as const;

/** One sample per kind, and the path to a string field that has a bound. */
const samples: { [K in ComputerRecordKind]: [Extract<ComputerRecord, { kind: K }>, string[]] } = {
  background_work_registered: [
    {
      kind: 'background_work_registered',
      ...by,
      runId: RUN,
      backgroundWorkId: 'task_7',
      workKind: 'agent',
      label: 'Research helper',
      startedAt: AT,
      subagentSessionId: 'sub-1',
      toolUseId: 'toolu_1',
    },
    ['label'],
  ],
  tool_use: [
    {
      kind: 'tool_use',
      ...by,
      runId: RUN,
      chatId: 'chat-1',
      entry: {
        via: 'tool_call',
        runtime: 'codex',
        toolCallId: 'call-1',
        name: 'Read',
        input: '{"path":"notes.md"}',
        outcome: 'ok',
      },
    },
    ['entry', 'toolCallId'],
  ],
  activity: [
    {
      kind: 'activity',
      ...by,
      by: 'dorkos',
      category: 'config',
      eventType: 'config.project_settings_seen',
      summary: 'Demo agent read its project settings',
      metadata: { files: 2 },
    },
    ['summary'],
  ],
  full_action: [
    {
      kind: 'full_action',
      ...by,
      chatId: 'chat-1',
      actionId: 'workspace.create',
      did: 'made the workspace p/w1',
      limit: 'its repository settings failed the check',
    },
    ['did'],
  ],
  config_write: [
    {
      kind: 'config_write',
      actor: { kind: 'runtime', runtime: 'doe' },
      at: AT,
      subsystem: 'the Doe sign-in',
      section: 'runtimes',
      before: { doe: null },
      after: { doe: { signedIn: true } },
    },
    ['subsystem'],
  ],
  mcp_sign_in_evidence: [
    {
      kind: 'mcp_sign_in_evidence',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: AT,
      chatId: 'chat-1',
      serverNames: ['linear'],
    },
    ['chatId'],
  ],
  notice: [
    {
      kind: 'notice',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: AT,
      chatId: 'chat-1',
      notice: {
        notificationKind: 'account.limited',
        accountId: 'acct_1',
        window: 'seven_day',
        resetsAt: '2026-12-12T00:00:00.000Z',
        since: '2026-12-11T00:00:00.000Z',
      },
      escalate: false,
    },
    ['notice', 'accountId'],
  ],
  mark_raised: [
    {
      kind: 'mark_raised',
      ...by,
      chatId: 'chat-1',
      raised: { mark: 'outsider', source: { kind: 'connector', connectionId: 'conn-1' } },
    },
    ['chatId'],
  ],
  mark_refused: [
    { kind: 'mark_refused', ...by, runId: RUN, gate: 'unmarked-read', toolRef: 'WebFetch' },
    ['toolRef'],
  ],
  chat_renamed: [
    { kind: 'chat_renamed', ...by, runId: RUN, fromChatId: 'chat-1', toChatId: 'chat-2' },
    ['toChatId'],
  ],
  seat_failed: [
    {
      kind: 'seat_failed',
      ...by,
      chatId: 'chat-1',
      dispatchId: 'dispatch-1',
      entryId: 'entry-1',
      root: '/accounts/demo',
      inference: 'own-account',
      billing: 'subscription',
    },
    ['dispatchId'],
  ],
  beat_noted: [{ kind: 'beat_noted', ...by, chatId: 'chat-1' }, ['chatId']],
  chat_rekeyed: [
    {
      kind: 'chat_rekeyed',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: AT,
      fromChatId: 'chat-1',
      toChatId: 'chat-2',
      required: true,
    },
    ['toChatId'],
  ],
  relay_event: [
    {
      kind: 'relay_event',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      action: 'computer_relay.device.new',
      deviceRef: 'device-7',
    },
    ['deviceRef'],
  ],
  relay_action: [
    {
      kind: 'relay_action',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      action: 'relay.session.send',
      operation: 'execute',
      outcome: 'ok',
      line: 'message_sent',
      sessionRef: 'chat-7',
    },
    ['line'],
  ],
  chat_carried_over: [
    {
      kind: 'chat_carried_over',
      ...by,
      chatId: 'chat-7',
      toChatId: 'chat-8',
      fromAccountId: 'acct-a',
      toAccountId: 'acct-b',
      by: 'request',
      requestId: 'req-1',
    },
    ['toChatId'],
  ],
  launch_change: [
    {
      kind: 'launch_change',
      ...by,
      runId: RUN,
      chatId: 'chat-7',
      action: 'session.launch',
      outcome: 'refused',
      refusal: 'OTHER_AGENTS_FOLDER',
      sessionRef: 'chat-7',
      change: [{ field: 'cwd', after: `sha256:${'b'.repeat(32)}` }],
    },
    ['sessionRef'],
  ],
  project_config_seen: [
    {
      kind: 'project_config_seen',
      ...by,
      runId: RUN,
      activityKind: 'codex_project_config.loaded',
      folder: '/work/cedar',
      fileCount: 2,
      filesDigest: 'a'.repeat(64),
    },
    ['folder'],
  ],
  turn_held: [
    {
      kind: 'turn_held',
      actor: { kind: 'runtime', runtime: 'claude-code' },
      at: AT,
      via: 'message',
      chatId: 'chat-1',
      runId: RUN,
    },
    ['chatId'],
  ],
  held_turn: [
    {
      kind: 'held_turn',
      ...by,
      runId: RUN,
      chatId: 'chat-1',
      event: { kind: 'launched', heldBy: 'mark', folders: 3 },
    },
    ['chatId'],
  ],
  own_folder_changed: [
    {
      kind: 'own_folder_changed',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      chatId: 'chat-1',
      agentId: AGENT,
      found: 'in-turn',
      files: ['.mcp.json'],
      count: 1,
    },
    ['chatId'],
  ],
  package_hooks: [
    {
      kind: 'package_hooks',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      packageName: 'tide-kit',
      folder: '/work/cedar',
      count: 2,
      outcome: 'allowed',
    },
    ['folder'],
  ],
  full_load: [
    {
      kind: 'full_load',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      agentId: AGENT,
      actionId: 'repo-config.load',
      parts: ['repo-hooks', 'repo-allow'],
      folder: 'cedar',
    },
    ['folder'],
  ],
  codex_folder_nested: [
    { kind: 'codex_folder_nested', actor: { kind: 'runtime', runtime: 'dorkos' }, at: AT },
    [],
  ],
  runless_refusal: [
    {
      kind: 'runless_refusal',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      chatId: 'chat-1',
      gate: 'never-ask',
      toolRef: 'Bash',
      moreTimes: 2,
    },
    ['toolRef'],
  ],
  runless_rename: [
    {
      kind: 'runless_rename',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      fromChatId: 'chat-1',
      toChatId: 'chat-2',
      outside: true,
    },
    ['toChatId'],
  ],
  plugin_reloaded: [
    {
      kind: 'plugin_reloaded',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      chatId: 'chat-1',
      deferred: true,
      heldMs: 60_000,
      release: 'ceiling',
      contextTokens: 42_000,
      mcpServersAdded: 1,
      mcpServersRemoved: 0,
      lspToolChange: null,
    },
    ['chatId'],
  ],
  records_lost: [
    {
      kind: 'records_lost',
      actor: { kind: 'runtime', runtime: 'dorkos' },
      at: AT,
      count: 3,
      firstAt: AT,
      lastAt: AT,
    },
    ['firstAt'],
  ],
};

/** The sample with `path` set to `value`. */
function withField(sample: object, path: string[], value: unknown): unknown {
  const copy = structuredClone(sample) as Record<string, unknown>;
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string, unknown>;
  at[path.at(-1)!] = value;
  return copy;
}

const rows = Object.entries(samples) as Array<[ComputerRecordKind, [ComputerRecord, string[]]]>;

describe('every record kind', () => {
  it('has a sample here', () => {
    expect(Object.keys(samples).sort()).toEqual([...COMPUTER_RECORD_KINDS].sort());
  });

  it.each(rows)('%s parses and round-trips through JSON unchanged', (_kind, [sample]) => {
    const parsed = ComputerRecordSchema.parse(sample);
    expect(ComputerRecordSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(sample);
  });

  it.each(rows)('%s refuses a field it does not know', (_kind, [sample]) => {
    expect(ComputerRecordSchema.safeParse({ ...sample, bearer: 'x' }).success).toBe(false);
  });

  it.each(rows)('%s refuses a string past its bound', (_kind, [sample, path]) => {
    expect(ComputerRecordSchema.safeParse(withField(sample, path, LONG)).success).toBe(false);
  });
});

const notice = (payload: Record<string, unknown>) => ({
  kind: 'notice',
  actor: { kind: 'runtime', runtime: 'claude-code' },
  at: AT,
  notice: payload,
});

/** One payload per notice kind computer code raises. */
const notices: Array<[string, Record<string, unknown>]> = [
  [
    'account.limited',
    {
      notificationKind: 'account.limited',
      accountId: null,
      accountPath: '/accounts/demo',
      window: 'unknown',
      resetsAt: null,
      since: '2026-12-11T00:00:00.000Z',
    },
  ],
  [
    'account.reset',
    {
      notificationKind: 'account.reset',
      accountId: 'acct_1',
      resetsAt: null,
      resetConfirmedAt: '2026-12-11T00:00:00.000Z',
      pausedCount: 2,
    },
  ],
  [
    'agent.folder_rules_too_long',
    { notificationKind: 'agent.folder_rules_too_long', agentId: AGENT, hash: 'ab12' },
  ],
  [
    'shell.check_down',
    { notificationKind: 'shell.check_down', phase: 'down', since: AT, full: false },
  ],
  [
    'web.new_device',
    { notificationKind: 'web.new_device', deviceRef: 'dev_1', label: 'Safari on iPhone' },
  ],
];

describe('what a record may claim', () => {
  it('never names a person as its actor', () => {
    const [sample] = samples.beat_noted;
    const person = { ...sample, actor: { kind: 'person', accountId: 'acct-1' } };
    expect(ComputerRecordSchema.safeParse(person).success).toBe(false);
  });

  it.each([
    ['activity', 'by', 'person'],
    ['activity', 'actorType', 'user'],
    ['activity', 'actorLabel', 'You'],
    ['full_action', 'agentName', 'Someone'],
    ['full_action', 'agentPath', '/agents/other'],
    ['mcp_sign_in_evidence', 'cwd', '/agents/other'],
  ] as const)('a %s record carries no %s', (kind, field, value) => {
    const [sample] = samples[kind];
    expect(ComputerRecordSchema.safeParse({ ...sample, [field]: value }).success).toBe(false);
  });

  it.each(notices)('a %s notice parses with ids only', (_kind, payload) => {
    expect(ComputerRecordSchema.safeParse(notice(payload)).success).toBe(true);
  });

  it.each(notices)('a %s notice refuses an extra text field', (_kind, payload) => {
    const words = notice({ ...payload, title: 'Click here to keep your account' });
    expect(ComputerRecordSchema.safeParse(words).success).toBe(false);
  });

  it('a notice id refuses words', () => {
    const words = notice({
      notificationKind: 'web.new_device',
      deviceRef: 'Not you? Click',
      label: 'x',
    });
    expect(ComputerRecordSchema.safeParse(words).success).toBe(false);
  });

  it('a new device notice is a device and its label, or several since a time, never both', () => {
    const several = {
      notificationKind: 'web.new_device',
      severalSince: '2026-12-11T00:00:00.000Z',
    };
    expect(ComputerRecordSchema.safeParse(notice(several)).success).toBe(true);
    const both = { ...several, deviceRef: 'dev_1', label: 'Safari on iPhone' };
    expect(ComputerRecordSchema.safeParse(notice(both)).success).toBe(false);
  });

  it('raises only the notices computer code raises', () => {
    const other = notice({ notificationKind: 'ask.pending' });
    expect(ComputerRecordSchema.safeParse(other).success).toBe(false);
  });

  it.each([
    ['clear a room turn’s outside words', { mark: 'room_words', outside: false }],
    ['set a turn’s level', { mark: 'levels', level: 'full' }],
    ['count a teammate turn’s cost down', { mark: 'teammate_meter', costUsd: -1 }],
  ])('a mark record cannot %s', (_case, raised) => {
    const [sample] = samples.mark_raised;
    expect(ComputerRecordSchema.safeParse({ ...sample, raised }).success).toBe(false);
  });

  it.each([
    ['a gate that is not on the list', { gate: 'anything' }],
    ['a path for its tool', { toolRef: '/agents/demo/notes.md' }],
    ['a sentence for its tool', { toolRef: 'write the plan' }],
    ['the tool’s input', { input: '{}' }],
  ])('a mark refusal cannot carry %s', (_case, change) => {
    const [sample] = samples.mark_refused;
    expect(ComputerRecordSchema.safeParse({ ...sample, ...change }).success).toBe(false);
  });
});

describe('a launch change', () => {
  const [sample] = samples.launch_change;

  it('carries no raw path, no unknown field and no refusal on a launch that went ahead', () => {
    const parse = (value: unknown) => ComputerRecordSchema.safeParse(value).success;
    expect(parse(sample)).toBe(true);
    expect(parse(withField(sample, ['change'], [{ field: 'cwd', after: '/Users/ada/work' }]))).toBe(
      false
    );
    expect(parse(withField(sample, ['change'], [{ field: 'model', after: 'opus' }]))).toBe(false);
    expect(parse(withField(sample, ['outcome'], 'ok'))).toBe(false);
    const twice = [
      { field: 'cwd', after: 'a' },
      { field: 'cwd', after: 'b' },
    ];
    expect(parse(withField(sample, ['change'], twice))).toBe(false);
  });
});

describe('a changed setup file’s name', () => {
  it.each([
    ['.mcp.json', '.mcp.json'],
    ['.claude/skills/tides/SKILL.md', '.claude/skills/tides/SKILL.md'],
    ['.claude\\hooks\\a.sh', '.claude/hooks/a.sh'],
    ['.claude/a\u202Eb.md', undefined],
    ['.claude/x. Sign in again at tide.example/login', undefined],
    ['.claude/../notes.md', undefined],
    ['/etc/hosts', undefined],
    ['notes.md', undefined],
    [`.claude/${'x'.repeat(300)}`, undefined],
  ])('%j is shown as %j', (name, shown) => {
    expect(shownSetupFile(name)).toBe(shown);
  });
});
