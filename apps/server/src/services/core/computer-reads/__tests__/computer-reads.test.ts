/**
 * The space side of the computer face's three launch reads (spec
 * `turns-survive-restarts` §3.4.1, T17c): each passes the question on, and a face
 * that lacks one gives no answer. Rows F155 and K57 in `proofs/t17c.md`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installReads } from '../../../runs/__tests__/computer-reads.fixture.js';
import type { ComputerLaunchReads } from '@dorkos/shared/turn-launch-facts';
import { chatBusy, folderMayHoldTurns, launchFacts } from '../computer-reads.js';
import { isChatRunning } from '../../../rooms/repo/room-launch-step.js';
import { isSessionBusy } from '../../../extensions/agent-send/agent-send-defaults.js';
import { decideRunPlacement } from '../../../tasks/execution/run-place-guard.js';

afterEach(() => installReads(undefined));

/** A face that answers only the reads a test gives it. */
function faceWith(reads: ComputerLaunchReads): void {
  installReads(reads as ComputerLaunchReads);
}

describe('a face with no answer', () => {
  it('gives no facts, refuses the folder, and does not know whether a chat is busy', async () => {
    expect(await launchFacts({ agent: '/a' })).toBeUndefined();
    expect(folderMayHoldTurns('/a')).toBe('no');
    expect(await chatBusy('chat')).toBeUndefined();
    faceWith({});
    expect(await launchFacts({ agent: '/a' })).toBeUndefined();
    expect(folderMayHoldTurns('/a')).toBe('no');
    expect(await chatBusy('chat')).toBeUndefined();
  });
});

describe('a face that answers', () => {
  it('passes each question on as it was asked', async () => {
    const facts = vi.fn(async () => ({
      runtime: 'codex',
      runtimeKnown: true,
      runtimesReady: true,
      stop: null,
    }));
    const folder = vi.fn(() => 'decided-at-start' as const);
    const busy = vi.fn(async () => true);
    faceWith({ launchFacts: facts, folderMayHoldTurns: folder, chatBusy: busy });
    expect((await launchFacts({ chat: 'c', runtime: 'codex' }))?.runtime).toBe('codex');
    expect(facts).toHaveBeenCalledWith({ chat: 'c', runtime: 'codex' });
    expect(folderMayHoldTurns('/f', '/home')).toBe('decided-at-start');
    expect(folder).toHaveBeenCalledWith('/f', '/home');
    expect(await chatBusy('c')).toBe(true);
  });
});

describe('a chat busy with no run (F155)', () => {
  it('counts as running for the room launch, whatever the computer cannot say', async () => {
    faceWith({ chatBusy: async () => true });
    expect(await isChatRunning('summarizing')).toBe(true);
    faceWith({ chatBusy: async () => false });
    expect(await isChatRunning('quiet')).toBe(false);
    faceWith({});
    expect(await isChatRunning('unknown')).toBe(true);
    installReads(undefined);
    expect(await isChatRunning('unknown')).toBe(true);
  });

  it('agent-send’s busy read says what the computer says and rejects when it cannot', async () => {
    faceWith({ chatBusy: async () => true });
    expect(await isSessionBusy('summarizing')).toBe(true);
    faceWith({
      chatBusy: async () => {
        throw new Error('unreadable');
      },
    });
    await expect(isSessionBusy('c')).rejects.toThrow('unreadable');
    installReads(undefined);
    await expect(isSessionBusy('c')).rejects.toThrow();
  });
});

describe('a folder the computer decides at start (K57)', () => {
  it('a run is kept in it, and a refusal or no answer sends the run to its agent’s home', () => {
    const agent = '/agents/ana';
    faceWith({ folderMayHoldTurns: () => 'decided-at-start' });
    expect(decideRunPlacement({ cwd: '/anywhere', agentPath: agent })).toBe('keep');
    faceWith({ folderMayHoldTurns: (folder) => (folder === agent ? 'yes' : 'no') });
    expect(decideRunPlacement({ cwd: '/anywhere', agentPath: agent })).toBe('agent');
    faceWith({ folderMayHoldTurns: () => 'no' });
    expect(decideRunPlacement({ cwd: '/anywhere', agentPath: agent })).toBe('refuse');
    installReads(undefined);
    expect(decideRunPlacement({ cwd: '/anywhere', agentPath: agent })).toBe('refuse');
  });
});
