"""AI Math Board — Flask viewer. No MCP, no auth, no DB (v1).

Watches one text file (board.md). Parses it, serves the viewer, and
streams file-changed events over SSE. The file is downloadable via the
web UI (GET /download/board.md) and editable in the UI (POST /api/file).
"""
from __future__ import annotations

import json
import os
import re
import queue
import threading
import time
from pathlib import Path

from flask import Flask, Response, jsonify, render_template, request, send_file

import mcp_core
from parser import parse, replay
from verbaliser import verbalise

DATA_DIR = Path(os.environ.get("BOARD_DATA_DIR", "/app/data"))
BOARD_FILE = Path(os.environ.get("BOARD_FILE", str(DATA_DIR / "board.md")))
SKILL_FILE = Path(__file__).resolve().parent / "SKILL.md"
MAX_FILE_BYTES = 1_000_000
SEED_EXAMPLE = os.environ.get("SEED_EXAMPLE", "1") == "1"

EXAMPLE = """# A worked example

Solve 2x + 5 = 15.

```latex @120,80 id="start" note="The equation we need to solve"
2x + 5 = 15
```

Subtract 5 from both sides.

```latex @120,200 id="subtract" parent="start"
2x = 10
```

<!-- RANT -->
Quick detour — the equals sign is only about 500 years old. A Welsh mathematician named Robert Recorde invented it in 1557 because he was tired of writing out the words "is equal to" over and over.
<!-- /RANT -->

So x is 5.

```latex @120,320 id="answer" parent="subtract"
x = 5
```

<!-- CLEAR -->

Now let's solve one equation two different ways.

```latex @800,80 id="root" note="Two ways to solve this one"
2x + 6 = 14
```

First, subtract 6 from both sides.

```latex @300,220 id="a1" parent="root" note="Subtract 6 from both sides"
2x = 8
```

Divide by 2.

```latex @300,360 id="a2" parent="a1" note="Divide by 2"
x = 4
```

Or divide everything by 2 first.

```latex @1300,220 id="b1" parent="root" note="Divide everything by 2 first"
x + 3 = 7
```

Subtract 3.

```latex @1300,360 id="b2" parent="b1" note="Subtract 3"
x = 4
```

Both ways land on the same answer.

```latex @800,520 id="merge" parent="a2,b2" note="Both paths agree — x is 4"
x = 4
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


@app.get("/how-to-use")
def how_to_use():
    return render_template("how.html")


@app.get("/skill.md")
def skill_raw():
    return Response(SKILL_FILE.read_text(encoding="utf-8"),
                    mimetype="text/markdown")


@app.get("/download/skill.md")
def download_skill():
    """Download SKILL.md: the board.md contract to give to your AI."""
    return send_file(SKILL_FILE, as_attachment=True,
                     download_name="SKILL.md", mimetype="text/markdown")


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


# ---------------------------------------------------------------- MCP keys
@app.post("/api/mcp-keys")
def mcp_mint_key():
    """Mint a whiteboard_sk_... Bearer key. Shown once — never stored raw."""
    data = request.get_json(silent=True) or {}
    return jsonify(mcp_core.mint_key(data.get("label", ""))), 201


@app.get("/api/mcp-keys")
def mcp_list_keys():
    return jsonify({"keys": mcp_core.list_keys()})


@app.post("/api/mcp-keys/revoke")
def mcp_revoke_key():
    data = request.get_json(silent=True) or {}
    ok = mcp_core.revoke_key(data.get("prefix", ""))
    return jsonify({"revoked": ok})


# ---------------------------------------------------------------- MCP endpoint
MCP_PROTOCOL = "2025-06-18"


def _mcp_error(req_id, code, message):
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _mcp_result(req_id, result):
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _mcp_tool_result(call_result):
    if "error" in call_result:
        return {"content": [{"type": "text", "text": "Error: " + call_result["error"]}],
                "isError": True}
    return {"content": [{"type": "text", "text": call_result["summary"]}],
            "structuredContent": call_result["result"]}


def _append_board(block: str) -> dict:
    """Append one block to board.md (the file is still the interface)."""
    _ensure_file()
    content = BOARD_FILE.read_text(encoding="utf-8")
    sep = "" if not content.strip() else "\n\n"
    if not content.endswith("\n") and content.strip():
        sep = "\n\n"
    BOARD_FILE.write_text(content.rstrip("\n") + sep + block.strip() + "\n", encoding="utf-8")
    _broadcast()
    return _read_parsed()


def _tool_board_get(key, args):
    d = _read_parsed()
    return {"summary": f"Board: {len(d['segments'])} segments, {len(d['cards'])} cards on the board.",
            "result": d}


def _tool_board_write_latex(key, args):
    latex = args.get("latex")
    if not isinstance(latex, str) or not latex.strip():
        return {"error": "latex is required"}
    if len(latex) > 2000:
        return {"error": "latex too long (>2000 chars)"}
    if len([l for l in latex.splitlines() if l.strip()]) > 1:
        return {"error": "one equation per call — put each equation in its own board_write_latex call"}
    latex = latex.strip()
    note = args.get("note")
    if note is not None:
        if not isinstance(note, str):
            return {"error": "note must be a string"}
        note = note.replace('"', "'").replace("\n", " ").strip()[:200] or None
    card_id = args.get("id")
    if card_id is not None:
        if not isinstance(card_id, str) or not re.match(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$", card_id.strip()):
            return {"error": "id must start with a letter, letters/digits/-/_, max 64 chars"}
        card_id = card_id.strip()
    parents = args.get("parent")
    if parents is not None:
        if not isinstance(parents, str):
            return {"error": "parent must be a string id, or a comma list 'a,b'"}
        parents = ",".join(p.strip() for p in parents.split(",") if p.strip())
        if not parents:
            parents = None
    x, y = args.get("x"), args.get("y")
    fence = "```latex"
    if x is not None and y is not None:
        try:
            xi = max(0, min(2000, int(x))); yi = max(0, min(1200, int(y)))
        except (TypeError, ValueError):
            return {"error": "x/y must be numbers"}
        fence += f" @{xi},{yi}"
    if card_id:
        fence += f' id="{card_id}"'
    if parents:
        fence += f' parent="{parents}"'
    if note:
        fence += f' note="{note}"'
    block = fence + "\n" + latex + "\n```"
    d = _append_board(block)
    return {"summary": f"Wrote {latex} to the board.",
            "result": {"cards": d["cards"], "segments": len(d["segments"])}}


def _tool_board_clear(key, args):
    if args.get("confirm") is not True:
        return {"error": "board_clear requires confirm=true"}
    d = _append_board("<!-- CLEAR -->")
    return {"summary": "Board cleared. Transcript and speech history kept.",
            "result": {"cards": d["cards"], "segments": len(d["segments"])}}


_MCP_TOOL_FNS = {"board_get": _tool_board_get,
                 "board_write_latex": _tool_board_write_latex,
                 "board_clear": _tool_board_clear}


def _handle_mcp(req):
    method = req.get("method", "")
    req_id = req.get("id")
    params = req.get("params") or {}
    if method.startswith("notifications/"):
        return None, 202
    auth = request.headers.get("Authorization", "")
    raw_token = auth[7:] if auth.startswith("Bearer ") else ""
    key = mcp_core.verify_token(raw_token)
    if not key:
        return (_mcp_error(req_id, -32001,
                           "Invalid, expired or revoked token. Mint a whiteboard_sk_... key "
                           "at POST /api/mcp-keys or in the How to Use page."), 401)
    if method == "initialize":
        return _mcp_result(req_id, {
            "protocolVersion": MCP_PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "whiteboard", "version": "0.1.4"}}), 200
    if method == "ping":
        return _mcp_result(req_id, {}), 200
    if method == "tools/list":
        tools = [{"name": n, "description": d, "inputSchema": s}
                 for n, d, s in mcp_core.MCP_TOOLS]
        return _mcp_result(req_id, {"tools": tools}), 200
    if method == "tools/call":
        name = params.get("name")
        tool = next((t for t in mcp_core.MCP_TOOLS if t[0] == name), None)
        if not tool:
            return _mcp_error(req_id, -32602, f"Unknown tool: {name}"), 200
        if not mcp_core.check_rate_limit(key["id"], name):
            return _mcp_error(req_id, -32000,
                              "Rate limit: too many calls for this key in the last hour."), 200
        try:
            result = _MCP_TOOL_FNS[name](key, params.get("arguments") or {})
        except Exception as e:
            return _mcp_error(req_id, -32603, f"Tool failed: {e}"), 200
        return _mcp_result(req_id, _mcp_tool_result(result)), 200
    return _mcp_error(req_id, -32601, f"Method not supported: {method}"), 200


@app.route("/mcp", methods=["POST", "GET"])
def mcp_endpoint():
    if request.method == "GET":
        return jsonify({"ok": True, "server": "whiteboard",
                        "protocol": "JSON-RPC 2.0 / MCP " + MCP_PROTOCOL,
                        "transport": "POST /mcp with Authorization: Bearer <whiteboard_sk_...>",
                        "tools": [t[0] for t in mcp_core.MCP_TOOLS]})
    data = request.get_json(force=True, silent=True)
    if data is None:
        return jsonify(_mcp_error(None, -32700, "Parse error: expected a JSON-RPC object.")), 400
    if isinstance(data, list):
        out, status = [], 200
        for d in data:
            r, s = _handle_mcp(d)
            if r is not None:
                out.append(r)
                status = s if s != 202 else status
        return jsonify(out), status
    resp, status = _handle_mcp(data)
    if resp is None:
        return "", 202
    out = jsonify(resp)
    if status == 401:
        out.headers["WWW-Authenticate"] = 'Bearer realm="whiteboard"'
        return out, 401
    wants_sse = "text/event-stream" in (request.headers.get("Accept") or "")
    if wants_sse:
        body = "event: message\ndata: " + json.dumps(resp) + "\n\n"
        return app.response_class(body, mimetype="text/event-stream",
                                  headers={"Cache-Control": "no-cache"})
    return out, status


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
