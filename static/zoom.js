// Zoom math for the Whiteboard — pure functions, no DOM.
// Shared by the Flask app (static/app.js, loaded after this file) and
// unit-tested with node (tests/test_zoom.js). The Pages demo
// (docs/demo.html) inlines an identical copy, because it is self-contained
// and cannot fetch /static — keep the two in sync if this changes.
// Zoom is view-only: it never touches board.md, the parser, or the API.
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.ZoomMath = factory();
}(typeof self !== "undefined" ? self : this, function () {
  var BOARD_W = 2000, BOARD_H = 1200;
  // 25% steps from 25% to 200%.
  var STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  var MIN = STEPS[0], MAX = STEPS[STEPS.length - 1];
  function clampZoom(z) {
    if (!isFinite(z)) return 1;
    return Math.min(MAX, Math.max(MIN, z));
  }
  // Next ladder step up (dir > 0) or down (dir < 0). From a non-ladder
  // value (e.g. Fit's exact value) it snaps to the nearest step in that
  // direction; at an end it stays there.
  function stepZoom(z, dir) {
    z = clampZoom(z);
    var i;
    if (dir > 0) {
      for (i = 0; i < STEPS.length; i++) if (STEPS[i] > z + 1e-9) return STEPS[i];
      return MAX;
    }
    for (i = STEPS.length - 1; i >= 0; i--) if (STEPS[i] < z - 1e-9) return STEPS[i];
    return MIN;
  }
  // Largest zoom that fits a bw x bh board in a vw x vh viewport.
  function fitZoom(vw, vh, bw, bh) {
    bw = bw || BOARD_W; bh = bh || BOARD_H;
    if (!(vw > 0 && vh > 0)) return 1;
    return clampZoom(Math.min(vw / bw, vh / bh));
  }
  function zoomPercent(z) { return Math.round(z * 100) + "%"; }
  return {
    BOARD_W: BOARD_W, BOARD_H: BOARD_H, STEPS: STEPS, MIN: MIN, MAX: MAX,
    clampZoom: clampZoom, stepZoom: stepZoom, fitZoom: fitZoom, zoomPercent: zoomPercent
  };
}));
