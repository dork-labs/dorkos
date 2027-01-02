import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { AlwaysAllowBreadth, AlwaysAllowScope } from '@dorkos/shared/types';
import { cn } from '@/layers/shared/lib';
import { Button } from '@/layers/shared/ui';
import { alwaysAllowLines, everyToolFrom } from '../lib/always-allow-lines';
import { alwaysAllowScopeLabel } from '../lib/always-allow-scope-label';
import { WRAPPING_ACTION_CLASS } from '../lib/wrapping-action';
import { AlwaysAllowAdds, AlwaysAllowRule } from './AlwaysAllowAdds';

/** The confirm button once the whole server is picked; the radio names the server. */
const EVERY_TOOL_BUTTON = 'Always allow every tool';

interface AlwaysAllowChoiceProps {
  /** The tool on the card, as a person reads it. */
  toolLabel: string;
  /** The server part of `mcp__<server>__<tool>`. */
  server: string;
  /** The tool's server, as a person reads it. */
  serverLabel: string;
  /** How far the grant reaches, when the server named it. */
  scope?: AlwaysAllowScope;
  /** Who is asking, when the card knows; never a placeholder (DOR-4117). */
  agentLabel?: string;
  /** What the whole-server pick adds, listed while it is picked. */
  adds?: readonly string[];
  disabled?: boolean;
  /** Send the pick. */
  onConfirm: (breadth: AlwaysAllowBreadth) => void;
  /** Put the action row back. */
  onBack: () => void;
}

/**
 * The in-place step "Always allow…" opens on an MCP tool's card when the
 * runtime offered its whole server (DOR-4101). The one tool is picked by
 * default, since the server rule also covers tools the server adds later.
 *
 * Keys stay inside it: Enter confirms the pick and Esc goes back, never the
 * card's own Allow or Don't allow.
 */
export function AlwaysAllowChoice({
  toolLabel,
  server,
  serverLabel,
  scope,
  agentLabel,
  adds,
  disabled,
  onConfirm,
  onBack,
}: AlwaysAllowChoiceProps) {
  const name = useId();
  const scopeLabel = alwaysAllowScopeLabel(scope);
  const [breadth, setBreadth] = useState<AlwaysAllowBreadth>('tool');
  const checkedRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    checkedRef.current?.focus();
  }, []);

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Tab') return;
    // The card's shortcuts listen above this; none of them may answer from here.
    e.stopPropagation();
    // The held Enter that opened this step doesn't confirm it.
    if (e.key === 'Enter' && e.repeat) e.preventDefault();
    else if (e.key === 'Escape') {
      e.preventDefault();
      onBack();
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault();
      onConfirm(breadth);
    }
  }

  const options: { value: AlwaysAllowBreadth; label: string; line: string }[] = [
    {
      value: 'tool',
      label: `Just ${toolLabel}`,
      line: `${agentLabel ?? 'It'} still asks before other ${serverLabel} tools.`,
    },
    {
      value: 'server',
      label: everyToolFrom(server),
      line: `${agentLabel ?? 'It'} won’t ask again for anything ${serverLabel} can do.`,
    },
  ];

  // One rule the picked option already says in full: only the rule itself is added.
  const picked = breadth === 'server' ? alwaysAllowLines(adds ?? [], scope) : [];
  const saidAbove = picked.length === 1 && picked[0]!.words?.join() === everyToolFrom(server);

  return (
    // A fieldset's default min-inline-size is min-content, which let one long
    // line widen the whole card (DOR-4247); min-w-0 holds it to the card's width.
    <fieldset data-slot="always-allow-choice" className="min-w-0 space-y-2">
      <legend className="mb-1 text-xs font-medium">
        {scopeLabel ? `Always allow, in ${scopeLabel}` : 'Always allow'}
      </legend>
      {options.map((option) => (
        <div
          key={option.value}
          className={cn(
            'flex items-start gap-2 rounded p-1.5',
            'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-2'
          )}
        >
          <input
            ref={option.value === breadth ? checkedRef : undefined}
            id={`${name}-${option.value}`}
            type="radio"
            name={name}
            value={option.value}
            checked={breadth === option.value}
            onChange={() => setBreadth(option.value)}
            disabled={disabled}
            aria-describedby={`${name}-${option.value}-line`}
            onKeyDown={onKeyDown}
            className="mt-0.5 focus-visible:outline-none"
          />
          {/* min-w-0 lets the column shrink inside the row, so a long server
              name and its helper line wrap rather than push the card wide (DOR-4247). */}
          <span data-slot="always-allow-choice-text" className="min-w-0 [overflow-wrap:anywhere]">
            <label htmlFor={`${name}-${option.value}`} className="block cursor-pointer text-xs">
              {option.label}
            </label>
            <span
              id={`${name}-${option.value}-line`}
              className="text-muted-foreground text-2xs block"
            >
              {option.line}
              {saidAbove && option.value === 'server' && <AlwaysAllowRule rule={picked[0]!.rule} />}
            </span>
          </span>
        </div>
      ))}
      {breadth === 'server' && adds && !saidAbove && <AlwaysAllowAdds adds={adds} scope={scope} />}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          size="sm"
          onClick={() => onConfirm(breadth)}
          onKeyDown={onKeyDown}
          disabled={disabled}
          className={WRAPPING_ACTION_CLASS}
        >
          <ShieldCheck className="size-(--size-icon-xs)" />
          {/* The radio above already names the server, so the button doesn't (DOR-4247). */}
          {breadth === 'tool' ? `Always allow ${toolLabel}` : EVERY_TOOL_BUTTON}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={onBack}
          onKeyDown={onKeyDown}
          disabled={disabled}
          className={WRAPPING_ACTION_CLASS}
        >
          Back
        </Button>
      </div>
    </fieldset>
  );
}
