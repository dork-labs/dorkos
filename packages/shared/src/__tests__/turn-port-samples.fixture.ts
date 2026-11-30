/**
 * Full samples of the turn port's starts, for the plain-data cases in
 * `turn-port.test.ts`: a start with every optional field filled, the same
 * start as the computer face receives it, and a room turn's own block (T10,
 * DOR-5221).
 *
 * @module shared/tests/turn-port-samples-fixture
 */
export const SESSION = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
export const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
export const RUN = '01KJXYKJYW4N8QGQ5W4GB6YM9K';
export const EARLIER_RUN = '01KJXYKJYW4N8QGQ5W4GB6YM9M';

/** A room turn's own block with every field filled. */
export const ROOM_TURN = {
  roomId: 'room-1',
  authorId: 'author-1',
  turnId: '01KTURNCANVAS0000000000000',
  agentPath: '/tmp/project',
  bound: true,
  worktree: '/tmp/rooms/room-1/worktrees/project',
  aheadOfMain: 0,
  turnStarter: 'room-messages',
  teammate: true,
  untrustedText: true,
  context: '{"room":{"id":"room-1","kind":"channel","name":"Backend"}}',
} as const;

/** A start with every optional field filled. */
export const FULL_INPUT = {
  sessionId: SESSION,
  agentId: AGENT,
  cwd: '/tmp/project',
  content: 'Summarise the open pull requests.',
  origin: { kind: 'room', externalAuthor: false },
  originRef: 'dork:room:room-1',
  tier: 'owner',
  permissionCeiling: [
    {
      asks: 'when-risky',
      reach: 'workspace',
      auto: true,
      outsider: true,
      teammate: [{ roomId: 'room-1', authorId: 'author-1' }],
    },
    'runtime-default',
  ],
  systemPromptAppend: 'Follow the room conventions.',
  additionalDirectories: [{ path: '/tmp/shared', access: 'read' }],
  prepare: { kind: 'room-files', roomId: 'room-1', authorId: 'author-1' },
  settings: { model: 'test-model', effort: 'high' },
  seedContext: 'This chat was opened by the Demo app so it can send this agent messages.',
  room: ROOM_TURN,
} as const;

/** The same start as the computer face receives it, a continuation. */
export const FULL_REQUEST = {
  ...FULL_INPUT,
  runId: RUN,
  attempt: 2,
  continuesRunId: EARLIER_RUN,
  wireOrigin: 'room',
  accountRef: 'account-1',
  playbookId: 'playbook-1',
} as const;
