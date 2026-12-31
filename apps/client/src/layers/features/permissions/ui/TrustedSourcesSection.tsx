/**
 * Settings → Permissions → "Trusted sources" (spec `fewer-asks` §7.2): the places the owner
 * trusts, a way to stop trusting each, and a way to add one.
 *
 * @module features/permissions/ui/TrustedSourcesSection
 */
import { toast } from 'sonner';
import { trustedSourceLabel, type TrustedSource } from '@dorkos/shared/permissions';
import { useConnectorConnections } from '@/layers/entities/connectors';
import {
  useRemoveTrustedSource,
  useTrustedSources,
  useUndoPermission,
} from '@/layers/entities/permissions';
import { awayFromTheComputerSentence, cn, shortenHomePath } from '@/layers/shared/lib';
import { Button, FieldCard, FieldCardContent, Skeleton } from '@/layers/shared/ui';
import { reportPermissionFailure } from '../lib/report-failure';
import { narrowableToolkit } from '../lib/trusted-source-form';
import {
  LINEAR_TRUST_ENDED,
  MCP_ENTRY_UNBOUND,
  OUTSIDE_WRITERS_CONNECTION,
  OUTSIDE_WRITERS_HOST,
  OUTSIDE_WRITERS_MCP,
  REPO_SCOPE_COVERS,
  SCOPE_OTHER_WRITERS,
  TRUSTED_SOURCE_REMOVE,
  TRUSTED_SOURCE_TRY_AGAIN,
  TRUSTED_SOURCE_UNDO,
  TRUSTED_SOURCES_DESCRIPTION,
  TRUSTED_SOURCES_EMPTY,
  TRUSTED_SOURCES_LOAD_ERROR,
  TRUSTED_SOURCES_TITLE,
  trustedSourceRemoved,
  trustedSourceRemoveLabel,
} from '../lib/trusted-sources-copy';
import { TrustedSourceAddForm } from './TrustedSourceAddForm';

/**
 * Who else can write in a source, as lines. A narrowed account says who else writes in that one
 * team, repo or channel (and, for a repo, what still asks first).
 */
function outsideWritersLines(entry: TrustedSource): string[] {
  if (entry.kind === 'host') return [OUTSIDE_WRITERS_HOST];
  if (entry.kind === 'mcp-server') return [OUTSIDE_WRITERS_MCP];
  if (entry.kind !== 'connection') return [];
  const app = entry.scope ? narrowableToolkit(entry.toolkit) : undefined;
  if (!app) return [OUTSIDE_WRITERS_CONNECTION];
  return app === 'github'
    ? [SCOPE_OTHER_WRITERS.github, REPO_SCOPE_COVERS]
    : [SCOPE_OTHER_WRITERS[app]];
}

/** What more names an entry, under its label, and whether it reads as code. */
function rowDetail(
  entry: TrustedSource,
  accounts: ReadonlyMap<string, string>
): { text: string; mono?: boolean } | null {
  switch (entry.kind) {
    case 'connection': {
      const account = accounts.get(entry.connectionId);
      return account ? { text: account } : null;
    }
    case 'local-path':
      return { text: shortenHomePath(entry.path) };
    case 'mcp-server':
      if (!entry.endpoint) return { text: MCP_ENTRY_UNBOUND };
      return entry.endpointLabel ? { text: entry.endpointLabel, mono: true } : null;
    case 'host':
      return null;
  }
}

/** The account a connection entry names, as Connections shows it, when it is still there. */
function useAccountNames(): ReadonlyMap<string, string> {
  const { data } = useConnectorConnections();
  return new Map(
    (data?.connections ?? []).map((connection) => [
      connection.connectionId,
      connection.identityHint
        ? `${connection.label} (${connection.identityHint})`
        : connection.label,
    ])
  );
}

