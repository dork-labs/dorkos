/**
 * An agent computer's answers to its home's reads (spec
 * `space-computer-contract` §6.2, step W8): the raw stream resumes only in the
 * seq space it names, an answer past the cap is refused whole, and the reads
 * and the raw stream are named and served together, on an agent-computer pin
 * only.
 */
import { describe, expect, it } from 'vitest';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import type { SessionEvent } from '@dorkos/shared/session-stream';
import { READ_ANSWER_MAX_BYTES, SERVED_READ_FEATURES } from '@dorkos/shared/wire/reads';
import { AgentComputerReadServer } from '../agent-computer-server.js';
import { HubFeatureLink, helloFeatures } from '../wire-clients/hub-features.js';
import { STREAM_EPOCH } from '../../../../lib/stream-cursor.js';

const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const FOLDER = '/srv/agent/site';

/** A computer running one runtime, `test`, with one chat. */
function computer(runtime = new FakeAgentRuntime('test')) {
  const frames: RelayComputerFrame[] = [];
  const server = new AgentComputerReadServer({
    runtime: (type) => (type === 'test' ? runtime : null),
    locate: async (id) =>
      id === CHAT
        ? { runtime, cwd: FOLDER, internalId: id, ctx: { cwd: FOLDER, permissionMode: 'default' } }
        : null,
    folder: async (cwd) => cwd,
  });
  const send = (request: object) =>
    server.handle({ type: 'request', id: 'r1', request } as never, (frame) => frames.push(frame));
  const ended = async () => {
    await expect.poll(() => frames.some((frame) => frame.type === 'stream.end')).toBe(true);
    return frames.find((frame) => frame.type === 'stream.end') as Extract<
      RelayComputerFrame,
      { type: 'stream.end' }
    >;
  };
  return { runtime, server, frames, send, ended };
}

describe('the raw stream', () => {
  it.each([
    ['another generation', `${CHAT}-${STREAM_EPOCH}-g9-3`],
    ['another process', `${CHAT}-1-g7-3`],
  ])('never resumes a cursor from %s', async (_why, resume) => {
    const { runtime, send, ended } = computer();
    runtime.streamGeneration.mockReturnValue('g7');
    send({ op: 'session.stream', streamId: 's1', sessionId: CHAT, resume });
    expect((await ended()).error).toMatchObject({ code: 'stale_cursor' });
    expect(runtime.subscribeSession).not.toHaveBeenCalled();
  });

  it('frames each event with its own epoch, generation and seq, from the resume point', async () => {
    const { runtime, send, frames } = computer();
    runtime.streamGeneration.mockReturnValue('g7');
    runtime.subscribeSession.mockImplementation(async function* () {
      yield { seq: 4, type: 'text_delta', text: 'four' } as SessionEvent;
    });
    send({
      op: 'session.stream',
      streamId: 's1',
      sessionId: CHAT,
      resume: `${CHAT}-${STREAM_EPOCH}-g7-3`,
    });
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    expect(runtime.subscribeSession.mock.calls[0]?.[2]).toBe(3);
    expect(frames[0]).toMatchObject({
      type: 'stream.frame',
      frame: { event: 'text_delta', id: `${CHAT}-${STREAM_EPOCH}-g7-4` },
    });
  });
});

describe('a read’s answer', () => {
  it('is refused whole past 16 MB, naming the read, with no part sent', async () => {
    const { runtime, send, frames, ended } = computer();
    runtime.getMessageHistory.mockResolvedValue([
      { id: 'm1', role: 'assistant', content: 'a'.repeat(READ_ANSWER_MAX_BYTES) },
    ]);
    send({ op: 'session.history', streamId: 's1', runtime: 'test', sessionId: CHAT });
    expect((await ended()).error).toMatchObject({
      code: 'read_too_large',
      feature: 'session.history',
    });
    expect(frames.filter((frame) => frame.type === 'stream.frame')).toEqual([]);
  });

  it('is not found for a runtime this computer does not run', async () => {
    const { send, ended } = computer();
    send({ op: 'session.history', streamId: 's1', runtime: 'codex', sessionId: CHAT });
    expect((await ended()).error).toMatchObject({ code: 'not_found' });
  });
});

describe('the reads and the raw stream come together (the API lead’s row)', () => {
  it('names the reads only on an agent-computer pin that serves them', () => {
    const report = () => null;
    expect(helloFeatures(['session.stream'], 'computer', report, SERVED_READ_FEATURES)).toEqual([
      'session.stream',
    ]);
    expect(helloFeatures(['session.stream'], 'agent-computer', report)).not.toContain(
      'session.snapshot'
    );
    expect(
      helloFeatures(['session.stream'], 'agent-computer', report, SERVED_READ_FEATURES)
    ).toEqual(expect.arrayContaining(['session.stream', 'session.snapshot']));
  });

  it('serves `session.stream` raw only once `session.snapshot` is agreed', () => {
    const request = JSON.stringify({
      type: 'request',
      id: 'r1',
      request: { op: 'session.stream', streamId: 's1', sessionId: CHAT },
    });
    const agree = (link: HubFeatureLink, features: string[]) =>
      link.read(JSON.stringify({ type: 'features', features }));
    const named = ['session.stream', 'session.snapshot', 'session.history'];

    const raw = new HubFeatureLink(named, 'agent-computer');
    agree(raw, ['session.snapshot', 'session.history']);
    expect(raw.read(request).kind).toBe('read');

    const decorated = new HubFeatureLink(named, 'agent-computer');
    agree(decorated, ['session.history']);
    expect(decorated.read(request).kind).toBe('web');
  });
});
