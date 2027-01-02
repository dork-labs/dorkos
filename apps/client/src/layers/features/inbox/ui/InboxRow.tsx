/**
 * One line of the Inbox: what happened, when, and whether you have seen it.
 *
 * @module features/inbox/ui/InboxRow
 */
import { useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { Lock, XCircle } from 'lucide-react';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';
import { appRoutes, cn, formatCompactAge, toSession } from '@/layers/shared/lib';
import { useSafeNavigate } from '@/layers/shared/model';
import { Button } from '@/layers/shared/ui/button';
import { NOTIFICATION_ICONS, notificationRowTone } from '@/layers/entities/notifications';
import { AgentAvatar, resolveAgentVisual, type AgentVisualSource } from '@/layers/entities/agent';
import { UNDO_AGENT_MODE_ACTION_ID, UndoAgentModeAction } from './UndoAgentModeAction';
import { RemoteStepUpAction } from './RemoteStepUpAction';
import { AccessChangeActions, UNDO_ACCESS_CHANGE_ACTION_ID } from './AccessChangeActions';
import {
  RESTART_EXTENSION_ACTION_ID,
  RestartExtensionAction,
  extensionIdOfStoppedNotice,
  type RestartExtensionStatus,
} from './RestartExtensionAction';

/** The entrance each row inherits from its list's stagger container. */
export const staggerItem = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
} as const;

/**
 * How many rows stagger. Everything past this paints at once.
 *
 * 30ms per row is a pleasant ripple over eight rows and reads as latency over
 * thirty — the last of sixty would wait 1.8 seconds to appear, on the one list
 * in the app most likely to be that long. Same cap the tasks list uses.
 */
export const INBOX_STAGGER_LIMIT = 8;

/**
 * The entrance variants for the row at `index`, or nothing past the cap.
 *
 * A row with no variants inherits no delay from the stagger container and
 * paints immediately, which is the point. `undefined` means the caller is not
 * drawing a list position at all — a group's member rows, a showcase — and
 * those keep the entrance.
 */
export function staggerVariantsFor(index: number | undefined): typeof staggerItem | undefined {
  return index === undefined || index < INBOX_STAGGER_LIMIT ? staggerItem : undefined;
}

/**
 * The glyph slot's fixed footprint — 18px, matching the `xs` avatar disc.
 *
 * **Load-bearing, not decorative.** An `AgentAvatar` at `xs` is 18px and the
 * kind `Icon` is drawn at `size-3.5` (14px); relying on each one's own
 * `shrink-0` to hold its place let the row's title column jitter 4px
 * sideways every time a row's glyph switched between the two — invisible in
 * jsdom, measured in a real browser (review round 1). Both `InboxRow` and
 * `InboxGroupRow` wrap whichever they draw in a box of exactly this size, so
 * the slot's width is a property of the SLOT, not an accident of the two
 * things that happen to fill it.
 */
export const GLYPH_SLOT_CLASS = 'flex size-[18px] shrink-0 items-center justify-center';

/** A short hash a notice names, `a1b2c3d4`: eight base64url characters on either side of an arrow. */
const HASH_PAIR = /\(([A-Za-z0-9_-]{8}) → ([A-Za-z0-9_-]{8})\)/;

/**
 * A notice body with the two short hashes it names set in mono (DOR-3703), or
 * the body as it is when it names none.
 *
 * @param body - The notice's second line, as the server wrote it.
 */
function withMonoHashes(body: string): ReactNode {
  const match = HASH_PAIR.exec(body);
  if (!match) return body;
  const [whole, from, to] = match;
  const before = body.slice(0, match.index);
  const after = body.slice(match.index + whole.length);
  return (
    <>
      {before}(<span className="font-mono">{from}</span> → <span className="font-mono">{to}</span>)
      {after}
    </>
  );
}

/** Keep the refusal visible while only its schedule name shortens. */
function refusalTitleParts(title: string): { name: string; result: string } | null {
  const bash = ' had a command refused';
  if (title.endsWith(bash)) return { name: title.slice(0, -bash.length), result: bash.trim() };
  const at = title.lastIndexOf(' was refused ');
  return at < 0 ? null : { name: title.slice(0, at), result: title.slice(at + 1) };
}

