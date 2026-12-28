/**
 * The one engine that moves avatars (DOR-3065).
 *
 * An avatar at rest is a still drawing and costs nothing. When something changes,
 * the engine lays a canvas over that drawing, plays one short clip, and takes the
 * canvas away again. Only a working face at 48 pixels or more keeps moving, and
 * only {@link MAX_LOOPS} of those at once. One observer, one frame loop and a few
 * shared timers serve every avatar on the page. Nothing is drawn while the window
 * is hidden or somebody is working in another one.
 *
 * @module shared/lib/avatar-motion/engine
 */
import type { AvatarExpression, AvatarPackage, AvatarPlay } from '../avatar-package/types';
import { STORAGE_KEYS } from '../constants';
import { avatarMotion, onAvatarMotionChange } from './setting';

/** The most faces that loop at once. Any others hold their still pose. */
const MAX_LOOPS = 8;
/** The smallest face that loops or blinks, in pixels. Lists sit below it. */
const LIVELY_PX = 48;
/** How often a face that needs you nudges, in milliseconds. */
const NUDGE_EVERY_MS = 12_000;
/** Blinks land on one shared beat, so a page of big faces rests between beats. */
const BLINK_BEAT_MS = 1_000;
/** How often to look again while every moving face holds still, in milliseconds. */
const HOLD_MS = 32;
/** With more faces than this moving at once, every second frame is skipped. */
const CROWD = 3;
/** Long enough to miss the next frame at 60 a second, and not the one after. */
const SKIP_MS = 20;

/** The row the person already has open. They have seen it, so it doesn't nudge. */
const OPEN_ROW = '[aria-current]:not([aria-current="false"]), [data-active="true"]';

/** One avatar, as the component that draws it knows it. */
export interface MovingFace {
  /** The loaded package. */
  package: AvatarPackage;
  /** Whose face it is. */
  nickname: string;
  /** The tile's side in pixels. */
  size: number;
  /** What it is doing. */
  expression: AvatarExpression;
  /** Play its entrance, once per agent per session. */
  entrance: boolean;
}

interface Playing {
  play: AvatarPlay;
  elapsed: number;
  /** When `elapsed` was last brought up to date. */
  at: number;
  /** Only an entrance has one: what to do once it has been seen. */
  onSeen?: () => void;
}

interface Item {
  root: HTMLElement;
  face: MovingFace;
  onScreen: boolean;
  playing: Playing | null;
  canvas: HTMLCanvasElement | null;
  /** When its next blink or nudge is due, or null for none. */
  cueAt: number | null;
  blinks: number;
  /** When its next blink would come on its own rhythm, before the shared beat. */
  blinkDue: number;
}

const items = new Map<Element, Item>();
const moving = new Set<Item>();
let observer: IntersectionObserver | null = null;
let awake = true;
let frame = 0;
let hold: ReturnType<typeof setTimeout> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let frameWatch: ReturnType<typeof setTimeout> | undefined;

const loops = (item: Item): boolean => item.playing?.play.ms === Infinity;
const mayLoop = ({ face }: Item): boolean =>
  face.expression === 'working' && face.size >= LIVELY_PX;

/** "While working" lets work begin, go on and end, and nothing else. */
function mayChange(from: AvatarExpression, to: AvatarExpression): boolean {
  const motion = avatarMotion();
  return motion === 'on' || (motion === 'working' && (from === 'working' || to === 'working'));
}

function loopSlotFree(): boolean {
  let count = 0;
  for (const item of moving) if (loops(item)) count += 1;
  return count < MAX_LOOPS;
}

/* ------------------------------------------------------------- one clip */

function paint(item: Item): boolean {
  const context = item.canvas?.getContext('2d');
  if (!item.canvas || !context || !item.playing) return false;
  const scale = item.canvas.width / item.face.size;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, item.face.size, item.face.size);
  item.playing.play.paint(context, item.playing.elapsed);
  return true;
}

/** Back to the still drawing underneath. */
function rest(item: Item): void {
  item.canvas?.remove();
  item.canvas = null;
  item.playing = null;
  moving.delete(item);
  delete item.root.dataset.avatarMotion;
  delete item.root.dataset.avatarLooping;
}

function begin(item: Item, play: AvatarPlay | null, onSeen?: () => void): void {
  rest(item);
  if (!play) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.round(item.face.size * (window.devicePixelRatio || 1));
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  item.canvas = canvas;
  item.playing = { play, elapsed: 0, at: performance.now(), onSeen };
  // Painted before it is shown, so the old pose never flashes away.
  if (!paint(item)) return rest(item);
  item.root.append(canvas);
  item.root.dataset.avatarMotion = 'moving';
  if (loops(item)) item.root.dataset.avatarLooping = '';
  moving.add(item);
  requestFrames();
}

