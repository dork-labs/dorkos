/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { claimConnectStep, HostingStepPreview } from '../index';

afterEach(cleanup);

const noop = () => {};

describe('claim and connect, at the code', () => {
  it('takes the code the space shows', () => {
    const submit = vi.fn();
    const decline = vi.fn();
    const step = claimConnectStep({
      name: 'Night shift',
      doneDetail: 'done detail',
      onOpenClaim: noop,
      onConfirmClaimed: noop,
      onOpenApproval: noop,
      onRetryConnect: noop,
      onClose: noop,
      state: {
        kind: 'code',
        address: 'https://c.example',
        approvalHref: 'https://c.example/approve',
        entry: {
          formId: 'code',
          code: 'ABCD-2345',
          canSubmit: true,
          isPending: false,
          error: null,
          tries: 0,
          change: noop,
          submit,
        },
        declining: false,
        decline,
      },
    });
    render(<HostingStepPreview step={step} />);
    expect(
      screen.getByRole('heading', { name: 'Enter the code from Night shift' })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the page again' })).toHaveAttribute(
      'href',
      'https://c.example/approve'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Don’t connect' }));
    expect(decline).toHaveBeenCalledTimes(1);
  });
});
