import {
  HEARTBEAT_PAYLOAD_EXAMPLE,
  INSTALL_PAYLOAD_EXAMPLE,
  USAGE_PAYLOAD_EXAMPLE,
} from '@dorkos/shared/telemetry-payloads';

/**
 * A UUID, shortened for display to its first block and an ellipsis, so a payload
 * line fits a phone-width card. The ids are made up either way.
 */
const UUID_PATTERN = /([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Pretty-print an example payload, with its ids shortened. */
function preview(payload: unknown): string {
  return JSON.stringify(payload, null, 2).replace(UUID_PATTERN, '$1-…');
}

/** One anonymous channel's preview: its tab label, a made-up payload and a caption. */
export interface TelemetryPayloadPreview {
  /** The config flag this channel lives under in `telemetry`. */
  channel: 'heartbeat' | 'install' | 'usage';
  /** The tab label. */
  label: string;
  /** The example payload, pretty-printed as it travels, with ids shortened. */
  json: string;
  /** One plain line on when it sends and what to know about it. */
  note: string;
}

/**
 * The previews for the three channels a "yes" turns on, in the order the
 * consent surfaces show them (DOR-4993: the card used to preview the heartbeat
 * alone). The payloads come from `@dorkos/shared/telemetry-payloads`, typed by
 * the shapes the senders build and tested against the real senders, so what is
 * shown cannot drift from what leaves the computer.
 *
 * Lives in the config entity, the lowest layer the consent features share, so
 * it is defined once and imported, never duplicated across features.
 */
export const TELEMETRY_PAYLOAD_PREVIEWS: readonly TelemetryPayloadPreview[] = [
  {
    channel: 'heartbeat',
    label: 'Daily ping',
    json: preview(HEARTBEAT_PAYLOAD_EXAMPLE),
    note: 'Once a day. The id is random, not you.',
  },
  {
    channel: 'install',
    label: 'Installs',
    json: preview(INSTALL_PAYLOAD_EXAMPLE),
    note: 'One per install. Packages outside the marketplaces DorkOS ships with send a scrambled name.',
  },
  {
    channel: 'usage',
    label: 'Usage',
    json: preview(USAGE_PAYLOAD_EXAMPLE),
    note: 'A few events, like app start, sent in small batches.',
  },
];
