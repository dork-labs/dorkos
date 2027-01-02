import { describe, it, expect } from 'vitest';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';

import { deadSigninRuntimes, signinsEndedByKey } from '../lib/dead-signins';

/** One `signin.required` row, as the server writes it. */
function signinRow(
  runtime: string,
  at: string,
  extra: Partial<NotificationDTO> = {}
): NotificationDTO {
  return {
    id: `n-${runtime}-${at}`,
    kind: 'signin.required',
    tier: 'blocking',
    subject: { type: 'system', id: runtime },
    title: `Your ${runtime} sign-in stopped working`,
    createdAt: at,
    ...extra,
  };
}

/** The recovery row: a second row, already read, with `outcome: 'cleared'`. */
function recoveryRow(runtime: string, at: string): NotificationDTO {
  return signinRow(runtime, at, {
    title: `Your ${runtime} sign-in is working again`,
    resolvedAt: at,
    outcome: 'cleared',
    readAt: at,
  });
}

describe('deadSigninRuntimes', () => {
  it('names a runtime whose newest row is a raise', () => {
    expect(deadSigninRuntimes([signinRow('claude-code', '2026-09-01T10:00:00.000Z')])).toEqual([
      'claude-code',
    ]);
  });

  it('reads the newest row by timestamp, not by arrival order', () => {
    // A refetch can interleave a page with rows that arrived live. Taking the
    // first row per runtime would resurrect a sign-in that is fixed.
    const rows = [
      signinRow('claude-code', '2026-09-01T10:00:00.000Z'),
      recoveryRow('claude-code', '2026-09-01T10:05:00.000Z'),
    ];
    expect(deadSigninRuntimes(rows)).toEqual([]);
  });

  it('keeps Claude5 standing after Claude4 recovers', () => {
    expect(
      deadSigninRuntimes([
        signinRow('claude-code:/accounts/five', '2026-09-01T10:00:00.000Z'),
        signinRow('claude-code:/accounts/four', '2026-09-01T10:00:00.000Z'),
        recoveryRow('claude-code:/accounts/four', '2026-09-01T10:05:00.000Z'),
      ])
    ).toEqual(['claude-code:/accounts/five']);
  });
});

describe('signinsEndedByKey', () => {
  const ended = (at: string): NotificationDTO => ({
    ...recoveryRow('claude-code:/accounts/work', at),
    clearedBy: 'key',
  });

  it('names a sign-in whose newest row a saved key ended, and not one that came back', () => {
    expect(
      signinsEndedByKey([
        ended('2026-09-01T10:05:00.000Z'),
        recoveryRow('claude-code:/accounts/spare', '2026-09-01T10:05:00.000Z'),
      ])
    ).toEqual(['claude-code:/accounts/work']);
  });

  it('forgets it once the account signs in again', () => {
    expect(
      signinsEndedByKey([
        ended('2026-09-01T10:05:00.000Z'),
        recoveryRow('claude-code:/accounts/work', '2026-09-01T11:00:00.000Z'),
      ])
    ).toEqual([]);
  });
});
