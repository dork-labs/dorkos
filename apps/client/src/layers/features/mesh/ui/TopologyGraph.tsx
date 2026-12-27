/**
 * Renders the mesh network topology as an interactive React Flow graph.
 *
 * Agents are grouped inside namespace containers using ELK compound layout.
 * When Relay is enabled, adapter nodes appear on the left with binding edges
 * connecting them to agent nodes on the right.
 *
 * @module features/mesh/ui/TopologyGraph
 */
import { useMemo, useEffect, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  MiniMap,
  Controls,
  type NodeTypes,
  type EdgeTypes,
} from '@xyflow/react';
import { Globe, RotateCcw } from 'lucide-react';
import { AgentNode } from './AgentNode';
import { AdapterNode } from './AdapterNode';
import { BindingEdge } from './BindingEdge';
import { NamespaceGroupNode } from './NamespaceGroupNode';
import { CrossNamespaceEdge } from './CrossNamespaceEdge';
import { DenyEdge } from './DenyEdge';
import { TopologyLegend } from './TopologyLegend';
import { OpenMeshNote } from './OpenMeshNote';
import { useTopologyHandlers } from './use-topology-handlers';
import { applyElkLayout } from '../lib/elk-layout';
import { buildTopologyElements } from '../lib/build-topology-elements';
import { useRelayFlowSubscription } from '../model/use-relay-flow-subscription';
import { useRelayFlowStore } from '../model/relay-flow-store';
import { useTopology } from '@/layers/entities/mesh';
import {
  BindingDialog,
  useBindings,
  useCreateBinding,
  useDeleteBinding,
} from '@/layers/entities/binding';
import { useRelayAdapters, useRelayEnabled } from '@/layers/entities/relay';
import { cn, useLatest, useRenderSlot } from '@/layers/shared/lib';
import { useIsMobile, useMediaQuery, useResolvedTheme } from '@/layers/shared/model';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  buttonVariants,
  EmptyState,
  QueryErrorState,
  Spinner,
} from '@/layers/shared/ui';
import './topology-graph.css';

const NODE_TYPES: NodeTypes = {
  agent: AgentNode,
  adapter: AdapterNode,
  'namespace-group': NamespaceGroupNode,
};

const EDGE_TYPES: EdgeTypes = {
  binding: BindingEdge,
  'cross-namespace': CrossNamespaceEdge,
  'cross-namespace-deny': DenyEdge,
};

interface TopologyGraphProps {
  /** Called with the agent ID and project path when a node is clicked. */
  onSelectAgent?: (agentId: string, projectPath: string) => void;
  /** Called when the View profile action is triggered from the NodeToolbar. */
  onViewProfile?: (agentId: string, projectPath: string) => void;
  /** Called to switch to the Discovery tab from the empty state. */
  onGoToDiscovery?: () => void;
  /** Called when the Chat action is triggered from the NodeToolbar. */
  onOpenChat?: (projectPath: string) => void;
  /** Called when the ghost adapter placeholder is clicked (opens adapter catalog). */
  onOpenAdapterCatalog?: () => void;
}

/**
 * Wraps TopologyGraphInner in a ReactFlowProvider so child hooks
 * (useReactFlow, fly-to selection) have access to the flow context.
 */
export function TopologyGraph(props: TopologyGraphProps) {
  return (
    <ReactFlowProvider>
      <TopologyGraphInner {...props} />
    </ReactFlowProvider>
  );
}

