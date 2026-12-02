/**
 * The one rule for whether a chat route change widens who outside may start
 * turns (A1 ruling R6): each field alone, a narrowing, a field nobody
 * classified, and a new route judged against the default new route.
 */
import { describe, expect, it } from 'vitest';
import { CreateBindingRequestSchema, type AdapterBinding } from '@dorkos/shared/relay-schemas';
import {
  NEW_CHAT_ROUTE,
  chatRouteFingerprint,
  createWidens,
  updateWidens,
  wideningFields,
} from '../chat-route-widening.js';

/** A stored route at its narrowest, on one chat. */
const STORED: AdapterBinding = {
  id: 'b-1',
  adapterId: 'tg',
  agentId: 'agent-a',
  chatId: '123',
  channelType: 'dm',
  sessionStrategy: 'per-chat',
  label: 'Northwind',
  permissionMode: 'default',
  enabled: false,
  canInitiate: false,
  canReply: false,
  canReceive: false,
  notifyOnTaskComplete: true,
  bridge: 'off',
  roomId: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

describe('a change to a stored chat route', () => {
  it.each([
    ['a looser permission mode', { permissionMode: 'bypassPermissions' }, 'permissionMode'],
    ['turning it on', { enabled: true }, 'enabled'],
    ['letting it receive', { canReceive: true }, 'canReceive'],
    ['letting it reply', { canReply: true }, 'canReply'],
    ['letting it start chats', { canInitiate: true }, 'canInitiate'],
    ['clearing its chat', { chatId: null }, 'chatId'],
    ['pointing it at another chat', { chatId: '456' }, 'chatId'],
    ['clearing its kind of chat', { channelType: null }, 'channelType'],
    ['making it a room channel', { bridge: 'room' }, 'bridge'],
    ['naming a room', { roomId: 'room-1' }, 'roomId'],
    ['pointing it at another agent', { agentId: 'agent-b' }, 'agentId'],
  ])('widens on %s alone', (_label, change, field) => {
    expect(updateWidens(STORED, change)).toEqual([field]);
  });

  it('names every widening field of a mixed change, and nothing else', () => {
    expect(updateWidens(STORED, { label: 'Renamed', canInitiate: true, chatId: null })).toEqual([
      'canInitiate',
      'chatId',
    ]);
  });

  it.each([
    ['a rename', { label: 'Northwind support' }],
    ['a stricter mode', { permissionMode: 'plan' }],
    ['the same mode', { permissionMode: 'default' }],
    ['turning replies off', { canReply: false }],
    ['a new session strategy', { sessionStrategy: 'stateless' }],
    ['the same chat', { chatId: '123' }],
  ])('does not widen on %s', (_label, change) => {
    expect(updateWidens(STORED, change)).toEqual([]);
  });

  it('narrows when it adds a chat filter where there was none', () => {
    const everyChat = { ...STORED, chatId: undefined, channelType: undefined };
    expect(updateWidens(everyChat, { chatId: '123', channelType: 'dm' })).toEqual([]);
  });

  it('widens on a mode it does not know', () => {
    expect(updateWidens(STORED, { permissionMode: 'made-up-mode' })).toEqual(['permissionMode']);
  });

  it('treats a field nobody classified as widening when it changes, and only then', () => {
    expect(wideningFields(STORED, { ...STORED, madeUpReach: 'everyone' })).toEqual(['madeUpReach']);
    expect(
      wideningFields({ ...STORED, madeUpReach: 'x' }, { ...STORED, madeUpReach: 'x' })
    ).toEqual([]);
  });
});

describe('a new chat route', () => {
  const NEW = { adapterId: 'tg', agentId: 'agent-a', chatId: '789' };

  it('does not widen at the default new route’s settings', () => {
    expect(createWidens(NEW)).toEqual([]);
    expect(createWidens({ ...NEW, permissionMode: 'default', canReply: true })).toEqual([]);
  });

  it.each([
    ['a looser mode', { permissionMode: 'acceptEdits' }, 'permissionMode'],
    ['starting chats', { canInitiate: true }, 'canInitiate'],
    ['a room channel', { bridge: 'room' }, 'bridge'],
    ['a room', { roomId: 'room-1' }, 'roomId'],
  ])('widens with %s', (_label, extra, field) => {
    expect(createWidens({ ...NEW, ...extra })).toEqual([field]);
  });

  // The baseline is hand-written; a changed schema default must turn this red, never move it.
  it('is judged against the default new route: what a bare connection and agent get today', () => {
    const bare = { adapterId: 'tg', agentId: 'agent-a' };
    const made = CreateBindingRequestSchema.parse(bare);
    for (const [key, value] of Object.entries(NEW_CHAT_ROUTE)) {
      expect(made[key as keyof typeof made], key).toEqual(value);
    }
    // Sending the baseline's values stores what a bare create stores, and neither widens.
    expect(CreateBindingRequestSchema.parse({ ...bare, ...NEW_CHAT_ROUTE })).toEqual(made);
    expect(createWidens(bare)).toEqual([]);
    expect(createWidens({ ...bare, ...NEW_CHAT_ROUTE })).toEqual([]);
  });

  it('widens with a field nobody classified', () => {
    expect(createWidens({ ...NEW, madeUpReach: 'everyone' })).toEqual(['madeUpReach']);
  });
});

describe('a stored route’s fingerprint', () => {
  it('moves with any field but the update time', () => {
    const shown = chatRouteFingerprint(STORED);
    expect(chatRouteFingerprint({ ...STORED, updatedAt: '2026-12-01T00:00:00.000Z' })).toBe(shown);
    expect(chatRouteFingerprint({ ...STORED, label: 'Renamed' })).not.toBe(shown);
  });
});
