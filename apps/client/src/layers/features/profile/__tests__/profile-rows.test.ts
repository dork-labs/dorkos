/**
 * The row table, checked against the spec table (`profile-unification` §1.4).
 *
 * This file is the contract: what an operator may act on, what they may only
 * read, and what stays visible but locked. Each `describe` below is one row of
 * that table, in its order.
 */
import { describe, it, expect } from 'vitest';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { rowsFor, type ProfileRowGroup, type ProfileRowsContext } from '../lib/profile-rows';
import { deriveRelationship } from '../lib/profile-relationship';

const byId = (id: string): TeamMember => MOCK_TEAM_ROSTER.find((member) => member.id === id)!;

const SELF = byId('person-dalton');
const BRIDGED = byId('person-miguel');
const MANAGED = byId('agent-warden');
const DORKBOT = byId('agent-dorkbot');

/** A second local person, which the shared roster has none of. */
const PRIYA: TeamMember = {
  id: 'person-priya',
  kind: 'human',
  displayName: 'Priya',
  handle: 'priya',
  isSelf: false,
  ownerId: null,
  origin: 'local',
  person: { role: 'Staff architect', lastSeenAt: null },
};

/** Someone else's agent: the cartographer, re-homed onto Priya. */
const OTHERS_AGENT: TeamMember = { ...byId('agent-cartographer'), ownerId: PRIYA.id };

const ROSTER = [...MOCK_TEAM_ROSTER, PRIYA, OTHERS_AGENT];

/** Build the context the way `ProfileView` does, so the test cannot drift from it. */
function build(member: TeamMember, over: Partial<ProfileRowsContext> = {}): ProfileRowGroup[] {
  return rowsFor(member, {
    relationship: deriveRelationship(member, ROSTER),
    computerPhrase: 'your computer',
    isHub: false,
    manages: ROSTER.filter((row) => row.kind === 'agent' && row.ownerId === member.id),
    ...over,
  });
}

/** Every row of every group, flattened, in reading order. */
function flat(groups: ProfileRowGroup[]) {
  return groups.flatMap((group) => group.rows);
}

/** The `label → kind` shape the spec table states. */
function shape(groups: ProfileRowGroup[]): string[] {
  return flat(groups).map((row) => `${row.label} ${row.kind}`);
}

describe('you', () => {
  it('draws your four fields, then what you belong to', () => {
    expect(shape(build(SELF))).toEqual([
      'Name nav',
      'Handle nav',
      'Photo nav',
      'Email locked',
      'Manages nav',
      'Rooms nav',
    ]);
  });

  it('keeps your email visible and unopenable, with the reason attached', () => {
    const email = flat(build(SELF)).find((row) => row.id === 'email')!;
    expect(email.value).toBe('dalton@example.com');
    expect(email.lockedReason).toContain('computer password');
    // No setting changes the email, so the reason must not point at one (DOR-2964).
    expect(email.lockedReason).not.toContain('Settings');
  });

  it('never names a computer password on a DorkOS on the web', () => {
    const email = flat(build(SELF, { isHub: true })).find((row) => row.id === 'email')!;
    expect(email.lockedReason).toBe('Your email is how you sign in, so it stays fixed.');
  });

  it('says what is missing rather than leaving a blank', () => {
    const bare = flat(build({ ...SELF, handle: null }));
    expect(bare.find((row) => row.id === 'handle')!.value).toBe('Add a handle');
    expect(bare.find((row) => row.id === 'photo')!.value).toBe('Add a photo');
  });

  it('counts the agents you manage, and carries their faces', () => {
    const manages = flat(build(SELF)).find((row) => row.id === 'manages')!;
    // Warden and Scout on the shared roster; the cartographer is Priya's here.
    expect(manages.value).toBe('2 agents');
    expect(manages.faces?.map((face) => face.id)).toEqual(['agent-warden', 'agent-scout']);
  });

  it('has no Sessions row — the sidebar owns your sessions', () => {
    expect(shape(build(SELF)).join(' ')).not.toContain('Sessions');
  });
});

