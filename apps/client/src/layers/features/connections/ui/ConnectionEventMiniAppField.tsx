import type { ConnectionEventSourceStatus } from '@dorkos/shared/connector-event-schemas';
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/layers/shared/ui';

type MiniAppReceiver = NonNullable<ConnectionEventSourceStatus['miniApps']>[number];

/**
 * The mini apps that may receive `eventType` from this connection, in the
 * order the server listed them. Empty until an event type is chosen.
 */
export function miniAppsFor(
  miniApps: ConnectionEventSourceStatus['miniApps'],
  eventType: string | undefined
): MiniAppReceiver[] {
  if (!eventType) return [];
  return (miniApps ?? []).filter((app) => app.eventTypes.includes(eventType));
}

/** Pick the mini app that receives a notification in place of an agent (one-wake §10.3). */
export function ConnectionEventMiniAppField({
  id,
  choices,
  value,
  onChange,
}: {
  id: string;
  choices: MiniAppReceiver[];
  value: string;
  onChange: (extensionId: string) => void;
}) {
  return (
    <>
      <Label htmlFor={id}>Mini app</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} aria-label="Mini app">
          <SelectValue placeholder="Choose a mini app" />
        </SelectTrigger>
        <SelectContent>
          {choices.map((app) => (
            <SelectItem key={app.id} value={app.id}>
              {app.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
