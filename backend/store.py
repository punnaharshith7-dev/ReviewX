import hashlib
import os
import secrets
import time
from pathlib import Path

from cryptography.fernet import Fernet
from dotenv import load_dotenv
from sqlalchemy import JSON, Boolean, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")
IS_VERCEL = os.getenv("VERCEL") == "1"
DATABASE = os.getenv("DATABASE_URL", "")
if IS_VERCEL and not DATABASE:
    raise RuntimeError("Set DATABASE_URL to a persistent PostgreSQL database for Vercel deployments.")
if IS_VERCEL and not os.getenv("REVIEWX_KEY"):
    raise RuntimeError("Set REVIEWX_KEY to a stable Fernet key for Vercel deployments.")
STATE = Path(os.getenv("REVIEWX_STATE", "/tmp/reviewx" if IS_VERCEL else ROOT / ".reviewx"))
STATE.mkdir(parents=True, exist_ok=True)
DATABASE = DATABASE or f"sqlite:///{(STATE / 'studio.db').as_posix()}"
if DATABASE.startswith("postgres://"):
    DATABASE = "postgresql+psycopg://" + DATABASE[len("postgres://"):]
elif DATABASE.startswith("postgresql://"):
    DATABASE = "postgresql+psycopg://" + DATABASE[len("postgresql://"):]
engine = create_engine(DATABASE, pool_pre_ping=True)
Database = sessionmaker(engine, expire_on_commit=False)


def encryption_key():
    configured = os.getenv("REVIEWX_KEY")
    if configured:
        return configured.encode()
    path = STATE / "key"
    if not path.exists():
        try:
            with path.open("xb") as stream:
                stream.write(Fernet.generate_key())
            path.chmod(0o600)
        except FileExistsError:
            pass
    return path.read_bytes()


cipher = Fernet(encryption_key())


class Base(DeclarativeBase):
    pass


class Login(Base):
    __tablename__ = "sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner: Mapped[str] = mapped_column(String(100), index=True)
    login: Mapped[str] = mapped_column(String(100))
    token: Mapped[str] = mapped_column(Text, default="")
    expires: Mapped[int] = mapped_column(Integer)
    demo: Mapped[bool] = mapped_column(Boolean, default=False)


class DeviceSession(Base):
    __tablename__ = "device_sessions"
    session_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner: Mapped[str] = mapped_column(String(100), index=True)
    label: Mapped[str] = mapped_column(String(180), default="Unknown device")
    user_agent: Mapped[str] = mapped_column(String(500), default="")
    created: Mapped[int] = mapped_column(Integer, default=lambda: int(time.time()))
    last_seen: Mapped[int] = mapped_column(Integer, default=lambda: int(time.time()), index=True)
    expires: Mapped[int] = mapped_column(Integer)


class Review(Base):
    __tablename__ = "reviews"
    id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: secrets.token_hex(12))
    owner: Mapped[str] = mapped_column(String(100), index=True)
    repo: Mapped[str] = mapped_column(String(250))
    number: Mapped[int] = mapped_column(Integer)
    sha: Mapped[str] = mapped_column(String(64))
    created: Mapped[int] = mapped_column(Integer, default=lambda: int(time.time()))
    report: Mapped[dict] = mapped_column(JSON)
    test: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    publication: Mapped[str] = mapped_column(Text, default="")


class Setting(Base):
    __tablename__ = "settings"
    owner: Mapped[str] = mapped_column(String(100), primary_key=True)
    values: Mapped[dict] = mapped_column(JSON, default=dict)


class AuditEntry(Base):
    __tablename__ = "audit_entries"
    id: Mapped[str] = mapped_column(String(40), primary_key=True, default=lambda: secrets.token_hex(12))
    owner: Mapped[str] = mapped_column(String(100), index=True)
    actor: Mapped[str] = mapped_column(String(100))
    action: Mapped[str] = mapped_column(String(80), index=True)
    resource: Mapped[str] = mapped_column(String(250), default="")
    detail: Mapped[str] = mapped_column(String(500), default="")
    created: Mapped[int] = mapped_column(Integer, default=lambda: int(time.time()), index=True)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def database():
    with Database() as session:
        yield session
