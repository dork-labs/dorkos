/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { createMockTelemetrySinkView } from '@dorkos/test-utils';
import { AccountLinkRow } from '../ui/privacy/AccountLinkRow';
import { renderIt, stubBrowser, transportWith } from './telemetry-destinations.fixtures';

beforeAll(stubBrowser);
afterEach(cleanup);

/** The row's switch, once the config has loaded. */
async function linkSwitch() {
  const toggle = await screen.findByRole('switch', { name: 'Link usage data to your account' });
  return toggle;
}

/**
 * Render the row over a stored telemetry block and the sink view's kill switch.
 *
 * @param telemetry - The stored answer.
 * @param killSwitch - Whether DO_NOT_TRACK or DORKOS_TELEMETRY_DISABLED is set.
 * @param waitingForLink - Whether a yes waits for this linked computer's next link.
 */
function renderRow(telemetry: Record<string, unknown>, killSwitch = false, waitingForLink = false) {
  let stored = { ...telemetry };
  const getConfig = vi.fn(async () => ({ telemetry: stored }));
  const setTelemetryAccountLink = vi.fn(async (on: boolean) => {
    stored = { ...stored, linkAnalyticsToAccount: on };
    return { linkAnalyticsToAccount: on, waitingForLink: false };
  });
  const getTelemetryAccountLink = vi.fn(async () => ({
    linkAnalyticsToAccount: (stored.linkAnalyticsToAccount as boolean | undefined) ?? null,
    waitingForLink,
  }));
  const transport = transportWith([createMockTelemetrySinkView({ killSwitch })], {
    getConfig: getConfig as never,
    getTelemetryAccountLink,
    setTelemetryAccountLink,
  });
  renderIt(transport, <AccountLinkRow />);
  return { setTelemetryAccountLink };
}

const SHARING = { userHasDecided: true, usage: true };

describe('the account-link row', () => {
  it('turns a stored no back on, then off, then on again', async () => {
    const { setTelemetryAccountLink } = renderRow({ ...SHARING, linkAnalyticsToAccount: false });
    const toggle = await linkSwitch();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();

    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());

    expect(setTelemetryAccountLink.mock.calls).toEqual([[true], [false], [true]]);
  });

  it('shows off and can’t be turned on under a kill switch, even with a stored yes', async () => {
    renderRow({ ...SHARING, linkAnalyticsToAccount: true }, true);
    const toggle = await linkSwitch();
    // The reason is the tab's top line, which the switch points at; the row adds none (DOR-5745).
    await waitFor(() =>
      expect(toggle.getAttribute('aria-describedby')).toContain('privacy-kill-switch-line')
    );
    expect(screen.queryByText(/Telemetry is turned off/)).not.toBeInTheDocument();
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it('says a yes on a linked computer starts at its next link, and how', async () => {
    renderRow({ ...SHARING, linkAnalyticsToAccount: true }, false, true);
    await waitFor(async () => expect(await linkSwitch()).toBeChecked());
    await screen.findByText(/Not tied yet\. Use Link again in Settings › DorkOS account/);
  });

  it('says nothing more when a yes is already in force', async () => {
    renderRow({ ...SHARING, linkAnalyticsToAccount: true });
    await waitFor(async () => expect(await linkSwitch()).toBeChecked());
    expect(screen.queryByText(/Not tied yet/)).not.toBeInTheDocument();
  });

  it('shows off and can’t be turned on while feature-usage events are off', async () => {
    renderRow({ userHasDecided: true, usage: false, linkAnalyticsToAccount: true });
    const toggle = await linkSwitch();
    await screen.findByText('Turn on feature-usage events to use this.');
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it('indents one level in, below the card’s own padding on its direct child (DOR-5745)', async () => {
    renderRow(SHARING);
    const indented = (await linkSwitch()).closest('.pl-4');
    // The card's `[&>*]:px-4` beats a padding on the row's root, so the indent must sit inside it.
    // Fails if the indent is missing or put on the root.
    expect(indented).not.toBeNull();
    expect(indented!.parentElement!.className).not.toMatch(/\bp[lx]?-/);
  });
});
