import { Info } from 'lucide-react';

/** A lasting explanation for why OpenCode helpers are off in this chat. */
export function OpenCodeHelpersOffRow() {
  return (
    <div
      role="note"
      className="bg-muted/50 rounded-msg-tool text-muted-foreground flex items-start gap-2 px-3 py-1.5 text-sm"
    >
      <span className="flex h-[1lh] shrink-0 items-center">
        <Info aria-hidden="true" className="size-(--size-icon-sm)" />
      </span>
      <span>Helpers are off because one uses different approval rules.</span>
    </div>
  );
}
