// WEB_MAP_ZOOM_CONTRACT v1 (WZ-1) — pure, testable map zoom/pan math.
// Canonical source: the desktop map implementation.
// This file is a classic browser script (defines window.TLC_MAP_ZOOM) and is
// also importable by Node for tests (it publishes on globalThis when `module`
// is absent, e.g. under ESM). No DOM, no network, no side effects beyond that.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else if (root) root.TLC_MAP_ZOOM = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  var DRAG_THRESHOLD = 3.0; // px: movement above this is a pan, not a click

  function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function clamp(value, lo, hi) {
    if (!finiteNumber(value) || !finiteNumber(lo) || !finiteNumber(hi) || hi < lo) return null;
    return Math.min(hi, Math.max(lo, value));
  }

  function clampZoom(value, minZoom, maxZoom) {
    return clamp(value, minZoom, maxZoom);
  }

  function identityZoom() {
    return { zoom: 1.0, panX: 0.0, panY: 0.0 };
  }

  function validGeometry(viewportW, viewportH, mapW, mapH, baseScale) {
    return finiteNumber(viewportW) && finiteNumber(viewportH)
      && finiteNumber(mapW) && finiteNumber(mapH)
      && finiteNumber(baseScale)
      && viewportW > 0 && viewportH > 0 && mapW > 0 && mapH > 0
      && baseScale > 0;
  }

  // One 120-unit wheel notch = 1.2x. Pixel-only deltas (browsers/trackpads)
  // are scaled x8 to the same 120-unit notch. Step delta clamps to -4..4.
  function wheelFactor(angleDeltaY, pixelDeltaY) {
    var angle = finiteNumber(angleDeltaY) ? angleDeltaY : 0;
    var pixel = finiteNumber(pixelDeltaY) ? pixelDeltaY : 0;
    var delta = angle !== 0 ? angle : pixel * 8.0;
    if (!finiteNumber(delta) || delta === 0) return 1.0;
    var steps = clamp(delta / 120.0, -4.0, 4.0);
    if (steps === null) return 1.0;
    return Math.pow(1.2, steps);
  }

  // Normalise a DOM wheel event delta into contract units (120 = one notch).
  // deltaMode 0 = CSS pixels (a standard mouse notch is ~100 px), 1 = lines
  // (~3 lines per notch), 2 = pages. Invalid/zero deltas return 0 (no zoom).
  function wheelUnits(deltaY, deltaMode) {
    if (!finiteNumber(deltaY) || deltaY === 0) return 0;
    if (deltaMode === 1) return deltaY * 40;
    if (deltaMode === 2) return deltaY * 800;
    return deltaY * 1.2;
  }

  function baseScaleFor(viewportW, viewportH, mapW, mapH) {
    if (!finiteNumber(viewportW) || !finiteNumber(viewportH)
      || !finiteNumber(mapW) || !finiteNumber(mapH)
      || viewportW <= 0 || viewportH <= 0 || mapW <= 0 || mapH <= 0) return 0;
    var scale = Math.min(viewportW / mapW, viewportH / mapH);
    return finiteNumber(scale) && scale > 0 ? scale : 0;
  }

  // Pan bounds keep the scaled map covering the viewport as far as possible.
  function clampPan(panX, panY, viewportW, viewportH, baseScale, mapW, mapH, zoom) {
    if (!finiteNumber(panX) || !finiteNumber(panY)
      || !validGeometry(viewportW, viewportH, mapW, mapH, baseScale)
      || !finiteNumber(zoom) || zoom < 1.0) return { x: 0, y: 0 };
    var scale = baseScale * zoom;
    if (!finiteNumber(scale) || scale <= 0) return { x: 0, y: 0 };
    var maxX = Math.max(0, (mapW * scale - viewportW) / 2);
    var maxY = Math.max(0, (mapH * scale - viewportH) / 2);
    if (!finiteNumber(maxX) || !finiteNumber(maxY)) return { x: 0, y: 0 };
    var x = Math.min(maxX, Math.max(-maxX, panX));
    var y = Math.min(maxY, Math.max(-maxY, panY));
    return {
      x: x === 0 ? 0 : x, // normalise -0 so bounds checks compare cleanly
      y: y === 0 ? 0 : y
    };
  }

  // Cursor-anchored zoom. Returns the pan needed for targetZoom so the projected
  // map coordinate under (viewX, viewY) stays fixed, then clamps to map bounds.
  function anchorPan(viewX, viewY, viewportW, viewportH, baseScale, mapW, mapH,
                     targetZoom, currentZoom, currentPanX, currentPanY) {
    if (!finiteNumber(viewX) || !finiteNumber(viewY)
      || !finiteNumber(viewportW) || !finiteNumber(viewportH)
      || !finiteNumber(baseScale) || !finiteNumber(mapW) || !finiteNumber(mapH)
      || !finiteNumber(targetZoom) || !finiteNumber(currentZoom)
      || !finiteNumber(currentPanX) || !finiteNumber(currentPanY)
      || !validGeometry(viewportW, viewportH, mapW, mapH, baseScale)
      || targetZoom < 1.0 || currentZoom < 1.0) return { x: 0, y: 0 };
    var oldScale = baseScale * currentZoom;
    var oldDx = (viewportW - mapW * oldScale) / 2 + currentPanX;
    var oldDy = (viewportH - mapH * oldScale) / 2 + currentPanY;
    var mapX = (viewX - oldDx) / oldScale;
    var mapY = (viewY - oldDy) / oldScale;
    var newScale = baseScale * targetZoom;
    if (!finiteNumber(newScale) || newScale <= 0) return { x: 0, y: 0 };
    var newCenterX = (viewportW - mapW * newScale) / 2;
    var newCenterY = (viewportH - mapH * newScale) / 2;
    var newPanX = viewX - mapX * newScale - newCenterX;
    var newPanY = viewY - mapY * newScale - newCenterY;
    if (!finiteNumber(newPanX) || !finiteNumber(newPanY)) return { x: 0, y: 0 };
    return clampPan(newPanX, newPanY, viewportW, viewportH, baseScale, mapW, mapH, targetZoom);
  }

  function zoomAt(viewX, viewY, viewportW, viewportH, baseScale, mapW, mapH,
                  currentZoom, factor, minZoom, maxZoom, currentPanX, currentPanY) {
    if (!finiteNumber(viewX) || !finiteNumber(viewY)
      || !finiteNumber(currentZoom) || !finiteNumber(factor)
      || !finiteNumber(minZoom) || !finiteNumber(maxZoom)
      || !validGeometry(viewportW, viewportH, mapW, mapH, baseScale)
      || factor <= 0 || maxZoom < minZoom) return identityZoom();
    var targetZoom = clampZoom(currentZoom * factor, minZoom, maxZoom);
    if (targetZoom === null) return identityZoom();
    var pan = anchorPan(viewX, viewY, viewportW, viewportH, baseScale, mapW, mapH,
                        targetZoom, currentZoom, currentPanX, currentPanY);
    if (!pan) return identityZoom();
    return { zoom: targetZoom, panX: pan.x, panY: pan.y };
  }

  // Deterministic region presets. US is the full 1.0x map; Midwest frames the
  // canonical center (615,240) at 2.4x. Pan is clamped by the same bounds.
  function regionPreset(region, viewportW, viewportH, baseScale, mapW, mapH) {
    if (region === 'US' || region === 'us') return identityZoom();
    if (!validGeometry(viewportW, viewportH, mapW, mapH, baseScale)) return identityZoom();
    if (region !== 'Midwest' && region !== 'midwest') return identityZoom();
    var zoom = 2.4;
    var centerX = 615.0;
    var centerY = 240.0;
    var scale = baseScale * zoom;
    var panX = viewportW / 2 - centerX * scale - (viewportW - mapW * scale) / 2;
    var panY = viewportH / 2 - centerY * scale - (viewportH - mapH * scale) / 2;
    var pan = clampPan(panX, panY, viewportW, viewportH, baseScale, mapW, mapH, zoom);
    return { zoom: zoom, panX: pan.x, panY: pan.y };
  }

  // Reset control: reapplies the ACTIVE region preset, independent of viewport
  // width. This is deliberately not derived from innerWidth: a desktop or
  // mobile Reset must return to whatever region the user is looking at
  // (us -> 1.0x, midwest -> 2.4x centred at (615,240)), even after zoom/pan.
  function resetToRegion(activeRegion, viewportW, viewportH, baseScale, mapW, mapH) {
    var region = (activeRegion === 'midwest' || activeRegion === 'Midwest') ? 'Midwest' : 'US';
    return regionPreset(region, viewportW, viewportH, baseScale, mapW, mapH);
  }

  // Pure drag/click-suppression state machine. A pointer that moves more than
  // DRAG_THRESHOLD px is a pan; its trailing click must be suppressed exactly
  // once. pointercancel / pointerleave / lostpointercapture call cancel().
  function createDragTracker(threshold) {
    var limit = finiteNumber(threshold) && threshold >= 0 ? threshold : DRAG_THRESHOLD;
    var s = { active: false, id: null, x0: 0, y0: 0, lx: 0, ly: 0, moved: false, suppress: false };
    return {
      start: function (id, x, y) {
        s.active = false; s.moved = false; s.suppress = false;
        if (!finiteNumber(x) || !finiteNumber(y)) return;
        s.active = true; s.id = id; s.x0 = x; s.y0 = y; s.lx = x; s.ly = y;
      },
      move: function (id, x, y) {
        if (!s.active || id !== s.id || !finiteNumber(x) || !finiteNumber(y)) {
          return { pan: false, dx: 0, dy: 0, moved: false };
        }
        var dx = x - s.lx, dy = y - s.ly;
        if (!s.moved) {
          var tx = x - s.x0, ty = y - s.y0;
          if (Math.sqrt(tx * tx + ty * ty) > limit) s.moved = true;
        }
        s.lx = x; s.ly = y;
        return { pan: s.moved && (dx !== 0 || dy !== 0), dx: dx, dy: dy, moved: s.moved };
      },
      end: function () {
        var suppress = s.moved;
        s.active = false; s.moved = false; s.suppress = suppress;
        return suppress;
      },
      cancel: function () {
        s.active = false; s.moved = false; s.suppress = false;
        return false;
      },
      shouldSuppressClick: function () {
        var v = s.suppress;
        s.suppress = false;
        return v;
      },
      state: function () {
        return { active: s.active, id: s.id, moved: s.moved, suppress: s.suppress };
      }
    };
  }

  return {
    DRAG_THRESHOLD: DRAG_THRESHOLD,
    finiteNumber: finiteNumber,
    clamp: clamp,
    clampZoom: clampZoom,
    identityZoom: identityZoom,
    validGeometry: validGeometry,
    wheelFactor: wheelFactor,
    wheelUnits: wheelUnits,
    baseScaleFor: baseScaleFor,
    clampPan: clampPan,
    anchorPan: anchorPan,
    zoomAt: zoomAt,
    regionPreset: regionPreset,
    resetToRegion: resetToRegion,
    createDragTracker: createDragTracker
  };
});
