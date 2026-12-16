/**
 * Parts of an Installed row, kept out of `InstalledPackagesView` so that file
 * stays readable: the held-back notice (DOR-2306), the Update and Undo update
 * buttons, and the notes a package keeps about its npm libraries (DOR-1341,
 * DOR-2395).
 *
 * @module features/marketplace/ui/InstalledRowParts
 */
import { AlertTriangle, RefreshCw, ShieldAlert, Undo2 } from 'lucide-react';
import type { InstalledPackage } from '@dorkos/shared/marketplace-schemas';
import { Button } from '@/layers/shared/ui';
import type { FocusRescue } from '../model/use-focus-rescue';
import { formatCheckVersion, type RowUpdateState } from '../lib/installed-updates';
import { auditFindingParts } from '../lib/audit-findings';

/**
 * Says a global package is held back from every session, why, and (when it can
 * be put on a card) offers to ask again, so a package never just vanishes from
 * sessions without a word (DOR-2306).
 */
export function HeldBackNotice({
  heldBack,
  label,
  onReviewClick,
  isRaisingReview,
}: {
  heldBack: NonNullable<InstalledPackage['heldBack']>;
  label: string;
  onReviewClick: () => void;
  isRaisingReview: boolean;
}) {
  return (
    // On a phone the note takes the row and Review sits on its own line under
    // it, lined up with the text; from `sm` up they share one line.
    <div className="text-status-warning-fg mt-1.5 flex flex-col items-start gap-1.5 text-xs sm:flex-row sm:gap-2">
      <div className="flex min-w-0 items-start gap-2">
        <ShieldAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
        {/* A linked install's note names a folder path, which must wrap. */}
        <span className="min-w-0 [overflow-wrap:anywhere]">{heldBack.note}</span>
      </div>
      {heldBack.reviewable && (
        <Button
          size="sm"
          variant="outline"
          className="ml-5 h-6 shrink-0 px-2 text-xs sm:ml-0"
          onClick={onReviewClick}
          disabled={isRaisingReview}
          aria-label={`Review ${label}`}
        >
          {isRaisingReview ? 'Asking…' : 'Review'}
        </Button>
      )}
    </div>
  );
}

/**
 * The row's Update button. It exists only when there is something to install,
 * and names the version it installs, so it can never be a blind guess. While
 * this installation is being updated it stays the same element, marked
 * `aria-disabled` rather than `disabled`, so a keyboard user who pressed it
 * keeps focus on it instead of being dropped to the page.
 */
export function UpdateButton({
  state,
  label,
  onClick,
  focusProps,
  skipped,
}: {
  state: RowUpdateState;
  /** The person skipped this update's security fix: the button says so (DOR-3069). */
  skipped?: boolean;
  /** "Reviewer" or "Reviewer on Alpha", for the accessible name. */
  label: string;
  onClick: () => void;
  /** From the row's focus rescue, so leaving does not drop focus. */
  focusProps: FocusRescue<HTMLDivElement>['controlProps'];
}) {
  if (state.kind !== 'update-available' && state.kind !== 'applying') return null;
  const applying = state.kind === 'applying';
  const { check } = state;
  const from = check && formatCheckVersion(check.installedVersion, check.installedVersionSource);
  const to = check && formatCheckVersion(check.latestVersion, check.latestVersionSource);
  return (
    <Button
      size="sm"
      variant="outline"
      aria-disabled={applying || undefined}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={applying ? undefined : onClick}
      aria-label={applying ? `Updating ${label}` : `Update ${label} from ${from} to ${to}`}
      {...focusProps}
    >
      <RefreshCw
        className={`mr-1 size-3 ${applying ? 'animate-spin motion-reduce:animate-none' : ''}`}
        aria-hidden
      />
      {applying ? 'Updating…' : skipped ? 'Update anyway' : `Update to ${to}`}
    </Button>
  );
}

/**
 * The row's Undo update button (DOR-4852). It exists only when DorkOS kept
 * the version a person approved before the last update, and names that
 * version, so the person knows what comes back. Like Update, it stays the
 * same element while it runs, marked `aria-disabled`, so focus stays on it.
 */
export function UndoUpdateButton({
  undo,
  undoing,
  label,
  onClick,
}: {
  undo: NonNullable<InstalledPackage['undo']>;
  undoing: boolean;
  /** "Reviewer" or "Reviewer on Alpha", for the accessible name. */
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-disabled={undoing || undefined}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={undoing ? undefined : onClick}
      title={`Go back to ${undo.version}`}
      aria-label={
        undoing
          ? `Undoing the update of ${label}`
          : `Undo the update of ${label}, back to ${undo.version}`
      }
    >
      <Undo2 className="mr-1 size-(--size-icon-xs)" aria-hidden />
      {undoing ? 'Undoing…' : 'Undo update'}
    </Button>
  );
}

/**
 * Text with each backtick-quoted span (the server marks commands that way)
 * shown as code, and no backticks left in what is read.
 */
function WithCode({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="bg-muted rounded px-1 font-mono [overflow-wrap:anywhere]">
            {part}
          </code>
        ) : (
          part
        )
      )}
    </>
  );
}

/**
 * One note a package keeps about its npm libraries. An install problem
 * (DOR-1341) is amber in full: it is what is wrong. An audit finding
 * (DOR-2395) is amber only in its counts sentence; the most serious findings
 * and the command that lists every one follow in muted text.
 */
export function DependencyWarningNote({ warning }: { warning: string }) {
  const parts = auditFindingParts(warning);
  return (
    <p className="flex items-start gap-1 text-xs">
      <AlertTriangle
        className="text-status-warning-fg mt-0.5 size-(--size-icon-xs) shrink-0"
        aria-hidden
      />
      {parts ? (
        <span>
          <span className="text-status-warning-fg">{parts.headline}</span>
          {parts.rest && (
            <>
              {' '}
              <span className="text-muted-foreground">
                <WithCode text={parts.rest} />
              </span>
            </>
          )}
        </span>
      ) : (
        <span className="text-status-warning-fg">
          <WithCode text={warning} />
        </span>
      )}
    </p>
  );
}
