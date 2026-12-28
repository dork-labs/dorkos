/**
 * Going on with a chat on DorkOS credits (`sessions.continue`) is the owner's alone: the bar is
 * asked only for that choice, and a refusal comes before the move is asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CREDITS_ACCOUNT_ID } from '@dorkos/shared/account-usage';
import type { CapabilityHandlerContext } from '../../capabilities/index.js';
import {
  chatContinueCapabilities,
  setChatContinueControl,
} from '../chat-doors/chat-continue-capabilities.js';

const CHAT = '0e7270c6-5555-4666-8777-888888888888';
const move = vi.fn(async () => ({ sessionId: 'new-chat' }));
const door = chatContinueCapabilities.find(({ id }) => id === 'sessions.continue')!;

/** Choose an account as a person whose credits bar answers `creditsChoice`. */
function choose(account: string, creditsChoice?: { refusal: () => string | null }) {
  const context = {
    roomCaller: { author: { kind: 'human' } },
    request: { networkTurnHeld: false, callerFacts: creditsChoice ? { creditsChoice } : {} },
  } as unknown as CapabilityHandlerContext;
  return door.invoke({} as never, { sessionId: CHAT, request: { account } }, context);
}

beforeEach(() => {
  move.mockClear();
  setChatContinueControl({ move, wait: vi.fn() });
});
afterEach(() => setChatContinueControl(undefined));

describe('sessions.continue on DorkOS credits', () => {
  it('moves the chat for the owner', async () => {
    await expect(choose(CREDITS_ACCOUNT_ID, { refusal: () => null })).resolves.toEqual({
      sessionId: 'new-chat',
    });
  });

  it.each([
    ['anything but the person', { refusal: () => 'person_only' }, 'CREDITS_PERSON_ONLY'],
    ['a person who does not own this', { refusal: () => 'owner_only' }, 'CREDITS_OWNER_ONLY'],
    ['a call that cannot say who asked', undefined, 'CREDITS_PERSON_ONLY'],
  ])('refuses %s before anything moves', async (_who, creditsChoice, code) => {
    await expect(choose(CREDITS_ACCOUNT_ID, creditsChoice)).rejects.toMatchObject({
      payload: { code },
    });
    expect(move).not.toHaveBeenCalled();
  });

  it('never asks the bar for any other account', async () => {
    const refusal = vi.fn(() => 'owner_only');
    await choose('spare', { refusal });
    expect(move).toHaveBeenCalledOnce();
    expect(refusal).not.toHaveBeenCalled();
  });
});
