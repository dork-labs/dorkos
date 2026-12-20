import { useState } from 'react';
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
import { useLinkUnavailable, usePageShare } from '../model/use-published-pages';

/** Props for {@link ShareDialog}. */
export interface ShareDialogProps {
  /** The page to share. */
  page: PageRow;
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close it. */
  onOpenChange: (open: boolean) => void;
  /** Ask to stop sharing; the row confirms first, since sharing again makes a new password. */
  onStopSharing: () => void;
}

/** Who can open the page now, in a person's words. */
function statusLine(page: PageRow): string {
  if (page.waysIn.link) return 'Anyone with the link can open it.';
  if (page.waysIn.list) return 'Shared from your DorkOS Publish account.';
  return page.waysIn.password ? 'People with the password can open it.' : 'Only you can open it.';
}

/**
 * Share one page (spec `publish-and-share` §12.3): turn the password on, make
 * a new one, let anyone with the link open it, or stop sharing. A new password
 * is shown here once, to be copied; nothing keeps it. While DorkOS Publish
 * says sharing by link isn't available yet, that option stays off and says why.
 */
export function ShareDialog({ page, open, onOpenChange, onStopSharing }: ShareDialogProps) {
  const share = usePageShare('share');
  const renew = usePageShare('new-password');
  const byLink = usePageShare('link');
  const linkUnavailable = useLinkUnavailable();
  const [password, setPassword] = useState<string | null>(null);
  const busy = share.isPending || renew.isPending || byLink.isPending;
  // Once the link is known to be unavailable, the option itself says so: not twice.
  const error = share.error ?? renew.error ?? (linkUnavailable ? null : byLink.error);
  const shared = Object.values(page.waysIn).some(Boolean);

  function close(next: boolean) {
    if (!next) {
      // The password leaves with the dialog: it is never shown again.
      setPassword(null);
      share.reset();
      renew.reset();
      byLink.reset();
    }
    onOpenChange(next);
  }

  async function makePassword(kind: 'share' | 'new-password') {
    const answer = await (kind === 'share' ? share : renew).run(page);
    if (answer?.password) setPassword(answer.password);
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={close}>
      <ResponsiveDialogContent className="!min-h-0 sm:max-w-md">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Share “{page.title}”</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{statusLine(page)}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody alignWithHeader className="space-y-3">
          {password ? (
            <PasswordReveal password={password} />
          ) : !shared ? (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                Turn on a password, and anyone you give it to can open this page.
              </p>
              <Button disabled={busy} onClick={() => void makePassword('share')}>
                {share.isPending ? 'Turning on…' : 'Turn on password'}
              </Button>
            </div>
          ) : page.waysIn.password ? (
            <div className="space-y-2">
              {/* Nobody can read a password after it was shown, an agent's share included. */}
              <p className="text-muted-foreground text-sm">
                The password isn’t shown again. Make a new one to get one you can copy.
              </p>
              <Button disabled={busy} onClick={() => void makePassword('new-password')}>
                {renew.isPending ? 'Making one…' : 'New password'}
              </Button>
              <p className="text-muted-foreground text-xs">The old password stops working.</p>
            </div>
          ) : null}
          {!password && !page.waysIn.link && (
            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {linkUnavailable
                  ? 'Sharing by link isn’t available yet.'
                  : page.waysIn.password
                    ? 'Or let anyone with the link open it. The password stops working.'
                    : 'Or let anyone with the link open it.'}
              </p>
              <Button
                variant="secondary"
                disabled={busy || linkUnavailable}
                onClick={() => void byLink.run(page)}
              >
                {byLink.isPending ? 'Turning on…' : 'Share by link'}
              </Button>
            </div>
          )}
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
              // Pulled out by its own padding, so its label lines up with the body text.
              className="text-destructive hover:text-destructive sm:-ml-4"
              disabled={busy}
              onClick={() => {
                close(false);
                onStopSharing();
              }}
            >
              Stop sharing
            </Button>
          ) : (
            <span />
          )}
          <Button variant={password ? undefined : 'secondary'} onClick={() => close(false)}>
            {password ? 'Done' : 'Close'}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** The one time a password is shown: copy it now. */
function PasswordReveal({ password }: { password: string }) {
  const { copied, failed, copy } = useCopyFeedback({ timeoutMs: 2000 });
  return (
    <div className="space-y-2">
      {/* Stretched, so the box and Copy share one height however the password wraps. */}
      <div className="flex items-stretch gap-2">
        <code className="bg-muted flex min-w-0 flex-1 items-center rounded-md px-3 py-2 font-mono text-sm break-all select-all max-sm:min-h-11">
          {password}
        </code>
        {/* A fixed width, so "Copied" never moves the box. */}
        <Button
          variant="secondary"
          size="sm"
          className="h-auto min-w-20 shrink-0 md:h-auto"
          onClick={() => void copy(password)}
          aria-label="Copy password"
        >
          {copied ? 'Copied' : failed ? 'Try again' : 'Copy'}
        </Button>
      </div>
      <p className="text-sm font-medium">Copy this password now. It won’t be shown again.</p>
    </div>
  );
}