describe('another person', () => {
  it('shows a declared role, what they manage, and where they are', () => {
    expect(shape(build(PRIYA))).toEqual(['Role text', 'Manages nav', 'Rooms nav']);
  });

  it('leaves the role out entirely rather than guessing at one', () => {
    const roleless: TeamMember = { ...PRIYA, person: { role: null, lastSeenAt: null } };
    expect(shape(build(roleless))).toEqual(['Manages nav', 'Rooms nav']);
  });

  it('offers nothing to edit — none of it is yours', () => {
    expect(flat(build(PRIYA)).every((row) => row.kind !== 'pick' && row.kind !== 'locked')).toBe(
      true
    );
  });
});

describe('someone bridged in', () => {
  it('shows the rooms you share, and nothing else it cannot know', () => {
    expect(shape(build(BRIDGED))).toEqual(['Rooms nav']);
  });

  it('adds First seen only when something actually knows the date', () => {
    const seen = build(BRIDGED, { firstSeenAt: '2026-08-03T10:00:00.000Z' });
    expect(shape(seen)).toEqual(['Rooms nav', 'First seen text']);
    expect(flat(seen).find((row) => row.id === 'first-seen')!.value).toBe('Aug 3, 2026');
  });
});

describe('an agent you manage', () => {
  const WITH_FOLDER: TeamMember = {
    ...MANAGED,
    agent: { ...MANAGED.agent!, projectPath: '/Users/dalton/code/dorkos' },
  };

  it('keeps five rows in view, then folds Work, Setup and Files', () => {
    const groups = build(WITH_FOLDER);
    // `needs-you` is empty with nothing overdue, so it is dropped.
    expect(groups.map((group) => group.id)).toEqual(['essentials', 'work', 'setup', 'files']);
    expect(groups.map((group) => group.fold?.title ?? null)).toEqual([
      null,
      'Work',
      'Setup',
      'Files',
    ]);
    expect(shape(groups)).toEqual([
      // No Handle row: on an agent the pencil beside the @handle opens that
      // page (DOR-3156), so the row would say the header twice.
      'About nav',
      'Runs on pick',
      'Level nav',
      'Reports to pick',
      'Rooms nav',
      'Chats nav',
      'Pull requests nav',
      'Published pages nav',
      'Schedules nav',
      'To-dos nav',
      'Heartbeat nav',
      'Activity nav',
      'Personality pick',
      'Folder copy',
      'Notifications nav',
      'Skills nav',
      'MCP servers nav',
      'Connections nav',
      'Permissions nav',
      'Instructions nav',
      'Boundaries nav',
      // The third convention file, beside the other two: what an agent is
      // told, what it must not do, and what it has learned are the same kind
      // of thing to a person looking for them.
      'Memory nav',
      // Where the three end up: what the agent knows, by name (spec
      // `context-viewer`, DOR-4115).
      `What ${MANAGED.displayName} knows nav`,
    ]);
  });

  it('sums each fold up in one line, dropping what is not known yet', () => {
    const fold = (id: string, over: Partial<ProfileRowsContext> = {}) =>
      build(WITH_FOLDER, over).find((group) => group.id === id)!.fold!.summary;
    const facts = {
      sessions: { count: 200, newestAt: null },
      tasks: { count: 12, nextRunAt: null },
      skills: 3,
      tools: 0,
      personality: 'Custom',
      tasksAvailable: true,
    };
    expect(fold('work', { facts, todoPromises: { open: 5, overdue: 0 } })).toBe(
      '200 chats · 12 schedules · 5 open'
    );
    expect(fold('setup', { facts })).toBe('Custom personality · 0 servers');
    expect(fold('files')).toBe('SOUL.md · NOPE.md · MEMORY.md');
    // Unknown parts are dropped, never shown as "0" — and no schedules at all
    // where the server has tasks switched off.
    expect(fold('work', { facts: { ...facts, sessions: null, tasksAvailable: false } })).toBe(null);
    expect(fold('setup', { facts: { ...facts, personality: null, tools: null } })).toBeNull();
  });

  it('puts Needs you first, tinted, only while a promise is overdue', () => {
    expect(build(WITH_FOLDER, { todoPromises: { open: 5, overdue: 0 } })[0]!.id).toBe('essentials');
    const [needs] = build(WITH_FOLDER, { todoPromises: { open: 5, overdue: 1 } });
    expect(needs!.rows).toEqual([
      expect.objectContaining({
        id: 'needs-you',
        tone: 'attention',
        value: '1 overdue',
        page: 'todos',
      }),
    ]);
  });

  it('says who the agent reports to, and nothing while it is unknown', () => {
    const rowOf = (ctx: Partial<ProfileRowsContext>) =>
      build(MANAGED, ctx)
        .flatMap((group) => group.rows)
        .find((row) => row.id === 'reports-to');
    expect(rowOf({ reportsTo: 'You (default)' })).toMatchObject({
      kind: 'pick',
      label: 'Reports to',
      value: 'You (default)',
      pick: 'reports-to',
    });
    expect(rowOf({})?.value).toBeNull();
  });

  it('names the three convention files by their files, in the toolkit', () => {
    // The row's VALUE is the file name — this is the row an operator uses to
    // find MEMORY.md on disk, so the row has to say which file it is.
    const rows = flat(build(WITH_FOLDER));
    expect(rows.find((row) => row.id === 'instructions')!.value).toBe('SOUL.md');
    expect(rows.find((row) => row.id === 'boundaries')!.value).toBe('NOPE.md');
    expect(rows.find((row) => row.id === 'memory')!.value).toBe('MEMORY.md');
  });

  it('copies the real path while showing the short one', () => {
    const folder = flat(build(WITH_FOLDER)).find((row) => row.id === 'folder')!;
    expect(folder.value).toBe('~/code/dorkos');
    expect(folder.copyValue).toBe('/Users/dalton/code/dorkos');
  });

  it('drops the Folder row when the roster does not know where the agent lives', () => {
    // The roster fills `projectPath` for every agent on this machine, so the
    // pathless case is a member whose truth is remote — and a Folder row with
    // nothing to copy is a control wired to nothing.
    const { projectPath: _remote, ...unplaced } = MANAGED.agent!;
    expect(shape(build({ ...MANAGED, agent: unplaced }))).not.toContain('Folder copy');
  });

  it('says how it runs in the row itself', () => {
    expect(flat(build(MANAGED)).find((row) => row.id === 'runs-on')!.value).toBe(
      'Claude Code · opus-4.8'
    );
  });
});

