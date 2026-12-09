# AI Math Board — Design Doc

**Status:** Design only — 2026-12-08. Not built yet. Awaiting user's go-ahead to build.
**Repo (proposed):** `ocueye2/whiteboard`
**Name in doc:** whiteboard (rename before build if user wants another name)

## What it is, in one line

A Docker app that watches **one text file** and turns it into a spoken math lesson on a board. An AI (any AI — Muse, Gemini, a local model, a human) writes markdown + LaTeX into that file. The app displays the markdown, **speaks it with TTS**, and writes the LaTeX onto a board. It can also clear the board, on command from the same file.

**MCP added v0.1.4 (reversing the earlier cut):** the file is still the interface — MCP just writes to it. `POST /mcp` (JSON-RPC 2.0, MCP 2025-06-18) with `board_get` / `board_write_latex` / `board_clear`, Bearer keys minted in-app, SHA256-hash-only, revocable, 120/hr. No OAuth, no users. See the v0.1.4 section below.

## The file is the API

### File: `board.md`

- Lives in the Docker volume: `./data/board.md` on the host, `/app/data/board.md` in the container.
- Also editable in the web UI (a plain textarea / editor pane) for testing without an external AI.
- The app watches it (poll mtime every 500 ms + inotify where available) and re-parses on change. The browser gets updates over SSE — no refresh needed.
- The file is append-only in normal use. The AI appends a new section per turn. It does **not** rewrite the whole file each time, so history / rewind stays intact.
- Board state is **derived by replaying the file from top to bottom**: start empty, apply each board op in order. That makes the file the single source of truth and makes rewind trivial — replay up to op N.

### File format (canonical — this is what `SKILL.md` teaches)

```markdown
# A worked example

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
```

Rules:

1. **Plain markdown = narration.** Headings, paragraphs, lists, bold/italic are shown in the transcript pane and spoken by TTS. Inline `$...$` math is rendered with KaTeX in the transcript and spoken in words (see §TTS).
2. **Fenced `latex` block = write to board.** One expression per block. Optional position `@x,y` in the fence info string (pixels on a 2000×1200 board, origin top-left). No position = auto-place below the last item, 120 px down, left-aligned at x=120. Empty / unparseable LaTeX does not crash the board: it renders as a red error card on the board and is skipped for speech.
3. **`<!-- CLEAR -->` = clear the board.** Exact string, on its own line. Board empties; transcript and speech history are kept. The next `latex` block starts fresh at the default position.
4. **Anything else is ignored for the board** (code fences in other languages, images, links) but still shown in the transcript if it is markdown.
5. **No other commands in v1.** No move, delete-one, or edit-one. If the AI wants a correction, it issues `CLEAR` and re-writes, or appends a corrected equation below the old one. This keeps the parser — and `SKILL.md` — to one page.

### `SKILL.md` (ships in the repo root)

One page, written for an AI agent, not a human. Contents:

- Where the file lives and how to open/append it.
- The three rules above, with a minimal working example (the one in §File format).
- Do: append one section per step, one `latex` block per equation, keep narration short (1–2 sentences per step, it will be spoken aloud).
- Don't: rewrite the whole file, emit a `CLEAR` unless the board is actually full / the topic changes, put two equations in one block, put narration inside a `latex` block.
- Positioning: omit `@x,y` unless layout matters; the app auto-stacks.
- Speaking math: write narration in words where it matters (`"x squared"` in prose is fine; the LaTeX block holds the symbols).

`SKILL.md` is the contract. If an AI follows it, the board works. No other setup is needed.

## Layout

```
┌──────────────────────────────────────────────────────────────┐
│ AI MATH BOARD   board.md • updated 22:54:03 • ● watching     │
├──────────────────────────────────┬───────────────────────────┤
│                                  │  TRANSCRIPT (markdown)    │
│  BOARD — KaTeX, 2000×1200,       │  ─────────────────────    │
│  pan / zoom, free-positioned     │  Solve 2x + 5 = 15.   ▶   │
│  LaTeX cards                     │  Subtract 5…          ▶   │
│                                  │  So x is 5.           ▶   │
│  2x + 5 = 15                     │                           │
│  2x = 10                         │  [file editor — collapsed │
│  x = 5                           │   by default]             │
├──────────────────────────────────┴───────────────────────────┤
│  CAPTION BAR: “Subtract 5 from both sides.”  [CC on]        │
│  ───────────●────────────────────────────────────  3 / 9 ─── │
│  TTS BAR:  ⏮ Rewind  ▶/⏸ Play  ⏭ Next  ↺ Replay  1.0× ▾   │
│  Voice: [System default ▾]  ☐ Auto-speak new text  [CC]     │
└──────────────────────────────────────────────────────────────┘
```

