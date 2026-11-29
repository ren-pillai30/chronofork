import os
import uuid
from datetime import datetime, timezone
from dotenv import load_dotenv
from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, JSON, String, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

load_dotenv(dotenv_path="../.env", override=True)

DATABASE_URL = os.getenv("DATABASE_URL") or "sqlite:///./chronofork.db"
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql+psycopg://", 1)
elif DATABASE_URL.startswith("postgresql://") and "+psycopg" not in DATABASE_URL:
    DATABASE_URL = DATABASE_URL.replace("postgresql://", "postgresql+psycopg://", 1)

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

def short_id() -> str:
    return uuid.uuid4().hex[:8]

class Base(DeclarativeBase):
    pass

class ResearchSession(Base):
    __tablename__ = "research_sessions"

    id: Mapped[str] = mapped_column(String(16), primary_key=True, default=short_id)
    title: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

class ExecutionNode(Base):
    __tablename__ = "execution_nodes"

    id: Mapped[str] = mapped_column(String(16), primary_key=True, default=short_id)
    session_id: Mapped[str] = mapped_column(String(16), ForeignKey("research_sessions.id"), index=True)
    parent_id: Mapped[str | None] = mapped_column(String(16), ForeignKey("execution_nodes.id"), nullable=True, index=True)
    depth: Mapped[int] = mapped_column(Integer, default=0)
    branch_label: Mapped[str] = mapped_column(String(64), default="main")
    node_type: Mapped[str] = mapped_column(String(32))
    provider: Mapped[str | None] = mapped_column(String(32), nullable=True)
    payload: Mapped[dict] = mapped_column(JSON)
    is_fault_injected: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

def init_db():
    Base.metadata.create_all(bind=engine)
