import json
from typing import Generator
from sqlalchemy.orm import Session
from app.agents.llm_router import TOOLS, generate_step
from app.db.models import ExecutionNode
from app.db.tree_store import append_node, get_lineage, lineage_to_messages

FAULT_OBSERVATIONS = {
    "429": "HTTP 429 Too Many Requests: Rate limit exceeded for this tool. Switch to another tool or use already retrieved data.",
    "503": "HTTP 503 Service Unavailable: Upstream endpoint timed out after 10000ms. Do not retry the exact same call.",
    "corrupt": "ERROR: Malformed JSON / empty HTML payload returned by upstream provider.",
}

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

def _execute_tool_calls(
    db: Session,
    session_id: str,
    curr_id: str,
    branch_label: str,
    provider: str,
    tool_calls: list[dict],
    messages: list[dict],
    seen_calls: set[str],
    fault_tool: str | None = None,
    fault_type: str | None = None,
) -> Generator[tuple[str, str], None, None]:
    for tc in tool_calls:
        yield ("step", _sse("step_started", {
            "parent_id": curr_id,
            "branch_label": branch_label,
            "phase": "tool",
            "label": f"Running {tc['name']}...",
        }))

        sig = f"{tc['name']}:{tc['args']}"
        injected = False

        if tc.get("rejected"):
            obs = f"REJECTED BY HUMAN OPERATOR: {tc.get('reject_reason') or 'Tool call blocked at breakpoint. Answer without this tool or choose another action.'}"
            injected = True
        elif fault_tool and fault_type and tc["name"] == fault_tool and fault_type in FAULT_OBSERVATIONS:
            obs = FAULT_OBSERVATIONS[fault_type]
            injected = True
            seen_calls.add(sig)
        elif sig in seen_calls:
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
            is_fault_injected=injected,
        )
        curr_id = tool_node.id
        messages.append({"role": "tool", "tool_call_id": tc["id"], "name": tc["name"], "content": obs})
        yield ("node", (curr_id, _sse("node_created", serialize_node(tool_node))))

def stream_from_node(
    db: Session,
    session_id: str,
    leaf_node_id: str,
    branch_label: str = "main",
    provider: str = "gemini",
    max_steps: int = 8,
    fault_tool: str | None = None,
    fault_type: str | None = None,
    pause_on_tools: bool = False,
    approved_tool_calls: list[dict] | None = None,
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

        if approved_tool_calls is not None:
            for kind, payload in _execute_tool_calls(
                db, session_id, curr_id, branch_label, provider,
                approved_tool_calls, messages, seen_calls, fault_tool, fault_type
            ):
                if kind == "step":
                    yield payload
                else:
                    curr_id, event_str = payload
                    yield event_str

        for step in range(1, max_steps + 1):
            is_last_budget = step == max_steps
            yield _sse("step_started", {
                "parent_id": curr_id,
                "branch_label": branch_label,
                "phase": "thinking",
                "label": f"[{provider}] {'Final synthesis' if is_last_budget else f'Reasoning (step {step})'}...",
            })

            res = generate_step(messages, provider=provider, allow_tools=not is_last_budget)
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

            if pause_on_tools:
                yield _sse("breakpoint_paused", {
                    "session_id": session_id,
                    "node_id": curr_id,
                    "branch_label": branch_label,
                    "provider": provider,
                    "tool_calls": res["tool_calls"],
                })
                return

            for kind, payload in _execute_tool_calls(
                db, session_id, curr_id, branch_label, provider,
                res["tool_calls"], messages, seen_calls, fault_tool, fault_type
            ):
                if kind == "step":
                    yield payload
                else:
                    curr_id, event_str = payload
                    yield event_str

        yield _sse("done", {"leaf_node_id": curr_id, "session_id": session_id})
    except Exception as e:
        yield _sse("error", {"message": f"{type(e).__name__}: {e}"})
