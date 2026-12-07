/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { TELEMETRY_REGISTRY } from '@dorkos/shared/telemetry-registry';

import TelemetryPage from '../page';

describe('the /telemetry event table', () => {
  // Fails if the page lists events by hand again, drops one, or shows a reason
  // or a time the registry does not hold.
  it('shows every registered event, in order, with its fields, time and reason', () => {
    render(<TelemetryPage />);
    const table = screen.getByRole('table', { name: 'Every event DorkOS can send' });
    const rows = within(table).getAllByRole('row').slice(1);

    expect(rows.map((row) => within(row).getByRole('rowheader').firstChild?.textContent)).toEqual(
      TELEMETRY_REGISTRY.map((entry) => entry.name)
    );
    const heartbeat = rows[0]!;
    expect(heartbeat.textContent).toContain('instanceId, dorkosVersion, os, runtimesConfigured');
    TELEMETRY_REGISTRY.forEach((entry, index) => {
      expect(rows[index]!.textContent).toContain(entry.when);
      expect(rows[index]!.textContent).toContain(entry.why);
    });
  });

  // Fails if the phone layout drops an event or stops labelling each part.
  it('gives phones the same events as short labelled lists', () => {
    render(<TelemetryPage />);
    const list = screen.getByRole('list', { name: 'Every event DorkOS can send' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('dd span')?.textContent)).toEqual(
      TELEMETRY_REGISTRY.map((entry) => entry.name)
    );
    for (const item of items) {
      expect(
        within(item)
          .getAllByRole('term')
          .map((term) => term.textContent)
      ).toEqual(['Event', 'Sent', 'Fields', 'Why']);
    }
  });
});

describe('the words a person reads on /telemetry', () => {
  // Fails if prose calls the daily ping a "heartbeat" again (DOR-4999). The
  // event name `heartbeat_sent` and the `heartbeat` config key are code and stay.
  it('calls it the daily ping, and keeps "heartbeat" only in code names', () => {
    const { container } = render(<TelemetryPage />);
    expect(screen.getByRole('heading', { name: 'What the daily ping sends' })).toBeTruthy();
    const prose = [...container.querySelectorAll('p, li, h2, h3, td, dd, th')]
      .filter((node) => !node.closest('pre, code, .font-mono'))
      .map((node) => node.textContent ?? '')
      .join('\n')
      .replaceAll('heartbeat_sent', '');
    expect(prose).toContain('Daily ping');
    expect(prose).not.toMatch(/heartbeat/i);
  });
});
