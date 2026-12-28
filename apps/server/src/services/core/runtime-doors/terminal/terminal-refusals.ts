/**
 * The refusals opening a terminal answers with (`terminal.create`, DOR-4978): the codes and
 * sentences its hand route had. Read by the HTTP doors' refusal table
 * (`routes/capability-refusals.ts`), so it imports nothing but types.
 *
 * @module services/core/runtime-doors/terminal/terminal-refusals
 */
import type { ProblemCode } from '@dorkos/shared/problem';

/** Each tool code, with its problem code and its fixed sentence. */
export const TERMINAL_TOOL_REFUSALS = {
  TERMINAL_LIMIT: {
    code: 'terminal_limit',
    detail: 'Too many terminals are open. Close one, then try again.',
  },
  TERMINAL_OPEN_FAILED: {
    code: 'internal_error',
    detail: 'The terminal couldn’t open. Try again.',
  },
  // A door with no sign-in or key to tie the terminal to (never an HTTP one).
  TERMINAL_NOT_HERE: { code: 'not_supported', detail: 'A terminal can’t be opened from here.' },
} as const satisfies Record<string, { readonly code: ProblemCode; readonly detail: string }>;
