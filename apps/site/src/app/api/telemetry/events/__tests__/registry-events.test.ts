import { beforeEach, describe, expect, it } from 'vitest';
import {
  TELEMETRY_REGISTRY,
  isTelemetryIngestEventName,
  type TelemetryIngestEventName,
  type TelemetryWirePayloads,
} from '@dorkos/shared/telemetry-registry';

import { resetEventsTelemetryRateLimit } from '@/lib/telemetry/events-rate-limit';

import { POST } from '../route';

const envelope = {
  distinctId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
  timestamp: '2026-12-03T09:30:00.000Z',
  dorkosVersion: '0.144.0',
};

/**
 * One made-up, valid example of every registered event this ingest takes. Typed
 * by the registry, so a new event that rides `/api/telemetry/events` does not
 * compile until it has an example here.
 */
const EXAMPLES: { [N in TelemetryIngestEventName]: TelemetryWirePayloads[N] } = {
  app_started: {
    event: 'app_started',
    properties: { os: 'darwin-arm64', runtimesConfigured: 2, $process_person_profile: false },
    ...envelope,
  },
  session_created: {
    event: 'session_created',
    properties: { runtime: 'codex' },
    ...envelope,
  },
  first_run_completed: {
    event: 'first_run_completed',
    properties: { installRef: 'k3j4mnb8x2qa', utmSource: 'hn' },
    ...envelope,
  },
  instance_active: { event: 'instance_active', properties: {}, ...envelope },
  workspace_snapshot: {
    event: 'workspace_snapshot',
    properties: {
      agents: '2-5',
      agentsCreated7d: '0',
      rooms: '1',
      directChats: '0',
      roomPeople: '1',
      chatConnections: '0',
      connectedApps: '1',
      schedules: '0',
      beatsOn: '0',
      workQueues: '0',
      miniApps: '0',
      packages: '1',
      workspaces: '0',
      runtimesConfigured: ['claude-code'],
      cloudLinked: false,
      tunnelRunning: false,
      pushOn: false,
      onboardingFinished: true,
      autonomyPreset: 'autonomy',
      $process_person_profile: false,
    },
    ...envelope,
  },
  $exception: {
    event: '$exception',
    properties: {
      $exception_list: [
        {
          type: 'TypeError',
          value: '',
          mechanism: { handled: false, synthetic: false },
          stacktrace: {
            type: 'raw',
            frames: [
              {
                platform: 'node:javascript',
                filename: 'apps/server/src/x.ts',
                function: 'run',
                in_app: true,
              },
            ],
          },
        },
      ],
      $exception_level: 'error',
      $process_person_profile: false,
      surface: 'server',
      release: 'dorkos@0.144.0',
      environment: 'production',
      os: 'linux-x64',
    },
    ...envelope,
  },
  $ai_generation: {
    event: '$ai_generation',
    properties: {
      $ai_trace_id: '3f3aa6bb-9f44-4f3a-bf67-7c6d2b9a1234',
      $ai_provider: 'opencode',
      $ai_latency: 3.1,
      $process_person_profile: false,
    },
    ...envelope,
  },
};

function post(events: unknown[]): Promise<Response> {
  return POST(
    new Request('https://dorkos.ai/api/telemetry/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
    })
  );
}

beforeEach(() => {
  resetEventsTelemetryRateLimit();
});

describe('POST /api/telemetry/events takes exactly what the telemetry registry lists', () => {
  it('has an example for every registered event that rides this ingest', () => {
    const ingestNames = TELEMETRY_REGISTRY.filter((entry) =>
      isTelemetryIngestEventName(entry.name)
    ).map((entry) => entry.name);
    expect(Object.keys(EXAMPLES).sort()).toEqual([...ingestNames].sort());
  });

  it('drops the owner’s test event: only its Test button sends it, never to this ingest', async () => {
    const test = {
      ...EXAMPLES.instance_active,
      event: 'telemetry_destination_test',
      properties: {},
    };
    expect(await (await post([test])).json()).toEqual({ ok: true, accepted: 0 });
  });

  it.each(Object.entries(EXAMPLES))('accepts a valid %s', async (_name, example) => {
    const res = await post([example]);
    expect(await res.json()).toEqual({ ok: true, accepted: 1 });
  });

  it('refuses a registered event that carries a content key', async () => {
    const leaky = {
      ...EXAMPLES.session_created,
      properties: { runtime: 'codex', prompt: 'Draft the Q3 plan' },
    };
    expect(await (await post([leaky])).json()).toEqual({ ok: true, accepted: 0 });
  });

  it('refuses the heartbeat and install payloads, which have their own routes', async () => {
    const res = await post([{ event: 'heartbeat_sent', properties: {}, ...envelope }]);
    expect(await res.json()).toEqual({ ok: true, accepted: 0 });
  });
});
