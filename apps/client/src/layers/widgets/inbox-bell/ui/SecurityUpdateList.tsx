/**
 * Needs you rows for security fixes on offer for installed packages (DOR-3069,
 * designer spec §1): one per installation, with the marketplace's summary
 * quoted as theirs, **Update…** (the Installed view's own confirm), and
 * **Skip this version**, which asks again in place before it skips. A row
 * leaves when the update is installed or skipped, because the notices read
 * stops listing it.
 *
 * @module widgets/inbox-bell/ui/SecurityUpdateList
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { useSkipSecurityUpdate } from '@/layers/entities/marketplace';
import { InboxDecisionRow } from '@/layers/features/inbox';
import { Button } from '@/layers/shared/ui';
import {
  securityUpdateMeta,
  securityUpdateSummary,
  securityUpdateTitle,
  shownPackageName,
  shownVersion,
} from '../lib/security-update-copy';

/** Props for {@link SecurityUpdateList}. */
export interface SecurityUpdateListProps {
  /** Security fixes still owed a card. */
  updates: readonly SecurityUpdateNotice[];
  /**
   * Update… : open the Installed view's own confirm for this installation
   * (the Inbox closes, then goes to Marketplace with its `update` link).
   */
  onUpdate: (installPath: string | undefined) => void;
}

/** The marketplace's summary line, or `undefined` when no fix carries one. */
const summary = securityUpdateSummary;

/** A row's key: the installation and the version it offers. */
function keyOf(update: SecurityUpdateNotice): string {
  return `${update.installPath ?? update.packageName}:${update.latestVersion}`;
}

/** The confirm's slot, so the Inbox can keep Esc inside it from closing the popover. */
export const SKIP_CONFIRM_SLOT = 'security-update-skip-confirm';

/** The Inbox's own panel: the desktop popover, or the phone sheet. */
const PANEL_SELECTOR = '[data-slot="popover-content"], [data-slot="drawer-content"]';

/** The row's skip label, also how focus finds its way back to it. */
const SKIP_LABEL = 'Skip this version';

/**
 * For the popover that holds the list: Esc inside a skip confirm means Keep
 * it, never close the Inbox. The popover hears Esc first, in the capture phase.
 */
export function keepEscInSkipConfirm(event: {
  target: EventTarget | null;
  preventDefault(): void;
}) {
  const target = event.target as Element | null;
  if (target?.closest?.(`[data-slot="${SKIP_CONFIRM_SLOT}"]`)) event.preventDefault();
}

/** The inline question before a skip. Focus starts on Don't skip, and Esc means it. */
function SkipConfirm({
  update,
  pending,
  error,
  onSkip,
  onKeep,
}: {
  update: SecurityUpdateNotice;
  pending: boolean;
  /** Why the last skip was refused, in the server's words. */
  error?: string;
  onSkip: () => void;
  onKeep: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  // Don't skip is the safe answer, so focus starts there.
  useEffect(() => keep.current?.focus(), []);
  // Esc means Don't skip, from either button, without closing the Inbox behind it.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onKeep();
  };
  const name = shownPackageName(update);
  const offered = shownVersion(update.latestVersion);
  return (
    <div
      role="group"
      aria-label={`Skip ${name} ${offered}?`}
      data-slot={SKIP_CONFIRM_SLOT}
      className="bg-muted/60 min-w-0 space-y-1 rounded-md p-3 text-sm"
    >
      <p className="font-medium">
        Skip {name} {offered}?
      </p>
      <p className="text-muted-foreground">
        It stays on {shownVersion(update.installedVersion)} without this fix.
      </p>
      <p className="text-muted-foreground">
        You’ll hear again only when a newer security fix comes out.
      </p>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2 pt-2 sm:flex-row">
        {/* The safe answer carries the weight, and the focus. */}
        <Button
          variant="secondary"
          size="sm"
          className="min-h-11 sm:min-h-8"
          disabled={pending}
          ref={keep}
          onClick={onKeep}
          onKeyDown={onKeyDown}
        >
          Don’t skip
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11 sm:min-h-8"
          disabled={pending}
          onClick={onSkip}
          onKeyDown={onKeyDown}
        >
          Skip {offered}
        </Button>
      </div>
    </div>
  );
}

/** The Inbox's security-fix rows, or nothing when none is owed a card. */
export function SecurityUpdateList({ updates, onUpdate }: SecurityUpdateListProps) {
  const skip = useSkipSecurityUpdate();
  const [confirming, setConfirming] = useState<string | null>(null);
  // Where focus goes once a confirm closes: its row's Skip, or the list.
  const [refocus, setRefocus] = useState<{ key: string | null; panel?: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // The panel around the list, for when the last card leaves and the list with it.
  const panel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!refocus) return;
    const row =
      refocus.key && list.current
        ? list.current.querySelector<HTMLElement>(
            `[data-security-row="${CSS.escape(refocus.key)}"]`
          )
        : null;
    const back = row
      ? [...row.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent?.trim() === SKIP_LABEL
        )
      : undefined;
    (refocus.panel ? panel.current : (back ?? list.current ?? panel.current))?.focus();
    setRefocus(null);
  }, [refocus]);
  if (updates.length === 0) return null;

  // `toPanel` when the last card is leaving: the list leaves with it.
  const close = (key: string | null, toPanel = false) => {
    panel.current ??= list.current?.closest<HTMLElement>(PANEL_SELECTOR) ?? null;
    setConfirming(null);
    skip.reset();
    setRefocus({ key, panel: toPanel && panel.current !== null });
  };
  return (
    <div
      ref={list}
      tabIndex={-1}
      aria-label="Security fixes"
      data-slot="security-update-list"
      className="mt-2 flex flex-col gap-1 outline-none"
    >
      {updates.map((update) => {
        const key = keyOf(update);
        const installPath = update.installPath;
        if (confirming === key && installPath) {
          return (
            <SkipConfirm
              key={key}
              update={update}
              pending={skip.isPending}
              error={skip.error?.message}
              onKeep={() => close(key)}
              onSkip={() =>
                skip.mutate(
                  { installPath, version: update.latestVersion },
                  // The card leaves on success, so focus goes to the list.
                  { onSuccess: () => close(null, updates.length === 1) }
                )
              }
            />
          );
        }
        return (
          <div key={key} data-security-row={key}>
            <InboxDecisionRow
              icon={ShieldAlert}
              title={securityUpdateTitle(update)}
              // Versions first, then the marketplace's words, as the spec orders them.
              meta={securityUpdateMeta(update)}
              details={
                summary(update) && (
                  <p className="text-muted-foreground text-xs break-words">{summary(update)}</p>
                )
              }
              actions={
                installPath
                  ? {
                      kind: 'yes-no',
                      words: true,
                      approveLabel: 'Update…',
                      rejectLabel: SKIP_LABEL,
                      onApprove: () => onUpdate(installPath),
                      onReject: () => {
                        // Found now, while the list is surely on screen.
                        panel.current = list.current?.closest<HTMLElement>(PANEL_SELECTOR) ?? null;
                        skip.reset();
                        setConfirming(key);
                      },
                    }
                  : // Without its installation there is nothing to skip; Update… still opens Marketplace.
                    {
                      kind: 'word',
                      block: true,
                      label: 'Update…',
                      onClick: () => onUpdate(undefined),
                    }
              }
            />
          </div>
        );
      })}
    </div>
  );
}
