/* AI Math Board viewer: board + transcript + TTS segment player.
   TTS is browser SpeechSynthesis, chunked by segment. There is no true
   seek in SpeechSynthesis, so rewind / scrub are segment-level:
   cancel the current utterance and speak the target segment from its start.
   State is the segment index, never a timestamp. */
let data = {segments: [], ops: [], cards: [], content: "", errors: []};
let idx = 0, playing = false, captionsOn = localStorage.getItem("amb_cc") !== "0";
let rate = parseFloat(localStorage.getItem("amb_rate") || "1");
let boardOpLimit = null; // null = full replay; number = replay up to op N
let sessionCleared = false; // UI Clear only — does not edit board.md
let zoom = 1, panX = 0, panY = 0;
const $ = id => document.getElementById(id);
const synth = window.speechSynthesis;

function spoken(seg) { return seg.spoken || seg.text || ""; }
function estSecs(seg) { const w = spoken(seg).split(/\s+/).filter(Boolean).length; return Math.max(1, Math.round(w / 150 * 60 / rate)); }

function render() {
  // Board
  const board = $("board");
  board.innerHTML = "";
  const cards = sessionCleared ? [] : (boardOpLimit === null ? data.cards : replayCards(boardOpLimit));
  cards.forEach(c => {
    const el = document.createElement("div");
    el.className = "card"; el.dataset.op = c.id;
    el.style.left = c.x + "px"; el.style.top = c.y + "px";
    try { katex.render(c.latex, el, {throwOnError: true}); }
    catch (e) { el.classList.add("err"); el.textContent = "Could not render: " + c.latex; }
    el.title = c.latex;
    el.onclick = () => { const s = data.segments.find(s => s.op_index === c.id); if (s) jumpTo(s.id); };
    board.appendChild(el);
  });
  board.style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`;
  // Transcript
  const tr = $("transcript"); tr.innerHTML = "";
  data.segments.forEach(s => {
    const d = document.createElement("div");
    d.className = "seg " + s.kind; d.dataset.id = s.id;
    if (s.kind === "latex") { try { katex.render(s.latex, d, {throwOnError: false}); } catch (e) { d.textContent = s.latex; } }
    else d.textContent = s.text;
    d.onclick = () => jumpTo(s.id);
    tr.appendChild(d);
  });
  $("errors").textContent = (data.errors || []).map(e => e.message).join(" • ");
  $("updated").textContent = data.mtime ? new Date(data.mtime * 1000).toLocaleTimeString() : "—";
  const scrub = $("scrub");
  scrub.max = Math.max(0, data.segments.length - 1);
  updatePlayerUI();
}

function replayCards(upTo) {
  const cards = []; let n = 0;
  for (const op of data.ops) { if (n >= upTo) break; n++;
    if (op.kind === "clear") cards.length = 0;
    else if (op.kind === "write") cards.push({id: op.id, latex: op.latex, x: op.x, y: op.y}); }
  return cards;
}

function updatePlayerUI() {
  const n = data.segments.length;
  $("segLabel").textContent = n ? `${idx + 1} / ${n}` : "0 / 0";
  $("scrub").value = n ? idx : 0;
  const seg = data.segments[idx];
  $("estLabel").textContent = seg ? `~${estSecs(seg)}s • ${spoken(seg).slice(0, 40)}${spoken(seg).length > 40 ? "…" : ""}` : "";
  document.querySelectorAll(".seg").forEach(el => el.classList.toggle("active", +el.dataset.id === idx));
  document.querySelectorAll(".card").forEach(el => {
    const s = data.segments[idx];
    el.classList.toggle("active", !!s && s.op_index !== null && s.op_index !== undefined && +el.dataset.op === s.op_index);
  });
  if (seg) {
    $("captionText").textContent = spoken(seg);
    $("captionBar").style.display = captionsOn ? "" : "none";
    $("captionBar").classList.toggle("paused", !playing);
    $("ccBtn").setAttribute("aria-pressed", String(captionsOn));
  }
  $("playBtn").textContent = playing ? "⏸ Pause" : "▶ Play";
}

function speakCurrent() {
  const seg = data.segments[idx];
  if (!seg) { playing = false; updatePlayerUI(); return; }
  updatePlayerUI();
  const text = spoken(seg);
  if (!synth || !synth.getVoices || synth.getVoices().length === 0 && !("speechSynthesis" in window)) {
    // No TTS: advance on a timer so captions + highlight still work.
    setTimeout(() => { if (playing) next(true); }, estSecs(seg) * 1000);
    return;
  }
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = rate;
  const v = $("voiceSel").value;
  if (v) { const voice = synth.getVoices().find(x => x.name === v); if (voice) u.voice = voice; }
  u.onend = () => { if (playing) next(true); };
  u.onerror = () => { if (playing) next(true); };
  synth.speak(u);
  // Fallback timer in case onend never fires (headless / silent voices).
  setTimeout(() => { if (playing && !synth.speaking && !synth.pending) next(true); }, estSecs(seg) * 1000 + 2000);
}

function play() { if (!data.segments.length) return; playing = true; speakCurrent(); }
function pause() { playing = false; if (synth) synth.pause(); updatePlayerUI(); }
function stopAll() { playing = false; if (synth) synth.cancel(); updatePlayerUI(); }
function next(auto) { if (idx < data.segments.length - 1) { idx++; if (playing || auto === false) speakCurrent(); else updatePlayerUI(); } else { playing = false; updatePlayerUI(); } }
function jumpTo(i) {
  idx = Math.max(0, Math.min(data.segments.length - 1, i));
  const wasPlaying = playing;
  if (synth) synth.cancel();
  if (wasPlaying) speakCurrent(); else updatePlayerUI();
}

async function load() {
  const r = await fetch("/api/file"); data = await r.json(); sessionCleared = false;
  // Keep idx in range when the file grows; auto-speak new text only if enabled.
  const before = data.segments.length;
  render();
  if ($("autoSpeak").checked && playing && idx >= before - 1) speakCurrent();
}

$("playBtn").onclick = () => { if (playing) { pause(); if (synth) synth.resume(); playing = false; updatePlayerUI(); } else { if (synth) synth.resume(); play(); } };
$("rewindBtn").onclick = () => jumpTo(idx - 1);
$("nextBtn").onclick = () => jumpTo(idx + 1);
$("replayBtn").onclick = () => { const w = playing; if (synth) synth.cancel(); if (w) speakCurrent(); else updatePlayerUI(); };
$("stopBtn").onclick = stopAll;
$("ccBtn").onclick = () => { captionsOn = !captionsOn; localStorage.setItem("amb_cc", captionsOn ? "1" : "0"); updatePlayerUI(); };
$("rateSel").value = String(rate);
$("rateSel").onchange = e => { rate = parseFloat(e.target.value); localStorage.setItem("amb_rate", String(rate)); };
$("scrub").oninput = e => jumpTo(+e.target.value);
$("scrub").onchange = e => jumpTo(+e.target.value);
document.addEventListener("keydown", e => {
  if (e.target.tagName === "TEXTAREA" || e.target.tagName === "INPUT" && e.target.type !== "range") return;
  if (e.key === "ArrowLeft") jumpTo(idx - 1);
  if (e.key === "ArrowRight") jumpTo(idx + 1);
});
function fillVoices() {
  const sel = $("voiceSel"); const cur = sel.value;
  sel.innerHTML = '<option value="">System default</option>';
  (synth ? synth.getVoices() : []).forEach(v => { const o = document.createElement("option"); o.value = v.name; o.textContent = `${v.name} (${v.lang})`; sel.appendChild(o); });
  sel.value = cur;
}
if (synth) { fillVoices(); synth.onvoiceschanged = fillVoices; }
// Board pan / zoom
let drag = null;
$("boardWrap").addEventListener("pointerdown", e => { if (e.target.id === "board" || e.target.id === "boardWrap") drag = {x: e.clientX - panX, y: e.clientY - panY}; });
window.addEventListener("pointermove", e => { if (drag) { panX = e.clientX - drag.x; panY = e.clientY - drag.y; $("board").style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`; } });
window.addEventListener("pointerup", () => drag = null);
$("boardWrap").addEventListener("wheel", e => { e.preventDefault(); zoom = Math.max(.3, Math.min(2.5, zoom * (e.deltaY < 0 ? 1.1 : .9))); $("board").style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`; }, {passive: false});
// Clear (session view only — does not edit board.md)
$("clearBtn").onclick = () => { sessionCleared = true; render(); };
// Editor + download
$("editorBtn").onclick = () => { const ed = $("editor"); ed.hidden = !ed.hidden; if (!ed.hidden) $("editorText").value = data.content; };
$("saveBtn").onclick = async () => {
  const r = await fetch("/api/file", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({content: $("editorText").value})});
  $("saveMsg").textContent = r.ok ? "Saved." : "Save failed.";
  if (r.ok) load();
};
// SSE: reload on file change
const es = new EventSource("/api/events");
es.onmessage = () => load();
load();
