import { TriangleAlert } from 'lucide-react';
import type { AlwaysAllowScope } from '@dorkos/shared/types';
import { cn } from '@/layers/shared/lib';
import { ApprovalRequestBox, ApprovalRequestText } from '@/layers/shared/ui';
import { alwaysAllowLines, onlyAddsAllows, type AlwaysAllowLine } from '../lib/always-allow-lines';
import { alwaysAllowScopeLabel } from '../lib/always-allow-scope-label';

/** A rule or command is drawn whole, left to right, and wraps anywhere. */
const RULE_CLASS = 'font-mono [overflow-wrap:anywhere] whitespace-pre-wrap [unicode-bidi:isolate]';

/** The exact rule, whole, in small type under the words that explain it. */
export function AlwaysAllowRule({ rule }: { rule: string }) {
  return (
    <span dir="ltr" data-slot="always-allow-rule" className={cn('text-2xs block', RULE_CLASS)}>
      <ApprovalRequestText text={rule} />
    </span>
  );
}

/** One rule: its plain words with the rule under them, or the rule alone. */
function AlwaysAllowRow({ line }: { line: AlwaysAllowLine }) {
  if (!line.words) {
    return (
      <li dir="ltr" className={cn('text-foreground', RULE_CLASS)}>
        <ApprovalRequestText text={line.rule} />
      </li>
    );
  }
  return (
    <li>
      <span className="text-foreground block [overflow-wrap:anywhere]">
        {line.reach === 'any' && (
          <TriangleAlert
            aria-hidden
            className="text-status-warning-fg mr-1 inline size-(--size-icon-xs) align-[-0.125em]"
          />
        )}
        {line.words.map((part, i) =>
          typeof part === 'string' ? (
            part
          ) : (
            <code
              key={i}
              dir="ltr"
              className={cn('bg-muted -mx-0.5 rounded-sm box-decoration-clone px-0.5', RULE_CLASS)}
            >
              <ApprovalRequestText text={part.code} />
            </code>
          )
        )}
      </span>
      <AlwaysAllowRule rule={line.rule} />
    </li>
  );
}

/**
 * What Always allow covers: each rule in plain words with the exact rule under
 * it, anything wide at the top. The list grows to fit; one too long for the
 * screen scrolls and says so, which keeps the answers below it in view.
 */
export function AlwaysAllowAdds({
  adds,
  scope,
  className,
}: {
  adds: readonly string[];
  /** The widest reach of anything listed, when the server named it. */
  scope?: AlwaysAllowScope;
  className?: string;
}) {
  if (adds.length === 0) return null;
  const scopeLabel = alwaysAllowScopeLabel(scope);
  const verb = onlyAddsAllows(adds) ? 'covers' : 'changes';
  const heading = scopeLabel ? `Always allow, in ${scopeLabel}, ${verb}` : `Always allow ${verb}`;
  return (
    <div data-slot="always-allow-adds" className={cn('text-muted-foreground text-xs', className)}>
      <p>{heading}:</p>
      <ApprovalRequestBox
        label={heading}
        // The side padding keeps a chip's edge from being cut off by the scroll.
        className="-mx-0.5 mt-1 max-h-[40dvh] rounded-none bg-transparent px-0.5 py-0"
      >
        <ul className="space-y-1.5">
          {alwaysAllowLines(adds, scope).map((line, i) => (
            <AlwaysAllowRow key={i} line={line} />
          ))}
        </ul>
      </ApprovalRequestBox>
    </div>
  );
}