/* ------------------------------------------------------------ the clocks */

function requestFrames(): void {
  if (frame !== 0 || moving.size === 0 || !awake) return;
  clearTimeout(hold);
  nextFrame();
}

/** Each clip keeps its own time, so one that joins late starts at its beginning. */
function advance(playing: Playing, now: number): void {
  playing.elapsed += Math.max(0, now - playing.at);
  playing.at = now;
}

function stopFrames(): void {
  cancelAnimationFrame(frame);
  clearTimeout(hold);
  frame = 0;
  hold = undefined;
}

function tick(now: number): void {
  frame = 0;
  // Focus inside a mini app's frame leaves without telling this window, so ask.
  if (!document.hasFocus()) return refresh();
  let ended = false;
  let drew = false;
  for (const item of [...moving]) {
    const { playing } = item;
    if (!playing) continue;
    advance(playing, now);
    if (playing.elapsed < playing.play.ms) {
      if (!playing.play.changed(playing.elapsed)) continue;
      paint(item);
      drew = true;
    } else {
      playing.onSeen?.();
      rest(item);
      cue(item);
      ended = true;
    }
  }
  if (ended) {
    fillLoops();
    schedule();
  }
  // A loop that just began may have asked for the next frame already.
  if (moving.size === 0 || !awake) return;
  stopFrames();
  if (!drew && !ended) hold = setTimeout(look, HOLD_MS);
  else if (moving.size > CROWD) hold = setTimeout(nextFrame, SKIP_MS);
  else nextFrame();
}

function nextFrame(): void {
  hold = undefined;
  frame = requestAnimationFrame(tick);
}

/** Every face held still on the last frame. Ask for the next only once one would change. */
function look(): void {
  hold = undefined;
  if (moving.size === 0) return;
  const now = performance.now();
  let still = document.hasFocus();
  for (const item of moving) {
    const { playing } = item;
    if (!playing) continue;
    advance(playing, now);
    // Over, so the next frame puts it to rest.
    if (playing.elapsed >= playing.play.ms) still = false;
    else if (playing.play.changed(playing.elapsed)) {
      paint(item);
      still = false;
    }
  }
  if (still) hold = setTimeout(look, HOLD_MS);
  else nextFrame();
}

/**
 * The first shared beat after this face's own next blink. Its own rhythm is what
 * carries on, so two faces that once blink together drift apart again.
 */
function nextBlink(item: Item): number {
  const now = performance.now();
  if (item.blinkDue <= now) {
    const every = item.face.package.blinkEvery(item.face.nickname);
    item.blinkDue = (now - item.blinkDue < every ? item.blinkDue : now) + every;
  }
  return Math.ceil(item.blinkDue / BLINK_BEAT_MS) * BLINK_BEAT_MS;
}

/** Work out when this face next blinks or nudges. */
function cue(item: Item): void {
  const { face } = item;
  item.cueAt = null;
  if (!awake || !item.onScreen || avatarMotion() !== 'on') return;
  if (face.expression === 'needs-you') item.cueAt = performance.now() + NUDGE_EVERY_MS;
  else if (face.expression === 'idle' && face.size >= LIVELY_PX) item.cueAt = nextBlink(item);
}

function schedule(): void {
  clearTimeout(timer);
  timer = undefined;
  let next = Infinity;
  for (const item of items.values()) if (item.cueAt !== null) next = Math.min(next, item.cueAt);
  if (next !== Infinity) timer = setTimeout(playCues, Math.max(0, next - performance.now()));
}

function playCues(): void {
  const now = performance.now();
  for (const item of items.values()) {
    if (item.cueAt === null || item.cueAt > now) continue;
    cue(item);
    const { package: drawings, nickname, size, expression } = item.face;
    if (expression === 'idle') {
      begin(item, drawings.play(nickname, size, { kind: 'blink', turn: item.blinks }));
      item.blinks += 1;
    } else if (!item.root.closest(OPEN_ROW)) {
      begin(item, drawings.play(nickname, size, { kind: 'nudge' }));
    }
  }
  schedule();
}

