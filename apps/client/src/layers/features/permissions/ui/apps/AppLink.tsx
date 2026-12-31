import type { ComponentProps } from 'react';
import { cn } from '@/layers/shared/lib';
import { RowLink } from '../RowShell';

/**
 * A link beside a row's text that takes no more height than the text, so a line with a link sits
 * where a line without one does. The area it answers to is still finger-sized.
 *
 * @param props - What the link is, as for {@link RowLink}.
 */
export function AppLink({ className, ...props }: ComponentProps<typeof RowLink>) {
  return (
    <RowLink
      className={cn(
        "relative min-h-0 after:absolute after:inset-x-0 after:-top-2 after:-bottom-5 after:content-[''] md:@sm:min-h-0 md:@sm:after:-inset-y-1",
        className
      )}
      {...props}
    />
  );
}
