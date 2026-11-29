from app.agents.llm_router import TOOLS, generate_step

def run_agent(prompt: str, provider: str = "gemini", max_steps: int = 8):
    messages = [{"role": "user", "content": prompt}]
    seen_calls = set()
    total_tokens = 0

    for step in range(1, max_steps + 1):
        print(f"\n--- Step {step} [{provider}] ---", flush=True)
        res = generate_step(messages, provider=provider)
        total_tokens += res["tokens_used"]
        print(f"[METRICS] {res['latency_ms']}ms | {res['tokens_used']} tokens", flush=True)

        messages.append({"role": "assistant", "content": res["content"], "tool_calls": res["tool_calls"]})

        if not res["tool_calls"]:
            print(f"\n[FINAL ANSWER] (Total tokens: {total_tokens})\n{res['content']}")
            return

        for tc in res["tool_calls"]:
            sig = f"{tc['name']}:{tc['args']}"
            print(f"[ACTION] {tc['name']}({tc['args']})", flush=True)

            if sig in seen_calls:
                obs = "Error: Duplicate tool call detected. BLOCKED: Never repeat this exact call. Switch to web_search or another tool now."
            else:
                seen_calls.add(sig)
                fn = TOOLS.get(tc["name"])
                obs = fn(**tc["args"]) if fn else f"Error: Unknown tool {tc['name']}"

            print(f"[OBSERVATION] {obs[:220]}...", flush=True)
            messages.append({"role": "tool", "tool_call_id": tc["id"], "name": tc["name"], "content": obs})

    print("\n[STOPPED] Max steps reached.")

if __name__ == "__main__":
    provider = input("Provider (gemini/groq) [default: gemini]: ").strip().lower() or "gemini"
    query = input("Ask ChronoFork: ").strip()
    run_agent(query, provider=provider)
