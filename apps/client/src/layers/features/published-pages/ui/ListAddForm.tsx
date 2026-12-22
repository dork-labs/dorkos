import { useId, useState, type FormEvent } from 'react';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import { Button, Input, Label } from '@/layers/shared/ui';
import { addedText, listEntryOf } from '../lib/page-copy';
import { useAddToPageList } from '../model/use-published-pages';

/** Props for {@link ListAddForm}. */
export interface ListAddFormProps {
  /** The page whose list it adds to. */
  page: PageRow;
}

/**
 * Add one email address, or a whole domain, to a page's list (DOR-5714). With
 * an `@` it is one address; without one, anyone with email at that domain.
 */
export function ListAddForm({ page }: ListAddFormProps) {
  const inputId = useId();
  const [text, setText] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const add = useAddToPageList();
  const entry = listEntryOf(text);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!entry || add.isPending) return;
    setDone(null);
    const result = await add.run(page, entry);
    if (result) {
      setDone(addedText(result));
      setText('');
    }
  };

  return (
    <form onSubmit={submit} className="space-y-1.5">
      <Label htmlFor={inputId} className="text-sm font-medium">
        Add someone
      </Label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setDone(null);
            add.reset();
          }}
          placeholder="name@example.com or example.com"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant="secondary" disabled={!entry || add.isPending}>
          {add.isPending ? 'Adding…' : 'Add'}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">
        They sign in with that email to open it. A domain lets in everyone there.
      </p>
      {add.error && (
        <p className="text-status-warning-fg text-sm" role="alert">
          {add.error}
        </p>
      )}
      {done && (
        <p className="text-sm" role="status">
          {done}
        </p>
      )}
    </form>
  );
}
