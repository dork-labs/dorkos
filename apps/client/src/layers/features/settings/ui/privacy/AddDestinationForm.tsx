import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  TELEMETRY_DESTINATION_NAME_MAX,
  type TelemetryDestinationFormat,
} from '@dorkos/shared/telemetry-destinations';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, isStepUpNotConfirmed } from '@/layers/shared/lib';
import { Button, Input, Label, SegmentedControl, SegmentedControlItem } from '@/layers/shared/ui';
import {
  EMPTY_DESTINATION_FORM,
  FORMAT_LABEL,
  addInputFrom,
  changeError,
  destinationFormProblem,
  isPlainHttpElsewhere,
  type DestinationForm,
  type FormField,
  type FormProblem,
} from '../../lib/telemetry-destination-lines';
import {
  useAddTelemetryDestination,
  useWaitingOnConfirm,
} from '../../model/use-telemetry-destinations';
import { HeaderRows } from './HeaderRows';

/** The address field's label and helper, per format. */
const ADDRESS: Record<TelemetryDestinationFormat, { label: string; hint: string }> = {
  dorkos: { label: 'Address', hint: 'The base address of a DorkOS-format ingest.' },
  posthog: { label: 'Host', hint: 'Your PostHog address, with no path.' },
  otlp: { label: 'Endpoint', hint: 'Logs go to this address plus /v1/logs.' },
};

interface AddDestinationFormProps {
  /** Close the form; `added` once the destination is saved. Everything typed goes with it. */
  onClose: (added: boolean) => void;
  /** The format it opens on. The section opens on DorkOS; the Dev Playground shows each. */
  initialFormat?: TelemetryDestinationFormat;
  /** Move focus to the format on open. Off where the form shows at rest, as in the Dev Playground. */
  focusOnOpen?: boolean;
}

/**
 * Add a destination, inline under the list. Keys and header values are typed once into hidden
 * fields and never come back. Add runs "Confirm it's you" when the server holds it; a cancel or a
 * refusal keeps everything typed until the form closes.
 */
