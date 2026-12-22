import { Link2, RefreshCw, TriangleAlert, Unplug, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  FieldCard,
  FieldCardContent,
  Input,
  Label,
  SettingRow,
  Skeleton,
  Spinner,
} from '@/layers/shared/ui';
import { useConfig, useTelemetrySinkView } from '@/layers/entities/config';
import {
  appCount,
  ConnectionImpactList,
  dorkosAccountApps,
  splitByImpact,
  useConnectorConnections,
} from '@/layers/entities/connectors';
import { cn, formatRelativeTime } from '@/layers/shared/lib';
import { SETTINGS_RELINK_SECTION, useSettingsDeepLink } from '@/layers/shared/model';
import { DEVICE_NAME_MAX_LENGTH, normalizeDeviceName } from '@dorkos/shared/device-name';
import { resolveAccountLinkConsent } from '@dorkos/shared/telemetry-consent';
import {
  useCloudLink,
  useCloudStatus,
  type CloudLinkView,
  type StartCloudLinkOptions,
} from '../model/use-cloud-link';
import { PendingLinkCode } from './PendingLinkCode';

/** How a relink that did not replace the link ended, as the linked view carries it. */
type CloudLinkRelinkOutcome = Extract<CloudLinkView, { kind: 'linked' }>['relinkOutcome'];

/** Props for {@link CloudLinkPanel}. */
export interface CloudLinkPanelProps {
  /**
   * The page shown before this computer is linked — what an account would add
   * here — drawn above the link controls. The caller owns it because only the
   * caller knows which benefits the server reports as wired.
   */
  signedOut?: ReactNode;
  /**
   * The signed-in sections, drawn between the account line and "Unlink this
   * computer" once linked.
   */
  children?: ReactNode;
}

/**
 * The DorkOS account, from not linked to linked: the device-link flow and its
 * recovery states before, the account line, "Link again" and "Unlink this
 * computer" after, with the caller's own content in each half. Always
 * available: local login and the account link are independent systems, so
 * this never gates on the auth session.
 *
 * All flow state lives in {@link useCloudLink}, and this is its ONE caller on
 * screen — the signed-in content arrives as children rather than reading the
 * flow a second time, so two copies of the poll can never race.
 *
 * Composed into Settings › DorkOS account (sibling UI composition).
 *
 * @param props - The two halves' content. See {@link CloudLinkPanelProps}.
 */
export function CloudLinkPanel({ signedOut, children }: CloudLinkPanelProps) {
  const { view, start, unlink, cancel, starting, unlinking, startError, unlinkError } =
    useCloudLink();
  useRelinkRequest(view, start);
  // A relink keeps this computer linked while its code is showing, so the
  // signed-out page (what an account WOULD add) is not drawn over it.
  const alreadyLinked = useCloudStatus().data?.linked === true;

  if (view.kind === 'loading') return <Skeleton className="h-24 w-full" />;

  if (view.kind === 'linked') {
    return (
      <div className="space-y-4">
        <LinkedState
          view={view}
          start={start}
          starting={starting}
          startError={startError}
          dismiss={cancel}
        />
        {children}
        <UnlinkSection unlink={unlink} unlinking={unlinking} unlinkError={unlinkError} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!alreadyLinked && signedOut}
      <FieldCard>
        <FieldCardContent>
          <CloudLinkBody
            view={view}
            start={start}
            cancel={cancel}
            starting={starting}
            startError={startError}
            relinking={alreadyLinked}
          />
        </FieldCardContent>
      </FieldCard>
    </div>
  );
}

/**
 * Start linking again when Settings was opened to do that (from a "Link my
 * DorkOS account again" button elsewhere), so one click gets a person to a
 * fresh link code. Acts once the panel knows its state, never while a code is
 * already showing, and clears the section so the request is spent.
 */
function useRelinkRequest(view: CloudLinkView, start: () => Promise<unknown>): void {
  const { section, setSection } = useSettingsDeepLink();
  const handled = useRef(false);
  const requested = section === SETTINGS_RELINK_SECTION;
  useEffect(() => {
    if (!requested) {
      handled.current = false;
      return;
    }
    if (handled.current || view.kind === 'loading') return;
    handled.current = true;
    setSection(null);
    if (view.kind !== 'pending') void start();
  }, [requested, view.kind, start, setSection]);
}

interface BodyProps {
  view: Exclude<CloudLinkView, { kind: 'loading' } | { kind: 'linked' }>;
  start: (options?: StartCloudLinkOptions) => Promise<unknown>;
  cancel: () => Promise<void>;
  starting: boolean;
  startError: string | null;
  /** This computer is still linked: the code on screen is for a NEW link. */
  relinking: boolean;
}

