/**
 * A tap or click on an answer does nothing for 400ms after the answers moved or appeared, on both
 * cards.
 *
 * jsdom has no layout, so the answers' place on screen is set by hand here. Where they sit in a
 * real browser is `card-answers-still.spec.ts`.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

const CARDS = {
  'the ordinary card': buildApproval(),
  'the hooks card': buildApproval({
    capabilityId: 'harness.project_hooks',
    detail:
      'Package: "lunar-hooks"\nWorking directory: "/workspaces/acme-app"\n\nHook 1\nEvent: "PostToolUse"\nMatcher: "Bash"\nCommand: "node ./check.mjs"',
  }),
};

/** Where everything on the page is, in px from the top of the screen. */
let top = 0;

beforeEach(() => {
  top = 300;
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, top, 300, 44)
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.removeAttribute('style');
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** Draw a card and wait until it can be answered and has been still for a while. */
async function draw(approval: (typeof CARDS)[keyof typeof CARDS]) {
  const { transport } = renderCard(approval);
  await wait(2_000);
  const deny = screen.getByRole('button', { name: /^(Don’t allow|Decline)$/ });
  expect(deny.closest('.invisible')).toBeNull();
  return { deny, sent: transport.denyApproval };
}

function pressDown(button: HTMLElement) {
  fireEvent.pointerDown(button, { pointerType: 'touch', width: 20, height: 20, pressure: 0.5 });
}

function lift(button: HTMLElement) {
  fireEvent.pointerUp(button, { pointerType: 'touch', width: 20, height: 20 });
  fireEvent.click(button, { detail: 1 });
}

function tap(button: HTMLElement) {
  pressDown(button);
  lift(button);
}

describe.each(Object.entries(CARDS))('%s', (_name, approval) => {
  it('ignores a tap just after the answers moved, and takes the next one', async () => {
    const { deny, sent } = await draw(approval);
    top += 52;
    await wait(200);
    tap(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();

    await wait(500);
    tap(deny);
    await wait(0);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('ignores a press that starts too soon, however late it ends', async () => {
    const { deny, sent } = await draw(approval);
    top += 52;
    pressDown(deny);
    await wait(1_000);
    lift(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it('ignores a tap as soon as the answers appear', async () => {
    const { transport } = renderCard(approval);
    const deny = screen.getByRole('button', { name: /^(Don’t allow|Decline)$/, hidden: true });
    for (let ms = 0; deny.closest('.invisible') && ms < 2_000; ms += 10) await wait(10);
    expect(deny.closest('.invisible')).toBeNull();
    tap(deny);
    await wait(0);
    expect(transport.denyApproval).not.toHaveBeenCalled();

    await wait(500);
    tap(deny);
    await wait(0);
    expect(transport.denyApproval).toHaveBeenCalledTimes(1);
  });

  it('ignores a press that was already down when the answers appeared', async () => {
    const { transport } = renderCard(approval);
    pressDown(document.body);
    await wait(2_000);
    lift(screen.getByRole('button', { name: /^(Don’t allow|Decline)$/ }));
    await wait(0);
    expect(transport.denyApproval).not.toHaveBeenCalled();
  });

  it('takes a click a tool makes with no press, after a press elsewhere', async () => {
    const { deny, sent } = await draw(approval);
    tap(document.body);
    fireEvent.click(deny, { detail: 1 });
    await wait(0);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('ignores a press that starts on another answer', async () => {
    const { deny, sent } = await draw(approval);
    const allow = screen.getByRole('button', { name: /^Allow( this hook)?$/ });
    pressDown(allow);
    lift(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    ['with no size', { pointerType: 'touch', width: 0, height: 0 }],
    ['with no pressure', { pointerType: 'mouse', width: 1, height: 1, pressure: 0, detail: 0 }],
  ])('always takes a screen reader’s press %s', async (_kind, press) => {
    const { deny, sent } = await draw(approval);
    top += 52;
    fireEvent.pointerDown(deny, press);
    fireEvent.click(deny, { detail: 1 });
    await wait(0);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('always takes the keyboard', async () => {
    const { deny, sent } = await draw(approval);
    top += 52;
    // What a browser sends for Enter: a click with no pointer and no count.
    fireEvent.click(deny, { detail: 0 });
    await wait(0);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe('a chat that scrolls under the card', () => {
  /** Scroll the page by `by` px, which carries the card up by as much. */
  function scroll(by: number) {
    document.body.scrollTop += by;
    top -= by;
    fireEvent.scroll(document.body);
  }

  beforeEach(() => {
    vi.spyOn(document.body, 'scrollHeight', 'get').mockReturnValue(4_000);
    vi.spyOn(document.body, 'clientHeight', 'get').mockReturnValue(800);
    document.body.scrollTop = 1_000;
  });

  it('ignores a tap while the person’s own scroll still glides', async () => {
    const { deny, sent } = await draw(buildApproval());
    fireEvent.touchMove(document.body);
    for (let frame = 0; frame < 20; frame++) {
      scroll(20);
      await wait(16);
    }
    tap(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it('takes a tap once the person’s own scroll has stopped', async () => {
    const { deny, sent } = await draw(buildApproval());
    fireEvent.touchMove(document.body);
    scroll(120);
    await wait(200);
    tap(deny);
    await wait(0);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('ignores a tap after something else moved them during that scroll', async () => {
    const { deny, sent } = await draw(buildApproval());
    fireEvent.touchMove(document.body);
    scroll(120);
    top += 52;
    await wait(200);
    tap(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it('ignores a tap after the chat followed a new message during that scroll', async () => {
    const { deny, sent } = await draw(buildApproval());
    fireEvent.touchMove(document.body);
    vi.spyOn(document.body, 'scrollHeight', 'get').mockReturnValue(4_120);
    scroll(4_120 - 800 - document.body.scrollTop);
    await wait(200);
    tap(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });

  it('ignores a tap after the chat scrolled itself', async () => {
    const { deny, sent } = await draw(buildApproval());
    scroll(120);
    await wait(200);
    tap(deny);
    await wait(0);
    expect(sent).not.toHaveBeenCalled();
  });
});