describe('someone else’s agent', () => {
  it('shows only what a teammate should see, and none of it as a control', () => {
    // No Level: what an agent may do is its owner's to read, not a teammate's.
    expect(shape(build(OTHERS_AGENT))).toEqual([
      'About text',
      'Runs on text',
      'Rooms nav',
      'To-dos nav',
      'Heartbeat nav',
    ]);
  });

  it('shows no lock icons — private is not the same as locked', () => {
    expect(flat(build(OTHERS_AGENT)).some((row) => row.kind === 'locked')).toBe(false);
  });
});

describe('the To-dos row', () => {
  const row = (over: Partial<ProfileRowsContext>) =>
    flat(build(OTHERS_AGENT, over)).find((r) => r.id === 'todos')!;

  it('says how many are open and how many are overdue', () => {
    const drawn = row({ todoPromises: { open: 2, overdue: 1 } });
    expect(drawn.value).toBe('2 open');
    expect(drawn.meta).toBe('1 overdue');
  });

  it('says nothing about overdue when none are, and nothing at all while unknown', () => {
    expect(row({ todoPromises: { open: 1, overdue: 0 } }).meta).toBeUndefined();
    expect(row({ todoPromises: null }).value).toBeNull();
  });
});

describe('the Heartbeat row', () => {
  const row = (over: Partial<ProfileRowsContext>) =>
    flat(build(OTHERS_AGENT, over)).find((r) => r.id === 'heartbeat')!;
  const status = { enabled: true, wake: 'events' as const, skippedReason: null, nextBeatAt: null };

  it('says how the agent wakes, and when a timed one next checks in', () => {
    expect(row({ heartbeat: status }).value).toBe('When something happens');
    expect(row({ heartbeat: status }).meta).toBeUndefined();
    const timed = row({
      heartbeat: {
        ...status,
        wake: 'timed',
        nextBeatAt: new Date(Date.now() + 12 * 60_000 - 1_000).toISOString(),
      },
    });
    expect(timed.value).toBe('Every 30 min in working hours');
    expect(timed.meta).toBe('next in 12 min');
  });

  it('reads the next check from the moment it is handed, so a ticking caller moves it', () => {
    const at = Date.parse('2026-10-12T10:30:00Z');
    const heartbeat = { ...status, wake: 'timed' as const, nextBeatAt: new Date(at).toISOString() };
    expect(row({ heartbeat, now: at - 20 * 60_000 }).meta).toBe('next in 20 min');
    expect(row({ heartbeat, now: at - 10 * 60_000 }).meta).toBe('next in 10 min');
    expect(row({ heartbeat, now: at }).meta).toBe('next any moment');
  });

  it('says off, off for everyone, and nothing while unknown', () => {
    expect(
      row({ heartbeat: { ...status, wake: 'off', skippedReason: 'Heartbeat off.' } }).value
    ).toBe('Off');
    expect(row({ heartbeat: { ...status, enabled: false } }).value).toBe('Off for everyone');
    expect(row({ heartbeat: null }).value).toBeNull();
  });
});

