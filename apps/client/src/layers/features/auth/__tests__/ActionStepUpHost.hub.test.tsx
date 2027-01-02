/**
 * @vitest-environment jsdom
 *
 * A DorkOS on the web has no computer password. Its sheet refuses a password
 * there, but draws the field while the held action loads.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from './render-with-config';
import {
  finishActionStepUp,
  getActionStepUpShowing,
  requestActionStepUp,
} from '@/layers/shared/lib';
import { ActionStepUpHost } from '../ui/ActionStepUpHost';

afterEach(() => {
  act(() => {
    for (let id = getActionStepUpShowing(); id !== null; id = getActionStepUpShowing()) {
      finishActionStepUp(id, { kind: 'not-confirmed' });
    }
  });
  cleanup();
  vi.restoreAllMocks();
});

/** Open the sheet with the held action never arriving, so it stays loading. */
function openLoading(serverRole: 'computer' | 'hub'): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => {}));
  render(<ActionStepUpHost />, { serverRole });
  act(() => {
    void requestActionStepUp('held-1');
  });
}

describe('ActionStepUpHost while loading', () => {
  it('names the computer password on a computer', async () => {
    openLoading('computer');
    expect(await screen.findByLabelText('Computer password')).toBeDisabled();
  });

  it('never names a computer password on a DorkOS on the web', async () => {
    openLoading('hub');
    expect(await screen.findByLabelText('Password')).toBeDisabled();
    expect(screen.queryByLabelText('Computer password')).toBeNull();
  });
});
