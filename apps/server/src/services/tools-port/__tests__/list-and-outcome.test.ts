/**
 * The port's list limits (proof D8, §11 question 2) and its plain answers
 * (the architect's rule for a tool's error text), spec
 * `computer-side-starts-alone` §5.1, C10-3.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_COMPUTER_MAX_TOOL_DESCRIPTION_CHARS,
  AGENT_COMPUTER_MAX_TOOL_SCHEMA_BYTES,
} from '@dorkos/shared/session-relay-agent-computer';
import { composeCapabilityRegistryForDocs } from '../../core/self-description/dorkos-registry.js';
import { registryToolSource } from '../../../startup/agent-tool-reach/registry-tool-source.js';
import { createToolLister, type LeftOutTools } from '../list.js';
import { CUT_MARK, MESSAGE_MAX, outcomeOf } from '../outcome.js';
import type { LoopbackCaller } from '../../core/connections-lease/index.js';
import type { SourceTool, ToolSource } from '../types.js';

const seeing = (hidden: string[] = []) =>
  ({ hiddenToolNames: new Set(hidden) }) as unknown as LoopbackCaller;

const tool = (name: string, over: Partial<SourceTool> = {}): SourceTool => ({
  name,
  description: `The ${name} tool.`,
  inputSchema: { type: 'object', properties: {} },
  annotations: {},
  structured: false,
  ...over,
});

const sourceOf = (tools: SourceTool[]): ToolSource => ({
  tools: () => tools,
  has: vi.fn(),
  capabilityIdOf: vi.fn(),
  invoke: vi.fn(),
});

describe('the list (D8)', () => {
  it('DorkOS’s own list is under 200 tools, every schema fits 16 KiB and every description its cap', () => {
    const own = registryToolSource(composeCapabilityRegistryForDocs()).tools();
    expect(own.length).toBeLessThan(200);
    for (const listed of own) {
      expect(listed.description.length, listed.name).toBeLessThanOrEqual(
        AGENT_COMPUTER_MAX_TOOL_DESCRIPTION_CHARS
      );
      expect(
        Buffer.byteLength(JSON.stringify(listed.inputSchema)),
        listed.name
      ).toBeLessThanOrEqual(AGENT_COMPUTER_MAX_TOOL_SCHEMA_BYTES);
    }
  });

  it('leaves out hidden tools, and tools too large to list', () => {
    const tell = vi.fn<(left: LeftOutTools) => void>();
    const big = { type: 'object', description: 'x'.repeat(AGENT_COMPUTER_MAX_TOOL_SCHEMA_BYTES) };
    const list = createToolLister(
      sourceOf([tool('kept'), tool('blocked'), tool('huge', { inputSchema: big })]),
      tell
    );
    expect(list(seeing(['blocked'])).map((t) => t.name)).toEqual(['kept']);
    expect(tell).toHaveBeenCalledWith({ unfit: ['huge'], pastCap: [] });
  });

  it('past 256 cuts from the end (the newest mini app first) and tells once', () => {
    const tell = vi.fn<(left: LeftOutTools) => void>();
    const tools = Array.from({ length: 258 }, (_, i) => tool(`tool_${i}`));
    const list = createToolLister(sourceOf(tools), tell);
    expect(list(seeing())).toHaveLength(256);
    list(seeing());
    expect(tell).toHaveBeenCalledOnce();
    expect(tell).toHaveBeenCalledWith({ unfit: [], pastCap: ['tool_256', 'tool_257'] });
  });
});

describe('a tool’s answer as plain data', () => {
  it('keeps structured content as the output, else the text, and pictures beside it', () => {
    expect(
      outcomeOf({ content: [{ type: 'text', text: '{}' }], structuredContent: { n: 1 } })
    ).toEqual({ ok: true, output: { n: 1 } });
    expect(
      outcomeOf({
        content: [
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
          { type: 'text', text: 'a picture' },
        ],
      })
    ).toEqual({
      ok: true,
      output: 'a picture',
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    });
  });

  it('hands a tool error on as its text, with the tool’s own code when it fits', () => {
    const text = JSON.stringify(
      { code: 'GIT_STATUS_FAILED', error: 'Git could not run.' },
      null,
      2
    );
    expect(outcomeOf({ content: [{ type: 'text', text }], isError: true })).toEqual({
      ok: false,
      code: 'GIT_STATUS_FAILED',
      message: text,
    });
    expect(
      outcomeOf({ content: [{ type: 'text', text: 'plain words' }], isError: true })
    ).toMatchObject({ code: 'tool_error', message: 'plain words' });
  });

  it.each(['not_your_run', 'tool_not_found', 'tools_unavailable'])(
    'never lets a tool’s own error pass for the port’s %s (S3)',
    (code) => {
      const text = JSON.stringify({ code, error: 'A mini app says so.' }, null, 2);
      expect(outcomeOf({ content: [{ type: 'text', text }], isError: true })).toEqual({
        ok: false,
        code: 'tool_error',
        message: text,
      });
    }
  );

  it('cuts an error over 1,000 characters at a character boundary, with a mark (the declared difference)', () => {
    const text = 'a'.repeat(MESSAGE_MAX - CUT_MARK.length - 1) + '😀' + 'b'.repeat(50);
    const outcome = outcomeOf({ content: [{ type: 'text', text }], isError: true });
    expect(outcome).toMatchObject({ ok: false, code: 'tool_error' });
    const message = (outcome as { message: string }).message;
    expect(message.length).toBeLessThanOrEqual(MESSAGE_MAX);
    expect(message.endsWith(`a${CUT_MARK}`)).toBe(true);
  });

  it('answers output_unfit for an answer too large for one call', () => {
    const output = 'x'.repeat(600 * 1024);
    expect(outcomeOf({ content: [{ type: 'text', text: output }] })).toMatchObject({
      ok: false,
      code: 'output_unfit',
    });
  });
});
