import { useId, useState } from 'react';

import { TELEMETRY_CHANNEL_PREVIEWS, type TelemetryPreviewChannel } from '../lib/telemetry-payload';
import { TelemetryPayloadToggle } from './TelemetryPayloadToggle';

/**
 * One channel's "See what's sent" sample, for a settings row: a toggle that
 * opens a made-up example of that channel's message and a plain caption.
 * Collapsed by default, so the settings list stays a list.
 *
 * Open, the sample is as tall as its payload and never scrolls inside itself
 * (DOR-4999): long lines wrap anywhere, so the page is the only thing that
 * scrolls. The consent card keeps its own tabbed block
 * ({@link TelemetryPayloadBlock}), sized for a dialog.
 *
 * @param channel - The config flag of the channel whose sample to show.
 */
export function TelemetryChannelSample({ channel }: { channel: TelemetryPreviewChannel }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const preview = TELEMETRY_CHANNEL_PREVIEWS[channel];

  return (
    <div className="space-y-2">
      <TelemetryPayloadToggle
        open={open}
        onToggle={() => setOpen((v) => !v)}
        subject={preview.label}
        controls={open ? regionId : undefined}
      />
      {open && (
        <div id={regionId} className="space-y-1.5">
          <pre
            role="region"
            aria-label={`${preview.label} example`}
            className="text-muted-foreground bg-background/60 rounded-md border p-3 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap"
          >
            <code>{preview.json}</code>
          </pre>
          <p className="text-muted-foreground text-xs">{preview.note}</p>
        </div>
      )}
    </div>
  );
}
