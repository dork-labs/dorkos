import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from 'lucide-react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import { useTheme } from '../model/use-theme';
import { Spinner } from './spinner';

/**
 * Theme-aware toast notification container with custom status icons.
 *
 * Toasts stay clickable over an open dialog. A modal dialog turns pointer events off for the
 * whole page, and closes on any press it sees outside itself. So visible toasts turn them back
 * on, and a press on one stops here, before the dialog's listener on the document.
 */
function Toaster({ ...props }: ToasterProps) {
  const { theme } = useTheme();

  return (
    <div onPointerDown={(event) => event.stopPropagation()}>
      <Sonner
        theme={theme as ToasterProps['theme']}
        className="toaster group [&_[data-sonner-toast][data-visible=true]]:pointer-events-auto"
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="text-status-warning-fg size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <Spinner />,
        }}
        style={
          {
            '--normal-bg': 'var(--color-popover)',
            '--normal-text': 'var(--color-popover-foreground)',
            '--normal-border': 'var(--color-border)',
            '--border-radius': 'var(--radius)',
          } as React.CSSProperties
        }
        {...props}
      />
    </div>
  );
}

export { Toaster };
