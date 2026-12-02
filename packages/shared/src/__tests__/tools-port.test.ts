/**
 * The tools port's and the records' payloads (spec `computer-side-starts-alone`
 * D11): each parses with its schema and round-trips through JSON unchanged,
 * and the rules a schema carries refuse what they should.
 */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { ComputerRecordSchema } from '../computer-records.js';
import { AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES } from '../session-relay-agent-computer.js';
import {
  TOOLS_PORT_FEATURE_FIELDS,
  TOOLS_PORT_REFUSALS,
  toolsPortRefusal,
  ToolsPortContextSchema,
  ToolsPortOutcomeSchema,
  ToolsPortToolSchema,
} from '../tools-port.js';
import { isAgentComputerFeature } from '../wire/features.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const RUN = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const PNG = 'iVBORw0KGgo=';

const samples: Array<[string, z.ZodType, unknown]> = [
  ['a live call', ToolsPortContextSchema, { agentId: AGENT, sessionId: 's-1', runId: RUN }],
  [
    'a background call',
    ToolsPortContextSchema,
    { agentId: AGENT, sessionId: 's-1', runId: RUN, backgroundWorkId: 'task_7' },
  ],
  [
    'a listed tool',
    ToolsPortToolSchema,
    {
      name: 'tasks_list',
      description: 'List tasks.',
      inputSchema: { type: 'object', properties: {} },
      exposure: { alwaysLoad: true, searchHint: 'tasks', annotations: { readOnlyHint: true } },
    },
  ],
  [
    'an answer with a picture',
    ToolsPortOutcomeSchema,
    { ok: true, output: { w: 1 }, images: [{ mimeType: 'image/png', data: PNG }] },
  ],
  [
    'a refusal',
    ToolsPortOutcomeSchema,
    { ok: false, code: 'RUN_NOT_LIVE', message: 'That turn has ended.' },
  ],
  [
    'a registered background item',
    ComputerRecordSchema,
    {
      kind: 'background_work_registered',
      actor: { kind: 'agent', agentId: AGENT },
      at: 1_764_547_200_000,
      runId: RUN,
      backgroundWorkId: 'task_7',
      workKind: 'agent',
      label: 'Research helper',
      startedAt: 1_764_547_200_000,
      subagentSessionId: 'sub-1',
      toolUseId: 'toolu_1',
    },
  ],
];

describe('every payload parses and round-trips through JSON', () => {
  it.each(samples)('%s', (_name, schema, value) => {
    const parsed = schema.parse(value);
    expect(schema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(value);
  });
});

describe('the rules the schemas carry', () => {
  it('refuses a background call that does not name its run', () => {
    const ctx = { agentId: AGENT, sessionId: 's-1', backgroundWorkId: 'task_7' };
    expect(ToolsPortContextSchema.safeParse(ctx).success).toBe(false);
  });

  it('refuses anything beside the data, so no bearer or handle rides a context', () => {
    const ctx = { agentId: AGENT, sessionId: 's-1', bearer: 'x' };
    expect(ToolsPortContextSchema.safeParse(ctx).success).toBe(false);
  });

  it('keeps output and pictures together inside the one output bound', () => {
    const data = 'A'.repeat(AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES);
    const outcome = { ok: true, output: 'x', images: [{ mimeType: 'image/png', data }] };
    expect(ToolsPortOutcomeSchema.safeParse(outcome).success).toBe(false);
  });

  it('answers each of its own refusals as a tool outcome, with constant words', () => {
    for (const code of Object.keys(TOOLS_PORT_REFUSALS) as Array<
      keyof typeof TOOLS_PORT_REFUSALS
    >) {
      const outcome = ToolsPortOutcomeSchema.parse(toolsPortRefusal(code));
      expect(outcome).toEqual({ ok: false, code, message: TOOLS_PORT_REFUSALS[code] });
    }
  });

  it('names a known feature for each optional field, and every field is a real key', () => {
    const keys = {
      'tools.call.run': Object.keys(ToolsPortContextSchema.shape),
      'tools.list.exposure': Object.keys(ToolsPortToolSchema.shape),
      'tools.call.images': Object.keys(ToolsPortOutcomeSchema.options[0].shape),
    };
    for (const [feature, fields] of Object.entries(TOOLS_PORT_FEATURE_FIELDS)) {
      expect(isAgentComputerFeature(feature)).toBe(true);
      for (const field of fields) expect(keys[feature as keyof typeof keys]).toContain(field);
    }
  });
});
