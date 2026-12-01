import { describe, expect, it } from 'vitest';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { chatBoxLaunchOf } from '../chat-box-launch.js';
import { packageCommandMayRun } from '../../../../startup/steps/capability-wiring/command-chat-scope.js';

const packageCommand = { kind: 'selected', reference: 'a'.repeat(64) } as const;

function start(origin: TurnStartRequest['origin']['kind']): TurnStartRequest {
  return {
    origin: { kind: origin },
    attempt: 1,
    chatBox: { window: 'window-northwind', packageCommand },
  } as unknown as TurnStartRequest;
}

describe('an installed command on the chat box (DOR-4440)', () => {
  it('reaches the launch path from a person’s own message', () => {
    expect(chatBoxLaunchOf(start('interactive'))?.request.packageCommand).toEqual(packageCommand);
  });

  it('is refused from any other caller, as their chat source is', () => {
    expect(() => chatBoxLaunchOf(start('agent-launch'))).toThrow();
  });
});

describe('the send route’s door for an installed command', () => {
  it('refuses one an agent names, typed or picked, before reading anything', async () => {
    for (const named of [{ kind: 'typed' } as const, packageCommand]) {
      const request = { content: '/qa-hello-cmd', packageCommand: named };
      expect(await packageCommandMayRun({}, undefined, 'chat-1', request, false)).toBe(false);
    }
  });
});