/** Render the state-specific body for a not-yet-linked {@link CloudLinkView}. */
function CloudLinkBody({ view, start, cancel, starting, startError, relinking }: BodyProps) {
  switch (view.kind) {
    case 'idle':
      return (
        <IdleState
          start={start}
          starting={starting}
          startError={startError}
          suggestedName={view.suggestedDeviceName}
        />
      );
    case 'pending':
      // Keyed by the code so a fresh code starts a fresh countdown and clears
      // any error left over from the last one.
      return (
        <PendingLinkCode
          key={view.userCode}
          view={view}
          cancel={cancel}
          relinking={relinking}
          cancelError={startError}
        />
      );
    case 'expired':
      return (
        <RecoveryState
          title="Your code expired"
          description="It ran out before you approved it."
          actionLabel="Get a new code"
          onAction={start}
          pending={starting}
        />
      );
    case 'denied':
      return (
        <RecoveryState
          title="Link request denied"
          description="It was turned down on dorkos.ai."
          actionLabel="Link this computer"
          onAction={start}
          pending={starting}
        />
      );
    case 'revoked':
      return (
        <RecoveryState
          title="This computer was unlinked"
          description="DorkOS removed its access to your account."
          actionLabel="Link again"
          onAction={start}
          pending={starting}
        />
      );
  }
}

/** Not linked, no flow in progress — the entry point. */
function IdleState({
  start,
  starting,
  startError,
  suggestedName,
}: {
  start: (options?: StartCloudLinkOptions) => Promise<unknown>;
  starting: boolean;
  startError: string | null;
  /** The name the server would link under; the field starts with it. */
  suggestedName: string | undefined;
}) {
  const nameId = useId();
  const nameHintId = useId();
  // Prefilled with the server's suggestion: the name this computer was linked
  // under when a person chose it, else a plain default. Until it arrives the
  // field is empty and Link waits. Left alone, the link sends no name and the
  // server uses that same suggestion; only a name typed here is sent.
  const [typedName, setTypedName] = useState<string | null>(null);
  const deviceName = typedName ?? suggestedName ?? '';
  const chosenName = normalizeDeviceName(deviceName);
  // No account-link choice here (DOR-5008); it lives in Settings › Privacy & data (DOR-5723).
  // The line shows only when this link would tie usage counts to the account.
  // The env kill switches live on the server; the sink view reports them, so
  // a stored yes under DO_NOT_TRACK never claims a tie that nothing sends.
  const { data: config } = useConfig();
  const { data: sinkView } = useTelemetrySinkView();
  const telemetry = config?.telemetry;
  const linksUsage =
    sinkView?.killSwitch !== true &&
    resolveAccountLinkConsent(telemetry, {}, telemetry?.channelDefault);
  const handleLink = useCallback(
    () => start(typedName === null || chosenName === null ? {} : { deviceName: chosenName }),
    [start, typedName, chosenName]
  );

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={nameId}>Name for this computer</Label>
        <Input
          id={nameId}
          value={deviceName}
          onChange={(event) => setTypedName(event.target.value)}
          maxLength={DEVICE_NAME_MAX_LENGTH}
          autoComplete="off"
          disabled={starting}
          aria-describedby={nameHintId}
        />
        <p id={nameHintId} className="text-muted-foreground text-xs">
          Your account shows this name.
        </p>
      </div>
      {linksUsage && (
        <div className="text-muted-foreground space-y-0.5 text-xs">
          <p>Linking also ties your usage counts to this account.</p>
          <p>To stop it, turn it off in Settings › Privacy & data.</p>
        </div>
      )}

      <Button onClick={() => void handleLink()} disabled={starting || chosenName === null}>
        {starting ? (
          <Spinner className="mr-1.5" />
        ) : (
          <Link2 className="mr-1.5 size-(--size-icon-sm)" />
        )}
        {starting ? 'Starting…' : 'Link this computer'}
      </Button>
      {startError && (
        <p className="text-destructive text-sm" role="alert">
          {startError}
        </p>
      )}
    </div>
  );
}

/**
 * Linked — who this computer is signed in as, when it last heard from the
 * account, and "Link again". Linking again keeps this computer linked until the
 * new link is approved, and is how a link that needs updating picks up the
 * update. Unlinking is the page's last section, not a button up here.
 */
