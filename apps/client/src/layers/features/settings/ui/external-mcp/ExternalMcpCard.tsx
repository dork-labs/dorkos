import { appRoutes } from '@/layers/shared/lib';
import { useState, useCallback } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import type { ServerConfig } from '@dorkos/shared/types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  FieldCard,
  FieldCardContent,
  SettingRow,
  Switch,
} from '@/layers/shared/ui';
import { cn } from '@/layers/shared/lib';
import { useSettingsDeepLink, useTransport } from '@/layers/shared/model';
import { DuplicateToolWarning } from './DuplicateToolWarning';
import { EndpointRow } from './EndpointRow';
import { RateLimitSection } from './RateLimitSection';
import { SetupInstructions } from './SetupInstructions';
import { configKeys } from '@/layers/entities/config';

type McpConfig = NonNullable<ServerConfig['mcp']>;

interface ExternalMcpCardProps {
  mcp: McpConfig;
  /**
   * Whether local login is on (`ServerConfig.auth.enabled`). Needed to tell the
   * two `authSource === 'none'` causes apart: login-on with no personal API keys
   * minted yet (point at Settings → Login & security) vs the login-off degenerate
   * couldn't-generate-a-token state.
   */
  authEnabled: boolean;
  /**
   * Whether this install has an owner (`ServerConfig.auth.ownerEmail`). Programs
   * can be made once there is one, login on or off (DOR-5313).
   */
  ownerExists?: boolean;
}

/**
 * "Connect other apps to DorkOS" card for the ToolsTab — the inbound MCP surface
 * (DorkOS as an MCP server for outside clients).
 *
 * Provides a collapsible control surface for the inbound MCP endpoint: enable/disable
 * toggle, per-user API key guidance, rate limiting, per-client setup instructions, a
 * duplicate-tool collision warning, and a cross-link to the outbound direction (giving
 * an agent tools from other MCP servers, on that agent's own MCP servers page — plan D7).
 *
 * MCP clients authenticate with a personal API key (a program, DOR-5313), made
 * and revoked in Settings → Login & security → Programs, or via the `MCP_API_KEY`
 * environment override for headless deployments. This card no longer mints a single
 * global key — key lifecycle lives in the Login & security tab.
 */
