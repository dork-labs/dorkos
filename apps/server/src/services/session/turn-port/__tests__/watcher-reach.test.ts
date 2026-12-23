/**
 * The computer face's two refusals for a watcher's wake (spec
 * `one-wake-and-watchers` §5.3, P28 delivery, P34): a chat no runtime is bound
 * to, and one whose launch origin a watch may not reach (`WAKEABLE_ORIGINS`:
 * what `ctx.agent.send` meets, plus a scheduled run's chat and an agent's
 * direct chat, O14). And the bounds a wake into those two carries (P38).
 */
import { describe, expect, it } from 'vitest';
import { TurnOriginSchema, type TurnOrigin } from '@dorkos/shared/turn-port';
import { wakeOnlyBounds, watcherWakeRefusal, type WatcherReachRegistry } from '../launch-reads.js';

const CHAT = 'chat-demo-1';
const WAKE: TurnOrigin = { kind: 'watcher-wake' };

/** A registry that knows one chat, bound or not, with one launch origin. */
function registry(bound: boolean, launchOrigin: string | null): WatcherReachRegistry {
  return {
    getSessionBindings: (ids) =>
      new Map(bound ? ids.map((id) => [id, { runtime: 'claude-code' }] as const) : []) as never,
    getSessionLaunchOrigin: () => launchOrigin,
  };
}

/** Every origin kind the union has, read off its schema. */
const KINDS = TurnOriginSchema.options.map((option) => option.shape.kind.value as string);

/** The kinds a watch may reach (spec §4.6, O14), written out so a change shows here. */
const REACHABLE = [
  'interactive',
  'session-relay',
  'agent-launch',
  'chat-message',
  'extension-start',
  'extension-message',
  'account-handoff',
  'account-resume',
  'schedule',
  'agent-dm',
];

/** Of those, the ones only a wake reaches: nobody attends them (O14). */
const WAKE_ONLY = ['schedule', 'agent-dm'];

describe('watcherWakeRefusal', () => {
  it('refuses a chat no runtime is bound to as chat_not_found (P34)', () => {
    expect(
      watcherWakeRefusal({ origin: WAKE, sessionId: CHAT }, registry(false, 'interactive'))
    ).toBe('chat_not_found');
  });

  it('refuses when it cannot read the registry: a wake never opens a chat', () => {
    expect(watcherWakeRefusal({ origin: WAKE, sessionId: CHAT }, undefined)).toBe('chat_not_found');
  });

  it.each(KINDS.map((kind) => [kind, REACHABLE.includes(kind)] as const))(
    'a chat launched as %s may be woken: %s',
    (kind, reachable) => {
      expect(watcherWakeRefusal({ origin: WAKE, sessionId: CHAT }, registry(true, kind))).toBe(
        reachable ? undefined : 'chat_not_reachable'
      );
    }
  );

  it('refuses a chat bound before its launch origin was recorded', () => {
    expect(watcherWakeRefusal({ origin: WAKE, sessionId: CHAT }, registry(true, null))).toBe(
      'chat_not_reachable'
    );
  });

  it('leaves every other origin to the rest of the door', () => {
    expect(
      watcherWakeRefusal(
        { origin: { kind: 'interactive' }, sessionId: CHAT },
        registry(false, null)
      )
    ).toBeUndefined();
  });
});

describe('wakeOnlyBounds (P38)', () => {
  it.each(KINDS.map((kind) => [kind, WAKE_ONLY.includes(kind)] as const))(
    'a wake into a chat launched as %s runs unattended, no looser than the ask stop: %s',
    (kind, bounded) => {
      expect(wakeOnlyBounds({ origin: WAKE, sessionId: CHAT }, registry(true, kind))).toEqual(
        bounded
          ? { unattended: true, permissionCeiling: { asks: 'always', reach: 'edit' } }
          : undefined
      );
    }
  );

  it('adds nothing to a start that is not a wake', () => {
    expect(
      wakeOnlyBounds(
        { origin: { kind: 'interactive' }, sessionId: CHAT },
        registry(true, 'schedule')
      )
    ).toBeUndefined();
  });

  it('leaves a beat’s chat refused: what reaches a beat waits for its next tick', () => {
    expect(watcherWakeRefusal({ origin: WAKE, sessionId: CHAT }, registry(true, 'heartbeat'))).toBe(
      'chat_not_reachable'
    );
  });
});