/** One entry's row: its name, what more names it, who else can write there, and lost trust. */
function TrustedSourceRow({
  entry,
  detail,
  trustEnded,
  pending,
  onRemove,
}: {
  entry: TrustedSource;
  detail: { text: string; mono?: boolean } | null;
  /** Reads of it count as outside text, though it is still on the list. */
  trustEnded: boolean;
  pending: boolean;
  onRemove: () => void;
}) {
  const label = trustedSourceLabel(entry);
  const lines = outsideWritersLines(entry);
  return (
    <li
      className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2 max-md:gap-y-3"
      data-testid={`trusted-source-${entry.id}`}
    >
      {/* The whole width on a phone, so the button wraps under the text. */}
      <div className="min-w-0 flex-1 space-y-0.5 max-md:basis-full">
        <p className="text-sm max-md:[overflow-wrap:anywhere] md:truncate">{label}</p>
        {detail ? (
          <p
            className={cn(
              'text-muted-foreground text-xs',
              detail.mono ? 'font-mono [overflow-wrap:anywhere]' : 'truncate'
            )}
            data-testid="trusted-source-detail"
          >
            {detail.text}
          </p>
        ) : null}
        {(trustEnded ? [...lines, LINEAR_TRUST_ENDED] : lines).map((line) => (
          <p key={line} className="text-muted-foreground text-xs">
            {line}
          </p>
        ))}
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={pending}
        aria-label={trustedSourceRemoveLabel(label)}
        onClick={onRemove}
      >
        {TRUSTED_SOURCE_REMOVE}
      </Button>
    </li>
  );
}

/**
 * The list: what the server's read says, and nothing else. A remove says so in a toast with an
 * Undo; the Undo runs through `mutateAsync` and catches its own failure, since the row is gone by
 * the time anyone presses it.
 */
function TrustedSourceList() {
  const { data, isLoading, error, refetch } = useTrustedSources();
  const remove = useRemoveTrustedSource();
  const { mutateAsync: undo } = useUndoPermission();
  const accounts = useAccountNames();

  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (error) {
    // Asked from the network: the server's own calm sentence, not a fault.
    const away = awayFromTheComputerSentence(error);
    return (
      <div className="flex flex-wrap items-center gap-x-2 py-2">
        <p className="text-muted-foreground text-sm">{away ?? TRUSTED_SOURCES_LOAD_ERROR}</p>
        {away ? null : (
          <Button type="button" variant="ghost" size="sm" onClick={() => void refetch()}>
            {TRUSTED_SOURCE_TRY_AGAIN}
          </Button>
        )}
      </div>
    );
  }
  const entries = data?.sources ?? [];
  if (entries.length === 0) {
    return <p className="text-muted-foreground py-2 text-sm">{TRUSTED_SOURCES_EMPTY}</p>;
  }
  const stopTrusting = (entry: TrustedSource) =>
    remove.mutate(entry.id, {
      onSuccess: ({ eventId }) => {
        toast.success(
          trustedSourceRemoved(trustedSourceLabel(entry)),
          eventId
            ? {
                action: {
                  label: TRUSTED_SOURCE_UNDO,
                  onClick: () => void undo({ eventId }).catch(reportPermissionFailure),
                },
              }
            : {}
        );
      },
      onError: reportPermissionFailure,
    });
  return (
    <ul className="space-y-1" data-testid="trusted-source-list">
      {entries.map((entry) => (
        <TrustedSourceRow
          key={entry.id}
          entry={entry}
          detail={rowDetail(entry, accounts)}
          trustEnded={data?.trustEnded.includes(entry.id) ?? false}
          pending={remove.isPending && remove.variables === entry.id}
          onRemove={() => stopTrusting(entry)}
        />
      ))}
    </ul>
  );
}

/**
 * The "Trusted sources" section: its heading, its one line, the list and the add control.
 *
 * @param props.accountId - The connected account the add control starts on, from a card.
 */
export function TrustedSourcesSection({ accountId }: { accountId?: string | undefined }) {
  return (
    <section
      className="space-y-2"
      data-section="trusted-sources"
      data-testid="permission-trusted-sources"
    >
      <h3 className="text-sm font-semibold">{TRUSTED_SOURCES_TITLE}</h3>
      <p className="text-muted-foreground text-sm">{TRUSTED_SOURCES_DESCRIPTION}</p>
      <FieldCard>
        <FieldCardContent className="space-y-4">
          <TrustedSourceList />
          <div className="pt-2">
            <TrustedSourceAddForm key={accountId} accountId={accountId} />
          </div>
        </FieldCardContent>
      </FieldCard>
    </section>
  );
}
