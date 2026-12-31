/**
 * A tap or click on an answer counts only when the answers have been still for a moment.
 *
 * A card holds still by itself (`useSettledCard`), but what is around it can still move it: a card
 * above it is answered, or a new message pushes the chat up. A press already on its way would then
 * land on the answer that slid under the finger. So a press that starts within
 * {@link STILL_FOR_MS} of a move does nothing, and the next one works. Answers that have only just
 * appeared count as moved: the press may have been meant for the card they took the place of. And
 * a press that starts on one answer never counts for another that slid under it.
 *
 * The person's own scroll is not such a move: they are following the buttons with their eyes. It
 * only has to have come to rest ({@link SCROLL_STILL_FOR_MS}), so a tap can't land on whatever
 * glides past. The chat scrolling itself counts in full.
 *
 * @module shared/model/interaction/use-still-answers
 */
import { useEffect, useState } from 'react';

/** How long the answers must have been still before a tap or click on them counts. */
export const STILL_FOR_MS = 400;

/** The same, when it was the person's own scroll that moved them. */
const SCROLL_STILL_FOR_MS = 100;

/** How often the answers' place is read. Presses and scrolls read it at once as well. */
const READ_EVERY_MS = 100;

/** How long after a person's last scroll input, or the last scroll it caused, a scroll is theirs. */
const SCROLL_RUN_MS = 150;

/** Rounding, not a move. */
const SLACK_PX = 1;

/** One element around the answers that scrolls, as it was at one moment. */
interface ScrollerPlace {
  element: Element;
  top: number;
  height: number;
}

/** Where the answers were on screen at one moment, and how far everything around them had scrolled. */
interface Place {
  answers: { left: number; top: number }[];
  scrollers: ScrollerPlace[];
}

function readPlace(node: HTMLElement): Place {
  const scrollers: ScrollerPlace[] = [];
  for (let at = node.parentElement; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight)
      scrollers.push({ element: at, top: at.scrollTop, height: at.scrollHeight });
  }
  const { left, top } = node.getBoundingClientRect();
  return {
    // Offsets, not each button's own box: a pressed button shrinks a little, and that is no move.
    answers: Array.from(node.querySelectorAll('button'), ({ offsetLeft, offsetTop }) => ({
      left: left + offsetLeft,
      top: top + offsetTop,
    })),
    scrollers,
  };
}

/** How far `now` had scrolled since `before`, and whether that was the chat following a new message. */
function scrolledSince(before: Place, now: Place): { by: number; followed: boolean } {
  let by = 0;
  let followed = false;
  for (const { element, top, height } of now.scrollers) {
    const was = before.scrollers.find((scroller) => scroller.element === element);
    if (!was || was.top === top) continue;
    by += top - was.top;
    const atEnd = height - top - element.clientHeight <= SLACK_PX;
    followed ||= top > was.top && height > was.height && atEnd;
  }
  return { by, followed };
}

/** Whether any answer is somewhere else, once `excused` px of upward travel are set aside. */
function answersMoved(before: Place, now: Place, excused: number): boolean {
  if (before.answers.length !== now.answers.length) return true;
  return now.answers.some((answer, i) => {
    const was = before.answers[i]!;
    return (
      Math.abs(answer.left - was.left) > SLACK_PX ||
      Math.abs(answer.top - was.top + excused) > SLACK_PX
    );
  });
}

/** A press a screen reader made: it has no size and no pressure, and it aims at a name, not a place. */
function isVirtualPress(event: PointerEvent): boolean {
  return (
    (event.width === 0 && event.height === 0) ||
    (event.pointerType === 'mouse' && event.pressure === 0 && event.detail === 0)
  );
}

/** The button an event landed on, if any. */
function buttonAt({ target }: Event): Element | null {
  return target instanceof Element ? target.closest('button') : null;
}

/** Whether a press landed on an element's own scrollbar rather than on what it holds. */
function onScrollbar(event: PointerEvent): boolean {
  const { target } = event;
  if (!(target instanceof Element) || target.scrollHeight <= target.clientHeight) return false;
  return (
    event.clientX > target.getBoundingClientRect().left + target.clientLeft + target.clientWidth
  );
}

