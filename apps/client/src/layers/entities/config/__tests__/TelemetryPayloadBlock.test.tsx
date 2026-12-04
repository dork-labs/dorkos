/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';

import { TelemetryPayloadBlock } from '../ui/TelemetryPayloadBlock';

// "Share" turns on three channels, so the preview has to show all three
// (DOR-4993). It used to show the heartbeat alone.
describe('TelemetryPayloadBlock', () => {
  afterEach(cleanup);

  it('previews one payload per channel a yes turns on', async () => {
    const user = userEvent.setup();
    render(<TelemetryPayloadBlock />);

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Daily ping',
      'Installs',
      'Usage',
    ]);
    expect(screen.getByText(/"runtimesConfigured"/)).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Installs' }));
    expect(screen.getByText(/"packageName"/)).toBeInTheDocument();
    expect(
      screen.getByText(/outside the marketplaces DorkOS ships with send a scrambled name/i)
    ).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Usage' }));
    expect(screen.getByText(/"app_started"/)).toBeInTheDocument();
  });
});
