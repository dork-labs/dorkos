/**
 * The MCP server half of the trusted-source add control (spec `fewer-asks` §7.2): pick one of the
 * servers the server says can be trusted, and read the exact endpoint trusting it binds to. The
 * endpoint is shown as the server worded it: an address, or a command with its arguments, folder
 * and variable names. A variable's value never reaches the app.
 *
 * @module features/permissions/ui/McpTrustCandidatePicker
 */
import type { McpTrustCandidate } from '@dorkos/shared/permissions';
import { useMcpTrustCandidates } from '@/layers/entities/permissions';
import { awayFromTheComputerSentence, shortenHomePath } from '@/layers/shared/lib';
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@/layers/shared/ui';
import {
  MCP_ENDPOINT_BOUND,
  MCP_ENDPOINT_ENV_HIDDEN,
  MCP_ENDPOINT_LABEL,
  MCP_ENDPOINT_NONE,
  MCP_ENDPOINT_UNPINNED,
  MCP_ORIGIN_LABEL,
  TRUSTED_SOURCE_MCP_LABEL,
  TRUSTED_SOURCE_MCP_LOAD_ERROR,
  TRUSTED_SOURCE_MCP_PLACEHOLDER,
  TRUSTED_SOURCE_NO_MCP_SERVERS,
} from '../lib/trusted-sources-copy';

/** The rows that word one endpoint. */
function endpointRows(candidate: McpTrustCandidate): Array<[string, string]> {
  const { endpoint } = candidate;
  const rows: Array<[string, string]> =
    endpoint.transport === 'stdio'
      ? [
          [MCP_ENDPOINT_LABEL.command, shortenHomePath(endpoint.command)],
          [
            MCP_ENDPOINT_LABEL.args,
            endpoint.args.length > 0 ? endpoint.args.join(' ') : MCP_ENDPOINT_NONE,
          ],
          [
            MCP_ENDPOINT_LABEL.cwd,
            endpoint.cwd ? shortenHomePath(endpoint.cwd) : MCP_ENDPOINT_NONE,
          ],
          [
            MCP_ENDPOINT_LABEL.env,
            endpoint.envNames.length > 0
              ? `${endpoint.envNames.join(', ')}. ${MCP_ENDPOINT_ENV_HIDDEN}`
              : MCP_ENDPOINT_NONE,
          ],
        ]
      : [[MCP_ENDPOINT_LABEL.url, endpoint.url]];
  return [...rows, [MCP_ENDPOINT_LABEL.origin, MCP_ORIGIN_LABEL[candidate.origin]]];
}

/** One picked server's endpoint, in words, and what trusting it means. */
function EndpointCard({ candidate }: { candidate: McpTrustCandidate }) {
  return (
    <div
      className="border-border space-y-2 rounded-md border p-3"
      data-testid="mcp-trust-candidate-card"
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {endpointRows(candidate).map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 font-mono text-xs leading-5 break-all">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-xs">{MCP_ENDPOINT_BOUND}</p>
      {candidate.unpinned ? (
        <p className="text-status-warning-fg text-xs" data-testid="mcp-trust-candidate-unpinned">
          {MCP_ENDPOINT_UNPINNED}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Pick an MCP server to trust, and see the endpoint it is bound to.
 *
 * @param props.id - The picker's id, for its label.
 * @param props.value - The picked candidate's id, or `''`.
 * @param props.onChange - Called with a candidate's id when one is picked.
 */
export function McpTrustCandidatePicker({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (candidateId: string) => void;
}) {
  const { data, isLoading, error } = useMcpTrustCandidates();
  if (isLoading) return <Skeleton className="h-10 w-full" />;
  if (error) {
    return (
      <p className="text-muted-foreground text-sm">
        {awayFromTheComputerSentence(error) ?? TRUSTED_SOURCE_MCP_LOAD_ERROR}
      </p>
    );
  }
  const candidates = data ?? [];
  const picked = candidates.find((candidate) => candidate.id === value);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{TRUSTED_SOURCE_MCP_LABEL}</Label>
      {candidates.length === 0 ? (
        <p className="text-muted-foreground text-sm">{TRUSTED_SOURCE_NO_MCP_SERVERS}</p>
      ) : (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder={TRUSTED_SOURCE_MCP_PLACEHOLDER} />
          </SelectTrigger>
          <SelectContent>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {`${candidate.server} · ${MCP_ORIGIN_LABEL[candidate.origin]}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {picked ? <EndpointCard candidate={picked} /> : null}
    </div>
  );
}