- **Board (left, ~65%):** KaTeX-rendered LaTeX cards, positioned by `@x,y` or auto-stacked. Pan (drag empty space) / zoom (wheel / pinch). Click a card to see its raw LaTeX. User can drag cards to rearrange — dragging is a *view* move only, it does not rewrite `board.md`.
- **Transcript (right, ~35%):** the markdown as rendered HTML (KaTeX for inline math). Each speakable segment is a clickable row. Current segment is highlighted while speaking.
- **Caption bar (above the TTS bar, always visible when CC is on):** one line, the exact text of the segment currently being spoken — like subtitles on a video. See §Captions + scrub bar.
- **TTS bar (bottom, always visible):** the transport controls plus the video-style scrub bar. See §TTS + rewind and §Captions + scrub bar.
- **Top bar:** filename, last-updated time, watching indicator, Clear (user button — same effect as `<!-- CLEAR -->`, but does not edit the file; it appends a `CLEAR` marker to the in-memory replay only... see open decision D2), Undo / board-history scrubber (see §Rewind).

Mobile: single column, board on top, transcript + TTS bar below, TTS bar pinned to bottom.

## TTS + rewind

This is a named feature, not a checkbox. Design it as a segment player, not a single utterance.

### Engine: browser SpeechSynthesis (v1)

- No server TTS, no API key, no cost, works offline. `speechSynthesis` in the browser does the speaking.
- Known limit, stated plainly: SpeechSynthesis has **no true seek**. There is no "go to 0:42". So rewind is implemented at the segment level (below), never by pretending to seek inside one utterance.
- Optional v2 (not in v1 scope): server-side TTS (e.g. Piper / OpenAI TTS) producing audio files with real timestamps, which *would* allow second-accurate seek. The segment model is kept so v2 can drop in underneath it.

### Segmentation (how speech is chunked)

On every file parse, narration is split into **speakable segments**:

- One segment per sentence in a paragraph, per list item, per heading (headings are spoken once, short).
- A `latex` block is a segment too: spoken as words via the verbaliser (§Speaking math), e.g. `2x + 5 = 15` → "two x plus five equals fifteen". The board card and the transcript row stay linked to that segment.
- `<!-- CLEAR -->` is not spoken (or spoken as a one-word "Clearing the board." — decision D3; default: silent, with a visual flash on the board).
- Segments are numbered, stable per file version, and listed in the transcript. The player state is `{ segmentIndex, playing, rate, voice, captionsOn }`.

### Controls (all in the TTS bar + clickable transcript)

| Control | Behaviour |
|---|---|
| Play / Pause | `speechSynthesis.resume()` / `.pause()`. Pausing mid-segment resumes that segment. |
| **Rewind ⏮** | Cancel current utterance, `segmentIndex -= 1` (min 0), speak that segment from its start. Pressing it repeatedly walks back one segment at a time. This is the rewind. |
| Next ⏭ | Cancel, `segmentIndex += 1`, speak it. |
| Replay ↺ | Re-speak the *current* segment from its start. |
| Click a transcript row | Jump to that segment and speak it. |
| Rate | 0.5×–2×, persisted in localStorage. Applies to the next utterance (SpeechSynthesis rate is per-utterance). |
| Voice | Browser voice picker, persisted. Default: system default. |
| Auto-speak | Off by default. When on, newly appended segments are queued and spoken as they arrive. When off, new text appears silently and the user presses Play. Off is the safe default — an AI appending mid-sentence should not talk over the user. |
| Stop ■ | Cancel everything, `segmentIndex` stays where it stopped. |
| Scrub bar (video-style) | Drag / click the bar to jump to any segment. See §Captions + scrub bar. |
| CC / Captions button | Toggles the caption bar on/off. On by default. Persisted in localStorage. |

### Captions + scrub bar (video-style player, added 2026-12-08)

The player should feel like a video player, not a bare TTS button row.

