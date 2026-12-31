/**
 * The Transport slice for a connected app's two write switches: writes back (DOR-4794) and team
 * writes.
 *
 * @module shared/transport-connector-writes-back
 */
import type {
  ConnectorTeamWritesChange,
  ConnectorTeamWritesDismiss,
  ConnectorWritesBackChange,
  ConnectorWritesBackChangeRequest,
  ConnectorWritesBackRead,
} from './connector-exclusion-schemas.js';

/** What agents may write to a connected app without asking: one read, and a change per switch. */
export interface ConnectorWritesBackTransport {
  /** Read both switches for one connected app. Each is off until the owner turns it on. */
  getConnectorWritesBack(connectionId: string): Promise<ConnectorWritesBackRead>;
  /**
   * Turn it on or off. Turning it on needs `confirmsNoOutsideSync: true` and
   * waits for "Confirm it's you" before it resolves; turning it off answers at once.
   */
  setConnectorWritesBack(
    connectionId: string,
    change: ConnectorWritesBackChangeRequest
  ): Promise<ConnectorWritesBackChange>;
  /**
   * Let agents the owner made change issues and comments there without asking, or stop it.
   * Turning it on says the person confirmed nothing posted there leaves the team, and waits for
   * "Confirm it's you"; turning it off answers at once.
   */
  setConnectorTeamWrites(connectionId: string, on: boolean): Promise<ConnectorTeamWritesChange>;
  /** Answer the waiting team-writes offer with "Not now". It turns nothing on or off. */
  dismissConnectorTeamWritesOffer(connectionId: string): Promise<ConnectorTeamWritesDismiss>;
}
