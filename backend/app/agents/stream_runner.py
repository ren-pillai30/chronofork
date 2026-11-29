import json
from typing import Generator
from sqlalchemy.orm import Session
from app.agents.llm_router import TOOLS, generate_step
from app.db.models import ExecutionNode
from app.db.tree_store import append_node, get_lineage, lineage_to_messages

def serialize_node(node: ExecutionNode) -> dict:
    clean_payload = {k: v for k, v in node.payload.items() if k != "gemini_content"}
    return {
        "id": node.id,
        "session_id": node.session_id,
        "parent_id": node.parent_id,
        "depth": node.depth,
        "branch_label": node.branch_label,
        "node_type": node.node_type,
        "provider": node.provider,
        "payload": clean_payload,
        "is_fault_injected": node.is_fault_injected,
        "created_at": node.created_at.isoformat(),
    }

def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"

def stream_from_node(
    db: Session,
    session_id: str,
    leaf_node_id: str,
    branch_label: str = "main",
    provider: str = "gemini",
    max_steps: int = 8,
) -> Generator[str, None, None]:
    try:
        lineage = get_lineage(db, leaf_node_id)
        messages = lineage_to_messages(lineage)
        seen_calls = {
            f"{tc['name']}:{tc['args']}"
            for m in messages
            if m["role"] == "assistant"
            for tc in m.get("tool_calls", [])
        }
        curr_id = leaf_node_id

        for step in range(1, max_steps + 1):
            yield _sse("step_started", {
                "parent_id": curr_id,
                "branch_label": branch_label,
                "phase": "thinking",
                "label": f"[{provider}] Reasoning (step {step})...",
            })

            res = generate_step(messages, provider=provider)
            asst_node = append_node(
                db,
                session_id=session_id,
                parent_id=curr_id,
                node_type="assistant",
                branch_label=branch_label,
                provider=provider,
                payload={
                    "content": res["content"],
                    "tool_calls": res["tool_calls"],
                    "latency_ms": res["latency_ms"],
                    "tokens_used": res["tokens_used"],
                    "gemini_content": res.get("gemini_content"),
                },
            )
            curr_id = asst_node.id
            messages.append({
                "role": "assistant",
                "content": res["content"],
                "tool_calls": res["tool_calls"],
                "gemini_content": res.get("gemini_content"),
            })
            yield _sse("node_created", serialize_node(asst_node))

            if not res["tool_calls"]:
                yield _sse("done", {"leaf_node_id": curr_id, "session_id": session_id})
                return

            for tc in res["tool_calls"]:
                yield _sse("step_started", {
                    "parent_id": curr_id,
                    "branch_label": branch_label,
                    "phase": "tool",
                    "label": f"Running {tc['name']}...",
                })

                sig = f"{tc['name']}:{tc['args']}"
                if sig in seen_calls:
                    obs = "BLOCKED: Never repeat this exact call. Switch to web_search or another tool now."
                else:
                    seen_calls.add(sig)
                    fn = TOOLS.get(tc["name"])
                    obs = fn(**tc["args"]) if fn else f"Error: Unknown tool {tc['name']}"

                tool_node = append_node(
                    db,
                    session_id=session_id,
                    parent_id=curr_id,
                    node_type="tool",
                    branch_label=branch_label,
                    provider=provider,
                    payload={"tool_call_id": tc["id"], "name": tc["name"], "content": obs},
                )
                curr_id = tool_node.id
                messages.append({"role": "tool", "tool_call_id": tc["id"], "name": tc["name"], "content": obs})
                yield _sse("node_created", serialize_node(tool_node))

        yield _sse("done", {"leaf_node_id": curr_id, "session_id": session_id, "stopped": "max_steps"})
    except Exception as e:
        yield _sse("error", {"message": f"{type(e).__name__}: {e}"})
