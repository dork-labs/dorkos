/**
 * @vitest-environment node
 *
 * When an agent computer's outbox drains (spec `space-computer-contract`
 * §7.4, step W14): after the home answered the connection's first status,
 * never before, once per connection, and it stops when the connection ends.
 */
import { describe, expect, it, vi } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { HubFeatureLink } from '../hub-features.js';
import { computerReport } from '../computer-report.js';

const FEATURES = ['computer.status', 'computer.status.runs', 'records.put', 'run.fact'];
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';

/** The id of the last call sent. */
const lastCallId = (sent: string[]) => (JSON.parse(sent.at(-1)!) as { id: string }).id;

describe('the outbox and the connection', () => {
  it('attaches once the first status is answered, and detaches at the end', async () => {
    const sent: string[] = [];
    const outbox = { attach: vi.fn(), detach: vi.fn() };
    const link = new HubFeatureLink([...SESSION_RELAY_FEATURES, ...FEATURES], 'agent-computer', {
      send: (text) => sent.push(text) > 0,
      report: computerReport({ bootId: () => BOOT, runtimeTypes: () => [] }),
      outbox,
    });
    link.read(JSON.stringify({ type: 'features', features: FEATURES }));
    expect(sent).toHaveLength(1);
    expect(outbox.attach).not.toHaveBeenCalled();
    const answer = (id: string) =>
      link.read(JSON.stringify({ type: 'call.result', id, ok: true, body: { ok: true } }));
    answer(lastCallId(sent));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(outbox.attach).toHaveBeenCalledTimes(1);
    // A later status, answered too, attaches nothing more on this connection.
    (link as unknown as { reporter: { report(): void } }).reporter.report();
    answer(lastCallId(sent));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent.length).toBeGreaterThan(1);
    expect(outbox.attach).toHaveBeenCalledTimes(1);
    link.closeAll();
    expect(outbox.detach).toHaveBeenCalledTimes(1);
  });
});
