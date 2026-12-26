import { useState } from 'react';

/** Whether one row is open, and how to change that. */
export interface RowDisclosure {
  /** Whether the row is open. */
  open: boolean;
  /** Open or close it. */
  onOpenChange: (open: boolean) => void;
}

const NONE: ReadonlySet<string> = new Set();

/** A copy of the set with one id added or removed. */
function withId(ids: ReadonlySet<string>, id: string, present: boolean): ReadonlySet<string> {
  const next = new Set(ids);
  if (present) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * Which rows of the permissions list are open. Everything starts closed. While
 * something narrows the list, each row opens or stays closed on the list's say,
 * a person can still flip one, and the rows they had open come back when the
 * list is whole again.
 *
 * @param filterKey - What is narrowing the list, as text; empty when nothing is.
 */
export function useOpenRows(filterKey: string) {
  const [opened, setOpened] = useState(NONE);
  const [flipped, setFlipped] = useState({ filterKey, ids: NONE });
  const flips = flipped.filterKey === filterKey ? flipped.ids : NONE;

  return (id: string, openWhileFiltered: boolean): RowDisclosure =>
    filterKey === ''
      ? {
          open: opened.has(id),
          onOpenChange: (open) => setOpened((ids) => withId(ids, id, open)),
        }
      : {
          open: openWhileFiltered !== flips.has(id),
          onOpenChange: (open) =>
            setFlipped({ filterKey, ids: withId(flips, id, open !== openWhileFiltered) }),
        };
}
