import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import type { TurnUsageReport } from '@dorkos/shared/turn-port';
import { useTransport } from '@/layers/shared/model';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Spinner,
} from '@/layers/shared/ui';
import { TURN_USAGE_QUERY_KEY } from '../model/use-usage-data';

/**
 * The Usage view's ⋯ menu with its one item, "Clear usage history…", and the
 * confirm behind it (DOR-5729). It always clears every turn's usage on this
 * computer, never a range; the chats stay. There is no undo.
 */
export function ClearUsageHistory() {
  const transport = useTransport();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const clear = async () => {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      await transport.clearTurnUsage();
      // Every read on screen goes empty at once; the refetch then confirms it.
      client.setQueriesData<TurnUsageReport>({ queryKey: TURN_USAGE_QUERY_KEY }, (old) =>
        old ? { ...old, groups: [], nextCursor: null, since: null } : old
      );
      void client.invalidateQueries({ queryKey: TURN_USAGE_QUERY_KEY });
      setOpen(false);
      toast.success('Usage history cleared.');
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto shrink-0 max-sm:min-h-11 max-sm:min-w-11"
            aria-label="Usage options"
          >
            <MoreHorizontal className="size-(--size-icon-sm) max-sm:size-(--size-icon-md)" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setFailed(false);
              setOpen(true);
            }}
          >
            Clear usage history…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !pending) setOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear usage history?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  This deletes the tokens and cost recorded for every agent turn on this computer.
                </p>
                <p>Your chats stay. This can’t be undone.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failed && (
            <p role="alert" className="text-destructive text-sm">
              Couldn’t clear usage history. Try again.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                void clear();
              }}
            >
              {pending && <Spinner size="xs" className="mr-1.5" />}
              Clear history
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
