/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type {
  TelemetryDestinationView,
  TelemetrySinkView,
} from '@dorkos/shared/telemetry-destinations';
import { createMockTelemetryDestination, createMockTelemetrySinkView } from '@dorkos/test-utils';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, finishActionStepUp } from '@/layers/shared/lib';
import {
  SECRET,
  THREE,
  cacheText,
  heldChange,
  renderIt,
  row,
  stubBrowser,
  transportWith,
} from './telemetry-destinations.fixtures';

beforeAll(stubBrowser);
afterEach(cleanup);

type User = ReturnType<typeof userEvent.setup>;

/** Open Add and fill a DorkOS destination's address. */
async function openAndFill(user: User, address = 'https://ingest.example') {
  await user.click(await screen.findByRole('button', { name: 'Add destination' }));
  await user.type(screen.getByLabelText('Address'), address);
}

const pressAdd = (user: User) =>
  user.click(screen.getByRole('button', { name: 'Add destination' }));

describe('adding', () => {
  const cases = [
    {
      format: 'DorkOS',
      fill: async (user: User) => {
        await user.type(screen.getByLabelText('Address'), 'https://ingest.example');
      },
      body: { format: 'dorkos', url: 'https://ingest.example' },
    },
    {
      format: 'PostHog',
      fill: async (user: User) => {
        await user.type(screen.getByLabelText('Host'), 'https://eu.posthog.example');
        await user.type(screen.getByLabelText('Project key'), SECRET);
      },
      body: { format: 'posthog', host: 'https://eu.posthog.example', projectKey: SECRET },
    },
    {
      format: 'OTLP',
      fill: async (user: User) => {
        await user.type(screen.getByLabelText('Endpoint'), 'https://otel.example');
        await user.click(screen.getByRole('button', { name: 'Add header' }));
        await user.type(screen.getByLabelText('Header 1 name'), 'Authorization');
        await user.type(screen.getByLabelText('Header 1 value'), SECRET);
      },
      body: {
        format: 'otlp',
        endpoint: 'https://otel.example',
        headers: [{ name: 'Authorization', value: SECRET }],
      },
    },
  ];

  it.each(cases)(
    '$format sends its own fields; afterwards no cache or page holds a key, and focus is on Add',
    async ({ format, fill, body }) => {
      const user = userEvent.setup();
      const added = createMockTelemetryDestination({
        id: 'td_new00001',
        name: 'Mine',
        keySet: true,
      });
      const addTelemetryDestination = vi.fn().mockResolvedValue(added);
      const client = renderIt(
        transportWith(
          [createMockTelemetrySinkView(), createMockTelemetrySinkView({ destinations: [added] })],
          { addTelemetryDestination }
        )
      );
      await user.click(await screen.findByRole('button', { name: 'Add destination' }));
      await user.click(screen.getByRole('radio', { name: format }));
      await fill(user);
      await user.type(screen.getByLabelText('Name'), 'Mine');
      await pressAdd(user);

      expect(addTelemetryDestination).toHaveBeenCalledWith({ name: 'Mine', ...body });
      expect(await row('td_new00001')).toBeTruthy();
      await waitFor(() => expect(cacheText(client)).not.toContain(SECRET));
      expect(document.body.innerHTML).not.toContain(SECRET);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Add destination' })).toHaveFocus()
      );
    }
  );

  it('the add that fills the list hands focus to the heading, since Add is off', async () => {
    const user = userEvent.setup();
    const four = Array.from({ length: 4 }, (_, i) =>
      createMockTelemetryDestination({ id: `td_four000${i}` })
    );
    const added = createMockTelemetryDestination({ id: 'td_fifth001' });
    renderIt(
      transportWith(
        [
          createMockTelemetrySinkView({ destinations: four }),
          createMockTelemetrySinkView({ destinations: [...four, added] }),
        ],
        { addTelemetryDestination: vi.fn().mockResolvedValue(added) }
      )
    );
    await openAndFill(user);
    await pressAdd(user);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Your destinations' })).toHaveFocus()
    );
  });

  it('says what is missing, then the server’s words; only the field keeps the key', async () => {
    const user = userEvent.setup();
    const refusal = 'Use an http or https address with no login, query or fragment.';
    const addTelemetryDestination = vi.fn().mockRejectedValue(new Error(refusal));
    const client = renderIt(
      transportWith([createMockTelemetrySinkView()], { addTelemetryDestination })
    );
    await user.click(await screen.findByRole('button', { name: 'Add destination' }));
    await user.click(screen.getByRole('radio', { name: 'PostHog' }));
    await pressAdd(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an address.');
    expect(addTelemetryDestination).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText('Host'), 'ftp://nope.example');
    await user.type(screen.getByLabelText('Project key'), SECRET);
    await pressAdd(user);
    expect(await screen.findByText(refusal)).toBeInTheDocument();
    expect(screen.getByLabelText('Host')).toHaveValue('ftp://nope.example');
    expect(screen.getByLabelText('Project key')).toHaveValue(SECRET);
    await waitFor(() => expect(cacheText(client)).not.toContain(SECRET));
  });

  it('is off at five, and says why', async () => {
    const five = Array.from({ length: 5 }, (_, i) =>
      createMockTelemetryDestination({ id: `td_full000${i}` })
    );
    renderIt(transportWith([createMockTelemetrySinkView({ destinations: five })]));
    const add = await screen.findByRole('button', { name: 'Add destination' });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription('Up to 5. Remove one to add another.');
  });

  it('a held add waits on "Confirm it’s you", then lands once confirmed', async () => {
    const user = userEvent.setup();
    const added = createMockTelemetryDestination({ id: 'td_held0001' });
    const held = '01HZZZZZZZZZZZZZZZZZZZZZZ1';
    renderIt(
      transportWith(
        [createMockTelemetrySinkView(), createMockTelemetrySinkView({ destinations: [added] })],
        { addTelemetryDestination: heldChange<TelemetryDestinationView>(held) }
      )
    );
    await openAndFill(user);
    await pressAdd(user);
    expect(await screen.findByRole('button', { name: 'Confirm it’s you…' })).toBeDisabled();

    finishActionStepUp(held, { kind: 'confirmed', status: 201, result: added });
    expect(await row('td_held0001')).toBeTruthy();
    expect(screen.queryByTestId('telemetry-add-destination-form')).not.toBeInTheDocument();
  });

  it('a cancelled "Confirm it’s you" says nothing changed and keeps the form', async () => {
    const user = userEvent.setup();
    const held = '01HZZZZZZZZZZZZZZZZZZZZZZ2';
    renderIt(
      transportWith([createMockTelemetrySinkView()], {
        addTelemetryDestination: heldChange<TelemetryDestinationView>(held),
      })
    );
    await openAndFill(user);
    await pressAdd(user);
    await screen.findByRole('button', { name: 'Confirm it’s you…' });

    finishActionStepUp(held, { kind: 'not-confirmed' });
    expect(await screen.findByText(STEP_UP_NOT_CONFIRMED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByLabelText('Address')).toHaveValue('https://ingest.example');
    expect(screen.getByRole('button', { name: 'Add destination' })).toBeEnabled();
  });
});

