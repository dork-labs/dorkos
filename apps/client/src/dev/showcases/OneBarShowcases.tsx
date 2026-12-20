import { useEffect } from 'react';
import { Plus } from 'lucide-react';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import { BarTabStrip, Button, type BarTab } from '@/layers/shared/ui';
import { PRESENCE_TTL_MS, useRoomWorkingStore } from '@/layers/entities/room';
import { SystemHealthDot } from '@/layers/features/top-nav';
import {
  OneBar,
  BarTitle,
  BarMembersChip,
  ChannelsBar,
  TitleBar,
  OneBarProvider,
  TeamHeader,
  TEAM_VIEW_TABS,
  SessionHeader,
  type OneBarRouteState,
} from '@/layers/widgets/one-bar';
import type { TeamViewMode } from '@/layers/shared/lib';
import { AccountBadgeView, type SessionAccount } from '@/layers/features/status';
import { ARCHIVED_ROOM, BRIDGED_CHANNEL_ROOM, CHANNEL_ROOM, DM_ROOM } from './rooms-showcase-data';
import { MOCK_ACCOUNT_USAGE } from './account-mock-data';
import { BarFixedCluster } from '../../app/header/BarFixedCluster';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/** The four home surfaces, as the bar will carry them from phase H1 on. */
const HOME_TABS: BarTab[] = [
  { id: 'home', label: 'Home', to: '/' },
  { id: 'activity', label: 'Activity', to: '/activity' },
  { id: 'scheduled', label: 'Scheduled', to: '/tasks' },
  { id: 'workspaces', label: 'Workspaces', to: '/workspaces' },
];

/**
 * The five team views, which is enough labels to overflow a phone — the REAL
 * tabs `/team` ships, not a copy of them, so a view added to the bar shows up
 * here without anyone remembering to mirror it.
 */
const TEAM_TABS: readonly BarTab[] = TEAM_VIEW_TABS;

/** Every view, so the strip can be seen with each one marked in turn. */
const TEAM_VIEW_MODES: TeamViewMode[] = ['cards', 'table', 'topology', 'denied', 'access'];

/** The width a phone gives the bar. */
const PHONE_WIDTH = 390;

/** The narrowest phone the app supports, where the account badge's long words shorten. */
const NARROW_BADGE_WIDTH = 360;

/**
 * The width the page really has at 768px with the sidebar and the right panel
 * both docked — the frame `min-w-28` was added for (audit finding 2.3).
 */
const SQUEEZED_FRAME_WIDTH = 236;

/**
 * How `apps/e2e/tests/one-bar/bar-tab-strip-floor.spec.ts` finds the squeezed
 * strip.
 *
 * The one showcase on this page that a browser spec MEASURES rather than looks
 * at. `min-w-28`'s floor is a rendered width, and jsdom lays nothing out — the
 * unit suite could only ever assert that the class is on the element, which is
 * true of a build where the floor does nothing.
 */
export const SQUEEZED_STRIP_TEST_ID = 'playground-squeezed-tabs';

const LONG_ROOM_NAME = 'Priya, Kai, Ikechi and 47 others about the quarterly migration plan';

/**
 * The 36px row a bar actually lives in, composed the way `AppShell` composes it.
 *
 * The shell's `<header>` supplies the height, the hairline and the gutters, so a
 * bar shown without them reads nothing like the real thing — the truncation demo
 * in particular only means something inside a box that can run out of room.
 *
 * **`BarFixedCluster` is rendered here, after `children`, exactly as the shell
 * renders it after the route's bar.** Showing the identity half on its own would
 * be showing a bar the app never draws, and it would quietly drop the real
 * `InboxBell` out of the mount gate's reach — which is how `/dev/one-bar` came
 * to be 100% error cards with every test green.
 */
