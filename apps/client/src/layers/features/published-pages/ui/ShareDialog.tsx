import { useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { toast } from 'sonner';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { useCopyFeedback } from '@/layers/shared/lib';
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
import { usePageShare } from '../model/use-published-pages';

/** Props for {@link ShareDialog}. */
export interface ShareDialogProps {
  /** The page to share. */
  page: PageRow;
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close it. */
  onOpenChange: (open: boolean) => void;
}

/** Who can open the page now, in a person's words. */
function statusLine(page: PageRow): string {
  if (page.waysIn.link || page.waysIn.list) return 'Shared on your DorkOS Publish account.';
  return page.waysIn.password ? 'People with the password can open it.' : 'Only you can open it.';
}

/**
 * Share one page by password (spec `publish-and-share` §12.3, password only):
 * turn the password on, make a new one, or stop sharing. A new password is
 * shown here once, to be copied; nothing keeps it.
 */
export function ShareDialog({ page, open, onOpenChange }: ShareDialogProps) {
  const share = usePageShare('share');
  const renew = usePageShare('new-password');
  const unshare = usePageShare('unshare');
  const [password, setPassword] = useState<string | null>(null);
  const busy = share.isPending || renew.isPending || unshare.isPending;
  const error = share.error ?? renew.error ?? unshare.error;
  const shared = Object.values(page.waysIn).some(Boolean);

  function close(next: boolean) {
    if (!next) {
      // The password leaves with the dialog: it is never shown again.
      setPassword(null);
      share.reset();
      renew.reset();
      unshare.reset();
    }
    onOpenChange(next);
  }

  async function makePassword(kind: 'share' | 'new-password') {
    const answer = await (kind === 'share' ? share : renew).run(page);
    if (answer?.password) setPassword(answer.password);
  }

  async function stopSharing() {
    if (await unshare.run(page)) {
      toast.success('Only you can open it again.');
      close(false);
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={close}>
      <ResponsiveDialogContent className="sm:max-w-md">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Share “{page.title}”</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{statusLine(page)}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-3">
          {password ? (
            <PasswordReveal password={password} />
          ) : !shared ? (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">Anyone with the password can open it.</p>
              <Button disabled={busy} onClick={() => void makePassword('share')}>
                {share.isPending ? 'Turning on…' : 'Turn on password'}
              </Button>
            </div>
          ) : page.waysIn.password ? (
            <div className="space-y-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void makePassword('new-password')}
              >
                {renew.isPending ? 'Making one…' : 'New password'}
              </Button>
              <p className="text-muted-foreground text-xs">The old password stops working.</p>
            </div>
          ) : null}
          {/* Amber, not red: a refusal here is never the person's doing. */}
          {error && (
            <p className="text-status-warning-fg text-sm" role="alert">
              {error}
            </p>
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="sm:justify-between">
          {shared && !password ? (
            <Button
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => void stopSharing()}
            >
              {unshare.isPending ? 'Stopping…' : 'Stop sharing'}
            </Button>
          ) : (
            <span />
          )}
          <Button variant={password ? undefined : 'outline'} onClick={() => close(false)}>
            {password ? 'Done' : 'Close'}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The one time a password is shown: copy it now. */
function PasswordReveal({ password }: { password: string }) {
  const { copied, failed, copy } = useCopyFeedback();
  return (
    <div className="border-primary/40 bg-primary/5 space-y-2 rounded-lg border p-3">
      <p className="text-sm font-medium">Copy this password now. It won’t be shown again.</p>
      <div className="flex items-center gap-2">
        <code className="bg-muted min-w-0 flex-1 rounded-md px-3 py-2 font-mono text-sm break-all">
          {password}
        </code>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground shrink-0 rounded-sm p-2.5 transition-colors"
          onClick={() => void copy(password)}
          aria-label={failed ? 'Couldn’t copy the password. Try again' : 'Copy the password'}
        >
          {copied ? (
            <Check className="text-status-success size-(--size-icon-sm)" />
          ) : failed ? (
            <X className="text-destructive size-(--size-icon-sm)" />
          ) : (
            <Copy className="size-(--size-icon-sm)" />
          )}
        </button>
      </div>
    </div>
  );
}