**Caption button + caption bar:**
- A `CC` button in the TTS bar toggles captions. On by default, persisted in localStorage.
- The caption bar sits directly above the TTS bar, full-width, one line (two on small screens, truncated with ellipsis if longer). It shows the *exact* text of the segment currently being spoken — the same text the verbaliser speaks for a `latex` segment, e.g. “two x plus five equals fifteen”, with the raw LaTeX shown on the board card next to it.
- When paused / stopped, the caption bar shows the last spoken segment, greyed, with “Paused” — it never goes blank mid-lesson. When captions are off, the bar collapses and the transcript highlight is the only visual cue.
- Captions are also the accessibility path: if the browser has no voices / TTS is unavailable, the lesson is still fully readable via captions + transcript, and Play just advances the highlight + caption without sound (and says so once, in the bar).

**Scrub bar — move forward and back like a video:**
- A horizontal bar under the caption bar, above the transport buttons, spanning the full player width — exactly where a video progress bar sits.
- It is **segment-based, not time-based** in v1, and the doc must not pretend otherwise: browser SpeechSynthesis gives no per-word timestamps and no true seek, so there is no 0:42 to jump to. The bar has N stops, one per segment. Filled portion = `segmentIndex / totalSegments`. The thumb / fill shows `segment k / N` and, on hover/drag, the first words of the segment under the pointer.
- Interaction: click anywhere on the bar = cancel current utterance, jump to that segment, and (if it was playing) speak it from its start; if paused, just move the highlight + caption there. Drag the thumb = same, live, with the caption preview updating as you drag; speaking starts on release. Keyboard: Left/Right arrows (when the player is focused) = previous / next segment, same as ⏮ / ⏭.
- The bar also drives the board: jumping to a segment highlights the board card linked to that segment (if any) and, if the segment is after a `CLEAR`, the board shown is the replay up to that point. Scrubbing back past a clear re-shows the pre-clear board — that is the board-rewind behaviour, for free.
- Estimated time: each segment shows an estimated duration in the tooltip (`~4s`, from word count / 150 wpm at 1.0×, scaled by rate). This is an estimate only, labelled as such — never a real timestamp.
- v2 (server TTS audio files): the same bar becomes time-based — real seconds, real seek, same UI. The segment model is kept so v2 drops in underneath it without changing the bar.

### Speaking math (verbaliser, v1 — small, explicit)

A tiny function, not a model: strip `$`, `$$`, `\left`/`\right`, then replace common tokens in order: `^2` → "squared", `^3` → "cubed", `^n` → "to the power n", `\frac{a}{b}` → "a over b", `\sqrt{x}` → "square root of x", `+` → "plus", `-` → "minus", `=` → "equals", `\times`/`\cdot` → "times", `\div` → "divided by", `\pi` → "pi", `\infty` → "infinity". Anything unrecognised is read literally (e.g. `\theta` → "theta" after stripping the backslash). Wrong-but-readable beats silent. The raw LaTeX is always visible on the board / in the transcript, so a bad verbalisation is correctable by eye.

### Board rewind (bonus, cheap because of replay)

Because board state is a replay of the file, the app keeps the ordered op list (`write #1…#N`, `clear`). A history scrubber (Undo button + a small `op k/N` readout) replays up to op k. This is board rewind; it is separate from speech rewind and does not edit `board.md` — it is a view into history. Redo = step forward again. Clearing via the UI button appends a `clear` op to the *session* replay only, not to the file (D2).

## Server + data

Reuse the proven Canvas MCP / StudyMCP shape, minus auth and minus MCP:

- **Stack:** Python 3.12, Flask, gunicorn (2 workers, 4 threads), SQLite only for board-session metadata if needed — v1 target is **no DB at all**: board state is derived from `board.md`, speech state is client-side. If a DB appears, it is only for the optional in-UI edit history. Prefer no DB.
- **Port:** 8101 (8098 StudyMCP, 8099 Canvas MCP, 8100 ha-ar-control — 8101 is free).
- **Endpoints (v1):**
  - `GET /` — the viewer (board + transcript + TTS bar + editor).
  - `GET /health` — `{"ok": true}`.
  - `GET /api/file` — `{ mtime, content, segments[], ops[] }` — the parsed file.
  - `GET /api/events` — SSE stream, pushes a `file-changed` event on each parse.
  - `POST /api/file` — replace `board.md` from the in-UI editor (body: `{content}`; 1 MB cap). This is the only write endpoint. No auth in v1 — single-user, local / tunnel-only (see §Security).
  - `GET /board.md` — raw file, for an AI that wants to read it over HTTP.
  - `GET /download/board.md` — **downloadable via the web UI**: the source file as an attachment (top-bar “Download board.md” button). Added 2026-12-08 at the user's request.
