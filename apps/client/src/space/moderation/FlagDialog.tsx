import { Button, Label, Textarea } from '@dork-labs/ui';
import { useId, useState } from 'react';
import type { CommunityWireReport } from '@dorkos/shared/community-wire';
import { describeError, request } from '../api.js';
import { FocusDialog } from '../components/FocusDialog.js';
import { REPORT_REASON_LABELS } from './ReportQueue.js';

/** The longest note a flag carries, as the server accepts it. */
const FLAG_NOTE_MAX = 1000;

type Reason = CommunityWireReport['reason'];

/**
 * Ask why something is flagged, with an optional note, and send it to the space's owners and
 * admins. The dialog stays open with the server's words when it refuses.
 */
export function FlagDialog({
  title,
  intro,
  path,
  reasons,
  initialReason = '',
  noteHint,
  onSent,
  onClose,
}: {
  title: string;
  /** Who sees it, said before anything is sent. */
  intro: string;
  /** The route that takes the flag. */
  path: string;
  reasons: readonly Reason[];
  /** The reason picked at first. With none, the person picks one before they can send. */
  initialReason?: Reason | '';
  noteHint?: string;
  onSent: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState<Reason | ''>(initialReason);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send() {
    setBusy(true);
    setError('');
    try {
      await request(path, 'POST', { reason, ...(note.trim() ? { note: note.trim() } : {}) });
      onSent();
    } catch (cause) {
      setError(describeError(cause));
      setBusy(false);
    }
  }
  return (
    <FocusDialog title={title} error={error} onClose={onClose}>
      <p className="mb-4 pt-2">{intro}</p>
      <div className="field">
        <Label htmlFor={`${id}-reason`}>Reason</Label>
        <select
          id={`${id}-reason`}
          value={reason}
          onChange={(event) => setReason(event.target.value as Reason)}
        >
          {!initialReason && (
            <option value="" disabled>
              Choose a reason
            </option>
          )}
          {reasons.map((value) => (
            <option key={value} value={value}>
              {REPORT_REASON_LABELS[value]}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <Label htmlFor={`${id}-note`}>Note (optional)</Label>
        <Textarea
          id={`${id}-note`}
          maxLength={FLAG_NOTE_MAX}
          value={note}
          aria-describedby={noteHint ? `${id}-hint` : undefined}
          onChange={(event) => setNote(event.target.value)}
        />
        {noteHint && (
          <span className="hint" id={`${id}-hint`}>
            {noteHint}
          </span>
        )}
      </div>
      <div className="row justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy || !reason} onClick={() => void send()}>
          Flag
        </Button>
      </div>
    </FocusDialog>
  );
}
