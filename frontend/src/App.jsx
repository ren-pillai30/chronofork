import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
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
  CheckCircle2,
  Clock,
  Cpu,
  GitBranch,
  GitCompareArrows,
  Hand,
  Loader2,
  Play,
  ShieldAlert,
  Terminal,
  User,
  Wrench,
  XCircle,
} from 'lucide-react';

const API_BASE = 'http://127.0.0.1:8000';
const NODE_WIDTH = 260;
const NODE_HEIGHT = 96;

function layoutTree(rawNodes, selectedId, pendingStep, lcaHighlight) {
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

  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: 'TB', nodesep: 45, ranksep: 65 });

  allNodes.forEach((n) => {
    g.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  });

  const pathASet = new Set(lcaHighlight?.pathA || []);
  const pathBSet = new Set(lcaHighlight?.pathB || []);

  const edges = [];
  allNodes.forEach((n) => {
    if (n.parent_id) {
      g.setEdge(n.parent_id, n.id);
      const isPending = n.id === '__pending__';
      const isFork = n.branch_label !== 'main';
      const inDiffA = pathASet.has(n.id);
      const inDiffB = pathBSet.has(n.id);

      let strokeColor = isPending
        ? '#38bdf8'
        : n.is_fault_injected
        ? '#ef4444'
        : isFork
        ? '#f59e0b'
        : '#52525b';
      if (inDiffA) strokeColor = '#38bdf8';
      if (inDiffB) strokeColor = '#f59e0b';

      edges.push({
        id: `${n.parent_id}-${n.id}`,
        source: n.parent_id,
        target: n.id,
        animated: isPending || inDiffA || inDiffB,
        style: {
          stroke: strokeColor,
          strokeWidth: isPending || isFork || n.is_fault_injected || inDiffA || inDiffB ? 2.2 : 1.5,
          strokeDasharray: isPending ? '5 5' : undefined,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: strokeColor,
        },
      });
    }
  });

  dagre.layout(g);

  const nodes = allNodes.map((n) => {
    const pos = g.node(n.id);
    const diffRole =
      lcaHighlight?.lcaId === n.id
        ? 'LCA'
        : pathASet.has(n.id)
        ? 'A'
        : pathBSet.has(n.id)
        ? 'B'
        : null;
    return {
      id: n.id,
      type: 'dagNode',
      position: { x: pos.x - NODE_WIDTH / 2, y: pos.y - NODE_HEIGHT / 2 },
      data: { raw: n, selected: n.id === selectedId, diffRole },
    };
  });

  return { nodes, edges };
}

