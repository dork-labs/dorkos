import type { ComponentProps, ReactNode, Ref } from 'react';
import { ChevronDown, Lock } from 'lucide-react';
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  TOUCH_TARGET_MIN_H,
} from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import type { RowDisclosure } from '../model/use-open-rows';
import { BLOCK_OR_ASK } from '../lib/permission-copy';

/** Props for {@link RowShell}. */
export interface RowShellProps extends RowDisclosure {
  /** The row's test id. */
  testId: string;
  /** The row label, e.g. "Rooms". */
  label: string;
  /** One plain sentence saying what the row covers. */
  description: string;
  /** The current choice as a word, shown where the control is not. */
  choice: string;
  /** The control that changes it. */
  control: ReactNode;
  /** The row takes no Allow, so its control offers two choices. */
  floor?: boolean;
  /** This agent has its own setting here. */
  changed?: boolean;
  /** What is worth saying while the row is closed, and its links. Leave out for nothing. */
  notes?: ReactNode;
  /** The open button, so a Reset can hand focus back to the row. */
  triggerRef?: Ref<HTMLButtonElement>;
  /** What the row opens to. */
  children?: ReactNode;
}

/** A small text link inside a row, tall enough to tap on a narrow one. */
export function RowLink({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="link"
      size="sm"
      className={cn(
        'text-muted-foreground h-auto gap-1 px-0 text-xs font-normal has-[>svg]:px-0 md:h-auto',
        TOUCH_TARGET_MIN_H,
        'md:@sm:min-h-6',
        className
      )}
      {...props}
    />
  );
}

/**
 * The layout every permissions row shares. The chevron and the name are one
 * button that opens it.
 *
 * Sized by its own width, not the viewport's: the agent page is a narrow panel
 * on a wide screen. With room, the control sits on the right, open or closed.
 * Without it, a closed row is its name, its choice as a word and a chevron, and
 * the control shows full width once the row is open.
 *
 * @param props - See {@link RowShellProps}.
 */
export function RowShell({
  testId,
  label,
  description,
  choice,
  control,
  floor = false,
  changed = false,
  notes,
  triggerRef,
  open,
  onOpenChange,
  children,
}: RowShellProps) {
  const chevron = cn(
    'text-muted-foreground size-(--size-icon-sm) shrink-0 motion-safe:transition-transform motion-safe:duration-150',
    !open && '-rotate-90'
  );
  return (
    <Collapsible
      open={open}
      onOpenChange={onOpenChange}
      className="@container"
      data-testid={testId}
    >
      <div className="grid grid-cols-1 @sm:grid-cols-[minmax(0,1fr)_auto] @sm:gap-x-4">
        <CollapsibleTrigger
          ref={triggerRef}
          className={cn(
            'focus-ring flex w-full min-w-0 items-center gap-2 rounded-sm text-left',
            TOUCH_TARGET_MIN_H,
            'md:@sm:min-h-8'
          )}
        >
          <ChevronDown className={cn(chevron, 'hidden @sm:block')} aria-hidden />
          {/* Said in words by the line under the row, so the dot is only for the eye. */}
          {changed ? (
            <span className="bg-primary size-1.5 shrink-0 rounded-full" aria-hidden />
          ) : null}
          <span className="min-w-0 text-sm font-medium">{label}</span>
          {floor ? (
            <Lock
              className="text-muted-foreground size-(--size-icon-xs) shrink-0"
              role="img"
              aria-label={BLOCK_OR_ASK}
            />
          ) : null}
          <span className="text-muted-foreground ml-auto shrink-0 text-sm @sm:hidden">
            {choice}
          </span>
          <ChevronDown className={cn(chevron, '@sm:hidden')} aria-hidden />
        </CollapsibleTrigger>
        <p
          className={cn(
            'text-muted-foreground text-sm @sm:col-span-2 @sm:row-start-2 @sm:block @sm:pl-6 @lg:col-span-1',
            !open && 'hidden'
          )}
        >
          {description}
        </p>
        <div
          className={cn(
            'mt-2 @sm:col-start-2 @sm:row-start-1 @sm:mt-0 @sm:block @lg:row-end-4',
            !open && 'hidden'
          )}
        >
          {control}
        </div>
        {notes ? (
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 pt-1 text-xs empty:hidden @sm:col-span-2 @sm:row-start-3 @sm:pl-6 @lg:col-span-1">
            {notes}
          </div>
        ) : null}
      </div>
      {/* A fade in place of the shared height animation: a long area would push the
          whole list down for 200ms. Important, because the shared one is state-qualified. */}
      <CollapsibleContent className="motion-safe:data-[state=open]:animate-in! motion-safe:data-[state=open]:fade-in-0 pt-1 data-[state=closed]:animate-none! motion-safe:data-[state=open]:duration-150 @sm:pl-6">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
