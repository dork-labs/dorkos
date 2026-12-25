/**
 * Why a card asks, when outside text is what made it ask (spec `fewer-asks` §8.4): one line, in
 * plain words, once, and only on a card outside text caused.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import {
  OUTSIDE_WORDS_SUMMARY_NOTE,
  type ApprovalMarkReason,
} from '@dorkos/shared/approval-schemas';
import { buildApproval, installApprovalCardSuite, renderCard } from './ApprovalCard.fixtures';

installApprovalCardSuite();

/** The one reason line on the page, or `null`. */
const line = (container: HTMLElement) => {
  const lines = container.querySelectorAll('[data-slot="approval-mark-reason"]');
  expect(lines.length).toBeLessThanOrEqual(1);
  return lines[0]?.textContent ?? null;
};
const reads = (list: object[], more = 0) =>
  ({ kind: 'reads', reads: list, more }) as ApprovalMarkReason;
const LINEAR = { kind: 'app', app: 'Linear' };
const SITE = { kind: 'website', host: 'example.com' };

describe('why a card asks', () => {
  it.each<[ApprovalMarkReason, string]>([
    [reads([LINEAR]), 'Asking because scout read your Linear account.'],
    [
      reads([{ kind: 'code-host', host: 'github.com', repo: 'acme/app' }]),
      'Asking because scout read github.com/acme/app.',
    ],
    [
      reads([{ kind: 'mcp-server', server: 'docs' }]),
      'Asking because scout read the docs MCP server.',
    ],
    [reads([{ kind: 'app' }]), 'Asking because scout read a connected app.'],
    [
      reads([LINEAR, { kind: 'folder' }]),
      'Asking because scout read Linear and a folder on this computer.',
    ],
    [
      reads([LINEAR, SITE, { kind: 'memory' }], 1),
      'Asking because scout read Linear, example.com and 2 more.',
    ],
    // With the names taken out, places of one kind are counted, never said twice.
    [reads([{ kind: 'app' }, { kind: 'app' }]), 'Asking because scout read 2 connected apps.'],
    [
      reads([{ kind: 'app' }, { kind: 'website' }, { kind: 'app' }], 1),
      'Asking because scout read 2 connected apps, a website and 1 more.',
    ],
    [{ kind: 'other-chat' }, 'Asking because another of scout’s chats read outside text.'],
    [{ kind: 'outside-start' }, 'Asking because someone outside your team started this.'],
    [{ kind: 'unknown' }, 'Asking because DorkOS can’t tell what scout read.'],
    [{ kind: 'other' }, 'Asking because this one needs your yes.'],
    [
      { kind: 'team-write', why: 'unplaced-chain' },
      'Asking because DorkOS can’t tell who started this work.',
    ],
    [
      { kind: 'team-write', why: 'sync-unknown' },
      'Asking because DorkOS can’t tell whether this issue is synced to another app.',
    ],
  ])('says %j as one line', (markReason, said) => {
    const card = buildApproval({ markReason, requestedBy: '/agents/scout', hasAgentPath: true });
    expect(line(renderCard(card).container)).toBe(said);
  });

  it('calls it "this agent" when the card names no agent', () => {
    const card = buildApproval({
      markReason: reads([SITE]),
      requestedBy: 'Marketplace confirmation',
      hasAgentPath: false,
    });
    expect(line(renderCard(card).container)).toBe('Asking because this agent read example.com.');
  });

  it('says nothing on a card outside text didn’t cause', () => {
    expect(line(renderCard(buildApproval()).container)).toBeNull();
  });

  it('says it once on a connected-app card and on a package card', () => {
    const { container, unmount } = renderCard(
      buildApproval({
        markReason: reads([LINEAR]),
        serviceAction: {
          serviceId: 'gmail',
          serviceName: 'Gmail',
          accountLabel: 'work',
          actionName: 'Send email',
          details: [],
          keptCardBecause: 'outside-words',
        },
      })
    );
    expect(line(container)).toMatch(/read your Linear account\.$/);
    expect(container.textContent).not.toMatch(/words from outside/);
    unmount();

    const summary = `${OUTSIDE_WORDS_SUMMARY_NOTE}Create "notes"`;
    const packageCard = renderCard(buildApproval({ markReason: reads([LINEAR]), summary }));
    expect(line(packageCard.container)).not.toBeNull();
    expect(packageCard.container.textContent).not.toMatch(/words from outside/);
    expect(screen.getByText('Create "notes"')).toBeInTheDocument();
  });

  it('fills in the names on a chat’s card from the person’s own list', async () => {
    const inChat = buildApproval({ markReason: reads([{ kind: 'app' }]) });
    const listed = { ...inChat, markReason: reads([LINEAR]) };
    renderCard(inChat, { listPendingApprovals: async () => ({ approvals: [listed] }) }, true);
    expect(await screen.findByText(/your Linear account/)).toBeInTheDocument();
  });
});
