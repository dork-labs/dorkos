import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/layers/shared/lib/utils';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from './collapsible';

/**
 * A group: the tint a set of related rows sits on, in place of a card.
 *
 * Not a card on purpose. This lives in dialogs, sheets and popovers, and a
 * card there is a surface inside a surface: outlined in light, a hole in dark
 * (a 4% card in a 15% dialog). A foreground tint only ever adds light, so the
 * group is always a step above whatever it sits on (Phase 2, C2). No border,
 * and no variant for danger: the heading and the destructive button say it.
 */
function FieldCard({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="field-card"
      className={cn('bg-row-group overflow-hidden rounded-lg', className)}
      {...props}
    />
  );
}

/**
 * The rows of a group. Each direct child pays `px-4 py-3`, and that space is
 * the only thing between rows: no rule (Phase 2, C3).
 */
function FieldCardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="field-card-content"
      className={cn('[&>*]:px-4 [&>*]:py-3', className)}
      {...props}
    />
  );
}

interface CollapsibleFieldCardProps {
  /** Whether the collapsible section is expanded. */
  open: boolean;
  /** Called when the open state changes. */
  onOpenChange: (open: boolean) => void;
  /** Trigger label — text or ReactNode rendered next to the chevron. */
  trigger: React.ReactNode;
  /** Optional badge rendered beside the trigger label. */
  badge?: React.ReactNode;
  /**
   * Optional control in the header, beside the chevron — a copy button, a
   * reset. Rendered OUTSIDE the trigger, never inside it: a button nested in a
   * button is invalid HTML, and the inner one would toggle the section on every
   * click. Keep it to one control; the header is not a toolbar.
   */
  action?: React.ReactNode;
  /** Content rendered inside the collapsible region. */
  children: React.ReactNode;
  /** Optional className for the outer card. */
  className?: string;
}

/**
 * Collapsible section wrapped in a FieldCard with a right-aligned ChevronDown.
 *
 * The chevron rotates -90deg when collapsed, matching Apple-style settings grouping.
 *
 * The chevron is a sibling of `CollapsibleTrigger`, not a child of it — deliberately,
 * and not merely alongside `action` because `action` has to be. Nested inside the
 * trigger, its own `justify-between` measured the chevron against the TRIGGER's box,
 * which is only as wide as the row minus whatever `action` took — so two stacked
 * cards, one with an `action` and one without, drew their chevrons at two different
 * distances from the shared right edge (review nit: measured 34px apart at 1440px).
 * Out here, both chevrons sit at the same `pr-3` from the card's own edge every time,
 * present or not.
 *
 * Moving it out cost it its click, though: it became a glyph beside the button
 * rather than part of it, and a chevron that does not answer a click is the one
 * affordance in this card that lies (DOR-1815). It is its own `CollapsibleTrigger`
 * now — a second one, which Radix allows — carrying `aria-hidden` and `tabIndex={-1}`
 * so only the pointer gains anything. The keyboard reaches exactly one toggle and a
 * screen reader is told about exactly one, which is what they had before. It also
 * refuses `mousedown`'s default, so a click on it never parks focus on a node that
 * has been removed from the accessibility tree.
 */
function CollapsibleFieldCard({
  open,
  onOpenChange,
  trigger,
  badge,
  action,
  children,
  className,
}: CollapsibleFieldCardProps) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      {/* The frame is `FieldCard` itself, not a copy of its class string — a
          collapsible field card IS a field card, so the surface is stated once.
          The distinct `data-slot` still names this one. */}
      <FieldCard data-slot="collapsible-field-card" className={className}>
        <div className="flex items-center">
          <CollapsibleTrigger className="flex flex-1 items-center px-4 py-3 text-left text-sm font-medium">
            <span className="flex items-center gap-2">
              {trigger}
              {badge}
            </span>
          </CollapsibleTrigger>
          <div className="flex shrink-0 items-center gap-1 pr-3">
            {action}
            <CollapsibleTrigger
              aria-hidden
              tabIndex={-1}
              // A button removed from the accessibility tree must not end up
              // holding focus, and a pointer press focuses its target on
              // mousedown. Refusing that default keeps focus wherever it
              // already was — the click still fires, since preventing mousedown
              // does not cancel the click that follows it.
              onMouseDown={(event) => event.preventDefault()}
              data-testid="collapsible-field-card-chevron"
              className="flex items-center py-3"
            >
              <ChevronDown
                className={cn(
                  'text-muted-foreground size-4 transition-transform',
                  !open && '-rotate-90'
                )}
              />
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent>
          <FieldCardContent>{children}</FieldCardContent>
        </CollapsibleContent>
      </FieldCard>
    </Collapsible>
  );
}

export { FieldCard, FieldCardContent, CollapsibleFieldCard };
export type { CollapsibleFieldCardProps };
