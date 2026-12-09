import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as appmod
import mcp_core

client = appmod.app.test_client()


def _mint(tmp_path, monkeypatch):
    monkeypatch.setattr(mcp_core, "DATA_DIR", str(tmp_path))
    monkeypatch.setattr(appmod, "BOARD_FILE", tmp_path / "board.md")
    monkeypatch.setattr(appmod, "DATA_DIR", tmp_path)
    (tmp_path / "board.md").write_text("Hello.\n")
    r = client.post("/api/mcp-keys", json={"label": "test"})
    assert r.status_code == 201
    key = r.get_json()["key"]
    assert key.startswith("whiteboard_sk_")
    # raw key is never stored: only its hash is in the DB
    assert key not in (tmp_path / "mcp.db").read_bytes().decode(errors="ignore")
    return key


def _call(key, method, params=None):
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    return client.post("/mcp", json=body,
                       headers={"Authorization": f"Bearer {key}"})


def test_mcp_unauthenticated_and_initialize(tmp_path, monkeypatch):
    key = _mint(tmp_path, monkeypatch)
    assert _call("bad", "initialize").status_code == 401
    r = _call(key, "initialize")
    assert r.status_code == 200
    assert r.get_json()["result"]["serverInfo"]["name"] == "whiteboard"
    assert client.get("/mcp").status_code == 200


def test_mcp_tools_list_and_get(tmp_path, monkeypatch):
    key = _mint(tmp_path, monkeypatch)
    r = _call(key, "tools/list")
    names = [t["name"] for t in r.get_json()["result"]["tools"]]
    assert names == ["board_get", "board_write_latex", "board_clear"]
    r = _call(key, "tools/call", {"name": "board_get", "arguments": {}})
    assert r.get_json()["result"]["content"][0]["text"].startswith("Board:")
    assert "Hello." in r.get_json()["result"]["structuredContent"]["content"]


def test_mcp_write_and_clear(tmp_path, monkeypatch):
    key = _mint(tmp_path, monkeypatch)
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "x = 5", "x": 120, "y": 80}})
    assert r.get_json()["result"]["structuredContent"]["cards"][0]["latex"] == "x = 5"
    assert "```latex @120,80" in (tmp_path / "board.md").read_text()
    # clear needs confirm=true
    r = _call(key, "tools/call", {"name": "board_clear", "arguments": {}})
    assert r.get_json()["result"]["isError"] is True
    r = _call(key, "tools/call", {"name": "board_clear", "arguments": {"confirm": True}})
    assert r.get_json()["result"]["structuredContent"]["cards"] == []
    assert "<!-- CLEAR -->" in (tmp_path / "board.md").read_text()
    # unknown tool + revoke
    r = _call(key, "tools/call", {"name": "nope", "arguments": {}})
    assert r.get_json()["error"]["code"] == -32602
    prefix = client.get("/api/mcp-keys").get_json()["keys"][0]["key_prefix"]
    assert client.post("/api/mcp-keys/revoke", json={"prefix": prefix}).get_json()["revoked"] is True
    assert _call(key, "initialize").status_code == 401


def test_mcp_write_with_note(tmp_path, monkeypatch):
    key = _mint(tmp_path, monkeypatch)
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "x = 5", "note": "Isolate x"}})
    card = r.get_json()["result"]["structuredContent"]["cards"][0]
    assert card["note"] == "Isolate x"
    assert 'note="Isolate x"' in (tmp_path / "board.md").read_text()


def test_mcp_write_with_id_and_parent(tmp_path, monkeypatch):
    key = _mint(tmp_path, monkeypatch)
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "2x + 5 = 15", "id": "root"}})
    assert r.get_json()["result"]["structuredContent"]["cards"][0]["card_id"] == "root"
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "2x = 10", "id": "a", "parent": "root"}})
    card = r.get_json()["result"]["structuredContent"]["cards"][1]
    assert card["card_id"] == "a" and card["parents"] == ["root"]
    text = (tmp_path / "board.md").read_text()
    assert 'id="root"' in text and 'parent="root"' in text
    # merge: comma list
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "x = 5", "id": "m", "parent": "a,root"}})
    assert r.get_json()["result"]["structuredContent"]["cards"][2]["parents"] == ["a", "root"]
    # bad id refused
    r = _call(key, "tools/call", {"name": "board_write_latex",
                                  "arguments": {"latex": "y = 1", "id": "1bad"}})
    assert r.get_json()["result"]["isError"] is True
