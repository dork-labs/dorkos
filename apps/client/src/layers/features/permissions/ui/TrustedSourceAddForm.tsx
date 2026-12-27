/**
 * The add control under the trusted sources (spec `fewer-asks` §7.2): pick a kind, name the
 * place, trust it. An MCP server is picked from the servers the server offers, with the endpoint
 * trusting it binds to. A Linear, GitHub or Slack account can be narrowed to one team, repo or
 * channel.
 *
 * @module features/permissions/ui/TrustedSourceAddForm
 */
import { useId, useState, type FormEvent } from 'react';
import { useConnectorConnections } from '@/layers/entities/connectors';
import {
  useAddTrustedSource,
  useMcpTrustCandidates,
  useTrustedSources,
} from '@/layers/entities/permissions';
import {
  Button,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@/layers/shared/ui';
import { reportPermissionFailure } from '../lib/report-failure';
import {
  isCodeHost,
  narrowableToolkit,
  trustedSourceFromForm,
  type PickableTrustedSourceKind,
} from '../lib/trusted-source-form';
import {
  OUTSIDE_WRITERS_CONNECTION,
  OUTSIDE_WRITERS_HOST,
  OUTSIDE_WRITERS_MCP,
  TRUSTED_SOURCE_ACCOUNT_LABEL,
  TRUSTED_SOURCE_ACCOUNT_PLACEHOLDER,
  TRUSTED_SOURCE_ACCOUNTS_LOAD_ERROR,
  TRUSTED_SOURCE_ADD,
  TRUSTED_SOURCE_FOLDER_LABEL,
  TRUSTED_SOURCE_HOST_LABEL,
  TRUSTED_SOURCE_KIND_LABEL,
  TRUSTED_SOURCE_KIND_PICKER,
  TRUSTED_SOURCE_NO_ACCOUNTS,
  TRUSTED_SOURCE_PATH_LABEL,
  TRUSTED_SOURCE_TRY_AGAIN,
  TRUSTED_SOURCE_WAITING,
} from '../lib/trusted-sources-copy';
import { McpTrustCandidatePicker } from './McpTrustCandidatePicker';
import { TrustedSourceScopeField, type TrustedSourceScopeValue } from './TrustedSourceScopeField';

/** The kinds in the picker's order. */
const PICKABLE: readonly PickableTrustedSourceKind[] = [
  'connection',
  'host',
  'mcp-server',
  'local-path',
];

/** What the warning under the control says for each kind, if anything. */
const OUTSIDE_WRITERS: Readonly<Record<PickableTrustedSourceKind, string | null>> = {
  connection: OUTSIDE_WRITERS_CONNECTION,
  host: OUTSIDE_WRITERS_HOST,
  'mcp-server': OUTSIDE_WRITERS_MCP,
  'local-path': null,
};

/** The connected accounts a person can pick, every one not disconnected, and how the read went. */
function usePickableConnections() {
  const { data, isLoading, error, refetch } = useConnectorConnections();
  const connections = (data?.connections ?? []).filter(
    (connection) => connection.lifecycle !== 'disconnected'
  );
  return { connections, isLoading, failed: Boolean(error), retry: () => void refetch() };
}

/**
 * Whether an add is still waiting: on the owner's OK, then on the fresh list that shows it. The
 * list changes only when that read returns, so nothing here says the source is trusted.
 */
function useAddWaiting(addPending: boolean) {
  const { dataUpdatedAt, errorUpdatedAt } = useTrustedSources();
  const [addedAt, setAddedAt] = useState<number | null>(null);
  // The read that settles after the add, answered or failed, ends the wait.
  const listAnswered = addedAt !== null && Math.max(dataUpdatedAt, errorUpdatedAt) >= addedAt;
  return {
    waiting: addPending || (addedAt !== null && !listAnswered),
    added: () => setAddedAt(Date.now()),
  };
}

/**
 * Pick a kind, name the place, and trust it. The answers are checked against the server's own
 * shape before anything is sent. Trusting waits on the owner's confirmation, and the list above
 * changes only when the server's list says so.
 *
 * @param props.accountId - The connected account to start on, from a card. The person still picks a
 *   team or the whole account: nothing is chosen for them.
 */
export function TrustedSourceAddForm({ accountId }: { accountId?: string | undefined }) {
  const baseId = useId();
  const add = useAddTrustedSource();
  const accounts = usePickableConnections();
  const { connections } = accounts;
  const after = useAddWaiting(add.isPending);
  const [kind, setKind] = useState<PickableTrustedSourceKind>(
    accountId === undefined ? 'host' : 'connection'
  );
  // The same read the picker makes: Trust source stays off while there is nothing to pick.
  const mcp = useMcpTrustCandidates(kind === 'mcp-server');
  const [connectionId, setConnectionId] = useState(accountId ?? '');
  const [host, setHost] = useState('');
  const [path, setPath] = useState('');
  const [folder, setFolder] = useState('');
  const [candidate, setCandidate] = useState('');
  const [scope, setScope] = useState<TrustedSourceScopeValue>(
    accountId === undefined ? { value: '' } : { value: '', unpicked: true }
  );
  const [error, setError] = useState<{ message: string; field?: 'scope' | undefined } | null>(null);

  const warning = OUTSIDE_WRITERS[kind];
  const picked = connections.find((connection) => connection.connectionId === connectionId);
  const narrowable = narrowableToolkit(picked?.toolkit);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const built = trustedSourceFromForm({
      kind,
      connection: picked && { connectionId: picked.connectionId, toolkit: picked.toolkit },
      host,
      path,
      folder,
      candidate,
      scope,
    });
    if ('error' in built) {
      setError({ message: built.error, field: built.field });
      return;
    }
    setError(null);
    add.mutate(
      { entry: built.entry, surface: 'settings' },
      {
        onSuccess: () => {
          after.added();
          setConnectionId('');
          setHost('');
          setPath('');
          setFolder('');
          setCandidate('');
          setScope({ value: '' });
        },
        onError: reportPermissionFailure,
      }
    );
  };

  return (
    <form className="space-y-3" onSubmit={submit} data-testid="trusted-source-add">
      <RadioGroup
        value={kind}
        onValueChange={(next) => {
          setKind(next as PickableTrustedSourceKind);
          setError(null);
        }}
        aria-label={TRUSTED_SOURCE_KIND_PICKER}
        className="gap-1"
      >
        {PICKABLE.map((option) => (
          <div key={option} className="flex min-h-11 items-center gap-3 rounded-md px-2">
            <RadioGroupItem value={option} id={`${baseId}-kind-${option}`} />
            <Label
              htmlFor={`${baseId}-kind-${option}`}
              className="flex-1 cursor-pointer py-2 font-normal"
            >
              {TRUSTED_SOURCE_KIND_LABEL[option]}
            </Label>
          </div>
        ))}
      </RadioGroup>

      {kind === 'connection' ? (
        <div className="space-y-1.5">
          <Label htmlFor={connections.length > 0 ? `${baseId}-account` : undefined}>
            {TRUSTED_SOURCE_ACCOUNT_LABEL}
          </Label>
          {accounts.isLoading ? (
            <Skeleton className="h-11 w-full md:h-9" />
          ) : accounts.failed ? (
            <div className="flex flex-wrap items-center gap-x-2">
              <p className="text-muted-foreground text-sm">{TRUSTED_SOURCE_ACCOUNTS_LOAD_ERROR}</p>
              <Button type="button" variant="ghost" size="sm" onClick={accounts.retry}>
                {TRUSTED_SOURCE_TRY_AGAIN}
              </Button>
            </div>
          ) : connections.length === 0 ? (
            <p className="text-muted-foreground text-sm">{TRUSTED_SOURCE_NO_ACCOUNTS}</p>
          ) : (
            <Select
              value={connectionId}
              onValueChange={(next) => {
                setConnectionId(next);
                // From a card, another Linear account is not trusted whole until they say so either.
                const toolkit = connections.find((c) => c.connectionId === next)?.toolkit;
                const asks = accountId !== undefined && narrowableToolkit(toolkit) === 'linear';
                setScope({ value: '', ...(asks ? { unpicked: true } : {}) });
                setError(null);
              }}
            >
              <SelectTrigger id={`${baseId}-account`} className="w-full">
                <SelectValue placeholder={TRUSTED_SOURCE_ACCOUNT_PLACEHOLDER} />
              </SelectTrigger>
              <SelectContent>
                {connections.map((connection) => (
                  <SelectItem key={connection.connectionId} value={connection.connectionId}>
                    {connection.identityHint
                      ? `${connection.label} (${connection.identityHint})`
                      : connection.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      ) : null}

      {kind === 'connection' && picked && narrowable ? (
        <TrustedSourceScopeField
          key={picked.connectionId}
          id={`${baseId}-scope`}
          app={narrowable}
          connectionId={picked.connectionId}
          value={scope}
          error={error?.field === 'scope' ? error.message : null}
          onChange={(next) => {
            setScope(next);
            setError(null);
          }}
        />
      ) : null}

      {kind === 'host' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${baseId}-host`}>{TRUSTED_SOURCE_HOST_LABEL}</Label>
            <Input
              id={`${baseId}-host`}
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder="docs.example.com"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          {isCodeHost(host) ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${baseId}-path`}>{TRUSTED_SOURCE_PATH_LABEL}</Label>
              <Input
                id={`${baseId}-path`}
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="acme/app"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {kind === 'mcp-server' ? (
        <McpTrustCandidatePicker
          id={`${baseId}-mcp`}
          value={candidate}
          onChange={(next) => {
            setCandidate(next);
            setError(null);
          }}
        />
      ) : null}

      {kind === 'local-path' ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-folder`}>{TRUSTED_SOURCE_FOLDER_LABEL}</Label>
          <Input
            id={`${baseId}-folder`}
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            placeholder="/Users/you/projects"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </div>
      ) : null}

      {warning ? <p className="text-muted-foreground text-sm">{warning}</p> : null}
      {error && error.field !== 'scope' ? (
        <p className="text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="submit"
          size="sm"
          disabled={
            add.isPending ||
            (kind === 'mcp-server' && !mcp.data?.length) ||
            (kind === 'connection' && scope.unpicked === true)
          }
        >
          {TRUSTED_SOURCE_ADD}
        </Button>
        {after.waiting ? (
          <p className="text-muted-foreground text-sm" role="status">
            {TRUSTED_SOURCE_WAITING}
          </p>
        ) : null}
      </div>
    </form>
  );
}
