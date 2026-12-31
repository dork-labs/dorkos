/**
 * The request on an approval card, drawn as it will run.
 *
 * Every approval surface draws a request with these parts, so it reads the same
 * on a small card, in a group and in the chat. Transcripts and receipts keep
 * their own shorter wording.
 *
 * @module shared/ui/approval-request
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  missingRequestLine,
  requestNoteLabel,
  splitRequestText,
  type ApprovalRequestDescription,
  type RequestField,
  type RequestNote,
} from '@dorkos/shared/approval-request';
import { cn } from '@/layers/shared/lib/utils';
import { useScrollOverflow } from '@/layers/shared/model';

/** Values keep their own line breaks, wrap anywhere, and always read left to right. */
const VALUE_CLASS =
  'text-foreground min-w-0 font-mono text-xs leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap [unicode-bidi:isolate]';

/**
 * A request's text, with hidden characters and long blank runs drawn as chips.
 * A chip is an element with its own look, so typed text can't read as one.
 */
export function ApprovalRequestText({ text }: { text: string }) {
  return splitRequestText(text).map((segment, i) =>
    'text' in segment ? (
      segment.text
    ) : (
      <span
        // Segments never reorder, so their position is a stable key.
        key={i}
        data-slot="request-mark"
        className="text-muted-foreground bg-background rounded-sm border px-1 font-mono text-xs whitespace-nowrap"
      >
        {segment.mark}
      </span>
    )
  );
}

/**
 * The box a request sits in. A long one scrolls inside it, and until its end is
 * in view the box says how long it is. That line keeps its space afterwards, so
 * the answers below never move while someone scrolls.
 */
export function ApprovalRequestBox({
  label,
  count,
  className,
  children,
}: {
  /** What the box holds, for a screen reader. */
  label: string;
  /** How many requests it holds, said with its length when it holds several. */
  count?: number;
  /** Height cap and spacing. */
  className?: string;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const { onScroll, start, end } = useScrollOverflow(boxRef);
  const scrolls = start || end;
  const [lines, setLines] = useState(0);

  // Read on every commit, like the overflow itself: new content changes both.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !scrolls) return;
    const lineHeight = Number.parseFloat(getComputedStyle(box).lineHeight);
    if (lineHeight > 0) setLines(Math.round(box.scrollHeight / lineHeight));
  });

  const size = [
    count !== undefined && `${count} requests`,
    lines > 0 && `${lines.toLocaleString('en-US')} lines`,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div className="min-w-0">
      <div className="relative">
        <div
          ref={boxRef}
          onScroll={onScroll}
          data-slot="approval-request"
          role="group"
          aria-label={label}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users must be able to scroll a long request.
          tabIndex={scrolls ? 0 : undefined}
          className={cn(
            'focus-ring-inset bg-muted max-h-64 overflow-y-auto overscroll-contain rounded-md p-2 text-xs leading-5',
            className
          )}
        >
          {children}
        </div>
        {end && (
          <div
            aria-hidden="true"
            data-slot="approval-request-fade"
            className="from-muted pointer-events-none absolute inset-x-0 bottom-0 h-8 rounded-b-md bg-gradient-to-t to-transparent"
          />
        )}
      </div>
      {scrolls && (
        <p
          data-slot="approval-request-more"
          className={cn('text-muted-foreground mt-1 text-xs', !end && 'invisible')}
        >
          {size && `${size}. `}
          Scroll for more.
        </p>
      )}
    </div>
  );
}

/** Arguments by name. A name has its own line and look, so a value can't pass for one. */
function RequestFields({ fields }: { fields: readonly RequestField[] }) {
  return (
    <dl className="space-y-1.5">
      {fields.map(({ name, value }, i) => (
        <div key={`${i}-${name}`} className="min-w-0">
          <dt className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
            <ApprovalRequestText text={name} />
          </dt>
          <dd dir="ltr" className={VALUE_CLASS}>
            <ApprovalRequestText text={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One request, whole: what leads it, then every other argument by name. */
export function ApprovalRequest({
  request,
  refuse = "Don't allow",
}: {
  request: ApprovalRequestDescription;
  /** The word on this card's own refusing button. */
  refuse?: "Don't allow" | 'Deny';
}) {
  switch (request.state) {
    case 'missing':
      return <p data-slot="approval-request-missing">{missingRequestLine(refuse)}</p>;
    case 'no-input':
      return <p className="text-muted-foreground">Runs with no input.</p>;
    case 'raw':
      return (
        <p dir="ltr" className={VALUE_CLASS}>
          <ApprovalRequestText text={request.text} />
        </p>
      );
    case 'shown': {
      const [only, ...others] = request.lead;
      // A command on its own needs no name beside it.
      const bare = only?.name === 'Command' && others.length === 0;
      return (
        <div className="space-y-1.5">
          {bare ? (
            <p dir="ltr" className={VALUE_CLASS}>
              <ApprovalRequestText text={only.value} />
            </p>
          ) : (
            request.lead.length > 0 && <RequestFields fields={request.lead} />
          )}
          {request.fields.length > 0 && <RequestFields fields={request.fields} />}
        </div>
      );
    }
  }
}

/** The arguments that name the one file a call is about. */
const PATH_ARGUMENTS: ReadonlySet<string> = new Set(['file_path', 'notebook_path', 'path']);

/** The path a request was stopped for, unless the request already shows it by name. */
export function ApprovalRequestPath({
  request,
  path,
}: {
  request: ApprovalRequestDescription;
  path: string | undefined;
}) {
  if (!path) return null;
  const named =
    request.state === 'shown' &&
    request.fields.some(({ name, value }) => PATH_ARGUMENTS.has(name) && value === path);
  if (named) return null;
  return (
    <p className="text-muted-foreground font-mono text-xs [overflow-wrap:anywhere]">
      Path: <ApprovalRequestText text={path} />
    </p>
  );
}

/** The notes that came with a request, each behind whose words it is. */
export function ApprovalRequestNotes({ notes }: { notes: readonly RequestNote[] }) {
  return notes.map((note, i) => (
    <p
      key={i}
      data-slot="approval-request-note"
      className="text-muted-foreground text-xs [overflow-wrap:anywhere] whitespace-pre-wrap"
    >
      <span className="font-medium">
        <ApprovalRequestText text={requestNoteLabel(note)} />
      </span>{' '}
      <ApprovalRequestText text={note.text} />
    </p>
  ));
}
