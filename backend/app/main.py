import json
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.agents.stream_runner import serialize_node, stream_from_node
from app.db.models import ExecutionNode, ResearchSession, SessionLocal, init_db
from app.db.tree_store import append_node, compute_lca_diff, create_session, get_session_tree

app = FastAPI(title="ChronoFork API", version="0.5.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.on_event("startup")
def on_startup():
    init_db()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

class StartSessionRequest(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=2000)
    provider: str = Field(default="groq", pattern="^(gemini|groq)$")
    fault_tool: str | None = None
    fault_type: str | None = None
    pause_on_tools: bool = False

class ForkRequest(BaseModel):
    parent_node_id: str = Field(..., min_length=4, max_length=16)
    prompt: str = Field(..., min_length=1, max_length=2000)
    provider: str = Field(default="gemini", pattern="^(gemini|groq)$")
    branch_label: str | None = None
    fault_tool: str | None = None
    fault_type: str | None = None
    pause_on_tools: bool = False

class ResumeRequest(BaseModel):
    node_id: str = Field(..., min_length=4, max_length=16)
    provider: str = Field(default="groq", pattern="^(gemini|groq)$")
    approved_tool_calls: list[dict]
    fault_tool: str | None = None
    fault_type: str | None = None
    pause_on_tools: bool = False

@app.get("/api/health")
def health():
    return {"status": "ok"}

@app.get("/api/sessions")
def list_sessions(db: Session = Depends(get_db)):
    sessions = db.scalars(select(ResearchSession).order_by(ResearchSession.created_at.desc()).limit(25)).all()
    return [
        {"id": s.id, "title": s.title, "created_at": s.created_at.isoformat()}
        for s in sessions
    ]

@app.get("/api/sessions/{session_id}/tree")
def get_tree(session_id: str, db: Session = Depends(get_db)):
    session = db.get(ResearchSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    nodes = get_session_tree(db, session_id)
    return {
        "session": {"id": session.id, "title": session.title, "created_at": session.created_at.isoformat()},
        "nodes": [serialize_node(n) for n in nodes],
    }

@app.get("/api/sessions/{session_id}/diff")
def diff_branches(
    session_id: str,
    node_a: str = Query(..., min_length=4, max_length=16),
    node_b: str = Query(..., min_length=4, max_length=16),
    db: Session = Depends(get_db),
):
    session = db.get(ResearchSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    try:
        return compute_lca_diff(db, session_id, node_a, node_b)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.post("/api/sessions/stream")
def start_session_stream(req: StartSessionRequest, db: Session = Depends(get_db)):
    session = create_session(db, req.prompt)
    root = append_node(
        db,
        session_id=session.id,
        parent_id=None,
        node_type="user",
        payload={"content": req.prompt},
        branch_label="main",
    )

    def event_gen():
        init_payload = {
            "session": {"id": session.id, "title": session.title, "created_at": session.created_at.isoformat()},
            "root_node": serialize_node(root),
        }
        yield f"event: session_created\ndata: {json.dumps(init_payload)}\n\n"
        yield from stream_from_node(
            db,
            session.id,
            root.id,
            branch_label="main",
            provider=req.provider,
            fault_tool=req.fault_tool,
            fault_type=req.fault_type,
            pause_on_tools=req.pause_on_tools,
        )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

@app.post("/api/sessions/{session_id}/fork/stream")
def fork_session_stream(session_id: str, req: ForkRequest, db: Session = Depends(get_db)):
    session = db.get(ResearchSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    parent = db.get(ExecutionNode, req.parent_node_id)
    if not parent or parent.session_id != session_id:
        raise HTTPException(status_code=404, detail="Parent node not found in this session")

    label = (req.branch_label or f"fork-{req.parent_node_id[:4]}").strip()[:64]
    fork_root = append_node(
        db,
        session_id=session_id,
        parent_id=req.parent_node_id,
        node_type="user",
        payload={"content": req.prompt},
        branch_label=label,
    )

    def event_gen():
        yield f"event: node_created\ndata: {json.dumps(serialize_node(fork_root))}\n\n"
        yield from stream_from_node(
            db,
            session_id,
            fork_root.id,
            branch_label=label,
            provider=req.provider,
            fault_tool=req.fault_tool,
            fault_type=req.fault_type,
            pause_on_tools=req.pause_on_tools,
        )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )

@app.post("/api/sessions/{session_id}/resume/stream")
def resume_session_stream(session_id: str, req: ResumeRequest, db: Session = Depends(get_db)):
    session = db.get(ResearchSession, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    paused_node = db.get(ExecutionNode, req.node_id)
    if not paused_node or paused_node.session_id != session_id or paused_node.node_type != "assistant":
        raise HTTPException(status_code=400, detail="Invalid paused assistant node")

    updated_payload = dict(paused_node.payload)
    updated_payload["tool_calls"] = [
        {"id": tc["id"], "name": tc["name"], "args": tc.get("args", {})}
        for tc in req.approved_tool_calls
    ]
    paused_node.payload = updated_payload
    flag_modified(paused_node, "payload")
    db.commit()

    def event_gen():
        yield from stream_from_node(
            db,
            session_id,
            paused_node.id,
            branch_label=paused_node.branch_label,
            provider=req.provider,
            fault_tool=req.fault_tool,
            fault_type=req.fault_type,
            pause_on_tools=req.pause_on_tools,
            approved_tool_calls=req.approved_tool_calls,
        )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
