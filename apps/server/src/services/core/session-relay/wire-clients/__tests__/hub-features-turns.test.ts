/**
 * @vitest-environment node
 *
 * How a computer reads a turn's stop, a person's answer and the end of chats
 * (spec `space-computer-contract` §5.2, §6.2, step W16; proof H6's
 * `turn.answer` half): each reaches the computer's taker only under its own
 * agreed feature, is refused by name otherwise with the connection kept, an
 * answer with a standing yes is never read, and a
 * pin whose role is `computer` closes on `turn.answer` and serves none of it.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES, type RelayComputerFrame } from '@dorkos/shared/session-relay';
import { HubFeatureLink } from '../hub-features.js';
import { serveFromStore } from '../../dialer/relay-served.js';
import type { ServedRequest } from '../hub-served.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const W16 = ['turn.stop', 'turn.answer', 'sessions.end'] as const;

const STOP = { op: 'turn.stop', runId: RUN };
const ANSWER = {
  op: 'turn.answer',
  runId: RUN,
  askId: 'toolu_1',
  inputDigest: 'b'.repeat(64),
  response: { kind: 'tool', approved: true },
};
const END = { op: 'sessions.end', sessionIds: [CHAT] };

const request = (body: unknown) => JSON.stringify({ type: 'request', id: 'r1', request: body });

/** A link on a pin of `role`, whose home agreed `home` in its first sealed frame. */
function linkAgreeing(
  home: readonly string[],
  role: 'agent-computer' | 'computer' = 'agent-computer'
): HubFeatureLink {
  const named = [...SESSION_RELAY_FEATURES, 'computer.status', 'computer.status.runs', ...W16];
  const link = new HubFeatureLink(named, role, {});
  link.read(JSON.stringify({ type: 'features', features: home }));
  return link;
}

describe('a turn’s stop, answer and chats’ end on the computer', () => {
  it.each([
    ['turn.stop', STOP],
    ['turn.answer', ANSWER],
    ['sessions.end', END],
  ] as const)('hands %s to the taker only under its own feature', (feature, body) => {
    expect(linkAgreeing([feature]).read(request(body))).toEqual({
      kind: 'turn',
      frame: { type: 'request', id: 'r1', request: body },
    });
    const others = W16.filter((one) => one !== feature);
    expect(linkAgreeing(others).read(request(body))).toEqual({
      kind: 'reply',
      frame: {
        type: 'error',
        id: 'r1',
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature }),
      },
    });
  });

  it('never takes an answer with a standing yes: it is not a frame the computer reads', () => {
    const always = { ...ANSWER, response: { kind: 'tool', approved: true, alwaysAllow: true } };
    expect(linkAgreeing(['turn.answer']).read(request(always))).toEqual({ kind: 'close' });
  });

  it('H6: a pin whose role is computer closes on turn.answer, and serves no turn request', () => {
    const link = linkAgreeing([...W16], 'computer');
    expect(link.read(request(ANSWER))).toEqual({ kind: 'close' });
    expect(linkAgreeing([...W16], 'computer').read(request(STOP))).toEqual({ kind: 'close' });
  });

  it('with no taker on this computer, refuses each by its own feature', () => {
    for (const body of [STOP, ANSWER, END]) {
      const sent: RelayComputerFrame[] = [];
      const read = linkAgreeing([...W16]).read(request(body)) as ServedRequest;
      serveFromStore(read, {}, (frame) => sent.push(frame));
      expect(sent).toEqual([
        expect.objectContaining({
          type: 'error',
          id: 'r1',
          error: expect.objectContaining({ code: 'needs_update', feature: body.op }),
        }),
      ]);
    }
  });
});
