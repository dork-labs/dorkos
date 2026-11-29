/**
 * @vitest-environment jsdom
 */
/**
 * Where the old-tab reload message shows (DOR-5515): at the top, inside an
 * open modal where focus can reach it, never inside a popover, and announced
 * once however often it moves.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { APP_VERSION_HEADER } from '@dorkos/shared/app-version';
import {
  appVersionAwareFetch,
  resetAppVersionForTests,
} from '@/layers/shared/lib/app-version-guard';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/layers/shared/ui';
import { AppOutdatedBar } from '../ui/AppOutdatedBar';

beforeAll(() => {
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  resetAppVersionForTests();
});

/** Let the page hear the server move from 1.0.0 to 1.1.0. */
async function goOutdated() {
  for (const version of ['1.0.0', '1.1.0']) {
    const answer = new Response('{}', { headers: { [APP_VERSION_HEADER]: version } });
    await act(() => appVersionAwareFetch(async () => answer, location.origin)('/api/x'));
  }
}

describe('AppOutdatedBar', () => {
  it('stays at the top for a popover, and moves a plain copy into a modal', async () => {
    const { rerender } = render(<AppOutdatedBar reload={() => {}} />);
    await goOutdated();
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    const layers = (dialogOpen: boolean) => (
      <>
        <AppOutdatedBar reload={() => {}} />
        <Popover open>
          <PopoverAnchor />
          <PopoverContent data-testid="popover">Pick one</PopoverContent>
        </Popover>
        <Dialog open={dialogOpen}>
          <DialogContent data-testid="modal">
            <DialogTitle>Settings</DialogTitle>
          </DialogContent>
        </Dialog>
      </>
    );
    rerender(layers(false));
    await act(async () => {});
    expect(
      screen.getByTestId('popover').querySelector('[data-testid="app-outdated-in-dialog"]')
    ).toBeNull();

    rerender(layers(true));
    await act(async () => {});
    const copy = screen
      .getByTestId('modal')
      .querySelector('[data-testid="app-outdated-in-dialog"]');
    expect(copy).not.toBeNull();
    expect(copy).not.toHaveAttribute('role');
    expect(copy?.querySelector('button')).toHaveTextContent('Reload');
  });
});