describe('a row', () => {
  it('removes only after the question, which opens on Cancel', async () => {
    const user = userEvent.setup();
    const removeTelemetryDestination = vi.fn().mockResolvedValue(undefined);
    renderIt(
      transportWith(
        [
          createMockTelemetrySinkView({ destinations: THREE }),
          createMockTelemetrySinkView({ destinations: THREE.slice(1) }),
        ],
        { removeTelemetryDestination }
      )
    );
    await user.click((await row('td_one00001')).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove Team PostHog?' });
    expect(
      within(dialog).getByText('Its saved keys are deleted from this computer.')
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(removeTelemetryDestination).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Remove destination' }));
    expect(removeTelemetryDestination).toHaveBeenCalledWith('td_one00001');
    await waitFor(() =>
      expect(screen.queryByTestId('telemetry-destination-td_one00001')).not.toBeInTheDocument()
    );
  });

  it('shows a test send’s result in place, and drops it once the row changes', async () => {
    const user = userEvent.setup();
    const testTelemetryDestination = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, latencyMs: 120 })
      .mockResolvedValueOnce({ ok: false, status: 503, latencyMs: 80, reason: 'http-status' });
    renderIt(
      transportWith([createMockTelemetrySinkView({ destinations: THREE })], {
        testTelemetryDestination,
        updateTelemetryDestination: vi.fn().mockResolvedValue(THREE[0]),
      })
    );
    const one = await row('td_one00001');
    await user.click(one.getByRole('button', { name: 'Send test event' }));
    // A no-break space, so the number and its unit never part.
    expect((await one.findByText('Arrived in 120 ms')).textContent).toBe('Arrived in 120\u00a0ms');
    await user.click(one.getByRole('button', { name: 'Send test event' }));
    expect(await one.findByText('Didn’t arrive: answered 503 (80 ms)')).toBeInTheDocument();
    expect(testTelemetryDestination).toHaveBeenCalledWith('td_one00001');

    await user.click(one.getByRole('switch', { name: 'Send to Team PostHog' }));
    expect(one.queryByText(/Didn’t arrive/)).not.toBeInTheDocument();
  });

  it('turns off at once', async () => {
    const user = userEvent.setup();
    const updateTelemetryDestination = vi.fn().mockResolvedValue({ ...THREE[0], enabled: false });
    renderIt(
      transportWith([createMockTelemetrySinkView({ destinations: THREE })], {
        updateTelemetryDestination,
      })
    );
    await user.click(
      (await row('td_one00001')).getByRole('switch', { name: 'Send to Team PostHog' })
    );
    expect(updateTelemetryDestination).toHaveBeenCalledWith({ id: 'td_one00001', enabled: false });
  });

  it('a held turn-on waits on "Confirm it’s you", then shows on', async () => {
    const user = userEvent.setup();
    const held = '01HZZZZZZZZZZZZZZZZZZZZZZ3';
    const on = { ...THREE[2]!, enabled: true };
    const updateTelemetryDestination = heldChange<TelemetryDestinationView>(held);
    renderIt(
      transportWith(
        [
          createMockTelemetrySinkView({ destinations: THREE }),
          createMockTelemetrySinkView({ destinations: [THREE[0]!, THREE[1]!, on] }),
        ],
        { updateTelemetryDestination }
      )
    );
    const three = await row('td_three003');
    await user.click(three.getByRole('switch', { name: 'Send to Staging' }));
    expect(updateTelemetryDestination).toHaveBeenCalledWith({ id: 'td_three003', enabled: true });
    expect(await three.findByText('Confirm it’s you…')).toBeInTheDocument();

    finishActionStepUp(held, { kind: 'confirmed', status: 200, result: on });
    await waitFor(() =>
      expect(three.getByRole('switch', { name: 'Send to Staging' })).toBeChecked()
    );
  });

  it('renames, then hands focus back to Rename', async () => {
    const user = userEvent.setup();
    const renamed = { ...THREE[0]!, name: 'Product PostHog' };
    const updateTelemetryDestination = vi.fn().mockResolvedValue(renamed);
    renderIt(
      transportWith(
        [
          createMockTelemetrySinkView({ destinations: THREE }),
          createMockTelemetrySinkView({ destinations: [renamed, ...THREE.slice(1)] }),
        ],
        { updateTelemetryDestination }
      )
    );
    const one = await row('td_one00001');
    await user.click(one.getByRole('button', { name: 'Rename' }));
    const field = one.getByLabelText('Name');
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.type(field, 'Product PostHog');
    await user.click(one.getByRole('button', { name: 'Save name' }));

    expect(updateTelemetryDestination).toHaveBeenCalledWith({
      id: 'td_one00001',
      name: 'Product PostHog',
    });
    expect(await one.findByText('Product PostHog')).toBeInTheDocument();
    await waitFor(() => expect(one.getByRole('button', { name: 'Rename' })).toHaveFocus());
  });
});

