/* AI Math Board viewer: board + transcript + TTS segment player.
   TTS is browser SpeechSynthesis, chunked by segment. There is no true
   seek in SpeechSynthesis, so rewind / scrub are segment-level:
   cancel the current utterance and speak the target segment from its start.
   State is the segment index, never a timestamp.

   TTS fix (v0.1.1): Chrome drops an utterance spoken synchronously
   right after synth.cancel(), so we only cancel when something is
   actually speaking and wait ~120ms before speaking the next one.
   Pause used to call resume() immediately after pause(), so it never
   paused. onend + a fallback timer could also advance twice. All three
   are fixed here: one token guards onend/onerror/timer, pause/resume
   are separate states, and a status line says why TTS is silent. */
let data = {segments: [], ops: [], cards: [], content: "", errors: []};
let idx = 0, playing = false, isPaused = false, captionsOn = localStorage.getItem("amb_cc") !== "0";
let rate = parseFloat(localStorage.getItem("amb_rate") || "1");
let boardOpLimit = null;
let sessionCleared = false;
let followSpeech = true; // only show work when the AI talks about it; reveal up to the current segment, keep it until CLEAR
let zoom = 1, panX = 0, panY = 0;
let speakToken = 0, fallbackTimer = null, voicesLoaded = false;
const $ = id => document.getElementById(id);
const synth = window.speechSynthesis || null;
let ttsEngine = "auto"; // "speech" | "kokoro" | "auto"
let kokoroTts = null, kokoroLoading = null, kokoroAudio = null;
const kokoroCache = new Map(); // spoken text -> blob URL

function spoken(seg) { return seg.spoken || seg.text || ""; }
function estSecs(seg) { const w = spoken(seg).split(/\s+/).filter(Boolean).length; return Math.max(1, Math.round(w / 150 * 60 / rate)); }
function setTtsStatus(msg) { const el = $("ttsStatus"); if (el) el.textContent = msg; }

function visibleCards() {
  if (sessionCleared) return [];
  if (!followSpeech) return boardOpLimit === null ? data.cards : replayCards(boardOpLimit);
  const seg = data.segments[idx];
  const upTo = seg && seg.ops_up_to !== undefined ? seg.ops_up_to : data.ops.length;
  return replayCards(upTo);
}

function renderBoard() {
  const board = $("board");
  board.innerHTML = "";
  const cards = visibleCards();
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
}

function render() {
  renderBoard();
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
  $("scrub").max = Math.max(0, data.segments.length - 1);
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
  renderBoard();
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
  $("playBtn").textContent = playing ? "⏸ Pause" : (isPaused ? "▶ Resume" : "▶ Play");
}

function clearFallback() { if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; } }

function doSpeak(text, token) {
  // Voices load async in Chrome: if none yet, wait once for voiceschanged.
  if (synth && synth.getVoices && synth.getVoices().length === 0 && !voicesLoaded) {
    let done = false;
    const go = () => { if (!done) { done = true; doSpeak(text, token); } };
    synth.onvoiceschanged = () => { voicesLoaded = true; fillVoices(); go(); };
    setTimeout(go, 1000);
    return;
  }
  if (token !== speakToken || !playing) return;
  const u = new SpeechSynthesisUtterance(text);
  u.rate = rate;
  const v = $("voiceSel").value;
  if (v && synth.getVoices) { const voice = synth.getVoices().find(x => x.name === v); if (voice) u.voice = voice; }
  u.onend = () => { if (token === speakToken && playing) advance(); };
  u.onerror = (e) => {
    if (token !== speakToken) return;
    setTtsStatus("TTS error: " + (e.error || "unknown") + " — captions still work, try another voice.");
    if (playing) advance();
  };
  try {
    synth.speak(u);
    setTtsStatus("Speaking… " + (synth.getVoices ? synth.getVoices().length + " voices available" : ""));
  } catch (e) {
    setTtsStatus("TTS failed to start: " + e.message);
  }
  // Safety net only: if onend never fires AND nothing is speaking, advance.
  clearFallback();
  fallbackTimer = setTimeout(() => {
    if (token === speakToken && playing && synth && !synth.speaking && !synth.pending) advance();
  }, estSecs(data.segments[idx]) * 1000 + 4000);
}

