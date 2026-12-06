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
import { appRoutes } from '@/layers/shared/lib';
import { useSafeNavigate } from '@/layers/shared/model';
import {
  securityUpdateMeta,
  securityUpdateSummary,
  securityUpdateTitle,
} from '../lib/security-update-copy';

/** Props for {@link SecurityUpdateList}. */
export interface SecurityUpdateListProps {
  /** Security fixes still owed a card. */
  updates: readonly SecurityUpdateNotice[];
  /** Called before leaving for Marketplace, so the Inbox can close. */
  onNavigate?: () => void;
}

/** The marketplace's summary line, or `undefined` when no fix carries one. */
const summary = securityUpdateSummary;

/** A row's key: the installation and the version it offers. */
function keyOf(update: SecurityUpdateNotice): string {
  return `${update.installPath ?? update.packageName}:${update.latestVersion}`;
}

/** The inline question before a skip. Focus starts on Keep it, and Esc keeps it. */
function SkipConfirm({
  update,
  pending,
  onSkip,
  onKeep,
}: {
  update: SecurityUpdateNotice;
  pending: boolean;
  onSkip: () => void;
  onKeep: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  // Keep it is the safe answer, so focus starts there.
  useEffect(() => keep.current?.focus(), []);
  // Esc keeps it, from either button, without closing the Inbox behind it.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onKeep();
  };
  return (
    <div
      role="group"
      aria-label={`Skip ${update.packageName} ${update.latestVersion}?`}
      data-slot="security-update-skip-confirm"
      className="border-border min-w-0 space-y-1 rounded-md border p-3 text-sm"
    >
      <p className="font-medium">
        Skip {update.packageName} {update.latestVersion}?
      </p>
      <p className="text-muted-foreground">
        It stays on {update.installedVersion} without this fix.
      </p>
      <p className="text-muted-foreground">
        You’ll hear again only when a newer security fix comes out.
      </p>
      <div className="flex flex-col gap-2 pt-2 sm:flex-row">
        <Button
          variant="secondary"
          size="sm"
          className="min-h-11 sm:min-h-8"
          disabled={pending}
          onClick={onSkip}
          onKeyDown={onKeyDown}
        >
          Skip this fix
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11 sm:min-h-8"
          disabled={pending}
          ref={keep}
          onClick={onKeep}
          onKeyDown={onKeyDown}
        >
          Keep it
        </Button>
      </div>
    </div>
  );
}

/** The Inbox's security-fix rows, or nothing when none is owed a card. */
export function SecurityUpdateList({ updates, onNavigate }: SecurityUpdateListProps) {
  const navigate = useSafeNavigate();
  const skip = useSkipSecurityUpdate();
  const [confirming, setConfirming] = useState<string | null>(null);
  if (updates.length === 0) return null;
  return (
    <div data-slot="security-update-list" className="mt-2 flex flex-col gap-1">
      {updates.map((update) => {
        const key = keyOf(update);
        if (confirming === key && update.installPath) {
          const installPath = update.installPath;
          return (
            <SkipConfirm
              key={key}
              update={update}
              pending={skip.isPending}
              onKeep={() => setConfirming(null)}
              onSkip={() =>
                skip.mutate(
                  { installPath, version: update.latestVersion },
                  { onSettled: () => setConfirming(null) }
                )
              }
            />
          );
        }
        return (
          <InboxDecisionRow
            key={key}
            icon={ShieldAlert}
            title={securityUpdateTitle(update)}
            // Versions first, then the marketplace's words, as the spec orders them.
            meta={securityUpdateMeta(update)}
            details={
              summary(update) && (
                <p className="text-muted-foreground text-xs break-words">{summary(update)}</p>
              )
            }
            actions={{
              kind: 'yes-no',
              words: true,
              approveLabel: 'Update…',
              rejectLabel: 'Skip this version',
              onApprove: () => {
                if (!navigate) return;
                onNavigate?.();
                void navigate({
                  ...appRoutes.marketplace(),
                  search: {
                    view: 'installed',
                    ...(update.installPath && { update: update.installPath }),
                  },
                });
              },
              onReject: () => setConfirming(key),
            }}
          />
        );
      })}
    </div>
  );
}
