/**
 * What a new registration's input must meet before the wake store saves it
 * (spec `one-wake-and-watchers` §4.1, §4.4): its label, its deadline, and what
 * it watches. Each answers the value the store keeps, or refuses with a
 * {@link WakeStoreError} that writes nothing.
 *
 * @module services/runs/wakes/wake-checks
 */
import { formatEntityRef, parseEntityRef } from '@dorkos/shared/entity-ref';
import { CONTROL_CHARACTER, INVISIBLE_CHARACTER } from '@dorkos/shared/untrusted-text';
import { WAKE_LIMITS, WakeStoreError } from './wake-types.js';

/**
 * The whole tag block. `\p{Cf}` misses its unassigned code points (U+E0000,
 * U+E0002 to U+E001F), which still render as nothing.
 */
const TAG_CHARACTER = /[\u{E0000}-\u{E007F}]/u;

/**
 * A label as §4.4 allows it: 1 to 80 characters on one line, with no control
 * or invisible characters, since a person reads it as plain text.
 *
 * @param label - The label asked for.
 * @throws {WakeStoreError} `invalid_input` otherwise.
 */
export function checkedLabel(label: string): string {
  const chars = [...label].length;
  if (label.trim().length === 0 || chars > WAKE_LIMITS.labelMaxChars) {
    throw new WakeStoreError(
      'invalid_input',
      `A label is 1 to ${WAKE_LIMITS.labelMaxChars} characters.`
    );
  }
  if (CONTROL_CHARACTER.test(label) || /[\u2028\u2029]/.test(label)) {
    throw new WakeStoreError('invalid_input', 'A label is one line of plain text.');
  }
  if (INVISIBLE_CHARACTER.test(label) || TAG_CHARACTER.test(label)) {
    throw new WakeStoreError('invalid_input', 'This label has a hidden character.');
  }
  return label;
}

/**
 * A deadline as §4.4 allows it: seven days after now when none is asked for;
 * otherwise at least a minute away and at most thirty days.
 *
 * @param notAfter - The deadline asked for, epoch ms.
 * @param now - Now, epoch ms.
 * @throws {WakeStoreError} `invalid_input` otherwise, naming the limit.
 */
export function checkedDeadline(notAfter: number | undefined, now: number): number {
  if (notAfter === undefined) return now + WAKE_LIMITS.defaultDeadlineMs;
  if (!Number.isSafeInteger(notAfter)) {
    throw new WakeStoreError('invalid_input', 'A deadline is a time in epoch milliseconds.');
  }
  if (notAfter - now < WAKE_LIMITS.minDeadlineMs) {
    throw new WakeStoreError('invalid_input', 'A deadline must be at least a minute away.');
  }
  if (notAfter - now > WAKE_LIMITS.maxDeadlineMs) {
    throw new WakeStoreError('invalid_input', 'A deadline can be at most thirty days away.');
  }
  return notAfter;
}

/**
 * What a registration watches, as its canonical entity reference, or `null`
 * when it is absent, too long or not a reference (§4.1).
 *
 * @param watches - What the mini app said it watches.
 */
export function watchesRefOf(watches: string | null | undefined): string | null {
  if (!watches || watches.length > WAKE_LIMITS.watchesMaxChars) return null;
  const parsed = parseEntityRef(watches);
  if (!parsed.ok) return null;
  try {
    const canonical = formatEntityRef(parsed.value);
    return canonical.length <= WAKE_LIMITS.watchesMaxChars ? canonical : null;
  } catch {
    return null;
  }
}