export function AddDestinationForm({
  onClose,
  initialFormat = 'dorkos',
  focusOnOpen = true,
}: AddDestinationFormProps) {
  const formatLabelId = useId();
  const addressId = useId();
  const addressHintId = useId();
  const httpWarningId = useId();
  const keyId = useId();
  const keyHintId = useId();
  const headersLabelId = useId();
  const headersHintId = useId();
  const nameId = useId();
  const nameHintId = useId();
  const problemId = useId();
  const formatRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<DestinationForm>({
    ...EMPTY_DESTINATION_FORM,
    format: initialFormat,
  });
  const [problem, setProblem] = useState<FormProblem | null>(null);
  // A refusal is kept here, not on the mutation: the mutation is reset as it settles, so its
  // variables (the typed secrets) leave the cache and only the fields still hold them.
  const [refusal, setRefusal] = useState<unknown>(null);
  const add = useAddTelemetryDestination();
  const waiting = useWaitingOnConfirm(add.isPending);
  const busy = add.isPending;
  const set = (patch: Partial<DestinationForm>) => setForm((now) => ({ ...now, ...patch }));

  // The first stop is the format, the first choice the form asks for.
  useEffect(() => {
    if (!focusOnOpen) return;
    formatRef.current?.querySelector<HTMLElement>('[role="radio"][data-state="checked"]')?.focus();
  }, [focusOnOpen]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found = destinationFormProblem(form);
    setProblem(found);
    if (found) return;
    setRefusal(null);
    add.mutate(addInputFrom(form), {
      onSuccess: () => onClose(true),
      onError: (error) => setRefusal(error),
      onSettled: () => add.reset(),
    });
  }

  const ids = (...list: (string | false | undefined)[]) =>
    list.filter(Boolean).join(' ') || undefined;
  const problemFor = (field: FormField) => (problem?.field === field ? problemId : undefined);
  const problemLine = (field: FormField) =>
    problem?.field === field ? (
      <p id={problemId} role="alert" className="text-destructive text-xs">
        {problem.message}
      </p>
    ) : null;
  const hasSecret =
    (form.format === 'posthog' && form.projectKey !== '') ||
    (form.format === 'otlp' && form.headers.some((row) => row.value !== ''));
  const plainHttp = isPlainHttpElsewhere(form.address);
  const address = ADDRESS[form.format];

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Add destination"
      className="space-y-4"
      data-testid="telemetry-add-destination-form"
    >
      <div className="space-y-1.5">
        <p id={formatLabelId} className="text-sm font-medium">
          Format
        </p>
        <SegmentedControl
          ref={formatRef}
          aria-labelledby={formatLabelId}
          value={form.format}
          disabled={busy}
          className="sm:w-fit"
          onValueChange={(next) => {
            setProblem(null);
            set({ format: next as TelemetryDestinationFormat });
          }}
        >
          {(['dorkos', 'posthog', 'otlp'] as const).map((format) => (
            <SegmentedControlItem
              key={format}
              value={format}
              className="px-3 text-sm max-sm:min-h-11"
            >
              {FORMAT_LABEL[format]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor={addressId}>{address.label}</Label>
        <Input
          id={addressId}
          type="url"
          inputMode="url"
          value={form.address}
          onChange={(event) => set({ address: event.target.value })}
          aria-invalid={problem?.field === 'address' || undefined}
          aria-describedby={ids(problemFor('address'), addressHintId, plainHttp && httpWarningId)}
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          className="font-mono"
        />
        {problemLine('address')}
        <p id={addressHintId} className="text-muted-foreground text-xs">
          {address.hint}
        </p>
        {plainHttp && (
          <p id={httpWarningId} role="status" className="text-status-warning-fg text-xs">
            {hasSecret
              ? 'Plain http. Data and keys travel unencrypted.'
              : 'Plain http. Data travels unencrypted.'}
          </p>
        )}
      </div>

      {form.format === 'posthog' && (
        <div className="space-y-1.5">
          <Label htmlFor={keyId}>Project key</Label>
          <Input
            id={keyId}
            type="password"
            value={form.projectKey}
            onChange={(event) => set({ projectKey: event.target.value })}
            aria-invalid={problem?.field === 'projectKey' || undefined}
            aria-describedby={ids(problemFor('projectKey'), keyHintId)}
            autoComplete="new-password"
            disabled={busy}
            className="font-mono"
          />
          {problemLine('projectKey')}
          <p id={keyHintId} className="text-muted-foreground text-xs">
            Saved encrypted on this computer. Never shown again.
          </p>
        </div>
      )}

      {form.format === 'otlp' && (
        <div className="space-y-1.5" role="group" aria-labelledby={headersLabelId}>
          <p id={headersLabelId} className="text-sm font-medium">
            Headers
          </p>
          <HeaderRows
            rows={form.headers}
            onChange={(headers) => set({ headers })}
            disabled={busy}
            describedBy={ids(problemFor('headers'), headersHintId)}
          />
          {problemLine('headers')}
          <p id={headersHintId} className="text-muted-foreground text-xs">
            Values are saved encrypted and never shown again.
          </p>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor={nameId}>Name</Label>
        <Input
          id={nameId}
          value={form.name}
          maxLength={TELEMETRY_DESTINATION_NAME_MAX}
          onChange={(event) => set({ name: event.target.value })}
          aria-describedby={nameHintId}
          autoComplete="off"
          disabled={busy}
        />
        <p id={nameHintId} className="text-muted-foreground text-xs">
          Optional. Tells it apart in this list.
        </p>
      </div>

      {refusal !== null &&
        (isStepUpNotConfirmed(refusal) ? (
          <p role="status" className="text-sm">
            {STEP_UP_NOT_CONFIRMED_MESSAGE}
          </p>
        ) : (
          <p role="alert" className="text-destructive text-sm">
            {changeError(refusal)}
          </p>
        ))}

      {/* On a phone, full width with Add on top, as a dialog footer stacks. */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="ghost"
          className="max-sm:h-11 max-sm:w-full"
          disabled={busy}
          onClick={() => onClose(false)}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          className="max-sm:h-11 max-sm:w-full"
          disabled={busy}
          aria-busy={busy}
        >
          {waiting ? 'Confirm it’s you…' : 'Add destination'}
        </Button>
      </div>
    </form>
  );
}
