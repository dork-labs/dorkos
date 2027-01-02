/**
 * One row: the face it draws when an agent resolves, the icon it falls back
 * to, and the tone rule that decides between them.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { NotificationDTO } from '@dorkos/shared/notification-schemas';
import type { AgentVisualSource } from '@/layers/entities/agent';
const navigate = vi.hoisted(() => vi.fn());

vi.mock('@/layers/shared/model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/layers/shared/model')>()),
  useSafeNavigate: () => navigate,
}));

import { InboxRow, INBOX_STAGGER_LIMIT, staggerItem, staggerVariantsFor } from '../ui/InboxRow';

/** Build a notification, overriding only what a test cares about. */
function build(overrides: Partial<NotificationDTO> = {}): NotificationDTO {
  return {
    id: '01JZR0000000000000000001',
    kind: 'turn.completed',
    tier: 'notable',
    subject: { type: 'session', id: 'ses-1' },
    sessionId: 'ses-1',
    agentId: 'alpha',
    title: 'alpha finished',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

const AGENT: AgentVisualSource = { id: 'alpha', color: '#6366f1', icon: '🐙' };

it('keeps a creation notice’s mode and warning visible beside a long truncated name', () => {
  const title = 'Scout made a schedule: The very long nightly report for every made-up project';
  const body =
    'Runs as: Accept edits\nEdits files without asking.\nSome commands run on their own. Others are refused, because nobody’s there to approve them.';
  render(
    <InboxRow
      notification={build({
        kind: 'schedule.armed_by_agent',
        subject: { type: 'task', id: 'nightly' },
        title,
        body,
        actions: [
          { id: 'pause', label: 'Pause', style: 'neutral' },
          { id: 'open', label: 'Open', style: 'primary' },
        ],
      })}
      onOpen={() => {}}
    />
  );
  expect(screen.getByText(title)).toHaveAttribute('title', title);
  const content = document.querySelector('[data-slot="inbox-row-body"]');
  expect(content).toHaveTextContent('Runs as: Accept edits');
  expect(content).not.toHaveClass('truncate');
  expect(content).not.toHaveClass('line-clamp-2');
});

afterEach(() => {
  cleanup();
});

it('reads what a saved key costs in full, and calmly', () => {
  const title = 'Claude chats now use your API key, billed per use.';
  render(
    <InboxRow
      notification={build({
        kind: 'signin.required',
        tier: 'blocking',
        subject: { type: 'system', id: 'claude-code' },
        outcome: 'cleared',
        clearedBy: 'key',
        title,
      })}
      onOpen={() => {}}
    />
  );
  expect(screen.getByText(title)).toHaveClass('break-words');
  expect(screen.getByText(title)).not.toHaveClass('truncate');
  expect(document.querySelector('[data-slot="inbox-row-glyph"] svg')).toHaveClass(
    'text-muted-foreground'
  );
});

describe('InboxRow meta line', () => {
  it('names the files a secret-files notice lists, in full on hover', () => {
    const meta = '.env · apps/web/.env.local · +2 more';
    render(
      <InboxRow
        notification={build({ kind: 'agent.secret_files', meta, body: 'Move them yourself.' })}
        onOpen={() => {}}
      />
    );
    expect(screen.getByText(meta)).toHaveAttribute('title', meta);
  });

  it('gives a secret-files notice’s body two lines on a phone and one above', () => {
    render(
      <InboxRow
        notification={build({ kind: 'agent.secret_files', body: 'Move them yourself.' })}
        onOpen={() => {}}
      />
    );
    expect(screen.getByText('Move them yourself.')).toHaveClass('line-clamp-2', 'sm:truncate');
  });

  it('gives a too-long folder rules notice’s body two lines on a phone too (DOR-4455)', () => {
    render(
      <InboxRow
        notification={build({ kind: 'agent.folder_rules_too_long', body: 'Shorten the list.' })}
        onOpen={() => {}}
      />
    );
    expect(screen.getByText('Shorten the list.')).toHaveClass('line-clamp-2', 'sm:truncate');
  });

  it('draws no meta line when the notice has none', () => {
    render(<InboxRow notification={build()} onOpen={() => {}} />);
    expect(document.querySelector('.font-mono')).not.toBeInTheDocument();
  });
});

describe('InboxRow faces', () => {
  it('draws the kind glyph when the caller never resolved an agent', () => {
    render(<InboxRow notification={build()} onOpen={() => {}} />);

    expect(document.querySelector('[data-slot="identity-avatar"]')).not.toBeInTheDocument();
  });

  it('draws the kind glyph when the caller looked and the roster does not know the id', () => {
    render(<InboxRow notification={build()} agent={null} onOpen={() => {}} />);

    expect(document.querySelector('[data-slot="identity-avatar"]')).not.toBeInTheDocument();
  });

  it('draws the agent face when the agent resolved, on a neutral-tone row', () => {
    render(
      <InboxRow
        notification={build({ kind: 'run.completed', tier: 'quiet' })}
        agent={AGENT}
        onOpen={() => {}}
      />
    );

    expect(document.querySelector('[data-slot="identity-avatar"]')).toBeInTheDocument();
  });

  it('still draws a face on a warning-tone row — most ordinary activity IS warning tone', () => {
    // turn.completed defaults to tier: notable, which is the warning tone —
    // this is the common case, not an edge case, and it must not be treated
    // like an error.
    render(
      <InboxRow
        notification={build({ kind: 'turn.completed', tier: 'notable' })}
        agent={AGENT}
        onOpen={() => {}}
      />
    );

    expect(document.querySelector('[data-slot="identity-avatar"]')).toBeInTheDocument();
  });

  it('keeps the coloured kind glyph on an error-tone row even with a resolved agent', () => {
    render(
      <InboxRow
        notification={build({ kind: 'session.error', tier: 'blocking' })}
        agent={AGENT}
        onOpen={() => {}}
      />
    );

    expect(document.querySelector('[data-slot="identity-avatar"]')).not.toBeInTheDocument();
  });

  it('keeps the glyph on a failed run even though the tier alone reads as warning', () => {
    render(
      <InboxRow
        notification={build({ kind: 'run.completed', tier: 'notable' })}
        agent={AGENT}
        onOpen={() => {}}
      />
    );

    expect(document.querySelector('[data-slot="identity-avatar"]')).not.toBeInTheDocument();
  });
});

describe('InboxRow glyph slot', () => {
  it('wraps both the icon and the face in a fixed-width slot, so the title column does not jitter', () => {
    const { rerender } = render(<InboxRow notification={build()} onOpen={() => {}} />);
    const iconSlot = document.querySelector('[data-slot="inbox-row-glyph"]');
    expect(iconSlot).toHaveClass('size-[18px]');

    rerender(
      <InboxRow
        notification={build({ kind: 'run.completed', tier: 'quiet' })}
        agent={AGENT}
        onOpen={() => {}}
      />
    );
    const faceSlot = document.querySelector('[data-slot="inbox-row-glyph"]');
    expect(faceSlot).toHaveClass('size-[18px]');
  });
});

describe('InboxRow non-interactive rendering', () => {
  it('draws as a button when it can open somewhere', () => {
    render(<InboxRow notification={build()} onOpen={() => {}} />);

    expect(screen.getByRole('button')).toBeInTheDocument();
  });

  it('draws as plain text with no onOpen — the digest/showcase branch', () => {
    render(<InboxRow notification={build()} />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    const row = document.querySelector('[data-slot="inbox-row"]');
    expect(row).not.toBeNull();
    expect(row?.tagName).toBe('DIV');
  });
});

describe('staggerVariantsFor', () => {
  it('gives the entrance to the first eight rows', () => {
    expect(staggerVariantsFor(0)).toBe(staggerItem);
    expect(staggerVariantsFor(INBOX_STAGGER_LIMIT - 1)).toBe(staggerItem);
  });

  it('drops the entrance past the cap, so a long Inbox does not read as latency', () => {
    expect(staggerVariantsFor(INBOX_STAGGER_LIMIT)).toBeUndefined();
    expect(staggerVariantsFor(59)).toBeUndefined();
  });

  it('keeps the entrance where there is no list position — a group member, a showcase', () => {
    expect(staggerVariantsFor(undefined)).toBe(staggerItem);
  });
});

describe('InboxRow: a failing schedule’s Open schedule (DOR-3123)', () => {
  const failing = build({
    kind: 'run.completed',
    tier: 'notable',
    subject: { type: 'run', id: 'run-1' },
    title: 'Nightly backup needs attention',
    actions: [{ id: 'open-schedule', label: 'Open schedule', style: 'primary' }],
  });

  it('opens the exact schedule carried by a refusal notice', () => {
    navigate.mockClear();
    render(
      <InboxRow
        notification={{ ...failing, subject: { type: 'task', id: 'sample-schedule' } }}
        onOpen={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open schedule' }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { schedule: 'sample-schedule' } })
    );
  });

  it('draws Open schedule beside a row that offers it, and never a raise', () => {
    render(<InboxRow notification={failing} onOpen={() => {}} />);

    expect(screen.getByRole('button', { name: 'Open schedule' })).toBeInTheDocument();
    expect(screen.queryByText(/Full autonomy|Allow|Raise/)).toBeNull();
  });

  it('opens the Schedules page filtered to the failing ones', () => {
    navigate.mockClear();
    render(<InboxRow notification={failing} onOpen={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open schedule' }));
    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: { health: 'failing' } })
    );
  });

  it('gives the reason two lines and the action its own full-width line on a phone', () => {
    render(<InboxRow notification={{ ...failing, body: 'Bash was refused.' }} onOpen={() => {}} />);

    expect(screen.getByText('Bash was refused.')).toHaveClass('line-clamp-2', 'sm:truncate');
    expect(screen.getByRole('button', { name: 'Open schedule' })).toHaveClass(
      'h-11',
      'w-full',
      'sm:w-auto'
    );
  });

  it.each(['had a command refused', 'was refused sample: search'])(
    'keeps %s visible while only a long schedule name truncates',
    (result) => {
      const name = 'Nightly sample report for every imaginary project on the sample team';
      const { container } = render(
        <InboxRow
          notification={{
            ...failing,
            mark: 'refused',
            title: `${name} ${result}`,
            body: 'Open the schedule. Change its task so it skips that command, or review its mode.',
          }}
          onOpen={() => {}}
        />
      );
      expect(container.querySelector('[data-slot="refusal-schedule-name"]')).toHaveClass(
        'truncate'
      );
      expect(container.querySelector('[data-slot="refusal-result"]')).toHaveTextContent(result);
      expect(container.querySelector('[data-slot="refusal-result"]')).not.toHaveClass('truncate');
      expect(container.querySelector('[data-slot="inbox-row-body"]')).toHaveClass(
        'whitespace-pre-line'
      );
      expect(container.querySelector('[data-slot="inbox-row-body"]')).not.toHaveClass(
        'line-clamp-2',
        'sm:truncate'
      );
    }
  );

  it('draws the Schedules row’s marks, never a red tick', () => {
    const { container } = render(
      <InboxRow notification={{ ...failing, mark: 'refused' }} onOpen={() => {}} />
    );
    expect(container.querySelector('[data-slot="inbox-row-glyph"] .lucide-lock')).not.toBeNull();
    expect(
      container.querySelector('[data-slot="inbox-row-glyph"] .lucide-circle-check')
    ).toBeNull();
    cleanup();

    const crossed = render(
      <InboxRow notification={{ ...failing, mark: 'failed' }} onOpen={() => {}} />
    );
    expect(
      crossed.container.querySelector(
        '[data-slot="inbox-row-glyph"] [class*="lucide-circle-x"], [data-slot="inbox-row-glyph"] .lucide-x-circle'
      )
    ).not.toBeNull();
  });

  it('leaves every other row on one line', () => {
    render(<InboxRow notification={build({ body: 'alpha said hi' })} onOpen={() => {}} />);

    expect(screen.getByText('alpha said hi')).toHaveClass('truncate');
    expect(screen.getByText('alpha said hi')).not.toHaveClass('line-clamp-2');
  });

  it('draws nothing extra on a row that only pictures the notice, or offers no action', () => {
    render(<InboxRow notification={failing} />);
    expect(screen.queryByRole('button', { name: 'Open schedule' })).toBeNull();
    cleanup();

    render(<InboxRow notification={build({ kind: 'run.completed' })} onOpen={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Open schedule' })).toBeNull();
  });
});

it('reads an undelivered report title in full and opens its spin-off chat (DOR-3561)', () => {
  navigate.mockClear();
  const title = "A report from Weekly invoice cleanup for the north region didn't arrive";
  render(
    <InboxRow
      notification={build({
        kind: 'report.undelivered',
        subject: { type: 'session', id: 'demo-spin-off' },
        title,
        body: 'It never reached the chat that started it. Open the chat to read it.',
        actions: [{ id: 'open-chat', label: 'Open chat', style: 'primary' }],
      })}
      onOpen={() => {}}
    />
  );

  const shown = document.querySelector('[data-slot="inbox-row-title"]');
  expect(shown).toHaveTextContent(title);
  expect(shown).not.toHaveClass('truncate');
  expect(shown).not.toHaveClass('line-clamp-2');

  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ search: { session: 'demo-spin-off' } })
  );
});

it('reads a new-tool notice in full: which server added a tool, and who uses it (DOR-4118)', () => {
  const title =
    'notion-demo-shared-workspaces-for-a-team added a tool. Atlas, the quarterly planning researcher can use it without asking.';
  const body = 'It allows every notion-demo-shared-workspaces-for-a-team tool, including new ones.';
  render(
    <InboxRow
      notification={build({
        kind: 'mcp-server.tool_added',
        subject: { type: 'system', id: 'mcp-server:notion-demo-shared-workspaces-for-a-team' },
        title,
        body,
        actions: [{ id: 'open', label: 'Review', style: 'primary' }],
      })}
      onOpen={() => {}}
    />
  );
  const shown = document.querySelector('[data-slot="inbox-row-title"]');
  expect(shown).toHaveTextContent(title);
  expect(shown).not.toHaveClass('truncate');
  expect(shown).not.toHaveClass('line-clamp-2');
  const content = document.querySelector('[data-slot="inbox-row-body"]');
  expect(content).toHaveTextContent(body);
  expect(content).not.toHaveClass('truncate');
});

it('reads a reserved-name notice in full, with the name as plain text (DOR-4262)', () => {
  const name = '**bold**<img src=x onerror=alert(1)>';
  const title = `${name} stopped reaching your agents.`;
  const body = 'Its name is now reserved for DorkOS. Rename it to fix this.';
  render(
    <InboxRow
      notification={build({
        kind: 'mcp-server.reserved_name',
        subject: { type: 'system', id: `mcp-server:${name}` },
        title,
        body,
        actions: [{ id: 'open', label: 'Review', style: 'primary' }],
      })}
      onOpen={() => {}}
    />
  );
  const shown = document.querySelector('[data-slot="inbox-row-title"]');
  expect(shown).toHaveTextContent(title);
  expect(shown).not.toHaveClass('truncate');
  expect(shown).not.toHaveClass('line-clamp-2');
  expect(shown!.querySelector('img, strong, b, a')).toBeNull();
  expect(document.querySelector('[data-slot="inbox-row-body"]')).toHaveTextContent(body);
});

it('shows the write-upgrade notice in full and opens the affected account', async () => {
  const onOpen = vi.fn();
  const title = 'Linear access changed to Read';
  const body =
    'Linear now allows changes. Your agents stay on Read until you choose Read and write.';
  render(
    <InboxRow
      notification={build({
        kind: 'connector.write_available',
        subject: { type: 'system', id: 'work-linear' },
        title,
        body,
      })}
      onOpen={onOpen}
    />
  );
  const shown = document.querySelector('[data-slot="inbox-row-title"]');
  expect(shown).toHaveTextContent(title);
  expect(shown).not.toHaveClass('truncate');
  expect(document.querySelector('[data-slot="inbox-row-body"]')).toHaveTextContent(body);
  fireEvent.click(shown!);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it('reads the held agents’ notice in full, one folder a line, every space kept (DOR-5632)', () => {
  // Two folders that differ only in spacing, one with a trailing space.
  const body = [
    'Nothing was picked for you. Ask for help before you change either folder.',
    '/Users/demo/agents/x  y',
    '/Users/demo/agents/x y ',
  ].join('\n');
  render(
    <InboxRow
      notification={build({
        kind: 'install.id_missing',
        subject: { type: 'system', id: 'install-id' },
        title: 'Two records claim one agent’s id, so both agents keep only default settings.',
        body,
      })}
    />
  );
  const shown = document.querySelector('[data-slot="inbox-row-body"]');
  expect(shown!.textContent).toContain(body);
  expect(shown).toHaveClass('whitespace-pre-wrap');
  expect(shown).not.toHaveClass('whitespace-pre-line');
  expect(shown).not.toHaveClass('truncate');
});
