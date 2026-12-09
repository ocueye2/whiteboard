// Zoom math unit tests — run with: node --test tests/test_zoom.js
const test = require("node:test");
const assert = require("node:assert/strict");
const ZoomMath = require("../static/zoom.js");

test("clampZoom keeps 25%-200%", () => {
  assert.equal(ZoomMath.clampZoom(1), 1);
  assert.equal(ZoomMath.clampZoom(0.1), 0.25);
  assert.equal(ZoomMath.clampZoom(5), 2);
  assert.equal(ZoomMath.clampZoom(NaN), 1);
  assert.equal(ZoomMath.clampZoom(Infinity), 1);
});

test("stepZoom walks the 25% ladder", () => {
  assert.equal(ZoomMath.stepZoom(1, +1), 1.25);
  assert.equal(ZoomMath.stepZoom(1, -1), 0.75);
  assert.equal(ZoomMath.stepZoom(2, +1), 2);
  assert.equal(ZoomMath.stepZoom(0.25, -1), 0.25);
  assert.deepEqual(
    [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75].map(z => ZoomMath.stepZoom(z, +1)),
    [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
});

test("stepZoom snaps from a non-ladder value (e.g. Fit)", () => {
  assert.equal(ZoomMath.stepZoom(0.63, +1), 0.75);
  assert.equal(ZoomMath.stepZoom(0.63, -1), 0.5);
  assert.equal(ZoomMath.stepZoom(1.1, +1), 1.25);
  assert.equal(ZoomMath.stepZoom(1.1, -1), 1);
});

test("fitZoom fits the 2000x1200 board in view", () => {
  assert.equal(ZoomMath.fitZoom(1000, 600), 0.5);
  assert.equal(ZoomMath.fitZoom(2000, 1200), 1);
  assert.equal(ZoomMath.fitZoom(4000, 2400), 2); // capped at max
  assert.equal(ZoomMath.fitZoom(100, 60), 0.25); // floored at min
  assert.equal(ZoomMath.fitZoom(0, 0), 1);
  assert.equal(ZoomMath.fitZoom(2000, 600), 0.5); // height is the limit
});

test("zoomPercent labels", () => {
  assert.equal(ZoomMath.zoomPercent(1), "100%");
  assert.equal(ZoomMath.zoomPercent(0.25), "25%");
  assert.equal(ZoomMath.zoomPercent(0.63), "63%");
});
