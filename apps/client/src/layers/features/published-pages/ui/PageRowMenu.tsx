import { MoreHorizontal } from 'lucide-react';
import { openExternalLink } from '@/layers/shared/lib';
import {
  Button,
  ResponsiveDropdownMenu,
  ResponsiveDropdownMenuContent,
  ResponsiveDropdownMenuItem,
  ResponsiveDropdownMenuSeparator,
  ResponsiveDropdownMenuTrigger,
} from '@/layers/shared/ui';
import type { PageRowActions } from './PageRowDialogs';

/** Props for {@link PageRowMenu}. */
interface PageRowMenuProps {
  actions: PageRowActions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * A row's ⋯ menu (spec §3): Open, Copy link, Share, Update from source,
 * Details, then Stop sharing and Take down. A dropdown on a computer, a
 * bottom sheet on a phone. Out of the tab order: the row's own keys open it.
 */
export function PageRowMenu({ actions, open, onOpenChange }: PageRowMenuProps) {
  const { page } = actions;
  return (
    <ResponsiveDropdownMenu open={open} onOpenChange={onOpenChange}>
      <ResponsiveDropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          tabIndex={-1}
          className="relative z-10 shrink-0 max-md:size-11"
          disabled={actions.takingDown}
          aria-label={`More for ${page.title}`}
        >
          <MoreHorizontal className="size-(--size-icon-sm) max-md:size-(--size-icon-md)" />
        </Button>
      </ResponsiveDropdownMenuTrigger>
      <ResponsiveDropdownMenuContent align="end" className="w-52">
        <ResponsiveDropdownMenuItem onSelect={() => openExternalLink(page.link)}>
          Open
        </ResponsiveDropdownMenuItem>
        <ResponsiveDropdownMenuItem onSelect={() => void actions.copyLink()}>
          Copy link
        </ResponsiveDropdownMenuItem>
        <ResponsiveDropdownMenuItem onSelect={() => actions.setSharing(true)}>
          Share…
        </ResponsiveDropdownMenuItem>
        <ResponsiveDropdownMenuItem
          disabled={actions.updating || actions.takingDown}
          onSelect={() => void actions.runUpdate()}
        >
          {actions.updating ? 'Updating…' : 'Update from source'}
        </ResponsiveDropdownMenuItem>
        <ResponsiveDropdownMenuSeparator />
        <ResponsiveDropdownMenuItem onSelect={() => actions.setDetails(true)}>
          Details
        </ResponsiveDropdownMenuItem>
        <ResponsiveDropdownMenuSeparator />
        {actions.shared && (
          <ResponsiveDropdownMenuItem
            disabled={actions.unsharing}
            onSelect={() => actions.setStopping(true)}
          >
            {actions.unsharing ? 'Stopping…' : 'Stop sharing'}
          </ResponsiveDropdownMenuItem>
        )}
        <ResponsiveDropdownMenuItem
          className="text-destructive"
          onSelect={() => actions.setConfirming(true)}
        >
          {actions.takingDown ? 'Taking down…' : 'Take down…'}
        </ResponsiveDropdownMenuItem>
      </ResponsiveDropdownMenuContent>
    </ResponsiveDropdownMenu>
  );
}
