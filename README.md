# **ChronoFork**

ChronoFork is an agent execution runtime and observability workspace that models multi-step ReAct reasoning as a persistent, branchable Directed Acyclic Graph (DAG). Instead of treating an agent run as a linear chat log that must be restarted from scratch on failure, ChronoFork stores every prompt, model plan, and tool observation as an immutable Copy-on-Write (CoW) node—allowing developers to rewind to any intermediate step, fork counterfactual branches across different LLM providers, inject synthetic tool faults, pause execution at Human-in-the-Loop (HITL) breakpoints, and compute Lowest Common Ancestor (LCA) diffs across divergent trajectories.

# **Architecture Diagram**

![ChronoFork Architecture Diagram](./assets/architecture_diagram.png)

# **Tech Stack**

|Layer|Technologies|Role in System|
|-|-|-|
|**Backend Runtime**|Python 3.12, FastAPI, Uvicorn, Pydantic|Asynchronous API routing, request validation, and Server-Sent Events (SSE) streaming|
|**LLM Providers**|Google GenAI SDK (`gemini-3.5-flash-lite`), Groq SDK (`openai/gpt-oss-120b`)|Dual-model reasoning and native function-calling with normalized message serialization|
|**Persistence \& Graph**|SQLAlchemy ORM, SQLite / PostgreSQL (Neon-compatible)|Immutable parent-pointer DAG storage, Copy-on-Write branching, and lineage reconstruction|
|**Live Tooling**|`httpx`, `ddgs`, `beautifulsoup4`, Python `ast`|Real-time weather/POI lookups, web search, HTML text extraction, and sandboxed arithmetic|
|**Frontend Canvas**|React 19, Vite, `@xyflow/react`, `dagre`, Tailwind CSS, `lucide-react`|Automated hierarchical DAG layout, real-time streaming node updates, and inspection drawers|

# **Core Features and Engineering Rationale**

## **1. Copy-on-Write (CoW) Parent-Pointer DAG Persistence**

* **Implementation:** Each `ExecutionNode` stores a `parent\_id`, `depth`, `branch\_label`, `node\_type` (`user`, `assistant`, `tool`), `provider`, and JSON `payload`. Forking from node `d=2` creates a single child node pointing to `parent\_id = d2` without duplicating ancestor records (`d=0..2`).
* **Why it is needed:** Live tool calls (such as geocoding, web search, and page scraping) are slow and non-deterministic. In a linear log, testing an alternative prompt constraint or switching models requires re-running upstream API calls, introducing network variance. CoW branching freezes upstream observations so downstream forks execute against identical inputs with O(1) write overhead.
* **Example:** On `main`, the agent queries weather and cafes in Chennai (`d=0` to `d=2`). By clicking `d=2` and forking `fork-d2` with a budget constraint under INR 1,500, the new branch immediately consumes the existing `d=2` tool output and invokes `calculate\_math` without re-querying Open-Meteo or Overpass.

## **2. Provider-Agnostic ReAct Loop with Forced Synthesis**

* **Implementation:** `llm\_router.py` normalizes conversation histories across Groq's OpenAI-compatible tool schema and Gemini's `Content`/`Part` structures (including thought signatures). If an agent reaches its step budget (`max\_steps = 8`) while still calling tools, `stream\_runner.py` disables tool definitions on the final turn (`allow\_tools=False`) to force a synthesis response.
* **Why it is needed:** Different model families serialize tool calls and assistant turns differently, preventing mid-run provider switching. Additionally, agents under heavy fault conditions can exhaust step budgets at a raw tool node without producing a readable conclusion.
* **Example:** A branch initiated with `groq` for fast initial search can be forked mid-trajectory onto `gemini` for final synthesis, and any branch hitting `max\_steps` terminates cleanly on a `FINAL ANSWER` leaf node rather than stalling on a tool observation.

## **3. Deterministic Chaos Fault Injection**

* **Implementation:** Before executing any planned tool call, `stream\_runner.py` checks whether the tool matches an active fault rule (`429 Rate Limit`, `503 Timeout`, or `Corrupt Payload`). When triggered, it bypasses the network call, records an `is\_fault\_injected = True` node in the DAG, and feeds the synthetic error back into the ReAct loop.
* **Why it is needed:** Production tools fail intermittently due to rate limits and upstream timeouts. Testing fallback behavior against live APIs is unreliable because failures cannot be triggered on demand.
* **Example:** Injecting a `429 Rate Limit` on `get\_weather\_and\_places` while querying Bengaluru parks forces the agent to abandon the primary geo endpoint and pivot to `web\_search` to complete the task.

## **4. Human-in-the-Loop (HITL) Execution Breakpoints**

