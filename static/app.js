/* Whiteboard viewer: board + transcript + TTS segment player.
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
let skipRants = localStorage.getItem("wb_skip_rants") === "1";
// Skip-rants: automatic advance jumps over rant segments; a manual jump
// (transcript / scrub / Rewind / Next) still plays whatever was clicked.
function nextPlayable(i) {
  if (!skipRants) return i;
  while (i < data.segments.length && data.segments[i].rant) i++;
  return i;
}
let speakToken = 0, fallbackTimer = null, voicesLoaded = false;
const $ = id => document.getElementById(id);
const synth = window.speechSynthesis || null;
const KOKORO_VOICES = [
  ["af_heart", "Heart — female, US"], ["af_bella", "Bella — female, US"],
  ["af_sarah", "Sarah — female, US"], ["af_nicole", "Nicole — female, US"],
  ["am_adam", "Adam — male, US"], ["am_michael", "Michael — male, US"],
  ["bf_emma", "Emma — female, British"], ["bm_george", "George — male, British"],
];
let kokoroVoice = localStorage.getItem("wb_kokoro_voice") || "af_heart";
let systemVoice = localStorage.getItem("wb_system_voice") || "";
let ttsEngine = "auto"; // "speech" | "kokoro" | "auto"
let kokoroTts = null, kokoroLoading = null, kokoroAudio = null;
const kokoroCache = new Map(); // spoken text -> blob URL

function spoken(seg) { return seg.spoken || seg.text || ""; }
function estSecs(seg) { const w = spoken(seg).split(/\s+/).filter(Boolean).length; return Math.max(1, Math.round(w / 150 * 60 / rate)); }
function setTtsStatus(msg) { const el = $("ttsStatus"); if (el) el.textContent = msg; }

function visibleCards() {
  if (sessionCleared) return [];
  // Show-all mode ignores CLEARs: "show all work" means every card, not just the ones after the last clear.
  if (!followSpeech) return boardOpLimit === null ? replayCards(data.ops.length, true) : replayCards(boardOpLimit);
  const seg = data.segments[idx];
  const upTo = seg && seg.ops_up_to !== undefined ? seg.ops_up_to : data.ops.length;
  return replayCards(upTo);
}

function clearIndices() {
  // A CLEAR op has no segment of its own. The first segment after it
  // (first segment whose ops_up_to passes the clear op) is where the
  // board empties, so that segment index is the marker position.
  const out = [];
  data.ops.forEach((op, k) => {
    if (op.kind !== "clear") return;
    const segIdx = data.segments.findIndex(s => s.ops_up_to > k);
    if (segIdx > 0 && !out.includes(segIdx)) out.push(segIdx);
  });
  return out;
}
function renderClearMarks() {
  const wrap = $("scrubMarks"); if (!wrap) return;
  wrap.innerHTML = "";
  const n = data.segments.length; if (n < 2) return;
  clearIndices().forEach(i => {
    const m = document.createElement("button");
    m.className = "clearMark"; m.type = "button";
    m.style.left = (i / (n - 1) * 100) + "%";
    m.title = "Board cleared here — segment " + (i + 1);
    m.setAttribute("aria-label", "Board cleared at segment " + (i + 1));
    m.onclick = () => jumpTo(i);
    wrap.appendChild(m);
  });
}
function renderRantMarks() {
  // Violet ticks on the scrub bar at each rant segment. Appends after
  // renderClearMarks cleared the container — do not clear here.
  const wrap = $("scrubMarks"); if (!wrap) return;
  const n = data.segments.length; if (n < 2) return;
  data.segments.forEach(s => {
    if (!s.rant) return;
    const m = document.createElement("button");
    m.className = "rantMark"; m.type = "button";
    m.style.left = (s.id / (n - 1) * 100) + "%";
    m.title = "Rant — segment " + (s.id + 1) + " (click to jump there)";
    m.setAttribute("aria-label", "Rant at segment " + (s.id + 1));
    m.onclick = () => jumpTo(s.id);
    wrap.appendChild(m);
  });
}
function renderBoard() {
  const board = $("board");
  board.innerHTML = "";
  // SVG edge layer: inside #board so it scrolls with the cards.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("id", "edges");
  svg.setAttribute("width", "2000"); svg.setAttribute("height", "1200");
  svg.innerHTML = '<defs><marker id="edgeArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5ec8a6"/></marker></defs>';
  board.appendChild(svg);
  const cards = visibleCards();
  const placed = []; // {card, el} — measured after append for edge geometry
  cards.forEach(c => {
    const el = document.createElement("div");
    el.className = "card"; el.dataset.op = c.id;
    el.style.left = c.x + "px"; el.style.top = c.y + "px";
    try { katex.render(c.latex, el, {throwOnError: true}); }
    catch (e) { el.classList.add("err"); el.textContent = "Could not render: " + c.latex; }
    // Hover note: the AI's short explanation of this step, if it wrote one.
    // Falls back to the LaTeX itself. A badge marks cards that have a note.
    el.title = c.note || c.latex;
    if (c.note) {
      el.classList.add("has-note");
      const badge = document.createElement("span");
      badge.className = "noteBadge"; badge.textContent = "ⓘ"; badge.title = c.note;
      el.appendChild(badge);
      // Notes beside equations (testing): the same note, shown under the
      // equation on the card — one note field, shown beside and on hover.
      const nt = document.createElement("div");
      nt.className = "noteText"; nt.textContent = c.note;
      el.appendChild(nt);
    }
    el.onclick = () => { const s = data.segments.find(s => s.op_index === c.id); if (s) jumpTo(s.id); };
    board.appendChild(el);
    placed.push({card: c, el});
  });
  drawEdges(svg, placed);
}

function drawEdges(svg, placed) {
  // Git-tree edges: parent bottom edge -> child top edge, arrow into the
  // child. Only drawn when BOTH endpoints are currently visible, so
  // edges follow progressive reveal and disappear with CLEAR.
  const byId = new Map();
  placed.forEach(p => { if (p.card.card_id) byId.set(p.card.card_id, p); });
  const NS = "http://www.w3.org/2000/svg";
  placed.forEach(p => {
    (p.card.parents || []).forEach(pid => {
      const parent = byId.get(pid);
      if (!parent) return;
      const x1 = parent.el.offsetLeft + parent.el.offsetWidth / 2;
      const y1 = parent.el.offsetTop + parent.el.offsetHeight;
      const x2 = p.el.offsetLeft + p.el.offsetWidth / 2;
      const y2 = p.el.offsetTop;
      const dy = Math.max(40, Math.abs(y2 - y1) / 2);
      const path = document.createElementNS(NS, "path");
      path.setAttribute("class", "edge");
      path.setAttribute("d", `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`);
      path.setAttribute("marker-end", "url(#edgeArrow)");
      svg.appendChild(path);
    });
  });
}

function render() {
  renderBoard();
  const tr = $("transcript"); tr.innerHTML = "";
  const clears = new Set(clearIndices());
  data.segments.forEach(s => {
    if (clears.has(s.id)) {
      const div = document.createElement("div");
      div.className = "clearDiv"; div.textContent = "— Board cleared —";
      tr.appendChild(div);
    }
    const d = document.createElement("div");
    d.className = "seg " + s.kind; d.dataset.id = s.id;
    if (s.kind === "latex") { try { katex.render(s.latex, d, {throwOnError: false}); } catch (e) { d.textContent = s.latex; } }
    else d.textContent = s.text;
    if (s.rant) {
      d.classList.add("rant");
      const badge = document.createElement("span");
      badge.className = "rantBadge"; badge.textContent = "Rant";
      d.prepend(badge);
    }
    if (s.note) {
      d.title = s.note;
      const nt = document.createElement("div");
      nt.className = "noteText"; nt.textContent = s.note;
      d.appendChild(nt);
    }
    d.onclick = () => jumpTo(s.id);
    tr.appendChild(d);
  });
  $("errors").textContent = (data.errors || []).map(e => e.message).join(" • ");
  $("updated").textContent = data.mtime ? new Date(data.mtime * 1000).toLocaleTimeString() : "—";
  $("scrub").max = Math.max(0, data.segments.length - 1);
  renderClearMarks();
  renderRantMarks();
  updatePlayerUI();
}

function replayCards(upTo, ignoreClear) {
  const cards = []; let n = 0;
  for (const op of data.ops) { if (n >= upTo) break; n++;
    if (op.kind === "clear") { if (!ignoreClear) cards.length = 0; }
    else if (op.kind === "write") {
      // A rant's equation is skipped with the rant — but only while
      // following speech; Show-all mode shows everything.
      if (skipRants && followSpeech && op.rant) continue;
      let cy = op.y;
      // In show-all mode pre-clear cards share positions with post-clear ones; nudge down until the spot is free.
      if (ignoreClear) { while (cards.some(c => c.x === op.x && c.y === cy)) cy += 120; }
      cards.push({id: op.id, latex: op.latex, x: op.x, y: cy, note: op.note,
                  card_id: op.card_id || null, parents: op.parents || []});
    } }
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
  if (systemVoice && synth.getVoices) { const voice = synth.getVoices().find(x => x.name === systemVoice); if (voice) u.voice = voice; }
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
    setTtsStatus("Kokoro voice ready (" + kokoroVoice + ").");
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
    const cacheKey = kokoroVoice + ":" + text;
    let url = kokoroCache.get(cacheKey);
    if (!url) {
      const audio = await tts.generate(text, {voice: kokoroVoice});
      const blob = await audio.toBlob();
      url = URL.createObjectURL(blob);
      kokoroCache.set(cacheKey, url);
    }
    if (token !== speakToken || !playing) return;
    if (kokoroAudio) { kokoroAudio.pause(); kokoroAudio = null; }
    const el = new Audio(url);
    el.playbackRate = rate;
    kokoroAudio = el;
    el.onended = () => { if (token === speakToken && playing) advance(); };
    el.onerror = () => { setTtsStatus("Kokoro audio failed to play."); if (token === speakToken && playing) advance(); };
    await el.play();
    setTtsStatus("Speaking with Kokoro — " + kokoroVoice + ".");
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
  const n = nextPlayable(idx + 1);
  if (n < data.segments.length) { idx = n; speakCurrent(); }
  else { playing = false; isPaused = false; updatePlayerUI(); setTtsStatus("Finished."); }
}

function play() {
  if (!data.segments.length) { setTtsStatus("Nothing to speak yet — upload or write a file first."); return; }
  if (isPaused) {
    if (kokoroAudio) kokoroAudio.play();
    if (synth) synth.resume();
    isPaused = false; playing = true; updatePlayerUI(); return;
  }
  idx = nextPlayable(idx);
  if (idx >= data.segments.length) { playing = false; updatePlayerUI(); setTtsStatus("Finished."); return; }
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
const skipBox = $("skipRants");
if (skipBox) {
  skipBox.checked = skipRants;
  skipBox.onchange = e => {
    skipRants = e.target.checked;
    localStorage.setItem("wb_skip_rants", skipRants ? "1" : "0");
    updatePlayerUI(); // board may gain/lose rant cards; position stays put
  };
}
const engineSel = $("engineSel");
if (engineSel) engineSel.onchange = e => { ttsEngine = e.target.value; populateVoices(); if (playing) speakCurrent(); };
$("voiceSel").onchange = e => {
  const v = e.target.value;
  if (v.startsWith("kokoro:")) { kokoroVoice = v.slice(7); localStorage.setItem("wb_kokoro_voice", kokoroVoice); }
  else if (v.startsWith("system:")) { systemVoice = v.slice(7); localStorage.setItem("wb_system_voice", systemVoice); }
  else systemVoice = "";
  if (playing) speakCurrent();
};
$("rateSel").value = String(rate);
$("rateSel").onchange = e => { rate = parseFloat(e.target.value); localStorage.setItem("amb_rate", String(rate)); };
$("scrub").oninput = e => jumpTo(+e.target.value);
$("scrub").onchange = e => jumpTo(+e.target.value);
document.addEventListener("keydown", e => {
  if (e.target.tagName === "TEXTAREA" || (e.target.tagName === "INPUT" && e.target.type !== "range")) return;
  // Zoom keys work wherever the focus is (including on the board itself).
  if (e.key === "+" || e.key === "=") { zoomIn(); return; }
  if (e.key === "-") { zoomOut(); return; }
  if (e.key === "0") { zoomReset(); return; }
  // When the board itself has focus, arrows scroll it (native); otherwise
  // they jump between segments.
  if (e.target.id === "boardWrap") return;
  if (e.key === "ArrowLeft") jumpTo(idx - 1);
  if (e.key === "ArrowRight") jumpTo(idx + 1);
});
function effectiveEngine() {
  if (ttsEngine !== "auto") return ttsEngine;
  return speechAvailable() ? "speech" : "kokoro";
}
function populateVoices() {
  // One Voice picker, but its options depend on the engine: system
  // voices for System, Kokoro voices for Kokoro. Previously the picker
  // only ever listed system voices, so in Zen (0 system voices) there
  // was nothing to change — and Kokoro was hardcoded to af_heart.
  const sel = $("voiceSel"); if (!sel) return;
  const eng = effectiveEngine();
  sel.innerHTML = "";
  if (eng === "kokoro") {
    KOKORO_VOICES.forEach(([id, label]) => {
      const o = document.createElement("option");
      o.value = "kokoro:" + id; o.textContent = label + (id === "af_heart" ? " (default)" : "");
      sel.appendChild(o);
    });
    sel.value = "kokoro:" + kokoroVoice;
    setTtsStatus(KOKORO_VOICES.length + " Kokoro voices available.");
  } else {
    const o0 = document.createElement("option");
    o0.value = ""; o0.textContent = "System default"; sel.appendChild(o0);
    const voices = synth ? synth.getVoices() : [];
    voicesLoaded = voices.length > 0;
    voices.forEach(v => {
      const o = document.createElement("option");
      o.value = "system:" + v.name; o.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(o);
    });
    sel.value = systemVoice ? "system:" + systemVoice : "";
    if (!synth) setTtsStatus("TTS not supported in this browser.");
    else if (voices.length) setTtsStatus(voices.length + " voices available.");
    else setTtsStatus("Loading voices…");
  }
}
function fillVoices() { populateVoices(); }
if (synth) { fillVoices(); synth.onvoiceschanged = () => { voicesLoaded = true; populateVoices(); }; }
else populateVoices();
// Zoom (testing branch): explicit controls only — plain wheel / trackpad
// still scrolls, exactly as the scroll fix requires. Ctrl/Cmd+wheel zooms.
// #board is scaled with a transform (origin top left) and #boardSizer is
// sized to 2000*zoom x 1200*zoom, so scrollbars and drag-pan keep working.
// Edge geometry uses offsetLeft/offsetTop (board coordinates, unaffected
// by the transform), and the SVG layer lives inside #board, so arrows
// scale with the cards and stay attached at any zoom.
let zoom = 1;
try { zoom = ZoomMath.clampZoom(parseFloat(localStorage.getItem("wb_zoom") || "1") || 1); } catch (e) {}
function applyZoom(keepCenter) {
  const wrap = $("boardWrap"), board = $("board"), sizer = $("boardSizer");
  if (!wrap || !board || !sizer) return;
  const old = parseFloat(board.dataset.scale || "1") || 1;
  // Keep the board point at the centre of the viewport centred.
  let bx = 1000, by = 600;
  if (keepCenter) {
    bx = (wrap.scrollLeft + wrap.clientWidth / 2) / old;
    by = (wrap.scrollTop + wrap.clientHeight / 2) / old;
  }
  board.style.transform = "scale(" + zoom + ")";
  board.dataset.scale = String(zoom);
  sizer.style.width = (ZoomMath.BOARD_W * zoom) + "px";
  sizer.style.height = (ZoomMath.BOARD_H * zoom) + "px";
  if (keepCenter) {
    wrap.scrollLeft = bx * zoom - wrap.clientWidth / 2;
    wrap.scrollTop = by * zoom - wrap.clientHeight / 2;
  }
  const zl = $("zoomLabel"); if (zl) zl.textContent = ZoomMath.zoomPercent(zoom);
  try { localStorage.setItem("wb_zoom", String(zoom)); } catch (e) {}
}
function setZoom(z, keepCenter) { zoom = ZoomMath.clampZoom(z); applyZoom(keepCenter); }
function zoomIn() { setZoom(ZoomMath.stepZoom(zoom, +1), true); }
function zoomOut() { setZoom(ZoomMath.stepZoom(zoom, -1), true); }
function zoomFit() { const w = $("boardWrap"); setZoom(ZoomMath.fitZoom(w.clientWidth, w.clientHeight), true); }
function zoomReset() { setZoom(1, true); }
$("zoomOutBtn").onclick = zoomOut;
$("zoomInBtn").onclick = zoomIn;
$("zoomFitBtn").onclick = zoomFit;
$("zoomResetBtn").onclick = zoomReset;
// Ctrl/Cmd+wheel zooms; a plain wheel is left alone so it scrolls.
$("boardWrap").addEventListener("wheel", e => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    if (e.deltaY < 0) zoomIn(); else zoomOut();
  }
}, {passive: false});
applyZoom(false);
// Board pan: drag empty space to scroll the board area. The wheel is
// NOT hijacked (it used to zoom, which is why the board could not be
// scrolled at all): wheel / trackpad / keyboard scroll natively, because
// #boardWrap is overflow:auto around the 2000x1200 board.
let drag = null;
$("boardWrap").addEventListener("pointerdown", e => {
  // Middle-click (wheel click) + move pans from anywhere on the board,
  // even on a card. Left-drag pans only on empty space, as before.
  if (e.button === 1) {
    e.preventDefault(); // stops the browser's own middle-click autoscroll
    drag = {x: e.clientX, y: e.clientY, sl: $("boardWrap").scrollLeft, st: $("boardWrap").scrollTop};
    $("boardWrap").classList.add("grabbing");
  } else if (e.target.id === "board" || e.target.id === "boardSizer" || e.target.id === "boardWrap" || e.target.id === "edges")
    drag = {x: e.clientX, y: e.clientY, sl: $("boardWrap").scrollLeft, st: $("boardWrap").scrollTop};
});
window.addEventListener("pointermove", e => {
  if (drag) { $("boardWrap").scrollLeft = drag.sl - (e.clientX - drag.x); $("boardWrap").scrollTop = drag.st - (e.clientY - drag.y); }
});
window.addEventListener("pointerup", () => { drag = null; $("boardWrap").classList.remove("grabbing"); });
// Middle-click also fires auxclick after pointerup in some browsers; swallow it so nothing else reacts.
$("boardWrap").addEventListener("auxclick", e => { if (e.button === 1) e.preventDefault(); });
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
// ?show=all in the URL shows all work at once (for screenshots / sharing),
// instead of revealing it only as it is spoken.
if (new URLSearchParams(location.search).get("show") === "all") {
  followSpeech = false;
  const fb = $("followBtn");
  if (fb) { fb.textContent = "Show all work"; fb.setAttribute("aria-pressed", "false"); }
}
// SSE: reload on file change
const es = new EventSource("/api/events");
es.onmessage = () => load();
load();
