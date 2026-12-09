"""Whiteboard MCP — Bearer keys + tools, Canvas MCP pattern, no users.

The text file is still the interface: MCP tools read and append to
board.md, exactly as if the AI had edited the file. No OAuth, no login —
Whiteboard has no auth by design (local / tunnel only). Keys are the
only gate for /mcp, same shape as Canvas MCP:

- raw keys are stored only as SHA256 hashes, shown once at mint time
- prefix is `whiteboard_sk_`, one key per mint, revocable
- rate limit 120 MCP calls / hour / key
"""
from __future__ import annotations

import hashlib
import os
import secrets
import sqlite3
import time

DATA_DIR = os.environ.get("BOARD_DATA_DIR", "/app/data")
RATE_LIMIT_PER_HOUR = 120

MCP_TOOLS = [
    ("board_get",
     "See the Whiteboard: the full board.md content, every segment "
     "(narration and equations, in order), every board op, and the cards "
     "currently on the board.",
     {"type": "object", "properties": {}, "required": []}),
    ("board_write_latex",
     "Write one equation to the board: appends a ```latex block to "
     "board.md. x/y are optional (0-2000 / 0-1200); omit them and the app "
     "auto-stacks the card. One equation per call. Optional id gives the "
     "card a name; optional parent (one id, or a comma list like "
     "\"a,b\") links it as a child of earlier card(s) — the board draws "
     "an arrow from each parent to this card (git-tree layout).",
     {"type": "object",
      "properties": {
          "latex": {"type": "string", "description": "LaTeX, e.g. 2x + 5 = 15"},
          "x": {"type": "number", "description": "optional x, 0-2000"},
          "y": {"type": "number", "description": "optional y, 0-1200"},
          "id": {"type": "string", "description": "optional card id, letters/digits/-/_, starts with a letter"},
          "parent": {"type": "string", "description": "optional parent card id, or comma list 'a,b' to merge two parents"}},
      "required": ["latex"]}),
    ("board_clear",
     "Clear the board: appends <!-- CLEAR --> to board.md. The transcript "
     "and speech history are kept. Requires confirm=true.",
     {"type": "object",
      "properties": {"confirm": {"type": "boolean"}},
      "required": ["confirm"]}),
]


def _db_path() -> str:
    return os.path.join(DATA_DIR, "mcp.db")


def _connect():
    os.makedirs(DATA_DIR, exist_ok=True)
    conn = sqlite3.connect(_db_path())
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    conn = _connect()
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key_hash TEXT UNIQUE NOT NULL,
        key_prefix TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS mcp_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key_id INTEGER NOT NULL REFERENCES api_keys(id),
        tool TEXT NOT NULL,
        ts REAL NOT NULL
    );
    """)
    conn.commit()
    conn.close()


def _sha256(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def mint_key(label: str = "") -> dict:
    """Mint a key. Returns the raw key once — it is never stored or shown again."""
    init_db()
    raw = "whiteboard_sk_" + secrets.token_urlsafe(32)
    prefix = raw[:20]
    conn = _connect()
    conn.execute(
        "INSERT INTO api_keys (key_hash, key_prefix, label, created_at) "
        "VALUES (?, ?, ?, ?)",
        (_sha256(raw), prefix, (label or "").strip()[:80], _now_iso()))
    conn.commit()
    conn.close()
    return {"key": raw, "prefix": prefix, "label": label}


def list_keys() -> list[dict]:
    init_db()
    conn = _connect()
    rows = conn.execute(
        "SELECT key_prefix, label, created_at, revoked_at, last_used_at "
        "FROM api_keys ORDER BY id").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def revoke_key(prefix: str) -> bool:
    init_db()
    conn = _connect()
    cur = conn.execute(
        "UPDATE api_keys SET revoked_at = ? WHERE key_prefix = ? AND revoked_at IS NULL",
        (_now_iso(), prefix))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def verify_token(raw: str | None) -> dict | None:
    if not raw or not raw.startswith("whiteboard_sk_"):
        return None
    init_db()
    conn = _connect()
    row = conn.execute(
        "SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
        (_sha256(raw),)).fetchone()
    if row:
        conn.execute("UPDATE api_keys SET last_used_at = ? WHERE id = ?",
                     (_now_iso(), row["id"]))
        conn.commit()
    conn.close()
    return dict(row) if row else None


def check_rate_limit(key_id: int, tool: str) -> bool:
    """120 calls / hour / key, same as Canvas MCP."""
    init_db()
    conn = _connect()
    cutoff = time.time() - 3600
    n = conn.execute(
        "SELECT COUNT(*) FROM mcp_calls WHERE key_id = ? AND ts > ?",
        (key_id, cutoff)).fetchone()[0]
    if n >= RATE_LIMIT_PER_HOUR:
        conn.close()
        return False
    conn.execute("INSERT INTO mcp_calls (key_id, tool, ts) VALUES (?, ?, ?)",
                 (key_id, tool, time.time()))
    conn.commit()
    conn.close()
    return True
