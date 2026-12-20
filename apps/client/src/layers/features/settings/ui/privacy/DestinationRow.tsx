import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  TELEMETRY_DESTINATION_NAME_MAX,
  type TelemetryDestinationView,
} from '@dorkos/shared/telemetry-destinations';
import { STEP_UP_NOT_CONFIRMED_MESSAGE, cn, isStepUpNotConfirmed } from '@/layers/shared/lib';
import { Badge, Button, Input, Switch } from '@/layers/shared/ui';
import { describedByWithKillSwitch } from '../../lib/kill-switch-line';
import {
  FORMAT_LABEL,
  changeError,
  destinationTitle,
  hostOf,
  testResultLine,
} from '../../lib/telemetry-destination-lines';
import {
  useTestTelemetryDestination,
  useUpdateTelemetryDestination,
  useWaitingOnConfirm,
} from '../../model/use-telemetry-destinations';

/** One item of the line under a row's title. */
interface MetaItem {
  key: string;
  text: ReactNode;
  /** A host or header names: may break at its own dots, never mid-word unless it must. */
  wraps?: boolean;
}

/**
 * An address or header names with a break chance after each dot and before each hyphen and colon,
 * so a long host wraps at its parts rather than at any letter.
 *
 * @param text - The host or names, as shown.
 */
function withBreaks(text: string): ReactNode[] {
  return text
    .split(/(?<=\.)|(?=[-:])/)
    .flatMap((part, index) => (index === 0 ? [part] : [<wbr key={index} />, part]));
}

interface DestinationRowProps {
  /** The destination, as the server shows it: never a secret. */
  destination: TelemetryDestinationView;
  /** Whether a kill switch stops every send on this computer, so tests are off too. */
  killSwitch: boolean;
  /** Ask to remove it; the section owns the question. */
  onRemove: () => void;
}

/**
 * One destination: what it is, where it sends, an on/off switch, and Send test event with its
 * result in place. Turning one back on may wait on "Confirm it's you"; renaming and turning off
 * run at once.
 */
