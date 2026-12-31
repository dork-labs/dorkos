import { useState } from 'react';
import { FileDown } from 'lucide-react';
import { DropdownMenuItem } from '@/layers/shared/ui';
import { findPrintSource } from '../lib/print-source';
import { savePdf, type SavePdfTarget } from '../lib/save-pdf';

/**
 * "Save as PDF…" in the right panel's "…" menu.
 *
 * Off while a room doc is being edited, and while the page is loading or has
 * failed as of the moment the menu opened: its content mounts each time.
 *
 * @param props - What to save.
 */
export function SavePdfMenuItem({ target }: { target: SavePdfTarget }) {
  const [ready] = useState(() => findPrintSource() !== null);
  return (
    <DropdownMenuItem disabled={!ready || target.isEditing} onSelect={() => void savePdf(target)}>
      <FileDown />
      Save as PDF…
    </DropdownMenuItem>
  );
}
