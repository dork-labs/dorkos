/**
 * The PostHog wire format (DOR-5000): the `/batch/` body an operator's own
 * PostHog receives, which must match what dorkos.ai's ingest forwards.
 */
import { describe, expect, it } from 'vitest';

import type { PosthogDestination } from '../destinations.js';
import { encodePosthogRequests, POSTHOG_LIB } from '../formats/posthog.js';

const ID = '2f0b7d4e-5a61-4c3b-9e8f-1d2c3b4a5e6f';
const NOW = new Date('2026-12-06T10:00:00.000Z');
const DESTINATION: PosthogDestination = {
  id: 'env-posthog',
  format: 'posthog',
  host: 'https://posthog.example.test',
  key: 'phc_made_up_project_key',
};

describe('the PostHog /batch/ body', () => {
  it('maps every kind onto PostHog’s event shape, anonymous ones without a person', () => {
    const [request] = encodePosthogRequests(
      DESTINATION,
      [
        {
          name: 'session_created',
          payload: {
            event: 'session_created',
            properties: { runtime: 'codex', $process_person_profile: false },
            distinctId: ID,
            timestamp: '2026-12-06T09:59:00.000Z',
            dorkosVersion: '1.2.3',
          },
        },
        {
          name: 'heartbeat_sent',
          payload: {
            instanceId: ID,
            dorkosVersion: '1.2.3',
            os: 'linux-x64',
            runtimesConfigured: ['codex'],
            tunnelEnabled: false,
            cloudLinked: true,
            counts: { agents: '2-5', tasks: '1', relayAdapters: '0' },
          },
        },
        {
          name: 'package_installed',
          payload: {
            packageName: 'code-review',
            marketplace: 'dorkos-community',
            type: 'plugin',
            outcome: 'success',
            duration: '1-5s',
            installId: ID,
            dorkosVersion: '1.2.3',
            sourceType: 'github',
          },
        },
      ],
      NOW
    );

    expect(request.url).toBe('https://posthog.example.test/batch/');
    expect(JSON.parse(request.body)).toEqual({
      api_key: 'phc_made_up_project_key',
      historical_migration: false,
      batch: [
        {
          event: 'session_created',
          distinct_id: ID,
          timestamp: '2026-12-06T09:59:00.000Z',
          properties: {
            runtime: 'codex',
            $process_person_profile: false,
            dorkos_version: '1.2.3',
            $lib: POSTHOG_LIB,
            $geoip_disable: true,
          },
        },
        {
          event: 'heartbeat_sent',
          distinct_id: ID,
          timestamp: NOW.toISOString(),
          properties: {
            os: 'linux-x64',
            runtimesConfigured: ['codex'],
            tunnelEnabled: false,
            cloudLinked: true,
            counts: { agents: '2-5', tasks: '1', relayAdapters: '0' },
            dorkos_version: '1.2.3',
            $process_person_profile: false,
            $lib: POSTHOG_LIB,
            $geoip_disable: true,
          },
        },
        {
          event: 'package_installed',
          distinct_id: ID,
          timestamp: NOW.toISOString(),
          properties: {
            packageName: 'code-review',
            marketplace: 'dorkos-community',
            type: 'plugin',
            outcome: 'success',
            duration: '1-5s',
            sourceType: 'github',
            dorkos_version: '1.2.3',
            $process_person_profile: false,
            $lib: POSTHOG_LIB,
            $geoip_disable: true,
          },
        },
      ],
    });
    expect(request.printable).not.toContain('phc_made_up_project_key');
  });
});
