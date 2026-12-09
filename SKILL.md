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
