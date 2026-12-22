import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { formatRelativeTime } from '@/layers/shared/lib';
import {
  Badge,
  Button,
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/layers/shared/ui';
import { openerText, refusalText, whoCanOpen } from '../lib/page-copy';
import { usePageOpens, usePublishedPage } from '../model/use-published-pages';
import { ListAddForm } from './ListAddForm';

/** Props for {@link PageDetailsDialog}. */
export interface PageDetailsDialogProps {
  /** The page. */
  page: PageRow;
  /** Whether the dialog is open. */
  open: boolean;
  /** Open or close it. */
  onOpenChange: (open: boolean) => void;
}

/** A time as the list shows it, with the full time on hover. */
function When({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={at} title={date.toLocaleString()} className="text-muted-foreground text-xs">
      {formatRelativeTime(at)}
    </time>
  );
}

/**
 * One page in full (step 5, level with the account site): its link, who can
 * open it, the addresses on its list and a way to add one, its versions, and
 * who opened it. A link
 * or password opener is never named. Read only while the dialog is open.
 */
export function PageDetailsDialog({ page, open, onOpenChange }: PageDetailsDialogProps) {
  const detail = usePublishedPage(page.pageId, open);
  const opens = usePageOpens(page.pageId, open);
  const list = detail.data?.list ?? [];
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="!min-h-0 sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{page.title}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>{whoCanOpen(page.waysIn)}</ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody alignWithHeader className="space-y-5">
          <p className="text-muted-foreground font-mono text-xs break-all">{page.link}</p>
          <section className="space-y-3">
            {list.length > 0 && (
              <div className="space-y-1.5">
                <h3 className="text-sm font-medium">On its list</h3>
                <ul className="text-muted-foreground space-y-0.5 text-sm">
                  {list.map((entry) => (
                    <li key={`${entry.kind}:${entry.value}`} className="break-all">
                      {entry.kind === 'domain' ? `Anyone at ${entry.value}` : entry.value}
                    </li>
                  ))}
                </ul>
                {page.waysIn.link && (
                  <p className="text-muted-foreground text-xs">Not used while the link is on.</p>
                )}
              </div>
            )}
            <ListAddForm page={page} />
          </section>
          <section className="space-y-1.5">
            <h3 className="text-sm font-medium">Versions</h3>
            {detail.isPending ? (
              <p className="text-muted-foreground text-sm">Loading…</p>
            ) : detail.error ? (
              <p className="text-status-warning-fg text-sm" role="alert">
                {refusalText(detail.error)}
              </p>
            ) : (
              <ul className="space-y-1">
                {detail.data.versions.map((version) => (
                  <li key={version.version} className="flex items-center gap-2 text-sm">
                    <span>Version {version.version}</span>
                    {version.version === detail.data.page.shownVersion && (
                      <Badge tone="neutral">Shown</Badge>
                    )}
                    <When at={version.publishedAt} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="space-y-1.5">
            <h3 className="text-sm font-medium">Who opened it</h3>
            {opens.isPending ? (
              <p className="text-muted-foreground text-sm">Loading…</p>
            ) : opens.error ? (
              <p className="text-status-warning-fg text-sm" role="alert">
                {refusalText(opens.error)}
              </p>
            ) : opens.data.items.length === 0 ? (
              <p className="text-muted-foreground text-sm">Nobody has opened it yet.</p>
            ) : (
              <ul className="space-y-1">
                {opens.data.items.map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 break-all">{openerText(entry)}</span>
                    <When at={entry.at} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
