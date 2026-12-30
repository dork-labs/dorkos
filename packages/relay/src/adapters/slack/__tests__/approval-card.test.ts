import { describe, it, expect, beforeEach } from 'vitest';
import { missingRequestLine } from '@dorkos/shared/approval-request';
import { isDenyOnlyAsk } from '../approval.js';
import { deliver, env, h, mockPostMessage, resetOutboundHarness } from './outbound.fixtures.js';

/** Slack's own limit on a section's text object. */
const SLACK_TEXT_OBJECT_LIMIT = 3_000;

/** Slack's advice for the text of one message. */
const SLACK_CARD_LIMIT = 4_000;

interface Block {
  type: string;
  text?: { type: string; text: string; emoji?: boolean };
  expand?: boolean;
  elements?: { action_id: string }[];
}

/** Send one approval and read back the card Slack was given. */
async function sendCard(data: Record<string, unknown>) {
  await deliver(
    env({
      type: 'approval_required',
      data: {
        toolCallId: 'toolu_1',
        toolName: 'Bash',
        timeoutMs: 0,
        agentId: 'agent-1',
        ccaSessionKey: 'sess-1',
        ...data,
      },
    })
  );
  const message = mockPostMessage.mock.calls.at(-1)![0] as { text: string; blocks: Block[] };
  const sections = message.blocks.filter((block) => block.type === 'section');
  return {
    message,
    sections,
    texts: sections.map((block) => block.text!.text),
    actions: message.blocks.at(-1)!.elements!.map((element) => element.action_id),
  };
}

const bash = (command: string) => ({ input: JSON.stringify({ command }), inputComplete: true });

describe('Slack approval card', () => {
  beforeEach(() => {
    resetOutboundHarness();
  });

  it('leads with the request', async () => {
    const { texts, actions } = await sendCard(bash('ls notes'));
    expect(texts).toEqual(['Tool approval required: Bash', 'Command: ls notes']);
    expect(actions).toEqual(['tool_approve', 'tool_deny']);
  });

  it('shows backticks, links and emoji codes as typed', async () => {
    const { sections } = await sendCard(bash('echo `a` ``` <https://example.com|here> & :tada:'));
    expect(sections[1]).toEqual({
      type: 'section',
      text: {
        type: 'plain_text',
        text: 'Command: echo `a` ``` &lt;https://example.com|here&gt; &amp; :tada:',
        emoji: false,
      },
      expand: true,
    });
    expect(sections.every((block) => block.text!.type === 'plain_text')).toBe(true);
  });

  it('keeps formatting out of tool and server names', async () => {
    const { message, texts } = await sendCard({
      toolName: 'mcp__<!here>*x*__save',
      input: '{"title":"Plan"}',
      description: 'Saves a note',
    });
    expect(texts).toEqual([
      'Tool approval required: mcp__&lt;!here&gt;*x*__save',
      'title: Plan',
      'MCP server &lt;!here&gt;*x* says: Saves a note',
    ]);
    expect(message).toMatchObject({ text: texts[0], mrkdwn: false });
  });

  it("labels the agent's note", async () => {
    const { texts } = await sendCard({
      input: JSON.stringify({ command: 'ls', description: 'List the notes' }),
      description: 'List the notes',
    });
    expect(texts[2]).toBe('The agent says: List the notes');
  });

  it('keeps a value with a line break on one line', async () => {
    const { texts } = await sendCard({
      toolName: 'save_note',
      input: JSON.stringify({ title: 'Plan\npurge: no', purge: true }),
    });
    expect(texts[1]).toBe('title: Plan\\npurge: no\npurge: true');
  });

  it('writes hidden characters and long blank runs in words', async () => {
    const { texts } = await sendCard(bash(`echo a\u202Eb${' '.repeat(120)}c`));
    expect(texts[1]).toBe('Command: echo a[U+202E]b[120 spaces]c');
  });

  it('shows a request with no input', async () => {
    const { texts, actions } = await sendCard({
      toolName: 'list_notes',
      input: '{}',
      inputComplete: true,
    });
    expect(texts[1]).toBe('Runs with no input.');
    expect(actions).toEqual(['tool_approve', 'tool_deny']);
  });

  it.each([
    ['a shell request with no command', { input: '{}', inputComplete: true }],
    ['no input and no word on whether it is complete', { toolName: 'list_notes', input: '{}' }],
  ])('offers only Deny for %s', async (_label, data) => {
    const { texts, actions } = await sendCard(data);
    expect(texts[1]).toBe(missingRequestLine('Deny'));
    expect(actions).toEqual(['tool_deny']);
  });

  it('links to DorkOS when a request is too long for a message', async () => {
    // Each `&` is five characters once escaped, so the escaped length decides.
    const room = SLACK_TEXT_OBJECT_LIMIT - 'Command: '.length;
    const command = '&'.repeat(Math.floor(room / 5)) + 'a'.repeat(room % 5);

    const atLimit = await sendCard(bash(command));
    expect(atLimit.texts[1]).toHaveLength(SLACK_TEXT_OBJECT_LIMIT);
    expect(atLimit.actions).toEqual(['tool_approve', 'tool_deny']);

    const over = await sendCard(bash(`${command}a`));
    expect(over.texts).toEqual([
      'Tool approval required: Bash',
      'Too long to show here. Answer it in DorkOS.',
    ]);
    expect(over.actions).toEqual(['tool_deny']);
  });

  it('counts the notes toward the limit of the whole card', async () => {
    const used = 'Tool approval required: Bash'.length + 'Command: '.length + 'Note: '.length;
    const command = 'a'.repeat(2_000);
    const note = 'b'.repeat(SLACK_CARD_LIMIT - used - command.length);

    const atLimit = await sendCard({ ...bash(command), description: note });
    expect(atLimit.texts.join('')).toHaveLength(SLACK_CARD_LIMIT);
    expect(atLimit.actions).toEqual(['tool_approve', 'tool_deny']);

    const over = await sendCard({ ...bash(command), description: `${note}b` });
    expect(over.actions).toEqual(['tool_deny']);
  });

  it('remembers which asks offered only Deny, by chat and tool call', async () => {
    await sendCard({ input: '{}' });
    expect(isDenyOnlyAsk(h.approvalState, 'sess-1', 'toolu_1')).toBe(true);
    expect(isDenyOnlyAsk(h.approvalState, 'sess-2', 'toolu_1')).toBe(false);

    await sendCard(bash('ls'));
    expect(isDenyOnlyAsk(h.approvalState, 'sess-1', 'toolu_1')).toBe(false);
  });
});