describe('DorkBot', () => {
  it('keeps its identity rows visible, locked, and explained', () => {
    expect(shape(build(DORKBOT))).toEqual([
      'About locked',
      'Runs on pick',
      'Level nav',
      'Rooms nav',
      'Chats nav',
      'Pull requests nav',
      'Published pages nav',
      'Schedules nav',
      'To-dos nav',
      'Heartbeat nav',
      'Activity nav',
      'Personality pick',
      'Notifications nav',
      'Skills nav',
      'MCP servers nav',
      'Permissions nav',
    ]);
    // ONE locked row, not two. What is fixed about DorkBot is who it is — its
    // name, its face, its description — and the reason has to say exactly that,
    // or it goes stale the next time something is unlocked.
    const locked = flat(build(DORKBOT)).filter((row) => row.kind === 'locked');
    expect(locked).toHaveLength(1);
    expect(locked[0]!.lockedReason).toBe(
      'DorkBot’s name, face and description are part of DorkOS.'
    );
  });

  it('still lets you set the model — it runs on your machine', () => {
    expect(flat(build(DORKBOT)).find((row) => row.id === 'runs-on')!.kind).toBe('pick');
  });

  it('lets you change its voice — onboarding already asked you to pick one', () => {
    // The first-run beat writes DorkBot's traits and tells you it can change,
    // and `SYSTEM_PROTECTED_FIELDS` on the server never covered `traits`. A
    // locked row here made the profile the only thing refusing (DOR-1255).
    const personality = flat(build(DORKBOT)).find((row) => row.id === 'personality')!;
    expect(personality.kind).toBe('pick');
    expect(personality.pick).toBe('personality');
    expect(personality.lockedReason).toBeUndefined();
  });

  it('offers no Connections, Instructions or Boundaries', () => {
    const labels = shape(build(DORKBOT)).join(' ');
    expect(labels).not.toContain('Connections');
    expect(labels).not.toContain('Instructions');
    expect(labels).not.toContain('Boundaries');
  });
});

