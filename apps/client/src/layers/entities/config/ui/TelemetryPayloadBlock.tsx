import { cn } from '@/layers/shared/lib';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/layers/shared/ui';
import { TELEMETRY_PAYLOAD_PREVIEWS } from '../lib/telemetry-payload';

/**
 * A made-up example of every payload the anonymous channels send, one tab per
 * channel (daily ping, installs, usage), each in a monospace block with a plain
 * caption. "Share" turns all three on, so all three are shown, not only the
 * heartbeat (DOR-4993). Tabs keep the block one payload tall, so the consent
 * buttons stay in reach on a phone.
 *
 * The single source of the payloads' on-screen markup, shared by every
 * telemetry surface (consent dialog, privacy settings), so what leaves the
 * machine reads the same everywhere.
 *
 * @param className - Optional classes for the outer wrapper.
 */
export function TelemetryPayloadBlock({ className }: { className?: string }) {
  return (
    <Tabs defaultValue="heartbeat" className={cn('text-left', className)}>
      <TabsList className="grid w-full grid-cols-3">
        {TELEMETRY_PAYLOAD_PREVIEWS.map((preview) => (
          <TabsTrigger key={preview.channel} value={preview.channel} className="text-xs">
            {preview.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {TELEMETRY_PAYLOAD_PREVIEWS.map((preview) => (
        <TabsContent key={preview.channel} value={preview.channel} className="space-y-1.5">
          <pre
            role="region"
            aria-label={`${preview.label} example`}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users must be able to scroll a line wider than the card.
            tabIndex={0}
            className="text-muted-foreground bg-background/60 focus-ring max-w-full overflow-x-auto rounded-md border p-3 text-xs break-words whitespace-pre-wrap"
          >
            <code>{preview.json}</code>
          </pre>
          <p className="text-muted-foreground text-xs">{preview.note}</p>
        </TabsContent>
      ))}
    </Tabs>
  );
}
