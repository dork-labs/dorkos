/**
 * `GET /api/feedback/mine` on the capability mount (`feedback.list_mine`, DOR-4978):
 * this install's own reports, read from the feedback site (feedback-pipeline Part 4).
 * The site read is a plain fake handed in as the capability's deps.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect, vi } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import { swappableServer } from '@dorkos/test-utils/listening-server';

import { honoGroupListener } from '../../http/__tests__/hono-group-listener.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { capabilityGroup } from '../../http/__tests__/capability-group.js';
import { feedbackDomain } from '../../services/telemetry/reporters/feedback-history-capability.js';

const fixtureTarget = swappableServer();

// The `/api` chain reads login and the host settings from a real, empty config.
let home: string;
beforeAll(() => {
  home = mkdtempSync(path.join(tmpdir(), 'feedback-mine-'));
  initConfigManager(home);
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** The site read behind `feedback.list_mine`. */
const mockListMyFeedback = vi.fn();

describe('GET /api/feedback/mine (feedback-pipeline Part 4)', () => {
  /** The capability mount, serving `feedback.list_mine` over the mocked site read. */
  const buildMineApp = () =>
    honoGroupListener(
      capabilityGroup(feedbackDomain, {
        feedbackHistoryDeps: { list: mockListMyFeedback },
        feedbackSendDeps: {} as never, // sending is `feedback.test.ts`'s
      })
    );

  it('returns the items the site read resolved', async () => {
    const items = [
      {
        id: 'row-1',
        kind: 'bug' as const,
        message: 'it broke',
        status: 'in_progress' as const,
        createdAt: '2026-08-01T00:00:00.000Z',
        hasScreenshot: false,
        hasTranscript: false,
      },
    ];
    mockListMyFeedback.mockResolvedValue(items);

    const res = await request(fixtureTarget.mount(buildMineApp())).get('/api/feedback/mine');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(items);
    expect(mockListMyFeedback).toHaveBeenCalledOnce();
  });

  it('returns 502 when the site read throws (site unreachable or non-OK)', async () => {
    mockListMyFeedback.mockRejectedValue(new Error('Feedback tracking read failed: HTTP 500'));

    const res = await request(fixtureTarget.mount(buildMineApp())).get('/api/feedback/mine');

    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({
      code: 'upstream_unavailable',
      detail: 'Couldn’t reach the feedback service.',
    });
  });
});
