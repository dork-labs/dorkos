/**
 * Block Buddies at list size (DOR-3065): how far apart 24 made-up agents look, and
 * what the state rings do on the surfaces a face actually sits on.
 *
 * At a wide window every tile is the 18px mini crop. Below `md` the same tile is
 * the 24px full rig, the sidebar's own slot, so one sheet shows both sizes. A
 * group's marks are below: one whole face at list size, side by side when large.
 *
 * @module dev/showcases/BlockBuddyShowcases
 */
import { useEffect, useState } from 'react';
import { Button, IdentityAvatar, SIDEBAR_FACE, type IdentityStatus } from '@/layers/shared/ui';
import { setBlockBuddiesEnabled, type AgentVisual } from '@/layers/shared/lib';
import { RoomAvatar } from '@/layers/entities/room';
import { PlaygroundSection } from '../PlaygroundSection';
import { ShowcaseLabel } from '../ShowcaseLabel';
import { ShowcaseDemo } from '../ShowcaseDemo';

/** Made-up nicknames, so the sheet is the same on every reload and two shots compare. */
const NICKNAMES = Array.from({ length: 24 }, (_, index) => `Example ${index + 1}`);

const STATES: readonly IdentityStatus[] = ['idle', 'working', 'needs-you', 'error'];

const SURFACES = [
  { label: 'Page', className: 'bg-background' },
  { label: 'Sidebar', className: 'bg-sidebar' },
  { label: 'Selected row', className: 'bg-sidebar-accent' },
] as const;

const FACES: readonly AgentVisual[] = NICKNAMES.slice(0, 7).map((nickname) => ({
  color: '#7c3aed',
  emoji: '🐙',
  nickname,
}));

/** An agent the server has written no nickname for yet, which keeps its emoji. */
const EMOJI_FACE: AgentVisual = { color: '#3ca078', emoji: '🔔' };

const GROUPS: readonly { label: string; faces: readonly AgentVisual[] }[] = [
  { label: 'One', faces: FACES.slice(0, 1) },
  { label: 'Two', faces: FACES.slice(0, 2) },
  { label: 'Three', faces: FACES.slice(0, 3) },
  { label: 'Seven', faces: FACES },
  { label: 'Emoji behind', faces: [FACES[0]!, EMOJI_FACE] },
  { label: 'Emoji in front', faces: [EMOJI_FACE, FACES[0]!] },
];

function Buddy({ nickname, status = 'idle' }: { nickname: string; status?: IdentityStatus }) {
  return (
    <IdentityAvatar
      kind="agent"
      size="xs"
      color="#888888"
      nickname={nickname}
      buddyPhoneSize={24}
      status={status}
      data-nickname={nickname}
      className={SIDEBAR_FACE}
    />
  );
}

/** Every size in one state, to see a change, the nudge, the working loop and the blink. */
function BuddyMotion() {
  const [status, setStatus] = useState<IdentityStatus>('idle');
  return (
    <div data-testid="buddy-motion" className="flex flex-col gap-4">
      <div className="flex gap-2">
        {STATES.map((state) => (
          <Button
            key={state}
            size="sm"
            variant={state === status ? 'secondary' : 'ghost'}
            onClick={() => setStatus(state)}
          >
            {state}
          </Button>
        ))}
      </div>
      {NICKNAMES.slice(0, 4).map((nickname) => (
        <div key={nickname} className="flex items-center gap-4">
          {(['xs', 'sm', 'md', 'lg', 'hero'] as const).map((size) => (
            <IdentityAvatar
              key={size}
              kind="agent"
              size={size}
              color="#888888"
              nickname={nickname}
              status={status}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The spread of faces at list size, and each state on each surface. */
export function BlockBuddyShowcases() {
  // The dev playground sits outside the app shell, so nothing syncs the flag here.
  useEffect(() => {
    setBlockBuddiesEnabled(true);
    return () => setBlockBuddiesEnabled(false);
  }, []);

  return (
    <PlaygroundSection
      title="Block Buddies"
      description="Agent faces behind the Block Buddies experiment, on made-up nicknames. 18px mini crop on a wide window, 24px full rig on a phone."
    >
      <ShowcaseLabel>Spread: 24 made-up agents</ShowcaseLabel>
      <ShowcaseDemo>
        <div data-testid="buddy-spread" className="grid grid-cols-6 gap-3 sm:grid-cols-12">
          {NICKNAMES.map((nickname) => (
            <Buddy key={nickname} nickname={nickname} />
          ))}
        </div>
      </ShowcaseDemo>
      <ShowcaseLabel>Direct message marks: sidebar, sidebar while working, large</ShowcaseLabel>
      <ShowcaseDemo>
        <div data-testid="buddy-groups" className="bg-sidebar flex flex-col gap-3 rounded-md p-3">
          {GROUPS.map(({ label, faces }) => {
            const room = { id: label, kind: 'dm', title: label } as const;
            return (
              <div key={label} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="text-muted-foreground w-24 shrink-0 text-xs">{label}</span>
                <RoomAvatar
                  room={room}
                  visuals={faces}
                  className={SIDEBAR_FACE}
                  buddyPhoneSize={24}
                />
                <RoomAvatar
                  room={room}
                  visuals={faces}
                  className={SIDEBAR_FACE}
                  buddyPhoneSize={24}
                  working
                />
                <RoomAvatar room={room} visuals={faces} size="md" />
              </div>
            );
          })}
        </div>
      </ShowcaseDemo>
      <ShowcaseLabel>Motion: pick a state (18, 28, 36, 48, 96)</ShowcaseLabel>
      <ShowcaseDemo>
        <BuddyMotion />
      </ShowcaseDemo>
      <ShowcaseLabel>Tile edge: the colour rim stops above 48px (28, 48, 72)</ShowcaseLabel>
      <ShowcaseDemo>
        <div data-testid="buddy-rim" className="flex items-center gap-4">
          {(['size-7', 'size-12', 'size-18'] as const).map((side) => (
            <IdentityAvatar
              key={side}
              kind="agent"
              size="lg"
              color="#888888"
              nickname={NICKNAMES[0]}
              className={side}
            />
          ))}
        </div>
      </ShowcaseDemo>
      <ShowcaseLabel>State × surface</ShowcaseLabel>
      <ShowcaseDemo>
        <div data-testid="buddy-states" className="flex flex-col gap-2">
          {SURFACES.map((surface) => (
            <div key={surface.label} className={`rounded-md p-3 ${surface.className}`}>
              <p className="text-muted-foreground mb-2 text-xs">{surface.label}</p>
              {STATES.map((status) => (
                // A phone holds the label and four tiles. Past that the row runs off the screen.
                <div
                  key={status}
                  className="mb-2 flex items-center gap-3 max-md:[&>*:nth-child(n+6)]:hidden"
                >
                  <span className="text-muted-foreground w-20 shrink-0 text-xs whitespace-nowrap">
                    {status}
                  </span>
                  {NICKNAMES.slice(0, 8).map((nickname) => (
                    <Buddy key={nickname} nickname={nickname} status={status} />
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      </ShowcaseDemo>
    </PlaygroundSection>
  );
}
