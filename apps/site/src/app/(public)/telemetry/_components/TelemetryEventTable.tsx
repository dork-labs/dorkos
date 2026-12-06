import {
  TELEMETRY_REGISTRY,
  telemetryEntryFields,
  type TelemetryEntryChannel,
  type TelemetryRegistryEntry,
} from '@dorkos/shared/telemetry-registry';

/** The name each channel goes by on this page and in the Privacy and Data tab. */
const CHANNEL_LABELS: Record<TelemetryEntryChannel, string> = {
  heartbeat: 'Daily heartbeat',
  install: 'Install counts',
  usage: 'Feature usage',
  errorReporting: 'Crash reports',
  aiMetadata: 'AI run summaries',
  'owner-test': 'Your Test button',
};

/** An entry's fields as the page shows them. */
function fieldList(entry: TelemetryRegistryEntry): string {
  return telemetryEntryFields(entry).join(', ') || 'none';
}

/**
 * Every event DorkOS can send, rendered from the telemetry registry in
 * `@dorkos/shared/telemetry-registry`: the same list every sender checks a
 * message against before it leaves, and the ingest checks on arrival. Nothing
 * here is written by hand, so the page cannot drift from the code. On a phone
 * each event is a short labelled list; from `sm` up it is one table.
 */
export function TelemetryEventTable() {
  return (
    <>
      <ul className="space-y-3 sm:hidden" aria-label="Every event DorkOS can send">
        {TELEMETRY_REGISTRY.map((entry) => (
          <li key={entry.name} className="border-warm-gray-light/30 rounded-xl border p-4 text-sm">
            <dl className="space-y-2">
              <div>
                <dt className="text-charcoal font-semibold">Event</dt>
                <dd>
                  <span className="text-charcoal block font-mono break-words">{entry.name}</span>
                  <span className="text-warm-gray block">{CHANNEL_LABELS[entry.channel]}</span>
                </dd>
              </div>
              <div>
                <dt className="text-charcoal font-semibold">Sent</dt>
                <dd className="text-warm-gray">{entry.when}</dd>
              </div>
              <div>
                <dt className="text-charcoal font-semibold">Fields</dt>
                <dd className="text-warm-gray font-mono break-words">{fieldList(entry)}</dd>
              </div>
              <div>
                <dt className="text-charcoal font-semibold">Why</dt>
                <dd className="text-warm-gray">{entry.why}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <div className="border-warm-gray-light/30 hidden rounded-xl border sm:block">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">Every event DorkOS can send</caption>
          <thead>
            <tr className="border-warm-gray-light/30 border-b bg-black/[0.03]">
              <th scope="col" className="text-charcoal p-3 font-semibold">
                Event
              </th>
              <th scope="col" className="text-charcoal p-3 font-semibold">
                Sent
              </th>
              <th scope="col" className="text-charcoal p-3 font-semibold">
                Fields
              </th>
              <th scope="col" className="text-charcoal p-3 font-semibold">
                Why
              </th>
            </tr>
          </thead>
          <tbody>
            {TELEMETRY_REGISTRY.map((entry) => (
              <tr key={entry.name} className="border-warm-gray-light/30 border-b last:border-0">
                <th scope="row" className="p-3 align-top font-normal">
                  <span className="text-charcoal block font-mono break-all">{entry.name}</span>
                  <span className="text-warm-gray block">{CHANNEL_LABELS[entry.channel]}</span>
                </th>
                <td className="text-warm-gray p-3 align-top">{entry.when}</td>
                <td className="text-warm-gray p-3 align-top font-mono break-all">
                  {fieldList(entry)}
                </td>
                <td className="text-warm-gray p-3 align-top">{entry.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
