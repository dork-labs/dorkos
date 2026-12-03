// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { noticePart } from '../../../../model/stream/notice-folds';
import { OpenCodeHelpersOffRow } from '../OpenCodeHelpersOffRow';

it('shows why OpenCode helpers are off in the chat', () => {
  expect(noticePart({ type: 'opencode_helpers_off', seq: 2 })).toEqual({
    type: 'opencode_helpers_off',
  });
  render(<OpenCodeHelpersOffRow />);
  expect(screen.getByRole('note')).toHaveTextContent(
    'Helpers are off because one uses different approval rules.'
  );
});
