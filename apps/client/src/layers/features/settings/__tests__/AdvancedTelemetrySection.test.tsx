/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { createMockTelemetryDestination, createMockTelemetrySinkView } from '@dorkos/test-utils';
import { PrivacyTab } from '../ui/PrivacyTab';
import {
  THREE,
  renderIt,
  row,
  stubBrowser,
  transportWith,
} from './telemetry-destinations.fixtures';

beforeAll(stubBrowser);
afterEach(cleanup);

describe('the list', () => {
  it('shows each destination from the view: name or host, format, key, off and unencrypted', async () => {
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: THREE })]));
    const one = await row('td_one00001');
    expect(one.getByText('Team PostHog')).toBeInTheDocument();
    expect(one.getByText('PostHog')).toBeInTheDocument();
    expect(one.getByText('Key saved')).toBeInTheDocument();
    expect(one.queryByText('Unencrypted')).not.toBeInTheDocument();
    const two = await row('td_two00002');
    // Unnamed: its host is the title, and the line under it doesn't say it again.
    expect(two.getAllByText('collector.example:4318')).toHaveLength(1);
    expect(two.getByText('Unencrypted')).toBeInTheDocument();
    expect(two.getByText(/Headers: Authorization/)).toBeInTheDocument();
    const three = await row('td_three003');
    expect(three.getByText('Off')).toBeInTheDocument();
    expect(three.getByRole('switch', { name: 'Send to Staging' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: 'Also send to DorkOS' })).toBeChecked();
  });

  it('never cuts a name or an address short, and no dot starts a wrapped line', async () => {
    const longHost = 'telemetry-ingest.a-very-long-subdomain-for-the-office.example';
    const long = createMockTelemetryDestination({
      id: 'td_long0001',
      name: 'A destination with a very long name for the whole team',
      format: 'otlp',
      address: `https://${longHost}/v1`,
      headerNames: ['Authorization', 'X-Made-Up-Header-With-A-Long-Name'],
    });
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: [long] })]));
    const view = await row(long.id);
    const host = view.getByText(longHost);
    expect(view.getByText(long.name!)).not.toHaveClass('truncate');
    expect(host).not.toHaveClass('truncate');
    expect(view.getByText(/^Headers: /)).not.toHaveClass('truncate');
    expect(
      screen.getByTestId(`telemetry-destination-${long.id}`).querySelector('.truncate')
    ).toBeNull();
    expect(host.textContent).toBe(`${longHost}\u00a0·`);
    expect(screen.getByText('Each gets the same usage data you share.')).toBeInTheDocument();
  });

  it('lays the line under a title out as text: dots stay on, hosts break only at their parts', async () => {
    const longHost = 'telemetry-ingest.office-network.example';
    const long = createMockTelemetryDestination({
      id: 'td_long0002',
      name: 'Office collector',
      format: 'otlp',
      address: `https://${longHost}:4318`,
      headerNames: ['X-Made-Up-Tenant'],
      enabled: false,
    });
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: [long] })]));
    const view = await row(long.id);
    const host = view.getByText(`${longHost}:4318`);
    const line = host.parentElement!;
    // Inline text, not a flex row, so the browser can't put a dot alone on a line.
    expect(line.className).not.toMatch(/\bflex\b/);
    expect(line.textContent).toBe(
      `OTLP\u00a0· ${longHost}:4318\u00a0· Headers: X-Made-Up-Tenant\u00a0· Off`
    );
    expect(view.getByText('OTLP')).toHaveClass('whitespace-nowrap');
    // Break chances after each dot and before each hyphen and colon; no breaking at any letter.
    expect(host).toHaveClass('[overflow-wrap:break-word]');
    expect(host.innerHTML).toContain(
      'telemetry<wbr>-ingest.<wbr>office<wbr>-network.<wbr>example<wbr>:4318'
    );
    expect(view.getByText(/^Headers: /).querySelectorAll('wbr')).toHaveLength(3);
  });

  it('says a PostHog key is missing when the store lost it', async () => {
    const lost = createMockTelemetryDestination({ format: 'posthog', keySet: false });
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: [lost] })]));
    expect((await row(lost.id)).getByText('Key missing')).toBeInTheDocument();
  });

  it('says so when there are none', async () => {
    renderIt(transportWith([createMockTelemetrySinkView()]));
    expect(await screen.findByText(/None yet/)).toBeInTheDocument();
  });
});

describe('when the view can’t load', () => {
  it('says the server’s reason, with no Try again for a refusal', async () => {
    const reason = 'Only a person can see or change where usage data goes, in the app.';
    renderIt(
      transportWith([createMockTelemetrySinkView()], {
        getTelemetrySinkView: vi
          .fn()
          .mockRejectedValue(Object.assign(new Error(reason), { status: 403 })),
      })
    );
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('offers Try again when DorkOS didn’t answer, and loads on it', async () => {
    const user = userEvent.setup();
    const getTelemetrySinkView = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new TypeError('fetch'), { noResponse: true }))
      .mockResolvedValue(createMockTelemetrySinkView());
    renderIt(transportWith([createMockTelemetrySinkView()], { getTelemetrySinkView }));
    expect(
      await screen.findByText('Can’t reach DorkOS. Check that it’s running.')
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/None yet/)).toBeInTheDocument();
  });
});

describe('what the computer decides', () => {
  it('locks the DorkOS switch when an environment variable sets it, and names it', async () => {
    renderIt(
      transportWith([
        createMockTelemetrySinkView({
          builtIn: { value: 'none', source: 'env', envVar: 'DORKOS_TELEMETRY_SINK' },
        }),
      ])
    );
    const toggle = await screen.findByRole('switch', { name: 'Also send to DorkOS' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription('Set by DORKOS_TELEMETRY_SINK on this computer.');
  });

  it('with the kill switch on, locks every on/off switch and test, but keeps add and remove', async () => {
    renderIt(
      transportWith([createMockTelemetrySinkView({ killSwitch: true, destinations: THREE })])
    );
    const builtIn = await screen.findByRole('switch', { name: 'Also send to DorkOS' });
    // Stored on, shown off: the switch shows what is in force (DOR-5745).
    expect(builtIn).not.toBeChecked();
    expect(builtIn).toBeDisabled();
    for (const toggle of screen.getAllByRole('switch', { name: /^Send to / })) {
      expect(toggle).not.toBeChecked();
      expect(toggle).toBeDisabled();
    }
    for (const button of screen.getAllByRole('button', { name: 'Send test event' })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByRole('button', { name: /Add destination/ })).toBeEnabled();
    for (const button of screen.getAllByRole('button', { name: /^Remove/ })) {
      expect(button).toBeEnabled();
    }
    // The tab's top line says it once; this section no longer repeats it.
    expect(screen.queryByText('Nothing is sent anywhere')).not.toBeInTheDocument();
  });
});

describe('the crash reports row', () => {
  it('stops naming dorkos.ai once there is a destination', async () => {
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: THREE })]), <PrivacyTab />);
    expect(
      await screen.findByText(
        /to places under Advanced sharing\. No error messages or full file paths\./
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/report to dorkos\.ai/)).not.toBeInTheDocument();
  });

  it('says nothing is sent when dorkos.ai is off and no place is on', async () => {
    renderIt(
      transportWith([
        createMockTelemetrySinkView({
          builtIn: { value: 'none', source: 'config' },
          destinations: THREE.slice(2),
        }),
      ]),
      <PrivacyTab />
    );
    expect(
      await screen.findByText('Nothing is sent now. Add a place under Advanced sharing.')
    ).toBeInTheDocument();
  });
});
