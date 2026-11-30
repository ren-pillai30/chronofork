import json
import shutil
import sys
import time
from app.agents.stream_runner import stream_from_node
from app.db.models import SessionLocal, init_db
from app.db.tree_store import append_node, create_session, get_lineage

SCENARIOS = [
    {
        "name": "Arithmetic Reasoning",
        "prompt": "Calculate (345 * 18) + (920 / 4) using the math tool and state only the exact final number.",
        "expected_substring": "6440",
        "fault_tool": None,
        "fault_type": None,
    },
    {
        "name": "Live Geo & Weather",
        "prompt": "Check the current weather in Chennai and list 2 cafes nearby.",
        "expected_substring": "Chennai",
        "fault_tool": None,
        "fault_type": None,
    },
    {
        "name": "Chaos 429 Recovery",
        "prompt": "Check the current weather in Bengaluru and list 2 parks nearby.",
        "expected_substring": "Bengaluru",
        "fault_tool": "get_weather_and_places",
        "fault_type": "429",
    },
]

SHORT_NAMES = {
    "get_weather_and_places": "geo_weather",
    "web_search": "search",
    "fetch_webpage": "fetch",
    "calculate_math": "math",
}

HEADERS = ["Scenario", "Model", "Pass", "Nodes", "Tool Trajectory", "Faults", "Tokens", "Time"]

def summarize_tools(tools: list[str]) -> str:
    if not tools:
        return "none"
    grouped: list[tuple[str, int]] = []
    for t in tools:
        short = SHORT_NAMES.get(t, t)
        if grouped and grouped[-1][0] == short:
            grouped[-1] = (short, grouped[-1][1] + 1)
        else:
            grouped.append((short, 1))
    return " -> ".join(f"{name} x{cnt}" if cnt > 1 else name for name, cnt in grouped)

def run_single(db, prompt: str, provider: str, fault_tool=None, fault_type=None) -> dict:
    session = create_session(db, f"[EVAL] {provider}: {prompt[:60]}")
    root = append_node(db, session.id, None, "user", {"content": prompt}, branch_label="main")
    leaf_id = root.id
    t0 = time.perf_counter()

    for frame in stream_from_node(
        db,
        session.id,
        root.id,
        branch_label="main",
        provider=provider,
        fault_tool=fault_tool,
        fault_type=fault_type,
    ):
        for line in frame.split("\n"):
            if line.startswith("data: "):
                data = json.loads(line[6:])
                if "id" in data:
                    leaf_id = data["id"]

    wall_ms = int((time.perf_counter() - t0) * 1000)
    lineage = get_lineage(db, leaf_id)
    final_text = lineage[-1].payload.get("content", "")
    tokens = sum(int(n.payload.get("tokens_used") or 0) for n in lineage)
    tools = [n.payload.get("name") for n in lineage if n.node_type == "tool"]
    faults = sum(1 for n in lineage if n.is_fault_injected)

    return {
        "nodes": len(lineage),
        "wall_ms": wall_ms,
        "tokens": tokens,
        "tools": tools,
        "faults": faults,
        "final_text": final_text,
    }

def print_compact_table(rows: list[list[str]]):
    term_width = shutil.get_terminal_size((110, 24)).columns
    widths = [max(len(HEADERS[i]), *(len(r[i]) for r in rows)) for i in range(len(HEADERS))]

    # Cap Tool Trajectory column if terminal is narrow
    overhead = sum(widths) - widths[4] + (3 * len(HEADERS) + 1)
    max_tool_w = max(18, term_width - overhead)
    widths[4] = min(widths[4], max_tool_w)

    def fmt_cell(val: str, w: int, align_right: bool = False) -> str:
        if len(val) > w:
            val = val[: w - 3] + "..."
        return val.rjust(w) if align_right else val.ljust(w)

    right_cols = {3, 5, 6, 7}
    border = "+" + "+".join("-" * (w + 2) for w in widths) + "+"
    header_row = "| " + " | ".join(fmt_cell(HEADERS[i], widths[i], i in right_cols) for i in range(len(HEADERS))) + " |"

    print("\n" + border)
    print(header_row)
    print(border)
    for idx, r in enumerate(rows):
        print("| " + " | ".join(fmt_cell(r[i], widths[i], i in right_cols) for i in range(len(HEADERS))) + " |")
        if idx % 2 == 1 and idx != len(rows) - 1:
            print(border)
    print(border + "\n")

def save_markdown(rows: list[list[str]], path: str = "benchmark_results.md"):
    lines = [
        "### ChronoFork Deterministic Evaluation Benchmark",
        "",
        "| Scenario | Provider | Status | Nodes | Compact Tool Trajectory | Faults | Tokens | Wall Latency |",
        "| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: |",
    ]
    for r in rows:
        lines.append(
            f"| {r[0]} | `{r[1]}` | **{r[2]}** | {r[3]} | `{r[4]}` | {r[5]} | {r[6]} | {r[7]} |"
        )
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"Saved GitHub-ready Markdown table to {path}")

def main():
    init_db()
    db = SessionLocal()
    rows: list[list[str]] = []
    total_runs = len(SCENARIOS) * 2
    idx = 0

    for sc in SCENARIOS:
        for provider in ["groq", "gemini"]:
            idx += 1
            sys.stdout.write(f"\r[{idx}/{total_runs}] Running {sc['name']} ({provider})...          ")
            sys.stdout.flush()
            try:
                res = run_single(
                    db,
                    sc["prompt"],
                    provider,
                    fault_tool=sc["fault_tool"],
                    fault_type=sc["fault_type"],
                )
                passed = "PASS" if sc["expected_substring"].lower() in res["final_text"].lower() else "FAIL"
                rows.append([
                    sc["name"],
                    provider,
                    passed,
                    str(res["nodes"]),
                    summarize_tools(res["tools"]),
                    str(res["faults"]),
                    f"{res['tokens']:,}",
                    f"{res['wall_ms'] / 1000:.1f}s",
                ])
            except Exception as e:
                rows.append([sc["name"], provider, "ERR", "-", type(e).__name__, "-", "-", "-"])

    sys.stdout.write("\r" + " " * 70 + "\r")
    print_compact_table(rows)
    save_markdown(rows)
    db.close()

if __name__ == "__main__":
    main()