function TopologyGraphInner({
  onSelectAgent,
  onViewProfile,
  onGoToDiscovery,
  onOpenChat,
  onOpenAdapterCatalog,
}: TopologyGraphProps) {
  const { data: topology, isLoading, isError, refetch } = useTopology();

  const namespaces = topology?.namespaces;
  const accessRules = topology?.accessRules;
  const openMesh = topology?.openMesh ?? false;
  // Dragging a connection is a mouse gesture; on a phone or a touch screen the
  // hint only takes up space (DOR-3154).
  const isMobile = useIsMobile();
  const isTouch = useMediaQuery('(pointer: coarse)');
  const theme = useResolvedTheme();
  // Set when ELK refuses the graph, so the map says so instead of drawing an
  // empty canvas (DOR-3154).
  const [layoutFailed, setLayoutFailed] = useState(false);

  // Adapter & binding data (only fetched when Relay is enabled).
  const relayEnabled = useRelayEnabled();
  const { data: adapters } = useRelayAdapters(relayEnabled);
  const { data: bindings } = useBindings();
  const { mutate: createBindingMutate } = useCreateBinding();
  const { mutate: deleteBindingMutate } = useDeleteBinding();

  // Bridge the global relay_flow stream to the per-edge pulse store, mounted
  // once for the whole graph (not per-edge). Any orphaned activity is
  // cleared on unmount — the store's own reset() contract.
  useRelayFlowSubscription(relayEnabled);
  useEffect(() => {
    return () => {
      useRelayFlowStore.getState().reset();
    };
  }, []);

  // Held callback props prevent useMemo re-creation on each render, which would
  // trigger ELK layout unnecessarily and risk infinite re-render loops.
  const latestOnViewProfile = useLatest(onViewProfile);
  const latestOnSelectAgent = useLatest(onSelectAgent);
  const latestOnOpenChat = useLatest(onOpenChat);
  const latestOnOpenAdapterCatalog = useLatest(onOpenAdapterCatalog);

  /** Pre-compute binding counts per adapter for O(1) lookup in buildTopologyElements. */
  const bindingCountByAdapter = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of bindings ?? []) {
      counts.set(b.adapterId, (counts.get(b.adapterId) ?? 0) + 1);
    }
    return counts;
  }, [bindings]);

  // Stable forwarding for handleDeleteBinding — declared before useMemo so the
  // closure below can call it without adding a changing value to the dep array.
  // Initialized to a no-op; updated after the hook provides the real function.
  const heldDeleteBinding = useRenderSlot<(edgeId: string) => void>(() => undefined);

  const { rawNodes, rawEdges, legendEntries, useGroups } = useMemo(() => {
    return buildTopologyElements(
      namespaces ?? [],
      accessRules ?? [],
      relayEnabled,
      adapters,
      bindings,
      bindingCountByAdapter,
      // Reads the held value so this useMemo doesn't take handleDeleteBinding as
      // a dep (which would recompute nodes/edges on every layout pass).
      (edgeId) => heldDeleteBinding.read()(edgeId),
      {
        onViewProfile: (id, path) => latestOnViewProfile.read()?.(id, path),
        onSelectAgent: (id, path) => latestOnSelectAgent.read()?.(id, path),
        onOpenChat: (path) => latestOnOpenChat.read()?.(path),
        onGhostClick: () => latestOnOpenAdapterCatalog.read()?.(),
      }
    );
    // The five held slots below never change identity — they are listed only
    // because the linter cannot tell that on its own.
  }, [
    namespaces,
    accessRules,
    relayEnabled,
    adapters,
    bindings,
    bindingCountByAdapter,
    heldDeleteBinding,
    latestOnViewProfile,
    latestOnSelectAgent,
    latestOnOpenChat,
    latestOnOpenAdapterCatalog,
  ]);

  const {
    layoutedNodes,
    setLayoutedNodes,
    layoutedEdges,
    setLayoutedEdges,
    layoutedNodesRef,
    isLayouting,
    setIsLayouting,
    manualPositions,
    layoutVersion,
    pendingConnection,
    setPendingConnection,
    connectingFrom,
    hasDraggedNodes,
    pendingDeleteEdgeId,
    confirmDeleteBinding,
    cancelDeleteBinding,
    handleDeleteBinding,
    handleNodesChange,
    handleNodeDragStop,
    handleEdgesChange,
    handleResetLayout,
    handleNodeClick,
    isValidConnection,
    handleConnect,
    handleBindingConfirm,
    handleConnectStart,
    handleConnectEnd,
  } = useTopologyHandlers({ rawNodes, deleteBindingMutate, createBindingMutate });

  // Keep the held value current so the useMemo closure (above) always dispatches
  // to the latest stable version of handleDeleteBinding from the hook.
  heldDeleteBinding.write(handleDeleteBinding);

  // Stable fingerprint so ELK only re-runs when the graph structure actually
  // changes, not when useTopology refetch creates new object references.
  const topologyFingerprint = useMemo(() => {
    const nodeIds = rawNodes
      .map((n) => `${n.id}:${n.type}:${n.parentId ?? ''}`)
      .sort()
      .join('|');
    const edgeIds = rawEdges
      .map((e) => `${e.source}->${e.target}:${e.type}`)
      .sort()
      .join('|');
    return `${nodeIds}::${edgeIds}`;
  }, [rawNodes, rawEdges]);

  useEffect(() => {
    let cancelled = false;
    setIsLayouting(true);
    applyElkLayout(rawNodes, rawEdges, useGroups)
      .then((positioned) => {
        if (!cancelled) {
          // Merge manual position overrides from user drags.
          const merged = positioned.map((node) => {
            const manual = manualPositions.current.get(node.id);
            return manual ? { ...node, position: manual } : node;
          });
          setLayoutedNodes(merged);
          setLayoutedEdges(rawEdges);
          setLayoutFailed(false);
          setIsLayouting(false);
        }
      })
      .catch((err: unknown) => {
        // A refused layout leaves the map with no nodes, so say why (DOR-3154).
        console.warn('[topology] layout failed; the map has no nodes to draw', err);
        if (!cancelled) {
          setLayoutFailed(true);
          setIsLayouting(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // topologyFingerprint replaces rawNodes/rawEdges — ELK only re-runs when
    // the structural identity changes. layoutVersion triggers re-layout on reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topologyFingerprint, useGroups, layoutVersion]);

  // Keep the ref in sync so handleNodeClick always sees current node positions.
  useEffect(() => {
    layoutedNodesRef.current = layoutedNodes;
  }, [layoutedNodes, layoutedNodesRef]);

  // Capability flags derived from the current data state.
  const hasAdapters = relayEnabled && (adapters?.length ?? 0) > 0;
  const hasBindings = (bindings?.length ?? 0) > 0;
  const hasAgents = rawNodes.some((n) => n.type === 'agent');

  // Only unmount for the very first load (initial fetch or first layout pass).
  // Subsequent re-layouts keep the canvas mounted so the user's viewport, zoom,
  // and selection survive structural changes — a subtle overlay shows progress.
  const isInitialLoad = isLoading || (isLayouting && layoutedNodes.length === 0);
  if (isInitialLoad) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner size="md" className="text-muted-foreground" label="Loading the topology" />
      </div>
    );
  }

  if (isError) {
    return (
      <QueryErrorState
        className="h-full"
        title="Couldn’t draw the map of your agents"
        description="Couldn’t reach DorkOS. Check that it’s running."
        onRetry={() => void refetch()}
      />
    );
  }

  if (layoutFailed && layoutedNodes.length === 0) {
    return (
      <QueryErrorState
        className="h-full"
        title="Couldn’t draw the map of your agents"
        description="Your agents are fine. Only the map couldn’t be drawn."
        onRetry={() => {
          void refetch();
          handleResetLayout();
        }}
      />
    );
  }

  if (!rawNodes.length) {
    return (
      <EmptyState
        className="h-full"
        icon={Globe}
        headline="No agents found yet"
        headingLevel={3}
        description="Find agents on this computer to see them here."
        action={
          onGoToDiscovery
            ? { label: 'Go to Discovery', onClick: onGoToDiscovery, variant: 'secondary' }
            : undefined
        }
      />
    );
  }

  const agentCount = rawNodes.filter((n) => n.type === 'agent').length;
  const adapterCount = rawNodes.filter((n) => n.type === 'adapter').length;
  const bindingCount = rawEdges.filter((e) => e.type === 'binding').length;

  return (
    <div
      className={cn('topology-container absolute inset-0', connectingFrom && 'is-connecting')}
      role="group"
      aria-roledescription="agent map"
      aria-label="Map of your agents"
      aria-describedby="topology-graph-summary"
    >
      {/* Screen-reader summary. Also names the keyboard-accessible path to
          creating a connection: canvas binding is drag-only (no keyboard
          equivalent — see PR notes), so assistive-tech users are pointed at the
          agent's Connections section, which is fully keyboard-operable.

          "Platform" is this graph's word for an adapter node, never
          "connection": the EDGE is the connection here (ADR 260804-021140's
          viewport test), and one word cannot mean both inside one canvas. */}
      <div id="topology-graph-summary" className="sr-only">
        <p>
          {agentCount} agent{agentCount !== 1 ? 's' : ''}, {adapterCount} platform
          {adapterCount !== 1 ? 's' : ''}, {bindingCount} connection{bindingCount !== 1 ? 's' : ''}.
        </p>
        <p>To connect by keyboard, use the agent’s Connections section.</p>
      </div>
      <ReactFlow
        nodes={layoutedNodes}
        edges={layoutedEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        // Disable Backspace/Delete removal — nodes and edges are never deleted
        // silently; binding removal goes through an explicit confirm dialog.
        deleteKeyCode={null}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onNodeClick={handleNodeClick}
        onNodeDragStop={handleNodeDragStop}
        onConnect={hasAdapters ? handleConnect : undefined}
        onConnectStart={hasAdapters ? handleConnectStart : undefined}
        onConnectEnd={hasAdapters ? handleConnectEnd : undefined}
        isValidConnection={hasAdapters ? isValidConnection : undefined}
        nodesConnectable={hasAdapters}
        nodesFocusable
        edgesFocusable
        fitView
        fitViewOptions={{ duration: 400, padding: 0.15 }}
        // React Flow's default floor (0.5) is too high for a phone: the map is
        // wider than it is tall, fitView stopped at 0.5, and the left groups
        // were cut off under an empty band (DOR-3154).
        minZoom={0.2}
        colorMode={theme}
        onlyRenderVisibleElements
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={16}
          size={1}
          color="hsl(var(--muted-foreground) / 0.15)"
        />
        <MiniMap
          nodeColor={(node) => {
            if (node.type === 'adapter') return 'hsl(var(--muted-foreground) / 0.4)';
            if (node.type === 'namespace-group') return 'transparent';
            // Agent nodes: use namespace color if available
            const data = node.data as Record<string, unknown>;
            return (data.namespaceColor as string) ?? 'hsl(var(--primary))';
          }}
          maskColor="hsl(var(--background) / 0.8)"
          pannable
          zoomable
          className="!right-2 !bottom-2"
          style={{ height: 80 }}
        />
        {/* Top-right: the legend owns bottom-left and covered these (DOR-3154). */}
        <Controls showInteractive={false} position="top-right" />
        {hasDraggedNodes && (
          <div className="absolute bottom-2 left-2 z-10">
            <Button
              variant="secondary"
              size="xs"
              onClick={handleResetLayout}
              title="Reset layout"
              className="shadow-sm"
            >
              <RotateCcw />
              Reset layout
            </Button>
          </div>
        )}
        <TopologyLegend namespaces={legendEntries} />
      </ReactFlow>
      {openMesh && <OpenMeshNote />}
      {/* Contextual hints for adapter/binding onboarding */}
      {relayEnabled && hasAgents && !hasAdapters && (
        <div className="bg-muted/80 text-muted-foreground pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md px-3 py-1.5 text-xs">
          Add a chat app in Connections, then connect it to an agent
        </div>
      )}
      {hasAdapters && hasAgents && !hasBindings && !isMobile && !isTouch && (
        <div className="bg-muted/80 text-muted-foreground pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-md px-3 py-1.5 text-xs">
          Drag from a platform to an agent to connect them
        </div>
      )}
      {/* Subtle re-layout indicator — canvas stays mounted so the viewport is preserved. */}
      {isLayouting && (
        <div className="pointer-events-none absolute top-3 right-3 z-10">
          <Spinner className="text-muted-foreground/70" />
        </div>
      )}
      {/* Mounted per connection so the form pre-fills with the dragged pair. */}
      {pendingConnection && (
        <BindingDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingConnection(null);
          }}
          mode="create"
          initialValues={{
            adapterId: pendingConnection.sourceAdapterId,
            agentId: pendingConnection.targetAgentId,
          }}
          onConfirm={handleBindingConfirm}
        />
      )}
      {/* Confirm before removing a binding edge — consistent with IntegrationBindingCard. */}
      <AlertDialog
        open={!!pendingDeleteEdgeId}
        onOpenChange={(open) => {
          if (!open) cancelDeleteBinding();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this connection?</AlertDialogTitle>
            <AlertDialogDescription>
              The agent stops getting messages from it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDeleteBinding}
              className={buttonVariants({ variant: 'destructive' })}
            >
              Remove connection
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
