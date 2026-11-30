import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from 'dagre';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  FolderGit2,
  GitBranch,
  GitCompareArrows,
  Hand,
  Layers,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plus,
  Repeat,
  Search,
  ShieldAlert,
  Sparkles,
  Terminal,
  User,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react';

const API_BASE = 'http://127.0.0.1:8000';
const NODE_WIDTH = 224;
const NODE_HEIGHT = 84;

function getStateSignature(n) {
  if (n.node_type === 'user') return `${n.branch_label}:user:${n.id}`;
  const isToolCall = n.node_type === 'assistant' && n.payload?.tool_calls?.length > 0;
  if (isToolCall) {
    const names = n.payload.tool_calls.map((t) => t.name).sort().join('+');
    return `${n.branch_label}:plan:${names}`;
  }
  if (n.node_type === 'tool') {
    return `${n.branch_label}:tool:${n.payload?.name || 'tool'}:${n.is_fault_injected ? 'fault' : 'ok'}`;
  }
  return `${n.branch_label}:final:${n.id}`;
}

function layoutTree(rawNodes, selectedId, pendingStep, lcaHighlight, compactMode = true) {
  const allNodes = [...rawNodes];
  if (pendingStep && rawNodes.some((n) => n.id === pendingStep.parent_id)) {
    const parent = rawNodes.find((n) => n.id === pendingStep.parent_id);
    allNodes.push({
      id: '__pending__',
      parent_id: pendingStep.parent_id,
      depth: (parent?.depth ?? 0) + 1,
      branch_label: pendingStep.branch_label,
      node_type: 'pending',
      provider: pendingStep.phase,
      payload: { content: pendingStep.label },
    });
  }

  if (!allNodes.length) return { nodes: [], edges: [] };

  const pathASet = new Set(lcaHighlight?.pathA || []);
  const pathBSet = new Set(lcaHighlight?.pathB || []);

  const rawToDisplayId = new Map();
  const displayNodeMap = new Map();

  for (const n of allNodes) {
    const sig = compactMode && n.id !== '__pending__' ? getStateSignature(n) : `raw:${n.id}`;
    if (!displayNodeMap.has(sig)) {
      displayNodeMap.set(sig, {
        displayId: n.id,
        primary: n,
        history: [n],
      });
    } else {
      displayNodeMap.get(sig).history.push(n);
    }
    rawToDisplayId.set(n.id, displayNodeMap.get(sig).displayId);
  }

  const edgeMap = new Map();
  for (const n of allNodes) {
    if (!n.parent_id) continue;
    const srcDisplay = rawToDisplayId.get(n.parent_id);
    const tgtDisplay = rawToDisplayId.get(n.id);
    if (!srcDisplay || !tgtDisplay) continue;

    const edgeKey = `${srcDisplay}->${tgtDisplay}`;
    const isPending = n.id === '__pending__';
    const isFork = n.branch_label !== 'main';
    const inDiffA = pathASet.has(n.id);
    const inDiffB = pathBSet.has(n.id);

    if (!edgeMap.has(edgeKey)) {
      edgeMap.set(edgeKey, {
        id: edgeKey,
        source: srcDisplay,
        target: tgtDisplay,
        count: 1,
        isPending,
        isFork,
        isFault: Boolean(n.is_fault_injected),
        inDiffA,
        inDiffB,
      });
    } else {
      const existing = edgeMap.get(edgeKey);
      existing.count += 1;
      existing.isPending = existing.isPending || isPending;
      existing.isFault = existing.isFault || Boolean(n.is_fault_injected);
      existing.inDiffA = existing.inDiffA || inDiffA;
      existing.inDiffB = existing.inDiffB || inDiffB;
    }
  }

  const displayOrder = Array.from(displayNodeMap.values()).map((d) => d.displayId);
  const rankIndex = new Map(displayOrder.map((id, idx) => [id, idx]));

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({
    rankdir: compactMode ? 'LR' : 'TB',
    nodesep: compactMode ? 32 : 42,
    ranksep: compactMode ? 54 : 62,
  });

  for (const d of displayNodeMap.values()) {
    g.setNode(d.displayId, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }

  const edges = [];
  for (const e of edgeMap.values()) {
    const isSelfLoop = e.source === e.target;
    const isBackEdge = !isSelfLoop && (rankIndex.get(e.target) ?? 0) <= (rankIndex.get(e.source) ?? 0);
    const isLoop = isSelfLoop || isBackEdge;

    if (!isLoop) {
      g.setEdge(e.source, e.target);
    }

    let strokeColor = e.isPending
      ? '#38bdf8'
      : e.isFault
      ? '#ef4444'
      : isLoop
      ? '#a855f7'
      : e.isFork
      ? '#f59e0b'
      : '#52525b';
    if (e.inDiffA) strokeColor = '#38bdf8';
    if (e.inDiffB) strokeColor = '#f59e0b';

    edges.push({
      id: e.id,
      source: e.source,
      target: e.target,
      type: isLoop ? 'automataLoop' : 'smoothstep',
      sourceHandle: isLoop ? 'loop-out' : compactMode ? 'right' : 'bottom',
      targetHandle: isLoop ? 'loop-in' : compactMode ? 'left' : 'top',
      animated: e.isPending || e.inDiffA || e.inDiffB,
      data: {
        count: e.count,
        isLoop,
        isSelfLoop,
        color: strokeColor,
      },
      style: {
        stroke: strokeColor,
        strokeWidth: isLoop || e.isPending || e.isFork || e.isFault ? 2 : 1.5,
        strokeDasharray: e.isPending ? '5 5' : isLoop ? '4 3' : undefined,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: strokeColor,
      },
    });
  }

  dagre.layout(g);

  const nodes = Array.from(displayNodeMap.values()).map((d) => {
    const pos = g.node(d.displayId);
    const historyIds = d.history.map((h) => h.id);
    const isSelected = historyIds.includes(selectedId);
    const diffRole =
      lcaHighlight?.lcaId && historyIds.includes(lcaHighlight.lcaId)
        ? 'LCA'
        : historyIds.some((id) => pathASet.has(id))
        ? 'A'
        : historyIds.some((id) => pathBSet.has(id))
        ? 'B'
        : null;

    return {
      id: d.displayId,
      type: 'dagNode',
      position: { x: pos.x - NODE_WIDTH / 2, y: pos.y - NODE_HEIGHT / 2 },
      data: {
        raw: d.history[d.history.length - 1],
        history: d.history,
        selected: isSelected,
        diffRole,
        compactMode,
      },
    };
  });

  return { nodes, edges };
}

function AutomataLoopEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  style,
  markerEnd,
  data,
}) {
  const { count = 1, isSelfLoop, color = '#a855f7' } = data || {};
  let edgePath;
  let labelX;
  let labelY;

  if (isSelfLoop) {
    const loopHeight = 44;
    edgePath = `M ${sourceX} ${sourceY} C ${sourceX + 30} ${sourceY - loopHeight}, ${targetX - 30} ${targetY - loopHeight}, ${targetX} ${targetY}`;
    labelX = (sourceX + targetX) / 2;
    labelY = sourceY - loopHeight + 6;
  } else {
    const arcLift = 52;
    const midX = (sourceX + targetX) / 2;
    const midY = Math.min(sourceY, targetY) - arcLift;
    edgePath = `M ${sourceX} ${sourceY} Q ${midX} ${midY} ${targetX} ${targetY}`;
    labelX = midX;
    labelY = midY + 13;
  }

  return (
    <>
      <BaseEdge id={id} path={edgePath} style={style} markerEnd={markerEnd} />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'none',
            borderColor: color,
            color,
          }}
          className="px-2 py-0.5 rounded-full bg-zinc-950 border text-[10px] font-mono font-semibold shadow-md"
        >
          ↺ ×{count}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