async function ensureKokoro() {
  if (kokoroTts) return kokoroTts;
  if (kokoroLoading) return kokoroLoading;
  setTtsStatus("Loading Kokoro voice… (~88 MB, first time only, cached in your browser)");
  kokoroLoading = (async () => {
    const { KokoroTTS } = await import("https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm");
    const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {device: "wasm", dtype: "q8"});
    kokoroTts = tts;
    setTtsStatus("Kokoro voice ready (af_heart).");
    return tts;
  })();
  try { return await kokoroLoading; }
  catch (e) { kokoroLoading = null; setTtsStatus("Kokoro failed to load: " + e.message + " — captions still work."); throw e; }
}

function speechVoices() { try { return synth ? synth.getVoices() : []; } catch (e) { return []; } }
function speechAvailable() { return !!synth && speechVoices().length > 0; }

async function speakWithKokoro(text, token) {
  try {
    const tts = await ensureKokoro();
    if (token !== speakToken || !playing) return;
    let url = kokoroCache.get(text);
    if (!url) {
      const audio = await tts.generate(text, {voice: "af_heart"});
      const blob = await audio.toBlob();
      url = URL.createObjectURL(blob);
      kokoroCache.set(text, url);
    }
    if (token !== speakToken || !playing) return;
    if (kokoroAudio) { kokoroAudio.pause(); kokoroAudio = null; }
    const el = new Audio(url);
    el.playbackRate = rate;
    kokoroAudio = el;
    el.onended = () => { if (token === speakToken && playing) advance(); };
    el.onerror = () => { setTtsStatus("Kokoro audio failed to play."); if (token === speakToken && playing) advance(); };
    await el.play();
    setTtsStatus("Speaking with Kokoro (in-browser voice).");
  } catch (e) {
    if (token === speakToken && playing) advance();
  }
}

function speakCurrent() {
  const seg = data.segments[idx];
  if (!seg) { playing = false; isPaused = false; updatePlayerUI(); return; }
  updatePlayerUI();
  const token = ++speakToken;
  clearFallback();
  const text = spoken(seg);
  // Engine choice: system speech if it actually has voices, otherwise
  // Kokoro in-browser TTS (Zen / Firefox on Linux often has 0 voices).
  const wantKokoro = ttsEngine === "kokoro" || (ttsEngine === "auto" && !speechAvailable());
  if (wantKokoro) { speakWithKokoro(text, token); return; }
  if (!synth || !("speechSynthesis" in window)) {
    setTtsStatus("No system voices — loading Kokoro voice instead…");
    speakWithKokoro(text, token);
    return;
  }
  if (synth.speaking || synth.pending) {
    synth.cancel();
    setTimeout(() => doSpeak(text, token), 120);
  } else {
    doSpeak(text, token);
  }
}

function advance() {
  if (idx < data.segments.length - 1) { idx++; speakCurrent(); }
  else { playing = false; isPaused = false; updatePlayerUI(); setTtsStatus("Finished."); }
}

function play() {
  if (!data.segments.length) { setTtsStatus("Nothing to speak yet — upload or write a file first."); return; }
  if (isPaused) {
    if (kokoroAudio) kokoroAudio.play();
    if (synth) synth.resume();
    isPaused = false; playing = true; updatePlayerUI(); return;
  }
  playing = true; isPaused = false; speakCurrent();
}
function pauseTTS() {
  isPaused = true; playing = false;
  if (kokoroAudio) kokoroAudio.pause();
  if (synth) { try { synth.pause(); } catch (e) {} }
  updatePlayerUI(); setTtsStatus("Paused.");
}
function stopAll() {
  speakToken++; clearFallback(); isPaused = false; playing = false;
  if (kokoroAudio) { kokoroAudio.pause(); kokoroAudio = null; }
  if (synth) { try { synth.cancel(); } catch (e) {} }
  updatePlayerUI(); setTtsStatus("Stopped.");
}
function jumpTo(i) {
  if (!data.segments.length) return;
  idx = Math.max(0, Math.min(data.segments.length - 1, i));
  const wasPlaying = playing;
  speakToken++; clearFallback();
  if (synth) { try { synth.cancel(); } catch (e) {} }
  isPaused = false;
  if (wasPlaying) { playing = true; setTimeout(speakCurrent, 120); }
  else updatePlayerUI();
}

async function load() {
  const r = await fetch("/api/file"); data = await r.json(); sessionCleared = false;
  render();
}

