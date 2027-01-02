// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AlwaysAllowChoice } from '../ui/AlwaysAllowChoice';

afterEach(cleanup);

describe('what the whole-server pick covers', () => {
  const choice = (adds: string[]) => (
    <AlwaysAllowChoice
      toolLabel="Create Issue"
      server="made_up"
      serverLabel="Made Up"
      scope="project"
      adds={adds}
      onConfirm={vi.fn()}
      onBack={vi.fn()}
    />
  );
  const pickServer = () =>
    fireEvent.click(screen.getByRole('radio', { name: /^Every tool from “Made Up”/ }));

  it('adds only the exact rule when the option already says it', () => {
    render(choice(['mcp__made_up']));
    expect(screen.queryByText('mcp__made_up')).toBeNull();
    pickServer();
    expect(screen.getByText('mcp__made_up')).toBeInTheDocument();
    expect(screen.getAllByText(/^Every tool from “Made Up”/)).toHaveLength(1);
  });

  it('lists every rule when there is more than the option says', () => {
    render(choice(['mcp__made_up', 'Bash']));
    pickServer();
    expect(screen.getByText('Always allow, in this project, covers:')).toBeInTheDocument();
    expect(screen.getByText('mcp__made_up')).toBeInTheDocument();
    expect(screen.getByText('Any command')).toBeInTheDocument();
  });
});
