import { useLayoutEffect, useRef } from 'react';
import {
  Button,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/layers/shared/ui';
import {
  APP_ROW_TITLE,
  LIST_CHANGED,
  allowActions,
  allowNotes,
  beforeAllow,
  type ListedApp,
} from '../../lib/app-rows-view';
import { STATE_LABEL } from '../../lib/permission-copy';
import type { AppAllowStep } from '../../model/use-app-switch';

/** Props for {@link AllowAppDialog}. */
export interface AllowAppDialogProps {
  step: AppAllowStep;
  /** The app whose rows change. */
  app: ListedApp;
  /** Whose choice it is: an agent's name, or "everyone". */
  who: string;
  /** Devices on the network are let in. */
  networkOpen: boolean;
  /** The save is running. */
  pending: boolean;
}

/**
 * The step before Allow on a whole app: every row that changes, with its old and new value. It saves
 * what it lists and nothing else. Cancel has focus first.
 *
 * @param props - See {@link AllowAppDialogProps}.
 */
export function AllowAppDialog({ step, app, who, networkOpen, pending }: AllowAppDialogProps) {
  const { open, rows } = step;
  const cancel = useRef<HTMLButtonElement>(null);
  // No trigger opens this dialog, so note what had focus before it does.
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement as HTMLElement | null;
  }, [open]);

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) step.close();
      }}
    >
      <ResponsiveDialogContent
        className="!min-h-0 sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancel.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus();
        }}
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{allowActions(rows.length)}?</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {app.label}, for {who}.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-3">
          {/* Always in the page, so a screen reader hears it arrive. */}
          <p role="status" className="text-sm empty:hidden">
            {step.changed ? LIST_CHANGED : null}
          </p>
          <ul aria-label="What changes" className="space-y-2 text-sm sm:space-y-1">
            {rows.map((row) => (
              <li
                key={row.id}
                className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
              >
                <span className="shrink-0">{APP_ROW_TITLE[row.kind]}</span>
                <span className="text-muted-foreground min-w-0 text-xs sm:text-right">
                  {beforeAllow(row)} to {STATE_LABEL.allowed}
                </span>
              </li>
            ))}
          </ul>
          <div className="text-muted-foreground space-y-1 text-xs">
            {allowNotes(rows, networkOpen, app.id === 'every').map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="gap-2">
          <Button ref={cancel} variant="secondary" onClick={step.close} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={step.confirm} disabled={pending || rows.length === 0}>
            {allowActions(rows.length)}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
