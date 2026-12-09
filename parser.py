"""Parse board.md into speakable segments + board ops.

The file is the API (see DESIGN.md / SKILL.md):
- plain markdown  -> narration segment (spoken, shown in transcript)
- ```latex [@x,y] -> board write op + spoken segment (verbalised)
- <!-- CLEAR -->  -> board clear op (silent by default)

Board state is a replay of ops in order. Parsing is total: malformed
input produces an error entry, never an exception.
"""
from __future__ import annotations

import re

BOARD_W, BOARD_H = 2000, 1200
DEFAULT_X = 120
DEFAULT_Y = 80
ROW_GAP = 120
MAX_LATEX_CHARS = 2000
MAX_OPS = 500
MAX_NOTE_CHARS = 200

_CLEAR_RE = re.compile(r"^\s*<!--\s*CLEAR\s*-->\s*$")
_RANT_START_RE = re.compile(r"^\s*<!--\s*RANT\s*-->\s*$")
_RANT_END_RE = re.compile(r"^\s*<!--\s*(?:/RANT|END\s+RANT)\s*-->\s*$")
_FENCE_RE = re.compile(r"^```(\w*)\s*(?:@(-?\d+)\s*,\s*(-?\d+))?\s*(.*?)\s*$")
_ATTR_RE = re.compile(r'(\w+)="([^"]*)"')
_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
MAX_ID_CHARS = 64
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")
_SENTENCE_RE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[]|$)")


