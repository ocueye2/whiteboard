# AI Math Board

A Docker app that watches **one text file** and turns it into a spoken math lesson on a board. An AI (any AI — Muse, Gemini, a local model, a human) writes markdown + LaTeX into `board.md`. The app displays the markdown, **speaks it with TTS**, and writes the LaTeX onto a board.

**No MCP.** There is no MCP server, no keys, no OAuth. The file *is* the interface. See `SKILL.md` for the one-page contract any AI follows to write the file.

## Run it — one command

```bash
docker run -d --name whiteboard -p 8101:8101 -v whiteboard-data:/app/data ghcr.io/ocueye2/whiteboard:v0.1.1
```

Then open **http://&lt;host&gt;:8101**

That one command pulls the image, creates a named volume for `board.md`, and starts it. To stop / remove it later: `docker rm -f whiteboard` (the volume keeps your file).

## Run it from source (Docker Compose)

```bash
cp .env.example .env
docker compose up -d --build
```

- Data lives in `./data` — `board.md` is the whole lesson. Edit it on the host and the UI updates live (SSE, no refresh).
- **Downloadable via the web UI:** click **Download board.md** in the top bar, or `GET /download/board.md`. That downloads the source file as an attachment. `GET /board.md` returns the same file inline.
- **Upload a file:** click **Upload file** in the top bar (or drag a `.md` / `.txt` file onto the page) — it replaces `board.md` via `POST /api/upload`.
- First run seeds the worked example (`2x + 5 = 15`) if `board.md` does not exist. Set `SEED_EXAMPLE=0` to start empty. It never overwrites an existing file.

## Run it without Docker

```bash
python -m venv .venv && .venv/bin/pip install -r requirements.txt
BOARD_DATA_DIR=./data .venv/bin/python app.py   # http://127.0.0.1:8101
```

## How to write the file

Read `SKILL.md`. In short:

- Plain markdown = narration, spoken aloud.
- A fenced ```` ```latex ```` block = one equation on the board. Optional `@x,y` position.
- `<!-- CLEAR -->` on its own line = clear the board.

Append, don't rewrite.

## The board — progressive reveal (v0.1.1)

The board only shows work when the AI talks about it. A card appears when its segment is spoken, stays until a `CLEAR`, and scrubbing back hides later work again. Turn **Follow speech** off in the top bar to show all work at once instead.

## The player

- **Play / Pause / Stop, Rewind, Next, Replay** — segment by segment (one sentence / one equation at a time).
- **Caption bar + CC button** — the exact text being spoken, like subtitles. On by default.
- **Scrub bar, like a video** — drag or click to jump to any segment. Segment-based in v1 (browser speech has no true timestamps, so there is no 0:42 to seek to); the bar shows `segment k / N` and an estimated duration per segment. Scrubbing back past a `CLEAR` re-shows the pre-clear board.
- Speed 0.5×–2×, voice picker, auto-speak off by default.

## Voices, clear markers (v0.1.3)

- Voice picker now actually changes the voice: system voices when the System engine is used, and 8 Kokoro voices (Heart, Bella, Sarah, Nicole, Adam, Michael, Emma, George) when Kokoro is used. Kokoro was previously hardcoded to Heart.
- Playbar: amber ticks mark every segment where the board is cleared (`<!-- CLEAR -->`), clickable to jump there; the transcript shows a "— Board cleared —" divider at the same point.
- Page header is now Whiteboard, with the tagline "A board an AI can write on and talk you through".

## TTS in Zen / Firefox (v0.1.2)

Zen (Firefox on Linux) has no system voices — `speechSynthesis` is empty there, so the player used to say "TTS not supported". Now it falls back to **Kokoro in-browser TTS** (open 82M model, `af_heart`, WASM q8, ~88 MB downloaded once and cached). Use the system voice when it exists, Kokoro when it doesn't, or force it with Engine → Kokoro in the player. First Play in Zen takes a while to load the model — the status line says so.

## TTS fix (v0.1.1)

v0.1.0's player was silent in Chrome: it spoke synchronously right after `speechSynthesis.cancel()`, which Chrome drops, and Pause called `resume()` immediately after `pause()`. Fixed: cancel only when something is speaking, wait 120 ms before speaking, pause/resume are separate states, one token guards `onend`/`onerror`/fallback so it cannot advance twice, and a status line in the player says how many voices are available or why TTS is silent. A static copy of the same player lives at `docs/demo.html` for testing on GitHub Pages.

## Endpoints

- `GET /` — viewer
- `GET /health` — `{"ok": true}`
- `GET /api/file` — `{ content, mtime, segments[], ops[], cards[], errors[] }`
- `GET /api/events` — SSE, `file-changed` on each parse
- `POST /api/file` — replace `board.md` from the in-UI editor (1 MB cap)
- `GET /board.md` — raw file
- `GET /download/board.md` — download the file as an attachment
- `POST /api/upload` — upload a `.md` / `.txt` file (multipart, field `file`, 1 MB cap) to replace `board.md`

## Production notes

- No auth, no DB, no LLM key in v1. Anyone who can reach port 8101 can read the board and replace `board.md`. Run on localhost or behind your own tunnel / reverse proxy with auth in front. Do not expose 8101 directly.
- Image: `ghcr.io/ocueye2/whiteboard:latest` (published on `v*` tags). `docker compose -f docker-compose.ghcr.yml up -d` pulls it.
- Back up `./data/board.md` — that file is the whole lesson.

## Tests

```bash
python -m pytest tests/ -q   # 8+ tests: parser, replay/rewind, verbaliser
```
