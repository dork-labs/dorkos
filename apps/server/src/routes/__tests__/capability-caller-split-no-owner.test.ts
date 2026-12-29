/**
 * The side a request is on (`callerSplitFor`) while this DorkOS has no owner yet: the person at it
 * runs a held write on its path, as the hand route let them, and is asked with a card by id, where
 * there is no password to confirm with.
 *
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { RequestFacts } from '../../http/request-facts.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { callerSplitOf } from '../../services/core/capabilities/caller-split/side.js';
import { callerSplitFor } from '../capability-caller-split.js';

const HELD = { callerSplit: { person: 'held' } } as const;
const SHOWN = { callerSplit: { person: 'held-when-shown' } } as const;
const UNHELD = { callerSplit: { person: 'runs-on-path' } } as const;
/** What a request at this computer proves, with these headers. */
const facts = (headers: Record<string, string> = {}, agentIdentity?: object) =>
  ({
    headers: { host: 'localhost', ...headers },
    rawHeaders: [],
    peerAddress: '127.0.0.1',
    ingress: 'direct',
    method: 'POST',
    agentIdentity,
  }) as unknown as RequestFacts;
const sideOf = (
  declared: typeof HELD | typeof SHOWN | typeof UNHELD,
  from: RequestFacts,
  rest: boolean
) => callerSplitOf(callerSplitFor(declared, from, rest));

describe('with no owner', () => {
  const home = mkdtempSync(join(tmpdir(), 'caller-split-'));
  beforeAll(() => {
    initConfigManager(home);
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  it('runs a person’s held write on its path only', () => {
    for (const declared of [HELD, SHOWN]) {
      expect(sideOf(declared, facts(), true)).toEqual({ side: 'person', noOwner: true });
      expect(sideOf(declared, facts(), false)).toEqual({ side: 'agent', asksEveryTime: true });
    }
  });

  it('runs a person’s unheld write on its path only', () => {
    expect(sideOf(UNHELD, facts(), true)).toEqual({ side: 'person' });
    expect(sideOf(UNHELD, facts(), false)).toMatchObject({ side: 'agent' });
  });

  it.each([
    ['an agent', facts({}, { agentPath: '/projects/tender' })],
    ['a token that resolved to no agent', facts({ 'x-dorkos-agent': 'x' })],
    ['an approval token', facts({ 'x-dorkos-approval': 'x' })],
  ])('puts %s on the agent’s side of every door', (_who, from) => {
    for (const declared of [HELD, SHOWN, UNHELD]) {
      for (const rest of [true, false]) {
        expect(sideOf(declared, from, rest).side).toBe('agent');
      }
    }
  });

  it('says nothing for a capability with no split', () => {
    expect(callerSplitFor({}, facts(), true)).toEqual({});
  });
});