function DagNode({ data }) {
  const { raw, history = [raw], selected, diffRole, compactMode } = data;
  const { node_type, branch_label, provider, payload, id, depth, is_fault_injected } = raw;
  const loopCount = history.length;

  const Handles = () => (
    <>
      <Handle type="target" id="top" position={Position.Top} className="!bg-zinc-500 !w-1.5 !h-1.5" />
      <Handle type="target" id="left" position={Position.Left} className="!bg-zinc-500 !w-1.5 !h-1.5" />
      <Handle type="target" id="loop-in" position={Position.Top} style={{ left: '32%' }} className="!opacity-0 !w-1 !h-1" />
      <Handle type="source" id="bottom" position={Position.Bottom} className="!bg-zinc-500 !w-1.5 !h-1.5" />
      <Handle type="source" id="right" position={Position.Right} className="!bg-zinc-500 !w-1.5 !h-1.5" />
      <Handle type="source" id="loop-out" position={Position.Top} style={{ left: '68%' }} className="!opacity-0 !w-1 !h-1" />
    </>
  );

  if (node_type === 'pending') {
    return (
      <div className="w-[224px] rounded-xl border border-dashed border-sky-400/80 bg-sky-950/35 px-3 py-2.5 text-left shadow-lg animate-pulse">
        <Handles />
        <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono uppercase text-sky-300">
          <span className="flex items-center gap-1.5 font-semibold">
            <Loader2 className="w-3 h-3 animate-spin text-sky-400" />
            EXECUTING
          </span>
          <span className="px-1.5 py-0.5 rounded bg-sky-900/70 text-sky-200">{branch_label}</span>
        </div>
        <p className="mt-1.5 text-xs font-mono text-sky-100 truncate">
          {payload?.content || 'Processing...'}
        </p>
      </div>
    );
  }

  const isToolCall = node_type === 'assistant' && payload?.tool_calls?.length > 0;
  const isFinal = node_type === 'assistant' && !isToolCall;

  let badge = 'PROMPT';
  let border = 'border-zinc-700/90 border-l-zinc-400 bg-zinc-900/95';
  let Icon = User;
  let iconColor = 'text-zinc-300';

  if (is_fault_injected) {
    badge = `FAULT · ${payload?.name || 'TOOL'}`;
    border = 'border-red-700/80 border-l-red-500 bg-red-950/30';
    Icon = AlertTriangle;
    iconColor = 'text-red-400';
  } else if (node_type === 'tool') {
    badge = payload?.name || 'TOOL';
    border = 'border-zinc-700/90 border-l-emerald-500 bg-zinc-900/95';
    Icon = Wrench;
    iconColor = 'text-emerald-400';
  } else if (isToolCall) {
    badge = payload.tool_calls.map((t) => t.name).join('+');
    border = 'border-zinc-700/90 border-l-sky-400 bg-zinc-900/95';
    Icon = Cpu;
    iconColor = 'text-sky-400';
  } else if (isFinal) {
    badge = 'SYNTHESIS';
    border = 'border-zinc-600 border-l-amber-400 bg-zinc-900';
    Icon = Bot;
    iconColor = 'text-amber-400';
  }

  let ringClass = selected
    ? 'ring-2 ring-amber-400/90 border-amber-400/80 shadow-amber-950/30'
    : 'hover:border-zinc-500';
  if (diffRole === 'LCA') ringClass = 'ring-2 ring-purple-400 border-purple-400';
  else if (diffRole === 'A') ringClass = 'ring-2 ring-sky-400 border-sky-400';
  else if (diffRole === 'B') ringClass = 'ring-2 ring-amber-400 border-amber-400';

  const preview =
    node_type === 'tool'
      ? (payload?.content || '').slice(0, 54)
      : isToolCall
      ? JSON.stringify(payload.tool_calls[0]?.args || {}).slice(0, 54)
      : (payload?.content || '').slice(0, 54);

  const firstDepth = history[0].depth;
  const depthLabel = loopCount > 1 ? `d=${firstDepth}..${depth}` : `d=${depth}`;

  return (
    <div
      className={`w-[224px] rounded-xl border border-l-[3px] px-3 py-2.5 text-left shadow-lg transition-all ${border} ${ringClass}`}
    >
      <Handles />
      <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono uppercase tracking-tight">
        <span className={`flex items-center gap-1.5 truncate font-semibold ${is_fault_injected ? 'text-red-300' : 'text-zinc-100'}`}>
          <Icon className={`w-3 h-3 shrink-0 ${iconColor}`} />
          <span className="truncate">{badge}</span>
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {loopCount > 1 && (
            <span className="px-1.5 py-0.2 rounded bg-purple-950/90 text-purple-300 border border-purple-700/70 font-bold">
              ×{loopCount}
            </span>
          )}
          {diffRole && (
            <span
              className={`px-1.5 rounded font-bold ${
                diffRole === 'LCA'
                  ? 'bg-purple-900 text-purple-200'
                  : diffRole === 'A'
                  ? 'bg-sky-900 text-sky-200'
                  : 'bg-amber-900 text-amber-200'
              }`}
            >
              {diffRole}
            </span>
          )}
          <span
            className={`px-1.5 py-0.2 rounded text-[9px] ${
              branch_label === 'main'
                ? 'bg-zinc-800 text-zinc-300'
                : 'bg-amber-950 text-amber-300 border border-amber-700/60'
            }`}
          >
            {branch_label}
          </span>
        </div>
      </div>

      <p className="mt-1.5 text-xs text-zinc-300 truncate leading-snug">
        {preview || '—'}
      </p>

      <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-zinc-500">
        <span>
          #{id} · {depthLabel}
        </span>
        <span>
          {provider || ''}
          {!compactMode && payload?.latency_ms ? ` · ${payload.latency_ms}ms` : ''}
        </span>
      </div>
    </div>
  );
}

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      className="flex items-center gap-1 text-[10px] font-mono text-zinc-400 hover:text-zinc-100 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 cursor-pointer"
    >
      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function CanvasWorkspace() {
  const { fitView } = useReactFlow();
  const [sessions, setSessions] = useState([]);
  const [sessionFilter, setSessionFilter] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [activeSession, setActiveSession] = useState(null);
  const [rawNodes, setRawNodes] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [pendingStep, setPendingStep] = useState(null);
  const [compactMode, setCompactMode] = useState(true);

  const [prompt, setPrompt] = useState('');
  const [provider, setProvider] = useState('groq');
  const [forkPrompt, setForkPrompt] = useState('');
  const [forkProvider, setForkProvider] = useState('gemini');

  const [faultTool, setFaultTool] = useState('');
  const [faultType, setFaultType] = useState('429');
  const [pauseOnTools, setPauseOnTools] = useState(false);
  const [breakpointData, setBreakpointData] = useState(null);
  const [editedArgsJson, setEditedArgsJson] = useState('');

  const [drawerTab, setDrawerTab] = useState('inspect');
  const [diffNodeA, setDiffNodeA] = useState('');
  const [diffNodeB, setDiffNodeB] = useState('');
  const [diffResult, setDiffResult] = useState(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  const nodeTypes = useMemo(() => ({ dagNode: DagNode }), []);
  const edgeTypes = useMemo(() => ({ automataLoop: AutomataLoopEdge }), []);

  const filteredSessions = useMemo(() => {
    const q = sessionFilter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) => s.title.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)
    );
  }, [sessions, sessionFilter]);

  const sessionStats = useMemo(() => {
    const branches = new Set(rawNodes.map((n) => n.branch_label));
    const tokens = rawNodes.reduce((acc, n) => acc + (Number(n.payload?.tokens_used) || 0), 0);
    const latency = rawNodes.reduce((acc, n) => acc + (Number(n.payload?.latency_ms) || 0), 0);
    return {
      nodes: rawNodes.length,
      branches: branches.size,
      tokens,
      latencySec: (latency / 1000).toFixed(1),
    };
  }, [rawNodes]);

  const leafNodes = useMemo(() => {
    const parentIds = new Set(rawNodes.map((n) => n.parent_id).filter(Boolean));
    return rawNodes.filter((n) => !parentIds.has(n.id));
  }, [rawNodes]);

  const fetchSessions = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/sessions`);
      if (res.ok) setSessions(await res.json());
    } catch {
      // ignore until backend ready
    }
  }, []);

  const loadSessionTree = useCallback(async (sessionId) => {
    if (!sessionId) return;
    setErrorMsg('');
    setPendingStep(null);
    setBreakpointData(null);
    setDiffResult(null);
    const res = await fetch(`${API_BASE}/api/sessions/${sessionId}/tree`);
    if (!res.ok) return;
    const data = await res.json();
    setActiveSession(data.session);
    setRawNodes(data.nodes);
    if (data.nodes.length) {
      setSelectedNodeId(data.nodes[data.nodes.length - 1].id);
    }
  }, []);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  useEffect(() => {
    if (leafNodes.length >= 2) {
      setDiffNodeA((prev) => (leafNodes.some((l) => l.id === prev) ? prev : leafNodes[0].id));
      setDiffNodeB((prev) =>
        leafNodes.some((l) => l.id === prev && prev !== leafNodes[0].id)
          ? prev
          : leafNodes[leafNodes.length - 1].id
      );
    } else if (leafNodes.length === 1) {
      setDiffNodeA(leafNodes[0].id);
      setDiffNodeB(leafNodes[0].id);
    }
  }, [leafNodes]);

  const runLcaDiff = useCallback(async () => {
    if (!activeSession || !diffNodeA || !diffNodeB) return;
    setErrorMsg('');
    try {
      const res = await fetch(
        `${API_BASE}/api/sessions/${activeSession.id}/diff?node_a=${diffNodeA}&node_b=${diffNodeB}`
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      setDiffResult(await res.json());
    } catch (err) {
      setErrorMsg(err.message || 'Failed to compute LCA diff');
    }
  }, [activeSession, diffNodeA, diffNodeB]);

  useEffect(() => {
    if (drawerTab === 'diff' && activeSession && diffNodeA && diffNodeB) {
      runLcaDiff();
    }
  }, [drawerTab, activeSession, diffNodeA, diffNodeB, runLcaDiff]);

  const lcaHighlight = useMemo(() => {
    if (drawerTab !== 'diff' || !diffResult) return null;
    return {
      lcaId: diffResult.lca_node.id,
      pathA: diffResult.branch_a.node_ids,
      pathB: diffResult.branch_b.node_ids,
    };
  }, [drawerTab, diffResult]);

  useEffect(() => {
    const { nodes: laidOutNodes, edges: laidOutEdges } = layoutTree(
      rawNodes,
      selectedNodeId,
      pendingStep,
      lcaHighlight,
      compactMode
    );
    setNodes(laidOutNodes);
    setEdges(laidOutEdges);
    if (laidOutNodes.length > 0) {
      const timer = setTimeout(() => {
        fitView({ duration: 280, padding: 0.16 });
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [rawNodes, selectedNodeId, pendingStep, lcaHighlight, compactMode, setNodes, setEdges, fitView]);

  async function consumeSseStream(url, body, resetTree = false) {
    setIsStreaming(true);
    setErrorMsg('');
    setPendingStep(null);
    setBreakpointData(null);
    setDiffResult(null);
    setDrawerTab('inspect');
    if (resetTree) {
      setRawNodes([]);
      setSelectedNodeId(null);
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const lines = frame.split('\n');
          let eventType = 'message';
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event: ')) eventType = line.slice(7).trim();
            if (line.startsWith('data: ')) dataLine = line.slice(6);
          }
          if (!dataLine) continue;
          const parsed = JSON.parse(dataLine);

          if (eventType === 'session_created') {
            setActiveSession(parsed.session);
            setRawNodes([parsed.root_node]);
            setSelectedNodeId(parsed.root_node.id);
          } else if (eventType === 'step_started') {
            setPendingStep(parsed);
          } else if (eventType === 'node_created') {
            setPendingStep(null);
            setRawNodes((prev) => [...prev, parsed]);
            setSelectedNodeId(parsed.id);
          } else if (eventType === 'breakpoint_paused') {
            setPendingStep(null);
            setBreakpointData(parsed);
            setEditedArgsJson(JSON.stringify(parsed.tool_calls, null, 2));
            setSelectedNodeId(parsed.node_id);
          } else if (eventType === 'done') {
            setPendingStep(null);
          } else if (eventType === 'error') {
            setPendingStep(null);
            setErrorMsg(parsed.message || 'Stream error');
          }
        }
      }
      await fetchSessions();
    } catch (err) {
      setPendingStep(null);
      setErrorMsg(err.message || 'Failed to connect to ChronoFork backend');
    } finally {
      setIsStreaming(false);
    }
  }

  const handleStartRun = (e) => {
    e.preventDefault();
    if (!prompt.trim() || isStreaming) return;
    consumeSseStream(
      `${API_BASE}/api/sessions/stream`,
      {
        prompt: prompt.trim(),
        provider,
        fault_tool: faultTool || null,
        fault_type: faultTool ? faultType : null,
        pause_on_tools: pauseOnTools,
      },
      true
    );
    setPrompt('');
  };

  const handleForkRun = (e) => {
    e.preventDefault();
    if (!activeSession || !selectedNodeId || !forkPrompt.trim() || isStreaming) return;
    consumeSseStream(
      `${API_BASE}/api/sessions/${activeSession.id}/fork/stream`,
      {
        parent_node_id: selectedNodeId,
        prompt: forkPrompt.trim(),
        provider: forkProvider,
        fault_tool: faultTool || null,
        fault_type: faultTool ? faultType : null,
        pause_on_tools: pauseOnTools,
      },
      false
    );
    setForkPrompt('');
  };

  const handleResumeBreakpoint = (rejectAll = false) => {
    if (!breakpointData || isStreaming) return;
    let parsedCalls;
    try {
      parsedCalls = JSON.parse(editedArgsJson);
      if (rejectAll) {
        parsedCalls = parsedCalls.map((tc) => ({
          ...tc,
          rejected: true,
          reject_reason: 'Blocked by human operator during HITL review.',
        }));
      }
    } catch {
      setErrorMsg('Invalid JSON in edited tool arguments.');
      return;
    }

    setRawNodes((prev) =>
      prev.map((n) =>
        n.id === breakpointData.node_id
          ? { ...n, payload: { ...n.payload, tool_calls: parsedCalls } }
          : n
      )
    );

    consumeSseStream(
      `${API_BASE}/api/sessions/${breakpointData.session_id}/resume/stream`,
      {
        node_id: breakpointData.node_id,
        provider: breakpointData.provider,
        approved_tool_calls: parsedCalls,
        fault_tool: faultTool || null,
        fault_type: faultTool ? faultType : null,
        pause_on_tools: pauseOnTools,
      },
      false
    );
  };

  const selectedNode = useMemo(
    () => rawNodes.find((n) => n.id === selectedNodeId) || null,
    [rawNodes, selectedNodeId]
  );

  const selectedGroup = useMemo(() => {
    if (!selectedNode) return [];
    const displayNode = nodes.find((dn) => dn.data?.history?.some((h) => h.id === selectedNode.id));
    return displayNode?.data?.history || [selectedNode];
  }, [nodes, selectedNode]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#09090b] text-zinc-100 overflow-hidden">
      {/* Spacious Primary Command Header */}
      <header className="h-16 border-b border-zinc-800/90 bg-zinc-950/95 px-4 flex items-center gap-3.5 shrink-0">
        <button
          type="button"
          onClick={() => setSidebarOpen((v) => !v)}
          className="p-2 rounded-lg border border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-zinc-100 hover:border-zinc-700 cursor-pointer transition"
          title="Toggle session history sidebar"
        >
          {sidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
        </button>

        <div className="flex items-center gap-2.5 pr-2 border-r border-zinc-800">
          <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center">
            <GitBranch className="w-4 h-4 text-amber-400" />
          </div>
          <div className="leading-none">
            <div className="font-mono font-bold tracking-wider text-sm text-zinc-100">CHRONOFORK</div>
            <div className="font-mono text-[10px] text-zinc-500 mt-1">AGENT DAG STUDIO</div>
          </div>
        </div>

        <form onSubmit={handleStartRun} className="flex-1 flex items-center gap-2.5">
          <div className="relative flex-1">
            <Sparkles className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask anything: trip plans, route & budget splits, product comparisons, quick facts, or deep research..."
              className="w-full h-10 bg-zinc-900/90 border border-zinc-700/90 rounded-lg pl-10 pr-4 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400/30 transition"
            />
          </div>

          {/* Segmented Model Switcher */}
          <div className="h-10 bg-zinc-900 border border-zinc-700/90 rounded-lg p-1 flex items-center font-mono text-xs shrink-0">
            <button
              type="button"
              onClick={() => setProvider('groq')}
              className={`px-3 h-full rounded-md transition cursor-pointer flex items-center gap-1.5 ${
                provider === 'groq'
                  ? 'bg-zinc-800 text-amber-300 font-semibold shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Zap className="w-3.5 h-3.5" />
              Groq
            </button>
            <button
              type="button"
              onClick={() => setProvider('gemini')}
              className={`px-3 h-full rounded-md transition cursor-pointer flex items-center gap-1.5 ${
                provider === 'gemini'
                  ? 'bg-zinc-800 text-sky-300 font-semibold shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              Gemini
            </button>
          </div>

          <button
            type="submit"
            disabled={isStreaming || !prompt.trim()}
            className="h-10 flex items-center gap-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-zinc-950 font-semibold text-sm px-4 rounded-lg shadow-sm cursor-pointer transition shrink-0"
          >
            {isStreaming ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Play className="w-4 h-4 fill-current" />
            )}
            {isStreaming ? 'Running' : 'Run Trace'}
          </button>
        </form>
      </header>

      {/* Secondary Observability & Controls Toolbar */}
      <div className="h-11 border-b border-zinc-800/90 bg-zinc-900/50 px-4 flex items-center justify-between gap-4 text-xs font-mono shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className={`w-3.5 h-3.5 ${faultTool ? 'text-red-400' : 'text-zinc-500'}`} />
            <span className="text-zinc-400">CHAOS FAULT:</span>
            <select
              value={faultTool}
              onChange={(e) => setFaultTool(e.target.value)}
              className="h-7 bg-zinc-950 border border-zinc-700/90 rounded-md px-2.5 text-xs text-zinc-200 focus:outline-none focus:border-zinc-500"
            >
              <option value="">None (Healthy Tools)</option>
              <option value="get_route_distance">get_route_distance</option>
              <option value="convert_currency">convert_currency</option>
              <option value="get_public_holidays">get_public_holidays</option>
              <option value="search_arxiv">search_arxiv</option>
              <option value="search_wikipedia">search_wikipedia</option>
              <option value="search_hackernews">search_hackernews</option>
              <option value="get_weather_and_places">get_weather_and_places</option>
              <option value="web_search">web_search</option>
              <option value="fetch_webpage">fetch_webpage</option>
              <option value="calculate_math">calculate_math</option>
            </select>
            {faultTool && (
              <select
                value={faultType}
                onChange={(e) => setFaultType(e.target.value)}
                className="h-7 bg-red-950/70 border border-red-700/80 rounded-md px-2 text-xs text-red-200"
              >
                <option value="429">429 Rate Limit</option>
                <option value="503">503 Timeout</option>
                <option value="corrupt">Corrupt Payload</option>
              </select>
            )}
          </div>

          <div className="h-4 w-px bg-zinc-800" />

          <label className="flex items-center gap-2 cursor-pointer select-none px-2 py-1 rounded-md hover:bg-zinc-800/60 transition">
            <input
              type="checkbox"
              checked={pauseOnTools}
              onChange={(e) => setPauseOnTools(e.target.checked)}
              className="accent-amber-500 w-3.5 h-3.5"
            />
            <Hand className={`w-3.5 h-3.5 ${pauseOnTools ? 'text-amber-400' : 'text-zinc-500'}`} />
            <span className={pauseOnTools ? 'text-amber-300 font-semibold' : 'text-zinc-400'}>
              HITL Breakpoint
            </span>
          </label>
        </div>

        {/* Live Session Telemetry + View Switcher */}
        <div className="flex items-center gap-3">
          {rawNodes.length > 0 && (
            <div className="hidden lg:flex items-center gap-3 text-[11px] text-zinc-400 bg-zinc-950/90 border border-zinc-800 rounded-md px-3 py-1">
              <span>
                <strong className="text-zinc-200">{sessionStats.nodes}</strong> nodes
              </span>
              <span className="text-zinc-700">·</span>
              <span>
                <strong className="text-amber-300">{sessionStats.branches}</strong>{' '}
                {sessionStats.branches === 1 ? 'branch' : 'branches'}
              </span>
              <span className="text-zinc-700">·</span>
              <span>
                <strong className="text-zinc-200">{sessionStats.tokens.toLocaleString()}</strong> tok
              </span>
              <span className="text-zinc-700">·</span>
              <span>
                <strong className="text-zinc-200">{sessionStats.latencySec}s</strong>
              </span>
            </div>
          )}

          <div className="h-7 bg-zinc-950 border border-zinc-800 rounded-md p-0.5 flex items-center text-[11px]">
            <button
              type="button"
              onClick={() => setCompactMode(true)}
              className={`px-2.5 h-full rounded flex items-center gap-1.5 cursor-pointer transition ${
                compactMode
                  ? 'bg-purple-950/80 text-purple-200 border border-purple-700/60 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Minimize2 className="w-3 h-3" />
              Automata
            </button>
            <button
              type="button"
              onClick={() => setCompactMode(false)}
              className={`px-2.5 h-full rounded flex items-center gap-1.5 cursor-pointer transition ${
                !compactMode
                  ? 'bg-zinc-800 text-zinc-100 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Maximize2 className="w-3 h-3" />
              Unrolled
            </button>
          </div>
        </div>
      </div>

      {pendingStep && (
        <div className="bg-sky-950/75 border-b border-sky-800/70 px-4 py-1.5 text-xs text-sky-200 font-mono flex items-center gap-2 shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
          <span>{pendingStep.label}</span>
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-950/85 border-b border-red-800 px-4 py-2 text-xs text-red-200 font-mono shrink-0">
          Error: {errorMsg}
        </div>
      )}

      {/* Main Three-Pane Studio Workspace */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left Session Explorer Rail */}
        {sidebarOpen && (
          <aside className="w-64 border-r border-zinc-800/90 bg-zinc-950 flex flex-col shrink-0">
            <div className="p-3 border-b border-zinc-800/80 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                  <FolderGit2 className="w-3.5 h-3.5 text-zinc-500" />
                  Saved Trees ({sessions.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveSession(null);
                    setRawNodes([]);
                    setSelectedNodeId(null);
                    setDiffResult(null);
                  }}
                  className="flex items-center gap-1 text-[11px] font-mono text-amber-400 hover:text-amber-300 px-1.5 py-0.5 rounded hover:bg-zinc-900 cursor-pointer"
                  title="Clear canvas for a new run"
                >
                  <Plus className="w-3 h-3" />
                  New
                </button>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={sessionFilter}
                  onChange={(e) => setSessionFilter(e.target.value)}
                  placeholder="Filter traces..."
                  className="w-full h-7 bg-zinc-900 border border-zinc-800 rounded-md pl-8 pr-2 text-xs text-zinc-200 placeholder-zinc-600 focus:outline-none focus:border-zinc-600"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filteredSessions.length === 0 ? (
                <div className="p-4 text-center text-xs font-mono text-zinc-600">
                  No matching trees.
                </div>
              ) : (
                filteredSessions.map((s) => {
                  const isActive = activeSession?.id === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => loadSessionTree(s.id)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg transition cursor-pointer border ${
                        isActive
                          ? 'bg-zinc-900 border-amber-500/50 text-zinc-100 shadow-sm'
                          : 'border-transparent text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] font-mono mb-0.5">
                        <span className={isActive ? 'text-amber-400 font-semibold' : 'text-zinc-500'}>
                          #{s.id}
                        </span>
                        <span className="text-zinc-600">
                          {new Date(s.created_at).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <div className="text-xs line-clamp-2 leading-snug">{s.title}</div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Center Interactive DAG Canvas */}
        <div className="flex-1 relative bg-[#09090b]">
          {rawNodes.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-zinc-500 font-mono gap-3 p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center">
                <Layers className="w-6 h-6 text-amber-400/80" />
              </div>
              <p className="text-sm text-zinc-300 font-sans font-medium">
                Start a live trace above or select a saved tree on the left
              </p>
              <p className="text-xs text-zinc-500 max-w-md leading-relaxed">
                Every prompt, tool call, and observation is stored as an immutable Copy-on-Write node. Click any state to fork counterfactual branches or compare trajectories with LCA Diff.
              </p>
            </div>
          ) : (
            <>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onNodeClick={(_, node) => {
                  if (node.id !== '__pending__') {
                    const history = node.data?.history || [];
                    const latest = history[history.length - 1];
                    setSelectedNodeId(latest ? latest.id : node.id);
                    if (!breakpointData) setDrawerTab('inspect');
                  }
                }}
                fitView
                colorMode="dark"
              >
                <Background color="#27272a" gap={22} size={1} />
                <Controls className="!bg-zinc-900 !border-zinc-800" />
                <MiniMap
                  nodeColor="#3f3f46"
                  maskColor="rgba(9, 9, 11, 0.8)"
                  className="!bg-zinc-950 !border !border-zinc-800 !rounded-lg"
                />
              </ReactFlow>

              {/* Floating Canvas Legend Pill */}
              <div className="absolute bottom-3 left-14 z-10 flex items-center gap-3 px-3 py-1.5 rounded-full bg-zinc-950/90 border border-zinc-800 text-[10px] font-mono text-zinc-400 shadow-lg backdrop-blur">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-sky-400" /> Plan
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" /> Tool
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400" /> Synthesis / Fork
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-purple-400" /> Loop
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-red-500" /> Fault
                </span>
              </div>
            </>
          )}
        </div>

        {/* Right Inspector / HITL / LCA Diff Studio */}
        <aside className="w-[440px] border-l border-zinc-800/90 bg-zinc-950 flex flex-col overflow-hidden shrink-0">
          {!breakpointData && rawNodes.length > 0 && (
            <div className="grid grid-cols-2 border-b border-zinc-800 bg-zinc-900/50 font-mono text-xs shrink-0">
              <button
                type="button"
                onClick={() => setDrawerTab('inspect')}
                className={`py-3 flex items-center justify-center gap-2 border-b-2 cursor-pointer transition ${
                  drawerTab === 'inspect'
                    ? 'border-amber-400 text-amber-300 bg-zinc-950 font-semibold'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                Inspector & Fork
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('diff')}
                className={`py-3 flex items-center justify-center gap-2 border-b-2 cursor-pointer transition ${
                  drawerTab === 'diff'
                    ? 'border-purple-400 text-purple-300 bg-zinc-950 font-semibold'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <GitCompareArrows className="w-3.5 h-3.5" />
                LCA Branch Diff
              </button>
            </div>
          )}

          {breakpointData ? (
            <div className="flex-1 flex flex-col p-4 bg-amber-950/20 overflow-y-auto space-y-3">
              <div className="flex items-center justify-between border-b border-amber-700/40 pb-2.5">
                <span className="font-mono text-xs font-bold text-amber-400 flex items-center gap-1.5">
                  <Hand className="w-4 h-4" />
                  HITL BREAKPOINT PAUSED
                </span>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-amber-900/60 text-amber-200">
                  #{breakpointData.node_id}
                </span>
              </div>
              <p className="text-xs text-zinc-300 leading-relaxed">
                Execution is paused before running the planned tool call(s). Edit the JSON arguments below, then approve or reject.
              </p>
              <textarea
                rows={11}
                value={editedArgsJson}
                onChange={(e) => setEditedArgsJson(e.target.value)}
                className="w-full bg-zinc-950 border border-amber-600/60 rounded-lg p-3 font-mono text-xs text-sky-300 focus:outline-none"
              />
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleResumeBreakpoint(false)}
                  disabled={isStreaming}
                  className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs py-2.5 rounded-lg cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Approve & Resume
                </button>
                <button
                  type="button"
                  onClick={() => handleResumeBreakpoint(true)}
                  disabled={isStreaming}
                  className="flex items-center justify-center gap-1.5 bg-red-600 hover:bg-red-500 text-white font-semibold text-xs px-3.5 py-2.5 rounded-lg cursor-pointer"
                >
                  <XCircle className="w-4 h-4" />
                  Reject
                </button>
              </div>
            </div>
          ) : drawerTab === 'diff' && rawNodes.length > 0 ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
              <div className="grid grid-cols-2 gap-2.5 font-mono">
                <div>
                  <label className="block text-[10px] text-sky-400 font-semibold mb-1">
                    BRANCH A LEAF
                  </label>
                  <select
                    value={diffNodeA}
                    onChange={(e) => setDiffNodeA(e.target.value)}
                    className="w-full h-8 bg-zinc-900 border border-sky-700/70 rounded-md px-2 text-[11px] text-zinc-200"
                  >
                    {(leafNodes.length ? leafNodes : rawNodes).map((n) => (
                      <option key={n.id} value={n.id}>
                        #{n.id} ({n.branch_label} · d={n.depth})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-amber-400 font-semibold mb-1">
                    BRANCH B LEAF
                  </label>
                  <select
                    value={diffNodeB}
                    onChange={(e) => setDiffNodeB(e.target.value)}
                    className="w-full h-8 bg-zinc-900 border border-amber-700/70 rounded-md px-2 text-[11px] text-zinc-200"
                  >
                    {(leafNodes.length ? leafNodes : rawNodes).map((n) => (
                      <option key={n.id} value={n.id}>
                        #{n.id} ({n.branch_label} · d={n.depth})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {diffResult && (
                <>
                  <div className="rounded-lg border border-purple-700/60 bg-purple-950/25 p-3 font-mono">
                    <div className="flex items-center justify-between text-[11px] text-purple-300 font-semibold">
                      <span>LCA FORK POINT: #{diffResult.lca_node.id}</span>
                      <span>shared depth = {diffResult.shared_prefix_depth}</span>
                    </div>
                    <p className="mt-1.5 text-xs text-zinc-300 line-clamp-2 font-sans">
                      {diffResult.lca_node.preview || `(${diffResult.lca_node.node_type})`}
                    </p>
                  </div>

                  <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 overflow-hidden font-mono text-[11px]">
                    <div className="grid grid-cols-3 border-b border-zinc-800 bg-zinc-900 px-3 py-2 text-[10px] text-zinc-400 font-semibold">
                      <span>POST-LCA METRIC</span>
                      <span className="text-sky-400">A ({diffResult.branch_a.branch_label})</span>
                      <span className="text-amber-400">B ({diffResult.branch_b.branch_label})</span>
                    </div>
                    <div className="divide-y divide-zinc-800/80">
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Providers</span>
                        <span>{diffResult.branch_a.providers.join(', ') || '—'}</span>
                        <span>{diffResult.branch_b.providers.join(', ') || '—'}</span>
                      </div>
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Steps</span>
                        <span>{diffResult.branch_a.step_count}</span>
                        <span>{diffResult.branch_b.step_count}</span>
                      </div>
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Latency</span>
                        <span>{diffResult.branch_a.total_latency_ms}ms</span>
                        <span>{diffResult.branch_b.total_latency_ms}ms</span>
                      </div>
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Tokens</span>
                        <span>{diffResult.branch_a.total_tokens}</span>
                        <span>{diffResult.branch_b.total_tokens}</span>
                      </div>
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Faults</span>
                        <span className={diffResult.branch_a.fault_count ? 'text-red-400' : ''}>
                          {diffResult.branch_a.fault_count}
                        </span>
                        <span className={diffResult.branch_b.fault_count ? 'text-red-400' : ''}>
                          {diffResult.branch_b.fault_count}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 px-3 py-2">
                        <span className="text-zinc-400">Tools</span>
                        <span className="truncate" title={diffResult.branch_a.tools_called.join(' → ')}>
                          {diffResult.branch_a.tools_called.join(' → ') || 'none'}
                        </span>
                        <span className="truncate" title={diffResult.branch_b.tools_called.join(' → ')}>
                          {diffResult.branch_b.tools_called.join(' → ') || 'none'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div>
                      <div className="flex items-center justify-between font-mono text-[10px] uppercase text-sky-400 mb-1">
                        <span>Branch A Output (#{diffResult.branch_a.leaf_id})</span>
                        <CopyButton text={diffResult.branch_a.final_answer} />
                      </div>
                      <div className="bg-zinc-900/70 border border-sky-900/50 rounded-lg p-3 whitespace-pre-wrap leading-relaxed text-zinc-200 max-h-44 overflow-y-auto">
                        {diffResult.branch_a.final_answer || 'No final synthesis text.'}
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between font-mono text-[10px] uppercase text-amber-400 mb-1">
                        <span>Branch B Output (#{diffResult.branch_b.leaf_id})</span>
                        <CopyButton text={diffResult.branch_b.final_answer} />
                      </div>
                      <div className="bg-zinc-900/70 border border-amber-900/50 rounded-lg p-3 whitespace-pre-wrap leading-relaxed text-zinc-200 max-h-44 overflow-y-auto">
                        {diffResult.branch_b.final_answer || 'No final synthesis text.'}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : selectedNode ? (
            <>
              <div className="p-4 border-b border-zinc-800/90 bg-zinc-900/30">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-amber-400">
                    NODE #{selectedNode.id}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {selectedNode.is_fault_injected && (
                      <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-red-950 text-red-300 border border-red-700">
                        FAULT
                      </span>
                    )}
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-200">
                      {selectedNode.branch_label} · d={selectedNode.depth}
                    </span>
                  </div>
                </div>

                {selectedGroup.length > 1 && (
                  <div className="mt-3 pt-2.5 border-t border-zinc-800/80">
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-purple-300 mb-1.5">
                      <Repeat className="w-3 h-3" />
                      <span>FOLDED LOOP ({selectedGroup.length} ITERATIONS)</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedGroup.map((item, idx) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => setSelectedNodeId(item.id)}
                          className={`px-2 py-0.5 rounded text-[10px] font-mono cursor-pointer border transition ${
                            item.id === selectedNode.id
                              ? 'bg-purple-600 text-white border-purple-400 font-bold'
                              : 'bg-zinc-900 text-zinc-400 border-zinc-700 hover:text-zinc-200'
                          }`}
                        >
                          #{idx + 1} (d={item.depth})
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mt-3 grid grid-cols-4 gap-1.5 font-mono text-[10px]">
                  <div className="bg-zinc-900/90 border border-zinc-800 rounded px-2 py-1.5">
                    <div className="text-zinc-500">TYPE</div>
                    <div className="text-zinc-200 font-semibold truncate">{selectedNode.node_type}</div>
                  </div>
                  <div className="bg-zinc-900/90 border border-zinc-800 rounded px-2 py-1.5">
                    <div className="text-zinc-500">MODEL</div>
                    <div className="text-zinc-200 font-semibold truncate">{selectedNode.provider || '—'}</div>
                  </div>
                  <div className="bg-zinc-900/90 border border-zinc-800 rounded px-2 py-1.5">
                    <div className="text-zinc-500">LATENCY</div>
                    <div className="text-zinc-200 font-semibold">
                      {selectedNode.payload?.latency_ms != null ? `${selectedNode.payload.latency_ms}ms` : '—'}
                    </div>
                  </div>
                  <div className="bg-zinc-900/90 border border-zinc-800 rounded px-2 py-1.5">
                    <div className="text-zinc-500">TOKENS</div>
                    <div className="text-zinc-200 font-semibold">
                      {selectedNode.payload?.tokens_used ?? '—'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
                {selectedNode.payload?.tool_calls?.length > 0 && (
                  <div>
                    <div className="flex items-center justify-between font-mono text-[10px] uppercase text-zinc-400 mb-1.5">
                      <span>Planned Tool Calls</span>
                      <CopyButton text={JSON.stringify(selectedNode.payload.tool_calls, null, 2)} />
                    </div>
                    <pre className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-3 overflow-x-auto text-[11px] text-sky-300 font-mono leading-relaxed">
                      {JSON.stringify(selectedNode.payload.tool_calls, null, 2)}
                    </pre>
                  </div>
                )}

                {selectedNode.payload?.content && (
                  <div>
                    <div className="flex items-center justify-between font-mono text-[10px] uppercase text-zinc-400 mb-1.5">
                      <span>{selectedNode.node_type === 'tool' ? 'Tool Observation' : 'Content'}</span>
                      <CopyButton text={selectedNode.payload.content} />
                    </div>
                    <div className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-3.5 whitespace-pre-wrap leading-relaxed text-zinc-200">
                      {selectedNode.payload.content}
                    </div>
                  </div>
                )}
              </div>

              {/* Counterfactual Fork Dock */}
              <form
                onSubmit={handleForkRun}
                className="p-4 border-t border-zinc-800 bg-zinc-900/60 space-y-2.5 shrink-0"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold text-amber-400 flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5" />
                    FORK FROM #{selectedNode.id}
                  </span>
                  <div className="h-6 bg-zinc-950 border border-zinc-800 rounded p-0.5 flex items-center font-mono text-[10px]">
                    <button
                      type="button"
                      onClick={() => setForkProvider('gemini')}
                      className={`px-2 h-full rounded cursor-pointer ${
                        forkProvider === 'gemini'
                          ? 'bg-zinc-800 text-sky-300 font-semibold'
                          : 'text-zinc-400'
                      }`}
                    >
                      Gemini
                    </button>
                    <button
                      type="button"
                      onClick={() => setForkProvider('groq')}
                      className={`px-2 h-full rounded cursor-pointer ${
                        forkProvider === 'groq'
                          ? 'bg-zinc-800 text-amber-300 font-semibold'
                          : 'text-zinc-400'
                      }`}
                    >
                      Groq
                    </button>
                  </div>
                </div>
                <textarea
                  rows={2}
                  value={forkPrompt}
                  onChange={(e) => setForkPrompt(e.target.value)}
                  placeholder="Inject a counterfactual constraint, follow-up, or switch models at this node..."
                  className="w-full bg-zinc-950 border border-zinc-700/90 rounded-lg p-2.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="submit"
                  disabled={isStreaming || !forkPrompt.trim()}
                  className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-45 text-zinc-950 font-semibold text-xs py-2.5 rounded-lg cursor-pointer transition"
                >
                  {isStreaming ? 'Creating Branch...' : 'Create Counterfactual Branch'}
                </button>
              </form>
            </>
          ) : (
            <div className="h-full flex items-center justify-center p-6 text-center text-xs font-mono text-zinc-500">
              Select any state in the DAG to inspect its metadata, switch loop iterations, or fork a branch.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <CanvasWorkspace />
    </ReactFlowProvider>
  );
}