$("playBtn").onclick = () => { if (playing) pauseTTS(); else play(); };
$("rewindBtn").onclick = () => jumpTo(idx - 1);
$("nextBtn").onclick = () => jumpTo(idx + 1);
$("replayBtn").onclick = () => { const w = playing; if (w) { isPaused = false; speakCurrent(); } else updatePlayerUI(); };
$("stopBtn").onclick = stopAll;
$("ccBtn").onclick = () => { captionsOn = !captionsOn; localStorage.setItem("amb_cc", captionsOn ? "1" : "0"); updatePlayerUI(); };
const engineSel = $("engineSel");
if (engineSel) engineSel.onchange = e => { ttsEngine = e.target.value; if (playing) speakCurrent(); };
$("rateSel").value = String(rate);
$("rateSel").onchange = e => { rate = parseFloat(e.target.value); localStorage.setItem("amb_rate", String(rate)); };
$("scrub").oninput = e => jumpTo(+e.target.value);
$("scrub").onchange = e => jumpTo(+e.target.value);
document.addEventListener("keydown", e => {
  if (e.target.tagName === "TEXTAREA" || (e.target.tagName === "INPUT" && e.target.type !== "range")) return;
  if (e.key === "ArrowLeft") jumpTo(idx - 1);
  if (e.key === "ArrowRight") jumpTo(idx + 1);
});
function fillVoices() {
  const sel = $("voiceSel"); if (!sel) return; const cur = sel.value;
  sel.innerHTML = '<option value="">System default</option>';
  const voices = synth ? synth.getVoices() : [];
  voicesLoaded = voices.length > 0;
  voices.forEach(v => { const o = document.createElement("option"); o.value = v.name; o.textContent = `${v.name} (${v.lang})`; sel.appendChild(o); });
  sel.value = cur;
  if (!synth) setTtsStatus("TTS not supported in this browser.");
  else if (voices.length) setTtsStatus(voices.length + " voices available.");
  else setTtsStatus("Loading voices…");
}
if (synth) { fillVoices(); synth.onvoiceschanged = () => { voicesLoaded = true; fillVoices(); }; }
else setTtsStatus("TTS not supported in this browser.");
// Board pan / zoom
let drag = null;
$("boardWrap").addEventListener("pointerdown", e => { if (e.target.id === "board" || e.target.id === "boardWrap") drag = {x: e.clientX - panX, y: e.clientY - panY}; });
window.addEventListener("pointermove", e => { if (drag) { panX = e.clientX - drag.x; panY = e.clientY - drag.y; $("board").style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`; } });
window.addEventListener("pointerup", () => drag = null);
$("boardWrap").addEventListener("wheel", e => { e.preventDefault(); zoom = Math.max(.3, Math.min(2.5, zoom * (e.deltaY < 0 ? 1.1 : .9))); $("board").style.transform = `translate(${panX}px,${panY}px) scale(${zoom})`; }, {passive: false});
$("clearBtn").onclick = () => { sessionCleared = true; render(); };
const followBtn = $("followBtn");
if (followBtn) followBtn.onclick = () => {
  followSpeech = !followSpeech;
  followBtn.textContent = followSpeech ? "Follow speech: on" : "Show all work";
  followBtn.setAttribute("aria-pressed", String(followSpeech));
  renderBoard();
};
// Editor + download
$("editorBtn").onclick = () => { const ed = $("editor"); ed.hidden = !ed.hidden; if (!ed.hidden) $("editorText").value = data.content; };
$("saveBtn").onclick = async () => {
  const r = await fetch("/api/file", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({content: $("editorText").value})});
  $("saveMsg").textContent = r.ok ? "Saved." : "Save failed.";
  if (r.ok) load();
};
// File upload: button + drag-and-drop onto the main area
async function uploadFile(file) {
  if (!file) return;
  if (!/\.(md|markdown|txt)$/i.test(file.name)) { $("uploadMsg").textContent = "Upload a .md or .txt file."; return; }
  const fd = new FormData(); fd.append("file", file);
  const r = await fetch("/api/upload", {method: "POST", body: fd});
  $("uploadMsg").textContent = r.ok ? "Uploaded " + file.name + "." : "Upload failed.";
  if (r.ok) { idx = 0; load(); }
}
$("uploadBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = e => uploadFile(e.target.files[0]);
["dragover", "dragenter"].forEach(ev => document.querySelector("main").addEventListener(ev, e => { e.preventDefault(); }));
document.querySelector("main").addEventListener("drop", e => {
  e.preventDefault();
  if (e.dataTransfer.files && e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]);
});
// SSE: reload on file change
const es = new EventSource("/api/events");
es.onmessage = () => load();
load();
