/**
 * @vitest-environment node
 *
 * How an agent computer reads its home's rules copy (spec
 * `space-computer-contract` §5.6, W10): `rules.put` and `rules.drop` reach
 * its copies only with `rules.copy` agreed, and a status answer's renewals
 * likewise; an answer carrying renewals without it is refused. The whole
 * `turn.start` that follows a copy (W15) reaches its taker only with
 * `turn.start.run` agreed.
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import type { SignedRulesCopy } from '@dorkos/shared/wire/rules';
import { HubFeatureLink, helloFeatures } from '../hub-features.js';
import { computerReport } from '../computer-report.js';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';

const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const SIGNED = { runId: RUN, copy: 'dorkos-agent-rules/v1\n{}', signature: 'A'.repeat(86) };
const PUT = { op: 'rules.put', ...SIGNED };
const STATUS = ['computer.status', 'computer.status.runs'];

const request = (body: unknown) => JSON.stringify({ type: 'request', id: 'r1', request: body });

/** A link whose home agreed `home`, as its first sealed frame said. */
function linkAgreeing(home: readonly string[], options = {}): HubFeatureLink {
  const link = new HubFeatureLink(
    [...SESSION_RELAY_FEATURES, ...STATUS, 'rules.copy', 'turn.start', 'turn.start.run'],
    'agent-computer',
    options
  );
  link.read(JSON.stringify({ type: 'features', features: home }));
  return link;
}

describe('HubFeatureLink and the rules copy', () => {
  it('names rules.copy in hello only on an agent-computer pin', () => {
    expect(helloFeatures([], 'agent-computer', undefined, [], [], ['rules.copy'])).toContain(
      'rules.copy'
    );
    expect(helloFeatures([], 'computer', undefined, [], [], ['rules.copy'])).toEqual([]);
  });

  it('hands a put and a drop to the copies under rules.copy', () => {
    const link = linkAgreeing(['rules.copy']);
    expect(link.read(request(PUT))).toEqual({
      kind: 'rules',
      frame: { type: 'request', id: 'r1', request: PUT },
    });
    expect(link.read(request({ op: 'rules.drop', runId: RUN }))).toMatchObject({ kind: 'rules' });
  });

  it('refuses a put the home did not agree, and keeps the connection', () => {
    expect(linkAgreeing([]).read(request(PUT))).toEqual({
      kind: 'reply',
      frame: {
        type: 'error',
        id: 'r1',
        ok: false,
        error: expect.objectContaining({ code: 'needs_update', feature: 'rules.copy' }),
      },
    });
  });

  it('hands a whole turn.start on only under turn.start.run, and refuses it by name otherwise', () => {
    const start = turnStartOf(RUN);
    expect(linkAgreeing(['turn.start', 'turn.start.run']).read(request(start))).toEqual({
      kind: 'turn',
      frame: { type: 'request', id: 'r1', request: start },
    });
    expect(linkAgreeing(['turn.start']).read(request(start))).toMatchObject({
      kind: 'reply',
      frame: { error: { code: 'needs_update', feature: 'turn.start.run' } },
    });
  });

  it('takes a status answer’s renewals only under rules.copy', async () => {
    for (const agreed of [[...STATUS, 'rules.copy'], STATUS]) {
      const sent: string[] = [];
      const renewed: (readonly SignedRulesCopy[])[] = [];
      const link = linkAgreeing(agreed, {
        send: (text: string) => sent.push(text) > 0,
        report: computerReport({ bootId: () => RUN, runtimeTypes: () => [] }),
        onRenewals: (r: readonly SignedRulesCopy[]) => renewed.push(r),
      });
      const status = link.call({ op: 'computer.status' } as never);
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const text of sent) {
        const { id } = JSON.parse(text) as { id: string };
        const body = { ok: true, renewals: [SIGNED] };
        link.read(JSON.stringify({ type: 'call.result', id, ok: true, body }));
      }
      const outcome = await status;
      if (agreed.includes('rules.copy')) {
        expect(renewed).toEqual([[SIGNED], [SIGNED]]);
        expect(outcome.ok).toBe(true);
      } else {
        expect(renewed).toEqual([]);
        expect(outcome.ok).toBe(false);
      }
    }
  });
});