/** Give every free loop slot to a working face that is waiting for one. */
function fillLoops(): void {
  if (!awake || avatarMotion() === 'off') return;
  for (const item of items.values()) {
    if (!loopSlotFree()) return;
    if (!item.onScreen || item.playing || !mayLoop(item)) continue;
    begin(item, item.face.package.play(item.face.nickname, item.face.size, { kind: 'loop' }));
  }
}

/* --------------------------------------------------- what the page tells us */

function refresh(): void {
  // Focus, not only visibility: an avatar in a window behind another moves for nobody.
  const slept = !awake;
  awake = !document.hidden && document.hasFocus();
  const off = avatarMotion() === 'off';
  for (const item of items.values()) {
    if (slept && item.playing) item.playing.at = performance.now();
    // A loop freezes where it is and carries on later. Anything shorter just ends.
    if (item.playing && (off || (!awake && !loops(item)))) rest(item);
    cue(item);
  }
  if (!awake) stopFrames();
  fillLoops();
  schedule();
  requestFrames();
  watchFrame();
}

/**
 * Coming back into a mini app's frame tells this window nothing either, so while
 * one holds the focus, look once a second. Nothing else keeps this going.
 */
function watchFrame(): void {
  clearTimeout(frameWatch);
  if (awake || document.hidden || items.size === 0) return;
  if (!(document.activeElement instanceof HTMLIFrameElement)) return;
  frameWatch = setTimeout(() => (document.hasFocus() ? refresh() : watchFrame()), 1_000);
}

function seen(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    const item = items.get(entry.target);
    if (!item || item.onScreen === entry.isIntersecting) continue;
    item.onScreen = entry.isIntersecting;
    if (!item.onScreen) rest(item);
    cue(item);
  }
  fillLoops();
  schedule();
}

function start(): IntersectionObserver | null {
  if (observer || typeof IntersectionObserver === 'undefined') return observer;
  observer = new IntersectionObserver(seen);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('blur', refresh);
  onAvatarMotionChange(refresh);
  awake = !document.hidden && document.hasFocus();
  return observer;
}

/* ------------------------------------------------------------- entrances */

function entered(): string[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.AVATARS_ENTERED) ?? '[]');
    return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

/** Kept for the session, so a reload is not a second first appearance. */
function rememberEntered(nickname: string): void {
  try {
    const names = [...entered(), nickname];
    sessionStorage.setItem(STORAGE_KEYS.AVATARS_ENTERED, JSON.stringify(names));
  } catch {
    // A private window can refuse storage. The cost is one more entrance.
  }
}

/* ---------------------------------------------------------- the component */

/**
 * Tell the engine what an avatar shows now. The first call takes it on; later
 * calls play whatever changed. The still drawing must already show the new face.
 *
 * @param root - The avatar's own element, positioned, which the canvas goes into.
 * @param face - What it shows.
 */
export function showAvatar(root: HTMLElement, face: MovingFace): void {
  if (!start()) return;
  const known = items.get(root);
  if (!known) {
    const item: Item = {
      root,
      face,
      onScreen: false,
      playing: null,
      canvas: null,
      cueAt: null,
      blinks: 0,
      blinkDue: 0,
    };
    items.set(root, item);
    watchFrame();
    observer?.observe(root);
    // Not left to the observer, which answers a frame late: the face would show,
    // vanish and then arrive.
    if (face.entrance && awake && avatarMotion() === 'on' && !entered().includes(face.nickname)) {
      item.onScreen = true;
      begin(item, face.package.play(face.nickname, face.size, { kind: 'enter' }), () =>
        rememberEntered(face.nickname)
      );
    }
    return;
  }

  const was = known.face;
  known.face = face;
  const sameTile =
    was.package === face.package && was.nickname === face.nickname && was.size === face.size;
  if (sameTile && was.expression === face.expression) return;

  const { playing } = known;
  rest(known);
  if (sameTile && awake && known.onScreen && mayChange(was.expression, face.expression)) {
    begin(
      known,
      face.package.play(face.nickname, face.size, {
        kind: 'change',
        from: was.expression,
        to: face.expression,
        workedFor: playing?.play.workedFor?.(playing.elapsed),
        loop: mayLoop(known) && loopSlotFree(),
      })
    );
  }
  cue(known);
  fillLoops();
  schedule();
}

/**
 * Forget an avatar that left the page.
 *
 * @param root - The element {@link showAvatar} was given.
 */
export function dropAvatar(root: HTMLElement): void {
  const item = items.get(root);
  if (!item) return;
  rest(item);
  items.delete(root);
  observer?.unobserve(root);
  fillLoops();
  schedule();
}
