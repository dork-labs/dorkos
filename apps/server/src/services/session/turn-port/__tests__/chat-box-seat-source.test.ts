import { describe, expect, it } from 'vitest';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { chatBoxLaunchOf } from '../chat-box-launch.js';

const roomSeat = {
  kind: 'room-seat',
  allocationCreatedAt: '2026-11-28T10:00:00.000Z',
  roomId: 'room-northwind',
  authorId: 'author-ana',
  agentPath: '/agents/ana',
  seatCreatedAt: '2026-11-28T10:00:00.000Z',
  delivery: 'person-http',
} as const;

function start(origin: TurnStartRequest['origin']['kind'], attempt: number): TurnStartRequest {
  return {
    origin: { kind: origin },
    attempt,
    chatBox: { window: 'window-northwind', personSource: { roomSeat } },
  } as unknown as TurnStartRequest;
}

describe('a room seat source on the chat box', () => {
  it('reaches the launch path from a person’s own first attempt', () => {
    expect(chatBoxLaunchOf(start('interactive', 1))?.launch.chatBirthSource).toEqual({ roomSeat });
  });

  it.each([
    ['an agent’s launch', start('agent-launch', 1)],
    ['a later attempt', start('interactive', 2)],
  ])('throws on %s', (_name, request) => {
    expect(() => chatBoxLaunchOf(request)).toThrow();
  });
});