export function DestinationRow({ destination, killSwitch, onRemove }: DestinationRowProps) {
  const metaId = useId();
  const renameId = useId();
  const resultId = useId();
  const update = useUpdateTelemetryDestination();
  const test = useTestTelemetryDestination();
  const waiting = useWaitingOnConfirm(update.isPending);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const renameButton = useRef<HTMLButtonElement>(null);
  const title = destinationTitle(destination);
  // What sets it apart, in order. An unnamed one's host is already its title. Only a host and
  // header names may wrap inside themselves; the short words stay whole.
  const items: (MetaItem | null)[] = [
    { key: 'format', text: FORMAT_LABEL[destination.format] },
    destination.name === null
      ? null
      : { key: 'host', text: withBreaks(hostOf(destination.address)), wraps: true },
    destination.keySet ? { key: 'key', text: 'Key saved' } : null,
    destination.headerNames?.length
      ? {
          key: 'headers',
          text: <>Headers: {withBreaks(destination.headerNames.join(', '))}</>,
          wraps: true,
        }
      : null,
    destination.enabled ? null : { key: 'off', text: 'Off' },
  ];
  const meta = items.filter((item): item is MetaItem => item !== null);

  // Rename comes back only once the field is gone, and a save lands outside any press, so only an
  // effect sees the button mounted to hand focus back to.
  const focusRename = useRef(false);
  useEffect(() => {
    if (renaming || !focusRename.current) return;
    focusRename.current = false;
    renameButton.current?.focus();
  }, [renaming]);

  /** Leave the name field, handing focus back to Rename. */
  function endRename() {
    focusRename.current = true;
    setRenaming(false);
  }

  function startRename() {
    update.reset();
    test.reset();
    setName(destination.name ?? '');
    setRenaming(true);
  }

  function saveName(event: FormEvent) {
    event.preventDefault();
    const next = name.trim();
    if (next === '' || update.isPending) return;
    update.mutate({ id: destination.id, name: next }, { onSuccess: endRename });
  }

  const result = test.isSuccess
    ? testResultLine(test.data)
    : test.isError
      ? changeError(test.error)
      : null;

  return (
    <li className="space-y-2" data-testid={`telemetry-destination-${destination.id}`}>
      {renaming ? (
        // `data-keeps-escape`: Settings hears Escape first and would close; here it leaves the field.
        <form onSubmit={saveName} data-keeps-escape className="flex flex-wrap items-center gap-2">
          <label htmlFor={renameId} className="sr-only">
            Name
          </label>
          <Input
            id={renameId}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- Intentional: the field appears only after Rename is pressed, and Rename is gone
            autoFocus
            value={name}
            maxLength={TELEMETRY_DESTINATION_NAME_MAX}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              endRename();
            }}
            disabled={update.isPending}
            autoComplete="off"
            className="min-w-0 flex-1 basis-48"
          />
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={update.isPending || name.trim() === ''}
            >
              Save name
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-sm:h-11"
              disabled={update.isPending}
              onClick={endRename}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium [overflow-wrap:break-word]">
              {destination.name ?? withBreaks(title)}
            </p>
            {/* Inline text, not a flex row: items flow like words, and each dot is joined to the
                item before it by a no-break space, so no line starts with one. */}
            <p id={metaId} className="text-muted-foreground text-xs">
              {meta.map((item, index) => (
                <Fragment key={item.key}>
                  {index > 0 && ' '}
                  <span
                    data-meta={item.key}
                    className={item.wraps ? '[overflow-wrap:break-word]' : 'whitespace-nowrap'}
                  >
                    {item.text}
                    {index < meta.length - 1 && <span aria-hidden>{'\u00a0·'}</span>}
                  </span>
                </Fragment>
              ))}
              {destination.format === 'posthog' && destination.keySet === false && (
                <>
                  {' '}
                  <Badge tone="warning" size="xs">
                    Key missing
                  </Badge>
                </>
              )}
              {destination.unencrypted && (
                <>
                  {' '}
                  <Badge tone="warning" size="xs">
                    Unencrypted
                  </Badge>
                </>
              )}
            </p>
          </div>
          <Switch
            checked={!killSwitch && destination.enabled}
            aria-label={`Send to ${title}`}
            aria-describedby={describedByWithKillSwitch(killSwitch, metaId)}
            disabled={killSwitch || update.isPending}
            onCheckedChange={(enabled) => {
              // An old result was about the destination as it was.
              test.reset();
              update.mutate({ id: destination.id, enabled });
            }}
          />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="max-sm:h-11"
          disabled={killSwitch || test.isPending}
          aria-describedby={describedByWithKillSwitch(
            killSwitch,
            result === null ? undefined : resultId
          )}
          onClick={() => test.mutate(destination.id)}
        >
          {test.isPending ? 'Sending…' : 'Send test event'}
        </Button>
        {!renaming && (
          <Button
            ref={renameButton}
            type="button"
            variant="ghost"
            size="sm"
            className="max-sm:h-11"
            onClick={startRename}
          >
            Rename
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={onRemove}>
          Remove
        </Button>
      </div>

      <p
        id={resultId}
        role="status"
        className={cn(
          'text-xs empty:hidden',
          !(test.isSuccess && test.data.ok) && 'text-status-warning-fg'
        )}
      >
        {result}
      </p>

      {waiting && (
        <p role="status" className="text-muted-foreground text-xs">
          Confirm it’s you…
        </p>
      )}
      {update.isError &&
        (isStepUpNotConfirmed(update.error) ? (
          <p role="status" className="text-xs">
            {STEP_UP_NOT_CONFIRMED_MESSAGE}
          </p>
        ) : (
          <p role="alert" className="text-destructive text-xs">
            {changeError(update.error)}
          </p>
        ))}
    </li>
  );
}
