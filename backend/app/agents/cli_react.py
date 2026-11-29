from sqlalchemy.orm import Session
from app.agents.llm_router import TOOLS, generate_step
from app.db.models import SessionLocal, init_db
from app.db.tree_store import (
    append_node,
    create_session,
    get_lineage,
    get_session_tree,
    lineage_to_messages,
)

def execute_from_node(
    db: Session,
    session_id: str,
    leaf_node_id: str,
    branch_label: str = "main",
    provider: str = "gemini",
    max_steps: int = 8,
) -> str:
    lineage = get_lineage(db, leaf_node_id)
    messages = lineage_to_messages(lineage)
    seen_calls = {
        f"{tc['name']}:{tc['args']}"
        for m in messages
        if m["role"] == "assistant"
        for tc in m.get("tool_calls", [])
    }
    curr_id = leaf_node_id
    total_tokens = 0

    for step in range(1, max_steps + 1):
        print(f"\n--- Step {step} [{provider} | {branch_label}] ---", flush=True)
        res = generate_step(messages, provider=provider)
        total_tokens += res["tokens_used"]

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
                "tokens_used": res["tokens_used"], "gemini_content": res.get("gemini_content"),
            },
        )
        curr_id = asst_node.id
        messages.append({"role": "assistant", "content": res["content"], "tool_calls": res["tool_calls"], "gemini_content": res.get("gemini_content")})
        print(f"[NODE {curr_id} | d={asst_node.depth}] {res['latency_ms']}ms | {res['tokens_used']} tok", flush=True)

        if not res["tool_calls"]:
            print(f"\n[FINAL ANSWER] (Leaf: {curr_id} | Total tokens: {total_tokens})\n{res['content']}")
            return curr_id

        for tc in res["tool_calls"]:
            sig = f"{tc['name']}:{tc['args']}"
            print(f"[ACTION] {tc['name']}({tc['args']})", flush=True)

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
            print(f"[NODE {curr_id} | d={tool_node.depth}] {obs[:180]}...", flush=True)

    print("\n[STOPPED] Max steps reached.")
    return curr_id

def print_tree(db: Session, session_id: str):
    print("\n=== CoW EXECUTION TREE ===")
    for n in get_session_tree(db, session_id):
        indent = "  " * min(n.depth, 8)
        summary = n.payload.get("name") or (n.payload.get("content") or "")[:55].replace("\n", " ")
        print(f"{indent}[{n.id}] d={n.depth} ({n.branch_label}) {n.node_type}: {summary}")

if __name__ == "__main__":
    init_db()
    db = SessionLocal()
    provider = input("Provider (gemini/groq) [default: gemini]: ").strip().lower() or "gemini"
    query = input("Ask ChronoFork: ").strip()

    session = create_session(db, query)
    root = append_node(db, session.id, None, "user", {"content": query}, branch_label="main")
    print(f"[SESSION {session.id}] Root node: {root.id}")

    execute_from_node(db, session.id, root.id, branch_label="main", provider=provider)
    print_tree(db, session.id)

    fork_id = input("\nEnter a node ID to fork from (or press Enter to exit): ").strip()
    if fork_id:
        fork_provider = input("Fork provider (gemini/groq) [default: groq]: ").strip().lower() or "groq"
        counterfactual = input("Counterfactual follow-up / constraint at this node: ").strip()
        branch_name = f"fork-{fork_id[:4]}"
        fork_user_node = append_node(
            db, session.id, fork_id, "user", {"content": counterfactual}, branch_label=branch_name
        )
        execute_from_node(db, session.id, fork_user_node.id, branch_label=branch_name, provider=fork_provider)
        print_tree(db, session.id)
