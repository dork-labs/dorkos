/**
 * @vitest-environment jsdom
 *
 * The buddy branch of the disc (DOR-3065): off draws exactly what it always drew,
 * on swaps the face and keeps the state in words.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { setBlockBuddiesEnabled, useBlockBuddies } from '@/layers/shared/lib';
import { IdentityAvatar } from '../identity-avatar';

const NICKNAME = 'Example Name';

function disc(): HTMLElement {
  return screen.getByTestId('disc');
}

async function on(): Promise<void> {
  act(() => setBlockBuddiesEnabled(true));
  // The package arrives by dynamic import, once for the whole file.
  await waitFor(() =>
    expect(document.querySelector('[data-slot="avatar-view"] svg')).not.toBeNull()
  );
}

afterEach(() => {
  cleanup();
  act(() => setBlockBuddiesEnabled(false));
});

describe('with the experiment off', () => {
  it('draws the same markup with or without a nickname', () => {
    const { container: without } = render(
      <IdentityAvatar kind="agent" color="#336699" emoji="🦊" status="working" />
    );
    const { container: withNickname } = render(
      <IdentityAvatar
        kind="agent"
        color="#336699"
        emoji="🦊"
        status="working"
        nickname={NICKNAME}
      />
    );
    expect(withNickname.innerHTML).toBe(without.innerHTML);
    expect(withNickname.querySelector('[data-face]')?.getAttribute('data-face')).toBe('🦊');
  });
});

describe('with the experiment on', () => {
  it('draws the buddy in place of the emoji, the fill and the Bot badge', async () => {
    render(
      <IdentityAvatar
        data-testid="disc"
        kind="agent"
        color="#336699"
        emoji="🦊"
        nickname={NICKNAME}
      />
    );
    await on();
    expect(disc().getAttribute('data-face')).toBe('buddy');
    expect(disc().textContent).not.toContain('🦊');
    expect(disc().style.backgroundColor).toBe('');
    expect(disc().querySelector('[data-slot="identity-badge"]')).toBeNull();
    expect(disc().style.getPropertyValue('--identity-color')).toMatch(/^hsl\(/);
  });

  it('says the state in words and draws no corner dot', async () => {
    render(
      <IdentityAvatar
        data-testid="disc"
        kind="agent"
        color="#336699"
        emoji="🦊"
        nickname={NICKNAME}
        status="needs-you"
      />
    );
    await on();
    expect(disc().querySelector('[data-slot="identity-status-dot"]')).toBeNull();
    expect(disc().querySelector('.sr-only')?.textContent).toBeTruthy();
  });

  it('draws the small dot only where the surface asked for one, and only while working', async () => {
    const face = { kind: 'agent', color: '#336699', nickname: NICKNAME } as const;
    render(
      <>
        <IdentityAvatar data-testid="disc" {...face} status="working" buddyDot />
        <IdentityAvatar data-testid="no-dot" {...face} status="working" />
        <IdentityAvatar data-testid="still" {...face} status="needs-you" buddyDot />
      </>
    );
    await on();
    const dot = '[data-slot="identity-buddy-dot"]';
    expect(disc().querySelector(dot)).not.toBeNull();
    expect(screen.getByTestId('no-dot').querySelector(dot)).toBeNull();
    expect(screen.getByTestId('still').querySelector(dot)).toBeNull();
  });

  it('wraps every edge token in hsl(), or the whole shadow draws nothing', async () => {
    render(<IdentityAvatar data-testid="disc" kind="agent" color="#336699" nickname={NICKNAME} />);
    await on();
    cleanup();
    for (const status of ['idle', 'working', 'needs-you', 'error'] as const) {
      render(
        <IdentityAvatar
          data-testid="disc"
          kind="agent"
          color="#336699"
          nickname={NICKNAME}
          status={status}
        />
      );
      const edge = disc().querySelector('[data-slot="identity-buddy-edge"]')!.className;
      expect(edge).toContain('hsl(var(--background))');
      expect(edge).not.toMatch(/[_,]var\(--/);
      cleanup();
    }
  });

  it('keeps a photo, because a photo is a choice', async () => {
    render(<IdentityAvatar kind="agent" color="#336699" emoji="🦊" nickname={NICKNAME} />);
    await on();
    cleanup();
    render(
      <IdentityAvatar
        data-testid="disc"
        kind="agent"
        color="#336699"
        emoji="🦊"
        nickname={NICKNAME}
        imageUrl="/photo.png"
      />
    );
    expect(disc().getAttribute('data-face')).toBe('photo');
  });

  it('leaves people alone, and an agent whose nickname is not written yet', async () => {
    render(<IdentityAvatar kind="agent" color="#336699" emoji="🦊" nickname={NICKNAME} />);
    await on();
    render(<IdentityAvatar data-testid="disc" kind="human" color="#336699" nickname={NICKNAME} />);
    expect(disc().getAttribute('data-face')).not.toBe('buddy');
    cleanup();
    render(<IdentityAvatar data-testid="disc" kind="agent" color="#336699" emoji="🦊" />);
    expect(disc().getAttribute('data-face')).toBe('🦊');
  });
});

describe('the colour around a face', () => {
  function Around({ imageUrl }: { imageUrl?: string }) {
    const face = { nickname: NICKNAME, imageUrl };
    return <span data-testid="around">{useBlockBuddies().color(face, '#336699')}</span>;
  }

  it('is the buddy’s own while one is drawn, and the agent’s for a photo or with it off', async () => {
    const { rerender } = render(
      <>
        <IdentityAvatar data-testid="disc" kind="agent" color="#336699" nickname={NICKNAME} />
        <Around />
      </>
    );
    const around = () => screen.getByTestId('around').textContent;
    expect(around()).toBe('#336699');
    await on();
    expect(around()).toBe(disc().style.getPropertyValue('--identity-color'));
    rerender(<Around imageUrl="/photo.png" />);
    expect(around()).toBe('#336699');
  });
});