describe('renaming', () => {
  it('Escape leaves the name field without saving, and keeps Settings open', async () => {
    const user = userEvent.setup();
    const updateTelemetryDestination = vi.fn();
    renderIt(
      transportWith([createMockTelemetrySinkView({ destinations: THREE })], {
        updateTelemetryDestination,
      })
    );
    const one = await row('td_one00001');
    await user.click(one.getByRole('button', { name: 'Rename' }));
    const field = one.getByLabelText('Name');
    expect(field.closest('[data-keeps-escape]')).not.toBeNull();
    await user.type(field, ' draft');
    await user.keyboard('{Escape}');

    expect(one.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(updateTelemetryDestination).not.toHaveBeenCalled();
    await waitFor(() => expect(one.getByRole('button', { name: 'Rename' })).toHaveFocus());
  });
});

describe('the DorkOS switch', () => {
  it('turns sending to dorkos.ai off', async () => {
    const user = userEvent.setup();
    const off: TelemetrySinkView = createMockTelemetrySinkView({
      builtIn: { value: 'none', source: 'config' },
    });
    const setTelemetryBuiltInDestination = vi.fn().mockResolvedValue(off);
    renderIt(
      transportWith([createMockTelemetrySinkView(), off], { setTelemetryBuiltInDestination })
    );
    const toggle = await screen.findByRole('switch', { name: 'Also send to DorkOS' });
    await user.click(toggle);
    expect(setTelemetryBuiltInDestination).toHaveBeenCalledWith(false);
    await waitFor(() => expect(toggle).not.toBeChecked());
  });
});
