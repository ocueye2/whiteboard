"""AI Math Board — Flask viewer. No MCP, no auth, no DB (v1).

Watches one text file (board.md). Parses it, serves the viewer, and
streams file-changed events over SSE. The file is downloadable via the
web UI (GET /download/board.md) and editable in the UI (POST /api/file).
"""
from __future__ import annotations

import json
import os
import queue
import threading
import time
from pathlib import Path

from flask import Flask, Response, jsonify, render_template, request, send_file

from parser import parse, replay
from verbaliser import verbalise

DATA_DIR = Path(os.environ.get("BOARD_DATA_DIR", "/app/data"))
BOARD_FILE = Path(os.environ.get("BOARD_FILE", str(DATA_DIR / "board.md")))
MAX_FILE_BYTES = 1_000_000
SEED_EXAMPLE = os.environ.get("SEED_EXAMPLE", "1") == "1"

EXAMPLE = """# A worked example

Solve 2x + 5 = 15.

```latex @120,80
2x + 5 = 15
```

Subtract 5 from both sides.

```latex @120,200
2x = 10
```

So x is 5.

```latex @120,320
x = 5
```

<!-- CLEAR -->

Now a fresh board.

```latex
\\frac{1}{2} + \\frac{1}{2} = 1
```
"""

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_FILE_BYTES
_listeners: set[queue.Queue] = set()
_lock = threading.Lock()
_last_mtime: float | None = None


def _ensure_file() -> Path:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not BOARD_FILE.exists() and SEED_EXAMPLE:
        BOARD_FILE.write_text(EXAMPLE, encoding="utf-8")
    return BOARD_FILE


def _read_parsed() -> dict:
    _ensure_file()
    try:
        content = BOARD_FILE.read_text(encoding="utf-8")
    except FileNotFoundError:
        content = ""
    parsed = parse(content)
    cards = replay(parsed["ops"])
    segments = []
    for s in parsed["segments"]:
        spoken = verbalise(s["latex"]) if s["kind"] == "latex" and s.get("latex") else s["text"]
        segments.append({**s, "spoken": spoken})
    return {
        "content": content,
        "mtime": BOARD_FILE.stat().st_mtime if BOARD_FILE.exists() else 0,
        "segments": segments,
        "ops": parsed["ops"],
        "cards": cards,
        "errors": parsed["errors"],
    }


def _broadcast():
    with _lock:
        for q in list(_listeners):
            q.put("file-changed")


def _watcher():
    global _last_mtime
    while True:
        try:
            _ensure_file()
            mtime = BOARD_FILE.stat().st_mtime
            if _last_mtime is None:
                _last_mtime = mtime
            elif mtime != _last_mtime:
                # Debounce: only broadcast once mtime is stable across a poll.
                time.sleep(0.3)
                if BOARD_FILE.stat().st_mtime == mtime:
                    _last_mtime = mtime
                    _broadcast()
        except Exception:
            pass
        time.sleep(0.5)


threading.Thread(target=_watcher, daemon=True).start()


@app.get("/health")
def health():
    return jsonify({"ok": True})


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/board.md")
def board_raw():
    _ensure_file()
    return Response(BOARD_FILE.read_text(encoding="utf-8"),
                    mimetype="text/markdown")


@app.get("/download/board.md")
def download_board():
    """Downloadable via the web UI: the source file, as an attachment."""
    _ensure_file()
    return send_file(BOARD_FILE, as_attachment=True,
                     download_name="board.md", mimetype="text/markdown")


@app.get("/api/file")
def api_file():
    return jsonify(_read_parsed())


@app.post("/api/file")
def api_save():
    data = request.get_json(silent=True) or {}
    content = data.get("content", "")
    if not isinstance(content, str) or len(content.encode("utf-8")) > MAX_FILE_BYTES:
        return jsonify({"error": "file too large (max 1 MB)"}), 413
    _ensure_file()
    BOARD_FILE.write_text(content, encoding="utf-8")
    _broadcast()
    return jsonify(_read_parsed())


@app.post("/api/upload")
def api_upload():
    """File upload: a .md / .txt file replaces board.md. 1 MB cap."""
    if "file" not in request.files:
        return jsonify({"error": "no file uploaded (field name: file)"}), 400
    f = request.files["file"]
    name = (f.filename or "").lower()
    if not name.endswith((".md", ".markdown", ".txt")):
        return jsonify({"error": "upload a .md or .txt file"}), 400
    raw = f.read(MAX_FILE_BYTES + 1)
    if len(raw) > MAX_FILE_BYTES:
        return jsonify({"error": "file too large (max 1 MB)"}), 413
    _ensure_file()
    BOARD_FILE.write_bytes(raw)
    _broadcast()
    return jsonify(_read_parsed())


@app.get("/api/events")
def events():
    q: queue.Queue = queue.Queue()
    with _lock:
        _listeners.add(q)

    def stream():
        try:
            yield ": connected\n\n"
            while True:
                try:
                    msg = q.get(timeout=15)
                    yield f"data: {json.dumps({'type': msg})}\n\n"
                except queue.Empty:
                    yield ": keepalive\n\n"
        finally:
            with _lock:
                _listeners.discard(q)

    return Response(stream(), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8101")))