export function ExternalMcpCard({ mcp, authEnabled, ownerExists = false }: ExternalMcpCardProps) {
  const transport = useTransport();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);

  const invalidateConfig = useCallback(
    () => queryClient.invalidateQueries({ queryKey: configKeys.all }),
    [queryClient]
  );

  const handleToggle = useCallback(
    async (enabled: boolean) => {
      await transport.updateConfig({ mcp: { enabled, rateLimit: mcp.rateLimit } });
      await invalidateConfig();
    },
    [transport, mcp.rateLimit, invalidateConfig]
  );

  const handleUpdateRateLimit = useCallback(
    async (patch: Partial<McpConfig['rateLimit']>) => {
      await transport.updateConfig({
        mcp: { enabled: mcp.enabled, rateLimit: { ...mcp.rateLimit, ...patch } },
      });
      await invalidateConfig();
    },
    [transport, mcp.enabled, mcp.rateLimit, invalidateConfig]
  );

  // The local token never rides GET /api/config (it would leak into caches and
  // any config read); it is fetched on demand via the POST reveal endpoint and
  // held only in component state.
  const [revealedToken, setRevealedToken] = useState<string | null>(null);

  const handleReveal = useCallback(async () => {
    const { localToken } = await transport.revealMcpLocalToken();
    setRevealedToken(localToken);
  }, [transport]);

  const handleRotate = useCallback(async () => {
    // The rotate response carries the fresh token — show it immediately so the
    // user can paste it into their clients without a second reveal step.
    const { localToken } = await transport.rotateMcpLocalToken();
    setRevealedToken(localToken);
    await invalidateConfig();
  }, [transport, invalidateConfig]);

  const statusBadge = mcp.enabled ? (
    mcp.authConfigured ? (
      <Badge variant="outline" tone="success">
        Enabled
      </Badge>
    ) : (
      <Badge variant="outline" tone="warning">
        Not protected
      </Badge>
    )
  ) : (
    <Badge variant="secondary">Disabled</Badge>
  );

  return (
    <FieldCard>
      <Collapsible open={expanded} onOpenChange={setExpanded}>
        {/* Header row — always visible */}
        <div className="flex items-center justify-between px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Connect other apps to DorkOS</p>
            <p className="text-muted-foreground text-xs">
              Lets Claude Code, Cursor and others use DorkOS tools
            </p>
          </div>
          <div className="flex items-center gap-2">
            {statusBadge}
            <Switch
              checked={mcp.enabled}
              onCheckedChange={handleToggle}
              aria-label="Toggle access for other apps"
            />
            <CollapsibleTrigger asChild>
              <button
                className="text-muted-foreground hover:text-foreground rounded-sm p-0.5 transition-colors duration-150"
                aria-label={`${expanded ? 'Collapse' : 'Expand'} MCP server settings`}
              >
                <ChevronDown
                  className={cn(
                    'size-3.5 transition-transform duration-150',
                    !expanded && '-rotate-90'
                  )}
                />
              </button>
            </CollapsibleTrigger>
          </div>
        </div>

        {/* Expanded content — sectioned with auto-dividers */}
        <CollapsibleContent>
          <FieldCardContent>
            <DuplicateToolWarning />
            <OutboundToolsCrossLink />
            <EndpointRow endpoint={mcp.endpoint} />
            <McpAuthRow
              authSource={mcp.authSource}
              authEnabled={authEnabled}
              ownerExists={ownerExists}
              revealedToken={revealedToken}
              onReveal={handleReveal}
              onRotate={handleRotate}
            />
            <RateLimitSection rateLimit={mcp.rateLimit} onUpdate={handleUpdateRateLimit} />
            <SetupInstructions endpoint={mcp.endpoint} apiKey={revealedToken} />
          </FieldCardContent>
        </CollapsibleContent>
      </Collapsible>
    </FieldCard>
  );
}

/**
 * Cross-link to the outbound MCP direction (plan D7): this card gives OTHER apps
 * tools FROM DorkOS; giving one of DorkOS's own agents tools FROM another MCP
 * server is the opposite direction, managed per agent in that agent's Toolkit
 * page (the profile's MCP servers), not here. Closes this dialog before navigating so
 * the Team page renders clean.
 */
function OutboundToolsCrossLink() {
  const navigate = useNavigate();
  const { close } = useSettingsDeepLink();

  return (
    <p className="text-muted-foreground text-xs leading-relaxed">
      To give an agent another server’s tools, open its profile.{' '}
      <Button
        variant="link"
        size="sm"
        className="h-auto p-0 text-xs"
        onClick={() => {
          close();
          void navigate({ ...appRoutes.team() });
        }}
      >
        Open the Team page
      </Button>
    </p>
  );
}

/** Authentication guidance for the MCP endpoint — reflects the active credential source. */
function McpAuthRow({
  authSource,
  authEnabled,
  ownerExists,
  revealedToken,
  onReveal,
  onRotate,
}: {
  authSource: McpConfig['authSource'];
  authEnabled: boolean;
  ownerExists: boolean;
  revealedToken: string | null;
  onReveal: () => Promise<void>;
  onRotate: () => Promise<void>;
}) {
  if (authSource === 'env') {
    return (
      <SettingRow
        label="Authentication"
        description="Protected by the MCP_API_KEY environment variable."
      >
        <Badge variant="outline">Environment variable</Badge>
      </SettingRow>
    );
  }

  if (authSource === 'local-token') {
    return (
      <LocalTokenAuthRow
        canMakeProgram={authEnabled || ownerExists}
        revealedToken={revealedToken}
        onReveal={onReveal}
        onRotate={onRotate}
      />
    );
  }

  // 'none' with login OFF is the degenerate couldn't-generate state. 'none' with
  // login ON just means no personal API key has been minted yet — that gets the
  // same guidance as 'user-keys' below, not a false "couldn't generate" alarm.
  if (authSource === 'none' && !authEnabled) {
    return (
      <SettingRow
        label="Authentication"
        description="Couldn’t make a token for other apps. Use a personal API key instead."
      >
        <Badge variant="outline" tone="warning">
          No key yet
        </Badge>
      </SettingRow>
    );
  }

  // 'user-keys', or login-on 'none' (no keys minted yet): personal API keys.
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <KeyRound className="text-muted-foreground size-3.5" />
        <p className="text-sm font-medium">Authentication</p>
      </div>
      <p className="text-muted-foreground text-xs">Other apps sign in with a personal API key.</p>
      <p className="text-muted-foreground text-xs">
        Make one in Settings → Login & security. Send it as a{' '}
        <code className="font-mono">Bearer</code> token.
      </p>
    </div>
  );
}