- **No login in v1.** Single-user viewer, intended to run on localhost or behind the user's own Cloudflare tunnel. Adding accounts would add a second source of truth for who may write the file; the file's own permissions are the access control. Revisit if it is ever exposed publicly (D1).
- **Static assets:** vendored KaTeX (already in `~/workspace/math-notes/vendor/katex` — copy it, do not CDN it, so the board works offline) + a small `marked`-style markdown renderer (vendored or 100 lines of hand-rolled — prefer vendored `marked` if it can be pinned offline; no build step, plain `<script>` tags).
- **File watching:** server polls `board.md` mtime every 500 ms; on change, re-parse, broadcast SSE. Also re-parse on `POST /api/file`. Partial writes: parse only when mtime is stable across two polls (debounce 300 ms) so a slow AI append does not flash a half-written equation.

## Docker

Reuse the Canvas MCP v0.2.1 Dockerfile pattern (it fixed the real bugs: non-root user, entrypoint chown of the data volume):

```dockerfile
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ENV=production PORT=8101
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
  && groupadd -r app && useradd -r -m -d /home/app -g app app \
  && mkdir -p /app/data /home/app && chown -R app:app /app /home/app
COPY app.py parser.py verbaliser.py entrypoint.py ./
COPY static ./static
COPY templates ./templates
COPY SKILL.md README.md ./
RUN chown -R app:app /app /home/app
VOLUME ["/app/data"]
EXPOSE 8101
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8101/health', timeout=4)"
ENTRYPOINT ["python", "/app/entrypoint.py"]
CMD ["gunicorn", "--bind", "0.0.0.0:8101", "--workers", "2", "--threads", "4", "--timeout", "120", "app:app"]
```

- `docker-compose.yml`: `8101:8101`, `./data:/app/data`, `restart: unless-stopped`, same logging + resource limits as Canvas MCP (1 CPU / 512 MB).
- `docker-compose.ghcr.yml` + `.github/workflows/docker-build.yml`: tests + build on push, publish to GHCR on `v*` tags — same tag-gates-publish rule as Canvas MCP / StreamDeck / Flows. **Workflow files go via the browser web UI** (push_files 403s on `.github/workflows/*` — known, do not retry through the connector).
- `.env.example`: only `PORT`, `BOARD_FILE=/app/data/board.md`, `SEED_EXAMPLE=1`. No secrets in v1. If `SEED_EXAMPLE=1` and `board.md` does not exist, seed the worked example from §File format on first start; never overwrite an existing file.
- `entrypoint.py`: start as root only to chown `/app/data`, then drop to `app` before gunicorn (the v0.2.1 fix).

## Repo layout (proposed)

```
whiteboard/
  DESIGN.md            # this file
  SKILL.md             # the one-page contract for any AI writing board.md
  README.md            # run it, file format (short), TTS controls
  Dockerfile
  docker-compose.yml
  docker-compose.ghcr.yml
  .github/workflows/docker-build.yml   # via web UI, not connector
  .env.example
  .dockerignore
  .gitignore           # data/, .env
  requirements.txt     # flask, gunicorn — pinned
  app.py               # Flask: /, /health, /api/file, /api/events, /board.md
  parser.py            # board.md -> segments[] + ops[] + errors[]
  verbaliser.py        # LaTeX -> speakable words
  entrypoint.py
  static/
    app.js             # board render, transcript, SSE, TTS segment player
    style.css
    vendor/katex/      # copied from math-notes
  templates/
    index.html
  tests/
    test_parser.py     # latex blocks, CLEAR, positions, malformed input
    test_verbaliser.py # frac/sqrt/powers, unknown tokens
    test_replay.py     # clear + rewind: replay up to op k
    test_app.py        # /health, /api/file, SSE smoke, POST cap
  data/
    board.md           # seeded example on first run; gitignored in real use
```

## Testing (before calling it done)