def _split_sentences(text: str) -> list[str]:
    parts = [p.strip() for p in _SENTENCE_RE.split(text.strip()) if p.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def _strip_inline_math(text: str) -> str:
    # Keep the words, drop $ delimiters for the transcript text version.
    return text.replace("$$", "").replace("$", "")


def parse(content: str) -> dict:
    """Return {"segments": [...], "ops": [...], "errors": [...]}."""
    if content is None:
        content = ""
    lines = content.splitlines()
    segments: list[dict] = []
    ops: list[dict] = []
    errors: list[dict] = []
    seg_id = 0
    op_id = 0
    next_x, next_y = DEFAULT_X, DEFAULT_Y
    in_rant = False
    i = 0
    n = len(lines)

    def add_segment(kind: str, text: str, latex: str | None = None,
                    op_index: int | None = None, note: str | None = None):
        nonlocal seg_id
        # ops_up_to: how many board ops have happened by this point in the
        # file. The board only shows work up to the segment being spoken
        # (progressive reveal), so a segment knows its own board state.
        # rant: True when the segment sits between <!-- RANT --> markers —
        # an off-topic aside the viewer can skip with the UI checkbox.
        seg = {"id": seg_id, "kind": kind, "text": text,
               "latex": latex, "op_index": op_index, "note": note,
               "ops_up_to": len(ops), "rant": in_rant}
        seg_id += 1
        segments.append(seg)
        return seg

    def add_op(kind: str, **kw):
        nonlocal op_id
        if len(ops) >= MAX_OPS:
            errors.append({"line": None, "message": "too many board ops (max 500); oldest dropped from board view"})
            return None
        op = {"id": op_id, "kind": kind, **kw}
        op_id += 1
        ops.append(op)
        return op

    while i < n:
        line = lines[i]
        if _RANT_START_RE.match(line):
            if in_rant:
                errors.append({"line": i + 1, "message": "nested <!-- RANT --> — a rant is already open"})
            in_rant = True
            i += 1
            continue
        if _RANT_END_RE.match(line):
            if not in_rant:
                errors.append({"line": i + 1, "message": "<!-- /RANT --> without a matching <!-- RANT -->"})
            in_rant = False
            i += 1
            continue
        if _CLEAR_RE.match(line):
            add_op("clear")
            next_x, next_y = DEFAULT_X, DEFAULT_Y
            i += 1
            continue

        m = _FENCE_RE.match(line)
        if m:
            lang = (m.group(1) or "").lower()
            if lang == "latex":
                x = int(m.group(2)) if m.group(2) is not None else None
                y = int(m.group(3)) if m.group(3) is not None else None
                # Fence attributes: note="...", id="...", parent="a,b".
                # Anything that is not a key="value" pair is an error.
                attrs = dict(_ATTR_RE.findall(m.group(4) or ""))
                leftover = _ATTR_RE.sub("", m.group(4) or "").strip()
                if leftover:
                    errors.append({"line": i + 1, "message": f"unrecognised fence attribute: {leftover}"})
                note = attrs.get("note")
                if note is not None and len(note) > MAX_NOTE_CHARS:
                    errors.append({"line": i + 1, "message": "note too long (>200 chars) — truncated"})
                    note = note[:MAX_NOTE_CHARS]
                card_id = attrs.get("id")
                if card_id is not None and not _ID_RE.match(card_id):
                    errors.append({"line": i + 1, "message": f"bad card id {card_id!r} — use letters, digits, - or _, starting with a letter"})
                    card_id = None
                parents = []
                if "parent" in attrs:
                    for pid in attrs["parent"].split(","):
                        pid = pid.strip()
                        if not pid:
                            continue
                        if not _ID_RE.match(pid):
                            errors.append({"line": i + 1, "message": f"bad parent id {pid!r} — ignored"})
                        else:
                            parents.append(pid)
                buf: list[str] = []
                j = i + 1
                closed = False
                while j < n:
                    if lines[j].strip() == "```":
                        closed = True
                        break
                    buf.append(lines[j])
                    j += 1
                latex = "\n".join(buf).strip()
                if not closed:
                    errors.append({"line": i + 1, "message": "unclosed ```latex block"})
                if not latex:
                    errors.append({"line": i + 1, "message": "empty ```latex block — nothing written to board"})
                elif len(latex) > MAX_LATEX_CHARS:
                    errors.append({"line": i + 1, "message": "latex block too long (>2000 chars) — skipped"})
                elif "\n" in latex and latex.count("\n") > 0 and len([l for l in latex.splitlines() if l.strip()]) > 1:
                    # One equation per block (SKILL.md rule); keep first, flag rest.
                    first = next(l for l in latex.splitlines() if l.strip())
                    errors.append({"line": i + 1, "message": "latex block has more than one line — only the first was written; use one block per equation"})
                    latex = first
                    px = x if x is not None else next_x
                    py = y if y is not None else next_y
                    if in_rant:
                        errors.append({"line": i + 1, "message": "latex inside a RANT section — it will be skipped with the rant; keep essential steps outside rants"})
                    op = add_op("write", latex=latex, x=px, y=py, note=note,
                                card_id=card_id, parents=parents, line=i + 1,
                                rant=in_rant)
                    if op is not None:
                        add_segment("latex", latex, latex=latex, op_index=op["id"], note=note)
                    if x is None:
                        next_y = py + ROW_GAP
                else:
                    px = x if x is not None else next_x
                    py = y if y is not None else next_y
                    # Clamp to board so a bad @x,y cannot place a card off-screen.
                    px = max(0, min(BOARD_W - 40, px))
                    py = max(0, min(BOARD_H - 40, py))
                    if in_rant:
                        errors.append({"line": i + 1, "message": "latex inside a RANT section — it will be skipped with the rant; keep essential steps outside rants"})
                    op = add_op("write", latex=latex, x=px, y=py, note=note,
                                card_id=card_id, parents=parents, line=i + 1,
                                rant=in_rant)
                    if op is not None:
                        add_segment("latex", latex, latex=latex, op_index=op["id"], note=note)
                    if x is None:
                        next_y = py + ROW_GAP
                i = (j + 1) if closed else n
                continue
            # Any other fenced block: show as narration text, ignore for board.
            buf = []
            j = i + 1
            while j < n and lines[j].strip() != "```":
                buf.append(lines[j])
                j += 1
            body = "\n".join(buf).strip()
            if body:
                for s in _split_sentences(body):
                    add_segment("narration", s)
            i = j + 1 if j < n else n
            continue

        hm = _HEADING_RE.match(line)
        if hm:
            add_segment("heading", hm.group(2).strip())
            i += 1
            continue

        if line.strip():
            # Paragraph: accumulate until blank line / fence / clear / heading.
            para: list[str] = [line.strip()]
            i += 1
            while i < n and lines[i].strip() and not _FENCE_RE.match(lines[i]) \
                    and not _CLEAR_RE.match(lines[i]) and not _HEADING_RE.match(lines[i]) \
                    and not _RANT_START_RE.match(lines[i]) and not _RANT_END_RE.match(lines[i]):
                para.append(lines[i].strip())
                i += 1
            text = _strip_inline_math(" ".join(para))
            for s in _split_sentences(text):
                add_segment("narration", s)
            continue
        i += 1

    if in_rant:
        errors.append({"line": None, "message": "unclosed <!-- RANT --> — the rest of the file is a rant"})

    # Post-pass: card ids must be unique (first wins), parents must exist.
    # A parent may be defined later in the file, so this runs after the
    # whole file is parsed. Dangling parents are dropped with an error,
    # never a crash — the card still lands on the board, just unlinked.
    seen_ids: dict[str, int] = {}
    for op in ops:
        if op["kind"] != "write":
            continue
        cid = op.get("card_id")
        if cid:
            if cid in seen_ids:
                errors.append({"line": op.get("line"),
                               "message": f"duplicate card id {cid!r} — first one wins, this card is unlinked"})
                op["card_id"] = None
            else:
                seen_ids[cid] = op["id"]
    for op in ops:
        if op["kind"] != "write" or not op.get("parents"):
            continue
        kept = []
        for pid in op["parents"]:
            if pid in seen_ids:
                kept.append(pid)
            else:
                errors.append({"line": op.get("line"),
                               "message": f"parent id {pid!r} does not exist — edge dropped"})
        op["parents"] = kept
        op.pop("line", None)
    for op in ops:
        op.pop("line", None)

    return {"segments": segments, "ops": ops, "errors": errors}


def replay(ops: list[dict], up_to: int | None = None) -> list[dict]:
    """Board cards after applying ops[:up_to] (None = all). CLEAR empties."""
    cards: list[dict] = []
    limit = len(ops) if up_to is None else max(0, min(len(ops), up_to))
    for op in ops[:limit]:
        if op["kind"] == "clear":
            cards = []
        elif op["kind"] == "write":
            cards.append({"id": op["id"], "latex": op["latex"],
                          "x": op["x"], "y": op["y"], "note": op.get("note"),
                          "card_id": op.get("card_id"),
                          "parents": list(op.get("parents") or []),
                          "rant": bool(op.get("rant"))})
    return cards
