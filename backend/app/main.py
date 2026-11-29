import json
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agents.stream_runner import serialize_node, stream_from_node
from app.db.models import ExecutionNode, ResearchSession, SessionLocal, init_db
from app.db.tree_store import append_node, create_session, get_session_tree

app = FastAPI(title="ChronoFork API", version="0.3.0")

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
    provider: str = Field(default="gemini", pattern="^(gemini|groq)$")

class ForkRequest(BaseModel):
    parent_node_id: str = Field(..., min_length=4, max_length=16)
    prompt: str = Field(..., min_length=1, max_length=2000)
    provider: str = Field(default="groq", pattern="^(gemini|groq)$")
    branch_label: str | None = None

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
        yield from stream_from_node(db, session.id, root.id, branch_label="main", provider=req.provider)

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
        yield from stream_from_node(db, session_id, fork_root.id, branch_label=label, provider=req.provider)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
