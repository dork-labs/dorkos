/**
 * What a "Confirm it's you" hold on a destination door binds (DOR-5000).
 *
 * A hold is bound to everything that decides what runs, each secret by name
 * only (`ConfirmFirstSheet.bound`): what runs on confirm is the held action
 * itself, so the binding never needs a key or a header value.
 *
 * @module services/telemetry/sink/destination-holds
 */
import type {
  TelemetryDestinationAddInput,
  TelemetryDestinationUpdateInput,
} from '@dorkos/shared/telemetry-destinations';

import type { TelemetryDestinationStore } from './destination-store.js';

/**
 * An add or a change as its hold binds it: a project key as the word that it
 * is set, headers by name.
 *
 * @param input - The add or change as parsed.
 */
export function boundDestinationInput(
  input: TelemetryDestinationAddInput | TelemetryDestinationUpdateInput
): unknown {
  const { projectKey, headers, ...plain } = input;
  return {
    ...plain,
    ...(projectKey !== undefined ? { projectKey: 'set' } : {}),
    ...(headers !== undefined ? { headerNames: headers.map((header) => header.name) } : {}),
  };
}

/**
 * Whether dorkos.ai is a destination now, as the built-in hold binds it, so
 * turning it back on runs only against the state it was confirmed in.
 *
 * @param store - The owner's destinations.
 */
export function builtInState(store: TelemetryDestinationStore): string {
  return JSON.stringify({ alsoSendToDorkos: store.alsoSendToDorkos() });
}