describe('rooms, wherever they appear', () => {
  /** The Rooms row's value for a given room list. */
  const roomsValue = (rooms: { name: string; slug: string | null; kind: 'channel' | 'dm' }[]) =>
    flat(build(SELF, { rooms: { count: rooms.length, rooms } })).find((row) => row.id === 'rooms')!
      .value;

  const channel = (slug: string) => ({ name: slug, slug, kind: 'channel' as const });

  it('names the first two and counts the rest', () => {
    expect(roomsValue(['team', 'general', 'ops', 'design'].map(channel))).toBe(
      '#team, #general, +2'
    );
  });

  it('writes a channel as its slug, not as its stored title', () => {
    // The row shares `roomDisplayTitle` with the rest of the cockpit rather
    // than prefixing a `#` onto whatever string it was handed — which is what
    // made a channel titled "Team Standup" read as `#Team Standup` here and
    // `#standup` in the sidebar beside it.
    expect(roomsValue([{ name: 'Team Standup', slug: 'standup', kind: 'channel' }])).toBe(
      '#standup'
    );
  });

  it('leaves a DM its plain name — it has no # address to wear', () => {
    expect(roomsValue([{ name: 'dopel', slug: null, kind: 'dm' }, channel('team')])).toBe(
      'dopel, #team'
    );
  });

  it('says nothing at all rather than "0" while nobody has read them', () => {
    expect(flat(build(SELF)).find((row) => row.id === 'rooms')!.value).toBeNull();
  });
});

describe('beside a DM with Show sessions off (DOR-3075)', () => {
  const ids = (groups: ProfileRowGroup[]) => flat(groups).map((row) => row.id);

  it('leaves out what the agent runs on and how many chats it has', () => {
    const quiet = ids(build(MANAGED, { quietSessionDetail: true }));
    expect(quiet).not.toContain('runs-on');
    expect(quiet).not.toContain('sessions');
    // Everything else stays.
    expect(quiet).toContain('about');
    expect(quiet).toContain('tasks');
  });

  it('drops the chat count from the Work summary too', () => {
    const work = build(MANAGED, {
      quietSessionDetail: true,
      facts: {
        sessions: { count: 3, newestAt: null },
        tasks: { count: 1, nextRunAt: null },
        skills: null,
        tools: null,
        personality: null,
        tasksAvailable: true,
      },
    }).find((group) => group.id === 'work')!;
    expect(work.fold!.summary).toBe('1 schedule');
  });

  it('keeps them everywhere else, exactly as before', () => {
    expect(ids(build(MANAGED))).toEqual(expect.arrayContaining(['runs-on', 'sessions']));
    expect(ids(build(MANAGED, { quietSessionDetail: false }))).toEqual(ids(build(MANAGED)));
  });
});

describe('the Level row', () => {
  const row = (over: Partial<ProfileRowsContext>) =>
    flat(build(MANAGED, over)).find((r) => r.id === 'level')!;

  it('says Full autonomy for an agent nothing holds back', () => {
    const level = row({
      level: {
        effective: 'autonomy',
        effectiveMode: 'bypassPermissions',
        declared: 'autonomy',
        cappedByPerson: false,
      },
    });
    expect(level.value).toBe('Full autonomy');
    expect(level.valueNote).toBeUndefined();
    expect(level.hint).toBe('Before any per-chat limits.');
    expect(level.page).toBe('permissions');
  });

  it('says who holds it there when a person capped it', () => {
    const level = row({
      level: {
        effective: 'ask',
        effectiveMode: 'default',
        declared: 'autonomy',
        cappedByPerson: true,
      },
    });
    expect(level.value).toBe('Ask');
    expect(level.valueNote).toBe('held there by you');
    expect(level.hint).toBe('Set to Full autonomy. Before any per-chat limits.');
  });

  it('names no person when the agent held itself lower', () => {
    const level = row({
      level: {
        effective: 'ask',
        effectiveMode: 'default',
        declared: 'autonomy',
        cappedByPerson: false,
      },
    });
    expect(level.value).toBe('Ask');
    expect(level.valueNote).toBeUndefined();
  });

  it('says nothing while unknown, and Runtime default when nothing is set anywhere', () => {
    expect(row({ level: null }).value).toBeNull();
    expect(
      row({
        level: { effective: null, effectiveMode: null, declared: null, cappedByPerson: false },
      }).value
    ).toBe('Runtime default');
  });
});
