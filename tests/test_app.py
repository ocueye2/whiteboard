import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app as appmod

client = appmod.app.test_client()


def test_health():
    assert client.get("/health").status_code == 200


def test_api_file_and_download(tmp_path, monkeypatch):
    monkeypatch.setattr(appmod, "BOARD_FILE", tmp_path / "board.md")
    monkeypatch.setattr(appmod, "DATA_DIR", tmp_path)
    (tmp_path / "board.md").write_text("Hello.\n\n```latex\nx = 5\n```\n")
    r = client.get("/api/file")
    assert r.status_code == 200
    d = r.get_json()
    assert len(d["cards"]) == 1 and d["cards"][0]["latex"] == "x = 5"
    assert d["segments"][0]["text"] == "Hello."
    # Downloadable via web UI
    dl = client.get("/download/board.md")
    assert dl.status_code == 200
    assert "attachment" in dl.headers.get("Content-Disposition", "")
    assert b"x = 5" in dl.data
    assert client.get("/board.md").status_code == 200


def test_upload_file(tmp_path, monkeypatch):
    monkeypatch.setattr(appmod, "BOARD_FILE", tmp_path / "board.md")
    monkeypatch.setattr(appmod, "DATA_DIR", tmp_path)
    with open(tmp_path / "up.md", "wb") as fh:
        fh.write(b"Uploaded.\n\n```latex\ny = 2\n```\n")
    with open(tmp_path / "up.md", "rb") as fh:
        r = client.post("/api/upload", data={"file": (fh, "up.md")},
                        content_type="multipart/form-data")
    assert r.status_code == 200
    assert (tmp_path / "board.md").read_text().startswith("Uploaded.")
    assert r.get_json()["cards"][0]["latex"] == "y = 2"
    # Wrong extension rejected
    with open(tmp_path / "up.md", "rb") as fh:
        bad = client.post("/api/upload", data={"file": (fh, "up.png")},
                          content_type="multipart/form-data")
    assert bad.status_code == 400


def test_post_file_and_too_large(tmp_path, monkeypatch):
    monkeypatch.setattr(appmod, "BOARD_FILE", tmp_path / "board.md")
    monkeypatch.setattr(appmod, "DATA_DIR", tmp_path)
    r = client.post("/api/file", json={"content": "New.\n"})
    assert r.status_code == 200
    assert (tmp_path / "board.md").read_text() == "New.\n"
    big = client.post("/api/file", json={"content": "x" * 1_000_001})
    assert big.status_code in (413, 400)


def test_how_to_use_and_skill_download():
    r = client.get("/how-to-use")
    assert r.status_code == 200
    assert b"How to use" in r.data
    assert b"/download/skill.md" in r.data
    assert b"SKILL.md" in r.data
    dl = client.get("/download/skill.md")
    assert dl.status_code == 200
    assert "attachment" in dl.headers.get("Content-Disposition", "")
    assert b"board.md" in dl.data and b"latex" in dl.data
    assert client.get("/skill.md").status_code == 200
