import { describe, it, expect } from 'vitest';
import { missingRequestLine } from '@dorkos/shared/approval-request';
import { TELEGRAM_HARD_LIMIT } from '../../../lib/payload-utils.js';
import { buildTelegramApprovalCard } from '../approval-card.js';

const build = (data: Record<string, unknown>) =>
  buildTelegramApprovalCard({
    toolCallId: 'toolu_1',
    toolName: 'Bash',
    input: '',
    timeoutMs: 0,
    ...data,
  });

const bash = (command: string) => ({ input: JSON.stringify({ command }), inputComplete: true });

const HEAD = '<b>Tool Approval Required</b>\n<code>Bash</code>\n\n';

describe('Telegram approval card', () => {
  it('leads with the request', () => {
    expect(build(bash('ls notes'))).toEqual({
      html: `${HEAD}<pre>Command: ls notes</pre>`,
      canApprove: true,
    });
  });

  it('shows backticks, links and tags as typed', () => {
    expect(build(bash('echo `a` <https://example.com|here> </pre> &amp;')).html).toBe(
      `${HEAD}<pre>Command: echo \`a\` &lt;https://example.com|here&gt; &lt;/pre&gt; &amp;amp;</pre>`
    );
  });

  it('keeps formatting out of tool and server names', () => {
    const { html } = build({
      toolName: 'mcp__</code><b>x__save',
      input: '{"title":"Plan"}',
      description: 'Saves a note',
    });
    expect(html).toContain('<code>mcp__&lt;/code&gt;&lt;b&gt;x__save</code>');
    expect(html).toContain('<code>MCP server &lt;/code&gt;&lt;b&gt;x says: Saves a note</code>');
  });

  it("labels the agent's note", () => {
    const { html } = build({
      input: JSON.stringify({ command: 'ls', description: 'List the notes' }),
      description: 'List the notes',
    });
    expect(html).toMatch(/<\/pre>\n<code>The agent says: List the notes<\/code>$/);
  });

  it('keeps a value with a line break on one line', () => {
    const { html } = build({
      toolName: 'save_note',
      input: JSON.stringify({ title: 'Plan\npurge: no', purge: true }),
    });
    expect(html).toContain('<pre>title: Plan\\npurge: no\npurge: true</pre>');
  });

  it('writes hidden characters and long blank runs in words', () => {
    const { html } = build(bash(`echo a\u202Eb${' '.repeat(120)}c`));
    expect(html).toContain('echo a[U+202E]b[120 spaces]c');
  });

  it('shows a request with no input', () => {
    const card = build({ toolName: 'list_notes', input: '{}', inputComplete: true });
    expect(card.html).toContain('<pre>Runs with no input.</pre>');
    expect(card.canApprove).toBe(true);
  });

  it.each([
    ['a shell request with no command', { input: '{}', inputComplete: true }],
    ['no input and no word on whether it is complete', { toolName: 'list_notes', input: '{}' }],
  ])('offers only Deny for %s', (_label, data) => {
    const card = build(data);
    expect(card.canApprove).toBe(false);
    expect(card.html).toContain(missingRequestLine('Deny'));
  });

  it('links to DorkOS when a request is too long for a message', () => {
    // Each `<` is four characters once escaped, so the escaped length decides.
    const room = TELEGRAM_HARD_LIMIT - `${HEAD}<pre>Command: </pre>`.length;
    const command = '<'.repeat(Math.floor(room / 4)) + 'a'.repeat(room % 4);

    const atLimit = build(bash(command));
    expect(atLimit.html).toHaveLength(TELEGRAM_HARD_LIMIT);
    expect(atLimit.canApprove).toBe(true);

    expect(build(bash(`${command}a`))).toEqual({
      html: `${HEAD}Too long to show here. Answer it in DorkOS.`,
      canApprove: false,
    });
  });

  it('stays within the limit when the tool name alone is too long', () => {
    const card = build({ toolName: '<'.repeat(5_000), input: '{"title":"Plan"}' });
    expect(card.canApprove).toBe(false);
    expect(card.html.length).toBeLessThanOrEqual(TELEGRAM_HARD_LIMIT);
  });
});
