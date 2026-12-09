# AI Math Board — how to write the file

You are an AI writing a spoken math lesson. You do **not** call any API.
You write one text file. The app watches it, speaks it, and draws it.

## The file

- Path: `data/board.md` in the repo, or `/app/data/board.md` in the container.
  If you are running locally, that is `./data/board.md`.
- Download the current file first if you need it: in the web UI, click
  **Download board.md**, or `GET /board.md`.
- **Append, do not rewrite.** Add one new section per step. Rewriting the
  whole file erases the lesson history and breaks rewind.

## The three rules

### 1. Plain markdown is spoken

Write 1–2 short sentences per step. This text is shown in the transcript
and read aloud by TTS, so write it in words.

```markdown
Solve 2x + 5 = 15.
```

Inline math `$x^2$` renders in the transcript and is spoken in words.

### 2. A ```latex block writes one equation to the board

One equation per block. No narration inside the block.

```markdown
```latex
2x + 5 = 15
```
```

Position is optional. Omit it unless layout matters — the app auto-stacks
at x=120, 120 px below the last card:

```markdown
```latex @120,200
2x = 10
```
```

### 2b. A `note="..."` on the fence explains the step on hover

Optional, max 200 chars. It is **not** spoken — it shows as a tooltip
when the user hovers the card (and a ⓘ badge marks cards that have one).
Use it to say what the step *is*, in a few words.

```markdown
```latex @120,200 note="Subtract 5 from both sides to isolate the x term"
2x = 10
```
```

Without a position it works the same way:

```markdown
```latex note="The equation we need to solve"
2x + 5 = 15
```
```

### 2c. `id="..."` + `parent="..."` make a git tree

Optional. Give a card an `id`, then link later cards to it with
`parent="..."`. The board draws an arrow from each parent's bottom
edge to the child's top edge. One parent with several children is a
branch; a child with a comma list, `parent="a,b"`, merges two parents
into one. A `parent` that names no card is ignored (and reported as
an error) — the card still lands on the board, just unlinked.

```markdown
```latex @120,80 id="root"
2x + 5 = 15
```

Two ways forward from the same step:

```latex @120,200 id="subtract" parent="root"
2x = 10
```

```latex @500,200 id="divide" parent="root"
x + 2.5 = 7.5
```

And they merge back:

```latex @300,320 id="answer" parent="subtract,divide"
x = 5
```
```

### 2d. `<!-- RANT -->` marks an off-topic aside the viewer can skip

Wrap a short tangent in `<!-- RANT -->` ... `<!-- /RANT -->` (each on
its own line). The player marks these segments with a violet tick on
the scrub bar and a "Rant" badge in the transcript, and a **Skip
rants** checkbox in the player skips them during playback. Clicking a
rant in the transcript still plays it — skipping only affects
automatic advance.

```markdown
<!-- RANT -->
Quick detour — the equals sign is only about 500 years old. A Welsh
mathematician named Robert Recorde invented it in 1557 because he was
tired of writing out the words "is equal to" over and over.
<!-- /RANT -->
```

Keep rants short (1–3 sentences), genuinely interesting, and at most a
small tangent from the topic — something that keeps the viewer
entertained, not a second lesson. Never put an essential step or an
equation inside a rant: a `latex` block inside a rant is skipped with
it, and the viewer may never see it. Don't nest rants, and always
close them.

### 3. `<!-- CLEAR -->` clears the board

On its own line, exactly like that. Use it only when the board is full
or the topic changes. Transcript and speech history are kept.

```markdown
<!-- CLEAR -->
```

## Do

- Append one section per step: narration, then its `latex` block.
- Keep narration short — it will be spoken aloud.
- Use `CLEAR` sparingly, then start the next equation at the default position.

## Don't

- Don't rewrite the whole file.
- Don't put two equations in one `latex` block — only the first is drawn.
- Don't put narration inside a `latex` block.
- Don't put essential steps or equations inside a rant — they get skipped with it.
- Don't invent other commands. There are no others in v1: no move,
  no delete-one, no edit-one. To correct an equation, append the
  corrected one below it, or `CLEAR` and re-write.

## Minimal working example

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


---

## MCP (alternative to writing the file)

The text file is still the interface — MCP just writes to it. Same
Flask app, `POST /mcp`, JSON-RPC 2.0 / MCP 2025-06-18, Bearer key
`whiteboard_sk_...` (mint at `POST /api/mcp-keys` or the How to Use
page; shown once, stored as a SHA256 hash only, revocable, 120
calls/hour/key). No OAuth, no login — local / tunnel only.

- `board_get` — no arguments. Returns the board.md content, segments,
  ops and current cards.
- `board_write_latex` — `{"latex": "2x + 5 = 15", "x": 120, "y": 80}`.
  x/y optional; omit them to auto-stack. One equation per call.
  Optional `"note": "Subtract 5 from both sides"` attaches a hover
  note to the card (max 200 chars).
  Optional `"id": "step2"` names the card; optional `"parent": "root"`
  (or `"parent": "a,b"` to merge) links it into the git tree.
- `board_clear` — `{"confirm": true}`. Appends `<!-- CLEAR -->`.
  Without `confirm: true` it refuses.

Rants are written into `board.md` directly (see §2d) — there is no MCP
tool for narration, so `board_write_latex` cannot add one.

Config (Gemini / Claude / any MCP client):

```json
{
  "mcpServers": {
    "whiteboard": {
      "transport": "http",
      "url": "http://localhost:8101/mcp",
      "headers": { "Authorization": "Bearer whiteboard_sk_..." }
    }
  }
}
```
