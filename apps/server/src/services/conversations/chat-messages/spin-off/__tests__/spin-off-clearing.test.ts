/**
 * A `session_start` from a marked chat asks a person once whether the new chat may start without
 * the launcher's carried mark (Fewer asks item 12). Driven the way the handler drives it: the real
 * bound the launch carries, the real approval service, the card's own hold, the spend right before
 * hand-over, then the new chat's first turn through the real level seam and the permission gate.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APPROVAL_DETAIL_STORED_MAX_LENGTH } from '@dorkos/shared/approval-schemas';
import { withdrawOwnApproval } from '../../../../core/approvals/approval-withdrawal.js';
import { lastTurnLevelOf } from '../../../../core/turn-power/turn-levels.js';
import { noteSpinOffLaunch } from '../../../../core/turn-power/mark-record/start-kind.js';
import { noteRoomTurnWords } from '../../../../core/turn-power/outside-words.js';
import { noteClearedSpinOff } from '../../../../core/turn-power/chat-outside-words.js';
import {
  askToStartClean,
  launchBoundOf,
  spendStartClean,
  describeSpinOffClearCapability,
  spinOffCard,
  type SpinOffBinding,
} from '../spin-off-clearing.js';
import {
  ANA,
  bindingFor,
  boundFrom,
  callerIn,
  fresh,
  markedLauncher,
  outcomes,
  rows,
  setUp,
  startRowOf,
  startServices,
  tearDown,
  turn,
  writeCards,
  type ClearWorld,
} from './spin-off-clearing.fixture.js';

let world: ClearWorld;
beforeEach(() => {
  world = setUp();
});
afterEach(tearDown);

/** How a person (or nobody) answers the card. */
type Answer = 'yes' | 'no' | 'withdraw' | 'none';

/**
 * Launch a spin-off from `launcher` as `session_start` does: raise the card and hold, answer it,
 * spend the yes against what launches, note the launch, and run the new chat's first turn.
 */
async function launch(
  launcher: string,
  answer: Answer,
  launched: Partial<SpinOffBinding> = {},
  brief?: string
) {
  const child = fresh('child');
  const marked = boundFrom(launcher);
  const binding = bindingFor(launcher, brief ? { brief } : {});
  const asking = askToStartClean(
    startServices,
    { caller: callerIn(launcher), marked, chat: child, binding },
    answer === 'none' ? 30 : 60_000
  );
  await vi.waitFor(() => expect(world.approvals.listPending()).toHaveLength(1));
  const card = world.approvals.listPending()[0]!;
  if (answer === 'yes') world.approvals.grant(card.approvalId);
  if (answer === 'no') world.approvals.deny(card.approvalId);
  if (answer === 'withdraw') {
    expect(withdrawOwnApproval(world.db, card.approvalId, ANA).ok).toBe(true);
  }
  const held = await asking;
  const outcome = spendStartClean(held, { ...binding, ...launched });
  const cleared = outcome === 'cleared';
  // What the handler notes before the hand-over: the start's card, or the carried words.
  const messageId = fresh('run');
  const note = spinOffCard(startServices, held!, { sessionId: child, ...ANA });
  note.settle(outcome!);
  noteSpinOffLaunch(messageId, note);
  if (cleared) noteClearedSpinOff(child, launcher);
  else noteRoomTurnWords(child, true);
  await turn(child, {
    messageId,
    turnStarter: 'agent',
    cwd: ANA.agentPath,
    ...launchBoundOf(marked, cleared),
  });
  return { child, card, outcome };
}