function BarFrame({ children, width }: { children: React.ReactNode; width?: number }) {
  return (
    <div
      className="bg-background overflow-hidden rounded-md border"
      style={width ? { maxWidth: width } : undefined}
    >
      {/* `@container/bar` exactly as the shell spells it — the frame is only
          honest if a bar measures the same thing here that it measures live. */}
      <header className="@container/bar relative flex h-9 items-center gap-2 border-b px-2">
        {children}
        <BarFixedCluster />
      </header>
    </div>
  );
}

/** Nothing open, nothing running — showcases override only what they demonstrate. */
const QUIET_BAR_STATE: OneBarRouteState = {
  sessionId: undefined,
  agentName: undefined,
  agentVisual: undefined,
  origin: undefined,
  originLabel: undefined,
  sessionTitle: undefined,
  sessionDirectoryName: undefined,
  room: null,
  teamViewMode: 'cards',
};

/** A stand-in face — the real one comes from `resolveAgentVisual`. */
const DEMO_AGENT_VISUAL = { color: 'hsl(210 70% 55%)', emoji: '🤖' };

/**
 * An origin label nobody on this team chose the length of.
 *
 * `originLabel` is whatever the bridged room calls itself, so it arrives from
 * Telegram or Slack at whatever length someone there typed. This is the case
 * that made the chip paint over the identity when it could not shrink.
 */
const LONG_ORIGIN_LABEL = 'Deploys, incidents and the Tuesday migration standup';

const LONG_SESSION_TITLE =
  'Investigate why the nightly deploy pipeline stalls on the migration step and propose a fix';

/**
 * One session bar, framed and fed the state the shell would give it.
 *
 * @param props.width - Optional frame cap, for the narrow demos.
 * @param props.state - Bar state overrides for this variant.
 */
function SessionBarDemo({ width, state }: { width?: number; state: Partial<OneBarRouteState> }) {
  return (
    <OneBarProvider value={{ ...QUIET_BAR_STATE, ...state }}>
      <BarFrame {...(width === undefined ? {} : { width })}>
        <SessionHeader />
      </BarFrame>
    </OneBarProvider>
  );
}

/**
 * The mid-run rooms, each with an id of its own.
 *
 * **Separate rooms, not a `working` prop on the shared one.** The working count
 * lives in a store keyed by ROOM ID, exactly as the live fan-out keys it — so a
 * showcase that seeded a count for `CHANNEL_ROOM` lit every other bar built from
 * `CHANNEL_ROOM` on the page too, and the quiet bars above stopped being quiet.
 * Distinct ids keep each demo's state its own.
 */
const BUSY_ROOM: RoomWithRoster = { ...CHANNEL_ROOM, id: 'room-busy' };
const BUSY_PHONE_ROOM: RoomWithRoster = { ...CHANNEL_ROOM, id: 'room-busy-phone' };

/** A room whose name and topic are both longer than any bar can hold. */
const WORDY_ROOM: RoomWithRoster = {
  ...CHANNEL_ROOM,
  id: 'room-wordy',
  slug: 'quarterly-migration-planning-and-rollout',
  title: 'quarterly-migration-planning-and-rollout',
  topic: 'Everything about moving the last three services off the old cluster before the freeze',
};

/**
 * One real {@link ChannelsBar}, for one room, at one width.
 *
 * The bar reads its room from `OneBarProvider` exactly as the shell supplies it,
 * so what renders here is the component the route mounts rather than a mock of
 * its shape.
 *
 * **`working` seeds the live presence store**, which is the only honest way to
 * show the mid-run state: the count comes from the same store the real fan-out
 * writes to, so the chip and the Stop beside it are the real ones behaving the
 * real way. The store is keyed by ROOM ID, so a busy demo must use a room id no
 * quiet demo shares — see {@link BUSY_ROOM}.
 */
