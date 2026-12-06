import { siteUrl } from '@dorkos/shared/links';
import { useState } from 'react';

import { TelemetryPayloadBlock, TelemetryPayloadToggle } from '@/layers/entities/config';

/**
 * The exact payload, one click away, and the full contract. Every variant of
 * the first-run sharing card shows the same disclosure, collapsed by default:
 * a toggle, never a wall of JSON.
 */
export function TelemetryPayloadDisclosure() {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <TelemetryPayloadToggle open={expanded} onToggle={() => setExpanded((v) => !v)} />
        <a
          href={siteUrl('/telemetry')}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-foreground text-xs font-medium underline underline-offset-2"
        >
          Full contract
        </a>
      </div>
      {expanded && <TelemetryPayloadBlock />}
    </div>
  );
}
