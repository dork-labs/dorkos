/**
 * Home-only kit tools (spec `computer-side-starts-alone` §5.9): the handler
 * gets the home's live facts beside the plain kit context, and none of them
 * ever lands on that context.
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { KitCallContextSchema, type KitCallContext } from '@dorkos/shared/computer-kit';
import { defineKitHomeTool, type KitHomeExtras } from '../../capability-kit/capability-kit.js';
import type { CapabilityDeps } from '../capability-definition.js';
import type { CapabilityHandlerContext } from '../registry.js';
import { kitHomeDomain } from '../kit/kit-home-capabilities.js';

describe('a home-only kit tool', () => {
  it('reads the signal and the named agent as home extras, never on the kit context', async () => {
    let seen: { context: KitCallContext; home: KitHomeExtras } | undefined;
    const tool = defineKitHomeTool({
      id: 'kithome.look',
      title: 'Look',
      description: 'Look.',
      tier: 'observe',
      area: null,
      areaNote: 'test',
      input: z.object({}),
      output: z.unknown(),
      surfaces: {},
      run: async (_deps, _input, context, home) => {
        seen = { context, home };
        return { ok: true };
      },
    });
    const signal = new AbortController().signal;
    const capability = kitHomeDomain('kithome', [tool]).capabilities[0]!;
    const deps = { logger: { debug() {}, info() {}, warn() {}, error() {} } } as CapabilityDeps;
    const context = {
      sessionId: 's-1',
      signal,
      identity: {
        agentPath: '/agents/quill',
        displayName: 'Quill',
        createdAt: '',
        inactive: 'expired',
      },
    } as CapabilityHandlerContext;

    expect(await capability.invoke(deps, {}, context)).toEqual({ ok: true });
    expect(seen?.home).toEqual({ signal, agent: { name: 'Quill', folder: '/agents/quill' } });
    // An expired identity names no agent on the plain context, and nothing live is on it.
    expect(seen?.context).toEqual({ sessionId: 's-1', callerFacts: {} });
    expect(KitCallContextSchema.safeParse(seen?.context).success).toBe(true);
  });

  it('hands the sub-call door to the three seat tools that make inner calls, and no other', async () => {
    const doors: Record<string, boolean> = {};
    const toolFor = (id: `${string}.${string}`) =>
      defineKitHomeTool({
        id,
        title: id,
        description: id,
        tier: 'observe',
        area: null,
        areaNote: 'test',
        input: z.object({}),
        output: z.unknown(),
        surfaces: {},
        run: async (_deps, _input, _context, home) => {
          doors[id] = home.subCall !== undefined;
          return { ok: true };
        },
      });
    const ids = [
      'ui.control',
      'ui.state',
      'ui.read_canvas_document',
      'ui.screenshot',
      'diff.review',
    ] as const;
    const deps = { logger: { debug() {}, info() {}, warn() {}, error() {} } } as CapabilityDeps;
    const context = {
      sessionId: 's-1',
      subCall: async () => ({ ok: true, output: {} }),
    } as unknown as CapabilityHandlerContext;
    for (const capability of kitHomeDomain('kithome', ids.map(toolFor)).capabilities) {
      await capability.invoke(deps, {}, context);
    }
    expect(doors).toEqual({
      'ui.control': true,
      'ui.state': true,
      'ui.read_canvas_document': true,
      'ui.screenshot': false,
      'diff.review': false,
    });
  });
});
