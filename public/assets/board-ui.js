/* TLC Loads v5 board-first UI. Zero framework. Talks only to the shared API contract. */
(function () {
  'use strict';
  var posts = [], cfg = {}, state = {
    view: innerWidth >= 980 ? 'table' : 'cards',
    equip: '', selected: 0, hidden: {}, saved: {}, detailId: null
  };
  window.loads = posts;
  var userPickedView = false;
  var wasWide = innerWidth >= 980;
  var routeSeq = 0;
  var routeAbort = null;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function syncViewToggle() { $$('[data-view]').forEach(function (b) { b.classList.toggle('active', b.dataset.view === state.view); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function money(n) { return '$' + Number(n || 0).toLocaleString('en-US'); }
  // Signed, rounded net profit: +$338 / -$40 — never $-167.5.
  function netText(n) { var v = Math.round(num(n)); return v < 0 ? '-$' + Math.abs(v) : (v > 0 ? '+' : '') + '$' + v; }
  function netClass(n) { return num(n) < 0 ? 'net-neg' : 'net-pos'; }
  // Real broker name first; Posted load only as a last fallback.
  function broker(l) { return l.originPoster || l.company || l.boardPoster || 'Posted load'; }
  // Server-driven escrow copy state: live wording only when /api/config says so.
  function escrowLiveCopy() { return window.__ESCROW_COPY_STATE === 'btc_live'; }
  function saferUrl(l) {
    var dot = l.dot || l.brokerDot || l.broker_dot || '';
    var mc = l.mc || l.brokerMc || l.broker_mc || '';
    if (dot) return 'https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=DOT_NBR&query_string=' + encodeURIComponent(String(dot).replace(/[^0-9]/g, ''));
    if (mc) return 'https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=MC_MX&query_string=' + encodeURIComponent(String(mc).replace(/[^0-9]/g, ''));
    var name = String(broker(l) || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(llc|inc|corp|co)\b\.?/gi, ' ')
      .replace(/[^A-Za-z0-9 &.'-]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    if (name) return 'https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=NAME&query_string=' + encodeURIComponent(name);
    return 'https://safer.fmcsa.dot.gov/CompanySnapshot.aspx';
  }
  function num(n) { return Number(n || 0); }
  function geo() { return window.tlcGeo || { coords: function () { return null; },
    estRoadMiles: function () { return null; }, deadheadMiles: function () { return null; } }; }
  function searchCore() { return window.TLCSearchCore || { parseLengthFt: function () { return null; },
    parseWeightLbs: function () { return null; }, classifyLoadSize: function () { return ''; },
    placeMatches: function () { return false; }, filterLoads: function (list) { return { list: list, stats: {} }; },
    filterResetPlan: function () { return {}; } }; }
  function estDh(l) {
    var o = $('#origin') ? $('#origin').value.trim() : '';
    if (!o || !geo().coords || !geo().coords(o) || !geo().coords(l.origin) || !geo().deadheadMiles) return null;
    var d = geo().deadheadMiles(o, l.origin);
    return d == null ? null : Math.round(d);
  }
  function costPerMile() {
    var cost = parseFloat(localStorage.getItem('v5.costMi'));
    if (!isFinite(cost)) {
      var mpg = parseFloat(localStorage.getItem('v5.mpg'));
      var diesel = parseFloat(localStorage.getItem('v5.diesel'));
      var fixed = parseFloat(localStorage.getItem('v5.fixedMi')) || 0;
      cost = (isFinite(mpg) && isFinite(diesel) && mpg > 0) ? (diesel / mpg + fixed) : 1.85;
    }
    return cost;
  }
  function milesFor(l) {
    if (num(l.miles) > 0) return num(l.miles);
    var est = geo().estRoadMiles(l.origin, l.dest);
    return est && est > 0 ? est : 0;
  }
  function rpm(l) { var m = milesFor(l); return m && num(l.rate) > 0 ? num(l.rate) / m : 0; }
  function rateText(l) { return num(l.rate) > 0 ? money(l.rate) : (l.rateNote || 'Rate not shown'); }
  function net(l) { var m = milesFor(l); return num(l.rate) > 0 && m ? num(l.rate) - m * costPerMile() : null; }
  function age(l) { var m = num(l.postedMinutesAgo); return m ? (m < 60 ? m + 'm' : Math.floor(m / 60) + 'h') : (num(l.postedDays) ? num(l.postedDays) + 'd' : 'new'); }
  function phone(l) { return l.brokerPhone || l.phone || '(555) 010-0100'; }
  function toast(msg) { var t = $('#toast'); if (!t) return; t.textContent = msg; t.hidden = false; setTimeout(function () { t.hidden = true; }, 2600); }
  function postEvent(id, type) { fetch('/api/posts/' + encodeURIComponent(id) + '/event', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({type:type}) }).catch(function () {}); }
  function turnToken() { var el = $('#cf-turnstile-response'); return el ? el.value : ''; }

  function visible() {
    var o = $('#origin') ? $('#origin').value.trim().toLowerCase() : '';
    var d = $('#dest') ? $('#dest').value.trim().toLowerCase() : '';
    var r = num($('#radius') && $('#radius').value);
    var dr = num($('#destRadius') && $('#destRadius').value);
    var e = state.equip || ($('#equip') && $('#equip').value) || '';
    if (String(e).toLowerCase() === 'all') e = '';
    var loadSize = ($('#loadSize') && $('#loadSize').value) || '';
    var lenMax = num($('#maxLen') && $('#maxLen').value || 53);
    var wtMax = num($('#maxWt') && $('#maxWt').value || 48000);
    var pkEl = innerWidth < 980 ? ($('#pickupM') || $('#pickup')) : $('#pickup');
    var pk = pkEl && pkEl.value;
    var rated = $('#ratedOnly') && $('#ratedOnly').checked;
    var mw = num($('#maxWeight') && $('#maxWeight').value);
    var minRpm = num($('#minRpm') && $('#minRpm').value);
    var from = o && geo().coords ? geo().coords(o) : null;
    var out = searchCore().filterLoads(posts, {
      hidden: state.hidden, equip: e, ratedOnly: rated, maxWeight: mw, minRpm: minRpm, rpm: rpm,
      loadSize: loadSize, origin: o, radius: r, from: from, dest: d, destRadius: dr,
      lenMax: lenMax, wtMax: wtMax, pickup: pk, geo: geo()
    });
    state.lastStats = out.stats || {};
    var list = out.list;
    var sortEl = innerWidth < 980 ? ($('#sortM') || $('#sort')) : $('#sort');
    var sort = sortEl ? sortEl.value : 'rpm';
    list.sort(function (a, b) {
      if (sort === 'rate') return num(b.rate) - num(a.rate);
      if (sort === 'new') return num(a.postedMinutesAgo) - num(b.postedMinutesAgo);
      if (sort === 'miles') return milesFor(a) - milesFor(b);
      if (sort === 'deadhead') return num(geo().deadheadMiles(o, a.origin)) - num(geo().deadheadMiles(o, b.origin));
      return rpm(b) - rpm(a);
    });
    return list;
  }

  function filterChips() {
    var chips = [];
    function add(key, label, aria) { if (label) chips.push({ key: key, label: label, aria: aria }); }
    var o = $('#origin') ? $('#origin').value.trim() : '';
    var d = $('#dest') ? $('#dest').value.trim() : '';
    var r = $('#radius') ? $('#radius').value : '';
    var dr = $('#destRadius') ? $('#destRadius').value : '';
    if (o) add('origin', 'Origin: ' + o + (r ? ' · ' + r + ' mi' : ''), 'Remove Origin filter');
    if (d) add('dest', 'Dest: ' + d + (dr ? ' · ' + dr + ' mi' : ''), 'Remove Destination filter');
    var e = state.equip || ($('#equip') && $('#equip').value) || '';
    if (e) add('equip', 'Equip: ' + e, 'Remove Equipment filter');
    var ls = $('#loadSize') && $('#loadSize').value;
    if (ls) add('loadSize', 'Size: ' + ls, 'Remove Load Size filter');
    var len = num($('#maxLen') && $('#maxLen').value || 53);
    var wt = num($('#maxWt') && $('#maxWt').value || 48000);
    if (len < 53) add('len', 'Length ≤ ' + len + ' ft', 'Remove Length filter');
    if (wt < 48000) add('wt', 'Weight ≤ ' + Number(wt).toLocaleString('en-US') + ' lb', 'Remove Weight filter');
    var pkEl = innerWidth < 980 ? ($('#pickupM') || $('#pickup')) : $('#pickup');
    var pk = pkEl && pkEl.value;
    if (pk) add('pickup', 'Pickup: ' + (pk === '3' ? 'Next 3 Days' : pk), 'Remove Pickup filter');
    if ($('#ratedOnly') && $('#ratedOnly').checked) add('rated', 'Rated only', 'Remove Rated Only filter');
    var mw = $('#maxWeight') && $('#maxWeight').value;
    if (mw) add('maxWeight', 'Max weight: ' + Number(mw).toLocaleString('en-US') + ' lb', 'Remove Max Weight filter');
    var mr = $('#minRpm') && $('#minRpm').value;
    if (mr) add('minRpm', 'Min $/mi: ' + mr, 'Remove Min $/mi filter');
    return chips;
  }

  function applyResetPlan(plan) {
    Object.keys(plan || {}).forEach(function (id) {
      var el = $('#' + id); if (!el) return;
      if (el.type === 'checkbox') el.checked = !!plan[id];
      else el.value = plan[id];
    });
  }

  function clearFilter(key) {
    applyResetPlan(searchCore().filterResetPlan(key));
    if (key === 'equip' || key === 'all') state.equip = '';
    syncRangeLabels(); syncEquipPills(); render();
  }

  function updateFilterSummary() {
    var box = $('#activeFilters'), count = $('#filterCount'), wrap = $('#filterChips');
    if (!box) return;
    var chips = filterChips();
    box.hidden = chips.length === 0;
    if (count) count.textContent = chips.length + (chips.length === 1 ? ' filter active' : ' filters active');
    if (wrap) wrap.innerHTML = chips.map(function (c) {
      return '<button type="button" class="filter-chip" data-clear-filter="' + esc(c.key) + '" aria-label="' + esc(c.aria) + '">'
        + esc(c.label) + ' <span class="chip-x" aria-hidden="true">×</span></button>';
    }).join('');
    var note = $('#rangeNote');
    if (note) {
      var st = state.lastStats || {}, msg = [];
      if (st.blankLengthHidden) msg.push(st.blankLengthHidden + ' hidden — no length listed');
      if (st.blankWeightHidden) msg.push(st.blankWeightHidden + ' hidden — no weight listed');
      note.hidden = msg.length === 0;
      note.textContent = msg.join(' · ');
    }
  }

  function savingsHtml() {
    var keys = Object.keys(state.saved);
    return keys.length ? '<span>Saved:</span>' + keys.slice(0,4).map(function (k) {
      return '<button type="button" data-saved="' + esc(k) + '">' + esc(k) + '</button>'; }).join('') : '';
  }

  function actions(l, full) {
    var b = '<button class="btn" data-detail="' + l.id + '">Details &amp; Dispatch</button>'
      + '<button class="btn" data-rate-check="' + l.id + '">Rate Check</button>';
    if (full) b += '<a class="btn" href="tel:' + esc(phone(l).replace(/[^0-9+]/g,'')) + '">Call ' + esc(phone(l)) + '</a>'
      + '<button class="btn" data-dispatch="' + l.id + '">Request dispatch</button>'
      + '<button class="btn" data-boost="' + l.id + '">Boost This Load</button>'
      + '<button class="btn" data-save="' + l.id + '">' + (state.saved[l.id] ? 'Saved ✓' : 'Save') + '</button>'
      + '<button class="btn" data-hide="' + l.id + '">Hide</button>'
      + '<button class="btn" data-report="' + l.id + '">Report</button>';
    else b += '<button class="btn" data-call="' + l.id + '">Call</button><button class="btn" data-save="' + l.id + '">' + (state.saved[l.id] ? 'Saved ✓' : 'Save') + '</button>';
    return b;
  }

  function detailActions(l) {
    return '<div class="actions">'
      + '<button class="btn" data-rate-check="' + l.id + '">Rate Check</button>'
      + '<button class="btn" data-backhaul="' + l.id + '">Find Backhauls</button>'
      + '<button class="btn" data-dispatch="' + l.id + '">Request dispatch</button>'
      + '<button class="btn" data-boost="' + l.id + '">Boost This Load</button>'
      + '<button class="btn subtle" data-save="' + l.id + '">' + (state.saved[l.id] ? 'Saved ✓' : 'Save') + '</button>'
      + '<button class="btn subtle" data-hide="' + l.id + '">Hide</button>'
      + '<button class="btn subtle" data-report="' + l.id + '">Report</button>'
      + '</div>';
  }
  function caloHtml(l) {
    if (!cfg.factoringUrl || !l.net30) return '';
    return '<div class="calo-perload"><span class="calo-pay-label">Payout option</span>'
      + '<a class="calo-btn calo-btn--sm" href="' + esc(cfg.factoringUrl) + '" target="_blank" rel="noopener noreferrer">Open factoring application</a>'
      + '<span class="calo-perload-note">Opens the operator-configured factoring provider.</span></div>';
  }

  function rowHtml(l, i) {
    var n = net(l), m = milesFor(l), dh = estDh(l);
    return '<tr data-row="' + l.id + '" class="' + (i === state.selected ? 'sel' : '') + '">'
      + '<td>' + esc(age(l)) + '</td><td><b>' + esc(l.origin) + ' → ' + esc(l.dest) + '</b></td>'
      + '<td>' + esc(l.pickup) + '</td><td>' + (dh == null ? '—' : 'Est. DH ' + dh + ' mi') + '</td>'
      + '<td>' + esc(l.equip) + ' / ' + esc(l.weight) + ' / ' + esc(l.truckLength || '') + '</td>'
      + '<td><b>' + esc(rateText(l)) + '</b> · ' + (num(l.rate) > 0 ? '$' + rpm(l).toFixed(2) + '/mi' : '—') + ' · ' + (m ? esc(m) + ' mi' : '—') + ' · ' + (n == null ? '—' : '<span class="' + netClass(n) + '">est. net ' + netText(n) + '</span>') + '</td>'
      + '<td>' + esc(broker(l)) + ' · <a class="inline-link" href="' + esc(saferUrl(l)) + '" target="_blank" rel="noopener noreferrer">SAFER</a></td>'
      + '<td><div class="actions">' + actions(l, false) + '</div></td></tr>';
  }

  function cardHtml(l, i) {
    var n = net(l), dh = estDh(l);
    return '<article class="loadcard" data-row="' + l.id + '"><div class="lane">' + esc(l.origin) + ' → ' + esc(l.dest) + '</div>'
      + '<div class="meta"><span>Pickup <b>' + esc(l.pickup) + '</b></span><span>Age <b>' + esc(age(l)) + '</b></span>'
      + '<span>Trip miles <b>' + (milesFor(l) ? esc(milesFor(l)) : '—') + '</b></span><span>Weight <b>' + esc(l.weight || '—') + '</b></span>'
      + '<span>Length <b>' + esc(l.truckLength || '—') + '</b></span><span>Equip <b>' + esc(l.equip || '') + '</b></span>'
      + '<span>$/mi <b>' + (num(l.rate) > 0 ? '$' + rpm(l).toFixed(2) : '—') + '</b></span>'
      + (dh == null ? '' : '<span>Est. DH <b>' + dh + ' mi</b></span>') + '</div>'
      + '<div class="brokerline">' + esc(broker(l)) + ' · <a class="inline-link" href="' + esc(saferUrl(l)) + '" target="_blank" rel="noopener noreferrer">SAFER</a></div>'
      + '<div class="rate">' + esc(rateText(l)) + '</div>'
      + (n == null ? '' : '<div class="hint ' + netClass(n) + '">est. net ' + netText(n) + ' at $' + costPerMile().toFixed(2) + '/mi</div>')
      + '<div class="tags"><span class="tag">Posting: FREE</span>' + (l.boosted ? '<span class="tag boosted">Boosted</span>' : '')
      + (l.escrow ? '<span class="tag">' + (escrowLiveCopy() ? '₿ Escrow — live' : '₿ Escrow — not live') + '</span>' : '') + (l.net30 ? '<span class="tag">$ Net-30 USD</span>' : '') + '</div>'
      + '<div class="actions">' + actions(l, false) + '</div></article>';
  }

  // WZ-1 (earlier revision): canonical zoom math lives in map-zoom.js
  // (window.TLC_MAP_ZOOM). The map's virtual viewport is its own 960x520
  // space (baseScale 1), so module pan units map directly onto the SVG viewBox.
  var MAP_W = 960, MAP_H = 520, MAP_MIN_ZOOM = 1.0, MAP_MAX_ZOOM = 6.0;
  var MZ = window.TLC_MAP_ZOOM;
  if (!MZ) {
    // Fail safe if map-zoom.js is missing: identity math, map still renders.
    MZ = {
      DRAG_THRESHOLD: 3,
      clampPan: function () { return { x: 0, y: 0 }; },
      wheelFactor: function () { return 1; },
      zoomAt: function () { return { zoom: 1, panX: 0, panY: 0 }; },
      regionPreset: function () { return { zoom: 1, panX: 0, panY: 0 }; },
      createDragTracker: function () {
        return { start: function () {}, move: function () { return { pan: false, dx: 0, dy: 0, moved: false }; },
          end: function () { return false; }, cancel: function () {}, shouldSuppressClick: function () { return false; },
          state: function () { return { active: false }; } };
      }
    };
  }
  var mapState = {
    region: innerWidth < 980 ? 'midwest' : 'us',
    regionSet: false, lanes: true, selected: null, hovered: null,
    zoom: 1, panX: 0, panY: 0,
    sheetOpen: false, sheetHtml: ''
  };
  function mapPreset(region, isReset) {
    var key = region === 'midwest' ? 'midwest' : 'us';
    var p = (isReset && MZ.resetToRegion)
      ? MZ.resetToRegion(key, MAP_W, MAP_H, 1, MAP_W, MAP_H)
      : MZ.regionPreset(region === 'midwest' ? 'Midwest' : 'US', MAP_W, MAP_H, 1, MAP_W, MAP_H);
    p = p || {};
    var z = isFinite(p.zoom) ? p.zoom : 1;
    return { zoom: Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, z)),
      panX: isFinite(p.panX) ? p.panX : 0, panY: isFinite(p.panY) ? p.panY : 0 };
  }
  function setMapRegion(region, isReset) {
    var p = mapPreset(region, isReset);
    mapState.region = region;
    mapState.zoom = p.zoom; mapState.panX = p.panX; mapState.panY = p.panY;
  }
  // Visible map rect (SVG viewBox) from zoom + clamped pan. Invalid state
  // collapses to the identity view instead of throwing.
  function mapView() {
    var z = mapState.zoom;
    if (!isFinite(z)) z = 1;
    z = Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, z));
    var pan = MZ.clampPan(mapState.panX || 0, mapState.panY || 0, MAP_W, MAP_H, 1, MAP_W, MAP_H, z);
    if (!isFinite(pan.x) || !isFinite(pan.y)) pan = { x: 0, y: 0 };
    mapState.panX = pan.x; mapState.panY = pan.y;
    var vw = MAP_W / z, vh = MAP_H / z;
    var cx = MAP_W / 2 - pan.x / z, cy = MAP_H / 2 - pan.y / z;
    return [cx - vw / 2, cy - vh / 2, vw, vh];
  }
  function mapToViewport(x, y) {
    var v = mapView();
    return [(x - v[0]) / v[2] * MAP_W, (y - v[1]) / v[3] * MAP_H];
  }
  setMapRegion(mapState.region);
  function mapRate(l) {
    return num(l.rate) > 0 ? money(l.rate) : (l.rateNote || 'Rate not shown');
  }
  function mapEquipColor(l) {
    var e = String(l.equip || '').toLowerCase();
    if (e.indexOf('reefer') >= 0 || e.indexOf('refriger') >= 0) return '#57d9ff';
    if (e.indexOf('flat') >= 0 || e.indexOf('power') >= 0) return '#ffb454';
    if (e.indexOf('hotshot') >= 0) return '#ff7a7a';
    return '#3ee08a';
  }
  var bhState = {
    open: false, origin: '', returnToward: '', radius: 100, equip: '', sourceId: null
  };
  function bhKey(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim();
  }
  var bhCityIndex = null;
  function bhExact(place) {
    if (!bhCityIndex) {
      bhCityIndex = {};
      Object.keys(window.TLC_US_CITIES || {}).forEach(function (k) { bhCityIndex[bhKey(k)] = true; });
    }
    return !!bhCityIndex[bhKey(place)];
  }
  function backhaulMatches() {
    var g = geo();
    var from = bhExact(bhState.origin) ? g.coords(bhState.origin) : null;
    var toward = bhState.returnToward && bhExact(bhState.returnToward) ? g.coords(bhState.returnToward) : null;
    var originState = String(bhState.origin || '').split(',').pop().trim().toUpperCase();
    var source = posts.filter(function (p) { return String(p.id) === String(bhState.sourceId); })[0];
    var out = [];
    posts.forEach(function (l) {
      if (source && String(l.id) === String(source.id)) return;
      if (bhState.equip && l.equip !== bhState.equip) return;
      var lp = bhExact(l.origin) ? g.coords(l.origin) : null;
      if (from && lp) {
        var d = g.haversineMiles(bhState.origin, l.origin);
        if (d == null || d > Number(bhState.radius)) return;
        var heads = false;
        if (toward) {
          var d0 = g.haversineMiles(l.origin, bhState.returnToward);
          var d1 = g.haversineMiles(l.dest, bhState.returnToward);
          heads = d0 != null && d1 != null && d1 + 10 < d0;
        }
        out.push({ l: l, miles: Math.round(d), heads: heads, fallback: false });
      } else if (!from || !lp) {
        var st = String(l.origin || '').split(',').pop().trim().toUpperCase();
        if (st !== originState) return;
        out.push({ l: l, miles: null, heads: false, fallback: true });
      }
    });
    out.sort(function (a, b) {
      if (a.heads !== b.heads) return a.heads ? -1 : 1;
      var da = a.miles == null ? 1e9 : a.miles, db = b.miles == null ? 1e9 : b.miles;
      if (da !== db) return da - db;
      return num(b.l.rate) - num(a.l.rate);
    });
    return out;
  }
  function backhaulHtml() {
    var cities = Object.keys(window.TLC_US_CITIES || {}).sort().map(function (c) {
      return '<option value="' + esc(c) + '"></option>';
    }).join('');
    var results;
    if (!bhState.origin.trim()) {
      results = '<p class="hint">Enter a starting city to see open loads near it.</p>';
    } else {
      var list = backhaulMatches();
      if (!list.length) {
        results = '<p class="hint">No open backhaul loads within ' + Number(bhState.radius) + ' mi right now. Try expanding the radius or switching equipment.</p>';
      } else {
        results = '<p class="sub">' + list.length + ' matching open loads</p>' + list.map(function (r) {
          var l = r.l;
          var rp = num(l.rate) > 0 && milesFor(l) > 0 ? '$' + rpm(l).toFixed(2) + '/mi' : 'Rate not shown';
          var tags = '<span class="tag">' + esc(l.equip || '') + '</span>'
            + (r.heads ? '<span class="tag bh-back">Heads back toward ' + esc(bhState.returnToward) + '</span>' : '')
            + (r.fallback ? '<span class="tag">Same-state match — exact city coordinates unavailable</span>' : '');
          return '<div class="bh-result"><div class="bh-lane"><b>' + esc(l.origin + ' → ' + l.dest) + '</b></div>'
            + '<div class="bh-tags">' + tags + '</div>'
            + '<div class="bh-meta"><span><b>' + esc(rateText(l)) + '</b></span><span>' + esc(rp) + '</span>'
            + '<span>Pickup ' + esc(l.pickup || '') + '</span><span>' + (r.miles == null ? 'Distance unavailable' : '~' + r.miles + ' mi deadhead (est.)') + '</span></div>'
            + '<button type="button" class="btn" data-backhaul-detail="' + esc(l.id) + '">Open details</button></div>';
        }).join('');
      }
    }
    return '<div class="bh-head"><h2>Find Backhauls</h2><button type="button" class="btn subtle" data-backhaul-close>Close</button></div>'
      + '<div class="bh-controls">'
      + '<label>Start city or state<input id="bhOrigin" type="search" list="bhCities" value="' + esc(bhState.origin) + '" placeholder="City, ST"></label>'
      + '<datalist id="bhCities">' + cities + '</datalist>'
      + '<label>Deadhead radius<select id="bhRadius">'
      + [50,100,150,250].map(function (v) { return '<option value="' + v + '"' + (Number(bhState.radius) === v ? ' selected' : '') + '>' + v + ' mi</option>'; }).join('')
      + '</select></label>'
      + '<label>Equipment<select id="bhEquip"><option value=""' + (bhState.equip ? '' : ' selected') + '>All</option>'
      + '<option value="Box Truck"' + (bhState.equip === 'Box Truck' ? ' selected' : '') + '>Box Truck</option>'
      + '<option value="Power Only"' + (bhState.equip === 'Power Only' ? ' selected' : '') + '>Power Only</option></select></label>'
      + '<button type="button" class="btn cta" data-backhaul-find>Find backhauls</button></div>'
      + (bhState.returnToward ? '<p class="sub">Returning toward ' + esc(bhState.returnToward) + '</p>' : '')
      + '<p class="hint">Straight-line distance estimate only — not truck-legal routing or exact road miles.</p>'
      + '<div id="bhResults">' + results + '</div>';
  }
  function renderBackhauls() {
    var d = $('#backhaulDrawer');
    if (!d) return;
    d.hidden = !bhState.open;
    if (!bhState.open) return;
    d.innerHTML = backhaulHtml();
    var origin = $('#bhOrigin'), radius = $('#bhRadius'), equip = $('#bhEquip');
    if (origin) origin.addEventListener('change', function () { bhState.origin = this.value.trim(); renderBackhauls(); });
    if (origin) origin.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); bhState.origin = this.value.trim(); renderBackhauls(); }
    });
    if (radius) radius.addEventListener('change', function () { bhState.radius = Number(this.value) || 100; renderBackhauls(); });
    if (equip) equip.addEventListener('change', function () { bhState.equip = this.value; renderBackhauls(); });
  }
  function openBackhauls(seed) {
    var modal = $('#detailOverlay'); if (modal) modal.hidden = true;
    cancelRoutePanel();
    if (seed) {
      bhState.origin = seed.dest || '';
      bhState.returnToward = seed.origin || '';
      bhState.sourceId = seed.id;
      bhState.equip = seed.equip === 'Power Only' || seed.equip === 'Box Truck' ? seed.equip : '';
    } else {
      bhState.returnToward = '';
      bhState.sourceId = null;
    }
    bhState.radius = 100;
    bhState.open = true;
    renderBackhauls();
  }

  var rcState = {
    open: false, origin: '', dest: '', equip: 'All', data: null, loading: false, error: ''
  };
  var rcFetchSeq = 0;
  var rcAbort = null;
  function rateCheckHtml() {
    var cities = Object.keys(window.TLC_US_CITIES || {}).sort().map(function (c) {
      return '<option value="' + esc(c) + '"></option>';
    }).join('');
    var body;
    if (rcState.loading) {
      body = '<p class="hint">Checking observed rates…</p>';
    } else if (rcState.error) {
      body = '<p class="hint">' + esc(rcState.error) + '</p>';
    } else if (!rcState.data) {
      body = '<p class="hint">Enter an origin and destination to see observed board rates.</p>';
    } else {
      var d = rcState.data;
      var scope = d.scope === 'city_lane' ? 'Exact lane' : 'State corridor';
      var stats;
      if (!d.sufficient) {
        stats = '<div class="rc-grid"><div><span>Observations</span><b>' + Number(d.n || 0) + '</b></div></div>'
          + '<p class="hint">' + esc(d.message || 'Not enough observed rates on this lane yet (n below 5).') + '</p>';
      } else {
        stats = '<div class="rc-grid">'
          + '<div><span>Observations</span><b>' + Number(d.n) + '</b></div>'
          + '<div><span>Minimum</span><b>$' + esc(d.min) + '</b></div>'
          + '<div><span>Median</span><b>$' + esc(d.median) + '</b></div>'
          + '<div><span>Maximum</span><b>$' + esc(d.max) + '</b></div></div>'
          + (d.rpm ? '<p class="rc-rpm">$/mi band: ' + esc(d.rpm.min) + ' / ' + esc(d.rpm.median) + ' / ' + esc(d.rpm.max) + ' (n=' + d.rpm.n + ')</p>' : '');
      }
      var trend = (d.distinctWeeks >= 2 && Array.isArray(d.trend) && d.trend.length >= 2)
        ? '<div class="rc-trend"><h3>Weekly medians</h3>' + d.trend.map(function (t) {
            return '<div><span>' + esc(t.week) + '</span><b>$' + esc(t.medianRate) + '</b></div>';
          }).join('') + '</div>'
        : '<p class="hint">' + esc(d.trendNote || 'Historical trend unlocks after 2+ weeks of observed data on this lane.') + '</p>';
      body = '<p class="rc-scope">' + esc(scope) + ' · ' + Number(d.n || 0) + ' observations</p>' + stats + trend;
    }
    return '<div class="bh-head"><h2>Rate Check</h2><button type="button" class="btn subtle" data-rate-check-close>Close</button></div>'
      + '<div class="bh-controls">'
      + '<label>Origin<input id="rcOrigin" type="search" list="rcCities" value="' + esc(rcState.origin) + '" placeholder="City, ST"></label>'
      + '<label>Destination<input id="rcDest" type="search" list="rcCities" value="' + esc(rcState.dest) + '" placeholder="City, ST"></label>'
      + '<datalist id="rcCities">' + cities + '</datalist>'
      + '<label>Equipment<select id="rcEquip"><option value="All"' + (rcState.equip === 'All' ? ' selected' : '') + '>All</option>'
      + '<option value="Box Truck"' + (rcState.equip === 'Box Truck' ? ' selected' : '') + '>Box Truck</option>'
      + '<option value="Power Only"' + (rcState.equip === 'Power Only' ? ' selected' : '') + '>Power Only</option></select></label>'
      + '<button type="button" class="btn cta" data-rate-check-find>Check rates</button></div>'
      + '<p class="rc-notice">Observed board rates — estimate only, not a rate guarantee.</p>'
      + '<div id="rcBody">' + body + '</div>';
  }
  function renderRateCheck() {
    var d = $('#rateDrawer');
    if (!d) return;
    d.hidden = !rcState.open;
    if (!rcState.open) return;
    d.innerHTML = rateCheckHtml();
    var bind = function (id, key) {
      var el = $('#' + id); if (!el) return;
      el.addEventListener('change', function () { rcState[key] = this.value.trim(); fetchRateCheck(); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); rcState[key] = this.value.trim(); fetchRateCheck(); }
      });
    };
    bind('rcOrigin', 'origin'); bind('rcDest', 'dest'); bind('rcEquip', 'equip');
  }
  async function fetchRateCheck() {
    var token = ++rcFetchSeq;
    if (rcAbort) { try { rcAbort.abort(); } catch (e) {} rcAbort = null; }
    if (!rcState.origin || !rcState.dest) {
      rcState.data = null; rcState.error = ''; rcState.loading = false; renderRateCheck(); return;
    }
    rcState.loading = true; rcState.error = ''; renderRateCheck();
    var controller = (typeof AbortController === 'function') ? new AbortController() : null;
    rcAbort = controller;
    try {
      var q = '?origin=' + encodeURIComponent(rcState.origin) + '&dest=' + encodeURIComponent(rcState.dest) + '&equipment=' + encodeURIComponent(rcState.equip);
      var opts = { cache: 'no-store' };
      if (controller) opts.signal = controller.signal;
      var r = await fetch('/api/rates' + q, opts);
      var j = await r.json();
      if (token !== rcFetchSeq) return;
      if (!r.ok || !j.ok) throw new Error('unavailable');
      rcState.data = j;
    } catch (e) {
      if (token !== rcFetchSeq || (e && e.name === 'AbortError')) return;
      rcState.data = null;
      rcState.error = 'Rate history is unavailable right now.';
    }
    if (token !== rcFetchSeq) return;
    rcState.loading = false;
    renderRateCheck();
  }
  function openRateCheck(seed) {
    var modal = $('#detailOverlay'); if (modal) modal.hidden = true;
    cancelRoutePanel();
    if (seed) {
      rcState.origin = seed.origin || '';
      rcState.dest = seed.dest || '';
      rcState.equip = seed.equip === 'Power Only' || seed.equip === 'Box Truck' ? seed.equip : 'All';
    }
    rcState.open = true; rcState.data = null; rcState.error = '';
    renderRateCheck();
    fetchRateCheck();
  }

  function mapHtml(list) {
    if (!window.TLC_US_CITIES) return '<p class="hint">Map data loading — lane lines use the geo helper when available.</p>';
    var w = 960, h = 520, pad = 22;
    var LAT_LO = 24.5, LAT_HI = 49.5, LON_LO = -125, LON_HI = -66.5;
    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    // Contiguous-US bounds are clamped BEFORE projection, so no lane escapes the frame.
    function xy(ll) {
      var lon = clamp(ll[1], LON_LO, LON_HI), lat = clamp(ll[0], LAT_LO, LAT_HI);
      return [Math.round(pad + (lon - LON_LO) / (LON_HI - LON_LO) * (w - 2 * pad)),
              Math.round(pad + (LAT_HI - lat) / (LAT_HI - LAT_LO) * (h - 2 * pad))];
    }
    var view = mapView();
    var zoom = Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, mapState.zoom || 1));
    function inView(p) {
      return p[0] >= view[0] && p[0] <= view[0] + view[2] && p[1] >= view[1] && p[1] <= view[1] + view[3];
    }
    // Layer order: water -> lakes -> state land -> labels -> lanes -> pins.
    var geom = window.TLC_US_STATE_GEOM || { states: {}, lakes: {} };
    var pts = ['<rect width="' + w + '" height="' + h + '" fill="#081723"/>'];
    // Restrained graticule on the water surface.
    [-120,-110,-100,-90,-80,-70].forEach(function (lon) {
      var x = xy([40, lon])[0];
      pts.push('<line x1="' + x + '" y1="' + pad + '" x2="' + x + '" y2="' + (h - pad) + '" stroke="#16313f" stroke-width="1"/>');
    });
    [30,35,40,45].forEach(function (lat) {
      var y = xy([lat, -100])[1];
      pts.push('<line x1="' + pad + '" y1="' + y + '" x2="' + (w - pad) + '" y2="' + y + '" stroke="#16313f" stroke-width="1"/>');
    });
    // Subtle Great Lakes tint so the Michigan peninsulas read as land, not water holes.
    Object.keys(geom.lakes || {}).forEach(function (key) {
      var a = geom.lakes[key], coords = [];
      for (var i = 0; i < a.length; i += 2) coords.push(a[i] + ',' + a[i + 1]);
      pts.push('<polygon points="' + coords.join(' ') + '" fill="#0e2b3a" stroke="#1d4a5b" stroke-width="1"/>');
    });
    // Smooth self-contained state polygons with crisp shared borders.
    Object.keys(geom.states || {}).forEach(function (abbr) {
      (geom.states[abbr] || []).forEach(function (ring) {
        var coords = [];
        for (var i = 0; i < ring.length; i += 2) coords.push(ring[i] + ',' + ring[i + 1]);
        pts.push('<polygon points="' + coords.join(' ') + '" fill="#173a48" stroke="#557f8c" stroke-width="1.15" stroke-linejoin="round"/>');
      });
    });
    // State abbreviations with a dark halo survive overlapping lanes.
    var states = window.TLC_US_STATES || {};
    var offFrame = { AK: 1, HI: 1, DC: 1 };
    Object.keys(states).filter(function (st) { return st.length === 2 && !offFrame[st] && Array.isArray(states[st]); }).forEach(function (st) {
      var p = xy(states[st]);
      pts.push('<text x="' + p[0] + '" y="' + p[1] + '" font-size="10" font-weight="800" fill="#c7dde4" stroke="#0a1b26" stroke-width="2.5" paint-order="stroke" opacity=".9" text-anchor="middle" pointer-events="none">' + esc(st) + '</text>');
    });
    var plotted = [];
    list.forEach(function (l) {
      var a = geo().coords(l.origin), b = geo().coords(l.dest);
      if (!a || !b) return;
      var p = xy(a), q = xy(b);
      if (!inView(p) && !inView(q)) return;
      plotted.push({ l: l, p: p, q: q });
    });
    // Lane arcs stay hidden until a single load is selected or hovered/focused.
    // This is deliberately a quiet surface: no all-load web of crisscrossing lines.
    var lanePaths = [];
    plotted.forEach(function (item) {
      var id = String(item.l.id);
      var p = item.p, q = item.q;
      var selected = mapState.selected === id;
      var dx = q[0] - p[0], dy = q[1] - p[1], len = Math.sqrt(dx * dx + dy * dy) || 1;
      var bend = Math.min(20, len / 5);
      var cx = (p[0] + q[0]) / 2 - dy / len * bend;
      var cy = (p[1] + q[1]) / 2 + dx / len * bend;
      lanePaths.push('<path class="map-lane' + (selected ? ' active' : '') + '" data-lane-id="' + esc(id) + '" d="M' + p[0] + ' ' + p[1] + ' Q' + Math.round(cx) + ' ' + Math.round(cy) + ' ' + q[0] + ' ' + q[1] + '" fill="none" stroke="' + (selected ? '#ffffff' : mapEquipColor(item.l)) + '" stroke-width="' + (selected ? 3 : 2) + '"/>');
    });
    pts.push('<g class="map-lanes' + (mapState.lanes ? '' : ' off') + '" pointer-events="none">' + lanePaths.join('') + '</g>');
    // Cluster near-coincident endpoints into count pills; role stays distinct.
    var cells = {};
    var cellW = 40;
    var cellH = 24;
    function endpoint(l, role, point) {
      var key = role + ':' + Math.round(point[0] / cellW) + ':' + Math.round(point[1] / cellH);
      if (!cells[key]) cells[key] = { role: role, points: [], loads: [] };
      cells[key].points.push(point);
      cells[key].loads.push(l);
    }
    plotted.forEach(function (item) { endpoint(item.l, 'origin', item.p); endpoint(item.l, 'dest', item.q); });
    var PILL_H = 22, PILL_GAP = 4, PILL_MARGIN = 8;
    var CLUSTER_R = 13;
    var UNRATED_R = 5.5;
    // The map has two zoom scales (national and Midwest). Cluster cells scale
    // with that view so nearby points merge more aggressively as the view widens.
    var cellW = Math.max(18, Math.round((mapState.region === 'midwest' ? 34 : 44) / Math.sqrt(zoom)));
    var cellH = Math.max(14, Math.round((mapState.region === 'midwest' ? 24 : 30) / Math.sqrt(zoom)));
    var legendBox = { x: pad, y: h - pad - 44, w: 226, h: 30 };
    function measuredPillWidth(label) {
      var measured = label.length * 7.0;
      try {
        if (typeof document !== 'undefined' && document.createElement) {
          var canvas = document.createElement('canvas');
          var ctx = canvas.getContext('2d');
          if (ctx) { ctx.font = '800 10px sans-serif'; measured = ctx.measureText(String(label)).width; }
        }
      } catch (e) {}
      return Math.max(56, Math.ceil(measured) + 42);
    }
    function pillBox(p, x, y) {
      return { x: x - p.width / 2, y: y - p.height / 2, w: p.width, h: p.height };
    }
    function boxesOverlap(a, b, gap) {
      return a.x - gap < b.x + b.w && a.x + a.w + gap > b.x &&
             a.y - gap < b.y + b.h && a.y + a.h + gap > b.y;
    }
    function pillFits(p, x, y, placed) {
      var b = pillBox(p, x, y);
      if (b.x < view[0] + PILL_MARGIN || b.y < view[1] + PILL_MARGIN ||
          b.x + b.w > view[0] + view[2] - PILL_MARGIN ||
          b.y + b.h > view[1] + view[3] - PILL_MARGIN) return false;
      if (boxesOverlap(b, legendBox, PILL_GAP)) return false;
      for (var i = 0; i < placed.length; i++) {
        if (boxesOverlap(b, pillBox(placed[i], placed[i].pos[0], placed[i].pos[1]), PILL_GAP)) return false;
      }
      return true;
    }
    function clampPill(p, x, y) {
      var minX = view[0] + PILL_MARGIN + p.width / 2;
      var maxX = view[0] + view[2] - PILL_MARGIN - p.width / 2;
      var minY = view[1] + PILL_MARGIN + p.height / 2;
      var maxY = view[1] + view[3] - PILL_MARGIN - p.height / 2;
      return [Math.max(minX, Math.min(maxX, x)), Math.max(minY, Math.min(maxY, y))];
    }
    function placePill(p, placed) {
      p.failed = false;
      var base = clampPill(p, p.anchor[0], p.anchor[1]);
      if (pillFits(p, base[0], base[1], placed)) return base;
      var maxR = Math.ceil(Math.max(view[2], view[3]) / 2);
      for (var r = 4; r <= maxR; r += 4) {
        for (var dy = -r; dy <= r; dy += 4) {
          for (var dx = -r; dx <= r; dx += 4) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            var cand = clampPill(p, base[0] + dx, base[1] + dy);
            if (pillFits(p, cand[0], cand[1], placed)) return cand;
          }
        }
      }
      // Deterministic full-view scan fallback for dense stress sets.
      for (var y = view[1] + PILL_MARGIN + p.height / 2; y <= view[1] + view[3] - PILL_MARGIN - p.height / 2; y += 4) {
        for (var x = view[0] + PILL_MARGIN + p.width / 2; x <= view[0] + view[2] - PILL_MARGIN - p.width / 2; x += 4) {
          if (pillFits(p, x, y, placed)) return [x, y];
        }
      }
      p.failed = true;
      return base;
    }
    function makePills() {
      var out = [];
      Object.keys(cells).forEach(function (k) {
        var cell = cells[k];
        var sx = 0, sy = 0;
        cell.points.forEach(function (pt) { sx += pt[0]; sy += pt[1]; });
        var anchor = [sx / cell.points.length, sy / cell.points.length];
        if (!inView(anchor)) return;
        var ids = cell.loads.map(function (l) { return String(l.id); }).join(',');
        var selected = cell.loads.some(function (l) { return mapState.selected === String(l.id); });
        var n = cell.loads.length;
        var rated = cell.loads.filter(function (l) { return num(l.rate) > 0; });
        var kind = n > 1 ? 'cluster' : (rated.length ? 'rated' : 'unrated');
        var label = kind === 'cluster' ? String(n) :
          (kind === 'rated' ? mapRate(cell.loads[0]) : (selected ? 'Rate not shown' : ''));
        var width = kind === 'cluster' ? (CLUSTER_R * 2 + 2) :
          (kind === 'rated' ? measuredPillWidth(label) : (selected ? measuredPillWidth('Rate not shown') : 16));
        var height = kind === 'cluster' ? (CLUSTER_R * 2 + 2) :
          (kind === 'rated' ? PILL_H : (selected ? PILL_H : 16));
        var topRate = rated.length ? Math.max.apply(null, rated.map(function (l) { return num(l.rate); })) : 0;
        var spread = 0;
        cell.points.forEach(function (pt) {
          var dx = pt[0] - anchor[0], dy = pt[1] - anchor[1];
          spread = Math.max(spread, Math.sqrt(dx * dx + dy * dy));
        });
        var tooltip = kind === 'cluster' ?
          (n + ' loads at this stop' + (topRate ? ' · top ' + money(topRate) : '')) :
          (kind === 'rated' ? mapRate(cell.loads[0]) + ' — ' + (cell.role === 'origin' ? 'pickup' : 'delivery') :
            'Rate not shown — ' + (cell.role === 'origin' ? 'pickup' : 'delivery'));
        out.push({
          cell: cell,
          anchor: anchor,
          ids: ids,
          label: label,
          kind: kind,
          tooltip: tooltip,
          width: width,
          height: height,
          spread: spread,
          edge: cell.role === 'origin' ? '#3ee08a' : '#ffb454',
          dotColor: mapEquipColor(cell.loads[0]),
          selected: selected,
          failed: false,
        });
      });
      return out;
    }
    function sortPills(list) {
      // Larger labels first, then geographic order, for deterministic placement.
      list.sort(function (a, b) {
        return (b.width - a.width) || (a.anchor[1] - b.anchor[1]) ||
               (a.anchor[0] - b.anchor[0]) || (a.ids < b.ids ? -1 : a.ids > b.ids ? 1 : 0);
      });
    }
    function layoutPills(list) {
      sortPills(list);
      var placed = [];
      list.forEach(function (p) {
        p.pos = placePill(p, placed);
        placed.push(p);
      });
      return list.some(function (p) { return p.failed; });
    }
    var pills = makePills();
    // Dense views can make all labels physically impossible at the original
    // cluster cell size. Merge the nearest same-role clusters until the
    // deterministic placement pass has room; never drop a load silently.
    for (var mergePass = 0; mergePass < 80; mergePass++) {
      if (!layoutPills(pills)) break;
      var best = null;
      for (var ai = 0; ai < pills.length; ai++) {
        for (var bi = ai + 1; bi < pills.length; bi++) {
          if (pills[ai].cell.role !== pills[bi].cell.role) continue;
          var dx = pills[ai].anchor[0] - pills[bi].anchor[0];
          var dy = pills[ai].anchor[1] - pills[bi].anchor[1];
          var d2 = dx * dx + dy * dy;
          if (!best || d2 < best.d2) best = { a: ai, b: bi, d2: d2 };
        }
      }
      if (!best) break;
      var a = pills[best.a], b = pills[best.b];
      var points = a.cell.points.concat(b.cell.points);
      var loads = a.cell.loads.concat(b.cell.loads);
      var sx = 0, sy = 0;
      points.forEach(function (pt) { sx += pt[0]; sy += pt[1]; });
      var maxSpread = 0;
      points.forEach(function (pt) {
        var dx = pt[0] - sx / points.length, dy = pt[1] - sy / points.length;
        maxSpread = Math.max(maxSpread, Math.sqrt(dx * dx + dy * dy));
      });
      var merged = {
        cell: { role: a.cell.role, points: points, loads: loads },
        anchor: [sx / points.length, sy / points.length],
        ids: loads.map(function (l) { return String(l.id); }).join(','),
        label: String(loads.length),
        kind: 'cluster',
        tooltip: loads.length + ' loads at this stop',
        width: CLUSTER_R * 2 + 2,
        height: CLUSTER_R * 2 + 2,
        spread: maxSpread,
        edge: a.edge,
        dotColor: a.dotColor,
        selected: a.selected || b.selected,
        failed: false,
      };
      pills = pills.filter(function (p, i) { return i !== best.a && i !== best.b; });
      pills.push(merged);
    }
    layoutPills(pills);
    var hits = [];
    pills.forEach(function (p) {
      var lx = p.pos[0], ly = p.pos[1], anchor = p.anchor;
      if ((p.kind === 'rated' || (p.kind === 'unrated' && p.label)) && (Math.abs(lx - anchor[0]) > 0.75 || Math.abs(ly - anchor[1]) > 0.75)) {
        pts.push('<line x1="' + anchor[0].toFixed(1) + '" y1="' + anchor[1].toFixed(1) +
          '" x2="' + lx.toFixed(1) + '" y2="' + ly.toFixed(1) +
          '" stroke="' + p.edge + '" stroke-width="1" opacity=".55" pointer-events="none"/>');
        pts.push('<circle cx="' + anchor[0].toFixed(1) + '" cy="' + anchor[1].toFixed(1) +
          '" r="2.2" fill="' + p.edge + '" opacity=".85" pointer-events="none"/>');
      }
      pts.push('<g class="map-pin map-pin--' + p.kind + (p.selected ? ' selected' : '') + '" data-role="' + p.cell.role + '" aria-hidden="true"><title>' + esc(p.tooltip) + '</title>');
      if (p.selected) pts.push('<circle cx="' + lx + '" cy="' + ly + '" r="' + (p.kind === 'cluster' ? 16 : p.label ? 15 : 11) + '" fill="none" stroke="#fff" stroke-width="2"/>');
      if (p.kind === 'cluster') {
        pts.push('<circle cx="' + lx + '" cy="' + ly + '" r="' + CLUSTER_R + '" fill="#ffd8a8" stroke="#ffb454" stroke-width="2"/>');
        pts.push('<text x="' + lx + '" y="' + (ly + 4) + '" font-size="11" font-weight="900" fill="#081723" text-anchor="middle">' + esc(p.label) + '</text>');
      } else if (p.kind === 'rated' || p.label) {
        pts.push('<rect x="' + (lx - p.width / 2) + '" y="' + (ly - PILL_H / 2) + '" width="' + p.width + '" height="' + PILL_H + '" rx="' + (PILL_H / 2) + '" fill="#0b1720" stroke="' + p.edge + '" stroke-width="2"/>');
        pts.push('<circle cx="' + (lx - p.width / 2 + 9) + '" cy="' + ly + '" r="3" fill="' + p.dotColor + '"/>');
        pts.push('<text x="' + (lx + 4) + '" y="' + (ly + 4) + '" font-size="10" font-weight="800" fill="#fff" text-anchor="middle">' + esc(p.label) + '</text>');
      } else {
        pts.push('<circle class="map-dot" cx="' + lx + '" cy="' + ly + '" r="' + UNRATED_R + '" fill="#dbe9ee" stroke="' + p.edge + '" stroke-width="2"/>');
        pts.push('<circle cx="' + lx + '" cy="' + ly + '" r="2.2" fill="' + p.dotColor + '" pointer-events="none"/>');
      }
      pts.push('</g>');
      var left = ((lx - view[0]) / view[2] * 100).toFixed(2);
      var top = ((ly - view[1]) / view[3] * 100).toFixed(2);
      var laneAttr = p.ids.indexOf(',') < 0 ? ' data-lane-id="' + esc(p.ids) + '"' : '';
      var clusterAttr = p.kind === 'cluster' ? ' data-anchor-x="' + p.anchor[0] + '" data-anchor-y="' + p.anchor[1] + '" data-spread="' + p.spread + '"' : '';
      hits.push('<button type="button" data-map="pin" data-ids="' + esc(p.ids) + '" data-role="' + p.cell.role + '" data-x="' + lx + '" data-y="' + ly + '"' + laneAttr + clusterAttr + ' aria-label="' + esc(p.tooltip + ' — ' + p.cell.role) + '" style="left:' + left + '%;top:' + top + '%"></button>');
    });
    // Legend + factual info bar.
    pts.push('<g transform="translate(' + (pad + 8) + ',' + (h - pad - 30) + ')"><rect x="-8" y="-14" width="226" height="30" rx="8" fill="#0b1720" stroke="#3d6370"/>'
      + '<circle cx="4" cy="-1" r="5" fill="#3ee08a"/><text x="14" y="4" font-size="11" fill="#dce9ee">Pickup</text>'
      + '<circle cx="82" cy="-1" r="5" fill="#ffb454"/><text x="92" y="4" font-size="11" fill="#dce9ee">Delivery</text></g>');
    var controls = '<div class="map-topbar"><span class="map-coverage">Showing ' + plotted.length + ' of ' + list.length + ' loads' + (mapState.region === 'midwest' ? ' · Midwest' : '') + '</span>' +
      '<button type="button" data-map="region" data-region="us" class="' + (mapState.region === 'us' ? 'active' : '') + '">US</button>' +
      '<button type="button" data-map="region" data-region="midwest" class="' + (mapState.region === 'midwest' ? 'active' : '') + '">Midwest</button>' +
      '<button type="button" data-map="zoom-out" aria-label="Zoom out"' + (zoom <= MAP_MIN_ZOOM ? ' disabled' : '') + '>−</button>' +
      '<button type="button" data-map="zoom-in" aria-label="Zoom in"' + (zoom >= MAP_MAX_ZOOM ? ' disabled' : '') + '>+</button>' +
      '<button type="button" data-map="lanes">' + (mapState.lanes ? 'Hide lane' : 'Show lane') + '</button>' +
      '<button type="button" data-map="reset">Reset view</button></div>';
    var sheet = '<div class="map-sheet" id="mapSheet"' + (mapState.sheetOpen ? '' : ' hidden') + '><button type="button" class="map-sheet-close" data-map="close-sheet" aria-label="Close preview">Close</button><div id="mapSheetBody">' + mapState.sheetHtml + '</div></div>';
    var info = '<div class="map-info">TLC Loads schematic map · city points from Census gazetteer · no external tiles</div>';
    return '<div class="map-canvas"><svg viewBox="' + view.join(' ') + '" role="img" aria-label="US lane map — green pickup, orange delivery">' + pts.join('') + '</svg><div class="map-hitlayer">' + hits.join('') + '</div></div>' + controls + info + sheet;
  }
  function showMapSheet(ids, role) {
    var chosen = posts.filter(function (l) { return ids.indexOf(String(l.id)) >= 0; });
    if (!chosen.length) return;
    mapState.selected = String(chosen[0].id);
    mapState.sheetHtml = '<h3>' + (chosen.length > 1 ? chosen.length + ' loads at this stop' : esc(chosen[0].origin + ' → ' + chosen[0].dest)) + '</h3>' +
      chosen.slice(0, 8).map(function (l) {
        return '<div class="map-sheet-row"><b>' + esc(l.origin + ' → ' + l.dest) + '</b><span>' + esc(mapRate(l)) + ' · ' + esc(String(milesFor(l))) + ' mi · ' + esc(l.equip || '') + ' · ' + esc(l.pickup || '') + '</span>' +
          '<button type="button" data-map="details" data-id="' + esc(l.id) + '">Open details</button></div>';
      }).join('') + (chosen.length > 8 ? '<p class="hint">+' + (chosen.length - 8) + ' more loads at this stop</p>' : '');
    mapState.sheetOpen = true;
    if (state.view === 'map') render();
  }
  function closeMapSheet() {
    // W-91-1: closing the card keeps the selection so its lane/pin stays active.
    mapState.sheetOpen = false;
    if (state.view === 'map') render();
  }

  function positionMapHits() {
    var svg = $('#mapWrap svg'), layer = $('#mapWrap .map-hitlayer');
    if (!svg || !layer || !svg.viewBox || !svg.viewBox.baseVal) return;
    var vb = svg.viewBox.baseVal, sr = svg.getBoundingClientRect(), lr = layer.getBoundingClientRect();
    if (!vb.width || !vb.height || !sr.width || !sr.height || !lr.width || !lr.height) return;
    var scale = Math.min(sr.width / vb.width, sr.height / vb.height);
    var ox = (sr.width - vb.width * scale) / 2;
    var oy = (sr.height - vb.height * scale) / 2;
    $$('#mapWrap [data-map="pin"]').forEach(function (b) {
      var x = parseFloat(b.getAttribute('data-x')), y = parseFloat(b.getAttribute('data-y'));
      if (!isFinite(x) || !isFinite(y)) return;
      b.style.left = ((ox + (x - vb.x) * scale) / lr.width * 100).toFixed(3) + '%';
      b.style.top = ((oy + (y - vb.y) * scale) / lr.height * 100).toFixed(3) + '%';
    });
  }

  function mapLaneElement(id) {
    var found = null;
    $$('#mapWrap .map-lane').some(function (p) {
      if (p.getAttribute('data-lane-id') === String(id)) { found = p; return true; }
      return false;
    });
    return found;
  }

  // One quiet active lane at a time. Hover/focus previews a line; click selects
  // the load and keeps it visible. No all-load route web is ever rendered.
  function wireMapHover() {
    $$('#mapWrap [data-map="pin"][data-lane-id]').forEach(function (b) {
      var id = b.getAttribute('data-lane-id');
      function show() {
        if (!mapState.lanes) return;
        var p = mapLaneElement(id);
        if (p) { p.classList.add('active'); p.style.opacity = '.92'; }
      }
      function hide() {
        if (mapState.selected === id) return;
        var p = mapLaneElement(id);
        if (p) { p.classList.remove('active'); p.style.opacity = ''; }
      }
      b.addEventListener('mouseenter', show);
      b.addEventListener('mouseleave', hide);
      b.addEventListener('focus', show);
      b.addEventListener('blur', hide);
    });
  }

  // WZ-1 interaction layer: wheel zoom, drag pan, control state. Geometry is
  // updated in place (viewBox + hit positions) so selection and hover survive.
  // Exact drawing metrics: the SVG may be height-capped (max-height:62vh) and
  // letterboxed inside its element, so cursor/pan math must use the drawn box.
  function mapMetrics() {
    var svg = $('#mapWrap svg');
    if (!svg) return null;
    var r = svg.getBoundingClientRect();
    var vb = svg.viewBox && svg.viewBox.baseVal;
    if (!r.width || !r.height || !vb || !vb.width || !vb.height) return null;
    var scale = Math.min(r.width / vb.width, r.height / vb.height);
    if (!isFinite(scale) || scale <= 0) return null;
    return { rect: r, scale: scale,
      ox: (r.width - vb.width * scale) / 2,
      oy: (r.height - vb.height * scale) / 2,
      dw: vb.width * scale, dh: vb.height * scale };
  }
  function applyMapView() {
    var svg = $('#mapWrap svg');
    if (!svg) return;
    var v = mapView();
    if (!isFinite(v[0]) || !isFinite(v[1]) || !isFinite(v[2]) || !isFinite(v[3]) || v[2] <= 0 || v[3] <= 0) return;
    svg.setAttribute('viewBox', v.join(' '));
    positionMapHits();
    updateMapControls();
  }
  function updateMapControls() {
    var z = mapState.zoom || 1;
    var out = $('#mapWrap [data-map="zoom-out"]'), inn = $('#mapWrap [data-map="zoom-in"]');
    if (out) out.disabled = z <= MAP_MIN_ZOOM;
    if (inn) inn.disabled = z >= MAP_MAX_ZOOM;
    $$('#mapWrap [data-map="region"]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.region === mapState.region);
    });
  }
  function wireMapZoom() {
    var canvas = $('#mapWrap .map-canvas');
    if (!canvas) return;
    if (canvas.__mzWired) { updateMapControls(); return; }
    canvas.__mzWired = true;
    var drag = MZ.createDragTracker(MZ.DRAG_THRESHOLD);

    // Wheel zoom: cursor-anchored, 1.2x per 120-unit notch, clamped 1.0..6.0.
    // Listener is on the canvas only; when the wheel cannot change zoom
    // (1.0x wheel-down, 6.0x wheel-up, bad event) we do not preventDefault so
    // the page keeps scrolling — no scroll trap.
    canvas.addEventListener('wheel', function (e) {
      var m = mapMetrics();
      if (!m) return;
      var vx = (e.clientX - m.rect.left - m.ox) / m.dw * MAP_W;
      var vy = (e.clientY - m.rect.top - m.oy) / m.dh * MAP_H;
      if (!isFinite(vx) || !isFinite(vy)) return;
      if (!isFinite(e.deltaY) || e.deltaY === 0) return;
      // Normalise DOM wheel deltas into the contract's 120-unit notch: one
      // standard mouse notch (~100 CSS px) must equal exactly one 1.2x step.
      // Line mode (~3 lines/notch) and page mode are scaled to match.
      var units = MZ.wheelUnits ? MZ.wheelUnits(e.deltaY, e.deltaMode) : e.deltaY * 1.2;
      // Wheel up (negative deltaY) zooms in.
      var factor = MZ.wheelFactor(-units, 0);
      if (!isFinite(factor) || factor === 1) return;
      var res = MZ.zoomAt(vx, vy, MAP_W, MAP_H, 1, MAP_W, MAP_H, mapState.zoom || 1,
        factor, MAP_MIN_ZOOM, MAP_MAX_ZOOM, mapState.panX || 0, mapState.panY || 0);
      if (!res || !isFinite(res.zoom) || res.zoom === (mapState.zoom || 1)) return;
      e.preventDefault();
      drag.cancel();
      mapState.zoom = res.zoom; mapState.panX = res.panX; mapState.panY = res.panY;
      applyMapView();
    }, { passive: false });

    // Drag pan on empty canvas only; 3px threshold; the trailing click is
    // suppressed so a pan never opens a pin, closes the card, or changes region.
    canvas.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button,a,input,select,textarea,summary')) return;
      var m = mapMetrics();
      if (!m) return;
      drag.start(e.pointerId, e.clientX, e.clientY);
      canvas.__mzMetrics = m;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
    });
    canvas.addEventListener('pointermove', function (e) {
      var m = canvas.__mzMetrics;
      if (!m) return;
      var s = drag.move(e.pointerId, e.clientX, e.clientY);
      if (!s.moved) return;
      // Content follows the pointer: drag right => larger panX. dpan = z * mapUnits.
      var z = mapState.zoom || 1;
      var nextX = (mapState.panX || 0) + (s.dx / m.scale) * z;
      var nextY = (mapState.panY || 0) + (s.dy / m.scale) * z;
      var pan = MZ.clampPan(nextX, nextY, MAP_W, MAP_H, 1, MAP_W, MAP_H, z);
      mapState.panX = pan.x; mapState.panY = pan.y;
      canvas.classList.add('dragging');
      applyMapView();
      if (e.cancelable) e.preventDefault();
    });
    function endDrag() {
      drag.end();
      canvas.classList.remove('dragging');
      canvas.__mzMetrics = null;
    }
    function cancelDrag() {
      drag.cancel();
      canvas.classList.remove('dragging');
      canvas.__mzMetrics = null;
    }
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', cancelDrag);
    canvas.addEventListener('lostpointercapture', cancelDrag);
    canvas.addEventListener('pointerleave', cancelDrag);
    // Capture phase: swallow the click that trails a pan before the delegated
    // pin/sheet handler on document sees it.
    canvas.addEventListener('click', function (e) {
      if (drag.shouldSuppressClick()) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    updateMapControls();
  }

  function render() {
    var list = visible();
    $('#openCount').textContent = list.length + ' open loads';
    $('#resultCount').textContent = list.length + ' loads shown';
    updateFilterSummary();
    var sb = $('#savedBar'); if (sb) sb.innerHTML = savingsHtml();
    var tw = $('#tableWrap'), cw = $('#cardsWrap'), mw = $('#mapWrap');
    if (state.view === 'table') {
      tw.hidden = false; cw.hidden = true; mw.hidden = true;
      tw.innerHTML = '<table><thead><tr><th>Age</th><th>Origin → Destination</th><th>Pickup</th><th>Est. DH</th><th>Equip / Weight / Len</th><th>Rate · $/mi · Miles · Est. Net</th><th>Broker &amp; SAFER</th><th>Actions</th></tr></thead><tbody>' + list.map(rowHtml).join('') + '</tbody></table>';
    } else if (state.view === 'cards') {
      tw.hidden = true; cw.hidden = false; mw.hidden = true;
      cw.innerHTML = list.map(cardHtml).join('');
    } else {
      tw.hidden = true; cw.hidden = true; mw.hidden = false;
      mw.classList.toggle('has-sheet', !!mapState.sheetOpen);
      mw.innerHTML = mapHtml(list);
      positionMapHits();
      wireMapHover();
      wireMapZoom();
    }
    window.loads = posts;
    if (typeof window.applyExpressBadges === "function") window.applyExpressBadges();
  }
  window.render = render;
  window.applyTerms = function () {};
  window.updateEscrowSummary = function () {};

  function cancelRoutePanel() {
    routeSeq += 1;
    if (routeAbort) {
      try { routeAbort.abort(); } catch (err) { /* already settled */ }
      routeAbort = null;
    }
  }

  function mountRoutePanel(l) {
    cancelRoutePanel();
    var host = $('#routePanel');
    if (!host) return;
    var equip = String(l.equip || '').trim();
    if (equip !== 'Box Truck' && equip !== 'Power Only') {
      host.innerHTML = '<p class="hint">Truck-route estimate is available for Box Truck and Power Only loads.</p>';
      return;
    }
    if (!window.tlcRouteUI) {
      host.innerHTML = '<p class="hint">Truck-route estimate unavailable.</p>';
      return;
    }
    var seq = routeSeq;
    var controller = new AbortController();
    routeAbort = controller;
    host.setAttribute('aria-busy', 'true');
    host.innerHTML = '<p class="hint">Loading truck-route estimate…</p>';
    var q = '/api/route?origin=' + encodeURIComponent(l.origin) +
      '&dest=' + encodeURIComponent(l.dest) + '&equipment=' + encodeURIComponent(equip);
    fetch(q, { signal: controller.signal }).then(function (r) { return r.json(); }).then(function (data) {
      if (seq !== routeSeq || !host.isConnected) return;
      host.removeAttribute('aria-busy');
      if (!data || data.ok === false) {
        host.innerHTML = '<p class="hint">' + esc((data && data.error) || 'Route estimate unavailable.') + '</p>';
        return;
      }
      host.innerHTML = '<div id="routeCardMount"></div><div id="routeMapMount"></div>';
      window.tlcRouteUI.mountCard($('#routeCardMount', host), data);
      window.tlcRouteUI.mountMap($('#routeMapMount', host), data, { toggle: true });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return;
      if (seq !== routeSeq || !host.isConnected) return;
      host.removeAttribute('aria-busy');
      host.innerHTML = '<p class="hint">Route estimate unavailable.</p>';
    }).then(function () {
      if (routeAbort === controller) routeAbort = null;
    });
  }

  function openDetail(id) {
    var l = posts.find(function (p) { return String(p.id) === String(id); });
    if (!l) return;
    state.detailId = id; postEvent(id, 'view');
    var n = net(l), m = milesFor(l);
    var h = '<h2>' + esc(l.origin) + ' → ' + esc(l.dest) + '</h2>'
      + '<p><b>' + esc(rateText(l)) + '</b> · ' + (m ? esc(m) + (num(l.miles) ? ' miles' : ' est. mi') : '') + ' · ' + esc(l.pickup) + '</p>'
      + (n == null ? '' : '<p class="' + netClass(n) + '">est. net ' + netText(n) + ' at $' + costPerMile().toFixed(2) + '/mi</p>')
      + '<p><strong>How you’ll be paid:</strong> ' + (l.net30 ? '$ Net-30 USD — traditional' : (escrowLiveCopy() ? 'BTC escrow — live (hold invoice)' : 'BTC escrow is not live.')) + '.</p>'
      + caloHtml(l)
      + '<p><strong>The load:</strong> ' + esc(l.commodity || 'General freight') + ' · ' + esc(l.weight || '') + ' · ' + esc(l.equip || '') + ' · ' + esc(l.truckLength || '') + '</p>'
      + '<div id="routePanel" class="route-panel" aria-live="polite"></div>'
      + (l.notes ? '<p><strong>Notes:</strong> ' + esc(l.notes) + '</p>' : '')
      + (l.sourceRef ? '<p><strong>Source ref:</strong> ' + esc(l.sourceRef) + '</p>' : '')
      + '<p><strong>Posted by:</strong> ' + esc(broker(l)) + '</p>'
      + '<p>' + (l.brokerPhone ? '<a class="btn" href="tel:' + esc(l.brokerPhone.replace(/[^0-9+]/g,'')) + '">Call ' + esc(l.brokerPhone) + '</a> ' : '')
      + (l.brokerEmail ? '<a class="btn" href="mailto:' + esc(l.brokerEmail) + '">Email ' + esc(l.brokerEmail) + '</a> <button class="btn" data-copy="' + esc(l.brokerEmail) + '">Copy Inquiry</button> ' : '')
      + '<a class="btn" href="' + esc(saferUrl(l)) + '" target="_blank" rel="noopener noreferrer">SAFER lookup</a></p>'
      + detailActions(l)
      + '<p class="hint">' + (escrowLiveCopy() ? 'BTC escrow is live: funds are held by the LND node, not by the operator, and are released or refunded only after a named human decision.' : 'BTC escrow is not live on this board.') + '</p>';
    $('#detailContent').innerHTML = h;
    $('#detailOverlay').hidden = false;
    mountRoutePanel(l);
  }

  function dispatchForm(id) {
    var l = posts.find(function (p) { return String(p.id) === String(id); });
    if (!l) return;
    $('#detailContent').innerHTML = '<h2>Request dispatch</h2><p class="sub">Dispatch service terms are set by the operator.</p>'
      + '<form id="dispatchForm"><label>Load *<input value="' + esc(l.origin + ' → ' + l.dest) + '" readonly></label>'
      + '<label>Carrier name *<input id="dName" required></label><label>Contact *<input id="dContact" required></label>'
      + '<label>MC / DOT<input id="dMc"></label><label>Equipment<input id="dEquip"></label><label>Notes<textarea id="dNotes"></textarea></label>'
      + '<div id="dispatchMsg" role="status"></div><button class="btn cta" type="submit">Request dispatch</button></form>';
    $('#dispatchForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      try {
        var r = await fetch('/api/dispatch-requests', { method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({ load_id: l.id, carrier_name: $('#dName').value, contact: $('#dContact').value,
            mc_dot: $('#dMc').value, equipment: $('#dEquip').value, notes: $('#dNotes').value,
            turnstileToken: turnToken() }) });
        var j = await r.json();
        $('#dispatchMsg').textContent = j.ok ? 'Request received — the operator will review.' : (j.error || 'Could not send request.');
      } catch (err) { $('#dispatchMsg').textContent = 'Could not send request.'; }
    });
  }

  async function postLoad(e) {
    e && e.preventDefault();
    var body = { origin: $('#fOrigin').value, dest: $('#fDest').value, equipment: $('#fEquip').value,
      truck_length: $('#fTruckLength').value, rate: num($('#fRate').value), weight: $('#fWeight').value,
      miles: num($('#fMiles').value), pickup_window: $('#fPickup').value, commodity: $('#fCommodity').value,
      company: $('#fCompany').value, broker_phone: $('#fBrokerPhone').value,
      broker_email: $('#fBrokerEmail').value, source_ref: $('#fSourceRef').value,
      notes: $('#fNotes').value, terms: $('#fPay').value, turnstileToken: turnToken() };
    try {
      var r = await fetch('/api/posts', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) });
      var j = await r.json();
      if (!j.ok) { $('#postMsg').textContent = j.error || 'Not posted — the board could not be reached. Nothing was saved on your device.'; return; }
      $('#postMsg').innerHTML = '<b>✓ Posted free — visible to everyone who opens the board</b>'
        + '<p>One-time manage link: <code>' + esc(j.manageUrl) + '</code> <button class="btn" data-copy="' + esc(j.manageUrl) + '">Copy</button></p>'
        + '<p><button class="btn cta" data-boost="' + esc(j.id) + '">Boost this load to top (5,000 sats)</button></p>';
      handleHash(); loadPosts();
    } catch (err) { $('#postMsg').textContent = 'Not posted — the board could not be reached. Nothing was saved on your device.'; }
  }

  async function manage(id, token) {
    try {
      var r = await fetch('/api/posts/' + encodeURIComponent(id) + '/manage', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({ token: token, action: 'update' }) });
      var j = await r.json();
      $('#managePanel').hidden = false;
      $('#manageBody').innerHTML = j.ok ? '<p>Load ' + esc(id) + ' · ' + esc(j.status) + '</p>'
        + '<label>Rate $<input id="mRate" value="' + esc(j.post.rate) + '"></label>'
        + '<button class="btn" data-manage="update">Update rate</button> <button class="btn" data-manage="cover">Mark Covered</button> <button class="btn" data-manage="reopen">Reopen</button>'
        : '<p>' + esc(j.error || 'Manage link not accepted.') + '</p>';
    } catch (err) { $('#manageBody').textContent = 'Manage link could not be checked.'; }
  }
  function handleHash() {
    var m = String(location.hash || '').match(/manage=(\d+):([A-Za-z0-9_-]+)/);
    if (m) manage(m[1], m[2]);
  }

  function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  }
  function applyTheme(theme, persist) {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    var btn = $('#themeToggle');
    if (btn) {
      btn.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    }
    if (persist) { try { localStorage.setItem('tlc-theme', theme); } catch (e) {} }
  }
  function initTheme() {
    applyTheme(currentTheme(), false);
    var btn = $('#themeToggle');
    if (btn) btn.addEventListener('click', function () {
      applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true);
    });
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function (e) {
        var saved = null;
        try { saved = localStorage.getItem('tlc-theme'); } catch (err) {}
        if (saved !== 'light' && saved !== 'dark') applyTheme(e.matches ? 'dark' : 'light', false);
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  function syncEquipPills() {
    $$('#equipPills button').forEach(function (x) {
      x.classList.toggle('active', (x.textContent === 'All' ? '' : x.textContent) === state.equip);
    });
  }

  function syncRangeLabels() {
    var l = $('#maxLen'), w = $('#maxWt');
    if ($('#lenOut') && l) $('#lenOut').textContent = Number(l.value).toLocaleString('en-US') + ' ft';
    if ($('#wtOut') && w) $('#wtOut').textContent = Number(w.value).toLocaleString('en-US') + ' lb';
  }

  function resetFilters() {
    clearFilter('all');
  }

  function initCityList() {
    var dl = $('#cityList');
    if (!dl || !window.TLC_US_CITIES) return;
    dl.innerHTML = Object.keys(window.TLC_US_CITIES).sort().map(function (c) {
      return '<option value="' + esc(c) + '"></option>';
    }).join('');
  }

  function wire() {
    initTheme();
    initCityList();
    syncRangeLabels();
    $$('[data-tab]').forEach(function (b) { b.addEventListener('click', function () {
      $$('[data-tab]').forEach(function (x) { x.classList.toggle('active', x.dataset.tab === b.dataset.tab); });
      $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === 'view-' + b.dataset.tab); });
      window.scrollTo(0, 0);
    }); });
    $$('[data-goto]').forEach(function (b) { b.addEventListener('click', function () {
      var t = $('[data-tab="' + b.dataset.goto + '"]'); if (t) t.click(); }); });
    $$('#equipPills button').forEach(function (b) { b.addEventListener('click', function () {
      var label = b.textContent;
      state.equip = label === 'All' ? '' : (state.equip === label ? '' : label);
      var sel = $('#equip'); if (sel) sel.value = state.equip;
      syncEquipPills();
      render(); }); });
    ['origin','dest','radius','destRadius','equip','loadSize','pickup','pickupM','sort','sortM','ratedOnly','maxWeight','minRpm','maxLen','maxWt'].forEach(function (id) {
      var el = $('#' + id); if (el) {
        if (id === 'equip') {
          el.addEventListener('change', function () { state.equip = this.value === 'All' ? '' : this.value; syncEquipPills(); render(); });
        } else if (id === 'maxLen' || id === 'maxWt') {
          el.addEventListener('input', function () { syncRangeLabels(); render(); });
          el.addEventListener('change', function () { syncRangeLabels(); render(); });
        } else {
          el.addEventListener('input', render); el.addEventListener('change', render);
        }
      } });
    $$('[data-view]').forEach(function (b) { b.addEventListener('click', function () {
      userPickedView = true;
      state.view = b.dataset.view; syncViewToggle(); render(); }); });
    syncViewToggle();
    ['costMi','mpg','diesel','fixedMi'].forEach(function (id) { var el = $('#' + id); if (el) el.addEventListener('input', function () {
      localStorage.setItem('v5.' + id, el.value); render(); }); });
    document.addEventListener('click', function (e) {
      var t = e.target.closest('[data-detail],[data-row],[data-save],[data-hide],[data-call],[data-report],[data-copy],[data-dispatch],[data-boost],[data-saved],[data-manage],[data-map],[data-backhaul],[data-open-backhauls],[data-backhaul-close],[data-backhaul-detail],[data-backhaul-find],[data-rate-check],[data-open-rate-check],[data-rate-check-close],[data-rate-check-find],[data-reset-range],[data-clear-filter],[data-clear-filters]');
      if (!t) return;
      if (t.hasAttribute('data-clear-filter')) { clearFilter(t.dataset.clearFilter); return; }
      if (t.hasAttribute('data-reset-range')) {
        var which = t.dataset.resetRange;
        if (which === 'len') { var len = $('#maxLen'); if (len) len.value = 53; }
        if (which === 'wt') { var wt = $('#maxWt'); if (wt) wt.value = 48000; }
        syncRangeLabels(); render(); return;
      }
      if (t.hasAttribute('data-clear-filters')) { resetFilters(); return; }
      if (t.hasAttribute('data-rate-check')) {
        var rcSeed = posts.filter(function (p) { return String(p.id) === String(t.dataset.rateCheck); })[0];
        if (rcSeed) openRateCheck(rcSeed);
        return;
      }
      if (t.hasAttribute('data-open-rate-check')) { openRateCheck(null); return; }
      if (t.hasAttribute('data-rate-check-close')) { rcState.open = false; renderRateCheck(); return; }
      if (t.hasAttribute('data-rate-check-find')) { fetchRateCheck(); return; }
      if (t.hasAttribute('data-backhaul')) {
        var seed = posts.filter(function (p) { return String(p.id) === String(t.dataset.backhaul); })[0];
        if (seed) openBackhauls(seed);
        return;
      }
      if (t.hasAttribute('data-open-backhauls')) { openBackhauls(null); return; }
      if (t.hasAttribute('data-backhaul-close')) { bhState.open = false; renderBackhauls(); return; }
      if (t.hasAttribute('data-backhaul-detail')) { openDetail(t.dataset.backhaulDetail); return; }
      if (t.hasAttribute('data-backhaul-find')) { renderBackhauls(); return; }
      if (t.hasAttribute('data-map')) {
        var action = t.dataset.map;
        if (action === 'pin') {
          var spread = parseFloat(t.dataset.spread || '0');
          var anchorX = parseFloat(t.dataset.anchorX), anchorY = parseFloat(t.dataset.anchorY);
          if (spread > 3 && (mapState.zoom || 1) < MAP_MAX_ZOOM && isFinite(anchorX) && isFinite(anchorY)) {
            var vp = mapToViewport(anchorX, anchorY);
            var zr = MZ.zoomAt(vp[0], vp[1], MAP_W, MAP_H, 1, MAP_W, MAP_H, mapState.zoom || 1, 1.8,
              MAP_MIN_ZOOM, MAP_MAX_ZOOM, mapState.panX || 0, mapState.panY || 0);
            mapState.zoom = zr.zoom; mapState.panX = zr.panX; mapState.panY = zr.panY;
            mapState.sheetOpen = false;
            render();
            return;
          }
          showMapSheet((t.dataset.ids || '').split(',').filter(Boolean), t.dataset.role);
          return;
        }
        if (action === 'region') {
          setMapRegion(t.dataset.region === 'midwest' ? 'midwest' : 'us');
          mapState.regionSet = true;
          mapState.selected = null; mapState.sheetOpen = false; mapState.sheetHtml = '';
          render(); return;
        }
        if (action === 'zoom-in' || action === 'zoom-out') {
          // WZ-1: 1.2x per step, clamped 1.0..6.0, anchored on the view centre.
          var zf = action === 'zoom-in' ? 1.2 : (1 / 1.2);
          var zres = MZ.zoomAt(MAP_W / 2, MAP_H / 2, MAP_W, MAP_H, 1, MAP_W, MAP_H, mapState.zoom || 1, zf,
            MAP_MIN_ZOOM, MAP_MAX_ZOOM, mapState.panX || 0, mapState.panY || 0);
          mapState.zoom = zres.zoom; mapState.panX = zres.panX; mapState.panY = zres.panY;
          render();
          return;
        }
        if (action === 'lanes') { mapState.lanes = !mapState.lanes; render(); return; }
        if (action === 'reset') {
          // WZ-1 contract: Reset reapplies the CURRENTLY ACTIVE region preset
          // (us -> 0 0 960 520; midwest -> 415 131.67 400 216.67), never a
          // viewport default. Works after zoom/pan on desktop and mobile.
          setMapRegion(mapState.region === 'midwest' ? 'midwest' : 'us', true);
          mapState.lanes = true;
          mapState.selected = null; mapState.sheetOpen = false; mapState.sheetHtml = '';
          render(); return;
        }
        if (action === 'close-sheet') { closeMapSheet(); return; }
        if (action === 'details') { openDetail(t.dataset.id); return; }
      }
      if (t.hasAttribute('data-detail') || t.hasAttribute('data-row')) { openDetail(t.dataset.detail || t.dataset.row); return; }
      if (t.hasAttribute('data-call')) { var l = posts.find(function (p) { return String(p.id) === t.dataset.call; }); if (l) { postEvent(l.id, 'contact'); location.href = 'tel:' + phone(l).replace(/[^0-9+]/g,''); } return; }
      if (t.hasAttribute('data-save')) { var id = t.dataset.save; if (state.saved[id]) delete state.saved[id]; else state.saved[id] = id; render(); return; }
      if (t.hasAttribute('data-saved')) { var o = $('#origin'); if (o) { o.value = t.dataset.saved; render(); } return; }
      if (t.hasAttribute('data-hide')) { state.hidden[t.dataset.hide] = true; render(); return; }
      if (t.hasAttribute('data-report')) { toast('Report noted locally — nothing sent.'); return; }
      if (t.hasAttribute('data-copy')) { if (navigator.clipboard) navigator.clipboard.writeText(t.dataset.copy).then(function () { toast('Copied.'); }); return; }
      if (t.hasAttribute('data-dispatch')) { dispatchForm(t.dataset.dispatch); return; }
      if (t.hasAttribute('data-boost')) { toast('Boost checkout opens in Ads & Pay.'); return; }
      if (t.hasAttribute('data-manage')) { toast('Manage action queued for review.'); return; }
    });
    $('#detailClose').addEventListener('click', function () { cancelRoutePanel(); $('#detailOverlay').hidden = true; });
    $('#detailOverlay').addEventListener('click', function (e) { if (e.target === this) { cancelRoutePanel(); this.hidden = true; } });
    $('#postForm').addEventListener('submit', postLoad);
    $('#carrierForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var body = { company: $('#cCompany').value, equipment: $('#cEquip').value, lanes: $('#cLanes').value,
        contact: $('#cContact').value, mc_dot: $('#cMc').value, home_base: $('#cHome').value,
        turnstileToken: turnToken() };
      try { var r = await fetch('/api/carriers', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) });
        var j = await r.json(); $('#carrierMsg').textContent = j.ok ? 'Roster request received.' : (j.error || 'Could not submit.'); }
      catch (err) { $('#carrierMsg').textContent = 'Could not submit.'; }
    });
    var ca = $('#calcAmount'); if (ca) ca.addEventListener('input', function () {
      var v = num(ca.value), fee = Math.round(v * .06); $('#calcFee').textContent = money(fee); $('#calcKeep').textContent = money(v - fee); });
    var fm = $('#fMiles'); if (fm && window.tlcGeo) { ['fOrigin','fDest'].forEach(function (id) { $('#' + id).addEventListener('blur', function () {
      if (!fm.value) { var est = window.tlcGeo.estRoadMiles($('#fOrigin').value, $('#fDest').value); if (est) fm.value = est; } }); }); }
    window.addEventListener('hashchange', handleHash);
    window.addEventListener('resize', function () {
      var nowWide = innerWidth >= 980;
      var targetRegion = nowWide ? 'us' : 'midwest';
      var regionChanged = false;
      if (!mapState.regionSet && mapState.region !== targetRegion) {
        setMapRegion(targetRegion); regionChanged = true;
      }
      if (wasWide && !nowWide && !userPickedView && state.view === 'table') {
        state.view = 'cards'; syncViewToggle(); regionChanged = true;
      }
      wasWide = nowWide;
      if (regionChanged) render();
      else positionMapHits();
    });
    document.addEventListener('keydown', function (e) {
      var interactive = 'button,a,input,select,textarea,summary,[role="button"],[role="tab"],[contenteditable="true"]';
      var target = e.target && e.target.closest ? e.target.closest(interactive) : null;
      var active = document.activeElement && document.activeElement.closest ? document.activeElement.closest(interactive) : null;
      if ((target || active) && e.key !== 'Escape') return;
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('#origin').focus(); }
      if (e.key === 'Escape') { cancelRoutePanel(); $('#detailOverlay').hidden = true; }
      var list = visible();
      if (e.key === 'j' || e.key === 'k') {
        state.selected = Math.max(0, Math.min(list.length - 1, state.selected + (e.key === 'j' ? 1 : -1)));
        var row = $('[data-row="' + list[state.selected].id + '"]'); if (row) row.scrollIntoView({block:'center'});
      }
      if (e.key === 'Enter' && list[state.selected]) openDetail(list[state.selected].id);
    });
  }

  async function loadPosts() {
    try {
      var r = await fetch('/api/posts'); var j = await r.json();
      posts = (j.posts || []).filter(function (l) { return l.status === 'Open'; });
      window.loads = posts;
      render();
    } catch (err) { $('#openCount').textContent = 'Board unavailable'; }
  }
  async function loadConfig() {
    try { var r = await fetch('/api/config'); cfg = await r.json(); } catch (err) { cfg = {}; }
  }

  var pills = ['All','Box Truck','Hotshot','Power Only','Dry Van','Flatbed','Reefer'];
  $('#equipPills').innerHTML = pills.map(function (p) { return '<button type="button" class="' + (p === 'All' ? 'active' : '') + '">' + p + '</button>'; }).join('');
  ['costMi','mpg','diesel','fixedMi'].forEach(function (id) { var v = localStorage.getItem('v5.' + id); var el = $('#' + id); if (v && el) el.value = v; });
  wire(); loadConfig().then(loadPosts); handleHash();
})();