* **Implementation:** When `pause\_on\_tools` is enabled, the SSE stream halts immediately after the model emits a tool plan (`breakpoint\_paused` event). The operator can inspect the raw JSON arguments in the UI, modify parameters, or reject the call before invoking `/api/sessions/{session\_id}/resume/stream`.
* **Why it is needed:** Autonomous agents occasionally hallucinate query parameters or attempt overly broad searches. Breakpoints provide an explicit human approval gate before side-effecting or expensive tool calls run.
* **Example:** When asked to compute `125 \* 48`, execution pauses before `calculate\_math` runs; the operator edits the JSON expression to `250 \* 48` and resumes, persisting the modified argument and resulting `12000` output in the DAG.

## **5. Lowest Common Ancestor (LCA) Branch Diffing**

* **Implementation:** `compute\_lca\_diff()` walks `parent\_id` chains from two target nodes (`node\_a` and `node\_b`) in O(depth) time to identify their shared ancestor, then aggregates post-fork metrics (step count, wall latency, token usage, tool sequence, fault count, and final output) exclusively for the divergent sub-paths.
* **Why it is needed:** Visual trees alone do not quantify the cost of divergence. Comparing two entire sessions from `d=0` dilutes post-fork differences with shared prefix costs.
* **Example:** Comparing a fault-injected `main` branch against a healthy `fork` branch rooted at `d=1` isolates the exact recovery overhead (+11 steps, +6,000 tokens) incurred after the divergence point.

# **Evaluation Benchmark (`backend/eval\_benchmark.py`)**

The CLI evaluation harness runs deterministic multi-scenario benchmarks across `groq` (`openai/gpt-oss-120b`) and gemini (gemini-3.5-flash-lite) against live external APIs:

|Scenario|Provider|Status|Nodes|Compact Tool Trajectory|Faults|Tokens|Wall Latency|
|-|-|-|-|-|-|-|-|
|Arithmetic \& Reasoning|`groq`|**PASS**|4|`calculate\_math`|0|934|1,808 ms|
|Arithmetic \& Reasoning|`gemini`|**PASS**|4|`calculate\_math`|0|793|2,235 ms|
|Live Geo/Weather Retrieval|`groq`|**PASS**|15|`get\_weather\_and\_places (x2) -> web\_search (x4) -> fetch\_webpage`|0|5,858|36,504 ms|
|Live Geo/Weather Retrieval|`gemini`|**PASS**|12|`get\_weather\_and\_places (x2) -> web\_search (x3)`|0|5,136|30,140 ms|
|Chaos 429 Self-Healing|`groq`|**PASS**|15|`get\_weather\_and\_places \[429] -> web\_search (x3) -> fetch\_webpage (x2)`|1|9,336|20,127 ms|
|Chaos 429 Self-Healing|`gemini`|**PASS**|14|`get\_weather\_and\_places \[429] -> web\_search (x5)`|1|7,414|19,461 ms|

# **Local Setup**

## **Prerequisites**

* Python 3.11+
* Node.js 20+
* Free-tier API keys for [Groq](https://console.groq.com/) and [Google AI Studio (Gemini)](https://aistudio.google.com/)

## **1. Backend Setup**

```
cd backend
python -m venv .venv
# Windows PowerShell:
.\\.venv\\Scripts\\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install fastapi uvicorn sqlalchemy pydantic python-dotenv httpx ddgs beautifulsoup4 google-genai groq
```

Create a `backend/.env` file:

```
GEMINI\_API\_KEY=your\_gemini\_api\_key
GROQ\_API\_KEY=your\_groq\_api\_key
```

Start the FastAPI server:h  
uvicorn app.main:app --reload --port 8000

````

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
````

Open `http://localhost:5173` in your browser.

## **3. Running the Evaluation Harness**

```
cd backend
python eval\_benchmark.py
```

# **Project Structure**

```
chronofork/
├── backend/
│   ├── app/
│   │   ├── agents/
│   │   │   ├── llm\_router.py       # Dual-provider (Gemini/Groq) tool-calling adapter
│   │   │   └── stream\_runner.py    # ReAct loop, SSE emitter, fault \& breakpoint hooks
│   │   ├── db/
│   │   │   ├── models.py           # ResearchSession \& ExecutionNode SQLAlchemy models
│   │   │   └── tree\_store.py       # CoW lineage traversal \& O(depth) LCA diff engine
│   │   ├── tools/
│   │   │   └── live\_tools.py       # Open-Meteo, Overpass, DuckDuckGo, scraper, AST math
│   │   └── main.py                 # FastAPI endpoints (/stream, /fork, /resume, /diff)
│   └── eval\_benchmark.py           # CLI benchmark harness \& Markdown report generator
├── frontend/
│   └── src/
│       └── App.jsx                 # React Flow DAG canvas, HITL editor, LCA diff drawer
└── README.md
```