/** Watch one card's answers, and stop a press that starts too soon after they moved. */
function guardAnswers(node: HTMLElement): () => void {
  let last = readPlace(node);
  let movedAt = performance.now();
  let scrolledAt = -Infinity;
  let personScrollsUntil = -Infinity;
  let draggingScrollbar = false;
  // A press already down when the answers appeared was not aimed at them.
  let pressBlocked = true;
  let pressedButton: Element | null | undefined;

  const read = () => {
    const at = performance.now();
    const now = readPlace(node);
    const { by, followed } = scrolledSince(last, now);
    const theirs = by !== 0 && !followed && (draggingScrollbar || at < personScrollsUntil);
    const moved = answersMoved(last, now, theirs ? by : 0);
    if (moved) movedAt = at;
    // A flick keeps scrolling after the finger is gone; a message the chat followed ends it.
    if (theirs) {
      scrolledAt = at;
      personScrollsUntil = at + SCROLL_RUN_MS;
    } else if (followed) personScrollsUntil = -Infinity;
    // Kept while they are within the slack, so a slow drift still adds up to a move.
    last = { ...now, answers: moved || theirs ? now.answers : last.answers };
  };

  const personScrolls = () => {
    personScrollsUntil = performance.now() + SCROLL_RUN_MS;
    // The browser may have scrolled already by the time it says so.
    read();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (event.buttons === 0) draggingScrollbar = false;
    // The chat's own scroll handle is dragged like any other element.
    else if (event.pointerType === 'mouse') personScrolls();
  };
  const onPointerDown = (event: PointerEvent) => {
    read();
    draggingScrollbar = onScrollbar(event);
    const virtual = isVirtualPress(event);
    const at = performance.now();
    const still = at - movedAt >= STILL_FOR_MS && at - scrolledAt >= SCROLL_STILL_FOR_MS;
    pressBlocked = !virtual && !still;
    pressedButton = virtual ? undefined : buttonAt(event);
  };
  const onPointerUp = () => {
    draggingScrollbar = false;
  };
  // A press is over once it clicks or turns into a scroll. Some tools click with no press at all,
  // and an old one must not count against them.
  const forgetPress = () => {
    pressBlocked = false;
    pressedButton = undefined;
  };
  const onPointerCancel = () => {
    draggingScrollbar = false;
    forgetPress();
  };
  const onClick = (event: MouseEvent) => {
    const elsewhere = pressedButton !== undefined && pressedButton !== buttonAt(event);
    const blocked = pressBlocked || elsewhere;
    forgetPress();
    // The keyboard's click has no count; a finger's or a mouse's does.
    if (!blocked || event.detail === 0 || !node.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const listening = new AbortController();
  const { signal } = listening;
  const everywhere = { capture: true, passive: true, signal } as const;
  window.addEventListener('scroll', read, everywhere);
  window.addEventListener('wheel', personScrolls, everywhere);
  window.addEventListener('touchmove', personScrolls, everywhere);
  window.addEventListener('pointermove', onPointerMove, everywhere);
  window.addEventListener('pointerdown', onPointerDown, everywhere);
  window.addEventListener('pointerup', onPointerUp, everywhere);
  window.addEventListener('pointercancel', onPointerCancel, everywhere);
  window.addEventListener('click', onClick, { capture: true, signal });
  const timer = setInterval(read, READ_EVERY_MS);
  return () => {
    listening.abort();
    clearInterval(timer);
  };
}

/**
 * Hold a card's answers to {@link STILL_FOR_MS}. Nothing shows while a press would be ignored, and
 * the keyboard and screen readers are never held: they pick an answer by name, not by place.
 *
 * @param shown - Whether the answers can be seen yet. What moves them before that is no one's miss.
 * @returns A ref for the element that holds the answers. It must be positioned, so their offsets are from it.
 */
export function useStillAnswers(shown: boolean): (node: HTMLElement | null) => void {
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => (node && shown ? guardAnswers(node) : undefined), [node, shown]);
  return setNode;
}