function LinkedState({
  view,
  start,
  starting,
  startError,
  dismiss,
}: {
  view: Extract<CloudLinkView, { kind: 'linked' }>;
  start: () => Promise<unknown>;
  starting: boolean;
  startError: string | null;
  dismiss: () => Promise<void>;
}) {
  return (
    <div className="space-y-4">
      {view.relinkOutcome && <RelinkNote outcome={view.relinkOutcome} dismiss={dismiss} />}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">Signed in</p>
          {view.accountLabel ? (
            <p className="text-foreground truncate text-sm">{view.accountLabel}</p>
          ) : (
            <p className="text-muted-foreground text-sm">Syncing account…</p>
          )}
          {view.lastHeartbeatAt && (
            <p className="text-muted-foreground text-xs">
              Last synced {formatRelativeTime(view.lastHeartbeatAt).toLowerCase()}
            </p>
          )}
        </div>
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          onClick={() => void start()}
          disabled={starting}
        >
          {starting ? <Spinner className="mr-1.5" /> : <RefreshCw className="mr-1.5 size-3.5" />}
          Link again
        </Button>
      </div>
      {startError && (
        <p role="alert" className="text-destructive text-sm">
          {startError}
        </p>
      )}
    </div>
  );
}

/** The last thing on the signed-in page: taking this computer off the account. */
function UnlinkSection({
  unlink,
  unlinking,
  unlinkError,
}: {
  unlink: () => Promise<void>;
  unlinking: boolean;
  unlinkError: string | null;
}) {
  return (
    <FieldCard>
      <FieldCardContent>
        <SettingRow
          label="Unlink this computer"
          description="Stops using your DorkOS account. You can link again anytime."
        >
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="secondary"
                size="sm"
                disabled={unlinking}
                aria-label="Unlink this computer"
              >
                <Unplug className={cn('mr-1.5 size-3.5', unlinking && 'animate-pulse')} />
                {unlinking ? 'Unlinking…' : 'Unlink'}
              </Button>
            </AlertDialogTrigger>
            <UnlinkConfirm unlink={unlink} />
          </AlertDialog>
        </SettingRow>
        {unlinkError && (
          <p role="alert" className="text-destructive text-sm">
            {unlinkError}
          </p>
        )}
      </FieldCardContent>
    </FieldCard>
  );
}

const RELINK_NOTE: Record<NonNullable<CloudLinkRelinkOutcome>, string> = {
  denied: 'The new link was turned down on dorkos.ai.',
  expired: 'The new link’s code expired.',
  failed: 'The new link couldn’t finish.',
};

/**
 * Why a relink didn't finish, on a computer that never stopped being linked.
 * Quiet on purpose: nothing is broken, so it reads as a note, not an alarm.
 */
function RelinkNote({
  outcome,
  dismiss,
}: {
  outcome: NonNullable<CloudLinkRelinkOutcome>;
  dismiss: () => Promise<void>;
}) {
  return (
    <div role="status" className="bg-muted/40 flex items-start gap-2 rounded-lg p-3 text-sm">
      <p className="min-w-0 flex-1">{RELINK_NOTE[outcome]} This computer is still linked.</p>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Dismiss"
        className="-my-1 shrink-0"
        onClick={() => void dismiss()}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

/**
 * The unlink confirmation. Unlinking also stops every app connected through
 * the DorkOS account, so it lists them and the button says how many, the same
 * way removing a key does in Settings › Connections.
 */
function UnlinkConfirm({ unlink }: { unlink: () => Promise<void> }) {
  const connections = useConnectorConnections();
  const apps = connections.data ? dorkosAccountApps(connections.data.connections) : [];
  const { stopping, idle } = splitByImpact(apps);
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Unlink this computer?</AlertDialogTitle>
        <AlertDialogDescription>
          It stops using your DorkOS account. You can link again anytime.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {connections.isPending ? (
        <p className="text-muted-foreground text-sm">Checking which apps use this account…</p>
      ) : connections.isError ? (
        <p className="text-muted-foreground text-sm">
          Couldn’t check which apps use this account. Any that do will stop working.
        </p>
      ) : (
        <ConnectionImpactList
          stopping={stopping}
          idle={idle}
          stopLine={`${stopping.length === 1 ? 'This app' : `These ${stopping.length} apps`} will stop working for every agent:`}
        />
      )}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={() => void unlink()}>
          {stopping.length > 0 ? `Unlink and stop ${appCount(stopping.length)}` : 'Unlink'}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/** Shared layout for the expired / denied / revoked recovery states. */
function RecoveryState({
  title,
  description,
  actionLabel,
  onAction,
  pending,
}: {
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => Promise<unknown>;
  pending: boolean;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <TriangleAlert className="text-status-warning-dot mt-0.5 size-4 shrink-0" />
        <div className="space-y-1">
          <p className="text-sm font-medium">{title}</p>
          <p className="text-muted-foreground text-sm">{description}</p>
        </div>
      </div>
      <Button onClick={() => void onAction()} disabled={pending}>
        {pending ? (
          <Spinner className="mr-1.5" />
        ) : (
          <RefreshCw className="mr-1.5 size-(--size-icon-sm)" />
        )}
        {actionLabel}
      </Button>
    </div>
  );
}
