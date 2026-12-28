/**
 * @vitest-environment jsdom
 *
 * When avatars move, and when they must not (DOR-3065). The package is a stand-in,
 * because what a movement looks like is the package's own test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvatarClip, AvatarExpression, AvatarPackage } from '../../avatar-package/types';
import type { MovingFace } from '../engine';

const CLIP_MS = 200;
const BLINK_EVERY = 5_000;

let clips: AvatarClip[];
let paints: string[];
let holding: 'loops' | 'all' | null;
let engine: typeof import('../engine');
let setting: typeof import('../setting');
let tellScreen: (root: Element, isIntersecting: boolean) => void;
let focused: boolean;
const roots: HTMLElement[] = [];

const drawings: AvatarPackage = {
  id: 'stand-in',
  ground: () => 'hsl(0 0% 50%)',
  sameFace: () => false,
  draw: () => '<svg />',
  blinkEvery: () => BLINK_EVERY,
  describe: () => null,
  play: (_nickname, _size, clip) => {
    clips.push(clip);
    const loop = clip.kind === 'loop' || (clip.kind === 'change' && clip.loop);
    return {
      ms: loop ? Infinity : CLIP_MS,
      paint: () => paints.push(clip.kind),
      changed: () => holding !== 'all' && !(loop && holding === 'loops'),
      workedFor: (t) => t,
    };
  },
};

function face(expression: AvatarExpression, over: Partial<MovingFace> = {}): MovingFace {
  return {
    package: drawings,
    nickname: 'Example Name',
    size: 28,
    expression,
    entrance: false,
    ...over,
  };
}

/** An avatar on the page and, unless told otherwise, on screen. */
function put(shown: MovingFace, onScreen = true): HTMLElement {
  const root = document.createElement('span');
  document.body.append(root);
  roots.push(root);
  engine.showAvatar(root, shown);
  if (onScreen) tellScreen(root, true);
  return root;
}

const isMoving = (root: HTMLElement) => root.querySelector('canvas') !== null;
const kinds = () => clips.map((clip) => clip.kind);

function setFocus(next: boolean): void {
  focused = next;
  window.dispatchEvent(new Event(next ? 'focus' : 'blur'));
}

let setReducedMotion: (next: boolean) => void;

function stubReducedMotion(): void {
  const query = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => query);
  setReducedMotion = (next) => {
    query.matches = next;
    query.dispatchEvent(new Event('change'));
  };
}

beforeEach(async () => {
  stubReducedMotion();
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
    ],
  });
  clips = [];
  paints = [];
  holding = null;
  focused = true;
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform: () => {},
    clearRect: () => {},
  } as unknown as null);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: unknown[]) => void) {
        tellScreen = (target, isIntersecting) => callback([{ target, isIntersecting }]);
      }
      observe() {}
      unobserve() {}
    }
  );
  vi.resetModules();
  engine = await import('../engine');
  setting = await import('../setting');
});

