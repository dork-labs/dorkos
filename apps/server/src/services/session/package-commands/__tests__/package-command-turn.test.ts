import { describe, expect, it, vi } from 'vitest';
import { PackageCommandUnavailableError, type AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  acceptPersonPackageCommand,
  packageCommandTurn,
  personTypedIt,
  prepareQueuedPackageCommand,
} from '../package-command-turn.js';

const REFERENCE = 'a'.repeat(64);
const FOLDER = '/projects/northwind';

/** A runtime whose verified source holds `qa-hello-cmd`, or nothing once it is removed. */
function runtimeHolding(installed: boolean) {
  const resolvePackageCommand = vi.fn(async (_cwd: string | undefined, name: string) =>
    installed && name === 'qa-hello-cmd' ? REFERENCE : undefined
  );
  return { runtime: { resolvePackageCommand } as unknown as AgentRuntime, resolvePackageCommand };
}

describe('who may run an installed command by typing it (DOR-4440)', () => {
  it.each([
    ['a person in their own chat box', 'person', 'interactive', undefined, true],
    ['an agent', 'agent', 'agent-launch', undefined, false],
    ['a mini app', 'extension', 'extension-message', undefined, false],
    ['a bridged chat', undefined, 'relay-binding', undefined, false],
    ['an outside author in a room', undefined, 'room', undefined, false],
    ['a person in a chat an agent placed', 'person', 'interactive', '/agents/ana', false],
  ] as const)('%s: %s', (_who, launcher, origin, forAgent, runs) => {
    expect(personTypedIt(launcher, origin, forAgent)).toBe(runs);
  });

  it('runs a command only when it is the first thing in the message', async () => {
    const { runtime, resolvePackageCommand } = runtimeHolding(true);
    const first = await acceptPersonPackageCommand(() => runtime, true, FOLDER, {
      content: '/qa-hello-cmd blue ribbon',
    });
    expect(first).toEqual({ reference: REFERENCE, name: 'qa-hello-cmd' });
    resolvePackageCommand.mockClear();
    const later = await acceptPersonPackageCommand(() => runtime, true, FOLDER, {
      content: 'please run /qa-hello-cmd blue ribbon',
    });
    expect(later).toBeUndefined();
    expect(resolvePackageCommand).not.toHaveBeenCalled();
  });

  it('leaves the same words plain for anyone but the person, and asks nothing', async () => {
    const { runtime, resolvePackageCommand } = runtimeHolding(true);
    const answer = await acceptPersonPackageCommand(() => runtime, false, FOLDER, {
      content: '/qa-hello-cmd blue ribbon',
    });
    expect(answer).toBeUndefined();
    expect(resolvePackageCommand).not.toHaveBeenCalled();
  });
});

describe('a typed command that waited in line', () => {
  const queued = { reference: REFERENCE, name: 'qa-hello-cmd' };

  it('runs as the command when its turn comes and the install still holds it', async () => {
    const { runtime } = runtimeHolding(true);
    await expect(
      prepareQueuedPackageCommand(runtime, 'chat-1', '/qa-hello-cmd blue ribbon', FOLDER, queued)
    ).resolves.toEqual({ ...queued, arguments: 'blue ribbon' });
  });

  it('is refused with the chat’s line once its package is gone, never sent as words', async () => {
    const { runtime } = runtimeHolding(false);
    await expect(
      prepareQueuedPackageCommand(runtime, 'chat-1', '/qa-hello-cmd blue ribbon', FOLDER, queued)
    ).resolves.toBeUndefined();
    // A runtime that finds it gone at the last moment throws; the chat reads a line.
    async function* refusing(): AsyncGenerator<StreamEvent> {
      throw new PackageCommandUnavailableError();
    }
    const events: StreamEvent[] = [];
    for await (const event of packageCommandTurn('chat-1', refusing())) events.push(event);
    expect(events.map((event) => event.type)).toEqual(['error', 'done']);
    expect(events[0]).toMatchObject({ data: { reason: 'package-command-unavailable' } });
  });
});