export interface InboxRowProps {
  /** The notification this row draws. */
  notification: NotificationDTO;
  /**
   * The agent behind `notification.agentId`, when the caller holds the roster.
   *
   * Three states, not two. `undefined` — the default — means the caller never
   * looked it up (or the row has no `agentId` at all): draws the kind glyph,
   * same as before this prop existed. `null` means the caller looked and the
   * roster does not know this id — an agent since removed, say — and draws the
   * same glyph rather than guessing. Only a resolved manifest draws a face.
   *
   * The row never fetches this itself — see the class doc's "holds no query".
   */
  agent?: AgentVisualSource | null;
  /**
   * What clicking the row does — mark it read, and go wherever it points.
   *
   * Absent only where the row is a picture of one: a playground showcase, or a
   * digest that lists what happened without offering to act on it. The row then
   * draws as text rather than as a button that does nothing.
   */
  onOpen?: () => void;
  /**
   * Where this row sits in its list, so the entrance can stop staggering.
   *
   * Omit it wherever there is no list position to report — a group's member
   * rows, a showcase — and the row keeps the entrance. See
   * {@link staggerVariantsFor}.
   */
  index?: number;
}

/** The action a failing run's notice declares (`run.completed`, DOR-3123). */
const OPEN_SCHEDULE_ACTION_ID = 'open-schedule';

/** The action declared by an undelivered spin-off report (`report.undelivered`, DOR-3561). */
const OPEN_CHAT_ACTION_ID = 'open-chat';

/**
 * "Open schedule": takes the person to the Schedules page, filtered to the
 * failing schedules, where the fix lives.
 */
function OpenScheduleAction({ scheduleId }: { scheduleId?: string }) {
  const navigate = useSafeNavigate();
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs"
      data-slot="inbox-row-open-schedule"
      // Full width and 44px tall on a phone, under the text; beside it from `sm`.
      className="h-11 w-full shrink-0 sm:h-auto sm:w-auto"
      onClick={() => {
        if (navigate !== null)
          void navigate({
            ...appRoutes.tasks(),
            search: scheduleId ? { schedule: scheduleId } : { health: 'failing' },
          });
      }}
    >
      Open schedule
    </Button>
  );
}

/** "Open chat": takes the person to the spin-off chat that holds the report. */
function OpenChatAction({ sessionId }: { sessionId?: string }) {
  const navigate = useSafeNavigate();
  return (
    <Button
      type="button"
      variant="secondary"
      size="xs"
      data-slot="inbox-row-open-chat"
      className="h-11 w-full shrink-0 sm:h-auto sm:w-auto"
      onClick={() => {
        if (sessionId !== undefined && navigate !== null)
          void navigate(toSession({ session: sessionId }));
      }}
    >
      Open chat
    </Button>
  );
}

/**
 * One notification, drawn.
 *
 * **Unread is a dot, not a colour.** The row's tone already carries how loud the
 * event was, and painting unread rows a second colour would leave two scales
 * fighting for the same line. The dot goes where a dot can be scanned down a
 * column, and a read row simply loses it — nothing greys out, because a
 * notification you have already seen is still true.
 *
 * **A face when there is a "who" and a colour when there is a "how bad".** A row
 * whose `agent` resolved draws that agent's own avatar — `xs`, the disc the
 * sidebar already uses — in a fixed 18px slot ({@link GLYPH_SLOT_CLASS}); the
 * kind `Icon` draws in the same slot otherwise. The slot's width is fixed
 * because the two things it can hold are not the same size — see
 * {@link GLYPH_SLOT_CLASS}'s own doc for why that is load-bearing rather than
 * tidiness. A row drawn in the error tone keeps the coloured kind glyph
 * regardless: tone answers "did anything break?", which is the question a
 * list gets scanned for, and it must never lose that argument to a second
 * colour painted onto the avatar's own tint. Warning-tone rows (most ordinary
 * activity — a turn finishing, a DM arriving — carries the `notable` tier,
 * not bad news) still get a face; only `error` keeps the glyph.
 *
 * Presentational: it holds no query and marks nothing read. Whoever renders it
 * decides what clicking means and who the agent is, which is what lets home's
 * activity group and the bell's list share one row. The one write it can make
 * is a notice's own Undo (an agent's schedule mode, DOR-3703), which its
 * button owns.
 *
 * @param props - The {@link InboxRowProps.notification}, its resolved
 *   {@link InboxRowProps.agent}, and what opening it does.
 */