/**
 * Local-token authentication row (login-off mode): a Reveal action fetches the
 * per-instance token on demand (it never rides the config GET) and shows it in
 * a copyable field, plus a Rotate action guarded by a breaks-existing-clients
 * confirm. It also says where other devices get their key: Login & security,
 * whose programs need an owner first (QA S2), so with no owner it says to turn
 * on the password, which makes one.
 */
function LocalTokenAuthRow({
  canMakeProgram,
  revealedToken,
  onReveal,
  onRotate,
}: {
  canMakeProgram: boolean;
  revealedToken: string | null;
  onReveal: () => Promise<void>;
  onRotate: () => Promise<void>;
}) {
  const { setTab } = useSettingsDeepLink();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [isRevealing, setIsRevealing] = useState(false);

  async function handleReveal() {
    setIsRevealing(true);
    try {
      await onReveal();
    } catch (err) {
      toast.error('Couldn’t show the token.', {
        description: err instanceof Error ? err.message : 'Try again in a moment.',
      });
    } finally {
      setIsRevealing(false);
    }
  }

  async function handleConfirmRotate() {
    setIsRotating(true);
    try {
      await onRotate();
      setConfirmOpen(false);
    } catch (err) {
      toast.error('Couldn’t make a new token.', {
        description: err instanceof Error ? err.message : 'The old one still works.',
      });
    } finally {
      setIsRotating(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="text-muted-foreground size-3.5" />
          <p className="text-sm font-medium">Local MCP token</p>
        </div>
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm">
              Rotate
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Rotate the local MCP token?</AlertDialogTitle>
              <AlertDialogDescription>
                The old token stops working. Apps need the new one. This can’t be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={isRotating}
                onClick={(e) => {
                  // Keep the dialog open until the rotate call resolves so a
                  // failure can surface instead of silently closing.
                  e.preventDefault();
                  void handleConfirmRotate();
                }}
              >
                {isRotating ? 'Rotating…' : 'Rotate token'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <p className="text-muted-foreground text-xs">
        Paste it into your MCP client as a <code className="font-mono">Bearer</code> token.
      </p>
      <p className="text-muted-foreground text-xs">
        It guards tools that change things. Read-only checks work without it.
      </p>
      <p className="text-muted-foreground text-xs">
        Only apps on this computer can use it. Other devices need a personal API key.
      </p>
      <p className="text-xs">
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0 text-left text-xs whitespace-normal"
          onClick={() => setTab('security')}
        >
          {canMakeProgram
            ? 'Make one in Login & security → Programs.'
            : 'Turn on "Ask for a password" in Login & security, then make a program.'}
        </Button>
      </p>
      {revealedToken ? (
        <div className="flex items-center gap-1.5">
          <code className="bg-muted min-w-0 flex-1 truncate rounded-md px-3 py-2 font-mono text-xs">
            {revealedToken}
          </code>
          <CopyButton value={revealedToken} />
        </div>
      ) : (
        <Button variant="outline" size="sm" onClick={handleReveal} disabled={isRevealing}>
          {isRevealing ? 'Revealing…' : 'Reveal token'}
        </Button>
      )}
    </div>
  );
}
