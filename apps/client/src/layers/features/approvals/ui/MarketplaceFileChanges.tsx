import { Fragment } from 'react';
import { ChevronRight } from 'lucide-react';
import type { MarketplaceFileChanges as FileChanges } from '@dorkos/shared/approval-schemas';

/** A path that may wrap after each `/`, never inside a name. */
function WrappingPath({ path }: { path: string }) {
  return path.split('/').map((part, index, parts) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </Fragment>
  ));
}

/** One list of paths, or nothing when it is empty. */
function PathList({ label, paths }: { label: string; paths: readonly string[] }) {
  if (paths.length === 0) return null;
  return (
    <div>
      <p className="text-muted-foreground text-2xs font-medium tracking-wide uppercase">
        {label} <span className="tabular-nums">{paths.length}</span>
      </p>
      <ul className="text-foreground font-mono text-xs [overflow-wrap:anywhere]">
        {paths.map((path) => (
          <li key={path}>
            <WrappingPath path={path} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The counted line a closed list shows. */
function countsOf(files: FileChanges): string {
  const parts = [
    files.added.length > 0 && `${files.added.length} added`,
    files.changed.length > 0 && `${files.changed.length} changed`,
    files.removed.length > 0 && `${files.removed.length} removed`,
    files.more > 0 && `${files.more} more`,
  ].filter(Boolean);
  return parts.length > 0 ? `Files: ${parts.join(', ')}` : 'No files change';
}

/**
 * Which files an update adds, changes and removes, shown after its new reach
 * (DOR-4852). Closed by default: the reach above is what to read first.
 */
export function MarketplaceFileChanges({ files }: { files: FileChanges }) {
  const empty = files.added.length + files.changed.length + files.removed.length === 0;
  if (empty && files.more === 0) {
    return <p className="text-muted-foreground mt-1 text-xs">{countsOf(files)}</p>;
  }
  return (
    <details data-slot="marketplace-file-changes" className="group mt-1 text-xs">
      <summary className="text-muted-foreground focus-visible:ring-ring inline-flex min-h-6 cursor-pointer list-none items-center gap-0.5 rounded-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none max-md:min-h-11 [&::-webkit-details-marker]:hidden">
        {countsOf(files)}
        <ChevronRight
          className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden
        />
      </summary>
      <div className="bg-muted/50 mt-1 flex flex-col gap-2 rounded-md p-2">
        <PathList label="Added" paths={files.added} />
        <PathList label="Changed" paths={files.changed} />
        <PathList label="Removed" paths={files.removed} />
        {files.more > 0 && (
          <p className="text-muted-foreground text-xs">{files.more} more not listed.</p>
        )}
      </div>
    </details>
  );
}