export function InboxRow({ notification, agent, onOpen, index }: InboxRowProps) {
  const [restartStatus, setRestartStatus] = useState<RestartExtensionStatus>('idle');
  // A failing scheduled run draws the Schedules row's own marks (DOR-3123): a
  // padlock for a refusal, a cross for a run that did not finish.
  const Icon =
    notification.mark === 'refused'
      ? Lock
      : notification.mark === 'failed'
        ? XCircle
        : NOTIFICATION_ICONS[notification.kind];
  // A failing schedule's notice offers Open schedule (DOR-3123). Below `sm` its
  // reason gets two lines and the action its own line, as the Schedules row has.
  const opensSchedule =
    onOpen !== undefined &&
    notification.actions?.some((a) => a.id === OPEN_SCHEDULE_ACTION_ID) === true;
  const opensChat =
    onOpen !== undefined &&
    notification.subject.type === 'session' &&
    notification.actions?.some((a) => a.id === OPEN_CHAT_ACTION_ID) === true;
  // An agent's mode change on a schedule offers Undo (DOR-3703), laid out the same way.
  const undoesMode =
    onOpen !== undefined &&
    notification.subject.type === 'task' &&
    notification.actions?.some((a) => a.id === UNDO_AGENT_MODE_ACTION_ID) === true;
  // One agent took another's access to an app away: Undo or Keep, and its reason (G2).
  const undoesAccessChange =
    onOpen !== undefined &&
    notification.kind === 'connector.access_narrowed' &&
    notification.actions?.some((a) => a.id === UNDO_ACCESS_CHANGE_ACTION_ID) === true;
  const signsOutDevice =
    notification.kind === 'step-up.remote-refused' &&
    notification.actions?.some((a) => a.id === 'sign-out-device') === true;
  // A notice that DorkOS left an extension off offers Restart (DOR-4785).
  const restartsExtension =
    onOpen !== undefined &&
    notification.kind === 'extension.stopped' &&
    notification.actions?.some((a) => a.id === RESTART_EXTENSION_ACTION_ID) === true
      ? extensionIdOfStoppedNotice(notification.subject.id)
      : null;
  const hasAction =
    opensSchedule ||
    opensChat ||
    undoesMode ||
    undoesAccessChange ||
    signsOutDevice ||
    restartsExtension !== null;
  const restarted = restartsExtension !== null && restartStatus === 'success';
  // The server's off title already names the manifest's app (including names ending in "app").
  const title = restarted
    ? `${notification.title.replace(/ is off$/, '')} is back on`
    : notification.title;
  const description = restarted ? undefined : notification.body;
  // The secret-files notice's body is what to do about it, so it gets the same
  // two lines below `sm` rather than being cut mid-sentence (DOR-3292). So does
  // a folder allow list too long to approve (DOR-4455).
  const twoLineBody =
    hasAction ||
    notification.kind === 'agent.secret_files' ||
    notification.kind === 'agent.folder_rules_too_long';
  // An agent's change to a schedule is the person's only signal of it, so its
  // title and body read in full, never cut (DOR-3703, M6: the mode, the hashes
  // and who started the turn). An agent taking another's access away is the
  // same: which agent, which app and whose access, never cut at any width. So is
  // a server adding a tool some agent uses without asking: which server, and who.
  // And a server that stopped reaching agents: its name is the whole point (DOR-4262).
  // And a spin-off report that never arrived names its chat in full (DOR-3561).
  const readsInFull =
    notification.kind === 'step-up.remote-refused' ||
    notification.mark === 'refused' ||
    notification.kind === 'schedule.armed_by_agent' ||
    notification.kind === 'connector.access_narrowed' ||
    notification.kind === 'connector.write_available' ||
    notification.kind === 'mcp-server.tool_added' ||
    notification.kind === 'mcp-server.reserved_name' ||
    notification.kind === 'report.undelivered' ||
    // What chats cost from now on comes last, where a phone would cut it.
    notification.clearedBy === 'key' ||
    // The app's full name and restart status are the point of this notice.
    notification.kind === 'extension.stopped' ||
    // The agent's reason is the point of a changed promise (DOR-3034).
    notification.kind === 'todo.changed' ||
    // Which file to restore, or the held agents' folders, one a line (DOR-5632).
    notification.kind === 'install.id_missing';
  // Its folders are an agent's own text: every space shows, so two that differ
  // only in spacing never look alike (DOR-5632).
  const keepsSpaces = notification.kind === 'install.id_missing';
  const isScheduleCreation =
    readsInFull && notification.actions?.some((action) => action.id === 'pause') === true;
  const refusalTitle =
    notification.mark === 'refused' ? refusalTitleParts(notification.title) : null;
  const tone = restarted ? 'neutral' : notificationRowTone(notification);
  const unread = notification.readAt === undefined;
  const visual = tone !== 'error' && agent != null ? resolveAgentVisual(agent) : null;

  const body = (
    <>
      {/* The unread mark keeps its column whether or not it is drawn, so a list
          where some rows are read does not zig-zag down the left edge. */}
      <span
        aria-hidden
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          readsInFull && 'mt-1.5 sm:mt-0',
          unread ? 'bg-status-info' : 'bg-transparent'
        )}
      />
      {/* The dot is the only thing that says "unread", and a dot is nothing at
          all to a screen reader. Read rows say nothing rather than "Read":
          every row would then start with a word carrying no news. */}
      {unread && <span className="sr-only">Unread. </span>}
      <span data-slot="inbox-row-glyph" className={GLYPH_SLOT_CLASS}>
        {visual ? (
          <AgentAvatar
            {...visual}
            size="xs"
            // No Bot badge: the square shape already says "agent", and a badge
            // repeating that on every row in a list that is ALREADY agent rows
            // is a column of identical marks saying nothing (the same call
            // `AskCard.Face` makes at this size).
            badge={null}
          />
        ) : (
          <Icon
            aria-hidden
            className={cn(
              'size-3.5',
              tone === 'error'
                ? 'text-status-error/70'
                : tone === 'warning'
                  ? 'text-status-warning/70'
                  : 'text-muted-foreground'
            )}
          />
        )}
      </span>
      <span data-slot="inbox-row-text" className="min-w-0 flex-1">
        {/* A notice with a fix wraps its title to two lines rather than cut the
            mode it names (DOR-3703, designer round 7). */}
        <span
          data-slot="inbox-row-title"
          role={restarted ? 'status' : undefined}
          className={cn(
            'block text-xs',
            refusalTitle
              ? 'flex min-w-0 items-baseline gap-0'
              : isScheduleCreation
                ? 'truncate'
                : readsInFull
                  ? 'break-words'
                  : hasAction
                    ? 'line-clamp-2 break-words'
                    : 'truncate',
            unread ? 'text-foreground font-medium' : 'text-foreground/90'
          )}
          title={isScheduleCreation ? notification.title : undefined}
        >
          {refusalTitle ? (
            <>
              <span
                data-slot="refusal-schedule-name"
                className="min-w-0 truncate"
                title={refusalTitle.name}
              >
                {refusalTitle.name}
              </span>
              <span data-slot="refusal-result" className="max-w-[75%] shrink-0 break-words">
                {refusalTitle.result}
              </span>
            </>
          ) : (
            title
          )}
        </span>
        {description !== undefined && (
          <span
            data-slot="inbox-row-body"
            className={cn(
              'text-muted-foreground block text-xs',
              readsInFull
                ? keepsSpaces
                  ? 'break-words whitespace-pre-wrap'
                  : 'break-words whitespace-pre-line'
                : twoLineBody
                  ? 'line-clamp-2 sm:line-clamp-none sm:truncate'
                  : 'truncate'
            )}
          >
            {/* On a phone the time leads the second line; from `sm` it has its column. */}
            {readsInFull && (
              <span className="sm:hidden">{formatCompactAge(notification.createdAt)} · </span>
            )}
            {readsInFull ? withMonoHashes(description) : description}
          </span>
        )}
        {restartsExtension !== null && restartStatus === 'error' && (
          <span role="alert" className="text-destructive block w-full text-xs">
            Couldn’t restart it. Open Settings to check.
          </span>
        )}
        {notification.meta !== undefined && (
          <span
            className="text-muted-foreground block truncate font-mono text-xs"
            title={notification.meta}
          >
            {notification.meta}
          </span>
        )}
      </span>
      {/* The compact form ("5m", "2h", "3d"), not the sentence form ("45m ago").
          Two reasons, and they point the same way: these rows sit beside
          `AttentionSignalRow` in the Pulse panel and in home's header, and two
          spellings of the same fact one line apart reads as two different
          facts; and the popover is 30rem wide with a title, a body line and
          this on one row, where four extra characters cost the title its
          last word. `formatCompactAge` is the shared one both now use. */}
      <span
        className={cn(
          'text-muted-foreground shrink-0 text-xs tabular-nums',
          readsInFull && description !== undefined && 'hidden sm:inline'
        )}
      >
        {formatCompactAge(notification.createdAt)}
      </span>
    </>
  );

  return (
    <motion.div
      variants={staggerVariantsFor(index)}
      className={cn(
        'flex min-w-0 gap-1',
        // Undo sits compact beside its notice even on a phone; a refused one's
        // reason wraps onto its own full-width line.
        undoesMode || undoesAccessChange
          ? 'flex-wrap items-start sm:items-center'
          : hasAction
            ? 'flex-col sm:flex-row sm:items-center'
            : 'items-center'
      )}
    >
      {onOpen ? (
        <button
          type="button"
          data-slot="inbox-row"
          data-unread={unread ? 'true' : 'false'}
          onClick={onOpen}
          className={cn(
            'hover:bg-accent/50 focus-visible:ring-ring flex min-h-9 min-w-0 gap-2.5 rounded-md px-2 py-1 text-left transition-colors outline-none focus-visible:ring-2',
            readsInFull ? 'items-start sm:items-center' : 'items-center',
            undoesMode ? 'flex-1' : undoesAccessChange ? 'w-full sm:w-auto sm:flex-1' : 'w-full'
          )}
        >
          {body}
        </button>
      ) : (
        <div
          data-slot="inbox-row"
          data-unread={unread ? 'true' : 'false'}
          className="flex min-h-9 w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1"
        >
          {body}
        </div>
      )}
      {/* A failing schedule's one fix, beside the row rather than inside it (a
          button cannot hold a button). Only on a row a person can act on. */}
      {opensSchedule && (
        <OpenScheduleAction
          scheduleId={notification.subject.type === 'task' ? notification.subject.id : undefined}
        />
      )}
      {opensChat && <OpenChatAction sessionId={notification.subject.id} />}
      {signsOutDevice && (
        <RemoteStepUpAction deviceId={notification.subject.id} notificationId={notification.id} />
      )}
      {undoesMode && (
        <UndoAgentModeAction taskId={notification.subject.id} notificationId={notification.id} />
      )}
      {undoesAccessChange && (
        <AccessChangeActions changeId={notification.subject.id} notificationId={notification.id} />
      )}
      {restartsExtension !== null && (
        <RestartExtensionAction
          extensionId={restartsExtension}
          notificationId={notification.id}
          onStatusChange={setRestartStatus}
        />
      )}
    </motion.div>
  );
}
