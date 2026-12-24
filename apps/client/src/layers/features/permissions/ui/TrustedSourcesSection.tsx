/**
 * Settings → Permissions → "Trusted sources" (spec `fewer-asks` §7.2): the places the owner
 * trusts, a way to stop trusting each, and a way to add one.
 *
 * @module features/permissions/ui/TrustedSourcesSection
 */
import { trustedSourceLabel, type TrustedSource } from '@dorkos/shared/permissions';
import { useConnectorConnections } from '@/layers/entities/connectors';
import { useRemoveTrustedSource, useTrustedSources } from '@/layers/entities/permissions';
import { awayFromTheComputerSentence, shortenHomePath } from '@/layers/shared/lib';
import { Button, FieldCard, FieldCardContent, Skeleton } from '@/layers/shared/ui';
import { reportPermissionFailure } from '../lib/report-failure';
import {
  MCP_ENTRY_UNBOUND,
  OUTSIDE_WRITERS_CONNECTION,
  OUTSIDE_WRITERS_HOST,
  OUTSIDE_WRITERS_MCP,
  TRUSTED_SOURCE_REMOVE,
  TRUSTED_SOURCES_DESCRIPTION,
  TRUSTED_SOURCES_EMPTY,
  TRUSTED_SOURCES_LOAD_ERROR,
  TRUSTED_SOURCES_TITLE,
  trustedSourceRemoveLabel,
} from '../lib/trusted-sources-copy';
import { TrustedSourceAddForm } from './TrustedSourceAddForm';

/** Whether a source can take text from people outside the team, and the line that says so. */
function outsideWritersLine(entry: TrustedSource): string | null {
  if (entry.kind === 'host') return OUTSIDE_WRITERS_HOST;
  if (entry.kind === 'connection') return OUTSIDE_WRITERS_CONNECTION;
  if (entry.kind === 'mcp-server') return OUTSIDE_WRITERS_MCP;
  return null;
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

/** One entry's row: its name, what more names it, a warning when outsiders can write there. */
function TrustedSourceRow({
  entry,
  detail,
  pending,
  onRemove,
}: {
  entry: TrustedSource;
  detail: string | null;
  pending: boolean;
  onRemove: () => void;
}) {
  const label = trustedSourceLabel(entry);
  const warning = outsideWritersLine(entry);
  return (
    <li
      className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 py-2"
      data-testid={`trusted-source-${entry.id}`}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate text-sm">{label}</p>
        {detail ? <p className="text-muted-foreground truncate text-xs">{detail}</p> : null}
        {warning ? <p className="text-muted-foreground text-xs">{warning}</p> : null}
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

/** The list: what the server's read says, and nothing else. */
function TrustedSourceList() {
  const { data, isLoading, error } = useTrustedSources();
  const remove = useRemoveTrustedSource();
  const accounts = useAccountNames();

  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (error) {
    // Asked from the network: the server's own calm sentence, not a fault.
    const away = awayFromTheComputerSentence(error);
    return (
      <p className="text-muted-foreground py-2 text-sm">{away ?? TRUSTED_SOURCES_LOAD_ERROR}</p>
    );
  }
  const entries = data ?? [];
  if (entries.length === 0) {
    return <p className="text-muted-foreground py-2 text-sm">{TRUSTED_SOURCES_EMPTY}</p>;
  }
  return (
    <ul className="divide-border divide-y" data-testid="trusted-source-list">
      {entries.map((entry) => (
        <TrustedSourceRow
          key={entry.id}
          entry={entry}
          detail={
            entry.kind === 'connection'
              ? (accounts.get(entry.connectionId) ?? null)
              : entry.kind === 'local-path'
                ? shortenHomePath(entry.path)
                : entry.kind === 'mcp-server' && !entry.endpoint
                  ? MCP_ENTRY_UNBOUND
                  : null
          }
          pending={remove.isPending && remove.variables === entry.id}
          onRemove={() => remove.mutate(entry.id, { onError: reportPermissionFailure })}
        />
      ))}
    </ul>
  );
}

/** The "Trusted sources" section: its heading, its one line, the list and the add control. */
export function TrustedSourcesSection() {
  return (
    <section className="space-y-2" data-testid="permission-trusted-sources">
      <h3 className="text-sm font-semibold">{TRUSTED_SOURCES_TITLE}</h3>
      <p className="text-muted-foreground text-sm">{TRUSTED_SOURCES_DESCRIPTION}</p>
      <FieldCard>
        <FieldCardContent className="space-y-4">
          <TrustedSourceList />
          <div className="border-border border-t pt-4">
            <TrustedSourceAddForm />
          </div>
        </FieldCardContent>
      </FieldCard>
    </section>
  );
}
