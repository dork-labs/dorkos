/**
 * Taking a page down follows the Published pages permission, whoever asks: an
 * agent, a caller nobody named, and the owner in the app, who is not asked.
 */
import { describe, expect, it } from 'vitest';
import type { PermissionState } from '@dorkos/shared/permissions';

import { initPermissionGate } from '../../core/capabilities/permission-enforcement.js';
import {
  AS_GUEST,
  AS_JUNIPER,
  AS_MAYA,
  AS_PROGRAM,
  DECK,
  deckPort,
  usePageHarness,
} from './page-fixtures.js';

const h = usePageHarness({ copy: deckPort(() => ({ 'index.html': '<h1>Q3 deck</h1>' }), []) });

/** Choose the Published pages state over the Trusted preset, or none. */
function choose(state: PermissionState | null) {
  const areas: Record<string, PermissionState> = state ? { pages: state } : {};
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
}

/** Publish a page, choose the Published pages state, then try to take the page down. */
async function takeDown(state: PermissionState | null, context: Parameters<typeof h.call>[2]) {
  const { pageId } = await h.publish(AS_JUNIPER, DECK);
  choose(state);
  const answer = await h.call('page.take_down', { pageId }, context);
  choose(null);
  const stillUp = (await h.call('page.get', { pageId }, AS_MAYA)).ok;
  return { answer, stillUp };
}

describe('taking a page down', () => {
  it.each([
    ['an agent', AS_JUNIPER],
    ['a program', AS_PROGRAM],
    ['a guest', AS_GUEST],
  ])('raises a card for %s when Published pages is Ask, and leaves the page up', async (_, who) => {
    const { answer, stillUp } = await takeDown('ask', who);
    expect(answer).toMatchObject({ ok: false, payload: { status: 'approval_required' } });
    expect(stillUp).toBe(true);
  });

  it('is refused when Published pages is Blocked', async () => {
    const { answer, stillUp } = await takeDown('blocked', AS_JUNIPER);
    expect(answer).toMatchObject({ ok: false });
    expect(answer).not.toMatchObject({ payload: { status: 'approval_required' } });
    expect(stillUp).toBe(true);
  });

  it('runs with no card on the Trusted preset', async () => {
    const { answer, stillUp } = await takeDown(null, AS_JUNIPER);
    expect(answer).toMatchObject({ ok: true, value: { takenDown: true } });
    expect(stillUp).toBe(false);
  });

  it('refuses the owner too when Published pages is Blocked', async () => {
    expect(await takeDown('blocked', AS_MAYA)).toMatchObject({ answer: { ok: false } });
  });

  it('never asks the owner', async () => {
    const { answer, stillUp } = await takeDown('ask', AS_MAYA);
    expect(answer).toMatchObject({ ok: true });
    expect(stillUp).toBe(false);
  });
});
