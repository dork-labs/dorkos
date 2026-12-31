import { describe, expect, it } from 'vitest';
import {
  approvalRequestParts,
  canAllowRequest,
  describeApprovalRequest,
  requestNoteLabel,
  requestNotes,
  splitRequestText,
  writeApprovalRequest,
} from '../approval-request.js';

const describeInput = (toolName: string, input: unknown, inputComplete?: boolean) =>
  describeApprovalRequest({
    toolName,
    input: typeof input === 'string' ? input : JSON.stringify(input),
    ...(inputComplete !== undefined ? { inputComplete } : {}),
  });

describe('describeApprovalRequest', () => {
  it('leads with the request', () => {
    const command = `echo ${'made-up '.repeat(600)}end`;
    expect(
      describeInput('Bash', { command, description: 'List the notes', timeout: 5000 })
    ).toEqual({
      state: 'shown',
      lead: [{ name: 'Command', value: command }],
      fields: [
        { name: 'description', value: 'List the notes' },
        { name: 'timeout', value: '5000' },
      ],
    });
  });

  it('names every argument, nested ones and long lists included', () => {
    const tags = Array.from({ length: 40 }, (_, i) => `tag-${i}`);
    const described = describeInput('mcp__notes__save', { note: { deep: { value: 'end' } }, tags });
    const text = JSON.stringify(described);
    expect(text).toContain('end');
    expect(text).toContain('tag-39');
  });

  it('puts a site first, with or without a command', () => {
    const site = { name: 'Site', value: 'example.com' };
    expect(describeInput('Shell', { site: 'example.com' })).toMatchObject({ lead: [site] });
    expect(
      describeInput('Shell', { command: 'curl example.com', site: 'example.com' })
    ).toMatchObject({ lead: [site, { name: 'Command', value: 'curl example.com' }] });
  });

  it('keeps text that is not JSON as it came', () => {
    expect(describeInput('notes', 'plain words')).toEqual({ state: 'raw', text: 'plain words' });
  });

  it('shows a request with no input', () => {
    expect(describeInput('mcp__notes__list', {}, true)).toEqual({ state: 'no-input' });
  });

  it.each([
    ['no word on whether it is complete', 'mcp__notes__list', {}, undefined],
    ['a tool that takes input', 'Bash', {}, true],
    ['a tool that takes input, in another case', 'write', {}, true],
    ['no text', 'mcp__notes__list', '', true],
    ['a shell request with no command', 'bash', { patterns: ['ls *'] }, true],
    ['a shell request with a blank command', 'Shell', { command: ' \u200b ' }, true],
    ['an empty change list', 'ApplyPatch', { changes: [] }, true],
    ['null', 'mcp__notes__list', 'null', true],
  ])('has nothing to show for %s', (_name, tool, input, complete) => {
    const described = describeInput(tool, input, complete);
    expect(described).toEqual({ state: 'missing' });
    expect(canAllowRequest(described)).toBe(false);
  });
});

describe('splitRequestText', () => {
  it.each([
    ['a direction override', 'a\u202eb', 'U+202E'],
    ['a tag character', 'a\u{e0041}b', 'U+E0041'],
    ['a variation selector', 'a\ufe01b', 'U+FE01'],
    ['a line separator', 'a\u2028b', 'U+2028'],
    ['a no-break space', 'a\u00a0b', 'U+00A0'],
    ['a control character', 'a\u001bb', 'U+001B'],
    ['a bare carriage return', 'a\rb', 'U+000D'],
  ])('marks %s', (_name, text, mark) => {
    expect(splitRequestText(text)).toEqual([{ text: 'a' }, { mark }, { text: 'b' }]);
  });

  it('counts long blank runs and keeps short ones', () => {
    expect(splitRequestText(`a${' '.repeat(120)}b`)).toEqual([
      { text: 'a' },
      { mark: '120 spaces' },
      { text: 'b' },
    ]);
    expect(splitRequestText(`a\n${' \n'.repeat(38)}b`)).toEqual([
      { text: 'a\n' },
      { mark: '38 blank lines' },
      { text: '\nb' },
    ]);
    expect(splitRequestText('a\n\n  b')).toEqual([{ text: 'a\n\n  b' }]);
    // A line of hidden characters is no blank line: each one is marked.
    const marks = splitRequestText('a\n\u200b\n\u200b\n\u200b\nb').filter((part) => 'mark' in part);
    expect(marks).toEqual(Array(3).fill({ mark: 'U+200B' }));
  });
});

describe('writeApprovalRequest', () => {
  it('keeps a value on its own line', () => {
    const text = writeApprovalRequest(
      describeInput('mcp__notes__remove', { name: 'notes\npurge: no', purge: true })
    );
    expect(text).toBe('name: notes\\npurge: no\npurge: true');
  });

  it('writes marks as words', () => {
    expect(writeApprovalRequest(describeInput('Bash', { command: 'a\u202eb' }))).toBe(
      'Command: a[U+202E]b'
    );
  });
});

describe('requestNotes', () => {
  const labels = (source: Parameters<typeof requestNotes>[0]) =>
    requestNotes(source).map((note) => `${requestNoteLabel(note)} ${note.text}`);

  it('labels the agent\u2019s note', () => {
    const input = JSON.stringify({ command: 'ls', description: 'List notes' });
    expect(labels({ toolName: 'Bash', input, description: 'List notes' })).toEqual([
      'The agent says: List notes',
    ]);
    expect(labels({ toolName: 'Shell', input: '{}', decisionReason: 'To check' })).toEqual([
      'The agent says: To check',
    ]);
  });

  it('labels a server\u2019s words, and words it can\u2019t place', () => {
    const description = 'Saves a note';
    expect(labels({ toolName: 'mcp__notes__save', input: '{}', description })).toEqual([
      'MCP server notes says: Saves a note',
    ]);
    expect(labels({ toolName: 'Write', input: '{}', description })).toEqual(['Note: Saves a note']);
  });
});

describe('approvalRequestParts', () => {
  it('says the agent\u2019s description once', () => {
    const input = JSON.stringify({ command: 'ls', description: 'List notes', timeout: 5 });
    const parts = approvalRequestParts({ toolName: 'Bash', input, description: 'List notes' });
    expect(parts.request).toMatchObject({ fields: [{ name: 'timeout', value: '5' }] });
    expect(parts.notes).toEqual([{ from: 'agent', text: 'List notes' }]);
  });

  it('keeps a description that is not on the card as a note', () => {
    const input = JSON.stringify({ command: 'ls', description: 'List notes' });
    const parts = approvalRequestParts({ toolName: 'Bash', input });
    expect(parts.request).toMatchObject({ fields: [{ name: 'description', value: 'List notes' }] });
  });
});