afterEach(() => {
  for (const root of roots.splice(0)) {
    engine.dropAvatar(root);
    root.remove();
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a change of state', () => {
  it('plays once over the still drawing, then takes itself away', () => {
    const root = put(face('idle'));
    engine.showAvatar(root, face('error'));
    expect(clips).toEqual([expect.objectContaining({ kind: 'change', from: 'idle', to: 'error' })]);
    expect(isMoving(root)).toBe(true);
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect(isMoving(root)).toBe(false);
    expect(root.dataset.avatarMotion).toBeUndefined();
  });

  it.each([
    ['is off screen', () => {}, false],
    ['is in a window nobody is using', () => setFocus(false), true],
    ['was told to stay still', () => setting.setAvatarMotion('off'), true],
    ['is on a computer that asks for less motion', () => setReducedMotion(true), true],
  ])('swaps at once when the avatar %s', (_why, arrange, onScreen) => {
    const root = put(face('idle'), onScreen);
    arrange();
    engine.showAvatar(root, face('error'));
    expect(clips).toEqual([]);
  });
});

describe('a working face', () => {
  it('loops only when it is big enough, and never more than eight at once', () => {
    const small = put(face('working', { size: 36 }));
    const big = Array.from({ length: 10 }, () => put(face('working', { size: 48 })));
    expect(isMoving(small)).toBe(false);
    expect(big.filter(isMoving)).toHaveLength(8);

    // One finishing hands its place on.
    engine.showAvatar(big[0]!, face('idle', { size: 48 }));
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect(big.slice(1).filter((root) => 'avatarLooping' in root.dataset)).toHaveLength(8);
  });

  it('takes a place that came free while it was still changing', () => {
    const looping = Array.from({ length: 8 }, () => put(face('working', { size: 48 })));
    const late = put(face('idle', { size: 48 }));
    engine.showAvatar(late, face('working', { size: 48 }));
    engine.dropAvatar(looping[0]!);
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect('avatarLooping' in late.dataset).toBe(true);
  });

  it('freezes while the window is behind another, and carries on after', () => {
    const root = put(face('working', { size: 48 }));
    vi.advanceTimersByTime(500);
    setFocus(false);
    vi.advanceTimersByTime(60_000);
    expect(isMoving(root)).toBe(true);
    setFocus(true);
    engine.showAvatar(root, face('idle', { size: 48 }));
    const change = clips.at(-1);
    expect(change).toMatchObject({ kind: 'change', from: 'working' });
    // The minute it was frozen for is not on its clock.
    expect(change?.kind === 'change' && change.workedFor).toBeLessThan(600);
  });
});

describe('a face that needs you', () => {
  it('nudges every twelve seconds, but not in the row that is open', () => {
    put(face('needs-you'));
    const open = document.createElement('a');
    open.setAttribute('aria-current', 'page');
    document.body.append(open);
    const inside = put(face('needs-you'));
    open.append(inside);

    vi.advanceTimersByTime(11_900);
    expect(clips).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(kinds()).toEqual(['nudge']);
    open.remove();
  });
});

describe('a face at rest', () => {
  it('draws nothing while a working face holds its pose, and wakes when it slides', () => {
    const root = put(face('working', { size: 96 }));
    vi.advanceTimersByTime(200);
    holding = 'loops';
    vi.advanceTimersByTime(100);
    paints = [];
    vi.advanceTimersByTime(1_000);
    expect(paints).toEqual([]);
    expect(isMoving(root)).toBe(true);
    // A second face changing while the first holds still plays its whole clip.
    const other = put(face('idle'));
    engine.showAvatar(other, face('error'));
    vi.advanceTimersByTime(CLIP_MS - 50);
    expect(isMoving(other)).toBe(true);
    expect(paints.length).toBeGreaterThan(5);
    vi.advanceTimersByTime(100);
    expect(isMoving(other)).toBe(false);
    paints = [];
    holding = null;
    vi.advanceTimersByTime(100);
    expect(paints.length).toBeGreaterThan(2);
  });

  it('leaves nothing running when a held face leaves the page', () => {
    const root = put(face('working', { size: 96 }));
    holding = 'loops';
    vi.advanceTimersByTime(500);
    expect(vi.getTimerCount()).toBe(1);
    engine.dropAvatar(root);
    vi.advanceTimersByTime(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends a short clip on time when its last moments hold still', () => {
    const root = put(face('idle'));
    engine.showAvatar(root, face('error'));
    vi.advanceTimersByTime(50);
    holding = 'all';
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect(isMoving(root)).toBe(false);
  });

  it('moves only for work under "While working"', () => {
    setting.setAvatarMotion('working');
    const root = put(face('idle', { size: 96, entrance: true }));
    engine.showAvatar(root, face('needs-you', { size: 96 }));
    vi.advanceTimersByTime(30_000);
    engine.showAvatar(root, face('error', { size: 96 }));
    expect(kinds()).toEqual([]);
    engine.showAvatar(root, face('working', { size: 96 }));
    expect(isMoving(root)).toBe(true);
    engine.showAvatar(root, face('idle', { size: 96 }));
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect(kinds()).toEqual(['change', 'change']);
    expect(isMoving(root)).toBe(false);
  });

  it('carries on when the person comes back into a mini app, which tells the page nothing', () => {
    const root = put(face('working', { size: 96 }));
    const app = document.createElement('iframe');
    document.body.append(app);
    roots.push(app);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(app);
    focused = false;
    vi.advanceTimersByTime(3_000);
    const paint = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    paint.mockClear();
    vi.advanceTimersByTime(3_000);
    expect(paint).not.toHaveBeenCalled();
    focused = true;
    vi.advanceTimersByTime(1_100);
    expect(paint).toHaveBeenCalled();
    expect(isMoving(root)).toBe(true);
  });

  it('blinks when it is big, and stops when only work may move', () => {
    put(face('idle', { size: 28 }));
    put(face('idle', { size: 96 }));
    vi.advanceTimersByTime(BLINK_EVERY + 50);
    expect(kinds()).toEqual(['blink']);
    setting.setAvatarMotion('working');
    vi.advanceTimersByTime(BLINK_EVERY * 3);
    expect(kinds()).toEqual(['blink']);
  });

  it('lets faces with different rhythms drift apart, though blinks share a beat', () => {
    const blinked: Record<string, number[]> = { 'Slow One': [], 'Slow Two': [] };
    const every: Record<string, number> = { 'Slow One': 8_100, 'Slow Two': 8_600 };
    const timed: AvatarPackage = {
      ...drawings,
      blinkEvery: (name) => every[name]!,
      play: (name, size, clip) => {
        blinked[name]!.push(Math.round(performance.now() / 1_000));
        return drawings.play(name, size, clip);
      },
    };
    for (const nickname of Object.keys(every)) {
      put(face('idle', { size: 96, nickname, package: timed }));
    }
    vi.advanceTimersByTime(60_000);
    const [one, two] = Object.values(blinked);
    expect(one!.length).toBeGreaterThan(5);
    expect(one![0]).toBe(two![0]);
    expect(one!.slice(4)).not.toEqual(two!.slice(4, one!.length));
  });

  it('makes an entrance once per agent in a session', () => {
    const first = put(face('idle', { entrance: true }));
    expect(kinds()).toEqual(['enter']);
    vi.advanceTimersByTime(CLIP_MS + 50);
    expect(isMoving(first)).toBe(false);
    put(face('idle', { entrance: true }));
    expect(kinds()).toEqual(['enter']);
  });
});