export function ChannelBarFrame({
  room,
  working = 0,
  width,
}: {
  room: RoomWithRoster;
  working?: number;
  width?: number;
}) {
  useEffect(() => {
    if (working === 0) {
      useRoomWorkingStore.getState().observe({ roomId: room.id, working: 0 });
      return;
    }
    // **Restated on a timer, because a count nobody restates is treated as a
    // crashed server.** A working count above zero ages out after
    // `PRESENCE_TTL_MS` and becomes a zero — that is the real fan-out's crash
    // story, and this store is the real store. Seeding once meant the mid-run
    // showcases quietly went idle thirty seconds after the page loaded, so
    // anyone who left `/dev/one-bar` open and came back was looking at a demo
    // that contradicted its own label. Re-observing inside the TTL is exactly
    // what a live server does, so the showcase stays lit for the same reason a
    // real busy room does.
    const restate = () => useRoomWorkingStore.getState().observe({ roomId: room.id, working });
    restate();
    const timer = setInterval(restate, PRESENCE_TTL_MS / 3);
    return () => clearInterval(timer);
  }, [room.id, working]);

  return (
    <OneBarProvider value={{ ...QUIET_BAR_STATE, room }}>
      <BarFrame width={width}>
        <ChannelsBar />
      </BarFrame>
    </OneBarProvider>
  );
}

/**
 * The One Bar primitive and the tab strip that fills its identity zone.
 *
 * Both render the REAL components — the same `OneBar` every route mounts, cluster
 * included. What is stubbed is only the frame around them.
 */
