import type { TelemetryDestinationView } from '@dorkos/shared/telemetry-destinations';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from '@/layers/shared/ui';
import { changeError, destinationTitle } from '../../lib/telemetry-destination-lines';
import { useRemoveTelemetryDestination } from '../../model/use-telemetry-destinations';

interface RemoveDestinationDialogProps {
  /** The destination to remove. */
  destination: TelemetryDestinationView;
  /** Close, removed or not. */
  onClose: () => void;
  /** Where focus goes when the dialog closes. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * Remove a destination, focus on Cancel. Removing never asks "Confirm it's you": it only stops
 * sending.
 */
export function RemoveDestinationDialog({
  destination,
  onClose,
  onCloseAutoFocus,
}: RemoveDestinationDialogProps) {
  const remove = useRemoveTelemetryDestination();
  const secrets = destination.keySet || (destination.headerNames?.length ?? 0) > 0;

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose();
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">
            Remove {destinationTitle(destination)}?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p>Nothing more is sent there.</p>
              {secrets && <p>Its saved keys are deleted from this computer.</p>}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {remove.isError && (
          <p role="alert" className="text-destructive text-sm">
            {changeError(remove.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending} className="max-sm:h-11">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="max-sm:h-11"
            disabled={remove.isPending}
            aria-busy={remove.isPending}
            onClick={() => remove.mutate(destination.id, { onSuccess: onClose })}
          >
            Remove destination
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
