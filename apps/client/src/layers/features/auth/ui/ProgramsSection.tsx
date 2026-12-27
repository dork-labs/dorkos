import { useId, useState } from 'react';
import { Check, Copy, KeyRound, Pencil, X } from 'lucide-react';
import {
  PROGRAM_NAME_MAX,
  programLevelName,
  type ProgramCreated,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import { Badge, Button, Input, Label, QueryErrorState, Skeleton } from '@/layers/shared/ui';
import { formatRelativeTime, useCopyFeedback } from '@/layers/shared/lib';
import { expiryText, reachText } from '../lib/program-copy';
import { useCreateProgram, usePrograms } from '../model/use-programs';
import { ProgramEditSheet } from './ProgramEditSheet';

/** Props for {@link ProgramsSection}. */
export interface ProgramsSectionProps {
  /**
   * Whether "Require login" is on. Only changes the copy: with login off the
   * section says the keys still work, because somebody who just turned login
   * off would otherwise reasonably assume they stopped.
   */
  loginRequired?: boolean;
}

/**
 * The owner's programs (DOR-5313): each API key a script or app uses, with
 * what it may do. Make one (its key is shown once), see each one's level and
 * what it may read, and open one to change it or revoke it. Making one, or
 * giving one more, asks "Confirm it's you" first.
 */
export function ProgramsSection({ loginRequired = true }: ProgramsSectionProps = {}) {
  const nameId = useId();
  const { data: programs, isError, isFetching, isLoading, refetch } = usePrograms();
  const create = useCreateProgram();
  const [name, setName] = useState('');
  const [created, setCreated] = useState<ProgramCreated | null>(null);
  const [editing, setEditing] = useState<ProgramView | null>(null);

  async function handleCreate() {
    const result = await create.run({ name: name.trim() });
    if (result) {
      setCreated(result);
      setName('');
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <KeyRound className="text-muted-foreground size-(--size-icon-sm)" />
          <p className="text-sm font-medium">Programs</p>
        </div>
        <p className="text-muted-foreground text-xs">
          API keys for scripts and apps. Each has its own level and reach.
        </p>
        <p className="text-muted-foreground text-xs">
          Any key can claim work for itself, and release it, at any level.
        </p>
        {!loginRequired && (
          <p className="text-muted-foreground text-xs">
            Keys still work with login off. Revoke any you don’t need.
          </p>
        )}
      </div>

      {created ? (
        <CreatedKeyReveal created={created} onDone={() => setCreated(null)} />
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
        >
          <div className="min-w-40 flex-1 space-y-1.5">
            <Label htmlFor={nameId}>Name</Label>
            <Input
              id={nameId}
              placeholder="e.g. Nightly report"
              maxLength={PROGRAM_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={create.isPending || !name.trim()}>
            {create.isPending ? 'Making…' : 'Make program'}
          </Button>
        </form>
      )}

      {create.error && (
        <p className="text-destructive text-xs" role="alert">
          {create.error}
        </p>
      )}

      <div className="space-y-1.5">
        {isLoading ? (
          <Skeleton className="h-9 w-full" />
        ) : isError ? (
          <QueryErrorState
            title="Couldn’t load programs"
            description="No programs were changed. Try again."
            onRetry={() => void refetch()}
            isRetrying={isFetching}
            className="py-6"
          />
        ) : programs && programs.length > 0 ? (
          programs.map((program) => (
            <ProgramRow
              key={program.programId}
              program={program}
              onEdit={() => setEditing(program)}
            />
          ))
        ) : (
          <p className="text-muted-foreground text-xs">No programs yet.</p>
        )}
      </div>

      <ProgramEditSheet program={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

/** The one time a new program's key is shown. */
function CreatedKeyReveal({ created, onDone }: { created: ProgramCreated; onDone: () => void }) {
  const { copied, failed, copy } = useCopyFeedback();
  return (
    <div className="border-primary/40 bg-primary/5 space-y-3 rounded-lg border p-3">
      <p className="text-sm font-medium">Copy the key for {created.name} now.</p>
      <p className="text-muted-foreground text-xs">It won’t be shown again.</p>
      <div className="flex items-center gap-2">
        <code className="bg-muted min-w-0 flex-1 truncate rounded-md px-3 py-2 font-mono text-xs">
          {created.key}
        </code>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground shrink-0 rounded-sm p-1.5 transition-colors"
          onClick={() => void copy(created.key)}
          aria-label={failed ? 'Couldn’t copy the key. Try again' : 'Copy the key'}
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
      <Button variant="secondary" size="sm" onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/**
 * One program: its name, level and what it may read, when a remote tool last
 * used it (DOR-4206), and the button that opens it.
 */
function ProgramRow({ program, onEdit }: { program: ProgramView; onEdit: () => void }) {
  const level = programLevelName(program.savedKey ? null : program.level);
  const expiry = expiryText(program.expiresAt);
  // A value that doesn't parse as a time shows nothing rather than "Invalid Date".
  const remoteUse =
    program.lastUsedRemotelyAt && !Number.isNaN(Date.parse(program.lastUsedRemotelyAt))
      ? program.lastUsedRemotelyAt
      : null;
  const exactRemoteTime = remoteUse ? new Date(remoteUse).toLocaleString() : null;
  return (
    <div
      role="group"
      aria-label={
        exactRemoteTime
          ? `${program.name}. Last used by a remote tool ${exactRemoteTime}`
          : program.name
      }
      className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
    >
      <div className="min-w-0">
        <p className="flex items-center gap-2 truncate text-sm font-medium">
          <span className="truncate">{program.name}</span>
          {program.savedKey && <Badge>Command line</Badge>}
          {!program.enabled && <Badge>Off</Badge>}
        </p>
        <p className="text-muted-foreground text-xs">
          {level} · {reachText(program)}
          {expiry && ` · ${expiry}`}
        </p>
        {/* Only MCP (tool) sessions from another device record this; other API calls don't. */}
        {remoteUse && (
          <p className="text-muted-foreground text-xs">
            Last used by a remote tool ·{' '}
            <time dateTime={remoteUse} title={exactRemoteTime ?? undefined}>
              {formatRelativeTime(remoteUse).replace(/^(Just now|Yesterday)/, (word) =>
                word.toLowerCase()
              )}
            </time>
          </p>
        )}
      </div>
      <Button variant="ghost" size="sm" onClick={onEdit} aria-label={`Change ${program.name}`}>
        <Pencil className="size-(--size-icon-xs)" />
      </Button>
    </div>
  );
}