- Parser: 10+ cases — basic write, positioned write, auto-stack, CLEAR, CLEAR then write, malformed LaTeX (no crash), empty file, file with no latex, `latex` block with two equations (error, not two cards).
- Verbaliser: `2x + 5 = 15`, `\frac{1}{2}`, `\sqrt{144}`, `x^2`, unknown `\theta` / `\alpha`.
- Replay / rewind: file with write, write, CLEAR, write → replay to op 2 shows 2 cards, to op 3 shows 0, to op 4 shows 1.
- App: `/health` 200, `/api/file` returns segments + ops, POST replaces file, SSE emits on change.
- Browser (real, not jsdom — the Math Canvas lesson): open the built page, seed example loads, KaTeX renders, Play speaks (or at least the segment player advances and highlights — SpeechSynthesis in a headless browser may be silent, so assert state, not sound), Rewind moves `segmentIndex` back one, clicking a transcript row jumps.
- Captions + scrub: CC toggles the caption bar and persists; caption text always matches the spoken segment; clicking the scrub bar at ~2/3 jumps to the segment at that fraction and updates caption + highlight; dragging the thumb previews the segment under it without speaking until release; Left/Right arrows step segments.
- Docker: `docker compose up --build` starts, `/health` green, `board.md` edit in `./data` appears in the UI without restart. (Sandbox cannot run containers — mark Docker build as NOT verified in sandbox if it cannot be run here, and verify on the user's machine / GHCR instead. Do not claim a Docker build passed if it was not run.)

## Security / limits (v1, stated honestly)

- No auth (MCP keys are Bearer <redacted>, not user accounts), no LLM key in the app. Anyone who can reach the port can read the board and replace `board.md` via `POST /api/file`. Run it on localhost or behind the user's own tunnel / reverse proxy with auth in front. Do not expose 8101 directly to the internet.
- `POST /api/file` capped at 1 MB; LaTeX blocks capped at 2,000 chars each; max 500 board ops per file (beyond that, oldest writes are dropped from the board view but kept in the transcript — file is still the truth).
- No secrets in the repo, no `.env` committed. `SECRET_KEY` is not needed with no sessions; if sessions are ever added, fail-fast without one (Canvas MCP rule).

## Open decisions (need the user, or a default is stated)

- **D1. Auth:** default v1 = none, local/tunnel only. If the user wants it reachable by others, add the StudyMCP/Canvas MCP login before exposing it.
- **D2. UI Clear button:** default = appends a `clear` op to the session replay only, does *not* edit `board.md`. Alternative: it appends `<!-- CLEAR -->` to the file itself. Pick the file-appending version if the user wants the file to stay the full truth after a manual clear.
- **D3. Speaking CLEAR:** default = silent + board flash. Alternative = speak "Clearing the board."
- **D4. Board size / auto-layout:** default = 2000×1200 board, auto-stack at x=120, 120 px vertical gap. Alternative = infinite canvas (Math Canvas v3 style). v1 is fixed-size — simpler replay, simpler positions in `SKILL.md`.
- **D5. Repo name:** `whiteboard` is provisional. User's call before the GitHub push.
- **D6. Seed example:** default = seed the `2x + 5 = 15` example on first run. Alternative = start with an empty board.

## v0.1.4 changes (Dec 8, 2026 — user-requested, main chat)

- **Board notes:** a `note="..."` attribute on a ```latex fence (with or without @x,y) attaches a short hover note to the card — shown as a tooltip + ⓘ badge, never spoken, max 200 chars. MCP `board_write_latex` takes an optional `note`. Parser, replay, cards and segments all carry `note`. SKILL.md documents it.

- **How to Use page** (`/how-to-use`, Pages demo `how-to-use.html`): Download SKILL.md, copyable AI prompt, load-it-back steps, plus an MCP Connect section (mint key + config snippet).
- **MCP** (see above): `board_get` / `board_write_latex` / `board_clear`, Bearer keys, `mcp_core.py`, tests in `tests/test_mcp.py`.
- **README TODO section** + screenshot (below).
- **`?show=all`** URL param shows all work at once (for screenshots / sharing); otherwise the board reveals only as it is spoken.

## Testing-branch changes (Dec 9, 2026 — `testing` branch, not released)

- **Notes beside equations:** the same single `note` field is also shown under the equation on the card (`.noteText`) and under the transcript latex step — one note, shown beside and on hover.
- **Scrollable board:** `#boardWrap` is `overflow:auto` around the fixed 2000×1200 `#board`; wheel / trackpad / keyboard scroll natively, dragging empty space pans. (It used to be `overflow:hidden` with a wheel handler that zoomed, so off-screen cards could never be reached.)
- **Git-tree edges:** a latex fence can carry `id="a"` and `parent="b"` (comma list `parent="a,b"` merges). Parser validates ids and parents (dangling parent = error, edge dropped, card still lands). An `<svg id="edges">` layer inside `#board` draws cubic-Bézier curves with arrowheads from parent bottom-center to child top-center, only when both endpoints are visible (follows progressive reveal, disappears with CLEAR). MCP `board_write_latex` takes optional `id` / `parent`. SKILL.md §2c documents it. Example: `examples/diverging-paths.md`.
- **Zoom (view-only, no contract change):** − / + buttons, Fit, Reset and a zoom % label in the header; keys `+`/`=` in, `-` out, `0` reset; Ctrl/Cmd+wheel zooms while a plain wheel keeps scrolling. Range 25%–200% in 25% steps (Fit sets an exact value, snapped on the next step). Implementation: `#board` is scaled with a transform (origin top left) and `#boardSizer` is sized to 2000×zoom × 1200×zoom so scrollbars and drag-pan keep working; edge geometry uses board coordinates (`offsetLeft`/`offsetTop`), so arrows stay attached at any zoom. Pure math lives in `static/zoom.js` (unit-tested, `tests/test_zoom.js`); the Pages demo inlines an identical copy. Zoom persists in localStorage (`wb_zoom`).
- **Hidden board scrollbars:** `#boardWrap` keeps `overflow:auto` but hides its scrollbars (`scrollbar-width:none` + `::-webkit-scrollbar{display:none}`) — wheel / keyboard / drag scrolling all still work.
- **Rants:** `<!-- RANT -->` ... `<!-- /RANT -->` marks an off-topic aside (SKILL.md §2d). Parser flags those segments and any latex inside with `rant: true` (unclosed / nested / stray markers are errors, never crashes; a `latex` block inside a rant gets an error and is skipped with the rant). Player: a **Skip rants** checkbox in the controls (persisted in localStorage `wb_skip_rants`, off by default) makes automatic advance jump over rant segments — manual jumps (transcript / scrub / Rewind / Next) still play whatever was clicked. Rant cards are hidden from the board while skipping (show-all mode still shows everything). Rant segments get violet ticks on the scrub bar and a "Rant" badge + purple edge in the transcript. No MCP change: rants are written into `board.md` directly. Seed example has a rant about the equals sign (Robert Recorde, 1557).
- **Stock example now diverges:** after the CLEAR, the seed solves `2x + 6 = 14` two ways — subtract-then-divide on the left, divide-first on the right — and merges on `x = 4` (21 segments total). The merge card is `id="merge"`, not `id="answer"`, because the first part already uses `answer` for `x = 5` and duplicate ids would unlink the merge. The fractions bit it replaced is gone from the seed (still in `examples/diverging-paths.md` as the standalone diverging example).
- **Speech Rule Engine for equations (demo only):** the Pages demo vendors SRE 4.1.5 (`docs/vendor/sre/sre.js` + `mathmaps/base.json` + `mathmaps/en.json`, ~932 KB, duplicated under `docs/testing/vendor/sre/` so the preview copy's relative paths work). LaTeX goes KaTeX → MathML (only the `<math>` element — KaTeX also emits an annotation with raw LaTeX that SRE would read aloud as garbage) → `SRE.toSpeech` with Clearspeak, which reads like a teacher ("the fraction with numerator … and denominator …") instead of Mathspeak's verbose "StartFraction … EndFraction". Setup is async (`setupEngine` → `engineReady`); until it resolves, latex segments keep the regex `verbalise()` text, then their spoken text is replaced in place. If SRE fails to load, the regex fallback just keeps working. Flask app untouched — SRE is JavaScript, so the server-side Python verbaliser stays.
- **Hide transcript button:** a **Hide transcript** button in the demo header hides the transcript panel and lets the board take the full width; it flips to **Show transcript** to bring it back. Choice persists in localStorage (`wb_hide_transcript`).
- **Keyboard shortcuts (demo):** Space toggles play/pause, Left/Right step one segment back/forward (same as Rewind/Next). Skipped when focus is on a select or input, so arrows still change the voice picker and scrub slider. A focused BUTTON is deliberately not skipped: clicking a button leaves focus on it (clicking plain page background does not move focus), so skipping buttons killed the shortcuts right after using the player — verified as a real failure in a browser check Dec 9, 11:15–11:18 EST. Space on a focused button is handled here with preventDefault so it can't also fire the button natively.
- **Persisted player state (demo, localStorage — not HTTP cookies, so nothing is sent to the server):** voice (`wb_kokoro_voice` / `wb_system_voice`, same keys as the Flask app, restored into the picker once voices load), captions on/off (`amb_cc`, same key as the app), transcript hidden/shown (`wb_hide_transcript`), current segment (`wb_idx`, saved on every UI update, restored and clamped on load so a reload resumes where you left off), transcript scroll position (`wb_transcript_scroll`, throttled while scrolling plus a flush on pagehide, restored after the first render).
- **Resume bug, demo-only (Dec 9, 11:29 EST):** the demo's `play()` only called `synth.resume()` when resuming from pause, so resuming a paused Kokoro segment flipped the button to Pause while the audio stayed paused forever (caught by a browser check — the label moved, no audio, status stuck on "Paused."). Fixed to resume whichever engine is speaking (`kokoroAudio.play()` for Kokoro, `synth.resume()` for system voices), falling back to re-speaking the segment if nothing can resume. The Flask app's `play()` already did both — the demo was an older port. Also fixed in the same push: a fatal `ReferenceError` — the CC-restore line used `$("ccBtn")` before `const $` was initialized, which killed the whole script on reload (page stuck on "Loading voices…", 0/0, empty transcript) once localStorage had values to restore. The `$` use was moved below its definition. Lesson: any top-level `$()` call must come after the `const $` line.
- **Mobile-friendly board (demo):** on narrow screens (≤700px) the layout stacks — board on top, transcript below capped at 38vh. `#boardWrap` has `touch-action:none` so gestures are handled by the demo, not the browser: one-finger touch drag pans from anywhere on the board (including on cards), and a two-finger pinch zooms the board live, snapping to the nearest 25% step on release. Mouse middle-drag / left-drag pan unchanged.

## v0.1.2 changes (Dec 8, 2026 — user-reported, Zen)

- **TTS still silent in Zen, even after installing system voices:** Zen/Firefox on Linux gets voices from speech-dispatcher, which is often empty. Fix: Kokoro in-browser TTS fallback (kokoro-js 1.2.1, `onnx-community/Kokoro-82M-v1.0-ONNX`, device wasm, dtype q8, voice af_heart). Auto engine: system speech if voices exist, else Kokoro; Engine select in the player forces System / Kokoro / Auto. Audio is generated per segment, cached by text, played via an Audio element (pause/resume/scrub work). First load ~88 MB, cached in the browser.

## v0.1.1 changes (Dec 8, 2026 — user-reported)

- **TTS did not work (v0.1.0 bug):** `speakCurrent()` called `synth.cancel()` then `synth.speak()` in the same tick — Chrome drops that utterance. Pause called `resume()` right after `pause()`. Fixed as in README §TTS fix, plus a `ttsStatus` line in the player.
- **File upload:** `POST /api/upload` (multipart `.md`/`.txt`, 1 MB) + Upload button + drag-and-drop onto the page. Upload replaces `board.md`.
- **Progressive reveal:** the board only shows work when the AI talks about it. Each segment carries `ops_up_to` (parser); the client replays ops only up to the current segment, so a card appears when spoken, stays until `CLEAR`, and scrubbing back hides later work. `Follow speech: on` toggle in the top bar shows all work instead.
- **Pages test:** `docs/demo.html` is a static copy of the same TTS player + reveal logic, for testing in a real browser on GitHub Pages (the Flask app itself cannot run on Pages).

## Build order (when the user says build)

1. `parser.py` + `verbaliser.py` + tests first (the contract — everything else hangs off it).
2. `SKILL.md` + seeded `board.md` example, tested against the parser.
3. Flask app + SSE + viewer (board + transcript + editor).
4. TTS segment player + rewind + caption bar + video-style scrub bar (test in a real browser).
5. Dockerfile + compose + GHCR workflow; push to GitHub (code via connector, workflow via web UI); tag `v0.1.0` only when the Docker image is confirmed published.
6. README: run it, write a file, speak it, rewind it — in that order.
