/**
 * `context.permissionAsked` (C9b-9, Security on #4762): the registry tells a handler a card
 * stood unless the settings plainly allowed the call. A permission that did not resolve
 * counts as a card, so nothing reads an unknown as allowed.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';

import { composeRegistry, type CapabilityHandlerContext } from '../index.js';
import { defineCapability } from '../capability-definition.js';

describe('permissionAsked', () => {
  it('is set when the call has no permission that resolved', async () => {
    const seen: CapabilityHandlerContext[] = [];
    const capability = defineCapability({
      id: 'testasked.act',
      title: 'Act',
      description: 'Records whether a card stood.',
      tier: 'act',
      area: null,
      areaNote: 'a test',
      input: z.object({}).passthrough(),
      output: z.unknown(),
      surfaces: {},
      invoke: async (_deps, _input, context) => void seen.push(context),
    });
    const registry = composeRegistry([{ name: 'testasked', capabilities: [capability] }], {
      logger: noopLogger,
    });
    await registry.invoke('testasked.act', {}, {});
    expect(seen[0]?.permissionAsked).toBe(true);
  });
});
