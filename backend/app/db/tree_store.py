from sqlalchemy import select
from sqlalchemy.orm import Session
from app.db.models import ExecutionNode, ResearchSession

def create_session(db: Session, title: str) -> ResearchSession:
    session = ResearchSession(title=title[:200])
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
    chain = []
    curr = db.get(ExecutionNode, leaf_node_id)
    while curr:
        chain.append(curr)
        curr = db.get(ExecutionNode, curr.parent_id) if curr.parent_id else None
    chain.reverse()
    return chain

def lineage_to_messages(nodes: list[ExecutionNode]) -> list[dict]:
    messages = []
    for n in nodes:
        p = n.payload
        if n.node_type == "user":
            messages.append({"role": "user", "content": p.get("content", "")})
        elif n.node_type == "assistant":
            msg = {
                "role": "assistant",
                "content": p.get("content", ""),
                "tool_calls": p.get("tool_calls", []),
            }
            if p.get("gemini_content"):
                msg["gemini_content"] = p["gemini_content"]
            messages.append(msg)
        elif n.node_type == "tool":
            messages.append({
                "role": "tool",
                "tool_call_id": p["tool_call_id"],
                "name": p["name"],
                "content": p["content"],
            })
    return messages

def get_session_tree(db: Session, session_id: str) -> list[ExecutionNode]:
    stmt = (
        select(ExecutionNode)
        .where(ExecutionNode.session_id == session_id)
        .order_by(ExecutionNode.depth.asc(), ExecutionNode.created_at.asc())
    )
    return list(db.scalars(stmt).all())
