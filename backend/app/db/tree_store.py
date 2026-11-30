from sqlalchemy import select
from sqlalchemy.orm import Session
from app.db.models import ExecutionNode, ResearchSession

def create_session(db: Session, title: str) -> ResearchSession:
    session = ResearchSession(title=title[:120])
    db.add(session)
    db.commit()
    db.refresh(session)
    return session

def append_node(
    db: Session,
    session_id: str,
    parent_id: str | None,
    node_type: str,
    payload: dict,
    branch_label: str = "main",
    provider: str | None = None,
    is_fault_injected: bool = False,
) -> ExecutionNode:
    depth = 0
    if parent_id:
        parent = db.get(ExecutionNode, parent_id)
        if not parent:
            raise ValueError(f"Parent node {parent_id} not found")
        depth = parent.depth + 1

    node = ExecutionNode(
        session_id=session_id,
        parent_id=parent_id,
        depth=depth,
        branch_label=branch_label,
        node_type=node_type,
        provider=provider,
        payload=payload,
        is_fault_injected=is_fault_injected,
    )
    db.add(node)
    db.commit()
    db.refresh(node)
    return node

def get_lineage(db: Session, leaf_node_id: str) -> list[ExecutionNode]:
    """Walk parent pointers from leaf to root in O(depth) time, returning root -> leaf."""
    chain: list[ExecutionNode] = []
    curr = db.get(ExecutionNode, leaf_node_id)
    while curr is not None:
        chain.append(curr)
        curr = db.get(ExecutionNode, curr.parent_id) if curr.parent_id else None
    chain.reverse()
    return chain

def get_session_tree(db: Session, session_id: str) -> list[ExecutionNode]:
    stmt = (
        select(ExecutionNode)
        .where(ExecutionNode.session_id == session_id)
        .order_by(ExecutionNode.depth.asc(), ExecutionNode.created_at.asc())
    )
    return list(db.scalars(stmt).all())

def lineage_to_messages(lineage: list[ExecutionNode]) -> list[dict]:
    """Reconstruct provider-agnostic chat history from a root-to-leaf CoW path."""
    messages: list[dict] = []
    for node in lineage:
        p = node.payload
        if node.node_type == "user":
            messages.append({"role": "user", "content": p.get("content", "")})
        elif node.node_type == "assistant":
            messages.append({
                "role": "assistant",
                "content": p.get("content", ""),
                "tool_calls": p.get("tool_calls", []),
                "gemini_content": p.get("gemini_content"),
            })
        elif node.node_type == "tool":
            messages.append({
                "role": "tool",
                "tool_call_id": p.get("tool_call_id", ""),
                "name": p.get("name", ""),
                "content": p.get("content", ""),
            })
    return messages

def _summarize_divergent_path(nodes: list[ExecutionNode]) -> dict:
    total_latency_ms = 0
    total_tokens = 0
    tools_called: list[str] = []
    fault_count = 0
    providers: list[str] = []
    final_answer = ""

    for n in nodes:
        if n.provider and n.provider not in providers:
            providers.append(n.provider)
        if n.is_fault_injected:
            fault_count += 1
        p = n.payload or {}
        total_latency_ms += int(p.get("latency_ms") or 0)
        total_tokens += int(p.get("tokens_used") or 0)
        if n.node_type == "tool" and p.get("name"):
            tools_called.append(p["name"])
        if n.node_type == "assistant" and not p.get("tool_calls"):
            final_answer = p.get("content", "")

    return {
        "leaf_id": nodes[-1].id if nodes else None,
        "branch_label": nodes[-1].branch_label if nodes else "shared",
        "step_count": len(nodes),
        "total_latency_ms": total_latency_ms,
        "total_tokens": total_tokens,
        "tools_called": tools_called,
        "fault_count": fault_count,
        "providers": providers,
        "final_answer": final_answer,
        "node_ids": [n.id for n in nodes],
    }

def compute_lca_diff(db: Session, session_id: str, node_a_id: str, node_b_id: str) -> dict:
    """Find Lowest Common Ancestor of two nodes and compute post-fork telemetry & output deltas."""
    lineage_a = get_lineage(db, node_a_id)
    lineage_b = get_lineage(db, node_b_id)

    if not lineage_a or not lineage_b:
        raise ValueError("One or both nodes do not exist")
    if lineage_a[0].session_id != session_id or lineage_b[0].session_id != session_id:
        raise ValueError("Nodes do not belong to the specified session")

    lca_idx = 0
    limit = min(len(lineage_a), len(lineage_b))
    while lca_idx < limit and lineage_a[lca_idx].id == lineage_b[lca_idx].id:
        lca_idx += 1

    if lca_idx == 0:
        raise ValueError("Nodes do not share a common root")

    lca_node = lineage_a[lca_idx - 1]
    div_a = lineage_a[lca_idx:]
    div_b = lineage_b[lca_idx:]

    summary_a = _summarize_divergent_path(div_a if div_a else [lca_node])
    summary_b = _summarize_divergent_path(div_b if div_b else [lca_node])

    return {
        "lca_node": {
            "id": lca_node.id,
            "depth": lca_node.depth,
            "node_type": lca_node.node_type,
            "branch_label": lca_node.branch_label,
            "preview": (lca_node.payload or {}).get("content", "")[:140],
        },
        "shared_prefix_depth": lca_node.depth,
        "branch_a": summary_a,
        "branch_b": summary_b,
        "deltas": {
            "latency_ms_diff": summary_b["total_latency_ms"] - summary_a["total_latency_ms"],
            "tokens_diff": summary_b["total_tokens"] - summary_a["total_tokens"],
            "steps_diff": summary_b["step_count"] - summary_a["step_count"],
        },
    }
