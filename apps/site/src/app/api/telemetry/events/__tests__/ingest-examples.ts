/**
 * One made-up, valid example of every event the events ingest takes, shared by
 * the ingest's tests.
 */
import type {
  TelemetryIngestEventName,
  TelemetryWirePayloads,
} from '@dorkos/shared/telemetry-registry';

export const envelope = {
  distinctId: '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4',
  timestamp: '2026-12-03T09:30:00.000Z',
  dorkosVersion: '0.144.0',
};

/**
 * One made-up, valid example of every registered event this ingest takes. Typed
 * by the registry, so a new event that rides `/api/telemetry/events` does not
 * compile until it has an example here.
 */
export const EXAMPLES: { [N in TelemetryIngestEventName]: TelemetryWirePayloads[N] } = {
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
  app_updated: {
    event: 'app_updated',
    properties: { from: '0.146.0', to: '0.147.0', channel: 'desktop' },
    ...envelope,
  },
  onboarding_step_completed: {
    event: 'onboarding_step_completed',
    properties: { step: 'meet-dorkbot' },
    ...envelope,
  },
  onboarding_completed: { event: 'onboarding_completed', properties: {}, ...envelope },
  telemetry_choice_made: {
    event: 'telemetry_choice_made',
    properties: { surface: 'card', regionGated: false },
    ...envelope,
  },
  server_restarted: {
    event: 'server_restarted',
    properties: { reason: 'requested' },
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
