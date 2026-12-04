/* TLC Loads — window.tlcRouteUI
 *
 * Standalone renderer for the truck-route card and the Map Option A route layer.
 * No imports, no framework, no network: hand it the JSON from GET /api/route.
 *
 * Copy rules baked in here:
 *   - the feature label, toll badge, safety disclaimer and OSM attribution are
 *     the exact provisional strings awaiting the operator's verbatim sign-off;
 *   - a toll is shown as a flag plus distance, never as money;
 *   - a fallback estimate is always labelled as an estimate, never as a routed
 *     truck distance;
 *   - the route layer uses the same projection as board-ui.js Map Option A
 *     (w 960, h 520, pad 22, LAT 24.5..49.5, LON -125..-66.5).
 */
(function (root) {
  "use strict";

  var DISCLAIMER = "Route and clearance estimates come from volunteer map data. They may be incomplete or wrong. " +
    "Never rely on this estimate for bridge or legal clearance — verify with the shipper, the route, " +
    "and posted signs before you roll.";
  var ATTRIBUTION = "Route data © OpenStreetMap contributors (ODbL)";
  var LABEL = "Truck-route mileage estimate (OSM/Valhalla)";
  var TOLL_LABEL = "Toll road on route — cost not included";
  var FALLBACK_NOTE = "Fallback estimate — straight-line distance with a road factor, not a routed truck distance.";

  var W = 960, H = 520, PAD = 22;
  var LAT_LO = 24.5, LAT_HI = 49.5, LON_LO = -125, LON_HI = -66.5;
  var OSM_URL = "https://www.openstreetmap.org/copyright";

  var MODE_LABEL = {
    valhalla: "Valhalla route",
    cache: "Cached route",
    fallback_estimate: "Fallback estimate",
  };

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function projectXY(ll) {
    var lat = clamp(Number(ll[0]), LAT_LO, LAT_HI);
    var lon = clamp(Number(ll[1]), LON_LO, LON_HI);
    return [
      Math.round(PAD + (lon - LON_LO) / (LON_HI - LON_LO) * (W - 2 * PAD)),
      Math.round(PAD + (LAT_HI - lat) / (LAT_HI - LAT_LO) * (H - 2 * PAD)),
    ];
  }

  function milesText(miles) {
    var n = Number(miles);
    if (!isFinite(n) || n <= 0) return "—";
    return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
  }

  function driveText(minutes) {
    var m = Number(minutes);
    if (!isFinite(m) || m <= 0) return "—";
    var h = Math.floor(m / 60);
    var mm = Math.round(m % 60);
    if (h <= 0) return mm + " min";
    return h + " h " + (mm < 10 ? "0" + mm : mm) + " min";
  }

  function profileText(data) {
    var p = data && data.truckProfile ? data.truckProfile : null;
    if (!p) return "";
    var label = p.label || (data && data.equipment) || "";
    var detail = p.description || "";
    return label + (detail ? " — " + detail : "");
  }

  // -------------------------------------------------------------- route card

  function renderCard(data, opts) {
    var d = data && typeof data === "object" ? data : {};
    var o = opts || {};
    var mode = MODE_LABEL[d.mode] ? d.mode : "valhalla";
    var isFallback = d.mode === "fallback_estimate";

    var html = ['<article class="tlc-route" data-mode="' + esc(d.mode || "") + '">'];
    html.push('<header class="rr-head">');
    html.push('<h2 class="rr-title">' + esc(LABEL) + "</h2>");
    html.push('<span class="rr-mode' + (isFallback ? " is-fallback" : "") + '">' + esc(MODE_LABEL[mode]) + "</span>");
    html.push("</header>");

    html.push('<div class="rr-figures">');
    html.push('<div class="rr-miles">' + esc(milesText(d.miles)) + "<small>mi</small></div>");
    html.push('<div class="rr-drive">' + esc(driveText(d.driveMinutes)) + "<span>drive time</span></div>");
    html.push("</div>");

    var profile = profileText(d);
    if (profile) html.push('<p class="rr-profile"><b>Truck profile:</b> ' + esc(profile) + "</p>");

    if (d.hasTolls === true) {
      var tollMiles = Number(d.tollMiles);
      var detail = isFinite(tollMiles) && tollMiles > 0
        ? "≈ " + (Math.round(tollMiles * 10) / 10) + " mi on toll roads"
        : "Distance on toll roads not reported";
      html.push('<p class="rr-toll">' + esc(TOLL_LABEL) + "<span>" + esc(detail) + "</span></p>");
    }

    var approx = [];
    if (d.originApprox) approx.push("origin");
    if (d.destApprox) approx.push("destination");
    if (approx.length) {
      var which = approx.length === 2 ? "origin and destination are" : approx[0] + " is";
      html.push('<p class="rr-note rr-approx">State-center estimate: ' + esc(which) +
        " not in the local city index; miles start from the state center" + (approx.length === 2 ? "s." : ".") + "</p>");
    }
    if (isFallback) html.push('<p class="rr-note">' + esc(FALLBACK_NOTE) + "</p>");
    if (d.osmExtractDate) html.push('<p class="rr-note">Map data extract: ' + esc(d.osmExtractDate) + "</p>");

    html.push('<p class="rr-disclaimer">' + esc(DISCLAIMER) + "</p>");
    html.push('<p class="rr-attr"><a href="' + OSM_URL + '" rel="noopener">' + esc(ATTRIBUTION) + "</a></p>");
    if (o.action) {
      html.push('<button type="button" class="rr-action" data-route-action="' + esc(o.action) + '">' +
        esc(o.actionLabel || "Use this estimate") + "</button>");
    }
    html.push("</article>");
    return html.join("");
  }

  // ---------------------------------------------------------- map layer

  function geometryMarkup() {
    var geom = root.TLC_US_STATE_GEOM || null;
    if (!geom) return "";
    var out = [];
    var lakes = geom.lakes || {};
    Object.keys(lakes).forEach(function (key) {
      var a = lakes[key], coords = [];
      for (var i = 0; i < a.length; i += 2) coords.push(a[i] + "," + a[i + 1]);
      if (coords.length) out.push('<polygon points="' + coords.join(" ") + '" fill="#0e2b3a" stroke="#1d4a5b" stroke-width="1"/>');
    });
    var states = geom.states || {};
    Object.keys(states).forEach(function (abbr) {
      (states[abbr] || []).forEach(function (ring) {
        var coords = [];
        for (var i = 0; i < ring.length; i += 2) coords.push(ring[i] + "," + ring[i + 1]);
        if (coords.length) out.push('<polygon points="' + coords.join(" ") + '" fill="#173a48" stroke="#557f8c" stroke-width="1.15" stroke-linejoin="round"/>');
      });
    });
    return out.join("");
  }

  function pathMarkup(pts) {
    return pts.map(function (p, i) { return (i === 0 ? "M" : "L") + p[0] + " " + p[1]; }).join(" ");
  }

  function arcMarkup(a, b) {
    if (!a || !b) return "";
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var dist = Math.sqrt(dx * dx + dy * dy) || 1;
    var mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    var lift = Math.min(90, dist * 0.18);
    var cx = mx - (dy / dist) * lift;
    var cy = my + (dx / dist) * lift * -1;
    return "M" + a[0] + " " + a[1] + "Q" + Math.round(cx) + " " + Math.round(cy) + " " + b[0] + " " + b[1];
  }

  function renderMapLayer(data, opts) {
    var d = data && typeof data === "object" ? data : {};
    var o = opts || {};
    var pts = Array.isArray(d.pointsXY) ? d.pointsXY.filter(function (p) {
      return Array.isArray(p) && p.length >= 2 && isFinite(p[0]) && isFinite(p[1]);
    }) : [];
    var hasPath = pts.length >= 2;
    var showArc = o.arc === true || !hasPath;
    var svg = [];
    svg.push('<svg viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Truck route plotted on the US map">');
    svg.push('<rect width="' + W + '" height="' + H + '" fill="#081723"/>');
    svg.push(geometryMarkup());

    if (showArc && pts.length >= 2) {
      var arc = arcMarkup(pts[0], pts[pts.length - 1]);
      svg.push('<path class="rr-path-line" d="' + arc + '" stroke="#ffb454" stroke-width="4" stroke-dasharray="7 6"/>');
    } else if (hasPath) {
      var line = pathMarkup(pts);
      svg.push('<path class="rr-path-line" d="' + line + '" stroke="#0b3d2e" stroke-width="8" opacity=".55"/>');
      svg.push('<path class="rr-path-line" d="' + line + '" stroke="#3ee08a" stroke-width="4"/>');
    }

    if (pts.length) {
      var a = pts[0], b = pts[pts.length - 1];
      svg.push('<circle class="rr-pin" cx="' + a[0] + '" cy="' + a[1] + '" r="6" fill="#3ee08a"/>');
      svg.push('<circle class="rr-pin" cx="' + b[0] + '" cy="' + b[1] + '" r="6" fill="#ffb454"/>');
    }
    svg.push("</svg>");

    var wrap = ['<div class="tlc-route-map" data-map-mode="' + esc(d.mode || "") + '" data-show-arc="' + (showArc ? "1" : "0") + '">'];
    wrap.push(svg.join(""));
    wrap.push('<p class="rr-map-caption">' + esc(ATTRIBUTION) + "</p>");
    if (hasPath && o.toggle !== false && d.mode !== "fallback_estimate") {
      wrap.push('<button type="button" class="rr-map-toggle" aria-pressed="' + (showArc ? "true" : "false") +
        '" data-map-toggle="1">' + (showArc ? "Routed line" : "Fallback arc") + "</button>");
    }
    wrap.push("</div>");
    return wrap.join("");
  }

  function mountCard(el, data, opts) {
    if (!el) return null;
    el.innerHTML = renderCard(data, opts);
    return el.querySelector(".tlc-route");
  }

  function mountMap(el, data, opts) {
    if (!el) return null;
    var state = { data: data || {}, opts: opts || {}, arc: !!(opts && opts.arc) };
    if (state.data.mode === "fallback_estimate") state.arc = true;

    function paint() {
      el.innerHTML = renderMapLayer(state.data, {
        arc: state.arc,
        toggle: state.opts.toggle !== false,
      });
      var btn = el.querySelector("[data-map-toggle]");
      if (btn) {
        btn.addEventListener("click", function () {
          state.arc = !state.arc;
          paint();
          if (typeof state.opts.onToggle === "function") state.opts.onToggle(state.arc);
        });
      }
      if (typeof state.opts.onPaint === "function") state.opts.onPaint(state.arc);
    }
    paint();
    return {
      setData: function (next) {
        state.data = next || {};
        if (state.data.mode === "fallback_estimate") state.arc = true;
        paint();
      },
      isArc: function () { return state.arc; },
    };
  }

  root.tlcRouteUI = {
    version: "1.0.0",
    LABEL: LABEL,
    TOLL_LABEL: TOLL_LABEL,
    DISCLAIMER: DISCLAIMER,
    ATTRIBUTION: ATTRIBUTION,
    FALLBACK_NOTE: FALLBACK_NOTE,
    projectXY: projectXY,
    renderCard: renderCard,
    renderMapLayer: renderMapLayer,
    mountCard: mountCard,
    mountMap: mountMap,
  };
})(typeof window !== "undefined" ? window : this);
