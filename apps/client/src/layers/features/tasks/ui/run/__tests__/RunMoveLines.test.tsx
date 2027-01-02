/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createMockRun } from '@dorkos/test-utils/mock-factories';
import { RunMoveLines } from '../RunMoveLines';

afterEach(cleanup);

describe('RunMoveLines', () => {
  it('says a schedule that remembers its last run started over, only on the run that did', () => {
    const { rerender } = render(<RunMoveLines run={createMockRun()} />);
    expect(screen.queryByText(/Started over/)).toBeNull();
    rerender(<RunMoveLines run={createMockRun({ startedOver: true })} />);
    expect(screen.getByText(/^Started over in a new chat/)).toBeInTheDocument();
  });
});