describe('a spin-off from a marked chat', () => {
  it('raises one card with the whole brief and background and where the words came from', async () => {
    const launcher = await markedLauncher();
    const brief = `Summarise this. ${'Every line matters. '.repeat(300)}The end.`;
    const { card } = await launch(launcher, 'no', {}, brief);
    expect(describeSpinOffClearCapability(card.capabilityId)).toEqual({
      title: card.capabilityTitle,
      tier: 'act',
    });
    expect(card.capabilityTitle).toBe('Start the new chat without the outside-text mark');
    expect(card.summary).toBe(
      'Allow, and the new chat starts unmarked, having read only this brief.'
    );
    expect(card.detail).toContain(`First message:\n${brief}\n`);
    expect(card.detail).toContain('Background:\nThe issue list is in the tracker.');
    expect(card.detail).toContain('web:news.example.com');
    // Names and hosts only: the launcher's read itself never reaches the card.
    expect(card.detail).not.toContain('https://');
  });

  it('starts unmarked on a person’s yes, writes a cleared start row, and links the card to it', async () => {
    const launcher = await markedLauncher();
    const { child, card, outcome } = await launch(launcher, 'yes');
    expect(outcome).toBe('cleared');
    expect(lastTurnLevelOf(child)?.outsider).not.toBe(true);
    expect(await writeCards(child)).toBe(false);
    const start = startRowOf(child)!;
    expect(start.markSource).toMatchObject({ startKind: 'spin-off-cleared', effect: 'cleared' });
    expect(outcomes).toEqual([
      expect.objectContaining({
        kind: 'spin-off-clear',
        sessionId: child,
        approvalId: card.approvalId,
        outcome: 'cleared',
        markEvents: [`row-${rows.indexOf(start) + 1}`],
      }),
    ]);
  });

  it.each<Answer>(['no', 'none', 'withdraw'])(
    'starts marked as before on %s, and the card still records its one row',
    async (answer) => {
      const launcher = await markedLauncher();
      const { child, card, outcome } = await launch(launcher, answer);
      expect(outcome).toBe(answer === 'no' ? 'denied' : 'no-answer');
      expect(lastTurnLevelOf(child)?.outsider).toBe(true);
      expect(await writeCards(child)).toBe(true);
      const start = startRowOf(child)!;
      expect(start.markSource).toMatchObject({ startKind: 'spin-off', effect: 'gates' });
      const link = [`row-${rows.indexOf(start) + 1}`];
      expect(outcomes).toEqual([
        expect.objectContaining({ approvalId: card.approvalId, outcome, markEvents: link }),
      ]);
      // A card nobody answered in the hold ends, so a late yes cannot look like one.
      expect(world.approvals.listPending()).toEqual([]);
    }
  );

  it.each<[keyof SpinOffBinding, string]>([
    ['brief', 'Draft the release notes, then post them.'],
    ['seed', 'The issue list is attached.'],
    ['cwd', '/agents/ana/other'],
    ['account', 'work'],
    ['model', 'opus'],
    ['mode', 'default'],
  ])('voids the yes when the launched %s differs, and starts marked', async (field, value) => {
    const launcher = await markedLauncher();
    const { child, outcome } = await launch(launcher, 'yes', { [field]: value });
    expect(outcome).toBe('voided');
    expect(lastTurnLevelOf(child)?.outsider).toBe(true);
    expect(await writeCards(child)).toBe(true);
    expect(outcomes[0]).toMatchObject({ outcome: 'voided' });
  });
});

describe('no card is raised', () => {
  /** Ask, and say whether a card stood. */
  async function asks(launcher: string, over: Record<string, unknown>, brief?: string) {
    const held = await askToStartClean(startServices, {
      caller: callerIn(launcher, over),
      marked: (over.marked as ReturnType<typeof boundFrom>) ?? boundFrom(launcher),
      chat: fresh('child'),
      binding: bindingFor(launcher, brief ? { brief } : {}),
    });
    return held !== undefined || world.approvals.listPending().length > 0;
  }

  it('for a launcher a stranger’s bound holds, which keeps its mark whatever a person says', async () => {
    const launcher = await markedLauncher();
    const marked = {
      permissionCeiling: 'runtime-default' as const,
      carriedMarks: boundFrom(launcher).carriedMarks,
    };
    expect(await asks(launcher, { marked })).toBe(false);
  });

  it('for a brief that would not fit the card whole', async () => {
    const launcher = await markedLauncher();
    expect(await asks(launcher, {}, 'x'.repeat(APPROVAL_DETAIL_STORED_MAX_LENGTH))).toBe(false);
  });

  it.each([
    ['a call the registry’s gate already carded', { raisedCard: true }],
    ['a call the gate cannot say it did not card', { raisedCard: undefined }],
    ['a start nobody is there to answer', { unattended: true }],
  ])('for %s', async (_what, over) => {
    const launcher = await markedLauncher();
    expect(await asks(launcher, over)).toBe(false);
  });

  it('for a clean launcher, whose spin-off starts clean anyway (control)', async () => {
    const launcher = fresh('clean');
    await turn(launcher, { cwd: ANA.agentPath });
    expect(boundFrom(launcher).carriedMarks).toBeUndefined();
    expect(await asks(launcher, {})).toBe(false);
  });
});