export function OneBarShowcases() {
  return (
    <OneBarProvider value={{ ...QUIET_BAR_STATE }}>
      <PlaygroundSection
        title="One Bar"
        description="One row per page: identity · chips · flex space · page actions · search, inbox, right-panel toggle. The shell mounts the last three after the bar and outside its cross-fade, so they never blink on navigation and no page can wedge a control between them (I1)."
      >
        <ShowcaseLabel>Title only — what most routes are</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <TitleBar title="Workspaces" />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>Title plus a page action</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <TitleBar
              title="Scheduled"
              actions={
                <Button variant="secondary" size="xs">
                  <Plus />
                  New schedule
                </Button>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The home surface bar — tabs are the identity, and the health dot is the last chip on all
          four surfaces so it never moves as you switch tabs
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={HOME_TABS}
                  activeTabId="home"
                  label="Home sections"
                  indicatorLayoutId="playground-home-tabs"
                />
              }
              chips={
                <>
                  <BarMembersChip count={12} roomName="#team" onClick={() => {}} />
                  <SystemHealthDot state="healthy" />
                </>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The same bar on Scheduled — no members chip (that is Home’s room), a page action instead,
          and the dot stays exactly where it was
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={HOME_TABS}
                  activeTabId="scheduled"
                  label="Home sections, Scheduled"
                  indicatorLayoutId="playground-home-tabs-scheduled"
                />
              }
              chips={<SystemHealthDot state="degraded" />}
              actions={
                <Button variant="secondary" size="xs">
                  <Plus />
                  New schedule
                </Button>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          Scheduled at 390px — the page action is a `+` (DOR-1747). With its label on, the actions
          cluster is `shrink-0` against a strip that stops at its `min-w-28` floor, so the words
          painted 11px past the bar instead of anything yielding. Same trade `/team` makes below it;
          the name stays on the button for a screen reader
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={PHONE_WIDTH}>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={HOME_TABS}
                  activeTabId="scheduled"
                  label="Home sections, Scheduled on a phone"
                  indicatorLayoutId="playground-home-tabs-scheduled-phone"
                />
              }
              actions={
                <>
                  <Button
                    variant="secondary"
                    size="xs"
                    aria-label="New schedule"
                    className="h-[35px] w-[35px] p-0"
                  >
                    <Plus />
                  </Button>
                  <SystemHealthDot state="degraded" />
                </>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The home surface bar at 390px — the strip scrolls, the chips do not
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={390}>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={HOME_TABS}
                  activeTabId="home"
                  label="Home sections, phone"
                  indicatorLayoutId="playground-home-tabs-phone"
                />
              }
              chips={
                <>
                  <BarMembersChip count={46} roomName="#team" onClick={() => {}} />
                  <SystemHealthDot state="error" />
                </>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The same bar in a 236px frame — the width the page really has at 768px with the sidebar
          and the right panel both docked. The strip used to give away every pixel here and render
          16px wide, with no label and not even a fade. It now stops at one readable tab
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={SQUEEZED_FRAME_WIDTH}>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={HOME_TABS}
                  activeTabId="workspaces"
                  label="Home sections, squeezed"
                  indicatorLayoutId="playground-home-tabs-squeezed"
                  // The one showcase a browser spec measures rather than looks
                  // at (DOR-1816): `min-w-28`'s floor is a rendered width, and
                  // jsdom can only ever be told the class is present. The
                  // testid is what `apps/e2e/tests/one-bar/bar-tab-strip-floor.spec.ts`
                  // addresses — including the edge fades, which derive theirs
                  // from it.
                  testId={SQUEEZED_STRIP_TEST_ID}
                />
              }
              /* The members chip belongs here, and leaving it out made this demo
                 prove nothing (DOR-1816). Home IS #team, so at 768px its bar
                 carries the head count beside the tabs. Without it the row had
                 218px to spend on a 122px strip and never reached the floor at
                 all — the strip rendered identically whether `min-w-28` was
                 there or not, which is exactly the hole the class-string unit
                 test had. With the chip the row asks for more than it has, and
                 the floor is what answers. */
              chips={
                <>
                  <BarMembersChip count={12} roomName="#team" onClick={() => {}} />
                  <SystemHealthDot state="healthy" />
                </>
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The channel bar — the room’s only masthead now. Name, topic, and the chips that say what
          is true of it
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={CHANNEL_ROOM} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          A direct message — no `#`, and the name is whatever the conversation was opened as
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={DM_ROOM} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          An archived room says so, and a bridged one says what it can see
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={ARCHIVED_ROOM} />
        </ShowcaseDemo>
        <ShowcaseDemo>
          <ChannelBarFrame room={BRIDGED_CHANNEL_ROOM} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          Mid-run: the working count and Stop light up in space that was already theirs, so nothing
          beside them moves (I3). Compare the room name’s position with the quiet bar above
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={BUSY_ROOM} working={3} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          A long name and a long topic at 420px — the topic goes first, then the name ellipsizes,
          and the cluster never shrinks (I2)
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={WORDY_ROOM} width={420} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          Mid-run in a 540px frame: below a 576px bar Stop drops its word and becomes a 24px square.
          The rule answers to the bar’s own width, so this box shows it on any window
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={BUSY_ROOM} working={3} width={540} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          The channel bar in a 390px-wide frame, mid-run. Below a 512px bar Stop is not drawn at all
          — the width a 768px window with the sidebar docked leaves — and the live lane above the
          composer is where the room is stopped. What this CANNOT show: hiding the topic is an `sm:`
          rule, which answers to the VIEWPORT, not to this box, and on a real phone the run state is
          not drawn at all. Resize the window to see it
        </ShowcaseLabel>
        <ShowcaseDemo>
          <ChannelBarFrame room={BUSY_PHONE_ROOM} working={2} width={390} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          Long title at 420px — the name ellipsizes, the cluster never shrinks (I2)
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={420}>
            <OneBar identity={<BarTitle>{LONG_ROOM_NAME}</BarTitle>} />
          </BarFrame>
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="Session Bar"
        description="Who you are talking to, and which conversation: the agent's face and name, then the session's own title (D1). The title is the same string the sidebar rows show, and it yields its width first — the agent's name is the fact worth keeping on a narrow bar (I2)."
      >
        <ShowcaseLabel>A named session with a registered agent</ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: 'Fix the flaky session-lock test',
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>Before the first turn — the title has not been written yet</ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo state={{ agentName: 'DorkBot', agentVisual: DEMO_AGENT_VISUAL }} />
        </ShowcaseDemo>

        <ShowcaseLabel>
          A long title at 560px — the title ellipsizes, the agent name does not
        </ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            width={560}
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: LONG_SESSION_TITLE,
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>
          No agent — a bare directory shows its own name and a generic mark, never an empty face
        </ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            state={{ sessionDirectoryName: 'dork-os', sessionTitle: 'Read the release notes' }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>A session a scheduled task started — the origin chip stays</ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: 'Nightly dependency audit',
              origin: 'task',
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>
          A turn an agent took in one of this machine's own rooms — the label already carries the
          room's own `#`, so the chip draws it once, not twice (DOR-2073)
        </ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: 'Rename the project',
              origin: 'room',
              originLabel: '#proj-trame',
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>An origin that names itself — a message from Telegram</ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: 'Ship the changelog',
              origin: 'channel',
              originLabel: 'Telegram',
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>
          A long origin label — a bridged room names itself, and the name is as long as whoever made
          it decided
        </ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            width={620}
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: LONG_SESSION_TITLE,
              origin: 'channel',
              originLabel: LONG_ORIGIN_LABEL,
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>
          The same label at 390px — the chip is down to its icon, and the tooltip still says which
          room it was
        </ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            width={390}
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: LONG_SESSION_TITLE,
              origin: 'channel',
              originLabel: LONG_ORIGIN_LABEL,
            }}
          />
        </ShowcaseDemo>

        <ShowcaseLabel>At 390px — a phone, with an origin chip competing for the row</ShowcaseLabel>
        <ShowcaseDemo>
          <SessionBarDemo
            width={390}
            state={{
              agentName: 'DorkBot',
              agentVisual: DEMO_AGENT_VISUAL,
              sessionTitle: LONG_SESSION_TITLE,
              origin: 'task',
            }}
          />
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="Bar Tab Strip"
        description="Links dressed as tabs. Scrolls sideways when the labels outgrow the width, fades whichever edge still has tabs behind it, and brings the active tab into view on a cold load."
      >
        <ShowcaseLabel>In the bar, room to spare</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={TEAM_TABS}
                  activeTabId="cards"
                  label="Team views"
                  indicatorLayoutId="playground-team-tabs"
                />
              }
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          Narrowed to 320px — the strip scrolls and the end fade says there is more
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={320}>
            <OneBar
              identity={
                <BarTabStrip
                  tabs={TEAM_TABS}
                  activeTabId="cards"
                  label="Team views, narrow"
                  indicatorLayoutId="playground-team-tabs-narrow"
                />
              }
            />
          </BarFrame>
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="Team Bar"
        description="The real /team bar: a title, the five views as one scrolling strip, and the way to add an agent. The pill row and the phone's Select collapse are gone — every view is reachable at every width, by scrolling rather than by being conditionally re-offered."
      >
        <ShowcaseLabel>
          Desktop — three ways to read the roster, a rule, then the two rules surfaces
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            {/* Every TeamHeader on this page needs its OWN indicator id: a
                `layoutId` is global to `motion`, so a shared one makes all eight
                underlines the same element and animates them onto one box. */}
            <TeamHeader indicatorLayoutId="playground-team-desktop" />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          At 390px — the strip scrolls, and the end fade says the rules surfaces are still back
          there
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={PHONE_WIDTH}>
            <TeamHeader indicatorLayoutId="playground-team-phone" />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          Each view marked in turn — the strip reads its active tab off the URL, so this is what
          `?view=` looks like from the bar
        </ShowcaseLabel>
        <ShowcaseDemo>
          <div className="flex flex-col gap-2">
            {TEAM_VIEW_MODES.map((mode) => (
              <OneBarProvider key={mode} value={{ ...QUIET_BAR_STATE, teamViewMode: mode }}>
                <BarFrame>
                  <TeamHeader indicatorLayoutId={`playground-team-${mode}`} />
                </BarFrame>
              </OneBarProvider>
            ))}
          </div>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The phone’s action — `New Agent` becomes a labelled `+`. This one is composed by hand
          because the collapse follows the VIEWPORT (`useIsMobile`), not the frame: narrow the
          browser to see the bar above do it for real.
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={PHONE_WIDTH}>
            <OneBar
              identity={<BarTitle>Team</BarTitle>}
              fill={
                <BarTabStrip
                  tabs={TEAM_TABS}
                  activeTabId="cards"
                  label="Team views, phone"
                  indicatorLayoutId="playground-team-tabs-phone"
                />
              }
              actions={
                <Button variant="secondary" size="xs" aria-label="New Agent">
                  <Plus />
                </Button>
              }
            />
          </BarFrame>
        </ShowcaseDemo>
      </PlaygroundSection>

      <PlaygroundSection
        title="AccountBadge"
        description="The session header names the account the session spends, after the origin chip, once two or more Claude accounts are set up. When the session ran out it prints its sidebar row's words, in red only while it needs you; a moved session or a limit on one model only keeps the normal pill."
      >
        <ShowcaseLabel>Normal</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={<BarTitle>DOR-2353 memory stamps</BarTitle>}
              chips={<AccountBadgeView account={badgeAccount(2)} />}
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>Out of usage and needs you: red</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={<BarTitle>DOR-2361 issuer column</BarTitle>}
              chips={<AccountBadgeView account={badgeAccount(4, 'limited')} />}
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>Out of usage, chose to wait for the reset: neutral (Q13)</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame>
            <OneBar
              identity={<BarTitle>Main · groom check</BarTitle>}
              chips={<AccountBadgeView account={badgeAccount(3, 'waiting-reset')} />}
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>
          The same wait at 360px: the words shorten to “out · waiting”, and the spoken name and the
          tooltip keep “waiting for reset”
        </ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={NARROW_BADGE_WIDTH}>
            <OneBar
              identity={<BarTitle>Main · groom check</BarTitle>}
              chips={<AccountBadgeView account={badgeAccount(3, 'waiting-reset')} />}
            />
          </BarFrame>
        </ShowcaseDemo>

        <ShowcaseLabel>Needs you at 360px: its words fit and stay whole</ShowcaseLabel>
        <ShowcaseDemo>
          <BarFrame width={NARROW_BADGE_WIDTH}>
            <OneBar
              identity={<BarTitle>DOR-2361 issuer column</BarTitle>}
              chips={<AccountBadgeView account={badgeAccount(4, 'limited')} />}
            />
          </BarFrame>
        </ShowcaseDemo>
      </PlaygroundSection>
    </OneBarProvider>
  );
}

/**
 * A started Claude session on the playground's account `n`, as
 * `useSessionAccount` reads it with the identity gate open.
 */
function badgeAccount(n: number, limitState?: 'limited' | 'waiting-reset'): SessionAccount {
  const usage = MOCK_ACCOUNT_USAGE[n - 1]!;
  const resetsAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
  const limit: SessionAccount['limit'] = limitState
    ? {
        accountId: usage.accountId,
        window: 'seven_day',
        resetsAt,
        since: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        plan:
          limitState === 'limited'
            ? { mode: 'ask' }
            : { mode: 'waiting', resumeAt: resetsAt, autoResume: false },
        scope: 'account',
        state: limitState,
      }
    : null;
  return {
    visible: true,
    runtime: 'claude-code',
    accountId: usage.accountId,
    path: usage.path,
    name: usage.label,
    color: usage.color,
    usage,
    limit,
    chipState: limit ? 'out' : 'ok',
    trackerItems: [],
    lifecycle: 'idle',
    onCredits: false,
    pending: false,
  };
}