function DagNode({ data }) {
  const { raw, selected, diffRole } = data;
  const { node_type, branch_label, provider, payload, id, depth, is_fault_injected } = raw;

  if (node_type === 'pending') {
    return (
      <div className="w-[260px] rounded-lg border-2 border-dashed border-sky-400/80 bg-sky-950/30 px-3 py-2.5 text-left shadow-lg animate-pulse">
        <Handle type="target" position={Position.Top} className="!bg-sky-400 !w-2 !h-2" />
        <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono uppercase tracking-wider text-sky-300">
          <span className="flex items-center gap-1.5 font-semibold">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
            IN-FLIGHT
          </span>
          <span className="px-1.5 py-0.5 rounded text-[9px] bg-sky-900/70 text-sky-200">
            {branch_label}
          </span>
        </div>
        <p className="mt-2 text-xs font-mono text-sky-100 line-clamp-2">
          {payload?.content || 'Processing...'}
        </p>
        <div className="mt-2 text-[10px] font-mono text-sky-400/80">
          streaming · d={depth}
        </div>
      </div>
    );
  }

  const isToolCall = node_type === 'assistant' && payload?.tool_calls?.length > 0;
  const isFinal = node_type === 'assistant' && !isToolCall;

  let badge = 'USER';
  let border = 'border-zinc-700 bg-zinc-900';
  let Icon = User;

  if (is_fault_injected) {
    badge = `FAULT (${payload?.name || 'TOOL'})`;
    border = 'border-red-600/90 bg-red-950/30';
    Icon = AlertTriangle;
  } else if (node_type === 'tool') {
    badge = payload?.name || 'TOOL';
    border = 'border-emerald-800/80 bg-zinc-900';
    Icon = Wrench;
  } else if (isToolCall) {
    badge = `PLAN (${payload.tool_calls.map((t) => t.name).join(', ')})`;
    border = 'border-sky-800/80 bg-zinc-900';
    Icon = Cpu;
  } else if (isFinal) {
    badge = 'FINAL ANSWER';
    border = 'border-zinc-500 bg-zinc-900';
    Icon = Bot;
  }

  let ringClass = selected ? 'ring-2 ring-amber-400 border-amber-400' : 'hover:border-zinc-500';
  if (diffRole === 'LCA') ringClass = 'ring-2 ring-purple-400 border-purple-400';
  else if (diffRole === 'A') ringClass = 'ring-2 ring-sky-400 border-sky-400';
  else if (diffRole === 'B') ringClass = 'ring-2 ring-amber-400 border-amber-400';

  const preview =
    node_type === 'tool'
      ? (payload?.content || '').slice(0, 72)
      : isToolCall
      ? JSON.stringify(payload.tool_calls[0]?.args || {}).slice(0, 72)
      : (payload?.content || '').slice(0, 72);

  return (
    <div className={`w-[260px] rounded-lg border px-3 py-2.5 text-left shadow-md transition ${border} ${ringClass}`}>
      <Handle type="target" position={Position.Top} className="!bg-zinc-500 !w-2 !h-2" />
      <div className="flex items-center justify-between gap-1.5 text-[10px] font-mono uppercase tracking-wider text-zinc-400">
        <span className={`flex items-center gap-1 truncate font-semibold ${is_fault_injected ? 'text-red-300' : 'text-zinc-200'}`}>
          <Icon className="w-3 h-3 shrink-0" />
          <span className="truncate">{badge}</span>
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {diffRole && (
            <span
              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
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
            className={`px-1.5 py-0.5 rounded text-[9px] ${
              branch_label === 'main'
                ? 'bg-zinc-800 text-zinc-300'
                : 'bg-amber-950/90 text-amber-300 border border-amber-700/50'
            }`}
          >
            {branch_label}
          </span>
        </div>
      </div>

      <p className="mt-1.5 text-xs text-zinc-300 line-clamp-2 leading-snug">
        {preview || '—'}
      </p>

      <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-zinc-500">
        <span>
          #{id} · d={depth}
        </span>
        <span>
          {provider ? `${provider}` : ''}
          {payload?.latency_ms ? ` · ${payload.latency_ms}ms` : ''}
        </span>
      </div>
      <Handle type="source" position={Position.Bottom} className="!bg-zinc-500 !w-2 !h-2" />
    </div>
  );
}

function CanvasWorkspace() {
  const { fitView } = useReactFlow();
  const [sessions, setSessions] = useState([]);
  const [activeSession, setActiveSession] = useState(null);
  const [rawNodes, setRawNodes] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [pendingStep, setPendingStep] = useState(null);

  const [prompt, setPrompt] = useState('');
  const [provider, setProvider] = useState('groq');
  const [forkPrompt, setForkPrompt] = useState('');
  const [forkProvider, setForkProvider] = useState('gemini');

  // Chaos Fault Injection & HITL Breakpoints
  const [faultTool, setFaultTool] = useState('');
  const [faultType, setFaultType] = useState('429');
  const [pauseOnTools, setPauseOnTools] = useState(false);
  const [breakpointData, setBreakpointData] = useState(null);
  const [editedArgsJson, setEditedArgsJson] = useState('');

  // Milestone 5: LCA Branch Diff State
  const [drawerTab, setDrawerTab] = useState('inspect'); // 'inspect' | 'diff'
  const [diffNodeA, setDiffNodeA] = useState('');
  const [diffNodeB, setDiffNodeB] = useState('');
  const [diffResult, setDiffResult] = useState(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  const nodeTypes = useMemo(() => ({ dagNode: DagNode }), []);

  // Compute leaf nodes (nodes that have no children in the DAG) for quick diff selection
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

  // Auto-populate default Branch A and Branch B leaves when tree updates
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
      lcaHighlight
    );
    setNodes(laidOutNodes);
    setEdges(laidOutEdges);
    if (laidOutNodes.length > 0) {
      const timer = setTimeout(() => {
        fitView({ duration: 300, padding: 0.2 });
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [rawNodes, selectedNodeId, pendingStep, lcaHighlight, setNodes, setEdges, fitView]);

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

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-950 text-zinc-100 overflow-hidden">
      {/* Primary Top Bar */}
      <header className="border-b border-zinc-800 bg-zinc-900/90 px-4 py-2.5 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 mr-1">
          <GitBranch className="w-5 h-5 text-amber-400" />
          <span className="font-mono font-bold tracking-tight text-sm">CHRONOFORK</span>
        </div>

        <select
          value={activeSession?.id || ''}
          onChange={(e) => loadSessionTree(e.target.value)}
          className="bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-200 max-w-[200px]"
        >
          <option value="" disabled>
            Load saved tree ({sessions.length})
          </option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              [{s.id}] {s.title}
            </option>
          ))}
        </select>

        <form onSubmit={handleStartRun} className="flex-1 flex items-center gap-2 min-w-[280px]">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Start a new live agent run (e.g., Check weather & 3 cafes in Chennai)..."
            className="flex-1 bg-zinc-950 border border-zinc-700 rounded px-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-400"
          />
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="bg-zinc-950 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-200"
          >
            <option value="groq">groq (gpt-oss-120b)</option>
            <option value="gemini">gemini (3.5-flash-lite)</option>
          </select>
          <button
            type="submit"
            disabled={isStreaming}
            className="flex items-center gap-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs px-3.5 py-1.5 rounded cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            {isStreaming ? 'Streaming...' : 'Run'}
          </button>
        </form>
      </header>

      {/* Chaos Fault Injection & HITL Controls Bar */}
      <div className="border-b border-zinc-800/90 bg-zinc-950 px-4 py-1.5 flex flex-wrap items-center justify-between gap-4 text-xs font-mono">
        <div className="flex items-center gap-2">
          <ShieldAlert className={`w-3.5 h-3.5 ${faultTool ? 'text-red-400' : 'text-zinc-500'}`} />
          <span className="text-zinc-400">CHAOS FAULT:</span>
          <select
            value={faultTool}
            onChange={(e) => setFaultTool(e.target.value)}
            className="bg-zinc-900 border border-zinc-700 rounded px-2 py-0.5 text-[11px] text-zinc-200"
          >
            <option value="">None (Healthy Tools)</option>
            <option value="get_weather_and_places">get_weather_and_places</option>
            <option value="web_search">web_search</option>
            <option value="fetch_webpage">fetch_webpage</option>
            <option value="calculate_math">calculate_math</option>
          </select>
          {faultTool && (
            <select
              value={faultType}
              onChange={(e) => setFaultType(e.target.value)}
              className="bg-red-950/60 border border-red-700/70 rounded px-2 py-0.5 text-[11px] text-red-200"
            >
              <option value="429">429 Rate Limit</option>
              <option value="503">503 Timeout</option>
              <option value="corrupt">Corrupt Payload</option>
            </select>
          )}
        </div>

        <label className="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={pauseOnTools}
            onChange={(e) => setPauseOnTools(e.target.checked)}
            className="accent-amber-500"
          />
          <Hand className={`w-3.5 h-3.5 ${pauseOnTools ? 'text-amber-400' : 'text-zinc-500'}`} />
          <span className={pauseOnTools ? 'text-amber-300' : 'text-zinc-400'}>
            HITL Breakpoint (Pause Before Tool Execution)
          </span>
        </label>
      </div>

      {pendingStep && (
        <div className="bg-sky-950/70 border-b border-sky-800/70 px-4 py-1.5 text-xs text-sky-200 font-mono flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
          <span>{pendingStep.label}</span>
        </div>
      )}

      {errorMsg && (
        <div className="bg-red-950/80 border-b border-red-800 px-4 py-2 text-xs text-red-200 font-mono">
          Error: {errorMsg}
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="flex-1 flex overflow-hidden">
        <div className="flex-1 relative">
          {rawNodes.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-zinc-500 text-xs font-mono gap-2 p-6 text-center">
              <Terminal className="w-8 h-8 text-zinc-700" />
              <p>Submit a prompt above or load a saved CoW tree from the dropdown.</p>
              <p className="text-zinc-600">
                Fork branches from any node, then switch to LCA Diff to compare trajectories.
              </p>
            </div>
          ) : (
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeClick={(_, node) => {
                if (node.id !== '__pending__') {
                  setSelectedNodeId(node.id);
                  if (!breakpointData) setDrawerTab('inspect');
                }
              }}
              fitView
              colorMode="dark"
            >
              <Background color="#27272a" gap={20} />
              <Controls />
              <MiniMap nodeColor="#3f3f46" maskColor="rgba(9, 9, 11, 0.75)" />
            </ReactFlow>
          )}
        </div>

        {/* Right Sidebar: Mode Switcher + Inspector / HITL / LCA Diff */}
        <aside className="w-[430px] border-l border-zinc-800 bg-zinc-900/60 flex flex-col overflow-hidden">
          {!breakpointData && rawNodes.length > 0 && (
            <div className="grid grid-cols-2 border-b border-zinc-800 bg-zinc-950/80 font-mono text-xs">
              <button
                type="button"
                onClick={() => setDrawerTab('inspect')}
                className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 cursor-pointer transition ${
                  drawerTab === 'inspect'
                    ? 'border-amber-400 text-amber-300 bg-zinc-900/60'
                    : 'border-transparent text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                Node & Fork
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('diff')}
                className={`py-2.5 flex items-center justify-center gap-1.5 border-b-2 cursor-pointer transition ${
                  drawerTab === 'diff'
                    ? 'border-purple-400 text-purple-300 bg-zinc-900/60'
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
                Execution is halted before running the planned tool call(s). Inspect or edit the JSON arguments below, then approve or reject.
              </p>
              <textarea
                rows={10}
                value={editedArgsJson}
                onChange={(e) => setEditedArgsJson(e.target.value)}
                className="w-full bg-zinc-950 border border-amber-600/60 rounded p-2.5 font-mono text-[11px] text-sky-300 focus:outline-none"
              />
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleResumeBreakpoint(false)}
                  disabled={isStreaming}
                  className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs py-2 rounded cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Approve & Resume
                </button>
                <button
                  type="button"
                  onClick={() => handleResumeBreakpoint(true)}
                  disabled={isStreaming}
                  className="flex items-center justify-center gap-1.5 bg-red-600 hover:bg-red-500 text-white font-semibold text-xs px-3 py-2 rounded cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Reject
                </button>
              </div>
            </div>
          ) : drawerTab === 'diff' && rawNodes.length > 0 ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div>
                  <label className="block text-[10px] text-sky-400 mb-1">BRANCH A LEAF</label>
                  <select
                    value={diffNodeA}
                    onChange={(e) => setDiffNodeA(e.target.value)}
                    className="w-full bg-zinc-950 border border-sky-700/70 rounded px-2 py-1.5 text-[11px] text-zinc-200"
                  >
                    {(leafNodes.length ? leafNodes : rawNodes).map((n) => (
                      <option key={n.id} value={n.id}>
                        #{n.id} ({n.branch_label} · d={n.depth})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-amber-400 mb-1">BRANCH B LEAF</label>
                  <select
                    value={diffNodeB}
                    onChange={(e) => setDiffNodeB(e.target.value)}
                    className="w-full bg-zinc-950 border border-amber-700/70 rounded px-2 py-1.5 text-[11px] text-zinc-200"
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
                  <div className="rounded border border-purple-700/60 bg-purple-950/25 p-2.5 font-mono">
                    <div className="flex items-center justify-between text-[11px] text-purple-300 font-semibold">
                      <span>LCA FORK POINT: #{diffResult.lca_node.id}</span>
                      <span>shared depth = {diffResult.shared_prefix_depth}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-300 line-clamp-2 font-sans">
                      {diffResult.lca_node.preview || `(${diffResult.lca_node.node_type})`}
                    </p>
                  </div>

                  {/* Side-by-Side Post-LCA Metrics Table */}
                  <div className="rounded border border-zinc-800 bg-zinc-950 overflow-hidden font-mono text-[11px]">
                    <div className="grid grid-cols-3 border-b border-zinc-800 bg-zinc-900/90 px-2.5 py-1.5 text-[10px] text-zinc-400">
                      <span>METRIC (POST-LCA)</span>
                      <span className="text-sky-400">A ({diffResult.branch_a.branch_label})</span>
                      <span className="text-amber-400">B ({diffResult.branch_b.branch_label})</span>
                    </div>
                    <div className="divide-y divide-zinc-800/80">
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
                        <span className="text-zinc-400">Providers</span>
                        <span>{diffResult.branch_a.providers.join(', ') || '—'}</span>
                        <span>{diffResult.branch_b.providers.join(', ') || '—'}</span>
                      </div>
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
                        <span className="text-zinc-400">Steps</span>
                        <span>{diffResult.branch_a.step_count}</span>
                        <span>{diffResult.branch_b.step_count}</span>
                      </div>
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
                        <span className="text-zinc-400">Latency</span>
                        <span>{diffResult.branch_a.total_latency_ms}ms</span>
                        <span>{diffResult.branch_b.total_latency_ms}ms</span>
                      </div>
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
                        <span className="text-zinc-400">Tokens</span>
                        <span>{diffResult.branch_a.total_tokens}</span>
                        <span>{diffResult.branch_b.total_tokens}</span>
                      </div>
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
                        <span className="text-zinc-400">Faults</span>
                        <span className={diffResult.branch_a.fault_count ? 'text-red-400' : ''}>
                          {diffResult.branch_a.fault_count}
                        </span>
                        <span className={diffResult.branch_b.fault_count ? 'text-red-400' : ''}>
                          {diffResult.branch_b.fault_count}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 px-2.5 py-1.5">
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

                  {/* Side-by-Side Final Answers */}
                  <div className="space-y-2">
                    <div>
                      <div className="font-mono text-[10px] uppercase text-sky-400 mb-1">
                        Branch A Output (#{diffResult.branch_a.leaf_id})
                      </div>
                      <div className="bg-zinc-950 border border-sky-900/50 rounded p-2.5 whitespace-pre-wrap leading-relaxed text-zinc-200 max-h-40 overflow-y-auto">
                        {diffResult.branch_a.final_answer || 'No final synthesis text.'}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase text-amber-400 mb-1">
                        Branch B Output (#{diffResult.branch_b.leaf_id})
                      </div>
                      <div className="bg-zinc-950 border border-amber-900/50 rounded p-2.5 whitespace-pre-wrap leading-relaxed text-zinc-200 max-h-40 overflow-y-auto">
                        {diffResult.branch_b.final_answer || 'No final synthesis text.'}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : selectedNode ? (
            <>
              <div className="p-4 border-b border-zinc-800">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold text-amber-400">
                    NODE #{selectedNode.id}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {selectedNode.is_fault_injected && (
                      <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-red-950 text-red-300 border border-red-700">
                        FAULT INJECTED
                      </span>
                    )}
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      {selectedNode.branch_label} · d={selectedNode.depth}
                    </span>
                  </div>
                </div>
                <div className="mt-2 flex items-center gap-4 text-[11px] font-mono text-zinc-400">
                  <span className="flex items-center gap-1">
                    <Activity className="w-3 h-3" /> {selectedNode.node_type}
                  </span>
                  {selectedNode.provider && <span>{selectedNode.provider}</span>}
                  {selectedNode.payload?.latency_ms != null && (
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {selectedNode.payload.latency_ms}ms
                    </span>
                  )}
                  {selectedNode.payload?.tokens_used != null && (
                    <span>{selectedNode.payload.tokens_used} tok</span>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                {selectedNode.payload?.tool_calls?.length > 0 && (
                  <div>
                    <div className="font-mono text-[10px] uppercase text-zinc-400 mb-1">
                      Planned Tool Calls
                    </div>
                    <pre className="bg-zinc-950 border border-zinc-800 rounded p-2.5 overflow-x-auto text-[11px] text-sky-300 font-mono">
                      {JSON.stringify(selectedNode.payload.tool_calls, null, 2)}
                    </pre>
                  </div>
                )}

                {selectedNode.payload?.content && (
                  <div>
                    <div className="font-mono text-[10px] uppercase text-zinc-400 mb-1">
                      {selectedNode.node_type === 'tool' ? 'Tool Observation' : 'Content'}
                    </div>
                    <div className="bg-zinc-950 border border-zinc-800 rounded p-3 whitespace-pre-wrap leading-relaxed text-zinc-200">
                      {selectedNode.payload.content}
                    </div>
                  </div>
                )}
              </div>

              <form
                onSubmit={handleForkRun}
                className="p-4 border-t border-zinc-800 bg-zinc-950/90 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold text-amber-400 flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5" />
                    FORK FROM #{selectedNode.id}
                  </span>
                  <select
                    value={forkProvider}
                    onChange={(e) => setForkProvider(e.target.value)}
                    className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-[11px] font-mono text-zinc-200"
                  >
                    <option value="gemini">gemini</option>
                    <option value="groq">groq</option>
                  </select>
                </div>
                <textarea
                  rows={2}
                  value={forkPrompt}
                  onChange={(e) => setForkPrompt(e.target.value)}
                  placeholder="Inject counterfactual constraint or follow-up at this exact node..."
                  className="w-full bg-zinc-900 border border-zinc-700 rounded p-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="submit"
                  disabled={isStreaming || !forkPrompt.trim()}
                  className="w-full bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs py-2 rounded cursor-pointer"
                >
                  {isStreaming ? 'Branching...' : 'Create Counterfactual Branch'}
                </button>
              </form>
            </>
          ) : (
            <div className="h-full flex items-center justify-center p-6 text-center text-xs font-mono text-zinc-500">
              Select any node in the DAG to inspect its exact payload and fork a branch.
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
