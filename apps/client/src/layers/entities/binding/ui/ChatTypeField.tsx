import {
  FieldDescription,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/layers/shared/ui';
import { chatTypeChoices, chatTypeGetsNothing, SELECT_ANY } from '../lib/build-preview-sentence';

interface ChatTypeFieldProps {
  /** The chosen chat kind, or the "any" sentinel. */
  value: string;
  onChange: (value: string) => void;
  /** The kind the route was saved with, which stays in the list. */
  saved?: string;
}

/** Which kind of chat a route takes, with a note when the saved kind gets no messages. */
export function ChatTypeField({ value, onChange, saved }: ChatTypeFieldProps) {
  const getsNothing = chatTypeGetsNothing(value);
  return (
    <div className="space-y-1.5 px-4 py-3">
      <Label htmlFor="binding-channel-type">Chat type</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          id="binding-channel-type"
          className="w-full"
          aria-describedby={getsNothing ? 'binding-channel-type-note' : undefined}
        >
          <SelectValue placeholder="Any type" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={SELECT_ANY}>Any type</SelectItem>
          {chatTypeChoices(saved).map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {getsNothing && (
        <FieldDescription id="binding-channel-type-note">
          This chat type gets no messages. For channels and threads, choose Group.
        </FieldDescription>
      )}
    </div>
  );
}
