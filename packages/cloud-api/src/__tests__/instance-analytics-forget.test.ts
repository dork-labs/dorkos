/**
 * A linked machine asking DorkOS Cloud to forget its own install's analytics
 * (`instance-analytics-forget.ts`): the one id it names, and the two answers
 * the app acts on.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  InstanceAnalyticsForgetRequestSchema,
  InstanceAnalyticsForgetResponseSchema,
  V1_ROUTES,
} from '../index.js';

const fixturesRoot = path.resolve(import.meta.dirname, '..', '..', 'fixtures', 'v1');

describe('instance analytics forget', () => {
  it('hangs off the instance paths and names one install id, so it cannot name an account or a person', () => {
    expect(V1_ROUTES.instancesAnalyticsForget.startsWith('/v1/instances/')).toBe(true);
    expect(Object.keys(InstanceAnalyticsForgetRequestSchema.shape)).toEqual([
      'telemetryInstanceId',
    ]);
    expect(
      InstanceAnalyticsForgetRequestSchema.parse({
        telemetryInstanceId: 'install-0001',
        accountId: 'other',
      })
    ).toEqual({ telemetryInstanceId: 'install-0001' });
  });

  it('answers with exactly two statuses, so the app knows when to fall back', () => {
    expect(InstanceAnalyticsForgetResponseSchema.shape.status.options).toEqual([
      'requested',
      'not_linked',
    ]);
    const notLinked = JSON.parse(
      readFileSync(path.join(fixturesRoot, 'instances/analytics-forget-not-linked.json'), 'utf8')
    ) as unknown;
    expect(InstanceAnalyticsForgetResponseSchema.parse(notLinked).status).toBe('not_linked');
  });
});
